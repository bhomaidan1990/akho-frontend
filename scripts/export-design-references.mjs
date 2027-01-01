import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registry = JSON.parse(readFileSync(join(root, "design/registry.json"), "utf8"));
const apply = process.argv.includes("--apply");
const command = process.env.PENPOT_EXPORT_COMMAND;
const outDir = join(root, "artifacts/design-reference");
for (const target of registry.approvedTargets ?? []) {
  const { boardId, boardName, fileRevision, sourceFingerprint } = target.penpot;
  if (!boardId || !/^[0-9a-f]{64}$/.test(sourceFingerprint ?? "")) {
    console.error(`design-export: FAIL ${boardName} missing Penpot boardId or source fingerprint`);
    process.exit(1);
  }
  const output = join(outDir, `${target.mappedEntry ?? boardId}.png`);
  if (!apply) {
    console.log(`design-export: DRY RUN ${boardName} board=${boardId} revision=${fileRevision} fingerprint=${sourceFingerprint} output=${output}`);
    continue;
  }
  if (!command) {
    console.error("design-export: FAIL PENPOT_EXPORT_COMMAND is required with {boardId} and {output} placeholders");
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const [bin, ...args] = command.split(" ").map((part) => part.replace("{boardId}", boardId).replace("{output}", output));
  execFileSync(bin, args, { stdio: "inherit" });
  console.log(`design-export: exported ${boardName} to ${output}, refresh sourceFingerprint and fileRevision in the registry in the same change`);
}
if (!apply) console.log("design-export: PASS dry run, Penpot identifiers validated, no Penpot session touched, no committed PNG references");
console.log("design-export: exported references land in artifacts/design-reference/ for local visual compare and are never committed; CI validates structured Penpot mapping, geometry, tokens and code checks");
