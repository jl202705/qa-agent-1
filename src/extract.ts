import { generateText, Output } from "ai";
import { z } from "zod";
import { getModelId } from "./config";
import { resolveModel } from "./models";
import { ValidationError } from "./errors";
import { GlobalPlaceholders, LocalPlaceholders, saveGlobalValues } from "./data-cache";
import { logger } from "./logger";
import { ExtractionConfig } from "./types";
import { safeSnapshot } from "./utils";
import { createTabManager } from "./utils/tab-manager";

const extractionSchema = z.object({
  extractedValue: z.string().describe("The extracted value based on the prompt"),
});

/**
 * 使用 AI 从页面快照和 URL 中提取数据。
 * 使用 Gemini 2.5 Flash，以实现快速且准确的提取。
 *
 * @param snapshot - 页面无障碍快照
 * @param url - 当前页面 URL
 * @param prompt - 描述提取内容的提示词
 * @returns 提取出的字符串值
 *
 * @example
 * ```typescript
 * const token = await extractDataWithAI({
 *   snapshot: await safeSnapshot(page),
 *   url: page.url(),
 *   prompt: 'Extract the token query parameter value from the URL'
 * });
 * // 返回："abc123"
 * ```
 */
export async function extractDataWithAI({
  snapshot,
  url,
  prompt,
}: {
  snapshot: string;
  url: string;
  prompt: string;
}): Promise<string> {
  const { output } = await generateText({
    model: resolveModel(getModelId("utility")),
    temperature: 0,
    output: Output.object({ schema: extractionSchema }),
    prompt: `You are an AI assistant that extracts specific data from web pages.

Given the following page snapshot and URL, extract the value described in the extraction prompt.

<URL>
${url}
</URL>

<PageSnapshot>
${snapshot}
</PageSnapshot>

<ExtractionPrompt>
${prompt}
</ExtractionPrompt>

<Rules>
- Extract exactly what is requested in the prompt
- If extracting from the URL, parse query parameters, path segments, or hash values as needed
- If extracting from the page content, find the relevant text in the snapshot
- Return only the extracted value, not the surrounding context
- If the value cannot be found, return an empty string
</Rules>

Return the extracted value.`,
  });

  return output.extractedValue;
}

/**
 * 执行 `extract` 步骤：使用 AI 从当前页面提取值，并存入指定作用域，
 * 后续步骤可通过占位符引用该值。
 *
 * - scope "local"（默认）→ 存入 `localValues`，表示为 {{run.<as>}}，
 *   仅在当前 runSteps 调用中可用。
 * - scope "global" → 存入 `globalValues`，表示为 {{global.<as>}}，
 *   并在 Redis 中以 `executionId` 为键持久化，因此后续具有相同
 *   executionId 的 runSteps 调用可以读取该值。此模式需要 `executionId`。
 */
export async function applyExtraction({
  extract,
  tabManager,
  localValues,
  globalValues,
  executionId,
}: {
  extract: ExtractionConfig;
  tabManager: ReturnType<typeof createTabManager>;
  localValues: LocalPlaceholders;
  globalValues?: GlobalPlaceholders;
  executionId?: string;
}): Promise<void> {
  const snapshot = await safeSnapshot(tabManager);
  const url = tabManager.active().url();
  const extracted = await extractDataWithAI({
    snapshot,
    url,
    prompt: extract.prompt,
  });

  const scope = extract.scope ?? "local";

  if (scope === "global") {
    if (!executionId || !globalValues) {
      // 理论上应在 processPlaceholders 阶段提前拦截，这里作为防御性校验。
      throw new ValidationError(
        `extract with scope "global" requires an executionId. Cannot extract "${extract.as}" into the global scope.`,
      );
    }
    const placeholderKey = `{{global.${extract.as}}}`;
    globalValues[placeholderKey] = extracted;
    // 持久化，以便后续具有相同 executionId 的 runSteps 调用可以读取。
    await saveGlobalValues(executionId, globalValues);
    logger.info(`Extracted {{global.${extract.as}}}: "${extracted}"`);
  } else {
    const placeholderKey = `{{run.${extract.as}}}`;
    localValues[placeholderKey] = extracted;
    logger.info(`Extracted {{run.${extract.as}}}: "${extracted}"`);
  }
}
