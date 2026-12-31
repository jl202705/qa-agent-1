<h1 align="center">Bug0 AI<br><small>用于 AI 回归测试的开源 Playwright 库。</small></h1>

<p align="center">
    <a href="https://x.com/bug0inc"><img src="https://img.shields.io/badge/follow-%40bug0inc-black?logo=x" alt="关注 X"></a>
    <a href="https://www.linkedin.com/company/bug0"><img src="https://img.shields.io/badge/LinkedIn-bug0-blue?logo=linkedin" alt="领英"></a>
    <a href="https://bug0.com"><img src="https://img.shields.io/badge/website-bug0.com-brightgreen" alt="官方网站"></a>
    <a href="https://www.npmjs.com/package/@bug0/ai"><img src="https://img.shields.io/npm/v/%40bug0%2Fai" alt="npm 软件包版本"></a>
    <a href="./LICENSE.md"><img src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue" alt="许可证"></a>
</p>

Bug0 AI 提供端到端的浏览器回归测试能力，**帮助您快速、尽早发现回归问题。**

Bug0 AI 使用 AI 模型，通过 Playwright 执行自然语言描述的浏览器操作，并提供智能缓存、自动修复和多模型断言验证。无需更新 AI 提示词或重新训练模型，测试即可保持稳定。

Bug0 AI 由 [Bug0](https://bug0.com) 开发；该团队同时打造了 AI 软件工厂 [FactoryKit](https://factorykit.ai)。

## 快速开始

### 独立 Docker 环境

在 `qa-agent` 目录下，将 OpenRouter 密钥配置在 `.env` 的 `OPENROUTER_API_KEY` 中，然后运行：

```bash
docker compose up --build
```

Compose 为本项目启动独立 Redis，使用专属网络和 `qa-agent_redis-data` 数据卷；Redis 不暴露宿主机端口，也不依赖其他项目。`REDIS_URL` 在容器内固定为 `redis://redis:6379`。应用容器默认执行项目的 Vitest 测试，结束后退出；它不是常驻 Web 服务。重新运行测试可执行 `docker compose run --rm qa`。

`test-results/`、`playwright-report/` 和 `uploads/` 挂载到本机同名目录；可将视觉对比的 `outputDir` 设置在 `/app/test-results` 下。`app/android/` 只读挂载至容器。首次运行前可创建这些目录；如果挂载目录不可写，请调整目录权限。iPhone USB 和 Appium 并未自动接入 Docker。

使用 `docker compose stop` 或 `docker compose down` 不会删除 Redis 卷；`docker compose down -v` 会删除该卷中的数据。视频断言仍会主动清理临时视频。

本仓库默认使用 OpenRouter 的 snapshot 模式。将 `OPENROUTER_API_KEY=你的密钥` 写入运行目录的 `.env`；通过项目入口导入时会自动加载该文件，已有环境变量优先。其他目录启动时请自行加载对应的 `.env`。使用 CUA 或供应商直连时需显式设置 `gateway: "none"`。

```bash
npm init playwright@latest bug0-ai-project # 选择默认选项，并将语言设置为 TypeScript
cd bug0-ai-project
npm install @bug0/ai
```

要使用 Bug0 AI 的多模型共识功能，至少需要一个 Anthropic 模型和一个 Google 模型。请在 `.env` 中设置所需的环境变量：

```
ANTHROPIC_API_KEY=sk-ant-...
GOOGLE_GENERATIVE_AI_API_KEY=AIza...
```

也可以使用 Vercel AI Gateway、OpenRouter 或 OpenCode Zen 等 AI 网关，将请求路由到多个供应商，无需分别管理各供应商的 API 密钥。选择此方式时，请改为设置 `AI_GATEWAY_API_KEY`（Vercel）、`OPENROUTER_API_KEY`（OpenRouter）或 `OPENCODEZEN_API_KEY`（OpenCode Zen）。

还可以通过 Cloudflare AI Gateway 路由请求，以获得可观测性、缓存和速率限制功能。与 Vercel、OpenRouter 和 OpenCode Zen 不同，Cloudflare 是代理而非转售商，因此除 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_AI_GATEWAY` 外，还需要您自己的 `ANTHROPIC_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY`；如果网关启用了认证，还需要 `CLOUDFLARE_AI_GATEWAY_API_KEY`。

请在 `playwright.config.ts` 中添加以下内容（紧接在 `import { defineConfig, devices } from '@playwright/test';` 之后），让 Playwright 项目读取 `.env`：

```typescript
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });
```

请运行 `npm install dotenv` 安装 `dotenv`。

现在，将以下代码粘贴到 `tests/example.spec.ts`：

```typescript
import { test, expect } from "@playwright/test";
import { runSteps } from "@bug0/ai";

test.use({
  headless: !!process.env.CI,
});

test("购物车测试", async ({ page }) => {
  test.setTimeout(60_000); // 增加 AI 执行超时时间
  await runSteps({
    page,
    userFlow: "将商品加入购物车",
    steps: [
      { description: "打开 https://demo.vercel.store" },
      { description: "点击 Acme Circles T-Shirt" },
      { description: "选择颜色", data: { value: "白色" } },
      { description: "选择尺码", data: { value: "S" } },
      { description: "加入购物车", waitUntil: "我的购物车可见" },
    ],
    assertions: [{ assertion: "可以在我的购物车中看到 Acme Circles T-Shirt" }],
    test,
    expect
  });
});
```

如果使用 AI 网关，可以在上述代码中增加以下配置：

```typescript
import { runSteps, configure } from "@bug0/ai";

configure({
  ai: {
    gateway: "vercel" // 或 "openrouter"、"opencodezen"、"cloudflare"
    // 在 .env 文件中设置 AI_GATEWAY_API_KEY（Vercel）、OPENROUTER_API_KEY（OpenRouter）、
    // OPENCODEZEN_API_KEY（OpenCode Zen），或
    // CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_GATEWAY（认证网关还需
    // CLOUDFLARE_AI_GATEWAY_API_KEY）。Cloudflare 还需要上游供应商密钥
    //（ANTHROPIC_API_KEY、GOOGLE_GENERATIVE_AI_API_KEY）。
  }
});
```

运行测试时使用：

```bash
npx playwright test example.spec.ts --project chromium
```

测试完成后，可运行 `npx playwright show-report` 查看详细的测试执行报告，其中顶部会包含由 Bug0 AI 生成的 AI 摘要。

### 使用 CUA 模式（OpenAI Computer Use Agent）

Bug0 AI 默认使用 ARIA 无障碍快照。若要通过 OpenAI Computer Use Agent 进行视觉化、截图驱动的自动化，请设置 `mode: "cua"`：

```typescript
import { configure } from "@bug0/ai";

configure({
  ai: {
    mode: "cua",
    gateway: "none", // CUA 需要直接访问 OpenAI
  },
});
```

请在 `.env` 中设置 `OPENAI_API_KEY`，然后可以按以下方式编写测试：

```typescript
test("购物车测试", async ({ page }) => {
  await runSteps({
    page,
    userFlow: "将商品加入购物车",
    steps: [
      { description: "打开 https://demo.vercel.store" },
      { description: "点击 Acme Circles T-Shirt" },
      { description: "选择颜色", data: { value: "白色" } },
      { description: "加入购物车", waitUntil: "我的购物车可见" },
    ],
    test,
    expect,
  });
});
```

注意：

- CUA 模式使用 OpenAI 的 `gpt-5.5` 和内置 `computer` 工具。当前 CUA 模型已锁定，用户无法配置。
- CUA 模式会跳过 Redis 步骤缓存，因为坐标操作无法在不同视口尺寸之间直接复用。
- CUA 不兼容 `gateway: "vercel" | "openrouter" | "cloudflare"`；Responses API 的 `computer` 工具仅通过直接访问 OpenAI 时公开。
- 账户要求：您的 OpenAI API 密钥必须能够访问 CUA 模型，以及 Responses API 上的内置 `computer` 工具。

#### 步骤级覆盖（混合运行）

`configure()` 支持的 `ai` 配置结构，也可以在 `runSteps`/`runUserFlow` 调用级别以及单个 `Step` 上传入。这样可以在一次运行中混合快照步骤（成本较低、可缓存，支持 OpenRouter/Vercel 等）和 CUA 步骤（视觉化、直连 OpenAI）。优先级为：`step.ai` ▶ 调用级 `ai` ▶ 全局 `configure()`。

```typescript
configure({ ai: { gateway: "openrouter" } }); // 大部分步骤通过 OpenRouter

await runSteps({
  page, test, expect,
  userFlow: "购买促销商品",
  steps: [
    { description: "打开 /products" },                            // OpenRouter 快照模式
    {
      description: "将价格滑块拖到 40 美元",
      ai: { mode: "cua", gateway: "none" },                       // 仅此步骤使用 CUA
    },
    { description: "点击加入购物车" },                            // 返回 OpenRouter 快照模式
  ],
});
```

只要任一步骤启用 `mode: "cua"`，就必须设置 `OPENAI_API_KEY`。CUA 步骤仍要求 `gateway: "none"`；混合使用 CUA 和非 `"none"` 网关时，与全局配置一样会在步骤级抛出错误。

## 功能特性

### Figma / H5 视觉对比

`compareUI` 接收 Figma 设计链接（带 `node-id`）或本地 PNG，并与 Playwright 页面截图比较。先安装项目依赖并设置 `FIGMA_ACCESS_TOKEN`；使用本地 PNG 无需 Figma token。使用 OpenRouter 做可选 AI 分析时，另设 `OPENROUTER_API_KEY` 并配置网关。

```typescript
import { test, expect } from "@playwright/test";
import { compareUI, configure } from "../src";

configure({ ai: { gateway: "openrouter" } });

test("首页与设计稿一致", async ({ page }, testInfo) => {
  const result = await compareUI({
    design: { figmaUrl: "https://www.figma.com/design/FILE_KEY/name?node-id=1-2", scale: 1 },
    target: { page, url: "https://example.com", viewport: { width: 390, height: 844 } },
    outputDir: testInfo.outputPath("visual"),
    maxDiffRatio: 0.02,
    aiAnalysis: true,
  });
  expect(result.passed, result.reason).toBe(true);
});
```

使用 `{ pngPath: "./design.png" }` 可替代 Figma。报告目录包含 `design.png`、`actual.png`、`diff.png` 和 `report.json`；尺寸不一致时直接失败，不会缩放图片。请确保 Figma 导出尺寸、浏览器 viewport 和 Playwright context 的 `deviceScaleFactor` 一致，并在截图前完成登录、页面导航和数据准备。每次比较使用独立输出目录。`maxDiffRatio` 是允许的差异像素比例；`pixelThreshold` 是单像素颜色敏感度，均为 0 到 1。AI 分析仅作诊断，不改变通过结果，调用失败会记录在报告中。

移动端可传入已有 Appium/WebDriver 会话的截图：

```typescript
target: { screenshot: async () => Buffer.from(await driver.takeScreenshot(), "base64") }
```

设备、Appium 会话、APK/IPA 安装和页面导航需要由调用方管理；项目不会自动上传或安装 App。当前提供代码接口，尚无文件上传界面。网络图片、动态数据和系统状态栏也可能影响像素差异，应在测试环境中固定。

- **核心执行** — 使用 `runSteps()` 和 `runUserFlow()` 以自然语言灵活编排测试，并提供智能缓存和自动修复
- **多模型断言引擎** — 使用 Claude 和 Gemini 进行共识验证，并由仲裁模型解决意见分歧
- **视频断言** — 可逐个断言启用全流程录像，通过 Gemini Files API 根据完整视频评估断言；适用于单张截图可能遗漏的短暂 UI（如提示框、通知栏）
- **基于 Redis 的步骤缓存** — 优先执行缓存步骤，失败时回退到 AI，并在缓存步骤失效时自动修复
- **可配置的 AI 模型** — 提供 8 个专用模型槽位，用于步骤执行、断言、数据提取等
- **AI 网关支持** — 可通过 Vercel AI Gateway、OpenRouter、Cloudflare AI Gateway 路由请求，也可直连供应商 SDK
- **动态占位符** — 使用 `{{run.*}}`、`{{global.*}}`、`{{data.*}}` 和 `{{email.*}}` 在运行时注入值，实现可重复、数据驱动的测试
- **邮件提取** — 提供可插拔的邮件供应商接口，并内置 emailsink 供应商
- **AI 数据提取** — 使用 AI 从页面快照和 URL 中提取结构化值
- **智能等待条件** — 使用指数退避评估等待条件，无需刚性选择器或固定时长等待
- **安全脚本运行器** — 基于 AST 验证 Playwright 脚本，并限制可调用的 API
- **遥测** — 可通过环境变量启用 Axiom 和 OpenTelemetry 追踪
- **结构化日志** — 基于 Pino 的日志器，支持配置日志级别
- **全局配置** — 使用单一 `configure()` 入口配置模型、网关、邮件供应商和上传路径

## 测试由代理编写的代码

回归风险会随着变更量增加而扩大，而编程代理进一步放大了变更量。当像 [FactoryKit](https://factorykit.ai) 这样的后台编程代理处理积压任务时，它会在人工审查 Pull Request 前，对每次变更运行仓库自身的检查；Bug0 AI 测试套件正好可以承担这一检查角色。由于测试步骤使用自然语言描述并支持自动修复，即使代理重塑了底层 DOM，测试套件仍可保持通过，而这正是基于选择器的测试通常会失效的地方。

## 核心函数

### `runSteps(options: RunStepsOptions)`

使用 AI 和缓存执行一组步骤。每个步骤均以自然语言描述，并通过 Playwright 执行。

```typescript
await runSteps({
  page,
  userFlow: "结账流程",
  steps: [
    { description: "将商品加入购物车" },
    { description: "进入结账页面" },
    { description: "填写收货信息", data: { value: "上海市南京路 123 号" } },
  ],
  assertions: [{ assertion: "显示订单确认信息" }],
  test,
  expect,
});
```

### `runUserFlow(options: UserFlowOptions)`

通过一次 AI 代理调用运行完整用户流程。最适合精确步骤较灵活的探索性测试。

```typescript
const result = await runUserFlow({
  page,
  userFlow: "完成购买",
  steps: "打开商店、加入商品，并使用测试卡结账",
  effort: "high", // 默认 "low" 使用 gemini-3-flash 加快执行；"high" 使用 gemini-3.1-pro-preview 深度思考
});
```

### `assert(options: AssertionOptions)`

多模型共识断言。并行运行 Claude 和 Gemini；如果意见不一致，由第三个模型仲裁（可配置，参见[共识策略](#共识策略)）。

```typescript
const result = await assert({
  page,
  assertion: "仪表盘显示 3 个活跃项目",
  expect,
});
```

### 共识策略

主模型（Claude）和次模型（Gemini）的断言结论一致时，将直接采用该结果。当它们**意见不一致**时，可以选择 Bug0 AI 的处理方式：

| 策略 | 行为 |
|---|---|
| `consult-arbiter-on-disagreement` *(默认)* | 调用仲裁模型（Gemini 3.1 Pro）裁定分歧。 |
| `fail-on-disagreement` | 只要模型意见不一致，立即判定失败，不调用仲裁模型。返回的推理结果会包含两个模型的判断，便于查看它们观察到的不同内容。 |

如果希望主动暴露被测 UI 中的歧义或不稳定性，而不让单个模型左右最终结果，请选择 `fail-on-disagreement`。如果信任仲裁模型作最终判断，请使用默认策略。

```typescript
configure({
  assertions: {
    consensusPolicy: "fail-on-disagreement",
  },
});
```

### 视频断言

对于只会短暂出现一两秒的 UI，例如提示消息、Snackbar 确认信息或临时横幅，一张流程末尾截图常常无法捕获证据。可在 `runSteps` 内的断言上设置 `video: true`；Bug0 AI 随后会通过 `page.screencast` 录制完整步骤运行过程，将生成的 `.webm` 上传到 Gemini Files API，并根据完整视频评估断言：

```typescript
await runSteps({
  page,
  userFlow: "加入购物车",
  steps: [
    { description: "点击 Acme Circles T-Shirt" },
    { description: "加入购物车" },
  ],
  assertions: [
    { assertion: "出现“已加入购物车”提示框", video: true },
  ],
  test,
  expect,
});
```

注意：

- 录像覆盖**完整**步骤运行过程（从第一个步骤开始到最后一个步骤结束）。同一次 `runSteps` 调用中的所有 `video: true` 断言共享同一段录像。
- 视频文件默认写入 `/tmp/bug0-ai-recordings/`，断言使用完成后会自动删除。可通过 `configure({ videoDir: "/your/path" })` 覆盖默认目录。
- 此路径**仅使用 Gemini**（不使用 Claude/Gemini 共识），因为 Claude 不支持视频输入。使用的模型为 `gemini-3-flash-preview`。
- 无论配置了何种 `gateway`，视频断言都会**直接**发送到 Gemini Files API；文件 URI 与上传账号绑定，因此网关无法代理。即使其余请求通过 Vercel、OpenRouter 或 Cloudflare 运行，也必须设置 `GOOGLE_GENERATIVE_AI_API_KEY`（或 `GEMINI_API_KEY`）。
- 如果罕见地导致 `page.screencast.start()` 失败，视频断言会静默回退到常规截图/快照路径，以确保运行能够继续完成。

## 配置

使用任意功能前，请调用一次 `configure()`：

```typescript
import { configure } from "@bug0/ai";

configure({
  ai: {
    gateway: "openrouter", // 默认；也可选择 "none"、"vercel"、"opencodezen" 或 "cloudflare"
    models: {
      stepExecution: "google/gemini-3-flash",
      utility: "google/gemini-2.5-flash",
    },
  },
  uploadBasePath: "./uploads",
});
```

## 环境变量

| 变量 | 是否必需 | 默认值 | 描述 |
|----------|----------|---------|-------------|
| `REDIS_URL` | 否 | - | 用于步骤缓存和全局状态的 Redis 连接 URL。也可通过 `configure({ redis: { url } })` 设置，此方式优先。 |
| `ANTHROPIC_API_KEY` | 是 | - | Claude 模型使用的 Anthropic API 密钥 |
| `GOOGLE_GENERATIVE_AI_API_KEY` | 是 | - | Gemini 模型使用的 Google API 密钥。无论使用何种网关，启用 `video: true` 断言时都需要此密钥（文件 URI 与上传账号绑定）。 |
| `OPENAI_API_KEY` | 否 | - | OpenAI 模型使用的 API 密钥（CUA 模式必需，且需具备 Responses API 的 `computer` 工具访问权限） |
| `AI_GATEWAY_API_KEY` | gateway=vercel 时必需 | - | Vercel AI Gateway API 密钥 |
| `OPENROUTER_API_KEY` | gateway=openrouter 时必需 | - | OpenRouter API 密钥 |
| `OPENCODEZEN_API_KEY` | gateway=opencodezen 时必需 | - | OpenCode Zen API 密钥 |
| `CLOUDFLARE_ACCOUNT_ID` | gateway=cloudflare 时必需 | - | 拥有 AI Gateway 的 Cloudflare 账户 ID |
| `CLOUDFLARE_AI_GATEWAY` | gateway=cloudflare 时必需 | - | Cloudflare AI Gateway 名称（slug） |
| `CLOUDFLARE_AI_GATEWAY_API_KEY` | gateway=cloudflare 且网关启用认证时必需 | - | Cloudflare AI Gateway 令牌（作为 `cf-aig-authorization` 发送） |
| `AXIOM_TOKEN` | 否 | - | 用于 OpenTelemetry 追踪的 Axiom 令牌。也可通过 `configure({ telemetry: { axiomToken } })` 设置，此方式优先。 |
| `AXIOM_DATASET` | 否 | - | 用于追踪存储的 Axiom 数据集。也可通过 `configure({ telemetry: { axiomDataset } })` 设置，此方式优先。 |
| `BUG0_AI_LOG_LEVEL` | 否 | `info` | 日志级别：`debug`、`info`、`warn`、`error`、`silent` |

## 模型配置

所有模型都可通过 `configure({ ai: { models: { ... } } })` 配置：

| 键 | 默认值 | 用途 |
|-----|---------|----------|
| `stepExecution` | `google/gemini-3-flash` | 执行单个步骤 |
| `userFlowLow` | `google/gemini-3-flash-preview` | 用户流程执行（低算力） |
| `userFlowHigh` | `google/gemini-3.1-pro-preview` | 用户流程执行（高算力） |
| `assertionPrimary` | `anthropic/claude-4.5-haiku` | 主断言模型（Claude） |
| `assertionSecondary` | `google/gemini-3-flash` | 次断言模型（Gemini） |
| `assertionArbiter` | `google/gemini-3.1-pro-preview` | 处理断言分歧的仲裁模型 |
| `utility` | `google/gemini-2.5-flash` | 数据提取、等待条件 |
| `cua` | `gpt-5.5` | CUA 模式——使用内置 `computer` 工具的 OpenAI Responses API |

## 缓存

Bug0 AI 会将成功执行的步骤操作缓存到 Redis。后续运行时，缓存步骤会直接执行，不再调用 AI，从而显著降低延迟和成本。

可通过 `configure({ redis: { url } })` 或 `REDIS_URL` 环境变量提供 Redis 连接（configure 的值优先）。两者均未设置时，缓存、`{{global.*}}` 占位符和项目数据功能均会禁用。

- 缓存键基于 `userFlow` + `step.description`
- 可在单个步骤或整次运行中设置 `bypassCache: true`，强制使用 AI 执行
- Playwright 重试时会自动绕过缓存
- 缓存仅适用于 `runSteps`。目前只缓存单步骤的 AI 执行，因为多步骤操作差异较大，在后续运行中不太可能完全一致。正在探索安全缓存多步骤流程的方式。

## 遥测

遥测默认不启用。可以设置 `AXIOM_TOKEN` 和 `AXIOM_DATASET` 环境变量，也可以通过 `configure()` 传入：

```typescript
configure({
  telemetry: {
    axiomToken: process.env.MY_AXIOM_TOKEN,
    axiomDataset: "bug0-ai-traces",
  },
});
```

`configure()` 的值优先于环境变量。两者都未设置时，遥测不执行任何操作。为提升可观测性，所有 AI 调用都会使用 `withSpan` 包装。

配置 Axiom 后，可获得如下丰富的仪表盘：

![Axiom 仪表盘](https://res.cloudinary.com/dkanxf2cg/image/upload/v1774866500/axiom-logs_d4p7h9.png)

## 邮件提取

对于包含邮件验证的测试流程，请配置邮件供应商。默认可使用 `emailsink` 供应商，它提供一次性邮箱地址以及获取收件的 API。免费版无需凭据；若需要更高可靠性和更灵活的速率限制，可以注册账户并使用 `EMAILSINK_API_KEY`。如需 API 密钥，请联系我们。

```typescript
import { configure } from "@bug0/ai";
import { emailsinkProvider } from "@bug0/ai/providers/emailsink";

configure({
  email: emailsinkProvider({ apiKey: process.env.EMAILSINK_API_KEY }),
});
```

或者实现自定义供应商：

```typescript
configure({
  email: {
    domain: "my-test-mail.com",
    extractContent: async ({ email, prompt }) => {
      // 从邮件服务获取并提取内容
      return extractedValue;
    },
  },
});
```

在步骤中使用 `{{email.*}}` 占位符模式：

```typescript
{
  description: "输入验证码",
  data: { value: "{{email.otp:获取 6 位验证码:{{run.dynamicEmail}}}}" }
}
```

## 占位符系统

可以使用占位符将动态值注入步骤数据：

| 模式 | 作用域 | 描述 |
|---------|-------|-------------|
| `{{run.email}}` | 单次测试 | 随机邮箱（由 faker 生成） |
| `{{run.dynamicEmail}}` | 单次测试 | 使用已配置域名的邮箱 |
| `{{run.fullName}}` | 单次测试 | 随机全名 |
| `{{run.shortid}}` | 单次测试 | 短唯一 ID |
| `{{run.phoneNumber}}` | 单次测试 | 随机电话号码 |
| `{{global.email}}` | 一次执行中的所有测试 | 在具有相同 `executionId` 的 runSteps 调用间共享 |
| `{{global.dynamicEmail}}` | 一次执行中的所有测试 | 共享动态邮箱 |
| `{{data.key}}` | 每个项目 | 存储在 Redis 中，通过项目设置管理 |
| `{{email.type:prompt}}` | 延迟解析 | 从收到的邮件中提取内容 |

## 架构概览

```
步骤请求
    |
    v
[缓存检查] --命中--> [执行缓存操作] --成功--> 完成
    |                          |
    未命中                   失败（自动修复）
    |                          |
    v                          v
[AI 执行] ---------> [缓存结果]
    |
    v
[断言]（Claude + Gemini 共识）
```

## 已知限制

- 当前测试尚不全面。欢迎贡献代码以扩展测试覆盖范围，尤其是边界情况和失败模式。

## 参与贡献

开发环境配置、代码风格和 PR 流程，请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 许可证

[FSL-1.1-Apache-2.0](./LICENSE.md)——Functional Source License 1.1，并包含 Apache 2.0 后续许可。
