import { describe, expect, it } from "vitest";
import type { PlanDocument } from "../index";
import { parsePlanMarkdown, renderPlanMarkdown } from "./planMarkdown";

const exactTerminalPlan: PlanDocument = {
  id: "30913c1c",
  title: "Coordinator fleet plan",
  objective: "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
  summary: "Collective decomposition: independent workers gather evidence in parallel, then the coordinator synthesizes and verifies.",
  originalRequest: "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
  status: "in_progress",
  createdAt: 1,
  updatedAt: 1,
  risks: [],
  testStrategy: [],
  tasks: [
    { id: "task-1", title: "Review frontend with file evidence", description: "Review frontend. Do not edit files.", files: [], status: "completed", execution: "research", attempts: 1, dispatchId: "run-30913c1c", result: "Verified frontend evidence." },
    { id: "task-2", title: "Review backend with file evidence", description: "Review backend. Do not edit files.", files: [], status: "completed", execution: "research", attempts: 1, dispatchId: "run-30913c1c", result: "Verified backend evidence." },
    { id: "task-3", title: "Review docs with file evidence", description: "Review docs. Do not edit files.", files: [], status: "blocked", execution: "research", attempts: 1, dispatchId: "run-30913c1c", result: "No evidence located" },
    { id: "task-4", title: "Cross-review, challenge, and synthesize findings", description: "Synthesize verified findings and disclose blockers. Do not edit files.", files: [], status: "completed", execution: "agent", dependencies: ["task-1", "task-2", "task-3"], result: "Synthesized verified frontend and backend evidence; docs blocked: No evidence located." },
  ],
};

describe("terminal plan markdown persistence", () => {
  it("renders partial in header and Status line for exact terminal shape with a blocked task", () => {
    const markdown = renderPlanMarkdown(exactTerminalPlan);
    expect(markdown).toContain('"status":"partial"');
    expect(markdown).toContain("\nStatus: partial\n");
    expect(markdown).not.toContain('"status":"in_progress"');
    expect(markdown).not.toContain("\nStatus: in_progress\n");
  });

  it("parses a stale in_progress header with exact terminal tasks as partial", () => {
    const stale = renderPlanMarkdown(exactTerminalPlan)
      .replace('"status":"partial"', '"status":"in_progress"')
      .replace("\nStatus: partial\n", "\nStatus: in_progress\n");
    const parsed = parsePlanMarkdown(stale, exactTerminalPlan);
    expect(parsed.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "blocked",
      "completed",
    ]);
    expect(parsed.status).toBe("partial");
  });

  it("renders and parses all completed tasks as completed", () => {
    const completed: PlanDocument = {
      ...exactTerminalPlan,
      tasks: exactTerminalPlan.tasks.map((task) => ({
        ...task,
        status: "completed" as const,
      })),
    };
    const markdown = renderPlanMarkdown(completed);
    expect(markdown).toContain('"status":"completed"');
    expect(markdown).toContain("\nStatus: completed\n");
    expect(parsePlanMarkdown(markdown, completed).status).toBe("completed");
  });

  it("keeps an all completed plan in progress while its validation session has not decided", () => {
    const validating: PlanDocument = {
      ...exactTerminalPlan,
      validationSessionId: "validation-session",
      tasks: exactTerminalPlan.tasks.map((task) => ({
        ...task,
        status: "completed" as const,
      })),
    };
    const markdown = renderPlanMarkdown(validating);
    expect(markdown).toContain('"status":"in_progress"');
    expect(parsePlanMarkdown(markdown, validating).status).toBe("in_progress");
  });
});
