import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), model: vi.fn() }));
vi.mock("@openrouter/ai-sdk-provider", () => ({ createOpenRouter: mocks.create }));
import { resetConfig, resolveAI } from "../config";
import { resolveModel } from "../models";

describe("default OpenRouter routing", () => {
  beforeEach(() => { resetConfig(); });
  it("routes the default model through OpenRouter with a mocked provider", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "mock-key");
    mocks.model.mockReturnValue({ modelId: "mock-model" });
    mocks.create.mockReturnValue(mocks.model);
    try {
      expect(resolveAI().gateway).toBe("openrouter");
      resolveModel("google/gemini-3-flash");
      expect(mocks.create).toHaveBeenCalledWith({ apiKey: "mock-key" });
      expect(mocks.model).toHaveBeenCalledWith("google/gemini-3-flash-preview");
    } finally { vi.unstubAllEnvs(); }
  });
});
