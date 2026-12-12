# SUB-02 本人订阅与偏好本地自测记录

日期：2026-12-10。执行者：后端自测。状态：本地自测完成，**非独立测试验收**。

## 环境与范围

- Windows PowerShell，`D:\project\gap\backend` 当前工作区；Node/NestJS 版本以本工作区 `package.json`/锁文件为准，未记录运行时版本号。
- `scripts/run-isolated-from-envtest.cjs` 从 `.env.test` 加载测试配置，`scripts/test-isolated.cjs` 为每个套件建立隔离的 PostgreSQL 主库与事件库并运行迁移。测试模板 ID 为测试字符串；微信授权接口、实际模板发送与真机未执行。
- 本轮先检查 `git status`，保留所有既有未提交改动。测试覆盖 SUB-02 两个套件；迁移回滚/重建用例在隔离事务内执行后回滚，未触碰正式数据库。

## 实际命令与结果

| 命令 | 实际结果 |
| --- | --- |
| `node scripts/run-isolated-from-envtest.cjs sub-02.integration.spec.ts sub-02-acceptance.integration.spec.ts` | 2/2 套件，7/7 项通过；先跑 acceptance 2 项，再跑 integration 5 项 |
| `npm run typecheck` | 退出 0 |
| `npm run build` | 退出 0 |
| `npx eslint src/reminders.ts src/auth.ts src/module.ts test/sub-02.integration.spec.ts test/sub-02-acceptance.integration.spec.ts --max-warnings 0` | 退出 0 |
| `npm run lint` | 退出 1；三处非 SUB-02 测试文件已有未使用变量：`test/cloud-05.integration.spec.ts:87`、`test/cloud-10.integration.spec.ts:109`、`test/exports.integration.spec.ts:36` |
| `git diff --check -- src/auth.ts src/module.ts scripts/migrate.cjs .env.example` | 退出 0；仅显示 Windows 换行转换提示 |

## 用例结果与边界

- 未登录 401；两个受控身份之间的偏好、计划和订阅不可串读；本人配置默认开启、字段更新保留未传字段，错误字段 422。
- 只接受 `accept`，拒绝/取消不创建登记；缺 Operation-Id、错误模板拒绝。相同 Operation-Id 重放返回原结果，同 `client_request_id` 不同 Operation-Id 和并发请求仍为同一登记；不同意图复用请求 ID 返回冲突。
- `before_start` 未绑定时无计划目标；绑定他人计划 404、有效未来本人计划成功、相同操作重试稳定；换绑和同计划第二份有效预留均拒绝。
- 今日查询返回本人未完成云端计划，不消耗摘要登记；注销后会话读被拒绝，可用登记被置为 `invalid`。提醒迁移 `down→up` 在隔离事务内通过。
- **未覆盖/未验证**：微信真实授权回执是否与本地 `accept` 一致、实际额度、模板格式与页面跳转、SUB-03 发送调度、SUB-04 小程序 UI、生产环境迁移、完整系统回归及独立 QA。当前 `GET /today` 按已确认首版契约返回完整列表，尚无分页；大数据量性能未测。

## 结论与交接

SUB-02 本地接口自测通过，卡状态保持 **待测试**。全局 lint 的三处现存错误需由相关测试文件责任人修复后再作为全仓门禁复跑；本轮不覆盖其改动。SUB-04 前端可依据已确认的 SUB-01 实施契约联调；独立测试人员需复测上述权限、幂等、迁移和异常路径。SUB-03 后端依赖 SUB-02 验收，不自动领取。原 32 卡仍已验收 28/32，本地里程碑关口 4/5，M4 发布验收未通过；SUB-M2 未验收。
