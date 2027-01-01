#!/bin/bash
set -euo pipefail
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "$(dirname "$0")/.."

app="src-tauri/target/release/bundle/macos/Book.app"
version=$(node -p "require('./package.json').version")
name="Book-$version-macOS-arm64"
dest="$PWD/out/release/$version"
if [[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" != "$version" ]]; then
  echo "Book.app version differs from package.json" >&2
  exit 1
fi
if [[ "$(lipo -archs "$app/Contents/MacOS/book-editor")" != arm64 ]]; then
  echo "Expected a native Apple Silicon build" >&2
  exit 1
fi
codesign --verify --deep --strict "$app"

mkdir -p "$dest"
work=$(mktemp -d "$dest/.build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/disk"
ditto --noextattr --noqtn "$app" "$work/disk/Book.app"
ln -s /Applications "$work/disk/Applications"
ditto -c -k --keepParent "$work/disk/Book.app" "$work/$name.zip"
hdiutil create -volname "Book $version" -fs HFS+ -format UDZO \
  -srcfolder "$work/disk" "$work/$name.dmg"
hdiutil verify "$work/$name.dmg"
(cd "$work" && shasum -a 256 "$name.dmg" "$name.zip" > SHA256SUMS.txt)
mv "$work/$name.dmg" "$work/$name.zip" "$work/SHA256SUMS.txt" "$dest/"
echo "Release files in $dest"
