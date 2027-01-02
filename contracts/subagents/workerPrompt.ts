export interface ReadOnlyWorkerPromptInput {
  overallObjective: string;
  taskId: string;
  taskObjective: string;
  relevantFiles?: string[];
  context?: string;
  acceptanceCriteria: string[];
  requiredReadCapabilities: string[];
  dependencyResults?: string[];
  maxChars: number;
}

export type ReadOnlyWorkerPromptResult =
  | {
      ok: true;
      prompt: string;
      context: string;
      promptChars: number;
      mandatoryChars: number;
      remainingChars: number;
      truncatedSections: string[];
      truncatedChars: number;
    }
  | {
      ok: false;
      error: string;
      requiredChars: number;
      maxChars: number;
    };

const READ_ONLY_POLICY =
  "Allowed read tools only: {capabilities}. Terminal, MCP, browser, web, screenshots, external reads, writes, and nested delegation are unavailable. If a needed tool or evidence is unavailable, submit a blocked result naming the blocker instead of guessing. Blockers are only for work that cannot be completed; out-of-scope gaps, absent concepts, and caveats that do not prevent completion belong in the summary or findings, never in blockers.";

function truncateOptionalSection(
  label: string,
  value: string,
  availableChars: number,
): { value: string; truncated: boolean; omittedChars?: number; error?: string } {
  if (!value) return { value: "", truncated: false };
  if (value.length <= availableChars) {
    return { value, truncated: false };
  }
  const markerFor = (omitted: number) =>
    `[ ${label.toUpperCase()} TRUNCATED: ${omitted} of ${value.length} source characters omitted because the worker prompt budget was reached. ]`;
  let marker = markerFor(value.length);
  if (marker.length > availableChars) {
    return {
      value: "",
      truncated: true,
      error: `The ${label} section cannot fit its required truncation notice within the remaining worker prompt budget.`,
    };
  }
  const prefixChars = Math.max(0, availableChars - marker.length - 1);
  marker = markerFor(value.length - prefixChars);
  const prefix = prefixChars > 0 ? `${value.slice(0, prefixChars)}\n` : "";
  return { value: prefix + marker, truncated: true, omittedChars: value.length - prefixChars };
}

export function buildReadOnlyWorkerPrompt(
  input: ReadOnlyWorkerPromptInput,
): ReadOnlyWorkerPromptResult {
  const maxChars = Math.floor(input.maxChars);
  const capabilities = input.requiredReadCapabilities.join(", ");
  const mandatoryLines = [
    `Overall objective: ${input.overallObjective}`,
    `Subtask ${input.taskId}: ${input.taskObjective}`,
    ...(input.relevantFiles?.length
      ? [
          "Relevant files (required task scope):",
          ...input.relevantFiles.map((file) => `- ${file}`),
        ]
      : []),
    "Acceptance criteria:",
    ...input.acceptanceCriteria.map((criterion) => `- ${criterion}`),
    READ_ONLY_POLICY.replace("{capabilities}", capabilities),
  ];
  const mandatory = mandatoryLines.join("\n");
  if (mandatory.length > maxChars) {
    return {
      ok: false,
      error: `Required worker instructions for task "${input.taskId}" need ${mandatory.length} characters, exceeding the ${maxChars}-character prompt budget. Narrow the task objective, file list, or acceptance criteria in PLAN.md; required task instructions will not be truncated.`,
      requiredChars: mandatory.length,
      maxChars,
    };
  }

  let remaining = maxChars - mandatory.length;
  const optionalPromptBlocks: string[] = [];
  const truncatedSections: string[] = [];
  let truncatedChars = 0;
  let boundedContext = "";
  const appendOptional = (
    label: string,
    value: string | undefined,
  ): string | undefined => {
    const section = value?.trim();
    if (!section) return undefined;
    const prefix = `\n\n${label}:\n`;
    const available = remaining - prefix.length;
    const fitted = truncateOptionalSection(label, section, available);
    if (fitted.error) return fitted.error;
    const block = prefix + fitted.value;
    optionalPromptBlocks.push(block);
    remaining -= block.length;
    if (label === "Plan context and user constraints") {
      boundedContext = fitted.value;
    }
    if (fitted.truncated) {
      truncatedSections.push(label);
      truncatedChars += fitted.omittedChars ?? 0;
    }
    return undefined;
  };

  // Verified dependency evidence is more useful than general plan context.
  const dependencyError = appendOptional(
    "Verified dependency results; recheck source files when needed",
    (input.dependencyResults ?? []).filter(Boolean).join("\n\n"),
  );
  if (dependencyError) {
    return {
      ok: false,
      error: dependencyError,
      requiredChars: mandatory.length,
      maxChars,
    };
  }
  const contextError = appendOptional(
    "Plan context and user constraints",
    input.context,
  );
  if (contextError) {
    return {
      ok: false,
      error: contextError,
      requiredChars: mandatory.length,
      maxChars,
    };
  }

  const prompt = mandatory + optionalPromptBlocks.join("");
  return {
    ok: true,
    prompt,
    context: boundedContext,
    promptChars: prompt.length,
    mandatoryChars: mandatory.length,
    remainingChars: remaining,
    truncatedSections,
    truncatedChars,
  };
}
