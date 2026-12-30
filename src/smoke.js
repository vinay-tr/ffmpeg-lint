// Proves the rule table against a real ffmpeg. For every rule the bad command
// must show the problem the message describes, and the good one must not.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lint } from './lint.js';
import {
  AUDIO_ENCODE_OPTIONS, ENCODER_ONLY, INPUT_ONLY, OUTPUT_ONLY, REMOVED_ENCODERS, REMOVED_OPTIONS, RGB_IMAGES, rules, VIDEO_ENCODE_OPTIONS,
} from './rules.js';

const FIXTURES = [
  '-f lavfi -i testsrc2=s=320x240:r=25:d=10 -f lavfi -i sine=440:d=10 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac in.mp4',
  '-f lavfi -i testsrc2=s=320x240:r=25:d=10 -f lavfi -i sine=660:d=10 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac in2.mp4',
  '-f lavfi -i sine=880:d=4 music.mp3',
  '-f lavfi -i testsrc2=s=320x240:r=25 -frames:v 50 frame%03d.png',
  '-f lavfi -i testsrc2=s=320x240 -frames:v 1 img.png',
];
const SRT = '1\n00:00:00,000 --> 00:00:02,000\nhello\n';

const SAMPLE_VALUES = {
  crf: '23', preset: 'fast', tune: 'film', movflags: '+faststart', map: '0', filter: 'null', pix_fmt: 'yuv420p', b: '1M',
  frames: '5', g: '25', fps_mode: 'cfr', q: '3', metadata: 'a=b', fs: '1M', pass: '1', stream_loop: '1', readrate: '1',
  hwaccel: 'auto', itsoffset: '1', sseof: '-2', r: '5', s: '100x100', ar: '8000', ac: '2', vsync: 'cfr', map_channel: '0.1.0',
  vbsf: 'null', absf: 'null', filter_script: 'x', filter_complex_script: 'x', vol: '100', vdt: '1', adrift_threshold: '1',
};
const arg = (name, spec = '') => `-${name}${spec}${name in SAMPLE_VALUES ? ` ${SAMPLE_VALUES[name]}` : ''}`;

/** ffmpeg fails on the bad command and succeeds on the good one. */
const fails = (pattern) => (bad, good) =>
  [bad.code !== 0 && pattern.test(bad.log) && good.code === 0, `bad exits ${bad.code}, good exits ${good.code}`];

/** Compares one number taken from both runs. */
const compare = (label, read, holds) => (bad, good) => {
  const [b, g] = [read(bad), read(good)];
  return [bad.code === 0 && good.code === 0 && holds(b, g), `${label}: bad ${b}, good ${g}`];
};
const near = (a, b, tolerance = 0.3) => Math.abs(a - b) <= tolerance;

const duration = (r) => Number(/Duration: \d+:(\d+):([\d.]+)/.exec(r.info)?.slice(1).reduce((m, s) => m * 60 + Number(s), 0));
const video = (r) => /Video: (.*)/.exec(r.info)?.[1] ?? 'none';
const sampleRate = (r) => Number(/(\d+) Hz/.exec(r.info)?.[1]);
const demuxed = (r) => Number(/Total: (\d+) packets .*demuxed/.exec(r.log)?.[1]);

/** One thread, because threaded x264 output is not always bit-identical between runs. */
const x264Hashes = (run, ...options) =>
  options.map((o) => run(`ffmpeg -y -i in.mp4 -an -c:v libx264 -threads 1 -pix_fmt yuv420p ${o} out.mp4`).videoHash() || `failed: ${o}`);

const PROOFS = {
  'copy-with-filter': fails(/streamcopy cannot be used together/),
  'odd-dimensions': fails(/not divisible by 2/),
  'scale-auto-odd': fails(/not divisible by 2/),
  'input-is-output': fails(/same as Input/),
  'container-codec': fails(/Only VP8 or VP9 or AV1/),
  'unmapped-filter-output': fails(/unconnected/),
  'misplaced-option': fails(/not a decoding option/),
  'removed-option': fails(/Unrecognized option 'vsync'/),
  'removed-encoder': fails(/Unknown encoder/),
  'unknown-output-format': fails(/Unable to choose an output format/),
  'mp4-to-pipe': fails(/non seekable output/),
  'unquoted-filtergraph': fails(/unconnected|command not found/),
  'subtitles-in-mp4': fails(/codec not currently supported in container/),
  'single-image-output': fails(/Cannot write more than one file/),
  'concat-protocol-mp4': compare('seconds', duration, (b, g) => near(b, 10) && near(g, 20)),
  'missing-pix-fmt': compare('video', (r) => /yuv\d+p/.exec(video(r))?.[0], (b, g) => b === 'yuv444p' && g === 'yuv420p'),
  'multi-input-no-map': compare('seconds of audio', (r) => r.audioSeconds(), (b, g) => near(b, 10) && near(g, 4)),
  'remux-drops-streams': compare('streams', (r) => r.info.match(/Stream #/g).length, (b, g) => b === 3 && g === 4),
  'to-after-seek': compare('seconds', duration, (b, g) => near(b, 5) && near(g, 2)),
  'loudnorm-single-pass': compare('mode', (r) => /Normalization Type:\s+(\w+)/.exec(r.log)?.[1], (b, g) => b === 'Dynamic' && g === 'Linear'),
  'loudnorm-sample-rate': compare('Hz', sampleRate, (b, g) => b === 192000 && g === 48000),
  'stdin-in-read-loop': compare('lines seen by the loop', (r) => JSON.stringify(r.read('seen.txt')), (b, g) => b !== g && g === '"aaa\\nbbb\\nccc\\n"'),
  'endless-loop-input': (bad, good) => [bad.code === 124 && good.code === 0 && duration(good) < 10,
    `bad killed after 4s (exit ${bad.code}), good ends by itself at ${duration(good)}s`],
  'trailing-options': compare('bytes', (r) => r.size, (b, g) => b > g * 1.2),
  'image-sequence-rate': compare('seconds for 50 images at 10 fps', duration, (b, g) => b < 3 && near(g, 5)),
  'repeated-filter': compare('size', (r) => /\d{3,}x\d{3,}/.exec(video(r))?.[0], (b, g) => b === '320x240' && g === '160x120'),
  'ignored-with-copy': compare('video', (r) => `${/\d{3,}x\d{3,}/.exec(video(r))?.[0]} ${/[\d.]+ fps/.exec(video(r))?.[0]}`,
    (b, g) => b === '320x240 25 fps' && g === '160x120 10 fps'),
  'crf-and-bitrate': (bad, good, run) => {
    const [both, crf] = x264Hashes(run, '-crf 30 -b:v 5M', '-crf 30');
    const [both265, crf265] = ['-crf 30 -b:v 5M', '-crf 30'].map((o) =>
      run(`ffmpeg -y -t 1 -i in.mp4 -an -c:v libx265 -x265-params pools=1:frame-threads=1 -pix_fmt yuv420p ${o} out.mp4`).videoHash() || `failed: ${o}`);
    return [bad.code === 0 && good.code === 0 && both === crf && both265 === crf265,
      `video hash with and without -b:v 5M: x264 ${both} ${crf}, x265 ${both265} ${crf265}`];
  },
  'qscale-with-x264': (bad, good, run) => {
    const [q, none, crf] = x264Hashes(run, '-q:v 31', '', '-crf 31');
    return [bad.code === 0 && good.code === 0 && q === none && crf !== none, `video hash: -q:v 31 ${q}, no option ${none}, -crf 31 ${crf}`];
  },
  'slow-output-seek': compare('packets read', demuxed, (b, g) => g > 0 && b > g * 3),
  'copy-cut-keyframe': compare('frames for a 2 s cut', (r) => r.frames(), (b, g) => b > 60 && near(g, 50, 1)),
  'missing-faststart': compare('index before media data', (r) => r.bytes.indexOf('moov') < r.bytes.indexOf('mdat'), (b, g) => !b && g),
  overwrite: compare('old file replaced', (r) => !r.bytes.equals(r.bytesOf('music.mp3')), (b, g) => b && !g),
  'no-overwrite-policy': compare('old file replaced, exit 0', (r) => !r.bytes.equals(r.bytesOf('music.mp3')), (b, g) => !b && g),
  'hevc-tag': compare('tag', (r) => /hev1|hvc1/.exec(video(r))?.[0], (b, g) => b === 'hev1' && g === 'hvc1'),
  'gif-palette': compare('PSNR dB against the source', (r) => r.psnr(), (b, g) => g > b + 1),
  'amix-volume': compare('mean dB', (r) => r.meanVolume(), (b, g) => near(g - b, 6)),
};

/** Table-driven rules get every table entry tried, not just the headline example. */
const encoderSpec = (codec) => (/mp3|aac/.test(codec) ? ':a' : ':v');
const optionSpec = (name) => (['filter', 'b', 'frames', 'q'].includes(name) ? ':v' : '');
const VARIANTS = {
  'odd-dimensions': [
    'ffmpeg -y -i in.mp4 -s 201x101 out.mp4',
    'ffmpeg -y -i in.mp4 -vf scale=201:101 -c:v libx265 out.mp4',
  ],
  'copy-with-filter': [
    'ffmpeg -y -i in.mp4 -af volume=0.5 -c:a copy out.mp4',
    "ffmpeg -y -i in.mp4 -filter_complex '[0:v]hue=s=0[v]' -map '[v]' -c copy out.mp4",
  ],
  'container-codec': [
    'ffmpeg -y -i in.mp4 -c:v libx264 -c:a libopus out.webm',
    'ffmpeg -y -i in.mp4 -c:v libvpx-vp9 -deadline realtime -t 1 -c:a aac out.webm',
    'ffmpeg -y -i in.mp4 -vn -c:a aac out.mp3',
    'ffmpeg -y -i in.mp4 -vn -c:a copy out.mp3',
  ],
  'misplaced-option': [
    ...OUTPUT_ONLY.map((name) => `ffmpeg -y ${arg(name, optionSpec(name))} -i in.mp4 out.mp4`),
    ...ENCODER_ONLY.map((codec) => `ffmpeg -y -c${encoderSpec(codec)} ${codec} -i in.mp4 out.mp4`),
    ...INPUT_ONLY.map((name) => `ffmpeg -y -i in.mp4 ${arg(name)} out.mp4`),
  ],
  'removed-option': Object.keys(REMOVED_OPTIONS).map((name) => `ffmpeg -y -i in.mp4 ${arg(name)} -t 1 out.mp4`),
  'removed-encoder': Object.keys(REMOVED_ENCODERS).map((codec) => `ffmpeg -y -i in.mp4 -c:a ${codec} out.mp4`),
};

/** Options that must leave the copied frames alone. */
const COPY_VARIANTS = [
  ...VIDEO_ENCODE_OPTIONS.map((name) => arg(name, ['b', 'q'].includes(name) ? ':v' : '')),
  ...AUDIO_ENCODE_OPTIONS.map((name) => arg(name, ['b', 'q'].includes(name) ? ':a' : '')),
];

export function smoke({ ffmpeg, only = [], disable = [], log, fail }) {
  const binary = ffmpeg.includes('/') ? resolve(ffmpeg) : ffmpeg;
  const probe = spawnSync(binary, ['-hide_banner', '-version'], { encoding: 'utf8' });
  if (probe.status !== 0) return fail(`cannot run "${ffmpeg}"; point --ffmpeg at a binary`);
  log(probe.stdout.split('\n')[0].replace(/ Copyright.*/, ''));

  const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-lint-smoke-'));
  try {
    const path = join(dir, 'bin');
    const sh = (script, encoding = 'utf8') =>
      spawnSync('bash', ['-o', 'pipefail', '-c', script], {
        cwd: dir, encoding, input: '', maxBuffer: 1 << 28, env: { ...process.env, PATH: `${path}:${process.env.PATH}`, AV_LOG_FORCE_NOCOLOR: '1' },
      });
    spawnSync('mkdir', [path]);
    symlinkSync(ffmpeg.includes('/') ? binary : spawnSync('sh', ['-c', 'command -v "$1"', 'sh', binary], { encoding: 'utf8' }).stdout.trim(), join(path, 'ffmpeg'));

    const setup = [
      ...FIXTURES.map((f) => `ffmpeg -v error -y ${f}`),
      `printf '${SRT.replaceAll('\n', '\\n').replaceAll('%', '%%')}' > s.srt`,
      'ffmpeg -v error -y -i in.mp4 -i music.mp3 -i s.srt -map 0 -map 1 -map 2 -c copy -c:s srt multi.mkv',
      'cp in.mp4 in.orig',
    ].join(' && ');
    const made = sh(setup);
    if (made.status !== 0) return fail(`could not build the test clips:\n${made.stderr}`);

    const run = (command) => {
      sh('rm -f out.* seen.txt list.txt; cp in.orig in.mp4');
      const r = sh(command);
      const name = /\bout\.\w+/.exec(command)?.[0] ?? 'out.mp4';
      const file = join(dir, name);
      const exists = existsSync(file);
      const probeLog = (args) => sh(`ffmpeg -hide_banner -nostdin ${args}`).stderr;
      // Measured now, because the next command overwrites the file.
      const once = (fn) => {
        let value;
        return () => (value ??= fn());
      };
      const kept = `kept${++run.count}.${name.split('.')[1]}`;
      if (exists) sh(`cp ${name} ${kept}`);
      return {
        code: r.status,
        log: r.stderr,
        size: exists ? statSync(file).size : 0,
        bytes: exists ? readFileSync(file) : Buffer.alloc(0),
        info: exists ? probeLog(`-i ${name}`) : '',
        seen: existsSync(join(dir, 'seen.txt')) ? readFileSync(join(dir, 'seen.txt'), 'utf8') : '',
        read() {
          return this.seen;
        },
        bytesOf: (f) => readFileSync(join(dir, f)),
        frames: once(() => (sh(`ffmpeg -v error -nostdin -i ${kept} -map 0:v -c copy -f framecrc -`).stdout.match(/^0,/gm) ?? []).length),
        videoHash: once(() => sh(`ffmpeg -v error -nostdin -i ${kept} -map 0:v -c copy -f md5 -`).stdout.trim().slice(4, 12)),
        audioSeconds: once(() => {
          const pcm = sh(`ffmpeg -v error -nostdin -i ${kept} -map 0:a -ac 1 -ar 8000 -f s16le -`, 'buffer').stdout;
          return Number((pcm.length / 16000).toFixed(2));
        }),
        psnr: once(() => Number(/average:([\d.]+)/.exec(probeLog(`-i ${kept} -t 1 -i in.mp4 -lavfi '[0:v]format=yuv420p[a];[a][1:v]psnr' -f null -`))?.[1])),
        meanVolume: once(() => Number(/mean_volume: (-?[\d.]+)/.exec(probeLog(`-i ${kept} -af volumedetect -f null -`))?.[1])),
      };
    };
    run.count = 0;

    let passed = 0;
    const selected = rules.filter((r) => !disable.includes(r.id) && (!only.length || only.includes(r.id)));
    for (const rule of selected) {
      const problems = [];
      const hits = (command) => lint(command).findings.some((f) => f.rule === rule.id);
      if (!hits(rule.bad)) problems.push('linter misses the bad command');
      if (hits(rule.good)) problems.push('linter flags the good command');

      const [ok, detail] = PROOFS[rule.id]?.(run(rule.bad), run(rule.good), run) ?? [false, 'no proof'];
      if (!ok) problems.push('ffmpeg does not behave as described');

      const variants = VARIANTS[rule.id] ?? [];
      for (const command of variants) {
        if (!hits(command)) problems.push(`linter misses: ${command}`);
        if (run(command).code === 0) problems.push(`ffmpeg accepts: ${command}`);
      }
      let extra = variants.length;
      if (rule.id === 'ignored-with-copy') {
        const packets = (opts) => {
          const out = sh(`ffmpeg -v error -nostdin -i in.mp4 -c copy ${opts} -f framemd5 -`).stdout;
          // -r may shift timestamps, so there only the video payloads are compared.
          return /^-r /.test(opts) ? payloads(out) : out;
        };
        const payloads = (out) => [...out.matchAll(/^0,.*, *(\w+)$/gm)].map((m) => m[1]).join();
        const plain = packets('');
        for (const opts of COPY_VARIANTS) {
          if (!hits(`ffmpeg -y -i in.mp4 -c copy ${opts} out.mp4`)) problems.push(`linter misses: ${opts}`);
          if (!plain || packets(opts) !== (/^-r /.test(opts) ? payloads(plain) : plain)) problems.push(`changes the copy: ${opts}`);
        }
        extra += COPY_VARIANTS.length;
      }

      if (rule.id === 'missing-pix-fmt') {
        for (const ext of RGB_IMAGES) {
          const out = run(`ffmpeg -y -i img.png -frames:v 1 still.${ext} && ffmpeg -y -i still.${ext} -c:v libx264 out.mp4`);
          if (!/yuv444p/.test(video(out))) problems.push(`${ext} input does not become yuv444p`);
        }
        extra += RGB_IMAGES.length;
      }

      if (!problems.length) passed++;
      log(`${problems.length ? 'FAIL' : 'ok  '} ${rule.id.padEnd(24)}${detail}${extra ? `; ${extra} variants` : ''}`);
      for (const p of problems) log(`       ${p}`);
    }
    log(`${passed}/${selected.length} rules proven`);
    return passed === selected.length ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
