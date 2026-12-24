#!/bin/sh
# 出中英两版成片到 promo/out/，约两分钟。需要 Edge 或 Chrome、swiftc，以及 PLAYWRIGHT_CORE 指向 playwright-core 的 index.mjs。
set -e
cd "$(dirname "$0")"; W=$(mktemp -d); trap 'rm -rf "$W"' EXIT; mkdir -p out
swiftc -O encode.swift -o "$W/encode" 2>/dev/null & E=$!
node render.mjs zh "$W/zh" --fps=60 --workers=4 & Z=$!
node render.mjs en "$W/en" --fps=60 --workers=4 & N=$!
# 配乐：music/score.*（wav、mp3、m4a 都行），没有就只用拟音
M=$(ls music/score.wav music/score.mp3 music/score.m4a 2>/dev/null | head -1 || true)
if [ -n "$M" ]; then afconvert -f WAVE -d LEI16@48000 -c 2 "$M" "$W/score.wav"; node audio.mjs "$W/mix.wav" "$W/score.wav"; else node audio.mjs "$W/mix.wav"; fi
wait $E; wait $Z; wait $N
"$W/encode" "$W/zh" "$W/mix.wav" "$W/zh.mp4" 60 & Z=$!
"$W/encode" "$W/en" "$W/mix.wav" "$W/en.mp4" 60 & N=$!
wait $Z; wait $N
mv "$W/zh.mp4" out/pigeon-promo-zh.mp4; mv "$W/en.mp4" out/pigeon-promo-en.mp4
