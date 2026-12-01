/**
 * 研判报告 AI 解读 + AI 开关的单测。
 *
 * 三条要守的线：
 *   1. 事实打包只喂已成句的内容（含数字白名单来源），不喂表格；
 *   2. 校验门禁真的会拦：编数字、说买卖、条数不够、缺总述——都得判废；
 *   3. 没有模型通道时 result=null 且带人话原因，绝不抛错打断整轮生成。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ReportAiFacts, reportAiOf, reportFactsText, verifyReportAi } from '../src/report-ai.ts'
import { readAiSettings, writeAiSettings } from '../src/ai-settings.ts'
import { enrichReportAi, reportAiFactsOf } from '../src/workbench.ts'
import type { Snapshot, StockRow } from '../src/workbench.ts'

const facts: ReportAiFacts = {
  name: '泸州老窖',
  code: '000568',
  industry: '白酒Ⅱ',
  verdict: '单季营收连续 3 季下滑，毛利率回落 5.1 个百分点，现金流仍能覆盖利润。',
  strength: 'S4',
  conclusions: [
    { tag: '增长', text: '单季营收同比 -20.0%，增速尚未出现拐点。' },
    { tag: '盈利', text: '毛利率较 4 个季度前下降 5.1pp，最新 25.3%。' },
  ],
  sections: [
    { title: '估值与位置', lead: 'PE(TTM) 20.00 倍，处在近一年中位偏下位置。', lines: ['近一年涨跌幅：-5.0%'] },
    { title: '财务明细', lead: '（这一章是整张表，不该进事实包）', lines: [] },
  ],
  metrics: ['现价 50 元', 'PE(TTM) 20 倍', '经营现金流／净利 0.5 倍'],
  period: '2026-09-30',
}

{
  const text = reportFactsText(facts)
  assert.ok(text.includes('【标的】泸州老窖（000568）'), '事实包带标的')
  assert.ok(text.includes('【核心结论】') && text.includes('-20.0%'), '核心结论整句入包（数字白名单来源）')
  assert.ok(text.includes('PE(TTM) 20 倍'), '关键数据入包')
  console.log('✓ 解读事实包：只喂已成句的结论与指标')
}

{
  const text = reportFactsText(facts)
  const ok = {
    summary: '营收连续 3 季下滑、毛利率 25.3%，估值 20 倍未明显偏离。',
    points: [
      { dim: '结论', text: '单季营收同比 -20.0%，增速未见拐点。' },
      { dim: '估值', text: 'PE(TTM) 20 倍，处在近一年中位偏下。' },
    ],
    basis: '依据本页九章报告改述',
    model: '',
    at: '',
  }
  assert.equal(verifyReportAi(ok, text), null, '数字都在事实里 → 通过')

  const badNum = { ...ok, summary: '营收增长 99.9%，毛利率 88%。' }
  assert.match(String(verifyReportAi(badNum, text)), /没有的数字/, '编造数字 → 拦下')

  const banned = { ...ok, summary: '当前是买入时点，建议加仓。' }
  assert.match(String(verifyReportAi(banned, text)), /合规红线/, '买卖建议 → 拦下')

  const onePoint = { ...ok, points: [ok.points[0]!] }
  assert.match(String(verifyReportAi(onePoint, text)), /少于 2 条/, '要点不足 → 拦下')

  const noSummary = { ...ok, summary: '  ' }
  assert.match(String(verifyReportAi(noSummary, text)), /缺总述/, '缺总述 → 拦下')
  console.log('✓ 解读校验：数字/合规/条数/总述四道门禁生效')
}

{
  delete process.env.MORNING_LLM_BASE
  delete process.env.MORNING_LLM_KEY
  delete process.env.MORNING_LLM_MODEL
  const none = await reportAiOf({}, facts)
  assert.equal(none.result, null, '无模型通道 → 不出解读')
  assert.ok(none.reason !== null && /宿主|MORNING_LLM/.test(none.reason), `失败必须带原因（got: ${none.reason}）`)

  // 假宿主模型：吐合法 JSON → 出稿并记录模型名
  const good = JSON.stringify({
    summary: '营收连续 3 季下滑、毛利率 25.3%，估值 20 倍未明显偏离。',
    points: [
      { dim: '结论', text: '单季营收同比 -20.0%，增速未见拐点。' },
      { dim: '质量', text: '经营现金流／净利 0.5 倍，利润的现金含量偏低。' },
    ],
    basis: '依据本页九章报告改述',
  })
  const makeCtx = (payload: string) => ({
    get: (name: string) => name === 'llm'
      ? {
        listProviders: () => [{ id: 'deepseek' }],
        listModels: () => [{ id: 'deepseek-chat' }],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream: async function* () { yield { type: 'text-delta', text: payload } },
      }
      : undefined,
  })
  const got = await reportAiOf(makeCtx(good), facts)
  assert.ok(got.result, `合法 JSON → 出稿（reason: ${got.reason}）`)
  assert.equal(got.result!.points.length, 2)
  assert.ok(got.result!.model.includes('deepseek'), '记录模型名供页面展示')
  assert.ok(got.result!.at.length >= 16, '记录本地时间戳')

  const bad = JSON.stringify({
    summary: '当前估值便宜，建议买入。',
    points: [{ dim: '结论', text: '营收下滑。' }, { dim: '估值', text: 'PE 20 倍。' }],
  })
  const rejected = await reportAiOf(makeCtx(bad), facts)
  assert.equal(rejected.result, null, '合规红线 → 不出稿')
  assert.match(String(rejected.reason), /校验未通过/)
  console.log('✓ 解读通道：合法出稿 · 越界判废 · 无通道带原因')
}

{
  // AI 开关：默认全开，可单项关闭，坏文件回落默认
  const home = mkdtempSync(join(tmpdir(), 'rw-ai-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    assert.deepEqual(readAiSettings(), { morning: true, report: true }, '缺文件 → 默认全开')
    assert.deepEqual(writeAiSettings({ report: false }), { morning: true, report: false }, '只改一项')
    assert.deepEqual(readAiSettings(), { morning: true, report: false }, '写后可读回')
    assert.deepEqual(writeAiSettings({ morning: false }), { morning: false, report: false }, '两项都关')
    const file = join(home, 'research-workbench', 'ai.json')
    mkdirSync(join(home, 'research-workbench'), { recursive: true })
    writeFileSync(file, '{ 坏掉的 json', 'utf8')
    assert.deepEqual(readAiSettings(), { morning: true, report: true }, '坏文件 → 回落默认，不抛错')
    console.log('✓ AI 开关：默认开 · 单项可关 · 坏文件回落默认')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
}

/* ── 接线：事实包从快照行组装、逐只回填并回调进度 ───────────────────────── */

{
  const rowOf = (code: string, name: string): StockRow => ({
    code,
    name,
    industry: '白酒Ⅱ',
    price: 50,
    pe: 20,
    pb: 3,
    ret1y: -5,
    mdd1y: -20,
    metrics: { sinRevYoy: -20, sinNpYoy: -25, gm: 25, ocfNp: 0.5 },
    trendState: { state: '下行', r5: -2.1, r20: -6.3 },
    flow: { date: '2026-11-28', main: -77, super: 0, large: -77, main5: -5788, super5: -341 },
    report: {
      strength: 'S4',
      strengthReason: '',
      verdict: '单季营收连续 3 季下滑，毛利率回落 5.1 个百分点。',
      conclusions: [{ tag: '增长', tone: 'neg', text: '单季营收同比 -20.0%，增速尚未出现拐点。' }],
      sections: [{
        no: '一', title: '估值与位置', lead: 'PE(TTM) 20.00 倍，处在近一年中位偏下位置。',
        bullets: [{ k: '区间表现', v: '-41.0%' }], warns: ['口径：PE 取自行情接口'],
        cases: [], risks: [], checks: [], lines: [], note: null, chart: null, table: null,
      }],
      period: '2026-09-30', periodFull: '2026 年三季报',
    },
    reportAi: null,
    reportAiReason: null,
    reportAiKey: '',
  } as unknown as StockRow)

  const facts2 = reportAiFactsOf(rowOf('000568', '泸州老窖'))
  assert.ok(facts2, '有报告 → 组得出事实包')
  assert.ok(facts2!.metrics.some(m => m.includes('PE(TTM) 20 倍')), '关键指标进白名单')
  assert.ok(facts2!.sections.every(sec => !sec.title.startsWith('财务明细')), '财务明细章不进事实包')

  const payload = JSON.stringify({
    summary: '营收连续 3 季下滑、毛利率 25%，估值 20 倍未明显偏离。',
    points: [
      { dim: '结论', text: '单季营收同比 -20.0%，增速未见拐点。' },
      { dim: '估值', text: 'PE(TTM) 20 倍，处在近一年中位偏下。' },
    ],
    basis: '依据本页九章报告改述',
  })
  const ctx = {
    get: (name: string) => name === 'llm'
      ? {
        listProviders: () => [{ id: 'deepseek' }],
        listModels: () => [{ id: 'deepseek-chat' }],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream: async function* () { yield { type: 'text-delta', text: payload } },
      }
      : undefined,
  }
  const snapshot = {
    version: 2,
    stocks: [rowOf('000568', '泸州老窖'), rowOf('000858', '五粮液'), { ...rowOf('600519', '贵州茅台'), report: null }],
  } as unknown as Snapshot
  const seen: number[] = []
  const produced = await enrichReportAi(ctx as never, snapshot, { onOne: d => seen.push(d) })
  assert.equal(produced, 2, '两只带报告的标的各产出一条解读')
  assert.equal(snapshot.stocks[0]!.reportAi?.points.length, 2, '解读回填到快照行')
  assert.ok(snapshot.stocks[2]!.reportAi === null, '无报告的标的不参与')
  assert.deepEqual(seen.sort((a, b) => a - b), [1, 2], '每产出一条回调一次进度')
  console.log('✓ 解读接线：事实包组装 · 逐只回填 · 进度回调 · 跳过无报告标的')
}

console.log('\nreport-ai / ai-settings 全部用例通过')
