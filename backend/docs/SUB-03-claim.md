# SUB-03 摘要调度与微信发送：领取及实施设计

2026-12-10。主责：后端。状态：**受阻（用户指定领取；SUB-02 独立验收未完成）**。仅完成设计和代码走查，不启动发送、不修改发送代码或迁移。依赖：SUB-02 由测试独立签收；SUB-M1 规则设计已走查通过。SUB-05 测试 AppID、完整模板 ID、体验版跳转路径和正式发送开关是联调/发布门禁。

## 当前项目事实与边界

- SUB-02 已有 `reminder_preferences`、`reminder_subscriptions` 和本人接口，本地隔离自测 7/7；状态仍待测试。订阅行 `daily` 为 `available`，计划登记为 `unbound→reserved`；`consumed`、`invalid`、`delivery_unknown` 已预留。当前没有发送任务表、worker 或真实微信发送代码。
- `WechatContentSafety` 已实现 AppID/Secret、stable_token 缓存与刷新，但取 token 的方法为私有，且错误码 `CONTENT_CHECK_UNAVAILABLE` 属内容安全语义。SUB-03 应抽取最小共享微信令牌提供者，保持现有内容安全测试不变；发送错误另用提醒专属码和脱敏日志。不要复制 Secret、在 URL/日志暴露 access_token，或把业务正文放进模板。
- `life_plans` 有上海业务日和分钟级 `time`；`actions` 有 `due_on` 与 `pending`，所属 `cards` 有 `closed`/软删状态。SUB-02 的 `GET /today` 查询可作为筛选基线，但调度必须在同一事务快照里重新查本人未完成项，不复用客户端返回或缓存。

## 一卡目标、范围与交付

本卡新增任务持久化、北京时间 09:00 每日摘要、计划开始前 60 分钟提醒、微信服务端发送、状态回写、重试/未知结果策略、worker 入口、配置示例、迁移/回滚、接口联动与隔离测试。`SUB-04` 前端授权和通知落地、`SUB-05` 运维环境、`SUB-06` 真机 QA 仍由各自主责执行。生产发送开关默认关闭；本地测试仅替身微信接口，真实 AppID 不作为本卡本地通过的假设。

验收观察点：账号/业务日一条摘要，计划/开始时间一条提前提醒；无事项不消耗登记；摘要不占用计划预留；改期旧时间失效，未消费的原计划登记可用于新时间；完成、删除、关闭偏好、注销后不发；两个 worker/重启不重复调用微信；成功核销一份登记；明确拒收标记待续订；请求结果未知不自动重发。

## 数据模型与唯一键

建议在 SUB-02 后新增迁移 `031_reminder_delivery_jobs`（编号须在实施前复核工作区，不能覆盖他人迁移）。`reminder_delivery_jobs` 字段至少有：`id`、`user_id`、`kind` (`daily`/`before_start`)、`business_day`、`plan_id`、`starts_at`、`subscription_id`、`status` (`pending`/`claimed`/`sending`/`sent`/`skipped`/`retry_wait`/`delivery_unknown`/`invalid`)、`attempts`、`not_before`、`claimed_until`、`claim_token`、`request_started_at`、`last_wechat_errcode`、`created_at/updated_at`。只存摘要计数和安全元数据，不存事项正文、openid、access_token。

- 每日唯一 `(user_id,business_day)`，即使当日稍后新增事项也不二发。计划唯一 `(user_id,plan_id,starts_at)`；`starts_at` 为绝对时刻，改期创建新键，旧键标 `invalid`。不要只用计划版本当发送键，因为不改时间的标题编辑不应重复提醒。
- `subscription_id` 外键登记；一个登记同一时刻只能被一个待发任务占用，数据库部分唯一索引兜底。计划 `reserved` 登记只绑定该计划，摘要仅选 `daily/available`。`delivery_unknown` 登记保持隔离，不释放给下一任务。
- `users` 软删、偏好和事项状态仍是发送前的硬条件。数据库唯一键防重复生成；`FOR UPDATE SKIP LOCKED` 与租约防并发领取；实例时钟只决定扫描节奏，业务日与时间比较应从数据库绝对时刻和 `Asia/Shanghai` 计算。

## 调度与发送状态机

1. **生成候选。** 每轮在事务内取上海当前业务日。摘要窗口严格 `[09:00,10:00)`；只在 `today`/`followups` 偏好开启且存在相应未完成事项时生成/保留任务。计划候选仅 `before_start` 偏好开启、绑定登记未消费、计划未完成未删除且开始时刻尚未到达。计划的到期时刻为 `starts_at - 60 分钟`；开始前不足一小时才绑定/改期时立即可领取，已开始不补发。扫描索引覆盖将来 60 分钟内计划，避免全表扫描。SUB-01 的“今日摘要查询返回全量”不等于发送时忽略偏好。
2. **占用登记。** 同一事务锁用户、偏好、候选任务和一份适用登记，重新计算事项数量和时间。摘要只用 `daily/available`；计划只用本人该计划的 `before_start/reserved`。若无事项，任务 `skipped` 但登记保持可用；若偏好关或目标失效，计划任务 `invalid`，未消费的登记保持绑定原计划，不转供摘要。取消任务与释放占用要和状态更新同事务。
3. **发送前持久化不可重复边界。** 在调用微信前，将任务及登记推进 `sending`/已占用并提交 `request_started_at` 和唯一 attempt ID。worker 崩溃后不能证明微信未收到请求，应将过期 `sending` 转成 `delivery_unknown`，绝不自动重发或把登记释放给别的任务。仅在明确尚未发出 HTTP 请求的本地失败中可安全回到 `retry_wait`；错误分类必须依据明确证据，不能把网络超时归为可重试。
4. **调用微信。** 复用共享 token，模板由服务端配置且必须属于当前 AppID；服务端按会话用户表获取 `wechat_openid`，测试身份没有 openid 时拒绝发送。模板 `thing5`、`date4`、`thing2` 只填通用文案、上海时间和计数。微信请求超时、响应损坏、进程退出均视未知；明确 `errcode=0` 才将任务 `sent`、登记 `consumed`/`consumed_at`。平台明确无额度/拒收时任务 `invalid`、登记 `invalid` 并使页面显示 `needs_subscription`。明确临时错误仅在仍处于业务窗口时限次退避，复用同一任务和同一登记；超过窗口失效，不补发昨日摘要。具体微信错误码分组须以测试 AppID 实际响应和官方接口文档复核，不在本设计凭记忆列码。
5. **回写竞争。** 发送结果回写使用 `(job_id,claim_token,attempt_id)` 条件更新，避免过期 worker 覆盖新状态。账户注销、计划完成/改期若发生在请求已交微信之后无法撤回；此时保留实际发送结果与时间，不能报告“已取消”。worker 入口 `reminder:tick` 单轮执行，运维 SUB-05 负责调度频率和开关；启动时检查配置，生产开关默认 `false`，关闭时不取新任务。

## 风险、测试与依赖

- 高风险一：外部 HTTP 与 PostgreSQL 不可能同一事务。采取发送前持久化 `sending` + 未知状态隔离，优先避免重复消息；可能出现“实际未送达但状态未知”，由运维核查，不自动补发。
- 高风险二：SUB-02 当前 `GET /me/reminders` 只按最近登记聚合，SUB-03 加入任务状态后需要按有效登记和最新任务重新计算 `scheduled/sent/needs_subscription/delivery_unknown`，不得让旧 `consumed` 遮住新的可用登记。SUB-02 `reminder_subscriptions` 约束当前未包含 `sending`，若要在登记表上记占用须用 `subscription_id` 任务唯一键与现有状态配合，或经新迁移扩枚举；不能直接写不受 CHECK 允许的状态。
- 高风险三：微信 token 缓存是进程内，不保证多实例跨进程共享；并发刷新不能造成重复发送。发送幂等由数据库任务锁保证，与 token 缓存分离。
- 高风险四：计划 `day+time` 上海时区跨午夜、09:00 窗口边界、客户端/服务器时钟偏差。用固定时钟注入和隔离 PostgreSQL 测试 08:59/09:00/09:59/10:00、23:30→次日 00:30、开始前不足 60 分钟、已开始、改期、完成/删除、注销。
- 测试用两个身份和替身微信端点验证：无事项不占额度、两类偏好组合、摘要与计划登记竞争、重复 tick/双 worker、明确成功/拒收/可重试错误/超时、崩溃重启、旧任务失效、状态/操作重试、事务回滚、日志脱敏。实测调用次数以替身请求日志和数据库记录双重核对。迁移 `up→down→up`、typecheck、lint、接口测试、build 全部记录实际结果。SUB-04 UI 与 SUB-06 真机验收后续登记，不以替身结果声称真实送达。

## 当前阻塞与下一步

SUB-02 当前仅本地自测，测试主责尚未独立签收；依赖卡未完成，故 SUB-03 只登记领取并设计，不执行迁移或发送代码。解阻负责人：SUB-02 测试主责提供独立验收记录；若发现缺陷，后端先回 SUB-02 修复。随后在 SUB-03 一卡内实现上文最小完整切片并交测试。SUB-05 运维提供测试 AppID 模板和开关环境，SUB-06 测试验证真机。原 32 卡仍已验收 28/32、M4 未验收；SUB-M2 未验收。本卡后续下一张为 SUB-04（前端，已领取）/SUB-05（运维），按各自依赖和主责交接，不替其他角色签收。

## 2026-12-10 续领及前置解阻

用户再次明确指定领取 SUB-03，唯一主责后端。`docx/SUB-M2-qa.md` 已记录测试角色独立重跑隔离 PostgreSQL 2 套件、7 项并判定 SUB-02 本地接口验收通过，故上述“SUB-02 未签收”是历史状态；本卡现为**开发中**，SUB-M2 仍未验收。版本基线为 Git `5da4b97` 加现有未提交改动；后续所有改动须保护这些改动。

本卡目标、接口契约、数据键、状态机、权限、事务与外部回执分类沿用上文及 `docx/SUB-01-claim.md`。首个最小 DDS 定为“每日摘要候选与持久去重”：仅在后端新增迁移、09:00～10:00 上海业务日候选生成及隔离双账号测试；以数据库唯一键核对同账号同日最多一项，且无事项、偏好关闭、无有效登记时不生成可发送任务。此 DDS 不调用微信，也不计为提醒已送达；发送前复核、登记核销、未知回执隔离及计划开始前提醒仍留在 SUB-03 后续 DDS。风险是旧登记状态与任务状态不一致、双实例竞态及跨日时间计算；验证须含重复扫描、并发、09:00/10:00 边界、跨账号、迁移升降级和既有 SUB-02 定向回归。前端 SUB-04 的授权与通知落地、SUB-05 的完整模板 ID 与真实环境、SUB-06 的真机发送各由原主责处理。

本次续领只完成任务定位和状态记录；**未新增代码或迁移，未执行测试**。首个 DDS 的自测与独立 L1 均未验证，不能领取 SUB-03 的下一个 DDS。

## 2026-12-10 DDS-1 每日摘要候选交付与自测

状态：**待测试（仅 DDS-1；SUB-03 整卡仍开发中）**。基线 `5da4b97` 加工作区既有未提交修改；未覆盖前端。新增迁移 `031_reminder_delivery_jobs`（任务表、摘要日唯一键、计划时刻唯一键、活跃登记占用唯一键及回滚），`src/reminder-daily-candidates.ts`（上海 09:00～10:00 候选生成），`src/reminder-candidate-worker.ts` 与 `npm run reminder:candidates`（单轮执行）。`.env.example` 的 `REMINDER_CANDIDATES_ENABLED=false` 为默认关闭；关闭时命令退出 0 并输出 disabled。启用需隔离环境设置该变量为 `true`、配置 `DATABASE_URL`、先运行迁移；成功判据为输出新增候选数，不能解释为微信已发送。SUB-02 迁移回滚测试按 031→030 降级、030→031 升级顺序适配外键。

候选只存用户、业务日与安全元数据；不存事项正文或 openid，不占用或消费订阅额度。服务器事务的 `INSERT … SELECT … ON CONFLICT DO NOTHING` 与摘要唯一索引处理重复和并发；只对未注销用户、有 `daily/available` 登记、有开启偏好对应的未完成事项生成。计划与跟进按本人范围过滤；终态或软删卡片的跟进不计入。发送前仍须重查偏好、事项、授权及账号，不能凭候选直接调用微信。接口契约无新增 HTTP 路径，SUB-01 既有接口不变。

自测环境：本机 Windows / Node 与隔离双 PostgreSQL（`scripts/run-isolated-from-envtest.cjs` 创建独立临时库；真实微信未调用）。`node scripts/run-isolated-from-envtest.cjs sub-03-daily-candidates.integration.spec.ts sub-02-acceptance.integration.spec.ts sub-02.integration.spec.ts`：**3/3 套件、11/11 项通过**，涵盖 08:59/09:00/09:59/10:00、六路并发、重复扫描、双账号、无登记、偏好关闭、已完成/软删计划、到期跟进、终态卡、注销、登记未消费及迁移 down→up 的隔离事务。第一次定向回归因 031 外键导致旧 030 回滚测试失败；按依赖顺序修正后复测通过。`npm run typecheck`、指定文件 ESLint、`npm run build` 和默认关闭的 `npm run reminder:candidates` 均退出 0。隔离测试的迁移由测试入口实际 `up` 到 031；生产迁移、独立 L1、全量回归、真实发送、微信额度与真机均**未验证**。

后续 UI 联调：SUB-04 负责授权入口和状态展示；SUB-M2 测试负责本 DDS 独立 L1。DDS-1 未获独立签收前，不领取 SUB-03 的下一个 DDS。SUB-03 剩余发送、状态回写、未知结果、计划提前提醒仍未交付；SUB-05 运维提供真实模板和环境，SUB-06 测试验真机。原 32 卡维持 28/32、已验收本地关口 4/5，M4 和 SUB-M2 均未通过。

## 2026-12-10 DDS-1 L1 签收与 DDS-2 计划候选自测

`docx/SUB-M2-qa.md` 已由测试主责记录 DDS-1 独立 L1：隔离 PostgreSQL 3/3 套件、11/11 项通过，其中专项 4/4；本 DDS 具备进入下一 DDS 的证据。**SUB-03 整卡仍开发中**，SUB-M2 未通过。

DDS-2 范围为已绑定计划的“开始前 60 分钟候选”。复用迁移 031 的 `(user_id,plan_id,starts_at)` 唯一键和既有 `reserved` 登记；新增 `src/reminder-plan-candidates.ts`，将计划候选加入现有默认关闭的 `npm run reminder:candidates` 单轮入口，并新增 `test/sub-03-plan-candidates.integration.spec.ts`。无新增 HTTP 接口或迁移。设计输入为服务端绝对时刻；计划 `day+time` 按 `Asia/Shanghai` 转为绝对时刻，`[开始前60分钟, 开始时刻)` 内才生成。只考虑本人未注销、未完成未删除、有时间、`before_start` 偏好开启且登记 `reserved` 的计划；旧时间待发候选在同一事务中失效，改期可复用未消费登记并生成新键。旧 `sent` 不重开；候选不占用或消费登记、不写正文。发送前仍须重查，外部回执与补偿仍归后续 DDS。风险为跨午夜、编辑与扫描竞态、旧任务失效及同登记重复；数据库唯一键兜底，同键并发通过冲突更新处理。

本机 Windows 隔离双 PostgreSQL 自测：`node scripts/run-isolated-from-envtest.cjs sub-03-plan-candidates.integration.spec.ts sub-03-daily-candidates.integration.spec.ts sub-02.integration.spec.ts` **3/3 套件、12/12 项通过**（专项 3/3）。覆盖无登记、两个身份、跨午夜 23:30→00:30、窗口前、六路并发、重复扫描、改期旧任务失效、新时刻复用登记、已发送不重开、完成/删除/关闭偏好/注销及开始后不补发。`npm run typecheck`、指定文件 ESLint、`npm run build`、默认关闭的 `npm run reminder:candidates` 均退出 0。隔离测试入口将数据库迁移升级到 031；本 DDS 无新迁移，生产入口与真实微信调用均未验证。独立 L1、前端 SUB-04 联调与真机仍未验证，DDS-2 状态**待测试**。测试主责完成 DDS-2 L1 前不领取 DDS-3；SUB-05 运维仍负责完整模板和真实环境。原 32 卡维持 28/32、已验收本地关口 4/5，M4 与 SUB-M2 未通过。

## 2026-12-10 DDS-2 L1 签收与 DDS-3 发送前领取自测

`docx/SUB-M2-qa.md` 记录测试主责独立复跑 DDS-2：隔离 PostgreSQL 3/3 套件、12/12 项通过，专项 3/3；DDS-2 本地 L1 通过。SUB-03 整卡继续开发中。

DDS-3 的最小范围是候选的数据库领取及发送前复核，不调用微信。新增 `src/reminder-claims.ts` 与 `test/sub-03-claims.integration.spec.ts`；复用迁移 031，无新迁移和 HTTP 接口。`claimReminderJob` 以 `FOR UPDATE SKIP LOCKED` 锁一条待发任务，锁本人账号并复核未注销、摘要上海 09:00～10:00 或计划开始前 60 分钟、当前偏好、未完成事项与可用/预留登记，随后在同一事务写入 `claimed`、登记 ID、唯一 claim token 与两分钟租约。没有事项的摘要记 `skipped` 且不消费登记；失效计划记 `invalid`。`recoverUnsentReminderClaims` 仅恢复租约到期且 `request_started_at IS NULL` 的 `claimed`，释放登记占用；已开始外部请求的 `sending` 不自动重领。领取结果只含安全元数据与计数，不含标题正文或 openid。后续发送 DDS 必须再核对 openid、租约 token 与即时业务事实，并在外部请求前持久化 `sending/request_started_at`；本 DDS 的 `claimed` 不代表已发送。

推演：重复领取与双 worker 通过任务行锁和登记活跃占用唯一键控制；完成/删除/注销在领取前生效则跳过；租约超时但未开始 HTTP 可安全重领，已开始请求不能据超时推定失败；旧候选跨窗口失效。当前表单修改与发送之间仍可能竞态，实际发送前的最终复核归后续 DDS。无支付、库存、券、履约、退款、发票对象或写入路径，本 DDS 不触碰这些流程。隔离测试用两个身份、固定上海时间与数据库记录验证任务和登记事实。

本机 Windows / 隔离双 PostgreSQL：`node scripts/run-isolated-from-envtest.cjs sub-03-claims.integration.spec.ts sub-03-plan-candidates.integration.spec.ts sub-03-daily-candidates.integration.spec.ts sub-02.integration.spec.ts` **4/4 套件、16/16 项通过**，DDS-3 专项 4/4；涵盖无事项不占额度、四路并发仅一人领取、租约到期安全恢复与新 token、`sending` 不恢复、摘要当前计数、未注销/跨账号与 SUB-02 定向回归。`npm run typecheck`、指定文件 ESLint、`npm run build` 退出 0。独立 L1、真实微信、完整发送与前端 SUB-04 UI 联调未验证；DDS-3 **待测试**，SUB-03 整卡仍开发中。下一 DDS 待测试角色独立签收后由后端领取。SUB-05 运维提供真实模板及环境，SUB-06 测试负责真机；原 32 卡仍 28/32，本地关口 4/5，M4 与 SUB-M2 未通过。

## 2026-12-10 DDS-3 L1 签收与 DDS-4 持久化尝试自测

`docx/SUB-M2-qa.md` 已记录测试主责独立复跑 DDS-3：隔离 PostgreSQL 4/4 套件、16/16 项通过，专项 4/4；DDS-3 本地 L1 通过。SUB-03 整卡继续开发中。

DDS-4 范围：在任何外部 HTTP 请求前，以任务 ID、claim token、未过期租约重新锁定任务，复核本人未注销且有 openid、上海摘要窗口或计划开始窗口、当前未完成事项、偏好、登记状态及当前配置的模板 ID；同事务写入 `sending`、唯一 attempt ID、`request_started_at` 与尝试数。新增迁移 `032_reminder_attempts`（attempt ID、`sent_at` 与唯一索引，提供 down），`src/reminder-attempts.ts` 和隔离测试；无新增 HTTP 接口、worker 发送入口或真实微信调用。配置缺失时不提交状态变更；旧模板登记在请求前失效，保留安全提示能力。

回执状态机仅接受同一 `(job_id, attempt_id, claim_token)`：明确成功 `sent` 且登记 `consumed`、记录消费时间；明确拒收 `invalid` 且登记 `invalid`；超时或损坏等结果未知为 `delivery_unknown` 且登记隔离。超期 `sending` 只转未知，不自动重发。晚到的同一尝试确认可从未知收口；终态后的矛盾回执不覆盖。发送结果分类由后续真实传输 DDS 按官方返回完成，当前测试中 `accepted/rejected/unknown` 是受控替身输入，测试错误码不代表官方分类。事务外部调用无法与数据库原子化，因此边界先提交、再发送；进程在边界提交后、实际 HTTP 发出前崩溃也会得到未知状态，优先避免重复消息。发送前后用户可能改期或注销，外部请求一旦发出无法撤回，后续发送 DDS 还须限定实际调用时序和安全复核。

推演结果：同一 claim token 只能启动一次；过期 token 和无 openid 不发；计划改期、摘要无事项或窗口过期不发且登记不被消耗；成功、拒收和未知均同事务回写任务与登记；超时不重领；旧模板拒绝。无订单、库存、资金、券、履约、退款或发票写入路径，本 DDS 不触碰这些事实。隔离双账号测试用模拟 openid 和替身回执，未使用微信真实凭证。

本机 Windows、隔离双 PostgreSQL 自测：`node scripts/run-isolated-from-envtest.cjs sub-03-attempts.integration.spec.ts sub-03-claims.integration.spec.ts sub-03-plan-candidates.integration.spec.ts sub-03-daily-candidates.integration.spec.ts sub-02.integration.spec.ts` **5/5 套件、21/21 项通过**，DDS-4 专项 5/5；迁移 032 由隔离入口实际升级，事务内验证 032 down→up 后回滚。`npm run typecheck`、指定文件 ESLint、`npm run build` 退出 0。生产迁移、独立 L1、微信 HTTP 实呼、前端 SUB-04 UI 与真机均**未验证**。DDS-4 状态**待测试**；测试主责签收前不领取 DDS-5。SUB-05 运维负责完整模板及环境，SUB-06 测试负责真机。原 32 卡维持 28/32、本地关口 4/5，M4 与 SUB-M2 未通过。

## 2026-12-10 DDS-5 微信传输实施设计（未编码）

前置：`docx/SUB-M2-qa.md` 已由测试主责独立签收 DDS-4（5/5 套件、21/21 项）。本 DDS 由 SUB-03 后端继续，当前**开发中／设计完成**；本轮未修改迁移、接口或发送代码，未运行新测试。原 32 卡 28/32、本地关口 4/5；SUB-M2、M4 均未通过。

### 目标与范围

用服务端单轮发送入口串接已交付的候选生成、`claimReminderJob`、`startReminderRequest`、微信订阅消息 HTTPS 请求和 `settleReminderAttempt`；默认关闭，且与候选生成开关分离。只允许本人会话登记所绑定的 `users.wechat_openid`，worker 从数据库读取，不接收客户端用户 ID。本 DDS 不新增面向客户端的 HTTP 接口；既有 `GET /me/reminders` 应按有效登记与最新任务结果展示 `scheduled/sent/needs_subscription/delivery_unknown`，避免旧 `consumed` 遮蔽新可用登记。若契约需要新增字段，先由 SUB-04 前端会签、SUB-01 产品确认，不擅自扩 OpenAPI。

配置建议：`REMINDER_SEND_ENABLED=false`、完整 `WECHAT_REMINDER_TEMPLATE_ID`、同一测试 AppID 的凭证、仅小程序内且已会签的通知落地 `page`、`miniprogram_state`（测试环境 trial，发布环境 formal），以及总超时。启动时逐项校验；配置缺失、真实发送开关关闭或环境不符时不启动发送循环。凭证只读环境变量；URL 中的 access token、openid、消息正文、完整微信原始响应均不写日志。可记录 job/attempt ID、脱敏错误类别、耗时与状态。前端仍由 SUB-04 负责主动授权及落地，后端不代替客户端申请。

### 请求与数据

- 微信服务端调用 `POST https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=...`，body 的 `touser`、`template_id`、`data`、可选 `page`、`miniprogram_state`、`lang` 由服务端构造。字段仅 `thing5`、`date4`、`thing2`；摘要用通用标题、上海业务日 09:00 和两类计数，计划用通用标题、上海计划开始时刻和固定提示。不得放计划标题、跟进正文、公司、岗位或备注。模板字段长度与值格式由 SUB-05 的实际模板截图和 SUB-06 真机核验，未核验前保持开关关闭。
- token 复用现有 `WechatContentSafety` 所用 stable_token 逻辑的最小共享提供者，不复制 Secret，也不改变既有内容安全错误码或测试。获取 token 放在 `startReminderRequest` 之前；token 获取失败意味着订阅消息 HTTP 尚未尝试，释放/等待未启动的 claim 租约即可。token 缓存仅是性能优化，不参与发送幂等。
- 传输层只接收 `ReminderAttempt` 安全元数据并产生分类回执；每一 attempt 最多调用一次订阅发送端点。数据库先提交 `sending/request_started_at/attempt_id`，再发 HTTP。进程在提交后但 HTTP 前退出也归未知，绝不能因为本地没有响应而重试同一订阅。发送后用同一三元组 `(job_id,attempt_id,claim_token)` 回写；晚到的同一尝试结果可收口未知，矛盾终态回执不覆盖。

### 回执分类与补偿

1. 明确 `errcode=0` 且响应结构有效：仅此记 `sent`，同事务把一份登记记 `consumed`；`sent` 表示平台接受发送请求，不宣称用户已阅读或真机已送达。
2. 明确、可核实的用户拒收或额度不足：任务 `invalid`，登记 `invalid`，页面提示续订。具体错误码集合须按测试 AppID 实呼和微信官方接口文档核实后冻结；不得把本地旧测试的 43101 样例直接当成完整生产分类。
3. 明确的配置/模板字段/page 错误：停发并报警，任务标失败但保留尚未消费的用户登记；现有 `settleReminderAttempt(rejected)` 会连同登记一起失效，实施时须新增独立 `configuration_error` 结果分支及数据库状态或明确的待人工处理状态，不能复用“用户拒收”。配置修好后是否能复用同一授权应由平台实测与产品确认。
4. token失效、限流和其他平台非零码：先依据可信响应判定请求是否已到达发送端点及是否明确未发送。仅有明确未发出的证据且仍在业务窗口内，才允许有界退避重试；无法证明的情况归 `delivery_unknown`，不得自动补发。HTTP 超时、断连、非 JSON、进程退出及响应缺少有效 `errcode` 一律未知。超期 `sending` 由现有隔离器转 `delivery_unknown`，登记保持隔离；运维按 attempt ID 排查，不在用户界面宣称“失败可重试”。

### 推演与验证门槛

- 正常：有授权且有未完成事项，09:00 摘要或开始前 60 分钟发送；平台确认成功后一个任务、一份登记、一条外呼。无事项、偏好关闭、计划改期/完成/删除、卡片终态或注销发生在 `startReminderRequest` 前，不产生外呼。
- 重复与并发：两个 worker 和进程重启只能有一个 claim/attempt；同 attempt 回执重放不重复核销；旧任务恢复时绝不复用 `sending` 或 `delivery_unknown` 发送。发送前租约过期可安全重领；外呼边界提交后不重领。
- 超时与矛盾回执：超时后即使平台可能成功也保持未知；晚到同 attempt 的明确成功可收口，另一 attempt 或终态后的相反回执不得覆盖。配置错误不能错记用户拒收；已消费登记不能被后续失败恢复。
- 迁移与历史：DDS-5 若新增任务错误状态或索引，编号从 033 起，隔离环境执行 up→down→up；历史 031/032 任务和登记状态按新约束兼容，不能把现存未知状态自动改为待发。无订单、库存、券、支付、履约、退款或发票表的写入；不改变这些流程。
- 替身 HTTP 服务记录每个 attempt 的请求次数和脱敏请求结构，覆盖成功、拒收、配置错误、限流、超时、无效 JSON、token 失败、重复 worker 与崩溃重启；同时核对 PostgreSQL 任务/登记前后事实、双账号隔离和日志脱敏。运行 typecheck、改动文件 lint、隔离迁移与接口测试、SUB-02 及 DDS-1～4 定向回归和 build。由测试角色独立 L1；SUB-05 提供真实测试 AppID/完整模板与回执样本，SUB-06 真机验字段/跳转/实际送达。真实实呼未做前只可称本地替身链路通过。

### 待确认差异与责任

当前 SUB-01 约定通知可进入小程序本人详情/摘要，但 SUB-04 仅形成页面落地设计，`page` 实际发布路径、query 参数及 `miniprogram_state` 尚无前端会签和产品确认。责任：SUB-04 前端提供页面路径与路由行为，SUB-01 产品确认落地口径；SUB-05 运维提供完整模板 ID、测试 AppID、审核权限及脱敏真实回执；SUB-06 测试验证真机。微信官方文档页面在本轮检索环境不可直接读取，故错误码分组仍是门禁；实施前必须对照 [官方订阅消息发送接口](https://developers.weixin.qq.com/miniprogram/dev/OpenApiDoc/mp-message-management/subscribe-message/sendMessage.html) 与测试 AppID 回执复核。

## 2026-12-10 DDS-5 本地开发交付与验证

状态：**待测试（仅 DDS-5；SUB-03 整卡仍开发中）**。保留原工作区未提交改动，未修改前端。新增 `src/reminder-wechat-transport.ts`、`src/reminder-send-worker.ts`、`test/sub-03-send.integration.spec.ts`；在既有 `WechatContentSafety` 暴露共享 stable_token 读取，扩展 `reminder-attempts.ts` 的 `configuration_error` 分类，修正 `reminders.ts` 的本日摘要 `sent/delivery_unknown` 和单计划任务状态读取。`package.json` 增加 `npm run reminder:send-once`，`.env.example` 增加默认 `REMINDER_SEND_ENABLED=false`、未填写的 `WECHAT_REMINDER_PAGE`/`WECHAT_REMINDER_STATE`。**无新增迁移或面向客户端 HTTP 路径，OpenAPI 请求/响应字段未改。**

入口命令：先在隔离环境迁移至 032，再提供 `DATABASE_URL`、同一 AppID 的 `WECHAT_APP_ID/WECHAT_APP_SECRET/WECHAT_REMINDER_TEMPLATE_ID`、经前端与产品会签的 `WECHAT_REMINDER_PAGE`、`WECHAT_REMINDER_STATE=trial`，最后显式配置 `REMINDER_SEND_ENABLED=true` 后运行 `npm run reminder:send-once`。每次只处理一条候选，输出安全的状态词；若未启用，退出 0 并输出 `Reminder sending disabled`。生产仍默认关闭，正式版 `formal`、页面与模板字段须通过 SUB-05/06 及发布门禁。默认入口不读取 `.env` 文件，不会因本地 `.env` 中的凭证自行启动。运维调度频率与人工恢复策略归 SUB-05，当前未配置计划任务。

传输请求只含同一尝试的服务端 openid、模板 ID、已确认的页面配置及 `thing5/date4/thing2` 通用文案、上海时间和计数；不含计划标题、岗位、进展或备注。URL 中 access token 不记日志。测试替身端点只允许 `NODE_ENV=test` 的 loopback HTTP；生产固定微信 HTTPS。令牌获取在持久化 `sending` 之前；失败时未开始订阅消息 HTTP，claim 过期后可安全恢复。持久化 `attempt_id/request_started_at` 后每次 attempt 只发一次；响应 `errcode=0` 才记 `sent/consumed`。当前保守分类：`43101` 作为明确拒收示例；`40003/40037/41030/47003` 归配置/参数错误，任务停在 `retry_wait`，登记保留；其他非零码、非 2xx、坏 JSON、超时或异常均 `delivery_unknown`，不自动重发。具体微信错误码与模板字段须由 SUB-05 真实测试 AppID 回执和官方文档复核，**未核验前不得开启真实发送**。配置错误当前在既有前端枚举中尚无准确文案；`GET /me/reminders` 会因登记仍可用而显示 `scheduled`，需 SUB-01 产品和 SUB-04 前端确认是否增加 `delivery_paused` 一类状态，生产开关保持关闭。不可把它误报为用户拒收。

实际本机验证：隔离双 PostgreSQL，`node scripts/run-isolated-from-envtest.cjs sub-03-send.integration.spec.ts sub-03-attempts.integration.spec.ts sub-03-claims.integration.spec.ts sub-03-plan-candidates.integration.spec.ts sub-03-daily-candidates.integration.spec.ts sub-02.integration.spec.ts sub-02-acceptance.integration.spec.ts` **7/7 套件、27/27 项通过**，其中 DDS-5 替身 HTTP 专项 4/4。核对两 worker 同时运行仅一条外呼、跨账号 openid、请求通用字段无敏感标题、成功核销、明确拒收失效、配置错误保留登记并停止、坏 JSON/超时未知不重发、token 获取失败未持久化发送且租约到期后可重试、本日 `sent/unknown` 读取及 SUB-02/前序 DDS 关联回归。第一次替身测试因前一用例坏 JSON 未重置导致预期偏差；修正夹具后整套复测通过。`npm run typecheck`、改动文件 ESLint、`npm run build` 退出 0；`test/wechat-content-safety.spec.ts` **11/11 通过**；默认关闭的 `npm run reminder:send-once` 退出 0。无新增迁移，本轮隔离测试入口实际升级到 032；生产迁移、真实微信 HTTP/额度、前端 UI、真机及独立 L1 **未验证**。

后续：测试主责对 DDS-5 执行独立 L1；SUB-04 前端与 SUB-01 产品会签 page/状态文案；SUB-05 运维给完整模板 ID、测试 AppID、字段限制和脱敏官方实呼；SUB-06 验真机跳转及送达。SUB-M2 未通过、原 32 卡仍 28/32、本地关口 4/5、M4 发布关口未通过。DDS-5 独立 L1 和契约差异收口前不领取下一 DDS，也不宣称 SUB-03 整卡完成。

交付前补核：当同一业务日或同一计划开始时刻已有 `sent/delivery_unknown` 任务时，`GET /me/reminders` 优先显示任务事实，不让用户新登记的 `available/reserved` 掩盖已发生结果。该小幅调整后重新执行隔离 `sub-03-send.integration.spec.ts` 与 `sub-02.integration.spec.ts` **2/2 套件、9/9 项通过**，再运行 typecheck、`src/reminders.ts` ESLint 与 build 均退出 0；未把它算作独立 L1。

## 2026-12-10 DDS-5 测试未签收后的后端修复

依据 `docx/SUB-M2-qa.md` 独立 L1 暂不签收的三项具体缺口，继续同一 DDS，未领取下一项。测试主责已执行旧版隔离 7/7 套件、27/27 项，但缺限流回执、重启同 attempt 不重发、日志脱敏的独立证据。本轮新增可独立复跑的用例，并按 `docx/SUB-01-claim.md` 最新产品确认将每日摘要 page 固定为 `pages/followups/index`、计划提醒 page 组装为 `pages/followups/index?plan_id=<UUID>`。`plan_id` 来自数据库任务，绝不接收客户端用户 ID；配置入口只接受产品确认的基础路径。前端落地仍属 SUB-04，真机参数透传仍属 SUB-06。

修复涉及 `src/reminder-attempts.ts` 的 planId 传递、`src/reminder-wechat-transport.ts` 的页面组装/基础路径校验、`src/reminder-send-worker.ts` 的固定脱敏失败输出，以及 `test/sub-03-send.integration.spec.ts`。新增独立场景：模拟非零限流码 45009 时进入 `delivery_unknown` 且后续 tick 不重发（此码为测试输入，真实分类仍待 SUB-05 核实）；worker 在已持久化 `sending/attempt_id` 后中断，用全新 Database/transport 实例复查同一任务，只进入未知隔离、不再外呼，attempt ID 和次数保持；微信替身 `errmsg` 含 token/openid/敏感字串时，捕获运行期间 stdout/stderr 确认未输出；计划通知只传 UUID query 和通用文案，不泄露标题；不符产品路径的配置启动前拒绝。这里的“重启”是新 worker 依赖实例读取同一持久数据库的隔离模拟，**不是进程级故障注入或真机实测**。

本机 Windows / 隔离双 PostgreSQL + loopback HTTP：`node scripts/run-isolated-from-envtest.cjs sub-03-send.integration.spec.ts sub-03-attempts.integration.spec.ts sub-03-claims.integration.spec.ts sub-03-plan-candidates.integration.spec.ts sub-03-daily-candidates.integration.spec.ts sub-02.integration.spec.ts sub-02-acceptance.integration.spec.ts` **7/7 套件、31/31 项通过**，其中 DDS-5 专项 8/8；`npm run typecheck`、指定文件 ESLint、`npm run build`、默认关闭 `npm run reminder:send-once` 均退出 0，差异检查退出 0。真实微信 HTTP/额度、官方错误码、模板字段、前端页面联调、进程级故障注入、真机及本轮独立 L1 **未验证**。DDS-5 继续**待测试**，SUB-03 整卡开发中；交测试主责按上述范围复测。SUB-05 运维提供测试 AppID/模板实呼，SUB-04 前端完成落地与续订，SUB-06 测试验真机。原 32 卡 28/32，本地关口 4/5，SUB-M2 与 M4 未通过。

## 2026-12-10 DDS-5 独立本地 L1 签收后的联调门禁

`docx/SUB-M2-qa.md` 已记录测试主责独立复跑隔离 PostgreSQL + loopback HTTP：**7/7 套件、31/31 项通过，DDS-5 专项 8/8，本地 L1 通过**。这只签收本地替身范围；SUB-03 整卡状态改为**受阻（真实微信与页面联调待外部依赖）**，不是已完成。此轮仅核查依赖和更新交接记录，未修改代码、迁移、接口文档，也未执行新测试。

当前进程未设置提醒模板、页面、状态和发送开关；本机 `.env`/`.env.test` 也没有这四项键，虽有微信 AppID/Secret 键，但不能据此证明模板权限、可用额度或实呼。`REMINDER_SEND_ENABLED` 继续默认 false。解阻条件：SUB-05 运维提供与测试 AppID 匹配的完整模板 ID、字段限制、受控测试环境与脱敏实呼回执，并配置体验版状态；SUB-04 前端完成单计划行内续订、通知 `plan_id` 落地和隔离前后端页面联调，测试复验；SUB-01 产品确认配置错误 `retry_wait` 的用户状态文案及契约，避免现有 `scheduled` 文案误导；SUB-06 测试在真机核验订阅额度、真实送达及跳转。后端在这些证据到位后复核错误码分类并执行受控真实发送，才可交整卡验收。用户操作、超时或当前 `delivery_unknown` 均不能代替微信可信结果；未知任务不得自动补发。

后续 UI 联调待办仍归 SUB-04/SUB-06。SUB-M2 未验收，原 32 卡已验收 28/32、已验收本地关口 4/5，M4 发布关口未通过。下一可推进的同卡工作为 SUB-03 真实微信受控联调（后端主责执行，须 SUB-05 环境和 SUB-04 页面前置）；不自动领取 SUB-03 之外的新卡。

## 2026-12-10 模板 ID 到达后的配置准备

用户提供订阅模板 ID `jJQawzIY1rr2iXOvPRSRXmzRN7RXOf2TbL19uyOvNzw`。已按现有服务端格式规则核对为合法 ID 字符串，并仅追加到本机隔离配置 `.env.test`：`WECHAT_REMINDER_TEMPLATE_ID` 为该值，`WECHAT_REMINDER_PAGE=pages/followups/index`（SUB-01 已确认）、`WECHAT_REMINDER_STATE=trial`、`REMINDER_SEND_ENABLED=false`。未覆盖原有配置；`.env`、生产环境和前端工程未修改。`.env.test` 为本机忽略文件，单轮发送入口本身不自动读取它；运维仍须在受控测试运行进程中显式注入配置，不能把这一步记为部署完成。

此轮只完成配置准备及文档更新，**未调用微信接口、未运行新的功能/接口测试**。模板 ID 是否属于当前测试 AppID、模板字段 `thing5/date4/thing2` 是否匹配及权限/额度仍未验证，由 SUB-05 运维提供脱敏核对证据；SUB-04 前端单计划续订和页面联调、SUB-01 配置错误状态文案、SUB-06 真机验收仍待各主责。SUB-03 整卡继续受阻，真实发送默认关闭；DDS-5 本地 L1 已通过但不等于真实微信验收。SUB-M2 未验收，原 32 卡 28/32、已验收本地关口 4/5，M4 发布关口未通过。

## 2026-12-10 受控真实发送前置核查

用户授权后端在隔离环境执行一次真实发送。本轮按规则先读 AGENTS、任务卡/台账与需求，检查未提交改动；未覆盖其他工作。只读连接 `.env.test` 指向的本机 `gap_test`：迁移 030～032 均已登记；`users` 0 行、带 `wechat_openid` 用户 0、`reminder_subscriptions` 0 行、`reminder_delivery_jobs` 0 行；可发送目标 0，发送开关仍为 false。SUB-05 已有只读模板归属与字段通过证据，但当前没有真实用户主动授权的订阅和候选任务，因此本轮**未运行启用发送的** `npm run reminder:send-once`、未调用微信发送端点；不能把空队列或本地模拟当真实联调。无代码、迁移、接口契约变更，未新增测试。

解阻：SUB-05/前端在同一隔离 AppID 与本机后端接通受控测试账号，用户主动订阅并登记；后端只读核对 `wechat_openid`、目标订阅、候选任务和无其他待发用户后，短时显式开启发送，运行一次入口并立即关闭；核对脱敏微信回执与任务/订阅前后事实。SUB-04 页面联调与 SUB-06 真机送达/跳转独立验收仍按各自主责进行。SUB-03 整卡仍受阻；SUB-M2/M3 未验收，原 32 卡维持 28/32、本地关口 4/5，M4 发布关口未通过。

## 2026-12-10 测试库连接与后端启动

按用户指令，重读 AGENTS、需求/任务卡/台账与触达入口，检查现有未提交修改后，仅以本机 `.env.test` 的进程环境启动后端，未改代码、迁移、配置文件或前端。`npm run build` 退出 0；主库 `gap_test`、事件库 `gap_events_test` 分别只读连接成功。服务进程 PID 28456，在 `127.0.0.1:3001` 监听；绕过本机代理请求 `GET /v1/health` 返回 HTTP 200 `{"status":"ok"}`。日志位于系统临时目录 `gap-sub03-backend-stdout.log` / `gap-sub03-backend-stderr.log`，未在交付记录中抄录密钥。启动进程显式保持 `REMINDER_SEND_ENABLED=false`、`DELETE_PRODUCTION_ENABLED=false`、`CLEANUP_PRODUCTION_ENABLED=false`。本轮未执行提醒真实发送，测试用户/订阅/任务仍需后续核对；SUB-03 整卡仍受阻，SUB-M2/M3 未验收，原 32 卡 28/32、本地关口 4/5。UI 联调由 SUB-04 前端及 SUB-06 测试继续；下一同卡步骤为测试用户主动授权、候选核对后受控实呼。

## 2026-12-10 后端端口切换至 3000

用户明确授权停止占用 3000 的进程。先确认该进程 PID 32264 为另一个 Node 服务 `apps/api/main.ts`（其 `/v1/health` 返回 404），停止后确认端口释放。将本机忽略文件 `.env.test` 的 `PORT` 从 3001 改为 3000，沿用原测试库与关闭的发送/生产删除/清理开关，启动本项目后端 PID 22924。绕过本机代理请求 `http://127.0.0.1:3000/v1/health` 返回 `{"status":"ok"}`；确认 3000 由 PID 22924 监听后停止旧后端 PID 28456，3001 不再监听。本轮未改代码、迁移、接口契约或前端；未执行真实微信发送。SUB-03 状态及验收计数不变。

## 2026-12-10 指定昵称真实发送前核对

用户要求向昵称“今天不学习”执行一次后端发送。只读查询当前运行服务所连本机 `gap_test`：该昵称匹配用户 0、关联提醒登记 0、关联发送任务 0；全库 `pending/claimed/retry_wait` 任务亦为 0。昵称本身不是发送授权依据，服务端发送需本人 `wechat_openid` 与用户主动接受的有效订阅。故本轮未开启发送开关、未执行 `reminder:send-once`、未调用微信发送接口，也未伪造登记或任务。SUB-03 继续受阻；需该账号在同一测试 AppID 的小程序通过当前测试后端登录，主动订阅并产生可发送候选，再核对目标唯一性后执行受控单轮发送。SUB-M2/M3 未验收，原 32 卡仍 28/32、本地关口 4/5。

## 2026-12-11 SUB-03 后端续领核验

用户明确指定续领 SUB-03。按 AGENTS 重读需求、任务卡、台账、SUB-01 最新产品确认及 SUB-M2 独立 L1 记录，检查 Git 未提交修改。原 32 卡最新已验收 31/32（M4-02 仍未验收）；用户指定 SUB-03 与 AGENTS 默认“按卡表第一张未完成卡”顺序不同，本轮按用户明确指定继续本卡，不据此越过 M4 发布关口。SUB-03 DDS-1～5 本地 L1 已通过；整卡继续受阻，SUB-M2/M3 未验收。

本轮拟处理的最小 DDS 是“GET /v1/me/reminders 对有效 configuration_error 任务返回可选 daily_issue/plan_issue”，依据 SUB-01 2026-12-11 产品确认；接口无新增写入或迁移，仍以本人会话隔离，按当前业务日/计划时刻匹配有效任务，不把配置错误误报成待续订，任务失效后不再展示。验证需覆盖两账号、当前/旧任务、可用登记保留、配置修复后消失、重复/未知回执及 SUB-02/03 定向回归。前后端耦合字段尚无 SUB-04 会签证据，故本轮只登记设计与门禁，未编码或自签验收。

另外发现工作区已有未提交的 `033_daily_reminder_plan_binding` 迁移及 `reminder-daily-allocation.ts`，`reminders.ts`、`reminder-attempts.ts`、相关测试文件于本日有改动，台账尚无该切片的交付或独立 L1 记录。先保护这些现存成果，待责任与版本证据明确后在其基础上继续，不覆盖、不将其视为已验收。真实微信实呼仍需同一测试 AppID 下的用户主动授权及 SUB-04/05 可达联调环境；SUB-06 负责真机独立 QA。无本轮代码、迁移或接口实现变更，未运行新测试。下一步仍为 SUB-03 同卡的该最小 DDS，先取得前端会签与现有 033 切片状态证据。

## 2026-12-11 SUB-03 调度与发送再次指定领取：契约冲突

用户明确指定领取 SUB-03 调度与发送，沿用后端唯一主责，不新建卡或越过现有验收。重读 AGENTS、产品规则、任务卡与台账并核对工作区后发现：未提交的迁移 `033_daily_reminder_plan_binding` 把摘要唯一键改为 `(user_id,plan_id,business_day)`，`reminder-daily-candidates.ts` 按每个计划生成摘要候选；相关测试亦按每计划候选断言。而 SUB-01 已确认“一个账号每天最多一条摘要”，提醒方案亦写“单账号每日摘要最多一条”。这属于实质业务契约冲突；不能把 033 的新行为作为已获产品确认或已验收的 SUB-03 调度实现，也不能直接覆盖现有未提交成果。产品/该改动责任人需明确每日摘要到底按账号合并还是按计划逐条发送，并同步契约、前端文案和测试；在确认前不部署或实发该 033 路径。

本轮无代码、迁移或接口改动，未运行功能测试；仅记录冲突。SUB-03 本地 DDS-1～5 既有独立 L1 证据保留，但不覆盖本日 033 改动；整卡仍受阻，SUB-M2/M3 未验收。另一个最小 DDS `daily_issue/plan_issue` 已获 SUB-01 产品口径，但前端 SUB-04 会签仍无证据，暂不改接口。原 32 卡按台账为 31/32，本地关口 4/5，发布关口未通过。后续同卡步骤：确认摘要唯一键口径、保护并审查 033 现有改动，再定向验证调度与发送；真实微信实呼仍需受控账号主动授权及可达测试环境，真机由 SUB-06 测试验收。

## 2026-12-11 SUB-03 DDS-6：配置错误读取提示

用户明确指定按 SUB-01 最新产品契约实现 `GET /v1/me/reminders` 可选 `daily_issue`/`plan_issue`，覆盖本轮接口字段实施授权。最小 DDS 只改服务端读取模型与隔离测试，不改前端、写入状态机或数据库结构。设计：两字段仅取本人当前有效的 `retry_wait` 配置错误任务，值固定 `configuration_error`；摘要必须处于上海业务日 09:00～10:00、本人计划未完成未删除、偏好开启；单计划必须是请求中的本人计划、开始时刻未改且仍处于开始前一小时窗口、偏好开启。任务恢复为 `pending`、计划完成/改期或窗口过期后省略字段。已有 `daily_status/plan_status` 枚举和登记状态保持不变；前端据产品口径优先显示 issue，不把配置错误误作待续订。事务边界沿用读取接口的单事务快照，无新外呼、回执重放或补偿写入。现存 033 每计划摘要与 SUB-01 每账号合并摘要的冲突仍另行待产品确认，本 DDS 不改发送调度。

实现：`src/reminders.ts` 在当前 GET 返回中增加上述条件查询；新增 `test/sub-03-issues.integration.spec.ts`，使用两个受控身份验证账号隔离、有效/过期窗口、任务恢复、计划完成/改期、登记保留及单计划限定。无迁移、无新增写接口。首轮隔离运行 2/3 套件通过，新增测试因夹具 `test_identity` 违反数据库 CHECK 失败；修正为允许的 `test_a/test_b` 后，`node scripts/run-isolated-from-envtest.cjs sub-03-issues.integration.spec.ts sub-03-send.integration.spec.ts sub-02.integration.spec.ts` **3/3 套件、18/18 项通过**。`npm run typecheck`、指定文件 ESLint、`npm run build` 均退出 0。环境为本机 Windows、Node、临时隔离 PostgreSQL，基线 `5da4b97` 加既有未提交改动；隔离入口升级现有迁移至 033，本 DDS 未新增迁移，未对生产库运行迁移。真实微信 HTTP、SUB-04 页面显示、真机、独立 L1 均未验证。

状态：DDS-6 **待测试**，SUB-03 整卡仍受阻，SUB-M2/M3 未验收。前端 SUB-04 需按产品契约接收字段并会签/联调，测试主责需独立执行本 DDS 适用 L1；SUB-05/06 分别负责可达环境与真机证据。原 32 卡按最新台账已验收 31/32，本地关口 4/5，M4 发布关口未通过。下一同卡 DDS 需等 DDS-6 独立 L1 和 033 摘要口径冲突收口；不自动领取下一项。

## 2026-12-11 每计划每日一条规则确认

项目负责人明确选择：每日提醒改为**每个计划每天最多一条**，不再以账号和业务日合并成一条。该指令覆盖 SUB-01 旧版“每账号每天最多一条合并摘要”的口径；原产品文档与提醒方案仍含旧句，需 SUB-01 产品主责同步更新，SUB-04 前端会签订阅额度及提示，SUB-06 测试据新口径重列多计划、多份授权、重复调度及通知落地用例。每条计划提醒须有该计划可用的一次性授权；多个计划可产生多条发送且分别核销，不因一条失败影响另一条。未授权的计划不发送，结果未知不自动重发。既有到期跟进是否单独形成提醒，当前新口径未明，本次不自行增设发送行为。

本轮只记录业务决定并核对现有 033 改动：迁移按 `(user_id,plan_id,business_day)` 唯一，候选按计划生成；它与新决定方向一致，但现存代码和测试尚无独立 L1，不能仅凭静态一致性判已完成。DDS-6 的独立 L1 尚未收到，按最小 DDS 门禁不领取下一项、不改 033 或前端，不部署生产或开启真实发送。SUB-03 整卡仍受阻、SUB-M2/M3 未验收；原 32 卡按台账 31/32，本地关口 4/5，M4 发布关口未通过。下一步先由测试独立签收 DDS-6，然后在 SUB-01/04 契约同步及测试范围确认后，验证 033 的每计划调度与发送。

## 2026-12-11 DDS-6 独立 L1 失败后的后端修复

测试主责在 `SUB-M2-qa.md` 登记 08:00 开始、09:05 仍未完成的今日计划存在配置错误任务但 GET 缺 `daily_issue`。后端按同一夹具独立复现：`node scripts/run-isolated-from-envtest.cjs sub-03-issues.integration.spec.ts` 结果专项 2/3 通过、1/3 失败，实际 `daily_issue` 为 undefined。原因是只读查询额外要求 `plan.time>=09:00`，与“当天未完成计划”口径不符。仅在 `src/reminders.ts` 的 `dailyIssue` 查询去掉这项限制，仍要求本人、当日任务、09:00～10:00 提示窗口、计划未完成未删除、配置错误回执及偏好开启；未改变写入、迁移或发送开关。

修复后隔离 PostgreSQL 运行 `node scripts/run-isolated-from-envtest.cjs sub-03-issues.integration.spec.ts sub-03-send.integration.spec.ts sub-02.integration.spec.ts`：**3/3 套件、19/19 项通过**，其中 DDS-6 专项 **3/3**；`npm run typecheck`、指定文件 ESLint、`npm run build` 均退出 0。版本基线仍 `5da4b97` 加现有未提交改动；无真实微信发送、前端 UI 或真机验证。DDS-6 退回修复后再次**待测试独立 L1**，本地自测不代签。

定向走查另发现 `src/reminder-daily-candidates.ts` 和 `src/reminder-claims.ts` 的 09:00 开始时间过滤仍会使 08:00 未完成计划不能由正常调度生成/领取每日任务；这是每计划调度链路的单独缺口，现存 033 切片尚无独立 L1。本 DDS 只修复“已有有效配置错误任务的读取提示”，不宣称 08:00 计划的真实发送链路已通过；后续在 SUB-03 调度 DDS 处理并测试。SUB-03 整卡继续受阻、SUB-M2/M3 未验收，原 32 卡已验收 31/32，本地关口 4/5，M4 发布关口未通过。

## 2026-12-11 每日通知改为 08:00 的复核

用户指定每日通知时间为北京时间 08:00，补偿窗口 [08:00,09:00)。现有候选生成、领取、发送前复核、配置错误读取及模板 date4 已按 08:00 实现；本轮未覆盖或改写其他未提交的 033 业务改动。定向隔离 PostgreSQL 运行每日候选、领取、持久尝试、替身发送、读取问题及 SUB-02 共 **6/6 套件、36/36 项通过**；`npm run typecheck` 退出 0。真实微信发送与真机未验证，发送开关仍关闭。

## 2026-12-11 SUB-03 DDS-7：每日计划提醒改为 08:00

用户明确要求将每日通知时间由北京时间 09:00 改为 08:00，作为最新业务口径；与 SUB-01、提醒方案和任务卡仍写 09:00 的文字冲突，按用户指令执行并留产品主责同步文档/前端文案。DDS-6 已获测试主责独立本地 L1，故本轮领取单一最小 DDS：每日计划提醒调度和消息时间统一改为上海时间 **[08:00,09:00)**，每计划每天最多一条的已确认规则保持不变。开始时间早于或等于 08:00 但当日仍未完成的计划仍可纳入；计划完成、删除、偏好关闭、账号注销、无授权及窗口外均不得新发。计划开始前 60 分钟的独立提醒不变。通知正文 `date4` 改为当日 08:00；当日每日授权绑定在 09:00 截止。任务唯一键、事务边界、回执分类、未知不重发和配置错误保留登记保持原规则；没有新迁移、HTTP 字段或外部账号写入。

实现修改 `reminder-daily-allocation.ts`、`reminder-daily-candidates.ts`、`reminder-claims.ts`、`reminder-attempts.ts`、`reminder-wechat-transport.ts`、`reminders.ts`，消除早间未完成计划被开始时间过滤的问题，并使候选、领取、发送前复核、配置错误提示和绑定截止一致。相关 SUB-02/03 测试时间边界更新，`sub-03-send.integration.spec.ts` 增加 07:30 已开始但 08:05 未完成计划真实调度到替身 HTTP、一次核销、09:00 不再发送的用例。未修改前端或旧迁移 033。

本机 Windows、Node、隔离双 PostgreSQL 环境，版本基线 `5da4b97` 加现有未提交改动：`node scripts/run-isolated-from-envtest.cjs sub-03-daily-candidates.integration.spec.ts sub-03-claims.integration.spec.ts sub-03-attempts.integration.spec.ts sub-03-send.integration.spec.ts sub-03-issues.integration.spec.ts sub-03-plan-candidates.integration.spec.ts sub-02.integration.spec.ts sub-02-acceptance.integration.spec.ts` **8/8 套件、41/41 项通过**；`npm run typecheck`、改动文件 ESLint、`npm run build` 均退出 0。无新增迁移，隔离入口按现有迁移升级；未做生产迁移或真实微信 HTTP。重启本人此前运行在 `127.0.0.1:3000` 的测试后端，由 PID 22924 切至 PID 43636，`GET /v1/health` 返回 `{"status":"ok"}`；发送、生产删除和清理开关仍为 false。该健康检查不代替前端或真机验收。

状态：DDS-7 **待测试独立 L1**，SUB-03 整卡仍受阻；前端 SUB-04 需按新 08:00 口径会签/显示，SUB-01 产品需同步文档，SUB-06 测试需独立验证业务边界和真机时间。SUB-M2/M3 未验收；原 32 卡按台账已验收 31/32，本地关口 4/5，M4 发布关口未通过。下一个后端 DDS 须待本 DDS 独立 L1，再按 SUB-03 剩余真实微信联调与 033 验收证据处理。

## 2026-12-11 服务器提醒读取 500 排查

用户提供真机截图：`GET /v1/me/reminders` 所在页面显示 `Internal server error`、提醒状态暂不可用；计划页提示“提醒暂未开放”。从本机只读请求远端 `https://jobpending.yihetiancheng.top/v1/health` 返回 200，未认证的 `/v1/me/reminders` 返回 401，说明远端该路由存在，尚不能证明带会话查询或数据库迁移通过。前端 `ReminderDialog.vue` 在 GET 失败时显示状态不可用，`reminder-api.js` 在拿不到 `template_id` 时本地抛 FEATURE_DISABLED，故第二张图可能是首个 500 的连带结果，不能据此判定模板环境变量缺失。当前本机 SSH 以默认账号连接远端返回 `Permission denied (publickey,password)`，未取得服务器日志、实际 DATABASE_URL 或 schema_migrations 证据，不能把迁移缺失写为已证实原因。已向用户请求可用 SSH 方式或脱敏服务器诊断。未修改服务器、数据库、前端、发送开关；真实微信发送未验证。SUB-03 整卡及 SUB-M2/M3 仍未验收。

## 2026-12-11 服务器 500 根因已确认

用户提供 10:14～10:16 `gap-backend` 日志：`ReminderService.preferences` 查询报 `relation "reminder_preferences" does not exist`，多次复现。该表由主库迁移 `030_reminder_subscriptions.up.sql` 创建，因此当前运行服务连接的 PostgreSQL schema 缺少 030 结果。根因是运行时目标库/schema 与提醒迁移未对齐；仅凭日志不能进一步判定“从未运行迁移”还是“迁移运行到另一库/其他 schema”。远端健康 200 和匿名提醒接口 401 只证明服务与路由可达，不证明已登录数据库查询通过。前端“提醒暂未开放”可能因 GET 500 后无 template_id 而本地触发，不能独立判断模板未配置。

修复前需由运维在服务器以 `gap-backend` 运行进程实际 DATABASE_URL 做只读核对 `current_database()`、`current_schema()`、`to_regclass('reminder_preferences')`、`schema_migrations` 中 030～033；确认备份与目标库后，使用同一服务环境运行 `npm run db:up`（脚本单事务、advisory lock，按序升级到 033）。升级后用已登录测试账号复测 `GET /v1/me/reminders` 返回 200，核对 template_id 是否配置，再进行主动授权与受控实呼。未取得 SSH 权限，本轮未修改服务器、数据库、环境变量或发送开关，未把该故障记为已修复。SUB-03 整卡与 SUB-M2/M3 仍未验收。

## 2026-12-11 10:23 后服务器日志复核

用户追加的 10:23:42～10:24:06 日志显示新 Node 进程 PID 1070415 成功启动并注册 `/v1/me/reminders`，但已登录 GET 仍连续报 `relation "reminder_preferences" does not exist`。该附件无 `npm run db:up` 或 030～033 迁移命令输出，因此不能推定此前建议的按服务实际环境执行迁移已运行或成功。当前故障未解除；下一证据应是迁移命令完整退出码/脱敏输出，或用服务实际 DATABASE_URL 查询 `current_database/current_schema/to_regclass('reminder_preferences')`。未修改服务器、数据库或发送开关。

## 2026-12-11 服务器迁移 029 历史重复数据阻断

用户按运行服务环境执行主库迁移，输出到 `028_card_user_discard up ok` 后报 `Active duplicate habit titles require owner review before migration`。`029_habit_unique_title.up.sql` 在建立 `(user_id,btrim(title)) WHERE deleted_at IS NULL` 唯一索引前，显式检查同一用户去首尾空格后的有效习惯标题重复并以 SQLSTATE 23514 停止；此规则用于保护习惯及打卡历史，不能跳过 029 或自动合并/删除。`scripts/migrate.cjs` 把全部本轮 up 包在一个事务，029 抛错会回滚本轮尚未提交的迁移，因此 `030_reminder_subscriptions` 未执行，解释服务器仍缺 `reminder_preferences`。日志显示的 `001～028 up ok` 是尝试过程输出，不能独立证明事务最终已提交。

当前缺少远端数据库访问，未取得重复组数量、所有者审核结论或备份证据；不执行生产数据修改。解阻：运维用服务实际 DATABASE_URL 只读统计重复组/受影响行，数据所有者逐组决定保留或改名并留操作记录，保护原习惯 ID 和打卡历史；在备份与审核后由授权运维做最小重命名，重跑完整 `npm run db:up`，核对 029～033 登记及提醒表存在，再用已登录账号复测 GET 200。SUB-03 整卡和 SUB-M2/M3 仍未验收。

## 2026-12-11 迁移 029 重复组只读计数

用户用运行服务数据库环境只读查询：`duplicate_groups=2`、`affected_habits=4`。该结果证实 029 保护性检查的历史数据前置阻断，不代表数据已修复或迁移已提交。下一步只读列出每组习惯 ID、标题、创建时间与打卡数，交数据所有者逐组决定保留/更名；所有习惯及打卡历史必须保留，未获逐组决定前不写库、不跳过迁移。提醒 030 仍未具备运行证据，SUB-03 真机 500 未关闭。

## 2026-12-11 029 历史重复标题逐组审核决定

项目负责人确认按提出的映射处理：组 1 保留习惯 `540ba90e-e7a4-4c9c-8ef2-67f02d5bca6c` 原名“女”，将 `e25dc61d-7e9f-41fc-a1e9-8bf022f7f74a` 改为“女（2）”；组 2 保留 `e6c2a66f-9383-44eb-bbe6-7b0b135a54e8` 原名“好看不”，将 `957981b9-28fd-45cd-9959-ead1df0ca110` 改为“好看不（2）”。该决定只批准标题更名，须保留 4 个习惯 ID 与全部打卡历史。准备以运行服务实际 DATABASE_URL 执行带原值、归属、打卡数、新名冲突和重复组总量校验的事务命令，并在成功后重跑 029～033；本机无 SSH 权限，命令由有权限的服务器操作者执行，尚无生产写入/迁移成功证据。SUB-03 真机 500 仍未确认修复。

## 2026-12-11 029 处理命令分组校验修正

用户执行已批准更名脚本时，输出 `Duplicate groups changed; no update made`。本轮核对发现脚本用 `rows[0]/rows[1]` 比较分组归属，但 SQL `SELECT ... FOR UPDATE` 未规定返回顺序；该判断可能误报，属后端提供的操作命令缺陷。异常发生于 UPDATE 之前，事务 catch 执行 ROLLBACK；按脚本流程未改标题、版本或打卡历史，迁移未启动。修正版以 ID 建 Map，再按两组固定 ID 比较 user_id，并保留原值、打卡数、新名冲突与剩余重复组校验。服务器端实际事实仍需以修正版输出为准，不能把错误脚本的误报当成数据已变化。

## 2026-12-11 服务器 029～033 迁移成功输出

用户提供服务器执行结果：按已批准映射更名两条重复习惯，命令输出 `Two titles renamed; habit IDs and check records retained`；随后迁移 001～033 均输出 `up ok`，并有迁移进程成功退出后的 `Migration completed`。这证明该次操作连接的服务环境数据库完成 029～033 提交；用户未提供独立数据库核验或已登录 `GET /v1/me/reminders` 复测结果，故真机 500 是否关闭仍标未验证。未变更发送开关，真实微信发送与独立 L1 不因此视为通过。
