# CLOUD-17 开发自测记录

2026-12-07。环境：本地隔离 PostgreSQL（主库/事件库），受控 A/B 测试账号，`NODE_ENV=test`。目录无强制 Git 提交号。状态：开发完成待 CLOUD-07 批量验收。

## 交付

- 迁移 `025_user_profile_avatar`；`src/avatar-storage.ts`、`src/multer-validation.filter.ts`；扩展 `src/auth.ts` / `src/data-control.ts`。
- OpenAPI `0.2.0-local.7`；本说明与接口文档。
- 小程序「我的」页头像上传/清除、昵称重置、注销账号。

## 自测结果

- 后端：`npm run typecheck` / `lint` / `build` 退出 0；隔离 `profile-avatar` + `auth` + `operation-qa` **3/3 套件、6/6** 通过；迁移 `025` 已注册于 `scripts/migrate.cjs`。
- 前端：`node --test tests/profile-api.test.mjs tests/life-import.test.mjs` **5/5**；`npm run build:mp-weixin` 退出 0。
- 微信开发者工具 / 真机与 CLOUD-07 独立 QA **未验证**。

## 已知边界

- 注销后业务数据仍留在库中，仅会话不可达；物理清理仍受 M3/M4 门禁约束。
- 头像为本机磁盘，非对象存储；多机部署需共享卷或后续改存。
