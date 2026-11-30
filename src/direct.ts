/**
 * 内置直连通道：不依赖宿主 mcp-manager，自己用 HTTPS 连四个网关。
 *
 * 为什么需要它（真机踩出来的）：插件原本靠 `ctx.mcpManager.register()` 把四个
 * 网关挂进宿主。可 mcp-manager 是 `@deepseek-ai/dsh-web-app` 组合包里的一行，
 * 只有在**那个版本的宿主带了这一行、且这一行激活成功**时才存在。换一台机器
 * （Windows）后，profile 的 bundles 里有 dsh-web-app、patch 是空数组、配置完全
 * 干净，`ctx.get('mcpManager')` 依然是 undefined——服务根本没起来，四个网关
 * 一个都挂不上，面板只能显示「缺少 mcp-manager」。
 *
 * 但网关本身是标准的 MCP streamable-http 端点（initialize / tools/list /
 * tools/call 全部走 HTTPS + JSON-RPC，会话靠 `mcp-session-id` 头）。实测
 * 直连完全可用，所以这里把它做成兜底：宿主有 mcp-manager 就用宿主（工具能
 * 直接暴露给 Agent），没有就用内置直连（工作台照常取数）。
 *
 * 密钥的取法与宿主同源：优先 credentials 服务，其次环境变量，最后读
 * ~/.dsh/.credentials.yaml 与 ~/.dsh/.env。密钥只在内存里，不进日志、不进返回值。
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig, ServerSpec } from './config.ts'

const TAG = '[research-workbench]'

/** 与宿主 mcp-client 用的协议版本一致；服务端不认时仍会回它支持的版本。 */
const PROTOCOL_VERSION = '2025-06-18'
const DEFAULT_TIMEOUT_MS = 20_000

export interface DirectTool {
  name: string
  description?: string
  inputSchema?: unknown
}

export interface DirectStatus {
  state: 'connecting' | 'ready' | 'failed' | 'blocked'
  lastError?: string
}

export interface GatewayOptions {
  /** 取密钥；返回 undefined 表示没绑。 */
  key(): Promise<string | undefined>
  /** 鉴权头名（cxzq 是 apiKey）。 */
  header: string
  /** 鉴权前缀，cxzq 是空串。 */
  scheme: string
  /** 测试注入点。 */
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string | null
  result?: Record<string, unknown>
  error?: { code?: number; message?: string; data?: unknown }
}

/**
 * 解一段响应体：可能是单个 JSON，也可能是 SSE（`data: {...}` 若干块）。
 * 服务端常在结果前先推 notification，所以这里返回**全部**消息，由调用方按 id 挑。
 */
export function decodePayload(raw: string, contentType: string | null): JsonRpcResponse[] {
  const text = raw.trim()
  if (text === '') return []
  const looksSse = (contentType ?? '').includes('text/event-stream')
    || text.startsWith('data:')
    || text.includes('\ndata:')
  if (looksSse) {
    const messages: JsonRpcResponse[] = []
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('')
      if (data === '' || data === '[DONE]') continue
      try {
        messages.push(JSON.parse(data) as JsonRpcResponse)
      } catch {
        // 非 JSON 的 data 块（心跳之类）直接忽略
      }
    }
    // 有些网关标了 SSE 却回普通 JSON：SSE 解不出东西就退回 JSON 解析。
    if (messages.length > 0) return messages
  }
  try {
    const parsed = JSON.parse(text) as JsonRpcResponse | JsonRpcResponse[]
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

/** 一台网关的直连客户端。首次调用时 initialize，之后复用会话。 */
export class DirectGateway {
  readonly spec: ServerSpec
  private readonly options: GatewayOptions
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private sessionId?: string
  private tools: DirectTool[] | undefined
  private status: DirectStatus = { state: 'connecting' }
  private booting: Promise<void> | undefined
  private nextId = 1

  constructor(spec: ServerSpec, options: GatewayOptions) {
    this.spec = spec
    this.options = options
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  getStatus(): DirectStatus {
    return this.status
  }

  getTools(): string[] {
    return (this.tools ?? []).map(tool => tool.name)
  }

  /** 丢掉会话与工具缓存，下一次调用重新 initialize。用于「立即重连」。 */
  reset(): void {
    this.sessionId = undefined
    this.tools = undefined
    this.status = { state: 'connecting' }
  }

  /** 连一次并列出工具；已就绪则直接返回。并发调用共享同一次 boot。 */
  async ensure(signal?: AbortSignal): Promise<void> {
    if (this.tools !== undefined) return
    if (this.booting) return this.booting
    this.booting = this.boot(signal)
      .catch((error: unknown) => {
        const message = messageOf(error)
        this.status = { state: /未绑定|没有 apiKey|no key/i.test(message) ? 'blocked' : 'failed', lastError: message }
        throw error
      })
      .finally(() => { this.booting = undefined })
    return this.booting
  }

  /** 调一个工具；返回结构化结果（有 structuredContent 优先用它）。 */
  async call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    await this.ensure(signal)
    const result = await this.rpc('tools/call', { name: tool, arguments: args }, signal)
    const payload = result.result ?? {}
    if (payload.isError === true) {
      const detail = briefOf(payload) ?? '网关返回错误'
      throw new Error(detail)
    }
    return normalizeContent(payload)
  }

  private async boot(signal?: AbortSignal): Promise<void> {
    await this.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'dsh-research-workbench', version: '0.9.3' },
    }, signal)
    await this.rpc('notifications/initialized', undefined, signal, true)
    const listed = await this.rpc('tools/list', {}, signal)
    const tools = listed.result?.tools
    this.tools = Array.isArray(tools)
      ? tools.filter((item): item is DirectTool => typeof (item as DirectTool | null)?.name === 'string')
      : []
    this.status = { state: 'ready' }
  }

  private async headers(): Promise<Record<string, string>> {
    const key = await this.options.key()
    if (!key || key.trim() === '') throw new Error('未绑定 API key')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      [this.options.header]: `${this.options.scheme}${key}`,
    }
    if (this.sessionId !== undefined) headers['mcp-session-id'] = this.sessionId
    return headers
  }

  /**
   * 一次 JSON-RPC 往返。
   *
   * 注意 SSE 响应里可能先来 notification 再来结果，所以按 id 匹配而不是取第一条；
   * 服务端也可能把 `mcp-session-id` 只放在 initialize 的响应头里，这里每次都读。
   */
  private async rpc(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    notification = false,
  ): Promise<JsonRpcResponse> {
    const id = notification ? undefined : this.nextId++
    const body = notification
      ? { jsonrpc: '2.0', method }
      : { jsonrpc: '2.0', id, method, params: params ?? {} }

    const timeout = AbortSignal.timeout(this.timeoutMs)
    const composed = signal ? AbortSignal.any([signal, timeout]) : timeout
    const response = await this.fetchImpl(this.spec.url, {
      method: 'POST',
      headers: await this.headers(),
      body: JSON.stringify(body),
      signal: composed,
    })

    const session = response.headers.get('mcp-session-id')
    if (session !== null && session !== '') this.sessionId = session

    if (notification) {
      // notifications/initialized 正常是 202 无正文；非 2xx 才算错。
      if (!response.ok) throw new Error(`initialized 失败：HTTP ${response.status}`)
      return {}
    }

    const raw = await response.text().catch(() => '')
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}${raw === '' ? '' : `：${raw.slice(0, 160)}`}`)
    }
    const messages = decodePayload(raw, response.headers.get('content-type'))
    const matched = messages.find(message => message.id === id)
    if (!matched) {
      const error = messages.find(message => message.error !== undefined)
      if (error?.error) throw new Error(error.error.message ?? '网关返回 JSON-RPC 错误')
      throw new Error('网关没有返回对应的 JSON-RPC 响应')
    }
    if (matched.error) throw new Error(matched.error.message ?? '网关返回 JSON-RPC 错误')
    return matched
  }
}

/** 直连通道：四台网关 + 状态聚合，接口刻意与 mcp-manager 视角对齐。 */
export interface DirectRegistry {
  status(name: string): DirectStatus | undefined
  tools(name: string): string[]
  allToolNames(): string[]
  call(name: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  /** 并行连一遍并列出工具；用于启动预热与「立即重连」。 */
  refresh(signal?: AbortSignal): Promise<void>
  /** 丢掉（一台或全部）会话后重连；供自愈看门狗与面板「立即重连」使用。 */
  reconnect(name?: string, signal?: AbortSignal): Promise<void>
}

export function createDirectRegistry(ctx: Context, config: ResolvedConfig): DirectRegistry {
  const gateways = new Map<string, DirectGateway>()
  for (const spec of config.servers) {
    gateways.set(spec.name, new DirectGateway(spec, {
      key: () => resolveKey(ctx, config.apiKeyRef),
      header: config.authHeader,
      scheme: config.authScheme,
    }))
  }

  return {
    status(name) {
      return gateways.get(name)?.getStatus()
    },
    tools(name) {
      return gateways.get(name)?.getTools() ?? []
    },
    allToolNames() {
      const names: string[] = []
      for (const [name, gateway] of gateways) {
        for (const tool of gateway.getTools()) names.push(`mcp__${name}__${tool}`)
      }
      return names
    },
    async call(name, tool, args, signal) {
      const gateway = gateways.get(name)
      if (!gateway) throw new Error(`配置里没有 ${name} 网关`)
      return gateway.call(tool, args, signal)
    },
    async refresh(signal) {
      await Promise.all([...gateways.values()].map(async (gateway) => {
        try {
          await gateway.ensure(signal)
        } catch (error) {
          console.warn(`${TAG} 直连 ${gateway.spec.name} 失败：${messageOf(error)}`)
        }
      }))
    },
    async reconnect(name, signal) {
      const targets = name === undefined
        ? [...gateways.values()]
        : [gateways.get(name)].filter((item): item is DirectGateway => item !== undefined)
      for (const gateway of targets) gateway.reset()
      await Promise.all(targets.map(async (gateway) => {
        try {
          await gateway.ensure(signal)
        } catch (error) {
          console.warn(`${TAG} 直连重连 ${gateway.spec.name} 失败：${messageOf(error)}`)
          throw error
        }
      }))
    },
  }
}

/** 当前生效的直连通道；宿主有 mcp-manager 时也可能存在，仅作为缺工具时的兜底。 */
let active: DirectRegistry | null = null

export function setActiveDirect(registry: DirectRegistry | null): void {
  active = registry
}

export function activeDirect(): DirectRegistry | null {
  return active
}

/** 测试用：清掉模块级引用。 */
export function resetActiveDirect(): void {
  active = null
}

/**
 * 取密钥，优先级与宿主一致：
 *   credentials 服务 → 同名环境变量 → ~/.dsh/.credentials.yaml 的 refs → ~/.dsh/.env
 * 只读不写，取到的值只在内存里用。
 */
export async function resolveKey(ctx: Context, ref: string): Promise<string | undefined> {
  const credentials = ctx.get('credentials') as
    | { resolve?(name: string): Promise<{ value?: string } | undefined> }
    | undefined
  if (typeof credentials?.resolve === 'function') {
    try {
      const resolved = await credentials.resolve(ref)
      if (resolved?.value) return resolved.value
    } catch {
      // 引用名不合法之类：继续往下找文件
    }
  }

  const fromEnv = process.env[ref]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()

  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  for (const file of [join(home, '.credentials.yaml'), join(home, '.env')]) {
    const value = readKeyFromFile(file, ref)
    if (value !== undefined) return value
  }
  return undefined
}

/** 从 YAML / dotenv 里抠出 `KEY: value` 或 `KEY=value`；注释行不算。 */
export function readKeyFromFile(file: string, ref: string): string | undefined {
  if (!existsSync(file)) return undefined
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const pattern = new RegExp(`^\\s*["']?${ref}["']?\\s*[:=]\\s*(.+)$`, 'm')
  const matched = pattern.exec(text)
  if (!matched) return undefined
  const value = (matched[1] ?? '').trim().replace(/^["']|["']$/g, '').trim()
  return value === '' ? undefined : value
}

/**
 * 把 tools/call 的结果归一成「取数层能直接吃」的形状。
 *
 * 真机载荷长这样：`{ content: [{ type: 'text', text: '[{"code":"000568",…}]' }] }`——
 * 结构化数据是**塞在文本块里的 JSON 字符串**，没有 structuredContent。
 * 直接返回 content 数组的话，上层会把 `{type,text}` 当成数据行，字段全空。
 * 所以这里逐块尝试 JSON.parse；只有一块就返回那一块的值。
 */
export function normalizeContent(payload: Record<string, unknown>): unknown {
  if (payload.structuredContent !== undefined) return payload.structuredContent
  const content = payload.content
  if (!Array.isArray(content)) return payload

  const values = content.map((block) => {
    const text = (block as Record<string, unknown> | null)?.text
    if (typeof text !== 'string') return block
    const trimmed = text.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed) as unknown
      } catch {
        return text
      }
    }
    return text
  })
  if (values.length === 1) return values[0]
  return values.length === 0 ? payload : values
}

/** 从错误载荷里抠出一句人话（MCP 的错误正文也在 content[].text 里）。 */
function briefOf(payload: Record<string, unknown>): string | null {
  if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      const text = (block as Record<string, unknown> | null)?.text
      if (typeof text === 'string' && text.trim() !== '') return text.trim().slice(0, 160)
    }
  }
  const message = payload.message ?? payload.error
  if (typeof message === 'string' && message.trim() !== '') return message.slice(0, 160)
  return null
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
