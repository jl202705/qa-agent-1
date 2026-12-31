import { ConfigurationError, ValidationError } from "./errors";
import shortid from "shortid";
import { getConfig } from "./config";
import { extractEmailContent } from "./email";
import { GLOBAL_VALUES_TTL_SECONDS } from "./constants";
import { logger } from "./logger";
import { getRedis } from "./redis";
import { Step } from "./types";
import { generatePhoneNumber } from "./utils";

// =============================================================================
// 类型
// =============================================================================

/**
 * 每次 runSteps 调用都会重新生成的本地占位符。
 * 这些值不会持久化，并且每次都会重新生成。
 */
export type LocalPlaceholders = {
  "{{run.shortid}}": string;
  "{{run.fullName}}": string;
  "{{run.email}}": string;
  "{{run.dynamicEmail}}": string;
  "{{run.phoneNumber}}": string;
} & {
  // 运行时通过 scope 为 "local" 的 `extract` 提取的值存为 {{run.<as>}}。
  [key: string]: string;
};

/**
 * 一次执行中的所有测试共享的全局占位符。
 * 这些值会持久化到 Redis，具有相同 executionId 的后续 runSteps 调用会加载它们。
 */
export type GlobalPlaceholders = {
  "{{global.shortid}}": string;
  "{{global.fullName}}": string;
  "{{global.email}}": string;
  "{{global.dynamicEmail}}": string;
  "{{global.phoneNumber}}": string;
} & {
  // 运行时通过 scope 为 "global" 的 `extract` 提取的值存为 {{global.<as>}}。
  [key: string]: string;
};

/**
 * 使用 {{data.key}} 语法的项目数据占位符。
 * 这些值存储在 Redis 中，并通过项目设置管理。
 */
export type ProjectDataPlaceholders = Record<string, string>;

export type AssertionItem = {
  assertion: string;
  effort?: "low" | "high";
  images?: string[];
  /**
   * 为 true 时，`runSteps` 会在执行周边步骤时录制视频，
   * 并将录像交给断言评估。适用于截图可能漏掉的短暂 UI（如提示框）。
   */
  video?: boolean;
};

export type ProcessPlaceholdersResult = {
  processedSteps: Step[];
  processedAssertions?: AssertionItem[];
  localValues: LocalPlaceholders;
  globalValues?: GlobalPlaceholders;
  projectDataValues?: ProjectDataPlaceholders;
  hasGlobalPlaceholders: boolean;
};

// =============================================================================
// 常量
// =============================================================================

/**
 * 匹配邮件提取占位符的模式。
 * 格式：{{email.<type>:<prompt>}} 或 {{email.<type>:<prompt>:<email>}}
 * 示例：
 *   - {{email.otp:get the 6 digit verification code}}
 *   - {{email.otp:get the 6 digit verification code:sandeep@bug0.ai}}
 *   - {{email.link:get the magic link url}}
 *   - {{email.code:get the confirmation code}}
 */
export const EMAIL_EXTRACTION_PATTERN = /\{\{email\.(\w+):([^:}]+)(?::([^}]+))?\}\}/;

export const LOCAL_PLACEHOLDER_KEYS: (keyof LocalPlaceholders)[] = [
  "{{run.shortid}}",
  "{{run.fullName}}",
  "{{run.email}}",
  "{{run.dynamicEmail}}",
  "{{run.phoneNumber}}",
];

export const GLOBAL_PLACEHOLDER_KEYS: (keyof GlobalPlaceholders)[] = [
  "{{global.shortid}}",
  "{{global.fullName}}",
  "{{global.email}}",
  "{{global.dynamicEmail}}",
  "{{global.phoneNumber}}",
];

/** Pattern to detect any global placeholder in text */
const GLOBAL_PLACEHOLDER_PATTERN = /\{\{global\.\w+\}\}/;

/** Pattern to detect any project data placeholder in text */
const PROJECT_DATA_PLACEHOLDER_PATTERN = /\{\{data\.(\w+)\}\}/g;

// =============================================================================
// Redis 操作（全局值）
// =============================================================================

/**
 * 生成用于存储一次执行全局值的 Redis 键。
 */
function getRedisKey(executionId: string): string {
  return `execution:${executionId}:globals`;
}

/**
 * 根据执行 ID 从 Redis 获取全局值。
 * 如果不存在值则返回 null。
 */
export async function getGlobalValues(
  executionId: string,
): Promise<Partial<GlobalPlaceholders> | null> {
  const redis = getRedis();
  if (!redis) return null;
  const key = getRedisKey(executionId);
  const values = await redis.hgetall(key);

  if (!values || Object.keys(values).length === 0) {
    return null;
  }

  return values as Partial<GlobalPlaceholders>;
}

/**
 * 根据执行 ID 将全局值保存到 Redis。
 * 为该键设置 24 小时 TTL。
 */
export async function saveGlobalValues(
  executionId: string,
  values: GlobalPlaceholders,
): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  const key = getRedisKey(executionId);

  // 将所有值保存为哈希
  await redis.hset(key, values);

  // 设置 TTL
  await redis.expire(key, GLOBAL_VALUES_TTL_SECONDS);

  logger.debug(`Saved global values to Redis for execution: ${executionId}`);
}

// =============================================================================
// Redis 操作（项目数据）
// =============================================================================

/**
 * 生成用于存储项目数据的 Redis 键。
 */
function getProjectDataRedisKey(projectId: string): string {
  return `project:${projectId}:data`;
}

/**
 * 根据项目 ID 从 Redis 获取项目数据。
 * 如果不存在数据则返回空对象。
 */
export async function getProjectData(projectId: string): Promise<ProjectDataPlaceholders> {
  const redis = getRedis();
  if (!redis) return {};
  const key = getProjectDataRedisKey(projectId);
  const values = await redis.hgetall(key);

  if (!values || Object.keys(values).length === 0) {
    return {};
  }

  return values as ProjectDataPlaceholders;
}

// =============================================================================
// 值生成
// =============================================================================

/**
 * 为占位符生成本地值。
 * 每次 runSteps 调用都会重新生成。
 */
export async function generateLocalValues(): Promise<LocalPlaceholders> {
  const { faker } = await import("@faker-js/faker");
  const { v4: uuidv4 } = await import("uuid");
  const emailDomain = getConfig().email?.domain;

  return {
    "{{run.shortid}}": shortid.generate(),
    "{{run.fullName}}": faker.person.fullName(),
    "{{run.email}}": faker.internet.email(),
    "{{run.dynamicEmail}}": emailDomain ? `e2e-tester-${uuidv4()}@${emailDomain}` : "",
    "{{run.phoneNumber}}": generatePhoneNumber(),
  };
}

/**
 * 生成全局值，并复用已提供的已有值。
 * 对 existingValues 中已有的键不会重新生成。
 */
export async function generateGlobalValues(
  existingValues: Partial<GlobalPlaceholders> | null,
): Promise<GlobalPlaceholders> {
  const { faker } = await import("@faker-js/faker");
  const { v4: uuidv4 } = await import("uuid");
  const emailDomain = getConfig().email?.domain;

  return {
    // 保留运行时提取的 {{global.<as>}} 值，使其能跨 runSteps 调用保留。
    ...(existingValues ?? {}),
    "{{global.shortid}}": existingValues?.["{{global.shortid}}"] ?? shortid.generate(),
    "{{global.fullName}}": existingValues?.["{{global.fullName}}"] ?? faker.person.fullName(),
    "{{global.email}}": existingValues?.["{{global.email}}"] ?? faker.internet.email(),
    "{{global.dynamicEmail}}":
      existingValues?.["{{global.dynamicEmail}}"] ??
      (emailDomain ? `e2e-tester-${uuidv4()}@${emailDomain}` : ""),
    "{{global.phoneNumber}}": existingValues?.["{{global.phoneNumber}}"] ?? generatePhoneNumber(),
  };
}

// =============================================================================
// 占位符检测
// =============================================================================

/**
 * 检查任意文本是否包含全局占位符。
 */
export function containsGlobalPlaceholder(text: string): boolean {
  return GLOBAL_PLACEHOLDER_PATTERN.test(text);
}

/**
 * 扫描步骤中是否包含全局占位符。
 * 如果任一步骤描述、数据值或脚本包含全局占位符，则返回 true。
 */
export function stepsContainGlobalPlaceholders(
  steps: {
    description: string;
    data?: Record<string, string>;
    script?: string;
    waitUntil?: string;
  }[],
): boolean {
  for (const step of steps) {
    if (containsGlobalPlaceholder(step.description)) {
      return true;
    }

    if (step.data) {
      for (const value of Object.values(step.data)) {
        if (containsGlobalPlaceholder(value)) {
          return true;
        }
      }
    }

    if (step.script && containsGlobalPlaceholder(step.script)) {
      return true;
    }

    if (step.waitUntil && containsGlobalPlaceholder(step.waitUntil)) {
      return true;
    }
  }

  return false;
}

/**
 * 扫描断言中是否包含全局占位符。
 */
export function assertionsContainGlobalPlaceholders(assertions?: { assertion: string }[]): boolean {
  if (!assertions) return false;

  for (const item of assertions) {
    if (containsGlobalPlaceholder(item.assertion)) {
      return true;
    }
  }

  return false;
}

/**
 * 检查任意文本是否包含项目数据占位符。
 */
export function containsProjectDataPlaceholder(text: string): boolean {
  // 正在使用全局正则表达式，因此重置 lastIndex
  PROJECT_DATA_PLACEHOLDER_PATTERN.lastIndex = 0;
  return PROJECT_DATA_PLACEHOLDER_PATTERN.test(text);
}

/**
 * 扫描步骤中是否包含项目数据占位符。
 * 如果任一步骤描述、数据值或脚本包含项目数据占位符，则返回 true。
 */
export function stepsContainProjectDataPlaceholders(
  steps: {
    description: string;
    data?: Record<string, string>;
    script?: string;
    waitUntil?: string;
  }[],
): boolean {
  for (const step of steps) {
    if (containsProjectDataPlaceholder(step.description)) {
      return true;
    }

    if (step.data) {
      for (const value of Object.values(step.data)) {
        if (containsProjectDataPlaceholder(value)) {
          return true;
        }
      }
    }

    if (step.script && containsProjectDataPlaceholder(step.script)) {
      return true;
    }

    if (step.waitUntil && containsProjectDataPlaceholder(step.waitUntil)) {
      return true;
    }
  }

  return false;
}

// =============================================================================
// 占位符替换
// =============================================================================

/**
 * 使用对应值替换字符串中的动态占位符。
 * 支持 {{run.*}}、{{global.*}} 和 {{data.*}} 占位符。
 */
export function replacePlaceholders(
  text: string,
  localValues: LocalPlaceholders,
  globalValues?: GlobalPlaceholders,
  projectDataValues?: ProjectDataPlaceholders,
): string {
  let result = text;

  // 使用 dynamicEmail 占位符时，如果未配置邮件供应商则抛出错误
  const dynamicEmailPlaceholders = ["{{run.dynamicEmail}}", "{{global.dynamicEmail}}"];
  for (const placeholder of dynamicEmailPlaceholders) {
    if (result.includes(placeholder) && !getConfig().email) {
      throw new ConfigurationError(
        `Email provider not configured. Call configure({ email: ... }) before using ${placeholder}.`,
      );
    }
  }

  // 替换 {{run.*}} 占位符
  for (const [placeholder, value] of Object.entries(localValues)) {
    result = result.split(placeholder).join(value);
  }

  // 替换 {{global.*}} 占位符
  if (globalValues) {
    for (const [placeholder, value] of Object.entries(globalValues)) {
      result = result.split(placeholder).join(value);
    }
  }

  // 替换 {{data.key}} 占位符
  if (projectDataValues) {
    result = result.replace(/\{\{data\.(\w+)\}\}/g, (match, key) => {
      const value = projectDataValues[key];
      if (value === undefined) {
        logger.warn(`[ProjectData] Placeholder ${match} not found`);
        return match;
      }
      return value;
    });
  }

  return result;
}

// =============================================================================
// 主处理函数
// =============================================================================

/**
 * 处理步骤和断言，并使用一致的值替换动态占位符。
 * 支持 {{run.*}} 占位符（每次调用重新生成）、{{global.*}} 占位符
 * （通过 Redis 在一次执行中共享）以及 {{data.*}} 占位符（来自 Redis 的项目数据）。
 * 返回处理后的步骤、断言及生成的值。
 */
export async function processPlaceholders(
  steps: Step[],
  assertions?: AssertionItem[],
  executionId?: string,
  projectId?: string,
): Promise<ProcessPlaceholdersResult> {
  // 检查是否在未提供 executionId 时使用了全局占位符
  const hasGlobalPlaceholders =
    stepsContainGlobalPlaceholders(steps) || assertionsContainGlobalPlaceholders(assertions);

  if (hasGlobalPlaceholders && !executionId) {
    throw new ValidationError(
      "{{global.*}} placeholders require an executionId. " +
      "Please provide executionId in runSteps options to use global placeholders.",
    );
  }

  // 检查是否有步骤在未提供 executionId 时提取全局作用域数据
  const hasGlobalExtract = steps.some((step) => step.extract?.scope === "global");

  if (hasGlobalExtract && !executionId) {
    throw new ValidationError(
      'extract with scope "global" requires an executionId. ' +
      "Please provide executionId in runSteps options to extract values into the global scope.",
    );
  }

  // 检查是否在未提供 projectId 时使用了项目数据占位符
  const hasProjectDataPlaceholders = stepsContainProjectDataPlaceholders(steps);

  if (hasProjectDataPlaceholders && !projectId) {
    throw new ValidationError(
      "{{data.*}} placeholders require a projectId. " +
      "Please provide projectId in runSteps options to use project data placeholders.",
    );
  }

  // 生成新的运行级值（每次 runSteps 调用都会重新生成）
  const localValues = await generateLocalValues();

  // 如果提供了 executionId，则处理全局值
  let globalValues: GlobalPlaceholders | undefined;
  if (executionId) {
    // 尝试从 Redis 加载已有全局值
    const existingGlobalValues = await getGlobalValues(executionId);

    // 生成全局值，并复用已有值
    globalValues = await generateGlobalValues(existingGlobalValues);

    // 将全局值写回 Redis（更新 TTL 并新增值）
    await saveGlobalValues(executionId, globalValues);

    logger.debug({ globalValues }, `Using global values for execution ${executionId}`);
  }

  // 如果提供了 projectId，则获取项目数据
  let projectDataValues: ProjectDataPlaceholders | undefined;
  if (projectId) {
    projectDataValues = await getProjectData(projectId);
    logger.debug({ projectDataValues }, `Using project data for project ${projectId}`);
  }

  // 深拷贝并处理步骤
  // 注意：邮件提取占位符（{{email.xxx:prompt}}）不会在此处解析。
  // 它们会在 runSteps 中紧邻每个步骤执行前进行延迟解析。
  const processedSteps = steps.map((step) => {
    const processedStep = { ...step };

    if (processedStep.data) {
      processedStep.data = { ...processedStep.data };
      for (const key in processedStep.data) {
        processedStep.data[key] = replacePlaceholders(
          processedStep.data[key],
          localValues,
          globalValues,
          projectDataValues,
        );
      }
    }

    // 如果存在脚本占位符，则进行处理
    if (processedStep.script) {
      processedStep.script = replacePlaceholders(
        processedStep.script,
        localValues,
        globalValues,
        projectDataValues,
      );
    }

    // 如果存在 waitUntil 占位符，则进行处理
    if (processedStep.waitUntil) {
      processedStep.waitUntil = replacePlaceholders(
        processedStep.waitUntil,
        localValues,
        globalValues,
        projectDataValues,
      );
    }

    return processedStep;
  });

  // 如果提供了断言，则进行处理
  let processedAssertions: AssertionItem[] | undefined;
  if (assertions) {
    processedAssertions = assertions.map((assertionItem) => ({
      ...assertionItem,
      assertion: replacePlaceholders(
        assertionItem.assertion,
        localValues,
        globalValues,
        projectDataValues,
      ),
    }));
  }

  return {
    processedSteps,
    processedAssertions,
    localValues,
    globalValues,
    projectDataValues,
    hasGlobalPlaceholders,
  };
}

/**
 * 获取用于邮件提取的动态邮件地址。
 * 仅当 preferGlobal 为 true（即当前步骤集确实引用了 {{global.*}} 占位符）时，
 * 优先使用全局邮件。否则始终返回运行级邮件，以便当前 runSteps 调用中的所有步骤共享同一个运行级邮件。
 */
export function getDynamicEmail(
  localValues: LocalPlaceholders,
  globalValues?: GlobalPlaceholders,
  preferGlobal = false,
): string {
  if (preferGlobal && globalValues?.["{{global.dynamicEmail}}"]) {
    return globalValues["{{global.dynamicEmail}}"];
  }
  return localValues["{{run.dynamicEmail}}"];
}

/**
 * 解析步骤数据中的邮件提取占位符。
 * 应在步骤执行前立即调用，以确保邮件已经送达。
 */
export async function resolveEmailPlaceholders(step: Step, dynamicEmail: string): Promise<Step> {
  if (!step.data) return step;

  const resolvedData: Record<string, string> = { ...step.data };
  let hasEmailExtraction = false;

  for (const key in resolvedData) {
    const value = resolvedData[key];
    const match = value.match(EMAIL_EXTRACTION_PATTERN);

    if (match) {
      hasEmailExtraction = true;
      const [fullMatch, extractType, prompt, explicitEmail] = match;
      const targetEmail = explicitEmail?.trim() || dynamicEmail;

      logger.debug(`Extracting ${extractType} from ${targetEmail} with prompt: "${prompt}"`);

      const extractedValue = await extractEmailContent({
        email: targetEmail,
        prompt: prompt.trim(),
      });

      resolvedData[key] = value.replace(fullMatch, extractedValue);
    }
  }

  if (hasEmailExtraction) {
    return { ...step, data: resolvedData };
  }

  return step;
}
