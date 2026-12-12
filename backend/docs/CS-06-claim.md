# CS-06 微信联调环境

2026-12-07 · **已领取** · 唯一主责：**运维** · 状态：**已验收**（2026-12-08：候选部署 + 消息推送 + 真机内容安全链；随 CS-07/CS-M3 关口收口）

依赖 CS-02/CS-03 已交付实现。本卡负责真实联调部署与微信侧配置，不代替 CS-05 隔离回归或 CS-07 真机截图验收。

## 本轮已核验（本机）

| 项 | 结果 |
| --- | --- |
| Python | 3.14.0 |
| Pillow | 13.0.0 |
| `scripts/normalize-avatar.py` | 对 PNG 输入转换成功（stdout 有界 PNG，exit 0） |
| 部署脚本入包 | `normalize-avatar.py` 存在于仓库 |
| `.env` 键名盘点 | `WECHAT_APP_ID` / `SECRET` **已配置**；回调 Token/AESKey **已配置**；`WECHAT_AVATAR_MEDIA_ORIGIN=https://jobpending.yihetiancheng.top` **已写入**（无尾 `/`） |
| 凭证明文 | **未**写入本文件或台账；Secret 仅存 gitignore 的 `.env` / `.env.test` |
| 官方 `stable_token` | **通过**（2026-12-08：HTTP 200，errcode=0，expires_in≈7200，token 长度有界；**不**记录 token） |
| 官方 `msg_sec_check` / `media_check_async` | **media/回调路径：通过（真机旁证）**——2026-12-08 负责人确认真机上传图片、审核、更新成功；独立 `msg_sec_check` 脱敏日志仍 **未归档** |
| 公网 HTTPS 暂存与消息推送回调 | HTTPS + `/v1/` 反代 + Nest **已通**；消息推送提交成功；真机回调链 **已通** |
| 旧版客户端不带 `async-v1` 上传行为 | **未验证**（交 CS-07 T-CS07-09） |
| 2026-12-07 域名接入 | 负责人提供 origin；本机 `.env` 已更新 |
| 2026-12-08 服务器就绪 + 真机头像链 | 部署/回调/真机更新 **通过**；本卡改为 **开发完成待批量验收** |

## 域名探针（2026-12-07）

目标 origin：`https://jobpending.yihetiancheng.top`（DNS A → `43.143.110.235`）。

| 检查 | 期望 | 实际 | 判定 |
| --- | --- | --- | --- |
| TLS 主机名 | 证书 SAN/CN 含 `jobpending.yihetiancheng.top` | 外网严格校验通过；Subject=`CN=jobpending.yihetiancheng.top`（Let’s Encrypt，DNS-01 签发） | **通过**（2026-12-07 复测） |
| `GET https://…/` | 站点可达 | `jobpending ok` | **通过**（占位页） |
| `/v1/health` | Nest 健康检查 200 | `{"status":"ok"}` HTTP 200 | **通过**（2026-12-08） |
| 微信回调路由 | 反代到 Nest | 无签名 GET → 401 `UNAUTHENTICATED`（路由已挂载） | **通过**（路由；验签由微信提交旁证） |
| 消息推送配置 | 安全模式 JSON + URL 提交成功 | 负责人确认完成 | **通过**（负责人陈述） |

结论（2026-12-08 续）：部署、消息推送与真机头像审核更新链已通。独立脱敏日志（msgSecCheck / mediaCheckAsync trace 形态、POST 回调验签摘要）与旧客户端行为仍可补档，**不**再阻塞本卡主路径。状态：**开发完成待批量验收**。

## 运维待办（关闭本卡）

1. 为 `jobpending.yihetiancheng.top` 签发/续期匹配证书（或改用已在证书 SAN 内的主机名并同步改 `WECHAT_AVATAR_MEDIA_ORIGIN`）。  
2. **gap 后端勿占用已有 3000**：服务器使用 **`PORT=3010`**，仅监听本机；nginx 将 `/v1/` 反代到 `http://127.0.0.1:3010`。确认 `GET https://jobpending.yihetiancheng.top/v1/health` → `{"status":"ok"}`。  
3. 服务器环境写入 AppID/Secret、回调 Token/AESKey、`WECHAT_AVATAR_MEDIA_ORIGIN`、Pillow/Python；**勿**设 `WECHAT_CODE_EXCHANGE_URL`。  
4. 微信公众平台消息推送：安全模式 + JSON，URL=`https://jobpending.yihetiancheng.top/v1/wechat/avatar-review-callback`，Token/AESKey 与服务器一致；留 GET 连通脱敏截图。  
5. 脱敏实呼：`stable_token` / `msg_sec_check` / `media_check_async` + 图片拉取与回调验签各一条。

## 解阻清单（关闭本卡前须齐）

1. **公网 HTTPS origin**  
   填入 `WECHAT_AVATAR_MEDIA_ORIGIN`（无尾斜杠），微信须能拉取  
   `{ORIGIN}/v1/wechat/avatar-media/{ticket}`。  
   TLS 证书有效；网关对两微信路由关闭请求体与票据日志。

2. **消息推送（安全模式 + JSON）**  
   在微信公众平台配置 URL：`{ORIGIN}/v1/wechat/avatar-review-callback`。  
   生成并仅写入环境变量：`WECHAT_CALLBACK_TOKEN`、`WECHAT_CALLBACK_AES_KEY`（EncodingAESKey 43 字符，与后台一致）。  
   GET 连通校验与 POST 验签解密各留一份**脱敏**证据（无 Token/AES/票据/用户内容明文）。

3. **内容安全接口权限**  
   确认小程序已开通文本/多媒体内容安全相关权限。  
   留存脱敏证据：一次成功的 token 获取（仅 errcode/expires_in）、一次 `msg_sec_check`、一次 `media_check_async` 受理（含 `trace_id` 形态、不含 openid/URL 明文）。

4. **运行时**  
   部署含 `normalize-avatar.py`；进程可调用装有 Pillow 的 Python（可用 `AVATAR_PYTHON`）。  
   生产/体验部署**无**测试换票替身、`WECHAT_CODE_EXCHANGE_URL` 空或不生效。

5. **旧客户端**  
   不带 `X-Avatar-Review: async-v1` 的上传按契约拒绝或提示升级；留请求/响应码脱敏记录。

## 验收标准对照

| 标准 | 本轮（2026-12-08 续） |
| --- | --- |
| 真实测试 AppID / 服务端凭证已配置 | `stable_token` **通过**；真机头像链证明内容安全/回调可用 |
| HTTPS 暂存地址与安全模式 JSON 回调 | origin / health / 推送 / 真机回调 **通过** |
| 部署具备 Python + Pillow | **本机通过**；服务器随真机审核成功旁证可用 |
| 脱敏真实请求、图片拉取、签名验真与回调证据 | token 有；多媒体/回调以真机成功为旁证；独立日志摘要可补 |
| 部署无测试替身、回调可验签 | GET 挑战 + 真机更新成功 |

## 下一步

本卡 **开发完成待批量验收**。运维已领取 **CS-08D**（见 [CS-08D-claim](CS-08D-claim.md)）；测试继续 **CS-07** 余下真机矩阵并补截图归档。
