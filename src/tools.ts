/**
 * research_status —— 装完之后第一个该调的工具。
 *
 * 存在的理由很具体：这套东西最容易失败的地方不是逻辑，而是「端点填了没、
 * 密钥绑了没、MCP 连上没有」这三件事，而它们失败时通常只留一条日志。
 * 把这三件事做成模型可调用的工具，用户问一句「投研工作台好了没」就能自查。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'
import { describeStatus, readStatus, type MountResult } from './mcp.ts'

export interface StatusValue {
  ready: boolean
  endpoint: string
  serverName: string
  keyRef: string
  keyConfigured: boolean
  keySource: string
  mcpState: string
  mcpDetail: string
  toolCount: number
  tools: string[]
  watchlistLikeTools: string[]
  todo: string[]
}

interface CredentialsLike {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
}

interface SystemPromptLike {
  section(input: Record<string, unknown>): () => void
}

interface ToolDefinitionLike {
  name: string
}

interface ToolsLike {
  register(definition: unknown): () => void
  definitions(): readonly ToolDefinitionLike[]
}

/** 从工具名里认出「像自选股」的那些，省得用户自己翻工具列表。 */
const WATCHLIST_PATTERN = /watch|optional|自选|portfolio|holding/i

export function registerStatusTool(
  ctx: Context,
  config: ResolvedConfig,
  mount: MountResult,
  promptMounted: boolean,
): void {
  const tools = ctx.tools as unknown as ToolsLike

  tools.register(
    defineTool({
      name: 'research_status',
      description:
        '检查投研工作台插件的接入状态：cxzq MCP 端点是否配置、API key 是否已绑定、MCP 是否连通、可用工具清单。用户问「插件装好了吗」「为什么拿不到数据」时先调这个。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ready: { type: 'boolean', description: '端点在、密钥在、MCP 连上，三者同时成立才为 true' },
            endpoint: { type: 'string', description: '当前配置的 MCP 端点，空串表示未配置' },
            serverName: { type: 'string', description: 'MCP server 名与工具命名空间' },
            keyRef: { type: 'string', description: '密钥引用名（不是密钥本身）' },
            keyConfigured: { type: 'boolean', description: '凭证缝里能否解析到该密钥' },
            keySource: { type: 'string', description: '密钥来源层，例如 env / file / user-env' },
            mcpState: { type: 'string', description: 'MCP 运行时状态' },
            mcpDetail: { type: 'string', description: '状态的人话说明' },
            toolCount: { type: 'number', description: 'cxzq 命名空间下已注册的工具数' },
            tools: { type: 'array', items: { type: 'string' }, description: 'cxzq 工具名清单' },
            watchlistLikeTools: {
              type: 'array',
              items: { type: 'string' },
              description: '名字里像「自选股 / 持仓」的工具，通常就是取自选股该调的',
            },
            todo: {
              type: 'array',
              items: { type: 'string' },
              description: '待办项；空数组表示一切就绪',
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: renderStatus(value) }],
      },
      async execute(): Promise<StatusValue> {
        const prefix = `mcp__${config.serverName}__`
        const registered = safeTools(tools)
          .filter(tool => tool.name.startsWith(prefix))
          .map(tool => tool.name)

        const key = await probeKey(ctx, config.apiKeyRef)
        const status = readStatus(ctx, config.serverName)
        const detail = status ? describeStatus(status) : mount.message
        const connected = status?.state === 'ready' || status?.state === 'connected'

        const todo: string[] = []
        if (config.endpoint === '') todo.push('配置 cxzq MCP 端点：在 profile 的 cordis.patch.yml 里给 research-workbench 设 endpoint。')
        if (!key.configured) todo.push(`绑定 API key：设置环境变量 ${config.apiKeyRef}，或写入 DSH 凭证库后重启。`)
        if (mount.state === 'no-manager') todo.push('当前 profile 未加载 mcp-manager，需启用 @deepseek-ai/dsh-web-app 组合包。')
        if (mount.state === 'registered' && !connected && key.configured) todo.push(`MCP 未连上：${detail}`)
        if (connected && registered.length === 0) todo.push('MCP 已连上但未发现工具：确认 cxzq 端点暴露的是 MCP 协议，而不是普通 REST。')

        return {
          ready: config.endpoint !== '' && key.configured && connected,
          endpoint: config.endpoint,
          serverName: config.serverName,
          keyRef: config.apiKeyRef,
          keyConfigured: key.configured,
          keySource: key.source,
          mcpState: status?.state ?? mount.state,
          mcpDetail: detail,
          toolCount: registered.length,
          tools: registered.sort(),
          watchlistLikeTools: registered.filter(name => WATCHLIST_PATTERN.test(name)).sort(),
          todo,
        }
      },
    }),
  )

  void promptMounted
}

async function probeKey(
  ctx: Context,
  ref: string,
): Promise<{ configured: boolean; source: string }> {
  const credentials = ctx.get('credentials') as CredentialsLike | undefined
  if (!credentials) return { configured: false, source: 'credentials 服务未挂载' }
  try {
    const resolved = await credentials.resolve(ref)
    return resolved
      ? { configured: true, source: resolved.source }
      : { configured: false, source: '未绑定' }
  } catch (error) {
    // 引用名不合语法时凭证缝会抛错，此时按「未绑定」处理并说明原因。
    return { configured: false, source: messageOf(error) }
  }
}

function safeTools(tools: ToolsLike): readonly ToolDefinitionLike[] {
  try {
    return tools.definitions()
  } catch {
    return []
  }
}

/** 渲染只依赖规范值的「读」面：schema 推断出的字段都可能是 undefined，一律给默认值。 */
function renderStatus(value: Partial<StatusValue>): string {
  const tools = value.tools ?? []
  const watchlist = value.watchlistLikeTools ?? []
  const todo = value.todo ?? []
  const lines = [
    `投研工作台：${value.ready === true ? '✅ 就绪' : '⚠️ 未就绪'}`,
    `端点　${value.endpoint ? value.endpoint : '（未配置）'}`,
    `密钥　${value.keyRef ?? '-'} ${value.keyConfigured === true ? `已绑定（来源 ${value.keySource ?? '未知'}）` : '未绑定'}`,
    `MCP　 ${value.mcpDetail ?? '未知'}`,
    `工具　${tools.length} 个${tools.length > 0 ? `：${tools.join('、')}` : ''}`,
  ]
  if (watchlist.length > 0) {
    lines.push(`自选股相关工具：${watchlist.join('、')}`)
  }
  if (todo.length > 0) {
    lines.push('', '需要处理：')
    todo.forEach((item, index) => lines.push(`${index + 1}. ${item}`))
  }
  return lines.join('\n')
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type { SystemPromptLike }
