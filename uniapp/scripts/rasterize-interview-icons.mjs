import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const directory = resolve('wxapp/src/static/icons/interview')
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 80, height: 80 }, deviceScaleFactor: 2 })
  for (const name of ['trash', 'edit']) {
    const svg = await readFile(resolve(directory, `${name}.svg`), 'utf8')
    await page.setContent(`<style>body{margin:0;background:transparent}svg{width:80px;height:80px}</style>${svg}`)
    await page.locator('svg').screenshot({ path: resolve(directory, `${name}.png`), omitBackground: true })
  }
} finally {
  await browser.close()
}
