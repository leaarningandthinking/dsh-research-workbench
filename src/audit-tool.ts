/**
 * research_audit —— 把「这批财务数据能不能用」变成一次工具调用。
 *
 * 使用方式有两种，优先第一种：
 *   1. `research_audit(code)`：插件自己通过宿主取数（ctx.tools.execute 调 MCP 工具），
 *      密钥不经过插件进程。
 *   2. `research_audit(code, indicators, cashflow)`：宿主不允许嵌套调用时，
 *      模型先取数再把两个数组传进来。
 *
 * 输出里 `verdict` 只看「数据品质」三项（勾稽 / 报告期 / 单季字段）；
 * 回款质量是业务信号，单独标注但不拉低 verdict——否则「数据没问题但公司回款弱」
 * 会被读成「数据有问题」，这是两种完全不同的处理方式。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { audit, type AuditCheck, type AuditEvidence, type CheckStatus } from './audit.ts'
import type { ResolvedConfig } from './config.ts'
import { CASHFLOW_TOOL, INDICATORS_TOOL, fetchFinance } from './fetch.ts'
import { CASH_AVG_MIN, CASH_LAST_MIN, TIE_PASS_PCT, TIE_WARN_PCT } from './thresholds.ts'

export interface AuditToolValue {
  code: string
  completed: boolean
  verdict: CheckStatus | 'unknown'
  periods: number
  latest: string | null
  checks: AuditCheck[]
  evidence: AuditEvidence
  summary: string
  hint: string
  source: string
}

const NULLABLE_NUMBER = { oneOf: [{ type: 'number' }, { type: 'null' }] as const }

const EMPTY_EVIDENCE: AuditEvidence = {
  period: null,
  subOut: null,
  partsSum: null,
  gap: null,
  gapNpPct: null,
  cashAvg: null,
  cashLast: null,
}

export function registerAuditTool(ctx: Context, config: ResolvedConfig): void {
  ctx.tools.register(
    defineTool({
      name: 'research_audit',
      description:
        '对一只 A 股做财务数据体检：现金流勾稽、回款质量（收现比）、报告期完整性、单季字段口径，'
        + '返回 pass/warn/fail 与逐项说明。出研判前先调它；判 fail 的项必须按说明换口径，不能照用原数据。'
        + '只需传 code，插件会自动通过 MCP 取财务数据。',
      parameters: {
        code: {
          type: 'string',
          required: true,
          description: '股票代码，纯数字（如 600519），不要带 .SH/.SZ 后缀',
        },
        indicators: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
          description: `可选。get_finance_indicators 的返回数组；不传则由插件自动取数（推荐）`,
        },
        cashflow: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
          description: `可选。${CASHFLOW_TOOL} 的返回数组；不传则由插件自动取数（推荐）`,
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: { type: 'string' },
            completed: { type: 'boolean', description: '是否真的算出了结论（false 表示缺数据，看 hint）' },
            verdict: {
              type: 'string',
              enum: ['pass', 'warn', 'fail', 'unknown'],
              description: '数据品质总判定；unknown 表示数据不足未判定',
            },
            periods: { type: 'number', description: '参与判定的报告期数（窗口 8 期）' },
            latest: { type: 'string', description: '最新报告期 YYYY-MM-DD（无数据时为空串）' },
            checks: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  kind: { type: 'string', enum: ['quality', 'signal'], description: 'quality 影响数据可用性，signal 是业务信号' },
                  status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
                  note: { type: 'string', description: '判定理由，可直接引用进研报' },
                },
              },
            },
            evidence: {
              type: 'object',
              additionalProperties: false,
              properties: {
                period: { oneOf: [{ type: 'string' }, { type: 'null' }] as const },
                subOut: NULLABLE_NUMBER,
                partsSum: NULLABLE_NUMBER,
                gap: NULLABLE_NUMBER,
                gapNpPct: NULLABLE_NUMBER,
                cashAvg: NULLABLE_NUMBER,
                cashLast: NULLABLE_NUMBER,
              },
            },
            summary: { type: 'string', description: '一句话结论' },
            hint: { type: 'string', description: '下一步该怎么做；数据不足时给出取数指令' },
            source: { type: 'string', description: '数据来源：mcp（自动取数）/ input（模型传入）' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: renderAudit(value) }],
      },
      async execute(args, exec) {
        const code = String(args.code ?? '').trim()
        let indicators: unknown[] = Array.isArray(args.indicators) ? args.indicators : []
        let cashflow: unknown[] = Array.isArray(args.cashflow) ? args.cashflow : []
        let source = 'input'
        const problems: string[] = []

        if (indicators.length === 0) {
          const fetched = await fetchFinance(ctx, config, code, exec.signal)
          if (fetched.ok) {
            indicators = fetched.indicators
            if (cashflow.length === 0) cashflow = fetched.cashflow
            source = 'mcp'
          } else {
            problems.push(fetched.reason)
          }
        }

        if (indicators.length === 0) {
          return {
            code,
            completed: false,
            verdict: 'unknown',
            periods: 0,
            latest: '',
            checks: [],
            evidence: EMPTY_EVIDENCE,
            summary: `${code} 没有拿到财务数据，未做体检。`,
            hint: `自动取数不可用（${problems.join('；') || '未取到指标'}）。请先调用 mcp__${config.servers.find(item => item.url.endsWith('/finance'))?.name ?? 'lz-finance'}__${INDICATORS_TOOL}`
              + `（参数 code="${code}"、reType="1"）与 ${CASHFLOW_TOOL}，再把两个返回数组分别作为 indicators / cashflow 传回本工具。`,
            source: 'none',
          } satisfies AuditToolValue
        }

        const result = audit(indicators, cashflow)
        const hint = buildHint(result.verdict, result.checks)
        return {
          code,
          completed: true,
          verdict: result.verdict,
          periods: result.periods,
          latest: result.latest ?? '',
          checks: result.checks,
          evidence: result.evidence,
          summary: result.summary,
          hint,
          source,
        }
      },
    }),
  )
}

function buildHint(verdict: CheckStatus, checks: AuditCheck[]): string {
  const failed = checks.filter(check => check.status === 'fail')
  const warned = checks.filter(check => check.kind === 'quality' && check.status === 'warn')
  if (failed.some(check => check.id === '勾稽-现金流')) {
    return '本期经营现金流不可用：含金量（经营现金流 ÷ 净利）与现金流相关结论一律改用「销售收现 ÷ 营业收入」，并在正文写明原因。'
  }
  if (failed.length > 0) {
    return `未通过项：${failed.map(check => check.id).join('、')}。相关口径要按说明替换，并在数据附注里留一行。`
  }
  if (warned.length > 0) {
    return `可用，但 ${warned.map(check => check.id).join('、')} 有不确度：引用时标注幅度，不要给精确到小数点后两位的结论。`
  }
  return '数据可直接用于研判；正文只需在数据附注里按惯例标注来源与报告期。'
}

/** 渲染给模型看的正文；schema 推断出的字段一律给默认值。 */
type AuditView = {
  code?: string
  completed?: boolean
  verdict?: string
  periods?: number
  latest?: string
  checks?: ReadonlyArray<Partial<AuditCheck>>
  evidence?: Partial<AuditEvidence>
  summary?: string
  hint?: string
  source?: string
}

const MARK: Record<string, string> = { pass: '✓', warn: '!', fail: '✗' }

function renderAudit(value: AuditView): string {
  const checks = value.checks ?? []
  const evidence = value.evidence ?? {}
  if (value.completed !== true) {
    return [`${value.code ?? ''} 未完成体检`, value.summary ?? '', value.hint ?? ''].filter(Boolean).join('\n')
  }
  const lines = [
    `${value.code ?? ''} 数据体检：${value.verdict ?? 'unknown'}　（${value.periods ?? 0} 期，最新 ${value.latest || '—'}；来源 ${value.source ?? '—'}）`,
  ]
  for (const check of checks) {
    const mark = MARK[check.status ?? 'warn'] ?? '?'
    const kind = check.kind === 'signal' ? '〔信号〕' : ''
    lines.push(`　${mark} ${check.id ?? ''}${kind}　${check.note ?? ''}`)
  }
  const facts: string[] = []
  if (evidence.gap !== null && evidence.gap !== undefined) {
    facts.push(`差额 ${evidence.gap} 亿（占净利 ${evidence.gapNpPct ?? '—'}%）`)
  }
  if (evidence.cashAvg !== null && evidence.cashAvg !== undefined) {
    facts.push(`收现比 4 期均值 ${evidence.cashAvg}、最新 ${evidence.cashLast ?? '—'}`)
  }
  if (facts.length > 0) lines.push(`数值　${facts.join('；')}`)
  lines.push('阈值　勾稽 ' + TIE_PASS_PCT + '%/' + TIE_WARN_PCT + '%，收现比 ' + CASH_AVG_MIN + '(均值)/' + CASH_LAST_MIN + '(最新)')
  if (value.hint) lines.push('下一步　' + value.hint)
  return lines.join('\n')
}
