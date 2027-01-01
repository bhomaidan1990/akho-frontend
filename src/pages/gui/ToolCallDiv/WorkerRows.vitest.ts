import { describe, expect, it } from "vitest";
import { workerStatusSchema, canTransitionWorker } from "@akho/contracts/subagents/workerResult";
import { dedupeWorkers, workerDisplayStatus } from "./WorkerRows";

describe("backend authoritative worker rows gap-H", () => {
  it("parses verifying and unknown, display equals backend status", () => {
    expect(workerStatusSchema.parse("verifying")).toBe("verifying");
    expect(workerStatusSchema.parse("unknown")).toBe("unknown");
    expect(canTransitionWorker("running", "verifying")).toBe(true);
    expect(canTransitionWorker("unknown", "running")).toBe(false);
    const worker = { workerId: "a", runId: "r1", status: "unknown", title: "a" } as never;
    expect(workerDisplayStatus(worker)).toBe("unknown");
  });
  it("dedupe keeps latest backend snapshot entry", () => {
    const first = { workerId: "a", runId: "r1", status: "running", title: "a" } as never;
    const latest = { workerId: "a", runId: "r1", status: "verifying", title: "a" } as never;
    expect(dedupeWorkers([first, latest])).toEqual([latest]);
  });
});
