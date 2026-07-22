import AppKit
import Foundation

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
let outputDirectory = root.appendingPathComponent("extension/icons", isDirectory: true)
try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)

for size in [16, 48, 128] {
    guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        throw NSError(domain: "IconGenerator", code: 1)
    }

    bitmap.size = NSSize(width: size, height: size)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    NSGraphicsContext.current?.imageInterpolation = .high

    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: size, height: size).fill()

    let inset = max(1.0, CGFloat(size) * 0.035)
    let rect = NSRect(
        x: inset,
        y: inset,
        width: CGFloat(size) - inset * 2,
        height: CGFloat(size) - inset * 2
    )
    let background = NSBezierPath(
        roundedRect: rect,
        xRadius: CGFloat(size) * 0.24,
        yRadius: CGFloat(size) * 0.24
    )
    NSColor(calibratedRed: 0.15, green: 0.39, blue: 0.92, alpha: 1).setFill()
    background.fill()

    let route = NSBezierPath()
    route.lineWidth = max(1.4, CGFloat(size) * 0.085)
    route.lineCapStyle = .round
    route.lineJoinStyle = .round
    let s = CGFloat(size)
    route.move(to: NSPoint(x: s * 0.27, y: s * 0.28))
    route.line(to: NSPoint(x: s * 0.48, y: s * 0.50))
    route.line(to: NSPoint(x: s * 0.70, y: s * 0.72))
    route.move(to: NSPoint(x: s * 0.48, y: s * 0.50))
    route.line(to: NSPoint(x: s * 0.70, y: s * 0.50))
    NSColor.white.setStroke()
    route.stroke()

    let arrow = NSBezierPath()
    arrow.lineWidth = route.lineWidth
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.move(to: NSPoint(x: s * 0.58, y: s * 0.72))
    arrow.line(to: NSPoint(x: s * 0.70, y: s * 0.72))
    arrow.line(to: NSPoint(x: s * 0.70, y: s * 0.60))
    arrow.move(to: NSPoint(x: s * 0.58, y: s * 0.50))
    arrow.line(to: NSPoint(x: s * 0.70, y: s * 0.50))
    arrow.line(to: NSPoint(x: s * 0.70, y: s * 0.38))
    arrow.stroke()

    NSGraphicsContext.restoreGraphicsState()

    guard let data = bitmap.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "IconGenerator", code: 2)
    }
    let output = outputDirectory.appendingPathComponent("icon-\(size).png")
    try data.write(to: output, options: .atomic)
    print("Created \(output.path) (\(size)x\(size))")
}
