/**
 * dsh-research-workbench —— 投研工作台的 DSH 插件入口。
 *
 * 装完做四件事，全部围绕「绑一个 cxzq API key 就能用」：
 *   1) 把 cxzq 的四个 MCP 网关挂进当前 profile（密钥走凭证模板，不落代码）
 *   2) 注入取数口径 + 投顾表述约束，让模型知道工具在哪、参数怎么传、哪些坑不能踩
 *   3) 给 research_status / research_audit 两个入口，让「装好了没」「数据能不能用」
 *      变成两句可验证的话，而不是靠日志猜
 *   4) 侧栏开一个「智投工作台」：绑 key、一键取数、五个 tab 看研判
 *      （取数在宿主侧跑，走 tools.execute 借 MCP 客户端的密钥，插件本身不碰凭证）
 *
 * 快照落在 $DSH_HOME/research-workbench/snapshot.json，重装插件不丢；
 * 没有快照时面板只是一张引导卡，不影响插件本体。
 */
import type { Context } from '@deepseek-ai/cordis'
import { type Config, resolveConfig } from './config.ts'
import { type MountState, attach } from './mcp.ts'
import { mountPrompt } from './prompt.ts'
import { mountGate } from './gate.ts'
import { registerStatusTool } from './tools.ts'
import { registerAuditTool } from './audit-tool.ts'
import { mountPanel } from './panel.ts'
import { mountKeyRoute } from './settings.ts'
import { createHealer } from './heal.ts'
import { createScheduler, mountScheduleRoute } from './scheduler.ts'
import { inspectAndRepairTransport } from './transport.ts'

export const name = 'research-workbench'

/**
 * tools 是必需依赖：没有工具注册表，插件本体没有意义。
 *
 * mcpManager / credentials / systemPrompt 刻意不写进 inject —— 它们在精简
 * 组合里可能缺席；而 mcpManager 的激活本身是异步的（它 inject 了 credentials），
 * 写成硬依赖并不能解决时序，只会让缺这一行的 profile 连插件都起不来。
 * 正确做法是 `attach()` 里的 `ctx.inject()` 订阅：服务出现就挂，缺席就降级。
 */
export const inject = ['tools']

export type { Config }

const TAG = '[research-workbench]'

export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config)

  console.info(`${TAG} 已加载；网关根地址 ${resolved.baseUrl}`)

  // transport 写法守卫：配置里写成 streamableHttp 等驼峰/异名时，DSH 的
  // mcp-manager 会在组合加载时把整行拒绝（表现为「缺少 mcp-manager」）。
  // 启动时扫一遍组合文件，能修的直接改成 streamable-http（备份 .bak）。
  const transport = inspectAndRepairTransport()
  for (const fix of transport.fixes) {
    console.warn(`${TAG} 已修正 transport 写法：${fix.file} 第 ${fix.line} 行「${fix.from}」→「${fix.to}」（备份 .bak，重启 DSH 后生效）`)
  }
  for (const issue of transport.issues) {
    console.warn(`${TAG} transport 写法有问题：${issue.file} 第 ${issue.line} 行「${issue.found}」——${issue.hint}`)
  }

  mountGate(ctx, resolved)
  const state = attach(ctx, resolved, reportMount)
  // 自愈看门狗：mcp-client 的重连预算（10 次 / 约 2.5 分钟）用尽后会永久放弃，
  // 只有 restart 能救。这里补上「放弃之后还会再试一次」。
  const healer = createHealer(ctx, resolved)
  ctx.effect(() => () => healer.stop(), 'research-workbench: healer')
  // 定时自动取数：客户端开着时按槽位自动跑一轮全量生成（默认工作日 09:30/12:00/16:00）。
  const scheduler = createScheduler(ctx, resolved)
  ctx.effect(() => () => scheduler.stop(), 'research-workbench: scheduler')
  if (!resolved.disablePromptSection) mountPrompt(ctx, resolved)
  registerStatusTool(ctx, resolved, state, scheduler)
  registerAuditTool(ctx, resolved)
  mountPanel(ctx, resolved, state, healer, scheduler)
  mountKeyRoute(ctx, resolved)
  mountScheduleRoute(ctx, scheduler)

  console.info(
    `${TAG} 密钥引用 ${resolved.apiKeyRef}（头名 ${resolved.authHeader}`
    + `${resolved.authScheme === '' ? '' : `，前缀 "${resolved.authScheme}"`}）`,
  )
  console.info(`${TAG} 工具：research_status（接入自检）、research_audit（财务数据体检）`)
  const sched = scheduler.state()
  console.info(
    `${TAG} 定时取数：${sched.enabled ? `${sched.times.join('、')}${sched.weekdaysOnly ? '（仅工作日）' : ''}` : '已关闭'}`
    + '，面板右上「定时更新」可改',
  )
  console.info(`${TAG} 对着模型说「查一下投研工作台状态」即可自查`)
}

/** 挂载状态每次变化都报一行——包括 mcp-manager 晚到之后的那一次。 */
function reportMount(state: MountState): void {
  if (!state.managerAvailable) {
    console.info(`${TAG} mcp-manager 尚未就绪，四个网关等它出现后自动挂载（research_status 会如实报告）`)
    return
  }
  const registered = state.outcomes.filter(item => item.registered)
  const failed = state.outcomes.filter(item => !item.registered)
  console.info(
    `${TAG} 已挂载 ${registered.length}/${state.outcomes.length} 个网关：`
    + registered.map(item => item.server.name).join('、'),
  )
  for (const item of failed) console.warn(`${TAG} ${item.message}`)
}
