import { PlanDocument } from "@akho/contracts";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import {
  deletePlanMarkdown,
  isManagedPlanMarkdownPath,
  writePlanMarkdown,
} from "./planMarkdownFile";

const plan: PlanDocument = {
  id: "plan-1",
  title: "Rename port",
  objective: "Rename it",
  summary: "Edit the file",
  tasks: [],
  risks: [],
  testStrategy: [],
  status: "draft",
  createdAt: 1,
  updatedAt: 1,
};

describe("managed PLAN.md lifecycle", () => {
  it("writes a managed plans gitignore once and never overwrites an existing one", async () => {
    const messenger = new MockIdeMessenger();
    const files = new Map<string, string>();
    messenger.responseHandlers["fileExists"] = async ({ filepath }) =>
      files.has(filepath);
    messenger.responseHandlers["writeFile"] = async ({ path, contents }) => {
      files.set(path, contents);
    };
    const workspace = "/workspace-gitignore-test";
    await writePlanMarkdown(messenger, plan, workspace);
    expect(files.get(`${workspace}/.continue/plans/.gitignore`)).toContain("*");
    expect(files.has(`${workspace}/.continue/plans/plan-1/PLAN.md`)).toBe(true);
    files.set(`${workspace}/.continue/plans/.gitignore`, "!plan-1/\n");
    await writePlanMarkdown(messenger, plan, workspace);
    expect(files.get(`${workspace}/.continue/plans/.gitignore`)).toBe("!plan-1/\n");
  });

  it("does not create a gitignore for a non-managed plan path", async () => {
    const messenger = new MockIdeMessenger();
    const files = new Map<string, string>();
    messenger.responseHandlers["fileExists"] = async ({ filepath }) =>
      files.has(filepath);
    messenger.responseHandlers["writeFile"] = async ({ path, contents }) => {
      files.set(path, contents);
    };
    await writePlanMarkdown(
      messenger,
      { ...plan, markdownPath: "/workspace/docs/PLAN.md" },
      "/workspace",
    );
    expect([...files.keys()]).toEqual(["/workspace/docs/PLAN.md"]);
  });

  it("deletes only the managed PLAN.md for the same plan id", async () => {
    const messenger = new MockIdeMessenger();
    const removed: string[] = [];
    messenger.responseHandlers["removeFile"] = async ({ path }) => {
      removed.push(path);
    };
    await expect(
      deletePlanMarkdown(messenger, plan, "/workspace"),
    ).resolves.toBe("/workspace/.continue/plans/plan-1/PLAN.md");
    expect(removed).toEqual(["/workspace/.continue/plans/plan-1/PLAN.md"]);
    await expect(
      deletePlanMarkdown(
        messenger,
        { ...plan, markdownPath: "/workspace/.continue/plans/other/PLAN.md" },
        "/workspace",
      ),
    ).rejects.toThrow("managed");
    await expect(
      deletePlanMarkdown(
        messenger,
        { ...plan, markdownPath: "/workspace/src/PLAN.md" },
        "/workspace",
      ),
    ).rejects.toThrow("managed");
    expect(removed).toHaveLength(1);
    expect(isManagedPlanMarkdownPath("/w/.continue/plans/p/PLAN.md", "p")).toBe(true);
    expect(isManagedPlanMarkdownPath("/w/.continue/plans/p/PLAN.md", "q")).toBe(false);
  });
});
