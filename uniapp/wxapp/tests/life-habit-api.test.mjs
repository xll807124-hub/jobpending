import test from 'node:test'
import assert from 'node:assert/strict'
import { habitFromCloud, habitToCloudBody } from '../src/lib/life-habit-fields.js'

test('habitFromCloud maps CLOUD-06/14 habit fields including icon and recent checks', () => {
  const mapped = habitFromCloud({
    id: 'h1',
    title: '好好喝水',
    goal: '记得给自己倒杯水',
    template_id: 'water',
    icon: 'PlanDroplets',
    last_checked_day: '2026-12-04',
    recent_checked_days: ['2026-12-02', '2026-12-04'],
    version: 3,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-04T00:00:00.000Z',
  })
  assert.equal(mapped.id, 'h1')
  assert.equal(mapped.templateId, 'water')
  assert.equal(mapped.template_id, 'water')
  assert.equal(mapped.icon, 'PlanDroplets')
  assert.deepEqual(mapped.logs, ['2026-12-02', '2026-12-04'])
  assert.equal(mapped.lastChecked, '2026-12-04')
  assert.equal(mapped.source, 'cloud')
})

test('habitFromCloud normalizes unknown or legacy icons', () => {
  assert.equal(habitFromCloud({ id: 'a', title: 'x', icon: 'Sun' }).icon, 'PlanSun')
  assert.equal(habitFromCloud({ id: 'b', title: 'y', icon: 'not-real' }).icon, 'ToolHeart')
  assert.equal(habitFromCloud({ id: 'c', title: 'z' }).icon, 'ToolHeart')
})

test('habitToCloudBody sends icon and omits null optional fields for mp-weixin', () => {
  assert.deepEqual(habitToCloudBody({
    title: ' 动一动 ',
    goal: ' 轻松运动 20 分钟 ',
    icon: 'PlanFootprints',
    templateId: 'move',
  }), {
    title: '动一动',
    goal: '轻松运动 20 分钟',
    template_id: 'move',
    icon: 'PlanFootprints',
  })

  assert.deepEqual(habitToCloudBody({
    title: '自定义',
    goal: '散步',
    icon: 'Sparkles',
  }), {
    title: '自定义',
    goal: '散步',
    icon: 'Sparkles',
  })
})
