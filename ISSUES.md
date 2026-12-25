# Day-one issues

`publish.sh` turns every `##` section into a GitHub issue.

## New rule: `-b` or `-qscale` without a stream type

ffmpeg 9.0.1 prints "Please use -b:a or -b:v, -b is ambiguous" for `ffmpeg -i in.mp4 -b 500k out.mp4`, and a similar line
for `-qscale`.

**Do:** add an info rule `ambiguous-option` to `src/rules.js`. `Option.typed` holds the option as written, so `-qscale:v`
must stay quiet. Prove it in `src/smoke.js` by matching the message for the bad command and its absence for the good one.

**Done when:** `npm test` passes, `--smoke --only ambiguous-option` passes, and the README table has the row.

## New rule: output file without an extension and without -f

`ffmpeg -i in.mp4 -c copy outfile` stops with "Unable to choose an output format for 'outfile'".

**Do:** add an error rule `unknown-output-format`. Stay quiet when the name ends in a variable (`"$out"`), for pipes with
`-f`, and for URLs. A pipe without `-f` fails too, so flag that.

**Done when:** the smoke proof uses `fails(/Unable to choose an output format/)` and there are at least three `ALLOWED` commands.

## New rule: -vf together with -filter_complex on the same stream

`ffmpeg -i in.mp4 -vf hue=s=0 -filter_complex '[0:v]negate[v]' -map '[v]' out.mp4` fails with "Simple and complex filtering
cannot be used together for the same stream".

**Do:** add an error rule `simple-and-complex-filter`. Flag it only if the output maps a filter label and nothing else, so
that `-map '[v]' -map 0:a -af volume=2` stays quiet.

**Done when:** tests cover both cases and the smoke proof passes.

## New rule: concat demuxer without -safe 0

With an absolute path in the list, `ffmpeg -f concat -i list.txt -c copy out.mp4` stops with "Unsafe file name". The linter
cannot see the list, so this is info.

**Do:** add `concat-safe`, with `absence: true`. The smoke command can write the list first:
`printf "file '%s/in.mp4'\n" "$PWD" > list.txt; ffmpeg ...`.

**Done when:** `npm test` and `--smoke --only concat-safe` pass and the README table has the row.

## Output format for GitHub annotations

GitHub Actions shows lines like `::error file=a.sh,line=3,col=5::message` next to the code in a pull request.

**Do:** add `--format github` in `src/cli.js`. Map info to `notice`. Escape `%`, CR and LF in messages, and also `:` and
`,` in the file name.

**Done when:** `test/cli.test.js` checks one line for each severity and `--help` lists the format.

## Lint shell code blocks in Markdown files

READMEs and wikis are full of ffmpeg commands.

**Do:** for `.md` files, lint only fenced blocks marked `sh`, `bash`, `shell` or `console`. Replace every other line with an
empty one before calling `lint()`, so that line numbers stay right. In `console` blocks, strip a leading `$ `.

**Done when:** a test with two blocks checks the reported line numbers, and other files behave as before.

## Report which ffmpeg version removed each option

`removed-option` lists 15 options that ffmpeg 9.0.1 rejects. Seven of them still work in 6.1.1.

**Do:** find the release that removed each one, from ffmpeg's `Changelog` or by running different builds. Turn the strings
in `REMOVED_OPTIONS` into objects such as `{ hint, removedIn }` and show the version in the message. Link the evidence in the
pull request.

**Done when:** every entry has a version with a source, or says that it is unknown.
