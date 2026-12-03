/**
 * 渲染冒烟：不进浏览器，用 react 桩把五个 tab 的视图函数对构造快照各跑一遍。
 *
 * 目的只有一个——抓运行时崩溃（undefined 字段访问、归一化漏写、格式化函数喂错类型）。
 * esbuild 打通 client + src 两套模块后直接调用组件函数；组件是同步建树的，
 * 调用即执行完整渲染路径，抛错即失败。不做视觉断言，视觉验证走真机面板。
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const TMP = join(ROOT, 'node_modules', '.render-smoke')

const STUB = `
export const createElement = (type, props, ...children) => ({ __h: true, type, props: props || {}, children });
export const useState = (init) => [typeof init === 'function' ? init() : init, () => {}];
export const useEffect = () => {};
export const useRef = (v) => ({ current: v });
export const useCallback = (f) => f;
export const useMemo = (f) => f();
export class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} }
export default { createElement, useState, useEffect, useRef, useCallback, useMemo, Component };
`

const ENTRY = `
import { buildReport, enrichTexts, buildCardTexts, shortTrend } from '${ROOT}/src/report.ts'
import { buildPortfolio } from '${ROOT}/src/portfolio.ts'
import { buildMorningBrief } from '${ROOT}/src/morning.ts'
import { audit } from '${ROOT}/src/audit.ts'
import {
  Overview, PortfolioView, MorningView, CardsView, Coverage, StockDetail, ReportView, ClientView, DraftView, BindCard,
  GetKeyCall, GetKeyLink, GatewayKeyHint, keyProblemOf,
} from '${ROOT}/client/index.js'

function finRow(period, quarter, revYoy, npYoy, gm, ocfNp, cashToRev) {
  return {
    period, quarter,
    sinRev: 1e9, sinNp: 1e8,
    sinRevYoy: revYoy, sinNpYoy: npYoy,
    gm, roe: 4, debt: 40,
    ocfNp, cashToRev,
    artDays: 30, invDays: 60,
    cumRev: 4e9, cumNp: 4e8,
    netMargin: 10, ocf: 1.1e8,
  }
}

const fin = []
for (let i = 0; i < 8; i += 1) {
  const y = 2023 + Math.floor(i / 4)
  const q = (i % 4) + 1
  fin.push(finRow(\`\${y}-\${String(q * 3).padStart(2, '0')}-30\`, q, i < 5 ? 12 + i : -20, i < 5 ? 10 + i : -25, i < 5 ? 31 : 25, 0.5, 0.9))
}

const indicators = fin.map((f) => ({
  endDate: f.period,
  quarter: f.quarter,
  operatingReenue: f.cumRev,
  npFromParentCompanyOwners: f.cumNp,
  grossIncomeRatio: f.gm,
  roeWeightedRate: f.roe,
  debtAssetsRatio: f.debt,
  netOperateCashFlow: f.ocf,
  goodsSaleServiceRenderCash: f.cumRev * f.cashToRev,
  artDays: f.artDays,
  inventoryTDays: f.invDays,
}))
const auditResult = audit(indicators, indicators)

const closes = Array.from({ length: 80 }, (_, i) => 40 + Math.sin(i / 6) * 3 + i * 0.1)
const bars = closes.map((c, i) => ({ d: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), c }))

const reportInput = {
  fin, price: 50, pe: 20, pb: 3, mv: 100,
  ret1y: -5, mdd1y: -20, vol1y: 25, high1y: 70, low1y: 40,
  win: { from: bars[0].d, to: bars[bars.length - 1].d, days: bars.length },
  flow: { date: '2026-01-02', main: 100, super: 50, large: 50, main5: -200, super5: -100 },
  blocks: ['白酒Ⅱ'], 
  events: [
    { date: '2026-01-02', type: '研报', title: '深度报告', org: '某券商', rating: '买入', url: 'https://example.com' },
    { date: '2025-12-31', type: '公告', title: '公司: 关于回购的公告', org: '', rating: '', url: '' },
  ],
  closes,
  health: auditResult.checks,
  audit: auditResult,
  tradeDate: '2026-01-02',
}
const report = buildReport(reportInput)
const enrich = enrichTexts(fin)
const card = buildCardTexts(reportInput, report)

const mkStock = (code, name, industry, extra) => ({
  code, name, market: '4609', marketLabel: '深市',
  price: 50, pct: -1.2, amount: 9.6, pe: 20, pb: 3, mv: 100, eps: 2.5, bps: 25,
  industry, city: '四川省泸州市', controller: '某人', business: '白酒生产销售',
  status: 'full', note: '', quoteState: 'ok',
  flow: reportInput.flow,
  blocks: ['白酒Ⅱ'],
  fin, bars, win: reportInput.win,
  ret1y: -5, mdd1y: -20, vol1y: 25, high1y: 70, low1y: 40,
  ma20: 48, ma5: 49, ma60: 46,
  metrics: { sinRevYoy: -20, sinNpYoy: -25, gm: 25, ocfNp: 0.5, cashAvg4: 0.9, mainRatio: -1.2, ret20: -6, ma20Gap: 4 },
  strength: { code: report.strength, label: '全面承压', hint: '', reason: report.strengthReason },
  events: reportInput.events,
  cards: [
    { id: 'R1', tag: '财报', name: '单季营收连续负增长', kind: '恶化', core: true, actual: '-20%', cond: '≤0%', why: '收入收缩', act: '看下期' },
    { id: 'R2', tag: '资金', name: '5日主力净流出', kind: '提示', core: false, actual: '-200万', cond: '<0', why: '资金走弱', act: '' },
  ],
  health: auditResult.checks,
  brief: enrich.brief,
  impactText: enrich.impactText,
  streak: enrich.streak,
  gmDelta: enrich.gmDelta,
  report,
  trendState: shortTrend(reportInput),
  same: '对比 01-01：经营状态 多数向好 → 全面承压',
  card,
  watchShort: card.watchShort,
  ...extra,
})

const stockA = mkStock('000568', '泸州老窖', '白酒Ⅱ')
const stockB = mkStock('600519', '贵州茅台', '白酒Ⅱ', {
  status: 'quote', note: '仅提供实时行情', report: null,
  fin: [], card: { thesis: '数据不足', keyEvidence: '—', counter: '—', trigger: '—', watch: '—', watchShort: '—' },
  strength: { code: 'S0', label: '数据不足', hint: '', reason: '' },
})
const stockC = mkStock('000002', '万科A', '房地产', {
  status: 'none', price: null, pct: null, report: null, fin: [],
  note: '行情接口未返回数据',
})

const portfolio = buildPortfolio(
  [stockA, stockB, mkStock('600036', '招商银行', '股份制银行'), mkStock('000858', '五粮液', '白酒Ⅱ')]
    .filter((s) => s.bars.length > 0)
    .map((s) => ({ code: s.code, name: s.name, industry: s.industry, price: s.price, pe: s.pe, mv: s.mv, ret1y: s.ret1y, bars: s.bars })),
  4,
  [{ name: '港股某', market: '港股', status: '仅行情覆盖' }],
  '2026-01-02',
)

const morningBrief = buildMorningBrief(
  [{
    date: '2026-01-02', time: '08:30', media: '券商甲', title: '晨会纪要',
    content: '【白酒】动销回暖，泸州老窖批价企稳。昨日沪指收涨 0.65%，创业板指涨 1.1%。核心观点：我们认为财政政策将继续发力。风险提示：不构成任何投资建议。',
    chars: 200, url: '',
  }],
  ['泸州老窖', '贵州茅台'],
  '2026-01-02',
  '2026-01-02 09:30',
)

const snapshot = {
  version: 2,
  generatedAt: '2026-01-02T10:00:00.000Z',
  tradeDate: '2026-01-02',
  session: 'close',
  tookMs: 20000,
  baseUrl: 'https://example.com',
  stats: {
    pool: 3, covered: 1, quoteOnly: 1, missing: 1,
    hits: 2, coreHits: 1, cardsEvaluated: 1,
    morning: 1, errors: 0, truncated: false,
  },
  stocks: [stockA, stockB, stockC],
  morning: [{
    date: '2026-01-02', time: '08:30', media: '券商甲', title: '晨会纪要',
    content: '【白酒】动销回暖。', chars: 200, url: '',
  }],
  morningBrief,
  portfolio,
  errors: [],
}

// AI 导读（llmPolish 成功后的形态）：验证 rw-ai 卡真实渲染
const polishedBrief = morningBrief
  ? {
    ...morningBrief,
    polish: {
      by: 'llm', model: 'deepseek-test', polishedAt: '2026-01-02 09:31',
      sections: {
        summary: '白酒动销回暖，财政政策将继续发力，市场整体平稳。',
        points: [
          { dim: '大势', text: '财政政策将继续发力。', src: '券商甲' },
          { dim: '主线', text: '白酒动销回暖，批价企稳。', src: '券商甲、券商乙' },
        ],
        rating: '共 1 条纪要、1 家券商',
      },
    },
  }
  : null

// AI 导读占位卡（llmPolish 未产出时的形态）：分区与开关保留，写明原因
const placeholderBrief = morningBrief
  ? { ...morningBrief, polish: null, polishReason: '宿主内置大模型不可用；未配置 MORNING_LLM_BASE/KEY/MODEL 兜底端点' }
  : null

// 研判报告的 AI 解读（报告级）：产出的形态与未产出的占位卡各造一份
const reportAi = {
  summary: '单季营收连续下滑、毛利率回落，盈利质量待验证。',
  points: [
    { dim: '结论', text: '经营状态全面承压，收入端连续多季负增长。' },
    { dim: '估值', text: 'PE(TTM) 20 倍，估值未明显偏离历史区间。' },
  ],
  basis: '依据本页九章报告改述',
  model: 'deepseek-test',
  at: '2026-01-02 10:01',
}
const stockAi = { ...stockA, reportAi, reportAiReason: null }
const stockAiFail = { ...stockA, reportAi: null, reportAiReason: '校验未通过（出现报告里没有的数字：99），已跳过解读' }
// 密钥卡：已连接（带尾号/指纹）与未绑定两种形态
const statusBound = {
  ready: true, baseUrl: 'https://lz.example/mcp', keyRef: 'CXZQ_API_KEY',
  keyConfigured: true, keySource: 'file', keyWritable: true,
  keyTail: 'E5F8', keyPrint: '9f3a1c2b', connectedCount: 4, servers: [],
}
const statusEmpty = { keyConfigured: false, keyWritable: true, keyTail: '', keyPrint: '', servers: [] }
const AI_ON = { morning: true, report: true }
const AI_OFF = { morning: false, report: false }

const views = {
  Overview: () => Overview({ snapshot, ai: AI_ON, build: null }),
  PortfolioView: () => PortfolioView({ snapshot }),
  MorningView: () => MorningView({ snapshot, ai: AI_ON }),
  MorningViewPolished: () => MorningView({ snapshot: { ...snapshot, morningBrief: polishedBrief }, ai: AI_ON }),
  MorningViewPlaceholder: () => MorningView({ snapshot: { ...snapshot, morningBrief: placeholderBrief }, ai: AI_ON }),
  MorningViewAiOff: () => MorningView({ snapshot: { ...snapshot, morningBrief: polishedBrief }, ai: AI_OFF }),
  MorningViewEmpty: () => MorningView({ snapshot: { ...snapshot, morningBrief: null }, ai: AI_ON }),
  CardsView: () => CardsView({ snapshot }),
  Coverage: () => Coverage({ snapshot }),
  StockDetail: () => StockDetail({ stock: stockA, ai: AI_ON }),
  ReportView: () => ReportView({ stock: stockA, ai: AI_ON }),
  ReportViewAi: () => ReportView({ stock: stockAi, ai: AI_ON }),
  ReportViewAiFail: () => ReportView({ stock: stockAiFail, ai: AI_ON }),
  ReportViewAiOff: () => ReportView({ stock: stockAi, ai: AI_OFF }),
  ClientView: () => ClientView({ stock: stockA }),
  DraftView: () => DraftView({ stock: stockA }),
  StockDetailEmpty: () => StockDetail({ stock: stockB, ai: AI_ON }),
  ReportViewEmpty: () => ReportView({ stock: stockB, ai: AI_ON }),
  ClientViewEmpty: () => ClientView({ stock: stockC }),
  BindCardBound: () => BindCard({ value: statusBound, onDone: null }),
  BindCardEmpty: () => BindCard({ value: statusEmpty, onDone: null }),
  GetKeyPill: () => GetKeyLink({}),
  GetKeyCallBlock: () => GetKeyCall({}),
  GwHintEmpty: () => GatewayKeyHint({ bound: false, connected: 0, servers: 4 }),
  GwHintBroken: () => GatewayKeyHint({ bound: true, connected: 2, servers: 4 }),
  GwHintOk: () => GatewayKeyHint({ bound: true, connected: 4, servers: 4 }),
  GwHintKeyDead: () => GatewayKeyHint({ bound: true, connected: 4, servers: 4, invalid: true }),
  BindCardDead: () => BindCard({ value: statusBound, onDone: null, invalid: true }),
}

function walk(node, depth = 0) {
  if (node === null || node === undefined || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return 0
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + walk(child, depth + 1), 0)
  if (node.__h) return 1 + node.children.reduce((sum, child) => sum + walk(child, depth + 1), 0)
  return 0
}

let failed = 0
for (const [name, fn] of Object.entries(views)) {
  try {
    const tree = fn()
    const nodes = walk(tree)
    // 空态页（*Empty）与小块组件（CTA/单行提示）本来就只渲染几个节点，
    // 有的甚至是 0 个（如「全连上时不渲染提示」）——它们的正确性由定点断言负责，
    // 这里只对整页视图要求节点数下限，避免把正常的空渲染判成「没画出来」。
    const SMALL = new Set(['GetKeyPill', 'GetKeyCallBlock', 'GwHintEmpty', 'GwHintBroken', 'GwHintOk', 'GwHintKeyDead'])
    const min = SMALL.has(name) ? 0 : name.includes('Empty') ? 1 : 8
    if (nodes < min) throw new Error('渲染树过小（' + nodes + ' 个节点），疑似没画出内容')
    console.log('✓ ' + name + '：' + nodes + ' 个节点')
  } catch (error) {
    failed += 1
    console.error('✗ ' + name + '：' + (error && error.message ? error.message : error))
  }
}

// 定点断言：导出锚点、下载按钮与 AI 导读卡必须真实渲染出来
function findNode(node, pred) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const c of node) { const got = findNode(c, pred); if (got) return got }
    return null
  }
  if (node.__h) {
    if (pred(node)) return node
    // 子组件节点（如 ReportAiCard）在桩里不会自动展开：显式调用一次再往下找。
    if (typeof node.type === 'function') {
      try {
        const got = findNode(node.type(node.props), pred)
        if (got) return got
      } catch { /* 组件自身抛错由视图级断言负责，这里只当没找到 */ }
    }
    for (const c of node.children) { const got = findNode(c, pred); if (got) return got }
  }
  return null
}
const spotChecks = [
  ['AI 导读卡（rw-ai）', findNode(views.MorningViewPolished(), n => n.props.className === 'rw-ai')],
  ['导读总述行（rw-ai-sum）', findNode(views.MorningViewPolished(), n => n.props.className === 'rw-ai-sum')],
  ['导读分维要点（dim 标签）', findNode(views.MorningViewPolished(), n => Array.isArray(n.children) && n.children.some(c => c === '大势'))],
  ['AI 导读占位卡（rw-ai-ph）', findNode(views.MorningViewPlaceholder(), n => n.props.className === 'rw-ai rw-ai-ph')],
  ['占位卡写明原因', findNode(views.MorningViewPlaceholder(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('宿主内置大模型')))],
  ['研判 AI 解读卡', findNode(views.ReportViewAi(), n => n.props.className === 'rw-ai')],
  ['研判 AI 分维要点', findNode(views.ReportViewAi(), n => Array.isArray(n.children) && n.children.some(c => c === '估值'))],
  ['研判 AI 未产出原因', findNode(views.ReportViewAiFail(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('校验未通过')))],
  ['晨会空态提示', findNode(views.MorningViewEmpty(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('还没有拿到券商晨会纪要')))],
  ['晨会导出锚点', findNode(views.MorningView(), n => n.props['data-exp'] === 'morning')],
  ['研判导出锚点', findNode(views.ReportView(), n => n.props['data-exp'] === 'report')],
  ['合规导出锚点', findNode(views.ClientView(), n => n.props['data-exp'] === 'client')],
  ['下载按钮', findNode(views.MorningView(), n => typeof n.type === 'function' && n.props.kind === 'morning')],
  ['个股下载按钮', findNode(views.StockDetail(), n => typeof n.type === 'function' && n.props.kind === 'report')],
  ['密钥卡显示尾号', findNode(views.BindCardBound(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('尾号 E5F8')))],
  ['密钥卡显示指纹', findNode(views.BindCardBound(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('指纹 9f3a1c2b')))],
  ['密钥卡显示来源', findNode(views.BindCardBound(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('来源 file')))],
  ['未绑定时标出当前未绑定', findNode(views.BindCardEmpty(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('当前未绑定密钥')))],
  ['未绑定时不出现尾号标签', !findNode(views.BindCardEmpty(), n => n.props.className === 'rw-keynow-v')],
  // 「无 API Key？点击这里获取」：链接必须可点、开新窗口、指向领取页
  ['未绑定卡里有领取入口', findNode(views.BindCardEmpty(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('前往注册领取')))],
  ['已绑定卡里没有领取入口', !findNode(views.BindCardBound(), n => typeof n.props.href === 'string' && n.props.href.includes('lz.cfzq.com'))],
  ['领取链接指向智投工作台', findNode(views.GetKeyPill(), n => typeof n.props.href === 'string' && n.props.href.startsWith('https://lz.cfzq.com/ai-skill-client/home'))],
  ['领取链接新窗口打开', findNode(views.GetKeyPill(), n => n.props.target === '_blank' && String(n.props.rel || '').includes('noopener'))],
  ['网关未绑定提示文案', findNode(views.GwHintEmpty(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('无 API Key？点击这里获取')))],
  ['网关未全连上给换 key 出口', findNode(views.GwHintBroken(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('重新领取')))],
  ['网关全连上时不劝领 key', !findNode(views.GwHintOk(), n => typeof n.props.href === 'string' && n.props.href.includes('lz.cfzq.com'))],
  // key 失效：连上了也不能藏提示，必须给「重新领取」
  ['全连上但 key 失效仍提示', findNode(views.GwHintKeyDead(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('服务端认为这把 key 已失效')))],
  ['全连上但 key 失效给重新领取', findNode(views.GwHintKeyDead(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('重新领取')))],
  ['失效态密钥卡标出已失效', findNode(views.BindCardDead(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('当前密钥已失效')))],
  ['失效态密钥卡给重新申请', findNode(views.BindCardDead(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('重新申请')))],
  ['失效态密钥卡仍显示旧尾号', findNode(views.BindCardDead(), n => Array.isArray(n.children) && n.children.some(c => typeof c === 'string' && c.includes('尾号 E5F8')))],
]

/* key 问题归类：上游文案五花八门，归错会把人指到错的方向 */
const KEY_CASES = [
  ['get_optional_stock_list: apiKey 已失效，请重新申请!', 'invalid', '中文「已失效」（线上原话）'],
  ['connect ECONNREFUSED 127.0.0.1:3000', '', '网络错误不算 key 问题'],
  ['没有 apiKey（未绑定）', 'missing', '未绑定优先判为 missing'],
  ['HTTP 401 Unauthorized', 'invalid', '401 判为失效'],
  ['token expired', 'invalid', '英文过期'],
  ['', '', '空文案不误报'],
]
for (const [text, want, label] of KEY_CASES) {
  const got = keyProblemOf([text])
  if (got === want) console.log('✓ key 归类：' + label + ' → ' + (got || '无关'))
  else { failed += 1; console.error('✗ key 归类：' + label + ' 期望「' + want + '」实得「' + got + '」') }
}
// 关掉开关后 AI 卡必须消失（设置真的生效，而不是只藏了入口）
const offChecks = [
  ['关掉晨会 AI 导读后无 rw-ai', !findNode(views.MorningViewAiOff(), n => typeof n.props.className === 'string' && n.props.className.startsWith('rw-ai'))],
  ['关掉研判 AI 解读后无 rw-ai', !findNode(views.ReportViewAiOff(), n => typeof n.props.className === 'string' && n.props.className.startsWith('rw-ai'))],
]
for (const [label, ok] of offChecks) {
  if (ok) console.log('✓ ' + label)
  else { failed += 1; console.error('✗ ' + label + '：开关关闭后仍在渲染') }
}
for (const [label, got] of spotChecks) {
  if (got) console.log('✓ ' + label)
  else { failed += 1; console.error('✗ ' + label + '：未渲染') }
}

if (failed > 0) {
  console.error('\\n渲染冒烟失败：' + failed + ' 个视图抛错')
  process.exit(1)
}
console.log('\\n渲染冒烟全部通过')
`

mkdirSync(TMP, { recursive: true })
writeFileSync(join(TMP, 'react-stub.js'), STUB)
writeFileSync(join(TMP, 'entry.mjs'), ENTRY)

const result = await build({
  entryPoints: [join(TMP, 'entry.mjs')],
  outfile: join(TMP, 'bundle.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: false,
  minify: false,
  logLevel: 'warning',
  alias: { react: join(TMP, 'react-stub.js') },
  external: ['@deepseek-ai/*'],
})
if (result.errors.length > 0) {
  console.error('打包失败')
  process.exit(1)
}

await import(pathToFileURL(join(TMP, 'bundle.mjs')).href)
rmSync(TMP, { recursive: true, force: true })
