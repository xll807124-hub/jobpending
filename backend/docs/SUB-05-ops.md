# SUB-05 隔离测试环境与微信模板核验

2026-12-10。主责：运维。状态：**开发中（只读模板归属与字段核验通过，受控发送待验证）**。

本机 `backend/.env.test` 已配置给定模板 ID、`pages/followups/index`、`trial` 和 `REMINDER_SEND_ENABLED=false`；`backend/.env` 未设置提醒模板与发送开关。检查时 `.env.test` 的 AppID 长度为 16，且不符合 `wx` 加 16 位十六进制字符的小程序 AppID 格式；它与 `.env` 中的 AppID 不同。对 `.env.test` 所载凭证调用微信只读 token 接口，返回 `40013`，未获得 token。因此无法通过微信模板列表接口确认 `jJQawzIY1rr2iXOvPRSRXmzRN7RXOf2TbL19uyOvNzw` 是否属于该测试 AppID、字段是否为 `thing5/date4/thing2`，也无法确认发送权限与额度。未调用发送接口，未开启发送开关。

新增 `scripts/sub05-verify-template.cjs`：只从进程环境读取 AppID、Secret 与模板 ID；要求发送开关显式为 `false`、页面及体验版状态正确，再取 token 并只读查询账号模板列表，核对归属与字段。输出仅为核验结论或错误码，不输出凭证、token、openid 或模板正文。`node --check` 通过；以当前隔离配置运行时因无效 AppID 安全拒绝，退出 1。此入口不自动读取 `.env`/`.env.test`，运维应从受控密钥源向进程注入；不可把 Secret 写入 Git 跟踪文件或命令行参数。

解阻：提供真正的**测试小程序** AppID、配套 Secret（经受控密钥源注入，不在聊天或台账明文传递）、已添加该模板的管理员/权限证据，以及用于 SUB-06 的受控测试账号。更新隔离环境后运行只读核验并保存脱敏结果；确认字段、账号归属与可调用权限，再由 SUB-03 后端安排受控真实发送。正式环境开关仍保持关闭，测试开关也只有在模板与页面联调、测试账号准备完成后才由运维短时开启并在演练后关闭。真机额度、送达与跳转由 SUB-06 验证。

## 2026-12-10 凭证更新后复核

用户更新本机 `.env.test` 后，其 AppID 已符合小程序格式。测试进程从该未跟踪文件向进程环境注入 AppID、Secret、模板 ID、页面、体验版状态和关闭开关，执行 `node scripts/sub05-verify-template.cjs`，退出码 0，输出 `SUB-05 template ownership and fields verified; sending remains disabled`。微信 token 与模板列表只读接口均返回成功；指定模板属于当前测试 AppID，模板内容包含 `thing5/date4/thing2`。凭证、token 和模板正文未输出或写入本记录；未修改 `.env` 或正式环境。

当前状态：**只读模板归属与字段核验通过，受控发送待办**。模板列表读取权限已验证；订阅发送权限、额度、实际送达和落地参数只能通过受控测试账号完成真实授权与发送后确认。`REMINDER_SEND_ENABLED=false` 保持不变，未调用发送接口。SUB-03 后端与 SUB-04 前端完成页面联调并准备受控账号后，由运维在隔离环境短时启用并记录关闭演练，SUB-06 测试验真机。

## 2026-12-10 正式数据库作为联调目标的核对

用户授权直接使用正式数据库。只读比较发现 `.env.test` 与 `.env` 的 `DATABASE_URL`、`EVENT_DATABASE_URL` 目标不同，而当前两份文件的 `WECHAT_APP_ID` 相同。尝试使用 `.env` 的 `DATABASE_URL` 建立只读连接以核对 030～032 迁移，目标主机为本机 loopback，连接返回 `ECONNREFUSED`；未连接数据库、未执行迁移、未读写业务数据。故目前无法确认此 URL 是可用正式库入口，不能把 `.env.test` 改指向它，更不能在正式库运行会创建用户或删表回滚的隔离测试。`REMINDER_SEND_ENABLED=false` 保持不变。

继续条件：运维提供可访问的正式数据库连接入口或启动已授权的本机安全隧道；先在只读事务确认数据库身份、迁移 030～032、测试账号和现有任务，再制定最小写入的受控实呼。密钥仅经受控环境注入，不记录连接串。需要确认当前相同 AppID 是否确为预期的联调小程序。

## 2026-12-10 改用本机数据库

用户明确改为直接使用本机数据库。检查本机 Docker：`gap_cs_main` 在 5432、`gap_cs_events` 在 5433 健康运行；`.env.test` 指向这两个本机库。`.env` 的 55442/55443 无监听，故本轮不再用其数据库 URL。主库原有迁移至 026，提醒表未建立；使用 `.env.test` 的 `DATABASE_URL` 执行 `node scripts/migrate.cjs up` 退出 0，随后只读核对 030、031、032 均已登记。迁移为向上升级，没有回滚或清理现有数据。

升级后本机库活动用户 0、带 `wechat_openid` 的用户 0、提醒登记 0、发送任务 0；当前尚无可用于真实微信送达的账号与授权。`.env.test` 的 `REMINDER_SEND_ENABLED=false`，未运行发送入口。下一步需让受控微信账号通过对应测试 AppID 登录本机后端并主动授权一次，核对登记与 openid；前端 SUB-04 续订和页面联调仍待完成。完成这些前置后，才安排单次真实发送及立即关闭开关。
