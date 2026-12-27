// Draws the app's icon: swift scripts/app-icon.swift && the result is app/Resources/AppIcon.icns.
// Only shapes of its own, since Apple's symbols may not be used in an app icon.

import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let space = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(
        colorSpace: space,
        components: [16, 8, 0].map { CGFloat((hex >> $0) & 255) / 255 } + [alpha])!
}

func icon(_ size: Int) -> CGImage {
    let context = CGContext(
        data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.scaleBy(x: CGFloat(size) / 1024, y: CGFloat(size) / 1024)
    func fill(_ rect: CGRect, _ radius: CGFloat, _ fill: CGColor) {
        context.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
        context.setFillColor(fill)
        context.fillPath()
    }
    // The background, on Apple's grid of 824 points in 1024.
    context.saveGState()
    context.addPath(
        CGPath(
            roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185,
            transform: nil))
    context.clip()
    context.drawLinearGradient(
        CGGradient(colorsSpace: space, colors: [color(0x4AA3FF), color(0x0A5BD6)] as CFArray, locations: nil)!,
        start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])
    context.restoreGState()
    // A bank book: pages behind a cover with a spine, and three lines of a ledger.
    fill(CGRect(x: 318, y: 262, width: 420, height: 500), 44, color(0xBBD9FB))
    fill(CGRect(x: 290, y: 290, width: 420, height: 500), 44, color(0xFFFFFF))
    fill(CGRect(x: 356, y: 290, width: 14, height: 500), 0, color(0xC9DDF5))
    for (row, width) in [(0, 220), (1, 160), (2, 220)] as [(CGFloat, CGFloat)] {
        fill(CGRect(x: 430, y: 636 - row * 92, width: width, height: 34), 17, color(row == 1 ? 0x0A5BD6 : 0x9DBFE8))
    }
    return context.makeImage()!
}

let resources = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../app/Resources")
let set = FileManager.default.temporaryDirectory.appending(path: "AppIcon-\(UUID().uuidString).iconset")
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: set) }
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        let file = CGImageDestinationCreateWithURL(
            set.appending(path: name) as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(file, icon(points * scale), nil)
        CGImageDestinationFinalize(file)
    }
}
let iconutil = try Process.run(
    URL(filePath: "/usr/bin/iconutil"),
    arguments: ["-c", "icns", set.path, "-o", resources.appending(path: "AppIcon.icns").standardized.path])
iconutil.waitUntilExit()
