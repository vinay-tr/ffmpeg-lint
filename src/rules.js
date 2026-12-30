// The rule table. Every rule has a `bad` and a `good` command. The unit tests
// lint both, and `--smoke` runs both through a real ffmpeg (see smoke.js).
//
// `check(cmd, report)` calls report(word, message, fix) for each problem.
// `cmd.opaque` means part of the command is hidden behind a variable: rules
// that complain about something *missing* must not fire then (`absence: true`).

import { extension, isAudio, isImage, isPipe } from './ffmpeg.js';
import { filterArgs, parseFilters } from './filters.js';

const isZero = (time) => /^[0:.]+$/.test(time);
const hasVariable = (text) => /[$`]/.test(text);
const isX264 = (codec) => codec === 'libx264' || codec === 'libx264rgb';
const isX265 = (codec) => codec === 'libx265';

/** The H.264/H.265 software encoder this output ends up with, if any. */
function xEncoder(output) {
  if (!output.hasVideo()) return null;
  const codec = output.codec('v');
  if (codec) return isX264(codec) || isX265(codec) ? codec : null;
  return ['mp4', 'm4v', 'mov', 'mkv'].includes(output.format) ? 'libx264' : null;
}

const seekOf = (cmd) => cmd.inputs.map((i) => i.get('ss')).find(Boolean);

// Checked one by one against ffmpeg 9.0.1: each is "Unrecognized option".
export const REMOVED_OPTIONS = {
  vsync: 'use -fps_mode',
  map_channel: 'use the pan or channelsplit filter',
  vbsf: 'use -bsf:v',
  absf: 'use -bsf:a',
  filter_script: 'use -/filter:v FILE',
  filter_complex_script: 'use -/filter_complex FILE',
  deinterlace: 'use -vf yadif',
  sameq: 'pick a quality explicitly, e.g. -crf 18',
  vol: 'use -af volume=...',
  intra: 'use -g 1',
  newaudio: 'use -map',
  psnr: 'use the psnr filter',
  vdt: 'drop it',
  qphist: 'drop it',
  adrift_threshold: 'drop it',
};

export const REMOVED_ENCODERS = { libfaac: 'aac', libvo_aacenc: 'aac', libaacplus: 'aac' };

// Fatal when placed before the -i they do not belong to.
export const OUTPUT_ONLY = ['crf', 'preset', 'tune', 'movflags', 'map', 'filter', 'pix_fmt', 'b', 'shortest', 'frames',
  'g', 'fps_mode', 'q', 'metadata', 'fs', 'pass'];
export const ENCODER_ONLY = ['libx264', 'libx265', 'libmp3lame', 'copy'];
// Fatal when placed after the last -i.
export const INPUT_ONLY = ['stream_loop', 're', 'readrate', 'hwaccel', 'itsoffset', 'sseof', 'accurate_seek'];

// Do not change the coded frames when the stream is copied. All but -r are
// dropped completely; -r still rounds the timestamps.
export const VIDEO_ENCODE_OPTIONS = ['crf', 'preset', 'tune', 'b', 'r', 's', 'pix_fmt', 'g', 'q'];
export const AUDIO_ENCODE_OPTIONS = ['b', 'ar', 'ac', 'q'];

// Formats ffmpeg decodes to RGB, which libx264 then stores as yuv444p.
export const RGB_IMAGES = ['png', 'bmp', 'gif'];

export const rules = [
  // ---- errors: ffmpeg refuses, or the result is certainly wrong ----
  {
    id: 'copy-with-filter',
    severity: 'error',
    summary: 'A filter on a stream that is being copied',
    bad: 'ffmpeg -y -i in.mp4 -vf scale=160:-2 -c copy out.mp4',
    good: 'ffmpeg -y -i in.mp4 -vf scale=160:-2 -c:v libx264 -pix_fmt yuv420p -c:a copy out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        for (const type of ['v', 'a']) {
          const filter = out.forType('filter', type);
          if (filter && out.codec(type) === 'copy') {
            report(filter.word, `${filter.typed} needs decoded frames, but the stream is set to copy; ffmpeg exits with an error`,
              `re-encode that stream (e.g. ${type === 'v' ? '-c:v libx264' : '-c:a aac'}) or drop the filter`);
          }
        }
        const mapped = out.all('map').find((o) => /^\[.*\]$/.test(o.value));
        if (mapped && cmd.graphs.length && out.codec('v') === 'copy' && out.codec('a') === 'copy') {
          report(mapped.word, `${mapped.value} comes out of a filtergraph and cannot be stream-copied; ffmpeg exits with an error`,
            'pick an encoder for the filtered stream, e.g. -c:v libx264');
        }
      }
    },
  },
  {
    id: 'odd-dimensions',
    severity: 'error',
    summary: 'An odd width or height for libx264/libx265',
    bad: 'ffmpeg -y -i in.mp4 -vf scale=201:101 -c:v libx264 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -i in.mp4 -vf scale=200:100 -c:v libx264 -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const encoder = xEncoder(out);
        if (!encoder) continue;
        const size = out.forType('s', 'v');
        const found = finalScale(cmd, out);
        const m = /^(\d+)x(\d+)$/.exec(size?.value ?? '');
        if (m && (m[1] % 2 || m[2] % 2)) {
          report(size.word, `${size.value} has an odd side; ${encoder} rejects it for 4:2:0 video`, 'use even numbers');
        }
        if (found && !size && [found.w, found.h].some((n) => /^\d+$/.test(n) && n % 2)) {
          report(found.word, `scale=${found.w}:${found.h} has an odd side; ${encoder} rejects it for 4:2:0 video`, 'use even numbers');
        }
      }
    },
  },
  {
    id: 'input-is-output',
    severity: 'error',
    summary: 'Output path equals an input path',
    bad: 'ffmpeg -y -i in.mp4 -c copy -movflags +faststart in.mp4',
    good: 'ffmpeg -y -i in.mp4 -c copy -movflags +faststart out.mp4 && mv out.mp4 in.mp4',
    check(cmd, report) {
      const clean = (url) => url.replace(/^file:/, '').replace(/^(\.\/)+/, '');
      for (const out of cmd.outputs) {
        if (!out.isFile() || /\$\(|`/.test(out.url)) continue;
        if (cmd.inputs.some((i) => clean(i.url) === clean(out.url))) {
          report(out.word, `${out.url} is both input and output; ffmpeg cannot edit in place and exits`, 'write to a temporary file, then mv it over the original');
        }
      }
    },
  },
  {
    id: 'container-codec',
    severity: 'error',
    summary: 'A codec the output container cannot hold (WebM, MP3)',
    bad: 'ffmpeg -y -i in.mp4 -c copy out.webm',
    good: 'ffmpeg -y -i in.mp4 -c:v libvpx-vp9 -deadline realtime -c:a libopus out.webm',
    check(cmd, report) {
      const fromMp4 = cmd.inputs.length === 1 && ['mp4', 'm4v', 'mov', 'm4a'].includes(extension(cmd.inputs[0].url));
      for (const out of cmd.outputs) {
        const video = out.all('c').find((o) => ['', 'v'].includes(o.spec) && o === out.forType('c', 'v'));
        const audio = out.forType('c', 'a');
        if (out.format === 'webm') {
          if (video && out.hasVideo() && (/264|265|hevc|prores|^mpeg4$|mjpeg/.test(video.value) || (video.value === 'copy' && fromMp4))) {
            report(video.word, `WebM only holds VP8, VP9 or AV1 video, not ${video.value === 'copy' ? 'the usual H.264 of an MP4' : video.value}`, 'use -c:v libvpx-vp9 -c:a libopus, or an .mkv output');
          } else if (audio && out.hasAudio() && (/aac|mp3|ac3|flac|^pcm/.test(audio.value) || (audio.value === 'copy' && fromMp4))) {
            report(audio.word, `WebM only holds Vorbis or Opus audio, not ${audio.value === 'copy' ? 'the usual AAC of an MP4' : audio.value}`, 'use -c:a libopus');
          }
        }
        if (out.format === 'mp3' && audio && (/aac|opus|vorbis|flac|ac3|^pcm/.test(audio.value) || (audio.value === 'copy' && fromMp4))) {
          report(audio.word, `an .mp3 file only holds MP3 audio, not ${audio.value === 'copy' ? 'the usual AAC of an MP4' : audio.value}`, 'use -c:a libmp3lame, or an .m4a output');
        }
      }
    },
  },
  {
    id: 'unmapped-filter-output',
    severity: 'error',
    absence: true,
    summary: 'A labelled -filter_complex output that nothing uses',
    bad: "ffmpeg -y -i in.mp4 -filter_complex '[0:v]hue=s=0[v];[0:a]volume=0.5[a]' -map '[v]' out.mp4",
    good: "ffmpeg -y -i in.mp4 -filter_complex '[0:v]hue=s=0[v];[0:a]volume=0.5[a]' -map '[v]' -map '[a]' out.mp4",
    check(cmd, report) {
      if (!cmd.outputs.length || cmd.shell.terminator === ';' && unquotedGraph(cmd)) return;
      const maps = cmd.outputs.flatMap((o) => o.all('map').map((m) => m.value));
      if (maps.some(hasVariable) || cmd.graphs.some((g) => hasVariable(g.value))) return;
      const used = new Set(maps.filter((m) => m.startsWith('[')).map((m) => m.slice(1, -1)));
      const filters = cmd.graphs.flatMap((g) => parseFilters(g.value).map((f) => ({ ...f, word: g.word })));
      for (const f of filters) for (const label of f.inputs) used.add(label);
      for (const f of filters) {
        for (const label of f.outputs) {
          if (!used.has(label)) report(f.word, `filter output [${label}] is never used; ffmpeg exits with "unconnected output"`, `add -map '[${label}]' or remove that branch`);
        }
      }
    },
  },
  {
    id: 'misplaced-option',
    severity: 'error',
    summary: 'An output option before -i, or an input option after it',
    bad: 'ffmpeg -y -crf 28 -i in.mp4 out.mp4',
    good: 'ffmpeg -y -i in.mp4 -crf 28 out.mp4',
    check(cmd, report) {
      for (const input of cmd.inputs) {
        for (const o of input.opts) {
          if (OUTPUT_ONLY.includes(o.name)) report(o.word, `${o.typed} is an output option but sits before -i ${input.url}; ffmpeg exits with an error`, 'move it after the last -i');
          else if (o.name === 'c' && ENCODER_ONLY.includes(o.value)) report(o.word, `before -i, ${o.typed} picks a decoder, and there is no decoder called ${o.value}`, 'move it after the last -i');
        }
      }
      for (const out of cmd.outputs) {
        for (const o of out.opts) {
          if (INPUT_ONLY.includes(o.name)) report(o.word, `${o.typed} is an input option but applies to the output ${out.url}; ffmpeg exits with an error`, 'move it before the -i it belongs to');
        }
      }
    },
  },
  {
    id: 'removed-option',
    severity: 'error',
    summary: 'An option current ffmpeg no longer accepts',
    bad: 'ffmpeg -y -i in.mp4 -vsync cfr out.mp4',
    good: 'ffmpeg -y -i in.mp4 -fps_mode cfr out.mp4',
    check(cmd, report) {
      const opts = [...cmd.inputs, ...cmd.outputs].flatMap((f) => f.opts).concat(cmd.trailing);
      for (const o of opts) {
        if (Object.hasOwn(REMOVED_OPTIONS, o.name)) report(o.word, `${o.typed} is not recognised by ffmpeg 9`, REMOVED_OPTIONS[o.name]);
      }
    },
  },
  {
    id: 'removed-encoder',
    severity: 'error',
    summary: 'An encoder current ffmpeg no longer ships',
    bad: 'ffmpeg -y -i in.mp4 -c:v copy -c:a libfaac out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c:v copy -c:a aac out.mp4',
    check(cmd, report) {
      for (const o of cmd.outputs.flatMap((f) => f.all('c'))) {
        if (Object.hasOwn(REMOVED_ENCODERS, o.value)) report(o.word, `${o.value} is gone; ffmpeg exits with "Encoder not found"`, `use ${REMOVED_ENCODERS[o.value]}`);
      }
    },
  },
  {
    id: 'unknown-output-format',
    severity: 'error',
    absence: true,
    summary: 'Output without a file extension or an explicit format',
    bad: 'ffmpeg -y -i in.mp4 -c copy outfile',
    good: 'ffmpeg -y -i in.mp4 -c copy out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        if (out.has('f') || hasVariable(out.url)) continue;
        const pipe = isPipe(out.url);
        if (!pipe && (!out.isFile() || extension(out.url) || /^[a-z][a-z0-9+.-]*:/i.test(out.url))) continue;
        report(out.word, 'ffmpeg cannot infer an output format without a file extension', pipe ? 'set -f before the pipe' : 'add a file extension or set -f before the output');
      }
    },
  },
  {
    id: 'mp4-to-pipe',
    severity: 'error',
    absence: true,
    summary: 'Plain MP4 written to a pipe',
    bad: 'ffmpeg -y -i in.mp4 -c copy -f mp4 - > out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c copy -movflags frag_keyframe+empty_moov -f mp4 - > out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const flags = out.get('movflags')?.value ?? '';
        if (isPipe(out.url) && out.isMp4() && !/frag|empty_moov|dash|cmaf/.test(flags) && !hasVariable(flags)) {
          report(out.word, 'the MP4 muxer has to seek back in its output, which a pipe cannot do; ffmpeg exits with an error', 'add -movflags frag_keyframe+empty_moov, or pipe -f matroska');
        }
      }
    },
  },
  {
    id: 'unquoted-filtergraph',
    severity: 'error',
    summary: 'A filtergraph with an unquoted ; that the shell cuts in half',
    bad: 'ffmpeg -y -i in.mp4 -filter_complex [0:v]hue=s=0[a];[a]negate[v] -map [v] out.mp4',
    good: "ffmpeg -y -i in.mp4 -filter_complex '[0:v]hue=s=0[a];[a]negate[v]' -map '[v]' out.mp4",
    check(cmd, report) {
      const word = unquotedGraph(cmd);
      if (word && cmd.shell.terminator === ';') report(word, 'the shell ends the command at the unquoted ; inside this filtergraph', 'put the whole filtergraph in single quotes');
    },
  },
  {
    id: 'concat-protocol-mp4',
    severity: 'error',
    summary: 'concat: protocol on MP4/MOV files, which keeps only the first',
    bad: "ffmpeg -y -i 'concat:in.mp4|in2.mp4' -c copy out.mp4",
    good: "printf \"file '%s'\\n\" in.mp4 in2.mp4 > list.txt; ffmpeg -y -f concat -safe 0 -i list.txt -c copy out.mp4",
    check(cmd, report) {
      for (const input of cmd.inputs) {
        if (/^concat:.*\.(mp4|m4v|m4a|mov)\|/i.test(input.url)) report(input.word, 'the concat: protocol glues bytes together; with MP4/MOV only the first file is read, and ffmpeg still exits 0', 'use the concat demuxer: -f concat -safe 0 -i list.txt');
      }
    },
  },

  // ---- warnings: it runs, but probably not the way you meant ----
  {
    id: 'scale-auto-odd',
    severity: 'warning',
    summary: 'scale=W:-1 can compute an odd size and fail',
    bad: 'ffmpeg -y -i in.mp4 -vf scale=204:-1 -c:v libx264 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -i in.mp4 -vf scale=204:-2 -c:v libx264 -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const encoder = xEncoder(out);
        const found = encoder && finalScale(cmd, out);
        if (found && (found.w === '-1') !== (found.h === '-1')) {
          report(found.word, `-1 in scale=${found.w}:${found.h} may round to an odd number, which ${encoder} rejects for 4:2:0 video`, 'use -2 instead of -1');
        }
      }
    },
  },
  {
    id: 'missing-pix-fmt',
    severity: 'info',
    absence: true,
    summary: 'No -pix_fmt yuv420p, so the source format leaks into the H.264/H.265 file',
    bad: 'ffmpeg -y -framerate 10 -i frame%03d.png -c:v libx264 out.mp4',
    good: 'ffmpeg -y -framerate 10 -i frame%03d.png -c:v libx264 -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const encoder = xEncoder(out);
        if (!encoder || out.has('pix_fmt') || (cmd.inputs.length && cmd.inputs.every((i) => isAudio(i.url)))) continue;
        const filters = cmd.filtersFor(out);
        // overlay converts to yuv420 on its own.
        if (filters.some((f) => /^(format|overlay)$/.test(f.name) || /format=/.test(f.args) || hasVariable(f.opt.value))) continue;
        const rgb = cmd.inputs.some((i) => RGB_IMAGES.includes(extension(i.url)));
        report(out.word, rgb ? `RGB input is encoded as yuv444p unless told otherwise, which many players and Firefox cannot play`
          : `without -pix_fmt, ${encoder} keeps the pixel format of the source; 4:2:2, 4:4:4 or 10-bit sources give files many players cannot play`,
        'add -pix_fmt yuv420p', rgb ? 'warning' : undefined);
      }
    },
  },
  {
    id: 'multi-input-no-map',
    severity: 'warning',
    absence: true,
    summary: 'Several inputs and no -map, so ffmpeg picks one stream per type',
    bad: 'ffmpeg -y -i in.mp4 -i music.mp3 -c:v copy out.mp4',
    good: 'ffmpeg -y -i in.mp4 -i music.mp3 -map 0:v -map 1:a -c:v copy out.mp4',
    check(cmd, report) {
      if (cmd.inputs.length < 2 || cmd.graphs.length) return;
      // Subtitle and metadata files cannot compete for the video or audio slot.
      const media = cmd.inputs.filter((i) => !/^(srt|ass|ssa|vtt|txt|ffmetadata)$/.test(extension(i.url)) && i.get('f')?.value !== 'ffmetadata');
      if (media.length < 2) return;
      // One picture plus one audio file is unambiguous.
      const pictures = media.filter((i) => isImage(i.url)).length;
      const sounds = media.filter((i) => isAudio(i.url)).length;
      if (pictures <= 1 && sounds <= 1 && pictures + sounds === media.length) return;
      // "$a" and "$b" may well be a silent video and an audio file.
      const guess = media.some((i) => !extension(i.url));
      for (const out of cmd.outputs) {
        if (!out.has('map')) report(out.word, `${cmd.inputs.length} inputs but no -map: ffmpeg keeps one video and one audio stream of its own choosing and drops the rest`, 'name the streams, e.g. -map 0:v -map 1:a', guess ? 'info' : undefined);
      }
    },
  },
  {
    id: 'remux-drops-streams',
    severity: 'info',
    absence: true,
    summary: 'A -c copy remux without -map 0 drops extra audio and subtitle tracks',
    bad: 'ffmpeg -y -i multi.mkv -c copy out.mkv',
    good: 'ffmpeg -y -i multi.mkv -map 0 -c copy out.mkv',
    check(cmd, report) {
      if (cmd.inputs.length !== 1 || cmd.graphs.length) return;
      const from = extension(cmd.inputs[0].url);
      if (!['mkv', 'mp4', 'mov', 'm4v', 'ts', 'm2ts', 'mts', 'mxf'].includes(from)) return;
      for (const out of cmd.outputs) {
        if (out.codec('v') !== 'copy' || out.codec('a') !== 'copy' || out.has('map', 'vn', 'an') || !out.hasVideo()) continue;
        report(out.word, 'without -map, only one video, one audio and one subtitle stream are copied; other tracks are dropped silently',
          'add -map 0 to keep everything', ['mkv', 'ts', 'm2ts', 'mts', 'mxf'].includes(from) ? 'warning' : undefined);
      }
    },
  },
  {
    id: 'subtitles-in-mp4',
    severity: 'warning',
    summary: 'Copying MKV subtitles into MP4',
    bad: 'ffmpeg -y -i multi.mkv -map 0 -c copy out.mp4',
    good: 'ffmpeg -y -i multi.mkv -map 0 -c copy -c:s mov_text out.mp4',
    check(cmd, report) {
      if (!cmd.inputs.some((i) => extension(i.url) === 'mkv')) return;
      for (const out of cmd.outputs) {
        if (!out.isMp4() || out.codec('s') !== 'copy' || out.has('sn')) continue;
        const maps = out.all('map').map((o) => o.value);
        const map = out.all('map').find((o) => /^\d+(:s.*)?$/.test(o.value));
        if (map && !maps.some((m) => /^-\d+:s/.test(m))) report(map.word, 'MP4 cannot hold SRT or ASS subtitles as they are; if the MKV has any, ffmpeg exits with an error', 'add -c:s mov_text, or -sn to leave subtitles out');
      }
    },
  },
  {
    id: 'to-after-seek',
    severity: 'warning',
    summary: '-ss before -i with -to after it: -to becomes a duration',
    bad: 'ffmpeg -y -ss 3 -i in.mp4 -to 5 -c:v libx264 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -ss 3 -to 5 -i in.mp4 -c:v libx264 -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      const seek = seekOf(cmd);
      if (!seek || cmd.hasGlobal('copyts')) return;
      for (const out of cmd.outputs) {
        const to = out.get('to');
        if (to && !out.has('t')) report(to.word, `the input seek resets timestamps to 0, so this keeps ${to.value} from the cut point instead of stopping at ${to.value} in the source`, 'move -to before -i as well, or use -t with a duration');
      }
    },
  },
  {
    id: 'loudnorm-single-pass',
    severity: 'warning',
    summary: 'Single-pass loudnorm changes gain over time',
    bad: 'ffmpeg -y -i in.mp4 -vn -af loudnorm=I=-20:TP=-1.5:LRA=11:print_format=summary -ar 48000 out.wav',
    good: 'ffmpeg -y -i in.mp4 -vn -af loudnorm=I=-20:TP=-1.5:LRA=11:measured_I=-21.77:measured_TP=-11.99:measured_LRA=0.10:measured_thresh=-31.77:linear=true:print_format=summary -ar 48000 out.wav',
    check(cmd, report) {
      eachLoudnorm(cmd, (out, f) => {
        if (/measured_/i.test(f.args) || hasVariable(f.args)) return;
        report(f.opt.word, 'single-pass loudnorm runs in dynamic mode: it rides the gain instead of applying one constant change', 'run a first pass with print_format=json -f null -, then pass its measured_* values (fine to ignore for live streams)');
      });
    },
  },
  {
    id: 'loudnorm-sample-rate',
    severity: 'warning',
    absence: true,
    summary: 'loudnorm without -ar leaves audio at up to 192 kHz',
    bad: 'ffmpeg -y -i in.mp4 -vn -af loudnorm out.wav',
    good: 'ffmpeg -y -i in.mp4 -vn -af loudnorm -ar 48000 out.wav',
    check(cmd, report) {
      eachLoudnorm(cmd, (out, f) => {
        if (out.has('ar') || cmd.filtersFor(out).some((g) => /^(aresample|aformat)$/.test(g.name))) return;
        if (!['wav', 'flac', 'aif', 'aiff', 'mkv', 'mka'].includes(out.format)) return;
        report(f.opt.word, 'dynamic loudnorm upsamples to 192 kHz and this output format keeps that rate', 'add -ar 48000');
      });
    },
  },
  {
    id: 'stdin-in-read-loop',
    severity: 'warning',
    absence: true,
    summary: 'ffmpeg inside `while read` eats the list the loop is reading',
    bad: "printf 'aaa\\nbbb\\nccc\\n' | while read -r f; do echo \"$f\" >> seen.txt; ffmpeg -y -re -t 1 -i in.mp4 -c copy out.mp4; done",
    good: "printf 'aaa\\nbbb\\nccc\\n' | while read -r f; do echo \"$f\" >> seen.txt; ffmpeg -nostdin -y -re -t 1 -i in.mp4 -c copy out.mp4; done",
    check(cmd, report) {
      const { inReadLoop, piped, redirects } = cmd.shell;
      if (!inReadLoop || piped || cmd.hasGlobal('nostdin') || redirects.some((r) => /^</.test(r.op) && ['', '0'].includes(r.fd))) return;
      if (cmd.inputs.some((i) => isPipe(i.url))) return;
      report(cmd.word, 'ffmpeg reads keyboard commands from stdin, which here is the list the loop is reading: file names get mangled or skipped', 'add -nostdin, or </dev/null');
    },
  },
  {
    id: 'endless-loop-input',
    severity: 'warning',
    absence: true,
    summary: 'A looped input with nothing to end the output',
    bad: 'timeout 4 ffmpeg -y -loop 1 -i img.png -i music.mp3 -c:v libx264 -preset ultrafast -pix_fmt yuv420p out.mkv',
    good: 'timeout 60 ffmpeg -y -loop 1 -i img.png -i music.mp3 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -shortest out.mkv',
    check(cmd, report) {
      const loops = cmd.inputs.map((i) => {
        const o = i.get('stream_loop')?.value === '-1' ? i.get('stream_loop') : isImage(i.url) && i.get('loop')?.value === '1' ? i.get('loop') : null;
        return o && !i.has('t', 'to') ? o : null;
      });
      const first = loops.find(Boolean);
      if (!first) return;
      const finite = loops.some((o) => !o);
      for (const out of cmd.outputs) {
        if (out.has('t', 'to', 'frames', 'fs') || (finite && out.has('shortest')) || !out.isFile()) continue;
        if (cmd.filtersFor(out).some((f) => /shortest=1|duration=(first|shortest)/.test(f.args) || /^a?trim$/.test(f.name) || hasVariable(f.opt.value))) continue;
        report(first.word, `${first.typed} ${first.value} repeats forever and nothing stops the output; ffmpeg runs until the disk is full`, finite ? 'add -shortest or -t SECONDS' : 'add -t SECONDS');
      }
    },
  },
  {
    id: 'trailing-options',
    severity: 'warning',
    summary: 'Options after the last output file are ignored',
    bad: 'ffmpeg -y -i in.mp4 out.mp4 -crf 40',
    good: 'ffmpeg -y -i in.mp4 -crf 40 out.mp4',
    check(cmd, report) {
      if (!cmd.outputs.length) return;
      for (const o of cmd.trailing) report(o.word, `${o.typed} comes after the last output file, so ffmpeg ignores it`, 'move it before the output file');
    },
  },
  {
    id: 'image-sequence-rate',
    severity: 'warning',
    summary: '-r on the output of an image sequence that is read at 25 fps',
    bad: 'ffmpeg -y -i frame%03d.png -r 10 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -framerate 10 -i frame%03d.png -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      for (const input of cmd.inputs) {
        if (!isImage(input.url) || !/%\d*d|\*/.test(input.url) || input.has('framerate', 'r')) continue;
        for (const out of cmd.outputs) {
          const r = out.forType('r', 'v');
          if (r && r.value !== '25') report(r.word, `images are read at the default 25 fps and then converted to ${r.value}: frames are dropped or repeated and the length is wrong`, `put -framerate ${r.value} before -i`);
        }
      }
    },
  },
  {
    id: 'repeated-filter',
    severity: 'warning',
    summary: 'Two -vf or -af options: only the last one runs',
    bad: 'ffmpeg -y -i in.mp4 -vf scale=160:120 -vf hue=s=0 out.mp4',
    good: 'ffmpeg -y -i in.mp4 -vf scale=160:120,hue=s=0 out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const filters = out.all('filter');
        filters.forEach((f, i) => {
          if (filters.slice(i + 1).some((g) => g.spec === f.spec)) report(f.word, `${f.typed} is given again later; ffmpeg only uses the last one`, 'join the filters with a comma in one option');
        });
      }
    },
  },
  {
    id: 'ignored-with-copy',
    severity: 'warning',
    summary: 'Encoder settings on a copied stream do nothing',
    bad: 'ffmpeg -y -i in.mp4 -c copy -crf 40 -r 10 -s 160x120 out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c:v libx264 -crf 40 -r 10 -s 160x120 -c:a copy out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const video = out.codec('v') === 'copy';
        const audio = out.codec('a') === 'copy';
        for (const o of out.opts) {
          const forVideo = VIDEO_ENCODE_OPTIONS.includes(o.name) && !o.spec.startsWith('a');
          const forAudio = AUDIO_ENCODE_OPTIONS.includes(o.name) && !o.spec.startsWith('v');
          // `-b 1M` without a stream type could mean either one.
          const affected = [forVideo && video, forAudio && audio].filter((x, i) => [forVideo, forAudio][i]);
          if (!affected.length || !affected.every(Boolean)) continue;
          const message = o.name === 'r'
            ? `${o.typed} cannot add or drop frames in a copied stream; at most it rounds the timestamps`
            : `${o.typed} has no effect on a stream that is copied`;
          report(o.word, message, 'pick an encoder for that stream, or drop the option');
        }
      }
    },
  },
  {
    id: 'crf-and-bitrate',
    severity: 'warning',
    summary: '-crf and -b:v together: x264/x265 ignore the bitrate',
    bad: 'ffmpeg -y -i in.mp4 -c:v libx264 -pix_fmt yuv420p -crf 30 -b:v 5M out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c:v libx264 -pix_fmt yuv420p -crf 30 -maxrate 5M -bufsize 10M out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const encoder = xEncoder(out);
        const bitrate = out.all('b').filter((o) => o.spec.startsWith('v')).at(-1);
        if (encoder && bitrate && out.has('crf')) report(bitrate.word, `${encoder} ignores ${bitrate.typed} when -crf is set`, 'keep one of them; to cap the bitrate use -maxrate and -bufsize');
      }
    },
  },
  {
    id: 'qscale-with-x264',
    severity: 'warning',
    summary: '-q:v does nothing for libx264',
    bad: 'ffmpeg -y -i in.mp4 -c:v libx264 -pix_fmt yuv420p -q:v 31 out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c:v libx264 -pix_fmt yuv420p -crf 31 out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const q = out.forType('q', 'v');
        if (q && isX264(xEncoder(out))) report(q.word, `libx264 ignores ${q.typed}`, 'use -crf (0-51, lower is better)');
      }
    },
  },
  {
    id: 'single-image-output',
    severity: 'warning',
    absence: true,
    summary: 'A video written to one image file name',
    bad: 'ffmpeg -y -i in.mp4 out.jpg',
    good: 'ffmpeg -y -i in.mp4 -frames:v 1 out.jpg',
    check(cmd, report) {
      if (!cmd.inputs.length || cmd.inputs.every((i) => isImage(i.url) && !/[%*]/.test(i.url) || isAudio(i.url))) return;
      for (const out of cmd.outputs) {
        if (!isImage(out.url) || extension(out.url) === 'webp' || out.has('frames', 'update', 'f') || hasVariable(out.url) && !/\.\w+$/.test(out.url)) continue;
        if (/%\d*d/.test(out.url) || out.has('strftime')) continue;
        if (cmd.filtersFor(out).some((f) => /^(tile|showwavespic|showspectrumpic|palettegen|thumbnail)$/.test(f.name))) continue;
        report(out.word, 'ffmpeg writes the first frame, then fails on the second one because the file name has no number in it', 'add -frames:v 1 for one picture, or name the output frame%04d.jpg');
      }
    },
  },

  // ---- info: correct ffmpeg, but worth a second look ----
  {
    id: 'slow-output-seek',
    severity: 'info',
    summary: '-ss after -i decodes everything before the cut',
    bad: 'ffmpeg -y -v verbose -i in.mp4 -ss 8 -c:v libx264 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -v verbose -ss 8 -i in.mp4 -c:v libx264 -pix_fmt yuv420p out.mp4',
    check(cmd, report) {
      if (seekOf(cmd) || !cmd.inputs.length) return;
      for (const out of cmd.outputs) {
        const ss = out.get('ss');
        if (!ss || out.codec('v') === 'copy' || isZero(ss.value)) continue;
        // Burned-in subtitles follow the timestamps, which an input seek resets.
        if (cmd.filtersFor(out).some((f) => /^(subtitles|ass)$/.test(f.name))) continue;
        report(ss.word, '-ss after -i decodes and throws away everything before the cut', 'move -ss before -i; the cut stays frame-accurate when re-encoding');
      }
    },
  },
  {
    id: 'copy-cut-keyframe',
    severity: 'info',
    summary: 'Cutting with -c copy starts on a keyframe, not on your timestamp',
    bad: 'ffmpeg -y -ss 3 -i in.mp4 -t 2 -an -c copy out.ts',
    good: 'ffmpeg -y -ss 3 -i in.mp4 -t 2 -an -c:v libx264 -pix_fmt yuv420p out.ts',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const ss = seekOf(cmd) ?? out.get('ss');
        if (!ss || out.codec('v') !== 'copy' || !out.hasVideo() || (cmd.inputs.length && cmd.inputs.every((i) => isAudio(i.url)))) continue;
        if (isZero(ss.value)) continue;
        report(ss.word, 'with stream copy the video can only start on a keyframe, so the cut is off by up to one keyframe interval', 're-encode the video if the cut must be exact');
      }
    },
  },
  {
    id: 'missing-faststart',
    severity: 'info',
    absence: true,
    summary: 'No +faststart: the MP4 index sits at the end of the file',
    bad: 'ffmpeg -y -i in.mp4 -c copy out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c copy -movflags +faststart out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        const flags = out.get('movflags')?.value ?? '';
        if (!out.isMp4() || !out.isFile() || /faststart|frag|empty_moov|dash|cmaf/.test(flags) || hasVariable(flags)) continue;
        report(out.word, 'the index (moov atom) is written at the end, so a web player has to fetch the end of the file before it can start', 'add -movflags +faststart if the file will be served over HTTP');
      }
    },
  },
  {
    id: 'overwrite',
    severity: 'info',
    summary: '-y replaces an existing output without asking',
    bad: 'cp music.mp3 out.mp3; ffmpeg -y -i in.mp4 out.mp3',
    good: 'cp music.mp3 out.mp3; ffmpeg -n -i in.mp4 out.mp3',
    check(cmd, report) {
      const y = cmd.global.find((o) => o.name === 'y');
      const target = cmd.outputs.find((o) => o.isFile());
      if (y && target) report(y.word, `-y replaces ${target.url} without asking if it exists`, 'use -n if an existing file must survive');
    },
  },
  {
    id: 'no-overwrite-policy',
    severity: 'info',
    absence: true,
    summary: 'No -y or -n where nobody can answer: existing files are kept, exit code 0',
    bad: 'cp music.mp3 out.mp3; ffmpeg -i in.mp4 out.mp3 < /dev/null',
    good: 'cp music.mp3 out.mp3; ffmpeg -y -i in.mp4 out.mp3 < /dev/null',
    check(cmd, report) {
      if (cmd.hasGlobal('y') || cmd.hasGlobal('n')) return;
      // Only speak up when nobody can be there to answer the prompt.
      const { inReadLoop, piped, redirects } = cmd.shell;
      const unattended = inReadLoop || piped || cmd.hasGlobal('nostdin') || redirects.some((r) => r.op.startsWith('<'));
      const target = cmd.outputs.find((o) => o.isFile());
      if (unattended && target) report(cmd.word, `if ${target.url} exists, ffmpeg cannot ask here: it keeps the old file and still exits 0`, 'say -y (replace) or -n (keep)');
    },
  },
  {
    id: 'hevc-tag',
    severity: 'info',
    absence: true,
    summary: 'HEVC in MP4 without -tag:v hvc1',
    bad: 'ffmpeg -y -i in.mp4 -c:v libx265 -pix_fmt yuv420p out.mp4',
    good: 'ffmpeg -y -i in.mp4 -c:v libx265 -pix_fmt yuv420p -tag:v hvc1 out.mp4',
    check(cmd, report) {
      for (const out of cmd.outputs) {
        if (out.isMp4() && isX265(out.codec('v')) && !out.has('tag')) report(out.word, 'ffmpeg tags this HEVC stream hev1; QuickTime and other Apple software want hvc1', 'add -tag:v hvc1');
      }
    },
  },
  {
    id: 'gif-palette',
    severity: 'info',
    absence: true,
    summary: 'GIF made with the generic palette',
    bad: 'ffmpeg -y -t 1 -i in.mp4 out.gif',
    good: "ffmpeg -y -t 1 -i in.mp4 -filter_complex 'split[a][b];[a]palettegen[p];[b][p]paletteuse' out.gif",
    check(cmd, report) {
      for (const out of cmd.outputs) {
        if (out.format !== 'gif' || cmd.filtersFor(out).some((f) => /^palette/.test(f.name) || hasVariable(f.opt.value))) continue;
        report(out.word, 'without palettegen/paletteuse the GIF uses a fixed generic palette and loses colour detail', "use -filter_complex 'split[a][b];[a]palettegen[p];[b][p]paletteuse'");
      }
    },
  },
  {
    id: 'amix-volume',
    severity: 'info',
    summary: 'amix turns every input down by default',
    bad: 'ffmpeg -y -i music.mp3 -f lavfi -i anullsrc -filter_complex amix=inputs=2:duration=first out.wav',
    good: 'ffmpeg -y -i music.mp3 -f lavfi -i anullsrc -filter_complex amix=inputs=2:duration=first:normalize=0 out.wav',
    check(cmd, report) {
      for (const g of cmd.graphs) {
        for (const f of parseFilters(g.value)) {
          if (f.name === 'amix' && !/normalize=|weights=/.test(f.args) && !hasVariable(f.args)) report(g.word, 'amix scales its inputs down so the sum cannot clip; with two inputs each one loses about 6 dB', 'add normalize=0 if you set the levels yourself');
        }
      }
    },
  },
];

/** The unquoted filtergraph that ends this command, if there is one. */
function unquotedGraph(cmd) {
  const last = cmd.shell.words.at(-1);
  const opts = [...cmd.graphs, ...cmd.trailing.filter((o) => o.name === 'filter')];
  return opts.some((o) => o.valueWord === last) && !last.quoted && /[[=]/.test(last.value) ? last : null;
}

/** Width and height of the scale filter that decides the output size. */
function finalScale(cmd, out) {
  const filters = cmd.filtersFor(out);
  const at = filters.findLastIndex((f) => /^(scale|crop|pad|overlay|[hvx]stack|tile|zoompan|transpose|rotate|concat)$/.test(f.name));
  if (at < 0 || filters[at].name !== 'scale') return null;
  const args = filterArgs(filters[at].args, ['w', 'h']);
  if (args.force_divisible_by) return null;
  return { w: args.w ?? args.width ?? '', h: args.h ?? args.height ?? '', word: filters[at].opt.word };
}

function eachLoudnorm(cmd, visit) {
  for (const out of cmd.outputs) {
    // `-f null -` is the measuring pass.
    if (out.format === 'null' || out.url === '/dev/null') continue;
    for (const f of cmd.filtersFor(out)) if (f.name === 'loudnorm') visit(out, f);
  }
}
