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

const registry = JSON.parse(readFileSync(join(root, "design/registry.json"), "utf8"));
if (!Array.isArray(registry.entries) || registry.entries.length === 0) fail("registry has no entries");
const seen = new Set();
for (const e of registry.entries) {
  if (seen.has(e.designId)) fail(`duplicate designId ${e.designId}`);
  seen.add(e.designId);
  if (!["approved-target", "as-built/reference", "behavior-spec", "proposed", "missing-surface"].includes(e.classification))
    fail(`${e.designId} bad classification ${e.classification}`);
  if (e.classification === "approved-target" && !e.approvedAt)
    fail(`${e.designId} approved-target without approvedAt`);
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
    fail(`approvedTargets ${t.boardName} not approved with date`);
  if (!existsSync(join(root, t.reference))) fail(`approvedTargets ${t.boardName} missing reference`);
  const ref = readFileSync(join(root, t.reference));
  const sha = createHash("sha256").update(ref).digest("hex");
  if (sha !== t.referenceSha256) fail(`approvedTargets ${t.boardName} reference sha256 mismatch`);
  const info = pngInfo(ref);
  if (info.width !== t.viewport.width || info.height !== t.viewport.height)
    fail(`approvedTargets ${t.boardName} reference ${info.width}x${info.height} != viewport`);
  if (info.sampledColors <= 1) fail(`approvedTargets ${t.boardName} reference is blank`);
  console.log(`design-conformance: PASS approved-target ${t.boardName} reference ${info.width}x${info.height}`);
}
console.log(`design-conformance: PASS ${registry.entries.length} entr${registry.entries.length === 1 ? "y" : "ies"}`);
