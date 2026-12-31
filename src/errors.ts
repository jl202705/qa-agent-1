/**
 * errors.ts
 *
 * Passmark 自定义错误层次结构。
 * 所有 Passmark 错误都继承自 PassmarkError，调用方可以通过 instanceof
 * 区分框架错误与通用运行时错误。
 *
 * 用法：
 *   import { StepExecutionError, AIModelError } from "./errors";
 *
 *   try { ... }
 *   catch (e) {
 *     if (e instanceof StepExecutionError) { ... }
 *   }
 */

// ─── 基础错误 ─────────────────────────────────────────────────────────────

export class PassmarkError extends Error {
  /** 可由程序读取的错误代码，在各版本中保持稳定。 */
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    // 在 V8（Node.js / Chrome）中保留正确的堆栈跟踪
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

// ─── 子类错误 ─────────────────────────────────────────────────────────────

/**
 * 当测试步骤在 AI 或缓存执行过程中失败时抛出。
 *
 * 替代 index.ts 中的 throw new Error(errorDescription)
 */
export class StepExecutionError extends PassmarkError {
  public readonly stepDescription: string;

  constructor(message: string, stepDescription: string) {
    super(message, "STEP_EXECUTION_FAILED");
    this.stepDescription = stepDescription;
  }
}

/**
 * 当 AI 模型调用失败或模型供应商配置错误时抛出。
 *
 * 替代 models.ts 中的 throw new Error(`Unknown AI provider: ${provider}`)
 */
export class AIModelError extends PassmarkError {
  constructor(message: string) {
    super(message, "AI_MODEL_ERROR");
  }
}

/**
 * 当 Redis 操作失败或缓存不可用时抛出。
 *
 * 为后续 Redis 错误处理进一步细化预留。
 */
export class CacheError extends PassmarkError {
  constructor(message: string) {
    super(message, "CACHE_ERROR");
  }
}

/**
 * 当缺少必需的环境变量或配置时抛出。
 *
 * 替代 models.ts 中的 throw new Error("GOOGLE_GENERATIVE_AI_API_KEY isn't set...")
 */
export class ConfigurationError extends PassmarkError {
  constructor(message: string) {
    super(message, "CONFIGURATION_ERROR");
  }
}

/**
 * 当输入验证失败时抛出（例如脚本步骤没有脚本内容）。
 *
 * 替代 throw new Error(`Script step ${step.description} has no script content.`)
 */
export class ValidationError extends PassmarkError {
  constructor(message: string) {
    super(message, "VALIDATION_ERROR");
  }
}