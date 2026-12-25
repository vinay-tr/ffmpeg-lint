#!/usr/bin/env bash
# A script that looks fine and has a problem in every ffmpeg call.
set -euo pipefail

# Cut 0:30-0:45 out of the recording.
ffmpeg -y -ss 30 -i talk.mp4 -to 45 -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart clip.mp4

# Shrink it for the web.
ffmpeg -y -i clip.mp4 -vf scale=854:-1 -c copy -movflags +faststart small.mp4

# Swap in the music.
ffmpeg -y -i small.mp4 -i music.mp3 -c:v copy -shortest -movflags +faststart final.mp4

# Make an MP3 of every episode.
while read -r episode; do
  ffmpeg -y -i "$episode" -b:a 128k "${episode%.*}.mp3"
done < episodes.txt
