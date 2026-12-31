import { generateText, ModelMessage, Output } from "ai";
import { z } from "zod";
import { getConsensusPolicy, getModelId } from "./config";
import { ASSERTION_MODEL_TIMEOUT, THINKING_BUDGET_DEFAULT } from "./constants";
import { logger } from "./logger";
import { resolveModel } from "./models";
import { AssertionResult, AssertionOptions } from "./types";
import { resolvePage, safeSnapshot, withTimeout } from "./utils";
import { assertVideoFile, deleteGeminiFile, uploadVideoToGemini } from "./video";

const assertionSchema = z.object({
  assertionPassed: z.boolean().describe("Indicates whether the assertion passed or not."),
  confidenceScore: z
    .number()
    .describe("Confidence score of the assertion, between 0 and 100."),
  reasoning: z
    .string()
    .describe(
      "Brief explanation of the reasoning behind your decision - explain why the assertion passed or failed.",
    ),
});

/**
 * 多模型共识断言引擎。
 * 并行运行 Claude 和 Gemini；如果意见不一致，由第三个模型（仲裁器）作最终决定。
 * 只有两个模型意见一致（或仲裁器判定通过）时，断言才会通过。
 * 断言失败时会使用新的页面快照自动重试一次。
 *
 * @param options - 断言配置
 * @param options.page - 用于生成快照的 Playwright 页面实例
 * @param options.assertion - 待验证的自然语言断言（例如“购物车中有 3 件商品”）
 * @param options.expect - 用于断言失败时使测试失败的 Playwright expect 函数
 * @param options.effort - "low"（默认）或 "high"；high 会启用深度分析模式
 * @param options.images - 可选的 base64 截图，供模型分析
 * @param options.failSilently - 为 true 时返回结果但不使测试失败
 * @param options.test - 用于附加元数据的 Playwright 测试实例
 * @returns 断言结果摘要字符串
 * @throws 断言失败时通过 expect 使 Playwright 测试失败（除非启用 failSilently）
 *
 * @example
 * ```typescript
 * await assert({
 *   page,
 *   assertion: "The dashboard shows 3 active projects",
 *   expect,
 *   effort: "high",
 * });
 * ```
 */

export const assert = async ({
  page,
  assertion,
  test,
  expect,
  effort = "low",
  images,
  failSilently,
  maxRetries = 1,
  onRetry = (retryCount: number, previousResult: AssertionResult) => { },
  video,
  videoFilePath,
}: AssertionOptions): Promise<string> => {
  const thinkingEnabled = effort === "high";

  // 视频断言路径：提供录像后，使用支持视频的 Gemini 模型评估整个录像。
  // 此处无法使用共识机制（Claude 不接受视频输入），因此只调用单个模型。
  // 下方的截图/快照路径保持不变。
  if (video && videoFilePath) {
    logger.debug({ assertion, videoFilePath }, "Running video assertion path");
    const runVideoAssertion = async (): Promise<AssertionResult> => {
      const file = await uploadVideoToGemini(videoFilePath);
      try {
        return await assertVideoFile({
          assertion,
          fileUri: file.uri,
          fileMimeType: file.mimeType,
        });
      } finally {
        await deleteGeminiFile(file.name);
      }
    };

    let videoResult = await runVideoAssertion();
    for (let retry = 0; retry < maxRetries && !videoResult.assertionPassed; retry++) {
      logger.debug("Video assertion failed, retrying...");
      onRetry(retry, videoResult);
      videoResult = await runVideoAssertion();
    }

    test?.info().annotations.push({
      type: "AI Summary (video analysis)",
      description: videoResult.reasoning,
    });

    const status = videoResult.assertionPassed ? "✅ passed" : "❌ failed";
    if (!failSilently) {
      expect(videoResult.assertionPassed, videoResult.reasoning).toBe(true);
    }
    return `${videoResult.reasoning}\n\n[Assertion ${status}]`;
  }

  const runFullAssertion = async (): Promise<AssertionResult> => {
    const snapshot = await safeSnapshot(page);
    const imageContent = images
      ? images.map((image) => ({ type: "image" as const, image }))
      : [
        {
          type: "image" as const,
          image: (await resolvePage(page).screenshot({ fullPage: false })).toString("base64"),
        },
      ];

    const basePrompt = `
You are an AI-powered QA Agent designed to test web applications.

You have access to the following information. Based on this information, you'll tell us whether the assertion provided below should pass or not.
${!images
        ? `
- An accessibility snapshot of the current page, which provides a detailed structure of the DOM
- A screenshot of the current page`
        : "- Screenshots from various stages of the user flow"
      }

${!images
        ? `
<Snapshot>
${snapshot}
</Snapshot>
`
        : ""
      }

<Assertion>
${assertion}
</Assertion>

<Rules>
- First use the attached screenshot(s) to visually inspect the page and try to verify the assertion.
- Only if the screenshot is not sufficient, use the accessibility snapshot (if supplied) to verify the assertion.
- Don't create additional assertion conditions on your own - only consider the exact assertion provided above.
- The assertion should pass if either the screenshot or the accessibility snapshot supports it.
- Don't be overly strict or pedantic about exact wording. Focus on the intent and objective of the assertion rather than literal text matching.
- Think like a practical QA tester - if the core functionality or state being asserted is present, the assertion should pass even if minor details differ.
</Rules>

<OutputFormat>
    The output should contain the following information:
    - \`assertionPassed\`: A boolean indicating whether the assertion passed or not.
    - \`confidenceScore\`: A number between 0 and 100 indicating the confidence score of the assertion.
    - \`reasoning\`: A brief string explaining the reasoning behind the assertion.
</OutputFormat>

Never hallucinate. Be truthful and if you are not sure, use a low confidence score.
`;

    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: basePrompt,
          },
          ...imageContent,
        ],
      },
    ];

    // Claude 断言函数
    const getClaudeAssertion = async (): Promise<AssertionResult> => {
      // 首先获取 Claude 的文本响应，如已启用则包含思考过程
      const { text } = await generateText({
        model: resolveModel(getModelId("assertionPrimary")),
        temperature: 0,
        providerOptions: thinkingEnabled
          ? {
            anthropic: {
              thinking: { type: "enabled", budgetTokens: THINKING_BUDGET_DEFAULT },
            },
            openrouter: {
              reasoning: { max_tokens: THINKING_BUDGET_DEFAULT },
            },
          }
          : undefined,
        messages,
      });

      // 使用 Haiku 将 Claude 的响应转换为结构化格式
      const { output } = await generateText({
        model: resolveModel(getModelId("assertionPrimary")),
        temperature: 0.1,
        prompt: `Convert the following text output into a valid JSON object with the specified properties:\n\n${text}`,
        output: Output.object({ schema: assertionSchema }),
      });

      return output;
    };

    // Gemini 断言函数
    const getGeminiAssertion = async (): Promise<AssertionResult> => {
      const { output } = await generateText({
        model: resolveModel(getModelId("assertionSecondary")),
        temperature: 0,
        providerOptions: thinkingEnabled
          ? {
            google: {
              thinkingConfig: {
                thinkingBudget: THINKING_BUDGET_DEFAULT,
              },
            },
            openrouter: {
              reasoning: { max_tokens: THINKING_BUDGET_DEFAULT },
            },
          }
          : undefined,
        messages,
        output: Output.object({ schema: assertionSchema }),
      });

      return output;
    };

    // 使用启用思考功能的 Gemini 2.5 Pro 作为仲裁函数
    const getArbiterDecision = async (
      claudeResult: AssertionResult,
      geminiResult: AssertionResult,
    ): Promise<AssertionResult> => {
      const arbiterPrompt = `
You are an AI arbiter tasked with resolving a disagreement between two AI models about an assertion.

Claude's Assessment:
- Assertion Passed: ${claudeResult.assertionPassed}
- Confidence: ${claudeResult.confidenceScore}%
- Reasoning: ${claudeResult.reasoning}

Gemini's Assessment:
- Assertion Passed: ${geminiResult.assertionPassed}
- Confidence: ${geminiResult.confidenceScore}%
- Reasoning: ${geminiResult.reasoning}

${!images
          ? `
<Snapshot>
${snapshot}
</Snapshot>
`
          : ""
        }

<Assertion>
${assertion}
</Assertion>

Please carefully review the evidence (screenshot and accessibility snapshot (when provided)) and make the final determination. Consider both models' reasoning but make your own independent assessment.

<Rules>
- Make your own independent evaluation based on the evidence
- Don't simply pick one model's answer - analyze the situation yourself
- Provide clear reasoning for your decision
- Be decisive - this is the final answer
- First use the attached screenshot(s) to visually inspect the page and try to verify the assertion.
- Only if the screenshot is not sufficient, use the accessibility snapshot (if supplied) to verify the assertion.
- Don't create additional assertion conditions on your own - only consider the exact assertion provided above.
- The assertion should pass if either the screenshot or the accessibility snapshot supports it.
- Don't be overly strict or pedantic about exact wording. Focus on the intent and objective of the assertion rather than literal text matching.
- Think like a practical QA tester - if the core functionality or state being asserted is present, the assertion should pass even if minor details differ.
</Rules>
`;

      const arbiterMessages: ModelMessage[] = [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: arbiterPrompt,
            },
            ...imageContent,
          ],
        },
      ];

      const { output } = await generateText({
        model: resolveModel(getModelId("assertionArbiter")),
        temperature: 0,
        providerOptions: {
          google: {
            thinkingConfig: {
              thinkingBudget: THINKING_BUDGET_DEFAULT,
            },
          },
          openrouter: {
            reasoning: { max_tokens: THINKING_BUDGET_DEFAULT },
          },
        },
        messages: arbiterMessages,
        output: Output.object({ schema: assertionSchema }),
      });

      return output;
    };

    const runAssertion = async (attempt = 0): Promise<AssertionResult> => {
      try {
        // 并行运行两个模型以提升速度
        const [claudeResult, geminiResult] = await Promise.all([
          withTimeout(getClaudeAssertion(), ASSERTION_MODEL_TIMEOUT),
          withTimeout(getGeminiAssertion(), ASSERTION_MODEL_TIMEOUT),
        ]);

        // 检查模型在 assertionPassed 上是否意见不一致
        if (claudeResult.assertionPassed !== geminiResult.assertionPassed) {
          const policy = getConsensusPolicy();

          if (policy === "fail-on-disagreement") {
            logger.debug(
              "Models disagree on assertion result; failing per consensusPolicy=fail-on-disagreement.",
            );
            const lower = Math.min(
              claudeResult.confidenceScore,
              geminiResult.confidenceScore,
            );
            return {
              assertionPassed: false,
              confidenceScore: Math.round(lower),
              reasoning:
                `Assertion failed: models disagreed and consensusPolicy is "fail-on-disagreement".\n` +
                `Claude (passed=${claudeResult.assertionPassed}, ${claudeResult.confidenceScore}%): ${claudeResult.reasoning}\n` +
                `Gemini (passed=${geminiResult.assertionPassed}, ${geminiResult.confidenceScore}%): ${geminiResult.reasoning}`,
            };
          }

          logger.debug("Models disagree on assertion result, consulting arbiter...");
          const arbiterResult = await withTimeout(
            getArbiterDecision(claudeResult, geminiResult),
            ASSERTION_MODEL_TIMEOUT,
          );

          return {
            assertionPassed: arbiterResult.assertionPassed,
            confidenceScore: arbiterResult.confidenceScore,
            reasoning: arbiterResult.reasoning,
          };
        }

        // 只有两个模型都判定应通过时，断言才通过
        const assertionPassed = claudeResult.assertionPassed && geminiResult.assertionPassed;

        // 计算平均置信度
        const confidenceScore = (claudeResult.confidenceScore + geminiResult.confidenceScore) / 2;

        // 当前为了简单，采用 Gemini 的推理内容
        const reasoning = geminiResult.reasoning;

        return {
          assertionPassed,
          confidenceScore: Math.round(confidenceScore),
          reasoning,
        };
      } catch (error) {
        if (attempt < 1) {
          logger.debug("Retrying assertion due to error...");
          return await runAssertion(attempt + 1);
        }
        logger.error({ err: error }, "Error running assertions after multiple retries");
        throw error;
      }
    };

    return await runAssertion();
  };

  // 断言失败时重试一次
  let result = await runFullAssertion();

  for (let retry = 0; retry < maxRetries && !result.assertionPassed; retry++) {
    logger.debug("Assertion failed, retrying with fresh snapshot and screenshot...");
    onRetry(retry, result);
    result = await runFullAssertion();
  }

  const { assertionPassed, reasoning } = result;

  test?.info().annotations.push({
    type: "AI Summary",
    description: reasoning,
  });

  const expectStatus = assertionPassed ? "✅ passed" : "❌ failed";

  if (!failSilently) {
    expect(assertionPassed, reasoning).toBe(true);
  }

  return `${reasoning}\n\n[Assertion ${expectStatus}]`;
};
