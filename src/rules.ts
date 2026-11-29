/**
 * 跟踪卡片规则表。
 *
 * 这 26 条不是新设计的，是从原工作台分发包（triggers.py 的 RULES）原样搬过来的：
 * 用户已经在用这套口径，换一套等于让他重新学一遍「什么算命中」。
 *
 * 三条设计原则，改阈值前先读：
 *
 * 1. **资金类看比例不看绝对额**。主力净流出 1 亿，对茅台是噪声、对小盘股是崩塌，
 *    所以用「主力净额 ÷ 成交额」和「五日主力净额 ÷ 总市值」，跨市值可比。
 * 2. **核心规则 = 写进汇总与待办的那些**（`core: true`，13 条）。26 条全开会把每只
 *    标的都点亮，卡片就失去区分度——用户的说法是「全部命中等于没有命中」。
 * 3. **每条都写清「为什么值得看」和「看到之后做什么」**。只有阈值没有动作的规则，
 *    命中之后用户仍然不知道该怎么办。
 *
 * `kind` 三档：恶化（需要警惕）、强化（值得确认）、提示（看一眼即可）。
 */

export type RuleKind = '恶化' | '强化' | '提示'
export type RuleCat = '财报' | '资金' | '技术' | '估值'

export interface Rule {
  id: string
  cat: RuleCat
  name: string
  kind: RuleKind
  core: boolean
  field: string
  op: '<=' | '>=' | '<' | '>'
  value: number
  /** 第二条件（可缺省）；两条同时成立才算命中，用于「均值弱且最新一期仍弱」这类。 */
  f2?: string
  o2?: '<=' | '>=' | '<' | '>'
  v2?: number
  unit: string
  decimals: number
  /** 命中说明：为什么这条值得看 */
  why: string
  /** 命中之后做什么 */
  act: string
}

export const RULES: readonly Rule[] = [
  // ── 财报类 ──────────────────────────────────────────────────────────────
  {
    id: 'F1', cat: '财报', name: '营收断崖', kind: '恶化', core: true,
    field: 'sinRevYoy', op: '<=', value: -30, unit: '%', decimals: 1,
    why: '单季收入同比掉三成以上，通常不是季节扰动，而是订单、份额或交付出了问题',
    act: '先排除并表、剥离、交付节奏等一次性因素；连续两季如此，按收入端拐点处理',
  },
  {
    id: 'F2', cat: '财报', name: '营收高增', kind: '强化', core: true,
    field: 'sinRevYoy', op: '>=', value: 30, unit: '%', decimals: 1,
    why: '单季收入同比增三成以上，需要立刻确认增长质量（是否靠应收或低价换量）',
    act: '对照收现比与毛利率：两者同步走强才是真增长，只有收入涨要打问号',
  },
  {
    id: 'F3', cat: '财报', name: '连续两季负增长', kind: '恶化', core: true,
    field: 'negStreak', op: '>=', value: 2, unit: ' 季', decimals: 0,
    why: '单季营收同比连负两季，排除了单季扰动，趋势性下滑的可能性明显上升',
    act: '拆量价：是行业需求收缩还是份额流失，决定是等周期还是改判断',
  },
  {
    id: 'F4', cat: '财报', name: '增收不增利', kind: '恶化', core: true,
    field: 'revNpGap', op: '>=', value: 25, unit: ' 个百分点', decimals: 1,
    why: '营收增速比净利增速高出 25 个百分点以上，说明增长是靠让利、费用或低毛利业务换来的',
    act: '看毛利率与销售费用率谁在恶化；若两者同时走弱，增长不可持续',
  },
  {
    id: 'F5', cat: '财报', name: '毛利率承压', kind: '恶化', core: true,
    field: 'gmChg4', op: '<=', value: -2, unit: ' 个百分点', decimals: 1,
    why: '毛利率较四个季度前下降 2 个百分点以上，价格或成本端已经松动',
    act: '拆单价与单位成本，判断能否向下游传导；不能传导则利润端还要再降',
  },
  {
    id: 'F6', cat: '财报', name: '毛利率改善', kind: '强化', core: false,
    field: 'gmChg4', op: '>=', value: 2, unit: ' 个百分点', decimals: 1,
    why: '毛利率较四个季度前抬升 2 个百分点以上，产品结构或成本端在改善',
    act: '确认是提价、结构升级还是一次性成本回落，前者才有持续性',
  },
  {
    id: 'F7', cat: '财报', name: '含金量不足', kind: '恶化', core: true,
    field: 'ocfNp', op: '<', value: 0.6, unit: '', decimals: 2,
    why: '经营现金流不到净利六成，赚到的利润大多还挂在应收或存货上',
    act: '对照应收与存货天数；若同步走高，按利润质量下调估值容忍度',
  },
  {
    id: 'F8', cat: '财报', name: '回款质量弱', kind: '恶化', core: true,
    field: 'cashAvg4', op: '<', value: 0.9, unit: '', decimals: 2,
    f2: 'cashLast', o2: '<', v2: 0.88,
    why: '卖出的货只有不到九成变成现金回来（含税口径健康值应在 1.0 附近），且最新一期仍弱，说明收入在往应收上堆',
    act: '核对年报「应收账款＋应收票据」周转天数是否同步走高；若含金量同时低于 0.6，两条证据同向',
  },
  {
    id: 'F9', cat: '财报', name: '应收占用偏高', kind: '提示', core: false,
    field: 'artDays', op: '>=', value: 90, unit: ' 天', decimals: 0,
    why: '应收账款周转超过 90 天，等于三个月以上的货款没收回，占用自有资金',
    act: '看账龄结构与坏账计提比例；若账龄在拉长，利润要打折',
  },
  {
    id: 'F10', cat: '财报', name: '存货周转放缓', kind: '提示', core: false,
    field: 'invChg4', op: '>=', value: 30, unit: '%', decimals: 1,
    why: '存货周转天数比四个季度前拉长三成以上，货压在仓库里，跌价风险上升',
    act: '区分是备货、季节性还是滞销；制造业与白酒的合理区间完全不同',
  },
  {
    id: 'F11', cat: '财报', name: '杠杆偏高', kind: '提示', core: false,
    field: 'debt', op: '>=', value: 70, unit: '%', decimals: 1,
    why: '资产负债率超过 70%，财务弹性变小，利率或经营波动都会被放大',
    act: '看有息负债占比与到期结构；短债长投的情形要单独提示',
  },

  // ── 资金类 ──────────────────────────────────────────────────────────────
  {
    id: 'M1', cat: '资金', name: '主力大幅流出', kind: '恶化', core: true,
    field: 'mainRatio', op: '<=', value: -10, unit: '%', decimals: 1,
    why: '当日主力净流出占成交额一成以上，属于明确的减仓行为，不是随机波动',
    act: '看是否伴随放量下跌；若连续三日同向，短线仍需回避，但不改中期结论',
  },
  {
    id: 'M2', cat: '资金', name: '主力大幅流入', kind: '强化', core: true,
    field: 'mainRatio', op: '>=', value: 10, unit: '%', decimals: 1,
    why: '当日主力净流入占成交额一成以上，有资金在主动承接',
    act: '区分是配置型买入还是短炒；只有连续多日净流入才谈得上趋势',
  },
  {
    id: 'M3', cat: '资金', name: '五日资金撤离', kind: '提示', core: false,
    field: 'main5Mv', op: '<=', value: -0.3, unit: '%', decimals: 2,
    why: '近五日主力净流出超过总市值 0.3%，已能影响短期供需，不属于零星成交',
    act: '与股价方向对照：价跌资金走是顺势，价涨资金走要警惕拉高出货',
  },
  {
    id: 'M4', cat: '资金', name: '价跌资金回流', kind: '强化', core: false,
    field: 'main5Mv', op: '>=', value: 0.3, unit: '%', decimals: 2,
    f2: 'ret5', o2: '<=', v2: -3,
    why: '股价五日跌超 3% 而主力净流入超市值 0.3%，属于逆势承接，往往是短期底部特征',
    act: '确认是否有基本面配合（业绩、订单、回购）；纯资金抄底不构成买入理由',
  },

  // ── 技术面类 ────────────────────────────────────────────────────────────
  {
    id: 'P1', cat: '技术', name: '远低于季线', kind: '恶化', core: true,
    field: 'ma60Gap', op: '<=', value: -10, unit: '%', decimals: 1,
    why: '收盘价低于 60 日均线一成以上，中期趋势明确向下，反弹多为修复而非反转',
    act: '结合基本面判断是估值修复还是趋势破坏；不单独作为卖出依据',
  },
  {
    id: 'P2', cat: '技术', name: '远离季线上方', kind: '提示', core: false,
    field: 'ma60Gap', op: '>=', value: 25, unit: '%', decimals: 1,
    why: '收盘价高出 60 日均线 25% 以上，短期涨幅已集中释放，追高的性价比下降',
    act: '看是否有业绩兑现支撑；纯情绪推动的偏离回撤往往很快',
  },
  {
    id: 'P3', cat: '技术', name: '创 60 日新高', kind: '强化', core: false,
    field: 'hi60Gap', op: '>=', value: 0, unit: '%', decimals: 2,
    why: '收盘创近 60 个交易日新高，中期趋势最强的一种表达',
    act: '确认是否有量能与基本面配合；无量新高需要提防假突破',
  },
  {
    id: 'P4', cat: '技术', name: '创 60 日新低', kind: '恶化', core: false,
    field: 'lo60Gap', op: '<=', value: 0, unit: '%', decimals: 2,
    why: '收盘创近 60 个交易日新低，弱势格局尚未止住',
    act: '等站稳 20 日线再谈反转；下跌途中不接飞刀',
  },
  {
    id: 'P5', cat: '技术', name: '短期急跌', kind: '恶化', core: true,
    field: 'ret5', op: '<=', value: -10, unit: '%', decimals: 1,
    why: '五个交易日跌超一成，短期情绪已经极端，往往伴随被动止损盘',
    act: '先找触发事件（公告、业绩、政策）；无明确利空才谈超跌修复',
  },
  {
    id: 'P6', cat: '技术', name: '短期急涨', kind: '强化', core: true,
    field: 'ret5', op: '>=', value: 15, unit: '%', decimals: 1,
    why: '五个交易日涨超一成半，短期资金集中，后续波动会明显放大',
    act: '确认涨的是什么逻辑；无基本面支撑的急涨，回吐概率高于延续',
  },
  {
    id: 'P7', cat: '技术', name: '深度回撤', kind: '提示', core: true,
    field: 'ddHigh', op: '<=', value: -40, unit: '%', decimals: 1,
    why: '距近一年最高点回撤超四成，市场对这家公司的定价已经系统性下移',
    act: '区分杀估值还是杀业绩；前者等情绪，后者等报表',
  },
  {
    id: 'P8', cat: '技术', name: '连续下跌', kind: '提示', core: false,
    field: 'downStreak', op: '>=', value: 4, unit: ' 日', decimals: 0,
    why: '连续四个交易日收跌，短期抛压未释放完',
    act: '看是否缩量；缩量连跌多为无人接盘，放量连跌才是真出货',
  },

  // ── 估值类 ──────────────────────────────────────────────────────────────
  {
    id: 'V1', cat: '估值', name: '估值偏高', kind: '提示', core: false,
    field: 'pe', op: '>=', value: 50, unit: ' 倍', decimals: 1,
    why: 'PE(TTM) 超过 50 倍，需要很高的增长才能消化，容错空间小',
    act: '只作粗筛：高研发、高增长的行业不能只看 PE，须与同业和自身历史比',
  },
  {
    id: 'V2', cat: '估值', name: '破净', kind: '提示', core: false,
    field: 'pb', op: '<=', value: 1, unit: ' 倍', decimals: 2,
    why: '市净率低于 1，市场定价低于账面净资产，通常隐含资产质量或盈利能力的担忧',
    act: '看资产是否真实（应收、存货、商誉）；账面便宜不等于有价值',
  },
  {
    id: 'V3', cat: '估值', name: '估值偏低', kind: '强化', core: false,
    field: 'pe', op: '<=', value: 12, unit: ' 倍', decimals: 1,
    f2: 'pe', o2: '>', v2: 0,
    why: 'PE(TTM) 不足 12 倍且为盈利状态，绝对估值处在低位区间',
    act: '确认利润不是周期高点或一次性收益；便宜要看是不是「便宜有便宜的道理」',
  },
]

export const CORE_RULES = RULES.filter(rule => rule.core)

export type Metrics = Record<string, number | null>

export interface Hit {
  id: string
  tag: RuleCat
  name: string
  kind: RuleKind
  core: boolean
  /** 实测值，已按单位格式化 */
  actual: string
  /** 判断标准，由阈值拼出，不手写 */
  cond: string
  why: string
  act: string
}

function compare(value: number | null, op: Rule['op'], target: number): boolean {
  if (value === null) return false
  switch (op) {
    case '<=': return value <= target
    case '>=': return value >= target
    case '<': return value < target
    case '>': return value > target
    default: return false
  }
}

const SYMBOL: Record<Rule['op'], string> = { '<=': '≤', '>=': '≥', '<': '<', '>': '>' }

function format(value: number | null, decimals: number): string {
  return value === null ? '—' : value.toFixed(decimals)
}

/** 判断标准由阈值拼出：改阈值时文案自动跟着变，不会出现「判定 8%、文案写 5%」。 */
function condition(rule: Rule): string {
  const head = `${labelOf(rule.field)} ${SYMBOL[rule.op]} ${rule.value}${rule.unit}`
  if (rule.f2 === undefined || rule.o2 === undefined || rule.v2 === undefined) return head
  return `${head} 且 ${labelOf(rule.f2)} ${SYMBOL[rule.o2]} ${rule.v2}${rule.unit}`
}

function labelOf(field: string): string {
  return FIELD_LABEL[field] ?? field
}

const FIELD_LABEL: Record<string, string> = {
  sinRevYoy: '单季营收同比',
  sinNpYoy: '单季净利同比',
  negStreak: '营收同比连负季数',
  revNpGap: '营收与净利增速差',
  gm: '毛利率',
  gmChg4: '毛利率较 4 季变动',
  ocfNp: '净利现金含量',
  cashAvg4: '收现比近 4 期均值',
  cashLast: '收现比最新一期',
  artDays: '应收周转天数',
  invChg4: '存货周转天数变动',
  debt: '资产负债率',
  mainRatio: '主力净额占成交额',
  main5Mv: '五日主力净额占市值',
  ret5: '近 5 日涨跌',
  ma60Gap: '现价对 MA60 偏离',
  hi60Gap: '距 60 日高点',
  lo60Gap: '距 60 日低点',
  ddHigh: '距近一年高点',
  downStreak: '连续下跌日数',
  pe: '市盈率',
  pb: '市净率',
}

/**
 * 判定一只标的命中哪些规则。
 *
 * 没有财务数据的标的（ETF、港股、退债）一律返回空：它们的「卡片」不是信号，
 * 是覆盖缺口，那些写在数据覆盖页里，混进卡片只会让卡片变成噪声源。
 */
export function evaluate(metrics: Metrics, options?: { coreOnly?: boolean }): Hit[] {
  const hasFin = metrics.sinRevYoy !== null || metrics.ocfNp !== null || metrics.gmChg4 !== null
  if (!hasFin) return []

  const hits: Hit[] = []
  for (const rule of RULES) {
    if (options?.coreOnly === true && !rule.core) continue
    const value = metrics[rule.field] ?? null
    if (!compare(value, rule.op, rule.value)) continue
    if (rule.f2 !== undefined && rule.o2 !== undefined && rule.v2 !== undefined) {
      const second = metrics[rule.f2] ?? null
      if (!compare(second, rule.o2, rule.v2)) continue
    }
    hits.push({
      id: rule.id,
      tag: rule.cat,
      name: rule.name,
      kind: rule.kind,
      core: rule.core,
      actual: format(value, rule.decimals) + rule.unit,
      cond: condition(rule),
      why: rule.why,
      act: rule.act,
    })
  }
  return hits
}
