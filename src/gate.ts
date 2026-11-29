/**
 * 对客动作与账户改动的人工门禁。
 *
 * 为什么放在门禁而不是提示词里：提示词可以被模型说服，返回的决策不行。
 * 这里用的是 DSH 原生的 `tools/pre-execute` 瀑布 —— 返回 `{ kind: 'ask' }`
 * 由审批通道交给用户确认，不自己发明审批 API，也就绕不过去。
 *
 * 拦两类：
 *   1) 对客可见的动作：发布、推送、群发（含 MCP 侧同名工具）
 *   2) 改动用户账户的写操作：加/删自选股。实测 lz-optional-stock 网关确实暴露了
 *      add_optional_stock / delete_optional_stock，这类调用不该由模型单方面发起。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'

/** 对客可见：推送、群发、发布。 */
const CLIENT_FACING = /(publish|broadcast|send_?message|push_?message|群发|推送)/i

/** 改动账户或状态的写操作：加自选、删自选、更新、删除。 */
const MUTATING = /(add_|delete_|remove_|update_|create_)/i

export function mountGate(ctx: Context, config: ResolvedConfig, guardMcpWrites = true): boolean {
  if (config.disableGuard) return false

  const prefixes = config.guardedTools
  const mcpPrefixes = config.servers.map(server => `mcp__${server.name}__`)

  ctx.on(
    'tools/pre-execute',
    async (exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
      const isMcp = mcpPrefixes.some(prefix => exec.name.startsWith(prefix))
      const byPrefix = prefixes.some(prefix => exec.name.startsWith(prefix))
      const kind = byPrefix || (guardMcpWrites && isMcp && CLIENT_FACING.test(exec.name))
        ? 'client'
        : guardMcpWrites && isMcp && MUTATING.test(exec.name)
          ? 'mutation'
          : null
      if (!kind) return next()

      const zh =
        kind === 'client'
          ? `工具 ${exec.name} 的输出会对客可见，需确认后再执行。`
          : `工具 ${exec.name} 会改动自选股或账户状态，需确认后再执行。`
      const en =
        kind === 'client'
          ? `Tool ${exec.name} produces client-facing output. Confirm before it runs.`
          : `Tool ${exec.name} mutates the user's watchlist or account state. Confirm before it runs.`

      return {
        kind: 'ask',
        reason: `${zh}参数：${JSON.stringify(exec.arguments)}`,
        displayReason: { en, 'zh-CN': zh },
      }
    },
  )
  return true
}
