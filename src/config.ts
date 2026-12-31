import { initTelemetry } from "./instrumentation";

export type EmailProvider = {
  /** 用于生成测试邮件的域名（例如 "emailsink.dev"） */
  domain: string;
  /**
   * 从邮件中提取内容的函数。
   * 调用时传入邮件地址以及描述提取目标的提示词。
   * 应返回提取出的字符串值。
   */
  extractContent: (params: { email: string; prompt: string }) => Promise<string>;
};

export type AIGateway = "vercel" | "openrouter" | "opencodezen" | "cloudflare" | "none";
export const DEFAULT_GATEWAY: AIGateway = "openrouter";

/**
 * 浏览器自动化的执行模式。
 * - "snapshot"（默认）：ARIA 无障碍快照 + aria-ref 定位器（适用于所有网关）。
 * - "cua"：使用内置 `computer` 工具的 OpenAI Responses API，以视觉和坐标为基础执行操作。
 *   需要 OPENAI_API_KEY 且 gateway 为 "none"。
 */
export type AIMode = "snapshot" | "cua";

export type ModelConfig = {
  /** 执行单个步骤使用的模型。默认值：google/gemini-3-flash */
  stepExecution?: string;
  /** 运行用户流程使用的模型（低算力）。默认值：google/gemini-3-flash-preview */
  userFlowLow?: string;
  /** 运行用户流程使用的模型（高算力）。默认值：google/gemini-3.1-pro-preview */
  userFlowHigh?: string;
  /** 断言使用的主模型。默认值：anthropic/claude-haiku-4.5 */
  assertionPrimary?: string;
  /** 断言使用的次模型。默认值：google/gemini-3-flash */
  assertionSecondary?: string;
  /** 断言仲裁模型。默认值：google/gemini-3.1-pro-preview */
  assertionArbiter?: string;
  /** 数据提取、等待条件和轻量任务使用的模型。默认值：google/gemini-2.5-flash */
  utility?: string;
  /**
   * CUA 模式使用的模型（OpenAI Responses API + 内置 `computer` 工具）。
   * 固定为 "gpt-5.5"；目前向 `configure()` 传入此字段会抛出错误。
   * 未来版本可能重新允许覆盖。
   */
  cua?: string;
};

export const DEFAULT_MODELS: Required<ModelConfig> = {
  stepExecution: "google/gemini-3-flash",
  userFlowLow: "google/gemini-3-flash",
  userFlowHigh: "google/gemini-3.1-pro-preview",
  assertionPrimary: "anthropic/claude-haiku-4.5",
  assertionSecondary: "google/gemini-3-flash",
  assertionArbiter: "google/gemini-3.1-pro-preview",
  utility: "google/gemini-2.5-flash",
  cua: "gpt-5.5",
};

/**
 * 对全局 `ai` 配置的调用级或步骤级覆盖。结构与 `Config["ai"]` 相同，
 * 所有字段均为可选。供 `runSteps`、单个 `Step` 和 `runUserFlow` 使用，
 * 可在不调用 `configure()` 的情况下切换局部运行的模式、网关或模型。
 */
export type AIOverride = {
  gateway?: AIGateway;
  mode?: AIMode;
  models?: ModelConfig;
};

export type RedisConfig = {
  /**
   * Redis 连接 URL，用于步骤缓存、{{global.*}} 占位符和项目数据。
   * 未设置时回退到 `process.env.REDIS_URL`。
   * 两者均未设置时，这些功能处于禁用状态。
   */
  url?: string;
};

/**
 * 主、次断言模型意见不一致时的处理策略。
 * - "consult-arbiter-on-disagreement"（默认）：由第三个仲裁模型作最终决定。
 *   当您信任仲裁模型裁定分歧时，建议使用此选项。
 * - "fail-on-disagreement"：只要意见不一致，立即使断言失败。
 *   这是最严格的设置；如果希望主动暴露不稳定性或歧义，而不接受单个模型判断错误的风险，可使用此选项。
 */
export type ConsensusPolicy =
  | "consult-arbiter-on-disagreement"
  | "fail-on-disagreement";

export type AssertionsConfig = {
  /**
   * 主、次断言模型意见不一致时的处理方式。
   * 默认值为 "consult-arbiter-on-disagreement"。
   */
  consensusPolicy?: ConsensusPolicy;
};

export type TelemetryConfig = {
  /**
   * 用于 AI 调用 OpenTelemetry 追踪的 Axiom API 令牌。
   * 未设置时回退到 `process.env.AXIOM_TOKEN`。
   */
  axiomToken?: string;
  /**
   * 用于存储追踪数据的 Axiom 数据集。
   * 未设置时回退到 `process.env.AXIOM_DATASET`。
   */
  axiomDataset?: string;
};

type Config = {
  email?: EmailProvider;
  ai?: AIOverride;
  /** 文件上传的基础路径。默认值："./uploads" */
  uploadBasePath?: string;
  /** Redis 连接。未设置时回退到 `REDIS_URL` 环境变量。 */
  redis?: RedisConfig;
  /** Telemetry（Axiom）连接。未设置时回退到 `AXIOM_TOKEN`/`AXIOM_DATASET` 环境变量。 */
  telemetry?: TelemetryConfig;
  /** 多模型断言共识引擎的行为配置。 */
  assertions?: AssertionsConfig;
  /**
   * 存放视频断言临时录像的目录。
   * 默认值为 `/tmp/passmark-recordings`。断言完成后会删除相应文件。
   */
  videoDir?: string;
};

let globalConfig: Config = {};

/**
 * 设置 Passmark 的全局配置。使用任何功能前应先调用一次。
 * 后续调用会与现有配置合并，不会重置未设置的字段。
 *
 * @param config - AI 网关、模型、邮件和上传的配置选项
 *
 * @example
 * ```typescript
 * configure({
 *   ai: { gateway: "none", models: { stepExecution: "google/gemini-3-flash" } },
 *   email: { domain: "test.com", extractContent: async ({ email, prompt }) => "..." },
 * });
 * ```
 */
export function configure(config: Config) {
  if (config.ai?.models?.cua !== undefined) {
    throw new Error(
      `[passmark] ai.models.cua is not user-configurable — CUA mode is locked to "${DEFAULT_MODELS.cua}". ` +
      `Remove the "cua" field from configure({ ai: { models } }).`,
    );
  }
  globalConfig = { ...globalConfig, ...config };

  if (config.telemetry) {
    initTelemetry();
  }
}

/**
 * 返回当前的全局配置。
 */
export function getConfig(): Config {
  return globalConfig;
}

/**
 * 根据指定用途返回已配置的模型 ID，未配置时使用默认值。
 *
 * @param key - 模型用途键（例如 "stepExecution"、"utility"）
 * @returns 模型标识符字符串（例如 "google/gemini-3-flash"）
 */
export function getModelId(key: keyof ModelConfig): string {
  return getConfig().ai?.models?.[key] ?? DEFAULT_MODELS[key];
}

/**
 * 返回已配置的执行模式（"snapshot" | "cua"）。
 * 默认为 "snapshot"，以保持现有用户的行为不变。
 */
export function getMode(): AIMode {
  return getConfig().ai?.mode ?? "snapshot";
}

/**
 * 返回实际使用的共识策略。
 * 默认为 "consult-arbiter-on-disagreement"，以保持现有用户的行为不变。
 */
export function getConsensusPolicy(): ConsensusPolicy {
  return getConfig().assertions?.consensusPolicy ?? "consult-arbiter-on-disagreement";
}

/**
 * 将覆盖配置与全局配置合并后，某个步骤或调用实际使用的 AI 配置。
 * `getModelId` 按相同的层级优先级查找模型。
 */
export type ResolvedAI = {
  mode: AIMode;
  gateway: AIGateway;
  getModelId: (key: keyof ModelConfig) => string;
};

const CUA_LOCK_MESSAGE =
  `[passmark] ai.models.cua is not user-configurable — CUA mode is locked to "${DEFAULT_MODELS.cua}". ` +
  `Remove the "cua" field from your ai config.`;

/**
 * 将 AI 覆盖配置合并到全局配置中，后面的参数优先。
 *
 * 优先级（从右到左）：最后一个覆盖配置优先，其次是较早的覆盖配置，
 * 然后是全局 `configure()` 值，最后是 `DEFAULT_MODELS`。
 *
 * 示例：`resolveAI(callLevelAi, stepAi)` → 步骤级覆盖优于调用级覆盖，调用级覆盖优于全局配置。
 *
 * 如果任何覆盖配置设置了 `models.cua`，则抛出错误
 * （CUA 模型被锁定，与 `configure()` 的规则相同）。
 */
export function resolveAI(...overrides: (AIOverride | undefined)[]): ResolvedAI {
  for (const layer of overrides) {
    if (layer?.models?.cua !== undefined) {
      throw new Error(CUA_LOCK_MESSAGE);
    }
  }
  const layers: (AIOverride | undefined)[] = [getConfig().ai, ...overrides];
  const lastDefined = <K extends "mode" | "gateway">(key: K): AIOverride[K] => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const v = layers[i]?.[key];
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const mode = (lastDefined("mode") as AIMode | undefined) ?? "snapshot";
  const gateway = (lastDefined("gateway") as AIGateway | undefined) ?? DEFAULT_GATEWAY;
  const getModelIdForKey = (key: keyof ModelConfig): string => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const v = layers[i]?.models?.[key];
      if (v !== undefined) return v;
    }
    return DEFAULT_MODELS[key];
  };
  return { mode, gateway, getModelId: getModelIdForKey };
}

/** @internal 将配置重置为空状态，仅用于测试。 */
export function resetConfig() {
  globalConfig = {};
}
