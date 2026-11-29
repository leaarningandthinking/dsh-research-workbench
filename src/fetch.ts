/**
 * 替模型取数：让 `research_audit(code)` 一次调用就能出结论。
 *
 * 为什么不自己发 HTTP：那要先把 API key 读进插件进程，而本插件的承诺是
 * 「密钥只在 DSH 的凭证缝里展开，插件不读不缓存」。所以走的是宿主的能力：
 * `ctx.tools.execute()` 是一批原始工具调用的公开入口（MCP 工具由 mcp-client
 * 持有密钥），插件只是发起一批调用、读回规范值。
 *
 * 这一层刻意做成可失败：宿主版本差异、MCP 未连接、工具名被改，任一情况都
 * 返回失败原因而不是抛错，让 `research_audit` 退化成「请先取数再传进来」。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig, ServerSpec } from './config.ts'

/** 体检只需两个接口：指标（净利/营收/收现）与现金流量表（小计与明细）。 */
export const INDICATORS_TOOL = 'get_finance_indicators'
export const CASHFLOW_TOOL = 'get_finance_cashflow'

export type FinanceFetch =
  | { ok: true; indicators: unknown[]; cashflow: unknown[]; servers: string[] }
  | { ok: false; reason: string }

interface ToolCallBlockLike {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
}

interface ToolBatchResultLike {
  results: {
    callId: string
    result: { isError: boolean; value?: unknown; content?: unknown }
  }[]
}

function financeServer(config: ResolvedConfig): ServerSpec | undefined {
  return config.servers.find(server => server.url.replace(/\/+$/, '').endsWith('/finance'))
}

/** 从一批返回值里认出「行数组」：数组、包一层 data/rows、或者 content 里的 JSON 文本。 */
export function extractRows(value: unknown, depth = 0): unknown[] {
  if (depth > 3 || value === null || value === undefined) return []
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text.startsWith('[') && !text.startsWith('{')) return []
    try {
      return extractRows(JSON.parse(text), depth + 1)
    } catch {
      return []
    }
  }
  if (typeof value !== 'object') return []

  const record = value as Record<string, unknown>
  for (const key of ['data', 'rows', 'list', 'result', 'records', 'items']) {
    const nested = record[key]
    if (Array.isArray(nested)) return nested
    if (typeof nested === 'object' && nested !== null) {
      const inner = extractRows(nested, depth + 1)
      if (inner.length > 0) return inner
    }
  }
  // MCP 结果可能以 content blocks 形式返回，正文里才是 JSON。
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      const text = (block as { text?: unknown }).text
      const rows = extractRows(text, depth + 1)
      if (rows.length > 0) return rows
    }
  }
  return []
}

/**
 * 通过宿主执行两个财务工具。
 *
 * @param signal 外层工具调用的取消信号，整批调用随之取消。
 */
export async function fetchFinance(
  ctx: Context,
  config: ResolvedConfig,
  code: string,
  signal: AbortSignal,
): Promise<FinanceFetch> {
  const server = financeServer(config)
  if (!server) {
    return { ok: false, reason: '配置里没有 finance 网关，无法自动取数。' }
  }

  const tools = ctx.tools as unknown as {
    execute?(input: { calls: readonly ToolCallBlockLike[]; signal: AbortSignal }): Promise<ToolBatchResultLike>
  }
  if (typeof tools.execute !== 'function') {
    return { ok: false, reason: '当前宿主没有 tools.execute 批量入口，无法自动取数。' }
  }

  const call = (index: number, tool: string): ToolCallBlockLike => ({
    type: 'tool-call',
    id: `research-audit-${Date.now()}-${index}`,
    name: `mcp__${server.name}__${tool}`,
    arguments: JSON.stringify({ code, reType: '1' }),
  })

  try {
    const batch = await tools.execute({
      calls: [call(0, INDICATORS_TOOL), call(1, CASHFLOW_TOOL)],
      signal,
    })
    const [first, second] = batch.results
    if (!first || !second) {
      return { ok: false, reason: '批量取数没有返回两条结果。' }
    }
    if (first.result.isError || second.result.isError) {
      return {
        ok: false,
        reason: `${server.name} 网关调用失败（指标 ${first.result.isError ? '失败' : '成功'}、`
          + `现金流 ${second.result.isError ? '失败' : '成功'}），可能是 MCP 未连接或密钥未绑定。`,
      }
    }
    const indicators = extractRows(first.result.value)
    const cashflow = extractRows(second.result.value)
    if (indicators.length === 0 && cashflow.length === 0) {
      return { ok: false, reason: `${server.name} 网关通了但没有解析出财务数据行。` }
    }
    return { ok: true, indicators, cashflow, servers: [server.name] }
  } catch (error) {
    return { ok: false, reason: `批量取数失败：${error instanceof Error ? error.message : String(error)}` }
  }
}
