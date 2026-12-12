# CS-02 微信文本内容安全接入

2026-12-07 · 已领取，后端开发完成待批量验收 · 唯一主责：后端

依据 [CS-01 发布入口与内容安全契约](../../docx/CS-01-publishing-contract.md) 和 [OpenAPI 0.2.0-local.8](../../docx/openapi.m0-02.yaml)。本卡覆盖 PATCH /v1/me 的 display_name。头像异步审核由 CS-03 接续，小程序提示由 CS-04 联调。

## 实现与运行

- 复用单小程序部署的 WECHAT_APP_ID、WECHAT_APP_SECRET。昵称审核的 openid 来自当前 Bearer 会话关联账号。应用更换 AppID 时需同步处理既有账号身份与会话。
- 后端通过 stable_token 获取并缓存应用凭证，合并并发刷新。微信返回凭证无效或过期时清除对应缓存并重试一次。每次微信请求最多等待 2 秒。
- 校验并修剪昵称后，按 version=2、scene=1 审核实际拟写入值。审核通过后才提交资料和 Operation-Id；事务内重新校验操作，已完成的重试直接回放。并发首次请求可能各自送审，事务只提交一次同一操作。
- 微信返回 risky 或 87014 时返回 422 CONTENT_VIOLATION，文案为「您发布的内容含违规信息」；review 返回 422 CONTENT_REVIEW_REQUIRED。身份、凭证或上游响应异常时返回 503 CONTENT_CHECK_UNAVAILABLE。拒绝时原昵称保留。
- 沿用已有数据库结构，无新增迁移。使用本地测试会话联调昵称时，自动化测试显式注入审核替身，运行服务缺少微信 openid 时返回 503。

## 验证与交接

- npm run typecheck、npm run build、改动文件 ESLint 通过。全量 lint 在既有 src/multer-validation.filter.ts 的未使用导入处失败。
- npm test -- --no-cache --cacheDirectory ../.tmp/cs02-jest --runTestsByPath test/wechat-content-safety.spec.ts：11/11。覆盖最终文本与会话身份、通过、拦截、复核、超时、未知结果、凭证重取和操作回放。
- 隔离 PostgreSQL 回归启动时遇到本机数据库连接 EACCES，HTTP 到数据库的直连接口用例待独立环境复测。真实 AppID、服务端权限与真机待 CS-06/07；UI 提示待 CS-04。获得可连通的隔离 PostgreSQL 环境后，由测试按 CS-05 验证两账号及各拒绝场景。
- CS 批次开发完成 2/7、已验收 0/7、里程碑通过 0/3。下一张开发卡 CS-03，后端主责。
