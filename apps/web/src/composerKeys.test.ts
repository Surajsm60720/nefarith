import { describe, expect, it } from "vitest";
import { COMPOSITION_GRACE_MS, createCompositionGuard, draftKeyAction } from "./composerKeys.ts";

describe("Enter in the message box", () => {
  it("sends a message", () => {
    expect(draftKeyAction({ key: "Enter", shiftKey: false }, "hi")).toBe("send");
  });

  it("does nothing quietly on an empty box (a second Enter after sending)", () => {
    expect(draftKeyAction({ key: "Enter", shiftKey: false }, "")).toBe("ignore");
    expect(draftKeyAction({ key: "Enter", shiftKey: false }, "  \n ")).toBe("ignore");
  });

  it("leaves Shift+Enter, other keys and Enter confirming Japanese input to the box", () => {
    expect(draftKeyAction({ key: "Enter", shiftKey: true }, "hi")).toBe("type");
    expect(draftKeyAction({ key: "a", shiftKey: false }, "")).toBe("type");
    expect(draftKeyAction({ key: "Enter", shiftKey: false, isComposing: true }, "にほん")).toBe("type");
  });
});

describe("Enter confirming Japanese input in WebKit (the Mac app's window)", () => {
  it("follows WebKit's order: compositionend, then keydown Enter with isComposing false and keyCode 229", () => {
    let t = 1000;
    const guard = createCompositionGuard(() => t);
    guard.start();
    t += 400;
    guard.end();
    t += 1;
    const confirm = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 };
    expect(draftKeyAction(confirm, "日本語", guard.active())).toBe("type");
    // Even without keyCode 229, an Enter just after compositionend is the IME's.
    expect(draftKeyAction({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }, "日本語", guard.active())).toBe("type");
  });

  it("sends on a plain Enter once the composition has finished", () => {
    let t = 0;
    const guard = createCompositionGuard(() => t);
    guard.start();
    guard.end();
    t += COMPOSITION_GRACE_MS + 1;
    expect(guard.active()).toBe(false);
    expect(draftKeyAction({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }, "日本語", guard.active())).toBe("send");
  });

  it("keeps Shift+Enter a new line, composing or not", () => {
    const guard = createCompositionGuard(() => 0);
    expect(draftKeyAction({ key: "Enter", shiftKey: true, keyCode: 13 }, "hi", guard.active())).toBe("type");
    guard.start();
    expect(guard.active()).toBe(true);
    expect(draftKeyAction({ key: "Enter", shiftKey: true, keyCode: 229 }, "hi", guard.active())).toBe("type");
  });
});
