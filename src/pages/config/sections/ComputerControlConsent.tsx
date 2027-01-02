import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button";

export function ComputerControlConsent({
  capability,
}: {
  capability: boolean;
}) {
  const [state, setState] = useState<"off" | "consented" | "expired">("off");
  useEffect(() => {
    if (!capability) setState("off");
  }, [capability]);
  return (
    <section aria-label="Computer control consent">
      <h3 className="m-0 text-base font-semibold">Computer control</h3>
      {!capability ? (
        <p role="status" className="mb-0 mt-2 text-description">
          Unavailable: backend computer_control capability is not advertised.
          Consent cannot be granted and control stays off.
        </p>
      ) : state === "consented" ? (
        <>
          <p role="status" className="mb-2 mt-2">
            Consent recorded for this session. Backend lease is still required
            before any control action.
          </p>
          <Button variant="outline" onClick={() => setState("expired")}>
            Stop computer control
          </Button>
        </>
      ) : (
        <>
          <p role="status" className="mb-2 mt-2">
            {state === "expired"
              ? "Consent stopped or expired. Control is off."
              : "Control is off. Explicit consent is required."}
          </p>
          <Button variant="outline" onClick={() => setState("consented")}>
            Consent to computer control
          </Button>
        </>
      )}
    </section>
  );
}
