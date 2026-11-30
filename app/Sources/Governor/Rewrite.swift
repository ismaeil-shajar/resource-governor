import SwiftUI
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import GovernorCore

/// "Rewrite with Claude": select text in any app → ⌃⌥R (or right-click → Services) → Claude Haiku rewrites it in a tone →
/// ↩ replaces the selection, ⌘C copies. Runs through the user's own `claude` login.
@MainActor
final class RewriteController: NSObject, NSWindowDelegate {
    static let shared = RewriteController()
    nonisolated static let enabledKey = "rewriteEnabled"
    static let hotKeyID: UInt32 = 2

    private var panel: NSPanel?
    private let model = RewriteModel()

    nonisolated static var isEnabled: Bool { UserDefaults.standard.object(forKey: enabledKey) as? Bool ?? true }

    func install() {
        NSApp.servicesProvider = RewriteServiceProvider.shared
        NSUpdateDynamicServices()
        applyEnabled()
    }

    func applyEnabled() {
        if Self.isEnabled {
            HotKeys.register(id: Self.hotKeyID, keyCode: kVK_ANSI_R, modifiers: controlKey | optionKey) {
                Task { await RewriteController.shared.hotKeyPressed() }
            }
        } else {
            HotKeys.unregister(id: Self.hotKeyID)
            close()
        }
    }

    /// ⌃⌥R: copy the selection out of the front app, then show the panel and start rewriting.
    func hotKeyPressed() async {
        if let panel, panel.isVisible { close(); return }
        let source = NSWorkspace.shared.frontmostApplication
        let fromOtherApp = source?.processIdentifier != ProcessInfo.processInfo.processIdentifier
        var text = ""
        if fromOtherApp, AXIsProcessTrusted() { text = await TextBridge.copySelection() ?? "" }
        open(text: text, source: fromOtherApp ? source : nil)
    }

    /// Opens the panel with `text`; `source` is the app whose selection ↩ replaces (nil: copy only).
    func open(text: String, source: NSRunningApplication?) {
        model.reset(text: text, source: source)
        let p = panel ?? makePanel()
        p.contentView = NSHostingView(rootView: RewriteView(model: model, replace: { [weak self] in self?.replace() },
                                                            copy: { [weak self] in self?.copyResult() },
                                                            close: { [weak self] in self?.close() }))
        p.setContentSize(p.contentView!.fittingSize)
        position(p)
        NSApp.activate()
        p.makeKeyAndOrderFront(nil)
        panel = p
        if !model.original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { model.run() }
    }

    func close() { panel?.orderOut(nil); model.cancel() }

    /// Screenshots (`--capture`): the panel with a finished rewrite, no Claude call.
    func showDemo(text: String, result: String, style: RewriteStyle, sourceName: String) {
        open(text: "", source: nil)
        model.original = text
        model.style = style
        model.demoSource = sourceName
        model.phase = .done(result)
        panel?.setContentSize(panel!.contentView!.fittingSize)
    }

    private func copyResult() {
        guard let result = model.result else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(result, forType: .string)
        close()
    }

    private func replace() {
        guard let result = model.result else { return }
        guard let source = model.source, AXIsProcessTrusted() else { copyResult(); return }
        close()
        Task { await TextBridge.paste(result, into: source) }
    }

    private func position(_ p: NSPanel) {
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        guard let f = screen?.visibleFrame else { p.center(); return }
        var origin = NSPoint(x: mouse.x - p.frame.width / 2, y: mouse.y - p.frame.height - 16)
        if origin.y < f.minY { origin.y = mouse.y + 16 }
        origin.x = min(max(origin.x, f.minX + 8), f.maxX - p.frame.width - 8)
        origin.y = min(max(origin.y, f.minY + 8), f.maxY - p.frame.height - 8)
        p.setFrameOrigin(origin)
    }

    nonisolated func windowDidResignKey(_ notification: Notification) {
        Task { @MainActor in self.close() }
    }

    private func makePanel() -> NSPanel {
        let p = RewritePanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 360),
                             styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        p.titlebarAppearsTransparent = true
        p.titleVisibility = .hidden
        p.isMovableByWindowBackground = true
        p.level = .floating
        p.isFloatingPanel = true
        p.hidesOnDeactivate = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { p.standardWindowButton(b)?.isHidden = true }
        p.delegate = self
        return p
    }
}

private final class RewritePanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { RewriteController.shared.close() }
}

@MainActor @Observable
final class RewriteModel {
    enum Phase: Equatable { case idle, running, done(String), failed(String) }

    var original = ""
    var phase: Phase = .idle
    var style: RewriteStyle = RewriteStyle(rawValue: UserDefaults.standard.string(forKey: RewriteStyle.storageKey) ?? "") ?? .default
    private(set) var source: NSRunningApplication?
    /// Screenshots only: pretend the selection came from this app.
    var demoSource: String?
    var sourceName: String? { source?.localizedName ?? demoSource }
    private var task: Task<Void, Never>?

    var result: String? { if case .done(let s) = phase { s } else { nil } }

    func reset(text: String, source: NSRunningApplication?) {
        cancel()
        original = text
        self.source = source
        demoSource = nil
        phase = .idle
    }

    func run(_ newStyle: RewriteStyle? = nil) {
        if let newStyle {
            style = newStyle
            UserDefaults.standard.set(newStyle.rawValue, forKey: RewriteStyle.storageKey)
        }
        cancel()
        phase = .running
        let text = original, style = style
        task = Task {
            let next: Phase
            do { next = .done(try await RewriteRunner.run(text, style: style)) }
            catch { next = .failed(error.localizedDescription) }
            if !Task.isCancelled { phase = next }
        }
    }

    func cancel() { task?.cancel(); task = nil }
}

private struct RewriteView: View {
    @Bindable var model: RewriteModel
    let replace: () -> Void
    let copy: () -> Void
    let close: () -> Void
    @State private var trusted = AXIsProcessTrusted()

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "wand.and.stars").foregroundStyle(Theme.amber)
                Text("Rewrite with Claude").font(.headline)
                Text("Haiku").font(.caption).foregroundStyle(.secondary)
                Spacer()
                if let name = model.sourceName {
                    Text(name).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }

            if !trusted && model.demoSource == nil {
                HStack(spacing: 8) {
                    Image(systemName: "hand.raised").foregroundStyle(Theme.amber)
                    Text("Allow Accessibility to read the selection and replace it in place. Until then: type or paste below, then copy.")
                        .font(.caption).fixedSize(horizontal: false, vertical: true)
                    Button("Allow…") { RewriteAccess.request(); trusted = AXIsProcessTrusted() }.controlSize(.small)
                }
                .padding(8).background(Theme.amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }

            TextEditor(text: $model.original)
                .font(.callout).foregroundStyle(.secondary)
                .scrollContentBackground(.hidden)
                .padding(6).frame(height: 70)
                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
                .overlay(alignment: .topLeading) {
                    if model.original.isEmpty {
                        Text("Nothing selected — type or paste text").font(.callout).foregroundStyle(.tertiary).padding(11).allowsHitTesting(false)
                    }
                }

            HStack(spacing: 6) {
                ForEach(Array(RewriteStyle.allCases.enumerated()), id: \.element) { i, s in
                    Button { model.run(s) } label: {
                        Label(s.label, systemImage: s.symbol).font(.callout)
                            .foregroundStyle(model.style == s ? Color.black : Color.primary)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(model.style == s ? AnyShapeStyle(Theme.amber) : AnyShapeStyle(.quaternary),
                                        in: RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut(KeyEquivalent(Character("\(i + 1)")), modifiers: .command)
                    .help("\(s.label) (⌘\(i + 1))")
                    .disabled(model.original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }

            Group {
                switch model.phase {
                case .idle:
                    Text("Pick a tone.").foregroundStyle(.secondary)
                case .running:
                    HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Rewriting (\(model.style.label.lowercased()))…").foregroundStyle(.secondary) }
                case .done(let s):
                    ScrollView { Text(s).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                case .failed(let why):
                    Label(why, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.red).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 90, maxHeight: 220, alignment: .topLeading)
            .padding(10)
            .background(.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))

            HStack {
                Text("esc to close").font(.caption).foregroundStyle(.tertiary)
                Spacer()
                Button("Retry") { model.run() }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(model.phase == .running || model.original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if (model.source != nil && trusted) || model.demoSource != nil {
                    Button("Copy") { copy() }
                        .keyboardShortcut("c", modifiers: [.command, .shift])
                        .help("Copy to clipboard (⇧⌘C)")
                        .disabled(model.result == nil)
                    Button("Replace") { replace() }
                        .keyboardShortcut(.defaultAction)
                        .help("Replace the selection (↩)")
                        .disabled(model.result == nil)
                } else {
                    Button("Copy") { copy() }
                        .keyboardShortcut(.defaultAction)
                        .help("Copy to clipboard (↩)")
                        .disabled(model.result == nil)
                }
            }
        }
        .padding(16)
        .frame(width: 560)
    }
}

enum RewriteAccess {
    /// Shows the system prompt (first time) and opens Privacy & Security → Accessibility.
    @MainActor static func request() {
        let key = "AXTrustedCheckOptionPrompt"   // kAXTrustedCheckOptionPrompt
        _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }
}

/// Moves text in and out of the front app with ⌘C / ⌘V, leaving the user's clipboard as it was.
@MainActor
enum TextBridge {
    /// Copies the front app's selection; nil when nothing is selected. Needs Accessibility.
    static func copySelection() async -> String? {
        await waitForModifiersReleased()
        let pb = NSPasteboard.general
        let saved = snapshot(pb)
        let before = pb.changeCount
        postKey(CGKeyCode(kVK_ANSI_C))
        var text: String?
        for _ in 0..<24 {   // up to ~600 ms
            try? await Task.sleep(for: .milliseconds(25))
            if pb.changeCount != before { text = pb.string(forType: .string); break }
        }
        if pb.changeCount != before { restore(saved, to: pb) }
        return text
    }

    /// Brings `app` back, pastes `text` over its selection, then restores the clipboard.
    static func paste(_ text: String, into app: NSRunningApplication) async {
        app.activate()
        for _ in 0..<40 where NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
            try? await Task.sleep(for: .milliseconds(25))
        }
        try? await Task.sleep(for: .milliseconds(80))
        let pb = NSPasteboard.general
        let saved = snapshot(pb)
        pb.clearContents()
        pb.setString(text, forType: .string)
        pb.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))   // clipboard managers: skip
        postKey(CGKeyCode(kVK_ANSI_V))
        try? await Task.sleep(for: .milliseconds(700))   // Electron / web views read the pasteboard late
        restore(saved, to: pb)
    }

    private static func waitForModifiersReleased() async {
        for _ in 0..<40 where !NSEvent.modifierFlags.intersection([.control, .option, .command, .shift]).isEmpty {
            try? await Task.sleep(for: .milliseconds(25))
        }
    }

    private static func postKey(_ key: CGKeyCode) {
        let src = CGEventSource(stateID: .combinedSessionState)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: key, keyDown: down)
            e?.flags = .maskCommand
            e?.post(tap: .cghidEventTap)
        }
    }

    private static func snapshot(_ pb: NSPasteboard) -> [[NSPasteboard.PasteboardType: Data]] {
        (pb.pasteboardItems ?? []).map { item in
            var d: [NSPasteboard.PasteboardType: Data] = [:]
            for t in item.types { if let data = item.data(forType: t) { d[t] = data } }
            return d
        }
    }

    private static func restore(_ items: [[NSPasteboard.PasteboardType: Data]], to pb: NSPasteboard) {
        pb.clearContents()
        guard !items.isEmpty else { return }
        pb.writeObjects(items.map { d in
            let item = NSPasteboardItem()
            for (t, data) in d { item.setData(data, forType: t) }
            return item
        })
    }
}

/// Right-click → Services: "Rewrite with Claude: <Tone>" replaces the selection directly; "Rewrite with Claude…" opens the panel.
/// Declared under NSServices in Info.plist (scripts/bundle-app.sh).
final class RewriteServiceProvider: NSObject, Sendable {
    static let shared = RewriteServiceProvider()

    /// Synchronous by contract: the calling app waits (NSTimeout) for the rewritten text on the pasteboard.
    @objc func rewriteText(_ pboard: NSPasteboard, userData: String?, error out: AutoreleasingUnsafeMutablePointer<NSString?>) {
        guard RewriteController.isEnabled else { out.pointee = "Rewrite with Claude is turned off in Governor → Features."; return }
        guard let text = pboard.string(forType: .string) else { out.pointee = "No text selected."; return }
        let style = RewriteStyle(rawValue: userData ?? "") ?? .default
        do {
            let result = try RewriteRunner.runSync(text, style: style)
            pboard.clearContents()
            pboard.setString(result, forType: .string)
        } catch {
            out.pointee = error.localizedDescription as NSString
        }
    }

    @objc func rewriteWithPanel(_ pboard: NSPasteboard, userData: String?, error out: AutoreleasingUnsafeMutablePointer<NSString?>) {
        let text = pboard.string(forType: .string) ?? ""
        let source = NSWorkspace.shared.frontmostApplication
        Task { @MainActor in
            guard RewriteController.isEnabled else { return }
            RewriteController.shared.open(text: text, source: source?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : source)
        }
    }
}
