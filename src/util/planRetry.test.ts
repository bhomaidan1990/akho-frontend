import { describe, expect, it } from "vitest";
import { planCorrection, planHaltedAfterTools } from "./planRetry";

const base = {
  mode: "plan",
  question:
    "review code in this repo for bugs, plan first and use code review mcp and find skills mcp",
  assistantText: "I will use the enabled skill plus the graph.",
  toolNamesSinceInput: ["search_skills", "read_skill"],
  corrections: 0,
};

describe("planCorrection", () => {
  it("corrects Plan prose without create_plan", () => {
    expect(planCorrection(base)).toContain("Call create_plan now");
  });
  it("recovers after a tool error instead of ending Plan without create_plan", () => {
    const correction = planCorrection({
      ...base,
      assistantText:
        "Could not list files in tests. I recommend stopping, should I?",
      toolNamesSinceInput: ["ls", "grep_search", "read_file"],
      failedToolNames: ["ls"],
    });
    expect(correction).toContain("Call create_plan now");
    expect(correction).toContain("Do not retry the failed tool call unchanged");
    expect(correction).toContain("ls");
  });
  it("does not correct after create_plan, in Agent, or past the bound", () => {
    expect(
      planCorrection({ ...base, toolNamesSinceInput: ["create_plan"] }),
    ).toBeUndefined();
    expect(planCorrection({ ...base, mode: "agent" })).toBeUndefined();
    expect(planCorrection({ ...base, corrections: 2 })).toBeUndefined();
  });
  it("allows a read-only answer and one recommended question", () => {
    expect(
      planCorrection({ ...base, question: "what does this file do?" }),
    ).toBeUndefined();
    expect(
      planCorrection({
        ...base,
        assistantText: "I recommend option A. Should I use it?",
      }),
    ).toBeUndefined();
  });
});

describe("planHaltedAfterTools", () => {
  it("detects a halted tool turn and ignores a continued turn", () => {
    const halted = [
      { message: { role: "assistant" }, toolCallStates: [{ toolCallId: "a" }] },
      { message: { role: "tool" } },
    ];
    expect(planHaltedAfterTools(halted, ["a"])).toBe(true);
    expect(
      planHaltedAfterTools(
        [...halted, { message: { role: "assistant" }, toolCallStates: [] }],
        ["a"],
      ),
    ).toBe(false);
  });
});
