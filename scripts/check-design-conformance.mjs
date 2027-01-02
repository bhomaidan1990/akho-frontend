import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg) => {
  console.error(`design-conformance: FAIL ${msg}`);
  process.exit(1);
};

function checkApproved(owner, item) {
  if (item.classification === "approved-target" && (!item.approvedAt || !item.approvedBy))
    fail(`${owner} approved-target without approvedAt and approvedBy`);
  if ("reference" in item || "referenceSha256" in item)
    fail(`${owner} committed PNG reference fields are obsolete, Penpot identifiers are the source`);
}

function checkCanonical(registry, ownerName, canonical, canonicalHash) {
  if (!canonical?.penpot || !Array.isArray(canonical.inventory))
    fail("missing canonical design registry inventory");
  if (canonicalHash) {
    const got = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    if (got !== canonicalHash)
      fail(`canonical registry drift: hash ${got} != pinned ${canonicalHash}, regenerate from akho-frontend design:sync`);
  }
  const inv = canonical.inventory;
  if (inv.length !== canonical.penpot.boardCount)
    fail(`canonical denominator tampering: inventory ${inv.length} != boardCount ${canonical.penpot.boardCount}`);
  const byBoard = new Map();
  for (const item of inv) {
    if (byBoard.has(item.boardId)) fail(`duplicate canonical boardId ${item.boardId}`);
    byBoard.set(item.boardId, item);
    if (item.required !== true) fail(`canonical ${item.boardName} disposition must be required`);
  }
  const mine = inv.filter((i) => i.owner === ownerName);
  for (const item of mine) {
    const entry = registry.entries.find((e) => e.designId === item.designId);
    if (!entry)
      fail(`required design target ${item.designId} (${item.boardName}) missing from ${ownerName} registry`);
    if (entry.penpot.boardId !== item.boardId || entry.status !== item.status ||
        entry.classification !== item.classification || entry.required !== item.entryRequired)
      fail(`canonical drift for ${item.designId}: entry does not match canonical inventory`);
  }
  for (const e of registry.entries) {
    const item = byBoard.get(e.penpot.boardId);
    if (!item) fail(`${e.designId} board ${e.penpot.boardId} not in canonical inventory`);
    if (item.owner !== ownerName && e.status !== "deferred")
      fail(`${e.designId} owned by ${item.owner} in canonical inventory, not ${ownerName}`);
    if (e.penpot.fileRevision !== canonical.penpot.fileRevision)
      fail(`${e.designId} stale Penpot revision ${e.penpot.fileRevision} != canonical ${canonical.penpot.fileRevision}, re-export from Penpot and refresh, CI checks committed export-time revision only and does not continuously monitor live Penpot`);
    if (e.penpot.fileId !== canonical.penpot.fileId)
      fail(`${e.designId} Penpot fileId does not match canonical file`);
  }
  return inv;
}
function checkRequired(owner, item) {
  if (item.required === true && item.status !== "mapped")
    fail(`${owner} required design target must be mapped, status is ${item.status}`);
  if (item.required === false && !item.optionalReason)
    fail(`${owner} optional design target without optionalReason justification`);
}

const registryPath = process.argv[2] ?? join(root, "design/registry.json");
const registry = JSON.parse(readFileSync(registryPath, "utf8"));

const schema = JSON.parse(readFileSync(join(root, "design/schema.json"), "utf8"));
if (registry.schemaVersion !== schema.version) fail(`registry schemaVersion ${registry.schemaVersion} != schema ${schema.version}`);
function checkProvenance(owner, item) {
  const p = item.penpot;
  if (!p?.fileId || !p?.fileName || !p?.pageId || !p?.pageName || !p?.boardId || !p?.boardName)
    fail(`${owner} missing Penpot file/page/board provenance`);
  if (!p.fileRevision && !p.sourceFingerprint) fail(`${owner} missing Penpot revision or fingerprint`);
  if (!/^[0-9a-f]{64}$/.test(p.sourceFingerprint ?? "")) fail(`${owner} source fingerprint must be a sha256 hex digest`);
  if (!schema.themes.includes(item.theme)) fail(`${owner} bad theme ${item.theme}`);
  if (!schema.unitTypes.includes(item.unitType)) fail(`${owner} bad unitType ${item.unitType}`);
  if (!schema.runtimes.includes(item.runtime)) fail(`${owner} bad runtime ${item.runtime}`);
  if (typeof item.required !== "boolean") fail(`${owner} required must be boolean`);
  if (item.classification === "approved-target" && item.required !== true)
    fail(`${owner} approved-target must be required`);
}
if (!Array.isArray(registry.entries) || registry.entries.length === 0) fail("registry has no entries");
const seen = new Set();
for (const e of registry.entries) {
  if (seen.has(e.designId)) fail(`duplicate designId ${e.designId}`);
  seen.add(e.designId);
  if (!["approved-target", "as-built/reference", "behavior-spec", "proposed", "missing-surface"].includes(e.classification))
    fail(`${e.designId} bad classification ${e.classification}`);
  checkApproved(e.designId, e);
  checkProvenance(e.designId, e);
  checkRequired(e.designId, e);
  if (!Array.isArray(e.states) || e.states.length === 0) fail(`${e.designId} missing required states`);
  if (e.browserTest && !existsSync(join(root, e.browserTest)))
    fail(`${e.designId} missing browserTest ${e.browserTest}`);
  if (["skipped", "deferred", "dropped"].includes(e.status) && !e.skipReason) fail(e.designId + " " + e.status + " without skipReason");
  for (const t of e.transitions ?? []) {
    if (!t.trigger || !t.result || !["PASS", "SKIPPED", "NOT RUN"].includes(t.status))
      fail(e.designId + " bad transition " + JSON.stringify(t));
    if (t.status !== "PASS" && !t.reason) fail(e.designId + " transition " + t.trigger + " without reason");
  }
  if (!existsSync(join(root, e.test))) fail(e.designId + " missing test " + e.test);
  if (e.component && !existsSync(join(root, e.component)))
    fail(e.designId + " missing component " + e.component);
  if (!e.component && !["skipped", "deferred", "dropped"].includes(e.status)) fail(e.designId + " missing component");
  if (!(e.viewport?.width > 0) || !(e.viewport?.height > 0))
    fail(`${e.designId} viewport must be positive`);
  if (e.component) {
    const source = readFileSync(join(root, e.component), "utf8");
    if (!source.includes(e.domAnchor)) fail(e.designId + " dom anchor not in component");
    for (const check of e.codeChecks) {
      if (!source.includes(check)) fail(e.designId + " code check missing: " + check);
    }
  }
  if (e.status === "mapped") {
    const testSource = readFileSync(join(root, e.test), "utf8");
    if (!testSource.includes(e.designId)) fail(`${e.designId} not named in its test`);
  }
  console.log(
    `design-conformance: PASS ${e.designId} ${e.classification} penpot board ${e.penpot.boardId} viewport ${e.viewport.width}x${e.viewport.height}`,
  );
}

for (const t of registry.approvedTargets ?? []) {
  if (t.classification !== "approved-target" || !t.approvedAt)
    fail(`approvedTargets ${t.penpot.boardName} not approved with date`);
  if (!(t.viewport?.width > 0) || !(t.viewport?.height > 0))
    fail(`approvedTargets ${t.penpot.boardName} viewport must be positive`);
  console.log(`design-conformance: PASS approved-target ${t.penpot.boardName} penpot board ${t.penpot.boardId}`);
}

const boardIds = new Map();
for (const e of registry.entries) {
  const boardId = e.penpot?.boardId ?? e.boardId;
  if (!boardId) fail(`${e.designId} missing boardId`);
  if (boardIds.has(boardId)) fail(`duplicate boardId ${boardId} for ${boardIds.get(boardId)} and ${e.designId}`);
  boardIds.set(boardId, e.designId);
  if (!e.test && !e.skipReason) fail(`${e.designId} has neither test nor skipReason`);
  if (e.visual) {
    const v = e.visual;
    if (!v.region || v.region.x < 0 || v.region.y < 0 || v.region.x + v.region.width > e.viewport.width || v.region.y + v.region.height > e.viewport.height)
      fail(`${e.designId} visual region outside viewport`);
    if (!(v.maxDiffRatio > 0 && v.maxDiffRatio < 1)) fail(`${e.designId} visual maxDiffRatio must be between 0 and 1`);
    if (!v.provenance) fail(`${e.designId} visual provenance missing`);
    for (const m of v.mask ?? []) if (!m.reason) fail(`${e.designId} visual mask without reason`);
  }
}
for (const t of registry.approvedTargets ?? []) { checkApproved(t.penpot.boardName, t); checkProvenance(t.penpot.boardName, t); }
const byClassification = {};
const byStatus = {};
for (const e of registry.entries) {
  byClassification[e.classification] = (byClassification[e.classification] ?? 0) + 1;
  const status = e.status ?? "mapped";
  byStatus[status] = (byStatus[status] ?? 0) + 1;
}
checkCanonical(registry, "frontend", registry.canonical, null);
if (registry.coverageInventory?.totalRootChildren !== registry.canonical.penpot.boardCount)
  fail(`coverage denominator tampering: totalRootChildren ${registry.coverageInventory?.totalRootChildren} != canonical boardCount ${registry.canonical.penpot.boardCount}`);
console.log(`design-coverage: entries=${registry.entries.length} classifications=${JSON.stringify(byClassification)} statuses=${JSON.stringify(byStatus)} approvedTargets=${(registry.approvedTargets ?? []).length}`);
console.log(`design-conformance: PASS ${registry.entries.length} entr${registry.entries.length === 1 ? "y" : "ies"}`);
