/**
 * 定时取数的槽位逻辑回归测试。
 *
 * 这一层的错误（周末照跑、休眠后连补三轮、9:30 被解析成 25:30）
 * 真机复现要等时间流逝，必须用假时钟断言纯函数。
 *
 * 跑法：node --experimental-strip-types test/scheduler.test.mts
 */
import assert from 'node:assert/strict'
import { dateKey, isWorkday, nextRunAt, pickDueSlots, slotMinutes } from '../src/scheduler.ts'
import { normalizeTimes, resolveConfig, DEFAULT_REFRESH_TIMES } from '../src/config.ts'

/* ── normalizeTimes：格式 / 归一 / 去重 / 排序 / 严格拒绝 ─────────────────── */

{
  const r = normalizeTimes(['9:30', '12:00', '16:00'])
  assert.equal(r.ok, true)
  if (r.ok) assert.deepEqual(r.times, ['09:30', '12:00', '16:00'], '9:30 应补零成 09:30')
}

{
  const r = normalizeTimes(['16:00', '09:30', '09:30', '12:00'])
  assert.equal(r.ok, true)
  if (r.ok) assert.deepEqual(r.times, ['09:30', '12:00', '16:00'], '应去重并升序')
}

{
  const r = normalizeTimes([])
  assert.equal(r.ok, true, '空数组合法 = 关闭自动取数')
  if (r.ok) assert.deepEqual(r.times, [])
}

{
  const r = normalizeTimes(['25:00'])
  assert.equal(r.ok, false, '25:00 必须被拒')
}

{
  const r = normalizeTimes(['09:60'])
  assert.equal(r.ok, false, '09:60 必须被拒')
}

{
  const r = normalizeTimes(['abc'])
  assert.equal(r.ok, false)
  if (!r.ok) assert.match(r.error, /abc/, '错误信息要指出哪一项错了')
}

{
  const r = normalizeTimes(['09:30', 'bad'])
  assert.equal(r.ok, false, '一项不合法整体拒绝（严格模式）')
}

{
  assert.equal(normalizeTimes('09:30').ok, false, '非数组必须被拒')
}

/* ── slotMinutes / dateKey / isWorkday ──────────────────────────────────── */

{
  assert.equal(slotMinutes('09:30'), 9 * 60 + 30)
  assert.equal(slotMinutes('00:00'), 0)
  assert.equal(slotMinutes('23:59'), 23 * 60 + 59)
}

{
  // 2026-11-29 是周日、11-30 是周一（与真实日历一致）。
  assert.equal(dateKey(new Date(2026, 10, 29, 23, 59)), '2026-11-29')
  assert.equal(isWorkday(new Date(2026, 10, 29)), false, '周日不是工作日')
  assert.equal(isWorkday(new Date(2026, 10, 30)), true, '周一是工作日')
  assert.equal(isWorkday(new Date(2026, 11, 5)), false, '周六不是工作日')
  assert.equal(isWorkday(new Date(2026, 11, 4)), true, '周五是工作日')
}

/* ── pickDueSlots：到点触发、当天不重复 ──────────────────────────────────── */

{
  const times = ['09:30', '12:00', '16:00']
  const now = new Date(2026, 10, 30, 12, 5) // 周一 12:05
  const due = pickDueSlots(times, now, new Set())
  assert.deepEqual(due, ['09:30', '12:00'], '到点的槽都算 due（休眠补跑一轮的场景）')
}

{
  const times = ['09:30', '12:00', '16:00']
  const now = new Date(2026, 10, 30, 12, 5)
  const due = pickDueSlots(times, now, new Set(['09:30']))
  assert.deepEqual(due, ['12:00'], '已处理的槽不再 due')
}

{
  const times = ['09:30', '12:00', '16:00']
  const now = new Date(2026, 10, 30, 9, 29)
  assert.deepEqual(pickDueSlots(times, now, new Set()), [], '没到点不触发')
}

{
  const times = ['09:30']
  const now = new Date(2026, 10, 30, 9, 30)
  assert.deepEqual(pickDueSlots(times, now, new Set()), ['09:30'], '整点分钟即触发（9:30:00 起算）')
}

/* ── nextRunAt：同日 / 跨天 / 跳过周末 ───────────────────────────────────── */

{
  const times = ['09:30', '12:00', '16:00']
  const now = new Date(2026, 10, 30, 10, 0) // 周一 10:00
  const next = nextRunAt(times, true, now)
  assert.equal(next, new Date(2026, 10, 30, 12, 0).toISOString(), '当天取下一个槽')
}

{
  const times = ['09:30', '12:00', '16:00']
  const now = new Date(2026, 10, 30, 17, 0) // 周一 17:00，槽全过
  const next = nextRunAt(times, true, now)
  assert.equal(next, new Date(2026, 11, 1, 9, 30).toISOString(), '取下一个工作日（周二）的首个槽')
}

{
  const times = ['09:30']
  const now = new Date(2026, 11, 4, 18, 0) // 周五 18:00
  const next = nextRunAt(times, true, now)
  assert.equal(next, new Date(2026, 11, 7, 9, 30).toISOString(), '仅工作日：周五之后跳过周末到周一')
}

{
  const times = ['09:30']
  const now = new Date(2026, 11, 4, 18, 0) // 周五 18:00
  const next = nextRunAt(times, false, now)
  assert.equal(next, new Date(2026, 11, 5, 9, 30).toISOString(), '含周末：周六照跑')
}

{
  assert.equal(nextRunAt([], true, new Date()), null, '空时段 = 关闭，没有下次')
}

/* ── resolveConfig 的 refresh 默认值 ────────────────────────────────────── */

{
  const r = resolveConfig({})
  assert.deepEqual(r.refresh.times, [...DEFAULT_REFRESH_TIMES])
  assert.equal(r.refresh.weekdaysOnly, true, '默认仅工作日')
  assert.equal(r.refresh.provided, false)
}

{
  const r = resolveConfig({ refresh: { schedule: ['8:00'], weekdaysOnly: false } })
  assert.deepEqual(r.refresh.times, ['08:00'])
  assert.equal(r.refresh.weekdaysOnly, false)
  assert.equal(r.refresh.provided, true)
}

{
  // 非法时段回落默认值（不抛错——装完必须能启动）。
  const r = resolveConfig({ refresh: { schedule: ['25:00'] } })
  assert.deepEqual(r.refresh.times, [...DEFAULT_REFRESH_TIMES])
  assert.equal(r.refresh.provided, true)
}

console.log('scheduler.test.mts 全部通过')
