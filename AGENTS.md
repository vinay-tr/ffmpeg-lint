# Notes for coding agents

Static linter for ffmpeg commands in shell scripts. Plain JavaScript (ES modules), Node 20+, zero dependencies, no build.

| Path | Role |
|---|---|
| `src/shell.js` | shell reader: commands, words, redirects, loops. Never evaluates |
| `src/ffmpeg.js` | words to global options, inputs, outputs; expands aliases (`-vf` is `filter:v`) |
| `src/filters.js` | splits filtergraphs |
| `src/rules.js` | the rule table; each rule has `bad`, `good`, `check` |
| `src/lint.js` | public API `lint(source, options)`; disable comments |
| `src/smoke.js` | proves each rule with a real ffmpeg |
| `src/cli.js` | arguments, output, exit codes |

Commands: `npm test`, and `node bin/ffmpeg-lint.js --smoke --ffmpeg PATH [--only RULE]`.

Rules of the house:

- Linting never runs ffmpeg or any other process. Only `src/smoke.js` may.
- Every rule needs a passing proof in `PROOFS`. If you change what a message claims, change the proof too.
- Set `absence: true` on rules that complain about something missing. They are skipped when a variable may hide it.
- Do not compare multithreaded x264 output byte for byte; it is not always identical. Use `-threads 1`.
- A new rule changes the README table and possibly the demo output. `npm test` checks both.
- Do not claim a result for an ffmpeg version you did not run.
