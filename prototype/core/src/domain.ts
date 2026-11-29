/**
 * 领域声明 —— 8 张表的唯一真源。
 *
 * 【版本敏感点】全仓库只有本文件直接 import storage-domain。
 * 若 @deepseek-ai/dsh-storage-domain 的导出名或 defineDomain 签名变化，只需改这里。
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

/** 自选股 */
export const watchlistSchema = z.object({
  code: z.string().describe('带市场后缀，如 300750.SZ / 02400.HK'),
  name: z.string(),
  market: z.enum(['SH', 'SZ', 'BJ', 'HK']),
  tags: z.array(z.string()).default([]),
  note: z.string().optional(),
  enabled: z.boolean().default(true),
  addedAt: z.string().describe('ISO 时间'),
})

/** 行情快照 */
export const quotesSchema = z.object({
  code: z.string(),
  ts: z.string().describe('数据时间，ISO'),
  price: z.number(),
  pct: z.number().describe('涨跌幅 %，正数为涨'),
  pe: z.number().optional(),
  pb: z.number().optional(),
  mktCap: z.number().optional().describe('总市值，亿元'),
  turnover: z.number().optional().describe('换手率 %'),
  source: z.string().describe('live 源名或 fallback 源名'),
  stale: z.boolean().default(false).describe('true 表示非实时，来自降级快照'),
})

/** 财务指标 */
export const financialsSchema = z.object({
  code: z.string(),
  period: z.string().describe('如 2026Q3'),
  roe: z.number().optional(),
  revenueYoy: z.number().optional(),
  netProfitYoy: z.number().optional(),
  grossMargin: z.number().optional(),
  debtRatio: z.number().optional(),
  source: z.string(),
})

/** 资金流 */
export const moneyflowSchema = z.object({
  code: z.string(),
  ts: z.string(),
  mainNet: z.number().optional().describe('主力净流入，万元'),
  northbound: z.number().optional().describe('北向净买入，万元'),
  source: z.string(),
})

/** 晨会摘要（对应旧系统的「10_晨会摘要」表） */
export const morningSchema = z.object({
  id: z.string(),
  date: z.string().describe('YYYY-MM-DD'),
  broker: z.string().describe('来源券商'),
  title: z.string(),
  summary: z.string(),
  url: z.string().optional(),
  tags: z.array(z.string()).default([]),
})

/** 研判结论 */
export const verdictsSchema = z.object({
  id: z.string(),
  code: z.string(),
  date: z.string(),
  stance: z.enum(['bullish', 'neutral', 'bearish']),
  strength: z.number().min(0).max(100).describe('结论强度 0-100'),
  valuation: z.string().optional(),
  financial: z.string().optional(),
  flow: z.string().optional(),
  peer: z.string().optional(),
  highlights: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  evidence: z.array(z.string()).default([]).describe('引用到的 morning / quotes 记录 id'),
  stale: z.boolean().default(false),
})

/** 阈值（对应旧 thresholds.py） */
export const thresholdsSchema = z.object({
  key: z.string(),
  value: z.number(),
  note: z.string().optional(),
  updatedAt: z.string(),
})

/** 运行台账：让「空跑」第一次就可见 */
export const runsSchema = z.object({
  id: z.string(),
  kind: z.enum(['preopen', 'morning', 'weekly', 'manual']),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  status: z.enum(['running', 'ok', 'degraded', 'failed']),
  stats: z.record(z.string(), z.number()).default({}),
  blockedBy: z.string().optional().describe('失败/降级原因，人可读'),
})

export type WatchlistRow = z.infer<typeof watchlistSchema>
export type QuoteRow = z.infer<typeof quotesSchema>
export type FinancialsRow = z.infer<typeof financialsSchema>
export type MoneyflowRow = z.infer<typeof moneyflowSchema>
export type MorningRow = z.infer<typeof morningSchema>
export type VerdictRow = z.infer<typeof verdictsSchema>
export type ThresholdRow = z.infer<typeof thresholdsSchema>
export type RunRow = z.infer<typeof runsSchema>

export const researchDomain = defineDomain({
  name: 'research',
  version: 1,
  tables: {
    watchlist: domainTable(watchlistSchema),
    quotes: domainTable(quotesSchema),
    financials: domainTable(financialsSchema),
    moneyflow: domainTable(moneyflowSchema),
    morning: domainTable(morningSchema),
    verdicts: domainTable(verdictsSchema),
    thresholds: domainTable(thresholdsSchema),
    runs: domainTable(runsSchema),
  },
})

export type ResearchDomain = typeof researchDomain
export type TableName = keyof ResearchDomain['tables']
