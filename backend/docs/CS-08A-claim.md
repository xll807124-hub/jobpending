# CS-08A 私有 OSS 与审核转存

> 2026-12-08 用户决定放弃全部存量头像，不做旧磁盘或 `review:` 数据库头像迁移；CS-08F 已取消。CS-08A 的三来源读取仅用于切换期兼容及旧版回退，不代表存量头像会保留。上线重置和清理证据见 CS-08D/CS-08E 后续记录。

领取日期：2026-12-07。唯一主责：后端。状态：**已验收（本地）**（CS-08C 独立复测替身 19/19 + 隔离 7/7；真实 Bucket 仍未验证）。

## 范围与依赖

目标：将微信审核通过的头像转存私有阿里云 OSS，在对象写入与数据库引用提交均成功后才生效。沿用 `async-v1`、`processing/applied/not_applied` 与本人鉴权读取接口。依赖 CS-03 审核及回调、`docx/avatar-private-oss-design.md` 和新增任务表。只修改后端头像读写、迁移、配置与测试；不实施存量迁移（CS-08F）。

风险：OSS 可成功而数据库提交失败、进程在上传后退出、回调重复或迟到、并发换图、移除或注销后对象残留。方案使用固定对象键、数据库租约任务、用户行锁与可重试删除；人工孤儿对账只处理一小时前对象。恢复隔离模式不运行任务或对账。

## 实现与接口

- 迁移 `027_avatar_oss_jobs`：上传/删除任务、租约、截止时间及审核通过时间；沿用旧头像列与磁盘路径。
- `AVATAR_OSS_WRITE_ENABLED=false` 默认关闭。审核通过后事务创建唯一上传任务，延长操作截止至 5 分钟；轮询仍为 `processing`。任务通过 OSS SDK V4 签名写入 `avatars/{user_id}/{operation_id}.png`；锁用户并重新检查待审记录后原子切换 `oss:` 引用及 `applied`。失败保留旧头像，超时以既有 `CONTENT_CHECK_UNAVAILABLE` 结束。
- 后台每 30 秒从 PostgreSQL 租约领取任务；进程重启后租约超时可续跑。被替换、移除、注销及超时对象进入删除任务。`GET /v1/me/avatar` 按 `oss:`、`review:`、旧磁盘三来源读取，仍需本人会话；OSS 异常返回 503。客户端路径和响应结构保持 `0.2.0-local.8` 契约。
- 手工对账入口：`AVATAR_OSS_RECONCILE=true npm run avatar:oss-reconcile`，仅扫描 `avatars/` 且超过一小时的对象；在用户锁下检查当前引用与在途上传后删除孤儿。运行环境须有主库和 OSS 配置。此入口会删除确认的孤儿对象，须在隔离测试 Bucket 先演练。

## 配置与执行

在服务端配置 `AVATAR_OSS_BUCKET`、`AVATAR_OSS_REGION`、HTTPS `AVATAR_OSS_ENDPOINT`、`AVATAR_OSS_ACCESS_KEY_ID`、`AVATAR_OSS_ACCESS_KEY_SECRET`。测试与生产使用不同私有 Bucket 和最小权限凭证，密钥不得进入客户端。先部署三来源读取版本，再开启 `AVATAR_OSS_WRITE_ENABLED=true`。关闭写入只影响新审核，已有 OSS 头像仍可读取。

本地检查入口：`npm run typecheck`、`npm run lint`、`npm run build`、`npm test -- --runTestsByPath test/avatar-review.spec.ts test/avatar-oss-reconcile.spec.ts test/wechat-content-safety.spec.ts`。隔离数据库在 PowerShell 中先设 `$env:NODE_OPTIONS='--max-old-space-size=1536'`，再运行 `node --env-file=.env.test scripts/test-isolated.cjs avatar-oss-migration.integration.spec.ts`，以及同命令的 `profile-avatar.integration.spec.ts`。成功判据为退出码 0、Jest 通过数和隔离库自动清理。迁移 `027` 的 down/up 在独立测试库内验证；不可在承载业务数据的库用全量 `db:down` 验证。

## 验证与交接

本地环境：Windows、Node.js、隔离双 PostgreSQL `gap_cs_main` / `gap_cs_events`，测试数据库由 `test-isolated.cjs` 临时创建并清理。`npm run typecheck`、`npm run lint`、`npm run build` 均退出 0；替身 3 套件、19 项通过；`avatar-oss-migration.integration.spec.ts` 1/1 通过；`profile-avatar.integration.spec.ts` 6/6 通过。首轮新增用例的无效测试身份导致 422，修正为受控身份后复测通过；一次 Jest 子进程内存不足，设置 `NODE_OPTIONS=--max-old-space-size=1536` 后复测通过。指定改动文件 `git diff --check` 退出 0；工作区另有既存 `CS-06-claim.md` 尾随空格，未改动。

本地替身与隔离库覆盖：同 Operation-Id 重放、重复回调、旧头像在新头像审核期间保留、本人及跨账号读取、清除与注销清理、OSS 写入后数据库故障回滚及同键重试、OSS 超时、被新头像取代的已审核任务、迁移 down/up、孤儿对账安全条件。真实阿里云测试 Bucket 的写/读/删、微信媒体拉取与回调、前端状态兼容及真机未验证，分别交 CS-06、CS-08B/08C、CS-07。存量头像迁移已由 2026-12-08 用户决定取消。
