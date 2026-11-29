/**
 * dsh-research-workbench —— 投研工作台的 DSH 插件入口。
 *
 * 安装后只做三件事，全部围绕「绑一个 cxzq API key 就能用」：
 *   1) 用凭证模板把 cxzq 的 MCP server 挂进当前 profile（密钥不落代码）
 *   2) 注入投顾口径 + 工具使用指引，让模型知道数据在哪
 *   3) 给 research_status 入口，让「装好了没」变成一句可验证的话
 *
 * 不含存储、不含前端：这两块是失败面最大、对「能不能用」贡献最小的部分。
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

  const promptMounted = mountPrompt(ctx, resolved)
  mountGate(ctx, resolved)
  const mountResult = mount(ctx, resolved)
  registerStatusTool(ctx, resolved, mountResult, promptMounted)

  const lines = [
    `已加载；MCP 端点 ${resolved.endpoint === '' ? '未配置' : resolved.endpoint}`,
    mountResult.message,
    promptMounted ? '已注入投顾口径与工具指引' : '未挂载 systemPrompt，跳过口径注入',
    '对着模型说「查一下投研工作台状态」即可自查（工具 research_status）',
  ]
  for (const line of lines) console.info(`${TAG} ${line}`)
}
