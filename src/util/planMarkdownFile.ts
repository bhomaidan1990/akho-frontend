import { PlanDocument } from "@akho/contracts";
import {
  parsePlanMarkdown,
  planMarkdownPath,
  renderPlanMarkdown,
} from "@akho/contracts/plan/planMarkdown";
import { IIdeMessenger } from "../context/IdeMessenger";

/**
 * PLAN.md on disk is the state that crosses sessions. Plan writes it, the
 * user may edit it, Act parses it back before each task session and
 * rewrites the checkboxes after. Session JSON is only a cache of it.
 */

export function resolvePlanMarkdownPath(
  plan: PlanDocument,
  workspaceDirectory: string,
): string | undefined {
  if (plan.markdownPath) return plan.markdownPath;
  if (!workspaceDirectory) return undefined;
  return planMarkdownPath(workspaceDirectory, plan.id);
}

export function isManagedPlanMarkdownPath(
  path: string | undefined,
  planId?: string,
): boolean {
  if (!path) return false;
  const match = path.match(/(?:^|\/)\.continue\/plans\/([^/]+)\/PLAN\.md$/);
  return !!match && (!planId || match[1] === planId);
}

const ensuredPlansGitignores = new Set<string>();

async function ensureManagedPlansGitignore(
  ideMessenger: IIdeMessenger,
  planPath: string,
): Promise<void> {
  if (!isManagedPlanMarkdownPath(planPath)) return;
  const gitignorePath = planPath.replace(/\/[^/]+\/PLAN\.md$/, "/.gitignore");
  if (ensuredPlansGitignores.has(gitignorePath)) return;
  try {
    const exists = await ideMessenger.request("fileExists", {
      filepath: gitignorePath,
    });
    if (exists.status === "success" && !exists.content) {
      const written = await ideMessenger.request("writeManagedPlanFile", {
        path: gitignorePath,
        contents: "*\n",
      });
      if (written.status === "error") throw new Error(written.error);
    }
    ensuredPlansGitignores.add(gitignorePath);
  } catch (error) {
    console.warn("Could not ensure managed plans .gitignore", error);
  }
}

export async function openPlanMarkdown(
  ideMessenger: IIdeMessenger,
  path: string,
): Promise<void> {
  try {
    const exists = await ideMessenger.request("fileExists", {
      filepath: path,
    });
    if (exists.status === "error") throw new Error(exists.error);
    if (!exists.content) {
      throw new Error(`PLAN.md does not exist at ${path}.`);
    }
    const opened = await ideMessenger.request("openFile", { path });
    if (opened.status === "error") throw new Error(opened.error);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("does not exist")) throw error;
    throw new Error(`Could not open PLAN.md at ${path}: ${message}`);
  }
}

export async function deletePlanMarkdown(
  ideMessenger: IIdeMessenger,
  plan: PlanDocument,
  workspaceDirectory: string,
): Promise<string> {
  const path = resolvePlanMarkdownPath(plan, workspaceDirectory);
  if (!path || !isManagedPlanMarkdownPath(path, plan.id)) {
    throw new Error(
      "Only a managed .continue/plans/<plan-id>/PLAN.md file can be deleted here.",
    );
  }
  const result = await ideMessenger.request("deleteManagedPlanFile", { path });
  if (result.status === "error") {
    throw new Error(`Could not delete PLAN.md at ${path}: ${result.error}`);
  }
  return path;
}

export async function writePlanMarkdown(
  ideMessenger: IIdeMessenger,
  plan: PlanDocument,
  workspaceDirectory: string,
): Promise<string | undefined> {
  const path = resolvePlanMarkdownPath(plan, workspaceDirectory);
  if (!path) return undefined;
  if (
    isManagedPlanMarkdownPath(path) &&
    !isManagedPlanMarkdownPath(path, plan.id)
  ) {
    throw new Error(
      `Refusing to write managed PLAN.md for another plan at ${path}.`,
    );
  }
  await ensureManagedPlansGitignore(ideMessenger, path);
  const contents = renderPlanMarkdown(plan);
  const result = isManagedPlanMarkdownPath(path, plan.id)
    ? await ideMessenger.request("writeManagedPlanFile", { path, contents })
    : await ideMessenger.request("writeFile", { path, contents });
  if (result.status === "error") {
    throw new Error(`Could not write PLAN.md at ${path}: ${result.error}`);
  }
  return path;
}

/**
 * Read and parse PLAN.md if it exists. User edits in the file win over the
 * session copy. Returns undefined when there is no file yet; throws when
 * the file exists but is malformed, so Act never starts from a broken plan.
 */
export async function readPlanMarkdown(
  ideMessenger: IIdeMessenger,
  plan: PlanDocument,
  workspaceDirectory: string,
): Promise<PlanDocument | undefined> {
  const path = resolvePlanMarkdownPath(plan, workspaceDirectory);
  if (!path) return undefined;
  const exists = await ideMessenger.request("fileExists", { filepath: path });
  if (exists.status === "error") {
    throw new Error(`Could not check PLAN.md at ${path}: ${exists.error}`);
  }
  if (!exists.content) return undefined;
  const read = await ideMessenger.request("readFile", { filepath: path });
  if (read.status === "error") {
    throw new Error(`Could not read PLAN.md at ${path}: ${read.error}`);
  }
  return { ...parsePlanMarkdown(read.content, plan), markdownPath: path };
}
