import {
  ContextItem,
  PlanDocument,
  PlanTask,
  PlanTaskCheck,
  PlanTaskStatus,
} from "@akho/contracts";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import {
  workerContextBudget,
  DEFAULT_WRITE_BUDGET,
  DEFAULT_WRITE_CAPABILITIES,
  WRITE_CAPABILITIES,
  WRITE_CAPABILITY_ALIASES,
} from "@akho/contracts/subagents/decompositionPlan";
import { isToolAvailableInMode } from "@akho/contracts/tools/toolSettings";
import { v4 as uuidv4 } from "uuid";
import { selectActiveTools } from "../../redux/selectors/selectActiveTools";
import { setPlan } from "../../redux/slices/sessionSlice";
import { writePlanMarkdown } from "../planMarkdownFile";
import { originalRequestFromHistory, plainPlanText } from "../planRequest";
import {
  deterministicReadOnlyPlanTasks,
  existingPlanBlocksCreatePlan,
  freshPromptReplacesPlan,
} from "../planAssessment";
import type {
  ClientToolExtras,
  ClientToolImpl,
  ClientToolOutput,
} from "./callClientTool";
import {
  findRequestedChecks,
  getPlanCheckAttempts,
  needsPlanApproval,
  runCheck,
  snapshotPlanWorkspace,
  waitsForUser,
} from "./planCheck";

const TASK_STATUSES = new Set<PlanTaskStatus>([
  "pending",
  "in_progress",
  "completed",
  "blocked",
]);

function stringValue(value: unknown, field: string): string {
  const text = plainPlanText(value);
  if (!text) {
    throw new Error(`The plan field "${field}" must be a non-empty string.`);
  }
  return text;
}

function stringArray(value: unknown): string[] {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

function names(value: unknown): string[] | undefined {
  const unique = [...new Set(stringArray(value))];
  return unique.length > 0 ? unique : undefined;
}

function flattenTasks(tasks: any[]): any[] {
  return tasks.flatMap((task) => {
    if (typeof task === "string" && task.trim()) {
      return [{ title: task.trim(), description: task.trim() }];
    }
    if (!task || typeof task !== "object" || Array.isArray(task)) return [task];
    const nested = [...taskList(task.tasks), ...taskList(task.steps)];
    const { tasks: _nested, steps: _steps, ...rest } = task;
    return [rest, ...nested];
  });
}

function repairTruncatedJson(value: string): string {
  const source = value.trim();
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let stringFrame = "";
  let stringPrevIndex = -1;
  let lastString:
    | { start: number; end: number; frame: string; prevIndex: number }
    | undefined;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        inString = false;
        lastString = {
          start: stringStart,
          end: index,
          frame: stringFrame,
          prevIndex: stringPrevIndex,
        };
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      stringStart = index;
      stringFrame = stack[stack.length - 1] ?? "";
      stringPrevIndex = index - 1;
      while (stringPrevIndex >= 0 && /\s/.test(source[stringPrevIndex]))
        stringPrevIndex--;
    } else if (char === "{" || char === "[") stack.push(char);
    else if (char === "}" || char === "]") stack.pop();
  }
  let text = source;
  if (escaped) text = text.slice(0, -1);
  if (inString) {
    text += '"';
    lastString = {
      start: stringStart,
      end: text.length - 1,
      frame: stringFrame,
      prevIndex: stringPrevIndex,
    };
  }
  if (
    lastString &&
    lastString.frame === "{" &&
    (source[lastString.prevIndex] === "{" ||
      source[lastString.prevIndex] === ",") &&
    text.slice(lastString.end + 1).trim() === ""
  ) {
    text = text.slice(
      0,
      source[lastString.prevIndex] === ","
        ? lastString.prevIndex
        : lastString.start,
    );
  }
  text = text.replace(/,\s*$/, "");
  if (text.endsWith(":")) text += "null";
  text = text.replace(/,\s*([}\]])/g, "$1");
  return (
    text +
    stack
      .reverse()
      .map((char) => (char === "{" ? "}" : "]"))
      .join("")
  );
}

function normalizeWriteCapabilities(raw: unknown): unknown {
  const entries = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(entries)) return entries;
  const known = new Set<string>([
    ...WRITE_CAPABILITIES,
    ...Object.keys(WRITE_CAPABILITY_ALIASES),
  ]);
  const normalized: unknown[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      normalized.push(entry);
      continue;
    }
    for (const part of entry.split(/[,;]+/)) {
      const tokens = part
        .trim()
        .toLowerCase()
        .split(/[\s-]+/)
        .filter(Boolean);
      let index = 0;
      while (index < tokens.length) {
        let matched = "";
        for (let end = tokens.length; end > index; end--) {
          const candidate = tokens.slice(index, end).join("_");
          if (known.has(candidate)) {
            matched = candidate;
            index = end;
            break;
          }
        }
        if (matched) normalized.push(matched);
        else normalized.push(tokens[index++]);
      }
    }
  }
  return normalized;
}

function isCompleteTaskInput(task: any): boolean {
  return Boolean(
    task &&
    typeof task === "object" &&
    !Array.isArray(task) &&
    (plainPlanText(task.description) || plainPlanText(task.objective)),
  );
}

function taskList(value: unknown): any[] {
  if (typeof value !== "string") {
    return Array.isArray(value) ? flattenTasks(value) : [];
  }
  try {
    return taskList(JSON.parse(value));
  } catch {
    try {
      return taskList(JSON.parse(repairTruncatedJson(value.trim())));
    } catch {
      throw new Error(
        'The plan field "tasks" is not valid JSON. Send an array of objects, not text: [{"title": "...", "description": "..."}]',
      );
    }
  }
}

function taskCheck(value: any, field: string): PlanTaskCheck | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const command = value.trim();
    return /^(npm|pnpm|yarn|bun|node|python3?|pytest|go|cargo|make|bash|sh|git|grep|rg|ls|test)\b/.test(
      command,
    )
      ? { command, exitCode: 0 }
      : undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `The plan field "${field}" must be an object with a command, or omitted entirely when no command can prove the task.`,
    );
  }
  // Models often send an empty check placeholder. An absent, empty,
  // or whitespace command means no check, not a broken plan.
  if (
    value.command === undefined ||
    value.command === null ||
    (typeof value.command === "string" && value.command.trim().length === 0)
  ) {
    return undefined;
  }
  if (typeof value.command !== "string") {
    throw new Error(
      `The plan field "${field}.command" must be a non-empty string, or omit "${field}" entirely when no command can prove the task.`,
    );
  }
  const exitCode = value.exit_code ?? 0;
  if (!Number.isInteger(exitCode)) {
    throw new Error(`The plan field "${field}.exit_code" must be an integer.`);
  }
  return { command: value.command.trim(), exitCode };
}

const MAX_DERIVED_TITLE_CHARS = 80;
const TITLE_SHAPE_EXAMPLE =
  'Send create_plan arguments like {"title": "Fix login redirect", ' +
  '"objective": "...", "summary": "...", "tasks": [{"title": "...", ' +
  '"description": "..."}]}.';

function boundedTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_DERIVED_TITLE_CHARS) return collapsed;
  const cut = collapsed.slice(0, MAX_DERIVED_TITLE_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim();
}

function titleCandidate(value: unknown): string | undefined {
  const plain = plainPlanText(value);
  if (!plain) return undefined;
  for (const line of plain.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // First meaningful line: strip markdown heading/list markers and
    // keep the first sentence, so an objective sentence becomes a title.
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*]\s+/, "")
      .trim();
    if (!cleaned) continue;
    const sentence = cleaned.split(/(?<=[.!?])\s+/)[0].replace(/[.!?]+$/, "");
    return boundedTitle(sentence) || undefined;
  }
  return undefined;
}

function headingCandidate(value: unknown): string | undefined {
  const plain = plainPlanText(value);
  if (!plain) return undefined;
  for (const line of plain.split("\n")) {
    const match = line.trim().match(/^#{1,6}\s+(.+)$/);
    if (match) return boundedTitle(match[1]) || undefined;
  }
  return undefined;
}

/**
 * Plan title recovery, following the empty check.command precedent:
 * a missing, empty, whitespace, or null title is derived
 * deterministically from the plan content instead of dead-ending a
 * usable plan. A wrong type is never coerced; it fails with the exact
 * argument shape so a small model can retry once correctly.
 */
function planTitle(args: any, tasksInput: any[]): string {
  const value = args?.title;
  if (typeof value === "string" && plainPlanText(value)) {
    return plainPlanText(value)!;
  }
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new Error(
      `The plan field "title" must be a non-empty string. ${TITLE_SHAPE_EXAMPLE}`,
    );
  }
  const derived =
    headingCandidate(args?.objective) ??
    headingCandidate(args?.summary) ??
    titleCandidate(args?.objective) ??
    titleCandidate(args?.summary) ??
    titleCandidate(tasksInput[0]?.title);
  if (!derived) {
    throw new Error(
      `The plan field "title" must be a non-empty string, and no title ` +
        `could be derived from the objective, summary, or first task. ` +
        TITLE_SHAPE_EXAMPLE,
    );
  }
  return derived;
}

function taskWriteBudget(value: any, field: string) {
  if (value === undefined || value === null) {
    return { ...DEFAULT_WRITE_BUDGET };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`The plan field "${field}" must be a write_budget object.`);
  }
  const contextTokens =
    value.context_tokens ??
    value.contextTokens ??
    DEFAULT_WRITE_BUDGET.contextTokens;
  const toolCalls =
    value.tool_calls ?? value.toolCalls ?? DEFAULT_WRITE_BUDGET.toolCalls;
  const timeSeconds =
    value.time_seconds ?? value.timeSeconds ?? DEFAULT_WRITE_BUDGET.timeSeconds;
  const costUsd = value.cost_usd ?? value.costUsd;
  if (
    !Number.isInteger(contextTokens) ||
    contextTokens < 1 ||
    contextTokens > 200000 ||
    !Number.isInteger(toolCalls) ||
    toolCalls < 1 ||
    toolCalls > 100 ||
    !Number.isInteger(timeSeconds) ||
    timeSeconds < 1 ||
    timeSeconds > 3600 ||
    (costUsd !== undefined &&
      (typeof costUsd !== "number" ||
        !Number.isFinite(costUsd) ||
        costUsd < 0 ||
        costUsd > 1000))
  ) {
    throw new Error(
      `The plan field "${field}" must include context_tokens (1..200000), tool_calls (1..100), time_seconds (1..3600), and optional cost_usd (0..1000).`,
    );
  }
  return {
    contextTokens: workerContextBudget(contextTokens),
    toolCalls,
    timeSeconds,
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export function buildPlanDocument(args: any, now = Date.now()): PlanDocument {
  const tasksInput = taskList(args.tasks);
  while (
    tasksInput.length > 1 &&
    !isCompleteTaskInput(tasksInput[tasksInput.length - 1]) &&
    tasksInput.slice(0, -1).some(isCompleteTaskInput)
  ) {
    tasksInput.pop();
  }
  if (tasksInput.length === 0) {
    throw new Error("A plan must contain at least one task.");
  }
  const title = planTitle(args, tasksInput);

  const taskIds = tasksInput.map(() => uuidv4());
  const tasks: PlanTask[] = tasksInput.map((task: any, index: number) => {
    const rawExecution =
      typeof task?.execution === "string"
        ? task.execution.trim().toLowerCase()
        : task?.execution;
    const normalizedExecution =
      typeof rawExecution === "string"
        ? rawExecution.replace(/[\s-]+/g, "_")
        : rawExecution;
    const aliasedExecution =
      typeof normalizedExecution === "string"
        ? /(^|_)(research|reviewer|review|read_only|readonly|inspect|audit)(_|$)/.test(
            normalizedExecution,
          )
          ? "research"
          : /(^|_)(write|writer|isolated)(_|$)/.test(normalizedExecution)
            ? "write"
            : /(^|_)agent(_|$)/.test(normalizedExecution)
              ? "agent"
              : normalizedExecution
        : normalizedExecution;
    const taskText = [
      task?.title,
      task?.name,
      task?.objective,
      task?.description,
    ]
      .filter((value: unknown) => typeof value === "string")
      .join(" ");
    const readOnlyReview =
      /\b(review|audit|inspect|analy[sz]e|research|discover|locate|identify|trace|investigate|standards|consolidate)\b/i.test(
        taskText,
      ) &&
      !/\b(implement|fix|edit|modify|update|refactor|add|remove|delete|create|write|change|rename|migrate)\b/i.test(
        taskText,
      );
    const hasWriteMetadata =
      task?.write_capabilities !== undefined ||
      task?.writeCapabilities !== undefined ||
      task?.write_budget !== undefined ||
      task?.writeBudget !== undefined;
    const execution = readOnlyReview
      ? "research"
      : hasWriteMetadata
        ? "write"
        : (aliasedExecution ?? "agent");
    if (
      execution !== "agent" &&
      execution !== "research" &&
      execution !== "write"
    ) {
      throw new Error(
        `The plan field "tasks[${index}].execution" must be "agent", "research", or "write".`,
      );
    }
    let writeCapabilities: PlanTask["writeCapabilities"];
    let writeBudget: PlanTask["writeBudget"];
    let risk: PlanTask["risk"];
    if (execution === "write") {
      const raw = task?.write_capabilities ?? task?.writeCapabilities;
      const provided =
        raw === undefined || raw === null || raw === ""
          ? [...DEFAULT_WRITE_CAPABILITIES]
          : normalizeWriteCapabilities(raw);
      if (
        !Array.isArray(provided) ||
        provided.some(
          (capability: unknown) =>
            typeof capability !== "string" ||
            (!WRITE_CAPABILITIES.includes(capability as never) &&
              !(capability in WRITE_CAPABILITY_ALIASES)),
        )
      ) {
        throw new Error(
          `The plan field "tasks[${index}].write_capabilities" must be a non-empty, duplicate-free list of ${WRITE_CAPABILITIES.join(", ")}, for example ["edit_file"]. Omit it to use the default. These are future worker allowlist labels, not callable Plan tools.`,
        );
      }
      writeCapabilities = [
        ...new Set(
          provided.map(
            (capability: string) =>
              WRITE_CAPABILITY_ALIASES[capability] ?? capability,
          ),
        ),
      ] as PlanTask["writeCapabilities"];
      if (!writeCapabilities?.length) {
        writeCapabilities = [...DEFAULT_WRITE_CAPABILITIES];
      }
      writeBudget = taskWriteBudget(
        task?.write_budget ?? task?.writeBudget,
        `tasks[${index}].write_budget`,
      );
      const rawRisk =
        typeof task?.risk === "string"
          ? task.risk.trim().toLowerCase()
          : task?.risk;
      const riskPrefix =
        typeof rawRisk === "string"
          ? rawRisk.match(
              /^(low|normal|high|medium|moderate|med)(?=$|[\s_-])/,
            )?.[1]
          : undefined;
      risk =
        (riskPrefix
          ? ["medium", "moderate", "med"].includes(riskPrefix)
            ? "normal"
            : riskPrefix
          : rawRisk) ?? "normal";
      if (risk !== "low" && risk !== "normal" && risk !== "high") {
        throw new Error(
          `The plan field "tasks[${index}].risk" must be low, normal, or high.`,
        );
      }
    }
    const dependencyValues =
      task?.dependencies === undefined || task?.dependencies === null
        ? []
        : Array.isArray(task.dependencies)
          ? task.dependencies
          : [task.dependencies];
    const dependencies: string[] = dependencyValues.flatMap(
      (value: unknown) => {
        const number =
          typeof value === "number"
            ? value
            : typeof value === "string" && /^\d+$/.test(value.trim())
              ? Number(value.trim())
              : undefined;
        if (number !== undefined) {
          if (!Number.isInteger(number) || number < 1 || number > index) {
            throw new Error(
              `The plan field "tasks[${index}].dependencies" must list earlier task numbers only.`,
            );
          }
          return [taskIds[number - 1] as string];
        }
        if (typeof value === "string") {
          const earlier = tasksInput
            .slice(0, index)
            .findIndex(
              (candidate: any) =>
                titleCandidate(candidate?.title) === titleCandidate(value) ||
                candidate?.id === value,
            );
          if (earlier >= 0) return [taskIds[earlier] as string];
        }
        return [];
      },
    );
    return {
      id: taskIds[index],
      title:
        titleCandidate(task?.title) ??
        titleCandidate(task?.name) ??
        titleCandidate(task?.objective) ??
        titleCandidate(task?.description) ??
        stringValue(task?.title, `tasks[${index}].title`),
      description:
        plainPlanText(task?.description) ??
        plainPlanText(task?.objective) ??
        stringValue(task?.description, `tasks[${index}].description`),
      files: stringArray(task?.files),
      status: "pending" as const,
      execution,
      ...(execution === "write"
        ? { writeCapabilities, writeBudget, risk }
        : {}),
      ...(dependencies.length
        ? { dependencies: [...new Set(dependencies)] }
        : {}),
      ...(stringArray(
        task?.acceptance_criteria ??
          task?.acceptanceCriteria ??
          task?.acceptance,
      ).length
        ? {
            acceptanceCriteria: stringArray(
              task?.acceptance_criteria ??
                task?.acceptanceCriteria ??
                task?.acceptance,
            ),
          }
        : {}),
      check: taskCheck(task?.check, `tasks[${index}].check`),
    };
  });

  return {
    id: uuidv4(),
    title,
    objective: plainPlanText(args.objective) ?? title,
    summary:
      plainPlanText(args.summary) ?? plainPlanText(args.objective) ?? title,
    tasks,
    risks: stringArray(args.risks),
    ...(stringArray(args.decisions).length
      ? { decisions: stringArray(args.decisions) }
      : {}),
    testStrategy: stringArray(args.test_strategy),
    tools: names(args.tools),
    skills: names(args.skills),
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };
}

async function rejectUnknownNames(
  { tools = [], skills = [] }: PlanDocument,
  toolCallId: string,
  { getState, ideMessenger }: ClientToolExtras,
) {
  const state = getState();
  const { toolSettings, toolGroupSettings } = state.ui;
  const known = new Set(
    [
      ...selectActiveTools({
        ...state,
        session: {
          ...state.session,
          mode: "agent",
          plan: state.session.plan ?? ({} as any),
        },
      } as any),
      ...state.config.config.tools.filter(
        (tool) =>
          tool.uri?.startsWith("mcp://") &&
          toolSettings[tool.function.name] !== "disabled" &&
          toolGroupSettings[tool.group] !== "exclude",
      ),
    ].map((tool) => tool.function.name),
  );
  const unknown = tools.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown or disabled tool(s): ${unknown.join(", ")}. Use exact names of available tools, or leave them out.`,
    );
  }
  if (skills.length > 0 && !known.has(BuiltInToolNames.ReadSkill)) {
    throw new Error("Skills are disabled. Leave them out of the plan.");
  }
  for (const [index, skillName] of skills.entries()) {
    const result = await ideMessenger.request("tools/call", {
      sessionId: state.session.id,
      toolCall: {
        id: `${toolCallId}-skill-${index}`,
        type: "function",
        function: {
          name: BuiltInToolNames.ReadSkill,
          arguments: JSON.stringify({ skillName }),
        },
      },
    });
    const error =
      result.status === "error" ? result.error : result.content.errorMessage;
    if (error) throw new Error(error);
  }
}

function assertToolAvailable(name: string, extras: ClientToolExtras): void {
  const state = extras.getState() as any;
  const available = isToolAvailableInMode(
    { function: { name } },
    state.session.mode,
    state.ui?.toolModeAccess,
    { hasPlan: true },
  );
  if (!available) {
    throw new Error(
      `${name} is unavailable in ${state.session.mode} mode by center tool settings. Change center tool settings or switch mode.`,
    );
  }
}

export const createPlanImpl: ClientToolImpl = async (
  args,
  toolCallId,
  extras,
): Promise<ClientToolOutput> => {
  assertToolAvailable(BuiltInToolNames.CreatePlan, extras);
  const session = extras.getState().session;
  const historyRequest = originalRequestFromHistory(session.history, true);
  if (
    session.plan?.validationSessionId === session.id ||
    existingPlanBlocksCreatePlan(
      session.plan,
      plainPlanText(args.objective),
      historyRequest,
    )
  ) {
    throw new Error(
      "create_plan cannot replace the existing plan during the current plan task or synthesis or start a duplicate dispatch for the same objective. Finish the existing plan synthesis with update_plan, using its verified completed dependency results as evidence and disclosing every blocked dependency. Do not edit files or start deployment work from a read-only synthesis task.",
    );
  }
  const originalRequest =
    historyRequest &&
    (freshPromptReplacesPlan(session.plan) ||
      historyRequest !== session.plan?.originalRequest)
      ? historyRequest
      : (session.plan?.originalRequest ?? historyRequest);
  const deterministicTasks = deterministicReadOnlyPlanTasks(originalRequest);
  const planArgs = deterministicTasks
    ? {
        ...args,
        title: "Coordinator fleet plan",
        objective: originalRequest,
        summary:
          "Collective decomposition: independent workers gather evidence in parallel, then the coordinator synthesizes and verifies. Do not edit files.",
        tasks: deterministicTasks,
        risks: [
          "Worker tool failures are recorded as explicit blockers and synthesis continues with verified evidence.",
        ],
        test_strategy: [
          "Verify each worker result and the synthesis against its acceptance criteria.",
        ],
      }
    : args;
  const plan: PlanDocument = {
    ...buildPlanDocument(planArgs),
    planningSessionId: session.id,
    originalRequest,
  };
  const { id } = session;
  await rejectUnknownNames(plan, toolCallId, extras);
  const baseline = await snapshotPlanWorkspace(extras.ideMessenger, plan.tasks);
  if (extras.signal?.aborted || extras.getState().session.id !== id) {
    return { respondImmediately: false, output: undefined };
  }
  const workspaceDirectory = extras.getState().session.workspaceDirectory;
  const markdownPath = await writePlanMarkdown(
    extras.ideMessenger,
    plan,
    workspaceDirectory,
  );
  if (extras.getState().session.id !== id) {
    return { respondImmediately: false, output: undefined };
  }
  extras.dispatch(
    setPlan({ ...plan, markdownPath, checkBaseline: baseline?.snapshot }),
  );
  if (markdownPath) {
    // Managed PLAN.md opens as a protected preview in the center.
    // Chat keeps only compact plan status and actions.
    extras.ideMessenger.post("showFile", { filepath: markdownPath });
  }
  return {
    respondImmediately: true,
    output: [
      {
        name: "Implementation plan created",
        description: plan.title,
        content: JSON.stringify(
          {
            plan_id: plan.id,
            plan_markdown: markdownPath ?? "not written (no workspace)",
            tasks: plan.tasks.map(({ id, title, status }) => ({
              task_id: id,
              title,
              status,
            })),
          },
          null,
          2,
        ),
        hidden: false,
      },
    ],
  };
};

export const updatePlanImpl: ClientToolImpl = async (
  args,
  toolCallId,
  extras,
): Promise<ClientToolOutput> => {
  assertToolAvailable(BuiltInToolNames.UpdatePlan, extras);
  const currentPlan = extras.getState().session.plan;
  if (!currentPlan) {
    throw new Error(
      "There is no implementation plan in this conversation yet.",
    );
  }

  if (needsPlanApproval(currentPlan, extras.getState().session.id)) {
    return {
      respondImmediately: false,
      output: [
        {
          icon: "problems",
          name: "Plan waits for approval",
          description: currentPlan.title,
          content:
            "The user changed the plan, so its tasks were not updated. The user has to approve the changes first.",
          hidden: false,
        },
      ],
    };
  }

  const updates: any[] = Array.isArray(args.task_updates)
    ? args.task_updates
    : [];
  const unknownTaskIds = updates
    .map((update) => update?.task_id)
    .filter(
      (taskId: unknown) =>
        typeof taskId !== "string" ||
        !currentPlan.tasks.some((task) => task.id === taskId),
    );
  if (unknownTaskIds.length > 0) {
    throw new Error(
      `Unknown plan task ID(s): ${unknownTaskIds.map(String).join(", ")}`,
    );
  }
  if (
    currentPlan.currentTaskId &&
    updates.some((update) => update.task_id !== currentPlan.currentTaskId)
  ) {
    throw new Error(
      "This session is scoped to one plan task. Only that task may be updated here; later tasks run in their own fresh sessions.",
    );
  }
  if (new Set(updates.map((update) => update.task_id)).size < updates.length) {
    throw new Error("A plan task may only be updated once per request.");
  }

  const requestedStatus = args.plan_status;
  if (
    requestedStatus !== undefined &&
    requestedStatus !== "in_progress" &&
    requestedStatus !== "completed"
  ) {
    throw new Error("Invalid overall plan status.");
  }

  const maxAttempts = getPlanCheckAttempts(extras.getState().config.config);
  for (const { task_id, status } of updates) {
    if (!TASK_STATUSES.has(status)) {
      throw new Error(`Invalid status for plan task "${task_id}".`);
    }
    const task = currentPlan.tasks.find(({ id }) => id === task_id)!;
    if (waitsForUser(task, maxAttempts)) {
      const inReview = !!task.checkResult?.review;
      return {
        respondImmediately: false,
        output: [
          {
            icon: "problems",
            name: inReview ? "Task waits for review" : "Task blocked",
            description: task.title,
            content: inReview
              ? `"${task.title}" passed, but the user has to review the changes to its check in the plan before it is completed.`
              : `"${task.title}" is blocked because its check failed ${maxAttempts} times. Only the user can reopen it, by changing its status in the plan.`,
            hidden: false,
          },
        ],
      };
    }
  }

  const checkedTasks = findRequestedChecks(currentPlan, args);
  if (checkedTasks.length > 1) {
    throw new Error("Complete tasks with a check one at a time.");
  }
  const [checkedTask] = checkedTasks;
  const before = extras.getState().session;
  const checked =
    checkedTask?.check &&
    (await runCheck(checkedTask, checkedTask.check, toolCallId, extras));
  const after = extras.getState().session;
  if (
    extras.signal?.aborted ||
    !after.plan ||
    after.id !== before.id ||
    after.streamAborter !== before.streamAborter
  ) {
    return { respondImmediately: false, output: undefined };
  }

  const failedAttempts =
    (checkedTask?.checkResult?.failedAttempts ?? 0) + (checked?.passed ? 0 : 1);
  const isBlocked =
    !!checked && !checked.passed && failedAttempts >= maxAttempts;
  const tasks = after.plan.tasks.map((task): PlanTask => {
    const update = updates.find(({ task_id }) => task_id === task.id);
    if (!update) return task;
    if (!checked || task.id !== checkedTask.id) {
      return {
        ...task,
        status: update.status,
        result:
          typeof update.result === "string" && update.result.trim()
            ? update.result.trim()
            : task.result,
      };
    }
    return {
      ...task,
      result:
        typeof update.result === "string" && update.result.trim()
          ? update.result.trim()
          : task.result,
      status: isBlocked
        ? "blocked"
        : checked.passed && !checked.review
          ? "completed"
          : "in_progress",
      checkResult: {
        passed: checked.passed,
        failedAttempts: checked.passed ? 0 : failedAttempts,
        review: checked.review,
      },
    };
  });

  const allCompleted =
    tasks.length > 0 && tasks.every((task) => task.status === "completed");
  const allTerminal =
    tasks.length > 0 &&
    tasks.every(
      (task) => task.status === "completed" || task.status === "blocked",
    );
  const status = allCompleted
    ? "completed"
    : allTerminal
      ? "partial"
      : requestedStatus === "completed"
        ? "in_progress"
        : requestedStatus === "in_progress" || updates.length > 0
          ? "in_progress"
          : after.plan.status;

  const plan: PlanDocument = {
    ...after.plan,
    tasks,
    status,
    updatedAt: Date.now(),
  };
  await writePlanMarkdown(
    extras.ideMessenger,
    plan,
    extras.getState().session.workspaceDirectory,
  );
  if (extras.getState().session.id !== before.id) {
    return { respondImmediately: false, output: undefined };
  }
  extras.dispatch(setPlan(plan));

  const unverified = tasks.filter(
    (task) =>
      !task.check &&
      updates.some(
        ({ task_id, status }) => task_id === task.id && status === "completed",
      ),
  );
  const summary: ContextItem = {
    name: "Implementation plan updated",
    description: plan.title,
    content: [
      `Updated ${updates.length} task(s). Overall status: ${plan.status}.`,
      checked?.passed &&
        (checked.review
          ? `"${checkedTask.title}" passed, but it is not completed: ${checked.review.diff ? "files its check depends on were changed" : "changes to its check could not be compared"}, so the user has to review it. Do not mark it completed again. Continue with the other tasks and name it in your final report.`
          : `"${checkedTask.title}" is completed.`),
      checked &&
        !checked.passed &&
        (isBlocked
          ? `"${checkedTask.title}" is blocked: its check failed ${failedAttempts} times.`
          : `"${checkedTask.title}" is not completed. Fix the cause, then mark it completed again. Attempts left: ${maxAttempts - failedAttempts}.`),
      ...unverified.map(
        (task) => `"${task.title}" has no check: not verified.`,
      ),
    ]
      .filter(Boolean)
      .join("\n"),
    hidden: false,
  };

  return {
    respondImmediately: !isBlocked,
    output: checked
      ? [
          {
            ...checked.output,
            content: `${checked.output.status}\n${checked.output.content}`,
            modelContent: `${checked.output.status}\n${checked.output.modelContent ?? checked.output.content}`,
          },
          summary,
        ]
      : [summary],
  };
};
