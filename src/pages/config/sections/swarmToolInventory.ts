export interface SwarmToolInventory {
  isSwarm: boolean;
  delegateTask: boolean;
  spawnAgentTask: boolean;
  spawnDisabledReason?: string;
  autoLabel: string;
}

export function swarmToolInventory(
  serverName: string,
  toolNames: string[],
  permissionMode: string,
  connected: boolean,
): SwarmToolInventory {
  const isSwarm = /swarm/i.test(serverName);
  const spawnAgentTask = toolNames.includes("spawn_agent_task");
  return {
    isSwarm,
    delegateTask: toolNames.includes("delegate_task"),
    spawnAgentTask,
    spawnDisabledReason:
      isSwarm && !spawnAgentTask
        ? connected
          ? "spawn_agent_task disabled: not exposed by this server, agent spawn surface unavailable"
          : "spawn_agent_task disabled: server not connected, inventory unknown"
        : undefined,
    autoLabel:
      permissionMode === "autonomous"
        ? "Autonomous: Auto, no Ask prompts for allowed tools"
        : `Permission mode ${permissionMode}: per-tool Auto/Ask/Off policy applies`,
  };
}
