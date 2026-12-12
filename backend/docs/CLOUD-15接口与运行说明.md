# CLOUD-15 健康习惯连续天数与周月历史

2026-12-04，用户明确选择保留完整打卡历史。本地契约补充为 `../docx/openapi.cloud-02.yaml` `0.2.0-local.4`，待产品、隐私与 QA 批次复核。生产删除、清理及敏感域写入开关维持关闭。

## 行为

- `GET /v1/me/habits` 及创建、更新、当日打卡/取消响应增加 `streak_days`。按 Asia/Shanghai 今天计算；今天未打卡而昨天已打卡时，从昨天向前连续累计；今天和昨天均未打卡为 0。
- `GET /v1/me/habits/{id}/checks?period=week|month&anchor=YYYY-MM-DD` 仅查询会话本人、未删除习惯，返回 `habit_id/period/from/to/checked_days`。周为周一至周日，月为自然月，日期升序。未登录 401、跨账号/已删除 404、非法周期或日期 422 `VALIDATION_FAILED`。
- 保留 `habit_checks` 全部既有与今后逐日记录，不再在当日操作时删除七日前记录；`recent_checked_days` 仍只返回最近七日摘要。旧代码曾实际删除的日期无法从当前数据库恢复。
- 本机批次导入 habit 可带最多 10000 个历史打卡日，保留所有有效日期；导出 `life-2` 的“习惯打卡”工作表包含全部保留历史。心情/面试旧数据仍不可由此导入。
- 小程序卡片显示连续天数，展开后可按周/月切换与翻页；云端按周期请求，本机按本机日志显示。历史为空与加载失败会如实显示。

## 运行

无新迁移：沿用 `019_habit_recent_checks` 的按习惯、日期索引。使用本地 PostgreSQL 主库/独立事件库、受控双账号及环境变量测试密钥；仅 `NODE_ENV=test` 启用测试会话。执行 `npm run test:isolated -- cloud-15.integration.spec.ts cloud-13.integration.spec.ts cloud-14.integration.spec.ts cloud-10.integration.spec.ts cloud-05.integration.spec.ts`、`npm run typecheck`、`npm run lint`、`npm run build`。在 `../uniapp/wxapp` 执行 `node --test tests/habits.test.mjs tests/life-import.test.mjs` 与 `npm run build:mp-weixin`。契约校验在 `../docx` 执行 `python validate_cloud_02.py`。

生产保留期限、备份副本轮换与隐私告知须在 M4-02 核对；本地开发结果不代表这些门禁通过。

App 资源复用验证另运行 `npm run build:app-plus`，构建通过不代表安装包签名或真机验收。
