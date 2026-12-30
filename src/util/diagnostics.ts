export interface ProblemDiagnostic {
  source: "Type" | "Lint" | "Tool" | "CSP" | "Console" | "Runtime";
  severity: "error" | "warning" | "info";
  message: string;
  file?: string;
  line?: number;
  column?: number;
  detail?: string;
}

export function reportDiagnostic(diagnostic: ProblemDiagnostic) {
  if (typeof window === "undefined" || window.parent === window) return;
  try {
    window.parent.postMessage(
      { type: "akho/diagnostic", diagnostic },
      window.location.origin,
    );
  } catch {
    return;
  }
}

function textOf(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

let installed = false;

export function installDiagnosticReporter() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    reportDiagnostic({
      source: "Runtime",
      severity: "error",
      message: event.message || "Runtime error",
      file: event.filename || undefined,
      line: event.lineno || undefined,
      column: event.colno || undefined,
      detail: event.error ? textOf(event.error) : undefined,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportDiagnostic({
      source: "Runtime",
      severity: "error",
      message: `Unhandled rejection: ${textOf(event.reason).slice(0, 500)}`,
      detail: textOf(event.reason),
    });
  });
  document.addEventListener("securitypolicyviolation", (event) => {
    reportDiagnostic({
      source: "CSP",
      severity: "error",
      message: `CSP violation: ${event.violatedDirective} blocked ${event.blockedURI || "inline"}`,
      file: event.sourceFile || undefined,
      line: event.lineNumber || undefined,
      column: event.columnNumber || undefined,
      detail: event.originalPolicy,
    });
  });
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      reportDiagnostic({
        source: "Console",
        severity: level === "error" ? "error" : "warning",
        message: args.map(textOf).join(" ").slice(0, 500),
        detail: args.map(textOf).join("\n"),
      });
      original(...args);
    };
  }
}
