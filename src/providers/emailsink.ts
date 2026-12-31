import type { EmailProvider } from "../config";

/**
 * Emailsink 是 Bug0 提供的简单邮件服务，可接收发送到唯一地址的邮件，
 * 并通过 API 获取邮件内容。免费计划不要求 API 密钥；升级付费计划可获得更高速率限制和可靠性。
 *
 * @param options - Emailsink 供应商的配置选项
 * @returns EmailProvider 实例
 */
export function emailsinkProvider(options: { apiKey?: string }): EmailProvider {
  return {
    domain: "emailsink.dev",
    extractContent: async ({ email, prompt }) => {
      let url = `https://get.emailsink.dev/?email=${encodeURIComponent(email)}&prompt=${encodeURIComponent(prompt)}`;
      if (options.apiKey) {
        url += `&secret=${encodeURIComponent(options.apiKey)}`;
      }
      const response = await fetch(url);
      const data = (await response.json()) as { result: string | undefined };

      let result = data.result;

      // 处理结果为包含 JSON 对象的字符串的情况
      if (typeof result === "string" && result.startsWith("{")) {
        try {
          const parsedResult = JSON.parse(result);
          result = parsedResult.result;
        } catch {
          // 解析失败时保留原始结果
        }
      }

      if (result !== undefined && result !== null && result !== "") {
        return result;
      }

      throw new Error("No email content found");
    },
  };
}
