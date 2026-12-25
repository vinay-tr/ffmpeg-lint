# Notes

## Prior art (checked 2026-12-25)

Searched GitHub repositories (about a dozen queries such as "ffmpeg lint", "ffmpeg command validator", "ffmpeg shellcheck",
"ffmpeg command parser"), the web, npm and Packagist, and probed likely package names on npm and PyPI. No tool with more
than 100 stars does this. The nearest ones:

| Project | Stars | Last push | Overlap |
|---|---|---|---|
| [cesbo/fflint](https://github.com/cesbo/fflint) | 0 | 2026-06-01 | JavaScript library with `validateRaw()` for one command. Codec ranges, broadcast/IPTV rules, flag order, missing `-map`. No CLI, no shell scripts |
| [dbakuntsev/simply.ffmpeg-parser](https://github.com/dbakuntsev/simply.ffmpeg-parser) | 0 | 2026-06-01 | Web page. Unknown options, bad values, filter with stream copy |
| [FileFormatInfo/fflint](https://github.com/FileFormatInfo/fflint) | 6 | 2026-03-10 | Same name idea, but lints file formats, not ffmpeg |

fflint 2.1.0 was run on 13 commands with typical mistakes from the brief. It reported the missing `-map` with several
inputs; it said nothing about the main mistake in the others (filter with `-c copy`, odd sizes, faststart, loudnorm,
input equal to output, H.264 in WebM, ...). So the overlap is real but small, and the build went ahead.

Not covered: GitHub code search, and a few GitHub queries that hit the rate limit.

## Decisions

- **JavaScript, not TypeScript.** Runs on Node 20 and up without a build step.
- **Own shell reader.** Existing parsers are dependencies. It only has to find commands, not run them.
- **One `bad` and one `good` command per rule**, shared by the tests, `--list-rules` and `--smoke`.
- **Default exit threshold is `warning`.** `-y` or a missing faststart should not fail anyone's CI.
- **`no-overwrite-policy` needs evidence of an unattended run** (`-nostdin`, redirected stdin, a pipe, a read loop).
  Without that it fired on 103 of 134 commands in public scripts.
- **`missing-pix-fmt` is a warning only for PNG, BMP and GIF inputs**, where the yuv444p result was reproduced.

## Things the experiments corrected

- `-r` with `-c copy` is not ignored: it keeps every frame but rounds timestamps.
- Refusing to overwrite a file exits 0, not with an error.
- `overlay` converts to yuv420p by itself, so `missing-pix-fmt` skips it.
- Threaded x264 gave a different bitstream in 1 of 12 identical runs, so equality proofs use one thread.

## Tried on public scripts

134 commands from NapoleonWils0n/ffmpeg-scripts (31 files), amiaopensource/vrecord, amiaopensource/ffmprovisr and the code
blocks of rendi-api/ffmpeg-cheatsheet gave 4 errors, 3 warnings and 72 info findings. The 7 errors and warnings were read by hand: the errors
are all `-vsync`, removed in current ffmpeg; the warnings are `-pix_fmt` on a copied stream.

## Dropped or left out

- `-c:v` before `-i` in general: naming a decoder there is legitimate. Only names without a decoder are flagged.
- Odd sizes from `crop` and `pad`: ffmpeg rounded them and encoded without an error.
- "libopus before -i": libopus is also a decoder.
- TIFF, WebP and JPEG as RGB inputs: they did not reliably become yuv444p.
- Hardware encoders: there is no GPU here to prove anything.

## Not verified

- Playback claims (`hevc-tag` on Apple software, yuv444p in players and Firefox) were not tested on devices. They rest on the ffmpeg
  commit message ["QuickTime (and other Apple software) requires 'hvc1'"](https://ffmpeg.org/pipermail/ffmpeg-cvslog/2017-November/110604.html)
  and on [ASWF's encoding guidelines](https://academysoftwarefoundation.github.io/EncodingGuidelines/Encodeh264.html).
  `--smoke` proves only the tag and the pixel format.
- ffmpeg versions other than 9.0.1 and 6.1.1; macOS and Windows.
- The GitHub Actions workflow and `publish.sh` have not run.

## Later

- Commands inside Markdown code fences, Dockerfiles, `bash -c` and Python `subprocess` lists.
- Following simple arrays (`args=(-i x); ffmpeg "${args[@]}"`).
- SARIF or GitHub annotation output.
- An `--ffmpeg-version` option that turns `removed-option` off for old versions.

## Decisions for Vinay

1. **npm.** The names `ffmpeg-lint` on npm and PyPI returned 404 on 2026-12-25, so they looked free. The README installs
   from a clone. Publishing to npm would allow `npx ffmpeg-lint`; change the install section if you do.
2. **`removed-option` is an error by default**, although 7 of its 15 options still work on Ubuntu's ffmpeg 6.1.1.
   The alternative is `warning`.
3. **Info findings are shown by default**, because `-y`, faststart and `-ss` were in the brief. Hiding them unless asked
   would make first contact quieter.
