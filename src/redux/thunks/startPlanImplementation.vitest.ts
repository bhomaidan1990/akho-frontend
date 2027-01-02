import { describe, expect, it } from "vitest";
import {
  backendPlanRecordStatus,
  mapBackendPlanExecutionRecords,
} from "./startPlanImplementation";

describe("backend plan execution consumption gap-H", () => {
  it("backend record status wins, unknown never completed", () => {
    const snapshot = { found: true, records: [{ id: "a", status: "unknown" }, { id: "b", status: "verifying" }] };
    expect(backendPlanRecordStatus(snapshot, "a")).toBe("unknown");
    expect(backendPlanRecordStatus(snapshot, "b")).toBe("verifying");
    expect(backendPlanRecordStatus(snapshot, "missing")).toBeUndefined();
    expect(backendPlanRecordStatus({ found: false, records: snapshot.records }, "a")).toBeUndefined();
    expect(backendPlanRecordStatus(undefined, "a")).toBeUndefined();
  });
});


describe("backend-owned research plan recovery", () => {
  const task = { id: "research-a" } as never;
  const completedResult = {
    status: "completed",
    summary: "Verified findings",
    findings: [],
    filesRead: ["src/a.ts"],
    blockers: [],
  };
  it("uses only a settled backend record with a completed typed result", () => {
    const recovered = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [{ id: "research-a", status: "completed", result: completedResult as never }],
    });
    expect(recovered?.get("research-a")?.status).toBe("completed");
    expect(recovered?.get("research-a")?.researchResult).toEqual(completedResult);
  });
  it("keeps missing, ambiguous, blocked, and untyped records blocked", () => {
    const missing = mapBackendPlanExecutionRecords([task], {
      found: true, settled: true, records: [],
    });
    expect(missing?.get("research-a")?.status).toBe("blocked");
    const ambiguous = mapBackendPlanExecutionRecords([task], {
      found: true, settled: true,
      records: [
        { id: "research-a", status: "completed", result: completedResult as never },
        { id: "research-a", status: "completed", result: completedResult as never },
      ],
    });
    expect(ambiguous?.get("research-a")?.status).toBe("blocked");
    const blocked = mapBackendPlanExecutionRecords([task], {
      found: true, settled: true,
      records: [{ id: "research-a", status: "blocked", result: { ...completedResult, status: "blocked", blockers: ["missing evidence"] } as never }],
    });
    expect(blocked?.get("research-a")?.status).toBe("blocked");
    const untyped = mapBackendPlanExecutionRecords([task], {
      found: true, settled: true,
      records: [{ id: "research-a", status: "completed" }],
    });
    expect(untyped?.get("research-a")?.status).toBe("blocked");
  });
  it("does not treat an unsettled or absent backend run as recoverable completion", () => {
    expect(mapBackendPlanExecutionRecords([task], {
      found: true, settled: false, records: [],
    })).toBeUndefined();
    expect(mapBackendPlanExecutionRecords([task], { found: false })).toBeUndefined();
  });
});