#!/usr/bin/env bash
# Downloads every model the service loads into $1 (default ./models) and
# checks each download against its pinned digest. Run by the Dockerfile and
# by hand for local development.
set -euo pipefail

target="${1:-./models}"
mkdir -p "$target"
cd "$target"

sherpa="https://github.com/k2-fsa/sherpa-onnx/releases/download"
# The GitHub release archive of this model is replaced in place under the same
# name (2026-12-14, a different encoder), so it is pinned by revision instead.
parakeet="https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8"
smart_turn="https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93"

verify() {
  local digest="$1" file="$2"
  if command -v sha256sum >/dev/null; then
    echo "$digest  $file" | sha256sum -c --quiet -
  else
    echo "$digest  $file" | shasum -a 256 -c --quiet -
  fi
}

fetch() {
  local url="$1" file="$2" digest="$3"
  [[ -f "$file" ]] && return
  curl -fsSL --retry 3 -o "$file.part" "$url"
  verify "$digest" "$file.part"
  mv "$file.part" "$file"
}

archive() {
  local url="$1" dir="$2" digest="$3"
  [[ -d "$dir" ]] && return
  fetch "$url" "$dir.tar.bz2" "$digest"
  # Extract beside the target and move it in whole: an interrupted extraction
  # must not leave a directory the next run mistakes for a finished model.
  rm -rf "$dir.partial"
  mkdir "$dir.partial"
  if ! tar xjf "$dir.tar.bz2" -C "$dir.partial"; then
    rm -rf "$dir.partial"
    exit 1
  fi
  mv "$dir.partial/$dir" "$dir"
  rm -rf "$dir.partial" "$dir.tar.bz2"
}

streaming="sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11"
offline="sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
kokoro="kokoro-multi-lang-v1_0"

archive "$sherpa/asr-models/$streaming.tar.bz2" "$streaming" \
  c6bf5e0df765f9d5b43bc9e0536d4b4b3e7d40bdf5ecf13e45f134c51c05ae3a
mkdir -p "$offline"
fetch "$parakeet/encoder.int8.onnx" "$offline/encoder.int8.onnx" \
  1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479
fetch "$parakeet/decoder.int8.onnx" "$offline/decoder.int8.onnx" \
  0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5
fetch "$parakeet/joiner.int8.onnx" "$offline/joiner.int8.onnx" \
  cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98
fetch "$parakeet/tokens.txt" "$offline/tokens.txt" \
  d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d
archive "$sherpa/tts-models/$kokoro.tar.bz2" "$kokoro" \
  60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4
fetch "$sherpa/asr-models/silero_vad_v5.onnx" silero_vad_v5.onnx \
  6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396
fetch "$smart_turn/smart-turn-v3.2-cpu.onnx" smart-turn-v3.2-cpu.onnx \
  2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f

# Only cost image size: test clips, the fp32 graphs beside the int8 ones,
# and Kokoro's lexicons and espeak data (misaki phonemises instead).
find . -path '*/test_wavs' -type d -prune -exec rm -rf {} +
rm -f "$streaming"/encoder.onnx "$streaming"/encoder.data "$streaming"/decoder.onnx "$streaming"/joiner.onnx
rm -rf "$kokoro"/espeak-ng-data "$kokoro"/dict "$kokoro"/lexicon-*.txt "$kokoro"/*.fst
