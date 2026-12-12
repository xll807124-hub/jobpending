# CLOUD-05 开发自测记录

日期：2026-12-03。主责：后端。状态：开发完成待批量验收（≠ QA 已验收）。契约 `0.1.0-local.1`。

## 交付

- 迁移 `018_life_data_control`、事件迁移 `003_life_events`
- `src/life-data-control.ts`、`life-events.ts`、`life-import.ts`、`mood-cleanup.ts`
- `exports.ts` 生活导出；`event-worker` 生活复制；`data-control` Operation 解析；`module` 挂载
- 套件 `test/cloud-05.integration.spec.ts`；同步修正 `life` / `preparation` 删除期望为 202
- [接口与运行说明](CLOUD-05接口与运行说明.md)

## 自测环境与命令

隔离入口 `npm run test:isolated -- cloud-05.integration.spec.ts`（及 `life.integration.spec.ts`、`preparation.integration.spec.ts`）；`NODE_ENV=test`；进程注入测试密钥。另：`npm run lint`、`npm run typecheck`、`npm run build`。

## 结果

| 项 | 结果 |
| --- | --- |
| cloud-05 套件 | **1/1 套件、4/4 通过** |
| 生活导出：201、跨账号下载 404、已删行排除、`life-1` 说明 | 通过 |
| 删除 202 → 独立复制 → Operation completed、无恢复窗 | 通过 |
| 本机导入预览/提交、习惯去重、拒 moods | 通过 |
| 心情跨日 value 清空 | 通过 |
| life / preparation 回归（删除 202） | **各 1/1 套件、3/3 通过** |
| lint / typecheck / build | 退出码 0 |
| 生产删除/清理开关 | 保持关闭 |

## 延期 / 未验证

- 前端联调 → **CLOUD-06**；集中 QA、旧备份恢复后已删不回潮 → **CLOUD-07 / M4-02**
- 真实副本期限与运维轮换证据 → **M4-02**
- 心情/面试正式开启仍待隐私签收
