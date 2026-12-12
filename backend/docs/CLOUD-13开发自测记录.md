# CLOUD-13 开发自测记录（匹配更新与标题冲突）

日期：2026-12-07；主责：后端（前端数据管理页同步适配）。状态：开发完成待批量验收。

## 范围

- 扩展 `POST /me/life-imports/preview|commit`：`client_id` 命中则同步更新；指纹已导入则更新；标题键冲突返回 `conflict`，提交需 `decisions`。
- 契约修订 `openapi.cloud-02.yaml` → `0.2.0-local.6`；小程序数据管理页冲突弹窗与 `client_id` 组装。

## 自测结果

- `npm run typecheck` / `npm run lint` / `npm run build`：退出 0。
- `npm run test:isolated -- cloud-13.integration.spec.ts cloud-05.integration.spec.ts cloud-10.integration.spec.ts cloud-14.integration.spec.ts`：**4/4 套件、17/17 通过**。覆盖 id 同步更新、标题冲突未决策 422、overwrite/create_new/skip、指纹再同步、批次冻结、并发与回滚、关联导出/图标导入。
- 小程序 `node --test tests/life-import.test.mjs`：**2/2 通过**。

## UI 联调待办

- 数据管理页真机/开发者工具：有标题冲突时逐条确认覆盖或跳过；同 id 同步更新后云端列表刷新。批次 QA 仍归 CLOUD-07。
