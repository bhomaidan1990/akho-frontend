import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import pin from "../contracts/backend.json";
import fixtures from "../contracts/fixtures.json";
import protocol from "../contracts/protocol.json";

const root = join(import.meta.dirname, "..");
const known = new Set([...protocol.messageTypes, ...protocol.serverMessages]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("backend contracts", () => {
  it("pins an exact backend commit and file hashes", () => {
    expect(pin.repository).toBe("bhomaidan1990/akho-backend");
    expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pin.schemaVersion).toBe(protocol.schemaVersion);
    for (const [file, hash] of Object.entries(pin.files)) {
      const bytes = readFileSync(join(root, "contracts", file));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    }
  });

  it("messageTypes is the sorted union of the protocol groups", () => {
    const union = [
      ...new Set(Object.values(protocol.protocols).flat()),
    ].sort();
    expect(protocol.messageTypes).toEqual(union);
    expect(protocol.transport.websocket).toBe("/ws?workspace=<id>");
    expect(protocol.transport.http).toContain("/api/workspaces");
  });

  it("fixtures are valid backend envelopes", () => {
    for (const fixture of Object.values(fixtures)) {
      expect(known.has(fixture.messageType)).toBe(true);
      expect(fixture.messageType.length).toBeGreaterThan(0);
      expect(fixture.messageType.length).toBeLessThanOrEqual(200);
      expect(fixture.messageId.length).toBeGreaterThan(0);
      expect(fixture.messageId.length).toBeLessThanOrEqual(200);
      expect(fixture.schemaVersion).toBe(protocol.schemaVersion);
    }
    expect(fixtures.hello.data.workspace.id).toBeTruthy();
    expect(fixtures.hello.data.schemaVersion).toBe(protocol.schemaVersion);
    expect(fixtures.streamChatRequest.data.messages[0].role).toBe("user");
    expect(fixtures.error.data.error).toContain("invalid envelope");
  });

  it("vendored protocol types only declare backend message types", () => {
    const declared = new Set<string>();
    for (const file of walk(join(root, "contracts", "protocol"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /^\s{2}"?([A-Za-z0-9_/.-]+)"?\s*:\s*\[/gm,
      )) {
        declared.add(match[1]);
      }
    }
    expect(declared.size).toBeGreaterThan(100);
    expect([...declared].filter((type) => !known.has(type))).toEqual([]);
  });

  it("frontend sends and listens only on backend message types", () => {
    const used = new Set<string>();
    for (const file of walk(join(root, "src"))) {
      if (file.endsWith("contracts.test.ts")) continue;
      const text = readFileSync(file, "utf8");
      expect(text).not.toMatch(
        /"desktop\/(context|notice|noticeAction|reviewState|planState|modeState|modelState|settleReview|planAction|selectModel|selectProfile|setMode|updateSharedConfig|newConfig)"/,
      );
      for (const match of text.matchAll(/"(host\/[A-Za-z]+)"/g)) {
        used.add(match[1]);
      }
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((type) => !known.has(type))).toEqual([]);
    expect(protocol.serverMessages).toContain("akho/hello");
    expect(protocol.serverMessages).toContain("akho/error");
  });
});
