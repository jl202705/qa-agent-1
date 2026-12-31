import "dotenv/config";
import { StepExecutionError, ValidationError } from "./errors";

import {
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "@playwright/test";
import { generateText, hasToolCall, Output, stepCountIs } from "ai";
import { withSpan } from "axiom/ai";
import shortid from "shortid";
import { initTelemetry, isAxiomEnabled } from "./instrumentation";

// 仅在配置了 Axiom 时使用 withSpan，否则直接执行函数
async function maybeWithSpan<T>(
  meta: { capability: string; step: string },
  fn: () => Promise<T>,
): Promise<T> {
  return isAxiomEnabled() ? withSpan(meta, async () => fn()) : fn();
}
import { z } from "zod";
import { buildRunStepsPrompt, buildRunUserFlowPrompt } from "./prompts";
import { getRedis } from "./redis";
import { getAItools } from "./tools";
import { RunStepsOptions, UserFlowOptions } from "./types";
import {
  runLocatorCode,
  safeSnapshot,
  verifyActionEffect,
  waitForCondition,
  waitForDOMStabilization,
} from "./utils";

import { assert } from "./assertion";
import { VideoRecorder } from "./video";
import {
  getDynamicEmail,
  processPlaceholders,
  replacePlaceholders,
  resolveEmailPlaceholders,
} from "./data-cache";
import { resolveAI } from "./config";
import { runCUALoop, buildRunStepsPromptCUA, buildRunUserFlowPromptCUA } from "./cua";
import { applyExtraction } from "./extract";
import { logger } from "./logger";
import { resolveModel } from "./models";
import { runSecureScript } from "./utils/secure-script-runner";
import { createTabManager } from "./utils/tab-manager";
import {
  CACHED_ACTION_TIMEOUT,
  INITIAL_DOM_STABILIZATION_IDLE,
  MAX_RETRIES,
  STEP_EXECUTION_MAX_STEPS,
  STEP_EXECUTION_TIMEOUT,
  THINKING_BUDGET_DEFAULT,
  USER_FLOW_MAX_STEPS,
} from "./constants";

/**
 * 使用 AI 和智能缓存执行一组测试步骤。
 * 每个步骤均以自然语言描述，并通过浏览器自动化执行。
 * 成功执行的步骤会缓存到 Redis，以加快后续运行。
 *
 * @param options - 包含页面、步骤、断言和回调的配置
 * @param options.page - Playwright 页面实例
 * @param options.userFlow - 用户流程名称（用作缓存键前缀）
 * @param options.steps - 待执行步骤数组，每个步骤包含描述及可选数据
 * @param options.bypassCache - 为 true 时跳过缓存并强制由 AI 执行所有步骤
 * @param options.assertions - 步骤执行后用于验证的可选断言
 * @param options.executionId - 关联多个 runSteps 调用，以共享 {{global.*}} 占位符
 * @param options.onStepStart - 步骤开始执行时触发的回调
 * @param options.onStepEnd - 步骤完成时触发的回调
 * @param options.onReasoning - 每次工具调用产生 AI 推理时触发的回调
 * @throws 原样重新抛出步骤执行超时错误
 *
 * @example
 * ```typescript
 * await runSteps({
 *   page,
 *   userFlow: "Checkout Flow",
 *   steps: [
 *     { description: "Add item to cart" },
 *     { description: "Fill in email", data: { value: "{{run.email}}" } },
 *   ],
 *   assertions: [{ assertion: "Order confirmation is displayed" }],
 *   expect,
 * });
 * ```
 */
export const runSteps = async ({
  page,
  test,
  expect,
  userFlow,
  steps,
  auth,
  bypassCache = false,
  onStepStart,
  onStepEnd,
  onReasoning,
  assertions,
  projectId,
  executionId,
  failAssertionsSilently,
  ai: callLevelAi,
}: RunStepsOptions) => {
  executionId = executionId || process.env.executionId;

  // 此时用户的 `configure()` 调用已经执行完毕，初始化 Axiom Telemetry。
  // 初始化操作具有幂等性，重复进入不会产生额外效果。
  initTelemetry();

  // 跟踪本次运行中打开的所有标签页。打开新标签页时会自动更新当前页面，
  // 也可通过步骤的 `switchToTab` 字段显式切换。
  const tabManager = createTabManager(page);

  const redis = getRedis();
  if (!redis) {
    logger.warn(
      "Redis not configured. Step caching is disabled — all steps will use AI execution.",
    );
    if (executionId) {
      logger.warn(
        "{{global.*}} placeholders will not persist across runSteps calls without Redis.",
      );
    }
  }

  // 检查是否为 Playwright 重试；如果是，则跳过缓存并仅使用 AI
  const isPlaywrightRetry = test ? test.info().retry > 0 : false;
  if (isPlaywrightRetry) {
    logger.debug(
      `Playwright retry detected (retry #${test!.info().retry
      }). Bypassing cache and using AI only.`,
    );
  }

  // 执行步骤前处理动态占位符
  const { processedSteps, processedAssertions, localValues, globalValues, projectDataValues, hasGlobalPlaceholders } =
    await processPlaceholders(steps, assertions, executionId, projectId);

  logger.info(`Starting step-by-step execution of ${processedSteps.length} steps.`);

  // 如果任一断言启用了视频评估，则为完整步骤运行录制一次屏幕。
  // 本次调用中的所有视频断言共享同一录像；清理逻辑位于下方的 finally 块。
  const needsVideo = processedAssertions?.some((a) => a.video) ?? false;
  let videoRecorder: VideoRecorder | undefined;
  if (needsVideo) {
    videoRecorder = new VideoRecorder(tabManager.active());
    try {
      await videoRecorder.start();
    } catch (error) {
      logger.warn(
        { err: error },
        "Failed to start screencast — video assertions will fall back to screenshot/snapshot.",
      );
      videoRecorder = undefined;
    }
  }

  let errorInStepExecution,
    stepThatFailed: string = "";
  for (let i = 0; i < processedSteps.length; i++) {
    // 步骤执行前延迟解析邮件占位符。
    // 仅当这些步骤确实引用 {{global.*}} 占位符时，
    // 使用共享的全局邮件；
    const dynamicEmail = getDynamicEmail(localValues, globalValues, hasGlobalPlaceholders);

    // Re-process step data and waitUntil with current localValues to pick up extracted values from previous steps
    let currentStep = processedSteps[i];
    if (currentStep.data) {
      currentStep = {
        ...currentStep,
        data: Object.fromEntries(
          Object.entries(currentStep.data).map(([k, v]) => [
            k,
            replacePlaceholders(v, localValues, globalValues, projectDataValues),
          ]),
        ),
      };
    }

    if (currentStep.waitUntil) {
      currentStep = {
        ...currentStep,
        waitUntil: replacePlaceholders(
          currentStep.waitUntil,
          localValues,
          globalValues,
          projectDataValues,
        ),
      };
    }

    const step = await resolveEmailPlaceholders(currentStep, dynamicEmail);
    const id = shortid.generate();

    // 解析此步骤实际使用的 AI 配置。优先级：步骤 > runSteps 调用 > 全局。
    const effectiveAi = resolveAI(callLevelAi, step.ai);

    if (onStepStart) {
      onStepStart({ id, description: step.description });
    }

    // Switch tab before executing the step if requested.
    if (step.switchToTab !== undefined) {
      await tabManager.switchTo(step.switchToTab);
    }

    // 脚本模式：直接执行脚本，跳过 AI 和缓存
    if (step.isScript) {
      if (!step.script) {
        throw new ValidationError(`Script step ${step.description} has no script content.`);
      }

      logger.debug(`Executing Script Step: ${step.description}`);
      if (step.moduleId) {
        // moduleId is optional metadata used only for logging/debugging to identify the source module of this script step.
        logger.debug(`Module ID: ${step.moduleId}`);
      }

      try {
        let pageScreenshotBeforeApplyingAction = "";

        if (step.waitUntil) {
          pageScreenshotBeforeApplyingAction = (
            await tabManager.active().screenshot({ fullPage: false })
          ).toString("base64");
        }

        if (onReasoning) {
          onReasoning({
            id,
            reasoning: `Executing script for step: ${step.description}`,
          });
        }

        // 使用基于 AST 的验证安全执行脚本
        // This prevents arbitrary code execution by only allowing safe Playwright method chains
        await runSecureScript({
          page: tabManager,
          script: step.script,
          localValues: localValues as Record<string, string>,
          globalValues: globalValues as Record<string, string> | undefined,
          expect, // Pass expect for assertions like expect(locator).toContainText()
        });

        // 如已指定，处理 waitUntil
        if (step.waitUntil) {
          await waitForCondition({
            page: tabManager,
            condition: step.waitUntil,
            pageScreenshotBeforeApplyingAction,
            previousSteps: processedSteps.slice(0, i),
            currentStep: step,
            nextStep: processedSteps[i + 1],
          });
        }

        // 如已指定，处理数据提取
        // This is done post script execution
        if (step.extract) {
          await applyExtraction({
            extract: step.extract,
            tabManager,
            localValues,
            globalValues,
            executionId,
          });
        }

        if (onStepEnd) {
          onStepEnd({ id, description: step.description });
        }
        continue; // 跳到下一步骤
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`Script execution failed: ${message}`);
        errorInStepExecution = message;
        stepThatFailed = step.description;
        break; // Stop execution on script failure
      }
    }

    // CUA mode: use OpenAI Responses API + built-in `computer` tool instead of
    // the ARIA-snapshot path. Coord-based actions aren't cacheable, so we skip
    // the redis cache lookup and the Vercel AI SDK step.
    if (effectiveAi.mode === "cua") {
      logger.debug(`Executing Step (CUA): ${step.description}`);

      let pageScreenshotBeforeApplyingAction = "";
      if (step.waitUntil) {
        pageScreenshotBeforeApplyingAction = (
          await tabManager.active().screenshot({ fullPage: false })
        ).toString("base64");
      }

      try {
        await maybeWithSpan(
          { capability: "step_execution", step: "cua_loop" },
          () =>
            runCUALoop({
              page: tabManager.active(),
              instruction: buildRunStepsPromptCUA({
                auth,
                steps: processedSteps,
                step,
                userFlow,
                stepIndex: i,
              }),
              maxSteps: STEP_EXECUTION_MAX_STEPS,
              abortSignal: AbortSignal.timeout(STEP_EXECUTION_TIMEOUT),
              onReasoning: onReasoning
                ? (reasoning) => onReasoning({ id, reasoning })
                : undefined,
              gateway: effectiveAi.gateway,
            }),
        );
      } catch (error: unknown) {
        logger.error({ err: error }, `CUA step execution failed: ${step.description}`);
        errorInStepExecution = error instanceof Error ? error.message : String(error);
        stepThatFailed = step.description;
        break;
      }

      if (step.waitUntil) {
        await waitForCondition({
          page: tabManager,
          condition: step.waitUntil,
          pageScreenshotBeforeApplyingAction,
          previousSteps: processedSteps.slice(0, i),
          currentStep: step,
          nextStep: processedSteps[i + 1],
        });
      }

      if (step.extract) {
        await applyExtraction({
          extract: step.extract,
          tabManager,
          localValues,
          globalValues,
          executionId,
        });
      }

      if (onStepEnd) {
        onStepEnd({ id, description: step.description });
      }
      continue;
    }

    // First check if the step is cached on redis
    const cachedStep = redis ? await redis.hgetall(`step:${userFlow}:${step.description}`) : {};

    if (
      !bypassCache &&
      !isPlaywrightRetry &&
      !step.bypassCache &&
      cachedStep &&
      Object.keys(cachedStep).length > 0
    ) {
      // 正在执行缓存步骤
      logger.debug(`Executing Cached Step: ${step.description}`);
      const locator = cachedStep["locator"];
      const action = cachedStep["action"] as string;
      const description = (cachedStep["description"] as string).replace(/'/g, "\\'");
      const value = cachedStep["value"];
      const input = step.data?.value || value;

      let code = "";
      switch (action) {
        case "click":
        case "dblclick":
          code = `await page.${locator}.describe('${description}').${action}({ timeout: ${CACHED_ACTION_TIMEOUT} });`;
          break;
        case "fill":
          code = `await page.${locator}.describe('${description}').fill("${input}", { timeout: ${CACHED_ACTION_TIMEOUT} })`;
          break;
        case "hover":
          code = `await page.${locator}.describe('${description}').hover({ timeout: ${CACHED_ACTION_TIMEOUT} })`;
          break;
        case "select-option":
          code = `await page.${locator}.describe('${description}').selectOption("${input}", { timeout: ${CACHED_ACTION_TIMEOUT} })`;
          break;
        case "waitForText":
          code = `await page.getByText("${value}", { exact: true }).first().waitFor({ state: "visible" })`;
          break;
      }

      logger.debug(`Executing cached action:\n${code}`);
      try {
        let pageScreenshotBeforeApplyingAction: string = "";

        if (step.waitUntil) {
          pageScreenshotBeforeApplyingAction = (
            await tabManager.active().screenshot({ fullPage: false })
          ).toString("base64");
        }

        /**
         *  Before executing the first cached step, ensure the DOM is stable to avoid
         *  taking snapshot of a loading or transitioning state. Give it higher idle time because the page might
         *  take a bit longer to stabilize right after navigation.
         */
        const INITIAL_DOM_STABILIZATION_IDLE_TIME = INITIAL_DOM_STABILIZATION_IDLE;
        if (i === 0) {
          await waitForDOMStabilization(tabManager, test, INITIAL_DOM_STABILIZATION_IDLE_TIME);
        }

        const pageSnapshotBeforeApplyingAction = await safeSnapshot(tabManager);
        await runLocatorCode(tabManager, code);

        /**
         *  Verify that the action had the intended effect on the page. This is because sometimes cached pw action may silently fail.
         *
         *  Before verifying, this function will wait for the DOM to stabilize.
         *  stabilization idle time is set to 500ms by default.
         *
         *  This means workflow is this: action performed -> wait for DOM stabilization -> check if action had effect -> next step
         *
         *  Auto healing will be triggered if the action did not have any effect on the page.
         */
        await verifyActionEffect(tabManager, action, pageSnapshotBeforeApplyingAction);

        if (step.waitUntil) {
          await waitForCondition({
            page: tabManager,
            condition: step.waitUntil,
            pageScreenshotBeforeApplyingAction,
            previousSteps: processedSteps.slice(0, i),
            currentStep: step,
            nextStep: processedSteps[i + 1],
          });
        }

        // 如已指定，处理数据提取
        // This is done post cached step execution
        if (step.extract) {
          await applyExtraction({
            extract: step.extract,
            tabManager,
            localValues,
            globalValues,
            executionId,
          });
        }
        continue;
      } catch (error) {
        logger.debug(`Error executing cached step, falling back to AI execution: ${error}`);
      }
    }

    const abortController = new AbortController();

    const { tools, getPendingCacheData, clearPendingCacheData } = getAItools(tabManager.active(), {
      currentStep: step,
      abortController,
      test,
      tabManager,
    });

    logger.debug(`Executing Step: ${step.description}`);

    let pageScreenshotBeforeApplyingAction: string = "";

    if (step.waitUntil) {
      pageScreenshotBeforeApplyingAction = (await tabManager.active().screenshot({ fullPage: false })).toString(
        "base64",
      );
    }

    const stepModelId = effectiveAi.getModelId("stepExecution");
    const model = resolveModel(stepModelId, effectiveAi.gateway);
    logger.debug(
      `Using model: ${stepModelId} for step execution / gateway: ${effectiveAi.gateway}`,
    );

    try {
      const result = await maybeWithSpan(
        { capability: "step_execution", step: "agentic_tool_calling" },
        async () =>
          generateText({
            model,
            maxRetries: MAX_RETRIES,
            temperature: 0,
            tools: tools,
            providerOptions: {
              google: {
                thinkingConfig: {
                  includeThoughts: false,
                  thinkingLevel: "medium",
                },
              },
              openrouter: {
                reasoning: {
                  effort: "medium",
                  exclude: true
                },
              },
            },
            onStepFinish: async ({ toolCalls }) => {
              if (!onReasoning) return;

              // Append tool call reasoning to the response
              toolCalls.forEach((toolCall) => {
                const reasoning = `${(toolCall?.input as { reasoning: string }).reasoning}\n\n`;
                onReasoning({
                  id,
                  reasoning,
                });
              });
            },
            stopWhen: [stepCountIs(STEP_EXECUTION_MAX_STEPS), hasToolCall("browser_stop")],
            abortSignal: AbortSignal.timeout(STEP_EXECUTION_TIMEOUT),
            toolChoice: "auto",
            prompt: buildRunStepsPrompt({
              auth,
              steps: processedSteps,
              step,
              userFlow,
              stepIndex: i,
            }),
          }),
      );

      // 仅当步骤操作由一次工具调用完成（简单且确定性）时才缓存。
      // 多步骤操作可能不具备确定性，因此不缓存。
      const allToolCalls = result.steps
        .flatMap((s) => s.toolCalls)
        .filter((tool) => ["browser_snapshot", "browser_stop"].indexOf(tool.toolName) === -1);

      if (allToolCalls.length === 1 && redis) {
        const cacheData = getPendingCacheData();
        if (cacheData) {
          await redis.hset(`step:${userFlow}:${step.description}`, cacheData);
          logger.debug(`Cached step action: ${step.description}`);
        }
      }

      clearPendingCacheData();
    } catch (error: unknown) {
      logger.error({ err: error }, `Step execution failed: ${step.description}`);
      errorInStepExecution = error instanceof Error ? error.message : String(error);
      stepThatFailed = step.description;
      break;
    }

    if (step.waitUntil) {
      await waitForCondition({
        page: tabManager,
        condition: step.waitUntil,
        pageScreenshotBeforeApplyingAction,
        previousSteps: processedSteps.slice(0, i),
        currentStep: step,
        nextStep: processedSteps[i + 1],
      });
    }

    // 如已指定，处理数据提取
    // This is done post AI step execution
    if (step.extract) {
      await applyExtraction({
        extract: step.extract,
        tabManager,
        localValues,
        globalValues,
        executionId,
      });
    }

    if (onStepEnd) {
      onStepEnd({ id, description: step.description });
    }
  }

  if (errorInStepExecution) {
    logger.warn(`Step execution encountered an error. Skipping assertions execution.`);
    const errorDescription = `\n${errorInStepExecution}\nStep: ${stepThatFailed}`;

    if (test) {
      test.info().annotations.push({
        type: "Error",
        description: errorDescription,
      });
    }

    // 重新抛出异常前停止并删除录像，避免步骤在流程中途失败时
    // 遗留运行中的屏幕录制或临时文件。
    if (videoRecorder) {
      await videoRecorder.stop();
      await videoRecorder.cleanup();
    }

    throw new StepExecutionError(errorDescription, stepThatFailed);
  }

  // 执行断言前停止录制（如有），以确保保存的文件已可上传。
  // 文件清理由下方的 finally 块负责。
  if (videoRecorder) {
    await videoRecorder.stop();
  }

  try {
    if (processedAssertions && processedAssertions.length > 0 && expect) {
      for (const {
        assertion: preProcessedAssertion,
        effort,
        images,
        video,
      } of processedAssertions) {
        // 根据最新 localValues 重新解析占位符，以替换步骤提取出的值
        // （例如 {{run.emailContent}}）。
        const assertion = replacePlaceholders(
          preProcessedAssertion,
          localValues,
          globalValues,
          projectDataValues,
        );
        logger.info(`Running assertion: ${assertion}`);

        const id = shortid.generate();

        if (onStepStart) {
          onStepStart({
            id,
            description: "Starting assertion verification",
          });
        }

        if (onReasoning) {
          onReasoning({
            id,
            reasoning: `Verifying assertion: ${assertion}`,
          });
        }

        const reasoning = await assert({
          page: tabManager,
          assertion,
          test,
          expect,
          effort,
          images,
          failSilently: failAssertionsSilently,
          maxRetries: 1,
          onRetry: (retryCount, previousResult) => { },
          video: video && Boolean(videoRecorder),
          videoFilePath: videoRecorder?.filePath,
        });

        if (onReasoning) {
          onReasoning({
            id,
            reasoning: `\n\n${reasoning}`,
          });
        }

        if (onStepEnd) {
          onStepEnd({ id, description: "Successfully verified assertion" });
        }
      }
    }
  } finally {
    if (videoRecorder) {
      await videoRecorder.cleanup();
    }
  }
};

/**
 * 通过一次 AI 代理调用运行完整用户流程。
 * 最适合精确步骤较灵活的探索性测试。
 * AI 会自主导航、交互并验证流程。
 *
 * @param options - 用户流程配置
 * @param options.page - Playwright 页面实例
 * @param options.userFlow - 待执行用户流程的描述
 * @param options.steps - 待执行步骤的自然语言描述
 * @param options.effort - "low" 使用更快的模型；"high" 使用能力更强且可深度思考的模型
 * @param options.assertion - 流程完成后用于验证的可选断言
 * @returns 提供断言时返回断言结果，否则返回原始 AI 文本响应；出错时返回 undefined
 *
 * @example
 * ```typescript
 * const result = await runUserFlow({
 *   page,
 *   userFlow: "Complete a purchase",
 *   steps: "Navigate to store, add an item, checkout",
 *   effort: "high",
 *   assertion: "Order confirmation is displayed",
 * });
 * ```
 */
export const runUserFlow = async ({
  page,
  userFlow,
  steps,
  assertion,
  effort = "low",
  thinkingBudget = THINKING_BUDGET_DEFAULT,
  ai: callLevelAi,
}: UserFlowOptions) => {
  const abortController = new AbortController();
  const effectiveAi = resolveAI(callLevelAi);

  // CUA 模式：完全跳过 Vercel AI SDK 路径。
  // 运行 Responses API 循环，再用现有工具模型断言解析器解析最终文本。
  if (effectiveAi.mode === "cua") {
    try {
      const text = await maybeWithSpan(
        { capability: "user_flow_execution", step: "cua_loop" },
        () =>
          runCUALoop({
            page,
            instruction: buildRunUserFlowPromptCUA({ userFlow, steps, assertion }),
            maxSteps: USER_FLOW_MAX_STEPS,
            abortSignal: abortController.signal,
            gateway: effectiveAi.gateway,
          }),
      );

      if (assertion) {
        const { output } = await generateText({
          model: resolveModel(effectiveAi.getModelId("utility"), effectiveAi.gateway),
          prompt: `Convert the following text output into a valid JSON object with the specified properties:\n\n${text}`,
          output: Output.object({
            schema: z.object({
              assertionPassed: z.boolean().describe("Indicates whether the assertion passed or not."),
              confidenceScore: z
                .number()
                .describe("Confidence score of the assertion, between 0 and 100."),
              reasoning: z
                .string()
                .describe("Brief explanation of the reasoning behind the assertion."),
            }),
          }),
        });
        return output;
      }

      return text;
    } catch (error: unknown) {
      logger.error({ err: error }, "Error during CUA user flow execution");
      return;
    }
  }

  const model =
    effort === "low"
      ? resolveModel(effectiveAi.getModelId("userFlowLow"), effectiveAi.gateway)
      : resolveModel(effectiveAi.getModelId("userFlowHigh"), effectiveAi.gateway);

  const { tools } = getAItools(page, {
    abortController,
  });

  try {
    const { text } = await maybeWithSpan(
      { capability: "user_flow_execution", step: "agentic_tool_calling" },
      async () => {
        return generateText({
          model,
          maxRetries: MAX_RETRIES,
          temperature: 0,
          tools: tools,
          providerOptions: {
            google: {
              thinkingConfig: {
                thinkingBudget,
              },
            },
            openrouter: {
              reasoning: {
                max_tokens: thinkingBudget,
              },
            },
          },
          stopWhen: [stepCountIs(USER_FLOW_MAX_STEPS), hasToolCall("browser_stop")],
          abortSignal: abortController.signal,
          prepareStep: async ({ messages }) => {
            // 删除较早的消息，以控制上下文窗口大小
            if (messages.length > 11) {
              const modifiedMessages = [messages[0], ...messages.slice(-10)];
              return {
                messages: modifiedMessages,
              };
            }

            return {};
          },
          toolChoice: "auto",
          prompt: buildRunUserFlowPrompt({
            steps,
            userFlow,
            assertion,
          }),
        });
      },
    );

    if (assertion) {
      const { output } = await generateText({
        model: resolveModel(effectiveAi.getModelId("utility"), effectiveAi.gateway),
        prompt: `Convert the following text output into a valid JSON object with the specified properties:\n\n${text}`,
        output: Output.object({
          schema: z.object({
            assertionPassed: z.boolean().describe("Indicates whether the assertion passed or not."),
            confidenceScore: z
              .number()
              .describe("Confidence score of the assertion, between 0 and 100."),
            reasoning: z
              .string()
              .describe("Brief explanation of the reasoning behind the assertion."),
          }),
        }),
      });

      return output;
    }

    return text;
  } catch (error: unknown) {
    logger.error({ err: error }, "Error during user flow execution");
  }
};

/**
 * 为缓存的 Playwright 流程添加 AI 回退，以实现自动修复。
 * 优先尝试缓存流程；如果失败（例如因 UI 变化），则回退到 AI 执行。
 *
 * @param config - 缓存流程和 AI 流程的执行配置
 * @param config.cachedFlow - 优先尝试的缓存 Playwright 流程
 * @param config.aiFlow - 缓存流程失败时运行的 AI 回退流程
 * @param config.aiFlowTimeout - AI 流程可选的超时时间（毫秒）
 * @param config.test - 用于重试检测和超时管理的 Playwright 测试实例
 *
 * @example
 * ```typescript
 * await executeWithAutoHealing({
 *   cachedFlow: async () => { await page.getByRole("button").click(); },
 *   aiFlow: async () => { await runSteps({ page, userFlow: "Click submit", steps }); },
 *   test,
 * });
 * ```
 */
export const executeWithAutoHealing = async (config: {
  cachedFlow: () => Promise<void>;
  aiFlow: () => Promise<void>;
  aiFlowTimeout?: number;
  test: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >;
}) => {
  const { cachedFlow, aiFlow, test, aiFlowTimeout } = config;

  if (process.env.AI || test.info().retry > 0) {
    if (aiFlowTimeout) {
      test.setTimeout(aiFlowTimeout);
    }
    await aiFlow();
  } else {
    await cachedFlow();
  }
};

export { configure } from "./config";
export type { EmailProvider } from "./config";
export { emailsinkProvider } from "./providers/emailsink";

export { extractEmailContent, generateEmail } from "./email";

export { assert } from "./assertion";
export { compareUI, parseFigmaUrl } from "./visual";
export { mobileScreenshot } from "./mobile";
export type { CompareUIOptions, VisualResult } from "./visual";

export type { AssertionResult } from "./types";
export { PassmarkError, StepExecutionError, ValidationError, AIModelError, CacheError, ConfigurationError } from "./errors";
