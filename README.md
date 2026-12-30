# ffmpeg-lint

Finds mistakes in ffmpeg commands inside shell scripts, without running them. For anyone who keeps ffmpeg in
scripts, cron jobs or CI, or who pastes commands from forums and chatbots.

```console
$ node bin/ffmpeg-lint.js --quiet examples/publish.sh
examples/publish.sh:6:30: warning: the input seek resets timestamps to 0, so this keeps 45 from the cut point instead of stopping at 45 in the source [to-after-seek]
    fix: move -to before -i as well, or use -t with a duration
examples/publish.sh:9:23: error: -vf needs decoded frames, but the stream is set to copy; ffmpeg exits with an error [copy-with-filter]
    fix: re-encode that stream (e.g. -c:v libx264) or drop the filter
examples/publish.sh:12:78: warning: 2 inputs but no -map: ffmpeg keeps one video and one audio stream of its own choosing and drops the rest [multi-input-no-map]
    fix: name the streams, e.g. -map 0:v -map 1:a
examples/publish.sh:16:3: warning: ffmpeg reads keyboard commands from stdin, which here is the list the loop is reading: file names get mangled or skipped [stdin-in-read-loop]
    fix: add -nostdin, or </dev/null
4 ffmpeg commands checked: 1 error, 3 warnings, 5 info
```

Every rule is backed by an experiment: `--smoke` runs its bad command and its fixed command through a real ffmpeg
and checks that the described problem happens in the first and not in the second.

## Install and run

You need Node.js 20 or newer. There are no dependencies, and the package is not on npm yet, so clone it:

```sh
git clone https://github.com/vinay-tr/ffmpeg-lint.git
cd ffmpeg-lint
node bin/ffmpeg-lint.js examples/publish.sh
```

To get an `ffmpeg-lint` command on your PATH, run `npm install -g .` in that folder.

Run the tests (no ffmpeg and no network needed):

```sh
npm test
```

## Examples

Check one command before you run it. Mind the outer quotes:

```sh
node bin/ffmpeg-lint.js -c 'ffmpeg -loop 1 -i cover.png -i song.mp3 -c:v libx264 video.mp4'
```

Get JSON for another tool:

```sh
node bin/ffmpeg-lint.js --format json -c 'ffmpeg -i in.mp4 -vf scale=641:361 -c:a copy out.webm'
```

```json
{
  "version": "1.0.0",
  "commands": 1,
  "counts": {
    "info": 0,
    "warning": 0,
    "error": 1
  },
  "findings": [
    {
      "file": "<command>",
      "rule": "container-codec",
      "severity": "error",
      "line": 1,
      "column": 36,
      "message": "WebM only holds Vorbis or Opus audio, not the usual AAC of an MP4",
      "fix": "use -c:a libopus"
    }
  ]
}
```

In CI, pass your scripts and choose what fails the job: `--fail-on error`, `warning` (default) or `info`.

Silence a rule where you know better:

```sh
# ffmpeg-lint disable=multi-input-no-map
ffmpeg -i a.mp4 -i b.mp4 out.mp4
```

The comment covers the command on the same or the next line. `# ffmpeg-lint disable-file=RULE` covers the whole file,
and `--disable RULE,RULE` the whole run.

| Exit code | Meaning |
|---|---|
| 0 | nothing at or above the `--fail-on` level (default: `warning`) |
| 1 | findings at or above that level |
| 2 | bad usage, or a file could not be read |

## Rules

- **error**: ffmpeg refuses to run, or the result is wrong.
- **warning**: it runs, or may run, but probably not the way you meant.
- **info**: valid ffmpeg that deserves a second look. `--quiet` hides these.

| Rule | Level | What it catches |
|---|---|---|
| `copy-with-filter` | error | A filter on a stream that is being copied |
| `odd-dimensions` | error | An odd width or height for libx264/libx265 |
| `input-is-output` | error | Output path equals an input path |
| `container-codec` | error | A codec the output container cannot hold (WebM, MP3) |
| `unmapped-filter-output` | error | A labelled -filter_complex output that nothing uses |
| `misplaced-option` | error | An output option before -i, or an input option after it |
| `removed-option` | error | An option current ffmpeg no longer accepts |
| `removed-encoder` | error | An encoder current ffmpeg no longer ships |
| `unknown-output-format` | error | Output without a file extension or an explicit format |
| `mp4-to-pipe` | error | Plain MP4 written to a pipe |
| `unquoted-filtergraph` | error | A filtergraph with an unquoted ; that the shell cuts in half |
| `concat-protocol-mp4` | error | concat: protocol on MP4/MOV files, which keeps only the first |
| `scale-auto-odd` | warning | scale=W:-1 can compute an odd size and fail |
| `missing-pix-fmt` | info | No -pix_fmt yuv420p, so the source format leaks into the H.264/H.265 file |
| `multi-input-no-map` | warning | Several inputs and no -map, so ffmpeg picks one stream per type |
| `remux-drops-streams` | info | A -c copy remux without -map 0 drops extra audio and subtitle tracks |
| `subtitles-in-mp4` | warning | Copying MKV subtitles into MP4 |
| `to-after-seek` | warning | -ss before -i with -to after it: -to becomes a duration |
| `loudnorm-single-pass` | warning | Single-pass loudnorm changes gain over time |
| `loudnorm-sample-rate` | warning | loudnorm without -ar leaves audio at up to 192 kHz |
| `stdin-in-read-loop` | warning | ffmpeg inside `while read` eats the list the loop is reading |
| `endless-loop-input` | warning | A looped input with nothing to end the output |
| `trailing-options` | warning | Options after the last output file are ignored |
| `image-sequence-rate` | warning | -r on the output of an image sequence that is read at 25 fps |
| `repeated-filter` | warning | Two -vf or -af options: only the last one runs |
| `ignored-with-copy` | warning | Encoder settings on a copied stream do nothing |
| `crf-and-bitrate` | warning | -crf and -b:v together: x264/x265 ignore the bitrate |
| `qscale-with-x264` | warning | -q:v does nothing for libx264 |
| `single-image-output` | warning | A video written to one image file name |
| `slow-output-seek` | info | -ss after -i decodes everything before the cut |
| `copy-cut-keyframe` | info | Cutting with -c copy starts on a keyframe, not on your timestamp |
| `missing-faststart` | info | No +faststart: the MP4 index sits at the end of the file |
| `overwrite` | info | -y replaces an existing output without asking |
| `no-overwrite-policy` | info | No -y or -n where nobody can answer: existing files are kept, exit code 0 |
| `hevc-tag` | info | HEVC in MP4 without -tag:v hvc1 |
| `gif-palette` | info | GIF made with the generic palette |
| `amix-volume` | info | amix turns every input down by default |

`--list-rules --format json` also prints the bad and the fixed command of every rule.

## Check the rules yourself

```sh
node bin/ffmpeg-lint.js --smoke --ffmpeg /path/to/ffmpeg
```

This makes small test clips in a temporary folder and tests every rule there. It needs bash and an ffmpeg with libx264,
libx265, libvpx, libopus and libmp3lame. Results so far:

| ffmpeg | Proven | Notes |
|---|---|---|
| 9.0.1 (static build, Linux x64) | 36 of 36 | the version the rules were written against |
| 6.1.1 (Ubuntu package) | 35 of 36 | `removed-option` differs: 7 of its 15 options, such as `-vsync`, still work there |

On an older ffmpeg, use `--disable removed-option`.

## Why it exists, and how it differs

ffmpeg reports syntax errors itself. The costly mistakes are the ones where it exits 0: a joined video that holds only
the first part, a music track that never made it in, a loop that skips files because ffmpeg ate the list.

ShellCheck checks the shell around the command, not ffmpeg's own semantics. Two small projects check ffmpeg commands:

- [cesbo/fflint](https://github.com/cesbo/fflint) is a JavaScript library that validates encoding profiles, with a focus
  on broadcast and IPTV. Pick it if you build an encoder UI and need codec ranges and GOP or bitrate checks.
- [simply.ffmpeg-parser](https://github.com/dbakuntsev/simply.ffmpeg-parser) is a web page that draws a command as a
  graph and flags unknown options, missing values, and filters combined with stream copy. Pick it to understand one
  command.

ffmpeg-lint is a command-line tool for whole scripts. It looks at quoting, loops and redirects as well as options, and it
ships the experiments behind its rules.

## Gotchas

- **It never opens your media.** It cannot know that a file has two audio tracks or is already yuv420p, so some findings
  say "may". That is also why `missing-pix-fmt` is only info for most inputs.
- **Variables hide things.** With `ffmpeg $OPTS ...` or `"${args[@]}"`, rules about something *missing* stay quiet for
  that command. The contents of arrays are not followed.
- **Only shell syntax is read.** Commands inside Python, JavaScript, Dockerfiles, `bash -c "..."` or `ssh host "..."`
  are not found.
- **The default H.264 encoder is assumed to be libx264** for .mp4, .mov and .mkv outputs without `-c:v`. A build without
  libx264 behaves differently.
- **No findings does not mean a good encode.** It does not judge quality settings or check that options exist.

## License

MIT, Copyright (c) 2026 Vinay Kumar. See [CONTRIBUTING.md](CONTRIBUTING.md) to add a rule.
