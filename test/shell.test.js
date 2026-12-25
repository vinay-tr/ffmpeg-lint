import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFfmpeg } from '../src/ffmpeg.js';
import { filterArgs, parseFilters } from '../src/filters.js';
import { lint } from '../src/lint.js';
import { parseShell } from '../src/shell.js';

const words = (src) => parseShell(src).commands.map((c) => c.words.map((w) => w.value));
const count = (src) => lint(src).commands;

const WORDS = [
  ['quotes and escapes', `a 'b c' "d \\"e\\"" f\\ g $'h\\'i'`, [['a', 'b c', 'd "e"', 'f g', "h\\'i"]]],
  ['line continuation', 'a \\\n  b', [['a', 'b']]],
  ['operators', 'a && b || c; d | e &', [['a'], ['b'], ['c'], ['d'], ['e']]],
  ['comments', 'a # b\n# c\nd#e', [['a'], ['d#e']]],
  ['expansions stay verbatim', 'a "${x%.*}.mp4" $((1 + 2))', [['a', '${x%.*}.mp4', '$((1 + 2))']]],
  ['redirects are not words', 'a 2>&1 >out.txt <in.txt b &>/dev/null', [['a', 'b']]],
  ['heredoc bodies are skipped', 'a <<EOF b\nffmpeg -i x y\nEOF\nc', [['a', 'b'], ['c']]],
  ['indented heredoc', "a <<-'E'\n\tx\n\tE\nc", [['a'], ['c']]],
  ['keywords are peeled off', 'if ! a; then b; else c; fi', [['a'], ['b'], ['c']]],
  ['command substitution', 'x="$(a "b c")"', [['a', 'b c'], ['x=$(a "b c")']]],
  ['array literal', 'x=(a "b)" c); d', [['x=(a "b)" c)'], ['d']]],
];
for (const [name, src, expected] of WORDS) test(name, () => assert.deepEqual(words(src), expected));

test('unterminated input does not hang or throw', () => {
  for (const src of ["a 'b", 'a "b', 'a $(b', 'a ${b', 'a `b', 'a \\', 'a <<EOF\nb', 'a "$(', "a $'", '((', 'a <(b']) parseShell(src);
});

const CALLS = [
  ['ffmpeg -i a b', 1],
  ['/usr/local/bin/ffmpeg -i a b', 1],
  ['"$FFMPEG" -i a b', 1],
  ['${FFMPEG_BIN:-ffmpeg} -i a b', 1],
  ['LC_ALL=C sudo nice -n 5 ffmpeg -i a b', 1],
  ['find . -name "*.wav" -exec ffmpeg -i {} {}.mp3 \;', 1],
  ['ls | xargs -I{} ffmpeg -i {} {}.mp3', 1],
  ['x=$(ffmpeg -i a 2>&1 | grep Duration)', 1],
  ['for f in *; do ffmpeg -i "$f" b; done', 1],
  ['f() { ffmpeg -i a b; }', 1],
  ['ffprobe a', 0],
  ['apt-get install ffmpeg', 0],
  ['sudo apt-get install -y curl', 0],
  ['command -v ffmpeg', 0],
  ['echo "ffmpeg -i a b"', 0],
  ['find / -name ffmpeg', 0],
  ['if ! command -v ffmpeg >/dev/null; then exit 1; fi', 0],
];
for (const [src, n] of CALLS) test(`${n ? 'finds' : 'ignores'}: ${src}`, () => assert.equal(count(src), n));

test('splits options between inputs and outputs', () => {
  const cmd = parseFfmpeg(parseShell('ffmpeg -y -ss 1 -i a -t 2 -i b -c:v libx264 -an c.mp4 -vn d.mp3 -crf 1').commands[0]);
  assert.deepEqual(cmd.inputs.map((i) => [i.url, i.opts.map((o) => o.typed)]), [['a', ['-ss']], ['b', ['-t']]]);
  assert.deepEqual(cmd.outputs.map((o) => [o.url, o.opts.map((x) => x.typed)]), [['c.mp4', ['-c:v', '-an']], ['d.mp3', ['-vn']]]);
  assert.deepEqual(cmd.trailing.map((o) => o.typed), ['-crf']);
  assert.ok(cmd.hasGlobal('y'));
});

test('findings point at the right line and column', () => {
  const [f] = lint('#!/bin/sh\n\nffmpeg -i a.mp4 \\\n  -vf hflip \\\n  -c copy b.mkv\n', { only: ['copy-with-filter'] }).findings;
  assert.deepEqual([f.line, f.column], [4, 3]);
  const [g] = lint('echo hi\n  x=$(ffmpeg -i a.mp4 -vf hflip -c copy b.mkv)', { only: ['copy-with-filter'] }).findings;
  assert.deepEqual([g.line, g.column], [2, 23]);
});

test('parses filtergraphs', () => {
  const [a, b] = parseFilters("[0:v]drawtext=text='a,b;c':x=1[t];[t]scale=640:-2");
  assert.deepEqual([a.name, a.inputs, a.outputs], ['drawtext', ['0:v'], ['t']]);
  assert.deepEqual([b.name, b.args, b.inputs], ['scale', '640:-2', ['t']]);
  assert.equal(parseFilters('select=not(mod(n\\,10)),hflip').length, 2);
  assert.deepEqual(filterArgs('640:h=-2', ['w', 'h']), { w: '640', h: '-2' });
});
