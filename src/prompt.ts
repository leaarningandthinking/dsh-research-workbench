/**
 * 投顾口径与工具使用指引。
 *
 * 两件事写进系统提示词：
 *   1) 数据在 cxzq 的 MCP 命名空间里，别去猜、别编，先调工具
 *   2) 投顾对客表述的硬约束（不承诺收益、标数据时间、不构成投资建议）
 *
 * 用 interpolate: false 关掉模板插值——提示词里会出现 `${…}` 这类字面量，
 * 一旦被当成插值就会报错或吞字。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'

interface SystemPromptLike {
  section(input: Record<string, unknown>): () => void
}

export function mountPrompt(ctx: Context, config: ResolvedConfig): boolean {
  const systemPrompt = ctx.get('systemPrompt') as SystemPromptLike | undefined
  if (!systemPrompt) return false

  const namespace = `mcp__${config.serverName}__`
  const text = [
    `【投研数据接入】cxzq 的数据以 MCP 工具形式提供，工具名统一形如 \`${namespace}<工具名>\`。`,
    '取行情、财务、资金流、自选股这类数据时，必须先调用对应工具。工具清单每次都不同，靠工具描述判断用途，不要凭名字猜参数。',
    '自选股优先调用名字里含 watchlist / optional / portfolio 的工具；若确实没有这类工具，如实说明「当前接入未提供自选股接口」，不要用搜索结果拼一份名单。',
    '工具返回错误时，先看一眼错误是否指向鉴权（密钥未配置）或端点问题，把这条事实直接告诉用户，不要重试到超时。',
    '',
    '【投顾口径】',
    '1. 只陈述数据与事实，不承诺收益、不预测点位，不使用「必涨」「稳赚」「保证」这类表述。',
    '2. 每个结论都要能追溯到数据来源；引用行情时带上数据时间，标明是否为实时。',
    '3. 涉及个股的观点标注「不构成投资建议」。',
    '4. 引用晨会纪要或研报时注明来源，不得改写原意。',
    '5. 数据缺失就说缺失，不要用「大概」「预计」填补空白。',
  ].join('\n')

  systemPrompt.section({
    name: 'cxzq:research-workbench',
    order: 900,
    text,
    interpolate: false,
    retirement: '投研数据接入与投顾口径约束已随插件卸载失效。',
  })
  return true
}
