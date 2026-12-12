# CLOUD-12 前端本地交付与自测

日期：2026-12-04。唯一主责：前端。状态：**开发完成待批量验收**（不计原 32 卡）。关闭 CLOUD-07 缺陷 D-CLOUD07-02 / D-CLOUD07-03（待测试复测）。契约基线 CLOUD-08 `0.2.0-local.1`。

范围：GAP-10 本周学习响应解包、GAP-11 同设备账号本机分区、GAP-12 习惯模板显式保存目的地、GAP-13 计划页生活事项游标分页、GAP-16 删除/写入 202 处理中保留操作状态、GAP-17 面试云端解绑（沿用 CLOUD-11 DELETE）。旧全局本机键只读发现、不静默清除或上传。

## 改动要点

| 文件 | 要点 |
| --- | --- |
| `src/lib/local-scope.js` | 按 `user_id`/`guest` 分区读写；游客可读 legacy 未分区键；`listLegacyUnscopedKeys` 只读发现 |
| `src/store.js` | 生活/心情/面试/经历/技能/本周学习走 `readOwnerStorage` / `writeOwnerStorage` |
| `src/lib/life-operation.js` | `settleCloudOperation`、`promptHabitSaveDestination`（可注入，便于单测） |
| `src/lib/life-sync.js` | 包装上述助手；`listLifePlansForDay` 跟游标；导入批次指纹 |
| `src/lib/life-weekly.js` | `weeklyLearningFromCloud` 解 `{week_start,value}` |
| `src/pages/life/index.vue` | 习惯模板无会话/`FEATURE_DISABLED` → 弹窗显式选本机或去登录，禁止静默落盘；删除用 settle |
| `src/pages/followups/index.vue` | 同上习惯模板；计划列表 `listLifePlansForDay`；学习保存读 `value` |
| `src/pages/skills|stories|interviews` | 删除路径 `settleCloudOperation`，处理中保留 Operation-Id |
| `tests/cloud-12-local-scope.test.mjs` | GAP-10/11/12/16 可复核单测 |
| `package.json` | 增加 `"test": "node --test tests/*.test.mjs tests/*.test.js"` |

## 自测

| 项 | 结果 |
| --- | --- |
| `npm test` | **7/7 通过**（含 CLOUD-12 4 项 + habits 2 + life-import 1） |
| `npm run build:mp-weixin` | 退出码 0 |
| 正式包密钥扫描 | 无 `TEST_SESSION_SECRET` / `x-test-session-secret` / `AppSecret` / `test_identity` |

## 未验证（交 CLOUD-07 / 真机）

- 有会话：A→B→游客切号正文不可串看；习惯模板弹窗「保存在本机 / 去登录」
- 计划页 51/101 条游标加载；删除 202 轮询耗尽仍显示处理中
- 微信开发者工具 / 真机；旧键主动归属 UI（仅只读发现，不自动迁移）

## 与 CLOUD-07

本卡交付后请复测 D-CLOUD07-02、D-CLOUD07-03；D-CLOUD07-01（CLOUD-11 历史证据）不在本卡范围，但本仓已补可执行 `npm test` 入口。
