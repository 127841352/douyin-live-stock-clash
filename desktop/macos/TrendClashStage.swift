import Cocoa
import WebKit

// MARK: - Configuration & Modes

enum StageBackgroundMode: String {
    case dark
    case chroma
    case transparent

    var nsColor: NSColor {
        switch self {
        case .dark:
            return NSColor(srgbRed: 5.0 / 255.0, green: 8.0 / 255.0, blue: 17.0 / 255.0, alpha: 1.0)
        case .chroma:
            return NSColor(srgbRed: 0.0, green: 1.0, blue: 0.0, alpha: 1.0)
        case .transparent:
            return .clear
        }
    }

    var hexBackground: String {
        switch self {
        case .dark:
            return "#050811"
        case .chroma:
            return "#00FF00"
        case .transparent:
            return "transparent"
        }
    }
}

struct WindowSizePreset {
    let title: String
    let keyEquivalent: String
    let contentSize: NSSize
}

struct StageLaunchConfig {
    var port: Int = 3001
    var bgMode: StageBackgroundMode = .dark
    var hdScale: Int = 2
    var audioEnabled: Bool = true

    static func parse(arguments: [String]) -> StageLaunchConfig {
        var config = StageLaunchConfig()
        var index = 1

        while index < arguments.count {
            let arg = arguments[index]

            if let value = extractValue(arg: arg, flag: "--port", next: index + 1 < arguments.count ? arguments[index + 1] : nil, consumedNext: &index) {
                if let parsed = Int(value), (1...65535).contains(parsed) {
                    config.port = parsed
                }
            } else if let value = extractValue(arg: arg, flag: "--bg", next: index + 1 < arguments.count ? arguments[index + 1] : nil, consumedNext: &index) {
                if let parsed = StageBackgroundMode(rawValue: value.lowercased()) {
                    config.bgMode = parsed
                }
            } else if let value = extractValue(arg: arg, flag: "--hd", next: index + 1 < arguments.count ? arguments[index + 1] : nil, consumedNext: &index) {
                if let parsed = Int(value), parsed == 1 || parsed == 2 {
                    config.hdScale = parsed
                }
            } else if let value = extractValue(arg: arg, flag: "--audio", next: index + 1 < arguments.count ? arguments[index + 1] : nil, consumedNext: &index) {
                let lowered = value.lowercased()
                if lowered == "0" || lowered == "false" || lowered == "off" {
                    config.audioEnabled = false
                } else if lowered == "1" || lowered == "true" || lowered == "on" {
                    config.audioEnabled = true
                }
            }

            index += 1
        }

        return config
    }

    private static func extractValue(arg: String, flag: String, next: String?, consumedNext: inout Int) -> String? {
        let prefix = "\(flag)="
        if arg.hasPrefix(prefix) {
            return String(arg.dropFirst(prefix.count))
        }
        if arg == flag, let nextVal = next, !nextVal.hasPrefix("-") {
            consumedNext += 1
            return nextVal
        }
        return nil
    }
}

// MARK: - Custom Frameless Stage Window

@MainActor
final class StageWindow: NSWindow {
    /// Preserves exact requested broadcast dimensions (e.g. 540×960 pt = exact 1080×1920 px on 2× Retina,
    /// or 1080×1920 pt on 1× displays) instead of allowing AppKit to silently shrink the window to visibleFrame.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        guard let targetScreen = screen ?? self.screen ?? NSScreen.main else {
            return frameRect
        }

        var rect = frameRect
        let visible = targetScreen.visibleFrame

        // Keep top edge accessible beneath the macOS menu bar.
        if rect.maxY > visible.maxY {
            rect.origin.y = visible.maxY - rect.height
        }

        // Keep at least a 60pt horizontal grab margin inside the screen.
        let minVisibleX: CGFloat = 60
        if rect.maxX < visible.minX + minVisibleX {
            rect.origin.x = visible.minX + minVisibleX - rect.width
        } else if rect.minX > visible.maxX - minVisibleX {
            rect.origin.x = visible.maxX - minVisibleX
        }

        return rect
    }

    /// Supports Option + Left-Click drag anywhere on the window without blocking normal WebView clicks.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, event.modifierFlags.contains(.option) {
            performDrag(with: event)
            return
        }
        super.sendEvent(event)
    }
}

// MARK: - Custom WebView (Suppresses Cluttered Context Menu)

@MainActor
final class StageWebView: WKWebView {
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        menu.removeAllItems()
    }
}

// MARK: - Invisible Top Drag Strip

@MainActor
final class TopDragStripView: NSView {
    var shouldYieldTopLeftCorner: () -> Bool = { false }
    private let trafficLightExclusionWidth: CGFloat = 80

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let localPoint = convert(point, from: superview)
        guard bounds.contains(localPoint) else { return nil }
        if shouldYieldTopLeftCorner() && localPoint.x < trafficLightExclusionWidth {
            return nil
        }
        return self
    }

    override func mouseDown(with event: NSEvent) {
        window?.performDrag(with: event)
    }
}

// MARK: - Root Container with Top-Left Traffic-Light Hover Tracking

@MainActor
final class StageContainerView: NSView {
    var onHoverStateChanged: ((Bool) -> Void)?
    private var trackingAreaRef: NSTrackingArea?
    private let hotZoneWidth: CGFloat = 96
    private let hotZoneHeight: CGFloat = 44

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = trackingAreaRef {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingAreaRef = area
    }

    override func mouseEntered(with event: NSEvent) {
        evaluateHover(windowLocation: event.locationInWindow)
    }

    override func mouseMoved(with event: NSEvent) {
        evaluateHover(windowLocation: event.locationInWindow)
    }

    override func mouseExited(with event: NSEvent) {
        if let win = window {
            let loc = win.mouseLocationOutsideOfEventStream
            let local = convert(loc, from: nil)
            if isInTopLeftHotZone(local) {
                onHoverStateChanged?(true)
                return
            }
        }
        onHoverStateChanged?(false)
    }

    func isMouseCurrentlyInTopLeftHotZone() -> Bool {
        guard let win = window else { return false }
        let local = convert(win.mouseLocationOutsideOfEventStream, from: nil)
        return isInTopLeftHotZone(local)
    }

    private func evaluateHover(windowLocation: NSPoint) {
        let local = convert(windowLocation, from: nil)
        onHoverStateChanged?(isInTopLeftHotZone(local))
    }

    private func isInTopLeftHotZone(_ point: NSPoint) -> Bool {
        guard bounds.contains(point) else { return false }
        return point.x >= 0
            && point.x <= hotZoneWidth
            && point.y >= bounds.height - hotZoneHeight
            && point.y <= bounds.height
    }
}

// MARK: - App Delegate

@MainActor
final class StageAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    private var config: StageLaunchConfig
    private var window: StageWindow!
    private var containerView: StageContainerView!
    private var webView: StageWebView!
    private var topDragStrip: TopDragStripView!

    private var isAlwaysOnTop: Bool = false
    private var lockHideTrafficLights: Bool = false
    private var isHoveringTopLeft: Bool = false
    private var trafficLightsVisible: Bool = false

    private var isShowingRetryPage: Bool = false
    private var retryAttempt: Int = 0
    private var retryTimer: Timer?
    private var probeInFlight: Bool = false

    // Menu items for live checkmark synchronization
    private var sizeMenuItems: [(preset: WindowSizePreset, item: NSMenuItem)] = []
    private var bgDarkItem: NSMenuItem?
    private var bgChromaItem: NSMenuItem?
    private var bgTransparentItem: NSMenuItem?
    private var hdToggleItem: NSMenuItem?
    private var audioToggleItem: NSMenuItem?
    private var alwaysOnTopItem: NSMenuItem?
    private var lockHideButtonsItem: NSMenuItem?

    private let sizePresets: [WindowSizePreset] = [
        WindowSizePreset(title: "Retina 原画 1080×1920 (540×960 pt · 推荐)", keyEquivalent: "1", contentSize: NSSize(width: 540, height: 960)),
        WindowSizePreset(title: "紧凑预览 900×1600 (450×800 pt)", keyEquivalent: "2", contentSize: NSSize(width: 450, height: 800)),
        WindowSizePreset(title: "大屏高清 1350×2400 (675×1200 pt)", keyEquivalent: "3", contentSize: NSSize(width: 675, height: 1200)),
        WindowSizePreset(title: "非Retina 1:1 (1080×1920 pt)", keyEquivalent: "4", contentSize: NSSize(width: 1080, height: 1920)),
    ]

    init(config: StageLaunchConfig) {
        self.config = config
        super.init()
    }

    // MARK: - Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupWindowAndWebView()
        applyBackgroundAppearance()
        syncMenuStates()
        updateTrafficLights(visible: false, animated: false)

        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        loadStageURL()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            window.makeKeyAndOrderFront(nil)
        }
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopRetryLoop()
    }

    // MARK: - URL Construction

    private var stageURL: URL {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = config.port
        components.path = "/stage"
        components.queryItems = [
            URLQueryItem(name: "layout", value: "vertical"),
            URLQueryItem(name: "bg", value: config.bgMode.rawValue),
            URLQueryItem(name: "audio", value: config.audioEnabled ? "1" : "0"),
            URLQueryItem(name: "obs", value: "1"),
            URLQueryItem(name: "hd", value: String(config.hdScale)),
        ]
        return components.url ?? URL(string: "http://127.0.0.1:\(config.port)/stage?layout=vertical&bg=dark&audio=1&obs=1&hd=2")!
    }

    private var consoleURL: URL {
        URL(string: "http://127.0.0.1:\(config.port)/console")!
    }

    private var baseServerDisplayURL: String {
        "http://127.0.0.1:\(config.port)"
    }

    // MARK: - Window & WebView Construction

    private func setupWindowAndWebView() {
        let initialSize = NSSize(width: 540, height: 960)
        let styleMask: NSWindow.StyleMask = [
            .titled,
            .closable,
            .miniaturizable,
            .resizable,
            .fullSizeContentView,
        ]

        let initialRect = centeredFrame(forContentSize: initialSize)
        window = StageWindow(
            contentRect: initialRect,
            styleMask: styleMask,
            backing: .buffered,
            defer: false
        )

        window.title = "能量大乱斗舞台"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenNone]
        window.minSize = NSSize(width: 270, height: 480)
        window.contentMinSize = NSSize(width: 270, height: 480)
        window.contentAspectRatio = NSSize(width: 9, height: 16)
        window.setContentSize(initialSize)
        window.setFrameOrigin(centeredFrame(forContentSize: initialSize).origin)
        window.delegate = self

        containerView = StageContainerView(frame: NSRect(origin: .zero, size: initialSize))
        containerView.autoresizingMask = [.width, .height]
        containerView.onHoverStateChanged = { [weak self] hovering in
            guard let self else { return }
            self.isHoveringTopLeft = hovering
            self.refreshTrafficLights(animated: true)
        }
        window.contentView = containerView

        let webConfig = WKWebViewConfiguration()
        webConfig.mediaTypesRequiringUserActionForPlayback = []
        webConfig.allowsAirPlayForMediaPlayback = false

        let userContentController = WKUserContentController()
        let bootstrapScript = WKUserScript(
            source: Self.stageBootstrapJavaScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        userContentController.addUserScript(bootstrapScript)
        webConfig.userContentController = userContentController

        webView = StageWebView(frame: containerView.bounds, configuration: webConfig)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false
        webView.allowsLinkPreview = false
        webView.setValue(false, forKey: "drawsBackground")

        containerView.addSubview(webView)

        // Thin invisible 18pt top drag strip so user can effortlessly drag the frameless window.
        let dragStripHeight: CGFloat = 18
        topDragStrip = TopDragStripView(
            frame: NSRect(
                x: 0,
                y: containerView.bounds.height - dragStripHeight,
                width: containerView.bounds.width,
                height: dragStripHeight
            )
        )
        topDragStrip.autoresizingMask = [.width, .minYMargin]
        topDragStrip.shouldYieldTopLeftCorner = { [weak self] in
            guard let self else { return false }
            return self.trafficLightsVisible && !self.lockHideTrafficLights
        }
        containerView.addSubview(topDragStrip)
    }

    private func centeredFrame(forContentSize size: NSSize) -> NSRect {
        guard let screen = window?.screen ?? NSScreen.main else {
            return NSRect(x: 100, y: 100, width: size.width, height: size.height)
        }
        let visible = screen.visibleFrame
        let x = round(visible.midX - size.width / 2.0)
        let y: CGFloat
        if size.height <= visible.height {
            y = round(visible.midY - size.height / 2.0)
        } else {
            // Pin top flush under menu bar on compact screens while preserving exact pixel size.
            y = round(visible.maxY - size.height)
        }
        return NSRect(x: x, y: y, width: size.width, height: size.height)
    }

    // MARK: - Background & Transparency

    private func applyBackgroundAppearance() {
        let mode = config.bgMode
        switch mode {
        case .transparent:
            window.isOpaque = false
            window.hasShadow = false
            window.backgroundColor = .clear
            containerView.layer?.backgroundColor = NSColor.clear.cgColor
            webView.setValue(false, forKey: "drawsBackground")
            webView.underPageBackgroundColor = .clear
        case .chroma:
            let green = mode.nsColor
            window.isOpaque = true
            window.hasShadow = true
            window.backgroundColor = green
            containerView.layer?.backgroundColor = green.cgColor
            webView.setValue(false, forKey: "drawsBackground")
            webView.underPageBackgroundColor = green
        case .dark:
            let dark = mode.nsColor
            window.isOpaque = true
            window.hasShadow = true
            window.backgroundColor = dark
            containerView.layer?.backgroundColor = dark.cgColor
            webView.setValue(false, forKey: "drawsBackground")
            webView.underPageBackgroundColor = dark
        }
        window.invalidateShadow()
    }

    // MARK: - Traffic-Light Button Auto-Hide & Pure Broadcast Lock

    private var trafficLightButtons: [NSButton] {
        [
            window.standardWindowButton(.closeButton),
            window.standardWindowButton(.miniaturizeButton),
            window.standardWindowButton(.zoomButton),
        ].compactMap { $0 }
    }

    private func refreshTrafficLights(animated: Bool) {
        let shouldShow = !lockHideTrafficLights && isHoveringTopLeft
        updateTrafficLights(visible: shouldShow, animated: animated)
    }

    private func updateTrafficLights(visible: Bool, animated: Bool) {
        trafficLightsVisible = visible
        let buttons = trafficLightButtons
        guard !buttons.isEmpty else { return }

        if visible {
            for button in buttons {
                button.isHidden = false
            }
            if animated {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.16
                    ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                    for button in buttons {
                        button.animator().alphaValue = 1.0
                    }
                }
            } else {
                for button in buttons {
                    button.alphaValue = 1.0
                }
            }
        } else {
            if animated {
                NSAnimationContext.runAnimationGroup({ ctx in
                    ctx.duration = 0.16
                    ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
                    for button in buttons {
                        button.animator().alphaValue = 0.0
                    }
                }, completionHandler: { [weak self] in
                    Task { @MainActor [weak self] in
                        guard let self, !self.trafficLightsVisible else { return }
                        for button in self.trafficLightButtons {
                            button.isHidden = true
                        }
                    }
                })
            } else {
                for button in buttons {
                    button.alphaValue = 0.0
                    button.isHidden = true
                }
            }
        }
    }

    // MARK: - NSWindowDelegate

    func windowDidResize(_ notification: Notification) {
        syncMenuStates()
        if !trafficLightsVisible || lockHideTrafficLights {
            updateTrafficLights(visible: false, animated: false)
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        isHoveringTopLeft = containerView.isMouseCurrentlyInTopLeftHotZone()
        refreshTrafficLights(animated: false)
    }

    func windowDidResignKey(_ notification: Notification) {
        isHoveringTopLeft = containerView.isMouseCurrentlyInTopLeftHotZone()
        refreshTrafficLights(animated: false)
    }

    // MARK: - Menu Bar

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // 1. App Menu: 能量大乱斗舞台
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "能量大乱斗舞台")
        let aboutItem = NSMenuItem(title: "关于 能量大乱斗舞台", action: #selector(showAboutPanel), keyEquivalent: "")
        aboutItem.target = self
        appMenu.addItem(aboutItem)
        appMenu.addItem(.separator())
        let quitItem = NSMenuItem(title: "退出 能量大乱斗舞台", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // 2. 画面尺寸
        let sizeMenuItem = NSMenuItem()
        let sizeMenu = NSMenu(title: "画面尺寸")
        sizeMenuItems.removeAll()
        for (idx, preset) in sizePresets.enumerated() {
            let item = NSMenuItem(title: preset.title, action: #selector(selectSizePreset(_:)), keyEquivalent: preset.keyEquivalent)
            item.tag = idx
            item.target = self
            sizeMenu.addItem(item)
            sizeMenuItems.append((preset, item))
        }
        sizeMenuItem.submenu = sizeMenu
        mainMenu.addItem(sizeMenuItem)

        // 3. 舞台外观
        let appearanceMenuItem = NSMenuItem()
        let appearanceMenu = NSMenu(title: "舞台外观")

        let darkItem = NSMenuItem(title: "暗黑霓虹背景 (dark)", action: #selector(selectDarkBackground), keyEquivalent: "d")
        darkItem.target = self
        appearanceMenu.addItem(darkItem)
        bgDarkItem = darkItem

        let chromaItem = NSMenuItem(title: "绿幕抠像背景 (chroma)", action: #selector(selectChromaBackground), keyEquivalent: "g")
        chromaItem.target = self
        appearanceMenu.addItem(chromaItem)
        bgChromaItem = chromaItem

        let transparentItem = NSMenuItem(title: "原生透明背景 (transparent)", action: #selector(selectTransparentBackground), keyEquivalent: "t")
        transparentItem.target = self
        appearanceMenu.addItem(transparentItem)
        bgTransparentItem = transparentItem

        appearanceMenu.addItem(.separator())

        let hdItem = NSMenuItem(title: "2× 超清超采样 (hd=2 · 推荐)", action: #selector(toggleHdSupersampling), keyEquivalent: "h")
        hdItem.target = self
        appearanceMenu.addItem(hdItem)
        hdToggleItem = hdItem

        let audioItem = NSMenuItem(title: "开启原声 / 静音", action: #selector(toggleAudio), keyEquivalent: "m")
        audioItem.target = self
        appearanceMenu.addItem(audioItem)
        audioToggleItem = audioItem

        appearanceMenuItem.submenu = appearanceMenu
        mainMenu.addItem(appearanceMenuItem)

        // 4. 窗口与导播
        let controlMenuItem = NSMenuItem()
        let controlMenu = NSMenu(title: "窗口与导播")

        let pinItem = NSMenuItem(title: "窗口置顶 (浮在最前)", action: #selector(toggleAlwaysOnTop), keyEquivalent: "p")
        pinItem.target = self
        controlMenu.addItem(pinItem)
        alwaysOnTopItem = pinItem

        let hideBtnsItem = NSMenuItem(title: "锁定隐藏左上角三色按钮 (推流纯净模式)", action: #selector(toggleLockHideTrafficLights), keyEquivalent: "b")
        hideBtnsItem.target = self
        controlMenu.addItem(hideBtnsItem)
        lockHideButtonsItem = hideBtnsItem

        let reloadItem = NSMenuItem(title: "刷新舞台", action: #selector(reloadStage), keyEquivalent: "r")
        reloadItem.target = self
        controlMenu.addItem(reloadItem)

        let consoleItem = NSMenuItem(title: "在浏览器打开导播中控台 (/console)", action: #selector(openConsoleInBrowser), keyEquivalent: "k")
        consoleItem.target = self
        controlMenu.addItem(consoleItem)

        controlMenuItem.submenu = controlMenu
        mainMenu.addItem(controlMenuItem)

        NSApp.mainMenu = mainMenu
    }

    private func syncMenuStates() {
        let currentSize = window?.contentView?.bounds.size ?? window?.frame.size ?? NSSize(width: 540, height: 960)
        for entry in sizeMenuItems {
            let dw = abs(currentSize.width - entry.preset.contentSize.width)
            let dh = abs(currentSize.height - entry.preset.contentSize.height)
            entry.item.state = (dw <= 2.0 && dh <= 2.0) ? .on : .off
        }

        bgDarkItem?.state = config.bgMode == .dark ? .on : .off
        bgChromaItem?.state = config.bgMode == .chroma ? .on : .off
        bgTransparentItem?.state = config.bgMode == .transparent ? .on : .off

        hdToggleItem?.state = config.hdScale == 2 ? .on : .off
        audioToggleItem?.state = config.audioEnabled ? .on : .off
        alwaysOnTopItem?.state = isAlwaysOnTop ? .on : .off
        lockHideButtonsItem?.state = lockHideTrafficLights ? .on : .off
    }

    // MARK: - Menu Actions

    @objc private func showAboutPanel() {
        let scale = window.backingScaleFactor
        let contentSize = window.contentView?.bounds.size ?? window.frame.size
        let pixelW = Int(round(contentSize.width * scale))
        let pixelH = Int(round(contentSize.height * scale))

        let alert = NSAlert()
        alert.messageText = "能量大乱斗舞台 · macOS 原生推流端"
        alert.informativeText = """
        版本 1.0.0 · Apple Silicon 原生 WebKit + Metal 合成

        当前窗口：\(Int(round(contentSize.width)))×\(Int(round(contentSize.height))) pt（物理像素 \(pixelW)×\(pixelH) px @ \(Int(scale))×）
        目标服务：\(baseServerDisplayURL)
        快捷拖动：按住顶边轻拖，或按住 Option (⌥) 拖动任意位置
        """
        alert.alertStyle = .informational
        alert.addButton(withTitle: "好的")
        alert.runModal()
    }

    @objc private func selectSizePreset(_ sender: NSMenuItem) {
        let idx = sender.tag
        guard sizePresets.indices.contains(idx) else { return }
        let targetContentSize = sizePresets[idx].contentSize
        let frameSize = window.frameRect(forContentRect: NSRect(origin: .zero, size: targetContentSize)).size

        // Keep top-center anchor stable when resizing, while clamping top under menu bar.
        let oldFrame = window.frame
        let newOriginX = round(oldFrame.midX - frameSize.width / 2.0)
        let newOriginY = round(oldFrame.maxY - frameSize.height)
        var targetFrame = NSRect(origin: NSPoint(x: newOriginX, y: newOriginY), size: frameSize)
        targetFrame = window.constrainFrameRect(targetFrame, to: window.screen ?? NSScreen.main)

        window.setFrame(targetFrame, display: true, animate: true)
        syncMenuStates()
    }

    @objc private func selectDarkBackground() {
        updateBackgroundMode(.dark)
    }

    @objc private func selectChromaBackground() {
        updateBackgroundMode(.chroma)
    }

    @objc private func selectTransparentBackground() {
        updateBackgroundMode(.transparent)
    }

    private func updateBackgroundMode(_ mode: StageBackgroundMode) {
        config.bgMode = mode
        applyBackgroundAppearance()
        syncMenuStates()
        loadStageURL()
    }

    @objc private func toggleHdSupersampling() {
        config.hdScale = (config.hdScale == 2) ? 1 : 2
        syncMenuStates()
        loadStageURL()
    }

    @objc private func toggleAudio() {
        config.audioEnabled.toggle()
        syncMenuStates()
        loadStageURL()
    }

    @objc private func toggleAlwaysOnTop() {
        isAlwaysOnTop.toggle()
        window.level = isAlwaysOnTop ? .floating : .normal
        syncMenuStates()
    }

    @objc private func toggleLockHideTrafficLights() {
        lockHideTrafficLights.toggle()
        if lockHideTrafficLights {
            updateTrafficLights(visible: false, animated: true)
        } else {
            isHoveringTopLeft = containerView.isMouseCurrentlyInTopLeftHotZone()
            refreshTrafficLights(animated: true)
        }
        syncMenuStates()
    }

    @objc private func reloadStage() {
        loadStageURL()
    }

    @objc private func openConsoleInBrowser() {
        NSWorkspace.shared.open(consoleURL)
    }

    // MARK: - Stage Navigation & Graceful Auto-Retry

    private func loadStageURL() {
        stopRetryLoop()
        isShowingRetryPage = false
        retryAttempt = 0

        var request = URLRequest(url: stageURL)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 8
        webView.load(request)
    }

    private func enterRetryMode(reason: String) {
        retryAttempt += 1
        let statusHTML = makeRetryHTML(attempt: retryAttempt, reason: reason)

        if !isShowingRetryPage {
            isShowingRetryPage = true
            webView.loadHTMLString(statusHTML, baseURL: nil)
        } else {
            let escapedReason = Self.escapeForJS(reason)
            let js = "window.__updateRetryStatus && window.__updateRetryStatus(\(retryAttempt), '\(escapedReason)');"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        scheduleRetryTimer()
    }

    private func scheduleRetryTimer() {
        stopRetryLoop()
        let timer = Timer(timeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.probeServerAndReconnect()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        retryTimer = timer
    }

    private func stopRetryLoop() {
        retryTimer?.invalidate()
        retryTimer = nil
        probeInFlight = false
    }

    private func probeServerAndReconnect() {
        guard isShowingRetryPage, !probeInFlight else { return }
        probeInFlight = true

        let targetURL = stageURL
        var probeRequest = URLRequest(url: targetURL)
        probeRequest.httpMethod = "GET"
        probeRequest.cachePolicy = .reloadIgnoringLocalCacheData
        probeRequest.timeoutInterval = 1.5

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.timeoutIntervalForRequest = 1.5
        sessionConfig.timeoutIntervalForResource = 1.5
        let session = URLSession(configuration: sessionConfig)

        session.dataTask(with: probeRequest) { [weak self] _, response, error in
            session.finishTasksAndInvalidate()
            let isReachable: Bool
            if let http = response as? HTTPURLResponse, (200...399).contains(http.statusCode), error == nil {
                isReachable = true
            } else {
                isReachable = false
            }

            Task { @MainActor [weak self] in
                guard let self else { return }
                self.probeInFlight = false
                guard self.isShowingRetryPage else { return }

                if isReachable {
                    self.loadStageURL()
                } else {
                    self.retryAttempt += 1
                    let msg = error?.localizedDescription ?? "服务尚未响应"
                    let escaped = Self.escapeForJS(msg)
                    let js = "window.__updateRetryStatus && window.__updateRetryStatus(\(self.retryAttempt), '\(escaped)');"
                    _ = try? await self.webView.evaluateJavaScript(js)
                }
            }
        }.resume()
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !isShowingRetryPage else { return }
        stopRetryLoop()
        resumeWebAudioPolitely()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Automatically recover if WebKit's content process is reclaimed during long 8h+ streams.
        loadStageURL()
    }

    private func handleNavigationFailure(_ error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        enterRetryMode(reason: nsError.localizedDescription)
    }

    private func resumeWebAudioPolitely() {
        guard config.audioEnabled else { return }
        let js = "window.__trendClashResumeAudio && window.__trendClashResumeAudio();"
        webView.evaluateJavaScript(js, completionHandler: nil)

        // Follow-up passes in case React mounts AudioContext asynchronously right after load.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, self.config.audioEnabled, !self.isShowingRetryPage else { return }
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.25) { [weak self] in
            guard let self, self.config.audioEnabled, !self.isShowingRetryPage else { return }
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    // MARK: - Injected Helpers & Status Page

    private static let stageBootstrapJavaScript: String = """
    (function() {
      if (window.__trendClashNativeBootstrapped) return;
      window.__trendClashNativeBootstrapped = true;

      // 1. Track WebAudio AudioContexts for zero-click auto-resume in native WebKit
      var trackedContexts = new Set();
      var NativeAudioContext = window.AudioContext || window.webkitAudioContext;
      if (typeof NativeAudioContext === 'function') {
        var WrappedAudioContext = function AudioContext() {
          var args = Array.prototype.slice.call(arguments);
          var instance = new NativeAudioContext(...args);
          trackedContexts.add(instance);
          var origClose = typeof instance.close === 'function' ? instance.close.bind(instance) : null;
          if (origClose) {
            instance.close = function() {
              trackedContexts.delete(instance);
              return origClose();
            };
          }
          return instance;
        };
        WrappedAudioContext.prototype = NativeAudioContext.prototype;
        if (window.AudioContext) { window.AudioContext = WrappedAudioContext; }
        if (window.webkitAudioContext) { window.webkitAudioContext = WrappedAudioContext; }
      }

      window.__trendClashResumeAudio = function() {
        try {
          var params = new URLSearchParams(window.location.search);
          if (params.get('audio') === '0' || params.get('audio') === 'false') {
            return;
          }
        } catch (_) {}
        trackedContexts.forEach(function(ctx) {
          try {
            if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
              ctx.resume().catch(function() {});
            }
          } catch (_) {}
        });
      };

      // 2. Suppress rubber-band overscroll & text selection clutter
      var injectStyle = function() {
        if (document.getElementById('__trendclash_native_css')) return;
        var style = document.createElement('style');
        style.id = '__trendclash_native_css';
        style.textContent = 'html, body { overscroll-behavior: none !important; -webkit-user-select: none !important; user-select: none !important; -webkit-user-drag: none !important; }';
        (document.head || document.documentElement).appendChild(style);
      };
      if (document.head || document.documentElement) {
        injectStyle();
      } else {
        document.addEventListener('DOMContentLoaded', injectStyle, { once: true });
      }

      // 3. Suppress default right-click context menu clutter
      document.addEventListener('contextmenu', function(e) {
        e.preventDefault();
      }, { capture: true });
    })();
    """

    private func makeRetryHTML(attempt: Int, reason: String) -> String {
        let escapedReason = Self.escapeForHTML(reason)
        let serverAddr = Self.escapeForHTML(baseServerDisplayURL)
        return """
        <!DOCTYPE html>
        <html lang="zh-CN">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            html, body {
              width: 100%;
              height: 100%;
              overflow: hidden;
              overscroll-behavior: none;
              background: radial-gradient(circle at 50% 34%, rgba(255, 59, 78, 0.16), transparent 58%),
                          radial-gradient(circle at 50% 68%, rgba(56, 189, 248, 0.12), transparent 60%),
                          #050811;
              color: #e2e8f0;
              font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif;
              -webkit-user-select: none;
              user-select: none;
              display: flex;
              align-items: center;
              justify-content: center;
            }
            .card {
              width: min(86%, 400px);
              padding: 32px 26px;
              border-radius: 20px;
              background: rgba(11, 16, 32, 0.88);
              border: 1px solid rgba(148, 163, 184, 0.18);
              box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
              text-align: center;
            }
            .badge {
              width: 64px;
              height: 64px;
              margin: 0 auto 18px;
              border-radius: 16px;
              background: linear-gradient(135deg, #ff3b4e 0%, #f59e0b 55%, #ffd166 100%);
              color: #090d1a;
              font-size: 32px;
              font-weight: 900;
              line-height: 64px;
              box-shadow: 0 10px 30px rgba(255, 59, 78, 0.35);
            }
            h1 {
              font-size: 18px;
              font-weight: 700;
              color: #ffffff;
              letter-spacing: 0.4px;
              margin-bottom: 10px;
            }
            .url {
              display: inline-block;
              padding: 5px 12px;
              border-radius: 999px;
              background: rgba(56, 189, 248, 0.12);
              border: 1px solid rgba(56, 189, 248, 0.3);
              color: #7dd3fc;
              font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
              font-size: 12px;
              margin-bottom: 18px;
            }
            .spinner-row {
              display: inline-flex;
              align-items: center;
              gap: 10px;
              font-size: 13px;
              color: #cbd5e1;
              margin-bottom: 14px;
            }
            .spinner {
              width: 16px;
              height: 16px;
              border-radius: 50%;
              border: 2px solid rgba(255, 209, 102, 0.28);
              border-top-color: #ffd166;
              animation: spin 0.9s linear infinite;
            }
            .hint {
              font-size: 12px;
              line-height: 1.6;
              color: #94a3b8;
            }
            .meta {
              margin-top: 14px;
              padding-top: 12px;
              border-top: 1px solid rgba(148, 163, 184, 0.14);
              font-size: 11px;
              color: #64748b;
              word-break: break-all;
            }
            @keyframes spin {
              to { transform: rotate(360deg); }
            }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="badge">斗</div>
            <h1>正在连接本地舞台服务 \(serverAddr) …</h1>
            <div class="url">\(serverAddr)/stage</div>
            <div class="spinner-row">
              <span class="spinner"></span>
              <span id="retry-label">每 2 秒自动重连 · 第 \(attempt) 次尝试</span>
            </div>
            <p class="hint">
              服务启动或热重启完成后将自动进入 9:16 原画舞台。<br/>
              按 ⌘R 可立即重试，按 ⌥ + 拖动可移动窗口。
            </p>
            <div class="meta" id="retry-reason">\(escapedReason)</div>
          </div>
          <script>
            window.__updateRetryStatus = function(attempt, reason) {
              var label = document.getElementById('retry-label');
              if (label) label.textContent = '每 2 秒自动重连 · 第 ' + attempt + ' 次尝试';
              var detail = document.getElementById('retry-reason');
              if (detail && reason) detail.textContent = reason;
            };
          </script>
        </body>
        </html>
        """
    }

    private static func escapeForHTML(_ input: String) -> String {
        input
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&#39;")
    }

    private static func escapeForJS(_ input: String) -> String {
        input
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
    }
}

// MARK: - Application Entry Point

MainActor.assumeIsolated {
    let launchConfig = StageLaunchConfig.parse(arguments: CommandLine.arguments)
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let stageDelegate = StageAppDelegate(config: launchConfig)
    app.delegate = stageDelegate
    app.run()
}
