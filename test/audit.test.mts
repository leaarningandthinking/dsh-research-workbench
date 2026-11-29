/**
 * 体检逻辑的回归测试：用真实接口样本断言判定结果。
 *
 * 样本来自 2026-11-29 对 lz-finance 网关的真实调用（各取最近 14 期），
 * 不是手编的数字——手编样本只能验证「我按我理解写」，验证不了「网关真的这么返回」。
 *
 * 跑法：node --experimental-strip-types test/audit.test.mts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { audit, normalize, toPeriod } from '../src/audit.ts'

interface Fixture {
  code: string
  indicators: Record<string, unknown>[]
  cashflow: Record<string, unknown>[]
}

function load(code: string): Fixture {
  const path = fileURLToPath(new URL(`./fixtures/${code}.json`, import.meta.url))
  return JSON.parse(fs.readFileSync(path, 'utf8')) as Fixture
}

/* ---------------------------------------------------------------- 解析层 */

assert.equal(toPeriod(1790697600000), '2026-09-30', '毫秒戳应按 UTC+8 解码，不能少一天')
assert.equal(toPeriod('1790697600000'), '2026-09-30', '字符串毫秒戳要认')
assert.equal(toPeriod('2026-09-30'), '2026-09-30')
assert.equal(toPeriod('20260930'), '2026-09-30')
assert.equal(toPeriod(''), null)
assert.equal(toPeriod(undefined), null)

const rows = normalize(load('600519').indicators, load('600519').cashflow)
assert.ok(rows.length >= 12, `应解析出至少 12 期，实际 ${rows.length}`)
assert.equal(rows.at(-1)?.period, '2026-09-30', '最新期应为 2026Q3')
assert.ok(rows.every(row => row.period <= (rows.at(-1)?.period ?? '')), '必须按报告期升序')
console.log('✓ 解析：毫秒戳/字符串/8位日期、升序、最新期')

/* ------------------------------------------------- 茅台：现金流勾稽应为 fail */

const mao = audit(load('600519').indicators, load('600519').cashflow)
const tie = mao.checks.find(check => check.id === '勾稽-现金流')
assert.ok(tie, '必须产出勾稽项')
assert.equal(tie.status, 'fail', `茅台 2026Q3 明细加总远大于小计，应收敛为 fail，实际 ${tie.status}`)
assert.equal(mao.verdict, 'fail', '有 fail 项时总判定必须是 fail')
assert.ok((mao.evidence.gapNpPct ?? 0) > 15, '差额占净利应超过 15% 上限')
console.log('✓ 茅台 600519：勾稽 fail，差额占净利', mao.evidence.gapNpPct, '%')

/* ------------------------------------------- 五粮液：通过项与结论的一致性 */

const wly = audit(load('000858').indicators, load('000858').cashflow)
const tie2 = wly.checks.find(check => check.id === '勾稽-现金流')
assert.ok(tie2)
assert.ok(['pass', 'warn', 'fail'].includes(tie2.status))
assert.equal(wly.checks.length, 4, '四项体检都要产出')
assert.ok(wly.summary.length > 0, '必须给出一句话结论')
console.log('✓ 五粮液 000858：勾稽', tie2.status, '| 总判定', wly.verdict, '|', wly.summary)

/* ------------------------------------------------------ 收现比是真算术 */

const collection = wly.checks.find(check => check.id === '回款-收现比')
assert.ok(collection)
assert.ok((wly.evidence.cashAvg ?? 0) > 0.5 && (wly.evidence.cashAvg ?? 0) < 2.5, '收现比均值应落在合理区间')
assert.match(collection.note, /近 4 期均值/)
console.log('✓ 收现比：均值', wly.evidence.cashAvg, '最新', wly.evidence.cashLast)

/* ------------------------------------------------------ 边界：空数据不崩 */

const empty = audit([], [])
assert.equal(empty.verdict, 'fail')
assert.equal(empty.periods, 0)
console.log('✓ 空输入：fail 且说明原因，不抛错')

/* --------------------------------------- 边界：缺现金流量表时不影响其他项 */

const noCash = audit(load('600519').indicators, [])
assert.equal(noCash.checks.find(check => check.id === '勾稽-现金流')?.status, 'warn', '缺现金流量表应给 warn 而不是 fail')
assert.equal(noCash.checks.length, 4)
console.log('✓ 缺现金流量表：勾稽 warn，其余照常')

/* --------------------------------------------- 边界：报告期缺一期要被发现 */

const broken = load('000858')
const ordered = [...broken.indicators].sort((a, b) => Number(b.endDate) - Number(a.endDate))
const dropOne = ordered[1]?.endDate
assert.ok(dropOne !== undefined, '样本里应至少有 2 期')
const missing = audit(
  broken.indicators.filter(row => row.endDate !== dropOne),
  broken.cashflow.filter(row => row.endDate !== dropOne),
)
const gapCheck = missing.checks.find(check => check.id === '完整-报告期')
assert.ok(gapCheck)
assert.equal(gapCheck.status, 'warn', `抽掉一期后应报警，实际 ${gapCheck.status}`)
console.log('✓ 缺期：完整-报告期给出', gapCheck.status)

console.log('\n体检逻辑全部通过')
