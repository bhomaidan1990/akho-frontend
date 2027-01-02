import { describe, expect, it } from "vitest";
import { Tool, ToolCallState } from "@akho/contracts";
import { serializeTool } from "@akho/contracts/tools";
import {
  createPlanTool,
  delegateResearchTool,
  delegateWriteTool,
  runTerminalCommandTool,
  updatePlanTool,
} from "@akho/contracts/tools/definitions";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { evaluateToolPolicy, PermissionSettings } from "./evaluateToolPolicies";

const terminal = serializeTool(runTerminalCommandTool) as Tool;
const createPlan = serializeTool(createPlanTool) as Tool;
const updatePlan = serializeTool(updatePlanTool) as Tool;
const delegateResearch = serializeTool(delegateResearchTool) as Tool;
const delegateWrite = serializeTool(delegateWriteTool) as Tool;

const autonomous: PermissionSettings = {
  mode: "autonomous",
  rules: [],
  autonomousOptedIn: true,
  sessionId: "s",
  hasPlan: true,
};
const manual: PermissionSettings = {
  mode: "manual",
  rules: [],
  autonomousOptedIn: false,
  sessionId: "s",
  hasPlan: true,
};

function evaluate(
  tool: Tool,
  mode: string,
  permissions: PermissionSettings,
  policies: Record<string, string> = {},
) {
  const call = {
    toolCallId: "tc",
    toolCall: {
      id: "tc",
      type: "function",
      function: { name: tool.function.name, arguments: "{}" },
    },
    status: "generated",
    parsedArgs: { command: "pwd", tasks: [] },
  } as ToolCallState;
  return evaluateToolPolicy(
    new MockIdeMessenger(),
    [tool],
    call,
    policies as any,
    [tool],
    {},
    mode,
    {},
    permissions,
  );
}

describe("center tool settings matrix and permission modes", () => {
  it("Plan denies terminal by default in Autonomous and Manual, Act modes allow it", async () => {
    for (const mode of ["background", "agent"]) {
      const result = await evaluate(terminal, mode, autonomous);
      expect(result.policy).toBe("allowedWithoutPermission");
      expect(result.toolCallState.awaitingApproval).toBe(false);
    }
    for (const permissions of [autonomous, manual]) {
      const denied = await evaluate(terminal, "plan", permissions);
      expect(denied.policy).toBe("disabled");
      expect(denied.auditEntry?.reason).toBe("tool-mode-deny");
      expect(denied.toolCallState.awaitingApproval).toBe(false);
    }
  });

  it("create_plan and update_plan follow center settings", async () => {
    for (const mode of ["agent", "plan", "background"]) {
      const result = await evaluate(createPlan, mode, autonomous);
      expect(result.policy).toBe("allowedWithoutPermission");
      expect(result.toolCallState.awaitingApproval).toBe(false);
    }
    expect((await evaluate(createPlan, "agent", manual)).policy).toBe(
      "allowedWithPermission",
    );
    const chat = await evaluate(createPlan, "chat", autonomous);
    expect(chat.policy).toBe("disabled");
    expect(chat.auditEntry?.reason).toBe("tool-mode-deny");
    expect((await evaluate(updatePlan, "agent", autonomous)).policy).toBe(
      "allowedWithoutPermission",
    );
    expect(
      (await evaluate(updatePlan, "agent", { ...autonomous, hasPlan: false }))
        .policy,
    ).toBe("disabled");
    expect((await evaluate(updatePlan, "chat", autonomous)).policy).toBe(
      "disabled",
    );
  });

  it("delegate classification and permission modes", async () => {
    for (const mode of ["chat", "plan", "agent", "background"]) {
      const result = await evaluate(delegateResearch, mode, autonomous);
      expect(result.policy).toBe("allowedWithoutPermission");
      expect(result.toolCallState.awaitingApproval).toBe(false);
    }
    expect((await evaluate(delegateResearch, "agent", manual)).policy).toBe(
      "allowedWithPermission",
    );
    expect((await evaluate(delegateWrite, "chat", autonomous)).policy).toBe(
      "disabled",
    );
    expect((await evaluate(delegateWrite, "plan", autonomous)).policy).toBe(
      "disabled",
    );
    expect((await evaluate(delegateWrite, "agent", autonomous)).policy).toBe(
      "allowedWithoutPermission",
    );
    expect((await evaluate(delegateWrite, "agent", manual)).policy).toBe(
      "allowedWithPermission",
    );
  });

  it("disabled policy blocks in Autonomous", async () => {
    for (const [tool, mode] of [
      [terminal, "plan"],
      [createPlan, "agent"],
      [delegateResearch, "agent"],
    ] as const) {
      const result = await evaluate(tool, mode, autonomous, {
        [tool.function.name]: "disabled",
      });
      expect(result.policy).toBe("disabled");
    }
  });

  it("center override changes availability everywhere", async () => {
    const denied = await evaluate(terminal, "plan", {
      ...autonomous,
      toolModeAccess: { plan: ["read", "artifact"] },
    });
    expect(denied.policy).toBe("disabled");
    expect(denied.auditEntry?.reason).toBe("tool-mode-deny");
    const planAllowed = await evaluate(terminal, "plan", {
      ...autonomous,
      toolModeAccess: { plan: ["read", "write", "artifact"] },
    });
    expect(planAllowed.policy).toBe("allowedWithoutPermission");
    expect(planAllowed.toolCallState.awaitingApproval).toBe(false);
    const planAsked = await evaluate(terminal, "plan", {
      ...manual,
      toolModeAccess: { plan: ["read", "write", "artifact"] },
    });
    expect(planAsked.policy).toBe("allowedWithPermission");
    expect(planAsked.toolCallState.awaitingApproval).toBe(true);
    const allowed = await evaluate(terminal, "chat", {
      ...autonomous,
      toolModeAccess: { chat: ["read", "write"] },
    });
    expect(allowed.policy).toBe("allowedWithoutPermission");
    const asked = await evaluate(terminal, "chat", {
      ...manual,
      toolModeAccess: { chat: ["read", "write"] },
    });
    expect(asked.policy).toBe("allowedWithPermission");
  });
});
