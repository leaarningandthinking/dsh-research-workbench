/**
 * dsh-research-workbench —— 投研工作台的 DSH 插件入口。
 *
 * 装完只做三件事，全部围绕「绑一个 cxzq API key 就能用」：
 *   1) 把 cxzq 的四个 MCP 网关挂进当前 profile（密钥走凭证模板，不落代码）
 *   2) 注入取数口径 + 投顾表述约束，让模型知道工具在哪、参数怎么传、哪些坑不能踩
 *   3) 给 research_status 入口，让「装好了没」变成一句可验证的话
 *
 * 不含存储、不含前端：这两块是失败面最大、对「能不能用」贡献最小的部分，
 * 见 README 的路线图。
 */
import type { Context } from '@deepseek-ai/cordis'
import { type Config, resolveConfig } from './config.ts'
import { mount } from './mcp.ts'
import { mountPrompt } from './prompt.ts'
import { mountGate } from './gate.ts'
import { registerStatusTool } from './tools.ts'

export const name = 'research-workbench'

/**
 * tools 是必需依赖：没有工具注册表，插件本体没有意义。
 * mcpManager / credentials / systemPrompt 刻意不写进 inject —— 它们在精简
 * 组合里可能缺席，缺席时应降级并如实报告，而不是让插件整块不激活。
 */
export const inject = ['tools']

export type { Config }

const TAG = '[research-workbench]'

export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config)

  const promptMounted = resolved.disablePromptSection ? false : mountPrompt(ctx, resolved)
  mountGate(ctx, resolved)
  const mountResult = mount(ctx, resolved)
  registerStatusTool(ctx, resolved, mountResult)

  const registered = mountResult.outcomes.filter(item => item.registered).length
  const lines = [
    `已加载；网关根地址 ${resolved.baseUrl}`,
    mountResult.managerAvailable
      ? `已注册 ${registered}/${resolved.servers.length} 个网关：${resolved.servers.map(server => server.name).join('、')}`
      : '当前 profile 未加载 mcp-manager，四个网关都没挂上（状态工具会说明怎么补）',
    promptMounted ? '已注入取数口径与投顾表述约束' : '未注入口径（systemPrompt 缺失或已关闭）',
    `密钥引用 ${resolved.apiKeyRef}（头名 ${resolved.authHeader}${resolved.authScheme === '' ? '' : `，前缀 "${resolved.authScheme}"`}）`,
    '对着模型说「查一下投研工作台状态」即可自查（工具 research_status）',
  ]
  for (const line of lines) console.info(`${TAG} ${line}`)
}
