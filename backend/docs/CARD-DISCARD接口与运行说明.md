# 求职卡回收站彻底删除（语义 A）

契约差异见 [CARD-DISCARD-契约差异.md](CARD-DISCARD-契约差异.md)。依赖 M3-04 删除/恢复与 M3-03 事件确认。迁移 `028_card_user_discard`。

## 接口

| 方法 | 路径 | 要点 |
| --- | --- | --- |
| DELETE | `/v1/cards/{id}/discard` | 需 `Operation-Id`、`If-Match`；202 + `Location`；写 `user_discarded` 事件 |
| GET | `/v1/me/deleted-cards` | 仅 `deleted_at IS NOT NULL AND user_discarded_at IS NULL` |
| POST | `/v1/cards/{id}/restore` | discard 后 `409 CARD_DISCARDED` |

成功后业务行仍在库；物理清理仍由 `npm run purge:once` 在 `deleted_at + 30×24h` 到期后执行。生产：`DELETE_PRODUCTION_ENABLED` / `CLEANUP_PRODUCTION_ENABLED` 默认关闭。

## 前端联调

1. 回收站二次确认 → `DELETE /v1/cards/{id}/discard`（带当前 version）
2. 轮询 `GET /v1/operations/{id}` 至 `completed`，`result.discarded=true`
3. 刷新 `GET /v1/me/deleted-cards`，该项消失；恢复应 `CARD_DISCARDED`

## 本地运行

```powershell
npm run db:up
npm run event:up
npm run build
npm test -- --runInBand --forceExit --silent test/data-control.integration.spec.ts test/purge.integration.spec.ts
```

成功判据：定向套件退出码 0；OpenAPI 冻结前结论仅「接口自测通过」。
