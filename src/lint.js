import { parseFfmpeg } from './ffmpeg.js';
import { rules } from './rules.js';
import { parseShell } from './shell.js';

export { rules };
export const SEVERITIES = ['info', 'warning', 'error'];

/**
 * Lint every ffmpeg command in a shell script. Nothing is executed.
 * @param {string} source
 * @param {{disable?: string[], only?: string[]}} [options]
 * @returns {{commands: number, findings: {rule: string, severity: string, line: number, column: number, message: string, fix: string}[]}}
 */
export function lint(source, { disable = [], only = [] } = {}) {
  const { commands, comments } = parseShell(source);
  const active = rules.filter((r) => !disable.includes(r.id) && (!only.length || only.includes(r.id)));
  const directives = readDirectives(comments);
  const findings = [];
  let count = 0;

  for (const command of commands) {
    const cmd = parseFfmpeg(command);
    if (!cmd) continue;
    count++;
    const off = directives
      .filter((d) => d.file || (d.line >= command.line - 1 && d.line <= command.endLine))
      .flatMap((d) => d.ids);
    for (const rule of active) {
      if (off.includes('all') || off.includes(rule.id) || (cmd.opaque && rule.absence)) continue;
      rule.check(cmd, (word, message, fix, severity = rule.severity) => {
        findings.push({ rule: rule.id, severity, line: word.line, column: word.column, message, fix });
      });
    }
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { commands: count, findings };
}

// `# ffmpeg-lint disable=a,b` covers the command on the same or next line,
// `# ffmpeg-lint disable-file=a,b` the whole file.
function readDirectives(comments) {
  return comments.flatMap(({ line, text }) => {
    const m = /^ffmpeg-lint\s+disable(-file)?=([\w-]+(?:\s*,\s*[\w-]+)*)/.exec(text);
    return m ? [{ line, file: Boolean(m[1]), ids: m[2].split(/\s*,\s*/) }] : [];
  });
}
