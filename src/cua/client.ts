import OpenAI from "openai";
import { ConfigurationError } from "../errors";
import type { AIGateway } from "../config";

let _client: OpenAI | null = null;

/**
 * 为 CUA 模式返回延迟初始化的 OpenAI 单例客户端。
 *
 * CUA 需要直接访问 OpenAI（Responses API + 内置 `computer` 工具）。
 * 缺少 OPENAI_API_KEY，或本次解析出的网关不是 "none" 时抛出 ConfigurationError
 * （非 "none" 网关会通过代理路由，而代理不公开 Responses API）。
 *
 * @param gateway - 本次调用解析出的网关（默认为 "none"）。
 *   应传入步骤级或调用级的解析结果，而不是全局网关；这样才能支持
 *   混合运行，例如全局网关为 `openrouter`，但某一步通过 `gateway: "none"` 进入 CUA。
 */
export function getOpenAIClient(gateway: AIGateway = "none"): OpenAI {
  if (gateway !== "none") {
    throw new ConfigurationError(
      `CUA mode requires gateway: "none" (got "${gateway}"). ` +
        `The OpenAI Responses API computer tool is only available on direct OpenAI access. ` +
        `Set ai: { mode: "cua", gateway: "none" } (per-step or via configure()) and provide OPENAI_API_KEY.`,
    );
  }
  if (!process.env.OPENAI_API_KEY) {
    throw new ConfigurationError(
      "OPENAI_API_KEY isn't set. CUA mode uses OpenAI's Responses API — add OPENAI_API_KEY to your environment.",
    );
  }
  if (!_client) {
    _client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _client;
}

/** @internal 重置客户端单例，仅用于测试。 */
export function resetOpenAIClient() {
  _client = null;
}
