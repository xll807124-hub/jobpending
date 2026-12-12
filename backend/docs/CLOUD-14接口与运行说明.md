# CLOUD-14 习惯图标接口与运行说明

2026-12-04，后端主责。依据 `../docx/openapi.cloud-02.yaml` `0.2.0-local.3` 与已确认的习惯图标方案。生产删除、清理、心情和面试写入门禁保持关闭。

## 交付

- 主库迁移 `024_habit_icon`：`habits.icon` 为非空文本，存量与新建默认 `ToolHeart`，数据库 CHECK 限定十个图标名；回滚删除列及约束。
- `POST/PATCH/GET /v1/me/habits` 及打卡响应回显 `icon`。普通写仅接受冻结枚举；非法值返回 422 `VALIDATION_FAILED`，未知字段仍 422。PATCH 省略 `icon` 保留原值；提交的图标进入 Operation-Id 请求摘要，同 ID 异内容返回既有冲突码。授权只取服务端会话，跨账号资源不可见。
- 生活导出「习惯」工作表增加 `icon` 列；冻结批次导入的 habit payload 接受 `icon`。导入非法或缺失值规范化为 `ToolHeart`，预览逐项 `icon_defaulted=true`；普通写入仍严格校验。独立事件和日志不新增习惯正文。
- 小程序本机批次导入会把本机图标名放入 habit payload；旧本机映射保留过渡。云端页面往返、清本机映射后的展示由前端及 CLOUD-07 验收。

## 运行

本地双 PostgreSQL 库、受控双账号及环境变量测试密钥依 `.env.test.example`。令 `NODE_ENV=test`，运行 `npm run db:up`；回滚 `npm run db:down`。隔离自测：`npm run test:isolated -- cloud-14.integration.spec.ts cloud-13.integration.spec.ts cloud-10.integration.spec.ts life.integration.spec.ts`。检查：`npm run typecheck`、`npm run lint`、`npm run build`。小程序在 `../uniapp/wxapp` 执行 `node --test tests/life-import.test.mjs` 与 `npm run build:mp-weixin`。成功判据为命令退出 0、接口用例通过及导出工作表读回图标。
