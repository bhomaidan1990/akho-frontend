import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registry = JSON.parse(readFileSync(join(root, "design/registry.json"), "utf8"));
if (!registry.canonical) {
  console.error("design-sync: FAIL frontend registry has no canonical block");
  process.exit(1);
}
const canonicalHash = createHash("sha256")
  .update(JSON.stringify(registry.canonical))
  .digest("hex");
const copy = {
  source: {
    repo: "bhomaidan1990/akho-frontend",
    path: "design/registry.json",
    canonicalHash,
  },
  canonical: registry.canonical,
};
const out = process.argv[2];
if (!out) {
  console.log(`design-sync: canonicalHash=${canonicalHash} boards=${registry.canonical.inventory.length}`);
} else {
  writeFileSync(out, JSON.stringify(copy, null, 2) + "\n");
  console.log(`design-sync: wrote ${out} canonicalHash=${canonicalHash}`);
}
