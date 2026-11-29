/**
 * cxzq（lz-*）四个 MCP 网关的挂载。
 *
 * 关键在 headers 里的 `${credential:REF}` 模板：mcp-manager 建连时用凭证缝
 * 把它展开成真实密钥，并在诊断信息里涂掉。插件本身从不读取、不缓存、不打印密钥。
 *
 * 头名是 `apiKey`、值是裸 key —— 这是 cxzq 网关的实际约定（见原工作台 lz.py 的
 * `_auth()`：它认 apiKey / api_key / X-Api-Key / x-api-key / Authorization，
 * 默认回落到 apiKey）。写成 Authorization: Bearer 会直接 401。
 *
 * 模板能被展开这件事也不是推测：mcp-manager 组装 mcp-client 配置时硬编码了
 * `expandTemplates: true`，而 mcp-client 的模板正则要求整段恰好是
 * `${credential:[A-Za-z_][A-Za-z0-9_]*}`。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig, ServerSpec } from './config.ts'

export interface McpServerEntry {
  transport: 'streamable-http'
  url: string
  headers: Record<string, string>
}

export interface McpStatus {
  state: string
  reason?: string
  lastError?: string
}

export interface McpServerView {
  name: string
  configured: boolean
  status: McpStatus
}

/** ctx.mcpManager 的结构契约（只声明用到的两个方法）。 */
export interface McpManagerLike {
  register(name: string, entry: McpServerEntry): () => void
  list(): McpServerView[]
}

export interface MountOutcome {
  server: ServerSpec
  registered: boolean
  message: string
}

export interface MountResult {
  managerAvailable: boolean
  outcomes: MountOutcome[]
}

/** 拼出交给 mcp-manager 的条目。headers 里只有模板，没有密钥。 */
export function buildEntry(config: ResolvedConfig, server: ServerSpec): McpServerEntry {
  return {
    transport: 'streamable-http',
    url: server.url,
    headers: {
      [config.authHeader]: `${config.authScheme}\${credential:${config.apiKeyRef}}`,
    },
  }
}

/**
 * 把四个网关挂进当前 profile。
 *
 * 刻意不写 `inject: ['mcpManager']`：精简组合（只装 dsh-base、没有 dsh-web-app 覆盖层）
 * 里没有 mcp-manager 这一行，缺席时应降级并如实报告，而不是让整个插件不激活。
 *
 * 单个网关注册失败不连坐其他三个——四个网关是独立实例，一个 401 不该让行情也一起没。
 */
export function mount(ctx: Context, config: ResolvedConfig): MountResult {
  const manager = ctx.get('mcpManager') as McpManagerLike | undefined
  if (!manager) {
    return { managerAvailable: false, outcomes: [] }
  }

  const outcomes: MountOutcome[] = []
  for (const server of config.servers) {
    try {
      ctx.effect(() => manager.register(server.name, buildEntry(config, server)))
      outcomes.push({ server, registered: true, message: `已注册 ${server.name}（${server.label}）` })
    } catch (error) {
      outcomes.push({ server, registered: false, message: `注册 ${server.name} 失败：${messageOf(error)}` })
    }
  }
  return { managerAvailable: true, outcomes }
}

/** 读某个 server 的运行时状态；未注册时返回 undefined。 */
export function readStatus(ctx: Context, serverName: string): McpStatus | undefined {
  const manager = ctx.get('mcpManager') as McpManagerLike | undefined
  if (!manager) return undefined
  try {
    return manager.list().find(view => view.name === serverName)?.status
  } catch {
    return undefined
  }
}

/** 把 MCP 状态翻译成一句人话，供状态工具与启动日志共用。 */
export function describeStatus(status: McpStatus | undefined): string {
  if (!status) return '未注册'
  if (status.state === 'ready' || status.state === 'connected') return '已连接'
  if (status.state === 'connecting') return '连接中'
  if (status.state === 'disabled') return '已禁用'
  if (status.state === 'failed') {
    const detail = status.lastError ?? status.reason ?? '未知原因'
    if (/not configured|MissingTemplateValue/i.test(detail)) {
      return '鉴权失败：密钥未绑定'
    }
    if (/401|403|unauthor/i.test(detail)) {
      return `鉴权被拒：${detail}`
    }
    return `连接失败：${detail}`
  }
  return status.state
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
