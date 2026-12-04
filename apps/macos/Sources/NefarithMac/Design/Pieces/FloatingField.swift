// Adapted from SwiftPieces "form-field" (https://swiftpieces.com/docs/components/inputs/form-field), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// A glass text field whose label rests inside it as the placeholder and glides up into a
/// caption on focus or once filled. While you type, a clear button buds out of its end
/// and rests joined to it by a liquid neck; it melts back in when the field is left.
struct FloatingField: View {
    let label: String
    @Binding var text: String
    var prompt: String? = nil
    var symbol: String? = nil
    var help: String? = nil
    var contentType: NSTextContentType? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @FocusState private var focused: Bool

    static var height: CGFloat { 44 }

    var body: some View {
        let floated = focused || !text.isEmpty
        let clearOut = focused && !text.isEmpty && isEnabled
        let springs = PieceSprings(reduceMotion: reduceMotion)
        VStack(alignment: .leading, spacing: 6) {
            LiquidGroup {
                ZStack(alignment: .trailing) {
                    // Laid out first, so at home the bubble sits under the field's end and melts into it.
                    if !text.isEmpty { clearBubble(out: clearOut) }
                    field(floated: floated)
                        .padding(.trailing, clearOut ? Self.height + PieceLiquid.joined : 0)
                }
            }
            .animation(clearOut ? PieceLiquid.split(reduceMotion: reduceMotion) : PieceLiquid.home(reduceMotion: reduceMotion), value: clearOut)
            if let help {
                Text(help)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.leading, Theme.Space.m)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .animation(springs.snap, value: floated)
        .animation(springs.snap, value: focused)
        .opacity(isEnabled ? 1 : 0.45)
    }

    private func field(floated: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
        return HStack(spacing: 10) {
            if let symbol {
                Image(systemName: symbol)
                    .foregroundStyle(focused ? Color.accentColor : .secondary)
                    .frame(width: 18)
                    .accessibilityHidden(true)
            }
            ZStack(alignment: floated ? .topLeading : .leading) {
                VStack(alignment: .leading, spacing: 0) {
                    // Reserves the caption slot the floated label lands in.
                    Text(verbatim: " ").font(.caption2).accessibilityHidden(true)
                    TextField(label, text: $text, prompt: focused && text.isEmpty && prompt != nil ? Text(prompt ?? "") : Text(""))
                        .textFieldStyle(.plain)
                        .textContentType(contentType)
                        .focused($focused)
                }
                Text(label)
                    .font(floated ? .caption2.weight(.medium) : .body)
                    .foregroundStyle(floated && focused ? Color.accentColor : .secondary)
                    .lineLimit(1)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, Theme.Space.m)
        .frame(maxWidth: .infinity, minHeight: Self.height, alignment: .leading)
        .contentShape(shape)
        .onTapGesture { focused = true }
        // The ring is the glass's own content, a few points in, so the clear bubble's neck never cuts it.
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.card - 3, style: .continuous)
                .strokeBorder(Color.accentColor, lineWidth: 2)
                .padding(3)
                .opacity(focused ? 1 : 0)
                .allowsHitTesting(false)
        }
        .liquidSurface(shape)
    }

    private func clearBubble(out: Bool) -> some View {
        Button {
            text = ""
            focused = true
        } label: {
            Image(systemName: "xmark")
                .font(.callout.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: Self.height, height: Self.height)
                .liquidSurface(.circle, interactive: true)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .scaleEffect(out ? 1 : 0.72)
        .help("Clear")
        .accessibilityLabel("Clear \(label)")
        .accessibilityHidden(!out)
    }
}
