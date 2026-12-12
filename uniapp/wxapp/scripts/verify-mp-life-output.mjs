import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const base = resolve(root, 'dist', 'dev', 'mp-weixin', 'pages', 'life', 'index')
const wxml = readFileSync(`${base}.wxml`, 'utf8')
const js = readFileSync(`${base}.js`, 'utf8')
const wxss = readFileSync(`${base}.wxss`, 'utf8')
const start = wxml.indexOf('habit-modal-backdrop')
const end = wxml.indexOf('habit-modal-backdrop', start + 1)
const modal = wxml.slice(start, end < 0 ? undefined : end)

function requireMatch(value, pattern, message) {
  const match = value.match(pattern)
  if (!match) throw new Error(message)
  return match[1]
}

function expressionFor(key) {
  const match = js.match(new RegExp(`^\\s*${key}:\\s*([^\\n]+)`, 'm'))
  return match?.[1] || ''
}

if (start < 0) throw new Error('Habit dialog missing from generated WXML')
if (/^habit-modal-backdrop[^>]*bindtap=/.test(modal)) {
  throw new Error('Old dialog close binding remains on the backdrop')
}
if (!/habit-modal-mask[^>]*bindtap=/.test(modal)) {
  throw new Error('Separate outside mask is missing its close binding')
}
if (/class="habit-modal [^>]*catchtap=/.test(modal)) {
  throw new Error('Dialog still catches taps from its buttons')
}

const titleKey = requireMatch(modal, /habit-modal-head[^>]*><text[^>]*>\{\{([^}]+)\}\}/, 'Habit title binding missing')
const iconsKey = requireMatch(modal, /habit-icon-grid[^>]*><button wx:for="\{\{([^}]+)\}\}/, 'Habit icon loop missing')
const saveKey = requireMatch(modal, /class="habit-save[^>]*bindtap="\{\{([^}]+)\}\}/, 'Habit save button binding missing')
const inputKeys = [...modal.matchAll(/<input class="habit-modal-input[^>]*value="\{\{([^}]+)\}\}"/g)].map(match => match[1])
if (!expressionFor(titleKey).includes('habitEditId.value ?')) {
  throw new Error(`Habit title binding ${titleKey} maps to stale JS data`)
}
if (!expressionFor(iconsKey).includes('domain.habitIconOptions')) {
  throw new Error(`Habit icon binding ${iconsKey} maps to stale JS data`)
}
if (!expressionFor(saveKey).includes('saveHabit')) {
  throw new Error(`Habit save binding ${saveKey} maps to stale JS data`)
}
if (inputKeys.length !== 2 || !expressionFor(inputKeys[0]).includes('habitTitle.value') || !expressionFor(inputKeys[1]).includes('habitGoal.value')) {
  throw new Error('Habit input bindings map to stale JS data')
}
if (!/\.habit-icon-grid[^}]*display: flex/.test(wxss)) {
  throw new Error('Habit icon layout is not using flex')
}
console.log('Habit WXML, JS, and WXSS bindings are consistent; icon choices and outside mask are present.')
