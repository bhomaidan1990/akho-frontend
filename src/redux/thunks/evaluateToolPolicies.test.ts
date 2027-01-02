import { Tool, ToolCallState } from "@akho/contracts";
import { serializeTool } from "@akho/contracts/tools";
import {
  callMcpToolTool,
  grepSearchTool,
  runTerminalCommandTool,
} from "@akho/contracts/tools/definitions";
import { repairDecompositionPlan } from "@akho/contracts/subagents/decompositionPlan";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  evaluateToolPolicy,
  PermissionSettings,
  repairDelegateToolCall,
} from "./evaluateToolPolicies";

const grepTool = serializeTool(grepSearchTool) as Tool;
const terminalTool = serializeTool(runTerminalCommandTool) as Tool;
const callMcpTool = serializeTool(callMcpToolTool) as Tool;
const mcpReadTool = {
  type: "function",
  function: { name: "graph_query" },
  displayTitle: "Graph query",
  readonly: true,
  uri: "mcp://graph/query",
  group: "Graph",
} as Tool;
const mcpWriteTool = {
  ...mcpReadTool,
  function: { name: "graph_write" },
  displayTitle: "Graph write",
  readonly: false,
  uri: "mcp://graph/write",
} as Tool;

function toolCall(
  name: string,
  args: Record<string, unknown> = {},
): ToolCallState {
  return {
    toolCallId: "tc-1",
    toolCall: {
      id: "tc-1",
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    status: "generated",
    parsedArgs: args,
  } as ToolCallState;
}

const smart: PermissionSettings = {
  mode: "smart",
  rules: [],
  autonomousOptedIn: false,
  sessionId: "session-1",
};

function auditFailingMessenger(): MockIdeMessenger {
  const messenger = new MockIdeMessenger();
  messenger.responseHandlers["audit/append"] = async () => {
    throw new Error("audit log corrupt");
  };
  return messenger;
}

describe("evaluateToolPolicy durable audit gate (slice 3D)", () => {
  it("smart read auto-approves only after audit append succeeds", async () => {
    const messenger = new MockIdeMessenger();
    const result = await evaluateToolPolicy(
      messenger,
      [grepTool],
      toolCall(grepTool.function.name, { query: "x" }),
      {},
      [grepTool],
      {},
      "agent",
      {},
      smart,
    );
    expect(result.policy).toBe("allowedWithoutPermission");
    expect(result.auditEntry?.outcome).toBe("auto-approved");
    expect(result.auditEntry?.reason).toBe("smart-read-auto");
  });

  it("audit failure downgrades auto-approval to ask-first", async () => {
    const result = await evaluateToolPolicy(
      auditFailingMessenger(),
      [grepTool],
      toolCall(grepTool.function.name, { query: "x" }),
      {},
      [grepTool],
      {},
      "agent",
      {},
      smart,
    );
    expect(result.policy).toBe("allowedWithPermission");
    expect(result.auditEntry?.reason).toBe("audit-unavailable");
    expect(result.auditEntry?.outcome).toBe("ask");
  });

  it("audit failure hard-denies Autonomous auto-approval, never asks", async () => {
    const result = await evaluateToolPolicy(
      auditFailingMessenger(),
      [terminalTool],
      toolCall(terminalTool.function.name, { command: "make test" }),
      {},
      [terminalTool],
      {},
      "agent",
      {},
      { mode: "autonomous", rules: [], autonomousOptedIn: true },
    );
    expect(result.policy).toBe("disabled");
    expect(result.toolCallState.awaitingApproval).toBe(false);
    expect(result.auditEntry?.reason).toBe("audit-unavailable");
    expect(result.auditEntry?.outcome).toBe("denied");
  });

  it("dynamic ask does not prompt under Autonomous opt-in", async () => {
    const messenger = new MockIdeMessenger();
    messenger.responseHandlers["tools/evaluatePolicy"] = async () => ({
      policy: "allowedWithPermission",
    });
    const result = await evaluateToolPolicy(
      messenger,
      [terminalTool],
      toolCall(terminalTool.function.name, { command: "npm run build" }),
      {},
      [terminalTool],
      {},
      "agent",
      {},
      { mode: "autonomous", rules: [], autonomousOptedIn: true },
    );
    expect(result.policy).toBe("allowedWithoutPermission");
    expect(result.toolCallState.awaitingApproval).toBe(false);
    expect(result.auditEntry?.reason).toBe("autonomous-auto");
  });

  it("remembered deny is audited and stays denied even if audit fails", async () => {
    const permissions: PermissionSettings = {
      mode: "autonomous",
      autonomousOptedIn: true,
      rules: [
        {
          id: "r1",
          toolName: terminalTool.function.name,
          decision: "deny",
          createdAt: 0,
        },
      ],
    };
    for (const messenger of [new MockIdeMessenger(), auditFailingMessenger()]) {
      const result = await evaluateToolPolicy(
        messenger,
        [terminalTool],
        toolCall(terminalTool.function.name, { command: "rm -rf x" }),
        {},
        [terminalTool],
        {},
        "agent",
        {},
        permissions,
      );
      expect(result.policy).toBe("disabled");
      expect(result.auditEntry?.outcome).toBe("denied");
      expect(result.auditEntry?.reason).toBe("remembered-deny");
    }
  });

  it("chat-mode shell deny and unknown-tool deny are audited", async () => {
    const chat = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [terminalTool],
      toolCall(terminalTool.function.name, { command: "ls" }),
      {},
      [terminalTool],
      {},
      "chat",
      {},
      smart,
    );
    expect(chat.policy).toBe("disabled");
    expect(chat.auditEntry?.reason).toBe("tool-mode-deny");
    expect(chat.auditEntry?.outcome).toBe("denied");

    const unknown = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [grepTool],
      toolCall("no_such_tool"),
      {},
      [grepTool],
      {},
      "agent",
      {},
      smart,
    );
    expect(unknown.policy).toBe("disabled");
    expect(unknown.auditEntry?.reason).toBe("unknown-tool-deny");
  });

  it("missing permission settings fail closed to Manual ask", async () => {
    const result = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [grepTool],
      toolCall(grepTool.function.name, { query: "x" }),
      { [grepTool.function.name]: "allowedWithoutPermission" },
      [grepTool],
      {},
      "agent",
      {},
      undefined,
    );
    expect(result.policy).toBe("allowedWithPermission");
    expect(result.auditEntry?.mode).toBe("manual");
    expect(result.auditEntry?.outcome).toBe("ask");
  });

  it("ask decisions are audited too, not just auto-approvals", async () => {
    const result = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [terminalTool],
      toolCall(terminalTool.function.name, { command: "ls" }),
      {},
      [terminalTool],
      {},
      "agent",
      {},
      smart,
    );
    expect(result.policy).toBe("allowedWithPermission");
    expect(result.auditEntry?.outcome).toBe("ask");
    expect(result.auditEntry?.reason).toBe("smart-ask");
  });

  it("a stored disabled policy turns off Shell like any other tool", async () => {
    const shell = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [terminalTool],
      toolCall(terminalTool.function.name, { command: "ls" }),
      { [terminalTool.function.name]: "disabled" },
      [terminalTool],
      {},
      "plan",
      {},
      smart,
    );
    expect(shell.policy).toBe("disabled");

    const grep = await evaluateToolPolicy(
      new MockIdeMessenger(),
      [grepTool],
      toolCall(grepTool.function.name, { query: "x" }),
      { [grepTool.function.name]: "disabled" },
      [grepTool],
      {},
      "plan",
      {},
      smart,
    );
    expect(grep.policy).toBe("disabled");
  });

  it("MCP targets follow center settings and trust, approval follows permission mode", async () => {
    const all = [callMcpTool, mcpReadTool, mcpWriteTool];
    const read = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "query",
        arguments: { q: "x" },
      }),
      {},
      all,
      {},
      "plan",
      {},
      smart,
    );
    expect(read.policy).not.toBe("disabled");

    const write = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "write",
        arguments: {},
      }),
      {},
      all,
      {},
      "plan",
      {},
      smart,
    );
    // Plan is non-mutating by default: trusted write target is denied
    // by center settings, approval mode cannot widen it.
    expect(write.policy).toBe("disabled");
    expect(write.auditEntry?.reason).toBe("tool-mode-deny");
    const writeInAgent = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "write",
        arguments: {},
      }),
      {},
      all,
      {},
      "agent",
      {},
      smart,
    );
    expect(writeInAgent.policy).toBe("allowedWithPermission");

    const status = (overrides: Record<string, unknown>) =>
      ({
        id: "graph",
        name: "graph",
        status: "connected",
        trust: "trusted",
        enabled: true,
        tools: [],
        ...overrides,
      }) as any;
    for (const [overrides, cause] of [
      [{ trust: "untrusted" }, "untrusted server"],
      [{ enabled: false }, "disabled server"],
      [{ status: "disabled" }, "disabled server"],
      [{ status: "error" }, "not connected"],
    ] as const) {
      const denied = await evaluateToolPolicy(
        new MockIdeMessenger(),
        all,
        toolCall("call_mcp_tool", {
          server_id: "graph",
          tool_name: "write",
          arguments: {},
        }),
        {},
        all,
        {},
        "plan",
        {},
        { ...smart, mcpServerStatuses: [status(overrides)] },
      );
      expect(denied.policy).toBe("disabled");
      expect(denied.auditEntry?.reason).toBe("tool-mode-deny");
      expect(denied.displayValue).toContain(cause);
    }

    const unknown = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "nope",
        arguments: {},
      }),
      {},
      all,
      {},
      "plan",
      {},
      smart,
    );
    expect(unknown.policy).toBe("disabled");
    expect(unknown.displayValue).toContain("Unknown MCP tool");

    const chat = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "query",
        arguments: { q: "x" },
      }),
      {},
      all,
      {},
      "chat",
      {},
      smart,
    );
    expect(chat.policy).not.toBe("disabled");
    const chatWrite = await evaluateToolPolicy(
      new MockIdeMessenger(),
      all,
      toolCall("call_mcp_tool", {
        server_id: "graph",
        tool_name: "write",
        arguments: {},
      }),
      {},
      all,
      {},
      "chat",
      {},
      smart,
    );
    expect(chatWrite.policy).toBe("disabled");
    expect(chatWrite.auditEntry?.reason).toBe("tool-mode-deny");
  });
});

describe("repairDelegateToolCall", () => {
  it("repairs tiny budget and inactive capability, and falls back deterministically on invalid plan", () => {
    const active = [
      { function: { name: "ls" } },
      { function: { name: "grep_search" } },
      { function: { name: "read_file" } },
      { function: { name: "delegate_research" } },
    ] as Tool[];
    const tiny = toolCall("delegate_research", {
      plan: {
        schemaVersion: 1,
        objective: "Review frontend, backend, and docs",
        subtasks: ["frontend", "backend", "docs"].map((area, index) => ({
          id: `s${index + 1}`,
          objective: `Review ${area}`,
          acceptanceCriteria: ["Evidence cited"],
          dependencies: [],
          requiredReadCapabilities: ["file_glob_search", "read_file"],
          kind: "read",
          writeCapabilities: [],
          risk: "normal",
          budget: { contextTokens: 1106, toolCalls: 8, timeSeconds: 180 },
          status: "pending",
          mode: "read-only",
        })),
      },
    });
    const repaired = repairDelegateToolCall(tiny, active);
    expect(repaired?.repairNote).toContain("context budget raised to 32768");
    expect(repaired?.repairNote).toContain("file_glob_search");
    for (const task of (repaired?.parsedArgs as any).plan.subtasks) {
      expect(task.budget.contextTokens).toBe(32768);
      expect(task.requiredReadCapabilities).toEqual(["read_file"]);
    }
    const invalid = toolCall("delegate_research", {
      plan: {
        schemaVersion: 1,
        objective: "Review frontend, backend, and docs separately",
        subtasks: [{ id: "bad id!", objective: "x" }],
      },
    });
    const fallback = repairDelegateToolCall(invalid, active);
    expect(fallback?.repairNote).toContain("deterministic read-only fallback");
    expect((fallback?.parsedArgs as any).plan.subtasks).toHaveLength(3);
    for (const task of (fallback?.parsedArgs as any).plan.subtasks) {
      expect(task.budget.contextTokens).toBeGreaterThanOrEqual(32768);
      expect(task.requiredReadCapabilities).not.toContain("file_glob_search");
    }
  });
  it("splits a single generic read subtask into investigation plus independent evidence verification, preserving its fields", () => {
    const repaired = repairDecompositionPlan(
      {
        schemaVersion: 1,
        objective: "Investigate the thing",
        subtasks: [
          {
            id: "only-task",
            objective: "Trace the thing end to end",
            context: "Original context packet",
            files: ["src/a.ts"],
            acceptanceCriteria: ["Cite exact evidence"],
            dependencies: [],
            requiredReadCapabilities: ["read_file", "grep_search"],
            requiresVision: true,
            kind: "read",
            writeCapabilities: [],
            risk: "high",
            budget: {
              contextTokens: 40000,
              toolCalls: 9,
              timeSeconds: 240,
              costUsd: 1.5,
            },
            status: "pending",
            mode: "read-only",
          },
        ],
      },
      ["ls", "grep_search", "read_file"],
    );
    expect(repaired.errors).toEqual([]);
    expect(repaired.repairs.join(" ")).toContain(
      "investigation plus independent evidence verification",
    );
    const subtasks = repaired.plan!.subtasks;
    expect(subtasks).toHaveLength(2);
    expect(subtasks[0]).toMatchObject({
      id: "only-task",
      objective: "Trace the thing end to end",
      context: "Original context packet",
      files: ["src/a.ts"],
      acceptanceCriteria: ["Cite exact evidence"],
      requiredReadCapabilities: ["read_file", "grep_search"],
      requiresVision: true,
      kind: "read",
      writeCapabilities: [],
      risk: "high",
      budget: {
        contextTokens: 40000,
        toolCalls: 9,
        timeSeconds: 240,
        costUsd: 1.5,
      },
      mode: "read-only",
    });
    expect(subtasks[1].id).toBe("only-task-verify");
    expect(subtasks[1].objective).toContain("Independently verify evidence");
    expect(subtasks[1].objective).toContain("Trace the thing end to end");
    expect(subtasks[1].context).toContain("Original context packet");
    expect(subtasks[1].files).toEqual(["src/a.ts"]);
    expect(subtasks[1].acceptanceCriteria).toEqual(["Cite exact evidence"]);
    expect(subtasks[1].requiredReadCapabilities).toEqual([
      "read_file",
      "grep_search",
    ]);
    expect(subtasks[1].budget).toEqual(subtasks[0].budget);
    expect(subtasks[1].kind).toBe("read");
    expect(subtasks[1].writeCapabilities).toEqual([]);
    expect(subtasks[1].mode).toBe("read-only");
  });

  it("splits a zero-subtask generic read plan and never splits or escalates a write subtask", () => {
    const empty = repairDecompositionPlan(
      { schemaVersion: 1, objective: "Review the codebase", subtasks: [] },
      ["read_file", "grep_search"],
    );
    expect(empty.errors).toEqual([]);
    expect(empty.plan!.subtasks.map((task) => task.id)).toEqual([
      "investigation",
      "investigation-verify",
    ]);
    expect(empty.plan!.subtasks[0].objective).toBe("Review the codebase");
    expect(empty.plan!.subtasks[1].objective).toContain(
      "Independently verify evidence",
    );
    for (const task of empty.plan!.subtasks) {
      expect(task.kind).toBe("read");
      expect(task.writeCapabilities).toEqual([]);
      expect(task.requiredReadCapabilities).toEqual([
        "grep_search",
        "read_file",
      ]);
    }

    const escalated = repairDecompositionPlan(
      {
        schemaVersion: 1,
        objective: "Check one thing",
        subtasks: [
          {
            id: "only",
            objective: "Check one thing",
            acceptanceCriteria: ["Evidence cited"],
            dependencies: [],
            requiredReadCapabilities: ["read_file", "run_terminal_command"],
            kind: "read",
            writeCapabilities: ["edit_file"],
            risk: "normal",
            budget: { contextTokens: 32768, toolCalls: 12, timeSeconds: 300 },
            status: "pending",
            mode: "read-only",
          },
        ],
      },
      ["read_file", "grep_search"],
    );
    expect(escalated.plan!.subtasks).toHaveLength(2);
    for (const task of escalated.plan!.subtasks) {
      expect(task.requiredReadCapabilities).toEqual(["read_file"]);
      expect(task.writeCapabilities).toEqual([]);
      expect(task.kind).toBe("read");
    }

    const write = repairDecompositionPlan(
      {
        schemaVersion: 1,
        objective: "Edit one file",
        subtasks: [
          {
            id: "edit-only",
            objective: "Edit one file",
            acceptanceCriteria: ["Diff reviewed"],
            dependencies: [],
            requiredReadCapabilities: ["read_file"],
            kind: "write",
            writeCapabilities: [],
            risk: "normal",
            budget: { contextTokens: 32768, toolCalls: 12, timeSeconds: 300 },
            status: "pending",
            mode: "write",
          },
        ],
      },
      ["read_file"],
    );
    expect(write.plan).toBeUndefined();
    expect(write.errors.join(" ")).toContain("writeCapabilities");
  });
});
