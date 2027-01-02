import { describe, expect, it } from "vitest";
import { inferResolvedUriFromRelativePath } from "./ideUtils";
import { redactSecrets } from "./errorReport";
import { sanitizeAssistantText } from "./messageContent";
import { findUriInDirs } from "./uri";
import { closestMcpToolName } from "../tools/mcpToolName";
import {
  applyAuditGate,
  FAIL_CLOSED_AUTONOMY_SETTINGS,
  resolveAutonomySettings,
} from "../tools/permissions/autonomyPolicy";
import {
  SessionTransfers,
  sessionChecksum,
  splitSessionJson,
} from "./sessionChunks";
import { phaseBWriteWorkerRunId } from "../subagents/writeRunIdentity";
import {
  BuiltInToolNames,
  CLIENT_TOOLS_IMPLS,
  SERVER_TOOLS_IMPLS,
  validateBuiltInToolRegistry,
} from "../tools/builtIn";

describe("contracts66", () => {
  it("ambiguous basename fails closed", async () => {
    const ide: any = {
      getWorkspaceDirs: async () => ["file:///a", "file:///b"],
      fileExists: async () => true,
      getCurrentFile: async () => undefined,
    };
    await expect(
      inferResolvedUriFromRelativePath("index.ts", ide),
    ).rejects.toThrow(/ambiguous/);
    const none: any = { ...ide, fileExists: async () => false };
    await expect(
      inferResolvedUriFromRelativePath("new.ts", none),
    ).rejects.toThrow(/ambiguous/);
  });
  it("redacts modern secrets and truncated key", () => {
    const s = redactSecrets(
      "sk-proj-abcdefghijklmnop xapp-1-abcdefghij AccountKey=abcdefghijklmnop -----BEGIN PRIVATE KEY----- abcdef",
    );
    expect(s).not.toMatch(/sk-proj|xapp-|AccountKey=abc|abcdef$/);
  });
  it("keeps prose JSON, strips real payload and marker fragments", () => {
    expect(sanitizeAssistantText('[TOOL_CALLS] {"name":"example"}')).toContain(
      '"name":"example"',
    );
    expect(
      sanitizeAssistantText(
        '[TOOL_CALLS] {"name":"read_file","arguments":{}} done',
      ),
    ).toBe(" done");
    expect(sanitizeAssistantText("CALLS]foo]hello [TOOL_CALL")).toBe("hello ");
  });
  it("longest root wins", () => {
    expect(
      findUriInDirs("file:///project-extra/src/a.ts", [
        "file:///project",
        "file:///project-extra",
      ]).foundInDir,
    ).toBe("file:///project-extra");
    expect(
      findUriInDirs("file:///project/src/a.ts", [
        "file:///project-extra",
        "file:///project",
      ]).relativePathOrBasename,
    ).toBe("src/a.ts");
  });
  it("single autonomy default and strict mcp suggestion", () => {
    expect(resolveAutonomySettings(undefined)).toEqual(
      FAIL_CLOSED_AUTONOMY_SETTINGS,
    );
    expect(closestMcpToolName("ls", ["list"])).toBeUndefined();
    expect(
      closestMcpToolName("read_fil", ["read_file", "read_files"]),
    ).toBeUndefined();
  });
  it("audit gate requires durable proof, not boolean true", () => {
    expect(
      applyAuditGate("allowedWithoutPermission", true as any).downgraded,
    ).toBe(true);
    expect(
      applyAuditGate("allowedWithoutPermission", {
        durable: true,
        entryId: "fake-entry",
      } as any).downgraded,
    ).toBe(true);
    const ack = {
      durable: true as const,
      entryId: "a".repeat(64),
      seq: 7,
      prevHash: "b".repeat(64),
      executionId: "call-1",
      toolName: "read_file",
      outcome: "auto-approved" as const,
    };
    const expected = {
      executionId: "call-1",
      toolName: "read_file",
      outcome: "auto-approved" as const,
    };
    expect(
      applyAuditGate("allowedWithoutPermission", ack, expected).downgraded,
    ).toBe(false);
    expect(
      applyAuditGate("allowedWithoutPermission", ack, {
        ...expected,
        executionId: "call-2",
      }).downgraded,
    ).toBe(true);
    expect(
      applyAuditGate("allowedWithoutPermission", {
        durable: true,
        entryId: "",
      } as any).downgraded,
    ).toBe(true);
  });
  it("session chunks carry and verify checksums", () => {
    const parts = splitSessionJson('{"a":1}');
    // Golden vectors shared with akho-backend sessionChunks semantics:
    // FNV-1a 64 over UTF-16 code units, lowercase zero-padded hex.
    expect(sessionChecksum('{"a":1}')).toBe("9c3e82dd6fcae8b1");
    expect(sessionChecksum("Akho-\u2713-\u00e9")).toBe("67630597927209e6");
    expect(sessionChecksum("")).toBe("cbf29ce484222325");
    expect(parts[0].checksum).toBe("9c3e82dd6fcae8b1");
    expect(parts[0].totalChecksum).toMatch(/^[0-9a-f]{16}$/);
    expect(
      new SessionTransfers().addChunk("s", "t", parts[0])?.serialized,
    ).toBe('{"a":1}');
    expect(() =>
      new SessionTransfers().addChunk("s", "t", {
        ...parts[0],
        data: '{"a":2}',
      }),
    ).toThrow(/checksum/);
    expect(() =>
      new SessionTransfers().addChunk("s", "t", {
        ...parts[0],
        totalChecksum: "0".repeat(16),
      }),
    ).toThrow(/checksum/);
  });
  it("write run id is attempt-scoped after first attempt", () => {
    expect(phaseBWriteWorkerRunId("d1", "task-b", 1)).toBe(
      phaseBWriteWorkerRunId("d1", "task-b"),
    );
    expect(phaseBWriteWorkerRunId("d1", "task-b", 2)).not.toBe(
      phaseBWriteWorkerRunId("d1", "task-b", 1),
    );
    expect(() => phaseBWriteWorkerRunId("d1", "task-b", 0)).toThrow(/attempt/);
  });
  it("tool registry partitions builtin names", () => {
    expect(validateBuiltInToolRegistry()).toEqual([]);
    expect(new Set([...CLIENT_TOOLS_IMPLS, ...SERVER_TOOLS_IMPLS]).size).toBe(
      Object.values(BuiltInToolNames).length - 2,
    );
  });
});
