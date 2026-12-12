# SUB-02 本人订阅、偏好与持久化：领取及开发设计

2026-12-10。主责：后端。状态：**待测试（本地开发完成，独立验收未验证）**。本卡目标是本人提醒偏好、订阅登记、绑定和查询；微信发送与任务领取属于 SUB-03，小程序主动授权交互属于 SUB-04，真实模板/真机属于 SUB-05/06。本卡不改变原 32 卡计数。

本地复测证据：[SUB-02 自测记录](SUB-02自测记录.md)。

## 2026-12-10 实际开发与验证

SUB-M1 [设计走查](../../docx/SUB-M1-review.md) 通过后继续本卡。新增 `migrations/030_reminder_subscriptions.up.sql`/`down.sql` 并登记迁移顺序；新增 `src/reminders.ts`、在 `src/module.ts` 注册、`.env.example` 增 `WECHAT_REMINDER_TEMPLATE_ID`。实现本人偏好、登记、计划绑定、今日云端计划和到期跟进查询；未实现发送或消费登记。订阅只接受 `result=accept`，同一 `Operation-Id` 与同一 `client_request_id` 均去重。绑定要求本人未完成、未删除、有时间且未来开始的计划；未绑定登记不参与发送。注销后会话不可读取；SUB-03 发送前仍须检查 `users.deleted_at`。

隔离 PostgreSQL `node scripts/run-isolated-from-envtest.cjs sub-02.integration.spec.ts`：**4/4 通过**，含双账号、同请求 ID 并发、拒绝不登记、绑定失败/重试、今日查询不消费登记、注销不可读。`npm run typecheck`、指定文件 ESLint、`npm run build`、`git diff --check` 退出 0。隔离测试执行迁移升级；迁移回滚、真实微信授权与发送、前端 UI 联调 **未验证**。本卡未由独立测试签收，因此不标已完成。

续做复核：注销事务在账号标记删除时同步将 `available`/`unbound`/`reserved` 登记置为 `invalid`，以防后续调度误取；`delivery_unknown` 保留核查状态但不得重发。新增同一登记换绑、同一计划二次预留、模板不匹配及迁移 `down→up`（隔离事务内回滚）用例。最终隔离 PostgreSQL `sub-02.integration.spec.ts` **5/5 通过**；typecheck、指定文件 lint、build、指定改动差异检查退出 0。迁移 `down→up` 在事务中验证，正式环境迁移及独立测试签收仍未验证。

**契约差异待产品确认：** SUB-01 仅写“按请求 ID 幂等”，实现将 `client_request_id` 设为请求体必填 UUID，以跨不同 Operation-Id 去重；SUB-01 写“计划可附 plan_id”，SUB-M1 澄清为先登记 `before_start`、计划保存后再绑定；当前登记接口因此不接受直接 `plan_id`。`GET /today` 当前返回全部本人匹配条目，尚无分页；若预计超过可控响应大小，产品需冻结分页契约。缺模板配置返回 `422 FEATURE_DISABLED`。完整模板 ID 与真机格式仍由 SUB-05/06 验证。冻结 OpenAPI 尚未更新，前端 SUB-04 须按最终契约联调。

## 依据和现状

- 依据 `docx/SUB-01-claim.md`、`wechat-subscription-reminders-milestones.md`、`wechat-subscription-reminders-plan.md`。SUB-01 当前“设计已交付待联审”，SUB-M1 未通过；模板完整 ID、字段与落地页真机未验证。产品负责人需记录联审结论，才可冻结 SUB-02 实施契约。
- 现有 NestJS `AuthService.requireUser` 从 Bearer 会话取得本人 `id`、`wechat_openid`；`users.deleted_at` 和 `sessions.expires_at` 支持注销/失效。`life_plans` 已有 `day`、`time`、`done`、`deleted_at`、`version`；`actions` 已有到期日、状态及卡片关联。当前没有提醒偏好、订阅登记或发送任务表，亦没有 `/me/reminders` 接口。`operations` 可复用同账号操作 ID 幂等模式。
- 有测试身份 `test_a/test_b`，其 `wechat_openid` 为空。隔离测试可验证身份和本地登记；真实微信授权、模板额度和发送结果不能用测试身份宣称通过。

## 范围、依赖与可观察验收

范围：迁移、GET/PATCH 本人提醒配置、POST 一次授权登记、PUT 绑定本人计划、GET 本人今日摘要与单计划状态、接口样例和双账号测试。配置初始开启，但没有登记绝不表示可推送。计划未绑定成功前登记不参与调度。风险包括伪造客户端 `accept`、重复计数、跨账号绑定、保存失败重试、注销后遗留登记和计划改期。可观察验收：同一请求 ID 至多一条登记；拒绝/取消不入库；跨账号 404；注销后状态不可读且登记不可调度；同一绑定重试结果稳定；无任务时不消费登记。SUB-03/06 再验证真实发送。

## 数据模型和迁移草案

新增迁移应排在当前 `029_habit_unique_title` 之后，先确认该迁移在目标环境是否可升级；不能覆盖其他人的迁移编号。建议三张表：

1. `reminder_preferences`：`user_id` 主键/外键；`today`、`followups`、`before_start` 布尔值默认 true；`version` 与 `updated_at`。PATCH 在事务中锁本人行并只更新传入字段；支持 `If-Match` 防多设备覆盖，或由 SUB-M1 明确采用字段级原子更新。发送前由 SUB-03 重新读最新值。
2. `reminder_subscriptions`：服务端 UUID 主键、`user_id`、`kind` (`daily`/`before_start`)、`template_id`、`client_request_id`、`status` (`available`/`unbound`/`reserved`/`consumed`/`invalid`/`delivery_unknown`)、可空 `plan_id`、`bound_plan_version`、`accepted_at`、`consumed_at`、`created_at`。唯一 `(user_id,client_request_id)`，`plan_id` 外键指向 `life_plans`；绑定与读取必须另核对同一 `user_id`，单靠外键不能防跨账号。`daily` 只可用 `available`；`before_start` 初始 `unbound`，绑定后 `reserved`。登记是**客户端声称收到 accept 的本地估计**，不表示微信保证可发送。
3. `reminder_subscription_operations` 可不另建：直接复用 `operations(user_id,id)`，记录方法、路径、请求摘要及首次结果。`client_request_id` 则跨 Operation-Id 去重同一次微信授权；同一请求 ID 不同正文返回 409，不能为不同计划重复计额度。绑定接口也要求 Operation-Id 或按 `(subscription_id,plan_id)` 幂等；一旦绑定另一计划必须拒绝，不静默转移。

数据库约束：状态/kind CHECK、`daily` 不得带计划 ID、`before_start` 只能绑定一次、`consumed`/`invalid` 不可重新变为 available。若采用部分唯一索引限制一个计划同时只有一个未消费预留，应避免误阻止用户连续授权；建议允许多次登记，但调度按最早有效一条消费，前端状态按“至少一条可用”聚合。删除账号时用户行锁与订阅失效更新同事务；SUB-03 发送前再次检查 `users.deleted_at IS NULL` 和偏好，解决注销与调度竞态。

## 接口实现草案

- `GET /v1/me/reminders?plan_id=...`：由会话取本人，未知或他人 `plan_id` 一律 404；响应只含配置、登记聚合和本人计划状态，不返回 openid 或原始授权回执。状态 `scheduled` 在 SUB-02 阶段只能表示“已绑定待调度”，不代表已生成发送任务；名称需在 SUB-M1 联审时澄清。
- `PATCH /v1/me/reminders/preferences`：严格对象白名单，至少一个布尔字段；`today` 与 `followups` 对摘要分别控制，`before_start` 控制计划提醒；更新后返回配置与版本。禁用偏好时不删除登记，调度暂停；重新启用不重新申请授权，实际可用性由微信发送结果校准。
- `POST /v1/me/reminders/subscriptions`：必需 `Operation-Id` UUID、`client_request_id` UUID、`kind`、配置的完整 `template_id`、`result=accept`。拒绝/取消不创建登记且返回 422 或由前端不调用，具体响应由 SUB-M1 冻结。模板 ID 只与服务端配置常量比较，不接受模板编号 571；生产缺配置时返回 `FEATURE_DISABLED`，不创建记录。先保留操作 ID、锁用户，再以 `(user_id,client_request_id)` 去重、插入并保存结果；同 ID 同正文重放原响应，不同正文 409。客户端可伪造 accept，服务端只能把它视为估计额度；真实发送结果由 SUB-03 校准，不做“授权已验证”承诺。
- `PUT /v1/me/reminders/subscriptions/{id}/plan`：锁本人订阅与计划；订阅须 `before_start/unbound`，计划须本人、未删除、未完成、有合法 `day+time` 且开始时间晚于服务端上海当前时刻；事务内绑定并存计划版本。保存计划失败后未绑定登记不产生发送任务；同操作重试原样返回。跨账号、已删除计划、不同计划二次绑定 404/409/422 按冻结契约明确。计划后续改期由 SUB-03 重新计算，未消费登记可沿用。
- `GET /v1/me/reminders/today`：只读查询，不产生调度或扣减。按上海业务日查本人未完成未删除的 `life_plans` 和到期未完成且所属卡未删除、未关闭的 `actions`；按 `(kind,id)` 去重，当天到期跟进只在跟进组计一次。分页/最大条目数及标题是否允许返回需由 SUB-M1 明确；建议返回计数和最多 100 条本人条目，超过时给 `next_cursor`，避免静默截断。模板消息只用计数，不写事项正文。

## 事务、时间和安全

- 使用参数化 SQL；ID 验 UUID，枚举/布尔/模板严格校验；不拼接客户端 SQL 标识符。`user_id` 始终取服务端会话，`wechat_openid` 仅供后续发送模块从服务端读取。普通测试账号可登记模拟授权供接口测试，但 `wechat_openid IS NULL` 时生产发送必须禁止。
- 所有时间以带时区 `timestamptz` 保存；上海 `day+time` 用 `Asia/Shanghai` 转换成绝对时间，不能由进程本地时区推断。绑定时保存版本但不锁死未来时间，SUB-03 发送前重读计划。09:00 与 60 分钟规则只在 SUB-03 调度实现，SUB-02 不预建发送任务。
- 操作 ID 结果与订阅行同事务提交；先由数据库唯一键兜住并发，再返回稳定冲突码。过期操作记录清理不能删除未消费订阅；重复客户端请求 ID 仍必须去重。日志只留账号内部 ID、订阅 ID、状态和错误码，不记录 openid、token、事项正文或完整模板参数。

## 测试与实施步骤

1. 产品完成 SUB-M1 联审：明确 `client_request_id` 来源、拒绝/取消响应、配置 PATCH 并发语义、今日列表分页、`scheduled` 命名和模板配置缺失行为。若决议与本稿不同，同步更新冻结契约和用例后再编码。
2. 迁移 up/down；检查旧环境无表名冲突与账号删除兼容。实现服务、控制器、配置示例、接口文档。双测试账号覆盖未登录、跨账号、合法/非法模板、同/异 Operation-Id 重放、同请求 ID 并发、绑定失败后原操作重试、不同计划二次绑定、改期/完成/删除、注销、上海日期边界与 SQL 元字符。
3. 隔离 PostgreSQL 运行 typecheck、lint、迁移升级/回滚、接口测试和构建。SUB-02 只能报告本地接口结果；微信授权额度、模板发送、真机及生产开关交 SUB-05/06。随后由测试独立验收，不用本地自查代替具名签收。

## 阻塞和交接

阻塞：SUB-M1 未联审确认；负责人为 SUB-01 产品主责，解阻条件是产品、前端、后端、测试对规则/接口记录一致结论并冻结示例。真实完整模板 ID、微信测试账号和回调环境由 SUB-05 运维提供，属于联调/发布门禁。当前本卡仅设计，迁移、代码、接口运行测试均未执行。SUB 批次下一张为 SUB-03（后端），但须本卡完成并通过相应验收后领取；原 32 卡下一关口仍 M4-00 真实微信登录联调及 M4-01 测试。
