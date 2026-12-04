// Adapted from SwiftPieces "secure-entry" (https://swiftpieces.com/docs/components/inputs/secure-entry), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// An API key field on glass with a round reveal bubble joined to its end. As soon as
/// there is something to save, a Save bubble buds out of the field in the accent colour;
/// it melts back in when the field is emptied. Return saves too. The key is never shown
/// unless you reveal it, and the reveal resets after each save.
struct KeyField: View {
    let label: String
    @Binding var text: String
    var prompt: String
    var onSave: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @State private var revealed = false
    @FocusState private var focused: Bool

    private let height: CGFloat = 30
    private let saveWidth: CGFloat = 64

    private var canSave: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        let springs = PieceSprings(reduceMotion: reduceMotion)
        let shape = RoundedRectangle(cornerRadius: height / 2, style: .continuous)
        LiquidGroup {
            HStack(spacing: PieceLiquid.joined) {
                ZStack(alignment: .trailing) {
                    if canSave { saveBubble }
                    HStack(spacing: 6) {
                        Image(systemName: "key.fill")
                            .font(.caption)
                            .foregroundStyle(focused ? Color.accentColor : .secondary)
                            .accessibilityHidden(true)
                        Group {
                            if revealed {
                                TextField(label, text: $text, prompt: Text(prompt))
                            } else {
                                SecureField(label, text: $text, prompt: Text(prompt))
                            }
                        }
                        .textFieldStyle(.plain)
                        .font(.callout.monospaced())
                        .focused($focused)
                        .onSubmit { if canSave { onSave() } }
                        .accessibilityLabel(label)
                    }
                    .padding(.horizontal, 12)
                    .frame(height: height)
                    .overlay {
                        RoundedRectangle(cornerRadius: height / 2 - 3, style: .continuous)
                            .strokeBorder(Color.accentColor, lineWidth: 2)
                            .padding(3)
                            .opacity(focused ? 1 : 0)
                            .allowsHitTesting(false)
                    }
                    .liquidSurface(shape)
                    .padding(.trailing, canSave ? saveWidth + PieceLiquid.joined : 0)
                }
                revealBubble
            }
        }
        .animation(canSave ? PieceLiquid.split(reduceMotion: reduceMotion) : PieceLiquid.home(reduceMotion: reduceMotion), value: canSave)
        .animation(springs.snap, value: focused)
        .opacity(isEnabled ? 1 : 0.45)
        .onChange(of: text) { old, new in
            // A saved key clears the field: hide it again for next time.
            if new.isEmpty && !old.isEmpty { revealed = false }
        }
    }

    private var saveBubble: some View {
        Button(action: onSave) {
            Text("Save")
                .font(.callout.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: saveWidth, height: height)
                .liquidSurface(Capsule(), tint: .accentColor, interactive: true)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .transition(.scale(scale: 0.72, anchor: .trailing).combined(with: .opacity))
        .help("Save in Keychain")
    }

    private var revealBubble: some View {
        Button {
            revealed.toggle()
        } label: {
            ZStack {
                Image(systemName: revealed ? "eye.slash" : "eye")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .id(revealed)
                    .transition(PieceSprings(reduceMotion: reduceMotion).swap)
            }
            .frame(width: height, height: height)
            .liquidSurface(.circle, interactive: true)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .animation(PieceSprings(reduceMotion: reduceMotion).snap, value: revealed)
        .help(revealed ? "Hide key" : "Show key")
        .accessibilityLabel(revealed ? "Hide key" : "Show key")
    }
}
