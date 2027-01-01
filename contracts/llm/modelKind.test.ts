import { describe, expect, it } from "vitest";
import { deriveModelKindClass } from "./modelKind";

describe("modelKind local providers", () => {
  it("classifies llamarack and llama-rack as local", () => {
    for (const provider of ["llamarack", "llama-rack", "Llama_Rack", "llama.cpp"]) {
      expect(deriveModelKindClass({ provider, nativeTools: true })).toBe(
        "local/native-tool",
      );
    }
  });

  it("explicit local origin wins over a private apiBase", () => {
    expect(
      deriveModelKindClass({
        provider: "llamarack",
        apiBase: "http://llamarack:8080/v1",
        origin: "local",
        nativeTools: true,
      }),
    ).toBe("local/native-tool");
  });
});
