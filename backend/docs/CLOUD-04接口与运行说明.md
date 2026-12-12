# CLOUD-04 学习与职业准备（本地可实施）

契约：[openapi.cloud-02.yaml](../../docx/openapi.cloud-02.yaml) `0.1.0-local.1`。本卡实现：

- `/v1/me/weekly-learning/{week_start}` 与 `/completions`
- `/v1/me/interview-reviews`（含 `/life-plan`、软删）
- `/v1/me/career-stories`
- `/v1/me/skill-goals` 与 `/completions`

授权仅会话；写操作 `Operation-Id`；修改/删除 `If-Match`。`week_start` 必须为 Asia/Shanghai 周一。跨账号 404。错误码：`VALIDATION_FAILED`、`VERSION_CONFLICT`、`OPERATION_ID_CONFLICT`、`FEATURE_DISABLED`、`LIFE_PLAN_ALREADY_LINKED`、`GOAL_PROGRESS_COMPLETE`。

## 要点

| 域 | 规则 |
| --- | --- |
| 本周学习 | 无记录可缺省 If-Match；已有记录缺省 → 422；completions 仅 +1，达 target → `GOAL_PROGRESS_COMPLETE` |
| 面试复盘 | 默认 `CLOUD_INTERVIEW_ENABLED≠true` → 写路径 `FEATURE_DISABLED`；加入计划原子写 `interview_review_id`，已关联 → `LIFE_PLAN_ALREADY_LINKED`；删除可选 `delete_linked_life_plan`（默认 false） |
| 职业经历 | STAR CRUD；软删无恢复；正文不进日志 |
| 技能目标 | create progress=0；PATCH 禁止改 progress；completions 仅 +1，达 target → `GOAL_PROGRESS_COMPLETE` |
| 删除 | 主库软删后 **202 processing**（CLOUD-05 生活删除事件）；`restore_expires_at=null`；生产删除/清理保持关闭 |

迁移：`017_preparation_records`（含 `life_plans.interview_review_id` FK 与唯一索引）。环境沿用既有测试密钥；新增 `CLOUD_INTERVIEW_ENABLED=false`。

本地：`npm run db:up`、`lint`、`typecheck`、`build`；`npm run test:isolated -- preparation.integration.spec.ts`。导出/删除事件 → CLOUD-05；前端 → CLOUD-06；QA → CLOUD-07。
