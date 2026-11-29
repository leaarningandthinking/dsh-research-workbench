/**
 * 晨会摘要汇总抽取（移植自原工作台 morning.py 的规则层）。
 *
 * 唯一数据源：get_market_research（queryName="晨会"）。规则只做「抽事实」，
 * 不做「下判断」：抽得出就写，抽不出就留空，不拼凑、不外推。
 *
 * 汇总块五个分节与参考版式对齐：
 *   盘面（多源打分取最像收盘播报的一句）/ 宏观与事件（跨券商去重）/
 *   行业主线（【行业】分块聚合，规则稿不润色）/ 我的票（晨会提到自选股才出现）/
 *   覆盖（家数与评级动向统计）。
 */
import { MORNING_MIN_BROKERS } from './thresholds.ts'
import type { PolishResult } from './polish.ts'

export interface MorningSource {
  date: string
  time?: string
  media: string
  title: string
  /** 正文（抽取用，建议 ≥1600 字符） */
  content: string
  /** 原文总长度（统计用） */
  chars?: number
  url: string
}

export interface MorningBrief {
  day: string
  sameDay: boolean
  partial: boolean
  partialKind: 'publishing' | 'truncated' | ''
  count: number
  brokersN: number
  chars: number
  market: string | null
  marketSrc: string | null
  macro: { t: string; b: string }[]
  themes: { tag: string; text: string; broker: string; rating: string }[]
  rating: string
  mine: { broker: string; names: string[] }[] | null
  /** 券商名清单（AI 导读校验用：模型不得写出清单外的券商） */
  brokers: string[]
  /** AI 导读（llmPolish 成功才有；null = 规则稿，页面照常渲染） */
  polish: PolishResult | null
  /** AI 导读未产出时的原因（页面占位卡展示；成功为 null） */
  polishReason: string | null
  stamp: string
}

/* ── 抽取规则（正则与 morning.py 一致） ─────────────────────────────────── */

const RE_RATING = /(维持|上调|下调|首次覆盖|给予|调高|调低)[^，。；]{0,8}?["“”]?(买入|增持|推荐|强烈推荐|优于大市|跑赢行业|增持评级|中性|谨慎|持有|减持|卖出)/g
const RE_BLOCK = /【([^】]{2,24})】([^【]{0,500})/g
const RE_NEWS_HINT = /(工业企业利润|财政|FOMC|美债|美元指数|央行|降息|加息|CPI|PPI|出口|关税)/
const RE_NOISE = /(风险提示|风险分析|不构成任何投资建议|相关标的.{0,6}仅为|免责声明|请阅读.{0,10}报告)/
const INNER = /【[^】]{0,20}】/g
const RE_FRAG = /^[（(]?\s*[0-9一二三四五六七八九十]{1,2}[）)、.]/
const RE_LABEL = /^(核心观点|市场回顾|重要新闻|投资要点|主要观点|摘要)\s*/

function oneLine(t: string, n = 120): string {
  return t.replace(/\s+/g, ' ').trim().slice(0, n)
}

/** 从正文里挑一句「像判断」的话；挑不到返回 null，不硬凑。 */
function coreOf(txt: string): string | null {
  const sents = txt.split(/[。；\n]/).map(s => s.trim())
    .filter(s => s.length >= 12 && s.length <= 130 && !RE_NOISE.test(s))
  const keys = ['我们认为', '我们预计', '投资建议', '核心观点', '看好', '建议关注', '维持', '上调', '预计', '判断']
  for (const k of keys) {
    for (const s of sents) {
      if (s.includes(k)) return oneLine(s)
    }
  }
  return null
}

interface ParsedItem {
  broker: string
  date: string
  time: string
  title: string
  url: string
  chars: number
  core: string | null
  ratings: string[]
  blocks: { tag: string; text: string }[]
  poolHit: string[]
  content: string
}

function parseItem(it: MorningSource, pool: string[]): ParsedItem {
  const c = it.content.replace(/[　\xa0]/g, ' ')
  const blocks: { tag: string; text: string }[] = []
  RE_BLOCK.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RE_BLOCK.exec(c)) !== null) {
    const head = oneLine(m[2] ?? '', 90)
    if (head) blocks.push({ tag: (m[1] ?? '').trim(), text: head })
    if (blocks.length >= 8) break
  }
  const ratings: string[] = []
  RE_RATING.lastIndex = 0
  let r: RegExpExecArray | null
  while ((r = RE_RATING.exec(c)) !== null) {
    ratings.push(`${r[1] ?? ''}${r[2] ?? ''}`)
  }
  return {
    broker: (it.media ?? '').trim(),
    date: it.date,
    time: it.time ?? '',
    title: oneLine(it.title ?? '', 40),
    url: it.url ?? '',
    chars: it.chars ?? c.length,
    core: coreOf(c),
    ratings,
    blocks,
    poolHit: pool.filter(name => name !== '' && c.includes(name)),
    content: c,
  }
}

/** 盘面：优先「收盘/报收 + 涨跌幅%」的句子，压过研报清单里的顺带一提。 */
function marketOf(items: ParsedItem[]): { text: string | null; src: string | null } {
  let best: string | null = null
  let bestSrc: string | null = null
  let score = -99
  for (const it of items) {
    for (const raw of it.content.split(/[。；\n]/)) {
      const s = raw.replace(/\s+/g, ' ').trim()
      if (s.length < 12 || s.length > 160 || RE_NOISE.test(s)) continue
      if (!/(沪指|上证指数|上证综指)/.test(s) || !s.includes('%')) continue
      let sc = 0
      if (/(收盘|报收|截止|截至)/.test(s)) sc += 3
      if (/(收跌|收涨|下跌|上涨)\s*[\d.]+\s*%/.test(s)) sc += 3
      if (/(深成指|创业板)/.test(s)) sc += 2
      if (/(报告|点评|日报|周报|深度|研究$)/.test(s)) sc -= 4
      if (sc > score) {
        const s2 = s.replace(RE_LABEL, '').replace(INNER, ' ').trim()
        best = oneLine(s2, 160)
        bestSrc = it.broker
        score = sc
      }
    }
  }
  return { text: best, src: bestSrc }
}

/* ── 组装 ───────────────────────────────────────────────────────────────── */

/**
 * 从晨会原文里抽出汇总块。`items` 允许多日混杂——本函数只取
 * 「目标日（today）有数据就用当日，否则向前找最近一个有数据的交易日」的单日，
 * 绝不把多天内容混在一起。
 */
export function buildMorningBrief(
  sources: MorningSource[],
  poolNames: string[],
  today: string,
  stamp: string,
): MorningBrief | null {
  const byDay = new Map<string, MorningSource[]>()
  for (const it of sources) {
    if (!it.date || !it.content) continue
    if (!byDay.has(it.date)) byDay.set(it.date, [])
    byDay.get(it.date)!.push(it)
  }

  // pick_day：当日有就用当日，否则向前找最近一个有数据的交易日（最多 15 天）
  let day: string | null = null
  let sameDay = false
  if (byDay.has(today)) {
    day = today
    sameDay = true
  } else {
    // 用 UTC 午夜做减法，避免 +08:00 解析导致回溯候选整体偏一天
    const [ty, tm, td] = today.split('-').map(Number)
    const baseMs = Date.UTC(ty ?? 1970, (tm ?? 1) - 1, td ?? 1)
    for (let i = 1; i <= 15; i += 1) {
      const cand = new Date(baseMs - i * 86400000).toISOString().slice(0, 10)
      if (byDay.has(cand)) {
        day = cand
        break
      }
    }
  }
  if (day === null) return null

  const picked = byDay.get(day) ?? []
  const items = picked.map(it => parseItem(it, poolNames))
  items.sort((a, b) => b.ratings.length - a.ratings.length || b.chars - a.chars)

  const { text: market, src: marketSrc } = marketOf(items)

  // 宏观/事件：跨券商去重取前若干条
  const macro: { t: string; b: string; hasNum: boolean }[] = []
  const seen = new Set<string>()
  for (const it of items) {
    let got = 0
    for (const raw of it.content.split(/[。\n]/)) {
      const s = raw.replace(/\s+/g, ' ').trim()
      if (s.length < 15 || s.length > 110 || !RE_NEWS_HINT.test(s)) continue
      if (RE_NOISE.test(s) || RE_FRAG.test(s)) continue
      const k = s.replace(/\d/g, '').slice(0, 18)
      if (seen.has(k)) continue
      seen.add(k)
      macro.push({ t: oneLine(s.replace(RE_LABEL, '')), b: it.broker, hasNum: /\d/.test(s) })
      got += 1
      if (got >= 2) break
    }
  }
  macro.sort((a, b) => Number(b.hasNum) - Number(a.hasNum))

  // 行业主线（规则稿）：【行业】分块按提及券商数聚合，取前 6 个主题
  const blockMap = new Map<string, { tag: string; text: string; broker: string; rating: string; n: number }>()
  for (const it of items) {
    for (const b of it.blocks) {
      const key = b.tag.slice(0, 12)
      const existing = blockMap.get(key)
      if (existing) {
        existing.n += 1
        if (b.text.length < existing.text.length) {
          existing.text = b.text
          existing.broker = it.broker
          existing.rating = it.ratings[0] ?? ''
        }
      } else {
        blockMap.set(key, { tag: b.tag, text: b.text, broker: it.broker, rating: it.ratings[0] ?? '', n: 1 })
      }
    }
  }
  const themes = [...blockMap.values()]
    .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag))
    .slice(0, 6)
    .map(({ tag, text, broker, rating }) => ({ tag, text, broker, rating }))

  const ratingStat = new Map<string, number>()
  for (const it of items) {
    for (const r of it.ratings) ratingStat.set(r, (ratingStat.get(r) ?? 0) + 1)
  }
  const ratingTop = [...ratingStat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
  const rating = ratingTop.length > 0
    ? `共 ${items.length} 条纪要、${new Set(items.map(i => i.broker).filter(Boolean)).size} 家券商；评级动向：${ratingTop.map(([r, n]) => `${r} ${n} 次`).join('、')}`
    : `共 ${items.length} 条纪要、${new Set(items.map(i => i.broker).filter(Boolean)).size} 家券商，本期未抽取到评级变动表述`

  const poolNews = items
    .filter(it => it.poolHit.length > 0)
    .map(it => ({ broker: it.broker, names: it.poolHit }))

  const brokers = [...new Set(items.map(i => i.broker).filter(b => b !== ''))]
  const thin = brokers.length < MORNING_MIN_BROKERS
  const partialKind: MorningBrief['partialKind'] = thin ? (sameDay ? 'publishing' : 'truncated') : ''

  return {
    day,
    sameDay,
    partial: thin,
    partialKind,
    count: items.length,
    brokersN: brokers.length,
    chars: items.reduce((sum, it) => sum + it.chars, 0),
    market,
    marketSrc,
    macro: macro.slice(0, 6).map(({ t, b }) => ({ t, b })),
    themes,
    rating,
    mine: poolNews.length > 0 ? poolNews : null,
    brokers,
    polish: null,
    polishReason: null,
    stamp,
  }
}
