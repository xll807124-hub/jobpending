# M1-01 本地后端骨架

基线：`D:\project\gap\docx\openapi.m0-02.yaml`，版本 `0.2.0-local.1`。M1-01 提供 `GET /v1/health`（数据库可连接时 `200 {"status":"ok"}`；失败时 `503 DATABASE_UNAVAILABLE`）。M1-03 已提供受控测试会话与本人资料接口，见 [接口说明](docs/M1-03接口与运行说明.md)。卡片业务接口从 M1-05 开始，不能据此认为已验收。

## 本地运行

需要 Node 24、PostgreSQL 16。本机分别创建 `gap_dev`、`gap_test` 数据库及对应最小权限账号；不要共用数据库。复制 `.env.example` 和 `.env.test.example` 为本地环境文件，设置各自 `DATABASE_URL`；环境文件不提交。`TEST_SESSION_SECRET` 和 `CURSOR_SIGNING_SECRET` 均由环境变量注入且至少 32 字节，不写入文件或日志；测试会话只在 development/test 启用。运行方法及筛选密钥见 [M2-05 接口说明](docs/M2-05接口与运行说明.md)。

PowerShell 示例（按本地账号填写，不把凭证提交）：

```powershell
$env:NODE_ENV='development'
$env:DATABASE_URL='postgresql://gap_dev:<password>@127.0.0.1:5432/gap_dev'
$env:CURSOR_SIGNING_SECRET='<set-a-random-secret-of-at-least-32-bytes>'
$env:EXPORT_DOWNLOAD_SECRET='<set-another-random-secret-of-at-least-32-bytes>'
npm ci
npm run db:up
npm run lint
npm run typecheck
npm run test:isolated
npm run build
npm run dev
Invoke-RestMethod http://127.0.0.1:3000/v1/health
npm run db:down
```

迁移脚本在单事务和数据库 advisory lock 内执行，重复 `up` 或 `down` 幂等。回滚删除本卡创建的数据表，仅用于空库或隔离测试库。`schema_migrations` 留作后续迁移追踪。日志只输出 Nest 固定信息和健康检查的稳定错误对象；数据库错误详情不返回客户端。

全套测试使用 `npm run test:isolated`：需 `NODE_ENV=test`、指向本机 PostgreSQL 的主库/事件库 URL、可创建数据库的测试角色，以及 `.env.test.example` 列出的进程环境测试密钥。入口为每个 Jest 套件新建独立主库和事件库、升级迁移、运行该套件并删除临时数据库；CLOUD-03 起含 `life.integration.spec.ts`，全量套件数随卡增加（单卡自测见各卡记录）。`npm test -- test/<name>.spec.ts` 保留用于单套件调试；直接让全部套件共用一个库会污染全库计数，不能作为全套验收命令。隔离运行只接受 loopback PostgreSQL 和 `NODE_ENV=test`，不触及传入 URL 指向的基准库数据。

## 后续联动

## 微信每日提醒额度

迁移 `033_daily_reminder_plan_binding` 将每日订阅额度绑定到本人生活计划。前端接受一次微信授权后先登记订阅，再保存计划，随后使用 `PUT /me/reminders/subscriptions/{id}/plan` 绑定新计划；同一条未完成计划最多有一份有效每日额度或一份开始前额度。授权取消时不登记额度。`GET /me/reminders` 返回可用、待分配次数和最多 20 条已分配计划。

候选任务每次运行先将已完成、删除、过期或改为其他提醒方式的计划释放其尚未使用的每日额度，再按计划日期、创建时间、ID 为未绑定计划分配剩余额度。新登记额度保留 2 分钟，供创建流程优先绑定。每日 08:00–09:00（上海时间）为每条仍有效且未完成的计划生成一条消息候选；已设置具体时间的事项也按事项日期参与每日提醒，且未绑定开始前提醒。发送前再次核对本人、计划、绑定额度和日期。一个 worker tick 最多发送一条，调度须在发送窗口内持续运行；发送开关默认关闭，真实送达和微信额度仍须真机验收。

微信消息测试：生产环境默认开放 `POST /me/reminders/test-send`；设置 `REMINDER_TEST_SEND_ENABLED=false` 可关闭。开发和测试环境仍须显式设置 `REMINDER_TEST_SEND_ENABLED=true`。`GET /me/reminders` 的 `test_send_enabled` 与接口使用同一规则。已用对应小程序微信登录的账号点击「我的」中的测试按钮后，先由微信确认一次订阅，再向本人 openid 发送一条测试消息。该接口只使用本次未绑定的每日提醒额度，提交前将其标为结果未知，避免超时或重复点击造成重复发送；微信接受后记为已消耗，拒收记为无效，结果未知时不自动重试。实际发送仍需配置模板、AppID/Secret、通知页面和 `WECHAT_REMINDER_STATE`。

M1-03 验证两个受控身份的会话签发、过期和资料隔离；M1-05 验证卡片版本、操作去重、日期、事务；M1 批次由 QA 做接口及 UI 联调验收。
