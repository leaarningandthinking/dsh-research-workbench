/**
 * 对客动作的人工门禁。
 *
 * 为什么放在门禁而不是提示词里：提示词可以被模型说服，返回的决策不行。
 * 这里用的是 DSH 原生的 `tools/pre-execute` 瀑布 —— 返回 `{ kind: 'ask' }`
 * 由审批通道交给用户确认，不自己发明审批 API，也就绕不过去。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'

/** MCP 侧的对客动作：推送、群发、发布。默认也拦，但可用 guardMcpWrites:false 关掉。 */
const CLIENT_FACING = /(publish|broadcast|send_?message|push_?message|群发|推送)/i

export function mountGate(ctx: Context, config: ResolvedConfig, guardMcpWrites = true): boolean {
  if (config.disableGuard) return false

  const prefixes = config.guardedTools
  const mcpPrefix = `mcp__${config.serverName}__`

  ctx.on(
    'tools/pre-execute',
    async (exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
      const byPrefix = prefixes.some(prefix => exec.name.startsWith(prefix))
      const byMcpWrite = guardMcpWrites && exec.name.startsWith(mcpPrefix) && CLIENT_FACING.test(exec.name)
      if (!byPrefix && !byMcpWrite) return next()

      return {
        kind: 'ask',
        reason: `工具 ${exec.name} 的输出会对客可见，需要人工确认后才能执行。参数：${JSON.stringify(exec.arguments)}`,
        displayReason: {
          en: `Tool ${exec.name} produces client-facing output. Confirm before it runs.`,
          'zh-CN': `工具 ${exec.name} 的输出会对客可见，需确认后再执行。`,
        },
      }
    },
  )
  return true
}
