import Cocoa
import CoreGraphics

// Generates a crisp vector-drawn macOS .iconset featuring a glossy red/gold 「斗」 emblem.

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: GenerateIcon <output.iconset directory>\n", stderr)
    exit(1)
}

let iconsetURL = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: iconsetURL, withIntermediateDirectories: true)

let iconSpecs: [(filename: String, pixels: Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

func renderIconImage(pixelSize: Int) -> Data? {
    let s = CGFloat(pixelSize)
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pixelSize,
        pixelsHigh: pixelSize,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        return nil
    }
    rep.size = NSSize(width: s, height: s)

    guard let graphicsContext = NSGraphicsContext(bitmapImageRep: rep) else {
        return nil
    }

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = graphicsContext
    let ctx = graphicsContext.cgContext
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high

    let colorSpace = CGColorSpaceCreateDeviceRGB()

    // macOS standard icon inset (~9.5% margin around squircle)
    let inset = s * 0.092
    let cardRect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let cornerRadius = cardRect.width * 0.225
    let cardPath = CGPath(roundedRect: cardRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    // Outer ambient drop shadow
    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -s * 0.022),
        blur: s * 0.045,
        color: CGColor(srgbRed: 0.0, green: 0.0, blue: 0.0, alpha: 0.52)
    )
    ctx.addPath(cardPath)
    ctx.setFillColor(CGColor(srgbRed: 0.08, green: 0.03, blue: 0.08, alpha: 1.0))
    ctx.fillPath()
    ctx.restoreGState()

    // Clip to squircle card
    ctx.saveGState()
    ctx.addPath(cardPath)
    ctx.clip()

    // Rich crimson-to-obsidian diagonal base gradient
    let bgColors = [
        CGColor(srgbRed: 0.98, green: 0.20, blue: 0.28, alpha: 1.0), // Bright Bull Red
        CGColor(srgbRed: 0.74, green: 0.07, blue: 0.19, alpha: 1.0), // Deep Crimson
        CGColor(srgbRed: 0.11, green: 0.04, blue: 0.12, alpha: 1.0), // Midnight Arena Navy-Plum
    ] as CFArray
    if let bgGradient = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0.0, 0.48, 1.0]) {
        ctx.drawLinearGradient(
            bgGradient,
            start: CGPoint(x: cardRect.minX, y: cardRect.maxY),
            end: CGPoint(x: cardRect.maxX, y: cardRect.minY),
            options: []
        )
    }

    // Warm golden top-left spotlight bloom
    let glowColors = [
        CGColor(srgbRed: 1.0, green: 0.84, blue: 0.38, alpha: 0.42),
        CGColor(srgbRed: 1.0, green: 0.42, blue: 0.20, alpha: 0.14),
        CGColor(srgbRed: 1.0, green: 0.20, blue: 0.20, alpha: 0.0),
    ] as CFArray
    if let glowGradient = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: [0.0, 0.45, 1.0]) {
        let center = CGPoint(x: cardRect.minX + cardRect.width * 0.34, y: cardRect.maxY - cardRect.height * 0.26)
        ctx.drawRadialGradient(
            glowGradient,
            startCenter: center,
            startRadius: 0,
            endCenter: center,
            endRadius: cardRect.width * 0.72,
            options: []
        )
    }

    // Subtle rising candlestick silhouettes in lower backdrop (skip at tiny 16px size for clarity)
    if pixelSize >= 32 {
        struct Candle {
            let xFrac: CGFloat
            let bottomFrac: CGFloat
            let heightFrac: CGFloat
            let wickTopFrac: CGFloat
            let isBull: Bool
        }
        let candles: [Candle] = [
            Candle(xFrac: 0.16, bottomFrac: 0.14, heightFrac: 0.18, wickTopFrac: 0.38, isBull: false),
            Candle(xFrac: 0.30, bottomFrac: 0.18, heightFrac: 0.26, wickTopFrac: 0.50, isBull: true),
            Candle(xFrac: 0.70, bottomFrac: 0.16, heightFrac: 0.22, wickTopFrac: 0.45, isBull: false),
            Candle(xFrac: 0.84, bottomFrac: 0.22, heightFrac: 0.36, wickTopFrac: 0.66, isBull: true),
        ]
        let barW = cardRect.width * 0.075
        let wickW = max(1.0, cardRect.width * 0.016)
        for c in candles {
            let cx = cardRect.minX + cardRect.width * c.xFrac
            let by = cardRect.minY + cardRect.height * c.bottomFrac
            let bh = cardRect.height * c.heightFrac
            let topY = cardRect.minY + cardRect.height * c.wickTopFrac
            let fill = c.isBull
                ? CGColor(srgbRed: 1.0, green: 0.82, blue: 0.38, alpha: 0.22)
                : CGColor(srgbRed: 0.16, green: 0.90, blue: 0.62, alpha: 0.18)
            ctx.setFillColor(fill)
            ctx.fill(CGRect(x: cx - wickW / 2, y: by - cardRect.height * 0.04, width: wickW, height: topY - by + cardRect.height * 0.04))
            let barPath = CGPath(
                roundedRect: CGRect(x: cx - barW / 2, y: by, width: barW, height: bh),
                cornerWidth: barW * 0.25,
                cornerHeight: barW * 0.25,
                transform: nil
            )
            ctx.addPath(barPath)
            ctx.fillPath()
        }
    }

    // Subtle top specular glass sheen
    let sheenRect = CGRect(
        x: cardRect.minX,
        y: cardRect.midY + cardRect.height * 0.04,
        width: cardRect.width,
        height: cardRect.height * 0.46
    )
    let sheenColors = [
        CGColor(srgbRed: 1.0, green: 0.96, blue: 0.88, alpha: 0.18),
        CGColor(srgbRed: 1.0, green: 0.96, blue: 0.88, alpha: 0.0),
    ] as CFArray
    if let sheenGrad = CGGradient(colorsSpace: colorSpace, colors: sheenColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            sheenGrad,
            start: CGPoint(x: sheenRect.midX, y: sheenRect.maxY),
            end: CGPoint(x: sheenRect.midX, y: sheenRect.minY),
            options: []
        )
    }

    // Golden metallic 「斗」 glyph centered cleanly
    let glyph = "斗" as NSString
    let fontSize = cardRect.width * 0.58
    let font = NSFont(name: "PingFangSC-Semibold", size: fontSize)
        ?? NSFont(name: "STHeitiSC-Medium", size: fontSize)
        ?? NSFont.systemFont(ofSize: fontSize, weight: .black)

    let shadow = NSShadow()
    shadow.shadowColor = NSColor(srgbRed: 0.16, green: 0.01, blue: 0.03, alpha: 0.72)
    shadow.shadowOffset = NSSize(width: 0, height: -s * 0.025)
    shadow.shadowBlurRadius = s * 0.042

    let goldTextColor = NSColor(srgbRed: 1.0, green: 0.90, blue: 0.56, alpha: 1.0)
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: goldTextColor,
        .shadow: shadow,
        .strokeColor: NSColor(srgbRed: 1.0, green: 0.98, blue: 0.88, alpha: 0.45),
        .strokeWidth: -1.8,
    ]
    let glyphSize = glyph.size(withAttributes: attrs)
    let drawOrigin = NSPoint(
        x: cardRect.midX - glyphSize.width / 2.0,
        y: cardRect.midY - glyphSize.height / 2.0 + cardRect.height * 0.02
    )
    glyph.draw(at: drawOrigin, withAttributes: attrs)

    ctx.restoreGState()

    // Crisp gold-crimson inner border stroke
    ctx.saveGState()
    let borderWidth = max(1.0, s * 0.018)
    let borderRect = cardRect.insetBy(dx: borderWidth / 2.0, dy: borderWidth / 2.0)
    let borderPath = CGPath(
        roundedRect: borderRect,
        cornerWidth: max(1.0, cornerRadius - borderWidth / 2.0),
        cornerHeight: max(1.0, cornerRadius - borderWidth / 2.0),
        transform: nil
    )
    ctx.addPath(borderPath)
    ctx.setLineWidth(borderWidth)
    ctx.setStrokeColor(CGColor(srgbRed: 1.0, green: 0.83, blue: 0.42, alpha: 0.78))
    ctx.strokePath()
    ctx.restoreGState()

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
}

for spec in iconSpecs {
    guard let pngData = renderIconImage(pixelSize: spec.pixels) else {
        fputs("Failed to render \(spec.filename)\n", stderr)
        exit(1)
    }
    let outURL = iconsetURL.appendingPathComponent(spec.filename)
    try pngData.write(to: outURL)
}
