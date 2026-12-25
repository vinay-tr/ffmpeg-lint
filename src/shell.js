// A small, forgiving reader for POSIX/bash scripts. It does not evaluate
// anything: it finds simple commands, their words, and enough context
// (loops, pipes, redirects) for the rules to reason about.

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '{', '}', '!', 'time', 'esac']);

/**
 * @typedef {object} Word
 * @property {string} value   text with quotes removed; expansions are kept verbatim ("${out}.mp4")
 * @property {boolean} quoted any part of the word was quoted or escaped
 * @property {boolean} expands contains a variable or command substitution
 * @property {boolean} splits may turn into zero or many words at run time
 * @property {number} line
 * @property {number} column
 */

/** Parse a script into a flat list of simple commands, in source order. */
export function parseShell(source, startLine = 1, startColumn = 1) {
  const src = source.replace(/\r\n/g, '\n');
  const commands = [];
  const comments = [];
  const loops = [];
  const heredocs = [];
  let i = 0;
  let line = startLine;
  let lineStart = 1 - startColumn;
  let words = [];
  let redirects = [];
  let piped = false;

  const column = (at = i) => at - lineStart + 1;

  /** Move forward to `end`, keeping the line counter right. */
  function advance(end) {
    for (; i < end; i++) {
      if (src[i] === '\n') {
        line++;
        lineStart = i + 1;
      }
    }
  }

  /** Take a leading keyword off as soon as it is read, so nested commands see the right loop. */
  function peelKeyword() {
    if (words.length !== 1 || words[0].quoted || !RESERVED.has(words[0].value)) return;
    const { value } = words.pop();
    if (value === 'while' || value === 'until') loops.push({ reads: false, header: true });
    else if (value === 'do' && loops.length) loops.at(-1).header = false;
    else if (value === 'done') loops.pop();
  }

  function finish(terminator) {
    if (words.length && !words[0].quoted && (words[0].value === 'for' || words[0].value === 'select')) {
      loops.push({ reads: false, header: true });
      words = [];
    }
    if (words.length) {
      const names = words.map((w) => w.value);
      const loop = loops.at(-1);
      const at = names.findIndex((n) => !/^\w+=/.test(n));
      if (loop?.header && /^(read|mapfile)$/.test(names[at] ?? '')) {
        // `read -u 3` and `read <&3` leave stdin alone.
        const otherFd = names.some((n) => /^-\w*u/.test(n)) || redirects.some((r) => r.op.startsWith('<'));
        loop.reads = !otherFd;
      }
      commands.push({
        words,
        redirects,
        terminator,
        piped,
        inReadLoop: loops.some((l) => l.reads && !l.header),
        line: words[0].line,
        endLine: line,
      });
    }
    piped = terminator === '|' || terminator === '|&';
    words = [];
    redirects = [];
  }

  /** Index just past the bracket matching the one at `at`. Quote-aware. */
  function matching(at, open, close) {
    let depth = 0;
    for (let j = at; j < src.length; j++) {
      const c = src[j];
      if (c === '\\') j++;
      else if (c === "'" && close !== '}') {
        const end = src.indexOf("'", j + 1);
        if (end < 0) return src.length;
        j = end;
      } else if (c === '"') {
        for (j++; j < src.length && src[j] !== '"'; j++) {
          if (src[j] === '\\') j++;
          else if (src[j] === '$' && src[j + 1] === '(') j = matching(j + 1, '(', ')') - 1;
        }
      } else if (c === open) depth++;
      else if (c === close && --depth === 0) return j + 1;
    }
    return src.length;
  }

  function nested(from, to) {
    // Commands inside $( ) are linted as commands of their own.
    const inner = parseShell(src.slice(from, to), line, column(from));
    const inReadLoop = loops.some((l) => l.reads && !l.header);
    for (const c of inner.commands) commands.push({ ...c, inReadLoop: c.inReadLoop || inReadLoop });
  }

  /** Reads an expansion starting at `$` or a backtick; returns its raw text. */
  function expansion() {
    const from = i;
    if (src[i] === '`') {
      let end = i + 1;
      while (end < src.length && src[end] !== '`') end += src[end] === '\\' ? 2 : 1;
      nested(i + 1, end);
      advance(Math.min(end + 1, src.length));
    } else if (src.startsWith('$((', i)) advance(matching(i + 1, '(', ')'));
    else if (src[i + 1] === '(') {
      const end = matching(i + 1, '(', ')');
      nested(i + 2, end - 1);
      advance(end);
    } else if (src[i + 1] === '{') advance(matching(i + 1, '{', '}'));
    else {
      const m = /^\$(\w+|[@*#?$!-])/.exec(src.slice(i, i + 128));
      advance(i + (m ? m[0].length : 1));
    }
    return src.slice(from, i);
  }

  function readWord() {
    const word = { value: '', quoted: false, expands: false, splits: false, line, column: column() };
    const add = (text, inQuotes) => {
      word.value += text;
      if (text === '$') return;
      word.expands = true;
      // "$@" and "${a[@]}" expand to many words even when quoted.
      if (!inQuotes || /^\$(@|\{[^}]*\[@\])/.test(text)) word.splits = true;
    };
    while (i < src.length) {
      const c = src[i];
      if (/[\s;&|<>()]/.test(c)) {
        // name=( ... ) is an array literal, not a subshell.
        if (c === '(' && /^\w+\+?=$/.test(word.value)) {
          const end = matching(i, '(', ')');
          word.value += src.slice(i, end);
          advance(end);
          continue;
        }
        break;
      }
      if (c === '\\') {
        if (src[i + 1] !== '\n') {
          word.value += src[i + 1] ?? '';
          word.quoted = true;
        }
        advance(Math.min(i + 2, src.length));
      } else if (c === "'" || (c === '$' && src[i + 1] === "'")) {
        const from = i + (c === "'" ? 1 : 2);
        let end = from;
        while (end < src.length && src[end] !== "'") end += c === '$' && src[end] === '\\' ? 2 : 1;
        word.value += src.slice(from, end);
        word.quoted = true;
        advance(Math.min(end + 1, src.length));
      } else if (c === '"') {
        word.quoted = true;
        advance(i + 1);
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\' && /["\\$`\n]/.test(src[i + 1] ?? '')) {
            if (src[i + 1] !== '\n') word.value += src[i + 1];
            advance(i + 2);
          } else if (src[i] === '$' || src[i] === '`') add(expansion(), true);
          else {
            word.value += src[i];
            advance(i + 1);
          }
        }
        advance(Math.min(i + 1, src.length));
      } else if (c === '$' || c === '`') add(expansion(), false);
      else {
        word.value += c;
        advance(i + 1);
      }
    }
    return word;
  }

  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === '\n') advance(i + 2);
    else if (c === '\n') {
      finish('\n');
      advance(i + 1);
      while (heredocs.length) {
        const { tag, dash } = heredocs.shift();
        while (i < src.length) {
          const end = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
          const text = src.slice(i, end);
          advance(Math.min(end + 1, src.length));
          if ((dash ? text.replace(/^\t+/, '') : text) === tag) break;
        }
      }
    } else if (/\s/.test(c)) advance(i + 1);
    else if (c === '#') {
      const end = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
      comments.push({ line, text: src.slice(i + 1, end).trim() });
      advance(end);
    } else {
      const redirect = /^(\d*|&)(<<<|<<-?|<>|<&|>&|>>|>\||<(?!\()|>(?!\())/.exec(src.slice(i, i + 8));
      const op = /^(&&|\|\||\|&|;;&|;;|;&|[;&|()])/.exec(src.slice(i, i + 3));
      if (redirect) {
        advance(i + redirect[0].length);
        while (src[i] === ' ' || src[i] === '\t') advance(i + 1);
        const target = readWord();
        redirects.push({ op: redirect[2], fd: redirect[1], target: target.value });
        if (/^<<-?$/.test(redirect[2])) heredocs.push({ tag: target.value, dash: redirect[2] === '<<-' });
      } else if ((c === '<' || c === '>') && src[i + 1] === '(') {
        const word = { value: '', quoted: true, expands: true, splits: false, line, column: column() };
        const end = matching(i + 1, '(', ')');
        nested(i + 2, end - 1);
        word.value = src.slice(i, end);
        advance(end);
        words.push(word);
      } else if (op) {
        finish(op[0]);
        advance(i + op[0].length);
      } else {
        words.push(readWord());
        peelKeyword();
      }
    }
  }
  finish('');
  return { commands, comments };
}
