#!/usr/bin/env bash
# Downloads every model the service loads into $1 (default ./models) and
# checks each download against its pinned digest. Run by the Dockerfile and
# by hand for local development.
set -euo pipefail

target="${1:-./models}"
mkdir -p "$target"
cd "$target"

sherpa="https://github.com/k2-fsa/sherpa-onnx/releases/download"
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
archive "$sherpa/asr-models/$offline.tar.bz2" "$offline" \
  1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9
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
