# CLOUD-05 数据控制与迁移/导出扩表（本地可实施）

契约：[openapi.cloud-02.yaml](../../docx/openapi.cloud-02.yaml) `0.1.0-local.1`。本卡实现：

- `POST /v1/exports/life-records`（201 票据；六表 + 当日有效心情；`resource_type=life_export`）
- 生活域软删 → `life_deletion_events` / `life_outbox` → 独立库 `independent_life_deletion_events`；HTTP **202** + `Location: /v1/operations/{id}`；`restore_expires_at=null`（无自助恢复）
- `GET /v1/operations/{id}` 解析生活删除与生活导出
- `POST /v1/me/life-imports/preview`、`POST /v1/me/life-imports`（主动导入旧本机数据；拒 moods / interview_reviews）
- `npm run mood:cleanup`：跨日清空 `moods.value`（保留行）

授权仅会话；写操作 `Operation-Id`；删除 `If-Match`。跨账号 404。生产删除/清理开关保持关闭。

## 要点

| 能力 | 规则 |
| --- | --- |
| 生活导出 | 未删除本人云端记录；心情仅导出时仍有效的当日值；不含本机手动记录；票据绑定会话 |
| 删除事件 | 主库墓碑即时生效；独立事件确认后 Operation → completed；不套用投递卡 30 日恢复 |
| 本机导入 | 预览统计 accepted/duplicates/rejected；习惯按 title 去重、容量 100；失败整事务回滚 |
| 心情清理 | Asia/Shanghai 当日之前的 `value` 置空并升版本；非物理删行 |

迁移：主库 `018_life_data_control`；事件库 `003_life_events`。代码：`life-data-control.ts`、`life-events.ts`、`life-import.ts`、`mood-cleanup.ts`；`exports.ts` / `event-worker.ts` / `data-control.ts` / `module.ts` 已接线。

本地：`npm run db:up`、`npm run event:up`、`lint`、`typecheck`、`build`；`npm run test:isolated -- cloud-05.integration.spec.ts`（另回归 `life` / `preparation`）。前端 → CLOUD-06；集中 QA / 旧备份回潮 → CLOUD-07 / M4-02。
