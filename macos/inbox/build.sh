#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $# != 1 ]]; then
  echo "Usage: $0 OUTPUT_DIRECTORY (or --test)" >&2
  exit 2
fi

swift_flags=(-swift-version 6 -target "$(uname -m)-apple-macosx14.4" -warnings-as-errors)
if [[ $1 == --test ]]; then
  test_dir=$(mktemp -d)
  trap 'rm -rf "$test_dir"' EXIT
  for suite in Feed Chrome; do
    xcrun swiftc "${swift_flags[@]}" Feed.swift Chrome.swift "test/${suite}Tests.swift" -o "$test_dir/$suite"
    "$test_dir/$suite"
  done
  exit
fi

output=$1
if [[ $output != /* ]]; then
  echo 'Pass an absolute output directory, such as "$(mktemp -d)".' >&2
  exit 2
fi
mkdir -p "$output"
app='Ultimate Inbox.app'
if [[ -e "$output/$app" || -L "$output/$app" ]]; then
  echo "Quit and move the existing $output/$app before building a replacement." >&2
  exit 1
fi

stage=$(mktemp -d "$output/.ultimate-inbox.XXXXXX")
trap 'rm -rf "$stage"' EXIT
bundle="$stage/$app"
mkdir -p "$bundle/Contents/MacOS"
cp Info.plist "$bundle/Contents/Info.plist"
xcrun swiftc "${swift_flags[@]}" -O App.swift Chrome.swift Feed.swift -o "$bundle/Contents/MacOS/UltimateInbox"
codesign --sign "${ULTIMATE_INBOX_SIGNING_IDENTITY:--}" --options runtime --entitlements Automation.entitlements "$bundle"
codesign --verify --strict "$bundle"
mv "$bundle" "$output/$app"
printf '%s\n' "$output/$app"
