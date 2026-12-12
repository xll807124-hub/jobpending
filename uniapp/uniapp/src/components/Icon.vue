<script setup>
import { Home, Grid2X2, CalendarDays, UserRound, Sprout, ArrowUpRight, ChevronRight, ChevronLeft, Plus, X, Check, Ellipsis, Search, Bell, Settings2, BriefcaseBusiness, MessagesSquare, Layers3, BookOpen, Wallet, ReceiptText, ListTodo, Heart, Smile, Footprints, Droplets, Moon, Sun, Coffee, ArrowDownLeft, Pencil, Trash2, Copy, Download, ShieldCheck, RotateCcw, LogOut, CheckCheck, CircleHelp, Leaf, HeartHandshake, Mail, Eye, EyeOff, Circle, SlidersHorizontal, Menu } from 'lucide-vue-next'
import trashSvg from '../assets/trash.svg?raw'
defineProps({ name: String, size: { default: 20 } })
const icons = { Home, Grid2X2, CalendarDays, UserRound, Sprout, ArrowUpRight, ChevronRight, ChevronLeft, Plus, X, Check, Ellipsis, Search, Bell, Settings2, BriefcaseBusiness, MessagesSquare, Layers3, BookOpen, Wallet, ReceiptText, ListTodo, Heart, Smile, Footprints, Droplets, Moon, Sun, Coffee, ArrowDownLeft, Pencil, Trash2, Copy, Download, ShieldCheck, RotateCcw, LogOut, CheckCheck, CircleHelp, Leaf, HeartHandshake, Mail, Eye, EyeOff, Circle, SlidersHorizontal, Menu }
const trashSource = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(trashSvg)}`
</script>
<template><img v-if="name === 'Trash2'" :src="trashSource" :width="size" :height="size" alt="" aria-hidden="true" /><component v-else :is="icons[name] || icons.Leaf" :size="size" :stroke-width="1.65" aria-hidden="true" /></template>
