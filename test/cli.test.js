import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rules } from '../src/lint.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (args, input = '') => spawnSync(process.execPath, ['bin/ffmpeg-lint.js', ...args], { cwd: root, encoding: 'utf8', input });

const BAD = 'ffmpeg -i a.mp4 -vf hflip -c copy b.mkv';
const INFO = 'ffmpeg -y -i a.mkv -map 0 -c copy b.mkv';

const EXITS = [
  ['clean command', ['-c', 'ffmpeg -i a.mkv -map 0 -c copy b.mkv'], 0],
  ['error finding', ['-c', BAD], 1],
  ['info finding, default threshold', ['-c', INFO], 0],
  ['info finding, --fail-on info', ['--fail-on', 'info', '-c', INFO], 1],
  ['error finding, --fail-on never', ['--fail-on', 'never', '-c', BAD], 0],
  ['disabled rule', ['--disable', 'copy-with-filter', '-c', BAD], 0],
  ['only another rule', ['--only', 'overwrite', '-c', BAD], 0],
  ['no input', [], 2],
  ['missing file', ['nope.sh'], 2],
  ['unknown option', ['--nope'], 2],
  ['unknown rule', ['--disable', 'nope', '-c', BAD], 2],
  ['unknown format', ['-f', 'xml', '-c', BAD], 2],
  ['unknown threshold', ['--fail-on', 'bad', '-c', BAD], 2],
  ['smoke without ffmpeg', ['--smoke', '--ffmpeg', '/nonexistent/ffmpeg'], 2],
  ['help', ['--help'], 0],
  ['version', ['--version'], 0],
  ['list rules', ['--list-rules'], 0],
];
for (const [name, args, code] of EXITS) test(`exit ${code}: ${name}`, () => assert.equal(cli(args).status, code));

test('json output', () => {
  const out = JSON.parse(cli(['-f', 'json', '-'], `\n${BAD}\n`).stdout);
  assert.equal(out.commands, 1);
  assert.equal(out.counts.error, 1);
  const f = out.findings.find((x) => x.rule === 'copy-with-filter');
  assert.deepEqual([f.file, f.line, f.column, f.severity], ['<stdin>', 2, 17, 'error']);
});

test('text output is clickable and --quiet hides info', () => {
  assert.match(cli(['-c', BAD]).stdout, /^<command>:1:17: error: .*\[copy-with-filter\]\n {4}fix: /m);
  assert.doesNotMatch(cli(['-q', '-c', INFO]).stdout, /info:/);
});

test('comments disable rules', () => {
  const lintText = (text) => cli(['-'], text).status;
  assert.equal(lintText(`# ffmpeg-lint disable=copy-with-filter\n${BAD}`), 0);
  assert.equal(lintText(`${BAD} # ffmpeg-lint disable=all`), 0);
  assert.equal(lintText(`# ffmpeg-lint disable=overwrite\n${BAD}`), 1);
  assert.equal(lintText(`# ffmpeg-lint disable=copy-with-filter\n${BAD}\n${BAD}`), 1);
  assert.equal(lintText(`# ffmpeg-lint disable-file=copy-with-filter\n\n${BAD}\n${BAD}`), 0);
});

test('the example script gives the output shown in the README', () => {
  const r = cli(['examples/publish.sh']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /4 ffmpeg commands checked/);
});

test('README demo and rule table match the tool', () => {
  const readme = readFileSync(`${root}/README.md`, 'utf8');
  assert.ok(readme.includes(cli(['--quiet', 'examples/publish.sh']).stdout.trim()), 'demo output is stale');
  for (const r of rules) assert.ok(readme.includes(`| \`${r.id}\` | ${r.severity} | ${r.summary.replaceAll('|', '\\|')} |`), `stale row: ${r.id}`);
});
