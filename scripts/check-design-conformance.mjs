import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg) => {
  console.error(`design-conformance: FAIL ${msg}`);
  process.exit(1);
};

function pngInfo(buf) {
  if (buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") fail("reference is not PNG");
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || ![2, 6].includes(colorType)) fail(`unsupported PNG depth ${bitDepth} colorType ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const colors = new Set();
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) fail(`unsupported PNG filter ${filter}`);
      row[x] = (row[x] + p) & 0xff;
    }
    for (let x = 0; x < width; x += 4) {
      colors.add(row.subarray(x * bpp, x * bpp + 3).toString("hex"));
      if (colors.size > 64) break;
    }
    prev = row;
  }
  return { width, height, sampledColors: colors.size };
}


function checkReferenceSource(owner, item) {
  if (item.referenceSource !== "penpot-export")
    fail(`${owner} referenceSource must be penpot-export, app screenshot promotion is forbidden`);
  if (!item.reference.startsWith("design/reference/"))
    fail(`${owner} reference must live under design/reference/`);
  if (/(snapshot|test-results|playwright-report|design-diff)/.test(item.reference))
    fail(`${owner} reference path looks like an app screenshot artifact`);
  if (item.classification === "approved-target" && (!item.approvedAt || !item.approvedBy))
    fail(`${owner} approved-target without approvedAt and approvedBy`);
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
        entry.classification !== item.classification || entry.required !== item.entryRequired ||
        entry.referenceSha256 !== item.referenceSha256)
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
  if (p.sourceFingerprint !== item.referenceSha256) fail(`${owner} source fingerprint != reference sha256`);
  if (!schema.themes.includes(item.theme)) fail(`${owner} bad theme ${item.theme}`);
  if (!schema.unitTypes.includes(item.unitType)) fail(`${owner} bad unitType ${item.unitType}`);
  if (!schema.runtimes.includes(item.runtime)) fail(`${owner} bad runtime ${item.runtime}`);
  if (item.referenceStatus !== "current") fail(`${owner} reference is stale`);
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
  checkReferenceSource(e.designId, e);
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
  for (const key of ["reference", "test"]) {
    if (!existsSync(join(root, e[key]))) fail(e.designId + " missing " + key + " " + e[key]);
  }
  if (e.component && !existsSync(join(root, e.component)))
    fail(e.designId + " missing component " + e.component);
  if (!e.component && !["skipped", "deferred", "dropped"].includes(e.status)) fail(e.designId + " missing component");
  const ref = readFileSync(join(root, e.reference));
  const sha = createHash("sha256").update(ref).digest("hex");
  if (sha !== e.referenceSha256) fail(`${e.designId} reference sha256 mismatch ${sha}`);
  const info = pngInfo(ref);
  if (info.width !== e.viewport.width || info.height !== e.viewport.height)
    fail(`${e.designId} reference ${info.width}x${info.height} != viewport ${e.viewport.width}x${e.viewport.height}`);
  if (info.sampledColors <= 1) fail(`${e.designId} reference is blank (1 sampled color)`);
  if (e.component) {
    const source = readFileSync(join(root, e.component), "utf8");
    if (!source.includes(e.domAnchor)) fail(e.designId + " dom anchor not in component");
    for (const check of e.codeChecks) {
      if (!source.includes(check)) fail(e.designId + " code check missing: " + check);
    }
  }
  const testSource = readFileSync(join(root, e.test), "utf8");
  if (!testSource.includes(e.designId)) fail(`${e.designId} not named in its test`);
  console.log(
    `design-conformance: PASS ${e.designId} ${e.classification} reference ${info.width}x${info.height} sampledColors>${info.sampledColors - 1}`,
  );
}

for (const t of registry.approvedTargets ?? []) {
  if (t.classification !== "approved-target" || !t.approvedAt)
    fail(`approvedTargets ${t.penpot.boardName} not approved with date`);
  if (!existsSync(join(root, t.reference))) fail(`approvedTargets ${t.penpot.boardName} missing reference`);
  const ref = readFileSync(join(root, t.reference));
  const sha = createHash("sha256").update(ref).digest("hex");
  if (sha !== t.referenceSha256) fail(`approvedTargets ${t.penpot.boardName} reference sha256 mismatch`);
  const info = pngInfo(ref);
  if (info.width !== t.viewport.width || info.height !== t.viewport.height)
    fail(`approvedTargets ${t.penpot.boardName} reference ${info.width}x${info.height} != viewport`);
  if (info.sampledColors <= 1) fail(`approvedTargets ${t.penpot.boardName} reference is blank`);
  console.log(`design-conformance: PASS approved-target ${t.penpot.boardName} reference ${info.width}x${info.height}`);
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
for (const t of registry.approvedTargets ?? []) { checkReferenceSource(t.penpot.boardName, t); checkProvenance(t.penpot.boardName, t); }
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
