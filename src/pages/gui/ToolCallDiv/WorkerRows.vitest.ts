import { describe, expect, it } from "vitest";
import {
  workerStatusSchema,
  canTransitionWorker,
  parseWorkerResult,
  parseWorkerRunSnapshot,
} from "@akho/contracts/subagents/workerResult";
import { dedupeWorkers, workerDisplayStatus } from "./WorkerRows";

describe("backend authoritative worker rows gap-H", () => {
  it("parses verifying and unknown, display equals backend status", () => {
    expect(workerStatusSchema.parse("verifying")).toBe("verifying");
    expect(workerStatusSchema.parse("unknown")).toBe("unknown");
    expect(canTransitionWorker("running", "verifying")).toBe(true);
    expect(canTransitionWorker("unknown", "running")).toBe(true);
    const worker = {
      workerId: "a",
      runId: "r1",
      status: "unknown",
      title: "a",
    } as never;
    expect(workerDisplayStatus(worker)).toBe("unknown");
  });
  it("dedupe keeps latest backend snapshot entry", () => {
    const first = {
      workerId: "a",
      runId: "r1",
      status: "running",
      title: "a",
    } as never;
    const latest = {
      workerId: "a",
      runId: "r1",
      status: "verifying",
      title: "a",
    } as never;
    expect(dedupeWorkers([first, latest])).toEqual([latest]);
  });
});

describe("attempt dedup latest backend attempt wins", () => {
  const row = (patch: Record<string, unknown>) =>
    ({ workerId: "a", runId: "r1", title: "a", ...patch }) as never;
  it("collapses duplicate attempts to the highest attempt regardless of order", () => {
    const stale = row({ status: "completed", attempt: 1 });
    const latest = row({ status: "verifying", attempt: 2 });
    expect(dedupeWorkers([latest, stale])).toEqual([latest]);
    expect(dedupeWorkers([stale, latest])).toEqual([latest]);
  });
  it("stale completed cannot override newer verifying unknown or blocked", () => {
    for (const status of ["verifying", "unknown", "blocked"]) {
      const newer = row({ status, attempt: 2 });
      const stale = row({ status: "completed", attempt: 1 });
      expect(dedupeWorkers([newer, stale])).toEqual([newer]);
      expect(workerDisplayStatus(dedupeWorkers([newer, stale])[0])).toBe(
        status,
      );
    }
  });
  it("same attempt completed progresses verifying and unknown but never overrides blocked", () => {
    for (const status of ["verifying", "unknown"]) {
      const current = row({ status, attempt: 1 });
      const completed = row({
        status: "completed",
        attempt: 1,
        result: {
          summary: "done",
          findings: [],
          filesRead: ["src/a.ts"],
          blockers: [],
        },
      });
      expect(dedupeWorkers([current, completed])).toEqual([completed]);
    }
    const blocked = row({ status: "blocked", attempt: 1 });
    const stale = row({ status: "completed", attempt: 1 });
    expect(dedupeWorkers([blocked, stale])).toEqual([blocked]);
  });
  it("verification FAIL displays Blocked never Completed", () => {
    const worker = row({
      status: "completed",
      verificationOutcome: "FAIL",
      result: { summary: "done", findings: [], blockers: [] },
    });
    expect(workerDisplayStatus(worker)).toBe("blocked");
  });
  it("unknown and verifying never display Completed", () => {
    expect(workerDisplayStatus(row({ status: "unknown" }))).toBe("unknown");
    expect(workerDisplayStatus(row({ status: "verifying" }))).toBe("verifying");
  });
  it("verifying wins over a later unknown snapshot for the same attempt", () => {
    const verifying = row({ status: "verifying", attempt: 1 });
    const unknown = row({ status: "unknown", attempt: 1 });
    expect(dedupeWorkers([verifying, unknown])).toEqual([verifying]);
    expect(dedupeWorkers([unknown, verifying])).toEqual([verifying]);
  });
});

describe("typed worker result and monotonic reconciliation", () => {
  const row = (patch: Record<string, unknown>) =>
    ({ workerId: "a", runId: "r1", title: "a", attempt: 1, ...patch }) as never;
  const result = (status: string, blockers: string[] = []) => ({
    schemaVersion: 1,
    status,
    summary: "summary",
    findings: [],
    filesRead: ["src/a.ts"],
    blockers,
  });

  it("typed blocked failed and partial results override outer completed", () => {
    for (const status of ["blocked", "failed", "partial"]) {
      expect(
        workerDisplayStatus(
          row({ status: "completed", result: result(status, ["why"]) }),
        ),
      ).toBe(status);
    }
    expect(
      workerDisplayStatus(
        row({
          status: "completed",
          result: result("completed", ["still blocked"]),
        }),
      ),
    ).toBe("blocked");
    expect(
      workerDisplayStatus(
        row({ status: "completed", result: result("completed") }),
      ),
    ).toBe("completed");
  });

  it("preserves partial declaration and blockers when parsing typed results", () => {
    const parsed = parseWorkerResult({
      status: "partial",
      summary: "part",
      findings: [],
      filesRead: [],
      blockers: ["missing"],
    });
    expect(parsed.ok && parsed.result.status).toBe("partial");
    expect(parsed.ok && parsed.result.blockers).toEqual(["missing"]);
    const snapshot = parseWorkerRunSnapshot(
      JSON.stringify({
        runId: "r1",
        createdAt: 1,
        workers: [
          {
            workerId: "a",
            title: "a",
            status: "completed",
            modelTitle: "m",
            modelLocation: "Local",
            elapsedMs: 1,
            tokensUsed: 1,
            contextTokens: 1,
            toolsAllowed: [],
            toolsCalled: [],
            validationFailures: 0,
            result: result("partial", ["missing"]),
          },
        ],
      }),
    );
    expect(snapshot && workerDisplayStatus(snapshot.workers[0])).toBe(
      "partial",
    );
    expect(snapshot?.workers[0].result?.blockers).toEqual(["missing"]);
  });

  it("same attempt status never regresses and stale completed cannot erase blockers", () => {
    const cases: Array<[string, string, string]> = [
      ["completed", "running", "completed"],
      ["failed", "completed", "failed"],
      ["partial", "completed", "partial"],
      ["verifying", "running", "verifying"],
      ["unknown", "running", "running"],
      ["running", "completed", "completed"],
      ["completed", "blocked", "blocked"],
      ["queued", "running", "running"],
      ["running", "verifying", "verifying"],
      ["cancelling", "completed", "cancelling"],
    ];
    for (const [first, second, expected] of cases) {
      const a = row({
        status: first,
        result: result(first === "completed" ? "completed" : first),
      });
      const b = row({
        status: second,
        result: result(second === "completed" ? "completed" : second),
      });
      expect(workerDisplayStatus(dedupeWorkers([a, b])[0])).toBe(expected);
    }
    const blocked = row({
      status: "blocked",
      result: result("blocked", ["keep me"]),
    });
    const stale = row({ status: "completed", result: result("completed") });
    expect(dedupeWorkers([blocked, stale])[0]).toEqual(blocked);
    expect(workerDisplayStatus(dedupeWorkers([stale, blocked])[0])).toBe(
      "blocked",
    );
  });
});

describe("PR36 WorkerRows review fixes", () => {
  const row = (patch: Record<string, unknown>) =>
    ({ workerId: "a", runId: "r1", title: "a", attempt: 1, ...patch }) as never;
  const result = (status: string, blockers: string[] = []) => ({
    schemaVersion: 1,
    status,
    summary: "summary",
    findings: [],
    filesRead: ["src/a.ts"],
    blockers,
  });

  it("verifying and unknown progress to backend completed and running", () => {
    expect(canTransitionWorker("unknown", "running")).toBe(true);
    for (const status of ["verifying", "unknown"]) {
      const current = row({ status });
      const completed = row({
        status: "completed",
        result: result("completed"),
      });
      expect(workerDisplayStatus(dedupeWorkers([current, completed])[0])).toBe(
        "completed",
      );
    }
    const unknown = row({ status: "unknown" });
    const running = row({ status: "running" });
    expect(workerDisplayStatus(dedupeWorkers([unknown, running])[0])).toBe(
      "running",
    );
  });

  it("attempt identity prevents blocker leak and missing runId does not collapse distinct runs", () => {
    const first = row({
      status: "blocked",
      attemptId: "attempt-1",
      result: result("blocked", ["first blocker"]),
    });
    const second = row({
      status: "completed",
      attemptId: "attempt-2",
      result: result("completed"),
    });
    const deduped = dedupeWorkers([first, second]);
    expect(deduped).toHaveLength(1);
    expect(workerDisplayStatus(deduped[0])).toBe("completed");
    expect(
      (deduped[0] as { result?: { blockers?: string[] } }).result?.blockers,
    ).toEqual([]);
    const noRunA = row({
      runId: undefined,
      status: "running",
      startedAt: 100,
      objective: "A",
    });
    const noRunB = row({
      runId: undefined,
      status: "running",
      startedAt: 200,
      objective: "B",
    });
    expect(dedupeWorkers([noRunA, noRunB])).toHaveLength(2);
  });

  it("higher attempt keeps prior blockers as context", () => {
    const prior = row({
      status: "blocked",
      attempt: 1,
      result: result("blocked", ["keep context"]),
    });
    const repair = row({ status: "verifying", attempt: 2 });
    const deduped = dedupeWorkers([prior, repair]);
    expect(deduped).toHaveLength(1);
    expect(
      (deduped[0] as { result?: { blockers?: string[] } }).result?.blockers,
    ).toEqual(["keep context"]);
  });

  it("evidence-less completed reconciles and displays blocked consistently", () => {
    const empty = row({
      status: "completed",
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: "",
        findings: [],
        filesRead: [],
        blockers: [],
      },
    });
    const running = row({ status: "running" });
    expect(workerDisplayStatus(dedupeWorkers([running, empty])[0])).toBe(
      "blocked",
    );
    expect(workerDisplayStatus(dedupeWorkers([empty, running])[0])).toBe(
      "blocked",
    );
  });
});

describe("empty evidence completed", () => {
  it("summary only with empty tools files evidence displays blocked", () => {
    const worker = {
      workerId: "a",
      runId: "r1",
      title: "a",
      status: "completed",
      toolsCalled: [],
      toolsAllowed: [],
      result: { summary: "done", findings: [], filesRead: [], blockers: [] },
    } as never;
    expect(workerDisplayStatus(worker)).toBe("blocked");
  });
});
