# 使用与项目 Playwright 版本匹配的官方运行环境镜像
FROM mcr.microsoft.com/playwright:v1.59.0-noble AS runtime

WORKDIR /app

# 启用 pnpm，并使用锁定文件安装依赖
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-lock.yaml tsconfig.json vitest.config.ts ./
COPY src ./src

RUN pnpm install --frozen-lockfile \
    && pnpm run build

ENV NODE_ENV=production
ENV CI=true

# 以非 root 用户运行，避免容器内文件权限和安全风险
RUN mkdir -p /app/test-results /app/playwright-report /app/uploads \
    && chown -R pwuser:pwuser /app

USER pwuser

# 容器启动时运行测试；部署时可通过 docker run ...覆盖该命令
CMD ["pnpm", "test", "--", "--run"]
