# CLOUD-17 用户头像 / 昵称与注销账号

2026-12-07。本地契约：[`openapi.m0-02.yaml`](../../docx/openapi.m0-02.yaml) / [`openapi.cloud-02.yaml`](../../docx/openapi.cloud-02.yaml) `0.2.0-local.7`。后端主责，前端协作；独立 QA 留 CLOUD-07。

## 能力

- `GET /v1/me`：返回 `{ id, display_name, avatar_url }`；无头像时 `avatar_url` 为 `null`，有头像时为 `/v1/me/avatar`（须带会话拉取）。
- `PATCH /v1/me`：修改昵称（既有）；响应含 `avatar_url`。
- `DELETE /v1/me/display-name`：重置为默认昵称（测试 A/B 为「测试账号 A/B」，其余为「微信用户」）。
- `POST /v1/me/avatar`：`multipart/form-data` 字段 `file`；仅 `image/jpeg|png|webp`，≤2MB；落盘目录由 `AVATAR_DIR`（默认 `./.data/avatars`）决定。
- `GET /v1/me/avatar`：鉴权流式返回本人图片；无头像 404。
- `DELETE /v1/me/avatar`：清除头像文件与 `avatar_key`。
- `DELETE /v1/me/account`：**独立注销接口**；软注销（`deleted_at`）、释放 `wechat_openid`/`test_identity`、清空头像，并将全部会话立即过期。同 Operation-Id 可用原令牌回放注销结果；其它接口对已注销账号一律 401。业务数据本轮不物理清理。同 openid / 测试身份再次登录视为新用户。

写操作均需 Bearer 与 `Operation-Id` UUID；同 ID 同内容可重试回放，异内容 `409 OPERATION_ID_CONFLICT`。未登录 `401`；非法文件 `422 VALIDATION_FAILED`。

## 迁移与配置

- 主库迁移 `025_user_profile_avatar`：`avatar_key`、`deleted_at`，并放宽已注销用户的身份非空约束。
- `.env` / `.env.example` 增加 `AVATAR_DIR`。

## 运行入口

- 迁移：`npm run db:up` / `npm run db:down`（含 `025`）。
- 自测：`npm run test:isolated -- test/profile-avatar.integration.spec.ts`（及关联 auth / operation-qa）。
- 类型 / 规范 / 构建：`npm run typecheck`、`npm run lint`、`npm run build`。
- 小程序：`coreApi` 头像上传与注销；「我的」页联调；`node --test` 与 `npm run build:mp-weixin`。

生产删除/清理开关保持关闭；真实灾备与对外隐私期限仍归 M4-02。
