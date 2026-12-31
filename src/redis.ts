import Redis from "ioredis";
import { getConfig } from "./config";
import { logger } from "./logger";

let client: Redis | null = null;
let initialized = false;

/**
 * 返回缓存的 Redis 客户端。优先读取 `configure({ redis: { url } })`，
 * 未设置时回退到 `process.env.REDIS_URL`。两者都未设置时返回 null，
 * 此时步骤缓存、{{global.*}} 占位符和项目数据功能都会禁用。
 *
 * 延迟初始化：首次调用时才建立连接，因此用户可在任意 Redis 依赖代码运行前调用 `configure()`。
 */
export function getRedis(): Redis | null {
  if (initialized) return client;
  initialized = true;

  const url = getConfig().redis?.url ?? process.env.REDIS_URL;
  if (!url) {
    logger.warn(
      "Redis URL not set (configure({ redis: { url } }) or REDIS_URL). " +
        "Step caching, global placeholders, and project data are disabled.",
    );
    return null;
  }

  client = new Redis(url);
  return client;
}

/** @internal 重置缓存的客户端，仅用于测试。 */
export function resetRedis() {
  client?.disconnect();
  client = null;
  initialized = false;
}
