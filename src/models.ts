import { AIModelError, ConfigurationError } from "./errors";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { gateway, type LanguageModel } from "ai";
import { wrapAISDKModel } from "axiom/ai";
import { type AIGateway, DEFAULT_GATEWAY, getConfig } from "./config";
import { isAxiomEnabled } from "./instrumentation";

function wrapModel(model: LanguageModel): LanguageModel {
  return isAxiomEnabled() ? wrapAISDKModel(model) : model;
}

let _google: ReturnType<typeof createGoogleGenerativeAI> | null = null;
let _anthropic: ReturnType<typeof createAnthropic> | null = null;
let _openai: ReturnType<typeof createOpenAI> | null = null;
let _openrouter: ReturnType<typeof createOpenRouter> | null = null;
let _opencodezen: ReturnType<typeof createOpenAI> | null = null;
let _cloudflareGoogle: ReturnType<typeof createGoogleGenerativeAI> | null = null;
let _cloudflareAnthropic: ReturnType<typeof createAnthropic> | null = null;

function getGoogleProvider() {
  if (!_google) {
    if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
      throw new ConfigurationError(
        "GOOGLE_GENERATIVE_AI_API_KEY isn't set. Add it to your environment (for example: export GOOGLE_GENERATIVE_AI_API_KEY=your_key), or use a gateway: configure({ ai: { gateway: 'vercel' } }) with AI_GATEWAY_API_KEY, configure({ ai: { gateway: 'openrouter' } }) with OPENROUTER_API_KEY, or configure({ ai: { gateway: 'cloudflare' } }) with CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_GATEWAY, GOOGLE_GENERATIVE_AI_API_KEY, and CLOUDFLARE_AI_GATEWAY_API_KEY. See .env.example for reference.",
      );
    }
    _google = createGoogleGenerativeAI({
      apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    });
  }
  return _google;
}

function getAnthropicProvider() {
  if (!_anthropic) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new ConfigurationError(
        "ANTHROPIC_API_KEY isn't set. Add it to your environment (for example: export ANTHROPIC_API_KEY=your_key), or use a gateway: configure({ ai: { gateway: 'vercel' } }) with AI_GATEWAY_API_KEY, configure({ ai: { gateway: 'openrouter' } }) with OPENROUTER_API_KEY, or configure({ ai: { gateway: 'cloudflare' } }) with CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_GATEWAY, ANTHROPIC_API_KEY, and CLOUDFLARE_AI_GATEWAY_API_KEY. See .env.example for reference.",
      );
    }
    _anthropic = createAnthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
  }
  return _anthropic;
}

function getOpenAIProvider() {
  if (!_openai) {
    if (!process.env.OPENAI_API_KEY) {
      throw new ConfigurationError(
        "OPENAI_API_KEY isn't set. Add it to your environment (for example: export OPENAI_API_KEY=your_key), or use a gateway by calling configure({ ai: { gateway: 'vercel' } }) with AI_GATEWAY_API_KEY, or configure({ ai: { gateway: 'openrouter' } }) with OPENROUTER_API_KEY. See .env.example for reference.",
      );
    }
    _openai = createOpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  return _openai;
}

function getOpenRouterProvider() {
  if (!_openrouter) {
    if (!process.env.OPENROUTER_API_KEY) {
      throw new ConfigurationError(
        "OPENROUTER_API_KEY isn't set. Add it to your environment (for example: export OPENROUTER_API_KEY=your_key). See .env.example for reference.",
      );
    }
    _openrouter = createOpenRouter({
      apiKey: process.env.OPENROUTER_API_KEY,
    });
  }
  return _openrouter;
}

function getOpenCodeZenProvider() {
  if (!_opencodezen) {
    if (!process.env.OPENCODEZEN_API_KEY) {
      throw new ConfigurationError(
        "OPENCODEZEN_API_KEY isn't set. Add it to your environment (for example: export OPENCODEZEN_API_KEY=your_key). See .env.example for reference.",
      );
    }
    _opencodezen = createOpenAI({
      baseURL: "https://opencode.ai/zen/v1",
      apiKey: process.env.OPENCODEZEN_API_KEY,
    });
  }
  return _opencodezen;
}

/**
 * 构建每个供应商的 Cloudflare AI Gateway 基础 URL 和可选的
 * `cf-aig-authorization` 请求头。这里使用 Cloudflare 原生供应商路径
 * （而不是 Unified/OpenAI兼容端点），以确保供应商特有字段（尤其是
 * 思考模型中的 Gemini `thought_signature`）原样透传。
 *
 * @see https://developers.cloudflare.com/ai-gateway/usage/providers/google-ai-studio/
 * @see https://developers.cloudflare.com/ai-gateway/usage/providers/anthropic/
 */
function getCloudflareGatewayConfig(providerPath: string): {
  baseURL: string;
  headers?: Record<string, string>;
} {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const gatewayName = process.env.CLOUDFLARE_AI_GATEWAY;
  if (!accountId || !gatewayName) {
    throw new ConfigurationError(
      "Cloudflare AI Gateway requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_GATEWAY (gateway name). You must also set the upstream provider key (GOOGLE_GENERATIVE_AI_API_KEY and/or ANTHROPIC_API_KEY). If the gateway is authenticated, also set CLOUDFLARE_AI_GATEWAY_API_KEY. See .env.example for reference.",
    );
  }
  const cfAigToken = process.env.CLOUDFLARE_AI_GATEWAY_API_KEY;
  return {
    baseURL: `https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayName}/${providerPath}`,
    headers: cfAigToken ? { "cf-aig-authorization": `Bearer ${cfAigToken}` } : undefined,
  };
}

function getCloudflareGoogleProvider() {
  if (!_cloudflareGoogle) {
    if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
      throw new ConfigurationError(
        "GOOGLE_GENERATIVE_AI_API_KEY isn't set. Cloudflare AI Gateway proxies requests to Google AI Studio and requires your Google API key. Add GOOGLE_GENERATIVE_AI_API_KEY to your environment.",
      );
    }
    const { baseURL, headers } = getCloudflareGatewayConfig("google-ai-studio/v1beta");
    _cloudflareGoogle = createGoogleGenerativeAI({
      apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      baseURL,
      headers,
    });
  }
  return _cloudflareGoogle;
}

function getCloudflareAnthropicProvider() {
  if (!_cloudflareAnthropic) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new ConfigurationError(
        "ANTHROPIC_API_KEY isn't set. Cloudflare AI Gateway proxies requests to Anthropic and requires your Anthropic API key. Add ANTHROPIC_API_KEY to your environment.",
      );
    }
    const { baseURL, headers } = getCloudflareGatewayConfig("anthropic/v1");
    _cloudflareAnthropic = createAnthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      baseURL,
      headers,
    });
  }
  return _cloudflareAnthropic;
}

/**
 * 将规范模型名称映射到 Google/Anthropic 直接 API 名称。
 * 仅当网关名称与供应商名称不同时需要此映射。
 * 供应商重命名或正式发布模型时，请在此处新增条目。
 */
const MODEL_DIRECT_ALIASES: Record<string, string> = {
  "gemini-3-flash": "gemini-3-flash-preview",
  "claude-sonnet-4.6": "claude-sonnet-4-6",
  "claude-haiku-4.5": "claude-haiku-4-5",
};

function resolveDirectModelName(modelName: string): string {
  return MODEL_DIRECT_ALIASES[modelName] ?? modelName;
}

/**
 * 将规范模型 ID（provider/model）映射到 OpenRouter 模型 ID。
 * OpenRouter 使用自己的命名；与规范 ID 不同时，请在此处新增条目。
 */
const OPENROUTER_MODEL_ALIASES: Record<string, string> = {
  "google/gemini-3-flash": "google/gemini-3-flash-preview",
};

function resolveOpenRouterModelId(modelId: string): string {
  return OPENROUTER_MODEL_ALIASES[modelId] ?? modelId;
}

/**
 * 将规范模型 ID（provider/model）映射到 OpenCode Zen 模型 ID。
 * Zen 会移除供应商前缀，并对部分模型使用自己的命名。
 */
const OPENCODEZEN_MODEL_ALIASES: Record<string, string> = {
  "google/gemini-3.1-pro-preview": "gemini-3.1-pro",
  "anthropic/claude-haiku-4.5": "claude-haiku-4-5",
  "anthropic/claude-haiku-4-5": "claude-haiku-4-5",
  "anthropic/claude-sonnet-4.6": "claude-sonnet-4-6",
  "anthropic/claude-sonnet-4-6": "claude-sonnet-4-6",
  "anthropic/claude-opus-4.7": "claude-opus-4-7",
  "anthropic/claude-opus-4-7": "claude-opus-4-7",
};

function resolveOpenCodeZenModelId(modelId: string): string {
  if (OPENCODEZEN_MODEL_ALIASES[modelId]) {
    return OPENCODEZEN_MODEL_ALIASES[modelId];
  }
  // 去除供应商前缀："google/gemini-3-flash" → "gemini-3-flash"
  const slashIndex = modelId.indexOf("/");
  return slashIndex !== -1 ? modelId.slice(slashIndex + 1) : modelId;
}

/**
 * 将规范模型 ID解析为使用 Axiom 埋点封装的 LanguageModel 实例。
 * 输入格式："provider/model-name"（例如 "google/gemini-3-flash"）
 *
 * 用户始终使用规范模型 ID（网关风格）。使用直连供应商时，
 * 模型名称会自动映射为供应商对应名称
 * （例如 Google 直接 API 将 "gemini-3-flash" 映射为 "gemini-3-flash-preview"）。
 *
 * gateway 为 "vercel" 时，直接通过 Vercel AI Gateway 路由。
 * gateway 为 "openrouter" 时，通过 OpenRouter 路由。
 * gateway 为 "cloudflare" 时，通过 Cloudflare AI Gateway 的供应商原生路径
 * （google-ai-studio、anthropic）路由，以确保 Gemini 的 thought_signature 等供应商字段原样透传。
 * gateway 为 "none" 时，创建直连供应商实例并解析别名；默认使用 OpenRouter。
 * 启用 Axiom 时，所有路径都会使用 wrapAISDKModel 包装模型以进行追踪。
 *
 * @param modelId - 规范模型 ID，例如 "google/gemini-3-flash"。
 * @param gatewayOverride - 本次调用可选的解析网关。未设置时，
 *   falls back to the global `configure()` value. Pass this when a per-step or
 *   per-call `ai` override changes the gateway for a single resolution.
 */
export function resolveModel(modelId: string, gatewayOverride?: AIGateway): LanguageModel {
  const gatewayConfig = gatewayOverride ?? getConfig().ai?.gateway ?? DEFAULT_GATEWAY;

  if (gatewayConfig === "vercel") {
    if (!process.env.AI_GATEWAY_API_KEY) {
      throw new ConfigurationError(
        "AI_GATEWAY_API_KEY isn't set. To use the Vercel AI Gateway, add AI_GATEWAY_API_KEY to your environment. If you'd rather use direct provider keys, call configure({ ai: { gateway: 'none' } }) and set GOOGLE_GENERATIVE_AI_API_KEY and/or ANTHROPIC_API_KEY.",
      );
    }
    return wrapModel(gateway(modelId));
  }

  if (gatewayConfig === "openrouter") {
    return wrapModel(getOpenRouterProvider()(resolveOpenRouterModelId(modelId)));
  }

  if (gatewayConfig === "opencodezen") {
    return wrapModel(getOpenCodeZenProvider()(resolveOpenCodeZenModelId(modelId)));
  }

  const [provider, ...rest] = modelId.split("/");
  const modelName = rest.join("/");

  if (gatewayConfig === "cloudflare") {
    switch (provider) {
      case "google":
        return wrapModel(getCloudflareGoogleProvider()(resolveDirectModelName(modelName)));
      case "anthropic":
        return wrapModel(getCloudflareAnthropicProvider()(resolveDirectModelName(modelName)));
      default:
        throw new AIModelError(
          `Cloudflare AI Gateway routing is not configured for provider: ${provider}`,
        );
    }
  }

  switch (provider) {
    case "google":
      return wrapModel(getGoogleProvider()(resolveDirectModelName(modelName)));
    case "anthropic":
      return wrapModel(getAnthropicProvider()(resolveDirectModelName(modelName)));
    case "openai":
      return wrapModel(getOpenAIProvider()(resolveDirectModelName(modelName)));
    default:
      throw new AIModelError(`Unknown AI provider: ${provider}`);
  }
}
