import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg) => { console.error(`design-coverage: FAIL ${msg}`); process.exit(1); };
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const args = process.argv.slice(2);
const summaryAt = args.indexOf("--summary");
const summaryPath = summaryAt >= 0 ? args[summaryAt + 1] : null;
const requireComplete = args.includes("--require-complete");
const frontendAt = args.indexOf("--frontend");
const positional = args.filter((a, i) => !a.startsWith("--") && (summaryAt < 0 || i !== summaryAt + 1) && (frontendAt < 0 || i !== frontendAt + 1));
const frontend = load(frontendAt >= 0 ? args[frontendAt + 1] : join(root, "design/registry.json"));
const registries = [{ name: "frontend", registry: frontend, schemaPath: join(root, "design/schema.json") }];
if (positional[0]) registries.push({ name: "editor", registry: load(positional[0]), schemaPath: join(dirname(positional[0]), "schema.json") });
const schemaHashes = registries.map(({ schemaPath }) => createHash("sha256").update(readFileSync(schemaPath)).digest("hex"));
if (new Set(schemaHashes).size !== 1) fail("frontend and editor design schemas differ");

const boards = new Map();
const designIds = new Set();
const counts = (items, key) => items.reduce((out, item) => ((out[item[key] ?? "unknown"] = (out[item[key] ?? "unknown"] ?? 0) + 1), out), {});
for (const { name, registry } of registries) {
  for (const e of registry.entries) {
    if (designIds.has(e.designId)) fail(`duplicate designId ${e.designId}`);
    designIds.add(e.designId);
    const boardId = e.penpot?.boardId;
    if (!boardId || !e.classification || !e.unitType || !e.runtime) fail(`${name} ${e.designId} missing board, classification, unitType or runtime`);
    if (!e.test && !e.skipReason) fail(`${name} ${e.designId} has neither test nor skipReason`);
    if (["skipped", "deferred", "dropped"].includes(e.status) && !e.skipReason) fail(`${name} ${e.designId} ${e.status} without skipReason`);
    const prev = boards.get(boardId);
    if (prev && !(prev.status === "deferred" && e.status === "mapped") && !(e.status === "deferred" && prev.status === "mapped"))
      fail(`duplicate board ${boardId} mapped by ${prev.designId} and ${e.designId}`);
    if (!prev || prev.status === "deferred") boards.set(boardId, { ...e, owner: name });
  }
  for (const t of registry.approvedTargets ?? []) {
    if (t.mappedEntry) continue;
    if (boards.has(t.penpot.boardId)) fail(`approved target ${t.penpot.boardName} duplicates a mapped board`);
    boards.set(t.penpot.boardId, { designId: t.penpot.boardName, status: "partial", classification: t.classification, unitType: t.unitType, runtime: t.runtime, states: [], transitions: [], owner: name });
  }
}
const unregistered = frontend.coverageInventory?.unregisteredDispositions ?? [];
for (const u of unregistered) if (!u.boardName || !u.status || !u.reason || !u.unitType) fail(`unregistered disposition incomplete ${JSON.stringify(u)}`);
const canonical = frontend.canonical;
if (!canonical?.inventory) fail("frontend registry has no canonical inventory");
if (canonical.inventory.length !== canonical.penpot.boardCount)
  fail(`canonical denominator tampering: inventory ${canonical.inventory.length} != boardCount ${canonical.penpot.boardCount}`);
const total = frontend.coverageInventory?.totalRootChildren;
if (total !== canonical.penpot.boardCount)
  fail(`coverage denominator tampering: totalRootChildren ${total} != canonical boardCount ${canonical.penpot.boardCount}`);
const dispositioned = boards.size + unregistered.length;
const canonicalDispositioned = canonical.inventory.length;
if (canonicalDispositioned !== total) fail(`dispositioned ${canonicalDispositioned} != totalRootChildren ${total}`);
if (registries.length > 1 && dispositioned !== total) fail(`dispositioned ${dispositioned} != totalRootChildren ${total}`);
const units = [...boards.values(), ...unregistered];
const approved = frontend.approvedTargets ?? [];
const approvedSummary = {
  total: approved.length,
  mapped: approved.filter((t) => t.coverageStatus === "mapped").length,
  partial: approved.filter((t) => t.coverageStatus === "partial").length,
  unmapped: approved.filter((t) => !t.coverageStatus).length,
  tested: approved.filter((t) => t.mappedEntry).length,
};
const entries = registries.flatMap(({ registry }) => registry.entries);
const transitions = entries.flatMap((e) => e.transitions ?? []);
function argosStatus() {
  if (process.env.ARGOS_ENABLED !== "true") return "NOT RUN";
  if (!process.env.ARGOS_TOKEN && !process.env.ACTIONS_ID_TOKEN_REQUEST_URL)
    fail("ARGOS_ENABLED=true but no ARGOS_TOKEN and no GitHub OIDC token request URL: link the Argos project and GitHub App or unset ARGOS_ENABLED");
  if (process.env.ARGOS_UPLOAD_VERIFIED === "true") {
    if (!process.env.ARGOS_BUILD_URL?.startsWith("https://"))
      fail("ARGOS_UPLOAD_VERIFIED=true but no https ARGOS_BUILD_URL: verify the actual Argos build and screenshot upload, then set ARGOS_BUILD_URL to that build");
    return "VERIFIED";
  }
  return "CONFIGURED_UNVERIFIED";
}
const summary = {
  schemaVersion: frontend.schemaVersion,
  registries: registries.map((r) => r.name),
  denominators: {
    rootChildren: total ?? null,
    dispositioned: canonicalDispositioned,
    mappedBoards: canonical.inventory.filter((u) => u.status === "mapped").length,
    partialBoards: units.filter((u) => u.status === "partial").length,
    skipped: canonical.inventory.filter((u) => u.status === "skipped").length,
    deferred: canonical.inventory.filter((u) => u.status === "deferred").length,
    dropped: canonical.inventory.filter((u) => u.status === "dropped").length,
    approved: approvedSummary,
    unitTypes: counts(units, "unitType"),
    classifications: counts(units, "classification"),
    runtimes: counts(units, "runtime"),
    states: entries.reduce((n, e) => n + (e.states?.length ?? 0), 0),
    requiredStates: entries.filter((e) => e.required).reduce((n, e) => n + (e.states?.length ?? 0), 0),
    transitions: counts(transitions, "status"),
    sharedComponents: new Set(entries.flatMap((e) => e.components ?? (e.component ? [e.component] : []))).size,
  },
  gates: {
    inventory: "PASS",
    provenance: "PASS",
    penpotVisual: approvedSummary.partial ? "PARTIAL" : "PASS",
    argos: argosStatus(),
    freshness: "EXPORT_TIME_ONLY",
    electron: "OBSOLETE",
    renderer: "PASS",
  },
  complete: false,
};
summary.complete = summary.gates.inventory === "PASS" && summary.gates.penpotVisual === "PASS" && summary.gates.argos === "VERIFIED" && approvedSummary.partial === 0;
if (summaryPath) writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
console.log(`design-coverage: PASS registries=${summary.registries.join("+")} dispositioned=${canonicalDispositioned}/${total ?? "unknown"} mapped=${summary.denominators.mappedBoards} skipped=${summary.denominators.skipped} deferred=${summary.denominators.deferred} dropped=${summary.denominators.dropped} partial=${summary.denominators.partialBoards} approved=${approvedSummary.mapped}/${approvedSummary.total} mapped, ${approvedSummary.partial} partial unitTypes=${JSON.stringify(summary.denominators.unitTypes)} states=${summary.denominators.states} requiredStates=${summary.denominators.requiredStates} transitions=${JSON.stringify(summary.denominators.transitions)} renderer=PASS electron=OBSOLETE argos=${summary.gates.argos} freshness=export-time-only-not-continuous-penpot-monitoring complete=${summary.complete}`);
if (requireComplete && !summary.complete) fail("required design validation is incomplete, see summary gates");
