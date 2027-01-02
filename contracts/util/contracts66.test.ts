import { describe, expect, it } from "vitest";
import { inferResolvedUriFromRelativePath } from "./ideUtils";
import { redactSecrets } from "./errorReport";
import { sanitizeAssistantText } from "./messageContent";
import { findUriInDirs } from "./uri";
import { closestMcpToolName } from "../tools/mcpToolName";
import { FAIL_CLOSED_AUTONOMY_SETTINGS, resolveAutonomySettings } from "../tools/permissions/autonomyPolicy";
import { BuiltInToolNames, CLIENT_TOOLS_IMPLS, SERVER_TOOLS_IMPLS, validateBuiltInToolRegistry } from "../tools/builtIn";

describe("contracts66", () => {
  it("ambiguous basename fails closed", async () => {
    const ide: any = { getWorkspaceDirs: async () => ["file:///a", "file:///b"], fileExists: async () => true, getCurrentFile: async () => undefined };
    await expect(inferResolvedUriFromRelativePath("index.ts", ide)).rejects.toThrow(/ambiguous/);
    const none: any = { ...ide, fileExists: async () => false };
    await expect(inferResolvedUriFromRelativePath("new.ts", none)).rejects.toThrow(/ambiguous/);
  });
  it("redacts modern secrets and truncated key", () => {
    const s = redactSecrets("sk-proj-abcdefghijklmnop xapp-1-abcdefghij AccountKey=abcdefghijklmnop -----BEGIN PRIVATE KEY----- abcdef");
    expect(s).not.toMatch(/sk-proj|xapp-|AccountKey=abc|abcdef$/);
  });
  it("keeps prose JSON, strips real payload and marker fragments", () => {
    expect(sanitizeAssistantText('[TOOL_CALLS] {"name":"example"}')).toContain('"name":"example"');
    expect(sanitizeAssistantText('[TOOL_CALLS] {"name":"read_file","arguments":{}} done')).toBe(" done");
    expect(sanitizeAssistantText("CALLS]foo]hello [TOOL_CALL")).toBe("hello ");
  });
  it("longest root wins", () => {
    expect(findUriInDirs("file:///project-extra/src/a.ts", ["file:///project", "file:///project-extra"]).foundInDir).toBe("file:///project-extra");
    expect(findUriInDirs("file:///project/src/a.ts", ["file:///project-extra", "file:///project"]).relativePathOrBasename).toBe("src/a.ts");
  });
  it("single autonomy default and strict mcp suggestion", () => {
    expect(resolveAutonomySettings(undefined)).toEqual(FAIL_CLOSED_AUTONOMY_SETTINGS);
    expect(closestMcpToolName("ls", ["list"])).toBeUndefined();
    expect(closestMcpToolName("read_fil", ["read_file", "read_files"])).toBeUndefined();
  });
  it("tool registry partitions builtin names", () => {
    expect(validateBuiltInToolRegistry()).toEqual([]);
    expect(new Set([...CLIENT_TOOLS_IMPLS, ...SERVER_TOOLS_IMPLS]).size).toBe(Object.values(BuiltInToolNames).length - 2);
  });
});
