# CS-04 前端审核提示与轮询

2026-12-07 · 已领取，前端开发完成待批量验收 · 唯一主责：前端

依赖 CS-01 冻结契约；与 CS-02/CS-03 联调。范围仅限「我的」编辑资料中的昵称与头像。

## 设计（结合当前 wxapp）

- 统一文案放在 `src/lib/content-safety.js`：违规仅「您发布的内容含违规信息」；复核「内容暂未通过审核，请修改后重试」；不可用「内容检测暂不可用，请稍后重试」；旧客户端「请更新候职录后再上传头像」。
- 头像上传带 `X-Avatar-Review: async-v1`。`202` 受理后继续展示旧头像，卡片与弹窗显示「头像审核中，通过后自动更新」；按 2 秒起退避至 30 秒轮询 `GET /operations/{id}`。离开页面停止，返回后按本机保存的 operation id 恢复。
- 终态 `applied` 刷新本人档案与头像预览；`not_applied` / 失败 / 超时保留旧头像，输入仍可编辑重试。昵称 `CONTENT_*` 错误同样走统一文案，草稿不丢。

## 验证

- `node --test tests/content-safety.test.mjs tests/profile-api.test.mjs`（含全量 `npm test`）
- `npm run build:mp-weixin`
- 真实微信 msgSecCheck / mediaCheckAsync 与真机截图留 CS-05/07；本卡以契约替身逻辑与编译为准。
