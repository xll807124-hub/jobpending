import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const out = resolve('wxapp/src/static/icons/toolbox')
const paths = {
  briefcase: '<path d="M12 12h.01"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M22 13a18.15 18.15 0 0 1-20 0"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  messages: '<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  todo: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
}
const moodPath = 'M512 114.725926a407.703704 407.703704 0 1 1-407.703704 407.703704A407.893333 407.893333 0 0 1 512 114.725926z m0 56.888889a350.814815 350.814815 0 1 0 350.814815 350.814815A350.814815 350.814815 0 0 0 512 171.614815zM631.466667 606.814815a30.340741 30.340741 0 0 1 53.475555 28.823704 197.025185 197.025185 0 0 1-346.642963 0A30.340741 30.340741 0 1 1 391.585185 606.814815 142.032593 142.032593 0 0 0 512 682.666667a140.515556 140.515556 0 0 0 119.466667-75.851852zM369.777778 379.259259a47.407407 47.407407 0 1 1-47.407408 47.407408 47.407407 47.407407 0 0 1 47.407408-47.407408z m284.444444 0a47.407407 47.407407 0 1 1-47.407407 47.407408 47.407407 47.407407 0 0 1 47.407407-47.407408z'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 64, height: 64 }, deviceScaleFactor: 2 })
  for (const [name, markup] of Object.entries(paths)) {
    const color = ['todo', 'heart'].includes(name) ? '#9b86b4' : '#648268'
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${markup}</svg>`
    await writeFile(resolve(out, `${name}.svg`), svg)
    await page.setContent(`<style>body{margin:0;background:transparent}svg{width:64px;height:64px}</style>${svg}`)
    await page.locator('svg').screenshot({ path: resolve(out, `${name}.png`), omitBackground: true })
  }
  const mood = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 1024 1024"><path d="${moodPath}" fill="#9b86b4"/></svg>`
  await writeFile(resolve(out, 'mood.svg'), mood)
  await page.setContent(`<style>body{margin:0;background:transparent}svg{width:64px;height:64px}</style>${mood}`)
  await page.locator('svg').screenshot({ path: resolve(out, 'mood.png'), omitBackground: true })
} finally {
  await browser.close()
}
