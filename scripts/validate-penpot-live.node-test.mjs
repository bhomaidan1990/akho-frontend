import assert from "node:assert/strict";
import test from "node:test";
import { fetchPenpotFile, validatePenpotFile } from "./validate-penpot-live.mjs";

const registry = {
  approvedTargets: [
    {
      penpot: {
        boardId: "board-1",
        boardName: "01 Chat",
        fileId: "file-1",
        fileRevision: 90,
        pageId: "page-1",
        pageName: "05 Chat",
      },
    },
  ],
};
const file = {
  id: "file-1",
  revn: 91,
  data: {
    pagesIndex: {
      "page-1": {
        name: "05 Chat",
        objects: { "board-1": { name: "01 Chat", type: "frame" } },
      },
    },
  },
};

test("accepts a live file containing every approved board", () => {
  assert.deepEqual(validatePenpotFile(registry, file), []);
});

test("reports missing, renamed and stale boards", () => {
  const broken = structuredClone(file);
  broken.revn = 89;
  broken.data.pagesIndex["page-1"].objects["board-1"].name = "Renamed";
  const errors = validatePenpotFile(registry, broken);
  assert.equal(errors.length, 2);
  assert.match(errors.join(" "), /behind registry/);
  assert.match(errors.join(" "), /board name Renamed/);
  delete broken.data.pagesIndex["page-1"].objects["board-1"];
  assert.match(validatePenpotFile(registry, broken).join(" "), /board board-1 missing/);
});

test("fetch uses the Penpot RPC shape and token header", async () => {
  let seen;
  const result = await fetchPenpotFile({
    apiUrl: "http://localhost:9001/",
    token: "secret",
    fileId: "file-1",
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, json: async () => file };
    },
  });
  assert.equal(result.id, "file-1");
  assert.equal(seen.url, "http://localhost:9001/api/rpc/command/get-file");
  assert.equal(seen.init.headers.authorization, "Token secret");
  assert.deepEqual(JSON.parse(seen.init.body), { id: "file-1" });
});

test("rejects missing and invalid revisions", () => {
  const missing = structuredClone(file);
  delete missing.revn;
  assert.match(validatePenpotFile(registry, missing).join(" "), /missing or invalid/);
  const invalid = structuredClone(file);
  invalid.revn = "91";
  assert.match(validatePenpotFile(registry, invalid).join(" "), /missing or invalid/);
  const badRegistry = structuredClone(registry);
  delete badRegistry.approvedTargets[0].penpot.fileRevision;
  assert.match(validatePenpotFile(badRegistry, file).join(" "), /registry fileRevision missing is invalid/);
});
