// Splits a filtergraph string into filters. Only the structure is understood:
// names, arguments and [labels].

/** @returns {{name: string, args: string, inputs: string[], outputs: string[]}[]} */
export function parseFilters(graph) {
  const parts = [];
  let current = '';
  let quoted = false;
  let bracket = false;
  for (let i = 0; i < graph.length; i++) {
    const c = graph[i];
    if (c === '\\') {
      current += c + (graph[++i] ?? '');
      continue;
    }
    if (c === "'") quoted = !quoted;
    else if (!quoted && c === '[') bracket = true;
    else if (!quoted && c === ']') bracket = false;
    if (!quoted && !bracket && (c === ',' || c === ';')) {
      parts.push(current);
      current = '';
    } else current += c;
  }
  parts.push(current);

  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [, head, body, tail] = /^((?:\s*\[[^\]]*\])*)([\s\S]*?)((?:\[[^\]]*\]\s*)*)$/.exec(part);
      const eq = body.indexOf('=');
      return {
        name: (eq < 0 ? body : body.slice(0, eq)).trim().replace(/@.*/, ''),
        args: eq < 0 ? '' : body.slice(eq + 1).trim(),
        inputs: labels(head),
        outputs: labels(tail),
      };
    });
}

const labels = (text) => [...text.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);

/** Reads `a:b:key=value` into named and positional arguments. */
export function filterArgs(args, positional = []) {
  const out = {};
  args.replace(/^'|'$/g, '').split(':').forEach((part, i) => {
    const m = /^(\w+)=(.*)$/s.exec(part);
    if (m) out[m[1]] = m[2];
    else if (positional[i]) out[positional[i]] = part;
  });
  return out;
}
