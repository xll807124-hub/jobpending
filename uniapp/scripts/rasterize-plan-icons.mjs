import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const out = resolve('wxapp/src/static/icons/plan')
const strokeIcons = {
  footprints: '<path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/><path d="M16 17h4"/><path d="M4 13h4"/>',
  droplets: '<path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"/><path d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
}

await mkdir(out, { recursive: true })
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 80, height: 80 }, deviceScaleFactor: 2 })
  const pencilSvg = await readFile(resolve(out, 'pencil.svg'), 'utf8')
  await page.setContent(`<style>body{margin:0;background:transparent}svg{width:80px;height:80px}</style>${pencilSvg}`)
  await page.locator('svg').screenshot({ path: resolve(out, 'pencil.png'), omitBackground: true })

  for (const [name, markup] of Object.entries(strokeIcons)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="#71896b" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${markup}</svg>`
    await writeFile(resolve(out, `${name}.svg`), svg)
    await page.setContent(`<style>body{margin:0;background:transparent}</style>${svg}`)
    await page.locator('svg').screenshot({ path: resolve(out, `${name}.png`), omitBackground: true })
  }
} finally {
  await browser.close()
}
