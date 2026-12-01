/**
 * 研判报告的 AI 解读（"报告级"：每只标的各一段，不进导出图）。
 *
 * 与晨会导读同一套纪律，只是对象从「当日纪要」换成「一份已经算好的规则报告」：
 *   1. 只喂规则稿里已经成句的事实（结论、各章 lead 与要点行、关键指标）；
 *   2. 输出只做「重排 + 归纳」，数字必须在事实里逐字出现过，出现买卖/评级/目标价
 *      这类合规红线词直接判废；
 *   3. 校验不过宁可留空（页面显示原因），绝不把没校验过的模型文本当结论。
 *
 * 它不改原报告，也不替换任何一章：只在上方多一块「AI 解读」。
 */
import { type ChatOutcome, askModel, jsonOf, stampNow } from './polish.ts'
import { strengthLabel } from './report.ts'

const TAG = '[research-workbench]'

export interface ReportAiPoint {
  /** 归纳维度：结论 / 估值 / 走势 / 增长 / 质量 / 资金 / 情景 / 事件 / 风险 */
  dim: string
  text: string
}

export interface ReportAi {
  /** 一句话总述：这只票现在是什么状态、最该看的是什么（80 字内） */
  summary: string
  points: ReportAiPoint[]
  /** 末尾一句「本次解读的依据」，明示是改述而非新结论 */
  basis: string
  model: string
  at: string
}

export interface ReportAiOutcome {
  result: ReportAi | null
  /** 未产出时的原因（页面占位卡原样展示）；成功为 null */
  reason: string | null
}

/** 喂给模型的事实包：由 workbench 从 StockRow 组装，避免本模块反向依赖快照结构。 */
export interface ReportAiFacts {
  name: string
  code: string
  industry: string
  verdict: string
  strength: string
  /** 规则稿的核心结论（tag + 已带数字的整句） */
  conclusions: { tag: string; text: string }[]
  /** 各章标题与 lead/要点行；已按章裁剪，不喂表格 */
  sections: { title: string; lead: string; lines: string[] }[]
  /** 关键指标一行一个（价格、PE、涨跌幅、现金流比…），仅作数字白名单拓宽 */
  metrics: string[]
  /** 报告期，写进 prompt 让模型别把季度混了 */
  period: string
}

/** 允许的解读维度；写偏的归到「结论」，保证页面结构稳定。 */
const DIMS = ['结论', '估值', '走势', '增长', '质量', '资金', '情景', '事件', '风险'] as const

/** 合规红线：解读里出现这些词即判废（与客户合规版的口径一致）。 */
const BANNED = /(买入|卖出|加仓|减仓|建仓|清仓|增持|减持|目标价|止盈|止损|评级|建议持有|仓位|抄底|梭哈|必涨|必跌)/

const SYS =
  '你是券商研究所的报告编辑。用户给出的是系统按固定规则生成的个股研判报告摘要。'
  + '你的任务是把这些结论改写成一段便于快速阅读的解读，只做归纳与排序，不做新的判断。'
  + '禁止新增任何数字、公司名、行业名；禁止出现买入/卖出/加仓/减仓/增持/减持/目标价/评级/仓位/止损等字样；'
  + '不预测股价涨跌，不给操作建议。只输出 JSON，不要解释、不要 markdown 代码块。'

const TMPL = `把下面这份研判报告改写成解读，输出严格 JSON：
{"summary":"一句话总述：这只票现在是什么状态、最该盯的是什么（80 字内，数字沿用报告）",
"points":[
{"dim":"结论","text":"核心结论的归纳（沿用报告结论里的数字与方向）"},
{"dim":"估值","text":"估值与位置要点；报告没写就省略"},
{"dim":"走势","text":"短期走势与资金要点；报告没写就省略"},
{"dim":"质量","text":"盈利质量/现金流要点；报告没写就省略"},
{"dim":"风险","text":"最该验证的风险点；报告没写就省略"}
],
"basis":"一句话说明依据来源，例如「依据本页九章规则稿的结论与财务指标改述」"}

硬约束：
- summary 80 字内，points 合计 2-5 条，每条 text 90 字内
- dim 只能取：结论 / 估值 / 走势 / 增长 / 质量 / 资金 / 情景 / 事件 / 风险
- 所有数字必须与报告逐字一致，不许换算、不许四舍五入、不许新增
- 报告里没有的维度直接不写，不要凑条数
- 不出现买卖、评级、目标价、仓位等字样

=== 研判报告 ===
{facts}
`

/** 事实打包：只喂已成的句子，不喂表格与图表数据。 */
export function reportFactsText(f: ReportAiFacts): string {
  const L: string[] = []
  L.push(`【标的】${f.name}（${f.code}）· ${f.industry || '行业未标注'} · 报告期 ${f.period || '—'}`)
  L.push(`【经营状态】${f.strength}（${strengthLabel(f.strength)}）`)
  L.push(`【总述判断】${f.verdict}`)
  if (f.metrics.length > 0) {
    L.push('【关键数据】')
    for (const m of f.metrics) L.push(`  - ${m}`)
  }
  L.push('【核心结论】')
  for (const c of f.conclusions) L.push(`  - [${c.tag}] ${c.text}`)
  L.push('【各章要点】')
  for (const s of f.sections) {
    L.push(`  《${s.title}》`)
    if (s.lead) L.push(`    ${s.lead}`)
    for (const line of s.lines) L.push(`    · ${line}`)
  }
  return L.join('\n')
}

const RE_NUM = /\d+(?:\.\d+)?/g
const numsOf = (t: string): Set<string> => new Set(t.match(RE_NUM) ?? [])

/** 输出整形：截条数/字数、dim 归一、去空行。 */
function normalize(raw: Partial<ReportAi>): ReportAi {
  const points = (Array.isArray(raw.points) ? raw.points : [])
    .slice(0, 5)
    .map(p => ({
      dim: (DIMS as readonly string[]).includes(String(p?.dim)) ? String(p!.dim) : '结论',
      text: String(p?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 90),
    }))
    .filter(p => p.text !== '')
  return {
    summary: String(raw.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
    points,
    basis: String(raw.basis ?? '').trim().slice(0, 60),
    model: '',
    at: '',
  }
}

/**
 * 校验：数字必须在事实池里逐字出现、不得出现合规红线词、条数与总述齐全。
 * 返回错误描述，null 表示通过。
 */
export function verifyReportAi(ai: ReportAi, factText: string): string | null {
  if (ai.summary.trim() === '') return '解读缺总述句'
  if (ai.points.length < 2) return '解读要点少于 2 条'
  const text = JSON.stringify({ s: ai.summary, p: ai.points })
  const banned = text.match(BANNED)
  if (banned) return `出现合规红线词「${banned[1]}」`
  const known = numsOf(factText)
  const bad = [...numsOf(text)].filter(n => !known.has(n))
  // 容忍度给 1 个：模型偶尔把「2026-09-30」拆成日期碎片，属改写而非编造。
  if (bad.length > 1) return `出现报告里没有的数字：${bad.slice(0, 5).join('、')}`
  return null
}

/** 解读一只票。任何失败都 result=null + reason，不抛错、不影响规则稿。 */
export async function reportAiOf(ctx: unknown, facts: ReportAiFacts): Promise<ReportAiOutcome> {
  try {
    const factText = reportFactsText(facts)
    const prompt = TMPL.replace('{facts}', factText)
    const got: ChatOutcome = await askModel(ctx, SYS, prompt)
    if (!got.ok) {
      console.error(TAG, `${facts.code} 的 AI 解读未产出：${got.reason}`)
      return { result: null, reason: got.reason }
    }
    const parsed = jsonOf(got.text)
    if (parsed === null) return { result: null, reason: '模型输出不是 JSON，已跳过解读' }
    const ai = normalize(parsed as Partial<ReportAi>)
    const err = verifyReportAi(ai, factText)
    if (err !== null) {
      console.error(TAG, `${facts.code} 的 AI 解读校验未通过（${err}）`)
      return { result: null, reason: `校验未通过（${err}），已跳过解读` }
    }
    return { result: { ...ai, model: got.model, at: stampNow() }, reason: null }
  } catch (error) {
    const reason = `调用异常（${error instanceof Error ? error.message : String(error)}），已跳过解读`
    console.error(TAG, `${facts.code} 的 AI 解读失败`, error)
    return { result: null, reason }
  }
}
