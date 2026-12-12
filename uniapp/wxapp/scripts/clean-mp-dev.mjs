import { rmSync } from 'node:fs'
import { dirname, resolve, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// The watch build can leave older WXML next to newer JS. Their short data
// bindings then disagree, showing handler IDs as text and hiding options.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = resolve(root, 'dist', 'dev', 'mp-weixin')
const expected = join(root, 'dist', 'dev') + sep
if (!output.startsWith(expected) || output === root || !output.endsWith(`${sep}mp-weixin`)) {
  throw new Error(`Refusing to clear unexpected output path: ${output}`)
}
rmSync(output, { recursive: true, force: true })
console.log(`Cleared stale mini program dev output: ${output}`)
