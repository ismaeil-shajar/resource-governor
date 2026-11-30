import AppKit
import Carbon.HIToolbox

/// Global hot keys (Carbon: no Accessibility permission needed). One event handler, dispatched by hot-key id.
@MainActor
enum HotKeys {
    nonisolated(unsafe) private static var actions: [UInt32: @Sendable () -> Void] = [:]
    private static var refs: [UInt32: EventHotKeyRef] = [:]
    private static var installed = false
    private static let signature = OSType(0x474F_5652)   // 'GOVR'

    /// `action` runs on the main actor.
    static func register(id: UInt32, keyCode: Int, modifiers: Int, action: @escaping @MainActor () -> Void) {
        installHandler()
        actions[id] = { Task { @MainActor in action() } }
        if let old = refs.removeValue(forKey: id) { UnregisterEventHotKey(old) }
        var ref: EventHotKeyRef?
        RegisterEventHotKey(UInt32(keyCode), UInt32(modifiers), EventHotKeyID(signature: signature, id: id), GetApplicationEventTarget(), 0, &ref)
        if let ref { refs[id] = ref }
    }

    static func unregister(id: UInt32) {
        if let old = refs.removeValue(forKey: id) { UnregisterEventHotKey(old) }
        actions[id] = nil
    }

    private static func installHandler() {
        guard !installed else { return }
        installed = true
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var hk = EventHotKeyID()
            let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                           nil, MemoryLayout<EventHotKeyID>.size, nil, &hk)
            if status == noErr { HotKeys.actions[hk.id]?() }
            return noErr
        }, 1, &spec, nil, nil)
    }
}
