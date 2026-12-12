# CLOUD-13 接口与运行说明

依据冻结的 `../docx/openapi.cloud-02.yaml`（当前修订 `0.2.0-local.6`）。身份只取服务端会话；开发测试会话仅在 `NODE_ENV=test` 生效。生产删除、清理及敏感域写入开关保持关闭。

## 迁移与运行

- `npm run db:up` 应用至含 `022` 的主库迁移：`life_import_batches` 预览批次及结果，`life_import_sources` 按账号、类型、源指纹唯一。`npm run db:down` 回退最新迁移；回退会删除这两张表，需先备份。
- 在本地 PostgreSQL 的 `.env` 配置 `DATABASE_URL` 及已有的测试会话、事件密钥环境变量；密钥不写入仓库。`NODE_ENV=test` 下运行 `npm run test:isolated -- cloud-13.integration.spec.ts cloud-05.integration.spec.ts cloud-10.integration.spec.ts`。常规检查为 `npm run typecheck`、`npm run lint`、`npm run build`。
- 小程序在 `../uniapp/wxapp` 运行 `node --test tests/life-import.test.mjs`、`npm run build:mp-weixin`。当前只有接口和编译自测，开发者工具及真机由 CLOUD-07 批次验收。

## 接口

`POST /me/life-imports/preview` 和 `POST /me/life-imports` 均带 `Operation-Id` UUID、服务端会话及同一个 `{batch_id,items}`。每项含 `type`、`source_fingerprint`、`payload`，可选 `client_id`（本机记录 id，最长 128）。类型限 `life_plan`、`habit`、`weekly_learning`、`career_story`、`skill_goal`。

### 匹配与写入

1. `client_id` 与本人未删云端资源 id 一致（本周学习用 `week_start`）→ `synced`，提交时用本机 payload **更新**云端并递增版本。
2. 同账号已导入过相同 `source_fingerprint` 且目标仍存活 → `synced`，提交时更新映射资源。
3. id 未对上，但标题键命中本人未删记录 → `conflict`（`TITLE_MATCH_ID_MISMATCH`），detail 含 `resource_id`、`conflict_title`。标题键：习惯/经历/技能为 `title`；生活计划为 `day+title`；本周学习为 `week_start`。
4. 以上皆无 → `accepted`，提交时新增。

提交时可带 `decisions: [{index, action}]`，`action` 为 `overwrite` | `create_new` | `skip`。预览中所有 `conflict` 项必须各有一条决策，否则 `422 VALIDATION_FAILED`。`overwrite` 更新冲突目标；`create_new` 新增（本周学习因主键唯一会 `rejected`/`WEEK_ALREADY_EXISTS`）；`skip` 记为 `duplicate`/`CONFLICT_SKIPPED`。

预览冻结 `batch_id+items` 摘要；提交 items 必须与预览一致，`decisions` 进入提交 Operation 哈希。响应计数含 `accepted/synced/conflict/duplicate/rejected/skipped`。同批次或同 Operation-Id 重试返回原结果。`IMPORT_BATCH_MISMATCH`、`OPERATION_ID_CONFLICT`、`VALIDATION_FAILED` 为稳定错误码。

计划保留 `time/important`；习惯可带完整打卡历史（单项至多 10000 日）。心情和面试记录不在本接口范围。

**后续口径：**CLOUD-15 已覆盖完整打卡历史上传；本说明以匹配更新与标题冲突覆盖为当前实现口径。
