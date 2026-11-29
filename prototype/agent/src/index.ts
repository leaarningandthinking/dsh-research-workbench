/**
 * research-agent —— 模型可见的能力面。
 *
 * M0 只交付一个工具（research_quote），但把三条约定先立住：
 *   · 规范值（output.schema）只放结构化数据，面向人话的文本放 output.render
 *   · 数据缺失/降级不是异常，写进规范值让模型如实转述
 *   · 合规口径用 systemPrompt.section 注入，可随插件卸载自动撤回
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from 'dsh-research-core'

export const name = 'research-agent'
export const inject = ['tools', 'research']

export interface QuoteValue {
  found: boolean
  stale: boolean
  source: string
  quote: {
    code: string
    price: number
    pct: number
    pe?: number
    pb?: number
    mktCap?: number
    ts: string
  } | null
}

const COMPLIANCE = [
  '【投研口径】回答投顾相关问题时遵守以下约束：',
  '1. 只陈述数据与事实，不承诺收益、不预测点位、不使用「必涨」「稳赚」这类表述。',
  '2. 每个结论必须能追溯到数据来源；数据为降级快照（stale）时，必须显式说明数据截止时间。',
  '3. 涉及个股的观点标注「不构成投资建议」。',
  '4. 引用晨会纪要时注明来源券商，不得改写原意。',
].join('\n')

export function apply(ctx: Context): void {
  /* ---------- 合规口径 ---------- */
  const systemPrompt = ctx.get('systemPrompt') as
    | { section(input: Record<string, unknown>): () => void }
    | undefined

  systemPrompt?.section({
    name: 'caixin:research-compliance',
    order: 900,
    text: COMPLIANCE,
    interpolate: false,
    retirement: '投研口径约束已随插件卸载失效。',
  })

  /* ---------- research_quote ---------- */
  ctx.tools.register(
    defineTool({
      name: 'research_quote',
      description:
        '查询 A 股/港股标的的最新行情与估值快照。数据可能来自实时源，也可能来自降级快照（stale=true），调用方必须把 stale 与数据时间如实转述给用户。',
      parameters: {
        code: {
          type: 'string',
          required: true,
          description: '带市场后缀的代码，例如 300750.SZ、600519.SH、02400.HK',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            found: { type: 'boolean', description: '是否取到该标的' },
            stale: { type: 'boolean', description: 'true 表示数据来自降级快照' },
            source: { type: 'string', description: '实际命中的数据源名' },
            quote: {
              oneOf: [
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    code: { type: 'string' },
                    price: { type: 'number' },
                    pct: { type: 'number', description: '涨跌幅 %' },
                    pe: { type: 'number' },
                    pb: { type: 'number' },
                    mktCap: { type: 'number', description: '总市值，亿元' },
                    ts: { type: 'string', description: '数据时间，ISO' },
                  },
                },
                { type: 'null' },
              ],
            },
          },
        },
        render: (args, value) => {
          const quote = value.quote
          if (!quote) {
            return [
              {
                type: 'text',
                text: `未取到 ${args.code} 的行情：所有数据源均未返回该标的。请确认代码与市场后缀（沪 .SH / 深 .SZ / 港 .HK）。`,
              },
            ]
          }
          const sign = (quote.pct ?? 0) > 0 ? '+' : ''
          const pct = quote.pct ?? 0
          const valuation = [
            quote.pe === undefined ? null : `PE ${quote.pe}`,
            quote.pb === undefined ? null : `PB ${quote.pb}`,
            quote.mktCap === undefined ? null : `总市值 ${quote.mktCap} 亿`,
          ]
            .filter(Boolean)
            .join(' / ')
          const tail = value.stale
            ? `\n注意：该数据来自降级快照（${value.source}），截止 ${quote.ts}，非实时行情，引用时须说明。`
            : `\n数据源：${value.source}，时间 ${quote.ts}。`
          return [
            {
              type: 'text',
              text: `${quote.code}　${quote.price ?? '-'}（${sign}${pct}%）${valuation ? `\n${valuation}` : ''}${tail}`,
            },
          ]
        },
      },
      async execute(args): Promise<QuoteValue> {
        const code = args.code.trim().toUpperCase()
        try {
          const result = await ctx.research.refreshQuotes([code])
          const row = result.rows[0]
          if (!row) {
            return { found: false, stale: result.stale, source: result.source, quote: null }
          }
          return {
            found: true,
            stale: result.stale,
            source: result.source,
            quote: {
              code: row.code,
              price: row.price,
              pct: row.pct,
              pe: row.pe,
              pb: row.pb,
              mktCap: row.mktCap,
              ts: row.ts,
            },
          }
        } catch (error) {
          const hint = error instanceof Error ? error.message : String(error)
          throw new Error(`取数失败：${hint}。请检查数据源是否可用，并如实告知用户当前无数据。`)
        }
      },
    }),
  )
}
