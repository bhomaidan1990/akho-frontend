import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button";
import type {
  ComputerControlConsentRequest,
  ComputerControlConsentResult,
} from "../../../context/IdeMessenger";

export type ComputerConsentClient = (
  request: ComputerControlConsentRequest,
) => Promise<ComputerControlConsentResult>;

export function ComputerControlConsent({
  capability,
  sessionId,
  client,
}: {
  capability: boolean;
  sessionId: string;
  client?: ComputerConsentClient;
}) {
  const [state, setState] = useState<"off" | "consented" | "expired" | "error">(
    "off",
  );
  const [lease, setLease] = useState<ComputerControlConsentResult | null>(null);
  useEffect(() => {
    if (!capability) {
      setState("off");
      setLease(null);
    }
  }, [capability, sessionId]);
  useEffect(() => {
    if (!lease?.expiresAt) return;
    const delay = lease.expiresAt - Date.now();
    if (delay <= 0) {
      setState("expired");
      setLease(null);
      return;
    }
    const timer = setTimeout(() => {
      setState("expired");
      setLease(null);
    }, delay);
    return () => clearTimeout(timer);
  }, [lease]);
  const call = async (action: "grant" | "revoke") => {
    if (!capability || !client || !sessionId) {
      setState("error");
      setLease(null);
      return;
    }
    try {
      const result = await client({
        action,
        sessionId,
        capability: "computer_control",
      });
      const valid =
        result.sessionId === sessionId &&
        result.capability === "computer_control" &&
        (action === "revoke"
          ? !result.consented
          : result.consented &&
            !!result.leaseId &&
            !!result.expiresAt &&
            result.expiresAt > Date.now());
      if (!valid) throw new Error("invalid backend consent");
      setLease(action === "grant" ? result : null);
      setState(action === "grant" ? "consented" : "expired");
    } catch {
      setLease(null);
      setState("error");
    }
  };
  return (
    <section aria-label="Computer control consent">
      <h3 className="m-0 text-base font-semibold">Computer control</h3>
      {!capability ? (
        <p role="status" className="mb-0 mt-2 text-description">
          Unavailable: backend computer_control capability is not advertised.
          Consent cannot be granted and control stays off.
        </p>
      ) : state === "consented" && lease ? (
        <>
          <p role="status" className="mb-2 mt-2">
            Backend consent and lease {lease.leaseId} active for this session
            until {new Date(lease.expiresAt!).toLocaleTimeString()}.
          </p>
          <Button variant="outline" onClick={() => void call("revoke")}>
            Stop computer control
          </Button>
        </>
      ) : (
        <>
          <p role="status" className="mb-2 mt-2">
            {state === "error"
              ? "Backend consent unavailable or invalid. Control is off."
              : state === "expired"
                ? "Consent stopped or expired. Control is off."
                : "Control is off. Backend consent and lease are required."}
          </p>
          <Button variant="outline" onClick={() => void call("grant")}>
            Consent to computer control
          </Button>
        </>
      )}
    </section>
  );
}
