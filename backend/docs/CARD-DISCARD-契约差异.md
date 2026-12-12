# 求职卡回收站彻底删除 — 契约差异登记

状态：**后端已实现，OpenAPI 待产品冻结**。未冻结前仅记「接口自测」，不宣称验收通过。

## 相对冻结基线的新增

| 项 | 内容 |
| --- | --- |
| 方法/路径 | `DELETE /v1/cards/{card_id}/discard` |
| 成功 | `202` + `Location: /v1/operations/{operation_id}` |
| 头 | `Authorization`、`Operation-Id`、`If-Match`（quoted card version） |
| 事件 | `deletion_events.event_type = user_discarded` |
| 列 | `cards.user_discarded_at`、`cards.user_discard_operation_id` |
| 列表 | `GET /v1/me/deleted-cards` 排除已 discard 卡 |
| 恢复 | discard 后 `409 CARD_DISCARDED` |

## 稳定错误码

`CARD_NOT_DELETED`、`CARD_ALREADY_DISCARDED`、`CARD_DISCARDED`、`VERSION_CONFLICT`、`EVENT_CONFIRMATION_PENDING`、`RECOVERY_BLOCKED`、`DATA_CONTROL_DISABLED`、`EVENT_STORE_UNAVAILABLE`、`OPERATION_ID_CONFLICT`、`RESOURCE_NOT_FOUND`。

## 语义

用户侧立刻不可见、不可恢复；业务行仍按原 `deleted_at + 30×24h` 由 `purgeExpiredOne` 物理清理。生产仍受 `DELETE_PRODUCTION_ENABLED` / `CLEANUP_PRODUCTION_ENABLED` 门禁。

关闭条件：产品更新 OpenAPI / 数据字典并在台账签字冻结。
