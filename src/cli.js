import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { lint, rules, SEVERITIES } from './lint.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `ffmpeg-lint ${version} - find mistakes in ffmpeg commands without running them

Usage:
  ffmpeg-lint [options] FILE...       lint shell scripts ("-" reads stdin)
  ffmpeg-lint [options] -c 'COMMAND'  lint one command line

Options:
  -c, --command STRING   lint this command instead of files
  -f, --format FORMAT    text (default) or json
      --fail-on LEVEL    lowest severity that gives exit code 1:
                         info, warning (default), error, never
  -q, --quiet            hide info findings in text output
      --disable IDS      comma-separated rules to skip
      --only IDS         comma-separated rules to run, skipping all others
      --list-rules       print the rules and exit
      --smoke            run every rule's bad and fixed command through a real
                         ffmpeg on generated clips (the only mode that runs ffmpeg)
      --ffmpeg PATH      ffmpeg binary for --smoke (default: ffmpeg on PATH)
  -V, --version
  -h, --help

Exit codes: 0 clean, 1 findings at or above --fail-on, 2 bad usage or unreadable file.
`;

export async function main(argv, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  const fail = (message) => {
    io.err(`ffmpeg-lint: ${message}\n`);
    return 2;
  };

  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        command: { type: 'string', short: 'c' },
        format: { type: 'string', short: 'f', default: 'text' },
        'fail-on': { type: 'string', default: 'warning' },
        quiet: { type: 'boolean', short: 'q' },
        disable: { type: 'string', default: '' },
        only: { type: 'string', default: '' },
        'list-rules': { type: 'boolean' },
        smoke: { type: 'boolean' },
        ffmpeg: { type: 'string', default: 'ffmpeg' },
        version: { type: 'boolean', short: 'V' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    return fail(e.message);
  }
  const { values, positionals } = args;
  const ids = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);
  const disable = ids(values.disable);
  const only = ids(values.only);

  if (values.help) return io.out(HELP), 0;
  if (values.version) return io.out(`${version}\n`), 0;
  if (!['text', 'json'].includes(values.format)) return fail(`unknown format "${values.format}"`);
  if (![...SEVERITIES, 'never'].includes(values['fail-on'])) return fail(`unknown severity "${values['fail-on']}"`);
  const unknown = [...disable, ...only].find((id) => !rules.some((r) => r.id === id));
  if (unknown) return fail(`unknown rule "${unknown}" (see --list-rules)`);

  if (values['list-rules']) {
    if (values.format === 'json') io.out(`${JSON.stringify(rules.map(({ id, severity, summary, bad, good }) => ({ id, severity, summary, bad, good })), null, 2)}\n`);
    else for (const r of rules) io.out(`${r.id.padEnd(24)}${r.severity.padEnd(9)}${r.summary}\n`);
    return 0;
  }
  if (values.smoke) {
    const { smoke } = await import('./smoke.js');
    return smoke({ ffmpeg: values.ffmpeg, only, disable, log: (s) => io.out(`${s}\n`), fail });
  }

  const sources = [];
  if (values.command !== undefined) sources.push({ file: '<command>', text: values.command });
  for (const file of positionals) {
    try {
      sources.push({ file: file === '-' ? '<stdin>' : file, text: readFileSync(file === '-' ? 0 : file, 'utf8') });
    } catch (e) {
      return fail(`cannot read ${file}: ${e.code ?? e.message}`);
    }
  }
  if (!sources.length) return fail('nothing to lint; pass a file or -c (see --help)');

  let commands = 0;
  const findings = [];
  for (const { file, text } of sources) {
    const result = lint(text, { disable, only });
    commands += result.commands;
    findings.push(...result.findings.map((f) => ({ file, ...f })));
  }
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));

  if (values.format === 'json') io.out(`${JSON.stringify({ version, commands, counts, findings }, null, 2)}\n`);
  else {
    for (const f of findings) {
      if (values.quiet && f.severity === 'info') continue;
      io.out(`${f.file}:${f.line}:${f.column}: ${f.severity}: ${f.message} [${f.rule}]\n    fix: ${f.fix}\n`);
    }
    const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    io.out(`${plural(commands, 'ffmpeg command')} checked: ${plural(counts.error, 'error')}, ${plural(counts.warning, 'warning')}, ${counts.info} info\n`);
  }

  const threshold = SEVERITIES.indexOf(values['fail-on']);
  return threshold >= 0 && findings.some((f) => SEVERITIES.indexOf(f.severity) >= threshold) ? 1 : 0;
}
