import UIKit
import Capacitor

/// The app's Capacitor bridge view controller (created by SceneDelegate). Exists to register the app's own
/// local plugins: Capacitor only auto-discovers plugins that come from npm packages (capacitor.config.json's
/// packageClassList), so plugins that live in the App target are registered here by hand.
@objc(DripBridgeViewController)
class DripBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(BoostLiveActivityPlugin())
        bridge?.registerPluginInstance(DripHapticsPlugin())
    }
}

/// DripHaptics - the app's touch feedback through the Taptic Engine.
/// JS side: src/lib/feel/haptics.ts (one `play({ kind })` call; builds without this plugin simply stay silent on iOS,
/// because WKWebView ignores navigator.vibrate). Android twin: DripHapticsPlugin.java.
///
/// Lives in this file (not its own) so it is part of the App target without a project-file change.
/// Registered by DripBridgeViewController.capacitorDidLoad() above (local plugins are not auto-discovered).
///
/// kinds: select, arm, light, medium, heavy, success, warning, error. Generators are kept and re-prepared after each
/// use, so the next haptic fires with minimum latency; everything runs on the main thread and `play` resolves at once.
@objc(DripHapticsPlugin)
public class DripHapticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DripHapticsPlugin"
    public let jsName = "DripHaptics"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise)
    ]

    private var lightGenerator: UIImpactFeedbackGenerator?
    private var mediumGenerator: UIImpactFeedbackGenerator?
    private var heavyGenerator: UIImpactFeedbackGenerator?
    private var rigidGenerator: UIImpactFeedbackGenerator?
    private var selectionGenerator: UISelectionFeedbackGenerator?
    private var notificationGenerator: UINotificationFeedbackGenerator?

    @objc func play(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? "light"
        DispatchQueue.main.async { [weak self] in
            self?.fire(kind)
        }
        call.resolve()
    }

    private func fire(_ kind: String) {
        switch kind {
        case "select":
            if selectionGenerator == nil { selectionGenerator = UISelectionFeedbackGenerator() }
            selectionGenerator?.selectionChanged()
            selectionGenerator?.prepare()
        case "arm":
            // a crisp click, softer than a full rigid tap: the card just crossed the commit line
            if rigidGenerator == nil { rigidGenerator = UIImpactFeedbackGenerator(style: .rigid) }
            rigidGenerator?.impactOccurred(intensity: 0.6)
            rigidGenerator?.prepare()
        case "medium":
            if mediumGenerator == nil { mediumGenerator = UIImpactFeedbackGenerator(style: .medium) }
            mediumGenerator?.impactOccurred()
            mediumGenerator?.prepare()
        case "heavy":
            if heavyGenerator == nil { heavyGenerator = UIImpactFeedbackGenerator(style: .heavy) }
            heavyGenerator?.impactOccurred()
            heavyGenerator?.prepare()
        case "success":
            notify(.success)
        case "warning":
            notify(.warning)
        case "error":
            notify(.error)
        default:
            if lightGenerator == nil { lightGenerator = UIImpactFeedbackGenerator(style: .light) }
            lightGenerator?.impactOccurred()
            lightGenerator?.prepare()
        }
    }

    private func notify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        if notificationGenerator == nil { notificationGenerator = UINotificationFeedbackGenerator() }
        notificationGenerator?.notificationOccurred(type)
        notificationGenerator?.prepare()
    }
}
