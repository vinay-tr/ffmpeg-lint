# Contributing

```sh
npm test                                              # Node 20+, no ffmpeg needed
node bin/ffmpeg-lint.js --smoke --ffmpeg /path/ffmpeg # needs bash and a full-featured ffmpeg
```

## What gets merged quickly

- **A false positive fixed**, with the command added to `ALLOWED` in `test/rules.test.js`.
- **A missed case fixed**, with the command added to `FLAGGED`.
- **A new rule with a proof.** That means:
  1. an entry in `src/rules.js` with a `bad` and a `good` command that both run on the smoke clips;
  2. a proof in `PROOFS` in `src/smoke.js` that measures the difference (exit code, duration, stream count, ...);
  3. a few `FLAGGED` and `ALLOWED` commands, above all the legitimate ones that look similar;
  4. its row in the README table (a test compares it with the rule);
  5. the ffmpeg version you ran `--smoke` with, in the pull request.
- **A smoke result from another ffmpeg version**, for the table in the README.
- Clearer messages and docs.

## What gets closed

- Rules without a proof, or based on "everyone says so".
- Taste: preferred presets, CRF values, codecs or bitrates.
- Runtime dependencies, network calls, or anything that runs the linted command.
- A list of all ffmpeg options. ffmpeg already reports unknown ones.
- Autofix that rewrites scripts. A wrong rewrite of a media script destroys files.
- Large refactors without an issue first.

## Picking a severity

`error`: ffmpeg fails, or the output is wrong whatever the input. `warning`: likely not what was meant. `info`: valid,
with a trade-off. If a correct, common command would trigger the rule, it is `info` at most.
