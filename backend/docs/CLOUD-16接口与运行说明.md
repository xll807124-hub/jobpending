# CLOUD-16 心情连续记录与完整历史

2026-12-04。本地冻结契约为 `../docx/openapi.cloud-02.yaml` `0.2.0-local.5`。后端主责，前端协作；独立 QA 留 CLOUD-07。

## 接口与数据

- `GET /v1/me/moods` 仍只分页返回 Asia/Shanghai 近 7 日，新增 `streak_days`。今天有记录则从今天向前计数，否则昨天有记录则从昨天向前计数。取消今日记录后立即重算。
- `GET /v1/me/moods/calendar?period=week|month&anchor=YYYY-MM-DD` 仅返回会话本人的 `{day,value}`，周为 ISO 周一至周日，月为自然月；不含 `note`、`credit`。非法参数为 422 `VALIDATION_FAILED`。
- `GET /v1/me/moods/{day}` 可读本人任意保留的历史，含 `note`、`credit`；写入及取消仍限近 7 个业务日。授权只从服务端会话取得，跨账号不可见。
- 不再自动清空七日前心情及文字。旧清理入口保留兼容命令，但返回 `cleared:0` 且不改数据。导出 `life-3` 包含本人全部保留心情及文字；主动导入 moods 仍拒绝。
- 小程序显示连续天数、周月日期和历史只读详情；同日云端标记优先于本机记录。未有页面/真机验收结论。

## 运行与配置

无新增迁移，沿用 `moods` 表和现有主库/独立事件库。需要本地隔离 PostgreSQL、受控 A/B 账号及环境变量测试密钥；测试会话仅 `NODE_ENV=test` 有效。加载 `.env` 后最后设置 `NODE_ENV=test`，运行 `npm run test:isolated -- cloud-16.integration.spec.ts life.integration.spec.ts cloud-05.integration.spec.ts cloud-15.integration.spec.ts`、`npm run typecheck`、`npm run lint`、`npm run build`。`npm run mood:cleanup` 输出停用提示。

在 `../uniapp/wxapp` 运行 `npm test`、`npm run build:mp-weixin`、`npm run build:app-plus`。在 `../docx` 运行 `python validate_cloud_02.py` 及 `openapi-spec-validator`。

生产心情写入、删除和物理清理开关保持关闭。完整历史保留期限、隐私告知、备份副本及真实灾备门禁留 M4-02；既往已被七日清理删除的内容无法从当前库恢复。
