# CLOUD-06 前端本地交付与自测

范围：`wxapp/` 生活工具云端默认保存 +「保存在本机」开关；习惯近 7 日；生活导出/导入；首页心情云端尝试。

## 已实现页面

| 页面 | 要点 |
| --- | --- |
| `pages/stories/index.vue` | 既有范本：LocalSaveSwitch、mergeById、分页 5、二次触底、source 标签 |
| `pages/skills/index.vue` | 云端 list/create/update/complete/delete；PATCH 不含 progress |
| `pages/interviews/index.vue` | day↔date；FEATURE_DISABLED；删除勾选关联生活计划；加入生活计划 |
| `pages/life/index.vue` | 计划按日分页合并；习惯 merge + 7 日 UI；心情 note/credit 本机，今日枚举试云端 |
| `pages/followups/index.vue` | 计划/习惯/本周学习云端路径；求职动作不变 |
| `pages/data/index.vue` | 导出生活记录；从本机导入预览/提交 |
| `pages/home/index.vue` | chooseMood 本机必写 + 登录后 setMood/clearMood |

## 自测清单（需登录 + 本地后端）

- [ ] 技能：云端新建进度为 0；「完成一次」递增；编辑不改 progress；本机开关可写进度；触底加载更多；删除 202 轮询
- [ ] 面试复盘：保存 body 含 day；FEATURE_DISABLED 出现横幅并可改本机；删除默认不删关联计划；勾选后删除关联；云端加入生活计划
- [ ] 生活计划：默认云端；time/important 仅本机可见；按日列表分页；完成切换带 version
- [ ] 习惯：7 日格子来自 `recent_checked_days`；打卡/取消云端；本机习惯仍可打卡
- [ ] 心情日记：文字仅本机；今日枚举试云端；FEATURE_DISABLED 横幅；首页同步本机+云端尝试
- [ ] 计划页：生活事项/习惯磁贴/本周学习云端与本机合并；求职动作完成/改期仍可用
- [ ] 数据管理：生活导出文案不含本机手动记录；导入不含 moods/interviews；预览统计可读
- [ ] 未登录：云端写入提示登录或本机；本机路径仍可用
- [ ] 切号/清会话：生活相关会话草稿被清空（`save-state` LIFE_SESSION_KEYS）

## 未在本机验证

- 微信开发者工具 / 真机完整联调
- `npm run build:mp-weixin` / `build:app-plus` 产物验收
- 后端 FEATURE_DISABLED 真实开关场景
- 生活导出 Excel 打开与导入大批量边界

## 相关文档

- 前端能力说明：`wxapp/README.md`
- 后端习惯近 7 日：`D:\project\gap\backend\CLOUD-06习惯近7日打卡说明.md`
