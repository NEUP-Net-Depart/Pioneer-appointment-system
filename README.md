# 先锋硬件部维修预约系统

面向南湖、浑南校区的免费维修预约系统，提供学生预约与查询、工作人员现场维修、排班、考勤和成员授权管理。

学生端与工作人员端使用 React 19 和 TypeScript。根目录的 Vite 多页面构建一次产出学生端 `/` 和工作人员端 `/staff/`，两端调用同源 `/api/*`。

## Cloudflare 架构

```mermaid
flowchart LR
  Browser[浏览器] --> Pages[Cloudflare Pages]
  Pages --> Static[静态资源：/ 与 /staff/]
  Pages -->|/api/*| Functions[Pages Functions]
  Functions -->|DB| D1[(D1)]
  Functions -->|ATTACHMENTS| R2[(私有 R2)]
  Secrets[Pages Secrets] -.-> Functions
  Actions[GitHub Actions] -->|迁移| D1
  Actions -->|发布与检查| Pages
```

[路由配置](public/_routes.json) 只将 `/api` 和 `/api/*` 交给 Functions；浏览器通过鉴权 API 访问数据库和附件。

| 环境 | 分支 | 配置 |
| --- | --- | --- |
| Production | `main` | [wrangler.jsonc](wrangler.jsonc) |
| 共享 Preview | `dev` 及普通功能分支 | 同文件的 `env.preview` |

Production 与 Preview 独立保存数据、附件与密钥；Preview 分支共用测试资源。推送会触发 CI，`main`、`dev` 验证后迁移并发布，其他分支发布 Preview 且不迁移。**`main` 为生产分支，推送和远程操作须明确授权。**

## 本地运行

使用 Node.js 22.x（至少 22.18.0）或 24.11.0 及以上版本。

```bash
npm ci
npx playwright install chromium webkit
npm run setup:local
npm run dev
```

访问 [学生端](http://127.0.0.1:8788/) 或 [工作人员端](http://127.0.0.1:8788/staff/)。本地密钥和管理员密码位于 `.dev.vars`，数据位于 `.wrangler/`；初始化不覆盖已有密码。`npm run dev` 每次启动前会应用尚未执行的本地数据库迁移。

| 命令 | 用途 |
| --- | --- |
| `npm run verify` | 格式、lint、类型、迁移指纹、构建与核心回归测试 |
| `npm run test:sql` | 可选：本地 D1 SQL 读写预算、规模增长与耗时诊断 |
| `npm run preview:local` | 带虚构人员的隔离本地 D1/R2 预览，地址由终端输出 |
| `npm run release:plan -- --preview` | 查看当前分支的 Preview 发布计划，不执行远程操作 |

测试取舍及其他按需工具见[测试说明](tests/README.md)。

## 业务基线

系统遵循 [业务规则 v1.2](docs/requirements.md)：直接接单、跨日多单与交接、四种服务结果、直接关联返修、通常可用时间与按周例外。无旧队列、分派、维修资格、请假审批或排班问卷。升级需追加执行 0044–0049；本地验证不等于已迁移或发布远程环境。

## 文档

- [业务规则与权限](docs/requirements.md)：预约、维修、激活、排班与考勤。
- [数据模型](docs/data-model.md)：持久化约束及一次性迁移。
- [部署与运维](docs/operations.md)：环境、Secrets、发布、维护与备份。
- [模块与工程约定](docs/architecture/module-map.md)：模块边界、事务和前端协作。
- [设备序列号与保修查询](docs/architecture/warranty-lookup.md)：联想自动查询、Acer／华为人工验证、手机 OCR 与各品牌消费者自查渠道。
- [身份与组织映射](docs/architecture/identity-mapping.md)、[授权与字段范围](docs/architecture/authorization.md)、[签到策略](docs/architecture/attendance-policies.md)。

API 以 [路由](src/routes/)、[平台契约](docs/contracts/staff-platform.json) 和 [模块清单](src/modules/registry.ts) 为准；迁移 SQL 的不可变性由 [校验清单](database/migration-checksums.json) 校验；模块依赖由架构检查验证。

PostHog 全站分析/回放、Cloudflare 后端指标、错误排查及免费额度配置见[可观测性运行手册](docs/observability/README.md)。
