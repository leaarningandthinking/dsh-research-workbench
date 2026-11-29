/**
 * cxzq MCP 挂载。
 *
 * 关键在 headers 里的 `${credential:REF}` 模板：DSH 的 mcp-manager 在
 * 建连时用凭证缝把 REF 展开成真实密钥，并在诊断信息里把值涂掉。
 * 插件本身从不读取、不缓存、不打印这个密钥。
 *
 * 这个行为不是从文档推测的：mcp-manager 组装 mcp-client 配置时硬编码了
 * `expandTemplates: true`（dsh-mcp-manager lib/index.js），mcp-client 的
 * 模板正则要求整段恰好是 `${credential:[A-Za-z_][A-Za-z0-9_]*}`。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'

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

export type MountState = 'registered' | 'no-endpoint' | 'no-manager' | 'failed'

export interface MountResult {
  state: MountState
  message: string
}

/** 拼出要交给 mcp-manager 的条目。headers 里只放模板，不放密钥。 */
export function buildEntry(config: ResolvedConfig): McpServerEntry {
  return {
    transport: 'streamable-http',
    url: config.endpoint,
    headers: {
      [config.authHeader]: `${config.authScheme}\${credential:${config.apiKeyRef}}`,
    },
  }
}

/**
 * 把 cxzq 挂进当前 profile。
 *
 * 刻意不用 `inject: ['mcpManager']`：某些精简组合（纯 CLI、无 web-app 覆盖层）
 * 没有 mcp-manager 这一行。那种情况下插件仍应启动，只是报告「没挂上」，
 * 而不是整条链路因为缺一个服务而告警。
 */
export function mount(ctx: Context, config: ResolvedConfig): MountResult {
  const manager = ctx.get('mcpManager') as McpManagerLike | undefined

  if (!manager) {
    return {
      state: 'no-manager',
      message: '当前 profile 未加载 mcp-manager，无法接入 cxzq。请在 profile 的 bundles 里启用 @deepseek-ai/dsh-web-app（它带 mcp-manager 这一行）。',
    }
  }
  if (config.endpoint === '') {
    return {
      state: 'no-endpoint',
      message: 'cxzq 的 MCP 端点未配置。请在 profile 的 cordis.patch.yml 里给本插件设 endpoint（如 https://<cxzq-host>/mcp）。',
    }
  }

  try {
    ctx.effect(() => manager.register(config.serverName, buildEntry(config)))
    return {
      state: 'registered',
      message: `已注册 MCP server「${config.serverName}」，密钥引用 ${config.apiKeyRef}。`,
    }
  } catch (error) {
    return { state: 'failed', message: `注册 cxzq MCP 失败：${messageOf(error)}` }
  }
}

/** 读当前 server 的运行时状态；未挂载或未注册时返回 undefined。 */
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
  if (!status) return '尚未挂载（server 未注册）'
  if (status.state === 'ready' || status.state === 'connected') return '已连接'
  if (status.state === 'connecting') return '连接中'
  if (status.state === 'disabled') return '已禁用'
  if (status.state === 'failed') {
    const detail = status.lastError ?? status.reason ?? '未知原因'
    if (/not configured|MissingTemplateValue/i.test(detail)) {
      return `鉴权失败：密钥未绑定。请设置环境变量或写入 DSH 凭证库（详见 research_status 输出）。`
    }
    return `连接失败：${detail}`
  }
  return status.state
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
