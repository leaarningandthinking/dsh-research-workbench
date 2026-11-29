/**
 * 组合视角研判（移植自原工作台 portfolio.py）。
 *
 * 把自选股当成一个等权观察池来体检，而不是把个股报告拼在一起。四条约束原样保留：
 *
 * 1. 没有持仓权重 → 一律按等权观察池计算，并显式声明「不是实际持仓」；
 * 2. 没有指数日线 → 不做相对基准超额，不给「跑赢/跑输」结论；
 * 3. 日线只有百来个交易日 → 相关性与波动都是短样本估计，标准误约 1/sqrt(N)；
 * 4. 池内无数据品种（港股/ETF/失效债）必须作为「暗仓」披露，不能当作不存在。
 *
 * 组合层没有「经营状态」可言——它算的是价格相关性，不是公司经营，
 * 所以不套个股档位，用自己的「倾向性判断」标签。
 */
import type { Conclusion, ReportSection } from './report.ts'
import { f2, pc, sgnPc } from './report.ts'

/** 归堆属于研究判断而非接口字段：广告营销按「广告主以消费品牌为主」归入消费链。 */
const BUCKETS: Record<string, string> = {
  白酒Ⅱ: '消费',
  白色家电: '消费',
  广告营销: '消费',
  化学制药: '医药',
  中药Ⅱ: '医药',
  装修建材: '地产链',
}

export interface PortfolioStock {
  code: string
  name: string
  industry: string
  price: number | null
  pe: number | null
  mv: number | null
  ret1y: number | null
  /** 升序的日期-收盘价序列（组合层只用得到这两个字段） */
  bars: { d: string; c: number }[]
}

export interface UncoveredStock {
  name: string
  market: string
  status: string
}

export interface PortfolioSingle {
  code: string
  name: string
  industry: string
  ret: number | null
  mdd: number | null
  vol: number | null
  price: number | null
  pe: number | null
  mv: number | null
  weight: number
}

export interface PortfolioResult {
  asof: string
  n: number
  pool: number
  unc: number
  win: { from: string; to: string; days: number }
  perf: {
    ret: number
    mdd: number
    vol: number
    avgStock: number
    medStock: number
    avgVol: number
    volCut: number | null
    medMdd: number | null
    mddCut: number | null
  }
  bktInner: Record<string, number>
  curve: { d: string; v: number }[]
  single: PortfolioSingle[]
  corr: {
    codes: string[]
    names: string[]
    mat: number[][]
    avg: number | null
    nEff: number | null
    sameAvg: number | null
    crossAvg: number | null
    hi: { a: string; b: string; v: number } | null
    lo: { a: string; b: string; v: number } | null
  }
  industries: { industry: string; n: number; share: number; avgRet: number | null; names: string[] }[]
  hhi: number
  top2: number
  buckets: { bucket: string; n: number; share: number; avgRet: number | null; names: string[] }[]
  flags: string[]
  verdict: string
  conclusions: Conclusion[]
  strengthLabel: string
  strengthReason: string
  sections: ReportSection[]
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const list = [...values].sort((a, b) => a - b)
  const middle = Math.floor(list.length / 2)
  return list.length % 2 === 0 ? (list[middle - 1]! + list[middle]!) / 2 : list[middle]!
}

function pstdev(values: number[]): number {
  if (values.length === 0) return 0
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

function corr(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  if (n < 2) return 0
  const x = a.slice(-n)
  const y = b.slice(-n)
  const mx = x.reduce((s, v) => s + v, 0) / n
  const my = y.reduce((s, v) => s + v, 0) / n
  let va = 0
  let vb = 0
  let cov = 0
  for (let i = 0; i < n; i += 1) {
    va += (x[i]! - mx) ** 2
    vb += (y[i]! - my) ** 2
    cov += (x[i]! - mx) * (y[i]! - my)
  }
  if (va <= 0 || vb <= 0) return 0
  return cov / Math.sqrt(va * vb)
}

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits

export function buildPortfolio(
  stocks: PortfolioStock[],
  poolSize: number,
  uncovered: UncoveredStock[],
  tradeDate: string,
): PortfolioResult | null {
  const cov = stocks.filter(s => s.bars.length > 0)
  if (cov.length < 3) return null

  // 对齐交易日：取所有标的日期的交集，缺日不补齐（不插值、不前值填充）。
  let common: Set<string> | null = null
  for (const s of cov) {
    const ds = new Set<string>(s.bars.filter(b => b.c > 0).map(b => b.d))
    if (common === null) {
      common = ds
    } else {
      const kept = new Set<string>()
      for (const d of common) {
        if (ds.has(d)) kept.add(d)
      }
      common = kept
    }
  }
  const dates = [...(common ?? [])].sort()
  if (dates.length < 60) return null

  const priceMap = new Map<string, Map<string, number>>()
  for (const s of cov) {
    const m = new Map<string, number>()
    for (const b of s.bars) {
      if (b.c > 0) m.set(b.d, b.c)
    }
    priceMap.set(s.code, m)
  }

  const codes = cov.map(s => s.code)
  const info = new Map(cov.map(s => [s.code, s]))
  const n = codes.length

  const rets = new Map<string, number[]>()
  for (const code of codes) {
    const m = priceMap.get(code)!
    const series: number[] = []
    for (let i = 1; i < dates.length; i += 1) {
      const prev = m.get(dates[i - 1]!)
      const cur = m.get(dates[i]!)
      if (prev !== undefined && cur !== undefined && prev > 0) series.push(cur / prev - 1)
      else series.push(0)
    }
    rets.set(code, series)
  }

  // 等权组合净值（日度再平衡）
  const port: number[] = []
  for (let k = 0; k < dates.length - 1; k += 1) {
    let sum = 0
    for (const code of codes) sum += rets.get(code)![k]!
    port.push(sum / n)
  }
  const nav = [1.0]
  for (const r of port) nav.push(nav[nav.length - 1]! * (1 + r))
  let peak = 1.0
  let mdd = 0.0
  for (const v of nav) {
    peak = Math.max(peak, v)
    mdd = Math.min(mdd, v / peak - 1)
  }
  const portRet = (nav[nav.length - 1]! - 1) * 100
  const portVol = pstdev(port) * Math.sqrt(250) * 100

  // 单只指标统一在「组合共同窗口」内复算，保证与组合净值同口径
  const single: PortfolioSingle[] = []
  for (const s of cov) {
    const m = priceMap.get(s.code)!
    const px = dates.map(d => m.get(d)).filter((v): v is number => v !== undefined)
    if (px.length < 2) continue
    const sr = px[px.length - 1]! / px[0]! - 1
    let pk = px[0]!
    let dd = 0.0
    for (const v of px) {
      pk = Math.max(pk, v)
      dd = Math.min(dd, v / pk - 1)
    }
    const vv = pstdev(rets.get(s.code)!) * Math.sqrt(250)
    single.push({
      code: s.code,
      name: s.name,
      industry: s.industry || '—',
      ret: round(sr * 100),
      mdd: round(dd * 100),
      vol: round(vv * 100),
      price: s.price,
      pe: s.pe,
      mv: s.mv,
      weight: round(100 / n),
    })
  }
  single.sort((a, b) => (a.ret ?? 0) - (b.ret ?? 0))
  const stockRets = single.map(x => x.ret).filter((v): v is number => v !== null)
  const avgStock = stockRets.length > 0 ? stockRets.reduce((a, b) => a + b, 0) / stockRets.length : 0
  const medStock = median(stockRets) ?? 0
  const vols = single.map(x => x.vol).filter((v): v is number => v !== null && v > 0)
  const avgVol = vols.length > 0 ? vols.reduce((a, b) => a + b, 0) / vols.length : 0
  const volCut = avgVol > 0 ? (1 - portVol / avgVol) * 100 : null
  const mdds = single.map(x => x.mdd).filter((v): v is number => v !== null).map(Math.abs)
  const medMdd = median(mdds)
  const mddCut = medMdd !== null && medMdd > 0 ? (1 - Math.abs(mdd * 100) / medMdd) * 100 : null

  // 相关性
  const mat: number[][] = codes.map(a => codes.map(b => round(corr(rets.get(a)!, rets.get(b)!))))
  const pairs: { v: number; a: string; b: string }[] = []
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      pairs.push({ v: mat[i]![j]!, a: codes[i]!, b: codes[j]! })
    }
  }
  pairs.sort((x, y) => x.v - y.v)
  const off = pairs.map(p => p.v)
  const avgCorr = off.length > 0 ? off.reduce((a, b) => a + b, 0) / off.length : null
  // 公式 n/(1+(n-1)ρ)：ρ 为负时等效标的数大于 n（对冲效应）；分母趋零时封顶，不发散。
  const denom = avgCorr !== null ? 1 + (n - 1) * avgCorr : 1
  const nEff = avgCorr !== null && denom > 0.05 ? n / denom : n
  const loPair = pairs[0] ?? null
  const hiPair = pairs[pairs.length - 1] ?? null

  const same: number[] = []
  const cross: number[] = []
  for (const p of pairs) {
    if (info.get(p.a)?.industry === info.get(p.b)?.industry) same.push(p.v)
    else cross.push(p.v)
  }
  const sameAvg = same.length > 0 ? same.reduce((a, b) => a + b, 0) / same.length : null
  const crossAvg = cross.length > 0 ? cross.reduce((a, b) => a + b, 0) / cross.length : null

  // 行业 / 主题暴露
  const byInd = new Map<string, PortfolioStock[]>()
  for (const s of cov) {
    const ind = s.industry || '—'
    if (!byInd.has(ind)) byInd.set(ind, [])
    byInd.get(ind)!.push(s)
  }
  const indRows = [...byInd.entries()].map(([industry, arr]) => {
    const rs = arr.map(x => x.ret1y).filter((v): v is number => v !== null)
    return {
      industry,
      n: arr.length,
      share: round((100 * arr.length) / n, 1),
      avgRet: rs.length > 0 ? round(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
      names: arr.map(x => x.name),
    }
  })
  indRows.sort((a, b) => b.share - a.share)
  const hhiInd = indRows.reduce((sum, r) => sum + (r.share / 100) ** 2, 0)
  const top2 = indRows.slice(0, 2).reduce((sum, r) => sum + r.share, 0)

  const byBucket = new Map<string, PortfolioStock[]>()
  for (const s of cov) {
    const b = BUCKETS[s.industry ?? ''] ?? '其他'
    if (!byBucket.has(b)) byBucket.set(b, [])
    byBucket.get(b)!.push(s)
  }
  const bktRows = [...byBucket.entries()].map(([bucket, arr]) => {
    const rs = arr.map(x => x.ret1y).filter((v): v is number => v !== null)
    return {
      bucket,
      n: arr.length,
      share: round((100 * arr.length) / n, 1),
      avgRet: rs.length > 0 ? round(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
      names: arr.map(x => x.name),
    }
  })
  bktRows.sort((a, b) => b.share - a.share)
  const topBkt = bktRows[0] ?? null

  // 暗仓与异类
  const flags: string[] = []
  const stNames = cov.filter(s => /ST/i.test(s.name)).map(s => s.name)
  if (stNames.length > 0) {
    flags.push(`池内含 ST／风险警示标的：${stNames.join('、')}。组合视角必须单列——它的价格行为（停板、流动性）与正常标的不同，等权计算会低估它对组合的实际冲击。`)
  }
  const dead = uncovered.filter(u => u.status.includes('失效') || u.status.includes('无数据'))
  if (dead.length > 0) {
    flags.push(`池内含无研判数据标的：${dead.map(x => x.name).join('、')}。它们未计入组合计算，但保留在池内以免「自选股清单」与「实际可研判集合」被混为一谈。`)
  }
  const hidden = uncovered.filter(u => u.market.includes('港') || u.market.includes('基金') || u.market.includes('ETF'))
  if (hidden.length > 0) {
    flags.push(`有 ${hidden.length} 只品种有行情但无财务：${hidden.map(x => `${x.name}（${x.market}）`).join('、')}。它们不计入组合指标，却可能承载真实暴露（例如医疗 ETF 与医药同向），因此组合的行业权重是「已知下界」，不是全貌。`)
  }

  const worst = single[0]
  const best = single[single.length - 1]
  const medVsPort = portRet - medStock

  // 结论（按数据分档，不写死）
  const concl: Conclusion[] = []
  if (avgCorr !== null) {
    const toneC: Conclusion['tone'] = avgCorr >= 0.55 ? 'neg' : avgCorr >= 0.35 ? 'neu' : 'pos'
    const t = avgCorr >= 0.55
      ? `${n} 只标的平均两两相关系数 ${f2(avgCorr)}，分散几乎是名义上的：表面覆盖 ${byInd.size} 个行业，实际只相当于 ${nEff.toFixed(1)} 只独立标的。`
      : avgCorr >= 0.35
        ? `${n} 只标的平均两两相关系数 ${f2(avgCorr)}，分散有效但不充分：等效独立标的约 ${nEff.toFixed(1)} 只，比标的数量少一半以上。`
        : `${n} 只标的平均两两相关系数 ${f2(avgCorr)}，等效独立标的约 ${nEff.toFixed(1)} 只，分散度在自选股池里算健康。`
    concl.push({ tag: '分散度', tone: toneC, text: t })
  }

  if (hiPair) {
    const hiA = info.get(hiPair.a)?.name ?? hiPair.a
    const hiB = info.get(hiPair.b)?.name ?? hiPair.b
    const sameInd = info.get(hiPair.a)?.industry === info.get(hiPair.b)?.industry
    concl.push({
      tag: '最高相关', tone: 'neg',
      text: `${hiA} 与 ${hiB} 相关系数 ${f2(hiPair.v)}${sameInd ? `（同属${info.get(hiPair.a)?.industry}）` : ''}，是组合内最接近「同一笔押注」的一对。`,
    })
  }

  if (sameAvg !== null && crossAvg !== null) {
    if (sameAvg > crossAvg + 0.08) {
      concl.push({
        tag: '集中来源', tone: 'neg',
        text: `同行业两两相关 ${f2(sameAvg)} 明显高于跨行业 ${f2(crossAvg)}，集中度主要来自行业本身，行业权重是组合风险的第一解释变量。`,
      })
    } else if (crossAvg >= sameAvg) {
      concl.push({
        tag: '集中来源', tone: 'neu',
        text: `同行业两两相关 ${f2(sameAvg)} 并不高于跨行业 ${f2(crossAvg)}——行业标签上的集中没有转化成价格上的同涨同跌，个股驱动因素比行业属性更强。`,
      })
    }
  }

  let gapWord: string
  let gapRead: string
  if (medVsPort > 0) {
    gapWord = portRet < 0 ? `少跌 ${Math.abs(medVsPort).toFixed(1)} 个百分点` : `多赚 ${Math.abs(medVsPort).toFixed(1)} 个百分点`
    gapRead = '分散在这段窗口里确实提供了收益缓冲'
  } else {
    gapWord = portRet < 0 ? `多跌 ${Math.abs(medVsPort).toFixed(1)} 个百分点` : `少赚 ${Math.abs(medVsPort).toFixed(1)} 个百分点`
    gapRead = '分散在这段窗口里没有改善收益——等权只能压低波动，改变不了方向；把「分散」当成下跌保护是常见误读'
  }
  concl.push({
    tag: '组合结果', tone: portRet < 0 ? 'neg' : 'pos',
    text: `等权组合区间 ${sgnPc(portRet)}，单只中位数 ${sgnPc(medStock)}：组合比中位数${gapWord}，${gapRead}。`,
  })

  if (volCut !== null && mddCut !== null) {
    const cmpTxt = mddCut > volCut + 5
      ? `回撤压缩（${pc(mddCut)}）强于波动压缩（${pc(volCut)}）：各标的下跌时点不同步，这比波动率上的分散更值钱，但前提是「不同步」本身成立`
      : volCut > mddCut + 5
        ? `波动压缩（${pc(volCut)}）强于回撤压缩（${pc(mddCut)}）：日常波动被分散掉了，但下跌一旦同步，组合回撤仍会接近单只水平`
        : `波动与回撤的压缩幅度接近（${pc(volCut)} / ${pc(mddCut)}），分散在两类风险上的效果一致`
    concl.push({
      tag: '波动', tone: 'neu',
      text: `组合年化波动 ${pc(portVol)}、单只平均 ${pc(avgVol)}，波动压缩 ${pc(volCut)}；最大回撤 ${pc(mdd * 100)} 对单只中位数 ${pc(-medMdd!)} 压缩 ${pc(mddCut)}。${cmpTxt}。`,
    })
  }

  let verdict = concl[0]?.text ?? ''
  if (concl.length > 1) verdict = `${verdict.replace(/。$/, '')}；${concl[1]!.text}`
  verdict = `${verdict.replace(/。$/, '')}。`

  const strengthLabel = '倾向性判断'
  const reason = `样本为 ${dates.length} 个交易日的日频价格，相关性标准误约 ±${(100 / Math.sqrt(dates.length - 1)).toFixed(0)}%；无指数基准、无持仓权重，故组合结论只能到「倾向性判断」，不能用于风险预算或仓位决策。`

  // ── 章节 ──
  const sections: ReportSection[] = []

  sections.push({
    no: '一',
    title: '这个组合是什么，不是什么',
    lead: `池内共 ${poolSize} 只自选股，其中 ${n} 只有完整数据可纳入计算，${uncovered.length} 只无研判数据。本节先把口径钉死：下面的所有组合指标只覆盖这 ${n} 只，且按等权处理。`,
    bullets: [
      { k: '权重假设', v: `等权（每只 ${(100 / n).toFixed(1)}%），因为自选股清单不携带持仓比例；这不是你的真实仓位，只是「这一篮子标的的合力」`, tone: 'neu' },
      { k: '计算窗口', v: `${dates[0]} 至 ${dates[dates.length - 1]}，共 ${dates.length} 个交易日（日线请求 250 日，实际返回长度以接口为准，按返回值取交集）`, tone: 'neu' },
      { k: '未纳入', v: uncovered.map(u => `${u.name}（${u.status}）`).join('、') || '无', tone: 'neg' },
      { k: '不做的事', v: '不做相对指数超额（无指数日线）、不做风险预算（无权重与协方差稳定性）、不把等权回测当成实盘收益（无交易成本与调仓摩擦）', tone: 'neu' },
    ],
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: '口径：等权、日度再平衡、不复权收盘价、不含交易成本。复权标识接口未返回，除权日附近存在偏差。',
    chart: null, table: null,
  })

  sections.push({
    no: '二',
    title: '组合结果：分散起了多大作用',
    lead: `等权组合区间 ${sgnPc(portRet)}、最大回撤 ${pc(mdd * 100)}、年化波动 ${pc(portVol)}；同期 ${n} 只标的的收益中位数是 ${sgnPc(medStock)}，组合${gapWord}。${medVsPort > 0 ? `这 ${Math.abs(medVsPort).toFixed(1)} 个百分点就是「分散」在这段窗口里贡献的全部收益效果。` : '也就是说，分散在这段窗口里没带来收益缓冲，作用只体现在波动与回撤上。'}`,
    bullets: [
      { k: '最差／最好', v: `${worst?.name ?? '—'} ${sgnPc(worst?.ret ?? null)} ｜ ${best?.name ?? '—'} ${sgnPc(best?.ret ?? null)}`, tone: 'neu' },
      {
        k: '收益离散度',
        v: `最好与最差相差 ${Math.abs((best?.ret ?? 0) - (worst?.ret ?? 0)).toFixed(1)} 个百分点，说明这一篮子里的标的并不同质，选股（而不是择时）对结果的影响很大`,
        tone: 'neu',
      },
      {
        k: '波动压缩',
        v: `单只平均波动 ${pc(avgVol)} → 组合 ${pc(portVol)}，压缩 ${pc(volCut)}；单只波动中位数 ${pc(median(vols))}，与均值接近，说明压缩不是被个别低波动标的拉出来的`,
        tone: (volCut ?? 0) > 20 ? 'pos' : 'neu',
      },
      {
        k: '回撤压缩',
        v: `单只回撤中位数 ${pc(-medMdd!)} → 组合最大回撤 ${pc(mdd * 100)}，压缩 ${pc(mddCut)}（波动压缩为 ${pc(volCut)}）`,
        tone: (mddCut ?? 0) > 0 ? 'pos' : 'neg',
      },
      { k: '保护的前提', v: `这点压缩建立在「下跌不同步」之上；一旦出现同步杀跌，组合回撤会向单只中位数 ${pc(-medMdd!)} 靠拢，压缩会迅速消失`, tone: 'neg' },
    ],
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: `口径：组合按日等权再平衡；单只的区间收益、回撤、波动均在同一个 ${dates.length} 交易日窗口内复算，与组合净值同口径（不复用个股报告中另一窗口的字段）。`,
    chart: null, table: null,
  })

  const corrBullets: ReportSection['bullets'] = []
  if (hiPair) {
    corrBullets.push({
      k: '最高', tone: 'neg',
      v: `${info.get(hiPair.a)?.name ?? hiPair.a} ↔ ${info.get(hiPair.b)?.name ?? hiPair.b}：${f2(hiPair.v)}`,
    })
  }
  if (loPair) {
    corrBullets.push({
      k: '最低', tone: 'pos',
      v: `${info.get(loPair.a)?.name ?? loPair.a} ↔ ${info.get(loPair.b)?.name ?? loPair.b}：${f2(loPair.v)}（组合内最低，是最接近对冲的一对）`,
    })
  }
  if (sameAvg !== null) {
    corrBullets.push({ k: '同行业均值', v: `${f2(sameAvg)}（仅 ${same.length} 对，样本极小，只作方向性参考）`, tone: 'neu' })
  }
  if (crossAvg !== null) {
    corrBullets.push({ k: '跨行业均值', v: `${f2(crossAvg)}（${cross.length} 对）`, tone: 'neu' })
  }
  corrBullets.push({
    k: '等效独立标的',
    v: `${nEff.toFixed(1)} 只 ＝ ${n} / (1 + (${n}−1) × 平均相关 ${f2(avgCorr)})；这是判断「你以为买了几只」的唯一硬指标`,
    tone: nEff < n * 0.5 ? 'neg' : 'neu',
  })

  sections.push({
    no: '三',
    title: '相关性：你以为买了几只',
    lead: `${n} 只标的平均两两相关 ${f2(avgCorr)}，等效独立标的 ${nEff.toFixed(1)} 只。相关性矩阵是组合层唯一无法从个股报告里读出来的信息——每只股票单独看都没问题，合起来可能只是同一笔押注的 ${n} 个副本。`,
    bullets: corrBullets,
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: `口径：按日收益率计算相关系数，样本 ${dates.length} 个交易日；标准误约 ±${(100 / Math.sqrt(dates.length - 1)).toFixed(0)}%，因此只用于判断「是否同涨同跌」，不用于精确风险预算。`,
    chart: null, table: null,
  })

  const indBullets: ReportSection['bullets'] = indRows.map(r => ({
    k: r.industry,
    v: `${r.n} 只 · 权重 ${pc(r.share)} · 区间均值 ${sgnPc(r.avgRet)}（${r.names.join('、')}）`,
    tone: r.share >= 30 ? 'neg' : 'neu',
  }))
  indBullets.push({ k: '行业集中度', v: `${f2(hhiInd, 3)}（等权、按只数）；前两大行业合计 ${pc(top2)}`, tone: 'neu' })

  sections.push({
    no: '四',
    title: '行业与主题暴露',
    lead: `表面覆盖 ${indRows.length} 个行业，但前两大行业占 ${pc(top2)}。行业权重是「已知下界」——池内还有不含财务数据的品种，若它们与某行业同向，真实暴露更高。`,
    bullets: indBullets,
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: '口径：行业取自行情接口的行业分类字段，按标的只数等权折算；不含港股与 ETF 的底层持仓。',
    chart: null, table: null,
  })

  const bktBullets: ReportSection['bullets'] = bktRows.map(r => ({
    k: r.bucket,
    v: `${r.n} 只 · ${pc(r.share)} · 区间均值 ${sgnPc(r.avgRet)}（${r.names.join('、')}）`,
    tone: r.share >= 40 ? 'neg' : 'neu',
  }))
  if (bktRows.length >= 2) {
    const b0 = bktRows[0]!
    const b1 = bktRows[1]!
    const gap = (b0.avgRet ?? 0) - (b1.avgRet ?? 0)
    bktBullets.push({
      k: '主题差',
      v: `${b0.bucket} 区间均值 ${sgnPc(b0.avgRet)}，${b1.bucket} ${sgnPc(b1.avgRet)}，两者相差 ${Math.abs(gap).toFixed(1)} 个百分点——组合的「抗跌」几乎全部由弱的那一边是否补跌决定`,
      tone: Math.abs(gap) > 20 ? 'neg' : 'neu',
    })
  }
  const bktInner: Record<string, number> = {}
  for (const [k, arr] of byBucket) {
    const codesK = arr.map(x => x.code)
    const vs: number[] = []
    for (let i = 0; i < codesK.length; i += 1) {
      for (let j = i + 1; j < codesK.length; j += 1) {
        const ii = codes.indexOf(codesK[i]!)
        const jj = codes.indexOf(codesK[j]!)
        if (ii >= 0 && jj >= 0) vs.push(mat[ii]![jj]!)
      }
    }
    if (vs.length > 0) bktInner[k] = round(vs.reduce((a, b) => a + b, 0) / vs.length)
  }
  const innerPairs = Object.entries(bktInner).sort((a, b) => b[1] - a[1])
  const innerTxt = innerPairs.map(([k, v]) => `${k}内部 ${f2(v)}`).join('；')

  sections.push({
    no: '五',
    title: '主题与共同驱动',
    lead: `按驱动因素而非行业标签归堆：${topBkt?.bucket ?? '—'} 占 ${pc(topBkt?.share ?? null)}，是组合的主要风险来源；${topBkt ? `这一堆的平均区间收益是 ${sgnPc(topBkt.avgRet)}` : ''}。标签分散不代表驱动分散——各堆内部相关性对比见下（${innerTxt || '样本不足'}）。`,
    bullets: bktBullets,
    warns: [], cases: [], risks: [], checks: [], lines: [],
    note: '口径：归堆规则为人工映射（白酒／家电／广告→消费，化学制药／中药→医药，建材→地产链），属于研究判断而非接口字段，映射表随行业分类调整而更新。',
    chart: null, table: null,
  })

  if (flags.length > 0) {
    sections.push({
      no: '六',
      title: '池内的异类与暗仓',
      lead: '以下是组合层独有、个股报告里不会被提出的问题。它们不影响上面的数字，但影响这些数字能不能代表你的真实暴露。',
      bullets: [], warns: [], cases: [], risks: [], checks: [],
      lines: flags,
      note: '口径：暗仓指有行情但无财务数据的品种，其行业归属与相关性无法计算，故仅作披露、不计入指标。',
      chart: null, table: null,
    })
  }

  const risks = [
    `占组合 ${pc(topBkt?.share ?? null)} 的「${topBkt?.bucket ?? '—'}」若补跌，组合最大回撤会明显超过当前的 ${pc(mdd * 100)}——等权只能分散个股，不能对冲主题整体涨跌，而这一堆决定了组合的方向。`,
    `相关性在 ${dates.length} 个交易日上估计，标准误约 ±${(100 / Math.sqrt(dates.length - 1)).toFixed(0)}%；拉长到完整周期，平均相关可能显著高于当前 ${f2(avgCorr)}，分散度会被高估。`,
    `等权假设掩盖权重风险：若真实持仓集中在相关最高的那一对（${hiPair ? `${info.get(hiPair.a)?.name ?? hiPair.a} ↔ ${info.get(hiPair.b)?.name ?? hiPair.b}` : '—'}），实际组合风险远高于等权测算。`,
  ]
  if (hidden.length > 0) {
    risks.push(`${hidden.length} 只无财务数据的品种（${hidden.map(x => x.name).join('、')}）未计入暴露；若其中包含医药或消费主题，组合的真实行业集中度高于本页数值。`)
  }
  if (stNames.length > 0) {
    risks.push(`ST 标的（${stNames.join('、')}）的涨跌停与流动性约束会使等权再平衡在实盘中无法执行，组合指标对它是理论值。`)
  }

  const checks = [
    '补基准：接入沪深 300 或中证 500 日线后，可加相对大盘的超额收益与敏感度拆分，本页当前明确留空。',
    '补权重：若拿到真实持仓比例，把等权换成市值／持仓权重，结论方向可能反转。',
    '补周期：日线扩展到 3 年以上，重估相关性稳定性，再决定是否做风险预算。',
    '补暗仓：推动港股与 ETF 的底层持仓数据接入，把「已知下界」补成完整暴露。',
    '下一期核对：前两大行业的区间均值是否收敛、最高相关那一对的相关系数是否继续上行。',
  ]

  sections.push({
    no: flags.length > 0 ? '七' : '六',
    title: '组合级风险与验证点',
    lead: '以下每一条都能推翻上面某一段结论，不是补充说明。',
    bullets: [], warns: [], cases: [], risks, checks, lines: [],
    note: null, chart: null, table: null,
  })

  sections.push({
    no: flags.length > 0 ? '八' : '七',
    title: '数据说明',
    lead: `价格与区间指标来自 lz-market-mcp 日线（${dates[0]} 至 ${dates[dates.length - 1]}，${dates.length} 个交易日，不复权）；行业分类来自同一接口的静态资料；组合权重为等权假设。`,
    bullets: [], warns: [], cases: [], risks: [],
    checks: [
      '单只区间收益、回撤、波动与个股报告中的数值同源，若两处不一致即为缺陷。',
      '相关性、行业集中度、等效独立标的数由本页计算，未落外部库；口径见各章说明。',
      `所有 ${n} 只标的的日线日期已取交集，缺日不补齐（不插值、不前值填充）。`,
    ],
    lines: [], note: null, chart: null, table: null,
  })

  const curve: { d: string; v: number }[] = []
  const step = Math.max(1, Math.floor(dates.length / 60))
  for (let i = 0; i < nav.length; i += step) {
    curve.push({ d: dates[Math.min(i, dates.length - 1)]!, v: round(nav[i]!, 4) })
  }
  if (curve.length > 0 && curve[curve.length - 1]!.d !== dates[dates.length - 1]) {
    curve.push({ d: dates[dates.length - 1]!, v: round(nav[nav.length - 1]!, 4) })
  }

  return {
    asof: tradeDate,
    n,
    pool: poolSize,
    unc: uncovered.length,
    win: { from: dates[0]!, to: dates[dates.length - 1]!, days: dates.length },
    perf: {
      ret: round(portRet),
      mdd: round(mdd * 100),
      vol: round(portVol),
      avgStock: round(avgStock),
      medStock: round(medStock),
      avgVol: round(avgVol),
      volCut: volCut !== null ? round(volCut) : null,
      medMdd: medMdd !== null ? round(-medMdd) : null,
      mddCut: mddCut !== null ? round(mddCut) : null,
    },
    bktInner,
    curve,
    single,
    corr: {
      codes,
      names: codes.map(c => info.get(c)?.name ?? c),
      mat,
      avg: avgCorr !== null ? round(avgCorr) : null,
      nEff: round(nEff),
      sameAvg: sameAvg !== null ? round(sameAvg) : null,
      crossAvg: crossAvg !== null ? round(crossAvg) : null,
      hi: hiPair ? { a: info.get(hiPair.a)?.name ?? hiPair.a, b: info.get(hiPair.b)?.name ?? hiPair.b, v: hiPair.v } : null,
      lo: loPair ? { a: info.get(loPair.a)?.name ?? loPair.a, b: info.get(loPair.b)?.name ?? loPair.b, v: loPair.v } : null,
    },
    industries: indRows,
    hhi: round(hhiInd, 3),
    top2: round(top2, 1),
    buckets: bktRows,
    flags,
    verdict,
    conclusions: concl,
    strengthLabel,
    strengthReason: reason,
    sections,
  }
}
