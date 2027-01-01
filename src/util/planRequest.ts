import { ChatHistoryItem } from "@akho/contracts";
import { renderChatMessage } from "@akho/contracts/util/messageContent";


export function plainPlanText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => plainPlanText(item))
      .filter((item): item is string => Boolean(item));
    return parts.length ? parts.join(" ") : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (text.startsWith("[") && text.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return plainPlanText(parsed);
    } catch {
      // Ordinary bracketed prose stays verbatim.
    }
  }
  return text;
}

/**
 * The user message that started the latest Plan mode stretch. Falls back
 * to the first user message for chats that predate per-message modes.
 */
export function findPlanRequest(
  history: ChatHistoryItem[],
): ChatHistoryItem | undefined {
  const userItems = history.filter((item) => item.message.role === "user");
  const lastPlanned = userItems.findLastIndex((item) => item.mode === "plan");
  if (lastPlanned === -1) return userItems[0];
  const lastUnplanned = userItems
    .slice(0, lastPlanned)
    .findLastIndex((item) => item.mode !== "plan");
  return userItems[lastUnplanned + 1];
}

/**
 * Verbatim original request text for a plan, or undefined when the
 * history holds no Plan mode request. A fresh task or validation packet
 * is never mistaken for the original request on resume.
 */
export function originalRequestFromHistory(
  history: ChatHistoryItem[],
  inPlanningSession = false,
): string | undefined {
  if (
    !inPlanningSession &&
    !history.some(
      (item) => item.message.role === "user" && item.mode === "plan",
    )
  ) {
    return undefined;
  }
  const request = findPlanRequest(history);
  if (!request) return undefined;
  const text = plainPlanText(renderChatMessage(request.message)) ?? "";
  if (
    !text ||
    text.startsWith("Fresh context for plan task") ||
    text.startsWith("Fresh context for final plan validation")
  ) {
    return undefined;
  }
  return text;
}
