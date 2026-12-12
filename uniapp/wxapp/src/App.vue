<script>
import { guardCurrentPage, installAuthGuard } from './lib/auth-guard.js'
import { recordReminderEntry } from './lib/reminder-landing.js'

export default {
  onLaunch() {
    installAuthGuard()
    // #ifdef APP-PLUS
    // 安卓 WebView 触控与绘制更跟手：关掉弹性滚动并尽快结束启动等待
    try {
      const webview = plus.webview.currentWebview?.()
      if (webview && typeof webview.setStyle === 'function') {
        webview.setStyle({ bounce: 'none', popGesture: 'none' })
      }
    } catch (_) { /* ignore */ }
    // #endif
  },
  onShow(options) {
    recordReminderEntry(options)
    guardCurrentPage()
  },
}
</script>

<style>
@import './styles/demo.css';
</style>
