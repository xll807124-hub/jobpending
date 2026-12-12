# CLOUD-03 生活计划、习惯、心情（本地可实施）

契约：[openapi.cloud-02.yaml](../../docx/openapi.cloud-02.yaml) `0.1.0-local.1`；冻结记录见 [CLOUD-02](../../docx/CLOUD-02数据字典与契约冻结记录.md)。本卡实现 `/v1/me/life-plans`、`/v1/me/habits`（含当日打卡/取消）、`/v1/me/moods/{day}`。授权仅来自 Bearer 会话；写操作要求 `Operation-Id`；修改/删除（及心情取消）要求 `If-Match`。业务日与“今日”按 `Asia/Shanghai`。跨账号统一 404。稳定错误码对齐 M0：`VALIDATION_FAILED`、`VERSION_CONFLICT`、`OPERATION_ID_CONFLICT`、`FEATURE_DISABLED`、`RESOURCE_NOT_FOUND`。

## 行为摘要

| 能力 | 行为 |
| --- | --- |
| 生活计划 | CRUD；列表支持 `day` 筛选、签名游标、`limit` 默认 20/上限 50；软删除后读路径不可见；**无自助恢复**；`restore_expires_at=null` |
| 习惯 | CRUD；全集 ≤100、无游标；仅 `last_checked_day`；打卡/取消仅允许上海当日；If-Match 绑定习惯 version |
| 心情 | 读允许；写/取消默认 **`FEATURE_DISABLED`**（`CLOUD_MOOD_ENABLED≠true`）；开启后仅当日、含 version、取消返回 200 MoodResult（非 202 墓碑） |
| 删除 HTTP | CLOUD-05 启用后主库软删返回 **202 processing** + 生活删除事件；`restore_expires_at=null`；生产删除/清理开关保持关闭 |

迁移：`016_life_records`（已登记 `scripts/migrate.cjs`）。环境：既有 `DATABASE_URL`、`TEST_SESSION_SECRET`、`CURSOR_SIGNING_SECRET` 等；新增可选 `CLOUD_MOOD_ENABLED=false`（见 `.env.example`）。不向日志写入心情或计划正文。

本地运行：隔离 PostgreSQL 设置测试环境变量后 `npm run db:up`、`npm run lint`、`npm run typecheck`、`npm run build`；生活域套件 `npm run test:isolated -- life.integration.spec.ts`。生产故障域、真实保留期限、导出扩表与删除事件留 CLOUD-05 / M4-02。
