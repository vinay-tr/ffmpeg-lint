import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lint, rules, SEVERITIES } from '../src/lint.js';

const hits = (id, command) => lint(command).findings.filter((f) => f.rule === id);

test('rule table is well formed', () => {
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  for (const r of rules) {
    assert.match(r.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(SEVERITIES.includes(r.severity), r.id);
    assert.ok(r.summary && r.bad && r.good, r.id);
  }
});

for (const rule of rules) {
  test(`${rule.id}: flags the bad command, accepts the fixed one`, () => {
    const [finding] = hits(rule.id, rule.bad);
    assert.ok(finding, rule.bad);
    assert.ok(finding.message && finding.fix && finding.line === 1 && finding.column > 0);
    assert.deepEqual(hits(rule.id, rule.good), [], rule.good);
  });
}

// [rule, command that must be flagged]
const FLAGGED = [
  ['copy-with-filter', 'ffmpeg -i a.mp4 -af volume=2 -acodec copy b.mp4'],
  ['copy-with-filter', "ffmpeg -i a.mp4 -filter_complex '[0:v]negate[v]' -map '[v]' -c copy b.mp4"],
  ['odd-dimensions', 'ffmpeg -i a.mp4 -s 1281x720 b.mp4'],
  ['odd-dimensions', 'ffmpeg -i a.mp4 -vf fps=30,scale=w=641:h=360,setsar=1 -c:v libx265 b.mp4'],
  ['scale-auto-odd', 'ffmpeg -i a.mp4 -vf scale=-1:720 b.mp4'],
  ['input-is-output', 'ffmpeg -i "$f" -c copy "$f"'],
  ['input-is-output', 'ffmpeg -i ./a.mp4 -c copy a.mp4'],
  ['container-codec', 'ffmpeg -i a.mkv -c:v libx264 -c:a libopus b.webm'],
  ['container-codec', 'ffmpeg -i a.mkv -c:a aac b.mp3'],
  ['misplaced-option', 'ffmpeg -vf scale=100:100 -i a.mp4 b.mp4'],
  ['misplaced-option', 'ffmpeg -c:v libx264 -i a.mp4 b.mp4'],
  ['misplaced-option', 'ffmpeg -i a.mp4 -stream_loop 2 b.mp4'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 -c copy outfile'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 -'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 pipe:1'],
  ['unknown-output-format', 'ffmpeg -f mp4 -i in -f matroska - dir.v1/out'],
  ['mp4-to-pipe', 'ffmpeg -i a.mkv -f mp4 pipe:1'],
  ['multi-input-no-map', 'ffmpeg -i a.mp4 -i b.mp4 c.mp4'],
  ['to-after-seek', 'ffmpeg -ss 00:01:00 -i a.mp4 -to 00:02:00 -c copy b.mp4'],
  ['stdin-in-read-loop', 'find . | while IFS= read -r f\ndo\n  if true; then\n    ffmpeg -i "$f" "$f.mp3"\n  fi\ndone'],
  ['stdin-in-read-loop', 'while read f; do x=$(ffmpeg -i "$f" b.mp3); done < list'],
  ['endless-loop-input', 'ffmpeg -loop 1 -i a.png -shortest b.mp4'],
  ['endless-loop-input', 'ffmpeg -stream_loop -1 -i a.mp4 b.mp4'],
  ['ignored-with-copy', 'ffmpeg -i a.mp4 -c:a copy -b:a 128k b.mp4'],
  ['repeated-filter', 'ffmpeg -i a.mp4 -vf negate -filter:v hflip b.mp4'],
  ['overwrite', 'ffmpeg -i a.mp4 b.mp4 -y'],
  ['no-overwrite-policy', 'ffmpeg -nostdin -i a.mp4 b.mp4'],
  ['crf-and-bitrate', 'ffmpeg -i a.mp4 -crf 20 -vb 2M b.mp4'],
];
for (const [id, command] of FLAGGED) {
  test(`${id} flags: ${command.replaceAll('\n', ' ')}`, () => assert.ok(hits(id, command).length));
}

// [rule, legitimate command that must stay quiet]
const ALLOWED = [
  ['copy-with-filter', 'ffmpeg -i a.mp4 -vf hflip -c:v libx264 -c:a copy b.mp4'],
  ['copy-with-filter', 'ffmpeg -i a.mp4 -c copy -c:v libx264 -vf hflip b.mp4'],
  ['copy-with-filter', "ffmpeg -i a.mp4 -filter_complex '[0:a]volume=2[a]' -map 0:v -map '[a]' -c:v copy b.mp4"],
  ['odd-dimensions', 'ffmpeg -i a.mp4 -vf scale=641:361,pad=642:362 b.mp4'],
  ['odd-dimensions', 'ffmpeg -i a.mp4 -vf scale=641:361 b.png'],
  ['odd-dimensions', 'ffmpeg -i a.mp4 -vf scale=1280:-2 b.mp4'],
  ['scale-auto-odd', 'ffmpeg -i a.mp4 -vf scale=1280:-1:force_divisible_by=2 b.mp4'],
  ['scale-auto-odd', 'ffmpeg -i a.mp4 -vf scale=320:-1 b.gif'],
  ['scale-auto-odd', 'ffmpeg -i a.mp4 -c:v libvpx-vp9 -vf scale=320:-1 b.webm'],
  ['input-is-output', 'ffmpeg -i "$(pick)" "$(pick)"'],
  ['container-codec', 'ffmpeg -i a.webm -c copy b.webm'],
  ['container-codec', 'ffmpeg -i a.mp3 -c copy b.mp3'],
  ['unmapped-filter-output', "ffmpeg -i a.mp4 -filter_complex '[0:v]split[a][b];[a][b]hstack' b.mp4"],
  ['misplaced-option', 'ffmpeg -c:v h264_cuvid -r 25 -i a.mp4 b.mp4'],
  ['misplaced-option', 'ffmpeg -c:a libopus -i a.webm b.wav'],
  ['misplaced-option', 'ffmpeg -i a.mp4 -crf 20 b.mp4 -crf 30 c.mp4'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 -f matroska -'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 -f mpegts pipe:1'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 -f mp4 outfile'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 "$out"'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 out.$ext'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 rtmp://example.com/live/stream'],
  ['unknown-output-format', 'ffmpeg -i in.mp4 out.mkv'],
  ['mp4-to-pipe', 'ffmpeg -i a.mkv -f matroska -'],
  ['missing-pix-fmt', 'ffmpeg -i a.mov -vf scale=100:100,format=yuv420p b.mp4'],
  ['missing-pix-fmt', "ffmpeg -i a.mp4 -i logo.png -filter_complex 'overlay=5:5' b.mp4"],
  ['missing-pix-fmt', 'ffmpeg -i a.mov -c:v copy b.mp4'],
  ['missing-pix-fmt', 'ffmpeg -i a.mp3 b.m4a'],
  ['multi-input-no-map', 'ffmpeg -loop 1 -i cover.png -i a.mp3 -shortest b.mp4'],
  ['multi-input-no-map', 'ffmpeg -i a.mp4 -i a.srt -c copy -c:s mov_text b.mp4'],
  ['remux-drops-streams', 'ffmpeg -i a.mkv -map 0 -c copy b.mkv'],
  ['subtitles-in-mp4', 'ffmpeg -i a.mkv -map 0 -map -0:s -c copy b.mp4'],
  ['to-after-seek', 'ffmpeg -copyts -ss 10 -i a.mp4 -to 20 b.mp4'],
  ['loudnorm-single-pass', 'ffmpeg -i a.wav -af loudnorm=print_format=json -f null -'],
  ['loudnorm-sample-rate', 'ffmpeg -i a.wav -af loudnorm,aresample=48000 b.wav'],
  ['stdin-in-read-loop', 'while read -r f; do ffmpeg -i "$f" b.mp3 </dev/null; done'],
  ['stdin-in-read-loop', 'while read -r -u 3 f; do ffmpeg -i "$f" b.mp3; done 3< list'],
  ['stdin-in-read-loop', 'while read -r f <&3; do ffmpeg -i "$f" b.mp3; done 3< list'],
  ['stdin-in-read-loop', 'while read -r f; do :; done < list\nffmpeg -i a b.mp3'],
  ['stdin-in-read-loop', 'for f in *.wav; do ffmpeg -i "$f" b.mp3; done'],
  ['endless-loop-input', 'ffmpeg -loop 1 -t 5 -i a.png b.mp4'],
  ['endless-loop-input', 'ffmpeg -i a.mp4 -loop 0 b.gif'],
  ['image-sequence-rate', 'ffmpeg -framerate 10 -i %03d.png -r 30 b.mp4'],
  ['ignored-with-copy', 'ffmpeg -i a.mp4 -c:v copy -c:a aac -b:a 128k -ar 48000 b.mp4'],
  ['crf-and-bitrate', 'ffmpeg -i a.mp4 -c:v libvpx-vp9 -crf 30 -b:v 2M b.webm'],
  ['crf-and-bitrate', 'ffmpeg -i a.mp4 -crf 23 -b:a 128k b.mp4'],
  ['qscale-with-x264', 'ffmpeg -i a.mp4 -c:v mpeg4 -q:v 3 b.mp4'],
  ['single-image-output', 'ffmpeg -i a.mp4 f%03d.png'],
  ['single-image-output', 'ffmpeg -i a.png b.jpg'],
  ['slow-output-seek', 'ffmpeg -ss 50 -i a.mp4 -ss 10 b.mp4'],
  ['slow-output-seek', 'ffmpeg -i a.mp4 -ss 0 -t 5 b.mp4'],
  ['slow-output-seek', 'ffmpeg -i a.mp4 -ss 9 -vf subtitles=a.srt b.mp4'],
  ['missing-faststart', 'ffmpeg -i a.mp4 -movflags "$FLAGS" b.mp4'],
  ['overwrite', 'ffmpeg -y -i a.mp4 -f null -'],
  ['no-overwrite-policy', 'ffmpeg -i a.mp4 b.mp4'],
  ['gif-palette', "ffmpeg -i a.mp4 -i p.png -lavfi paletteuse b.gif"],
];
for (const [id, command] of ALLOWED) {
  test(`${id} stays quiet: ${command.replaceAll('\n', ' ')}`, () => assert.deepEqual(hits(id, command), []));
}

test('options hidden in a variable silence rules about missing options', () => {
  for (const args of ['$OPTS', '"${opts[@]}"', '"$@"', '${CRF:+-crf $CRF}']) {
    const { findings } = lint(`ffmpeg -i a.png ${args} b.mp4`);
    assert.deepEqual(findings, [], args);
  }
  // ... but not rules about what is plainly there.
  assert.equal(hits('odd-dimensions', 'ffmpeg -i a.mp4 $OPTS -vf scale=641:360 b.mp4').length, 1);
});

test('RGB input raises missing-pix-fmt from info to warning', () => {
  assert.equal(hits('missing-pix-fmt', 'ffmpeg -i a.mp4 b.mp4')[0].severity, 'info');
  assert.equal(hits('missing-pix-fmt', 'ffmpeg -i a.jpg b.mp4')[0].severity, 'info');
  assert.equal(hits('missing-pix-fmt', 'ffmpeg -i %03d.png b.mp4')[0].severity, 'warning');
});
