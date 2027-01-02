// Design adapted from aaif-goose/goose (Apache-2.0) context management:
// auto-compaction at a configurable share of the context window (default
// 80%), manual compaction, and summarization of older tool outputs.
// Reimplemented in TypeScript for Continue; no goose code copied.
// See https://github.com/aaif-goose/goose (context_mgmt /
// ui/desktop/src/components/context_xray).

import { ChatMessage, ExperimentalConfig } from "../index.js";

export const DEFAULT_AUTO_COMPACT_THRESHOLD_PERCENT = 80;
export const MIN_AUTO_COMPACT_THRESHOLD_PERCENT = 50;
export const MAX_AUTO_COMPACT_THRESHOLD_PERCENT = 95;

/** Tool outputs kept verbatim (most recent ones) in each request. */
export const KEEP_RECENT_TOOL_OUTPUTS = 4;
/** Older tool outputs longer than this are extractively summarized. */
export const OLD_TOOL_OUTPUT_MAX_CHARS = 1200;

export interface AutoCompactSettings {
  enabled: boolean;
  /** 50-95 */
  thresholdPercent: number;
  /** 0.5-0.95 */
  threshold: number;
}

export function resolveAutoCompactSettings(
  experimental: ExperimentalConfig | undefined,
): AutoCompactSettings {
  const raw = experimental?.autoCompactThresholdPercent;
  const thresholdPercent =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(
          MAX_AUTO_COMPACT_THRESHOLD_PERCENT,
          Math.max(MIN_AUTO_COMPACT_THRESHOLD_PERCENT, Math.round(raw)),
        )
      : DEFAULT_AUTO_COMPACT_THRESHOLD_PERCENT;
  return {
    enabled: experimental?.autoCompactEnabled !== false,
    thresholdPercent,
    threshold: thresholdPercent / 100,
  };
}

// Recompute share against current effective window, stored percent goes stale.
export function estimateContextPercentage(args: {
  history: { content?: unknown }[];
  currentWindow: number | undefined;
}): number | undefined {
  if (!args.currentWindow || args.currentWindow <= 0) return undefined;
  const chars = args.history.reduce((sum, message) => {
    if (typeof message.content === "string") return sum + message.content.length;
    try { return sum + JSON.stringify(message.content ?? "").length; } catch { return sum; }
  }, 0);
  return Math.ceil(chars / 4) / args.currentWindow;
}

export function shouldAutoCompact(args: {
  contextPercentage: number | undefined;
  settings: AutoCompactSettings;
  historyLength: number;
  messagesSinceSummary: number;
}): boolean {
  if (!args.settings.enabled || args.contextPercentage === undefined) return false;
  if (args.contextPercentage < args.settings.threshold) return false;
  const critical = Math.max(args.settings.threshold, 0.95);
  if (args.contextPercentage >= critical) return args.historyLength >= 2;
  return args.historyLength >= 4 && args.messagesSinceSummary >= 4;
}

export function effectiveContextPercentage(args: {
  storedPercentage: number | undefined;
  breakdown?:
    | {
        demandTokens?: number;
        totalTokens: number;
        outputReserve?: number;
        contextLength?: number;
      }
    | undefined;
  currentWindow: number | undefined;
}): number | undefined {
  const { breakdown, currentWindow } = args;
  if (
    breakdown &&
    currentWindow !== undefined &&
    Number.isSafeInteger(currentWindow) &&
    currentWindow > 0
  ) {
    const required =
      (breakdown.demandTokens ?? breakdown.totalTokens) +
      (breakdown.outputReserve ?? 0);
    return required / currentWindow;
  }
  if (breakdown?.contextLength && currentWindow && breakdown.contextLength !== currentWindow && args.storedPercentage !== undefined) {
    return (args.storedPercentage * breakdown.contextLength) / currentWindow;
  }
  if (breakdown?.contextLength) {
    const required =
      (breakdown.demandTokens ?? breakdown.totalTokens) +
      (breakdown.outputReserve ?? 0);
    return required / breakdown.contextLength;
  }
  return args.storedPercentage;
}

export function countMessagesSinceSummary(
  history: { conversationSummary?: string }[],
): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].conversationSummary) {
      return history.length - 1 - i;
    }
  }
  return history.length;
}

export function summarizeToolOutputText(
  text: string,
  maxChars: number = OLD_TOOL_OUTPUT_MAX_CHARS,
): string {
  if (text.length <= maxChars) {
    return text;
  }
  const lines = text.split("\n");
  const marker = (omittedLines: number, omittedChars: number) =>
    `[... older tool output summarized for context: ${omittedLines} lines / ${omittedChars} chars omitted; original output remains in chat history ...]`;

  // Reserve room for the marker, split the rest head/tail (tail gets more:
  // errors and summaries usually land at the end).
  const budget = Math.max(200, maxChars - 160);
  const headBudget = Math.floor(budget * 0.4);
  const tailBudget = budget - headBudget;

  const head: string[] = [];
  let headChars = 0;
  for (const line of lines) {
    if (headChars + line.length + 1 > headBudget) {
      break;
    }
    head.push(line);
    headChars += line.length + 1;
  }
  const tail: string[] = [];
  let tailChars = 0;
  for (let i = lines.length - 1; i >= head.length; i--) {
    const line = lines[i];
    if (tailChars + line.length + 1 > tailBudget) {
      break;
    }
    tail.unshift(line);
    tailChars += line.length + 1;
  }

  const omittedLines = lines.length - head.length - tail.length;
  if (omittedLines <= 0) {
    // Few very long lines: fall back to char slicing.
    const omittedChars = text.length - budget;
    return [
      text.slice(0, headBudget),
      marker(0, omittedChars),
      text.slice(text.length - tailBudget),
    ].join("\n");
  }
  const omittedChars = text.length - headChars - tailChars;
  return [...head, marker(omittedLines, omittedChars), ...tail].join("\n");
}

export interface SummarizeOldToolOutputsResult {
  messages: ChatMessage[];
  summarizedCount: number;
  preservedEvidenceCount: number;
  omittedChars: number;
  originalChars: number;
  summarizedChars: number;
}

function isEvidenceMessage(message: ChatMessage): boolean {
  const m = message.metadata;
  return m?.contextRequired === true || m?.reviewDiff === true || m?.evidence === true || m?.planEvidence === true || m?.workerResult === true || m?.verifiedEvidence === true;
}

export function summarizeOldToolOutputs(
  messages: ChatMessage[],
  options?: { keepRecent?: number; maxChars?: number; maxTokens?: number },
): SummarizeOldToolOutputsResult {
  const keepRecent = options?.keepRecent ?? KEEP_RECENT_TOOL_OUTPUTS;
  const maxChars = options?.maxTokens ? options.maxTokens * 4 : options?.maxChars ?? OLD_TOOL_OUTPUT_MAX_CHARS;

  const toolIndexes = messages
    .map((m, i) => (m.role === "tool" ? i : -1))
    .filter((i) => i >= 0);
  const summarizable = new Set(
    toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecent)),
  );

  let summarizedCount = 0;
  let preservedEvidenceCount = 0;
  let omittedChars = 0;
  let originalChars = 0;
  let summarizedChars = 0;
  const out = messages.map((message, i) => {
    if (!summarizable.has(i) || typeof message.content !== "string") return message;
    if (isEvidenceMessage(message) || /"verified"\s*:\s*true|evidence packet|worker result/i.test(message.content)) { preservedEvidenceCount++; return message; }
    if (message.content.length <= maxChars) {
      return message;
    }
    const summarized = summarizeToolOutputText(message.content, maxChars);
    summarizedCount++;
    originalChars += message.content.length;
    summarizedChars += summarized.length;
    omittedChars += Math.max(0, message.content.length - summarized.length);
    return { ...message, content: summarized };
  });

  return { messages: out, summarizedCount, preservedEvidenceCount, omittedChars, originalChars, summarizedChars };
}
