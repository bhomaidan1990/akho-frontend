import { PlanDocument } from "@akho/contracts";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import {
  deletePlanMarkdown,
  isManagedPlanMarkdownPath,
  openPlanMarkdown,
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
    const genericWrites: string[] = [];
    messenger.responseHandlers["writeFile"] = async ({ path }) => {
      genericWrites.push(path);
    };
    messenger.responseHandlers["writeManagedPlanFile"] = async ({
      path,
      contents,
    }) => {
      files.set(path, contents);
    };
    const workspace = "/workspace-gitignore-test";
    await writePlanMarkdown(messenger, plan, workspace);
    expect(files.get(`${workspace}/.continue/plans/.gitignore`)).toBe("*\n");
    expect(files.has(`${workspace}/.continue/plans/plan-1/PLAN.md`)).toBe(true);
    files.set(`${workspace}/.continue/plans/.gitignore`, "!plan-1/\n");
    await writePlanMarkdown(messenger, plan, workspace);
    expect(files.get(`${workspace}/.continue/plans/.gitignore`)).toBe(
      "!plan-1/\n",
    );
    expect(genericWrites).toEqual([]);
  });

  it("never falls back to generic writeFile when the managed write is denied", async () => {
    const messenger = new MockIdeMessenger();
    const genericWrites: string[] = [];
    messenger.responseHandlers["fileExists"] = async () => true;
    messenger.responseHandlers["writeFile"] = async ({ path }) => {
      genericWrites.push(path);
    };
    messenger.responseHandlers["writeManagedPlanFile"] = async () => {
      throw new Error("managed plan write denied");
    };
    await expect(
      writePlanMarkdown(messenger, plan, "/workspace"),
    ).rejects.toThrow("managed plan write denied");
    expect(genericWrites).toEqual([]);
    await expect(
      writePlanMarkdown(
        messenger,
        { ...plan, markdownPath: "/workspace/.continue/plans/other/PLAN.md" },
        "/workspace",
      ),
    ).rejects.toThrow("managed");
    expect(genericWrites).toEqual([]);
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

  it("opens PLAN.md through an acknowledged openFile request and errors truthfully", async () => {
    const messenger = new MockIdeMessenger();
    const opened: string[] = [];
    messenger.responseHandlers["fileExists"] = async () => true;
    messenger.responseHandlers["openFile"] = async ({ path }) => {
      opened.push(path);
    };
    await openPlanMarkdown(
      messenger,
      "/workspace/.continue/plans/plan-1/PLAN.md",
    );
    expect(opened).toEqual(["/workspace/.continue/plans/plan-1/PLAN.md"]);
    messenger.responseHandlers["fileExists"] = async () => false;
    await expect(
      openPlanMarkdown(messenger, "/workspace/.continue/plans/plan-1/PLAN.md"),
    ).rejects.toThrow(/does not exist/);
    expect(opened).toHaveLength(1);
    messenger.responseHandlers["fileExists"] = async () => true;
    messenger.responseHandlers["openFile"] = async () => {
      throw new Error("editor refused");
    };
    await expect(
      openPlanMarkdown(messenger, "/workspace/.continue/plans/plan-1/PLAN.md"),
    ).rejects.toThrow(/editor refused/);
  });

  it("deletes only the managed PLAN.md for the same plan id", async () => {
    const messenger = new MockIdeMessenger();
    const removed: string[] = [];
    const genericRemovals: string[] = [];
    messenger.responseHandlers["removeFile"] = async ({ path }) => {
      genericRemovals.push(path);
    };
    messenger.responseHandlers["deleteManagedPlanFile"] = async ({ path }) => {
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
    expect(genericRemovals).toEqual([]);
    expect(isManagedPlanMarkdownPath("/w/.continue/plans/p/PLAN.md", "p")).toBe(
      true,
    );
    expect(isManagedPlanMarkdownPath("/w/.continue/plans/p/PLAN.md", "q")).toBe(
      false,
    );
  });
});
