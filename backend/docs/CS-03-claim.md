# CS-03 头像异步审核

2026-12-07 · 已领取，后端开发完成待批量验收 · 唯一主责：后端

依赖 CS-01 冻结契约及 CS-02 微信凭证服务。实施范围包括头像上传和读取、审核回调、操作查询、移除及注销联动、数据库迁移和后端测试。待验证旧头像保留、凭证及回调认证、并发替换、超时清理和双账号隔离。真实 AppID 与真机由后续任务验收。

## 接口与实现

| 入口 | 约定 |
| --- | --- |
| POST /v1/me/avatar | 发送 Bearer、Operation-Id、X-Avatar-Review: async-v1 和 multipart file。待审返回 202，Location 指向操作查询地址。同 ID 同内容重放待审或终态，终态返回 200。内容变化或旧客户端返回 409。 |
| GET /v1/operations/{operation_id} | 仅本人可查。头像操作带 operation_kind=avatar_review，待审 result=null，终态为 applied 或 not_applied。 |
| GET /v1/wechat/avatar-media/{ticket} | 微信使用短时随机地址拉取真实送审字节。服务端只存票据的 SHA-256。过期、审结、被替换、移除与注销后地址失效。 |
| GET/POST /v1/wechat/avatar-review-callback | GET 校验平台连接。POST 采用微信安全模式 JSON 消息，校验 msg_signature，解密并匹配 AppID，再以 AppID 和 trace_id 查找提交。重复回调可安全重放。 |

- 现有 JPEG、PNG、WebP 输入统一解码并转换为最长边 640 像素的 PNG，保留透明度，同一份转换后的字节用于送审和发布。输入上限 2 MB，拒绝损坏、动图和超过像素上限的输入。部署依赖 Python 和 Pillow，本地使用 Pillow 13.0.0 验证。
- PostgreSQL 暂存审核图片，先提交操作，再调用微信，避免持数据库连接等待外部请求。送审失败返回 503，并将已受理操作置为不可用终态，供重试或轮询查询。回调先于 trace_id 入库时返回 503，等待微信重试，未能处理的提交到期自动失败。
- 每个用户只有一条有效待审提交。通过时在同一数据库事务更新头像和操作结果，并清空暂存字节。违规、待复核和异常沿用冻结提示。新提交、移除和注销均在用户行锁下使旧提交失效。过期时间为受理后 35 分钟，回调及轮询均检查截止时间，正常运行时每 30 秒扫尾，清除到期暂存数据。
- 发布后的新版图片存于 users.avatar_review_image，用户头像地址沿用 /v1/me/avatar。既有磁盘头像可继续读取，并在被替换、移除或注销后尝试删除文件。
- 迁移 026 已接入 npm run db:up。若回退 026，新版已审核头像和审核操作记录会被清空，仍依赖的旧磁盘头像不受 026 回退脚本影响。

## 部署与验收

1. 后端沿用 WECHAT_APP_ID、WECHAT_APP_SECRET。填写 WECHAT_AVATAR_MEDIA_ORIGIN 为微信可访问的 HTTPS origin，填写 WECHAT_CALLBACK_TOKEN、WECHAT_CALLBACK_AES_KEY。将微信消息推送配置为安全模式、JSON，地址为该域名下的 /v1/wechat/avatar-review-callback。
2. 部署包含 backend/scripts/normalize-avatar.py 的包，并提供装有 Pillow 的 Python，可通过 AVATAR_PYTHON 指定。网关应关闭两个微信路由的请求体记录，并对暂存路径不记录随机票据。与异步协议客户端同步发布。
3. 代码构建、类型检查、全项目 ESLint 通过。Jest 三套替身测试 22/22，含 CS-02 回归。独立验证 JPEG、PNG、WebP 转换和损坏、截断、超限输入拦截通过。
4. 本地 PostgreSQL 连接 EACCES，隔离集成和迁移升降级未执行完成。独立 PostgreSQL 实例初始化停在参数探测。待验证 HTTP 到数据库的上传、轮询、清理、并发及真实微信投递和回调。后续 CS-04 做提示与轮询联调，CS-05 做批量回归，CS-06/07 做真实环境验收。
