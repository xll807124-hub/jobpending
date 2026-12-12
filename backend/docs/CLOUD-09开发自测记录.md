# CLOUD-09 开发自测记录

日期：2026-12-03。状态：**开发完成待批量验收**。环境：本机独立 PostgreSQL 主库/事件库、隔离测试库、受控 A/B 测试会话；密钥由本地 `.env` 注入，未写入本记录。

目标：按 CLOUD-08 实现七日心情枚举窗口；范围限 `src/life.ts`、`src/mood-cleanup.ts`、`src/exports.ts`、测试及迁移入口。验收关注七/八日边界、双账号、版本、Operation-Id、门禁、清理、导出和旧备份重放。

本轮执行：

- `npm run typecheck`、`npm run lint`、`npm run build`：退出码 0。
- `npm run test:isolated -- life.integration.spec.ts cloud-05.integration.spec.ts`：2/2 套件、8/8 项通过；覆盖 A/B 隔离、未登录、七/八日边界、额外文字字段拒绝、版本冲突、同操作 ID 重试/异内容冲突、门禁关闭、清理阈值及已有生活域关联回归。
- 增补清理边界后 `npm run test:isolated -- life.integration.spec.ts`：1/1 套件、4/4 项通过。
- 首轮隔离测试发现习惯打卡 500，原因是 `019_habit_recent_checks` 文件存在但未列入 `scripts/migrate.cjs`；补注册后复测通过。首次未设 `NODE_ENV=test` 的命令被隔离测试入口拒绝，设置后重跑通过。

续做交付：主库 `020_mood_clear_events`、独立库 `004_mood_clear_events`；取消与操作/主库事件/outbox 同事务，worker 复制、HMAC 校验与版本化密钥；`recovery:open` 前重放并阻止未确认事件开门。无心情正文或枚举进入独立事件。

续做实际结果：

- 隔离双库 `life.integration.spec.ts`、`cloud-05.integration.spec.ts`、`recovery-open.integration.spec.ts` **3/3 套件、14/14 项通过**；随后新增同版本并发竞争用例，`life.integration.spec.ts` **7/7 项通过**，合计当前相关用例 15 项（新增后未再整批重跑）。覆盖旧备份主库心情回潮模拟、复制去重、篡改 HMAC 拒绝、取消事件写入失败后心情和 Operation-Id 整体回滚、7/8 日边界、双账号及导出 XLSX 内容；既有灾备开门回归通过。
- 临时主库与事件库执行 `migrate.cjs up`、`migrate-event.cjs up`、`migrate-event.cjs down`、`migrate.cjs down`，四步退出码均为 0；临时库已删除。
- `npm run typecheck`、`npm run lint`、`npm run build` 退出码均为 0。

未验证：CLOUD-11 前端页面联调、CLOUD-07 独立 QA、真实旧备份文件与 WAL 物理恢复演练、真实生产故障域/密钥/保留期限/RPO/RTO。后四项留 M4-02；无前端页面验收结论。生产 `CLOUD_MOOD_ENABLED`、删除及清理开关保持关闭。
