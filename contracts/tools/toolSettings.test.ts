import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOOL_MODE_ACCESS,
  TOOL_MODES,
  TOOL_SETTINGS,
  isToolAvailableInMode,
  toolAccess,
  toolModeGuidance,
  toolRisk,
} from "./toolSettings";
import { decidePermission } from "./permissions/permissionModes";

function tool(name: string, readonly: boolean) {
  return { function: { name }, readonly };
}

describe("generated matrix", () => {
  for (const mode of TOOL_MODES) {
    it(`matches defaults for mode ${mode}`, () => {
      for (const [name, setting] of Object.entries(TOOL_SETTINGS)) {
        if (setting.transport) continue;
        const allowed = DEFAULT_TOOL_MODE_ACCESS[mode];
        expect(isToolAvailableInMode(tool(name, setting.access === "read"), mode, undefined, { hasPlan: true })).toBe(
          allowed.includes(setting.access) || (setting.access === "artifact" && allowed.includes("write"))
        );
      }
    });
  }
});

describe("chat defaults", () => {
  it("includes delegate_research and read_file", () => {
    expect(isToolAvailableInMode(tool("delegate_research", false), "chat", undefined, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("read_file", true), "chat", undefined, { hasPlan: true })).toBe(true);
  });

  it("excludes plan and write tools", () => {
    expect(isToolAvailableInMode(tool("create_plan", false), "chat", undefined, { hasPlan: true })).toBe(false);
    expect(isToolAvailableInMode(tool("update_plan", false), "chat", undefined, { hasPlan: true })).toBe(false);
    expect(isToolAvailableInMode(tool("run_terminal_command", false), "chat", undefined, { hasPlan: true })).toBe(false);
    expect(isToolAvailableInMode(tool("delegate_write", false), "chat", undefined, { hasPlan: true })).toBe(false);
    expect(isToolAvailableInMode(tool("edit_existing_file", false), "chat", undefined, { hasPlan: true })).toBe(false);
  });

  it("background includes plan and write tools", () => {
    expect(isToolAvailableInMode(tool("create_plan", false), "background", undefined, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("run_terminal_command", false), "background", undefined, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("delegate_write", false), "background", undefined, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("edit_existing_file", false), "background", undefined, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("delegate_research", false), "background", undefined, { hasPlan: true })).toBe(true);
  });
});

describe("update_plan without plan", () => {
  it("is unavailable in agent without plan", () => {
    expect(isToolAvailableInMode(tool("update_plan", false), "agent", undefined, { hasPlan: false })).toBe(false);
  });

  it("is available in agent with plan", () => {
    expect(isToolAvailableInMode(tool("update_plan", false), "agent", undefined, { hasPlan: true })).toBe(true);
  });
});

describe("overrides", () => {
  it("chat read+write makes run_terminal_command available", () => {
    const result = isToolAvailableInMode(tool("run_terminal_command", false), "chat", { chat: ["read", "write"] }, { hasPlan: true });
    expect(result).toBe(true);
    expect(toolModeGuidance("chat", { chat: ["read", "write"] })).toContain("Read and write");
  });

  it("plan read only makes run_terminal_command unavailable", () => {
    const result = isToolAvailableInMode(tool("run_terminal_command", false), "plan", { plan: ["read"] }, { hasPlan: true });
    expect(result).toBe(false);
    expect(toolModeGuidance("plan", { plan: ["read"] })).toContain("read tools only");
  });
});

describe("MCP classification", () => {
  it("classifies read and write MCP tools", () => {
    expect(toolAccess({ function: { name: "x_read" }, readonly: true, uri: "mcp://s/x_read" })).toBe("read");
    expect(toolAccess({ function: { name: "x_write" }, readonly: false, uri: "mcp://s/x_write" })).toBe("write");
  });

  it("call_mcp_tool respects target access in chat", () => {
    expect(isToolAvailableInMode(tool("call_mcp_tool", false), "chat", undefined, { hasPlan: true, targetTool: { function: { name: "x_read" }, readonly: true, uri: "mcp://s/x_read" } })).toBe(true);
    expect(isToolAvailableInMode(tool("call_mcp_tool", false), "chat", undefined, { hasPlan: true, targetTool: { function: { name: "x_write" }, readonly: false, uri: "mcp://s/x_write" } })).toBe(false);
  });

  it("call_mcp_tool denies write target in Plan by default, explicit override wins", () => {
    const targetTool = { function: { name: "x_write" }, readonly: false, uri: "mcp://s/x_write" };
    expect(isToolAvailableInMode(tool("call_mcp_tool", false), "plan", undefined, { hasPlan: false, targetTool })).toBe(false);
    expect(isToolAvailableInMode(tool("call_mcp_tool", false), "plan", { plan: ["read", "write", "artifact"] }, { hasPlan: false, targetTool })).toBe(true);
  });
});

describe("Plan defaults are non-mutating", () => {
  it("allows read, research delegation, and plan artifact tools only", () => {
    for (const name of ["read_file", "grep_search", "delegate_research", "create_plan", "update_plan"]) {
      expect(isToolAvailableInMode(tool(name, false), "plan", undefined, { hasPlan: true }), name).toBe(true);
    }
    for (const name of ["edit_existing_file", "create_new_file", "run_terminal_command", "terminal_session", "delegate_write", "remember_fact", "browser_click"]) {
      expect(isToolAvailableInMode(tool(name, false), "plan", undefined, { hasPlan: true }), name).toBe(false);
    }
    expect(DEFAULT_TOOL_MODE_ACCESS.plan).toEqual(["read", "artifact"]);
    expect(toolModeGuidance("plan")).toContain("implementation write tools are unavailable");
  });

  it("explicit center override wins in both directions", () => {
    expect(isToolAvailableInMode(tool("run_terminal_command", false), "plan", { plan: ["read", "write", "artifact"] }, { hasPlan: true })).toBe(true);
    expect(isToolAvailableInMode(tool("create_plan", false), "plan", { plan: ["read"] }, { hasPlan: true })).toBe(false);
  });
});

describe("guidance for every mode", () => {
  for (const mode of TOOL_MODES) {
    it(`mode ${mode} guidance is correct`, () => {
      const guidance = toolModeGuidance(mode);
      expect(guidance).toContain("selected permission mode");
      expect(guidance).not.toContain("per-call approval");
    });
  }
});
describe("risk classification by actual effect", () => {
  const readRisk = [
    "delegate_research",
    "expand_tool_output",
    "load_tools",
    "search_skills",
    "recall_memory",
    "search_sessions",
  ];
  it("read-only tools are read risk and Smart auto-approves them", () => {
    for (const name of readRisk) {
      expect(toolRisk(name)).toBe("read");
      expect(
        decidePermission({
          mode: "smart",
          autonomousOptedIn: false,
          toolName: name,
          basePolicy: "allowedWithoutPermission",
          defaultToolPolicy: "allowedWithoutPermission",
        }).policy,
      ).toBe("allowedWithoutPermission");
      expect(
        decidePermission({
          mode: "manual",
          autonomousOptedIn: false,
          toolName: name,
          basePolicy: "allowedWithoutPermission",
          defaultToolPolicy: "allowedWithoutPermission",
        }).policy,
      ).toBe("allowedWithPermission");
    }
  });

  it("control, write, shell, network and sensitive tools still ask in Smart", () => {
    const asking: Array<[string, string]> = [
      ["delegate_status", "write"],
      ["delegate_write", "write"],
      ["remember_fact", "write"],
      ["forget_fact", "write"],
      ["terminal_session", "shell"],
      ["run_terminal_command", "shell"],
      ["search_web", "network"],
      ["read_image", "sensitive"],
      ["call_mcp_tool", "unknown"],
    ];
    for (const [name, risk] of asking) {
      expect(toolRisk(name)).toBe(risk);
      expect(
        decidePermission({
          mode: "smart",
          autonomousOptedIn: false,
          toolName: name,
          basePolicy: "allowedWithPermission",
          defaultToolPolicy: "allowedWithPermission",
        }).policy,
      ).toBe("allowedWithPermission");
    }
  });

  it("Autonomous opted in has zero prompts and disabled still blocks", () => {
    for (const name of [...readRisk, "delegate_status", "terminal_session"]) {
      expect(
        decidePermission({
          mode: "autonomous",
          autonomousOptedIn: true,
          toolName: name,
          basePolicy: "allowedWithPermission",
          defaultToolPolicy: "allowedWithPermission",
        }).policy,
      ).toBe("allowedWithoutPermission");
      expect(
        decidePermission({
          mode: "autonomous",
          autonomousOptedIn: true,
          toolName: name,
          basePolicy: "disabled",
          defaultToolPolicy: "allowedWithoutPermission",
        }).policy,
      ).toBe("disabled");
    }
  });

  it("selected Autonomous mode has zero prompts even when session opt-in flag is stale", () => {
    for (const name of ["run_terminal_command", "terminal_session", "interactive_terminal", "delegate_write"]) {
      expect(
        decidePermission({
          mode: "autonomous",
          autonomousOptedIn: false,
          toolName: name,
          basePolicy: "allowedWithPermission",
          defaultToolPolicy: "allowedWithPermission",
        }).policy,
      ).toBe("allowedWithoutPermission");
    }
    expect(
      decidePermission({
        mode: "autonomous",
        autonomousOptedIn: false,
        toolName: "run_terminal_command",
        basePolicy: "disabled",
        defaultToolPolicy: "allowedWithPermission",
      }).policy,
    ).toBe("disabled");
  });

  it("user explicit ask override wins over Smart read auto", () => {
    expect(
      decidePermission({
        mode: "smart",
        autonomousOptedIn: false,
        toolName: "delegate_research",
        basePolicy: "allowedWithPermission",
        defaultToolPolicy: "allowedWithoutPermission",
      }).policy,
    ).toBe("allowedWithPermission");
  });
});
