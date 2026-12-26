import NitroUIRuntime
import UIKit

/// Hands links the app is opened with (`nefarith://pair?…` from the Mac's QR code or a shared
/// link, and the places notifications point to) to the Talk module, which passes them to the
/// screens (src/links.ts reads them).
final class SceneDelegate: NitroUISceneDelegate {
  override func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    if let url = connectionOptions.urlContexts.first?.url { Self.deliver(url) }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    if let url = URLContexts.first?.url { Self.deliver(url) }
  }

  static func deliver(_ url: URL) {
    UserDefaults.standard.set(url.absoluteString, forKey: "nef.pendingLink")
    UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "nef.pendingLinkAt")
    NotificationCenter.default.post(name: Notification.Name("NefarithOpenURL"), object: nil)
  }
}
