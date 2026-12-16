import { describe, expect, it } from "vitest";
import { draftKeyAction } from "./composerKeys.ts";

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
