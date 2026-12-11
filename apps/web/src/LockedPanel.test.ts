import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "vitest";
import { ChatsPanel } from "./ChatsPanel.tsx";
import { LockedPanel, LockPill } from "./LockedPanel.tsx";
import { chipText, firedChip, parseReminderEvent } from "./reminders.ts";

const LOCKED = { on: true, unlocked: false, until: null, hasPasscode: true, idleMinutes: 10 };

describe("locked panels", () => {
  it("a locked tab says what's hidden and offers Unlock, with nothing of the owner's", () => {
    const html = renderToStaticMarkup(createElement(LockedPanel, { what: "memory", onUnlock: () => undefined }));
    assert.match(html, /Your memories are locked/);
    assert.match(html, />Unlock</);
    const reminders = renderToStaticMarkup(createElement(LockedPanel, { what: "reminders", onUnlock: () => undefined }));
    assert.match(reminders, /without saying what it is/);
  });

  it("the top bar shows Locked while locked, Lock while unlocked, and nothing with the lock off", () => {
    const noop = () => undefined;
    assert.match(renderToStaticMarkup(createElement(LockPill, { lock: LOCKED, onUnlock: noop, onLock: noop })), /Locked/);
    assert.match(renderToStaticMarkup(createElement(LockPill, { lock: { ...LOCKED, unlocked: true }, onUnlock: noop, onLock: noop })), />Lock</);
    assert.equal(renderToStaticMarkup(createElement(LockPill, { lock: { ...LOCKED, on: false }, onUnlock: noop, onLock: noop })), "");
    assert.equal(renderToStaticMarkup(createElement(LockPill, { lock: null, onUnlock: noop, onLock: noop })), "");
  });

  it("Locked chats are listed without a name, and can't be renamed or deleted from the list", () => {
    const noop = () => undefined;
    const html = renderToStaticMarkup(
      createElement(ChatsPanel, {
        chats: [
          { id: "a", title: "Locked chat", locked: true, long_session: 0, last_active_at: new Date().toISOString(), message_count: 4 },
          { id: "b", title: "Guests' chat", long_session: 0, message_count: 2 },
        ],
        activeId: "b",
        busy: false,
        onOpen: noop,
        onNew: noop,
        onInvite: noop,
        onDelete: async () => ({ ok: true }) as never,
        onRestore: async () => ({ ok: true }) as never,
        onLoadPending: async () => [] as never,
        onRefresh: async () => undefined,
        onRename: async () => undefined,
      } as never),
    );
    assert.match(html, /Locked chat/);
    assert.match(html, /Unlock to open it/);
    assert.equal((html.match(/Rename “/g) ?? []).length, 1, "only the open chat can be renamed");
    assert.ok(!html.includes("Rename “Locked chat”"));
  });

  it("a reminder going off while locked shows only that there is one", () => {
    const event = parseReminderEvent({ id: 3, text: "", dueAt: "2026-12-11T10:00:00Z", line: "You have a reminder.", locked: true, messageId: "m", threadId: "t" });
    assert.ok(event?.locked);
    const chip = firedChip(event);
    assert.equal(chipText(chip), "You have a reminder.");
  });
});
