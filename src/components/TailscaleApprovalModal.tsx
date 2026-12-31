import { useEffect, useRef, useState } from "react";

const activeApprovalUrls = new Set<string>();
const dismissedApprovalUrls = new Set<string>();
const approvalListeners = new Set<() => void>();

function notifyApprovalListeners() {
  approvalListeners.forEach((listener) => listener());
}

export function validatedTailscaleApprovalUrl(
  text?: string | null,
): string | undefined {
  if (!text) {
    return undefined;
  }
  const match = text.match(/https:\/\/[^\s"'<>]+/);
  if (!match) {
    return undefined;
  }
  const candidate = match[0].replace(/[.,)\]]+$/, "");
  try {
    const url = new URL(candidate);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "login.tailscale.com" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      !/^\/a\/[A-Za-z0-9_-]{1,256}$/.test(url.pathname)
    ) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

export function TailscaleApprovalModal({
  machineLabel,
  approvalUrl,
  detail,
  expiresAt,
  onDismiss,
  onRetry,
  retrying,
}: {
  machineLabel: string;
  approvalUrl?: string;
  detail?: string;
  expiresAt?: number;
  onDismiss: () => void;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const url = validatedTailscaleApprovalUrl(approvalUrl);
  const openRef = useRef<HTMLAnchorElement>(null);
  const [, setApprovalTick] = useState(0);
  const [claimedUrl, setClaimedUrl] = useState<string>();
  const dismiss = () => {
    if (url) {
      dismissedApprovalUrls.add(url);
      notifyApprovalListeners();
    }
    onDismiss();
  };

  useEffect(() => {
    const listener = () => setApprovalTick((tick) => tick + 1);
    approvalListeners.add(listener);
    return () => {
      approvalListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!url || activeApprovalUrls.has(url) || dismissedApprovalUrls.has(url)) {
      setClaimedUrl(undefined);
      return;
    }
    activeApprovalUrls.add(url);
    setClaimedUrl(url);
    return () => {
      activeApprovalUrls.delete(url);
    };
  }, [url]);

  useEffect(() => {
    if (!url || claimedUrl !== url) {
      return;
    }
    openRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!url || claimedUrl !== url || dismissedApprovalUrls.has(url)) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[300000] flex items-center justify-center bg-black/50 p-4"
      data-testid="tailscale-approval-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          dismiss();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tailscale-approval-title"
        aria-describedby="tailscale-approval-detail"
        data-testid="tailscale-approval-modal"
        className="w-full max-w-md rounded-lg border border-yellow-400/70 bg-vsc-input-background p-4 text-foreground shadow-xl"
      >
        <h2 id="tailscale-approval-title" className="text-base font-semibold">
          Tailscale approval needed
        </h2>
        <p id="tailscale-approval-detail" className="mt-2 text-sm">
          {machineLabel} is waiting for Tailscale check approval. Open the
          approval page, approve this connection, then retry.
        </p>
        {detail && <p className="mt-1 text-xs text-description">{detail}</p>}
        {expiresAt !== undefined && (
          <p className="mt-1 text-xs text-description">
            Approval expires {new Date(expiresAt).toLocaleString()}
            {expiresAt <= Date.now() ? " (expired)" : ""}
          </p>
        )}
        <p className="mt-2 break-all text-xs text-description">{url}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <a
            ref={openRef}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="rounded border border-yellow-400/70 px-3 py-1.5 text-sm font-semibold text-yellow-300 underline"
          >
            Open Tailscale approval
          </a>
          {onRetry && (
            <button
              type="button"
              disabled={retrying}
              onClick={onRetry}
              className="rounded border border-border bg-transparent px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
            >
              {retrying ? "Retrying" : "Retry connection"}
            </button>
          )}
          <button
            type="button"
            onClick={dismiss}
            className="rounded border border-border bg-transparent px-3 py-1.5 text-sm text-foreground"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
