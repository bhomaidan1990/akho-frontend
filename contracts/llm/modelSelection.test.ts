import { describe, expect, it } from "vitest";
import {
  cleanModelLabel,
  isPlaceholderModelAlias,
  modelDisplayName,
  modelIdentityKey,
  instanceIdentityKey,
  isLegacyModelAlias,
  modelSelectionKey,
  resolveModelSelection,
} from "./modelSelection";

describe("model identity", () => {
  it("detects and cleans placeholder aliases", () => {
    expect(isPlaceholderModelAlias("fleet-a")).toBe(true);
    expect(isPlaceholderModelAlias("Fleet_B")).toBe(true);
    expect(isPlaceholderModelAlias("qwen3-coder")).toBe(false);
    expect(cleanModelLabel("fleet-a")).toBeUndefined();
    expect(cleanModelLabel("fleet-b (SSH: gpu-box)")).toBe("SSH gpu-box");
    expect(cleanModelLabel("fleet-a/qwen-30b")).toBe("qwen-30b");
  });

  it("derives meaningful identity from live metadata", () => {
    const name = modelDisplayName(
      {
        title: "fleet-a",
        model: "fleet-a",
        provider: "llama.cpp",
        origin: "local",
        architecture: "qwen3moe",
        parameterSize: "30B-A3B",
        quantization: "q3_k_xl",
        effectiveContextLength: 32768,
      },
      { includeOrigin: true },
    );
    expect(name).toContain("qwen3moe");
    expect(name).toContain("30B-A3B");
    expect(name).toContain("Q3_K_XL");
    expect(name).toContain("ctx 32K");
    expect(name).toContain("Local");
    expect(name.toLowerCase()).not.toContain("fleet-a");
  });

  it("uses meaningful model name when title is a placeholder", () => {
    const name = modelDisplayName(
      {
        title: "fleet-b",
        model: "models/Qwen3-Coder-30B-A3B-UD-Q3_K_XL.gguf",
        origin: "ssh",
        originName: "gpu-box",
        contextLength: 131072,
      },
      { includeOrigin: true },
    );
    expect(name).toContain("Qwen3-Coder-30B-A3B-UD-Q3_K_XL");
    expect(name).toContain("SSH gpu-box");
    expect(name.toLowerCase()).not.toContain("fleet-b");
  });

  it("keeps a meaningful title unchanged without metadata", () => {
    expect(
      modelDisplayName({ title: "My Model", model: "my-model", origin: "local" }),
    ).toBe("My Model");
  });

  it("distinguishes duplicate instances generically without stable id", () => {
    const first = {
      title: "fleet-a",
      model: "stable-1",
      architecture: "arch-x",
      parameterSize: "8B",
      origin: "local" as const,
    };
    const second = { ...first, model: "stable-2" };
    const peers = [first, second];
    expect(modelDisplayName(first, { peers })).toContain("instance 1");
    expect(modelDisplayName(second, { peers })).toContain("instance 2");
    expect(modelDisplayName(first, { peers })).not.toContain("stable-1");
  });

  it("persists stable model id instead of placeholder title", () => {
    expect(
      modelSelectionKey({ title: "fleet-a", model: "stable-1", origin: "local" }),
    ).toBe("stable-1");
    expect(
      modelSelectionKey({ title: "My Model", model: "my-model", origin: "local" }),
    ).toBe("My Model");
  });

  it("migrates persisted placeholder selection to the live model", () => {
    const models = [
      { title: "Arch X 8B", model: "fleet-a", origin: "local" as const },
      {
        title: "Arch Y 14B",
        model: "stable-y",
        origin: "ssh" as const,
        originName: "gpu-box",
      },
    ];
    expect(resolveModelSelection(models, "fleet-a")?.title).toBe("Arch X 8B");
    expect(resolveModelSelection(models, "ssh:gpu-box:fleet-b")?.title).toBe(
      "Arch Y 14B",
    );
    expect(resolveModelSelection(models, "Arch Y 14B")?.model).toBe("stable-y");
  });

  it("displays replica context device and machine from live slug, slug hidden", () => {
    const first = {
      title: "lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-r1",
      model: "lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-r1",
      origin: "local" as const,
    };
    const second = {
      title: "LFM2.5 1.2B Instruct Q4_K_M",
      model: "lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-r2",
      origin: "ssh" as const,
      originName: "gpu-box",
    };
    const peers = [first, second];
    expect(modelDisplayName(first, { peers, includeOrigin: true })).toBe(
      "LFM2.5 1.2B Instruct Q4_K_M · ctx 32K · replica 1 · CUDA0 · Local",
    );
    expect(modelDisplayName(second, { peers, includeOrigin: true })).toBe(
      "LFM2.5 1.2B Instruct Q4_K_M · ctx 32K · replica 2 · CUDA0 · SSH gpu-box",
    );
  });

  it("migrates fleet-a and fleet-b to replica slugs", () => {
    const models = [
      {
        title: "LFM2.5 1.2B Instruct Q4_K_M",
        model: "lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-r2",
        origin: "local" as const,
      },
      {
        title: "LFM2.5 1.2B Instruct Q4_K_M",
        model: "lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-r1",
        origin: "local" as const,
      },
    ];
    expect(resolveModelSelection(models, "fleet-a")?.model).toContain("-r1");
    expect(resolveModelSelection(models, "fleet-b")?.model).toContain("-r2");
  });

  it("never resolves an SSH selection to local or another SSH machine", () => {
    const local = { title: "Same", model: "same:latest", origin: "local" as const };
    const other = { title: "Same", model: "same:latest", origin: "ssh" as const, originName: "other-box" };
    expect(resolveModelSelection([local, other], "ssh:gpu-box:same:latest")).toBeUndefined();
    expect(resolveModelSelection([local, other], "ssh:gpu-box:fleet-b")).toBeUndefined();
  });

  it("distinguishes same model instances by endpoint identity", () => {
    const first = { title: "Same", model: "same", origin: "ssh" as const, originName: "gpu-box", apiBase: "http://127.0.0.1:41001/v1" };
    const second = { ...first, apiBase: "http://127.0.0.1:41002/v1" };
    expect(modelSelectionKey(first)).toBe(modelSelectionKey(second));
    expect(modelIdentityKey(first)).not.toBe(modelIdentityKey(second));
    expect(resolveModelSelection([first, second], modelIdentityKey(second))).toBe(second);
    expect(resolveModelSelection([first, second], modelSelectionKey(second))).toBeUndefined();
    const localFirst = { title: "Same", model: "same", origin: "local" as const, apiBase: "http://127.0.0.1:42001/v1" };
    const localSecond = { ...localFirst, apiBase: "http://127.0.0.1:42002/v1" };
    expect(modelIdentityKey(localFirst)).not.toBe(modelIdentityKey(localSecond));
    expect(resolveModelSelection([localFirst, localSecond], modelIdentityKey(localSecond))).toBe(localSecond);
  });
});

describe("endpoint plus Instance UUID identity", () => {
  const before = {
    title: "openai-local",
    displayName: "Qwen Coder",
    slug: "qwen-coder-old",
    model: "qwen-coder-old",
    endpoint: "http://127.0.0.1:8888/v1/",
    instanceUuid: "uuid-1",
    origin: "local" as const,
  };
  const renamed = {
    ...before,
    title: "Renamed",
    displayName: "Qwen Coder Renamed",
    slug: "qwen-coder-new",
    model: "qwen-coder-new",
  };

  it("keeps selection across slug rename for same endpoint and UUID", () => {
    expect(modelSelectionKey(before)).toBe(modelSelectionKey(renamed));
    expect(instanceIdentityKey(before)).toBe(modelSelectionKey(renamed));
    expect(resolveModelSelection([renamed], modelSelectionKey(before))).toBe(renamed);
  });

  it("parses instance_uuid and instanceId variants generically", () => {
    const a = { model: "x", apiBase: "http://h:1/v1", instance_uuid: "u1" };
    const b = { model: "y", endpoint: "http://h:1/v1", instanceId: "u1" };
    expect(modelSelectionKey(a)).toBe(modelSelectionKey(b));
  });

  it("shows display name plus slug and drops legacy alias", () => {
    expect(isLegacyModelAlias("openai-local")).toBe(true);
    expect(modelDisplayName(renamed)).toBe("Qwen Coder Renamed \u00b7 qwen-coder-new");
    expect(modelDisplayName(before)).not.toContain("openai-local");
  });


  it("shows display name plus slug when slug is only the model id", () => {
    const { slug: _slug, ...noSlugField } = renamed;
    expect(modelDisplayName(noSlugField)).toBe(
      "Qwen Coder Renamed · qwen-coder-new",
    );
  });

  it("stale pre-rename slug key does not resolve to the renamed model", () => {
    expect(resolveModelSelection([renamed], "qwen-coder-old")).toBeUndefined();
    expect(
      resolveModelSelection([renamed], modelSelectionKey(before)),
    ).toBe(renamed);
  });

  it("tolerates slug-only persisted key only when unambiguous", () => {
    expect(resolveModelSelection([renamed], "qwen-coder-new")).toBe(renamed);
    const twin = { ...renamed, instanceUuid: "uuid-2" };
    expect(resolveModelSelection([renamed, twin], "qwen-coder-new")).toBeUndefined();
    expect(resolveModelSelection([renamed, twin], modelSelectionKey(twin))).toBe(twin);
  });
});
