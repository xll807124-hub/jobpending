# CLOUD-10 开发自测记录

日期：2026-12-04。状态：**开发完成待批量验收**；本记录只代表后端开发自测。环境：本机隔离 PostgreSQL 主库/事件库、受控 A/B 测试会话、环境变量测试密钥；未使用生产凭证。

范围：`021_plan_fields_and_limit`、生活计划 DTO 与上限、经历/复盘搜索与签名游标、复盘解绑、导出及现有主动导入计划字段。风险重点：跨账号、日期边界、并发超额、Operation-Id 重试、筛选换游标、事务回滚。

实际结果：

- `cloud-10.integration.spec.ts` **5/5**：旧行 `time=null/important=false`；同日三个重要事项并发只允许总数三，第四个 409；跨日改到满额日回滚且版本不变；双账号隔离；非法时刻 422；同 Operation-Id 重试；第 54 条经历可被全量搜索命中；筛选/账号不匹配游标 422；面试关联解除后正文保留、版本递增；XLSX 时间/重要和近七日习惯明细；现有导入字段保留、超额批次回滚且无 Operation 记录。
- `life.integration.spec.ts` **7/7**、`preparation.integration.spec.ts` **3/3** 在首轮相关回归通过。`cloud-05.integration.spec.ts` 首轮 **4/5**：新增工作表使旧断言失败；已更新断言，复测 **5/5**。`cloud-10` 最后改动后再跑 **5/5**。
- 临时主库迁移 `up → down → up` 三步退出码 0；临时库已删除。`npm run typecheck`、`npm run lint`、`npm run build` 退出码 0。

未验证：CLOUD-11 前端页面联调、CLOUD-13 冻结批次导入/逐项去重及习惯历史迁移、CLOUD-07 独立 QA、真机与生产发布门禁。CLOUD-10 实现只扩展现有导入字段，不能把现有导入结果称为 CLOUD-08 新批次契约已通过。
