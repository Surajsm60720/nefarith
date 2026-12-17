import Foundation
import UIKit

/// Her face for the Live Activity and Dynamic Island. The widget extension can't read the app's
/// container or load images from the network, so the app keeps a small copy of each face
/// `FaceMaker` made (120 × 120 PNG, about 15–25 KB) in the App Group the two share
/// (`IslandFace.url`), and the widget draws it on her colour disc. Like the app's faces, these
/// are made on this phone from the hub's model files and never shipped (the model licences).
enum IslandFaces {
    /// A face `FaceMaker` just saved: its island copy, now, off the main thread.
    nonisolated static func saved(agentId: String, png: Data) {
        DispatchQueue.global(qos: .utility).async { write(agentId: agentId, png: png) }
    }

    /// Copies faces made before the island had any (or remade since) into the group. Cheap when
    /// there's nothing to do: a stat of each pair of files.
    nonisolated static func sync() {
        DispatchQueue.global(qos: .utility).async { syncNow() }
    }

    /// `sync`, on this thread (the debug demo, so its first frame has her face).
    nonisolated static func syncNow() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: FaceMaker.directory.path) else { return }
        for name in names where name.hasSuffix(".png") {
            let agentId = String(name.dropLast(4))
            let source = FaceMaker.directory.appendingPathComponent(name)
            guard let target = IslandFace.url(for: agentId) else { continue }
            let made = (try? fm.attributesOfItem(atPath: source.path))?[.modificationDate] as? Date
            let copied = (try? fm.attributesOfItem(atPath: target.path))?[.modificationDate] as? Date
            if let made, let copied, copied >= made { continue }
            guard let png = fm.contents(atPath: source.path) else { continue }
            write(agentId: agentId, png: png)
        }
    }

    nonisolated private static func write(agentId: String, png: Data) {
        guard let target = IslandFace.url(for: agentId) else {
            NSLog("[nef] island faces: no App Group container; the island keeps her colour")
            return
        }
        guard let image = UIImage(data: png) else { return }
        let side = CGFloat(IslandFace.side)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let small = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).pngData { _ in
            image.draw(in: CGRect(x: 0, y: 0, width: side, height: side))
        }
        do {
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try small.write(to: target, options: .atomic)
            NSLog("[nef] island faces: %@ (%d bytes)", agentId, small.count)
        } catch {
            NSLog("[nef] island faces: couldn't save %@: %@", agentId, error.localizedDescription)
        }
    }
}
