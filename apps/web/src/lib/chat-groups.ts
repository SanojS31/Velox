/** Sections of the chats list, newest first, like ChatGPT's sidebar. */
export type ChatGroupLabel =
  "Today" | "Yesterday" | "Previous 7 days" | "Previous 30 days" | "Older";

export interface ChatGroup<T> {
  label: ChatGroupLabel;
  items: T[];
}

const ORDER: ChatGroupLabel[] = [
  "Today",
  "Yesterday",
  "Previous 7 days",
  "Previous 30 days",
  "Older",
];
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(time: number): number {
  const d = new Date(time);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Which section a time falls in, counted in calendar days of the viewer's own time zone. */
export function chatGroupOf(iso: string, now = Date.now()): ChatGroupLabel {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "Older";
  // Rounding absorbs the 23- or 25-hour days around daylight-saving changes.
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY_MS);
  if (days <= 0) return "Today"; // a clock a little ahead of ours still reads as today
  if (days === 1) return "Yesterday";
  if (days <= 7) return "Previous 7 days";
  if (days <= 30) return "Previous 30 days";
  return "Older";
}

/**
 * Splits chats into dated sections. Items keep their order inside a section,
 * sections come newest first, and empty sections are left out.
 */
export function groupChats<T extends { lastMessageAt: string }>(
  items: readonly T[],
  now = Date.now(),
): ChatGroup<T>[] {
  const buckets = new Map<ChatGroupLabel, T[]>();
  for (const item of items) {
    const label = chatGroupOf(item.lastMessageAt, now);
    const list = buckets.get(label);
    if (list) list.push(item);
    else buckets.set(label, [item]);
  }
  return ORDER.filter((label) => buckets.has(label)).map((label) => ({
    label,
    items: buckets.get(label)!,
  }));
}
