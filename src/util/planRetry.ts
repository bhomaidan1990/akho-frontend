export const MAX_PLAN_CORRECTIONS = 2;
export const PLAN_INVESTIGATION_BUDGET = 12;

const PLAN_INTENT =
  /\b(plan|review|implement|fix|build|refactor|investigate|audit|design|add|create|change|migrate)\b/i;

export function planCorrection(input: {
  mode?: string;
  question: string;
  assistantText: string;
  toolNamesSinceInput: string[];
  failedToolNames?: string[];
  corrections: number;
}): string | undefined {
  if (input.mode !== "plan") return undefined;
  if (input.corrections >= MAX_PLAN_CORRECTIONS) return undefined;
  if (input.toolNamesSinceInput.includes("create_plan")) return undefined;
  if (!PLAN_INTENT.test(input.question)) return undefined;
  const text = input.assistantText.trim();
  const failed = [...new Set(input.failedToolNames ?? [])];
  // A single open question with a recommendation is a valid Plan turn,
  // unless a tool already failed: then recover into create_plan instead
  // of stopping on the error.
  if (!failed.length && text.endsWith("?") && /recommend/i.test(text))
    return undefined;
  const used = input.toolNamesSinceInput.length;
  return [
    "You ended a Plan turn without calling create_plan. That is not a completed plan.",
    ...(failed.length
      ? [
          `Tool error recovery: ${failed.join(", ")} failed. Do not retry the failed tool call unchanged, do not invent paths, and do not stop on the error. List the workspace root or use evidence already gathered, record any missing fact as a plan risk, and continue.`,
        ]
      : []),
    `Investigation budget: at most ${PLAN_INVESTIGATION_BUDGET} read-only tool calls per plan request; ${used} already used. Stop investigating unless one named fact is still missing.`,
    "Call create_plan now in this turn, as a native tool call, not prose and not [TOOL_CALLS] text.",
    'Exact shape: {"title":"...","objective":"...","summary":"...","tasks":[{"title":"...","description":"...","files":["workspace/relative/path"],"acceptance_criteria":["..."]}],"risks":["..."],"test_strategy":["..."]}.',
    "Use evidence already gathered, including any skill you read and any read-only MCP result. Do not install skills or servers. If a skill or MCP tool was unavailable, record that in risks and plan without it.",
  ].join("\n");
}

export function planHaltedAfterTools(
  historySinceInput: readonly {
    message: { role: string };
    toolCallStates?: readonly { toolCallId: string }[];
  }[],
  originalToolCallIds: readonly string[],
): boolean {
  const lastAssistant = [...historySinceInput]
    .reverse()
    .find((item) => item.message.role === "assistant");
  return Boolean(
    lastAssistant?.toolCallStates?.some((call) =>
      originalToolCallIds.includes(call.toolCallId),
    ),
  );
}
