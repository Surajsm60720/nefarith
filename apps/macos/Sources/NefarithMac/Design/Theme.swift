import SwiftUI

/// House tokens. Colours mirror `apps/web/src/styles.css` (night, moon) so the native
/// chrome and the theatre read as one product. Everything else defers to the system:
/// SF Pro, semantic colours, materials, and the standard control sizes.
enum Theme {
    static let night = Color(hex: 0x14121B)
    static let nightRaised = Color(hex: 0x1E1B28)
    static let nightLine = Color(hex: 0x322E40)
    static let moon = Color(hex: 0xECE9F4)
    static let moonDim = Color(hex: 0xA29DB3)

    /// Spacing on a 4 pt grid.
    enum Space {
        static let xs: CGFloat = 4
        static let s: CGFloat = 8
        static let m: CGFloat = 12
        static let l: CGFloat = 20
        static let xl: CGFloat = 28
        static let xxl: CGFloat = 40
    }

    enum Radius {
        static let control: CGFloat = 8
        static let card: CGFloat = 12
        static let panel: CGFloat = 18
    }

    /// The one spring the app uses for state changes nobody dragged: critically damped.
    static let settle = Animation.spring(response: 0.38, dampingFraction: 1)
    /// For things that answer a press.
    static let snap = Animation.spring(response: 0.24, dampingFraction: 0.9)
}

extension View {
    /// A grouped surface like the boxes in System Settings.
    func groupedSurface() -> some View {
        padding(Theme.Space.m)
            .background(.background.secondary, in: .rect(cornerRadius: Theme.Radius.card))
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.card)
                    .strokeBorder(.separator.opacity(0.6), lineWidth: 0.5)
            }
    }
}
