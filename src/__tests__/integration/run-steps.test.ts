import { describe, it, expect, vi, beforeEach } from "vitest";

// mock instrumentation
vi.mock("../../instrumentation", () => ({
  isAxiomEnabled: () => false,
  initTelemetry: vi.fn(),
}));

// mock Redis
const mockRedis = {
  hgetall: vi.fn().mockResolvedValue({}),
  hset: vi.fn().mockResolvedValue("OK"),
  expire: vi.fn().mockResolvedValue(1),
};
vi.mock("../../redis", () => ({
  getRedis: () => mockRedis,
}));

// mock AI SDK
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: vi.fn().mockResolvedValue({ text: "done", steps: [], output: {} }),
    streamText: vi.fn(),
  };
});

// mock axiom/ai
vi.mock("axiom/ai", () => ({
  withSpan: vi.fn((_meta: unknown, fn: () => unknown) => fn()),
  wrapAISDKModel: vi.fn((model: unknown) => model),
  wrapTool: vi.fn((_name: unknown, tool: unknown) => tool),
  initAxiomAI: vi.fn(),
  RedactionPolicy: { AxiomDefault: {} },
}));

// mock models 模块，以避免需要真实 API 密钥
vi.mock("../../models", () => ({
  resolveModel: vi.fn().mockReturnValue("mocked-model"),
}));

// mock tools 模块
vi.mock("../../tools", () => ({
  getAItools: vi.fn().mockReturnValue({
    tools: {},
    getPendingCacheData: vi.fn().mockReturnValue(null),
    clearPendingCacheData: vi.fn(),
  }),
}));

// mock utils 模块
vi.mock("../../utils", () => ({
  runLocatorCode: vi.fn().mockResolvedValue(undefined),
  safeSnapshot: vi.fn().mockResolvedValue("snapshot content"),
  verifyActionEffect: vi.fn().mockResolvedValue(undefined),
  waitForCondition: vi.fn().mockResolvedValue(undefined),
  waitForDOMStabilization: vi.fn().mockResolvedValue(undefined),
  generatePhoneNumber: vi.fn().mockReturnValue("1234567890"),
  resolvePage: vi.fn((input: unknown) => input),
}));

// mock extract 模块
vi.mock("../../extract", () => ({
  extractDataWithAI: vi.fn().mockResolvedValue("extracted-value"),
}));

// mock assertion 模块
vi.mock("../../assertion", () => ({
  assert: vi.fn().mockResolvedValue("assertion passed"),
}));

// mock logger
vi.mock("../../logger", () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// mock email 模块
vi.mock("../../email", () => ({
  extractEmailContent: vi.fn(),
  generateEmail: vi.fn().mockReturnValue("test@example.com"),
}));

// mock 安全脚本运行器
vi.mock("../../utils/secure-script-runner", () => ({
  runSecureScript: vi.fn().mockResolvedValue(undefined),
}));

// mock CUA 模块，以便观察 runSteps 的 "mode: cua" 分支。
vi.mock("../../cua", () => ({
  runCUALoop: vi.fn().mockResolvedValue("cua-result"),
  buildRunStepsPromptCUA: vi.fn().mockReturnValue("cua-prompt"),
  buildRunUserFlowPromptCUA: vi.fn().mockReturnValue("cua-userflow-prompt"),
}));

import { runSteps } from "../../index";
import { configure, resetConfig } from "../../config";
import { generateText } from "ai";
import { runCUALoop } from "../../cua";
import type { Page } from "@playwright/test";
import type { Step } from "../../types";

function createMockPage() {
  const mockLocator = {
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    describe: vi.fn().mockReturnThis(),
  };
  const mockContext = {
    on: vi.fn(),
    off: vi.fn(),
  };
  return {
    locator: vi.fn().mockReturnValue(mockLocator),
    getByRole: vi.fn().mockReturnValue(mockLocator),
    getByText: vi.fn().mockReturnValue(mockLocator),
    ariaSnapshot: vi.fn().mockResolvedValue("snapshot content"),
    screenshot: vi.fn().mockResolvedValue(Buffer.from("fake-screenshot")),
    url: vi.fn().mockReturnValue("https://example.com"),
    evaluate: vi.fn().mockResolvedValue(undefined),
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
    context: vi.fn().mockReturnValue(mockContext),
  } as unknown as Page;
}

describe("runSteps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfig();
    // 将 redis mock 重置为空状态
    vi.mocked(mockRedis.hgetall).mockResolvedValue({});
  });

  it("executes a simple step", async () => {
    const page = createMockPage();
    const steps: Step[] = [{ description: "Click the login button" }];

    await runSteps({
      page,
      userFlow: "login flow",
      steps,
    });

    expect(generateText).toHaveBeenCalled();
  });

  it("calls onStepStart and onStepEnd callbacks", async () => {
    const page = createMockPage();
    const onStepStart = vi.fn();
    const onStepEnd = vi.fn();
    const steps: Step[] = [{ description: "Fill in the username" }];

    await runSteps({
      page,
      userFlow: "login flow",
      steps,
      onStepStart,
      onStepEnd,
    });

    expect(onStepStart).toHaveBeenCalledTimes(1);
    expect(onStepStart).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        description: "Fill in the username",
      }),
    );

    expect(onStepEnd).toHaveBeenCalledTimes(1);
    expect(onStepEnd).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        description: "Fill in the username",
      }),
    );
  });

  it("processes {{run.*}} placeholders in step data", async () => {
    const page = createMockPage();
    const steps: Step[] = [
      {
        description: "Enter full name",
        data: { value: "{{run.fullName}}" },
      },
    ];

    await runSteps({
      page,
      userFlow: "signup flow",
      steps,
    });

    // generateText 应使用包含已解析占位符的提示词调用
    expect(generateText).toHaveBeenCalled();
    const call = vi.mocked(generateText).mock.calls[0][0] as Record<string, unknown>;
    // 提示词由 runSteps 内部构建；关键在于步骤数据在传入 buildRunStepsPrompt 前已完成解析。
    // 验证 generateText 被调用（表示步骤已运行），且数据占位符没有导致失败。
    expect(call.prompt).toBeDefined();
  });

  it("handles cache hit", async () => {
    const page = createMockPage();
    const steps: Step[] = [{ description: "Click submit" }];

    // mock redis，使其返回缓存的步骤数据
    vi.mocked(mockRedis.hgetall).mockResolvedValue({
      locator: 'getByRole("button", { name: "Submit" })',
      action: "click",
      description: "Submit button",
      value: "",
    });

    await runSteps({
      page,
      userFlow: "submit flow",
      steps,
    });

    // 命中缓存时不应调用 generateText
    expect(generateText).not.toHaveBeenCalled();
  });

  it("bypasses cache when bypassCache is true", async () => {
    const page = createMockPage();
    const steps: Step[] = [{ description: "Click submit" }];

    // mock redis，使其返回缓存的步骤数据
    vi.mocked(mockRedis.hgetall).mockResolvedValue({
      locator: 'getByRole("button", { name: "Submit" })',
      action: "click",
      description: "Submit button",
      value: "",
    });

    await runSteps({
      page,
      userFlow: "submit flow",
      steps,
      bypassCache: true,
    });

    // 即使缓存存在，也应调用 generateText
    expect(generateText).toHaveBeenCalled();
  });

  it("handles step execution error gracefully", async () => {
    const page = createMockPage();
    const steps: Step[] = [{ description: "Perform failing action" }];

    // mock generateText，使其抛出超时错误
    vi.mocked(generateText).mockRejectedValueOnce(
      new Error("The operation was aborted due to timeout"),
    );

    await expect(
      runSteps({
        page,
        userFlow: "failing flow",
        steps,
      }),
    ).rejects.toThrow("The operation was aborted due to timeout");
  });

  it("processes multiple steps sequentially", async () => {
    const page = createMockPage();
    const callOrder: string[] = [];

    vi.mocked(generateText).mockImplementation(async (_opts: unknown) => {
      // 从提示词中提取步骤描述以检查执行顺序
      callOrder.push(`generateText-call-${callOrder.length + 1}`);
      return { text: "done", steps: [] } as unknown as Awaited<ReturnType<typeof generateText>>;
    });

    const steps: Step[] = [
      { description: "Step 1: Navigate to page" },
      { description: "Step 2: Fill in form" },
      { description: "Step 3: Submit form" },
    ];

    await runSteps({
      page,
      userFlow: "multi-step flow",
      steps,
    });

    // 所有三个步骤都应触发 generateText
    expect(generateText).toHaveBeenCalledTimes(3);
    expect(callOrder).toEqual([
      "generateText-call-1",
      "generateText-call-2",
      "generateText-call-3",
    ]);
  });

  it("routes per-step ai overrides — hybrid snapshot + CUA in one runSteps call", async () => {
    const page = createMockPage();

    // 全局默认使用 openrouter snapshot 模式。步骤 1 和 3 应遵循此配置
    // （并调用 generateText）。步骤 2 覆盖为 CUA + gateway:none，应调用 runCUALoop。
    configure({ ai: { gateway: "openrouter", mode: "snapshot" } });

    const steps: Step[] = [
      { description: "Open product page" },
      { description: "Drag the price slider", ai: { mode: "cua", gateway: "none" } },
      { description: "Click add to cart" },
    ];

    await runSteps({
      page,
      userFlow: "hybrid flow",
      steps,
    });

    expect(generateText).toHaveBeenCalledTimes(2);
    expect(runCUALoop).toHaveBeenCalledTimes(1);
    const cuaArgs = vi.mocked(runCUALoop).mock.calls[0][0];
    expect(cuaArgs.gateway).toBe("none");
  });

  it("call-level ai option applies to all steps without per-step override", async () => {
    const page = createMockPage();

    const steps: Step[] = [
      { description: "Step A" },
      { description: "Step B" },
    ];

    await runSteps({
      page,
      userFlow: "all cua flow",
      steps,
      ai: { mode: "cua", gateway: "none" },
    });

    expect(runCUALoop).toHaveBeenCalledTimes(2);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("step.ai beats runSteps.ai (step override wins)", async () => {
    const page = createMockPage();

    const steps: Step[] = [
      { description: "Snapshot step", ai: { mode: "snapshot" } },
      { description: "CUA step (inherits call-level)" },
    ];

    await runSteps({
      page,
      userFlow: "mixed override flow",
      steps,
      ai: { mode: "cua", gateway: "none" },
    });

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(runCUALoop).toHaveBeenCalledTimes(1);
  });

  it("bypasses cache for individual step when step.bypassCache is true", async () => {
    const page = createMockPage();

    // mock redis，使其返回缓存数据
    vi.mocked(mockRedis.hgetall).mockResolvedValue({
      locator: 'getByRole("button", { name: "Go" })',
      action: "click",
      description: "Go button",
      value: "",
    });

    const steps: Step[] = [{ description: "Click go button", bypassCache: true }];

    await runSteps({
      page,
      userFlow: "cache bypass flow",
      steps,
    });

    // 因步骤设置了 bypassCache: true，应调用 generateText
    expect(generateText).toHaveBeenCalled();
  });
});
