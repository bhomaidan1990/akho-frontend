const KEY = "continue.acknowledgedNoticeIds";
const SESSION_KEY = "continue.dismissedNoticeKeys";
const MAX = 100;

function readKeys(storage: Storage, key: string): string[] {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

export function acknowledgedNoticeIds(): string[] {
  return readKeys(localStorage, KEY);
}

export function isNoticeDismissedForSession(
  key: string | undefined,
): boolean {
  return !!key && readKeys(sessionStorage, SESSION_KEY).includes(key);
}

export function dismissNoticeForSession(key: string | undefined): void {
  if (!key || isNoticeDismissedForSession(key)) return;
  try {
    sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify(
        [...readKeys(sessionStorage, SESSION_KEY), key].slice(-MAX),
      ),
    );
  } catch {
    // Storage unavailable: the notice still dismisses now.
  }
}

export function isNoticeAcknowledged(id: string | undefined): boolean {
  return !!id && acknowledgedNoticeIds().includes(id);
}

export function acknowledgeNotice(id: string | undefined): void {
  if (!id || isNoticeAcknowledged(id)) return;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify([...acknowledgedNoticeIds(), id].slice(-MAX)),
    );
  } catch {
    // Storage unavailable: the notice still dismisses for this session.
  }
}
