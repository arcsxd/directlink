#!/usr/bin/env bash
# Generates ios/DirectLink.xcodeproj from project.yml (requires macOS + XcodeGen).
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen não encontrado. Instale com: brew install xcodegen" >&2
  exit 1
fi
xcodegen generate --spec project.yml
echo "Pronto: abra ios/DirectLink.xcodeproj no Xcode."
