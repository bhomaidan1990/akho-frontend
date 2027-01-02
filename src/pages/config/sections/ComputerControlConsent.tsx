import { useEffect, useRef, useState } from "react";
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
  const generation = useRef(0);
  const clientRef = useRef(client);
  clientRef.current = client;
  useEffect(() => {
    const current = ++generation.current;
    setState("off");
    setLease(null);
    if (!capability || !clientRef.current || !sessionId) return;
    void clientRef
      .current({ action: "status", sessionId, capability: "computer_control" })
      .then((result) => {
        if (generation.current !== current) return;
        if (
          result.consented &&
          result.sessionId === sessionId &&
          result.capability === "computer_control" &&
          result.leaseId &&
          result.expiresAt &&
          result.expiresAt > Date.now()
        ) {
          setLease(result);
          setState("consented");
        }
      })
      .catch(() => {
        if (generation.current === current) setState("error");
      });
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
    const requestSessionId =
      action === "revoke" && lease ? lease.sessionId : sessionId;
    const requestLeaseId = action === "revoke" ? lease?.leaseId : undefined;
    if (!capability || !client || !requestSessionId) {
      setState("error");
      setLease(null);
      return;
    }
    const current = generation.current;
    try {
      const result = await client({
        action,
        sessionId: requestSessionId,
        capability: "computer_control",
        ...(requestLeaseId ? { leaseId: requestLeaseId } : {}),
      });
      if (generation.current !== current) {
        if (action === "grant" && result.consented) {
          void client({
            action: "revoke",
            sessionId: requestSessionId,
            capability: "computer_control",
            ...(result.leaseId ? { leaseId: result.leaseId } : {}),
          }).catch(() => undefined);
        }
        return;
      }
      const valid =
        result.sessionId === requestSessionId &&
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
      if (generation.current !== current) return;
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
