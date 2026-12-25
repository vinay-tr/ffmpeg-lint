# Security

ffmpeg-lint reads text and prints text. Linting starts no processes, opens no network connections and never opens the
media files named in a script. `--smoke` is the exception: it runs the built-in test commands, not yours, through bash and
the ffmpeg you point it at, in a temporary folder that it deletes afterwards.

Worth reporting: a script that makes the linter execute something, read files it was not given, or hang.

Please report privately through "Report a vulnerability" on
<https://github.com/vinay-tr/ffmpeg-lint/security>, not in a public issue. Only the latest release gets fixes.

This is not a security scanner. A clean result does not mean a script is safe to run.
