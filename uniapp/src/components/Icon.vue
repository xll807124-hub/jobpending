<script setup>
import { computed } from 'vue'
import { Home, Grid2X2, CalendarDays, UserRound, Sprout, ArrowUpRight, ChevronRight, ChevronLeft, Plus, X, Check, Ellipsis, Search, Bell, Settings2, BriefcaseBusiness, MessagesSquare, Layers3, BookOpen, Wallet, ReceiptText, ListTodo, Heart, Smile, Footprints, Droplets, Moon, Sun, Coffee, ArrowDownLeft, Pencil, Trash2, Copy, Download, ShieldCheck, RotateCcw, LogOut, CheckCheck, CircleHelp, Leaf, HeartHandshake, Mail, Eye, EyeOff, Circle, SlidersHorizontal, Menu } from 'lucide-vue-next'
const props = defineProps({ name: String, size: { default: 20 } })
const icons = { Home, Grid2X2, CalendarDays, UserRound, Sprout, ArrowUpRight, ChevronRight, ChevronLeft, Plus, X, Check, Ellipsis, Search, Bell, Settings2, BriefcaseBusiness, MessagesSquare, Layers3, BookOpen, Wallet, ReceiptText, ListTodo, Heart, Smile, Footprints, Droplets, Moon, Sun, Coffee, ArrowDownLeft, Pencil, Trash2, Copy, Download, ShieldCheck, RotateCcw, LogOut, CheckCheck, CircleHelp, Leaf, HeartHandshake, Mail, Eye, EyeOff, Circle, SlidersHorizontal, Menu }
const localIcons = import.meta.glob('../../wxapp/src/static/icons/iconfont/*.svg', { query: '?raw', import: 'default', eager: true })
const iconfontNames = { Home: 'home', CalendarDays: 'calendar', UserRound: 'user', Sprout: 'leaves', Leaf: 'leaves', ChevronRight: 'chevronRight', ChevronLeft: 'chevronLeft', Plus: 'plus', X: 'close', Check: 'check', Search: 'search', Bell: 'bell', BriefcaseBusiness: 'briefcase', ListTodo: 'plan', Footprints: 'move', Droplets: 'water', Moon: 'moon', Sun: 'sun', Coffee: 'water', Pencil: 'pencil', Trash2: 'trash', Download: 'download', ShieldCheck: 'shield', Wallet: 'wallet' }
const iconfontSource = computed(() => {
  const file = iconfontNames[props.name]
  const svg = file && localIcons[`../../wxapp/src/static/icons/iconfont/${file}.svg`]
  return svg ? `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg.replace(/currentColor/g, '#638773'))}` : ''
})
</script>
<template><img v-if="iconfontSource" class="iconfont-image" :src="iconfontSource" :width="size" :height="size" alt="" aria-hidden="true" /><component v-else :is="icons[name] || icons.Leaf" :size="size" :stroke-width="1.65" aria-hidden="true" /></template>
<style scoped>.iconfont-image{display:inline-block;flex-shrink:0;vertical-align:middle;object-fit:contain}</style>
