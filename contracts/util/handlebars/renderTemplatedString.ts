export type TemplateHelper = (
  ...args: unknown[]
) => Promise<string> | string;

// Eval-free replacement for Handlebars.compile, which uses
// new Function and is blocked by the chat CSP (script-src 'self').
// Prompt templates only use simple placeholders: {{input}},
// {{{input}}}, {{helperName}} for registered helpers, and
// {{path/to/file}} for file contents. Unknown block syntax is
// left as literal text instead of being executed.
export async function renderTemplatedString(
  template: string,
  inputData: Record<string, string>,
  availableHelpers: Array<[string, TemplateHelper]>,
  readFile: (filepath: string) => Promise<string>,
  getUriFromPath: (path: string) => Promise<string | undefined>,
): Promise<string> {
  const helpers = new Map(availableHelpers ?? []);
  const pattern = /\{\{\{?\s*([^{}]+?)\s*\}\}\}?/g;
  let out = "";
  let last = 0;
  for (const match of template.matchAll(pattern)) {
    const name = match[1].trim();
    if (!name || name.startsWith("#") || name.startsWith("/") || name.startsWith("!")) {
      continue;
    }
    out += template.slice(last, match.index);
    last = match.index + match[0].length;
    if (name.toLowerCase() === "input" && "input" in inputData) {
      out += inputData.input;
    } else if (helpers.has(name)) {
      out += await helpers.get(name)!();
    } else if (name in inputData) {
      out += inputData[name];
    } else {
      try {
        const uri = await getUriFromPath(name);
        if (!uri) throw new Error(`File not found: ${name}`);
        out += await readFile(uri);
      } catch (e) {
        console.error(`Error reading file in prompt file ${name}:`, e);
        out += `[Error reading file "${name}"]`;
      }
    }
  }
  out += template.slice(last);
  return out;
}
