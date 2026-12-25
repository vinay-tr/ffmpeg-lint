// Turns the words of a shell command into ffmpeg's own view of the world:
// global options, inputs with their options, outputs with their options.

import { parseFilters } from './filters.js';

// Options that take no argument. Checked against ffmpeg 9.0.1; everything else,
// including private codec/muxer options, consumes the next word.
const FLAGS = new Set(('y n hide_banner ignore_unknown copy_unknown recast_media benchmark benchmark_all stdin stats dump hex ' +
  'copyts start_at_zero xerror auto_conversion_filters debug_ts vstats report bitexact accurate_seek re find_stream_info ' +
  'shortest copyinkf vn an sn dn display_hflip display_vflip force_fps autorotate autoscale fix_sub_duration ' +
  'fix_sub_duration_heartbeat print_graphs psnr intra deinterlace sameq newaudio qphist version buildconf formats muxers ' +
  'demuxers devices codecs decoders encoders bsfs protocols filters pix_fmts layouts sample_fmts dispositions colors ' +
  'hwaccels L license').split(' '));

const GLOBAL = new Set(['y', 'n', 'hide_banner', 'stdin', 'nostdin', 'stats', 'nostats', 'loglevel', 'v', 'report',
  'filter_complex', 'progress', 'benchmark', 'copyts', 'xerror', 'init_hw_device', 'filter_hw_device', 'stats_period']);

const ALIASES = {
  vcodec: 'c:v', acodec: 'c:a', scodec: 'c:s', dcodec: 'c:d', codec: 'c',
  vf: 'filter:v', af: 'filter:a', lavfi: 'filter_complex',
  vframes: 'frames:v', aframes: 'frames:a', dframes: 'frames:d',
  ab: 'b:a', vb: 'b:v', qscale: 'q', aq: 'q:a', vtag: 'tag:v', atag: 'tag:a', stag: 'tag:s',
};

const WRAPPERS = new Set(['sudo', 'nice', 'ionice', 'nohup', 'time', 'timeout', 'env', 'exec', 'command', 'xargs', 'parallel', 'stdbuf', 'find', 'if']);

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'bmp', 'webp', 'tif', 'tiff', 'tga']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'oga', 'wma', 'ac3', 'aif', 'aiff']);

export const extension = (url) => /\.([a-z0-9]+)$/i.exec(url)?.[1].toLowerCase() ?? '';
export const isImage = (url) => IMAGE.has(extension(url));
export const isAudio = (url) => AUDIO.has(extension(url));
export const isPipe = (url) => url === '-' || /^pipe:/.test(url);

function option(word, value) {
  const typed = word.value.replace(/^--?/, '');
  const colon = typed.indexOf(':');
  let name = colon < 0 ? typed : typed.slice(0, colon);
  let spec = colon < 0 ? '' : typed.slice(colon + 1);
  const alias = ALIASES[name];
  if (alias) {
    const [base, type = ''] = alias.split(':');
    name = base;
    spec = type || spec;
  }
  return { name, spec, typed: `-${typed}`, value: value?.value ?? '', valueWord: value, word };
}

/** One input or output file plus the options that apply to it. */
class File {
  constructor(word, opts) {
    this.word = word;
    this.url = word.value;
    this.opts = opts;
  }

  all(name) {
    return this.opts.filter((o) => o.name === name);
  }

  get(name) {
    return this.all(name).at(-1);
  }

  has(...names) {
    return names.some((n) => this.get(n));
  }

  /** Last option that covers a whole stream type, e.g. forType('c', 'v'). */
  forType(name, type) {
    return this.all(name).filter((o) => o.spec === '' || o.spec.toLowerCase() === type).at(-1);
  }

  codec(type) {
    return this.forType('c', type)?.value;
  }

  get format() {
    return this.get('f')?.value ?? extension(this.url);
  }

  isMp4() {
    return ['mp4', 'm4v', 'mov', 'ipod'].includes(this.format);
  }

  /** False when the output clearly carries no video. */
  hasVideo() {
    const maps = this.all('map').map((o) => o.value).filter((v) => !v.startsWith('-'));
    if (maps.length && maps.every((m) => /^\d+:[as](:|$)/.test(m))) return false;
    return !this.has('vn') && !isAudio(this.url) && this.format !== 'null';
  }

  hasAudio() {
    return !this.has('an') && !isImage(this.url) && this.format !== 'gif';
  }

  isFile() {
    return !isPipe(this.url) && !/^\w+:\/\//.test(this.url) && !/^\/dev\//.test(this.url) && !['null', 'tee'].includes(this.format);
  }
}

/** Index of the word that is ffmpeg itself, or -1. */
function findFfmpeg(words) {
  const isFfmpeg = (w) =>
    /(^|\/)ffmpeg(\.exe)?$/i.test(w.value) || /^\$\{?\w*ffmpeg\w*(:-[^}]*)?\}?$/i.test(w.value);
  let i = 0;
  while (i < words.length && /^\w+=/.test(words[i].value)) i++;
  if (i >= words.length) return -1;
  if (isFfmpeg(words[i])) return i;
  if (!WRAPPERS.has(words[i].value.split('/').pop())) return -1;
  if (words[i].value === 'command' && /^-[vV]$/.test(words[i + 1]?.value ?? '')) return -1;
  // `find . -name ffmpeg` is not a call; `find ... -exec ffmpeg` is.
  if (words[i].value === 'find') {
    return words.findIndex((w, k) => k > i && /^-(exec|execdir|ok)$/.test(words[k - 1].value) && isFfmpeg(w));
  }
  return words.findIndex((w, k) => k > i && isFfmpeg(w));
}

/** Returns null when the shell command does not call ffmpeg. */
export function parseFfmpeg(command) {
  const at = findFfmpeg(command.words);
  if (at < 0) return null;
  let args = command.words.slice(at + 1);
  const viaFind = command.words.slice(0, at).some((w) => /^-(exec|execdir|ok)$/.test(w.value));
  if (viaFind && /^[;+]$/.test(args.at(-1)?.value ?? '')) args = args.slice(0, -1);

  const cmd = { shell: command, word: command.words[at], global: [], inputs: [], outputs: [], trailing: [], opaque: false };
  let pending = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    // $OPTS or "${args[@]}" could be any number of options, so rules about
    // something being *missing* must stay quiet for this command.
    const many = /(\[@\]|^\$@)/.test(w.value);
    if (w.splits && w.value.startsWith('$') && (many || i < args.length - 1)) {
      cmd.opaque = true;
      continue;
    }
    if (!w.value.startsWith('-') || w.value === '-') {
      cmd.outputs.push(new File(w, pending));
      pending = [];
      continue;
    }
    const probe = option(w);
    const isFlag = FLAGS.has(probe.name) || (probe.name.startsWith('no') && FLAGS.has(probe.name.slice(2)));
    const opt = isFlag ? probe : option(w, args[++i]);
    if (opt.name === 'i') {
      if (opt.valueWord) cmd.inputs.push(new File(opt.valueWord, pending));
      pending = [];
    } else if (GLOBAL.has(opt.name)) cmd.global.push(opt);
    else pending.push(opt);
  }
  cmd.trailing = pending;
  cmd.hasGlobal = (name) => cmd.global.some((o) => o.name === name);
  cmd.graphs = cmd.global.filter((o) => o.name === 'filter_complex');

  /** Every parsed filter that can reach `output`, with the option it came from. */
  cmd.filtersFor = (output) =>
    [...output.all('filter'), ...cmd.graphs].flatMap((opt) => parseFilters(opt.value).map((f) => ({ ...f, opt })));
  return cmd;
}
