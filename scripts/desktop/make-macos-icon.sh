#!/usr/bin/env bash
# macOS 适配：从 src-tauri/app-icon.png 生成带四周留白的 macOS 图标。
#
# macOS 的图标网格要求图案约占 824×824，四周留透明边；现有 icon.icns 的图案占满
# 整个 1024 画布，Dock 里会比其他应用大一圈。本脚本不修改任何现有图标，只生成
# src-tauri/icons/macos/ 下的文件，Windows 配置仍引用原来的图标。
#
# 依赖：Xcode Command Line Tools（swift、sips、iconutil）。结果可复现。
set -euo pipefail

# 有些环境残留了指向旧版 SDK 的 SDKROOT，swift 会因此找不到标准库；显式取当前 SDK。
export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"

cd "$(dirname "$0")/../.."
SOURCE="${1:-src-tauri/app-icon.png}"
OUT_DIR="src-tauri/icons/macos"
BASE="$OUT_DIR/icon-1024.png"
ICONSET="$OUT_DIR/icon.iconset"

mkdir -p "$OUT_DIR"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"

# 1. 缩放并居中到 1024×1024 的透明画布，同时检查四角 alpha 为 0。
swift - "$SOURCE" "$BASE" <<'SWIFT'
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3 else {
    fputs("usage: make-macos-icon <source> <output>\n", stderr)
    exit(2)
}
let sourceURL = URL(fileURLWithPath: args[1])
let outputURL = URL(fileURLWithPath: args[2])

guard let source = CGImageSourceCreateWithURL(sourceURL as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fputs("cannot read \(sourceURL.path)\n", stderr)
    exit(1)
}

let canvas = 1024
let inset = 100
let content = canvas - inset * 2
let space = CGColorSpaceCreateDeviceRGB()
guard let context = CGContext(
    data: nil,
    width: canvas,
    height: canvas,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: space,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("cannot create bitmap context\n", stderr)
    exit(1)
}
context.interpolationQuality = .high
context.clear(CGRect(x: 0, y: 0, width: canvas, height: canvas))
context.draw(image, in: CGRect(x: inset, y: inset, width: content, height: content))

guard let output = context.makeImage(),
      let destination = CGImageDestinationCreateWithURL(
          outputURL as CFURL, UTType.png.identifier as CFString, 1, nil
      ) else {
    fputs("cannot create destination\n", stderr)
    exit(1)
}
CGImageDestinationAddImage(destination, output, nil)
guard CGImageDestinationFinalize(destination) else {
    fputs("cannot write \(outputURL.path)\n", stderr)
    exit(1)
}

// 2. 像素检查：四角的 alpha 必须为 0，不能想当然。
guard let data = context.data else {
    fputs("no pixel buffer\n", stderr)
    exit(1)
}
let bytes = data.bindMemory(to: UInt8.self, capacity: context.bytesPerRow * canvas)
let rowBytes = context.bytesPerRow
var opaqueCorners: [String] = []
for (label, x, y) in [
    ("top-left", 0, 0),
    ("top-right", canvas - 1, 0),
    ("bottom-left", 0, canvas - 1),
    ("bottom-right", canvas - 1, canvas - 1),
] {
    let alpha = bytes[y * rowBytes + x * 4 + 3]
    if alpha != 0 {
        opaqueCorners.append("\(label)=\(alpha)")
    }
}
if !opaqueCorners.isEmpty {
    fputs("corner alpha is not 0: \(opaqueCorners.joined(separator: ", "))\n", stderr)
    exit(1)
}
print("icon-1024.png: \(canvas)×\(canvas), content \(content)×\(content), corners transparent")
SWIFT

# 2. 生成 iconset 的 10 个尺寸。
for spec in \
  "16 icon_16x16" \
  "32 icon_16x16@2x" \
  "32 icon_32x32" \
  "64 icon_32x32@2x" \
  "128 icon_128x128" \
  "256 icon_128x128@2x" \
  "256 icon_256x256" \
  "512 icon_256x256@2x" \
  "512 icon_512x512" \
  "1024 icon_512x512@2x"; do
  set -- $spec
  sips -z "$1" "$1" "$BASE" --out "$ICONSET/$2.png" >/dev/null
done

# 3. 生成 icns。
iconutil -c icns "$ICONSET" -o "$OUT_DIR/icon.icns"
rm -rf "$ICONSET"

echo "generated $OUT_DIR/icon.icns"
