import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defineConfig } from 'vite'
import uniModule from '@dcloudio/vite-plugin-uni'

const uni = uniModule.default || uniModule

/** WeChat DevTools filters async uni components unless ignoreDevUnusedFiles is false. */
function ensureMpWeixinDependencyAnalysis() {
  return {
    name: 'ensure-mp-weixin-ignore-dev-unused-files',
    closeBundle() {
      const platform = process.env.UNI_PLATFORM
      if (platform !== 'mp-weixin') return
      const outDir = join(process.env.UNI_OUTPUT_DIR || join('dist', process.env.NODE_ENV === 'production' ? 'build' : 'dev', 'mp-weixin'))
      if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
      for (const name of ['project.config.json', 'project.private.config.json']) {
        const path = join(outDir, name)
        let data = {}
        if (existsSync(path)) {
          try { data = JSON.parse(readFileSync(path, 'utf8')) } catch { data = {} }
        }
        data.setting = { ...(data.setting || {}), ignoreDevUnusedFiles: false }
        if (name === 'project.private.config.json' && data.setting.urlCheck === undefined) {
          data.setting.urlCheck = false
        }
        writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
      }
      // Some existing checkouts also open dist/dev as a WeChat project. Point
      // that wrapper at the current uni-app output instead of its old demo.
      if (process.env.NODE_ENV !== 'production' && outDir.endsWith(join('dev', 'mp-weixin'))) {
        const projectRoot = dirname(outDir)
        for (const name of ['project.config.json', 'project.private.config.json']) {
          const path = join(projectRoot, name)
          let data = {}
          if (existsSync(path)) {
            try { data = JSON.parse(readFileSync(path, 'utf8')) } catch { data = {} }
          }
          data.miniprogramRoot = 'mp-weixin/'
          data.projectname = '候职录'
          data.setting = { ...(data.setting || {}), urlCheck: false, ignoreDevUnusedFiles: false }
          writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
        }
      }
    },
  }
}

export default defineConfig({
  plugins: [uni(), ensureMpWeixinDependencyAnalysis()],
  server: { proxy: { '/v1': { target: 'http://127.0.0.1:3000', changeOrigin: true } } },
})
