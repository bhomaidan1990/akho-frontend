import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pinPath = join(root, "contracts", "backend.json");
const files = ["protocol.json", "fixtures.json"];
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const fail = (msg) => {
  console.error(`contracts: FAIL ${msg}`);
  process.exit(1);
};

async function fetchFile(repository, commit, file) {
  const url = `https://raw.githubusercontent.com/${repository}/${commit}/contracts/${file}`;
  const res = await fetch(url);
  if (!res.ok) fail(`fetch ${url} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function validate(protocol, fixtures) {
  if (protocol.name !== "akho-backend-protocol") fail("protocol name");
  if (!Number.isInteger(protocol.schemaVersion)) fail("schemaVersion");
  const types = protocol.messageTypes;
  if (!Array.isArray(types) || types.length === 0) fail("messageTypes empty");
  if (JSON.stringify(types) !== JSON.stringify([...new Set(types)].sort()))
    fail("messageTypes not sorted unique");
  const union = [
    ...new Set(Object.values(protocol.protocols ?? {}).flat()),
  ].sort();
  if (JSON.stringify(types) !== JSON.stringify(union))
    fail("messageTypes != union of protocols");
  const known = new Set([...types, ...(protocol.serverMessages ?? [])]);
  for (const [name, fixture] of Object.entries(fixtures)) {
    if (!known.has(fixture.messageType))
      fail(`fixture ${name} unknown messageType ${fixture.messageType}`);
    for (const field of protocol.envelope.required) {
      const value = fixture[field];
      if (typeof value !== "string" || value.length < 1 || value.length > 200)
        fail(`fixture ${name} envelope ${field}`);
    }
    if (fixture.schemaVersion !== protocol.schemaVersion)
      fail(`fixture ${name} schemaVersion`);
  }
}

export function parseComponentsBackendRef(text) {
  const backend = text.match(/^\s{2}backend:\s*$([\s\S]*?)(?=^\s{2}\S|(?![\s\S]))/m)?.[1] ?? "";
  return backend.match(/^\s+ref:\s*([0-9a-f]{40})\s*$/m)?.[1];
}

export function protocolDrift(vendored, pinned, vendoredFixtures, pinnedFixtures) {
  const breaking = [];
  if (vendored.schemaVersion !== pinned.schemaVersion) breaking.push("schemaVersion");
  if (JSON.stringify(vendored.envelope) !== JSON.stringify(pinned.envelope)) breaking.push("envelope");
  const vendoredTypes = new Set(vendored.messageTypes ?? []);
  for (const type of pinned.messageTypes ?? [])
    if (!vendoredTypes.has(type)) breaking.push(`missing messageType ${type}`);
  const vendoredServer = new Set(vendored.serverMessages ?? []);
  for (const type of pinned.serverMessages ?? [])
    if (!vendoredServer.has(type)) breaking.push(`missing serverMessage ${type}`);
  for (const [name, fixture] of Object.entries(pinnedFixtures ?? {}))
    if (JSON.stringify(vendoredFixtures?.[name]) !== JSON.stringify(fixture))
      breaking.push(`fixture ${name}`);
  const pinnedTypes = new Set(pinned.messageTypes ?? []);
  const added = [...vendoredTypes].filter((type) => !pinnedTypes.has(type)).sort();
  return { breaking, added };
}

function driftSelfTest() {
  const pinned = { schemaVersion: 1, envelope: { required: ["id"] }, messageTypes: ["a", "b"], serverMessages: [] };
  const vendored = { ...pinned, messageTypes: ["a"] };
  if (!protocolDrift(vendored, pinned, {}, {}).breaking.length)
    fail("drift self-test: deliberate mismatch not detected");
  const yaml = "components:\n  backend:\n    ref: " + "a".repeat(40) + "\n  frontend:\n    ref: " + "b".repeat(40) + "\n";
  if (parseComponentsBackendRef(yaml) !== "a".repeat(40))
    fail("drift self-test: components backend ref parse");
}
driftSelfTest();

const args = process.argv.slice(2);
const pin = JSON.parse(readFileSync(pinPath, "utf8"));

if (args[0] === "--update") {
  const commit = args[1] ?? "";
  if (!/^[0-9a-f]{40}$/.test(commit))
    fail("usage: --update <40-char backend commit>");
  const fetched = {};
  for (const file of files)
    fetched[file] = await fetchFile(pin.repository, commit, file);
  const protocol = JSON.parse(fetched["protocol.json"]);
  validate(protocol, JSON.parse(fetched["fixtures.json"]));
  for (const file of files)
    writeFileSync(join(root, "contracts", file), fetched[file]);
  writeFileSync(
    pinPath,
    JSON.stringify(
      {
        repository: pin.repository,
        commit,
        schemaVersion: protocol.schemaVersion,
        files: Object.fromEntries(
          files.map((file) => [file, sha256(fetched[file])]),
        ),
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `contracts: updated to ${pin.repository}@${commit} schemaVersion ${protocol.schemaVersion}`,
  );
  process.exit(0);
}

if (!/^[0-9a-f]{40}$/.test(pin.commit ?? "")) fail("pin commit not a SHA");
const local = {};
for (const file of files) {
  local[file] = readFileSync(join(root, "contracts", file));
  if (sha256(local[file]) !== pin.files?.[file])
    fail(`${file} hash differs from contracts/backend.json pin`);
}
const protocol = JSON.parse(local["protocol.json"]);
validate(protocol, JSON.parse(local["fixtures.json"]));
if (protocol.schemaVersion !== pin.schemaVersion)
  fail("schemaVersion differs from pin");

if (!args.includes("--offline")) {
  const componentsUrl =
    process.env.AKHO_COMPONENTS_YAML_URL ??
    "https://raw.githubusercontent.com/bhomaidan1990/akho/test/components.yaml";
  const componentsRes = await fetch(componentsUrl);
  if (!componentsRes.ok) fail(`fetch ${componentsUrl} -> ${componentsRes.status}`);
  const componentsRef = parseComponentsBackendRef(await componentsRes.text());
  if (!componentsRef) fail("components.yaml backend ref not found");
  if (componentsRef !== pin.commit) {
    const pinnedProtocol = JSON.parse(
      await fetchFile(pin.repository, componentsRef, "protocol.json"),
    );
    const pinnedFixtures = JSON.parse(
      await fetchFile(pin.repository, componentsRef, "fixtures.json"),
    );
    const drift = protocolDrift(
      protocol,
      pinnedProtocol,
      JSON.parse(local["fixtures.json"]),
      pinnedFixtures,
    );
    if (drift.breaking.length)
      fail(
        `vendored pin ${pin.commit} breaks components.yaml backend pin ${componentsRef}: ${drift.breaking.join(", ")}`,
      );
    console.log(
      `contracts: pin drift vendored ${pin.commit} vs components.yaml ${componentsRef}, non-breaking added message types: ${drift.added.join(", ") || "none"}; meta pin bump required for exact equality`,
    );
  }
  for (const file of files) {
    const remote = await fetchFile(pin.repository, pin.commit, file);
    if (!remote.equals(local[file]))
      fail(
        `${file} differs from ${pin.repository}@${pin.commit}; run npm run contracts:update -- <new-backend-sha>`,
      );
  }
}
console.log(
  `contracts: PASS ${pin.repository}@${pin.commit} schemaVersion ${pin.schemaVersion} ${protocol.messageTypes.length} message types${args.includes("--offline") ? " (offline)" : ""}`,
);
