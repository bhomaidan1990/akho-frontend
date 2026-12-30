import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registry = JSON.parse(readFileSync(join(root, "design/registry.json"), "utf8"));
const apply = process.argv.includes("--apply");
const command = process.env.PENPOT_EXPORT_COMMAND;
for (const target of registry.approvedTargets ?? []) {
  const boardId = target.penpot.boardId;
  const output = join(root, target.reference);
  if (!apply) {
    console.log(`design-export: DRY RUN ${target.penpot.boardName} board=${boardId} output=${target.reference} sha256=${target.referenceSha256}`);
    continue;
  }
  if (!command) {
    console.error("design-export: FAIL PENPOT_EXPORT_COMMAND is required with {boardId} and {output} placeholders");
    process.exit(1);
  }
  const [bin, ...args] = command.split(" ").map((part) => part.replace("{boardId}", boardId).replace("{output}", output));
  execFileSync(bin, args, { stdio: "inherit" });
  console.log(`design-export: exported ${target.penpot.boardName}, update referenceSha256 and sourceFingerprint in the same change`);
}
if (!apply) console.log("design-export: PASS dry run, no Penpot session touched");
console.log("design-export: freshness is export-time only: CI validates the committed Penpot revision and reference hashes, it does not continuously monitor live Penpot, so Penpot changes after export are detected only on the next export and registry refresh");
