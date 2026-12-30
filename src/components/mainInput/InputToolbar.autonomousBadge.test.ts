import { describe, expect, it } from "vitest";
import { isAutonomousActive } from "./InputToolbar";

describe("isAutonomousActive", () => {
  it("is true only for autonomous mode opted in for this session", () => {
    expect(
      isAutonomousActive({
        permissionMode: "autonomous",
        autonomousOptInSessionId: "s1",
        sessionId: "s1",
      }),
    ).toBe(true);
    expect(
      isAutonomousActive({
        permissionMode: "autonomous",
        autonomousOptInSessionId: "other",
        sessionId: "s1",
      }),
    ).toBe(false);
    expect(
      isAutonomousActive({
        permissionMode: "autonomous",
        autonomousOptInSessionId: null,
        sessionId: "s1",
      }),
    ).toBe(false);
    expect(
      isAutonomousActive({
        permissionMode: "smart",
        autonomousOptInSessionId: "s1",
        sessionId: "s1",
      }),
    ).toBe(false);
  });
});
