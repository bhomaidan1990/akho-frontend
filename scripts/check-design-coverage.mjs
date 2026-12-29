import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg) => {
  console.error(`design-coverage: FAIL ${msg}`);
  process.exit(1);
};
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const frontend = load(join(root, "design/registry.json"));
const registries = [{ name: "frontend", registry: frontend }];
if (process.argv[2]) registries.push({ name: "editor", registry: load(process.argv[2]) });

const boards = new Map();
let mapped = 0;
for (const { name, registry } of registries) {
  for (const e of registry.entries) {
    const boardId = e.penpot?.boardId ?? e.boardId;
    if (!boardId) fail(`${name} ${e.designId} missing boardId`);
    if (!e.classification) fail(`${name} ${e.designId} missing classification`);
    if (!e.test && !e.skipReason) fail(`${name} ${e.designId} has neither test nor skipReason`);
    if (["skipped", "deferred", "dropped"].includes(e.status) && !e.skipReason)
      fail(`${name} ${e.designId} ${e.status} without skipReason`);
    const prev = boards.get(boardId);
    if (prev && !(prev.status === "deferred" && !e.status) && !(e.status === "deferred" && !prev.status))
      fail(`duplicate board ${boardId} mapped by ${prev.designId} and ${e.designId}`);
    if (!prev || prev.status === "deferred") boards.set(boardId, { designId: e.designId, status: e.status ?? "mapped" });
  }
  for (const t of registry.approvedTargets ?? []) {
    if (t.mappedEntry) continue;
    if (boards.has(t.boardId)) fail(`approved target ${t.boardName} duplicates a mapped board`);
    boards.set(t.boardId, { designId: t.boardName, status: "mapped" });
  }
}
for (const b of boards.values()) if (b.status === "mapped") mapped++;
const unregistered = frontend.coverageInventory?.unregisteredDispositions ?? [];
for (const u of unregistered) {
  if (!u.boardName || !u.status || !u.reason) fail(`unregistered disposition incomplete ${JSON.stringify(u)}`);
}
const total = frontend.coverageInventory?.totalRootChildren;
if (registries.length > 1 && total && boards.size + unregistered.length !== total)
  fail(`dispositioned ${boards.size + unregistered.length} != totalRootChildren ${total}`);
console.log(
  `design-coverage: PASS registries=${registries.map((r) => r.name).join("+")} uniqueBoards=${boards.size} mapped=${mapped} unregistered=${unregistered.length} total=${total ?? "unknown"}${registries.length === 1 ? " partial, pass editor registry path for combined check" : ""}`,
);
