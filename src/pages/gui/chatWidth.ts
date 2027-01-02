export const CHAT_WIDTH_STORAGE_KEY = "akho.chatWidth";
export const CHAT_WIDTH_DEFAULT = 808;
export const CHAT_WIDTH_MIN = 480;
export const CHAT_WIDTH_MAX = 2400;
export type ChatWidth = number | "full";
export function clampChatWidth(value: number): number {
  return Math.min(CHAT_WIDTH_MAX, Math.max(CHAT_WIDTH_MIN, Math.round(value)));
}
export function parseChatWidth(raw: string | null): ChatWidth {
  if (raw === "full") return "full";
  const value = Number(raw);
  return raw && Number.isFinite(value)
    ? clampChatWidth(value)
    : CHAT_WIDTH_DEFAULT;
}
export function loadChatWidth(storage: Pick<Storage, "getItem">): ChatWidth {
  try {
    return parseChatWidth(storage.getItem(CHAT_WIDTH_STORAGE_KEY));
  } catch {
    return CHAT_WIDTH_DEFAULT;
  }
}
export function saveChatWidth(
  storage: Pick<Storage, "setItem">,
  width: ChatWidth,
): void {
  try {
    storage.setItem(CHAT_WIDTH_STORAGE_KEY, String(width));
  } catch {
    return;
  }
}
export function toggleChatWidth(width: ChatWidth, previous: number): ChatWidth {
  return width === "full" ? clampChatWidth(previous) : "full";
}
export function resizeChatWidth(width: ChatWidth, delta: number): ChatWidth {
  return clampChatWidth(
    (width === "full" ? CHAT_WIDTH_DEFAULT : width) + delta,
  );
}
export function chatWidthStyle(width: ChatWidth): string {
  return width === "full" ? "100%" : `${width}px`;
}
