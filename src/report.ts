/**
 * 个股研判报告生成器（移植自原工作台 research.py）。
 *
 * 把快照里的结构化数据转成九章判断文本：估值与位置 / 市场反应与短期走势 /
 * 单季增速 / 盈利质量 / 财务明细 / 情景推演 / 事件与来源观点 / 风险与验证点 /
 * 数据说明与免责。三条纪律原样保留：
 *
 * 1. 每个数字都来自数据，不补造；「未取得」明写，不用近似值冒充；
 * 2. 判断句带条件与强度，事实句与推断句分开；
 * 3. 口径体检判 fail 的字段整体退出判断，改用替代口径——不允许
 *    「报告末尾声明字段不采信、正文却继续引用该字段」的自相矛盾。
 *
 * 经营状态（S1~S5/S0）也在这里判定：四路信号看方向，「放缓」与「转弱」分开，
 * 档位只描述「现在的状态」，「是不是刚转过来的」写进理由，不混进档位词。
 */
import type { AuditCheck, AuditResult } from './audit.ts'
import {
  STRENGTH_DECEL_MIN_PP,
  STRENGTH_DECEL_RATIO,
  TREND_MA20_GAP,
  TREND_MA5_MA20_GAP,
  TREND_MIN_BARS,
  TREND_RET20_PCT,
  TREND_VOTE,
} from './thresholds.ts'

/* ── 输入结构 ───────────────────────────────────────────────────────────── */

export interface FinLike {
  period: string
  quarter: number
  sinRev: number | null
  sinNp: number | null
  sinRevYoy: number | null
  sinNpYoy: number | null
  gm: number | null
  roe: number | null
  debt: number | null
  ocfNp: number | null
  cashToRev: number | null
  artDays: number | null
  invDays: number | null
  cumRev: number | null
  cumNp: number | null
  /** 累计净利率 % */
  netMargin: number | null
  /** 经营活动现金流净额（元） */
  ocf: number | null
}

export interface FlowLike {
  date?: string
  main: number | null
  super: number | null
  large: number | null
  main5: number | null
  super5?: number | null
}

export interface EventLike {
  date: string
  type: string
  title: string
  org: string
  rating: string
  url: string
}

export interface ReportInput {
  fin: FinLike[]
  price: number | null
  pe: number | null
  pb: number | null
  mv: number | null
  ret1y: number | null
  mdd1y: number | null
  vol1y: number | null
  high1y: number | null
  low1y: number | null
  win: { from: string; to: string; days: number } | null
  flow: FlowLike | null
  blocks: string[]
  events: EventLike[]
  /** 升序收盘价（近期窗口），短期走势定档与图表共用 */
  closes: number[]
  health: AuditCheck[]
  /** 现金流勾稽的差额证据（warn 时给出不确定度）；无体检结果时 null */
  audit: AuditResult | null
  tradeDate: string
}

/* ── 输出结构 ───────────────────────────────────────────────────────────── */

export interface ReportBullet {
  k: string
  v: string
  tone?: string
  grp?: string
  url?: string
  status?: string
}

export interface ReportCase {
  tag: string
  cond: string
  mean: string
  watch: string
}

export interface ReportSection {
  no: string
  title: string
  lead: string
  bullets: ReportBullet[]
  warns: string[]
  cases: ReportCase[]
  risks: string[]
  checks: string[]
  lines: string[]
  note: string | null
  chart: 'trend' | null
  table: 'fin' | null
  trend?: TrendState | null
}

export interface Conclusion {
  tag: string
  tone: 'pos' | 'neg' | 'neu'
  text: string
}

export interface Report {
  strength: string
  strengthReason: string
  verdict: string
  conclusions: Conclusion[]
  sections: ReportSection[]
  period: string
  periodFull: string
}

export interface TrendState {
  state: '上行' | '下行' | '震荡'
  up: number
  down: number
  bars: number
  r5: number | null
  r20: number | null
  r60: number | null
  g20: number | null
  g60: number | null
  g520: number | null
  hi60: number | null
  lo60: number | null
  dnStreak: number
  price: number | null
}

/* ── 经营状态元数据 ─────────────────────────────────────────────────────── */

export interface StrengthMeta {
  label: string
  rank: number
  hint: string
}

/** 展示顺序：数字越小越该先看（承压在前、数据不足垫底）。 */
export const STRENGTH_META: Record<string, StrengthMeta> = {
  S1: { label: '全面向好', rank: 4, hint: '全部可用指标都向好，没有一项转弱或增速放缓' },
  S2: { label: '多数向好', rank: 3, hint: '向好的项最多，边上还有个别项转弱或增速放缓' },
  S3: { label: '好坏参半', rank: 2, hint: '向好、转弱、增速放缓三方没有一方占多数，给不出方向' },
  S4: { label: '承压', rank: 1, hint: '转弱的项最多，个别项还在向好' },
  S5: { label: '全面承压', rank: 0, hint: '全部可用指标都转弱，没有一项在向好' },
  S0: { label: '数据不足', rank: 9, hint: '可用报告期不足，看不出状态' },
}

export function strengthLabel(code: string): string {
  return STRENGTH_META[code]?.label ?? '数据不足'
}

export function strengthHint(code: string): string {
  return STRENGTH_META[code]?.hint ?? ''
}

/* ── 基础格式 ───────────────────────────────────────────────────────────── */

const yi = (v: number | null): number | null => (v === null ? null : v / 1e8)

export function f2(v: number | null | undefined, d = 2): string {
  return v === null || v === undefined ? '—' : v.toFixed(d)
}

export function pc(v: number | null | undefined, d = 1): string {
  if (v === null || v === undefined) return '—'
  const digits = 0 < Math.abs(v) && Math.abs(v) < 1 ? 2 : d
  return `${v.toFixed(digits)}%`
}

export function sgnPc(v: number | null | undefined, d = 1): string {
  if (v === null || v === undefined) return '—'
  const digits = 0 < Math.abs(v) && Math.abs(v) < 1 ? 2 : d
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`
}

export function pp(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(2)} 个百分点`
}

function tone(v: number | null | undefined): 'pos' | 'neg' | 'neu' {
  if (v === null || v === undefined) return 'neu'
  return v > 0 ? 'pos' : v < 0 ? 'neg' : 'neu'
}

function periodLabel(row: FinLike): string {
  return `${row.period.slice(0, 4)}Q${row.quarter}`
}

function periodFull(row: FinLike): string {
  return `${periodLabel(row)}（截至 ${row.period}）`
}

function nextReportPeriod(row: FinLike): { y: number; q: number } {
  const y = Number(row.period.slice(0, 4))
  return row.quarter === 4 ? { y: y + 1, q: 1 } : { y, q: row.quarter + 1 }
}

function disclosureHint(y: number, q: number): string {
  return ({ 1: `${y}-04`, 2: `${y}-08`, 3: `${y}-10`, 4: `${y + 1}-04` } as Record<number, string>)[q] ?? '次季'
}

/** 从末尾往前数，同号连续期数。 */
function streakDir(seq: (number | null)[]): number {
  const vals = seq.filter((v): v is number => v !== null)
  if (vals.length === 0) return 0
  const last = vals[vals.length - 1]!
  let n = 0
  for (let i = vals.length - 1; i >= 0; i -= 1) {
    if ((vals[i]! < 0) === (last < 0)) n += 1
    else break
  }
  return n
}

/* ── 口径门禁 ───────────────────────────────────────────────────────────── */

const CASH_TIE_ID = '勾稽-现金流'

function ocfBroken(s: ReportInput): boolean {
  return s.health.some(h => h.id === CASH_TIE_ID && h.status === 'fail')
}

/** warn 时返回不确定度（倍），否则 null。 */
function ocfUncertain(s: ReportInput): number | null {
  const hit = s.health.find(h => h.id === CASH_TIE_ID && h.status === 'warn')
  if (!hit) return null
  const gapNpPct = s.audit?.evidence.gapNpPct ?? null
  return gapNpPct === null ? null : gapNpPct / 100
}

function ocfValue(s: ReportInput): number | null {
  if (ocfBroken(s)) return null
  return s.fin.at(-1)?.ocfNp ?? null
}

function ocfFallbackText(s: ReportInput): string {
  const lt = s.fin.at(-1)
  const ctr = lt?.cashToRev ?? null
  if (ctr === null) return '本期经营现金流数据无法核验，替代口径亦未取得，本项不做判断。'
  return `本期经营现金流数据未通过核验，回款质量改用销售收现 ÷ 营业收入 ${f2(ctr)} 衡量`
}

/* ── 短期走势定档 ───────────────────────────────────────────────────────── */

/**
 * 「现在处在什么状态」定成一档：上行 / 震荡 / 下行。
 * 三条判据同向 ≥ TREND_VOTE 条才定方向，单条越线不改结论。
 * 只产出状态描述，不产生触发信号，也不进经营状态判定。
 */
export function shortTrend(s: ReportInput): TrendState | null {
  const kl = s.closes
  if (kl.length < TREND_MIN_BARS) return null
  const ret = (days: number): number | null => {
    if (kl.length <= days) return null
    return round((kl[kl.length - 1]! / kl[kl.length - 1 - days]! - 1) * 100, 2)
  }
  const ma = (days: number): number | null => {
    if (kl.length < days) return null
    const slice = kl.slice(-days)
    return round(slice.reduce((sum, v) => sum + v, 0) / slice.length, 2)
  }
  const price = kl[kl.length - 1]!
  const ma20 = ma(20)
  const ma5 = ma(5)
  const ma60 = ma(60)
  const gap = (base: number | null): number | null =>
    base !== null && base > 0 ? round((price / base - 1) * 100, 2) : null
  const g20 = gap(ma20)
  const g60 = gap(ma60)
  const g520 = ma20 !== null && ma20 > 0 && ma5 !== null ? round((ma5 / ma20 - 1) * 100, 2) : null
  const window60 = kl.slice(-60)
  const r20 = ret(20)

  const up = Number(r20 !== null && r20 > TREND_RET20_PCT)
    + Number(g20 !== null && g20 > TREND_MA20_GAP)
    + Number(g520 !== null && g520 > TREND_MA5_MA20_GAP)
  const down = Number(r20 !== null && r20 < -TREND_RET20_PCT)
    + Number(g20 !== null && g20 < -TREND_MA20_GAP)
    + Number(g520 !== null && g520 < -TREND_MA5_MA20_GAP)
  const state: TrendState['state'] = up >= TREND_VOTE ? '上行' : down >= TREND_VOTE ? '下行' : '震荡'

  let dnStreak = 0
  for (let i = kl.length - 1; i > 0; i -= 1) {
    if (kl[i]! < kl[i - 1]!) dnStreak += 1
    else break
  }

  return {
    state, up, down, bars: kl.length,
    r5: ret(5), r20, r60: ret(60),
    g20, g60, g520,
    hi60: window60.length > 0 ? round((price / Math.max(...window60) - 1) * 100, 2) : null,
    lo60: window60.length > 0 ? round((price / Math.min(...window60) - 1) * 100, 2) : null,
    dnStreak, price,
  }
}

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits

function trendLead(t: TrendState): string {
  const seg: string[] = []
  if (t.r20 !== null) seg.push(`近 20 个交易日 ${sgnPc(t.r20)}`)
  if (t.g20 !== null) seg.push(`现价在 MA20 ${t.g20 > 0 ? '上方' : '下方'} ${pc(Math.abs(t.g20))}`)
  if (t.g520 !== null) {
    seg.push(Math.abs(t.g520) < TREND_MA5_MA20_GAP
      ? `MA5 与 MA20 基本重合（${sgnPc(t.g520)}）`
      : `MA5 在 MA20 ${t.g520 > 0 ? '上方' : '下方'} ${pc(Math.abs(t.g520))}`)
  }
  const tail = t.state === '上行' ? '三条判据同向确认上行'
    : t.state === '下行' ? '三条判据同向确认下行'
      : '三条判据未形成同向，按震荡处理'
  return `${seg.join('，')}——${tail}。`
}

function trendVsFund(s: ReportInput, t: TrendState): string {
  const yo = s.fin.at(-1)?.sinRevYoy ?? null
  if (yo === null) return ''
  const grow = yo > 0
  if (t.state === '上行') {
    return grow
      ? `价格上行与单季营收扩张（${sgnPc(yo)}）同向，基本面与技术面互相确认。`
      : `价格已先于基本面转身（单季营收仍 ${sgnPc(yo)}），属于预期先行：只有下一期增速跟上，这次上行才算被基本面接住，不能单凭价格推断拐点。`
  }
  if (t.state === '下行') {
    return !grow
      ? `价格下行与单季营收收缩（${sgnPc(yo)}）同向，尚未出现「价格先于基本面见底」的迹象。`
      : `价格下行而单季营收仍 ${sgnPc(yo)}，两者背离：要么市场在提前交易尚未披露的风险，要么只是估值层面的修正——两种情形对应的验证点不同。`
  }
  return '价格未给出方向，不构成对基本面判断的确认或否定。'
}

function trendFlowCross(t: TrendState | null, main5: number | null): string {
  if (t === null || main5 === null) return ''
  if (t.state === '上行') {
    return main5 > 0 ? '5 日资金与价格同向，构成互证。' : '5 日主力净流出而价格在上行，两者背离，这次上行缺少资金确认。'
  }
  if (t.state === '下行') {
    return main5 < 0 ? '5 日资金与价格同向偏弱，两个维度都在走弱。' : '5 日主力净流入而价格在下行，属于承接迹象，但单凭资金不足以改变价格方向。'
  }
  return '两个窗口均无明确方向，不构成额外证据。'
}

/* ── 经营状态判定 ───────────────────────────────────────────────────────── */

type Signal = 1 | 0 | -1

function yoyDir(fin: FinLike[], k: number, key: 'sinRevYoy' | 'sinNpYoy'): Signal | null {
  const now = fin[k]?.[key] ?? null
  if (now === null) return null
  if (now <= 0) return -1
  const prev = k >= 1 ? (fin[k - 1]?.[key] ?? null) : null
  if (prev !== null && prev > 0) {
    if (now <= prev * STRENGTH_DECEL_RATIO && prev - now >= STRENGTH_DECEL_MIN_PP) return 0
  }
  return 1
}

function sigOf(fin: FinLike[], k: number, useCashRatio: boolean): { sig: Signal[]; names: string[] } {
  const r = fin[k]
  const sig: Signal[] = []
  const names: string[] = []
  if (!r) return { sig, names }
  for (const [key, label] of [['sinRevYoy', '单季营收'], ['sinNpYoy', '单季归母']] as const) {
    const v = yoyDir(fin, k, key)
    if (v !== null) {
      sig.push(v)
      names.push(label)
    }
  }
  if (r.gm !== null && k >= 4 && (fin[k - 4]?.gm ?? null) !== null) {
    sig.push(r.gm > fin[k - 4]!.gm! ? 1 : -1)
    names.push('毛利率')
  }
  if (useCashRatio) {
    const ctr = r.cashToRev
    if (ctr !== null) {
      sig.push(ctr >= 0.9 ? 1 : -1)
      names.push('销售收现')
    }
  } else if (r.ocfNp !== null) {
    sig.push(r.ocfNp >= 1 ? 1 : -1)
    names.push('现金流')
  }
  return { sig, names }
}

function histDirs(fin: FinLike[], useCashRatio: boolean, back = 4): Signal[] {
  const out: Signal[] = []
  for (let k = fin.length - 2; k >= Math.max(fin.length - 2 - back, -1); k -= 1) {
    const { sig } = sigOf(fin, k, useCashRatio)
    if (sig.length < 3) continue
    const up = sig.filter(v => v === 1).length
    const dn = sig.filter(v => v === -1).length
    out.push(up > dn ? 1 : up === dn ? 0 : -1)
  }
  return out
}

/**
 * 经营状态：四路财报信号把公司画成什么样。
 * 档位只描述「现在的状态」；「刚转过来还是已持续几期」写进理由。
 */
export function judgeStrength(s: ReportInput): { code: string; reason: string } {
  const fin = s.fin
  if (fin.length < 6) {
    return { code: 'S0', reason: `可用报告期只有 ${fin.length} 期，至少需要 6 期才能看出状态，因此不给结论。` }
  }
  const useCash = ocfBroken(s)
  const { sig, names } = sigOf(fin, fin.length - 1, useCash)
  const n = sig.length
  if (n < 3) {
    return { code: 'S0', reason: `能参与比较的指标只有 ${n} 项，不足以判断方向。` }
  }

  const nt = sig.filter(v => v === 1).length
  const nf = sig.filter(v => v === -1).length
  const nn = sig.filter(v => v === 0).length
  const dn = names.filter((_, i) => sig[i] === -1)
  const dec = names.filter((_, i) => sig[i] === 0)
  const prefix = `${names.join('、')}这 ${n} 项`
  const mix: string[] = []
  if (nf) mix.push(`${nf} 项转弱（${dn.join('、')}）`)
  if (nn) mix.push(`${nn} 项增速放缓过半（${dec.join('、')}）`)
  const mixTxt = mix.join('、')
  const top = Math.max(nt, nf, nn)

  let code: string
  let why: string
  if (nf === 0 && nn === 0) {
    code = 'S1'
    why = `${prefix}全部向好，没有一项在转弱或减速，现在的样子是全面的好。`
  } else if (nt === top && nt > nf && nt > nn) {
    code = 'S2'
    why = `${prefix}里 ${nt} 项向好，${mixTxt}，向好的项最多，但好得还不全面。`
  } else if (nf === n && nn === 0) {
    code = 'S5'
    why = `${prefix}全部转弱，没有一项在向好，现在的样子是全面的弱。`
  } else if (nf === top && nf > nt && nf > nn) {
    code = 'S4'
    why = `${prefix}里 ${mixTxt}，转弱的项最多，但还没全面变差。`
  } else {
    code = 'S3'
    const parts: string[] = []
    if (nt) parts.push(`${nt} 项向好`)
    if (nf) parts.push(`${nf} 项转弱`)
    if (nn) parts.push(`${nn} 项增速放缓过半`)
    why = `${prefix}里 ${parts.join('、')}，没有一方占多数，给不出方向——等下一期看哪一边站住。`
  }

  const hist = histDirs(fin, useCash)
  if (hist.length >= 3) {
    if (code === 'S1' || code === 'S2') {
      let run = 0
      for (const h of hist) {
        if (h !== 1) break
        run += 1
      }
      if (run >= 3) {
        why += `往前 ${run} 期的方向同样偏好，这是延续，不是本期才转过来的——档位说的是现在的位置，不代表本期又变好了一截。`
      } else if (hist.every(h => h < 1)) {
        why += `往前 ${hist.length} 期里没有一期偏好，本期是第一次转过来，变化刚发生，还需要下一期确认能不能站住。`
      } else if (hist.includes(1) && hist.includes(-1)) {
        why += `往前 ${hist.length} 期的方向在偏好与偏弱之间来回，没有稳定趋势，这个档位只说明本期各项的位置，不代表方向已经确立。`
      }
    } else if (code === 'S4' || code === 'S5') {
      let run = 0
      for (const h of hist) {
        if (h !== -1) break
        run += 1
      }
      if (run >= 3) {
        why += `往前 ${run} 期的方向同样偏弱，这是延续，不是本期才转弱的——压力在报表里已经存在了一段时间。`
      } else if (hist.every(h => h > -1)) {
        why += `往前 ${hist.length} 期里没有一期偏弱，本期是第一次转弱，变化刚发生，还需要下一期确认是不是一次性因素。`
      } else if (hist.includes(1) && hist.includes(-1)) {
        why += `往前 ${hist.length} 期的方向在偏好与偏弱之间来回，没有稳定趋势，这个档位只说明本期各项的位置，不代表方向已经确立。`
      }
    }
  }

  const fails = s.health.filter(h => h.status === 'fail')
  if (fails.length > 0) {
    why += `其中「${fails.map(h => h.id).join('、')}」未通过核验，相关字段已改用替代口径重算，上面的方向判断不受影响。`
  }
  return { code, reason: why }
}

/* ── 各章 ───────────────────────────────────────────────────────────────── */

function secValuation(s: ReportInput): ReportSection | null {
  const { price, high1y: hi, low1y: lo, pe, pb, mv, ret1y, mdd1y: mdd, vol1y: vol } = s
  let pos: number | null = null
  if (price !== null && hi !== null && lo !== null && hi > lo) {
    pos = Math.max(0, Math.min(1, (price - lo) / (hi - lo)))
  }

  let lead: string
  if (pos === null) {
    lead = `股价 ${f2(price)} 元，PE(TTM) ${f2(pe)} 倍、PB ${f2(pb)} 倍；区间位置未取得。`
  } else {
    const posw = pos <= 0.2 ? `处于近一年区间的下沿（${(pos * 100).toFixed(0)}% 分位）`
      : pos <= 0.45 ? `处于近一年区间的中下部（${(pos * 100).toFixed(0)}% 分位）`
        : pos <= 0.75 ? `处于近一年区间的中上部（${(pos * 100).toFixed(0)}% 分位）`
          : `处于近一年区间的上沿（${(pos * 100).toFixed(0)}% 分位）`
    let tail: string
    if (pos <= 0.2 && (ret1y ?? 0) < 0) {
      tail = `区间 ${sgnPc(ret1y)} 的跌幅已把大部分悲观预期打入价格，估值对基本面的容错空间比区间起点大；但价格位置本身不构成买入理由，需要基本面出现边际改善来确认`
    } else if (pos >= 0.8 && (ret1y ?? 0) > 0) {
      tail = `区间 ${sgnPc(ret1y)} 的涨幅已计入较多乐观预期，当前价格对基本面兑现的要求更高，任何低于预期的数据都可能同时冲击盈利与估值`
    } else if ((ret1y ?? 0) < 0) {
      tail = '价格位于区间中段偏下，市场预期偏谨慎但尚未极端，估值判断更多取决于盈利能否止跌'
    } else {
      tail = '价格位于区间中段偏上，市场预期偏积极，估值判断取决于增速能否延续'
    }
    lead = `股价 ${f2(price)} 元，${posw}，区间 ${sgnPc(ret1y)}，最大回撤 ${pc(mdd)}；PE(TTM) ${f2(pe)} 倍、PB ${f2(pb)} 倍、总市值 ${f2(mv, 1)} 亿元。${tail}。`
  }

  const bullets: ReportBullet[] = [
    { k: '价格与区间', v: `${f2(price)} 元 / 区间低高 ${f2(lo)} ~ ${f2(hi)} 元`, tone: 'neu' },
    { k: '区间表现', v: `区间 ${sgnPc(ret1y)}，最大回撤 ${pc(mdd)}，年化波动 ${pc(vol)}`, tone: tone(ret1y) },
    { k: '估值', v: `PE(TTM) ${f2(pe)} 倍 · PB ${f2(pb)} 倍 · 市值 ${f2(mv, 1)} 亿元`, tone: 'neu' },
  ]
  const note = '口径：PE/PB 取自行情接口当日快照；接口未返回历史 PE 序列与行业估值中枢，因此不做跨期估值分位与同业比较，只给绝对水平与价格位置。'
  return { no: '', title: '估值与位置', lead, bullets, warns: [], cases: [], risks: [], checks: [], lines: [], note, chart: null, table: null }
}

function secMarket(s: ReportInput): ReportSection | null {
  const flow = s.flow
  const t = shortTrend(s)
  if (!flow && !t) return null
  const main = flow?.main ?? null
  const main5 = flow?.main5 ?? null

  const G1 = '价格走势'
  const G2 = '资金与筹码'
  const G3 = '板块归属'
  const bullets: ReportBullet[] = []
  const lead: string[] = []

  if (t) {
    lead.push('上一章用近一年的区间给出位置，这一章只看最近的方向与节奏。')
    lead.push(trendLead(t))
    const vf = trendVsFund(s, t)
    if (vf) lead.push(vf)
    bullets.push({
      grp: G1, k: '多周期', tone: '',
      v: `近 5 日 ${sgnPc(t.r5)} · 20 日 ${sgnPc(t.r20)} · 60 日 ${sgnPc(t.r60)}`,
    })
    const ma: string[] = []
    if (t.g20 !== null) ma.push(`现价距 MA20 ${sgnPc(t.g20)}`)
    if (t.g60 !== null) ma.push(`距 MA60 ${sgnPc(t.g60)}`)
    if (t.g520 !== null) ma.push(`MA5 距 MA20 ${sgnPc(t.g520)}`)
    bullets.push({ grp: G1, k: '均线', v: ma.join(' · ') || '未取得', tone: '' })
    bullets.push({
      grp: G1, k: '位置', tone: 'neu',
      v: `距 60 日最高 ${sgnPc(t.hi60)} · 距 60 日最低 ${sgnPc(t.lo60)}`,
    })
    if (t.dnStreak >= 2) {
      bullets.push({ grp: G1, k: '节奏', v: `连续收跌 ${t.dnStreak} 个交易日`, tone: 'neg' })
    }
  }

  if (flow) {
    let fundLine = `资金面：当日主力净额 ${f2(main, 0)} 万元，5 日累计 ${f2(main5, 0)} 万元。`
    const cross = trendFlowCross(t, main5)
    if (cross) fundLine += cross
    lead.push(fundLine)
    bullets.push(
      {
        grp: G2, k: '当日', tone: tone(main),
        v: `主力 ${f2(main, 0)} 万 · 超大单 ${f2(flow.super, 0)} 万 · 大单 ${f2(flow.large, 0)}`,
      },
      {
        grp: G2, k: '5 日', tone: tone(main5),
        v: `主力 ${f2(main5, 0)} 万${flow.super5 !== undefined && flow.super5 !== null ? ` · 超大单 ${f2(flow.super5, 0)} 万` : ''}`,
      },
      // 所属板块是归属口径，不是资金口径：挂在「资金与筹码」组下会让组标题与行名
      // 都叫「所属板块」，读者分不清哪个是分组哪个是指标。单独成组。
      ...(s.blocks.length > 0
        ? [{ grp: G3, k: '所属板块', v: s.blocks.slice(0, 8).join('、'), tone: 'neu' as const }]
        : []),
    )
  }

  let note = ''
  if (t) {
    note = `短期走势只描述价格状态，不构成买卖时点建议，也不参与经营状态判定。口径：近 ${t.bars} 个交易日收盘价。数据源只返回开高低收，不含成交量，因此不做量价配合与放量突破判断；也没有指数行情，不做相对强弱与超额收益。定档规则：三条判据同向 ≥${TREND_VOTE} 条才定上行/下行，否则归为震荡——近 20 日 ±${TREND_RET20_PCT}%、现价对 MA20 ±${TREND_MA20_GAP}%、MA5 对 MA20 ±${TREND_MA5_MA20_GAP}%，单条越线不改结论。`
  }
  if (flow) {
    note += '资金流为单日与 5 日口径，噪声较大，只用于判断方向是否一致，不单独作为买卖依据。'
  }

  return {
    no: '', title: '市场反应与短期走势', lead: lead.join(''), bullets,
    warns: [], cases: [], risks: [], checks: [], lines: [], note,
    chart: null, table: null, trend: t,
  }
}

function secTrend(s: ReportInput): ReportSection | null {
  const fin = s.fin
  if (fin.length < 3) return null
  const lt = fin[fin.length - 1]!
  const pv = fin[fin.length - 2]!
  const yoys = fin.map(x => x.sinRevYoy)
  let delta: number | null = null
  if (lt.sinRevYoy !== null && pv.sinRevYoy !== null) delta = lt.sinRevYoy - pv.sinRevYoy

  const last = lt.sinRevYoy
  const yoySeq = yoys.filter((v): v is number => v !== null)
  const st = last !== null ? streakDir(yoySeq) : 0
  const prevYoy = pv.sinRevYoy

  let head: string
  if (last === null) {
    head = '最新一期单季营收同比未取得'
  } else if (last < 0) {
    head = st >= 3
      ? `单季营收已连续 ${st} 个季度同比负增长（${periodLabel(lt)} 为 ${sgnPc(last)}），增长动能仍在收缩`
      : st === 2
        ? `单季营收连续 2 个季度同比负增长（${periodLabel(lt)} 为 ${sgnPc(last)}），增速转弱但下行时间尚短`
        : `单季营收最近一期同比转负（${periodLabel(lt)} 为 ${sgnPc(last)}），仅一期，尚不足以确认趋势`
  } else {
    if (st >= 3) {
      head = `单季营收已连续 ${st} 个季度同比正增长（${periodLabel(lt)} 为 ${sgnPc(last)}），收入端维持在扩张区间`
    } else if (st === 2) {
      head = `单季营收连续 2 个季度同比正增长（${periodLabel(lt)} 为 ${sgnPc(last)}），扩张趋势初步延续`
    } else if (prevYoy !== null && prevYoy < 0) {
      head = `单季营收由负转正（${periodLabel(lt)} 为 ${sgnPc(last)}，上季 ${sgnPc(prevYoy)}），拐点初现但仅一期，尚不能确认趋势反转`
    } else {
      head = `单季营收同比 ${sgnPc(last)}（${periodLabel(lt)}），收入端仍在扩张区间`
    }
  }

  if (delta !== null) {
    if (delta >= 5) head += `；较上季回升 ${pp(delta)}，边际改善明显`
    else if (delta >= 1) head += `；较上季回升 ${pp(delta)}，边际略有改善`
    else if (delta <= -5) head += `；较上季再降 ${pp(Math.abs(delta))}，边际恶化`
    else if (delta <= -1) head += `；较上季回落 ${pp(Math.abs(delta))}，边际转弱`
    else head += `；较上季基本持平（${pp(delta)}）`
  }

  if (lt.sinNpYoy !== null && lt.sinRevYoy !== null && (lt.sinNpYoy < 0) !== (lt.sinRevYoy < 0)) {
    head += '。利润与收入同比方向相反，说明成本、费用或非经常性项目正在改变利润弹性，这一分歧本身就是待解释项，不能只看收入一侧'
  }

  const bullets: ReportBullet[] = []
  for (let i = Math.max(0, fin.length - 4); i < fin.length; i += 1) {
    const x = fin[i]!
    bullets.push({
      k: periodLabel(x), tone: tone(x.sinRevYoy),
      v: `单季营收 ${f2(yi(x.sinRev), 2)} 亿（${sgnPc(x.sinRevYoy)}）· 单季归母 ${f2(yi(x.sinNp), 2)} 亿（${sgnPc(x.sinNpYoy)}）`,
    })
  }

  const warns: string[] = []
  const loss = fin.filter(x => x.sinNp !== null && x.sinNp < 0)
  if (loss.length > 0) {
    warns.push(`近 8 期中有 ${loss.length} 期单季归母为负（${loss.map(periodLabel).join('、')}），该期间的利润同比受基数与一次性项目影响，须核对非经常性损益后再用于趋势判断`)
  }
  if (lt.sinNp !== null && lt.sinNp < 0) {
    warns.push(`最新一期单季归母为负（${f2(yi(lt.sinNp), 2)} 亿元），亏损期的同比增速不具可比性`)
  }
  if (lt.sinNpYoy !== null && Math.abs(lt.sinNpYoy) > 100) {
    warns.push(`最新一期单季归母同比 ${sgnPc(lt.sinNpYoy)} 波动超过 100%，需核对是否含非经常性损益或基数异常`)
  }
  if (lt.sinRevYoy !== null && Math.abs(lt.sinRevYoy) > 50) {
    warns.push(`最新一期单季营收同比 ${sgnPc(lt.sinRevYoy)} 波动超过 50%，需先确认报告期是否完整（新并入/剥离、季节性）`)
  }

  const note = '口径：单季营收／归母＝累计值差分还原，不用接口的单季字段（该字段在部分报告期与累计值不一致，见「数据底稿 › 数据校验」）；同比对照同一年度同一季度的单季值。'
  return {
    no: '', title: '最关键的一张图：单季增速走到了哪一步', lead: head, bullets,
    warns, cases: [], risks: [], checks: [], lines: [], note,
    chart: 'trend', table: null,
  }
}

function secQuality(s: ReportInput): ReportSection | null {
  const fin = s.fin
  if (fin.length < 4) return null
  const lt = fin[fin.length - 1]!
  const gms = fin.map(x => x.gm)
  const gmNow = lt.gm
  const gmD5 = gms.length >= 5 && gms[gms.length - 1] !== null && gms[gms.length - 5] !== null
    ? gms[gms.length - 1]! - gms[gms.length - 5]!
    : null
  let gmStreakDown = 0
  for (let i = gms.length - 1; i > 0; i -= 1) {
    if (gms[i] === null || gms[i - 1] === null) break
    if (gms[i]! < gms[i - 1]!) gmStreakDown += 1
    else break
  }

  let ocfRatios: number[] = []
  let ocfAvg: number | null = null
  let ocfNow: number | null = null
  if (!ocfBroken(s)) {
    ocfRatios = fin.map(x => x.ocfNp).filter((v): v is number => v !== null)
    ocfAvg = ocfRatios.length > 0 ? round(ocfRatios.reduce((a, b) => a + b, 0) / ocfRatios.length, 2) : null
    ocfNow = lt.ocfNp
  }
  const ctr = lt.cashToRev
  const invNow = lt.invDays
  const invVals = fin.map(x => x.invDays).filter((v): v is number => v !== null)
  const revLatest = lt.sinRevYoy

  const parts: string[] = []
  if (gmD5 !== null && revLatest !== null) {
    const gmOld = gms[gms.length - 5]
    if (gmD5 < -1 && revLatest < 0) {
      parts.push(`毛利率较 4 个季度前下降 ${pp(Math.abs(gmD5))}（${pc(gmOld)} → ${pc(gmNow)}），与收入同向走弱，利润端没有出现独立于收入的支撑`)
    } else if (gmD5 < -1 && revLatest >= 0) {
      parts.push(`收入同比为正（${sgnPc(revLatest)}），但毛利率较 4 个季度前下降 ${pp(Math.abs(gmD5))}（${pc(gmOld)} → ${pc(gmNow)}）——增长的质量在下降，更像是量增价减或成本上行，而不是需求扩张带来的良性增长`)
    } else if (gmD5 > 1 && revLatest < 0) {
      parts.push(`收入同比回落（${sgnPc(revLatest)}），但毛利率较 4 个季度前提升 ${pp(gmD5)}（${pc(gmOld)} → ${pc(gmNow)}），产品结构或成本端有改善，收入的收缩未必等比例传导到利润`)
    } else if (gmD5 > 1) {
      parts.push(`毛利率较 4 个季度前提升 ${pp(gmD5)}（${pc(gmOld)} → ${pc(gmNow)}），收入与盈利能力同向改善`)
    } else {
      parts.push(`毛利率 ${pc(gmNow)}，与 4 个季度前基本持平（${pp(gmD5)}），盈利能力没有出现方向性变化`)
    }
  } else if (gmNow !== null) {
    parts.push(`最新一期毛利率 ${pc(gmNow)}，趋势样本不足`)
  }

  if (ocfNow !== null && ocfAvg !== null) {
    if (ocfNow < 0.8 && ocfAvg < 1) {
      parts.push(`经营性现金流／归母净利最新为 ${f2(ocfNow)} 倍、8 期均值 ${f2(ocfAvg)} 倍，利润尚未充分转化为现金，这是比收入更值得警惕的一层`)
    } else if (ocfNow < 1) {
      parts.push(`经营性现金流／归母净利最新 ${f2(ocfNow)} 倍（均值 ${f2(ocfAvg)} 倍），现金回收略慢于利润确认`)
    } else {
      parts.push(`经营现金流／净利最新 ${f2(ocfNow)} 倍（均值 ${f2(ocfAvg)} 倍），利润有现金支撑`)
    }
  }

  if (ctr !== null) {
    parts.push(ctr < 0.9
      ? `销售商品收到现金／营业收入为 ${f2(ctr)}，收入含较多应收或预收结转偏慢`
      : `销售商品收到现金／营业收入为 ${f2(ctr)}，收现与收入基本匹配`)
  }

  const lead = parts.length > 0 ? `${parts.slice(0, 2).join('；')}。` : '盈利质量数据不足。'

  const uncertain = ocfUncertain(s)
  const bullets: ReportBullet[] = [
    {
      k: '毛利率',
      v: `${pc(gmNow)}（8 期区间 ${pc(gms.filter((g): g is number => g !== null).length > 0 ? Math.min(...gms.filter((g): g is number => g !== null)) : null)} ~ ${pc(gms.filter((g): g is number => g !== null).length > 0 ? Math.max(...gms.filter((g): g is number => g !== null)) : null)}，连续下滑 ${gmStreakDown} 期）`,
      tone: gmD5 !== null ? tone(-gmD5) : 'neu',
    },
    { k: '净利率', v: pc(lt.netMargin), tone: 'neu' },
    ocfBroken(s)
      ? { k: '现金流', v: ocfFallbackText(s), tone: 'neu' }
      : {
        k: '现金流',
        v: `经营现金流／净利 ${f2(ocfNow)} 倍（8 期均值 ${f2(ocfAvg)} 倍）${uncertain !== null ? `；该值含约 ±${uncertain.toFixed(2)} 的不确定度` : ''}`,
        tone: (ocfNow ?? 0) >= 1 ? 'pos' : 'neg',
      },
    {
      k: '存货与应收',
      v: `存货周转 ${f2(invNow, 0)} 天（8 期区间 ${f2(invVals.length > 0 ? Math.min(...invVals) : null, 0)} ~ ${f2(invVals.length > 0 ? Math.max(...invVals) : null, 0)} 天，季节性波动大）· 应收 ${f2(lt.artDays)} 天`,
      tone: 'neu',
    },
  ]

  let note = '口径：经营现金流／净利＝累计经营活动现金流净额 ÷ 累计归母净利；收现比为自算值（接口原字段量纲不稳定，已弃用）；存货、应收天数取接口字段原值，跨期比较只用于方向判断。'
  if (ocfBroken(s)) {
    note = '口径说明：本期经营现金流数据未通过核验，本项不以该字段支撑任何结论；回款质量改用「销售收现 ÷ 累计营业收入」观察。收现比为自算值，存货与应收天数取接口原值。'
  } else if (uncertain !== null) {
    note += `本期现金流量表存在小幅取数差额，经营现金流／净利一栏按 ±${uncertain.toFixed(2)} 的不确定度标注使用。`
  }
  return {
    no: '', title: '盈利质量：钱有没有跟着利润回来', lead, bullets,
    warns: [], cases: [], risks: [], checks: [], lines: [], note,
    chart: null, table: null,
  }
}

function secScenario(s: ReportInput): ReportSection | null {
  const fin = s.fin
  if (fin.length === 0) return null
  const lt = fin[fin.length - 1]!
  const { y: ny, q: nq } = nextReportPeriod(lt)
  const revYoy = lt.sinRevYoy
  const gms = fin.map(x => x.gm)
  const gmD5 = gms.length >= 5 && gms[gms.length - 1] !== null && gms[gms.length - 5] !== null
    ? gms[gms.length - 1]! - gms[gms.length - 5]!
    : null
  const ocf = ocfValue(s)
  const pe = s.pe

  const cases: ReportCase[] = []
  if (revYoy !== null && revYoy < 0) {
    cases.push({
      tag: 'A · 下行延续',
      cond: `${ny}Q${nq} 单季营收同比仍为负、且降幅未收窄`,
      mean: '当前的价格位置与估值水平会被进一步下修，现有判断（增速走弱）得到强化，需要重新评估估值锚。',
      watch: '单季营收同比降幅、毛利率是否同步下移',
    })
  } else {
    cases.push({
      tag: 'A · 增长失速',
      cond: `${ny}Q${nq} 单季营收同比转负`,
      mean: '当前以扩张为前提的估值需要重估，本报告的正面判断被推翻。',
      watch: '单季营收同比由正转负的时点',
    })
  }

  if (revYoy !== null && revYoy < 0) {
    cases.push({
      tag: 'B · 降幅收窄',
      cond: '单季营收同比降幅收窄 5 个百分点以上，或转正',
      mean: '下行最快的阶段可能过去，判断由「增速走弱」转为「弱企稳」，但需要连续两期确认，单期不改结论。',
      watch: '连续两个季度同比方向、环比是否同步回升',
    })
  } else {
    cases.push({
      tag: 'B · 增长延续',
      cond: '单季营收同比维持正值且不低于本期',
      mean: '收入端的扩张可以维持，判断强化；若同时毛利率回升，说明改善更全面。',
      watch: '同比增速的稳定性、毛利率方向',
    })
  }

  if (ocf === null && ocfBroken(s)) {
    cases.push({
      tag: 'C · 回款质量',
      cond: '销售收现／营业收入回升至 1 附近，且应收与存货天数不再拉长',
      mean: '本期经营现金流数据无法核验，本情形只用收现比观察。回款改善不能反推盈利能力改善，两者要分开看。',
      watch: '销售商品收到现金、应收天数、存货天数',
    })
  } else if (ocf !== null && ocf < 1) {
    cases.push({
      tag: 'C · 现金修复',
      cond: '经营现金流／净利回升至 1 倍以上，且毛利率不再下移',
      mean: '利润的现金含量改善，是比收入增速更可靠的转折信号；出现说明承压项在减少。',
      watch: '经营活动现金流净额、销售商品收到现金、应收与存货天数',
    })
  } else {
    cases.push({
      tag: 'C · 质量恶化',
      cond: '经营现金流／净利跌破 0.8 倍，或毛利率单季下滑超过 1 个百分点',
      mean: '利润的现金支撑在减弱，即使收入仍增长，也需要下调对盈利质量的评价。',
      watch: '毛利率单季变动、收现比、存货天数',
    })
  }

  const extra: string[] = []
  if (pe !== null) {
    if (pe < 15 && (revYoy ?? 0) < 0) {
      extra.push(`当前 PE(TTM) ${f2(pe)} 倍、单季营收同比 ${sgnPc(revYoy)}：价格已计入较多下行预期，因此「继续下行」这一情形对估值的杀伤小于对盈利预测的杀伤——判断的重点应放在盈利能否止跌，而不是估值还能压多低。`)
    } else if (pe >= 30 && (revYoy ?? 0) > 0) {
      extra.push(`当前 PE(TTM) ${f2(pe)} 倍、单季营收同比 ${sgnPc(revYoy)}：估值对增长已有较高要求，增速一旦低于预期，估值与盈利会同时承压，属于典型的双杀风险区。`)
    } else if (pe >= 30) {
      extra.push(`当前 PE(TTM) ${f2(pe)} 倍而收入同比 ${sgnPc(revYoy)}：估值与基本面方向背离，需明确盈利预测的基础是否仍成立。`)
    }
  }
  if (gmD5 !== null && gmD5 < -1 && (revYoy ?? 0) < 0 && extra.length === 0) {
    extra.push('毛利率较 4 个季度前下降 ' + pp(Math.abs(gmD5)) + '，与收入同向走弱，利润端没有出现独立于收入的支撑，情景判断以盈利质量为主线。')
  }

  const lead = extra.length > 0
    ? extra[0]!
    : '不给目标价，只给条件：把「什么情况下判断成立、什么情况下需要撤回」写清楚，比给一个精确但无法追溯的价位更可用。'
  return {
    no: '', title: '情景推演：现价处在哪种预期之内', lead, bullets: [],
    warns: [], cases, risks: [], checks: [], lines: [],
    note: '情景分析只描述条件与含义，不构成对未来的预测，也不给目标价。',
    chart: null, table: null,
  }
}

function secEvents(s: ReportInput): ReportSection | null {
  const evs = s.events
  if (evs.length === 0) return null
  const reports = evs.filter(e => e.type === '研报')
  const anns = evs.filter(e => e.type === '公告')
  let lead = `接口按发布时间倒序返回 ${anns.length} 条公告、${reports.length} 篇研报（下表取最近 6 条）。`
  if (reports.length > 0) {
    const ratings = reports.map(e => e.rating).filter(r => r !== '')
    lead += `机构评级以「${ratings[0] ?? '未标注'}」为主——这是第三方观点，与本报告基于数据的推导分开呈现，引用不代表认可。`
  }
  const bullets: ReportBullet[] = evs.slice(0, 6).map(e => ({
    k: `${e.date} · ${e.type}`,
    v: `${e.title}${e.org ? `　—— ${e.org}` : ''}`,
    tone: 'neu' as const,
    url: e.url || undefined,
  }))
  return {
    no: '', title: '事件与来源观点', lead, bullets,
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: '公告与研报只作为事实与观点来源，不代表对其结论的认可。',
    chart: null, table: null,
  }
}

function secDetail(s: ReportInput): ReportSection | null {
  const fin = s.fin
  if (fin.length === 0) return null
  const lt = fin[fin.length - 1]!
  const lead = `最新一期 ${periodLabel(lt)}：单季营收 ${f2(yi(lt.sinRev), 2)} 亿元、单季归母 ${f2(yi(lt.sinNp), 2)} 亿元，毛利率 ${pc(lt.gm)}，净资产收益率 ${pc(lt.roe)}，资产负债率 ${pc(lt.debt)}。下表为近 8 个报告期的单季口径明细，用于核对本报告每一条判断的数据来源。`
  return {
    no: '', title: '财务明细', lead, bullets: [],
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: '空白表示该报告期该字段接口未返回，不以 0 代替。',
    chart: null, table: 'fin',
  }
}

function secRisk(s: ReportInput, strength: string): ReportSection | null {
  const fin = s.fin
  const lt = fin.at(-1)
  const { y: ny, q: nq } = lt ? nextReportPeriod(lt) : { y: 0, q: 0 }
  const fails = s.health.filter(h => h.status === 'fail')
  const gms = fin.map(x => x.gm)
  const risks: string[] = []
  const checks: string[] = []
  const dh = ny > 0 ? disclosureHint(ny, nq) : '次季'
  const now = new Date()
  const nowYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const stale = dh <= nowYm

  if (lt) {
    if (stale) {
      risks.push(`在 ${ny}Q${nq} 数据补披露后，如果单季营收同比继续下行、或毛利率再下台阶，本报告对收入与盈利质量的判断将被推翻，结论需要改写为「下行未见底」。当前该期数据尚未返回，判断存在时间上的缺口。`)
    } else {
      risks.push(`如果 ${ny}Q${nq} 的单季营收同比继续下行，或毛利率再下台阶，本报告对收入与盈利质量的判断将被推翻，结论需要改写为「下行未见底」，而不是在原文上补一句说明。`)
    }
  }
  if (ocfBroken(s)) {
    risks.push('现金流数据层面：本期经营现金流未通过核验，本报告的现金流判断整体缺位；在下一期报表披露并重新核验之前，回款质量只用销售收现观察。')
  } else if (lt?.ocfNp !== null && lt?.ocfNp !== undefined && lt.ocfNp < 1) {
    risks.push(`利润的现金含量（经营现金流／净利 ${f2(lt.ocfNp)} 倍）若继续低于 1 倍，收入与利润的改善都不足以支撑盈利质量改善的判断。`)
  }
  for (const f of fails) {
    if (ocfBroken(s) && f.id === CASH_TIE_ID) continue
    risks.push(`口径层面：「${f.id}」未通过核验——该项未修复前，相关比例一律按替代口径列示。`)
  }
  if (s.ret1y !== null && s.ret1y < -30) {
    risks.push(`股价区间 ${sgnPc(s.ret1y)}、最大回撤 ${pc(s.mdd1y)}，趋势与基本面可能形成负反馈；在趋势未止跌前，基本面的边际改善容易被市场忽略。`)
  }

  if (lt) {
    if (stale) {
      checks.push(`注意：${ny}Q${nq} 的法定披露截止为 ${dh}，当前已到 ${nowYm} 而接口仍未返回该期数据，本报告的报告期可能滞后于实际披露进度，下次刷新须优先确认。`)
    } else {
      checks.push(`下一报告期：${ny}Q${nq}，法定披露截止在 ${dh}，重点看单季营收同比是否收窄、毛利率是否止跌。`)
    }
  }
  const gmLast = gms[gms.length - 1]
  if (gmLast !== null && gmLast !== undefined) {
    checks.push(`毛利率阈值：低于 ${pc(gmLast - 1)} 视为盈利质量继续恶化；回升 1 个百分点以上视为修复信号。`)
  }
  if (ocfBroken(s)) {
    checks.push('数据复核：下一期现金流量表披露后，重新校验「明细项之和 ≤ 流出小计」，通过后才恢复使用经营现金流／净利。')
  } else if (lt?.ocfNp !== null && lt?.ocfNp !== undefined) {
    checks.push('现金流阈值：经营现金流／净利回到 1 倍以上视为利润转实；低于 0.8 倍视为恶化。')
  }
  checks.push('公告层面：关注业绩预告、年报问询、股权激励与减持计划的披露时点，这类事件会改变结论的适用期。')

  return {
    no: '', title: '风险与验证点',
    lead: '以下列出可能推翻当前判断的因素——其中任一条成立，结论就要重写，而不是补一句说明。',
    bullets: [], warns: [], cases: [], risks, checks, lines: [],
    note: '验证点已写入跟踪卡片，下次刷新时先做变更检测再决定是否重写结论。',
    chart: null, table: null,
  }
}

function secSource(s: ReportInput): ReportSection {
  const fin = s.fin
  const lt = fin.at(-1)
  const srcs = ['行情与日线（lz-market-mcp）', '财务指标与现金流（lz-finance-mcp）', '资金流与板块（lz-market-mcp）', '公告与研报（lz-news-mcp）']
  const lines = [
    `数据来源：${srcs.join('；')}。所有数值为接口原始返回，经单位换算与口径校验后使用，未做人工调整。`,
    `报告期：${lt ? periodFull(lt) : '未取得'}；行情与资金数据截止 ${s.tradeDate || '见页面顶部'}。`,
    `计算口径：单季营收／归母＝累计差分还原；区间收益、回撤、波动按近 ${s.win?.days ?? 0} 个交易日（${s.win?.from ?? '未取得'} 至 ${s.win?.to ?? '未取得'}）不复权收盘价计算；PE／PB 为接口当日快照。`,
    '替代与缺失：接口单季营收字段在部分报告期不可采信，已用累计差分替代；收现比为自算值；历史 PE 序列与行业估值中枢未取得，相应比较未做。',
    '本材料为数据整理与研究分析，不构成投资建议，不承诺收益，不作为任何交易决策的依据。',
  ]
  return {
    no: '', title: '数据说明与免责',
    lead: '结论可追溯，是本报告能被复核的前提。',
    bullets: [], warns: [], cases: [], risks: [], checks: [], lines,
    note: null, chart: null, table: null,
  }
}

/* ── 报告组装 ───────────────────────────────────────────────────────────── */

/**
 * 核心结论：从增长、盈利、现金、估值四类各抽一条，最多 4 条。
 * 抽取依据是数据类别，不绑章节位置。
 */
function buildConclusions(s: ReportInput): Conclusion[] {
  const fin = s.fin
  const lt = fin.at(-1)
  const concl: Conclusion[] = []
  const yoys = fin.map(x => x.sinRevYoy)
  const last = lt?.sinRevYoy ?? null
  const prev = fin.length > 1 ? (fin[fin.length - 2]?.sinRevYoy ?? null) : null
  const n = last !== null ? streakDir(yoys) : 0

  if (last !== null && last < 0) {
    concl.push(n >= 2
      ? { tag: '增长', tone: 'neg', text: `单季营收已连续 ${n} 季同比负增长（最新 ${sgnPc(last)}），增速尚未出现拐点。` }
      : { tag: '增长', tone: 'neg', text: `单季营收同比 ${sgnPc(last)}，增速刚转负，需再一期确认。` })
  } else if (last !== null) {
    if (n >= 2) {
      concl.push({ tag: '增长', tone: 'pos', text: `单季营收连续 ${n} 季同比正增长（最新 ${sgnPc(last)}），收入端维持扩张。` })
    } else if (prev !== null && prev < 0) {
      concl.push({ tag: '增长', tone: 'neu', text: `单季营收由负转正（最新 ${sgnPc(last)}，上季 ${sgnPc(prev)}），拐点仅一期，尚不足以确认。` })
    } else {
      concl.push({ tag: '增长', tone: 'pos', text: `单季营收同比 ${sgnPc(last)}，收入端仍在扩张。` })
    }
  } else {
    concl.push({ tag: '增长', tone: 'neu', text: '单季营收同比未取得，增长判断缺依据。' })
  }

  const gms = fin.map(x => x.gm)
  if (gms.length >= 5 && gms[gms.length - 1] !== null && gms[gms.length - 5] !== null) {
    const d = gms[gms.length - 1]! - gms[gms.length - 5]!
    if (d < -1) {
      concl.push({ tag: '盈利', tone: 'neg', text: `毛利率较 4 个季度前下降 ${pp(Math.abs(d))}，最新 ${pc(gms[gms.length - 1])}，盈利能力同步走弱。` })
    } else if (d > 1) {
      concl.push({ tag: '盈利', tone: 'pos', text: `毛利率较 4 个季度前提升 ${pp(d)} 至 ${pc(gms[gms.length - 1])}，盈利能力改善。` })
    } else {
      concl.push({ tag: '盈利', tone: 'neu', text: `毛利率 ${pc(gms[gms.length - 1])}，较 4 个季度前变动 ${pp(d)}，基本稳定。` })
    }
  }

  if (lt) {
    if (ocfBroken(s)) {
      concl.push({ tag: '现金', tone: 'neu', text: `${ocfFallbackText(s)}。` })
    } else if (lt.ocfNp !== null) {
      concl.push(lt.ocfNp < 0.8
        ? { tag: '现金', tone: 'neg', text: `经营现金流／净利仅 ${f2(lt.ocfNp)} 倍，利润的现金含量偏低，盈利质量弱于收入表现。` }
        : lt.ocfNp < 1
          ? { tag: '现金', tone: 'neu', text: `经营现金流／净利 ${f2(lt.ocfNp)} 倍，现金回收略慢于利润确认。` }
          : { tag: '现金', tone: 'pos', text: `经营现金流／净利 ${f2(lt.ocfNp)} 倍，利润有现金支撑。` })
    }
  }

  if (s.pe !== null) {
    const ret = s.ret1y
    concl.push(ret !== null && ret < -30
      ? { tag: '估值', tone: 'neu', text: `PE(TTM) ${f2(s.pe)} 倍、区间 ${sgnPc(ret)}：估值已部分反映悲观预期，但拐点需基本面验证。` }
      : ret !== null && ret > 30
        ? { tag: '估值', tone: 'neg', text: `PE(TTM) ${f2(s.pe)} 倍、区间 ${sgnPc(ret)}：估值对乐观预期已有透支。` }
        : { tag: '估值', tone: 'neu', text: `PE(TTM) ${f2(s.pe)} 倍、区间 ${sgnPc(ret)}，估值处于温和区间。` })
  }

  return concl.slice(0, 4)
}

/** 九章研判报告；无财务数据时返回 null（不出报告）。 */
export function buildReport(s: ReportInput): Report | null {
  if (s.fin.length === 0) return null
  const { code: strength, reason } = judgeStrength(s)
  const lt = s.fin[s.fin.length - 1]!

  const raw = [
    secValuation(s), secMarket(s), secTrend(s), secQuality(s), secDetail(s),
    secScenario(s), secEvents(s), secRisk(s, strength), secSource(s),
  ]
  const secs = raw.filter((x): x is ReportSection => x !== null)
  const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  secs.forEach((x, i) => {
    x.no = NUMS[i] ?? String(i + 1)
  })

  const concl = buildConclusions(s)
  let verdict = concl[0]?.text ?? ''
  if (concl.length > 1) {
    verdict = `${verdict.replace(/。$/, '')}；${concl[1]!.text}`
  }
  if (lt.sinRevYoy !== null && Math.abs(lt.sinRevYoy) > 50) {
    verdict += '（最新一期单季营收同比波动超过 50%，须先核实报告期完整性与同比基数，再使用该结论）'
  }

  return {
    strength,
    strengthReason: reason,
    verdict,
    conclusions: concl,
    sections: secs,
    period: periodLabel(lt),
    periodFull: periodFull(lt),
  }
}

/* ── 一句话结论与跟踪卡片（移植 build_page.enrich / push_tables.build_card） ─ */

export interface EnrichTexts {
  brief: string
  impactText: string
  streak: number
  gmDelta: number | null
}

export function enrichTexts(fin: FinLike[]): EnrichTexts | null {
  if (fin.length === 0) return null
  const lt = fin[fin.length - 1]!
  const yoys = fin.map(f => f.sinRevYoy).filter((v): v is number => v !== null)
  let streak = 0
  for (let i = yoys.length - 1; i >= 0; i -= 1) {
    if (yoys[i]! < 0) streak += 1
    else break
  }
  const gmNow = lt.gm
  const gmOld = fin.length >= 5 ? (fin[fin.length - 5]?.gm ?? null) : null
  const gmDelta = gmNow !== null && gmOld !== null ? round(gmNow - gmOld, 2) : null

  const dirWord = (lt.sinRevYoy ?? 0) < 0 ? '负增长' : '正增长'
  const brief = streak >= 2
    ? `单季营收连续 ${streak} 季同比${dirWord}（最新 ${sgnPc(lt.sinRevYoy)}），毛利率 ${pc(gmNow)}（较 4 季前 ${sgnPc(gmDelta, 2)}）`
    : `单季营收同比 ${sgnPc(lt.sinRevYoy)}，毛利率 ${pc(gmNow)}（较 4 季前 ${sgnPc(gmDelta, 2)}）`

  const ry = lt.sinRevYoy ?? 0
  const ny = lt.sinNpYoy ?? 0
  let tImp: string
  if (ry >= 0 && ny >= 0) tImp = '收入与利润同比均实现增长，当期经营保持扩张'
  else if (ry < 0 && ny < 0) tImp = '收入与利润同比同步回落，显示当期经营存在压力'
  else if (ry < 0 && ny >= 0) tImp = '收入同比回落但利润同比仍在增长，成本与费用端对利润形成一定支撑，需关注收入端能否企稳'
  else tImp = '收入同比仍在增长但利润同比回落，盈利质量较收入表现偏弱，需关注毛利率与费用变化'

  let tGm: string
  if (gmDelta === null) tGm = `毛利率 ${pc(gmNow)}`
  else if (gmDelta < -0.5) tGm = `毛利率较 4 个季度前下降 ${pc(Math.abs(gmDelta), 2)} 个百分点，盈利能力同步走弱`
  else if (gmDelta > 0.5) tGm = `毛利率较 4 个季度前上升 ${pc(Math.abs(gmDelta), 2)} 个百分点，盈利能力有所改善`
  else tGm = `毛利率与 4 个季度前基本持平（变动 ${pc(gmDelta, 2)} 个百分点），盈利能力相对稳定`

  return { brief, impactText: `${tImp}；${tGm}。`, streak, gmDelta }
}

export interface CardTexts {
  thesis: string
  keyEvidence: string
  counter: string
  trigger: string
  watch: string
  watchShort: string
}

/** 跟踪卡片五要素；有报告时与报告同源，避免一个标的两套话术。 */
export function buildCardTexts(s: ReportInput, report: Report | null): CardTexts {
  const fin = s.fin
  if (fin.length === 0) {
    return {
      thesis: '当前数据源未覆盖该品种的财务与事件数据，不做基本面判断，仅保留行情观察。',
      keyEvidence: `行情：${s.price === null ? '无报价' : `最新价 ${s.price}`}；财务/资金/研报：未取得。`,
      counter: '无（数据不足，不构成判断）',
      trigger: '该品种被数据源覆盖后重建卡片',
      watch: '数据覆盖范围变化',
      watchShort: '数据覆盖范围变化',
    }
  }

  const lt = fin[fin.length - 1]!
  const yoys = fin.map(f => f.sinRevYoy).filter((v): v is number => v !== null)
  let streak = 0
  for (let i = yoys.length - 1; i >= 0; i -= 1) {
    if (yoys[i]! < 0) streak += 1
    else break
  }
  const gmNow = lt.gm
  const gmOld = fin.length >= 5 ? (fin[fin.length - 5]?.gm ?? null) : null
  const gmDelta = gmNow !== null && gmOld !== null ? round(gmNow - gmOld, 2) : null
  const ocfOk = !ocfBroken(s)
  const flow = s.flow
  const ret1y = s.ret1y
  const mdd = s.mdd1y

  let t1: string
  if (streak >= 3) t1 = `单季营收已连续 ${streak} 个季度同比负增长（最近一期 ${sgnPc(lt.sinRevYoy)}），增长动能持续走弱`
  else if (streak === 2) t1 = `单季营收连续 2 个季度同比负增长（最近一期 ${sgnPc(lt.sinRevYoy)}），增速转弱但下行时间尚短`
  else if (streak === 1) t1 = `单季营收最近一期同比 ${sgnPc(lt.sinRevYoy)}，增速刚转负，需再观察一期确认趋势`
  else t1 = `单季营收最近一期同比 ${sgnPc(lt.sinRevYoy)}，收入端仍在扩张区间`

  let t2: string
  if (gmDelta === null) t2 = `毛利率 ${pc(gmNow)}，趋势待补`
  else if (gmDelta < -1) t2 = `毛利率由 ${pc(gmOld)} 降至 ${pc(gmNow)}，盈利能力同步承压`
  else if (gmDelta > 1) t2 = `毛利率由 ${pc(gmOld)} 升至 ${pc(gmNow)}，盈利能力改善`
  else t2 = `毛利率在 ${pc(gmNow)} 附近基本稳定（较 4 个季度前 ${sgnPc(gmDelta, 2)}）`

  let t3: string
  if (ret1y === null) t3 = `估值：PE ${f2(s.pe)} 倍、PB ${f2(s.pb)} 倍`
  else if (ret1y < -30) t3 = `PE ${f2(s.pe)} 倍、PB ${f2(s.pb)} 倍，股价近一年 ${sgnPc(ret1y)}（最大回撤 ${pc(mdd)}），估值已部分反映悲观预期，但需基本面拐点验证`
  else if (ret1y > 30) t3 = `PE ${f2(s.pe)} 倍、PB ${f2(s.pb)} 倍，股价近一年 ${sgnPc(ret1y)}，估值对乐观预期已有透支，需警惕回落`
  else t3 = `PE ${f2(s.pe)} 倍、PB ${f2(s.pb)} 倍，股价近一年 ${sgnPc(ret1y)}，估值处于温和区间`

  let thesis = `${t1}；${t2}。${t3}。`
  let keyEvidence = `${lt.period} 单季营收 ${f2(yi(lt.sinRev), 2)} 亿（同比 ${sgnPc(lt.sinRevYoy)}），单季归母 ${f2(yi(lt.sinNp), 2)} 亿（同比 ${sgnPc(lt.sinNpYoy)}）；毛利率 ${pc(gmNow)}，净资产收益率 ${pc(lt.roe)}，资产负债率 ${pc(lt.debt)}；股价近一年 ${sgnPc(ret1y)}、最大回撤 ${pc(mdd)}、年化波动 ${pc(s.vol1y)}。`

  const ce: string[] = []
  if (ocfOk) {
    ce.push(`经营现金流/归母净利 ${f2(lt.ocfNp)} 倍，现金流对利润的覆盖${(lt.ocfNp ?? 0) >= 0.9 ? '成立' : '偏弱，需关注回款'}`)
  } else {
    ce.push(`本期经营现金流数据无法核验，回款质量改用销售收现/营收 ${lt.cashToRev !== null ? f2(lt.cashToRev) : '未取得'} 衡量`)
  }
  if ((flow?.main5 ?? 0) > 0 && streak >= 1) {
    ce.push(`5 日主力资金净流入 ${f2(flow!.main5, 0)} 万，与基本面走弱方向相反，属短期资金行为，不足以改变中期判断`)
  } else if ((flow?.main5 ?? 0) < 0 && streak === 0) {
    ce.push(`5 日主力资金净流出 ${f2(Math.abs(flow!.main5!), 0)} 万，与收入扩张方向背离，需留意资金面先行转弱`)
  }
  if (s.health.some(h => h.id === '口径-单季字段' && h.status === 'fail')) {
    ce.push('接口返回的单季营收字段与累计差分不一致，已改用累计差分还原，原字段不采信')
  }
  if (ce.length === 0) ce.push('未发现与当前判断明显冲突的证据，但需持续跟踪下一期报告期数据')

  let trigger = ocfOk
    ? '强化：下一期单季营收同比回升至 0% 以上且毛利率环比回升 1 个百分点以上；推翻：单季营收同比连续 2 期改善且经营现金流/净利回升至 1 倍以上；恶化：单季营收同比降幅再扩大 10 个百分点，或毛利率环比再降 2 个百分点'
    : '强化：下一期单季营收同比回升至 0% 以上且毛利率环比回升 1 个百分点以上；推翻：单季营收同比连续 2 期改善且销售收现/营收回升至 1 附近；恶化：单季营收同比降幅再扩大 10 个百分点，或毛利率环比再降 2 个百分点'

  const watchList = ['下一期单季营收同比', '毛利率环比', ocfOk ? '经营现金流/净利' : '销售收现/营收']
  const watch = watchList.join('、')

  if (report) {
    thesis = report.verdict
    keyEvidence = `${report.conclusions.slice(0, 4).map(c => c.text.replace(/。$/, '')).join('；')}。`
    const riskSec = report.sections.find(x => x.title === '风险与验证点')
    const scenSec = report.sections.find(x => x.title.startsWith('情景推演'))
    if (riskSec) {
      for (const r of riskSec.risks.slice(0, 2)) {
        if (!ce.includes(r)) ce.push(r)
      }
    }
    if (scenSec && scenSec.cases.length > 0) {
      trigger = scenSec.cases.map(c => `${c.tag} → ${c.cond}`).join('；')
    }
  }

  return {
    thesis,
    keyEvidence,
    counter: ce.join('；'),
    trigger,
    watch,
    watchShort: watch.replace(/、/g, ' · '),
  }
}
