import type { Tool } from "../..";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
export const delegateWriteTool: Tool = {
  type: "function",
  displayTitle: "Delegate Write",
  wouldLikeTo: "delegate a write task to an isolated worker",
  isCurrently: "writing in an isolated worktree",
  hasAlready: "delegated a write task",
  readonly: false,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.DelegateWrite,
    description:
      'Call with exactly this shape: {"tasks":[{"title":"...","prompt":"...","paths":["src/file.ts"]}]}. One task runs one isolated write worker. Selected paths are structured claimed paths: the backend validates them, rejects unsafe or overlapping claims, and blocks worker edits outside the claim, prompt text alone is not the enforcement. When async research, run tracking, and parallel writers are enabled in Settings, 2 to 3 independent tasks run as a parallel fleet batch with exclusive claimed paths. Without that setting, send exactly one task. Or call with {"plan":{...}} with a validated decomposition plan containing kind write subtasks for an approved sequential write plan, presented with sequence, model, origin, budgets and cost, needing separate approvals before any worker starts; execution approval never approves Apply. The main tree stays untouched. Each worker returns a typed result and a diff that the user reviews and explicitly applies or rejects in the worker row. Judge each worker result against its acceptance criteria before applying, and steer a failed task with one concrete correction in a new call. Workers cannot use terminal, MCP, browser, or delegate further, and cannot commit or push. Running repository tests executes code with host permissions and is blocked unless the user explicitly enables it in Settings.',
    parameters: {
      type: "object",
      properties: {
        plan: {
          type: "object",
          description:
            "Validated decomposition plan with explicit kind write subtasks and writeCapabilities. Presented for separate human approvals, executed sequentially one writer at a time, stops at a pending diff.",
        },
        attempt: { type: "number", description: "Retry attempt, 1-based." },
        runId: {
          type: "string",
          description: "Prior write plan run id for a verified retry.",
        },
        onlySubtaskIds: {
          type: "array",
          items: { type: "string" },
          description: "Retry only these subtask ids.",
        },
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          description:
            "One write task, or 2 to 3 independent fleet tasks with exclusive claimed paths when parallel writers are enabled.",
          items: {
            type: "object",
            required: ["title", "prompt"],
            properties: {
              title: { type: "string" },
              prompt: { type: "string" },
              paths: {
                type: "array",
                items: { type: "string" },
                description:
                  "Exclusive workspace-relative claimed paths this worker may edit. The backend rejects unsafe or overlapping claims and blocks edits outside the claim.",
              },
            },
          },
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  systemMessageDescription: {
    prefix: `To delegate isolated write work, call ${BuiltInToolNames.DelegateWrite} with one task, or parallel fleet tasks with exclusive claimed paths when parallel writers are enabled. For example:`,
    exampleArgs: [
      [
        "tasks",
        '[{"title":"Add hello file","prompt":"Create hello.txt containing hello."}]',
      ],
    ],
  },
  toolCallIcon: "PencilIcon",
};
