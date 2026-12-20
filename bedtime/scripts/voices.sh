#!/usr/bin/env bash
set -euo pipefail
mkdir -p models
cd models
for name in kokoro-v1.0.int8.onnx voices-v1.0.bin; do
  if [[ ! -f "$name" ]]; then
    curl -fsSL --retry 3 -o "$name.tmp" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$name"
    mv "$name.tmp" "$name"
  fi
done
sha256sum -c <<'SUMS'
6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb  kokoro-v1.0.int8.onnx
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin
SUMS
