import { describe, expect, it } from "vitest";
import fixtures from "../contracts/fixtures.json";
import protocol from "../contracts/protocol.json";

describe("backend contracts", () => {
  it("pins schema version and transport", () => {
    expect(protocol.schemaVersion).toBe(1);
    expect(protocol.transport.websocket).toBe("/ws?workspace=<id>");
    expect(protocol.messageTypes).toContain("llm/streamChat");
    expect(protocol.messageTypes).toContain("getIdeInfo");
  });

  it("fixtures match envelope shape", () => {
    for (const fixture of Object.values(fixtures)) {
      expect(fixture.messageType.length).toBeGreaterThan(0);
      expect(fixture.messageId.length).toBeGreaterThan(0);
      expect(fixture.schemaVersion).toBe(1);
    }
    expect(fixtures.hello.data.workspace.path).toBe("/workspace");
  });
});
