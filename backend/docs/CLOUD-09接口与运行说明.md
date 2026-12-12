# CLOUD-09 心情七日窗口（含日记文字；开发完成待批量验收）

依赖：CLOUD-08 OpenAPI **`0.2.0-local.2`**。范围：本人五档枚举 + 可选 `note`/`credit`，七个上海自然日 `[today-6,today]`。生产 `CLOUD_MOOD_ENABLED` 保持未设置或 `false`；本地联调可设 `true`。

## 当前接口

- `GET /v1/me/moods?from=YYYY-MM-DD&to=YYYY-MM-DD`：缺省返回七日窗口内已有非空枚举，按 `day` 升序；响应含 `note`/`credit`；参数超出窗口或倒序返回 422 `VALIDATION_FAILED`。
- `GET /v1/me/moods/{day}`：窗口外返回 `value:null` 与空文字，不改变存储。
- `PUT /v1/me/moods/{day}`：`CLOUD_MOOD_ENABLED=true` 后可写窗口内日期；需要 `Operation-Id`，已有行须 `If-Match`；`note`/`credit` 可选（省略则更新保留、新建为空）；错误保持 `FEATURE_DISABLED`、`VALIDATION_FAILED`、`VERSION_CONFLICT`、`OPERATION_ID_CONFLICT`。
- `DELETE /v1/me/moods/{day}`：取消置 `value=NULL` 并清空 `note`/`credit`，不提供自助恢复。
- `POST /v1/exports/life-records`：导出窗口内有效枚举及日记文字，不含手动本机记录。

## 迁移

主库 `023_mood_journal_text`：`moods.note`（≤2000）、`moods.credit`（≤1000），默认空串。

## 运行

环境变量见 `.env.example`。本地双库 PostgreSQL 和测试密钥就绪后，令 `NODE_ENV=test`，运行 `npm run test:isolated -- life.integration.spec.ts cloud-05.integration.spec.ts`。`npm run typecheck`、`npm run lint`、`npm run build` 为静态与构建入口。定时执行 `npm run mood:cleanup` 可清除窗口外主库枚举与文字。生产启用与真实保留承诺仍归 M4-02。

## 待联动

CLOUD-11：默认云端、可选本机；CLOUD-07 独立 QA 复测双账号、7/8 日、导出、文字往返。真实故障域、生产密钥管理与真实 RPO/RTO 留 M4-02。
