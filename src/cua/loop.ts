import type { Page } from "@playwright/test";
import type OpenAI from "openai";
import { type AIGateway, getModelId } from "../config";
import { logger } from "../logger";
import { waitForDOMStabilization } from "../utils";
import { executeAction, type ComputerAction } from "./actions";
import { getOpenAIClient } from "./client";

export type RunCUALoopOptions = {
  page: Page;
  /** 首次发送给模型的自然语言指令。 */
  instruction: string;
  /** 放弃前允许的最多 computer_call 回合数。 */
  maxSteps: number;
  /** 此信号触发时中止循环（对应步骤或用户流程超时）。 */
  abortSignal?: AbortSignal;
  /** 模型输出中出现推理文本时触发的回调。 */
  onReasoning?: (reasoning: string) => void;
  /** 可选的客户端覆盖（用于测试）。 */
  client?: OpenAI;
  /** 本次调用解析出的网关。CUA 模式必须为 "none"，默认值也是 "none"。 */
  gateway?: AIGateway;
};

/**
 * Responses API CUA 接口的最小本地类型定义。当前安装的 OpenAI SDK 类型
 * 尚未包含 `computer` 工具和 `computer_call` 项，因此这里只描述读取的字段。
 * 未知或额外字段会原样保留。
 */
type CUAOutputItem = {
  type: string;
  id?: string;
  call_id?: string;
  actions?: ComputerAction[];
  action?: ComputerAction;
  summary?: Array<{ text?: string }>;
  content?: Array<{ text?: string }>;
  text?: string;
};

type CUAResponse = {
  id: string;
  output?: CUAOutputItem[];
  output_text?: string;
};

type OpenAIWithResponses = OpenAI & {
  responses: {
    create: (body: unknown, opts?: { signal?: AbortSignal }) => Promise<CUAResponse>;
  };
};

type OpenAIErrorLike = {
  status?: number;
  message?: string;
  error?: unknown;
  response?: { data?: unknown };
  body?: unknown;
};

/**
 * CUA 操作循环。
 *
 * 协议（OpenAI Responses API）：
 *   1. 发送初始指令和内置 `computer` 工具。
 *   2. 从 response.output 中读取 `computer_call` 项；若不存在，表示模型已完成。
 *   3. 通过 Playwright 执行 `actions` 数组中的每个操作。
 *   4. 截图，并以相同 `call_id` 将截图作为 `computer_call_output` 发回，
 *      使用 `previous_response_id` 串联上下文。
 *   5. 持续循环，直到不再出现 `computer_call` 项（或达到 maxSteps / 中止）。
 */
export async function runCUALoop({
  page,
  instruction,
  maxSteps,
  abortSignal,
  onReasoning,
  client,
  gateway,
}: RunCUALoopOptions): Promise<string> {
  const openai = (client ?? getOpenAIClient(gateway ?? "none")) as OpenAIWithResponses;
  const model = getModelId("cua");

  // 当前（2026 年）API：gpt-5.5 使用更简单的 `{ type: "computer" }` 工具。
  // 模型会根据收到的截图推断显示尺寸，因此工具规范中不发送
  // display_width/display_height/environment。
  // （旧版 `computer_use_preview` 工具和 `computer-use-preview` 模型预计于
  // 2026-07-23 停用。）
  const tool = { type: "computer" };

  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  logger.debug(
    `[cua] starting loop — model=${model} viewport=${viewport.width}x${viewport.height} maxSteps=${maxSteps}`,
  );

  const initialRequest = {
    model,
    reasoning: { effort: "medium" },
    tools: [tool],
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: instruction }],
      },
    ],
    truncation: "auto",
  };

  let response: CUAResponse;
  try {
    response = await openai.responses.create(initialRequest, { signal: abortSignal });
  } catch (err: unknown) {
    const e = err as OpenAIErrorLike;
    logger.error(
      `[cua] initial request failed: status=${e?.status ?? "?"} msg=${e?.message ?? err} ` +
      `model=${model} tool=${JSON.stringify(tool)} ` +
      `body=${JSON.stringify(e?.error ?? e?.response?.data ?? e?.body ?? {})}`,
    );
    // 如果返回通用 400 且没有 `param`，通常表示账户无权使用
    // CUA 模型或 Responses API 的内置 `computer` 工具。
    if (e?.status === 400) {
      logger.error(
        `[cua] if no "param" detail is shown above, verify your OpenAI API key has access to "${model}" ` +
        `and the built-in "computer" tool on the Responses API ` +
        `(https://platform.openai.com/settings/organization/limits).`,
      );
    }
    throw err;
  }

  for (let turn = 0; turn < maxSteps; turn++) {
    if (abortSignal?.aborted) {
      throw new Error("CUA loop aborted");
    }

    emitReasoning(response, onReasoning);

    const call = findComputerCall(response);
    if (!call) {
      logger.debug(`[cua] loop ended at turn=${turn} (no computer_call in output)`);
      return extractFinalText(response);
    }

    const actions = rewriteAddressBarNavigation(extractActions(call));
    for (const action of actions) {
      if (abortSignal?.aborted) throw new Error("CUA loop aborted");
      await executeAction(page, action);
    }

    await waitForDOMStabilization(page).catch((err) => {
      logger.debug(`[cua] waitForDOMStabilization failed (continuing): ${err}`);
    });

    const screenshotB64 = (await page.screenshot({ fullPage: false })).toString("base64");

    response = await openai.responses.create(
      {
        model,
        tools: [tool],
        previous_response_id: response.id,
        input: [
          {
            type: "computer_call_output",
            call_id: call.call_id,
            output: {
              type: "computer_screenshot",
              image_url: `data:image/png;base64,${screenshotB64}`,
            },
          },
        ],
        truncation: "auto",
      },
      { signal: abortSignal },
    );
  }

  logger.warn(`[cua] loop hit maxSteps=${maxSteps} without model stopping`);
  return extractFinalText(response);
}

/**
 * 从最终响应中提取任何 `message`/`output_text` 内容，
 * 以便调用方（如 `runUserFlow`）可将其交给断言 JSON 解析器。
 * 如果不存在文本内容则返回 ""。
 */
function extractFinalText(response: CUAResponse): string {
  if (typeof response.output_text === "string" && response.output_text.length > 0) {
    return response.output_text;
  }
  const output = response.output;
  if (!Array.isArray(output)) return "";
  const parts: string[] = [];
  for (const item of output) {
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const c of item.content) {
        if (typeof c?.text === "string") parts.push(c.text);
      }
    } else if (item.type === "output_text" && typeof item.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("\n").trim();
}

function findComputerCall(response: CUAResponse): CUAOutputItem | null {
  const output = response.output;
  if (!Array.isArray(output)) return null;
  return output.find((item) => item?.type === "computer_call") ?? null;
}

/**
 * computer_call 可以携带 `actions[]` 数组（较新的结构），
 * 或单个 `action` 对象（较旧的结构）。此处统一转换为数组。
 */
function extractActions(call: CUAOutputItem): ComputerAction[] {
  if (Array.isArray(call.actions)) return call.actions;
  if (call.action) return [call.action];
  return [];
}

/**
 * CUA 模型常通过模拟浏览器地址栏快捷键进行导航：
 * keypress(Ctrl/Cmd+L) → type(url) → keypress(Enter)。Playwright
 * 直接控制页面，没有浏览器 UI，因此这些按键不会生效，页面也不会导航。
 * 检测到这种三步模式后，将其合并为底层使用 page.goto() 的单个 goto 操作。
 */
function rewriteAddressBarNavigation(actions: ComputerAction[]): ComputerAction[] {
  const result: ComputerAction[] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const b = actions[i + 1];
    const c = actions[i + 2];
    if (isAddressBarFocus(a) && isUrlType(b) && isEnter(c)) {
      const url = (b as { text: string }).text.trim();
      result.push({ type: "goto", url });
      logger.debug(`[cua] rewrote address-bar navigation pattern → goto ${url}`);
      i += 2;
      continue;
    }
    result.push(a);
  }
  return result;
}

function isAddressBarFocus(action: ComputerAction | undefined): boolean {
  if (!action || action.type !== "keypress") return false;
  const keys = ((action as { keys?: string[] }).keys ?? []).map((k) => k.toUpperCase());
  if (keys.length !== 2 || !keys.includes("L")) return false;
  return keys.some((k) => k === "CTRL" || k === "CONTROL" || k === "META" || k === "CMD" || k === "COMMAND");
}

function isUrlType(action: ComputerAction | undefined): boolean {
  if (!action || action.type !== "type") return false;
  const text = (action as { text?: string }).text;
  return typeof text === "string" && /^https?:\/\//i.test(text.trim());
}

function isEnter(action: ComputerAction | undefined): boolean {
  if (!action || action.type !== "keypress") return false;
  const keys = ((action as { keys?: string[] }).keys ?? []).map((k) => k.toUpperCase());
  return keys.length === 1 && (keys[0] === "ENTER" || keys[0] === "RETURN");
}

function emitReasoning(response: CUAResponse, onReasoning?: (r: string) => void) {
  if (!onReasoning) return;
  const output = response.output;
  if (!Array.isArray(output)) return;
  for (const item of output) {
    if (item.type === "reasoning" && Array.isArray(item.summary)) {
      for (const s of item.summary) {
        if (typeof s?.text === "string") onReasoning(s.text);
      }
    }
  }
}
