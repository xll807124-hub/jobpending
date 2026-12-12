# 小程序与 App 图标

本目录已改用从 [iconfont](https://www.iconfont.cn/search/index?searchType=icon&page=1&fromCollection=-1) 挑选的线性图标。`tab/` 存放微信小程序原生 tabBar 要求的本地 PNG，普通页面通过 `src/components/Icon.vue` 使用 `iconfont/` 中的本地 PNG；不依赖在线字体或运行时请求。SVG 原件和具体图标 ID 记录在 [iconfont/SOURCES.md](iconfont/SOURCES.md)。

`toolbox/` 存放用户提供的七个工具箱图标 SVG 及其本地 PNG。公文包、对话、图层、书本、待办和爱心采用用户给出的 Lucide 路径，心情图标采用用户给出的 SVG 路径；运行 `node scripts/rasterize-toolbox-icons.mjs` 可重新生成。正式使用前仍需核对相应图标的授权。

首页窗景和太阳图使用 `quiet-scene-home.png`、`sun-home.png`，由同目录的 SVG 原件通过根目录 `scripts/rasterize-home-assets.mjs` 生成，供微信小程序离线显示。
首页问候语在傍晚和夜间分别使用 `sunset-home.png`、`moon-home.png`，由对应 SVG 通过同一脚本生成。

首页“今天的小小进展”的“今日计划”和“求职进度”使用用户提供的 Lucide SVG 轮廓，分别保存为 `home-list-todo.svg` 和 `home-briefcase-business.svg`。运行根目录 `node scripts/rasterize-home-metric-icons.mjs` 生成同名 PNG，供小程序离线显示。
“本周新增”和“本周有进展”使用用户提供的 SVG 图形，分别保存为 `home-new-this-week.svg` 和 `home-updated-this-week.svg`，由同一脚本生成 PNG。
健康习惯页的关爱与编辑图标取自用户提供的离线 HTML，SVG 原件为 `habit-heart-handshake.svg`、`habit-pencil.svg`；运行根目录 `node scripts/rasterize-habit-icons.mjs` 生成对应 PNG。

计划页今日事项的编辑图标及“照顾自己”中的动一动、好好喝水、去户外图标使用用户提供的 Lucide SVG 路径。原件与 PNG 位于 `plan/`；运行根目录 `node scripts/rasterize-plan-icons.mjs` 可重新生成。

视觉规范：默认灰 `#929c93`，选中或强调绿 `#638773`；tabBar 图标为 81×81 透明 PNG，实际图形留 10px 边距。新增图标应保持单色线性风格，并同时检查微信小程序与 App 构建。

`tab/toolbox.png` 与 `tab/toolbox-active.png` 是本项目绘制的四格工具箱图标，分别使用默认灰和强调绿。

所有页面的垃圾桶图标统一使用用户提供的红色 `iconfont/trash.svg`，运行 `node scripts/rasterize-trash-icon.mjs` 可重新生成小程序使用的 PNG。面试复盘和完整经历也复用此图标。
`interview/` 存放用户提供的面试复盘详情编辑 SVG 及其 PNG；运行 `node scripts/rasterize-interview-icons.mjs` 可重新生成 PNG。
`stories/` 存放用户提供的完整经历复制与编辑 SVG，以及供小程序使用的 PNG；运行 `node scripts/rasterize-story-icons.mjs` 可重新生成 PNG。

图标库的公开详情没有填写明确授权字段。**正式商用或上架前，须核对作者对所选图标的授权范围并留存凭据。** 当前项目中的图标来源记录不能代替授权。
