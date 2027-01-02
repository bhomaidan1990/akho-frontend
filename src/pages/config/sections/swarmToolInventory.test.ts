import { describe, expect, it } from "vitest";
import { swarmToolInventory } from "./swarmToolInventory";

describe("swarmToolInventory", () => {
  it("names missing spawn_agent_task instead of silent 0/0", () => {
    const inventory = swarmToolInventory(
      "local-swarm-mcp",
      ["delegate_task"],
      "autonomous",
      true,
    );
    expect(inventory.delegateTask).toBe(true);
    expect(inventory.spawnAgentTask).toBe(false);
    expect(inventory.spawnDisabledReason).toContain("not exposed");
    expect(inventory.autoLabel).toContain("Auto, no Ask");
  });

  it("reports spawn present and non-autonomous policy", () => {
    const inventory = swarmToolInventory(
      "local-swarm-mcp",
      ["delegate_task", "spawn_agent_task"],
      "smart",
      true,
    );
    expect(inventory.spawnDisabledReason).toBeUndefined();
    expect(inventory.autoLabel).toContain("per-tool");
  });
});
