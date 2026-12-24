import { describe, expect, it } from "vitest";
import { chatGroupOf, groupChats } from "../src/lib/chat-groups";

// Local times, so the tests hold in any time zone.
const at = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();
const NOW = new Date(2026, 11, 24, 9, 30).getTime(); // 24 Dec 2026, 09:30

describe("chatGroupOf", () => {
  it("puts anything since midnight in Today", () => {
    expect(chatGroupOf(at(2026, 12, 24, 0, 1), NOW)).toBe("Today");
    expect(chatGroupOf(at(2026, 12, 24, 9, 29), NOW)).toBe("Today");
  });

  it("counts calendar days, not 24-hour spans", () => {
    // 23:59 yesterday is under ten hours ago but is still Yesterday.
    expect(chatGroupOf(at(2026, 12, 23, 23, 59), NOW)).toBe("Yesterday");
    expect(chatGroupOf(at(2026, 12, 23, 0, 0), NOW)).toBe("Yesterday");
  });

  it("uses Previous 7 days from two to seven days back", () => {
    expect(chatGroupOf(at(2026, 12, 22), NOW)).toBe("Previous 7 days");
    expect(chatGroupOf(at(2026, 12, 17), NOW)).toBe("Previous 7 days");
  });

  it("uses Previous 30 days up to thirty days back, then Older", () => {
    expect(chatGroupOf(at(2026, 12, 16), NOW)).toBe("Previous 30 days");
    expect(chatGroupOf(at(2026, 11, 24), NOW)).toBe("Previous 30 days");
    expect(chatGroupOf(at(2026, 11, 23), NOW)).toBe("Older");
    expect(chatGroupOf(at(2025, 1, 1), NOW)).toBe("Older");
  });

  it("treats a time slightly in the future as Today", () => {
    expect(chatGroupOf(at(2026, 12, 24, 9, 35), NOW)).toBe("Today");
  });

  it("puts an unreadable date in Older", () => {
    expect(chatGroupOf("not a date", NOW)).toBe("Older");
  });
});

describe("groupChats", () => {
  it("returns sections newest first, keeps order inside each, and skips empty ones", () => {
    const chats = [
      { id: "a", lastMessageAt: at(2026, 12, 24, 9) },
      { id: "b", lastMessageAt: at(2026, 12, 24, 8) },
      { id: "c", lastMessageAt: at(2026, 12, 20) },
      { id: "d", lastMessageAt: at(2026, 10, 1) },
    ];
    expect(groupChats(chats, NOW)).toEqual([
      { label: "Today", items: [chats[0], chats[1]] },
      { label: "Previous 7 days", items: [chats[2]] },
      { label: "Older", items: [chats[3]] },
    ]);
  });

  it("returns no sections for no chats", () => {
    expect(groupChats([], NOW)).toEqual([]);
  });
});
