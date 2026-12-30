import { serializeTool } from "@akho/contracts/tools";
import {
  delegateResearchTool,
  delegateWriteTool,
} from "@akho/contracts/tools/definitions";
import { describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { addPermissionRule } from "../slices/uiSlice";
import { RootState } from "../store";
import { callToolById } from "./callToolById";
import {
  buildManualDelegationArgs,
  launchManualDelegation,
  ManualDelegationInput,
  ManualDelegationResult,
  validateManualDelegation,
} from "./manualDelegation";

const research: ManualDelegationInput = {
  kind: "research",
  objective: "Trace manual launch callers",
  instructions: "Find every caller and return file and line evidence.",
  files: ["src/redux/thunks/manualDelegation.ts"],
  acceptanceCriteria: "Every caller is listed with evidence.",
};

function storeWith(toolSettings: Record<string, string> = {}) {
  const empty = getEmptyRootState();
  const state: RootState = {
    ...empty,
    ui: {
      ...empty.ui,
      toolSettings: toolSettings as RootState["ui"]["toolSettings"],
    },
    config: {
      ...empty.config,
      config: {
        ...empty.config.config,
        tools: [
          serializeTool(delegateResearchTool),
          serializeTool(delegateWriteTool),
        ],
        selectedModelByRole: {
          ...empty.config.config.selectedModelByRole,
          chat: {
            title: "Test model",
            model: "test",
            provider: "ollama",
            underlyingProviderName: "ollama",
          } as RootState["config"]["config"]["selectedModelByRole"]["chat"],
        },
      },
    },
  };
  const store = createMockStore(state);
  const request = vi.spyOn(store.mockIdeMessenger, "request");
  return { store, request };
}

function lastCall(store: ReturnType<typeof storeWith>["store"]) {
  return (store.getState() as RootState).session.history
    .at(-1)
    ?.toolCallStates?.at(0);
}

function launch(
  store: ReturnType<typeof storeWith>["store"],
  input: ManualDelegationInput,
): Promise<ManualDelegationResult> {
  const dispatched = store.dispatch(
    launchManualDelegation(input) as never,
  ) as unknown as { unwrap: () => Promise<ManualDelegationResult> };
  return dispatched.unwrap();
}

describe("manual delegation validation and args", () => {
  it("rejects empty, overlong, and escaping inputs", () => {
    expect(
      validateManualDelegation({ ...research, objective: "x" }).length,
    ).toBeGreaterThan(0);
    expect(
      validateManualDelegation({
        ...research,
        instructions: "x".repeat(4001),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateManualDelegation({ ...research, files: ["../outside.ts"] }),
    ).toEqual([
      "File must be a bounded workspace relative path: ../outside.ts",
    ]);
    expect(validateManualDelegation(research)).toEqual([]);
  });

  it("builds exactly one delegate task with bounded fields", () => {
    const args = buildManualDelegationArgs({
      ...research,
      kind: "write",
    });
    expect(args.tasks).toHaveLength(1);
    expect(args.tasks[0].title).toBe(research.objective);
    expect(args.tasks[0].prompt).toContain("Objective: Trace manual");
    expect(args.tasks[0].prompt).toContain(
      "- src/redux/thunks/manualDelegation.ts",
    );
    expect(args.tasks[0].prompt).toContain("Acceptance criteria:");
    expect(args.tasks[0].prompt).toContain(
      "Delegation approval is not Apply approval",
    );
    expect(args.tasks[0].paths).toEqual([
      "src/redux/thunks/manualDelegation.ts",
    ]);
  });

  it("normalizes write claims and requires them for write workers", () => {
    const args = buildManualDelegationArgs({
      ...research,
      kind: "write",
      files: ["./src/a.ts", "src\\b.ts", "src/a.ts", " docs/c.md/ "],
    });
    expect(args.tasks[0].paths).toEqual(["src/a.ts", "src/b.ts", "docs/c.md"]);
    expect(
      validateManualDelegation({ ...research, kind: "write", files: [] }),
    ).toContain(
      "Write workers require at least one claimed file path. The backend blocks edits outside the claim.",
    );
    expect(
      validateManualDelegation({ ...research, files: ["src//a.ts"] }).length,
    ).toBeGreaterThan(0);
    expect(
      validateManualDelegation({
        ...research,
        kind: "write",
        files: ["./src/a.ts", "docs/c.md/"],
      }),
    ).toEqual([]);
    expect(
      buildManualDelegationArgs(research).tasks[0].paths,
    ).toBeUndefined();
  });
});

describe("launchManualDelegation", () => {
  it("launches research through permission and tool execution without an LLM turn", async () => {
    const { store, request } = storeWith();
    const result = await launch(store, research);
    expect(result.status).toBe("launched");
    const call = lastCall(store);
    expect(call?.manual).toBe(true);
    expect(call?.toolCall.function.name).toBe("delegate_research");
    expect(call?.status).toBe("done");
    expect(JSON.parse(call!.toolCall.function.arguments)).toEqual(
      buildManualDelegationArgs(research),
    );
    const types = request.mock.calls.map(([type]) => type);
    expect(types).toContain("tools/preprocessArgs");
    expect(types).toContain("tools/evaluatePolicy");
    expect(types).toContain("tools/call");
    expect(types).not.toContain("llm/streamChat");
    const history = (store.getState() as RootState).session.history;
    expect(history.at(-2)?.message.content).toContain(
      "Manual research delegation:",
    );
  });

  it("write launch waits for approval and approval still sends no LLM turn", async () => {
    const { store, request } = storeWith({
      delegate_write: "allowedWithPermission",
    });
    const result = await launch(store, { ...research, kind: "write" });
    expect(result.status).toBe("awaitingApproval");
    expect(lastCall(store)?.status).toBe("generated");
    expect(lastCall(store)?.awaitingApproval).toBe(true);
    expect(request.mock.calls.map(([type]) => type)).not.toContain(
      "tools/call",
    );

    await store.dispatch(
      callToolById({ toolCallId: result.toolCallId! }) as never,
    );
    expect(lastCall(store)?.status).toBe("done");
    const types = request.mock.calls.map(([type]) => type);
    expect(types).toContain("tools/call");
    expect(types).not.toContain("llm/streamChat");
  });

  it("disabled tool policy does not insert or dispatch a tool call", async () => {
    const { store, request } = storeWith({
      delegate_research: "disabled",
    });
    const result = await launch(store, research);
    expect(result.status).toBe("rejected");
    expect((store.getState() as RootState).session.history).toHaveLength(0);
    expect(request.mock.calls.map(([type]) => type)).not.toContain(
      "tools/call",
    );
  });

  it("remembered deny rule errors the row and never calls the tool", async () => {
    const { store, request } = storeWith();
    store.dispatch(
      addPermissionRule({
        id: "deny-research",
        toolName: "delegate_research",
        decision: "deny",
        createdAt: Date.now(),
      }) as never,
    );
    const result = await launch(store, research);
    expect(result.status).toBe("denied");
    expect(lastCall(store)?.status).toBe("errored");
    expect(request.mock.calls.map(([type]) => type)).not.toContain(
      "tools/call",
    );
  });
});
