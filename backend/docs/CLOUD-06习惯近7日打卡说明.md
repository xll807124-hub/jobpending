# CLOUD-06 习惯近 7 日打卡说明

日期：2026-12-03。主责：后端（已实现于 `src/life.ts`）。契约版本：`openapi.cloud-02.yaml` **`0.1.0-local.2`**。

## 背景

CLOUD-02/`0.1.0-local.1` 习惯资源仅暴露 `last_checked_day`，前端 7 日周视图无法还原近窗打卡。CLOUD-06 增加只读字段 `recent_checked_days`，并落库打卡明细。

## 迁移 019

- 文件：`migrations/019_habit_recent_checks.up.sql` / `.down.sql`
- 新建表 `habit_checks(habit_id, user_id, day, created_at)`，主键 `(habit_id, day)`
- 索引：`habit_checks_user_day_idx`、`habit_checks_habit_day_idx`
- 回填：将既有 `habits.last_checked_day` 写入 `habit_checks`（`ON CONFLICT DO NOTHING`）
- 回滚：`DROP TABLE habit_checks`

## API 行为（`life.ts`）

- `Habit` 响应必含：
  - `last_checked_day`：最近一次打卡日（可 null）
  - `recent_checked_days`：上海时区近 7 个自然日内已打卡日期，升序，最多 7 项，只读
- `GET /me/habits`：批量加载近窗打卡后组装 `publicHabit`
- `PUT /me/habits/{id}/checks/{day}` / `DELETE ...`：写入或删除 `habit_checks`，同步 `last_checked_day`，并清理早于近窗起点的明细
- 近窗起点：`recentWindowStart(day)`（相对业务日或今日的上海日历）

## OpenAPI `0.1.0-local.2`

相对 `0.1.0-local.1`：

- `Habit` schema 增加 `recent_checked_days`（array of date，maxItems 7）
- `required` 含 `id, version, last_checked_day, recent_checked_days`
- `last_checked_day` 描述改为与 `recent_checked_days` 同步的最近打卡日

## 前端消费

`wxapp/src/lib/life-api.js` 的 `habitFromCloud` 将 `recent_checked_days` 映射为本地习惯 `logs`，供生活页 / 计划页 7 日 UI 使用。

## 未覆盖

- 不回填历史中早于迁移前、且未保存在 `last_checked_day` 的打卡
- 不改变心情/面试默认 `FEATURE_DISABLED` 策略
- 生产删除/清理开关仍保持关闭
