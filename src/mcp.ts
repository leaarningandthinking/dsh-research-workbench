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
import { type DirectRegistry, activeDirect, createDirectRegistry, setActiveDirect } from './direct.ts'

const TAG = '[research-workbench]'

export interface McpServerEntry {
  transport: 'streamable-http'
  url: string
  headers: Record<string, string>
}

export interface McpStatus {
  state: string
  reason?: string
  lastError?: string
  /** state='reconnecting' 时是第几次。 */
  attempt?: number
  maxAttempts?: number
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

/**
 * 挂载状态。必须是**活对象**而不是快照：
 * mcp-manager 的激活要等 credentials 解析，服务注册晚于本插件 apply，
 * 所以状态会在启动后几百毫秒才从「无管理器」变成「已注册」。
 * `research_status` 每次执行都读这个对象，才能拿到真实状态。
 */
export interface MountState {
  managerAvailable: boolean
  outcomes: MountOutcome[]
  /**
   * 兜底直连通道。宿主没有 mcp-manager（版本差异 / 该行未激活）时用它取数：
   * 网关本身就是标准 MCP streamable-http 端点，不需要宿主帮忙。
   */
  direct: DirectRegistry | null
}

/** 单测里同步调用时的返回值，与活状态同形。 */
export type MountResult = MountState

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

/** 在给定上下文里注册四个网关，把结果写进活状态。 */
function mountInto(ctx: Context, config: ResolvedConfig, state: MountState): void {
  const manager = ctx.get('mcpManager') as McpManagerLike | undefined
  if (!manager) {
    state.managerAvailable = false
    state.outcomes = []
    return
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
  state.managerAvailable = true
  state.outcomes = outcomes
}

/**
 * 把四个网关挂进当前 profile，并处理「服务晚到」。
 *
 * 这里踩过一个真机的坑：`mcp-manager` 自己 inject 了 credentials，激活是异步的，
 * 而本插件只 inject tools，两者没有依赖边，loader 会并行激活——于是 apply 时
 * `ctx.get('mcpManager')` 是 undefined，四个网关一个都没挂上，日志还显示「已加载」。
 * 所以先试一次，拿不到就用 `ctx.inject()` 订阅：服务一出现就挂，且随本插件卸载。
 *
 * 仍然不写 `inject: ['mcpManager']` 作为硬依赖：精简组合（只有 dsh-base）里
 * 根本没有这一行，硬依赖会让整个插件不激活，那样连 research_status 都用不了。
 */
export function attach(
  ctx: Context,
  config: ResolvedConfig,
  report?: (state: MountState) => void,
): MountState {
  const state: MountState = { managerAvailable: false, outcomes: [], direct: null }
  mountInto(ctx, config, state)

  // 直连通道总是建（惰性建连，不预热就不产生连接），只在宿主缺管理器时预热。
  // 这样「宿主没这一行」「宿主有这一行但某个网关没挂上」两种情形都有兜底。
  const direct = createDirectRegistry(ctx, config)
  state.direct = direct
  setActiveDirect(direct)
  try {
    ctx.effect(() => () => setActiveDirect(null))
  } catch {
    // 没有 effect 能力（单测 ctx）就跳过清理
  }

  if (!state.managerAvailable) {
    console.info(`${TAG} 当前宿主没有 mcp-manager，改用内置直连通道（不影响取数）`)
    void direct.refresh().then(
      () => report?.(state),
      () => report?.(state),
    )
    ctx.inject(['mcpManager'], inner => {
      mountInto(inner, config, state)
      report?.(state)
    })
  }
  report?.(state)
  return state
}

/** 兼容旧调用：同步挂载一次（用于单测）。 */
export function mount(ctx: Context, config: ResolvedConfig): MountResult {
  const state: MountState = { managerAvailable: false, outcomes: [], direct: null }
  mountInto(ctx, config, state)
  return { ...state }
}

/**
 * 读某个 server 的运行时状态。
 *
 * 先问宿主的 mcp-manager；拿不到（没有管理器、或管理器里没这台网关）就问内置
 * 直连通道——否则「宿主缺 mcp-manager」时状态永远是 undefined，面板只能说
 * 「缺少 mcp-manager」，而实际上直连通道可能已经连通了。
 */
export function readStatus(ctx: Context, serverName: string): McpStatus | undefined {
  const manager = ctx.get('mcpManager') as McpManagerLike | undefined
  if (manager) {
    try {
      const found = manager.list().find(view => view.name === serverName)?.status
      // 管理器在、但这台网关没登记：如实说「未注册」，别拿直连的 connecting 顶替。
      return found
    } catch {
      // list() 抛错才退到直连通道
    }
  }
  const direct = activeDirect()
  const status = direct?.status(serverName)
  if (status === undefined) return undefined
  return { state: status.state, lastError: status.lastError }
}

/** mcp-manager 上已注册的网关名集合；查不到管理器或 list() 抛错时为空集。 */
export function registeredNames(manager: McpManagerLike | undefined): Set<string> {
  if (!manager) return new Set()
  try {
    return new Set(manager.list().map(view => view.name))
  } catch {
    return new Set()
  }
}

/**
 * 重连一台网关：已注册的走 restart（重建连接），未注册的走 register（重新挂载）。
 *
 * 这条分岔是真机踩出来的：`restart(name)` 对 neither configured nor registered 的
 * 名字必抛 `unknown server`——新电脑上第一次没注册成功时，restart 永远修不好，
 * 只有 `register(name, buildEntry(...))` 能把它挂回去。两种入口（面板保存后的
 * 自动重连、自愈看门狗）都要走同一套语义，所以抽在这里。
 */
export async function reconnectServer(
  manager: McpManagerLike & { restart?(name: string): Promise<void> },
  config: ResolvedConfig,
  name: string,
  known: ReadonlySet<string>,
): Promise<void> {
  if (known.has(name)) {
    if (typeof manager.restart !== 'function') throw new Error('mcp-manager 不支持 restart')
    await manager.restart(name)
    return
  }
  const server = config.servers.find(item => item.name === name)
  if (!server) throw new Error(`配置里没有 ${name} 网关`)
  manager.register(name, buildEntry(config, server))
}

/** 把 MCP 状态翻译成一句人话，供状态工具与启动日志共用。 */
export function describeStatus(status: McpStatus | undefined): string {
  if (!status) return '未注册'
  if (status.state === 'ready' || status.state === 'connected') return '已连接'
  if (status.state === 'connecting') return '连接中'
  // mcp-client 的重连是有限预算（默认 10 次、退避到 30s）。这里把第几次说出来，
  // 面板上就不是一个静止的「连接中」，用户能看出它确实在动。
  if (status.state === 'reconnecting') {
    const attempt = status.attempt === undefined ? '' : `（第 ${status.attempt}${status.maxAttempts === undefined ? '' : `/${status.maxAttempts}`} 次）`
    return `重连中${attempt}`
  }
  if (status.state === 'disabled') return '已禁用'
  // 直连通道没拿到密钥时的状态，与宿主 waiting-credentials 表达同一件事。
  if (status.state === 'blocked') return '等待密钥'
  // 密钥还没绑时 mcp-client 不报错、只是等模板值，这个状态最该被翻译成人话。
  if (status.state === 'waiting-credentials' || status.state === 'waiting-credential') return '等待密钥'
  if (status.state === 'failed') {
    const detail = status.lastError ?? status.reason ?? '未知原因'
    // gave-up 是重连预算用尽，不是配置错；这两种要给不同的下一步。
    if (status.reason === 'gave-up') return `已停止重试：${detail}`
    if (/not configured|MissingTemplateValue/i.test(detail)) {
      return '鉴权失败：密钥未绑定'
    }
    if (/streamableHttp|transport.*(invalid|expected|must be|const)/i.test(detail)) {
      return '配置错误：transport 只认 stdio / streamable-http（短横线，不能写 streamableHttp）'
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
