import { LanguageModel } from "ai";
import {
  Expect,
  type Page,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "@playwright/test";
import type { AIOverride } from "./config";
import type { TabManager } from "./utils/tab-manager";

export type PageInput = Page | TabManager;

export type AssertionResult = {
  assertionPassed: boolean;
  confidenceScore: number; // Between 0 and 100
  reasoning: string; // Brief explanation of the reasoning behind the assertion
};

export type AuthConfig = {
  email: string;
  password: string;
  callbackUrl?: string;
};

export type UserFlowOptions = {
  page: Page;
  userFlow: string;
  steps: string;

  // 可选字段
  assertion?: string;
  effort?: "low" | "high";
  thinkingBudget?: number; // in tokens, default 1024
  auth?: AuthConfig;
  model?: LanguageModel;
  /**
   * 仅为本次用户流程运行覆盖 AI 模式、网关或模型。
   * 未设置时回退到全局 `configure()` 值。
   */
  ai?: AIOverride;
};

/**
 * 使用 AI 从页面提取数据的配置。
 * 提取出的值会存入所选作用域，后续步骤可以引用。
 */
export type ExtractionConfig = {
  /** 键名——提取出的值可在后续步骤的 data.value 中通过 {{run.keyName}}（本地作用域）或 {{global.keyName}}（全局作用域）引用 */
  as: string;
  /** 描述需要从页面或 URL 中提取内容的提示词 */
  prompt: string;
  /**
   * 提取值的存储位置。
   * - "local"（默认）：存为 {{run.as}}，仅在当前 runSteps 调用中可用。
   * - "global"：存为 {{global.as}}，并以 runSteps 的 `executionId` 为键持久化到 Redis，
   *   因此具有相同 executionId 的后续 runSteps 调用可以读取该值。此模式需要 `executionId`。
   */
  scope?: "local" | "global";
};

export type Step = {
  bypassCache?: boolean;
  description: string;
  data?: Record<string, string>;
  waitUntil?: string;
  isScript?: boolean;
  script?: string;
  moduleId?: string;
  /** 使用 AI 从页面或 URL 提取数据，并以 {{run.as}}（本地）或 {{global.as}}（全局）的形式存储以供后续使用 */
  extract?: ExtractionConfig;
  /** 在执行此步骤前切换当前页面。"main" 表示原始标签页，"latest" 表示最新打开的标签页，也可使用数字索引。 */
  switchToTab?: "main" | "latest" | number;
  /**
   * 仅为此步骤覆盖 AI 模式、网关或模型。
   * 可在同一个 `runSteps` 调用中混用 snapshot 和 CUA 步骤。
   * 优先级高于 `runSteps` 调用级 `ai` 和全局 `configure()` 配置。
   */
  ai?: AIOverride;
};

export type AssertionOptions = {
  page: PageInput;
  assertion: string;
  failSilently?: boolean;
  test?: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >;
  expect: Expect<{}>;
  effort?: "low" | "high";
  images?: string[];
  maxRetries?: number;
  onRetry?: (retryCount: number, previousResult: AssertionResult) => void;
  /**
   * 为 true 时，`runSteps` 会录制整个步骤运行过程，并将录像交给支持视频的 Gemini 模型进行断言。
   * 适用于单张截图可能漏掉的短暂 UI（如提示框、横幅）。
   * 独立调用 `assert` 时也可直接传入 `videoFilePath`。
   */
  video?: boolean;
  /**
   * 供断言评估的预录视频文件绝对路径（.webm/.mp4）。
   * `runSteps` 在 `video: true` 时设置；调用方也可传入自行录制的视频。
   */
  videoFilePath?: string;
};

export type WaitConditionResult = {
  conditionMet: boolean;
  reasoning: string;
};

export type WaitForConditionOptions = {
  page: PageInput;
  condition: string;
  pageScreenshotBeforeApplyingAction: string;
  previousSteps?: Step[];
  currentStep: Step;
  nextStep?: Step;
  initialInterval?: number; // Initial wait interval in ms which will be increased exponentially
  timeout?: number; // We'll stop trying after this time
  maxInterval?: number; // Maximum wait interval in ms
};

export type RunStepsOptions = {
  projectId?: string;
  page: Page;
  test?: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >;
  userFlow: string;
  steps: Step[];

  // 可选字段
  bypassCache?: boolean;
  failAssertionsSilently?: boolean;
  auth?: AuthConfig;
  onStepStart?: (step: { id: string; description: string }) => void;
  onStepEnd?: (step: { id: string; description: string }) => void;
  onReasoning?: (step: { id: string; reasoning: string }) => void;

  /**
   * 用于关联多个 runSteps 调用的执行 ID。
   * 提供后，{{global.*}} 占位符会持久化到 Redis，
   * 并由具有相同 executionId 的所有 runSteps 调用共享。
   * 使用 {{global.*}} 占位符时必须提供。
   */
  executionId?: string;
  /**
   * 应用于本次调用中每个步骤的默认 AI 覆盖配置。
   * 单个 `step.ai` 的优先级高于此配置；此配置的优先级高于全局 `configure()` 值。
   */
  ai?: AIOverride;
} & (
    | {
      assertions: Omit<AssertionOptions, "page" | "test" | "expect">[];
      expect: Expect<{}>;
    }
    | { assertions?: never; expect?: never }
  );
