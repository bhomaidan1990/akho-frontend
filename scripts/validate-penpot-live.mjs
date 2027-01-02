import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function penpotTargets(registry) {
  return (registry.approvedTargets ?? []).map((target) => target.penpot);
}

export function validatePenpotFile(registry, file) {
  const errors = [];
  const targets = penpotTargets(registry);
  if (!targets.length) errors.push("registry has no approved Penpot targets");
  const fileIds = new Set(targets.map((t) => t.fileId));
  if (fileIds.size !== 1) errors.push("approved targets span multiple Penpot files");
  const [fileId] = fileIds;
  if (file?.id !== fileId) errors.push(`file id ${file?.id ?? "missing"} != registry ${fileId}`);
  const revision = file?.revn ?? file?.revision ?? file?.data?.revn;
  for (const target of targets) {
    if (!Number.isInteger(target.fileRevision) || target.fileRevision <= 0) {
      errors.push(`${target.boardName}: registry fileRevision ${target.fileRevision ?? "missing"} is invalid`);
    }
  }
  if (!Number.isInteger(revision) || revision <= 0) {
    errors.push(`file revision ${revision ?? "missing"} is missing or invalid`);
  } else {
    const expectedRevision = Math.max(
      ...targets.map((t) => (Number.isInteger(t.fileRevision) ? t.fileRevision : 0)),
    );
    if (revision < expectedRevision) {
      errors.push(`file revision ${revision} is behind registry ${expectedRevision}`);
    }
  }
  const pages = file?.data?.pagesIndex ?? file?.pagesIndex ?? {};
  for (const target of targets) {
    const page = pages[target.pageId];
    if (!page) {
      errors.push(`${target.boardName}: page ${target.pageId} missing`);
      continue;
    }
    if (target.pageName && page.name !== target.pageName) {
      errors.push(`${target.boardName}: page name ${page.name} != ${target.pageName}`);
    }
    const board = page.objects?.[target.boardId];
    if (!board) {
      errors.push(`${target.boardName}: board ${target.boardId} missing`);
      continue;
    }
    if (board.name !== target.boardName) {
      errors.push(`${target.boardName}: board name ${board.name} != registry`);
    }
  }
  return errors;
}

export async function fetchPenpotFile({ apiUrl, token, fileId, fetchImpl = fetch }) {
  const base = apiUrl.replace(/\/$/, "");
  const res = await fetchImpl(`${base}/api/rpc/command/get-file`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Token ${token}` } : {}),
    },
    body: JSON.stringify({ id: fileId }),
  });
  if (!res.ok) throw new Error(`Penpot get-file failed with HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const registry = JSON.parse(readFileSync(join(root, "design/registry.json"), "utf8"));
  const fixtureAt = process.argv.indexOf("--fixture");
  let file;
  if (fixtureAt >= 0) {
    file = JSON.parse(readFileSync(process.argv[fixtureAt + 1], "utf8"));
  } else {
    const apiUrl = process.env.PENPOT_API_URL;
    if (!apiUrl) {
      console.error("design-validate-live: FAIL PENPOT_API_URL is required, token via PENPOT_ACCESS_TOKEN");
      process.exit(1);
    }
    const [target] = penpotTargets(registry);
    file = await fetchPenpotFile({
      apiUrl,
      token: process.env.PENPOT_ACCESS_TOKEN,
      fileId: target.fileId,
    });
  }
  const errors = validatePenpotFile(registry, file);
  if (errors.length) {
    for (const error of errors) console.error(`design-validate-live: FAIL ${error}`);
    process.exit(1);
  }
  console.log(`design-validate-live: PASS ${penpotTargets(registry).length} approved boards present in live Penpot file`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
