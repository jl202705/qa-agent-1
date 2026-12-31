import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { trace } from "@opentelemetry/api";
import { initAxiomAI, RedactionPolicy } from "axiom/ai";
import { getConfig } from "./config";
import { logger } from "./logger";

let initialized = false;
let enabled = false;

/**
 * 初始化 Axiom AI 追踪。具有幂等性，可安全地重复调用。
 *
 * 配置优先级：先读取 `configure({ telemetry: ... })`，再读取
 * `AXIOM_TOKEN`/`AXIOM_DATASET` 环境变量。如果两者都未设置，
 * Telemetry 保持禁用，AI 调用不会被包装。
 */
export function initTelemetry() {
  if (initialized) return;
  initialized = true;

  const telemetry = getConfig().telemetry;
  const axiomToken = telemetry?.axiomToken ?? process.env.AXIOM_TOKEN;
  const axiomDataset = telemetry?.axiomDataset ?? process.env.AXIOM_DATASET;

  if (!axiomToken || !axiomDataset) return;

  logger.info("Axiom AI instrumentation enabled");
  const tracer = trace.getTracer("ai-logs-tracer");

  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes(
      {
        [ATTR_SERVICE_NAME]: "passmark",
      },
      {
        schemaUrl: "https://opentelemetry.io/schemas/1.37.0",
      },
    ),
    spanProcessors: [
      new SimpleSpanProcessor(
        new OTLPTraceExporter({
          url: `https://api.axiom.co/v1/traces`,
          headers: {
            Authorization: `Bearer ${axiomToken}`,
            "X-Axiom-Dataset": axiomDataset,
          },
        }),
      ),
    ],
  });

  provider.register();

  initAxiomAI({ tracer, redactionPolicy: RedactionPolicy.AxiomDefault });
  enabled = true;
}

/**
 * 当且仅当 `initTelemetry()` 成立（已设置令牌和数据集）时返回 true。
 * 调用处应使用此函数，而不是缓存常量，以便反映 `configure()` 后的状态。
 */
export function isAxiomEnabled(): boolean {
  if (!initialized) initTelemetry();
  return enabled;
}

/** @internal 重置测试状态。 */
export function resetTelemetry() {
  initialized = false;
  enabled = false;
}
