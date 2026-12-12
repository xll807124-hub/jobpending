# CLOUD-11 前端本地交付与自测

日期：2026-12-04。唯一主责：前端。状态：**开发完成待批量验收**（不计原 32 卡）。依赖：CLOUD-09/10 已交付；契约基线 CLOUD-08 **`0.2.0-local.2`**（心情日记默认云端）。

范围：`wxapp/` 对 CLOUD-09/10 能力的前端联调——两处生活计划表单发送/回显时间与重要、心情七日枚举与本机文字分源、搜索走服务端、面试关联/解绑、导出与敏感域文案；本机旧记录不自动上传；计划/心情写入遇 202 不误报成功。页面视觉沿用既有设计，本卡不重做组件外观。

## 后端能力与前端策略

| 能力 | 后端 | 前端策略 |
| --- | --- | --- |
| `GET/PUT/DELETE /me/moods` 近 7 日 | CLOUD-09（含 note/credit） | 心情页默认云端写枚举+日记；可选本机；窗口外须本机并提示 |
| 计划 `time` / `important` | CLOUD-10 已接受 | 生活工具与计划页表单始终可填；默认写入云端；未知字段时回退并提示「时间/重要暂仅本机」 |
| 面试/经历搜索 `q`（及经历 `category`） | CLOUD-10 已支持 | 先带参请求；`Unknown filter` 时回退本机筛选 |
| `DELETE /me/interview-reviews/:id/life-plan` | CLOUD-10 已有 | If-Match 用复盘版本；404 视为已无关联并刷新标记，不禁用解绑能力 |

## 改动文件

| 文件 | 要点 |
| --- | --- |
| `src/lib/life-plan-fields.js` | 纯函数：`planToCloudBody`（默认带 schedule）、`planFromCloud`、`planScheduleEchoed`、`isProcessingResult`、未知字段/过滤器判定 |
| `src/lib/life-api.js` | 能力位注释对齐 CLOUD-10；重导出计划字段助手；保留解绑 API |
| `src/pages/life/index.vue` | 云端/本机均可填时间与重要；保存按回显判定 schedule；心情/计划 202 不成功 toast |
| `src/pages/followups/index.vue` | 同上计划表单与写入回显 |
| `src/pages/interviews/index.vue` | 加入计划后刷新关联；解绑用复盘版本；404 不粘贴禁用能力位 |
| `src/pages/stories/index.vue` | （既有）服务端搜索/分类探测 |
| `src/pages/data/index.vue` | 导出文案含计划时间/重要与习惯近 7 日打卡明细 |
| `src/pages/home/index.vue` | （既有）今日心情本机 + 云端枚举尝试 |
| `src/lib/privacy-guide.js` | 心情枚举+日记默认云端可选手动本机；生活计划/习惯同口径 |
| `src/components/LocalSaveSwitch.vue` | （既有）心情枚举语义 label/hint；本卡未改外观 |
| `tests/wxapp-life-api-cloud11.test.js` | **可复核** CLOUD-11 计划字段/processing 助手单测（根目录 `tests/`，随 `npm test` 运行） |

## D-CLOUD07-01 证据补强（2026-12-04 续领）

QA 曾记「声称 `tests/wxapp-life-api-cloud11.test.js` 不存在 / 50/50 不可复核」。本轮在仓库根目录核实：

| 命令 | 可观察结果 |
| --- | --- |
| `Test-Path tests/wxapp-life-api-cloud11.test.js` | `True`（路径：`D:\project\gap\uniapp\tests\wxapp-life-api-cloud11.test.js`） |
| `node --test tests/wxapp-life-api-cloud11.test.js` | **5/5 通过**（planToCloudBody 默认/回退、planFromCloud、planScheduleEchoed、processing/未知字段） |
| `npm test`（根目录 `package.json` → `node --test tests/*.test.js`） | **58/58 通过**（含上述 5 项 + mood/cloud-12 等） |

请测试角色按上表复测后关闭 **D-CLOUD07-01**。本轮**未修改**页面组件外观。

## 自测清单

### 本轮已跑自动化

| 场景 | 结果 |
| --- | --- |
| `node --test tests/wxapp-life-api-cloud11.test.js` | **5/5 通过** |
| `npm test` | **58/58 通过** |
| `npm run build:mp-weixin`（此前交付轮次） | 退出码 0，产物 `wxapp/dist/build/mp-weixin` |

### 需登录 + 本地 Nest 的联调（仍未验证）

- [ ] 心情七日格与云端枚举/日记一致；默认云端、可选本机
- [ ] 保存心情 Toast 分源；窗口外须本机；`FEATURE_DISABLED` 横幅
- [ ] 计划时间/重要回显与 `IMPORTANT_LIMIT_EXCEEDED`
- [ ] 面试搜索/解绑；经历搜索；导出范围文案
- [ ] 断网/202 不误报成功

## 未在本机验证

- 微信开发者工具 / 真机与窄屏
- 有会话 Nest 成功路径
- 正式发布与生产门禁（M4）
