import ObjectiveC
import UIKit

/// Stage, the middle tab, in the middle.
///
/// iOS 26's floating tab bar sizes each item to its title: "Connections" is 23 pt wider than the
/// rest, which pushes Stage 11 pt left of the screen's centre. Neither `itemPositioning` nor the
/// appearance's `stackedItemPositioning` change that bar, and padding the other titles to match
/// overflows it (the titles shrink). So once the bar has laid its items out, this gives them one
/// width across the same span, and moves the selection lens with them while it rests on one.
///
/// It touches only the layout it recognises (one row of `_UITabButton`s per content layer, all
/// the same count); anything else, on a later iOS, is left exactly as the system made it.
public enum TabBarFit {
    nonisolated(unsafe) private static var hooked: Set<ObjectIdentifier> = []

    /// Hooks the public tab bar's layout; the private views inside it are found from there.
    @MainActor public static func install() {
        hook(UITabBar.self) { bar in
            guard let platter = bar.subviews.first(where: { isKind($0, "_UITabBarItemPlatterView") }) else { return }
            // The platter and its two button layers lay their buttons out in their own passes
            // (a selection change redoes only theirs): each gets the same follow-up.
            hook(object_getClass(platter)) { equalize($0) }
            for layer in platter.subviews where layer.subviews.contains(where: { isKind($0, "_UITabButton") }) {
                hook(object_getClass(layer)) { view in if let platter = view.superview { equalize(platter) } }
            }
            platter.layoutIfNeeded()
            equalize(platter)
        }
    }

    /// Runs `after` once the class's own `layoutSubviews` has run. Replaced on that class only.
    @MainActor private static func hook(_ type: AnyClass?, after: @escaping @MainActor (UIView) -> Void) {
        guard let type, !hooked.contains(ObjectIdentifier(type)) else { return }
        let selector = #selector(UIView.layoutSubviews)
        guard let original = class_getMethodImplementation(type, selector) else { return }
        hooked.insert(ObjectIdentifier(type))
        typealias Layout = @convention(c) (UIView, Selector) -> Void
        let callOriginal = unsafeBitCast(original, to: Layout.self)
        let layout: @convention(block) (UIView) -> Void = { view in
            callOriginal(view, selector)
            MainActor.assumeIsolated { after(view) }
        }
        class_replaceMethod(type, selector, imp_implementationWithBlock(layout), "v@:")
    }

    private static func isKind(_ view: UIView, _ name: String) -> Bool {
        let full = NSStringFromClass(type(of: view))
        return full == name || full.hasSuffix("." + name)
    }

    @MainActor private static func equalize(_ platter: UIView) {
        let rows = platter.subviews.compactMap { layer -> [UIView]? in
            let buttons = layer.subviews.filter { isKind($0, "_UITabButton") }.sorted { $0.frame.minX < $1.frame.minX }
            return buttons.isEmpty ? nil : buttons
        }
        guard let first = rows.first, first.count >= 3, rows.allSatisfy({ $0.count == first.count }) else { return }
        let count = first.count
        let start = first[0].frame.minX
        let end = first[count - 1].frame.maxX
        // Neighbours overlap a little (their touch areas); keep that overlap.
        let overlap = max(0, first[0].frame.maxX - first[1].frame.minX)
        let width = (end - start + overlap * CGFloat(count - 1)) / CGFloat(count)
        let target = { (index: Int) in start + CGFloat(index) * (width - overlap) }
        guard width > 20, first.enumerated().contains(where: { abs($1.frame.width - width) > 0.25 || abs($1.frame.minX - target($0)) > 0.25 }) else { return }

        // Where the selected item was, to bring the lens along if it's resting there.
        let selected = selectedIndex(platter)
        let before = selected.map { first[$0].frame }

        for row in rows {
            for (index, button) in row.enumerated() {
                var frame = button.frame
                frame.origin.x = target(index)
                frame.size.width = width
                button.frame = frame
            }
        }
        if let selected, let before, let lens = platter.subviews.first(where: { isKind($0, "_UILiquidLensView") }),
           abs(lens.frame.midX - before.midX) < 1, abs(lens.frame.width - before.width) < 1 {
            // The lens spans its own slot only, not the touch overlap, so it never sits over a
            // neighbour's title ("Connectors" beside Stage).
            var frame = lens.frame
            frame.origin.x = first[selected].frame.minX + overlap / 2
            frame.size.width = width - overlap
            lens.frame = frame
        }
    }

    @MainActor private static func selectedIndex(_ platter: UIView) -> Int? {
        var view: UIView? = platter.superview
        while let current = view, !(current is UITabBar) { view = current.superview }
        guard let bar = view as? UITabBar, let item = bar.selectedItem else { return nil }
        return bar.items?.firstIndex(of: item)
    }
}
