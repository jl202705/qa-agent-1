import {
  type Page,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "@playwright/test";
import { generateText, Output } from "ai";
import { createHash } from "crypto";
import { z } from "zod";
import { getModelId } from "../config";
import { logger } from "../logger";
import { resolveModel } from "../models";
import {
  PageInput,
  WaitConditionResult,
  WaitForConditionOptions,
} from "../types";
import type { TabManager } from "./tab-manager";

/**
 * 将 `Page | TabManager` 解析为当前活动的 Playwright 页面。
 * 每次需要页面时都应调用此函数，以便操作中途切换标签页后
 * （例如轮询等待期间）下一次访问能立即反映最新状态。
 */
export const resolvePage = (input: PageInput): Page =>
  typeof (input as TabManager).active === "function"
    ? (input as TabManager).active()
    : (input as Page);
import {
  DOM_STABILIZATION_IDLE,
  DOM_STABILIZATION_TIMEOUT,
  SNAPSHOT_TIMEOUT,
  WAIT_CONDITION_INITIAL_INTERVAL,
  WAIT_CONDITION_MAX_INTERVAL,
  WAIT_CONDITION_TIMEOUT,
} from "../constants";

export const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  enabled: boolean = true,
): Promise<T> => {
  if (!enabled) {
    return promise;
  }
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`Promise timed out after ${ms} ms`));
    }, ms);

    promise.then(
      (res) => {
        clearTimeout(timeoutId);
        resolve(res);
      },
      (err) => {
        clearTimeout(timeoutId);
        reject(err);
      },
    );
  });
};

export const safeSnapshot = async (input: PageInput, timeout = SNAPSHOT_TIMEOUT) => {
  const attempt = async () => {
    return await resolvePage(input).ariaSnapshot({ mode: "ai", timeout });
  }

  try {
    const snapshot = await attempt();
    return snapshot;
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "timeout") {
      logger.debug("Snapshot timed out, retrying once...");
      // 重试一次
      return await attempt();
    }
    throw err;
  }
};

/** 用于 Redis 键的确定性短哈希 */
export function flowKey(
  flow: string,
  {
    prefix = "flow",
    length = 16, // 16 base64url chars ≈ 96 bits
    secret, // optional HMAC secret to avoid leaking the flow
  }: { prefix?: string; length?: number; secret?: string } = {},
) {
  const h = secret
    ? createHash("sha256").update(secret).update("\x00").update(flow).digest()
    : createHash("sha256").update(flow).digest();

  // 无填充的 base64url
  const b64url = h.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  const short = b64url.slice(0, length);
  return `${prefix}:${short}`;
}

export async function runLocatorCode(input: PageInput, code: string): Promise<void> {
  const fn = new Function(
    "page",
    `
        return (async () => {
            ${code}
        })();
        `,
  ) as (page: Page) => Promise<void>;

  return fn(resolvePage(input));
}

/**
 * 通过观察 DOM 变化等待页面稳定。
 * 在指定空闲时间内没有发生变化时返回。
 * @param page Playwright 页面实例
 * @param idleTime 自上次变化后等待多长时间（毫秒）才认为 DOM 已稳定（默认 500ms）
 * @param timeout 等待稳定的最长时间（默认 5000ms）
 */
export async function waitForDOMStabilization(
  input: PageInput,
  test?: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >,
  idleTime = DOM_STABILIZATION_IDLE,
  timeout = DOM_STABILIZATION_TIMEOUT,
): Promise<void> {
  const _waitForStabilization = async () => {
    try {
      await resolvePage(input).evaluate(
        ({ idleTime, timeout }) => {
          return new Promise<void>((resolve) => {
            // 导航过程中 document.body 可能为 null（新文档已创建，但 <body> 尚未解析）。
            // MutationObserver.observe() 对 null 目标会抛出 TypeError；
            // 此时跳过稳定性等待，调用方的下一步骤会自行触发等待。
            // @ts-expect-error document exists in browser context via page.evaluate
            if (!document.body) {
              resolve();
              return;
            }

            let timeoutId: ReturnType<typeof setTimeout>;
            // eslint-disable-next-line prefer-const
            let overallTimeoutId: ReturnType<typeof setTimeout>;

            // @ts-expect-error MutationObserver exists in browser context via page.evaluate
            const observer = new MutationObserver(() => {
              clearTimeout(timeoutId);
              timeoutId = setTimeout(() => {
                observer.disconnect();
                clearTimeout(overallTimeoutId);
                resolve();
              }, idleTime);
            });

            // @ts-expect-error document.body exists in browser context via page.evaluate
            observer.observe(document.body, {
              childList: true,
              subtree: true,
              attributes: true,
              characterData: true,
            });

            // 无变化时立即启动空闲计时器
            timeoutId = setTimeout(() => {
              observer.disconnect();
              clearTimeout(overallTimeoutId);
              resolve();
            }, idleTime);

            // 整体超时，防止无限等待
            overallTimeoutId = setTimeout(() => {
              observer.disconnect();
              clearTimeout(timeoutId);
              resolve();
            }, timeout);
          });
        },
        { idleTime, timeout },
      );
    } catch (error: unknown) {
      // 导航导致执行上下文被销毁时，等待加载状态就绪
      if (
        (error instanceof Error && error.message?.includes("Execution context was destroyed")) ||
        (error instanceof Error && error.message?.includes("navigation"))
      ) {
        // 已发生导航，等待页面就绪
        await resolvePage(input).waitForLoadState("domcontentloaded").catch(() => { });
        return;
      }
      // 重新抛出其他错误
      throw error;
    }
  };

  if (test) {
    await test.step("Waiting for DOM stabilization", async () => {
      await _waitForStabilization();
    });
  } else {
    await _waitForStabilization();
  }
}

const waitConditionSchema = z.object({
  conditionMet: z.boolean().describe("Indicates whether the wait condition has been met."),
  reasoning: z
    .string()
    .describe(
      "Brief explanation of why the condition is met or not met based on the current page state.",
    ),
});

/**
 * 通过截图轮询 AI 来等待条件满足。
 * 使用 gemini-2.5-flash 判断条件。
 * 使用指数退避，减少长时间 UI 流程中的检查次数。
 *
 * @param options - 等待配置
 * @param options.page - Playwright 页面实例
 * @param options.condition - 待满足的条件字符串
 * @param options.previousSteps - 用于上下文的前序步骤描述数组
 * @param options.currentStep - 当前正在执行的步骤
 * @param options.nextStep - 后续步骤（用于上下文）
 * @param options.initialInterval - 初始轮询间隔（毫秒，默认 1000）
 * @param options.maxInterval - 最大轮询间隔（毫秒，默认 10000）
 * @param options.timeout - 最长等待时间（毫秒，默认 30000）
 * @returns Promise<WaitConditionResult>，包含最终条件判断结果
 *
 * @example
 * ```typescript
 * const result = await waitForCondition({
 *   page,
 *   condition: 'The loading spinner should disappear',
 *   previousSteps: ['Navigate to dashboard', 'Click refresh button'],
 *   currentStep: 'Wait for data to load',
 *   nextStep: 'Verify data is displayed',
 *   initialInterval: 1000,
 *   maxInterval: 8000,
 * });
 * ```
 */
export async function waitForCondition({
  page,
  condition,
  pageScreenshotBeforeApplyingAction,
  previousSteps = [],
  currentStep,
  nextStep,
  initialInterval = WAIT_CONDITION_INITIAL_INTERVAL,
  maxInterval = WAIT_CONDITION_MAX_INTERVAL,
  timeout = WAIT_CONDITION_TIMEOUT,
}: WaitForConditionOptions): Promise<WaitConditionResult> {
  await waitForDOMStabilization(page); // Ensure DOM is stable before starting

  const startTime = Date.now();
  let currentInterval = initialInterval;

  const checkCondition = async (): Promise<WaitConditionResult> => {
    const pageScreenshotAfterApplyingAction = (await resolvePage(page).screenshot({ fullPage: false })).toString(
      "base64",
    );

    const prompt = `
You are an AI-powered QA Agent designed to test web applications.

You are helping to determine if a wait condition has been met during a test flow.

<Context>
${previousSteps.length > 0
        ? `Previous steps completed:\n${previousSteps
          .map(
            (s, i) =>
              `${i + 1}. ${s.description}\n${s.data ? `   Data: ${JSON.stringify(s.data)}` : ""}`,
          )
          .join("\n")}`
        : "No previous steps."
      }

Last executed step: ${currentStep.description}
${nextStep ? `Next step: ${nextStep.description}` : ""}

Attached are before and after screenshots of the page surrounding the last executed step. Image 1 is before executing the step, and Image 2 is after executing the step.
</Context>

<WaitCondition>
${condition}
</WaitCondition>

<Rules>
- Assume last executed step has been performed on the page.
- Examine the screenshot carefully to determine if the wait condition has been met.
- Consider the context of the previous steps and last executed step when evaluating.
- The condition should be evaluated based on what is visually present on the page.
- Be practical - if the core condition appears to be satisfied, mark it as met.
- Don't be overly strict about exact text matching; focus on the intent of the condition.
</Rules>

<OutputFormat>
- \`conditionMet\`: A boolean indicating whether the wait condition has been met.
- \`reasoning\`: A brief string explaining why the condition is or is not met.
</OutputFormat>

Analyze the attached before and after screenshots and determine if the wait condition has been met.
`;

    const { output } = await generateText({
      model: resolveModel(getModelId("utility")),
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image", image: pageScreenshotBeforeApplyingAction },
            { type: "image", image: pageScreenshotAfterApplyingAction },
          ],
        },
      ],
      output: Output.object({ schema: waitConditionSchema }),
    });

    return output;
  };

  while (Date.now() - startTime < timeout) {
    try {
      const result = await checkCondition();

      if (result.conditionMet) {
        logger.info(`Condition met: ${result.reasoning}`);
        return result;
      }

      logger.debug(
        `Condition not met yet: ${result.reasoning}. Retrying in ${currentInterval}ms...`,
      );

      // 等待下一次轮询
      await new Promise((resolve) => setTimeout(resolve, currentInterval));

      // 指数退避：间隔翻倍，但不超过 maxInterval
      currentInterval = Math.min(currentInterval * 2, maxInterval);
    } catch (error) {
      logger.error({ err: error }, "Error checking condition");
      // 出错后等待再重试
      await new Promise((resolve) => setTimeout(resolve, currentInterval));
      currentInterval = Math.min(currentInterval * 2, maxInterval);
    }
  }

  // 已到超时时间，再执行一次最终检查
  const finalResult = await checkCondition();
  if (!finalResult.conditionMet) {
    logger.warn(`Wait condition timed out after ${timeout}ms: ${finalResult.reasoning}`);
  }
  return finalResult;
}

/**
 * 通过比较无障碍快照判断操作是否产生可观察效果。
 * 如果操作很可能成功则返回 true；如果看似静默失败则返回 false。
 */
export async function verifyActionEffect(
  input: PageInput,
  action: string,
  snapshotBefore: string,
): Promise<{ success: boolean }> {
  await waitForDOMStabilization(input); // Ensure DOM is stable before taking snapshot

  // 某些操作不一定会导致可见变化
  if (action === "hover" || action === "waitForText") {
    return { success: true };
  }

  const snapshotAfter = await safeSnapshot(input);

  // 快照完全相同时，操作很可能没有产生效果
  if (snapshotBefore.trim() === snapshotAfter.trim()) {
    throw new Error(`Action "${action}" appears to have had no effect on the page.`);
  }

  return { success: true };
}

/**
 * 生成一个随机且唯一的 10 位电话号码。
 */
export function generatePhoneNumber(): string {
  // 首位应为 1-9，避免以零开头
  const firstDigit = Math.floor(Math.random() * 9) + 1;
  // 剩余 9 位可以是 0-9
  const remainingDigits = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10)).join("");
  return `${firstDigit}${remainingDigits}`;
}
