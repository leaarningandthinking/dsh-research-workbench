/**
 * 确定性体检：把「这批财务数据能不能用」算成一个结论，而不是让模型每轮现算。
 *
 * 移植自原工作台 `etl.py` 的 health 段，四项判定：
 *   1. 勾稽-现金流   明细加总 vs 流出小计（差额占归母净利）
 *   2. 回款-收现比   销售收现 ÷ 营业收入，4 期均值 + 最新期双条件
 *   3. 完整-报告期   连续 8 期是否缺期
 *   4. 口径-单季字段 接口单季值 vs 累计差分，判断该字段能否采信
 *
 * 为什么不让模型自己判断：这四条全是算术比较，模型每次都可能算错一位，
 * 而且同一只股票今天说 pass 明天说 warn，用户就再也不敢信结论了。
 * 阈值全部来自 `thresholds.ts`，这里只做比较。
 *
 * 本文件是纯函数，不碰 ctx，便于单测；取数在 `fetch.ts`，注册在 `tools.ts`。
 */
import {
  CASH_AVG_MIN,
  CASH_AVG_N,
  CASH_LAST_MIN,
  CASH_RATIO_MAX,
  CASH_RATIO_MIN,
  FIN_WIN,
  PERIOD_GAP_MAX_DAYS,
  PERIOD_GAP_MIN_DAYS,
  SINGLE_QUARTER_TOL_PCT,
  TIE_DIVERGE_REV_YOY,
  TIE_DIVERGE_SUB_YOY,
  TIE_PASS_PCT,
  TIE_WARN_PCT,
} from './thresholds.ts'

export type CheckStatus = 'pass' | 'warn' | 'fail'
/** quality 影响「这批数据能不能用」；signal 是业务信号，不影响数据可用性。 */
export type CheckKind = 'quality' | 'signal'

export interface AuditCheck {
  id: string
  kind: CheckKind
  status: CheckStatus
  note: string
}

export interface AuditEvidence {
  /** 勾稽所用报告期 */
  period: string | null
  /** 经营活动现金流出小计（亿元） */
  subOut: number | null
  /** 四项流出明细加总（亿元） */
  partsSum: number | null
  /** 差额（亿元），正数表示明细加总大于小计 */
  gap: number | null
  /** 差额占同期累计归母净利（%） */
  gapNpPct: number | null
  /** 收现比 4 期均值 */
  cashAvg: number | null
  /** 收现比最新一期 */
  cashLast: number | null
}

export interface AuditResult {
  verdict: CheckStatus
  checks: AuditCheck[]
  evidence: AuditEvidence
  /** 参与判定的报告期数（窗口内） */
  periods: number
  /** 最新报告期 */
  latest: string | null
  /** 一句话结论，可直接进研报 */
  summary: string
}

/* ---------------------------------------------------------------- 归一化 */

interface PeriodRow {
  period: string
  quarter: number
  cumRev: number | null
  cumNp: number | null
  cashFromSales: number | null
  ocf: number | null
  singleRevRaw: number | null
  revYoy: number | null
  subOut: number | null
  partsSum: number | null
}

/** 数字解析：容忍千分位字符串与空串，其余一律 null（不猜）。 */
function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.replace(/[,\s]/g, '')
    if (text === '') return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** 接口返回的是北京时间当天零点的毫秒戳，按 UTC+8 解码，避免整体少一天。 */
function msToDate(ms: number): string {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

/** 报告期归一：毫秒戳 / 秒戳 / YYYY-MM-DD / YYYYMMDD 都认。 */
export function toPeriod(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return msToDate(raw < 1e11 ? raw * 1000 : raw)
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (/^\d{13}$/.test(text)) return msToDate(Number(text))
  if (/^\d{10}$/.test(text)) return msToDate(Number(text) * 1000)
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
  return null
}

function quarterOf(period: string, raw: unknown): number {
  const given = num(raw)
  if (given !== null && given >= 1 && given <= 4) return Math.trunc(given)
  return Math.floor((Number(period.slice(5, 7)) - 1) / 3) + 1
}

/** 接口字段名里 `operatingReenue` 是拼错的（少个 v），两种拼法都要认。 */
function revenueOf(row: Record<string, unknown>): number | null {
  return num(row.operatingReenue) ?? num(row.operatingRevenue)
}

function asRows(input: unknown): Record<string, unknown>[] {
  if (Array.isArray(input)) return input.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
  return []
}

/**
 * 把 indicators 与 cashflow 两个接口的原始行合并成按报告期索引的序列。
 *
 * 两个接口各有各的字段：指标接口有净利/营收/收现，现金流量表接口有小计与明细。
 * 合并按 endDate 对齐——同一报告期在两边都存在才算一行完整数据。
 */
export function normalize(indicators: unknown, cashflow: unknown): PeriodRow[] {
  const byPeriod = new Map<string, PeriodRow>()

  const ensure = (period: string, quarter: number): PeriodRow => {
    const existing = byPeriod.get(period)
    if (existing) return existing
    const created: PeriodRow = {
      period,
      quarter,
      cumRev: null,
      cumNp: null,
      cashFromSales: null,
      ocf: null,
      singleRevRaw: null,
      revYoy: null,
      subOut: null,
      partsSum: null,
    }
    byPeriod.set(period, created)
    return created
  }

  for (const row of asRows(indicators)) {
    const period = toPeriod(row.endDate)
    if (!period) continue
    const target = ensure(period, quarterOf(period, row.quarter))
    target.cumRev = revenueOf(row)
    target.cumNp = num(row.npFromParentCompanyOwners)
    target.cashFromSales = num(row.goodsSaleServiceRenderCash)
    target.ocf = num(row.netOperateCashFlow)
    target.revYoy = num(row.operatingRevenueGrowRate)
    target.singleRevRaw = num(row.quarterOperatingRevenue) ?? num(row.operatingRevenue)
  }

  for (const row of asRows(cashflow)) {
    const period = toPeriod(row.endDate)
    if (!period) continue
    const target = ensure(period, quarterOf(period, row.quarter))
    target.subOut = num(row.subtotalOperateCashOutflow)
    const parts = [
      num(row.goodsServicesCashPaid),
      num(row.allTaxesPaid),
      num(row.staffBehalfPaid),
      num(row.otherCashInRelatedOperate),
    ].filter((item): item is number => item !== null)
    target.partsSum = parts.length === 0 ? null : parts.reduce((sum, item) => sum + item, 0)
  }

  return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period))
}

/* ---------------------------------------------------------------- 单项判定 */

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits
const yi = (value: number): string => (value / 1e8).toFixed(2)

/** 同期上一年的同一报告期（用于同比）。 */
function samePeriodLastYear(rows: PeriodRow[], period: string): PeriodRow | undefined {
  const target = `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`
  return rows.find(row => row.period === target)
}

function checkCashTie(rows: PeriodRow[], window: PeriodRow[]): AuditCheck {
  const withTie = window.filter(row => row.subOut !== null && row.subOut > 0 && row.partsSum !== null && row.partsSum > 0)
  const current = withTie.at(-1)
  if (!current) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'warn',
      note: '现金流量表缺「流出小计」或四项明细，本次无法做勾稽；经营现金流按参考值处理。',
    }
  }

  const subOut = current.subOut as number
  const partsSum = current.partsSum as number
  const gap = partsSum - subOut
  const netProfit = current.cumNp

  if (gap <= 0) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'pass',
      note: `${current.period} 流出小计 ${yi(subOut)} 亿 ≥ 明细加总 ${yi(partsSum)} 亿，`
        + `差 ${yi(-gap)} 亿为未单列的流出项目，属正常列报；经营现金流可用。`,
    }
  }

  const ratio = netProfit !== null && netProfit > 0 ? (gap / netProfit) * 100 : null
  const lastYear = samePeriodLastYear(rows, current.period)
  const subYoy = lastYear?.subOut && lastYear.subOut > 0
    ? ((subOut - lastYear.subOut) / lastYear.subOut) * 100
    : null
  const diverge = subYoy !== null && subYoy <= TIE_DIVERGE_SUB_YOY
    && current.revYoy !== null && current.revYoy > TIE_DIVERGE_REV_YOY

  const head = `${current.period} 明细加总 ${yi(partsSum)} 亿 > 流出小计 ${yi(subOut)} 亿，差 ${yi(gap)} 亿`

  if (diverge) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'fail',
      note: `${head}，且流出小计同比 ${subYoy.toFixed(1)}% 而营收 ${(current.revYoy ?? 0).toFixed(1)}%，`
        + '方向背离，判定为报告期数据断点；本期经营现金流不可用，回款质量改用销售收现 ÷ 营收衡量。',
    }
  }
  if (ratio === null) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'warn',
      note: `${head}；同报告期归母净利不可得，无法量化影响幅度，经营现金流按参考值处理。`,
    }
  }
  if (ratio <= TIE_PASS_PCT) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'pass',
      note: `${head}，占同期归母净利 ${ratio.toFixed(1)}%，在 ${TIE_PASS_PCT}% 容差内`
        + `（对「经营现金流 ÷ 净利」的影响不到 ${(TIE_PASS_PCT / 100).toFixed(2)} 倍）；经营现金流可用。`,
    }
  }
  if (ratio <= TIE_WARN_PCT) {
    return {
      id: '勾稽-现金流',
      kind: 'quality',
      status: 'warn',
      note: `${head}，占同期归母净利 ${ratio.toFixed(1)}%，超出 ${TIE_PASS_PCT}% 容差；`
        + `经营现金流仍可用，但「经营现金流 ÷ 净利」约有 ±${(ratio / 100).toFixed(2)} 的不确定度，引用时必须标注。`,
    }
  }
  return {
    id: '勾稽-现金流',
    kind: 'quality',
    status: 'fail',
    note: `${head}，占同期归母净利 ${ratio.toFixed(1)}%，超出 ${TIE_WARN_PCT}% 上限；`
      + '本期经营现金流不可用，回款质量改用销售收现 ÷ 营收衡量。',
  }
}

/** 收现比：销售商品收到现金 ÷ 累计营业收入；超区间视为异常，不参与均值。 */
function cashRatio(row: PeriodRow): number | null {
  if (row.cashFromSales === null || row.cumRev === null || row.cashFromSales <= 0 || row.cumRev <= 0) return null
  const value = row.cashFromSales / row.cumRev
  return value >= CASH_RATIO_MIN && value <= CASH_RATIO_MAX ? value : null
}

function checkCashCollection(window: PeriodRow[]): AuditCheck {
  const series = window.map(cashRatio).filter((item): item is number => item !== null)
  if (series.length < CASH_AVG_N) {
    return {
      id: '回款-收现比',
      kind: 'signal',
      status: 'warn',
      note: `近 ${CASH_AVG_N} 期只有 ${series.length} 期能算出收现比，样本不足，本次不给回款结论。`,
    }
  }
  const recent = series.slice(-CASH_AVG_N)
  const average = recent.reduce((sum, item) => sum + item, 0) / CASH_AVG_N
  const last = series.at(-1) as number
  const weak = average < CASH_AVG_MIN && last < CASH_LAST_MIN

  if (weak) {
    return {
      id: '回款-收现比',
      kind: 'signal',
      status: 'warn',
      note: `近 ${CASH_AVG_N} 期均值 ${average.toFixed(2)} < ${CASH_AVG_MIN}，最新一期 ${last.toFixed(2)} < ${CASH_LAST_MIN}；`
        + '卖出的货不足九成变成现金，收入在往应收上堆。属业务信号，不影响数据可用性。',
    }
  }
  return {
    id: '回款-收现比',
    kind: 'signal',
    status: 'pass',
    note: `近 ${CASH_AVG_N} 期均值 ${average.toFixed(2)}，最新一期 ${last.toFixed(2)}`
      + `（含税口径健康值在 1.0 附近；两条同时低于 ${CASH_AVG_MIN} / ${CASH_LAST_MIN} 才算弱）。`,
  }
}

function checkPeriodGaps(window: PeriodRow[]): AuditCheck {
  const dates = window.map(row => new Date(`${row.period}T00:00:00Z`).getTime())
  if (dates.length < 2) {
    return {
      id: '完整-报告期',
      kind: 'quality',
      status: 'warn',
      note: '可用报告期不足 2 期，无法判断是否缺期；同比口径需人工复核。',
    }
  }
  const gaps: number[] = []
  for (let index = 1; index < dates.length; index += 1) {
    gaps.push(Math.round(((dates[index] as number) - (dates[index - 1] as number)) / 86400000))
  }
  const ok = gaps.every(gap => gap >= PERIOD_GAP_MIN_DAYS && gap <= PERIOD_GAP_MAX_DAYS)
  const shown = gaps.slice(-4).join('/')
  return {
    id: '完整-报告期',
    kind: 'quality',
    status: ok ? 'pass' : 'warn',
    note: `近 ${dates.length} 期相邻报告期间隔 ${shown} 天，`
      + (ok ? '连续无缺期。' : `存在缺期（正常 ${PERIOD_GAP_MIN_DAYS}~${PERIOD_GAP_MAX_DAYS} 天），同比口径需人工复核。`),
  }
}

/** 单季营收：接口给的字段 vs 本季累计减上季累计，用于判断该字段能否采信。 */
function checkSingleQuarter(rows: PeriodRow[], window: PeriodRow[]): AuditCheck {
  const periodSet = new Set(window.map(row => row.period))
  const mismatches: { period: string; deviation: number }[] = []
  let comparable = 0

  for (const row of rows) {
    if (!periodSet.has(row.period) || row.singleRevRaw === null || row.cumRev === null) continue
    let derived: number | null = null
    if (row.quarter === 1) {
      derived = row.cumRev
    } else {
      const previous = rows.find(item => item.period === row.period.slice(0, 4) + previousQuarterSuffix(row.quarter))
      derived = previous && previous.cumRev !== null ? row.cumRev - previous.cumRev : null
    }
    if (derived === null || derived === 0) continue
    comparable += 1
    const deviation = Math.abs((row.singleRevRaw - derived) / derived) * 100
    if (deviation > SINGLE_QUARTER_TOL_PCT) mismatches.push({ period: row.period, deviation })
  }

  if (comparable === 0) {
    return {
      id: '口径-单季字段',
      kind: 'quality',
      status: 'pass',
      note: '接口未返回可比对的单季营收字段，无需交叉校验；单季一律用累计差分还原。',
    }
  }
  if (mismatches.length > 0) {
    const worst = Math.max(...mismatches.map(item => item.deviation))
    return {
      id: '口径-单季字段',
      kind: 'quality',
      status: 'fail',
      note: `近 ${window.length} 期里有 ${mismatches.length} 期，接口单季营收与「本季累计减上季累计」对不上`
        + `（最大差 ${worst.toFixed(1)}%），该字段不采信；单季营收取差分还原值。`,
    }
  }
  return {
    id: '口径-单季字段',
    kind: 'quality',
    status: 'pass',
    note: `近 ${window.length} 期接口单季营收与累计差分一致（${comparable} 期可比），可直接采信。`,
  }
}

/** 把 1/2/3 季映射到「上一季末」的日期后缀，用于取上季累计。 */
function previousQuarterSuffix(quarter: number): string {
  if (quarter === 2) return '-03-31'
  if (quarter === 3) return '-06-30'
  return '-09-30'
}

/* ---------------------------------------------------------------- 汇总 */

const SEVERITY: Record<CheckStatus, number> = { pass: 0, warn: 1, fail: 2 }

export function audit(indicators: unknown, cashflow: unknown): AuditResult {
  const rows = normalize(indicators, cashflow)
  const window = rows.slice(-FIN_WIN)
  const latest = rows.at(-1)?.period ?? null

  if (rows.length === 0) {
    return {
      verdict: 'fail',
      checks: [{
        id: '输入-可比对数据',
        kind: 'quality',
        status: 'fail',
        note: '没有解析出任何报告期：确认传入的是 get_finance_indicators / get_finance_cashflow 的返回数组，且带 endDate。',
      }],
      evidence: emptyEvidence(),
      periods: 0,
      latest: null,
      summary: '数据无法解析，不能出体检结论。',
    }
  }

  const checks = [
    checkCashTie(rows, window),
    checkCashCollection(window),
    checkPeriodGaps(window),
    checkSingleQuarter(rows, window),
  ]

  const quality = checks.filter(check => check.kind === 'quality')
  const verdict = quality.reduce<CheckStatus>(
    (worst, check) => (SEVERITY[check.status] > SEVERITY[worst] ? check.status : worst),
    'pass',
  )

  const tie = window.filter(row => row.subOut !== null && row.partsSum !== null).at(-1)
  const series = window.map(cashRatio).filter((item): item is number => item !== null)
  const evidence: AuditEvidence = {
    period: tie?.period ?? latest,
    subOut: tie?.subOut != null ? round(tie.subOut / 1e8) : null,
    partsSum: tie?.partsSum != null ? round(tie.partsSum / 1e8) : null,
    gap: tie?.subOut != null && tie?.partsSum != null ? round((tie.partsSum - tie.subOut) / 1e8) : null,
    gapNpPct: tie?.subOut != null && tie?.partsSum != null && tie.cumNp != null && tie.cumNp > 0
      ? round(((tie.partsSum - tie.subOut) / tie.cumNp) * 100, 1)
      : null,
    cashAvg: series.length >= CASH_AVG_N
      ? round(series.slice(-CASH_AVG_N).reduce((sum, item) => sum + item, 0) / CASH_AVG_N, 3)
      : null,
    cashLast: series.length > 0 ? round(series.at(-1) as number, 3) : null,
  }

  const failed = quality.filter(check => check.status === 'fail')
  const warned = quality.filter(check => check.status === 'warn')
  const verdictText = verdict === 'pass'
    ? `${latest ?? ''} 数据通过 ${quality.length} 项品质检查，可直接用于研判。`
    : verdict === 'warn'
      ? `${latest ?? ''} 数据可用但有 ${warned.length} 项需标注：${warned.map(check => check.id).join('、')}。`
      : `${latest ?? ''} 数据不可直接用：${failed.map(check => check.id).join('、')} 未通过，相关结论要按检查说明替换口径。`

  return { verdict, checks, evidence, periods: window.length, latest, summary: verdictText }
}

function emptyEvidence(): AuditEvidence {
  return { period: null, subOut: null, partsSum: null, gap: null, gapNpPct: null, cashAvg: null, cashLast: null }
}
