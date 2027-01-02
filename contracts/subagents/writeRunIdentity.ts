const HASH_SEEDS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35] as const;

function hashPart(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function phaseBWriteWorkerRunId(
  parentDispatchId: string,
  taskId: string,
  attempt = 1,
): string {
  if (
    typeof parentDispatchId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(parentDispatchId)
  ) {
    throw new Error("Write-worker parent dispatch id is invalid.");
  }
  if (
    typeof taskId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(taskId)
  ) {
    throw new Error("Write-worker task id is invalid.");
  }
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new Error("Write-worker attempt is invalid.");
  const tuple =
    attempt === 1
      ? `${parentDispatchId}\0${taskId}`
      : `${parentDispatchId}\0${taskId}\0attempt:${attempt}`;
  return `write-${HASH_SEEDS.map((seed) => hashPart(tuple, seed)).join("")}`;
}
