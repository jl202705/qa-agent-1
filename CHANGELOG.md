# 更新日志

本文件记录项目的所有重要变更。

格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，
项目遵循[语义化版本](https://semver.org/spec/v2.0.0.html)。

## [未发布]

### 新增

- **支持 OpenCode Zen 网关**：在 `configure()` 中设置 `gateway: "opencodezen"` 并提供 `OPENCODEZEN_API_KEY`，即可通过 [OpenCode Zen](https://opencode.ai/docs/ko/zen/)（`https://opencode.ai/zen/v1`）路由所有模型请求。该网关兼容 OpenAI，提供 30 多个精选模型，包括 Claude、Gemini、GPT、Qwen 等。
- **支持 OpenAI**：通过 `@ai-sdk/openai` 和 `OPENAI_API_KEY` 直接接入 OpenAI 模型。
- 在 `AssertionOptions` 中新增 `maxRetries` 选项（默认值为 `1`），用于控制断言失败后使用新页面快照和截图重试的次数。设置为 `0` 可禁用重试。
- 在 `AssertionOptions` 中新增 `onRetry` 回调，在每次重试前触发，接收重试索引和上一次的完整 `AssertionResult`，便于调试不稳定的断言。
- **CUA 模式**（`configure({ ai: { mode: "cua" } })`）：通过 OpenAI Responses API 的内置 `computer` 工具执行 `runSteps` 和 `runUserFlow`。以截图驱动，通过 Playwright 的 `page.mouse` / `page.keyboard` 执行基于坐标的操作。需要 `OPENAI_API_KEY` 和 `gateway: "none"`；由于坐标操作无法在不同视口尺寸间通用，此模式会跳过 Redis 步骤缓存。
- 在 `ModelConfig` 中新增 `cua` 模型配置项（默认值为 `gpt-5.5`）。目前无法覆盖 CUA 模型。
- 从 `src/config.ts` 导出 `getMode()` 辅助函数和 `AIMode` 类型。

## [1.0.0] - 2026-03-27

### 新增

- **核心执行函数**：`runSteps()`、`runUserFlow()`、`generatePlaywrightTest()`、`executeWithAutoHealing()`。
- **多模型断言引擎**：使用 Claude 和 Gemini 进行共识验证，意见不一致时由仲裁模型裁定。
- **基于 Redis 的步骤缓存**：优先执行缓存，失败时回退到 AI 并自动修复。
- **可配置的 AI 模型**：提供 8 个模型配置项，适用于步骤执行、断言、数据提取等不同场景。
- **支持 AI 网关**：通过 Vercel AI Gateway 路由请求，或直接使用模型供应商的 SDK。
- **占位符系统**：通过 `{{run.*}}`、`{{global.*}}`、`{{data.*}}` 和 `{{email.*}}` 注入动态值。
- **邮件提取**：可插拔的邮件供应商接口，内置 emailsink 供应商。
- **数据提取**：使用 AI 从页面快照和 URL 中提取数据。
- **等待条件**：使用 AI 判断等待条件，并采用指数退避策略。
- **安全脚本运行器**：通过 AST 验证 Playwright 脚本，仅允许调用白名单中的 API。
- **遥测**：可通过环境变量选择性启用 Axiom/OpenTelemetry 追踪。
- **结构化日志**：基于 Pino 的日志记录器，支持配置日志级别。
- **全局配置**：通过 `configure()` 函数配置模型、网关、邮件供应商和上传路径。
