import { config } from "zod";

// Strict CSP (script-src 'self', no unsafe-eval): Zod must not probe
// eval with new Function (util.js allowsEval), it reports a CSP
// violation even though the throw is caught. jitless skips the probe
// and the JIT fast path. Imported first from main.tsx so it lands
// before any schema parse.
config({ jitless: true });

export const chatCsp = "script-src 'self'; object-src 'none'; base-uri 'self'";
