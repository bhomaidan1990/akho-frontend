import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir) =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
const resolve = (spec, from) => {
  let base;
  if (spec.startsWith("@akho/contracts")) {
    const rest = spec.slice("@akho/contracts".length).replace(/^\//, "");
    base = rest ? join("contracts", rest) : "contracts/index";
  } else if (spec.startsWith(".")) {
    base = normalize(join(dirname(from), spec));
  } else {
    return null;
  }
  base = base.replace(/\.(js|mjs)$/, "");
  for (const cand of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base]) {
    if (/\.tsx?$/.test(cand) && existsSync(join(root, cand))) return cand;
  }
  return null;
};
const importsOf = (path) => {
  const text = readFileSync(join(root, path), "utf8");
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*)["']([^"']+)["']/g)]
    .map((match) => resolve(match[1], path))
    .filter(Boolean);
};
const entries = ["src", "benchmark", "e2e", "scripts"]
  .flatMap(walk)
  .filter((path) => /\.(ts|tsx|mjs)$/.test(path))
  .concat(["vite.config.ts", "playwright.config.ts"]);
const used = new Set();
const stack = [];
for (const entry of entries) {
  for (const dep of importsOf(entry)) {
    if (dep.startsWith("contracts/") && !used.has(dep)) {
      used.add(dep);
      stack.push(dep);
    }
  }
}
while (stack.length) {
  for (const dep of importsOf(stack.pop())) {
    if (dep.startsWith("contracts/") && !used.has(dep)) {
      used.add(dep);
      stack.push(dep);
    }
  }
}
const all = walk("contracts").filter((path) => path.endsWith(".ts"));
const unused = all.filter((path) => !used.has(path));
const unusedTests = unused.filter((path) => path.endsWith(".test.ts"));
const unusedCode = unused.filter((path) => !path.endsWith(".test.ts"));
console.log(
  `contracts-audit: ${all.length} files, ${used.size} reachable from frontend, ${unusedTests.length} test files run by vitest discovery, ${unusedCode.length} unused`,
);
for (const path of unusedCode) console.error(`contracts-audit: UNUSED ${path}`);
if (unusedCode.length) process.exit(1);
console.log("contracts-audit: PASS");
