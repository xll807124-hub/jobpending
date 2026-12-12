# CLOUD-10 接口与运行说明

日期：2026-12-04。唯一主责：后端。依赖：CLOUD-08 `openapi.cloud-02.yaml` `0.2.0-local.1`。本卡为本地开发实现，生产删除/清理与敏感面试写入开关保持关闭。

## 交付

- 主库迁移 `021_plan_fields_and_limit`：生活计划新增可空 `time`（`HH:mm`）和 `important`（默认 `false`）；旧行保持可读。数据库触发器按账号与业务日加事务咨询锁，保证未删除重要计划最多三条。超限返回 409 `IMPORTANT_LIMIT_EXCEEDED`，事务回滚且 Operation-Id 不占用。改日、改重要标记、并发创建也受约束。
- `POST/PATCH/GET /v1/me/life-plans`：请求与响应增加 `time`/`important`。无 `time` 按 `null` 保存；无 `important` 按 `false` 保存。非法时间返回 422 `VALIDATION_FAILED`。版本与 Operation-Id 沿既有契约。
- `GET /v1/me/career-stories` 支持 `q` 和 `category`；`GET /v1/me/interview-reviews` 支持 `q`。搜索在本人全部未删记录上执行，`q` 匹配指定文字字段的字面子串，筛选值进入签名游标，改条件或跨账号复用游标返回 422。未传筛选保持原分页语义。
- `DELETE /v1/me/interview-reviews/{id}/life-plan`：依据会话身份与复盘 If-Match，事务内仅解除关联并递增复盘及计划版本，不删除计划正文。同 Operation-Id 重试返回同一结果；无关联 404。面试写入门禁仍为 `CLOUD_INTERVIEW_ENABLED=false`。
- `POST /v1/exports/life-records`：生活计划表含时间/重要标记；新增“习惯打卡”表，含本人未删除习惯的近七个上海自然日打卡明细，备份说明列出范围。心情文字和本机记录仍不导出。
- 现有主动导入解析支持计划 `time`/`important` 并持久化；超过重要计划上限整笔事务回滚。CLOUD-08 的 `batch_id/items/source_fingerprint` 冻结批次、逐项去重与习惯历史导入由 CLOUD-13 实施，现有导入入口尚未符合该新版请求形状。

## 本地运行

环境变量沿 `.env.test.example`；使用两个独立 PostgreSQL 测试库和环境变量测试密钥。迁移：`npm run db:up`，回滚：`npm run db:down`。隔离接口测试：`NODE_ENV=test npm run test:isolated -- cloud-10.integration.spec.ts`；完整相关回归可追加 `life.integration.spec.ts preparation.integration.spec.ts cloud-05.integration.spec.ts`。静态入口：`npm run typecheck`、`npm run lint`、`npm run build`。测试会话只在开发/测试环境有效。

## 后续联动

CLOUD-11 前端接入时间/重要、搜索和解除关联；CLOUD-13 迁移至冻结批次导入并保留字段、加入习惯近七日打卡；CLOUD-07 独立 QA 复测分页、并发、导出和双账号。M4-02 才核对真实故障域、密钥、隐私及发布门禁。
