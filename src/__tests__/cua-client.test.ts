import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { configure, resetConfig } from "../config";
import { getOpenAIClient, resetOpenAIClient } from "../cua/client";
import { ConfigurationError } from "../errors";

describe("cua/client/getOpenAIClient", () => {
  const originalEnv = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    resetConfig();
    resetOpenAIClient();
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = originalEnv;
    }
  });

  it("throws ConfigurationError when gateway argument is not 'none'", () => {
    process.env.OPENAI_API_KEY = "sk-test";
    expect(() => getOpenAIClient("openrouter")).toThrow(ConfigurationError);
    expect(() => getOpenAIClient("openrouter")).toThrow(/gateway: "none"/);
  });

  it("throws ConfigurationError when OPENAI_API_KEY is missing", () => {
    delete process.env.OPENAI_API_KEY;
    expect(() => getOpenAIClient()).toThrow(ConfigurationError);
    expect(() => getOpenAIClient()).toThrow(/OPENAI_API_KEY/);
  });

  it("returns a client when gateway is 'none' and key is set", () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const client = getOpenAIClient("none");
    expect(client).toBeDefined();
    // 单例：第二次调用应返回相同实例。
    expect(getOpenAIClient("none")).toBe(client);
  });

  it("succeeds with gateway='none' even when global gateway is non-none (hybrid case)", () => {
    // 步骤级覆盖路径：全局网关为 openrouter，
    // 但 CUA 步骤将网关解析为 'none' 并显式传入。
    configure({ ai: { gateway: "openrouter" } });
    process.env.OPENAI_API_KEY = "sk-test";
    const client = getOpenAIClient("none");
    expect(client).toBeDefined();
  });
});
