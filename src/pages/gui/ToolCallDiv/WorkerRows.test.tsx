import { fireEvent, render, screen } from "@testing-library/react";
import { ToolCallState } from "@akho/contracts";
import { describe, expect, it, vi } from "vitest";

import { parseWorkerRunSnapshot } from "@akho/contracts/subagents/workerResult";

import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { WorkerRows } from "./WorkerRows";

function stateWithSnapshot(
  workers: unknown[],
  extras: Record<string, unknown> = {},
): ToolCallState {
  return {
    toolCallId: "call-1",
    toolCall: {
      id: "call-1",
      type: "function",
      function: { name: "delegate_research", arguments: "{}" },
    },
    status: "calling",
    parsedArgs: { tasks: [{ title: "Trace", prompt: "trace" }] },
    output: [
      {
        name: "Delegate Research",
        description: "results",
        content: JSON.stringify({
          runId: "run-1",
          createdAt: 1,
          workers,
          ...extras,
        }),
      },
    ],
  } as ToolCallState;
}

const baseWorker = {
  workerId: "w1",
  title: "Trace callers",
  modelTitle: "LFM3 Coder",
  modelLocation: "Local",
  elapsedMs: 5000,
  tokensUsed: 120,
  contextTokens: 900,
  toolsAllowed: ["ls", "grep_search", "submit_result"],
  toolsCalled: ["grep_search"],
  validationFailures: 0,
};

describe("WorkerRows", () => {
  it("hides run-level capacity and pool noise from compact cards", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([], {
            capacity: {
              schemaVersion: 1,
              kind: "model-host",
              poolKey: "model-host:ssh:remote-host",
              origin: "ssh",
              providerId: "self-hosted",
              capacity: 2,
              status: "trusted",
              reasons: ["Capacity from fresh provider or host limits."],
              source: "provider-api",
              explanation:
                "Capacity 2 for model-host:ssh:remote-host (trusted, source provider-api): Capacity from fresh provider or host limits.",
            },
          })}
        />
      </IdeMessengerContext.Provider>,
    );

    expect(screen.queryByTestId("worker-capacity-reason")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "model-host:ssh:remote-host",
    );
  });

  it("renders a running worker with cancel that requests cancellation", async () => {
    const request = vi.fn().mockResolvedValue({ cancelled: true });
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            { ...baseWorker, status: "running" },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByText(/Trace callers/)).toBeTruthy();
    expect(screen.getByText(/Running/)).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    expect(request).toHaveBeenCalledWith("subagents/cancelWorker", {
      runId: "run-1",
      workerId: "w1",
    });
  });

  it("hides per-worker routing and scheduling internals from compact cards", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "running",
              routing: {
                traceVersion: 1,
                policyVersion: 1,
                modelSetVersion: "v1-12345678",
                modelId: "ssh:gpu-host:model-a",
                source: "automatic",
                origin: "ssh",
                tier: "strong",
                estimatedCost: 0,
                reason:
                  "Selected the strongest eligible SSH model with sufficient context and tool support.",
                excluded: [
                  {
                    modelId: "text-only",
                    reasons: ["tool-use capability missing or unknown"],
                  },
                ],
              },
              scheduling: {
                parallelEnabled: true,
                origin: "ssh",
                resourceLimit: 2,
                poolKey: "model-host:ssh:gpu-host",
                capacityStatus: "trusted",
                usage: {
                  contextTokens: 900,
                  toolCalls: 1,
                  tokens: 120,
                },
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );

    expect(screen.queryByTestId("worker-routing-w1")).toBeNull();
    expect(screen.queryByTestId("worker-scheduling-w1")).toBeNull();
    expect(document.body.textContent).not.toContain("model-host:ssh:gpu-host");
    expect(document.body.textContent).not.toContain("ssh:gpu-host:model-a");
    expect(screen.getByTestId("worker-row-w1")).toHaveTextContent("Running");
  });

  it("shows compact origin, outcome, and degraded recovery without internal objective", () => {
    const state = stateWithSnapshot(
      [
        {
          ...baseWorker,
          status: "blocked",
          attempt: 2,
          mode: "read",
          scheduling: {
            parallelEnabled: true,
            origin: "ssh",
            resourceLimit: 2,
            poolKey: "model-host:ssh:gpu-host",
            capacityStatus: "trusted",
            usage: { contextTokens: 900, toolCalls: 1, tokens: 120 },
          },
          result: {
            schemaVersion: 1,
            status: "blocked",
            summary: "Caller found, test path missing.",
            findings: [],
            filesRead: ["src/a.ts"],
            blockers: ["No regression test exists."],
          },
        },
      ],
      {
        persistence: {
          durable: false,
          degraded: true,
          error: "Journal write failed.",
        },
      },
    );
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={
            {
              ...state,
              parsedArgs: {
                plan: {
                  objective: "Rename the port setting",
                  subtasks: [
                    {
                      id: "w1",
                      objective: "Trace callers: find every dispatch site",
                    },
                  ],
                },
              },
            } as ToolCallState
          }
        />
      </IdeMessengerContext.Provider>,
    );

    expect(screen.queryByTestId("worker-lifecycle-w1")).toBeNull();
    expect(screen.getByTestId("worker-origin-w1")).toHaveTextContent("SSH");
    expect(document.body.textContent).not.toContain(
      "Objective: Trace callers: find every dispatch site",
    );
    expect(screen.getByTestId("worker-outcome-w1")).toHaveTextContent(
      "Caller found, test path missing.",
    );
    expect(screen.getByTestId("worker-outcome-w1")).toHaveTextContent(
      "No regression test exists.",
    );
    expect(screen.getByTestId("worker-recovery-w1")).toHaveTextContent(
      "session-only",
    );
    expect(screen.getByTestId("worker-recovery-w1")).not.toHaveTextContent(
      "Journal write failed.",
    );
  });

  it("shows cancelled workers gray, never as completed", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "cancelled",
              result: {
                schemaVersion: 1,
                status: "cancelled",
                summary: "Cancelled by the user.",
                findings: [],
                filesRead: [],
                blockers: [],
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    const row = screen.getByTestId("worker-row-w1");
    expect(row.getAttribute("data-status")).toBe("cancelled");
    expect(row).toHaveTextContent("Cancelled");
    expect(screen.queryByText("Cancel")).toBeNull();
  });

  it("expands detail with evidence and tools", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "completed",
              result: {
                schemaVersion: 1,
                status: "completed",
                summary: "Found it",
                findings: [
                  {
                    claim: "dispatch is a switch",
                    evidence: [
                      {
                        path: "backend/tools/callTool.ts",
                        line: 410,
                        observation: "switch",
                      },
                    ],
                  },
                ],
                filesRead: ["backend/tools/callTool.ts"],
                blockers: [],
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    fireEvent.click(screen.getByText(/Trace callers/));
    expect(screen.getByText(/backend\/tools\/callTool.ts:410/)).toBeTruthy();
    expect(screen.getByText(/Tools called: grep_search/)).toBeTruthy();
  });

  it("shows write diff with apply and reject, apply calls protocol", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "success",
      content: { applied: true, appliedFiles: ["hello.txt"] },
    });
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "completed",
              mode: "write",
              applyState: "pending",
              verificationOutcome: "PASS",
              isolation: {
                workspace: "git-worktree",
                process: "host",
                testExecution: "blocked",
                description:
                  "Git worktree workspace isolation only, not an OS sandbox.",
              },
              diff: {
                baseCommit: "abcdef123456",
                files: [
                  {
                    path: "hello.txt",
                    status: "A",
                    additions: 1,
                    deletions: 0,
                  },
                ],
                patchPreview: "+hello",
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-diff")).toBeTruthy();
    expect(screen.getByText(/Main tree unchanged/)).toBeTruthy();
    expect(screen.getByTestId("worker-isolation").textContent).toContain(
      "not an OS sandbox",
    );
    expect(screen.getByTestId("worker-isolation").textContent).toContain(
      "blocked",
    );
    fireEvent.click(screen.getByTestId("worker-diff-apply"));
    expect(request).toHaveBeenCalledWith("subagents/applyWorkerDiff", {
      runId: "run-1",
    });
    expect(await screen.findByText(/Applied to main tree/)).toBeTruthy();
  });
});

describe("WorkerRows pending label", () => {
  it("delegate_write waiting approval never says Research worker Queued", () => {
    const state = {
      toolCallId: "c2",
      toolCall: {
        id: "c2",
        type: "function",
        function: { name: "delegate_write", arguments: "{}" },
      },
      status: "generated",
      parsedArgs: {},
    } as never;
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={state} />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByText(/Write worker/)).toBeTruthy();
    expect(screen.getByText(/Waiting for approval/)).toBeTruthy();
    expect(screen.queryByText(/Research worker/)).toBeNull();
  });
});

describe("WorkerRows apply/reject errors (review item 7)", () => {
  const writeWorker = {
    ...baseWorker,
    status: "completed",
    mode: "write",
    applyState: "pending",
    verificationOutcome: "PASS",
    diff: {
      baseCommit: "abcdef123456",
      files: [{ path: "hello.txt", status: "A", additions: 1, deletions: 0 }],
      patchPreview: "+hello",
    },
  };

  it("apply communication failure keeps pending state and allows retry", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValueOnce({
        status: "success",
        content: { applied: true, appliedFiles: ["hello.txt"] },
      });
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows toolCallState={stateWithSnapshot([writeWorker])} />
      </IdeMessengerContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("worker-diff-apply"));
    expect(await screen.findByText(/still pending/)).toBeTruthy();
    expect(screen.getByTestId("worker-diff-apply")).toBeTruthy();
    fireEvent.click(screen.getByTestId("worker-diff-apply"));
    expect(await screen.findByText(/Applied to main tree/)).toBeTruthy();
  });

  it("apply conflict is shown distinctly and reject failure stays pending", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        status: "success",
        content: {
          applied: false,
          error: "Conflict: main moved from base abc to def.",
        },
      })
      .mockRejectedValueOnce(new Error("down"));
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows toolCallState={stateWithSnapshot([writeWorker])} />
      </IdeMessengerContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("worker-diff-apply"));
    expect(await screen.findByText(/Conflict: main moved/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("worker-diff-reject"));
    expect(
      await screen.findByText(/Reject could not reach the backend/),
    ).toBeTruthy();
    expect(screen.getByTestId("worker-diff-reject")).toBeTruthy();
  });
});

describe("WorkerRows interrupted recovery (second review)", () => {
  it("interrupted write row shows diff and abandon frees the slot", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "success",
      content: { abandoned: true },
    });
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "interrupted",
              mode: "write",
              applyState: "pending",
              diff: {
                baseCommit: "abcdef123456",
                files: [{ path: "partial.txt", status: "A" }],
                patchPreview: "+p",
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByText(/Interrupted write run recovered/)).toBeTruthy();
    expect(screen.getByText(/partial\.txt/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("worker-diff-abandon"));
    expect(request).toHaveBeenCalledWith("subagents/abandonWorkerRun", {
      runId: "run-1",
    });
    expect(
      await screen.findByText(/Abandoned\. Worktree discarded/),
    ).toBeTruthy();
  });

  it("terminal delegate_write without snapshot fetches recovered runs", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "success",
      content: {
        runs: [
          {
            runId: "run-dead",
            title: "Partial task",
            state: "interrupted",
            baseCommit: "abcdef123456",
            createdAt: 1,
            diff: {
              baseCommit: "abcdef123456",
              files: [{ path: "partial.txt", status: "A" }],
              patchPreview: "+p",
            },
          },
        ],
      },
    });
    const state = {
      toolCallId: "c3",
      toolCall: {
        id: "c3",
        type: "function",
        function: { name: "delegate_write", arguments: "{}" },
      },
      status: "canceled",
      parsedArgs: { tasks: [{ title: "Partial task", prompt: "x" }] },
    } as never;
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows toolCallState={state} />
      </IdeMessengerContext.Provider>,
    );
    expect(
      await screen.findByText(/Interrupted write run recovered/),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledWith("subagents/recoveredWriteRuns", {});
    expect(screen.getByTestId("worker-diff-abandon")).toBeTruthy();
  });
  it("shows explicit waiting reason for a blocked plan subtask", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "b",
              subtaskId: "b",
              title: "Trace workers",
              status: "queued",
              waitingReason:
                "Blocked: dependency a ended as failed, so this subtask cannot start.",
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-outcome-b")).toBeTruthy();
    expect(screen.getByText(/Blocked: dependency a/)).toBeTruthy();
  });
});

describe("WorkerRows verification checks (issue #19)", () => {
  it("renders PASS FAIL SKIPPED NOT RUN distinctly", () => {
    const check = (id: string, outcome: string) => ({
      schemaVersion: 1,
      id,
      type: "command",
      runId: "run-1",
      attempt: 1,
      revision: "rev1",
      cwd: "/workspace",
      procedureKind: "command",
      procedure: "npm test",
      startedAt: 1,
      endedAt: 2,
      exitStatus: outcome === "PASS" ? 0 : outcome === "FAIL" ? 1 : null,
      outcome,
      evidenceKind:
        outcome === "PASS" || outcome === "FAIL" ? "executed" : "not-executed",
      output: "",
      outputTruncated: false,
      artifactRefs: [],
      required: true,
    });
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            [{ ...baseWorker, status: "completed" }],
            {
              verificationOutcome: "FAIL",
              checks: [
                check("tests", "PASS"),
                check("typecheck", "FAIL"),
                check("diff-scope", "SKIPPED"),
                check("lint", "NOT RUN"),
              ],
            },
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-checks")).toBeTruthy();
    expect(screen.getByTestId("worker-check-tests").dataset.outcome).toBe(
      "PASS",
    );
    expect(screen.getByTestId("worker-check-typecheck").dataset.outcome).toBe(
      "FAIL",
    );
    expect(screen.getByTestId("worker-check-diff-scope").dataset.outcome).toBe(
      "SKIPPED",
    );
    expect(screen.getByTestId("worker-check-lint").dataset.outcome).toBe(
      "NOT RUN",
    );
    expect(screen.getByText(/Verification: FAIL/)).toBeTruthy();
  });
});

describe("WorkerRows vacuous verification", () => {
  it("never displays PASS when all checks are SKIPPED or NOT RUN", () => {
    const check = (id: string, outcome: string) => ({
      schemaVersion: 1,
      id,
      type: "command",
      runId: "run-1",
      attempt: 1,
      revision: "rev1",
      cwd: "/workspace",
      procedureKind: "command",
      procedure: "npm test",
      startedAt: 1,
      endedAt: 2,
      exitStatus: null,
      outcome,
      evidenceKind: "not-executed",
      output: "",
      outputTruncated: false,
      artifactRefs: [],
      required: false,
    });
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            [{ ...baseWorker, status: "failed" }],
            {
              verificationOutcome: "PASS",
              checks: [
                check("diff-scope", "SKIPPED"),
                check("validation-commands", "NOT RUN"),
              ],
            },
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByText(/Verification: NOT RUN/)).toBeTruthy();
    expect(screen.queryByText(/Verification: PASS/)).toBeNull();
  });
});

describe("WorkerRows repair replan approval", () => {
  it("shows repair count, blocked state, approval, and history", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            [
              {
                ...baseWorker,
                status: "blocked",
                repairAttempts: 2,
                decisionReason: "Repair limit reached.",
              },
            ],
            {
              repairReplan: {
                schemaVersion: 1,
                repairAttempts: 2,
                replanCount: 1,
                planVersion: 2,
                decisionReason: "Evidence proved scope wrong.",
                approval: {
                  schemaVersion: 1,
                  id: "approval-1",
                  kind: "replan",
                  status: "pending",
                  reasons: ["scope-change"],
                  decisionReason: "Scope changed.",
                  originatingCheckIds: ["evidence"],
                  planVersion: 2,
                  requestedAt: 1,
                  nextAction: "Waiting for explicit approval.",
                },
                history: [
                  {
                    schemaVersion: 1,
                    id: "repair:w1:1:1",
                    subtaskId: "w1",
                    attempt: 1,
                    repairAttempt: 1,
                    failureCategory: "missing-evidence",
                    modelId: "fake",
                    outcome: "still-failing",
                    tokens: 12,
                    latencyMs: 7,
                    checkIds: ["evidence"],
                    provenanceRef: "repair:w1:attempt-1:repair-1",
                    startedAt: 1,
                    endedAt: 2,
                  },
                ],
                blocked: {
                  evidenceCheckIds: ["evidence"],
                  nextAction: "Approve or deny the replan.",
                },
              },
            },
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-repair-replan")).toBeTruthy();
    expect(screen.getByText(/Repair attempts: 2 of 2/)).toBeTruthy();
    expect(screen.getByText(/Replans: 1/)).toBeTruthy();
    expect(
      screen.getByTestId("worker-approval-state").getAttribute("data-status"),
    ).toBe("pending");
    expect(screen.getByText(/BLOCKED. Evidence: evidence/)).toBeTruthy();
    expect(screen.getByText(/missing-evidence, still-failing/)).toBeTruthy();
    expect(screen.getByTestId("worker-repair-w1")).toBeTruthy();
  });
});

describe("WorkerRows scheduling state (issue #23)", () => {
  const scheduling = {
    parallelEnabled: true,
    origin: "cloud",
    resourceLimit: 3,
    poolKey: "model-host:cloud:provider-a",
    capacityStatus: "trusted",
    usage: { contextTokens: 900, toolCalls: 2, tokens: 120 },
  };
  it("distinguishes queued blocked failed cancelled completed with compact wait reason", () => {
    const statuses = ["queued", "blocked", "failed", "cancelled", "completed"];
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            statuses.map((status, index) => ({
              ...baseWorker,
              workerId: `w${index}`,
              title: `Task ${status}`,
              status,
              scheduling,
              ...(status === "completed"
                ? {
                    result: {
                      schemaVersion: 1,
                      status: "completed",
                      summary: "Verified with evidence.",
                      findings: [],
                      filesRead: ["src/a.ts"],
                      blockers: [],
                    },
                  }
                : {}),
              waitingReason:
                status === "queued"
                  ? "Waiting for capacity: pool model-host:cloud:provider-a is full (3/3)."
                  : undefined,
            })),
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    for (const [index, status] of statuses.entries()) {
      expect(
        screen.getByTestId(`worker-row-w${index}`).getAttribute("data-status"),
      ).toBe(status);
      expect(screen.queryByTestId(`worker-scheduling-w${index}`)).toBeNull();
    }
    expect(screen.getByTestId("worker-outcome-w0").textContent).toContain(
      "Waiting for capacity",
    );
    expect(document.body.textContent).not.toContain(
      "model-host:cloud:provider-a",
    );
  });

  it("completed with no result or evidence is Blocked, never Completed", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            { ...baseWorker, status: "completed" },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(
      screen.getByTestId("worker-row-w1").getAttribute("data-status"),
    ).toBe("blocked");
    expect(screen.queryByText(/^Completed$/)).toBeNull();
    expect(screen.getByTestId("worker-blocked-w1")).toHaveTextContent(
      /no evidence/i,
    );
  });

  it("interrupted is never shown as completed", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            { ...baseWorker, status: "interrupted", scheduling },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(
      screen.getByTestId("worker-row-w1").getAttribute("data-status"),
    ).toBe("interrupted");
    expect(screen.getByText(/Interrupted/)).toBeTruthy();
    expect(screen.queryByText(/^Completed$/)).toBeNull();
  });
});

describe("WorkerRows verification-gated Apply (issue #26)", () => {
  it("disables Apply with reason when verification did not pass, Reject stays available", () => {
    const request = vi.fn();
    render(
      <IdeMessengerContext.Provider value={{ request } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              status: "completed",
              mode: "write",
              applyState: "pending",
              verificationOutcome: "FAIL",
              applyBlockedReason:
                "Apply unavailable: verification did not pass for this exact diff. Check diff-scope FAILED.",
              diff: {
                baseCommit: "abcdef123456",
                files: [
                  {
                    path: "hello.txt",
                    status: "A",
                    additions: 1,
                    deletions: 0,
                  },
                ],
                patchPreview: "+hello",
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    const apply = screen.getByTestId("worker-diff-apply") as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByTestId("worker-apply-blocked").textContent).toContain(
      "verification did not pass",
    );
    fireEvent.click(apply);
    expect(request).not.toHaveBeenCalled();
    expect(
      (screen.getByTestId("worker-diff-reject") as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe("WorkerRows fleet cards (issue #28)", () => {
  it("shows meaningful metadata identity instead of placeholder aliases", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "w-local",
              agentTitle: "fleet-a",
              status: "running",
              title: "Inspect local code",
              modelTitle: "fleet-a",
              fleet: {
                agentId: "agent-local",
                machine: "This PC",
                origin: "local",
                modelId: "fleet-a",
                modelTitle: "fleet-a",
                architecture: "arch-x",
                parameterSize: "8B",
                quantization: "q4_k_m",
                task: "Inspect local code",
                status: "running",
              },
            },
            {
              ...baseWorker,
              workerId: "w-ssh",
              agentTitle: "fleet-b",
              status: "running",
              title: "Inspect remote code",
              modelTitle: "fleet-b",
              modelLocation: "SSH gpu-box",
              fleet: {
                agentId: "agent-ssh",
                machine: "gpu-box",
                origin: "ssh",
                modelId: "fleet-b",
                modelTitle: "fleet-b",
                architecture: "arch-y",
                parameterSize: "14B",
                quantization: "q5_k_m",
                task: "Inspect remote code",
                status: "running",
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    const local = screen.getByTestId("fleet-card-w-local");
    expect(local).toHaveTextContent("arch-x 8B Q4_K_M");
    expect(local).toHaveTextContent("Local This PC");
    const ssh = screen.getByTestId("fleet-card-w-ssh");
    expect(ssh).toHaveTextContent("arch-y 14B Q5_K_M");
    expect(ssh).toHaveTextContent("SSH gpu-box");
    expect(document.body.textContent?.toLowerCase()).not.toContain("fleet-a");
    expect(document.body.textContent?.toLowerCase()).not.toContain("fleet-b");
  });

  it("shows compact local and SSH fleet cards with status and result", () => {
    const { rerender } = render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "local-1",
              agentTitle: "Agent Local",
              machineLabel: "This PC",
              endpointId: "local:swarm",
              deviceId: "gpu-0",
              title: "Inspect local code",
              status: "running",
            },
            {
              ...baseWorker,
              workerId: "ssh-1",
              agentTitle: "Agent SSH",
              machineLabel: "gpu-host",
              endpointId: "gpu-host:swarm",
              modelTitle: "Remote Model",
              modelLocation: "SSH gpu-host",
              title: "Inspect remote code",
              status: "blocked",
              error: "Waiting on machine approval",
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    const local = screen.getByTestId("fleet-card-local-1");
    expect(local).toHaveTextContent("Agent Local");
    expect(local).toHaveTextContent("Local This PC");
    expect(local).not.toHaveTextContent("gpu-0");
    expect(local).toHaveTextContent("endpoint Local swarm");
    expect(local).toHaveTextContent("LFM3 Coder");
    expect(local).toHaveTextContent("Inspect local code");
    expect(local).toHaveTextContent("Running");
    expect(local).toHaveTextContent("Waiting for result");
    const ssh = screen.getByTestId("fleet-card-ssh-1");
    expect(ssh).toHaveTextContent("gpu-host");
    expect(ssh).toHaveTextContent("Remote Model");
    expect(ssh).toHaveTextContent("Blocked");
    expect(ssh).toHaveTextContent("Waiting on machine approval");

    rerender(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "local-1",
              agentTitle: "Agent Local",
              machineLabel: "This PC",
              title: "Inspect local code",
              status: "completed",
              result: {
                schemaVersion: 1,
                status: "completed",
                summary: "Local inspection done",
                findings: [],
                filesRead: ["src/a.ts"],
                blockers: [],
                provenance: {
                  source: "local-swarm-mcp",
                  kind: "research",
                  endpointId: "local:swarm",
                  deviceId: "gpu-0",
                  instanceId: "model-a",
                  modelId: "model-a",
                },
              },
            },
            {
              ...baseWorker,
              workerId: "ssh-1",
              agentTitle: "Agent SSH",
              machineLabel: "gpu-host",
              title: "Inspect remote code",
              status: "failed",
              result: {
                schemaVersion: 1,
                status: "failed",
                summary: "",
                findings: [],
                filesRead: [],
                blockers: ["Remote endpoint unavailable"],
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("fleet-card-local-1")).toHaveTextContent(
      "Completed",
    );
    expect(screen.getByTestId("fleet-card-local-1")).toHaveTextContent(
      "Local inspection done",
    );
    expect(screen.getByTestId("fleet-card-ssh-1")).toHaveTextContent("Failed");
  });

  it("dedupes duplicate runs and never shows completed over blocked evidence", () => {
    const worker = {
      ...baseWorker,
      workerId: "dup-1",
      agentTitle: "Agent One",
      machineLabel: "Local",
      endpointId: "model-host:local:swarm",
      title: "Inspect duplicate",
    };
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...worker,
              status: "completed",
              result: {
                schemaVersion: 1,
                status: "completed",
                summary: "",
                findings: [],
                filesRead: [],
                blockers: ["typed result failed evidence check"],
              },
            },
            {
              ...worker,
              status: "blocked",
              error: "typed result failed evidence check",
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getAllByTestId("worker-row-dup-1")).toHaveLength(1);
    expect(screen.getByTestId("worker-row-dup-1")).toHaveAttribute(
      "data-status",
      "blocked",
    );
    expect(screen.getByTestId("worker-origin-dup-1")).toHaveTextContent(
      /^Local$/,
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Blocked: 1",
    );
    expect(document.body.textContent).not.toContain("Local Local");
    expect(document.body.textContent).not.toContain("model-host:local:swarm");
    expect(screen.queryByText(/^Completed$/)).toBeNull();
  });

  it("shows no fleet card for a simple single worker", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            { ...baseWorker, status: "running" },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.queryByTestId("fleet-card-w1")).toBeNull();
    expect(screen.queryByTestId("fleet-coordinator")).toBeNull();
    expect(screen.getByTestId("worker-row-w1")).toBeTruthy();
  });

  it("opens a Tailscale modal for a validated blocker and dismisses it", () => {
    const url = "https://login.tailscale.com/a/fleet123";
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "ssh-1",
              machineLabel: "gpu-host",
              status: "blocked",
              tailscaleApproval: {
                machineLabel: "gpu-host",
                approvalUrl: url,
              },
            },
            { ...baseWorker, workerId: "local-1", status: "running" },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("gpu-host");
    const link = screen.getByRole("link", {
      name: "Open Tailscale approval",
    });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open a modal for an unvalidated approval link", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "ssh-1",
              machineLabel: "gpu-host",
              status: "blocked",
              error: "Approve at https://login.tailscale.com.evil.example/a/x",
            },
            { ...baseWorker, workerId: "local-1", status: "running" },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders exact backend worker.fleet local and SSH cards and preserves them in the parser", () => {
    const workers = [
      {
        ...baseWorker,
        workerId: "w-local",
        title: "Local title",
        status: "completed",
        result: {
          schemaVersion: 1,
          status: "completed",
          summary: "Local fleet result done",
          findings: [],
          filesRead: ["src/a.ts"],
          blockers: [],
        },
        modelTitle: "Worker Model",
        modelLocation: "Local",
        fleet: {
          agentId: "agent-local",
          machine: "alienware",
          origin: "local",
          endpointId: "local:swarm",
          deviceId: "gpu-0",
          instanceId: "inst-local",
          modelId: "model-local",
          modelTitle: "Local Fleet Model",
          task: "Inspect local fleet task",
          status: "completed",
          resultSummary: "Local fleet result done",
        },
      },
      {
        ...baseWorker,
        workerId: "w-ssh",
        title: "SSH title",
        status: "blocked",
        modelTitle: "Worker Model",
        modelLocation: "SSH",
        fleet: {
          agentId: "agent-ssh",
          machine: "gpu-box",
          origin: "ssh",
          endpointId: "ssh:gpu-box:ollama",
          deviceId: "gpu1",
          instanceId: "inst-ssh",
          modelId: "model-ssh",
          modelTitle: "SSH Fleet Model",
          task: "Inspect SSH fleet task",
          status: "blocked",
          blocker: "Tailscale approval pending for gpu-box",
        },
      },
    ];
    const parsed = parseWorkerRunSnapshot(
      JSON.stringify({ runId: "run-1", createdAt: 1, workers }),
    );
    expect(parsed?.workers[0].fleet).toEqual(workers[0].fleet);
    expect(parsed?.workers[1].fleet).toEqual(workers[1].fleet);

    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={stateWithSnapshot(workers)} />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Local: 1",
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent("SSH: 1");
    const local = screen.getByTestId("fleet-card-w-local");
    expect(local).not.toHaveTextContent("agent-local");
    expect(local).toHaveTextContent("Local alienware");
    expect(local).not.toHaveTextContent("gpu-0");
    expect(local).toHaveTextContent("endpoint Local swarm");
    expect(local).toHaveTextContent("Local Fleet Model");
    expect(local).toHaveTextContent("model Local Fleet Model");
    expect(local).not.toHaveTextContent("model-local");
    expect(local).not.toHaveTextContent("inst-local");
    expect(local).toHaveTextContent("Completed");
    expect(local).toHaveTextContent("Inspect local fleet task");
    expect(local).toHaveTextContent("Local fleet result done");
    const ssh = screen.getByTestId("fleet-card-w-ssh");
    expect(ssh).not.toHaveTextContent("agent-ssh");
    expect(ssh).toHaveTextContent("SSH gpu-box");
    expect(ssh).toHaveTextContent("SSH Fleet Model");
    expect(ssh).toHaveTextContent("Inspect SSH fleet task");
    expect(ssh).toHaveTextContent("Blocked");
    expect(ssh).toHaveTextContent("Tailscale approval pending for gpu-box");
  });

  it("renders exact machine local as green Local and remote distinct from unknown", () => {
    const workers = [
      {
        ...baseWorker,
        workerId: "w-exact-local",
        status: "running",
        modelLocation: "Local",
        fleet: {
          agentId: "agent-exact-local",
          machine: "local",
          origin: "local",
          modelId: "model-local",
          modelTitle: "Local Model",
          task: "Inspect",
          status: "running",
        },
      },
      {
        ...baseWorker,
        workerId: "w-remote",
        status: "running",
        modelLocation: "Remote gpu-box",
        fleet: {
          agentId: "agent-remote",
          machine: "gpu-box",
          origin: "remote",
          modelId: "model-remote",
          modelTitle: "Remote Model",
          task: "Inspect",
          status: "running",
        },
      },
      {
        ...baseWorker,
        workerId: "w-unknown",
        status: "running",
        modelLocation: "Unknown",
      },
    ];
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={stateWithSnapshot(workers)} />
      </IdeMessengerContext.Provider>,
    );
    const local = screen.getByTestId("worker-origin-w-exact-local");
    expect(local).toHaveTextContent(/^Local$/);
    expect(local).toHaveClass("bg-green-500/20", "text-green-400");
    const remote = screen.getByTestId("worker-origin-w-remote");
    const unknown = screen.getByTestId("worker-origin-w-unknown");
    expect(remote).toHaveTextContent("Remote gpu-box");
    expect(remote).toHaveClass("bg-amber-500/20", "text-amber-400");
    expect(remote.className).not.toBe(unknown.className);
  });

  it("opens one deduped modal from exact snapshot.blockers with machine, expiry, dismiss and retry", async () => {
    const now = Date.now();
    const blocker = {
      kind: "tailscale-approval",
      machine: "gpu-box",
      user: "belal",
      sshPort: 22,
      remotePort: 18100,
      approvalUrl: "https://login.tailscale.com/a/exact123",
      recordedAt: now - 1000,
      expiresAt: now + 10 * 60 * 1000,
    };
    const parsed = parseWorkerRunSnapshot(
      JSON.stringify({
        runId: "run-1",
        createdAt: 1,
        workers: [{ ...baseWorker, status: "blocked" }],
        blockers: [
          blocker,
          { ...blocker },
          {
            ...blocker,
            approvalUrl: "https://login.tailscale.com.evil.example/a/x",
          },
          {
            ...blocker,
            machine: "bad..machine",
            approvalUrl: "https://login.tailscale.com/a/other1",
          },
        ],
      }),
    );
    expect(parsed?.blockers).toEqual([blocker]);

    const setConnected = vi.fn().mockResolvedValue([]);
    const list = vi
      .fn()
      .mockResolvedValue([{ id: "gpu-box", label: "gpu-box" }]);
    (window as unknown as Record<string, unknown>).desktopSshMachines = {
      list,
      setConnected,
    };
    try {
      render(
        <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
          <WorkerRows
            toolCallState={stateWithSnapshot(
              [{ ...baseWorker, status: "blocked" }],
              { blockers: [blocker, { ...blocker }] },
            )}
          />
        </IdeMessengerContext.Provider>,
      );
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent("gpu-box");
      expect(dialog).toHaveTextContent("belal@gpu-box");
      expect(dialog).toHaveTextContent("SSH port 22");
      expect(dialog).toHaveTextContent("remote port 18100");
      expect(dialog).toHaveTextContent("Approval expires");
      expect(
        screen.getByRole("link", { name: "Open Tailscale approval" }),
      ).toHaveAttribute("href", blocker.approvalUrl);
      fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
      await vi.waitFor(() =>
        expect(setConnected).toHaveBeenCalledWith("gpu-box", true),
      );
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      delete (window as unknown as Record<string, unknown>).desktopSshMachines;
    }
  });

  it("labels unknown origin honestly and hides capacity noise", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            [
              {
                ...baseWorker,
                status: "running",
                modelLocation: "Unknown",
                fleet: {
                  agentId: "agent-unknown",
                  machine: "unknown-host",
                  origin: "unknown",
                  modelId: "model-a",
                  modelTitle: "Model A",
                  task: "Inspect",
                  status: "running",
                },
              },
            ],
            {
              capacity: {
                schemaVersion: 1,
                kind: "model-host",
                poolKey: "model-host:unknown:unknown-host",
                origin: "unknown",
                capacity: 1,
                status: "unknown",
                reasons: ["Model origin is unknown, capacity stays one."],
                source: "none",
                explanation:
                  "Capacity 1 for model-host:unknown:unknown-host (unknown, source none): Model origin is unknown, capacity stays one.",
              },
            },
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-origin-w1")).toHaveTextContent("Unknown");
    expect(screen.getByTestId("worker-origin-w1")).not.toHaveTextContent(
      "Local",
    );
    expect(screen.queryByTestId("worker-capacity-reason")).toBeNull();
  });

  it("shows a separate ctx meter per worker from worker.fleet.context", () => {
    const fleet = (context: Record<string, unknown>) => ({
      agentId: "agent-a",
      machine: "alienware",
      origin: "local",
      endpointId: "local:swarm",
      deviceId: "gpu-0",
      modelId: "model-a",
      modelTitle: "Model A",
      task: "Inspect",
      status: "running",
      context,
    });
    const workers = [
      {
        ...baseWorker,
        workerId: "ctx-big",
        status: "running",
        contextTokens: 999999,
        fleet: fleet({
          allocatedTokens: 32768,
          budgetTokens: 30000,
          usedTokens: 8192,
          inputTokens: 7000,
          outputTokens: 1192,
          modelContextTokens: 262144,
          effectiveContextTokens: 32768,
          source: "ollama-loaded",
          isolation: "per-worker",
          fallbackReason: null,
        }),
      },
      {
        ...baseWorker,
        workerId: "ctx-small",
        status: "running",
        fleet: {
          ...fleet({
            allocatedTokens: 8192,
            budgetTokens: 32768,
            usedTokens: 4096,
            inputTokens: 3000,
            outputTokens: 1096,
            modelContextTokens: 131072,
            effectiveContextTokens: 8192,
            requiredContextTokens: 32768,
            source: "gpu-vram-fit",
            isolation: "per-worker",
            fallbackReason: "VRAM fit capped allocation below configured ctx",
            vramUsedBytes: 7 * 1024 ** 3,
            vramTotalBytes: 8 * 1024 ** 3,
            kvCacheTokens: 8192,
          }),
          agentId: "agent-b",
          machine: "gpu-box",
          origin: "ssh",
          endpointId: "ssh:gpu-box:ollama",
          modelId: "model-b",
          modelTitle: "Model B",
        },
      },
      {
        ...baseWorker,
        workerId: "ctx-missing",
        status: "running",
        contextTokens: 424242,
        fleet: {
          agentId: "agent-c",
          machine: "gpu-box-2",
          origin: "ssh",
          modelId: "model-c",
          modelTitle: "Model C",
          task: "Inspect",
          status: "running",
        },
      },
    ];
    const parsed = parseWorkerRunSnapshot(
      JSON.stringify({ runId: "run-1", createdAt: 1, workers }),
    );
    expect(parsed?.workers[0].fleet?.context).toMatchObject({
      allocatedTokens: 32768,
      fallbackReason: null,
    });
    expect(parsed?.workers[1].fleet?.context).toMatchObject({
      allocatedTokens: 8192,
      fallbackReason: "VRAM fit capped allocation below configured ctx",
    });

    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={stateWithSnapshot(workers)} />
      </IdeMessengerContext.Provider>,
    );
    const big = screen.getByTestId("worker-ctx-ctx-big");
    expect(big).toHaveTextContent("ctx 8,192 / 32,768");
    expect(big).not.toHaveTextContent("min32K");
    expect(big).toHaveTextContent("configured ctx 30,000");
    expect(big).toHaveTextContent("model ctx 262,144");
    expect(big).toHaveTextContent("effective 32,768");
    expect(big).toHaveTextContent("source ollama-loaded");
    expect(big).toHaveTextContent("isolation per-worker");
    expect(big).not.toHaveTextContent("999,999");
    const bigMeter = screen.getByTestId("worker-ctx-meter-ctx-big");
    expect(bigMeter).toHaveAttribute("role", "progressbar");
    expect(bigMeter).toHaveAttribute("aria-valuemax", "32768");
    expect(bigMeter).toHaveAttribute("aria-valuenow", "8192");

    const small = screen.getByTestId("worker-ctx-ctx-small");
    expect(small).toHaveTextContent("ctx 4,096 / 8,192");
    expect(small).not.toHaveTextContent("min32K");
    expect(small).toHaveTextContent("Below required ctx 32,768");
    expect(small).toHaveTextContent("capacity limited, not full ctx success");
    expect(small).toHaveTextContent(
      "fallback: VRAM fit capped allocation below configured ctx",
    );
    expect(small).toHaveTextContent("VRAM 7.0 GiB / 8.0 GiB");
    expect(small).toHaveTextContent("KV 8,192 tokens");
    expect(small).toHaveTextContent("source gpu-vram-fit");
    const smallMeter = screen.getByTestId("worker-ctx-meter-ctx-small");
    expect(smallMeter).toHaveAttribute("aria-valuemax", "8192");
    expect(smallMeter).toHaveAttribute("aria-valuenow", "4096");
    expect(bigMeter).not.toBe(smallMeter);

    const missing = screen.getByTestId("worker-ctx-ctx-missing");
    expect(missing).toHaveTextContent("ctx unknown");
    expect(missing).toHaveTextContent("worker.fleet.context");
    expect(missing).toHaveTextContent("main session ctx not reused");
    expect(missing).not.toHaveTextContent("424,242");
    expect(screen.queryByTestId("worker-ctx-meter-ctx-missing")).toBeNull();
  });

  it("shows generic placement majority, local limit, and queued excess reason", () => {
    const remote = (id: string, status: string, extra = {}) => ({
      ...baseWorker,
      workerId: id,
      status,
      modelLocation: "SSH",
      fleet: {
        agentId: `agent-${id}`,
        machine: "gpu-box",
        origin: "ssh",
        endpointId: "ssh:gpu-box:ollama",
        deviceId: "gpu-0",
        modelId: "model-a",
        modelTitle: "Model A",
        task: "Inspect",
        status,
        context: {
          allocatedTokens: 32768,
          budgetTokens: 32768,
          requiredContextTokens: 32768,
          usedTokens: 1000,
          inputTokens: 900,
          outputTokens: 100,
          source: "backend",
          isolation: "per-worker",
        },
      },
      ...extra,
    });
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            remote("r1", "running"),
            remote("r2", "running"),
            remote("r3", "queued", {
              waitingReason: "Excess worker: gpu-box capacity full (2/2).",
            }),
            {
              ...baseWorker,
              workerId: "l1",
              status: "running",
              scheduling: {
                parallelEnabled: false,
                origin: "local",
                resourceLimit: 1,
                poolKey: "model-host:local:local-host",
                capacityStatus: "serial-default",
                usage: { contextTokens: 900, toolCalls: 1, tokens: 120 },
              },
              fleet: {
                agentId: "agent-l1",
                machine: "this-pc",
                origin: "local",
                endpointId: "local:ollama",
                deviceId: "gpu-local",
                modelId: "model-local",
                modelTitle: "Local Model",
                task: "Inspect",
                status: "running",
                context: {
                  allocatedTokens: 4096,
                  budgetTokens: 32768,
                  requiredContextTokens: 32768,
                  usedTokens: 4000,
                  fallbackReason: "local VRAM fit",
                },
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Placement: SSH gpu-box 3, Local this-pc 1",
    );
    expect(screen.getByTestId("worker-queued-r3")).toHaveTextContent(
      "Waiting for GPU capacity: Excess worker: gpu-box capacity full (2/2).",
    );
    expect(screen.getByTestId("worker-queued-r3")).toHaveTextContent(
      "required ctx 32,768",
    );
    expect(screen.getByTestId("worker-queued-r3")).toHaveTextContent(
      "auto-start state not reported by backend",
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Queued: 1 (1 waiting for GPU capacity)",
    );
    expect(screen.getByTestId("worker-capacity-r1")).toHaveTextContent(
      "endpoint SSH gpu-box ollama · model Model A",
    );
    expect(screen.getByTestId("worker-capacity-l1")).toHaveTextContent(
      "local limit 1 · capacity serial-default",
    );
    expect(screen.getByTestId("worker-ctx-l1")).toHaveTextContent(
      "Below required ctx 32,768",
    );
    expect(document.body.textContent).not.toContain("model-host:local");
  });

  it("shows queued required ctx and explicit auto-start state, honestly when not reported", () => {
    const workers = [
      {
        ...baseWorker,
        workerId: "q-explicit",
        status: "queued",
        waitingReason: "GPU VRAM capacity full on gpu-box.",
        fleet: {
          agentId: "agent-q1",
          machine: "gpu-box",
          origin: "ssh",
          endpointId: "ssh:gpu-box:ollama",
          deviceId: "gpu-0",
          modelId: "model-a",
          modelTitle: "Model A",
          task: "Inspect",
          status: "queued",
          requiredContextTokens: 49152,
          autoStart: true,
          queueState: "waiting-gpu-capacity",
          context: {
            allocatedTokens: 0,
            budgetTokens: 32768,
            usedTokens: 0,
            requiredContextTokens: 49152,
            source: "backend-queue",
            isolation: "per-worker",
          },
        },
      },
      {
        ...baseWorker,
        workerId: "q-dependency",
        status: "queued",
        waitingReason: "Waiting for dependency task-1.",
        fleet: {
          agentId: "agent-q2",
          machine: "gpu-box",
          origin: "ssh",
          modelId: "model-a",
          modelTitle: "Model A",
          task: "Inspect later",
          status: "queued",
        },
      },
    ];
    const parsed = parseWorkerRunSnapshot(
      JSON.stringify({ runId: "run-1", createdAt: 1, workers }),
    );
    expect(parsed?.workers[0].fleet?.requiredContextTokens).toBe(49152);
    expect(parsed?.workers[0].fleet?.autoStart).toBe(true);
    expect(parsed?.workers[0].fleet?.context?.requiredContextTokens).toBe(
      49152,
    );
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={stateWithSnapshot(workers)} />
      </IdeMessengerContext.Provider>,
    );
    const explicit = screen.getByTestId("worker-queued-q-explicit");
    expect(explicit).toHaveTextContent("Waiting for GPU capacity");
    expect(explicit).toHaveTextContent("required ctx 49,152");
    expect(explicit).toHaveTextContent(
      "auto-start: on (waiting-gpu-capacity), starts when GPU capacity frees",
    );
    const dependency = screen.getByTestId("worker-queued-q-dependency");
    expect(dependency).toHaveTextContent(
      "Queued: Waiting for dependency task-1.",
    );
    expect(dependency).not.toHaveTextContent("Waiting for GPU capacity");
    expect(dependency).toHaveTextContent(
      "required ctx not reported by backend",
    );
    expect(dependency).toHaveTextContent(
      "auto-start state not reported by backend",
    );
  });

  it("parses backend fleet context shape without deriving auto-start", () => {
    const workers = [
      {
        ...baseWorker,
        workerId: "q-backend",
        status: "queued",
        fleet: {
          agentId: "agent-q3",
          machine: "gpu-box",
          origin: "ssh",
          endpointId: "ssh:gpu-box:ollama",
          deviceId: "gpu-0",
          instanceId: "inst-a",
          modelId: "model-a",
          modelTitle: "Model A",
          task: "Inspect",
          status: "queued",
          context: {
            allocationKey:
              "fleet-context:ssh%3Agpu-box/gpu-0/inst-a/model-a/worker:run:q-backend:1",
            sessionId: "worker:run:q-backend:1",
            allocatedTokens: 32768,
            requestedTokens: 49152,
            budgetTokens: 32768,
            usedTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            modelContextTokens: 131072,
            effectiveContextTokens: 32768,
            requirement: {
              systemTokens: 4096,
              toolTokens: 8192,
              taskTokens: 16384,
              evidenceTokens: 8192,
              outputReserveTokens: 8192,
              safetyTokens: 4096,
              requiredTokens: 49152,
            },
            source: "measured",
            isolation: "worker",
            queued: true,
            queueReason:
              "Queued for a 32768 token slot: 2 active, 2 measured slots at this window.",
            evidence: {
              provider: "ollama",
              parallelSlots: 2,
              activeSlots: 2,
              vramFreeMiB: 1024,
              vramTotalMiB: 20475,
              modelWeightsMiB: 8192,
              kvCacheBytesPerToken: 131072,
              kvCacheMiBPerSlot: 4096,
              measuredSlots: 2,
            },
          },
        },
      },
    ];
    const parsed = parseWorkerRunSnapshot(
      JSON.stringify({ runId: "run-1", createdAt: 1, workers }),
    );
    expect(parsed?.workers[0].fleet?.context?.requestedTokens).toBe(49152);
    expect(parsed?.workers[0].fleet?.context?.queued).toBe(true);
    expect(
      typeof parsed?.workers[0].fleet?.context?.evidence === "object" &&
        parsed.workers[0].fleet.context.evidence?.measuredSlots,
    ).toBe(2);
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows toolCallState={stateWithSnapshot(workers)} />
      </IdeMessengerContext.Provider>,
    );
    const queued = screen.getByTestId("worker-queued-q-backend");
    expect(queued).toHaveTextContent("Waiting for GPU capacity");
    expect(queued).toHaveTextContent("required ctx 49,152");
    expect(queued).toHaveTextContent(
      "auto-start state not reported by backend",
    );
    expect(screen.getByTestId("worker-ctx-q-backend")).toHaveTextContent(
      "measured slots 2",
    );
    expect(screen.getByTestId("worker-ctx-q-backend")).toHaveTextContent(
      "weights 8,192 MiB",
    );
    expect(document.body.textContent).not.toContain("[object Object]");
  });

  it("never labels location Unknown when endpoint, device, or model provenance is present", () => {
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "loc-remote",
              status: "running",
              modelLocation: "Unknown",
              fleet: {
                agentId: "agent-remote",
                machine: "gpu-box",
                origin: "remote",
                endpointId: "ssh:gpu-box:ollama",
                deviceId: "gpu1",
                modelId: "model-remote",
                modelTitle: "Remote Model",
                task: "Inspect",
                status: "running",
              },
            },
            {
              ...baseWorker,
              workerId: "loc-endpoint",
              status: "running",
              modelLocation: "Unknown",
              endpointId: "ssh:ai-pc:ollama",
              deviceId: "gpu-0",
            },
            {
              ...baseWorker,
              workerId: "loc-device",
              status: "running",
              modelLocation: "Unknown",
              deviceId: "gpu-2",
              result: {
                schemaVersion: 1,
                status: "completed",
                summary: "Done",
                findings: [],
                filesRead: [],
                blockers: [],
                provenance: {
                  source: "local-swarm-mcp",
                  kind: "research",
                  deviceId: "gpu-2",
                  modelId: "model-device",
                },
              },
            },
            {
              ...baseWorker,
              workerId: "loc-model",
              status: "running",
              modelLocation: "gpu-host-3",
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("worker-origin-loc-remote")).toHaveTextContent(
      "gpu-box",
    );
    expect(screen.getByTestId("worker-origin-loc-endpoint")).toHaveTextContent(
      "SSH ai-pc",
    );
    expect(screen.getByTestId("worker-origin-loc-device")).toHaveTextContent(
      "gpu-2",
    );
    expect(screen.getByTestId("worker-origin-loc-model")).toHaveTextContent(
      "gpu-host-3",
    );
    for (const id of [
      "loc-remote",
      "loc-endpoint",
      "loc-device",
      "loc-model",
    ]) {
      expect(screen.getByTestId(`worker-origin-${id}`)).not.toHaveTextContent(
        "Unknown",
      );
    }
  });

  it("does not open a modal for an expired snapshot blocker", () => {
    const now = Date.now();
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot(
            [{ ...baseWorker, status: "blocked" }],
            {
              blockers: [
                {
                  kind: "tailscale-approval",
                  machine: "gpu-box",
                  sshPort: 22,
                  remotePort: 18100,
                  approvalUrl: "https://login.tailscale.com/a/expired1",
                  recordedAt: now - 20000,
                  expiresAt: now - 10000,
                },
              ],
            },
          )}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps queue metric, blocked evidence, and context source truthful", () => {
    const fleet = (id: string, status: string, context: object) => ({
      agentId: `agent-${id}`,
      machine: "gpu-box",
      origin: "ssh",
      modelId: "model-a",
      modelTitle: "Model A",
      task: "Inspect",
      status,
      context,
    });
    render(
      <IdeMessengerContext.Provider value={{ request: vi.fn() } as never}>
        <WorkerRows
          toolCallState={stateWithSnapshot([
            {
              ...baseWorker,
              workerId: "q-dep",
              status: "queued",
              waitingReason: "Waiting for dependency task-1.",
              scheduling: {
                parallelEnabled: true,
                origin: "ssh",
                resourceLimit: 2,
                poolKey: "model-host:ssh:gpu-box",
                capacityStatus: "trusted",
                usage: { contextTokens: 900, toolCalls: 1, tokens: 120 },
              },
              fleet: fleet("q-dep", "queued", {
                allocatedTokens: 32768,
                usedTokens: 10,
                source: "unknown",
                isolation: "worker",
                evidence: { provider: "llamarack", activeSlots: 0 },
              }),
            },
            {
              ...baseWorker,
              workerId: "b1",
              status: "blocked",
              fleet: {
                ...fleet("b1", "blocked", {
                  allocatedTokens: 32768,
                  usedTokens: 20,
                }),
                blocker: "typed result failed evidence check",
              },
              result: {
                schemaVersion: 1,
                status: "blocked",
                summary: "Done but blocked.",
                findings: [],
                filesRead: [],
                blockers: ["completed result also reports blockers"],
              },
            },
          ])}
        />
      </IdeMessengerContext.Provider>,
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Queued: 1",
    );
    expect(screen.getByTestId("fleet-coordinator")).not.toHaveTextContent(
      "waiting for GPU capacity",
    );
    expect(screen.getByTestId("fleet-coordinator")).toHaveTextContent(
      "Blocked: 1",
    );
    expect(screen.getByTestId("worker-queued-q-dep")).not.toHaveTextContent(
      "Waiting for GPU capacity",
    );
    expect(screen.getByTestId("worker-queued-q-dep")).toHaveTextContent(
      "auto-start state not reported by backend",
    );
    expect(screen.getByTestId("worker-blocked-b1")).toHaveTextContent(
      "typed result failed evidence check",
    );
    expect(screen.getByTestId("worker-blocked-b1")).toHaveTextContent(
      "completed result also reports blockers",
    );
    expect(screen.getByTestId("worker-ctx-q-dep")).toHaveTextContent(
      "source unknown",
    );
    expect(screen.getByTestId("worker-ctx-q-dep")).toHaveTextContent(
      "provider llamarack",
    );
    expect(screen.getByTestId("worker-ctx-q-dep")).toHaveTextContent(
      "active 0 slots",
    );
    expect(screen.getByTestId("worker-ctx-b1")).toHaveTextContent(
      "source not reported by backend",
    );
  });
});
