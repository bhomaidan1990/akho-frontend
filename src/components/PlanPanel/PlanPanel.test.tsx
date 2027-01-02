import { PlanDocument, Session } from "@akho/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { updateConfig } from "../../redux/slices/configSlice";
import {
  newSession,
  setActive,
  setPlan,
} from "../../redux/slices/sessionSlice";
import { renderWithProviders } from "../../util/test/render";
import { buildActHandoff, buildPlanPanelState, PlanPanel } from "./PlanPanel";

const plan = (overrides: Partial<PlanDocument> = {}): PlanDocument => ({
  id: "plan-1",
  title: "Rename port",
  objective: "Rename it",
  summary: "Edit the file",
  tasks: [
    {
      id: "task-1",
      title: "Rename",
      description: "Rename it in the config",
      files: [],
      status: "completed",
    },
    {
      id: "task-2",
      title: "Verify",
      description: "Verify the rename",
      files: [],
      status: "in_progress",
    },
    {
      id: "task-3",
      title: "Document",
      description: "Document the rename",
      files: [],
      status: "pending",
    },
  ],
  risks: [],
  testStrategy: [],
  status: "in_progress",
  createdAt: 1,
  updatedAt: 1,
  markdownPath: ".continue/plans/plan-1/PLAN.md",
  ...overrides,
});

it("renders only the compact strip and opens PLAN.md in the center", async () => {
  const { store, user, ideMessenger } = await renderWithProviders(
    <PlanPanel />,
  );
  const opened: string[] = [];
  ideMessenger.responseHandlers["fileExists"] = async () => true;
  ideMessenger.responseHandlers["openFile"] = async ({ path }) => {
    opened.push(path);
  };
  await act(async () => {
    store.dispatch(setPlan(plan()));
  });

  expect(screen.getByText("Plan 1 of 3 done")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
  expect(screen.getByText("Rename")).toBeInTheDocument();
  expect(screen.getByText("Done")).toBeInTheDocument();
  expect(screen.getByText("Running")).toBeInTheDocument();
  expect(screen.getByText("Pending")).toBeInTheDocument();

  // Clutter removed from chat: big panel heading, file path, edit and
  // clear controls, approval and report buttons, chat separation links,
  // objective, summary, and task descriptions.
  for (const clutter of [
    /Implementation Plan/i,
    "Edit plan",
    "Clear",
    "Approve changes",
    "Save run report",
    /planning chat|implementation chat/i,
    "Rename it",
    "Edit the file",
    "Rename it in the config",
    ".continue/plans/plan-1/PLAN.md",
  ]) {
    expect(screen.queryByText(clutter)).toBeNull();
  }

  await user.click(screen.getByRole("button", { name: "Open PLAN.md" }));
  await waitFor(() =>
    expect(opened).toEqual([".continue/plans/plan-1/PLAN.md"]),
  );
});

it("hides internal context budget fields from the clean plan render", async () => {
  const { store } = await renderWithProviders(<PlanPanel />);
  await act(async () => {
    store.dispatch(
      setPlan(
        plan({
          tasks: [
            {
              id: "task-1",
              title: "Review frontend",
              description: "Review",
              files: [],
              status: "pending",
              contextBudget: {
                sessionId: "s1",
                contextWindowId: "window-secret-id",
                packetChars: 10,
                estimatedTokens: 1234,
                dependencyResults: 0,
                sources: {
                  objective: 1,
                  decisions: 0,
                  dependencies: 0,
                  task: 1,
                },
              } as never,
            },
          ],
        }),
      ),
    );
  });
  expect(screen.getByText("Review frontend")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("window-secret");
  expect(document.body.textContent).not.toContain("seed est");
  expect(document.body.textContent).not.toContain("provider usage pending");
});

it("auto starts implementation with no manual click and no chat separation links", async () => {
  const saved = new Map<string, Session>();
  const mockIdeMessenger = new MockIdeMessenger();
  mockIdeMessenger.responseHandlers["history/save"] = async (session) => {
    saved.set(session.sessionId, structuredClone(session));
  };
  mockIdeMessenger.responseHandlers["history/load"] = async ({ id }) =>
    saved.get(id)!;
  const { store } = await renderWithProviders(<PlanPanel />, {
    mockIdeMessenger,
  });
  await act(async () => {
    store.dispatch(
      newSession({
        sessionId: "planning",
        title: "Planning",
        workspaceDirectory: "",
        mode: "plan",
        history: [
          {
            message: { role: "user", content: "Rename the port setting" },
            contextItems: [],
          },
        ],
        plan: plan({
          markdownPath: undefined,
          status: "draft",
          tasks: [
            {
              id: "task-1",
              title: "Rename",
              description: "Rename it",
              files: [],
              status: "pending",
            },
          ],
        }),
      }),
    );
  });

  await waitFor(() => expect(store.getState().session.id).not.toBe("planning"));
  expect(screen.queryByText(/planning chat|implementation chat/i)).toBeNull();
  expect(store.getState().session.plan?.status).toBe("partial");
  expect(screen.getByTestId("start-plan-implementation")).toHaveTextContent(
    "Resume",
  );
});

it("shows a changed check and completes the task only when the user accepts it", async () => {
  const { store, user } = await renderWithProviders(<PlanPanel />);
  await act(async () => {
    store.dispatch(
      setPlan(
        plan({
          checkBaseline: "a".repeat(40),
          tasks: [
            {
              id: "task-1",
              title: "Fix total",
              description: "Fix it",
              files: [],
              status: "in_progress",
              check: { command: "npm test", exitCode: 0 },
              checkResult: {
                passed: true,
                failedAttempts: 0,
                review: {
                  diff: "-expect(total).toBe(3)",
                  snapshot: "b".repeat(40),
                },
              },
            },
          ],
        }),
      ),
    );
  });

  expect(
    screen.getByText("passed, but its check was changed"),
  ).toBeInTheDocument();
  expect(screen.getByText("-expect(total).toBe(3)")).toBeInTheDocument();
  await user.click(screen.getByText("Accept and complete task 1"));
  expect(screen.getByText("Done")).toBeInTheDocument();
  expect(store.getState().session.plan).toMatchObject({
    status: "completed",
    checkBaseline: "b".repeat(40),
    tasks: [{ status: "completed" }],
  });
});

it("continues a changed approved plan only after the strip action", async () => {
  const messenger = new MockIdeMessenger();
  const prompts: string[] = [];
  messenger.responseHandlers["llm/compileChat"] = async ({ messages }) => {
    prompts.push(JSON.stringify(messages));
    return {
      compiledChatMessages: messages,
      didPrune: false,
      contextPercentage: 0,
    };
  };
  messenger.llmStreamChat = async function* () {
    yield [{ role: "assistant", content: "On it" }];
    return undefined;
  };
  const { store, user } = await renderWithProviders(<PlanPanel />, {
    mockIdeMessenger: messenger,
  });
  await act(async () => {
    const { config } = store.getState().config;
    const chat = {
      title: "Model",
      model: "claude-3-5-sonnet",
      provider: "anthropic",
      underlyingProviderName: "anthropic",
    };
    store.dispatch(
      updateConfig({
        ...config,
        selectedModelByRole: { ...config.selectedModelByRole, chat },
      }),
    );
    store.dispatch(
      setPlan(
        plan({
          markdownPath: undefined,
          status: "draft",
          approvedAt: undefined,
          planningSessionId: "planning",
          tasks: [
            {
              id: "one",
              title: "Task one",
              description: "Do it",
              files: [],
              status: "completed",
            },
            {
              id: "two",
              title: "Task two",
              description: "Do it twice",
              files: [],
              status: "pending",
            },
          ],
        }),
      ),
    );
  });

  expect(screen.queryByText("Approve changes")).toBeNull();
  expect(prompts).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(prompts).toHaveLength(3));
  expect(prompts[0]).toContain("Fresh context for plan task 2 of 2");
  expect(prompts[1]).toContain("Automatic repair 1 of 2");
  expect(prompts[2]).toContain("Automatic repair 2 of 2");
  expect(prompts[0]).not.toContain("- [x] Task one");
  expect(store.getState().session.plan?.status).toBe("partial");
  expect(store.getState().session.plan?.approvedAt).toBeGreaterThan(1);
});

it("builds bottom panel state scoped to the session", () => {
  const state = buildPlanPanelState("session-a", plan(), true);
  expect(state.canDeletePlan).toBe(false);
  expect(
    buildPlanPanelState("session-a", plan({ status: "partial" }), false)
      .canDeletePlan,
  ).toBe(true);
  expect(state).toMatchObject({
    sessionId: "session-a",
    completed: 1,
    total: 3,
    markdownPath: ".continue/plans/plan-1/PLAN.md",
    showAction: false,
  });
  expect(state.tasks.map((task) => task.status)).toEqual([
    "completed",
    "in_progress",
    "pending",
  ]);
  expect(
    buildPlanPanelState(
      "planning",
      plan({ status: "draft", planningSessionId: "planning" }),
      false,
    ),
  ).toMatchObject({ showAction: true, actionLabel: "Start" });
  expect(
    buildPlanPanelState(
      "task",
      plan({ status: "draft", planningSessionId: "planning" }),
      false,
    ),
  ).toMatchObject({ showAction: true, actionLabel: "Continue" });
  expect(
    buildPlanPanelState("planning", plan({ status: "approved" }), false),
  ).toMatchObject({ showAction: true, actionLabel: "Start" });
  expect(
    buildPlanPanelState(
      "planning",
      plan({
        status: "in_progress",
        tasks: [
          {
            id: "task-1",
            title: "Research",
            description: "Research it",
            files: [],
            status: "blocked",
            dispatchId: "plan-plan-1-task-1-1",
          },
          {
            id: "task-2",
            title: "Synthesize",
            description: "Synthesize it",
            files: [],
            status: "pending",
            dependencies: ["task-1"],
          },
        ],
      }),
      false,
    ),
  ).toMatchObject({ showAction: true, actionLabel: "Resume" });
  // Stale in-progress synthesis with completed dependencies is resumable
  // when not streaming, and not resumable while streaming.
  const staleSynthesis = plan({
    status: "in_progress",
    tasks: [
      {
        id: "task-1",
        title: "Review frontend",
        description: "Review",
        files: [],
        status: "completed",
        execution: "research",
      },
      {
        id: "task-2",
        title: "Cross-review, challenge, and synthesize findings",
        description: "Synthesize findings",
        files: [],
        status: "in_progress",
        execution: "research",
        attempts: 2,
        dispatchId: "plan-plan-1-task-2-2",
        dependencies: ["task-1"],
      },
    ],
  });
  expect(buildPlanPanelState("planning", staleSynthesis, false)).toMatchObject({
    showAction: true,
    actionLabel: "Resume",
  });
  expect(buildPlanPanelState("planning", staleSynthesis, true)).toMatchObject({
    showAction: false,
  });
  expect(
    buildPlanPanelState("planning", staleSynthesis, false, false, true),
  ).toMatchObject({ showAction: false });
  expect(buildPlanPanelState("session-b", undefined, false)).toMatchObject({
    sessionId: "session-b",
    completed: 0,
    total: 0,
    tasks: [],
  });
});

it("deletes a terminal managed plan only after confirmation and clears session plan", async () => {
  const messenger = new MockIdeMessenger();
  const removed: string[] = [];
  messenger.responseHandlers["deleteManagedPlanFile"] = async ({ path }) => {
    removed.push(path);
  };
  messenger.responseHandlers["history/save"] = async () => undefined;
  const { store, user } = await renderWithProviders(<PlanPanel />, {
    mockIdeMessenger: messenger,
  });
  await act(async () => {
    store.dispatch(
      setPlan(
        plan({
          status: "partial",
          markdownPath: "/workspace/.continue/plans/plan-1/PLAN.md",
          tasks: [
            {
              id: "task-1",
              title: "Rename",
              description: "Rename it",
              files: [],
              status: "completed",
            },
            {
              id: "task-2",
              title: "Document",
              description: "Document it",
              files: [],
              status: "blocked",
            },
          ],
        }),
      ),
    );
  });
  const deleteButton = screen.getByRole("button", {
    name: "Delete plan Rename port",
  });
  expect(deleteButton).toBeEnabled();
  expect(
    buildPlanPanelState("s", store.getState().session.plan, false)
      .canDeletePlan,
  ).toBe(true);
  await user.click(deleteButton);
  expect(removed).toEqual([]);
  expect(store.getState().ui.showDialog).toBe(true);
  const dialog = store.getState().ui.dialogMessage;
  expect(dialog).toBeTruthy();
  await renderWithProviders(dialog as React.ReactElement, {
    store,
    mockIdeMessenger: messenger,
  });
  await user.click(screen.getByRole("button", { name: "Delete plan" }));
  await waitFor(() => expect(store.getState().session.plan).toBeUndefined());
  expect(removed).toEqual(["/workspace/.continue/plans/plan-1/PLAN.md"]);
  expect(store.getState().session.userNotice?.message).toContain(
    "Plan deleted",
  );
});

it("disables delete while streaming, not for a stale in-progress task", async () => {
  const { store } = await renderWithProviders(<PlanPanel />);
  await act(async () => {
    store.dispatch(
      setPlan(
        plan({
          status: "partial",
          markdownPath: "/workspace/.continue/plans/plan-1/PLAN.md",
        }),
      ),
    );
  });
  expect(
    screen.getByRole("button", { name: "Delete plan Rename port" }),
  ).toBeEnabled();
  await act(async () => {
    store.dispatch(setActive());
  });
  expect(
    screen.getByRole("button", { name: "Delete plan Rename port" }),
  ).toBeDisabled();
});

it("Act handoff shows verified, blocked empty evidence, and truncation", async () => {
  const doc = plan({
    tasks: [
      {
        id: "task-1",
        title: "Research A",
        description: "Research",
        files: [],
        status: "completed",
        execution: "research",
        researchResult: {
          schemaVersion: 1,
          status: "completed",
          summary: "done",
          findings: [
            {
              claim: "A exists",
              evidence: [
                {
                  path: "src/a.ts",
                  line: 3,
                  observation: "seen",
                  verified: true,
                },
              ],
            },
          ],
          filesRead: ["src/a.ts"],
          blockers: [],
          truncated: true,
        },
      },
      {
        id: "task-2",
        title: "Research B",
        description: "Research",
        files: [],
        status: "completed",
        execution: "research",
        contextBudget: {
          sessionId: "s1",
          packetChars: 10,
          estimatedTokens: 3,
          dependencyResults: 1,
          truncatedSections: ["plan context"],
          sources: {
            originalRequest: 0,
            objective: 1,
            decisions: 0,
            dependencies: 1,
            task: 1,
          },
        },
        researchResult: {
          schemaVersion: 1,
          status: "completed",
          summary: "claimed",
          findings: [],
          filesRead: [],
          blockers: [],
        },
      },
    ],
  });
  expect(buildActHandoff(doc).verified[0]).toContain("src/a.ts:3");
  expect(buildActHandoff(doc).blocked[0]).toContain("no verified evidence");
  expect(buildActHandoff(doc).truncated).toHaveLength(2);
  const { store } = await renderWithProviders(<PlanPanel />);
  await act(async () => {
    store.dispatch(setPlan(doc));
  });
  expect(screen.getByText("Plan 1 of 2 done")).toBeInTheDocument();
  expect(screen.getByTestId("act-handoff")).toHaveTextContent(
    "1 verified, 1 blocked, 2 truncated",
  );
  expect(screen.getByText("Blocked")).toBeInTheDocument();
});
