import { describe, expect, it } from "vitest";
import { backendPlanRecordStatus } from "./startPlanImplementation";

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
