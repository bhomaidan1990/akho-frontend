/** Only configuration that is authoritative for orchestration gates. */
export interface OrchestrationFeatureFlags {
  enableSubagentsPhaseA?: boolean;
  enableDecompositionPlanning?: boolean;
  enableParallelReadOnlyWorkers?: boolean;
  enableSubagentsPhaseB?: boolean;
  enableSubagentsPhaseBTestExecution?: boolean;
  enableSubagentsPhaseC?: boolean;
  subagentsMaxWorkers?: number;
  subagentsMaxWriters?: number;
}

export type OrchestrationCapabilityStatus =
  "enabled" | "disabled" | "requires" | "serial";

export interface OrchestrationCapabilityState {
  /** Whether the corresponding backend operation may be invoked. */
  active: boolean;
  status: OrchestrationCapabilityStatus;
  /** User-facing prerequisite or effect, also safe to surface on failure. */
  explanation: string;
}

export interface OrchestrationAvailability {
  researchWorkers: OrchestrationCapabilityState;
  writeWorkers: OrchestrationCapabilityState;
  researchPlanDecomposition: OrchestrationCapabilityState;
  writePlanDecomposition: OrchestrationCapabilityState;
  parallelResearchPlanSubtasks: OrchestrationCapabilityState;
  researchBatchWorkers: OrchestrationCapabilityState;
  asynchronousResearchLaunch: OrchestrationCapabilityState;
  runTrackingAndControl: OrchestrationCapabilityState;
  parallelWriters: OrchestrationCapabilityState;
  hostTestExecution: OrchestrationCapabilityState;
  /** Whole fleet: parallel research and writers, decomposition, tracking. */
  fleet: OrchestrationCapabilityState;
  researchWorkerLimit: number;
  writerLimit: number;
}

