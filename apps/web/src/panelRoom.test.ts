import { describe, expect, it } from "vitest";
import { panelsFit, panelToClose } from "./panelRoom.ts";

describe("room for both panels", () => {
  it("fits both only when the message box keeps about 520 px between them", () => {
    expect(panelsFit(1440)).toBe(true);
    expect(panelsFit(1280)).toBe(false);
    expect(panelsFit(1100)).toBe(false);
    expect(panelsFit(800)).toBe(false);
  });

  it("closes the panel that was open before when the other opens", () => {
    expect(panelToClose({ library: false, chats: true }, { library: true, chats: true }, 390)).toBe("chats");
    expect(panelToClose({ library: true, chats: false }, { library: true, chats: true }, 1100)).toBe("library");
    expect(panelToClose({ library: true, chats: true }, { library: true, chats: true }, 800)).toBe("library");
    expect(panelToClose({ library: false, chats: true }, { library: true, chats: true }, 1600)).toBeNull();
  });
});
