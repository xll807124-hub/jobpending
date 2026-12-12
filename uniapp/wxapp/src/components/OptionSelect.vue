<script setup>
import { computed, ref } from 'vue'

defineOptions({
  virtualHost: true,
  options: {
    virtualHost: true,
    styleIsolation: 'shared',
  },
})

const props = defineProps({
  modelValue: { type: String, default: '' },
  options: { type: Array, required: true },
  ariaLabel: { type: String, default: '请选择' },
  placeholder: { type: String, default: '请选择' },
})
const emit = defineEmits(['update:modelValue'])
const open = ref(false)
const label = computed(() => {
  const found = props.options.find(item => item[0] === props.modelValue)
  return found ? found[1] : props.placeholder
})

function toggle() {
  open.value = !open.value
}

function close() {
  open.value = false
}

function choose(code) {
  emit('update:modelValue', code)
  open.value = false
}
</script>

<template>
  <view class="option-select" :class="{ 'is-open': open }">
    <view v-if="open" class="option-mask" @tap.stop="close" />
    <button
      class="option-trigger"
      :aria-label="ariaLabel"
      :aria-expanded="open"
      @tap.stop="toggle"
    >
      <text class="option-value" :class="{ empty: !options.some(item => item[0] === modelValue) && modelValue === '' && placeholder }">{{ label }}</text>
      <text class="option-caret">{{ open ? '▴' : '▾' }}</text>
    </button>
    <view v-if="open" class="option-list" role="listbox" :aria-label="ariaLabel + '选项'" @tap.stop>
      <button
        v-for="[code, text] in options"
        :key="String(code)"
        class="option-item"
        :class="{ active: modelValue === code }"
        role="option"
        :aria-selected="modelValue === code"
        @tap="choose(code)"
      >{{ text }}</button>
    </view>
  </view>
</template>

<style scoped>
.option-select{position:relative;display:block;box-sizing:border-box;flex:1 1 auto;width:100%;min-width:0;z-index:auto}
.option-select.is-open{z-index:80}
/* 微信小程序 transparent fixed 遮罩会画成白底，盖住下方表单；改用极浅半透明 */
.option-mask{position:fixed;top:0;right:0;bottom:0;left:0;z-index:1;background:rgba(37,53,28,0.14)}
.option-trigger{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:16rpx;box-sizing:border-box;width:100%;min-height:75rpx;margin:0;padding:14rpx 20rpx;border:2rpx solid #dfe6dc;border-radius:16rpx;background:#fff;background-color:#fff;color:#34463b;text-align:left;font-size:26rpx;line-height:1.35}
.option-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.option-value.empty{color:#9aa69a}
.option-caret{flex:0 0 auto;color:#8a9680;font-size:22rpx;line-height:1}
.option-list{position:absolute;top:calc(100% + 8rpx);left:0;right:0;z-index:3;box-sizing:border-box;max-height:420rpx;overflow:auto;border:2rpx solid #dfe5d7;border-radius:14rpx;background:#fff;box-shadow:0 12rpx 36rpx #25351c22}
.option-item{display:block;width:100%;margin:0;padding:20rpx 22rpx;border:0;border-bottom:2rpx solid #eef1e8;border-radius:0;background:transparent;color:#46513f;text-align:left;font-size:26rpx;line-height:1.4}
.option-item:last-child{border-bottom:0}
.option-item.active{background:#eef4ea;color:#4f8061;font-weight:600}
.option-trigger::after,.option-item::after{border:0}
</style>
