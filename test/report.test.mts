/**
 * 报告/组合/晨会三模块的数据级单测。
 *
 * 不碰网络与 ctx：喂构造数据，验证移植自原工作台的判定逻辑出得来、
 * 口径门禁（勾稽 fail → 现金流字段退出判断）真的生效、组合层算得出相关性。
 */
import assert from 'node:assert/strict'
import { buildCardTexts, buildReport, enrichTexts, judgeStrength, shortTrend } from '../src/report.ts'
import { buildPortfolio } from '../src/portfolio.ts'
import { buildMorningBrief } from '../src/morning.ts'
import { llmPolish, polishFactsText, verifyPol } from '../src/polish.ts'
import type { FinLike, ReportInput } from '../src/report.ts'

/* ── 构造财务序列 ───────────────────────────────────────────────────────── */

function finRow(period: string, quarter: number, revYoy: number | null, npYoy: number | null, gm: number): FinLike {
  const sinRev = 1e9
  const sinNp = 1e8
  return {
    period,
    quarter,
    sinRev,
    sinNp,
    sinRevYoy: revYoy,
    sinNpYoy: npYoy,
    gm,
    roe: 4,
    debt: 40,
    ocfNp: 1.1,
    cashToRev: 1.0,
    artDays: 30,
    invDays: 60,
    cumRev: 4e9,
    cumNp: 4e8,
    netMargin: 10,
    ocf: 1.1e8,
  }
}

/** 8 期、同比持续向好的基础序列。 */
function goodFin(): FinLike[] {
  const out: FinLike[] = []
  for (let i = 0; i < 8; i += 1) {
    const y = 2023 + Math.floor(i / 4)
    const q = (i % 4) + 1
    out.push(finRow(`${y}-${String(q * 3).padStart(2, '0')}-30`, q, 12 + i, 10 + i, 31 + i * 0.2))
  }
  return out
}

function baseInput(fin: FinLike[], extra: Partial<ReportInput> = {}): ReportInput {
  return {
    fin,
    price: 50,
    pe: 20,
    pb: 3,
    mv: 100,
    ret1y: -5,
    mdd1y: -20,
    vol1y: 25,
    high1y: 70,
    low1y: 40,
    win: { from: '2025-01-01', to: '2025-12-31', days: 240 },
    flow: { main: 100, super: 50, large: 50, main5: -200, super5: -100 },
    blocks: ['白酒'],
    events: [{ date: '2026-01-02', type: '研报', title: '深度报告', org: '某券商', rating: '买入', url: '' }],
    closes: Array.from({ length: 60 }, (_, i) => 40 + i * 0.2),
    health: [
      { id: '勾稽-现金流', kind: 'quality', status: 'pass', note: '勾稽通过' },
      { id: '回款-收现比', kind: 'quality', status: 'pass', note: '收现比正常' },
    ],
    audit: null,
    tradeDate: '2026-01-02',
    ...extra,
  }
}

/* ── 九章研判 ───────────────────────────────────────────────────────────── */

{
  const input = baseInput(goodFin())
  const rep = buildReport(input)
  assert.ok(rep, '向好序列应出报告')
  assert.equal(rep!.sections.length, 9, '九章齐全')
  assert.equal(rep!.sections[0]!.title, '估值与位置')
  assert.equal(rep!.sections[1]!.title, '市场反应与短期走势')
  assert.equal(rep!.sections[8]!.title, '数据说明与免责')
  assert.ok(rep!.conclusions.length >= 3, '核心结论至少覆盖增长/盈利/现金/估值里的三类')
  assert.ok(rep!.verdict.length > 10, 'verdict 有内容')
  assert.equal(rep!.strength, 'S1', '八期全向好 → 全面向好')
  assert.ok(rep!.strengthReason.includes('向好'), '理由说明方向')
  // 章节序号
  assert.equal(rep!.sections[0]!.no, '一')
  assert.equal(rep!.sections[8]!.no, '九')
  console.log('✓ 九章研判：9 章齐全 · 结论', rep!.conclusions.length, '条 · 档位', rep!.strength)
}

{
  // 全面转弱 → S5；勾稽 fail → 现金流结论改口径
  const fin = goodFin().map((row, i) => ({
    ...row,
    sinRevYoy: i >= 4 ? -20 : 5,
    sinNpYoy: i >= 4 ? -25 : 5,
    gm: i >= 4 ? 25 : 32,
    ocfNp: 0.4,
    cashToRev: 0.85,
  }))
  const input = baseInput(fin, {
    health: [{ id: '勾稽-现金流', kind: 'quality', status: 'fail', note: '明细加总超小计' }],
  })
  const rep = buildReport(input)
  assert.ok(rep)
  assert.equal(rep!.strength, 'S5', '四路全转弱 → 全面承压')
  const cash = rep!.conclusions.find(c => c.tag === '现金')
  assert.ok(cash && cash.text.includes('未通过核验'), '勾稽 fail 时现金结论改用替代口径')
  const scen = rep!.sections.find(s => s.title.startsWith('情景推演'))
  assert.ok(scen && scen.cases.length === 3, '三情形齐备')
  assert.ok(scen!.cases.some(c => c.tag.includes('回款质量')), '现金流不可用 → 情形 C 改回款口径')
  console.log('✓ 口径门禁：勾稽 fail 现金流退出判断 · 档位', rep!.strength)
}

{
  // 报告期不足 6 期 → S0
  const input = baseInput(goodFin().slice(0, 3))
  const { code, reason } = judgeStrength(input)
  assert.equal(code, 'S0')
  assert.ok(reason.includes('6 期'), 'S0 理由写明期数要求')
  console.log('✓ 经营状态：期数不足 → S0')
}

{
  // 短期走势：持续上涨 → 上行
  const up = Array.from({ length: 60 }, (_, i) => 40 + i * 0.8)
  const t = shortTrend(baseInput(goodFin(), { closes: up }))
  assert.ok(t)
  assert.equal(t!.state, '上行')
  const flat = Array.from({ length: 60 }, () => 50)
  const tf = shortTrend(baseInput(goodFin(), { closes: flat }))
  assert.ok(tf && tf.state === '震荡', '平价序列三判据都不越线 → 震荡')
  assert.equal(shortTrend(baseInput(goodFin(), { closes: [1, 2, 3] })), null, 'K 线不足 21 根 → 不定档')
  console.log('✓ 短期走势：上行/震荡定档正常')
}

{
  const input = baseInput([])
  const card = buildCardTexts(input, null)
  assert.ok(card.thesis.includes('未覆盖'), '无财务数据 → 卡片说数据不足')
  const en = enrichTexts(goodFin())
  assert.ok(en && en.brief.includes('单季营收'), '一句话结论生成')
  console.log('✓ 跟踪卡片与一句话结论')
}

/* ── 组合层 ─────────────────────────────────────────────────────────────── */

{
  const days = Array.from({ length: 80 }, (_, i) => {
    const d = new Date(Date.UTC(2025, 0, 1 + i))
    return d.toISOString().slice(0, 10)
  })
  const mkBars = (seed: number, drift: number) => days.map((d, i) => ({
    d,
    c: 40 + Math.sin(i / 5 + seed) * 2 + i * drift,
  }))
  const p = buildPortfolio(
    [
      { code: '000001', name: '甲', industry: '白酒Ⅱ', price: 50, pe: 20, mv: 100, ret1y: 10, bars: mkBars(0, 0.05) },
      { code: '000002', name: '乙', industry: '化学制药', price: 30, pe: 30, mv: 80, ret1y: -5, bars: mkBars(1, -0.02) },
      { code: '000003', name: '丙', industry: '广告营销', price: 20, pe: 15, mv: 50, ret1y: 0, bars: mkBars(2, 0.01) },
      { code: '000004', name: '丁', industry: '白酒Ⅱ', price: 20, pe: 15, mv: 50, ret1y: 3, bars: mkBars(3, 0.02) },
    ],
    6,
    [
      { name: '港股某', market: '港股', status: '仅行情覆盖' },
      { name: '债', market: '沪市（债券）', status: '无数据' },
    ],
    '2025-03-20',
  )
  assert.ok(p, '4 只 80 日 → 组合层出结果')
  assert.equal(p!.n, 4)
  assert.ok(p!.corr.mat.length === 4 && p!.corr.mat[0]!.length === 4, '相关矩阵 4×4')
  assert.ok(p!.corr.nEff !== null && p!.corr.nEff > 0, '等效独立标的为正（平均相关为负时可大于标的数，公式如此）')
  assert.ok(p!.curve.length > 10, '净值曲线有点')
  assert.ok(p!.conclusions.length >= 3, '组合层核心结论 ≥3 条')
  assert.equal(p!.strengthLabel, '倾向性判断', '组合层不套个股档位')
  assert.ok(p!.flags.length >= 2, '暗仓已披露')
  assert.ok(p!.industries.length >= 2 && p!.buckets.some(b => b.bucket === '消费'), '行业与主题归堆')
  assert.ok(p!.sections.length >= 7, '组合层章节 ≥7')
  console.log('✓ 组合层：相关', p!.corr.avg, '· 等效', p!.corr.nEff, '· 暗仓', p!.flags.length, '条')
}

/* ── 晨会汇总 ───────────────────────────────────────────────────────────── */

{
  const content = [
    '【白酒】高端白酒动销回暖，贵州茅台批价企稳，建议关注龙头配置机会。',
    '昨日沪指收涨 0.65%，深成指涨 0.8%，创业板指涨 1.1%，两市成交活跃。',
    '核心观点：我们认为 2026 年财政政策将继续发力，工业企业利润有望修复。',
    '风险提示：本报告不构成任何投资建议。【医药】创新药出海逻辑持续兑现。',
  ].join('。')
  const brief = buildMorningBrief(
    [
      { date: '2026-03-20', media: '券商甲', title: '晨会纪要', content, chars: content.length, url: '' },
      { date: '2026-03-20', media: '券商乙', title: '晨会纪要', content: content.replace('白酒', '家电'), chars: content.length, url: '' },
      { date: '2026-03-19', media: '券商丙', title: '晨会纪要', content: '旧日期不该被采用', chars: 20, url: '' },
    ],
    ['贵州茅台', '恒瑞医药'],
    '2026-03-20',
    '2026-03-20 09:30',
  )
  assert.ok(brief, '当日有晨会 → 出汇总')
  assert.equal(brief!.day, '2026-03-20')
  assert.equal(brief!.sameDay, true)
  assert.equal(brief!.count, 2, '只取当日 2 条，不混入 3-19')
  assert.ok(brief!.market && brief!.market.includes('沪指'), '盘面句抽出')
  assert.ok(brief!.macro.length >= 1, '宏观要点抽出')
  assert.ok(brief!.themes.length >= 1, '行业主线从【】分块抽出')
  assert.ok(brief!.mine && brief!.mine.length >= 1 && brief!.mine[0]!.names.includes('贵州茅台'), '我的票：晨会提到贵州茅台 → 抽出')
  assert.ok(brief!.rating.includes('券商'), '覆盖统计')
  assert.equal(brief!.polish, null, '规则抽取，不冒充润色稿')
  assert.ok(brief!.brokers.includes('券商甲'), '券商清单供 AI 导读校验')
  console.log('✓ 晨会汇总：盘面/宏观/主线/覆盖齐备 ·', brief!.count, '条 /', brief!.brokersN, '家')
}

{
  // 当日无数据 → 不出汇总（只认当日；页面据此显示「今日暂无」提示，不拿旧纪要顶替）
  const brief = buildMorningBrief(
    [{ date: '2026-03-18', media: '券商甲', title: '晨会', content: '沪指收跌 1.2%，市场情绪偏弱。', chars: 20, url: '' }],
    [],
    '2026-03-20',
    '2026-03-20 09:30',
  )
  assert.equal(brief, null, '只有非当日数据 → 返回 null，由页面提示今日暂无')
  console.log('✓ 晨会只取当日：非当日数据不出汇总（不再回溯顶包）')
}

{
  // 当日数据但家数不足 → 出汇总 + 标注 partial 并给出缺口家数
  const one = { date: '2026-03-20', media: '券商甲', title: '晨会', content: '沪指收涨 0.65%。【白酒】动销回暖。', chars: 30, url: '' }
  const brief = buildMorningBrief([one], [], '2026-03-20', '2026-03-20 09:30')
  assert.ok(brief, '当日有 1 条 → 仍然出汇总')
  assert.equal(brief!.partial, true, '家数不足 → 标 partial')
  assert.equal(brief!.partialKind, 'publishing', '当日口径下唯一成因是仍在发布')
  assert.ok(brief!.shortfall > 0, '给出还差几家，供页面提示')

  // 长标签按冒号切分：标签不溢出，余下内容并入正文
  const longTag = {
    date: '2026-03-20', media: '券商乙', title: '晨会',
    content: '【海外市场：MINIMAX 通用智能】推理降本打开成长空间。', chars: 40, url: '',
  }
  const b2 = buildMorningBrief([longTag], [], '2026-03-20', '2026-03-20 09:30')
  const theme = b2?.themes?.[0]
  assert.ok(theme, '长标签分块仍能抽出主线')
  assert.equal(theme!.tag, '海外市场', '标签按冒号截短')
  assert.ok(theme!.text.includes('MINIMAX'), '余下内容不丢，并入正文')
  console.log('✓ 晨会口径：当日不足给缺口 · 长标签切分不溢出')
}

/* ── AI 导读校验（verifyPol：宁可退回规则稿，不放过编造） ───────────────── */

{
  const brief = buildMorningBrief(
    [{
      date: '2026-03-20', media: '券商甲', title: '晨会',
      content: '昨日沪指收涨 0.65%，成交额 1.2 万亿。【白酒】动销回暖。我们认为财政政策将继续发力。',
      chars: 60, url: '',
    }],
    ['贵州茅台'],
    '2026-03-20',
    '2026-03-20 09:30',
  )
  assert.ok(brief)
  const facts = polishFactsText(brief!)
  assert.ok(facts.includes('【盘面】') && facts.includes('券商甲'), '事实打包含盘面与券商')
  assert.ok(!facts.includes('原文'), '只喂已抽事实，不喂原文')

  const okPol = {
    summary: '昨日沪指收涨 0.65%，财政政策将继续发力，白酒动销回暖。',
    points: [
      { dim: '大势', text: '沪指收涨 0.65%，财政政策将继续发力。', src: '券商甲' },
      { dim: '主线', text: '白酒动销回暖。', src: '券商甲' },
    ],
    rating: '共 1 条纪要、1 家券商',
  }
  assert.equal(verifyPol(okPol, facts, brief!.brokers, false), null, '事实内的数字与券商 → 通过')

  // 多券商顿号分隔的 src：全部在名单内 → 通过；混入清单外 → 拦下
  const multiSrc = {
    ...okPol, points: [{ dim: '大势', text: '财政政策将继续发力。', src: '券商甲、券商甲' }],
  }
  assert.equal(verifyPol(multiSrc, facts, brief!.brokers, false), null, '多家来源顿号分隔 → 逐个校验')
  const badMultiSrc = {
    ...okPol, points: [{ dim: '大势', text: '财政政策将继续发力。', src: '券商甲、不存在券商' }],
  }
  assert.match(String(verifyPol(badMultiSrc, facts, brief!.brokers, false)), /券商/, '多家来源混入清单外 → 拦下')

  const badNum = { ...okPol, summary: '昨日沪指收涨 9.99%', points: [
    { dim: '大势', text: 'GDP 增 5.5%，出口增 7.7%，CPI 涨 3.3%。', src: '券商甲' },
  ] }
  assert.ok(verifyPol(badNum, facts, brief!.brokers, false), '出现事实外的数字 → 拦下')

  const badBroker = { ...okPol, points: [{ dim: '主线', text: '白酒动销回暖。', src: '不存在券商' }] }
  assert.match(String(verifyPol(badBroker, facts, brief!.brokers, false)), /券商/, '清单外券商 → 拦下')

  const emptyPool = { ...okPol, rating: '自选股均未提及' }
  assert.match(String(verifyPol(emptyPool, facts, brief!.brokers, false)), /自选股/, '空态占位话 → 拦下')

  const noSummary = { ...okPol, summary: '' }
  assert.match(String(verifyPol(noSummary, facts, brief!.brokers, false)), /总述/, '缺总述句 → 拦下')

  console.log('✓ AI 导读校验：数字/券商/空态/总述四道门禁生效（src 支持多家顿号分隔）')
}

/* ── AI 导读通道（llmPolish：成功出稿、失败必须带原因） ─────────────────── */

{
  const brief = buildMorningBrief(
    [{
      date: '2026-03-20', media: '券商甲', title: '晨会',
      content: '昨日沪指收涨 0.65%，成交额 1.2 万亿。【白酒】动销回暖。我们认为财政政策将继续发力。',
      chars: 60, url: '',
    }],
    ['贵州茅台'],
    '2026-03-20',
    '2026-03-20 09:30',
  )
  assert.ok(brief)

  // 通道全不可用（无宿主 llm、无 MORNING_LLM_*）→ result null 且 reason 说明原因
  delete process.env.MORNING_LLM_BASE
  delete process.env.MORNING_LLM_KEY
  delete process.env.MORNING_LLM_MODEL
  const none = await llmPolish({}, brief!)
  assert.equal(none.result, null, '无模型通道 → 不出稿')
  assert.ok(none.reason && /宿主|MORNING_LLM/.test(none.reason), `失败必须带原因（got: ${none.reason}）`)

  // 宿主通道成功：合法 JSON → 出稿，model 记录、时间是本地格式
  const goodJson = JSON.stringify({
    summary: '昨日沪指收涨 0.65%，财政政策将继续发力，白酒动销回暖。',
    points: [
      { dim: '大势', text: '沪指收涨 0.65%，财政政策将继续发力。', src: '券商甲' },
      { dim: '主线', text: '白酒动销回暖。', src: '券商甲' },
    ],
    rating: '共 1 条纪要、1 家券商',
  })
  const mkCtx = (reply: string) => ({
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-flash-test' }],
      stream: async function* () {
        yield { type: 'text-delta', text: reply }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  const ok = await llmPolish(mkCtx(goodJson), brief!)
  assert.ok(ok.result, `宿主通道成功 → 出稿（reason: ${ok.reason}）`)
  assert.equal(ok.reason, null)
  assert.equal(ok.result!.model, 'deepseek/deepseek-flash-test', '模型名记录 provider/model 进导读头')
  assert.match(ok.result!.polishedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'polishedAt 为本地时间格式')
  assert.equal(ok.result!.sections.summary, '昨日沪指收涨 0.65%，财政政策将继续发力，白酒动销回暖。')
  assert.equal(ok.result!.sections.points.length, 2, '分维要点条数')
  assert.equal(ok.result!.sections.points[0]!.dim, '大势', '要点带框架维度')

  // 模型输出不是 JSON → reason 说明，不吞错
  const notJson = await llmPolish(mkCtx('今天市场不错，值得关注。'), brief!)
  assert.equal(notJson.result, null)
  assert.match(String(notJson.reason), /JSON/, '非 JSON 输出要在 reason 里说明')

  // 校验不过（编造数字）→ reason 说明并退回规则稿
  const badJson = JSON.stringify({
    summary: '昨日沪指收涨 9.99%，GDP 增 5.5%，出口增 7.7%，CPI 涨 3.3%。',
    points: [{ dim: '大势', text: 'GDP 增 5.5%，出口增 7.7%，CPI 涨 3.3%。', src: '券商甲' }],
    rating: '共 1 条纪要、1 家券商',
  })
  const bad = await llmPolish(mkCtx(badJson), brief!)
  assert.equal(bad.result, null, '编造数字 → 拦下不出稿')
  assert.match(String(bad.reason), /校验/, '校验不过要在 reason 里说明')

  // cordis 形态回归：ctx.llm 属性访问抛「without inject」（未声明 inject 的真实行为），
  // ctx.get('llm') 是免 inject 读取入口——必须走通 get，不能被属性抛错打死
  const cordisLike = (svc: unknown) => {
    const o: Record<string, unknown> = { get: (name: string) => (name === 'llm' ? svc : undefined) }
    Object.defineProperty(o, 'llm', {
      get() { throw new Error('cannot get property "llm" without inject') },
    })
    return o
  }
  const viaGet = await llmPolish(cordisLike(mkCtx(goodJson).llm), brief!)
  assert.ok(viaGet.result, `属性抛错但 get 可用 → 仍应出稿（reason: ${viaGet.reason}）`)
  assert.equal(viaGet.result!.model, 'deepseek/deepseek-flash-test')

  // get 也拿不到 → 干净的「不可用」原因，绝不能变成「调用异常」
  const noneSvc = await llmPolish(cordisLike(undefined), brief!)
  assert.equal(noneSvc.result, null)
  assert.match(String(noneSvc.reason), /宿主内置大模型不可用/, `原因应干净（got: ${noneSvc.reason}）`)
  assert.ok(!/调用异常/.test(String(noneSvc.reason)), '属性抛错不能泄进 reason')

  // 流式消费回归 ①：适配器不发 text-delta、只在 block-end 给全文 → 必须兜住出稿
  const blockOnly = {
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-chat' }],
      stream: async function* () {
        yield { type: 'block-start', blockType: 'text' }
        yield { type: 'block-end', block: { type: 'text', text: goodJson } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const viaBlock = await llmPolish(blockOnly, brief!)
  assert.ok(viaBlock.result, `block-end 文本块兜底 → 出稿（reason: ${viaBlock.reason}）`)

  // 流式消费回归 ②：finish error 的 failure.message 必须进 reason（不再空壳「未返回文本」）
  const errFinish = {
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-chat' }],
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: '401 Unauthorized', code: 'auth_error' } } }
      },
    },
  }
  const errOut = await llmPolish(errFinish, brief!)
  assert.equal(errOut.result, null)
  assert.match(String(errOut.reason), /401 Unauthorized/, `失败详情要带出来（got: ${errOut.reason}）`)

  // 流式消费回归 ③：listModels 返回字符串数组（无 .id 字段）也要认
  const strModels = {
    llm: {
      listProviders: () => ['deepseek'],
      listModels: () => ['deepseek-chat'],
      stream: async function* () {
        yield { type: 'text-delta', text: goodJson }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const viaStr = await llmPolish(strModels, brief!)
  assert.ok(viaStr.result, `字符串型 provider/model 列表 → 出稿（reason: ${viaStr.reason}）`)

  // 流式消费回归 ④：默认模型优先（agentDefaultModel.currentSelection，与新建对话框一致）
  const calls: string[] = []
  const withDefault = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'free', model: 'qwen3.8' }) },
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-chat' }],
      stream: async function* (opts: { provider: string; model: string }) {
        calls.push(`${opts.provider}/${opts.model}`)
        yield { type: 'text-delta', text: goodJson }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const viaDefault = await llmPolish(withDefault, brief!)
  assert.ok(viaDefault.result, `默认模型可用 → 出稿（reason: ${viaDefault.reason}）`)
  assert.equal(calls[0], 'free/qwen3.8', '第一候选必须是新建对话默认模型')
  assert.equal(viaDefault.result!.model, 'free/qwen3.8', '导读头记录实际所用模型')

  // 流式消费回归 ⑤：模型只发 reasoning-delta、正文空 → 原因写明「只输出了思考内容」
  const reasoningOnly = {
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-chat' }],
      stream: async function* () {
        yield { type: 'reasoning-delta', text: '思考中……' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const roOut = await llmPolish(reasoningOnly, brief!)
  assert.equal(roOut.result, null)
  assert.match(String(roOut.reason), /思考/, `只输出思考要在原因里写明（got: ${roOut.reason}）`)

  // 流式消费回归 ⑥：默认模型优先，失败后自动落到路由候选（不因默认模型坏掉而放弃）
  const defBad = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'free', model: 'broken' }) },
    llm: {
      listProviders: () => [{ id: 'deepseek' }],
      listModels: () => [{ id: 'deepseek-chat' }],
      stream: async function* (opts: { model: string }) {
        if (opts.model === 'broken') {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: 'model not found' } } }
        } else {
          yield { type: 'text-delta', text: goodJson }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      },
    },
  }
  const defFallback = await llmPolish(defBad, brief!)
  assert.ok(defFallback.result, `默认模型失败 → 落到路由候选出稿（reason: ${defFallback.reason}）`)
  assert.equal(defFallback.result!.model, 'deepseek/deepseek-chat')

  console.log('✓ AI 导读通道：成功出稿 · 失败带原因 · cordis without-inject · block-end/失败详情/字符串列表/默认模型优先/思考空文回归')
}

console.log('\nreport / portfolio / morning 全部用例通过')
