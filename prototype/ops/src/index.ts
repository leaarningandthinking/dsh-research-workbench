/**
 * research-ops —— 运营侧约束：对客动作的人工审批门禁。
 *
 * 合规为什么不写进提示词：提示词可以被模型说服，门禁返回的决策不行。
 * 凡是「对客可见」的动作（发布页面、推送消息）一律拦下来问人。
 *
 * 实现方式用的是 DSH 原生做法：从 tools/pre-execute 返回 `{ kind: 'ask' }`，
 * 由权限/审批通道交给用户确认，而不是自己发明一套审批 API。
 *
 * M0 状态：门禁已就位，但 M0 还没有发布类工具，所以它是空转的——
 * M2 交付 research_publish 后自动生效。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from 'dsh-research-core'

export const name = 'research-ops'
export const inject = ['research']

export interface Config {
  /** 对客动作是否必须人工确认，默认 true */
  requireApproval?: boolean
  /** 门禁覆盖的工具名前缀 */
  guardedPrefixes?: string[]
}

const DEFAULT_GUARDED = ['research_publish', 'research_push']

export function apply(ctx: Context, config: Config = {}): void {
  const requireApproval = config.requireApproval !== false
  const guarded = config.guardedPrefixes ?? DEFAULT_GUARDED

  ctx.on(
    'tools/pre-execute',
    async (exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
      const isGuarded = guarded.some(prefix => exec.name.startsWith(prefix))
      if (!isGuarded || !requireApproval) return next()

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
}
