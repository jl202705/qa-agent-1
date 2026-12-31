import { ConfigurationError, AIModelError } from "./errors";
import { getConfig } from "./config";
import { EMAIL_INITIAL_WAIT, EMAIL_RETRY_DELAY, MAX_RETRIES } from "./constants";
import { logger } from "./logger";

function getEmailProvider() {
  const provider = getConfig().email;
  if (!provider) {
    throw new ConfigurationError(
     "Email provider not configured. Call configure({ email: ... }) before using email features.",
    );
   
  }
  return provider;
}

/**
 * 使用已配置邮件供应商的域名生成唯一测试邮件地址。
 *
 * @param options - 可选的邮件生成参数
 * @param options.prefix - 时间戳前的邮件前缀。默认值："test.user"
 * @param options.timestamp - 用于确保唯一性的时间戳。默认值：Date.now()
 * @returns 格式为 `prefix.timestamp@domain` 的邮件地址
 * @throws 未通过 `configure()` 配置邮件供应商时抛出
 *
 * @example
 * ```typescript
 * const email = generateEmail(); // "test.user.1711234567890@emailsink.dev"
 * const custom = generateEmail({ prefix: "signup" }); // "signup.1711234567890@emailsink.dev"
 * ```
 */
export const generateEmail = ({
  prefix = "test.user",
  timestamp = Date.now(),
}: {
  prefix?: string;
  timestamp?: number;
} = {}) => {
  const { domain } = getEmailProvider();
  return `${prefix}.${timestamp}@${domain}`;
};

/**
 * 使用已配置的邮件供应商从邮件中提取内容。
 * 等待邮件送达，然后通过重试轮询供应商。
 *
 * @param options - 提取配置
 * @param options.email - 要提取内容的邮件地址
 * @param options.prompt - 描述提取内容的自然语言提示词（例如“获取 6 位验证码”）
 * @param options.maxRetries - 最大提取尝试次数。默认值：3
 * @param options.retryDelayMs - 重试间隔（毫秒）。默认值：60000（1 分钟）
 * @returns 提取出的字符串内容
 * @throws 未通过 `configure()` 配置邮件供应商时抛出
 * @throws 所有重试均无法提取内容时抛出
 *
 * @example
 * ```typescript
 * const otp = await extractEmailContent({
 *   email: "test.user.123@emailsink.dev",
 *   prompt: "get the 6 digit verification code",
 * });
 * ```
 */
export async function extractEmailContent({
  email,
  prompt,
  maxRetries = MAX_RETRIES,
  retryDelayMs = EMAIL_RETRY_DELAY,
}: {
  email: string;
  prompt: string;
  maxRetries?: number;
  retryDelayMs?: number;
}): Promise<string> {
  const provider = getEmailProvider();

  // 首次尝试前增加等待，以允许邮件送达
  logger.info(`Initial wait before extracting email content for ${email}...`);
  await new Promise((resolve) => setTimeout(resolve, EMAIL_INITIAL_WAIT));

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    logger.debug(`Waiting for email content (attempt ${attempt}/${maxRetries})...`);

    try {
      const result = await provider.extractContent({ email, prompt });
      logger.info(`Successfully extracted email content: ${result}`);
      return result;
    } catch (error) {
      logger.warn(`Error fetching email content (attempt ${attempt}): ${error}`);
    }

    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  throw new AIModelError(
   `Failed to extract email content after ${maxRetries} attempts. Email: ${email}, Prompt: ${prompt}`,
  );
}
