// 手动运行：从 iconfont 公开图标库选取图标并生成小程序可用的本地 PNG。
// 运行前请核对作者授权；此脚本不属于构建流程。
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const root = resolve('wxapp/src/static/icons')
const collections = [
  { id: 43240, icons: {
    home: '首页_home', calendar: '日历_calendar', user: '我的_me',
    search: '搜索_search', plus: '加_plus', pencil: '编辑_editor',
    plan: '计划_plan', download: '下载2_download-two',
    data: '文件柜_file-cabinet', shield: '权限_permissions',
    bell: '提醒_remind', wallet: '钱包_wallet',
    info: '信息_info', check: '提示_tips', star: '星星_star',
  } },
  { id: 51731, icons: {
    briefcase: 'Clothing_公文包_briefcase_linear',
    move: 'Abstract_右运行_right-run', water: 'hardware_咖啡杯_cup',
    moon: 'weather_月亮_moon', sun: 'weather_太阳_sun',
    chevronLeft: 'Edit_上一步_back_linear', chevronRight: 'Edit_下一步_next_linear',
    close: 'Symbol identification_关闭_close_linear', leaves: 'Abstract_四片叶子_four-leaves',
    editCard: 'Edit_编辑_edit_linear', trash: 'Edit_删除_delete-one_linear',
  } },
]
const selected = new Map()
const authors = new Map()
for (const collection of collections) {
  const response = await fetch(`https://www.iconfont.cn/api/collection/detail.json?id=${collection.id}`)
  if (!response.ok) throw new Error(`iconfont ${collection.id}: HTTP ${response.status}`)
  const payload = await response.json()
  if (payload.code !== 200) throw new Error(`iconfont ${collection.id}: ${payload.message || payload.code}`)
  authors.set(collection.id, payload.data.creator?.nickname || '未知')
  for (const [file, name] of Object.entries(collection.icons)) {
    const icon = payload.data.icons.find(item => item.name === name)
    if (!icon) throw new Error(`${collection.id} 缺少 ${name}`)
    if (!/^<svg\b[\s\S]*<\/svg>$/.test(icon.show_svg) || /<script|foreignObject|href=|url\(/i.test(icon.show_svg)) throw new Error(`${name} 含不支持的 SVG 内容`)
    selected.set(file, { svg: icon.show_svg, id: icon.id, collection: collection.id, name })
  }
}

await mkdir(resolve(root, 'iconfont'), { recursive: true })
await mkdir(resolve(root, 'tab'), { recursive: true })
const browser = await chromium.launch({ executablePath: process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined })
try {
  const page = await browser.newPage({ viewport: { width: 81, height: 81 }, deviceScaleFactor: 1 })
  for (const [file, icon] of selected) {
    const svg = icon.svg.replace(/fill="#000000"/gi, 'fill="currentColor"').replace(/<svg\b[^>]*>/, match => match.replace(/class="[^"]*"|style="[^"]*"/g, '').replace('<svg', '<svg fill="currentColor"'))
    await writeFile(resolve(root, 'iconfont', `${file}.svg`), svg, 'utf8')
    for (const [suffix, color] of [['', '#929c93'], ['-active', '#638773']]) {
      const source = svg.replace(/currentColor/g, color)
      const data = `data:image/svg+xml,${encodeURIComponent(source)}`
      await page.setContent(`<style>html,body{margin:0;width:81px;height:81px;background:transparent}img{display:block;width:61px;height:61px;margin:10px}</style><img src="${data}">`)
      const destination = ['home', 'briefcase', 'calendar', 'user'].includes(file)
        ? resolve(root, 'tab', `${file}${suffix}.png`)
        : resolve(root, 'iconfont', `${file}${suffix}.png`)
      await page.screenshot({ path: destination, omitBackground: true })
    }
  }
} finally { await browser.close() }
const provenance = [...selected].map(([file, icon]) => `| ${file} | ${icon.name} | ${icon.collection} | ${icon.id} |`).join('\n')
await writeFile(resolve(root, 'iconfont', 'SOURCES.md'), `# iconfont 图标来源\n\n| 文件 | 图标名称 | 图标库 ID | 图标 ID |\n| --- | --- | --- | --- |\n${provenance}\n\n- [线性图标库](https://www.iconfont.cn/collections/detail?cid=43240)，页面作者：${authors.get(43240)}。\n- [迈鼎icon](https://www.iconfont.cn/collections/detail?cid=51731)，页面作者：${authors.get(51731)}。\n\n两个图标库的公开详情未填写明确授权字段。正式商用或上架前须核实相应作者授权并留存凭据。\n`, 'utf8')
console.log(`生成 ${selected.size} 个 SVG 和本地 PNG 图标`)
