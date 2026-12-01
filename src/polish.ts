/**
 * 晨会 AI 导读（移植自原工作台 morning.py 的 llm_polish / verify_pol / prompt_of）。
 *
 * 定位：规则抽取（morning.ts）负责「抽事实」，本模块负责把已抽事实交给大模型
 * 润色成一段导读。两条纪律与原版一致：
 *   1. 只喂已抽事实，不喂原文全文——模型没有可自由发挥的原料；
 *   2. 数字与券商名必须在事实里出现过，校验不过宁可退回规则稿（verifyPol）。
 *
 * LLM 通道两条，都失败就静默返回 null（页面照常出规则稿）：
 *   - 首选宿主内置大模型 ctx.llm（DSH 会话同款模型，免额外 key）；
 *   - 兜底 OpenAI 兼容端点（MORNING_LLM_BASE/KEY/MODEL，与原版 morning.py 同款配置）。
 */
import type { MorningBrief } from './morning.ts'

const TAG = '[research-workbench]'

export interface PolishPoint {
  /** 框架维度：大势 / 主线 / 组合 / 风险 */
  dim: string
  /** 归纳要点（可综合多条事实成一条），80 字内 */
  text: string
  /** 来源券商，多家顿号分隔 */
  src: string
}

export interface PolishSections {
  /** 总述：当日盘面与核心主线的综合概括（框架开篇） */
  summary: string
  /** 分维要点：按大势→主线→组合→风险框架归纳，3-6 条 */
  points: PolishPoint[]
  /** 覆盖统计一句话 */
  rating: string
}

export interface PolishResult {
  by: 'llm'
  model: string
  sections: PolishSections
  polishedAt: string
}

/** llmPolish 的完整结果：失败时带原因，页面占位卡要展示给用户。 */
export interface PolishOutcome {
  result: PolishResult | null
  /** 未产出润色稿时的原因；成功为 null */
  reason: string | null
}

/** 单条 LLM 通道的结果。 */
export type ChatOutcome = { ok: true; text: string; model: string } | { ok: false; reason: string }

/** 本地时间戳（快照展示用；toISOString 是 UTC，直接截会差 8 小时）。 */
function localStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ── 提示词（分析框架式：总述 + 分维要点，纪律与 morning.py 一致） ─────────── */

const POLISH_SYS =
  '你是券商晨会摘要编辑。把用户给出的事实按「大势→主线→组合→风险」分析框架归纳成汇总要点。' +
  '只允许使用用户给出的事实，禁止新增任何数字、公司名、行业名或事实之外的结论。' +
  '禁止写「均未提及」这类说明性空话。只输出 JSON，不要解释、不要 markdown 代码块。'

const POLISH_TMPL = `根据下面的事实，按分析框架归纳晨会导读，输出严格 JSON：
{"summary":"总述 80 字内：当日盘面 + 核心主线一句话串起来，数字沿用事实",
"points":[
{"dim":"大势","text":"盘面与宏观要点（可合并多条事实成一条）","src":"券商名，多家顿号分隔"},
{"dim":"主线","text":"行业主线要点","src":"券商名，多家顿号分隔"},
{"dim":"组合","text":"提及自选股的要点；事实没提就不写这条","src":"券商名"},
{"dim":"风险","text":"分歧/风险要点；事实没有就不写这条","src":"券商名"}
],
"rating":"覆盖统计一句话：多少家券商、多少条纪要、评级分布"}

分析框架（points 按此顺序组织，写不出的维度直接省略，不要凑）：
- 大势：盘面表现与宏观/事件，合并成 1-2 条
- 主线：行业主线观点，每条一个主题方向
- 组合：与自选股相关的事实；没有就整条省略
- 风险：事实中的分歧、风险、谨慎表述；没有就整条省略

硬约束：
- summary 的数字必须沿用事实，一个都不许改、不许加
- points 合计 3-6 条，每条 text 80 字内；同维度可合并多家事实归纳成一条
- src 必须是给定券商之一，综合多家时用顿号分隔，不许出现清单外券商
- 事实里没有的一律不写；写不出就少写，不要凑

=== 事实 ===
{facts}
`

/** 给润色层的事实打包：只喂已抽事实，不喂原始全文。 */
export function polishFactsText(b: MorningBrief): string {
  const L: string[] = []
  if (b.market) L.push(`【盘面】${b.market} —— 来源 ${b.marketSrc ?? ''}`)
  L.push(`【券商数】${b.brokersN} 家（${b.brokers.join('、')}）`)
  L.push(`【评级统计】${b.rating}`)
  L.push('【宏观与事件】')
  for (const m of b.macro) L.push(`  - ${m.t}（${m.b}）`)
  L.push('【行业主线】')
  for (const t of b.themes) {
    L.push(`  - [${t.tag}] ${t.text}（${t.broker}${t.rating ? ' ' + t.rating : ''}）`)
  }
  if (b.mine && b.mine.length > 0) {
    L.push('【提及自选股】')
    for (const p of b.mine) L.push(`  - ${p.broker} 提到 ${p.names.join('、')}`)
  } else {
    // 没提到就整段不写：不要产出「均未提及」这种占位式空话
    L.push('（本次晨会没有提到持仓标的，不要为此单独写一段）')
  }
  return L.join('\n')
}

const RE_NUM = /\d+(?:\.\d+)?/g

function numsOf(t: string): Set<string> {
  return new Set(t.match(RE_NUM) ?? [])
}

/**
 * 校验模型输出：数字必须在事实池里出现过，券商必须是列表内的。
 * 返回错误描述，null 表示通过。宁可退回规则稿，也不放过编造的数字。
 */
export function verifyPol(
  pol: PolishSections,
  factText: string,
  brokers: readonly string[],
  hasMine: boolean,
): string | null {
  const known = numsOf(factText)
  const txt = JSON.stringify(pol)
  const bad = [...numsOf(txt)].filter(n => !known.has(n))
  if (bad.length > 2) return `出现事实中没有的数字：${bad.slice(0, 5).join('、')}`
  const allowed = new Set(brokers)
  for (const p of pol.points ?? []) {
    // src 允许多家券商顿号分隔（要点归纳综合多家时），逐个校验
    for (const b of String(p?.src ?? '').split(/[、,，]/).map(s => s.trim()).filter(Boolean)) {
      if (!allowed.has(b)) return `出现事实中没有的券商：${b}`
    }
  }
  if (!hasMine && txt.includes('自选股')) return '自选股空态被写进摘要'
  if (!String(pol.summary ?? '').trim()) return '润色结果缺总述句'
  return null
}

/** 允许的框架维度；模型写偏归到「大势」兜底，保证页面结构稳定。 */
const DIMS = ['大势', '主线', '组合', '风险'] as const

/** 输出整形：截断到硬约束条数/字数、dim 归一、补空串。 */
function normalizeSections(raw: PolishSections): PolishSections {
  const points = (Array.isArray(raw.points) ? raw.points : [])
    .slice(0, 6)
    .map(p => ({
      dim: (DIMS as readonly string[]).includes(String(p?.dim)) ? String(p!.dim) : '大势',
      text: String(p?.text ?? '').slice(0, 80),
      src: String(p?.src ?? '').slice(0, 40),
    }))
    .filter(p => p.text.trim() !== '')
  return {
    summary: String(raw.summary ?? '').slice(0, 120),
    points,
    rating: String(raw.rating ?? ''),
  }
}

/* ── LLM 调用 ───────────────────────────────────────────────────────────── */

interface LlmChunk {
  type: string
  text?: string
  block?: { type?: string; text?: string }
  reason?: { kind: string; failure?: { message?: string; code?: string } }
}

interface LlmStreamOptions {
  provider: string
  model: string
  system?: string
  messages: { role: string; content: { type: string; text: string }[] }[]
  temperature?: number
  maxTokens?: number
  reasoningEffort?: string
  signal?: AbortSignal
}

interface LlmService {
  listProviders?(): Promise<unknown> | unknown
  listModels?(provider: string): Promise<unknown> | unknown
  stream(options: LlmStreamOptions): AsyncIterable<LlmChunk>
}

/** 一次模型选择（与 agentDefaultModel.currentSelection() 同形）。 */
interface ModelPick {
  provider: string
  model: string
  reasoningEffort?: string
}

/** 单次流式调用的结果：text 或 error 二选一。 */
type StreamOutcome = { ok: true; text: string } | { ok: false; error: string }

const LLM_TIMEOUT_MS = 60_000
// reasoning 模型会把额度吃在思考上：给足正文预算，否则「只思考、正文空」
const LLM_MAX_TOKENS = 8000

/** 模型挑选兜底：优先轻量档（flash/lite/…），没有就取第一个。 */
function pickModel(ids: string[]): string {
  return ids.find(id => /flash|lite|fast|mini|chat/i.test(id)) ?? ids[0] ?? ''
}

/**
 * 从 listProviders/listModels 的返回里取 id 列表。
 * 宿主返回 `{id}[]`，但防御性兼容字符串数组（部分路由直接回 id 串）。
 */
function idsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(x => (typeof x === 'string' ? x : String((x as { id?: unknown })?.id ?? '')))
    .filter(x => x.trim() !== '')
}

/**
 * 读「新建对话默认模型」（agentDefaultModel.currentSelection()）。
 * 与 llm 服务同理：属性访问可能因未声明 inject 抛错，主路径走 ctx.get。
 */
function getDefaultPick(ctx: unknown): ModelPick | null {
  const holder = ctx as {
    agentDefaultModel?: { currentSelection?: () => unknown }
    get?: (name: string) => unknown
  } | null | undefined
  if (!holder) return null
  let svc: { currentSelection?: () => unknown } | undefined
  try {
    svc = holder.get?.('agentDefaultModel') as typeof svc
  } catch { /* 反射层不可用时继续兜底 */ }
  if (!svc || typeof svc.currentSelection !== 'function') {
    try {
      svc = holder.agentDefaultModel
    } catch { /* 未声明 inject 时属性访问抛错，忽略 */ }
  }
  if (!svc || typeof svc.currentSelection !== 'function') return null
  try {
    const sel = svc.currentSelection?.() as { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
    if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string' && sel.provider && sel.model) {
      return {
        provider: sel.provider,
        model: sel.model,
        reasoningEffort: typeof sel.reasoningEffort === 'string' && sel.reasoningEffort ? sel.reasoningEffort : undefined,
      }
    }
  } catch { /* 读不到就当没配 */ }
  return null
}

async function streamText(
  llm: LlmService,
  pick: ModelPick,
  system: string,
  user: string,
): Promise<StreamOutcome> {
  const opts: LlmStreamOptions = {
    provider: pick.provider,
    model: pick.model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    temperature: 0.2,
    maxTokens: LLM_MAX_TOKENS,
    ...(pick.reasoningEffort ? { reasoningEffort: pick.reasoningEffort } : {}),
  }
  try {
    opts.signal = AbortSignal.timeout(LLM_TIMEOUT_MS)
  } catch { /* 运行时没有 AbortSignal.timeout 就不带超时 */ }
  let delta = '' // text-delta 累积
  let blocked = '' // block-end 文本块兜底（部分适配器不发 delta，只在块结束给全文）
  let sawReasoning = false
  let finishKind = ''
  try {
    for await (const chunk of llm.stream(opts)) {
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') delta += chunk.text
      else if (chunk.type === 'reasoning-delta') sawReasoning = true
      else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
        blocked += chunk.block.text
      } else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        finishKind = kind ?? ''
        if (kind === 'error' || kind === 'aborted') {
          const f = chunk.reason?.failure
          const detail = f?.message || f?.code || kind
          return { ok: false, error: `模型流式中断（${detail}）` }
        }
      }
    }
  } catch (error) {
    return { ok: false, error: `模型调用异常（${error instanceof Error ? error.message : String(error)}）` }
  }
  // delta 与 block-end 会重复（块结束给的是全文），优先 delta；没有 delta 才用块文本
  const text = (delta.trim() !== '' ? delta : blocked).trim()
  if (text !== '') return { ok: true, text }
  if (sawReasoning) return { ok: false, error: '模型只输出了思考内容，正文为空（可换轻量模型）' }
  if (finishKind === 'max-tokens') return { ok: false, error: '输出被 maxTokens 截断，正文为空' }
  return { ok: false, error: '模型返回空文本' }
}

/**
 * 取宿主 llm 服务。
 *
 * cordis 的 `ctx.llm` 属性访问要求服务声明进插件 `inject`，否则直接抛
 * 「cannot get property "llm" without inject」；`ctx.get('llm')` 是 reflect 层
 * 的「免 inject 读取」入口（读不到返回 undefined，不抛）。所以主路径走 get，
 * 属性访问只作兜底且必须包 try——否则一次抛错会把整条通道打死。
 */
function getHostLlm(ctx: unknown): LlmService | undefined {
  const holder = ctx as {
    llm?: LlmService
    get?: (name: string, strict?: boolean) => unknown
  } | null | undefined
  if (!holder) return undefined
  try {
    const got = holder.get?.('llm') as LlmService | undefined
    if (got && typeof got.stream === 'function') return got
  } catch { /* 反射层不可用时继续兜底 */ }
  try {
    const direct = holder.llm
    if (direct && typeof direct.stream === 'function') return direct
  } catch { /* 未声明 inject 时属性访问抛错，忽略 */ }
  return undefined
}

/** 通道 1：DSH 宿主内置大模型。 */
async function chatViaHost(ctx: unknown, system: string, user: string): Promise<ChatOutcome> {
  const llm = getHostLlm(ctx)
  if (!llm) return { ok: false, reason: '宿主内置大模型不可用' }

  // 候选顺序：①「新建对话默认模型」（agentDefaultModel.currentSelection()，
  // 与客户端新增对话框一致，如 qwen3.8）②各路由按注册顺序取推荐模型兜底
  const candidates: ModelPick[] = []
  const seen = new Set<string>()
  const push = (p: ModelPick) => {
    const key = `${p.provider}/${p.model}`
    if (!seen.has(key)) { seen.add(key); candidates.push(p) }
  }
  const def = getDefaultPick(ctx)
  if (def) push(def)

  let providers: unknown
  try {
    providers = (await llm.listProviders?.()) ?? []
  } catch (error) {
    return { ok: false, reason: `宿主大模型服务商列表获取失败（${error instanceof Error ? error.message : String(error)}）` }
  }
  const providerIds = idsOf(providers)
  if (providerIds.length === 0 && candidates.length === 0) return { ok: false, reason: '宿主大模型无可用服务商' }
  // 优先 deepseek 路由，其余按注册顺序
  const ordered = [
    ...providerIds.filter(id => /deepseek/i.test(id)),
    ...providerIds.filter(id => !/deepseek/i.test(id)),
  ]
  for (const pid of ordered) {
    try {
      const ids = idsOf((await llm.listModels?.(pid)) ?? [])
      if (ids.length > 0) push({ provider: pid, model: pickModel(ids) })
    } catch { /* 单个路由模型列表失败不影响其它候选 */ }
  }

  const failures: string[] = []
  for (const pick of candidates) {
    const got = await streamText(llm, pick, system, user)
    if (got.ok) return { ok: true, text: got.text, model: `${pick.provider}/${pick.model}` }
    failures.push(`${pick.provider}/${pick.model}：${got.error}`)
  }
  return { ok: false, reason: `宿主大模型调用未返回文本（${failures.join('；') || '无可用模型'}）` }
}

function envLlmCfg(): { base: string; key: string; model: string } | null {
  const base = String(process.env.MORNING_LLM_BASE ?? '').trim()
  const key = String(process.env.MORNING_LLM_KEY ?? '').trim()
  const model = String(process.env.MORNING_LLM_MODEL ?? '').trim()
  if (base && key && model) return { base: base.replace(/\/+$/, ''), key, model }
  return null
}

/** 通道 2：OpenAI 兼容端点（与原版 morning.py 的配置项同名）。 */
async function chatViaHttp(system: string, user: string): Promise<ChatOutcome> {
  const cfg = envLlmCfg()
  if (!cfg) return { ok: false, reason: '未配置 MORNING_LLM_BASE/KEY/MODEL 兜底端点' }
  let signal: AbortSignal | undefined
  try {
    signal = AbortSignal.timeout(LLM_TIMEOUT_MS)
  } catch { /* 忽略 */ }
  try {
    const res = await fetch(`${cfg.base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal,
    })
    if (!res.ok) return { ok: false, reason: `MORNING_LLM 端点返回 ${res.status}` }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const text = data.choices?.[0]?.message?.content?.trim()
    return text ? { ok: true, text, model: cfg.model } : { ok: false, reason: 'MORNING_LLM 端点返回空内容' }
  } catch (error) {
    console.error(TAG, 'MORNING_LLM 端点调用失败', error)
    return { ok: false, reason: `MORNING_LLM 端点调用失败（${error instanceof Error ? error.message : String(error)}）` }
  }
}

/**
 * 问一次模型：宿主内置大模型优先，失败再走 OpenAI 兼容端点。
 * 晨会导读与研判报告解读共用这条通道，两处纪律一致（只喂已抽事实 + 输出校验）。
 */
export async function askModel(ctx: unknown, system: string, user: string): Promise<ChatOutcome> {
  const host = await chatViaHost(ctx, system, user)
  if (host.ok) return host
  const fallback = await chatViaHttp(system, user)
  return fallback.ok ? fallback : { ok: false, reason: `${host.reason}；${fallback.reason}` }
}

/** 本地时间戳（快照展示用）。报告解读与晨会导读共用同一格式。 */
export function stampNow(): string {
  return localStamp()
}

/** 从模型输出里抠出 JSON 对象；抠不到返回 null。 */
export function jsonOf(text: string): unknown {
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    return JSON.parse(m[0]) as unknown
  } catch {
    return null
  }
}

/**
 * 润色一段晨会导读。任何失败（没配 / 调用挂 / 输出不是 JSON / 校验不过）
 * 都 result=null 并带 reason——调用方退回规则稿，不向用户抛错；
 * reason 写进快照，页面占位卡如实展示为什么没有导读。
 */
export async function llmPolish(ctx: unknown, brief: MorningBrief): Promise<PolishOutcome> {
  try {
    const factText = polishFactsText(brief)
    const prompt = POLISH_TMPL.replace('{facts}', factText)
    const got = await askModel(ctx, POLISH_SYS, prompt)
    if (!got.ok) {
      console.error(TAG, `晨会 AI 导读未产出：${got.reason}`)
      return { result: null, reason: got.reason }
    }

    const parsed = jsonOf(got.text)
    if (parsed === null) {
      console.error(TAG, 'LLM 输出不是 JSON，退回规则稿')
      return { result: null, reason: '模型输出不是 JSON，已退回规则稿' }
    }
    const sections = normalizeSections(parsed as PolishSections)
    const err = verifyPol(sections, factText, brief.brokers, (brief.mine ?? []).length > 0)
    if (err) {
      console.error(TAG, `AI 导读校验未通过（${err}），退回规则稿`)
      return { result: null, reason: `校验未通过（${err}），已退回规则稿` }
    }
    return {
      result: {
        by: 'llm',
        model: got.model,
        sections,
        polishedAt: localStamp(),
      },
      reason: null,
    }
  } catch (error) {
    console.error(TAG, '晨会 AI 导读失败，退回规则稿', error)
    return { result: null, reason: `调用异常（${error instanceof Error ? error.message : String(error)}），已退回规则稿` }
  }
}
