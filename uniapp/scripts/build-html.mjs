import { build } from 'vite'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
await build({ root })
let html = await readFile(resolve(root, 'dist/index.html'), 'utf8')
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/g)]
for (const match of scripts) {
  const code = await readFile(resolve(root, 'dist', match[1].replace(/^\//, '')), 'utf8')
  html = html.replace(match[0], () => `<script type="module">\n${code.replace(/<\/script/gi, '<\\/script')}\n</script>`)
}
const styles = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"[^>]*>/g)]
for (const match of styles) {
  const css = await readFile(resolve(root, 'dist', match[1].replace(/^\//, '')), 'utf8')
  html = html.replace(match[0], () => `<style>\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`)
}
html = html.replace('<div id="app"></div>', '<div id="app"></div><noscript>请使用启用 JavaScript 的浏览器打开「空档期」演示。</noscript>')
if (/<(?:script|link)\b[^>]*(?:src|href)="\/?assets\//i.test(html)) throw new Error('存在尚未打包的资源')
const output = resolve(root, 'delivery/空档期-可交互演示.html')
await mkdir(dirname(output), { recursive: true })
await writeFile(output, html, 'utf8')
console.log(`独立 HTML 已生成：${output}（${(Buffer.byteLength(html) / 1024).toFixed(1)} KB）`)
