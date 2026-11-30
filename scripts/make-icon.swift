// Renders the Resource Governor logo (docs/brand/logo.svg) to a PNG of the given size.
// Usage: swift scripts/make-icon.swift docs/brand/logo.svg out.png [size]
// scripts/make-icns.sh builds app/Resources/AppIcon.icns from it.
import AppKit

let args = CommandLine.arguments
guard args.count >= 3, let svg = NSImage(contentsOfFile: args[1]) else {
    FileHandle.standardError.write("usage: make-icon.swift logo.svg out.png [size]\n".data(using: .utf8)!)
    exit(2)
}
let size = args.count > 3 ? Int(args[3]) ?? 1024 : 1024
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4,
                           hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
svg.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))
