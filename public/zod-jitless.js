// Loaded before the module bundle in index.html. Zod reads
// globalThis.__zod_globalConfig when its core module initializes;
// setting jitless here, before any schema parse, stops its
// allowsEval probe (new Function) from violating the chat CSP
// script-src 'self'. chatCsp.ts also calls config({jitless:true}).
globalThis.__zod_globalConfig = { jitless: true };
