export type ToolMode = "chat" | "plan" | "agent" | "background";
export type ToolAccess = "read" | "artifact" | "write";
export type ToolRisk = "read" | "write" | "shell" | "network" | "sensitive" | "unknown";
export type ToolSetting = {
  access: ToolAccess;
  risk: ToolRisk;
  requiresPlan?: boolean;
  transport?: boolean;
  askOutsideAutonomous?: boolean;
};
export type ToolModeAccessOverrides = Partial<Record<ToolMode, readonly ToolAccess[]>>;
export type ToolLike = {
  function: { name: string };
  readonly?: boolean;
  uri?: string;
};

export const TOOL_MODES = ["chat", "plan", "agent", "background"] as const;
export const TOOL_ACCESSES = ["read", "artifact", "write"] as const;

export const DEFAULT_TOOL_MODE_ACCESS: Record<ToolMode, readonly ToolAccess[]> = {
  chat: ["read"],
  plan: ["read", "artifact"],
  agent: ["read", "write"],
  background: ["read", "write"],
};

export const TOOL_SETTINGS: Record<string, ToolSetting> = {
  read_file: { access: "read", risk: "read" },
  read_file_range: { access: "read", risk: "read" },
  read_currently_open_file: { access: "read", risk: "read" },
  grep_search: { access: "read", risk: "read" },
  file_glob_search: { access: "read", risk: "read" },
  search_web: { access: "read", risk: "network" },
  view_diff: { access: "read", risk: "read" },
  ls: { access: "read", risk: "read" },
  fetch_url_content: { access: "read", risk: "network" },
  codebase: { access: "read", risk: "read" },
  read_skill: { access: "read", risk: "read" },
  search_skills: { access: "read", risk: "read" },
  search_mcp_tools: { access: "read", risk: "read" },
  recall_memory: { access: "read", risk: "read" },
  search_sessions: { access: "read", risk: "read" },
  read_image: { access: "read", risk: "sensitive" },
  expand_tool_output: { access: "read", risk: "read" },
  load_tools: { access: "read", risk: "read" },
  delegate_research: { access: "read", risk: "read" },
  delegate_status: { access: "read", risk: "write" },
  browser_list_tabs: { access: "read", risk: "read" },
  browser_read_page: { access: "read", risk: "read" },
  browser_read_cursor: { access: "read", risk: "read" },
  browser_wait: { access: "read", risk: "read" },
  browser_scroll: { access: "read", risk: "read" },
  browser_read_console: { access: "read", risk: "read" },
  view_repo_map: { access: "read", risk: "read" },
  view_subdirectory: { access: "read", risk: "read" },
  edit_existing_file: { access: "write", risk: "write" },
  single_find_and_replace: { access: "write", risk: "write" },
  multi_edit: { access: "write", risk: "write" },
  create_new_file: { access: "write", risk: "write" },
  rename_file: { access: "write", risk: "write" },
  run_terminal_command: { access: "write", risk: "shell" },
  terminal_session: { access: "write", risk: "shell" },
  interactive_terminal: { access: "write", risk: "shell", askOutsideAutonomous: true },
  create_rule_block: { access: "write", risk: "write" },
  request_rule: { access: "write", risk: "write" },
  install_skill: { access: "write", risk: "write", askOutsideAutonomous: true },
  create_plan: { access: "artifact", risk: "read" },
  update_plan: { access: "artifact", risk: "read", requiresPlan: true },
  remember_fact: { access: "write", risk: "write" },
  forget_fact: { access: "write", risk: "write" },
  delegate_write: { access: "write", risk: "write" },
  browser_click: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_fill: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_select: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_set_checked: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_press_key: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_action_plan: { access: "write", risk: "write", askOutsideAutonomous: true },
  browser_submit_form: { access: "write", risk: "sensitive", askOutsideAutonomous: true },
  browser_run_javascript: { access: "write", risk: "sensitive", askOutsideAutonomous: true },
  call_mcp_tool: { access: "write", risk: "unknown", transport: true },
};

export function toolAccess(tool: ToolLike): ToolAccess {
  const name = tool.function.name;
  if (name in TOOL_SETTINGS) {
    return TOOL_SETTINGS[name].access;
  }
  if (tool.readonly) {
    return "read";
  }
  return "write";
}

export function toolSetting(toolOrName: ToolLike | string): ToolSetting | undefined {
  const name = typeof toolOrName === "string" ? toolOrName : toolOrName.function.name;
  if (name in TOOL_SETTINGS) {
    return TOOL_SETTINGS[name];
  }
  if (typeof toolOrName !== "string") {
    return { access: toolAccess(toolOrName), risk: "unknown" };
  }
  return undefined;
}

export function toolRisk(toolOrName: ToolLike | string, opts?: { isMcp?: boolean; readonly?: boolean }): ToolRisk {
  if (opts?.isMcp) {
    return "unknown";
  }
  const setting = toolSetting(toolOrName);
  if (setting && typeof toolOrName === "string" && toolOrName in TOOL_SETTINGS) {
    return setting.risk;
  }
  if (setting && typeof toolOrName !== "string" && toolOrName.function.name in TOOL_SETTINGS) {
    return setting.risk;
  }
  return opts?.readonly === true ? "read" : "unknown";
}

export function modeAccess(
  mode: string,
  overrides?: ToolModeAccessOverrides,
): readonly ToolAccess[] {
  const knownMode = (TOOL_MODES as readonly string[]).includes(mode);
  if (knownMode && overrides && mode in overrides && overrides[mode as ToolMode] !== undefined) {
    const override = overrides[mode as ToolMode];
    return Array.isArray(override)
      ? override.filter((access) =>
          (TOOL_ACCESSES as readonly string[]).includes(access),
        )
      : DEFAULT_TOOL_MODE_ACCESS[mode as ToolMode];
  }
  if (knownMode) {
    return DEFAULT_TOOL_MODE_ACCESS[mode as ToolMode];
  }
  return ["read", "write"];
}

function accessAllowed(access: ToolAccess, allowed: readonly ToolAccess[]): boolean {
  return allowed.includes(access) || (access === "artifact" && allowed.includes("write"));
}

export function isToolAvailableInMode(
  tool: ToolLike,
  mode: string,
  overrides?: ToolModeAccessOverrides,
  options?: { hasPlan?: boolean; targetTool?: ToolLike },
): boolean {
  const setting = toolSetting(tool);
  if (setting?.transport) {
    const target = options?.targetTool;
    if (target) {
      const targetSetting = toolSetting(target);
      if (targetSetting?.requiresPlan && !options?.hasPlan) {
        return false;
      }
      return accessAllowed(toolAccess(target), modeAccess(mode, overrides));
    }
    return modeAccess(mode, overrides).length > 0;
  }
  if (setting?.requiresPlan && !options?.hasPlan) {
    return false;
  }
  return accessAllowed(toolAccess(tool), modeAccess(mode, overrides));
}

export function toolModeGuidance(
  mode: string,
  overrides?: ToolModeAccessOverrides,
): string {
  const access = modeAccess(mode, overrides);
  let base: string;
  if (access.includes("write") && access.includes("read")) {
    base = "Read and write tools are available in this mode by center tool settings.";
  } else if (access.includes("write")) {
    base = "Write and plan artifact tools are available in this mode by center tool settings.";
  } else if (access.includes("read") && access.includes("artifact")) {
    base = "Read and plan artifact tools are available in this mode by center tool settings; implementation write tools are unavailable unless center tool settings change it.";
  } else if (access.includes("read")) {
    base = "This mode defaults to read tools only; write tools are unavailable unless center tool settings change it.";
  } else if (access.includes("artifact")) {
    base = "Plan artifact tools only are available in this mode by center tool settings; implementation write tools are unavailable unless center tool settings change it.";
  } else {
    base = "No tools are available in this mode by center tool settings.";
  }
  return (
    base +
    " Availability is distinct from authorization; approval follows the selected permission mode and tool policy, never a hardcoded approval gate."
  );
}

export function modesForAccess(
  access: ToolAccess,
  overrides?: ToolModeAccessOverrides,
): ToolMode[] {
  const result: ToolMode[] = [];
  for (const mode of TOOL_MODES) {
    if (accessAllowed(access, modeAccess(mode, overrides))) {
      result.push(mode);
    }
  }
  return result;
}