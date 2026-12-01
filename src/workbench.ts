/**
 * 一键生成工作台快照。
 *
 * 面板上那个「开始生成」按钮的全部后端：读账号下的自选股，逐只取行情/资料/日线/
 * 资金流/财务指标/现金流/研报/公告，外加一份券商晨会，算好单季指标、区间表现、
 * 经营状态与规则命中，压成一份 JSON 交给前端渲染。
 *
 * 三个约束决定了这里的写法：
 *
 * 1. **密钥不进来**。取数一律走 `ctx.tools.execute()`——MCP 客户端持有密钥，
 *    插件只发调用、读回规范值。所以本文件里没有任何 HTTP 与凭证代码。
 * 2. **接口口径不猜**。字段名、参数、单位全部来自原工作台分发包（etl.py / lz.py）
 *    的实测注释：`operatingReenue` 是接口拼错的、单季要用 `quarterOperatingRevenue`
 *    交叉校验、财务四个接口必须带 `reType`。
 * 3. **缺数据不等于 0**。零价、空字段、接口不覆盖分三种情况记，写清归因；
 *    价格不采信时涨跌幅一起置空，否则会渲染出 -100% 的假跌幅。
 *
 * 快照落在 `$DSH_HOME/research-workbench/snapshot.json`，重装插件不丢；
 * 写盘用「临时文件 + rename」，写一半被杀不会留下半个 JSON。
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { activeDirect } from './direct.ts'
import { type Hit, type Metrics, evaluate } from './rules.ts'
import { audit, type AuditCheck } from './audit.ts'
import {
  type CardTexts,
  type EnrichTexts,
  type FinLike,
  type Report,
  type TrendState,
  buildCardTexts,
  buildReport,
  enrichTexts,
  shortTrend,
  strengthHint,
  strengthLabel,
} from './report.ts'
import { type PortfolioResult, buildPortfolio } from './portfolio.ts'
import { type MorningBrief, buildMorningBrief } from './morning.ts'
import { llmPolish } from './polish.ts'
import { readAiSettings } from './ai-settings.ts'
import { type ReportAi, type ReportAiFacts, reportAiOf } from './report-ai.ts'
import { PLUGIN_VERSION } from './version.ts'

const TAG = '[research-workbench]'

/** 单只股票要打的 9 个接口；顺序固定，出错时按名字报，不让用户去猜哪个失败。 */
const CALLS = [
  { tail: 'market', tool: 'get_stock_realtime', args: {}, label: '行情' },
  { tail: 'market', tool: 'get_stock_detail_info', args: {}, label: '资料' },
  { tail: 'market', tool: 'get_stock_history', args: { days: '250' }, label: '日线' },
  { tail: 'market', tool: 'get_stock_fund_flow', args: {}, label: '资金' },
  { tail: 'market', tool: 'get_stock_related_blocks', args: {}, label: '板块' },
  { tail: 'finance', tool: 'get_finance_indicators', args: { reType: '1' }, label: '财务指标' },
  { tail: 'finance', tool: 'get_finance_cashflow', args: { reType: '1' }, label: '现金流' },
  { tail: 'news', tool: 'get_stock_research', args: { page_num: '1', page_size: '8' }, label: '研报' },
  { tail: 'news', tool: 'get_stock_announcement', args: { page_num: '1', page_size: '6' }, label: '公告' },
] as const

/** 并发度：15 只 × 9 接口 = 135 次调用，6 路并发实测二十秒上下。 */
const CONCURRENCY = 6

/** 自选股上限：再多就不是「一屏能看完的工作台」了，先取前 40 只并如实标注。 */
const POOL_LIMIT = 40

/** 单只股票最多留多少根日线给前端画走势。 */
const TREND_POINTS = 120

/* ── 快照结构 ───────────────────────────────────────────────────────────── */

export interface FinRow {
  period: string
  quarter: number
  sinRev: number | null
  sinNp: number | null
  sinRevYoy: number | null
  sinNpYoy: number | null
  /** 毛利率 % */
  gm: number | null
  /** 净资产收益率 % */
  roe: number | null
  /** 资产负债率 % */
  debt: number | null
  /** 净利现金含量 = 经营现金流 / 归母净利 */
  ocfNp: number | null
  /** 销售收现比 */
  cashToRev: number | null
  /** 应收账款周转天数 */
  artDays: number | null
  /** 存货周转天数 */
  invDays: number | null
  cumRev: number | null
  cumNp: number | null
  /** 累计净利率 %（客户合规版用） */
  netMargin: number | null
  /** 经营活动现金流净额（元） */
  ocf: number | null
}

export interface StockRow {
  code: string
  name: string
  market: string
  marketLabel: string
  price: number | null
  pct: number | null
  amount: number | null
  pe: number | null
  pb: number | null
  mv: number | null
  eps: number | null
  bps: number | null
  industry: string
  city: string
  controller: string
  business: string
  status: 'full' | 'quote' | 'none'
  note: string
  quoteState: 'ok' | 'zero' | 'empty'
  flow: { date: string; main: number | null; super: number | null; large: number | null; main5: number | null; super5: number | null } | null
  blocks: string[]
  fin: FinRow[]
  /** 日期—收盘价序列（升序）：短期走势、迷你图与组合层共用 */
  bars: { d: string; c: number }[]
  win: { from: string; to: string; days: number } | null
  ret1y: number | null
  mdd1y: number | null
  vol1y: number | null
  high1y: number | null
  low1y: number | null
  ma20: number | null
  ma5: number | null
  ma60: number | null
  /** 派生指标：卡片规则只读这一张表，与展示层共用同一份数字。 */
  metrics: Metrics
  strength: { code: string; label: string; hint: string; reason: string }
  events: { date: string; type: '研报' | '公告'; title: string; org: string; rating: string; url: string }[]
  /** 命中的规则（全部 26 条里命中的），前端按 core 分「重点」与「其他」。 */
  cards: Hit[]
  /** 口径体检（勾稽/收现比/报告期完整性/单季字段） */
  health: AuditCheck[]
  /** 一句话结论与影响说明（晨会过票表与详情页共用） */
  brief: string
  impactText: string
  streak: number
  gmDelta: number | null
  /** 九章研判报告；无财务数据的标的为 null */
  report: Report | null
  /**
   * 报告级 AI 解读；null = 还没跑 / 跑失败（原因在 reportAiReason）/
   * 用户在设置里关了。规则稿不受影响，页面照常渲染。
   */
  reportAi: ReportAi | null
  /** AI 解读未产出的原因（页面占位卡展示） */
  reportAiReason: string | null
  /** 解读的输入指纹：code+报告期+判断+结论，同日重算时命中就不再调模型 */
  reportAiKey: string
  /** 短期走势定档（上行/震荡/下行），与研判报告第 2 章同源 */
  trendState: TrendState | null
  /** 对比上一轮快照的变化项；首轮为「首次建档」 */
  same: string
  /** 跟踪卡片五要素 */
  card: CardTexts
  watchShort: string
}

export interface MorningItem {
  date: string
  time: string
  media: string
  title: string
  /** 抽取用正文（保留较完整内容，汇总块由此生成） */
  content: string
  chars: number
  url: string
}

export interface Snapshot {
  version: 2
  /**
   * 生成这份结果的插件版本。页面拿它和自己的版本比对：不一致说明宿主仍在跑
   * 旧代码（dist 被覆盖但进程没重启），页面上会直接给一句「重启 DSH」。
   * 旧快照没有这个字段，读成 undefined 即按「旧版本」处理。
   */
  pluginVersion?: string
  generatedAt: string
  tradeDate: string
  session: 'intraday' | 'close'
  tookMs: number
  baseUrl: string
  stats: {
    pool: number
    covered: number
    quoteOnly: number
    missing: number
    hits: number
    /** 核心规则命中数：页面上「重点」那一栏用它，与全部命中区分开。 */
    coreHits: number
    /** 可评估标的数（有财务数据的那些）——卡片只在这批里判定。 */
    cardsEvaluated: number
    morning: number
    errors: number
    truncated: boolean
  }
  stocks: StockRow[]
  morning: MorningItem[]
  /** 晨会汇总块（盘面/宏观/行业主线/我的票/覆盖）；没取到为 null */
  morningBrief: MorningBrief | null
  /** 组合层研判（等权观察池）；标的不足或日线不足为 null */
  portfolio: PortfolioResult | null
  errors: string[]
}

export interface BuildProgress {
  state: 'idle' | 'running' | 'done' | 'error'
  /** 当前阶段的人话，直接显示在进度条上方。 */
  stage: string
  done: number
  total: number
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}

/* ── 小工具 ─────────────────────────────────────────────────────────────── */

/** 数字：容忍千分位字符串；空串与非数值一律 null（不拿 0 冒充缺失）。 */
function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.replace(/[,\s%]/g, '')
    if (text === '') return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits

/** 接口给的是北京时间当天零点的毫秒戳，按 UTC+8 解码，否则整体少一天。 */
function dateOf(ms: number): string {
  const value = ms < 1e11 ? ms * 1000 : ms
  return new Date(value + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function dateText(raw: unknown): string {
  const value = num(raw)
  if (value !== null && value > 1e11) return dateOf(value)
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
    if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
  }
  return ''
}

/** 发布时刻（HH:MM，北京时间）；毫秒戳与秒戳都认。 */
function timeText(raw: unknown): string {
  const value = num(raw)
  if (value === null) return ''
  const ms = value > 1e11 ? value : value * 1000
  const d = new Date(ms + 8 * 3600 * 1000)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

/** 市场码 → 人话。7183 北交所、8448 港股只给实时报价。 */
const MARKET_LABEL: Record<string, string> = {
  '4609': '深市', '4614': '深市', '4621': '深市', '4353': '沪市', '4361': '沪市（基金）',
  '7172': '沪市（债券）', '7183': '北交所', '8448': '港股',
}

function rows(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 3 || value === null || value === undefined) return []
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text.startsWith('[') && !text.startsWith('{')) return []
    try {
      return rows(JSON.parse(text), depth + 1)
    } catch {
      return []
    }
  }
  if (typeof value !== 'object') return []
  const record = value as Record<string, unknown>
  for (const key of ['data', 'rows', 'list', 'result', 'records', 'items']) {
    const nested = record[key]
    if (Array.isArray(nested)) return rows(nested, depth + 1)
    if (typeof nested === 'object' && nested !== null) {
      const inner = rows(nested, depth + 1)
      if (inner.length > 0) return inner
    }
  }
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      const found = rows((block as { text?: unknown }).text, depth + 1)
      if (found.length > 0) return found
    }
  }
  return []
}

/**
 * 单个对象结果（get_stock_detail_info 返回对象、get_stock_realtime 返回 `[{…}]`）。
 *
 * 网关把结果包在 `content[].text` 里，正文才是一段 JSON 字符串——而实时行情那段
 * 是**数组**字符串（`[{…}]`），只判 `{` 开头会把整只股票的报价吞成空对象。
 * 这里数组与对象两种开头都认，取数组首元素。
 */
function object(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 3 || value === null || value === undefined) return {}
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text.startsWith('{') && !text.startsWith('[')) return {}
    try {
      return object(JSON.parse(text), depth + 1)
    } catch {
      return {}
    }
  }
  if (Array.isArray(value)) {
    const first = value[0]
    return typeof first === 'object' && first !== null ? (first as Record<string, unknown>) : {}
  }
  if (typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  if (record.data !== undefined) {
    const inner = object(record.data, depth + 1)
    if (Object.keys(inner).length > 0) return inner
  }
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      const inner = object((block as { text?: unknown }).text, depth + 1)
      if (Object.keys(inner).length > 0) return inner
    }
  }
  return record
}

/* ── 财务：单季差分 ─────────────────────────────────────────────────────── */

/**
 * 把指标接口的累计值还原成单季序列。
 *
 * 单季营收优先用 `quarterOperatingRevenue`（接口直接给的），再用累计差分交叉校验；
 * 两者偏差超过 1% 说明这个原始字段不可信（海尔智家该字段曾返回 1.5 亿而实际 773 亿），
 * 此时一律以差分值为准，原始值弃用。
 */
function buildFin(indicators: Record<string, unknown>[]): FinRow[] {
  const byPeriod = new Map<string, Record<string, unknown>>()
  for (const row of indicators) {
    const period = dateText(row.endDate)
    if (period === '') continue
    // 同一报告期可能重复下发，保留先到的（接口按时间倒序时先到的是最新口径）。
    if (!byPeriod.has(period)) byPeriod.set(period, row)
  }

  const periods = [...byPeriod.keys()].sort()
  const quarterOf = (period: string, row: Record<string, unknown>): number => {
    const given = num(row.quarter)
    if (given !== null && given >= 1 && given <= 4) return Math.trunc(given)
    return Math.floor((Number(period.slice(5, 7)) - 1) / 3) + 1
  }

  const cumNp = new Map<string, number>()
  const cumRev = new Map<string, number>()
  for (const period of periods) {
    const row = byPeriod.get(period)!
    const np = num(row.npFromParentCompanyOwners)
    const rev = num(row.operatingReenue) ?? num(row.operatingRevenue)
    if (np !== null) cumNp.set(period, np)
    if (rev !== null) cumRev.set(period, rev)
  }

  const key = (year: number, quarter: number): string => `${year}-Q${quarter}`
  const cumMap = new Map<string, number>()
  for (const period of periods) {
    const row = byPeriod.get(period)!
    const q = quarterOf(period, row)
    const y = Number(period.slice(0, 4))
    const np = cumNp.get(period)
    const rev = cumRev.get(period)
    if (np !== undefined) cumMap.set(`np|${key(y, q)}`, np)
    if (rev !== undefined) cumMap.set(`rev|${key(y, q)}`, rev)
  }

  const single = (kind: 'np' | 'rev', year: number, quarter: number): number | null => {
    const current = cumMap.get(`${kind}|${key(year, quarter)}`)
    if (current === undefined) return null
    if (quarter === 1) return current
    const previous = cumMap.get(`${kind}|${key(year, quarter - 1)}`)
    return previous === undefined ? null : current - previous
  }

  const out: FinRow[] = []
  for (const period of periods) {
    const row = byPeriod.get(period)!
    const q = quarterOf(period, row)
    const y = Number(period.slice(0, 4))
    const sinNp = single('np', y, q)
    const sinRev = single('rev', y, q)
    const sinNpLy = single('np', y - 1, q)
    const sinRevLy = single('rev', y - 1, q)
    const ocf = num(row.netOperateCashFlow)
    const cumNpValue = cumNp.get(period) ?? null
    const cumRevValue = cumRev.get(period) ?? null
    const cash = num(row.goodsSaleServiceRenderCash)
    const cashToRev = cash !== null && sinRev !== null && sinRev > 0 ? round(cash / sinRev, 2) : null

    out.push({
      period,
      quarter: q,
      sinRev,
      sinNp,
      sinRevYoy: sinRev !== null && sinRevLy !== null && sinRevLy > 0 ? round(sinRev / sinRevLy * 100 - 100, 1) : null,
      sinNpYoy: sinNp !== null && sinNpLy !== null && sinNpLy > 0 ? round(sinNp / sinNpLy * 100 - 100, 1) : null,
      gm: num(row.grossIncomeRatio),
      roe: num(row.roeWeightedRate),
      debt: num(row.debtAssetsRatio),
      ocfNp: ocf !== null && cumNpValue !== null && cumNpValue !== 0 ? round(ocf / cumNpValue, 2) : null,
      cashToRev,
      artDays: num(row.artDays),
      invDays: num(row.inventoryTDays),
      cumRev: cumRevValue,
      cumNp: cumNpValue,
      netMargin: cumRevValue !== null && cumRevValue !== 0 && cumNpValue !== null ? round(cumNpValue / cumRevValue * 100, 2) : null,
      ocf,
    })
  }
  return out
}

/* ── 经营状态 ───────────────────────────────────────────────────────────── */

/**
 * 经营状态由 report.ts 的 judgeStrength 判定（四路信号 + 往回看的方向延续性），
 * 这里只负责无财务数据标的的兜底档位——数据不足就明说，不猜方向。
 */
function strengthFallback(): StockRow['strength'] {
  return { code: 'S0', label: strengthLabel('S0'), hint: strengthHint('S0'), reason: '财务接口未返回可解析的报告期' }
}

/* ── 派生指标 ───────────────────────────────────────────────────────────── */

/**
 * 把一只标的算成一张指标表，卡片规则只读这张表。
 *
 * 所有比例都按「可比口径」算：资金用净额占成交额/市值，价格用对均线偏离，
 * 财务用百分点差与倍数。绝对额（净流出 1 亿）在不同市值的标的上没有可比性，
 * 这是原工作台反复强调的一条。
 */
function metricsOf(input: {
  fin: FinRow[]
  closes: number[]
  price: number | null
  pe: number | null
  pb: number | null
  amount: number | null
  mv: number | null
  flow: { main: number | null; main5: number | null } | null
}): Metrics {
  const fin = input.fin
  const last = fin.at(-1)
  const closes = input.closes
  const price = input.price

  const ratio = (numerator: number | null, denominator: number | null, scale = 1): number | null => {
    if (numerator === null || denominator === null || denominator === 0) return null
    return round(numerator / denominator * scale, 2)
  }

  const change = (value: number | null, base: number | null): number | null => {
    if (value === null || base === null || base <= 0) return null
    return round(value / base * 100 - 100, 2)
  }

  // 营收同比连负季数：从最新一期往回数，遇到非负就停。
  let negStreak: number | null = null
  if (last) {
    negStreak = 0
    for (let index = fin.length - 1; index >= 0; index -= 1) {
      const value = fin[index]!.sinRevYoy
      if (value !== null && value < 0) negStreak += 1
      else break
    }
  }

  const gmChg4 = last?.gm !== null && last?.gm !== undefined && fin.at(-5)?.gm !== null && fin.at(-5)?.gm !== undefined
    ? round(last.gm - fin.at(-5)!.gm!, 2)
    : null

  const cashSeries = fin.slice(-4).map(row => row.cashToRev).filter((value): value is number => value !== null)
  const cashAvg4 = cashSeries.length === 0
    ? null
    : round(cashSeries.reduce((sum, value) => sum + value, 0) / cashSeries.length, 2)
  const cashLast = last?.cashToRev ?? null

  const invChg4 = last?.invDays !== null && last?.invDays !== undefined && fin.at(-5)?.invDays !== null && fin.at(-5)?.invDays !== undefined && fin.at(-5)!.invDays! > 0
    ? round(last.invDays / fin.at(-5)!.invDays! * 100 - 100, 1)
    : null

  const window60 = closes.slice(-60)
  const ma = (days: number): number | null => {
    if (closes.length < days) return null
    const slice = closes.slice(-days)
    return round(slice.reduce((sum, value) => sum + value, 0) / slice.length, 2)
  }

  const ret = (days: number): number | null => {
    if (closes.length <= days) return null
    return change(closes[closes.length - 1]!, closes[closes.length - 1 - days]!)
  }

  // 连续下跌日数：从末尾往回数，收盘低于前一日就继续。
  let downStreak = 0
  for (let index = closes.length - 1; index > 0; index -= 1) {
    if (closes[index]! < closes[index - 1]!) downStreak += 1
    else break
  }

  const peak = closes.length > 0 ? Math.max(...closes) : null
  const ma20 = ma(20)
  const ma60 = ma(60)

  // 资金口径：净额单位万元，成交额与市值单位亿元。
  // 万元 / 亿元 = ×1e4 / ×1e8 = ÷1e4，再 ×100 得百分数。
  const mainRatio = input.flow?.main !== null && input.flow?.main !== undefined && input.amount !== null
    ? round(input.flow.main / (input.amount * 100), 2)
    : null
  const main5Mv = input.flow?.main5 !== null && input.flow?.main5 !== undefined && input.mv !== null
    ? round(input.flow.main5 / (input.mv * 100), 3)
    : null

  return {
    sinRevYoy: last?.sinRevYoy ?? null,
    sinNpYoy: last?.sinNpYoy ?? null,
    negStreak,
    revNpGap: last?.sinRevYoy !== null && last?.sinRevYoy !== undefined && last?.sinNpYoy !== null && last?.sinNpYoy !== undefined
      ? round(last.sinRevYoy - last.sinNpYoy, 1)
      : null,
    gm: last?.gm ?? null,
    gmChg4,
    ocfNp: last?.ocfNp ?? null,
    cashAvg4,
    cashLast,
    artDays: last?.artDays ?? null,
    invChg4,
    debt: last?.debt ?? null,
    mainRatio,
    main5Mv,
    ret5: ret(5),
    ret20: ret(20),
    ma60Gap: price !== null && ma60 !== null ? round((price / ma60 - 1) * 100, 2) : null,
    hi60Gap: price !== null && window60.length > 0 ? round((price / Math.max(...window60) - 1) * 100, 2) : null,
    lo60Gap: price !== null && window60.length > 0 ? round((price / Math.min(...window60) - 1) * 100, 2) : null,
    ddHigh: price !== null && peak !== null && peak > 0 ? round((price / peak - 1) * 100, 2) : null,
    downStreak,
    pe: input.pe,
    pb: input.pb,
    ma20Gap: price !== null && ma20 !== null ? round((price / ma20 - 1) * 100, 2) : null,
    ret1y: closes.length > 0 && price !== null ? change(closes[closes.length - 1]!, closes[0]!) : null,
    mv: input.mv,
  }
}

/* ── 取数 ───────────────────────────────────────────────────────────────── */

interface ToolCallLike {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
}

interface BatchResultLike {
  results: { callId: string; result: { isError: boolean; value?: unknown; content?: unknown } }[]
}

interface ToolsExecuteLike {
  execute?(input: { calls: readonly ToolCallLike[]; signal: AbortSignal }): Promise<BatchResultLike>
}

function serverOf(config: ResolvedConfig, tail: string): { name: string } | undefined {
  return config.servers.find(server => server.url.replace(/\/+$/, '').endsWith(`/${tail}`))
}

/**
 * 防御解包批次首个结果。
 *
 * 网关未注册 / 未连接时宿主的 tools.execute 会返回没有 results 的对象，
 * 直接 `batch.results[0]` 会炸「Cannot read properties of undefined (reading '0')」——
 * 这正是换新电脑后第一轮生成报的错。这里把三种空态（无 batch / 无 results / 空数组）
 * 归一成 undefined，由调用方给一句人话原因。
 */
function firstResult(batch: BatchResultLike | undefined | null): BatchResultLike['results'][number] | undefined {
  if (!batch || !Array.isArray(batch.results)) return undefined
  return batch.results[0]
}

/**
 * 一次工具调用；失败返回人话原因，不抛错——单只股票失败不该拖垮整轮生成。
 *
 * 两条通路：宿主把网关挂上了就优先走宿主（Agent 也能直接用这些工具）；
 * 宿主没有这台工具（缺 mcp-manager 的旧版本、或某个网关没挂上）就走内置直连，
 * 网关本身就是标准 MCP 端点，直连拿到的结果与宿主完全同构。
 */
async function callOne(
  ctx: Context,
  config: ResolvedConfig,
  tail: string,
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  const tools = ctx.tools as unknown as ToolsExecuteLike
  const server = serverOf(config, tail)
  if (!server) return { ok: false, reason: `配置里没有 ${tail} 网关` }

  const name = `mcp__${server.name}__${tool}`
  const direct = activeDirect()
  const hostHas = hasTool(ctx, name)

  if (direct !== null && !hostHas) {
    try {
      const value = await direct.call(server.name, tool, args, signal)
      return { ok: true, value }
    } catch (error) {
      return { ok: false, reason: `${tool}：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  if (typeof tools.execute !== 'function') {
    if (direct === null) return { ok: false, reason: '宿主没有 tools.execute 入口' }
  }

  try {
    const batch = await tools.execute!({
      calls: [{
        type: 'tool-call',
        id: `${tool}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        arguments: JSON.stringify(args),
      }],
      signal,
    })
    const first = firstResult(batch)
    if (!first) {
      // 宿主没返回结果：如果直连通道在，最后再试一次，免得白瞎一台能连的网关。
      if (direct !== null) {
        try {
          const value = await direct.call(server.name, tool, args, signal)
          return { ok: true, value }
        } catch (error) {
          return {
            ok: false,
            reason: `${server.name} 网关没有返回结果（宿主未注册该网关，直连也失败：${error instanceof Error ? error.message : String(error)}）`,
          }
        }
      }
      return { ok: false, reason: `${server.name} 网关没有返回结果（多半是网关未注册或没连上，看面板「数据网关」一栏）` }
    }
    if (first.result.isError) {
      // 错误正文可能在 value 里，也可能只在 content[] 里；都认不出来时把原始载荷
      // 打到控制台，别让「网关返回错误」这种没信息量的字眼挡住排障。
      const detail = brief(first.result.value) ?? brief(first.result.content)
      console.warn(`${TAG} 工具调用失败 ${tool}：`, JSON.stringify(first.result).slice(0, 500))
      return { ok: false, reason: detail ? `${tool}：${detail}` : `${tool}：网关返回错误` }
    }
    return { ok: true, value: first.result.value ?? first.result.content }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** 宿主工具表里有没有这个名字；读不到就当作没有。 */
function hasTool(ctx: Context, name: string): boolean {
  try {
    const tools = ctx.tools as unknown as { definitions?(): readonly { name: string }[] }
    return tools.definitions?.().some(tool => tool.name === name) === true
  } catch {
    return false
  }
}

function brief(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim().slice(0, 120)
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const text = record.message ?? record.error ?? record.msg
    if (typeof text === 'string' && text.trim() !== '') return text.slice(0, 120)
    // MCP 结果常把正文包在 content[].text 里（成功、失败同一包装）
    if (Array.isArray(record.content)) {
      for (const block of record.content) {
        const t = (block as Record<string, unknown> | null)?.text
        if (typeof t === 'string' && t.trim() !== '') return t.trim().slice(0, 120)
      }
    }
    // 兜底：压成一行 JSON，宁可粗糙也不要没信息量
    try {
      const json = JSON.stringify(value)
      if (typeof json === 'string' && json !== '{}' && json !== 'null') return json.slice(0, 120)
    } catch { /* 环状对象之类，忽略 */ }
  }
  return null
}

/** 并发池：跑完一批再开下一批，顺序不重要，进度按完成数累加。 */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const index = cursor
      cursor += 1
      const task = tasks[index]
      if (task) results[index] = await task()
    }
  })
  await Promise.all(workers)
  return results
}

/* ── 主流程 ─────────────────────────────────────────────────────────────── */

export interface BuildOptions {
  onProgress?(stage: string, done: number, total: number): void
  signal: AbortSignal
}

/** 一只股票的全部原料，取完再算，避免边取边算时字段顺序耦合。 */
interface Raw {
  code: string
  name: string
  market: string
  isStop: boolean
  realtime: Record<string, unknown>
  detail: Record<string, unknown>
  history: Record<string, unknown>[]
  flow: Record<string, unknown>
  blocks: Record<string, unknown>[]
  indicators: Record<string, unknown>[]
  cashflow: Record<string, unknown>[]
  research: Record<string, unknown>[]
  announcement: Record<string, unknown>[]
  errors: string[]
}

export async function buildSnapshot(
  ctx: Context,
  config: ResolvedConfig,
  options: BuildOptions,
): Promise<Snapshot> {
  const started = Date.now()
  const total = 2 // 自选股清单 + 晨会，逐股调用在拿到清单后再加
  const ai = readAiSettings()
  const errors: string[] = []
  let done = 0
  const report = (stage: string, expected: number): void => {
    options.onProgress?.(stage, done, expected)
  }

  report('读取自选股清单', total)

  const listResult = await callOne(ctx, config, 'optional-stock', 'get_optional_stock_list', { group: 'all' }, options.signal)
  done += 1
  if (!listResult.ok) {
    throw new Error(`读取自选股失败：${listResult.reason}`)
  }
  const rawList = rows(listResult.value)
  if (rawList.length === 0) {
    throw new Error('账号下的自选股是空的：先在客户端里加几只股票，再来生成工作台。')
  }

  const truncated = rawList.length > POOL_LIMIT
  const pool0 = rawList.slice(0, POOL_LIMIT)
  const expected = done + pool0.length * CALLS.length + 1

  report(`读取自选股清单：${pool0.length} 只`, expected)

  const raws = await pool(
    pool0.map(item => async (): Promise<Raw> => {
      const code = String(item.code ?? '').trim()
      const raw: Raw = {
        code,
        name: String(item.name ?? item.stockLongName ?? code),
        market: String(item.market ?? ''),
        isStop: Number(item.isStop ?? 0) === 1 || item.isStop === true,
        realtime: {},
        detail: {},
        history: [],
        flow: {},
        blocks: [],
        indicators: [],
        cashflow: [],
        research: [],
        announcement: [],
        errors: [],
      }

      const localErrors: string[] = []
      const run = async (call: typeof CALLS[number]): Promise<unknown> => {
        const result = await callOne(ctx, config, call.tail, call.tool, { code, ...call.args }, options.signal)
        done += 1
        if (!result.ok) {
          localErrors.push(`${call.label}：${result.reason}`)
          report(`取数中 ${raw.name}（${code}）`, expected)
          return null
        }
        report(`取数中 ${raw.name}（${code}）`, expected)
        return result.value
      }

      const [
        realtime, detail, history, flow, blocks, indicators, cashflow, research, announcement,
      ] = await Promise.all(CALLS.map(run))

      raw.realtime = object(realtime)
      raw.detail = object(detail)
      raw.history = rows(history)
      raw.flow = object(flow)
      raw.blocks = rows(blocks)
      raw.indicators = rows(indicators)
      raw.cashflow = rows(cashflow)
      raw.research = rows(research)
      raw.announcement = rows(announcement)
      raw.errors = localErrors
      return raw
    }),
    CONCURRENCY,
  )

  report('汇总券商晨会', expected)
  const morningResult = await callOne(ctx, config, 'news', 'get_market_research', { queryName: '晨会' }, options.signal)
  done += 1
  report('汇总券商晨会', expected)

  const morning: MorningItem[] = morningResult.ok
    ? rows(morningResult.value).slice(0, 20).map(item => {
      const content = String(item.content ?? '').replace(/[\u3000\xa0]/g, ' ').trim()
      return {
        date: dateText(item.infoPubDate),
        time: timeText(item.infoPubDate),
        media: String(item.media ?? ''),
        title: String(item.title ?? '晨会纪要'),
        // 汇总块的盘面/宏观/行业主线都要从正文里抽，截太短会抽不出句子；
        // 1600 字符覆盖实测最短纪要，超长部分对抽取无增量。
        content: content.slice(0, 1600),
        chars: content.length,
        url: String(item.h5JumpUrl ?? item.jumpUrl ?? ''),
      }
    }).filter(item => item.title !== '' && item.date !== '')
    : []

  if (!morningResult.ok) errors.push(`晨会：${morningResult.reason}`)

  // 上一期快照：只用于算「上次变化」，读不到就全员首次建档。
  const prev = readSnapshot()
  const prevMap = new Map<string, { label: string; yoy: number | null; asof: string }>()
  if (prev && prev.generatedAt) {
    const asof = prev.generatedAt.slice(5, 10)
    for (const s of prev.stocks) {
      prevMap.set(s.code, { label: s.strength.label, yoy: s.metrics.sinRevYoy ?? null, asof })
    }
  }

  const stocks = raws.map(toStockRow)
  for (const stock of stocks) {
    stock.same = changeText(prevMap.get(stock.code), stock.strength.label, stock.metrics.sinRevYoy ?? null)
  }

  // AI 解读复用：报告内容没变（指纹一致）就沿用上一轮的解读，同日重算不再烧模型调用。
  if (prev) {
    const cached = new Map(prev.stocks.filter(s => s.reportAi).map(s => [s.code, s]))
    for (const row of stocks) {
      const old = cached.get(row.code)
      if (old?.reportAi && old.reportAiKey === row.reportAiKey) {
        row.reportAi = old.reportAi
        row.reportAiReason = null
      }
    }
  }

  const hits = stocks.reduce((sum, stock) => sum + stock.cards.length, 0)
  const coreHits = stocks.reduce((sum, stock) => sum + stock.cards.filter(card => card.core).length, 0)
  const covered = stocks.filter(stock => stock.status === 'full').length
  const quoteOnly = stocks.filter(stock => stock.status === 'quote').length
  const missing = stocks.length - covered - quoteOnly

  const now = new Date()
  const tradeDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  // 交易日 15:00 前取到的价格是盘中价，必须在页面上标出来。
  const weekday = now.getDay()
  const intraday = weekday >= 1 && weekday <= 5 && now.getHours() < 15

  // 晨会汇总块：规则抽取（盘面/宏观/行业主线/我的票/覆盖），只取单个交易日。
  const morningBrief = buildMorningBrief(
    morning.map(item => ({ date: item.date, time: item.time, media: item.media, title: item.title, content: item.content, chars: item.chars, url: item.url })),
    stocks.map(stock => stock.name),
    tradeDate,
    now.toISOString().slice(0, 16).replace('T', ' '),
  )

  // 晨会 AI 导读：只喂已抽事实给大模型润色，校验不过/没配模型都退回规则稿，
  // 未产出原因写进 polishReason（页面占位卡展示，不让用户对着空白猜）。
  if (morningBrief) {
    if (!ai.morning) {
      morningBrief.polish = null
      morningBrief.polishReason = '已在右上角「AI 解读」里关闭晨会 AI 导读；下方规则抽取内容不受影响。'
    } else {
      try {
        const outcome = await llmPolish(ctx, morningBrief)
        morningBrief.polish = outcome.result
        morningBrief.polishReason = outcome.reason
      } catch (error) {
        console.error(TAG, '晨会 AI 导读失败，退回规则稿', error)
        morningBrief.polish = null
        morningBrief.polishReason = `调用异常（${error instanceof Error ? error.message : String(error)}），已退回规则稿`
      }
    }
  }

  // 组合层：等权观察池。无数据品种作为暗仓披露，不计入指标。
  // 只让「覆盖完整」的票进计算（与原版 portfolio.py 的 grade=="有数据" 同口径）：
  // 退市/冷门票虽有稀疏 K 线，混进日期交集会把共同交易日拉到 60 以下，误报「数据不足」。
  const portfolio = buildPortfolio(
    stocks.filter(stock => stock.status === 'full').map(stock => ({
      code: stock.code,
      name: stock.name,
      industry: stock.industry,
      price: stock.price,
      pe: stock.pe,
      mv: stock.mv,
      ret1y: stock.ret1y,
      bars: stock.bars,
    })),
    stocks.length,
    stocks
      .filter(stock => stock.status !== 'full')
      .map(stock => ({ name: stock.name, market: stock.marketLabel, status: stock.status === 'quote' ? '仅行情覆盖' : '无数据' })),
    tradeDate,
  )

  const snapshot: Snapshot = {
    version: 2,
    pluginVersion: PLUGIN_VERSION,
    generatedAt: now.toISOString(),
    tradeDate,
    session: intraday ? 'intraday' : 'close',
    tookMs: Date.now() - started,
    baseUrl: config.baseUrl,
    stats: {
      pool: stocks.length,
      covered,
      quoteOnly,
      missing,
      hits,
      coreHits,
      cardsEvaluated: stocks.filter(stock => stock.fin.length > 0).length,
      morning: morning.length,
      errors: errors.length + rawWithErrors(raws),
      truncated,
    },
    stocks,
    morning,
    morningBrief,
    portfolio,
    errors: [...errors, ...raws.flatMap(raw => raw.errors.map(message => `${raw.code} ${message}`))].slice(0, 20),
  }

  if (truncated) {
    snapshot.errors.push(`自选股共 ${rawList.length} 只，本次只取了前 ${POOL_LIMIT} 只`)
  }

  return snapshot
}

/** 至少有一条接口报错的标的数——关心的是「多少只不完整」，不是错误总条数。 */
function rawWithErrors(raws: Raw[]): number {
  return raws.filter(raw => raw.errors.length > 0).length
}

/** 把原料算成一行可渲染的股票。每个字段要么是实测值，要么是 null，不填 0。 */
function toStockRow(raw: Raw): StockRow {
  const realtime = raw.realtime
  const detail = raw.detail
  const marketLabel = MARKET_LABEL[raw.market] ?? (raw.market === '' ? '未知' : `市场 ${raw.market}`)

  // 零价与「没给」必须分开：搜特退债是字段缺失，晶赛科技是给了 0.0（代码已切换）。
  const rawPrice = num(realtime.currentPrice) ?? num(detail.currentPrice)
  const zeroQuote = rawPrice !== null && rawPrice <= 0
  const price = rawPrice !== null && rawPrice > 0 ? round(rawPrice, 2) : null
  // 价格没采信就把涨跌幅一起置空，否则会渲染出 -100% 的假跌幅。
  const pct = price === null ? null : round((num(realtime.changePriceRate) ?? 0) * 100, 2)
  const amount = round((num(realtime.totalAmount) ?? 0) / 1e8, 2)

  const fin = buildFin(raw.indicators)
  const hasFin = fin.length > 0
  const hasQuote = price !== null

  const status: StockRow['status'] = hasQuote && hasFin ? 'full' : hasQuote ? 'quote' : 'none'

  let note = ''
  if (!hasQuote) {
    if (raw.isStop) note = '该标的已停牌或退市，行情接口返回空值'
    else if (zeroQuote) note = `行情接口返回零价（${String(realtime.stockLongName ?? '无成交')}），属代码变更或长期无成交，未采信为有效报价`
    else if (raw.market === '7183') note = '北交所个股行情接口未返回数据（代码映射或板块适配问题，不是市场不覆盖）'
    else if (raw.market === '8448') note = '港股仅提供实时报价，无历史行情与财务报表接口'
    else if (raw.market === '4361' || raw.market === '7172') note = '该品种类型（ETF／债券）不在个股基本面研判的覆盖范围'
    else note = '行情接口未返回数据，具体原因待核'
  } else if (!hasFin) {
    note = `仅提供实时行情；财务接口未覆盖该品种（${marketLabel}）`
  }

  // 日线：先按日期升序，再算区间指标。窗口长度如实记录，不假定「请求 250 就返回 250」。
  const bars: { date: string; close: number }[] = []
  for (const item of raw.history) {
    const date = dateText(item.tradingDate)
    const close = num(item.closePrice)
    if (date === '' || close === null) continue
    const rounded = round(close, 2)
    // 低价债 0.004 元四舍五入后是 0，留着会把均线和区间位置一起带偏。
    if (rounded > 0) bars.push({ date, close: rounded })
  }
  bars.sort((a, b) => a.date.localeCompare(b.date))
  const closes = bars.map(bar => bar.close)
  const win = bars.length > 0
    ? { from: bars[0]!.date, to: bars[bars.length - 1]!.date, days: bars.length }
    : null

  let ret1y: number | null = null
  let mdd1y: number | null = null
  let vol1y: number | null = null
  let high1y: number | null = null
  let low1y: number | null = null
  if (closes.length >= 60) {
    const first = closes[0]!
    const lastClose = closes[closes.length - 1]!
    let peak = first
    let drawdown = 0
    for (const close of closes) {
      peak = Math.max(peak, close)
      drawdown = Math.min(drawdown, close / peak - 1)
    }
    const returns: number[] = []
    for (let index = 1; index < closes.length; index += 1) {
      const previous = closes[index - 1]!
      returns.push(closes[index]! / previous - 1)
    }
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
    const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length
    ret1y = round((lastClose / first - 1) * 100, 1)
    mdd1y = round(drawdown * 100, 1)
    vol1y = round(Math.sqrt(variance) * Math.sqrt(250) * 100, 1)
    high1y = Math.max(...closes)
    low1y = Math.min(...closes)
  }

  const ma = (days: number): number | null => {
    if (closes.length < days) return null
    const window = closes.slice(-days)
    return round(window.reduce((sum, value) => sum + value, 0) / window.length, 2)
  }

  const flowRaw = raw.flow
  const group = (key: string): number => {
    const node = flowRaw[key]
    if (typeof node !== 'object' || node === null) return 0
    const record = node as Record<string, unknown>
    return (num(record.turnover_in) ?? 0) - (num(record.turnover_out) ?? 0)
  }
  const flow = Object.keys(flowRaw).length === 0
    ? null
    : {
      date: String(flowRaw.date ?? ''),
      main: round((group('super_grp') + group('large_grp')) / 1e4, 0),
      super: round(group('super_grp') / 1e4, 0),
      large: round(group('large_grp') / 1e4, 0),
      main5: round((group('super5_grp') + group('large5_grp')) / 1e4, 0),
      super5: round(group('super5_grp') / 1e4, 0),
    }

  const events: StockRow['events'] = []
  for (const item of raw.research) {
    const date = dateText(item.infoPubDate)
    if (date === '') continue
    events.push({
      date,
      type: '研报',
      title: String(item.infoTitle ?? '').slice(0, 60),
      org: String(item.media ?? ''),
      rating: String(item.currentRatingName ?? ''),
      url: String(item.jumpUrl ?? ''),
    })
  }
  for (const item of raw.announcement) {
    const date = dateText(item.infoPubDate ?? item.pubDate)
    if (date === '') continue
    events.push({
      date,
      type: '公告',
      title: String(item.infoTitle ?? item.title ?? '').slice(0, 60),
      org: '',
      rating: '',
      url: String(item.jumpUrl ?? ''),
    })
  }
  events.sort((a, b) => b.date.localeCompare(a.date))

  const pe = num(detail.pe)
  const pb = num(detail.pb)
  const mv = round((num(detail.totalMV) ?? 0) / 10000, 0) || null
  const metrics = metricsOf({ fin, closes, price, pe, pb, amount: amount > 0 ? amount : null, mv, flow })

  // 口径体检：勾稽/收现比/报告期完整性/单季字段，fail 的字段在报告里整体退出判断。
  const auditResult = audit(raw.indicators, raw.cashflow)
  const health = auditResult.checks

  const barsOut = bars.slice(-TREND_POINTS).map(bar => ({ d: bar.date, c: bar.close }))

  // 九章研判报告与经营状态：judgeStrength 是唯一判定，报告与展示读同一份。
  const reportInput: Parameters<typeof buildReport>[0] = {
    fin: fin as FinLike[],
    price,
    pe,
    pb,
    mv,
    ret1y,
    mdd1y,
    vol1y,
    high1y,
    low1y,
    win,
    flow,
    blocks: raw.blocks
      .map(item => (Array.isArray(item) ? String(item[1] ?? '') : ''))
      .filter(item => item !== '')
      .slice(0, 8),
    events,
    closes,
    health,
    audit: auditResult,
    tradeDate: '',
  }
  const report = hasFin ? buildReport(reportInput) : null
  const strength: StockRow['strength'] = report
    ? { code: report.strength, label: strengthLabel(report.strength), hint: strengthHint(report.strength), reason: report.strengthReason }
    : strengthFallback()

  const enrich: EnrichTexts | null = enrichTexts(fin as FinLike[])
  const card = buildCardTexts(reportInput, report)

  const row: StockRow = {
    code: raw.code,
    name: raw.name,
    market: raw.market,
    marketLabel,
    price,
    pct,
    amount: amount > 0 ? amount : null,
    pe,
    pb,
    mv,
    eps: num(detail.eps),
    bps: num(detail.naps),
    industry: String(detail.industry ?? ''),
    city: String(detail.city ?? ''),
    controller: String(detail.actualController ?? ''),
    business: String(detail.businessMajor ?? '').slice(0, 120),
    status,
    note,
    quoteState: zeroQuote ? 'zero' : price !== null ? 'ok' : 'empty',
    flow,
    blocks: reportInput.blocks,
    fin: fin.slice(-8),
    bars: barsOut,
    win,
    ret1y,
    mdd1y,
    vol1y,
    high1y,
    low1y,
    ma20: ma(20),
    ma5: ma(5),
    ma60: ma(60),
    metrics,
    strength,
    events: events.slice(0, 6),
    cards: evaluate(metrics),
    health,
    brief: enrich?.brief ?? '数据不足，暂无一句话结论',
    impactText: enrich?.impactText ?? '',
    streak: enrich?.streak ?? 0,
    gmDelta: enrich?.gmDelta ?? null,
    report,
    reportAi: null,
    reportAiReason: null,
    reportAiKey: reportKeyOf(report),
    trendState: shortTrend(reportInput),
    same: '首次建档',
    card,
    watchShort: card.watchShort,
  }

  return row
}

/* ── 报告级 AI 解读 ─────────────────────────────────────────────────────── */

/**
 * 解读输入指纹：报告期 + 总述 + 全部结论。内容没变就不值得再烧一次模型调用
 * （同日多次「重新生成」很常见，行情刷新不会改变九章结论）。
 */
function reportKeyOf(report: Report | null): string {
  if (!report) return ''
  const body = [report.verdict, ...report.conclusions.map(c => `${c.tag}${c.text}`)].join('|')
  let h = 5381
  for (let i = 0; i < body.length; i += 1) h = ((h << 5) + h + body.charCodeAt(i)) | 0
  return `${report.period}:${h.toString(36)}`
}

/** 「财务明细」是整张表、「数据说明与免责」是口径声明——喂给解读只会稀释信号。 */
const AI_SKIP_SECTIONS = ['财务明细', '数据说明与免责']

/** 把一行股票组装成解读事实包：只取已成句的内容，表格数据不喂。 */
export function reportAiFactsOf(row: StockRow): ReportAiFacts | null {
  const report = row.report
  if (report === null) return null
  const trend = row.trendState
  const metrics: string[] = []
  const put = (label: string, v: number | null | undefined, unit = '') => {
    if (v !== null && v !== undefined) metrics.push(`${label} ${v}${unit}`)
  }
  put('现价', row.price, ' 元')
  put('PE(TTM)', row.pe, ' 倍')
  put('PB', row.pb, ' 倍')
  put('近一年涨跌幅', row.ret1y, '%')
  put('近一年最大回撤', row.mdd1y, '%')
  put('单季营收同比', row.metrics.sinRevYoy, '%')
  put('单季净利同比', row.metrics.sinNpYoy, '%')
  put('毛利率', row.metrics.gm, '%')
  put('经营现金流／净利', row.metrics.ocfNp, ' 倍')
  if (trend) {
    metrics.push(`短期走势定档 ${trend.state}`)
    put('近 5 日涨跌幅', trend.r5, '%')
    put('近 20 日涨跌幅', trend.r20, '%')
  }
  if (row.flow && row.flow.main5 !== null) metrics.push(`5 日主力净流入 ${row.flow.main5} 万元`)

  const sections = report.sections
    .filter(sec => !AI_SKIP_SECTIONS.some(skip => sec.title.startsWith(skip)))
    .map(sec => {
      const lines: string[] = []
      for (const b of sec.bullets.slice(0, 4)) {
        const v = String(b.v ?? '').replace(/\s+/g, ' ').trim()
        if (v !== '' && v !== '—') lines.push(`${b.k}：${v}`.slice(0, 110))
      }
      for (const c of sec.cases.slice(0, 4)) {
        lines.push(`若${c.cond}，则${c.mean}`.slice(0, 110))
      }
      for (const w of sec.warns.slice(0, 2)) lines.push(`口径：${w}`.slice(0, 110))
      return { title: sec.title, lead: String(sec.lead ?? '').slice(0, 200), lines }
    })

  return {
    name: row.name,
    code: row.code,
    industry: row.industry,
    verdict: report.verdict,
    strength: report.strength,
    conclusions: report.conclusions.map(c => ({ tag: c.tag, text: c.text })),
    sections,
    metrics,
    period: report.period,
  }
}

export interface EnrichAiOptions {
  signal?: AbortSignal
  /** 每产出一条回调一次，用于写盘与进度文案 */
  onOne?: (done: number, total: number, row: StockRow) => void
  /** 总预算：到点还没轮到的直接标记原因，不让用户为了 15 条解读干等 */
  budgetMs?: number
}

/** 并发数：模型侧按路由限流，4 路能吃满单账号又不会把首连拖垮。 */
const AI_CONCURRENCY = 4

/**
 * 给有报告的标的逐只生成 AI 解读。
 *
 * 走「规则稿先出、解读后补」的两段式：快照已落盘（页面能看九章），这里每产出
 * 一条就回调一次写盘，前端轮询就能看到解读逐只填上，而不是空白等两分钟。
 */
export async function enrichReportAi(
  ctx: Context,
  snapshot: Snapshot,
  options: EnrichAiOptions = {},
): Promise<number> {
  const targets = snapshot.stocks.filter(row => row.report !== null)
  if (targets.length === 0) return 0
  const deadline = Date.now() + (options.budgetMs ?? 240_000)
  let cursor = 0
  let done = 1
  let produced = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) return
      const index = cursor
      cursor += 1
      const row = targets[index]
      if (row === undefined) return

      if (row.reportAi !== null) {
        // 命中上一轮缓存（指纹相同）：直接沿用，不重复调模型。
      } else if (Date.now() > deadline) {
        row.reportAi = null
        row.reportAiReason = '本轮时间预算已用完，这一只没轮到；下次生成会补上。'
      } else {
        const facts = reportAiFactsOf(row)
        const outcome = facts === null
          ? { result: null, reason: '无可解读的报告内容' }
          : await reportAiOf(ctx, facts)
        row.reportAi = outcome.result
        row.reportAiReason = outcome.reason
        if (outcome.result !== null) produced += 1
      }
      options.onOne?.(done, targets.length, row)
      done += 1
    }
  }

  await Promise.all(Array.from({ length: Math.min(AI_CONCURRENCY, targets.length) }, worker))
  return produced
}

/** 对比上一轮快照生成「上次变化」文案（口径与原工作台 change_text 一致）。 */function changeText(
  old: { label: string; yoy: number | null; asof: string } | undefined,
  curLabel: string,
  curYoy: number | null,
): string {
  if (!old) return '首次建档'
  const base = old.asof || '上次'
  if (old.label !== curLabel) {
    return `对比 ${base}：经营状态 ${old.label} → ${curLabel}`
  }
  const oldYoy = old.yoy ?? 0
  const nowYoy = curYoy ?? 0
  if (Math.abs(oldYoy - nowYoy) > 1) {
    return `对比 ${base}：单季营收同比 ${old.yoy === null ? '—' : `${old.yoy}%`} → ${curYoy === null ? '—' : `${curYoy}%`}`
  }
  return `对比 ${base} 无实质变化`
}

/* ── 落盘与进度 ─────────────────────────────────────────────────────────── */

export function dataDir(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'research-workbench')
}

const SNAPSHOT_FILE = 'snapshot.json'

export function readSnapshot(): Snapshot | null {
  try {
    const text = readFileSync(join(dataDir(), SNAPSHOT_FILE), 'utf8')
    const value = JSON.parse(text) as Snapshot
    return value.version === 2 && Array.isArray(value.stocks) ? value : null
  } catch {
    return null
  }
}

export function writeSnapshot(snapshot: Snapshot): void {
  try {
    const dir = dataDir()
    mkdirSync(dir, { recursive: true })
    const target = join(dir, SNAPSHOT_FILE)
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600 })
    renameSync(temp, target)
  } catch (error) {
    console.warn(`${TAG} 快照写盘失败（不影响本次查看）：${error instanceof Error ? error.message : String(error)}`)
    try {
      unlinkSync(join(dataDir(), `${SNAPSHOT_FILE}.${process.pid}.tmp`))
    } catch {
      /* 清不掉就算了，不能因为清理失败再抛一次 */
    }
  }
}

/** 生成进度是进程内的单例：同一时刻只允许跑一轮，避免两次点击打两遍 135 个接口。 */
let progress: BuildProgress = {
  state: 'idle',
  stage: '',
  done: 0,
  total: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
}

let running: Promise<void> | null = null

export function buildProgress(): BuildProgress {
  return progress
}

export function isBuilding(): boolean {
  return running !== null
}

/**
 * 启动一轮生成；已在跑时直接返回，不排队。
 *
 * 路由是「点一下就走」的语义：POST 立即回 200，页面靠轮询看进度。
 */
export function startBuild(ctx: Context, config: ResolvedConfig): BuildProgress {
  if (running) return progress

  progress = { state: 'running', stage: '准备取数', done: 0, total: 0, startedAt: new Date().toISOString(), finishedAt: null, error: null }
  const controller = new AbortController()

  running = (async () => {
    try {
      const snapshot = await buildSnapshot(ctx, config, {
        signal: controller.signal,
        onProgress: (stage, done, total) => {
          progress = { ...progress, state: 'running', stage, done, total }
        },
      })
      writeSnapshot(snapshot)

      // 第二段：规则稿已经可看，AI 解读逐只补。每出一条就写盘 + 推进度，
      // 页面轮询能看到解读一张张填上，而不是等 15 次调用全跑完才亮。
      // 这一段整体兜住：解读是加料，不能因为它失败把「已生成的规则稿」标成生成失败。
      if (readAiSettings().report) {
        try {
          const targets = snapshot.stocks.filter(row => row.report !== null)
          if (targets.length > 0) {
            // 全部命中缓存时不必打一段假进度
            const pending = targets.filter(row => row.reportAi === null).length
            if (pending > 0) {
              progress = { ...progress, state: 'running', stage: `AI 解读 0/${targets.length}`, done: 0, total: targets.length }
            }
            const produced = await enrichReportAi(ctx, snapshot, {
              signal: controller.signal,
              budgetMs: 240_000,
              onOne: (done) => {
                writeSnapshot(snapshot)
                progress = { ...progress, state: 'running', stage: `AI 解读 ${done}/${targets.length}`, done, total: targets.length }
              },
            })
            if (pending > 0) {
              console.info(`${TAG} 研判报告 AI 解读：${produced}/${targets.length} 只产出（其余走占位卡）`)
            }
          }
        } catch (error) {
          console.warn(`${TAG} 研判报告 AI 解读中断（规则稿不受影响）：${error instanceof Error ? error.message : String(error)}`)
          writeSnapshot(snapshot)
        }
      }

      progress = {
        ...progress,
        state: 'done',
        stage: `已生成 ${snapshot.stats.pool} 只标的`,
        done: progress.total,
        finishedAt: new Date().toISOString(),
        error: null,
      }
      console.info(`${TAG} 工作台已生成：${snapshot.stats.pool} 只标的、${snapshot.stats.hits} 张卡片、耗时 ${Math.round(snapshot.tookMs / 1000)}s`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      progress = { ...progress, state: 'error', stage: '生成失败', finishedAt: new Date().toISOString(), error: message }
      console.warn(`${TAG} 工作台生成失败：${message}`)
    } finally {
      running = null
    }
  })()

  return progress
}
