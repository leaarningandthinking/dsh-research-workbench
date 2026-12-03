/**
 * research_status —— 装完之后第一个该调的工具。
 *
 * 存在的理由很具体：这套东西最容易失败的地方不是逻辑，而是「密钥绑了没、
 * 四个网关各连上没有、工具到底有没有注册进来」这三件事，而它们失败时通常只留一条日志。
 * 把这三件事做成模型可调用的工具，用户问一句「投研工作台好了没」就能自查。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from './config.ts'
import { activeDirect } from './direct.ts'
import { keyFingerprint } from './keyinfo.ts'
import { describeStatus, readStatus, type MountResult } from './mcp.ts'
import type { Scheduler, SchedulerState } from './scheduler.ts'
import { shortFile, transportReport } from './transport.ts'

export interface ServerStatus {
  name: string
  label: string
  url: string
  state: string
  detail: string
  toolCount: number
  /**
   * 最近一次失败的原文（含上游的鉴权报错，如「apiKey 已失效，请重新申请!」）。
   * 连接是通的、只是每调一次都被拒——这种「连上了但用不了」必须把上游原话
   * 露出来，否则页面只能看到一句「已连接」，用户完全无从判断是 key 的问题。
   */
  lastError?: string
}

export interface StatusValue {
  ready: boolean
  baseUrl: string
  keyRef: string
  keyConfigured: boolean
  keySource: string
  /** 面板能否直接写入这个引用；凭证服务缺席时为 false。 */
  keyWritable: boolean
  /**
   * 已解析到的密钥尾号（最后 4 位）。给人对账用：换了 key 到底生效没有，
   * 看一眼尾号就够了，不必把整串密钥显示出来。未绑定时为空串。
   */
  keyTail: string
  /**
   * 密钥指纹（SHA-256 前 8 位十六进制）。尾号相同但中间不同的两把 key
   * 靠这个区分；哈希不可逆，可以安全地露在页面上。
   */
  keyPrint: string
  connectedCount: number
  servers: ServerStatus[]
  tools: string[]
  watchlistLikeTools: string[]
  todo: string[]
  /** 定时自动取数的当前设置与运行状态。 */
  refresh: SchedulerState
}

interface CredentialsLike {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
  describe?(ref: string): Promise<{ configured: boolean; source?: string; writable?: boolean }>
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

export function registerStatusTool(ctx: Context, config: ResolvedConfig, mount: MountResult, scheduler?: Scheduler): void {
  const tools = ctx.tools as unknown as ToolsLike

  tools.register(
    defineTool({
      name: 'research_status',
      description:
        '检查投研工作台插件接入状态：cxzq 四个 MCP 网关（行情/财务/资讯/自选股）各自的连接状态、API key 是否已绑定、已注册的工具清单、定时自动取数的时段设置。用户问「插件装好了吗」「为什么拿不到数据」「定时更新在哪」时先调这个。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ready: { type: 'boolean', description: '密钥已绑定且四个网关全部连上才为 true' },
            baseUrl: { type: 'string', description: '网关根地址' },
            keyRef: { type: 'string', description: '密钥引用名（不是密钥本身）' },
            keyConfigured: { type: 'boolean', description: '凭证缝能否解析到该密钥' },
            keySource: { type: 'string', description: '密钥来源层，例如 env / file / user-env' },
            keyWritable: { type: 'boolean', description: '面板能否直接写入该密钥（凭证服务缺席时为 false）' },
            keyTail: { type: 'string', description: '已解析密钥的尾号（最后 4 位，用于核对换 key 是否生效）；未绑定为空串' },
            keyPrint: { type: 'string', description: '密钥指纹（SHA-256 前 8 位），用于区分尾号相同的不同 key' },
            connectedCount: { type: 'number', description: '已连接成功的网关数' },
            servers: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string', description: 'MCP server 名，也是工具命名空间' },
                  label: { type: 'string', description: '该网关的用途' },
                  url: { type: 'string' },
                  state: { type: 'string', description: '运行时状态' },
                  detail: { type: 'string', description: '状态的人话说明' },
                  toolCount: { type: 'number', description: '该命名空间下已注册的工具数' },
                  lastError: { type: 'string', description: '该网关最近一次失败的原文（可能是上游鉴权报错）' },
                },
              },
            },
            tools: { type: 'array', items: { type: 'string' }, description: '全部已注册的 MCP 工具名' },
            watchlistLikeTools: {
              type: 'array',
              items: { type: 'string' },
              description: '名字里像「自选股 / 持仓」的工具，取自选股该调的就是它',
            },
            todo: { type: 'array', items: { type: 'string' }, description: '待办项；空数组表示一切就绪' },
            refresh: {
              type: 'object',
              additionalProperties: false,
              description: '定时自动取数的设置与状态',
              properties: {
                enabled: { type: 'boolean', description: '是否开着定时自动取数' },
                times: { type: 'array', items: { type: 'string' }, description: '自动取数时段（HH:MM，本地时间）' },
                weekdaysOnly: { type: 'boolean', description: '是否只在工作日（周一至周五）取数' },
                source: { type: 'string', description: '设置来源：user（面板改过）/ config / default' },
                lastRunAt: { oneOf: [{ type: 'string' }, { type: 'null' }] as const, description: '上一次触发时刻（ISO）；从未触发为 null' },
                lastRunSlot: { oneOf: [{ type: 'string' }, { type: 'null' }] as const, description: '上一次触发的槽位（HH:MM）；从未触发为 null' },
                lastRunResult: { oneOf: [{ type: 'string' }, { type: 'null' }] as const, description: '上一次触发结果；从未触发为 null' },
                nextRunAt: { oneOf: [{ type: 'string' }, { type: 'null' }] as const, description: '下一次触发时刻（ISO）；已关闭为 null' },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: renderStatus(value) }],
      },
      async execute(): Promise<StatusValue> {
        return collectStatus(ctx, config, mount, scheduler)
      },
    }),
  )
}

/**
 * 采集一份完整的接入状态。
 *
 * 工具（research_status）与工作台面板（HTTP 路由）共用这一份，
 * 避免「面板显示就绪、工具说没就绪」这种两处口径分裂。
 */
export async function collectStatus(
  ctx: Context,
  config: ResolvedConfig,
  mount: MountResult,
  scheduler?: Scheduler,
): Promise<StatusValue> {
  const tools = ctx.tools as unknown as ToolsLike
  const all = safeTools(tools)
  // 宿主挂上的 MCP 工具 + 内置直连通道列到的工具，合并成一份——
  // 否则宿主缺 mcp-manager 时这里永远是空表，面板会误报「连上了但没工具」。
  const direct = activeDirect()
  const mcpTools = [
    ...new Set([
      ...all.filter(tool => tool.name.startsWith('mcp__')).map(tool => tool.name),
      ...(direct?.allToolNames() ?? []),
    ]),
  ]

  const key = await probeKey(ctx, config.apiKeyRef)
  const servers: ServerStatus[] = config.servers.map(spec => {
    const status = readStatus(ctx, spec.name)
    const outcome = mount.outcomes.find(item => item.server.name === spec.name)
    const regFailed = outcome !== undefined && !outcome.registered
    const prefix = `mcp__${spec.name}__`
    const own = mcpTools.filter(name => name.startsWith(prefix))
    return {
      name: spec.name,
      label: spec.label,
      url: spec.url,
      state: status?.state ?? (regFailed ? 'register-failed' : mount.managerAvailable ? 'unregistered' : 'no-manager'),
      // 未注册时别说一句没信息量的「未注册」：注册失败的把原因带上，
      // 缺管理器的直接点名，用户才知道下一步改什么。
      detail: status
        ? describeStatus(status)
        : regFailed && outcome
          ? outcome.message
          : mount.managerAvailable ? '未注册' : '缺少 mcp-manager',
      toolCount: own.length,
      lastError: status !== undefined && typeof (status as { lastError?: unknown }).lastError === 'string'
        ? String((status as { lastError?: unknown }).lastError)
        : '',
    }
  })

  const connected = servers.filter(item => item.detail === '已连接')
  const ready = key.configured && connected.length === servers.length && servers.length > 0

  const todo: string[] = []
  // transport 写法守卫的报告（apply 启动时扫描/修正过）：写法不合法会让
  // mcp-manager 整行在组合加载时被拒，是「缺少 mcp-manager」最常见的根因。
  const transport = transportReport()
  if (transport !== null && (transport.fixes.length > 0 || transport.issues.length > 0)) {
    if (!mount.managerAvailable) {
      todo.push('写法不合法的 transport 会让 mcp-manager 整行在组合加载时被拒绝——这多半就是「缺少 mcp-manager」的根因。')
    }
    if (transport.fixes.length > 0) {
      const detail = transport.fixes.map(fix => `${shortFile(fix.file)} 第 ${fix.line} 行「${fix.from}」→「${fix.to}」`).join('、')
      todo.push(`已自动修正 ${transport.fixes.length} 处 transport 写法（${detail}）；原文件备份为 .bak，重启 DSH 后 mcp-manager 重新加载即生效。`)
    }
    for (const issue of transport.issues) {
      todo.push(`${shortFile(issue.file)} 第 ${issue.line} 行 transport 写成「${issue.found}」：${issue.hint}`)
    }
  }
  if (!mount.managerAvailable) {
    const directState = direct === null
      ? null
      : config.servers.map(spec => ({ spec, status: direct.status(spec.name) }))
    const blocked = directState?.find(item => item.status?.state === 'blocked')
    const failed = directState?.find(item => item.status?.state === 'failed')
    if (directState === null) {
      todo.push('当前 profile 未加载 mcp-manager，内置直连通道也没建起来：需启用 @deepseek-ai/dsh-web-app 组合包，或重启 DSH。')
    } else if (blocked !== undefined) {
      todo.push(`宿主没有 mcp-manager，已切内置直连，但还没绑 API key（${blocked.spec.name} 在等密钥）。绑定后即可取数。`)
    } else if (failed !== undefined) {
      todo.push(`宿主没有 mcp-manager，已切内置直连，但 ${failed.spec.name} 直连失败：${failed.status?.lastError ?? '未知原因'}。我先把网关地址与网络查一遍，再试。`)
    } else {
      todo.push('宿主没有 mcp-manager（宿主版本差异或该行未激活），已自动切到内置直连通道取数——工作台不受影响，只是这几个网关不会出现在 Agent 的工具列表里。')
    }
  }
  // 挂载那一刻的注册失败必须显式暴露：以前只写进 mount.outcomes，
  // 面板与 research_status 都看不到，用户只见到一句「未注册」。
  for (const outcome of mount.outcomes) {
    if (!outcome.registered) {
      todo.push(`${outcome.message}。可点面板「立即重连」重新注册，或重启 DSH。`)
    }
  }
  if (!key.configured) {
    todo.push(`绑定 API key：打开左侧「智投工作台」，把 key 粘进页面顶部的输入框保存即可（也可把 ${config.apiKeyRef}=<key> 写进 ~/.dsh/.env 或 ~/.dsh/.credentials.yaml 的 refs 下）。`)
  }
  if (key.configured && connected.length === 0) {
    todo.push('密钥解析到了但四个网关都没连上：检查网关地址与网络，或确认这个 key 没被限额/停用。')
  } else if (connected.length > 0 && connected.length < servers.length) {
    const down = servers.filter(item => item.detail !== '已连接')
    todo.push(`部分网关未连上：${down.map(item => `${item.name}（${item.detail}）`).join('、')}。其余网关可正常使用。`)
  }
  if (connected.length > 0 && mcpTools.length === 0) {
    todo.push('网关已连上但没有发现工具：确认地址指向的是 MCP 端点（…/ai-gateway/mcp/market），而不是普通 REST 地址。')
  }

  return {
    ready,
    baseUrl: config.baseUrl,
    keyRef: config.apiKeyRef,
    keyConfigured: key.configured,
    keySource: key.source,
    keyWritable: key.writable,
    keyTail: key.tail,
    keyPrint: key.print,
    connectedCount: connected.length,
    servers,
    tools: mcpTools.sort(),
    watchlistLikeTools: mcpTools.filter(name => WATCHLIST_PATTERN.test(name)).sort(),
    todo,
    refresh: scheduler?.state() ?? {
      enabled: false,
      times: [],
      weekdaysOnly: true,
      source: 'default',
      lastRunAt: null,
      lastRunSlot: null,
      lastRunResult: null,
      nextRunAt: null,
    },
  }
}

export { keyFingerprint } from './keyinfo.ts'

async function probeKey(
  ctx: Context,
  ref: string,
): Promise<{ configured: boolean; source: string; writable: boolean; tail: string; print: string }> {
  const credentials = ctx.get('credentials') as CredentialsLike | undefined
  if (!credentials) return { configured: false, source: 'credentials 服务未挂载', writable: false, tail: '', print: '' }

  // 面板要靠这一位决定「显示输入框」还是「显示手工写文件的指引」。
  let writable = false
  if (typeof credentials.describe === 'function') {
    try {
      writable = (await credentials.describe(ref)).writable === true
    } catch {
      writable = false
    }
  }

  try {
    const resolved = await credentials.resolve(ref)
    if (!resolved) return { configured: false, source: '未绑定', writable, tail: '', print: '' }
    return { configured: true, source: resolved.source, writable, ...keyFingerprint(resolved.value) }
  } catch (error) {
    // 引用名不合语法时凭证缝会抛错，按「未绑定」处理并说明原因。
    return { configured: false, source: messageOf(error), writable, tail: '', print: '' }
  }
}

function safeTools(tools: ToolsLike): readonly ToolDefinitionLike[] {
  try {
    return tools.definitions()
  } catch {
    return []
  }
}

/** 渲染只依赖规范值的「读」面：schema 推断出的字段（含嵌套）都可能是 undefined，一律给默认值。 */
type StatusView = {
  ready?: boolean
  baseUrl?: string
  keyRef?: string
  keyConfigured?: boolean
  keySource?: string
  keyWritable?: boolean
  keyTail?: string
  keyPrint?: string
  connectedCount?: number
  servers?: ReadonlyArray<Partial<ServerStatus>>
  tools?: string[]
  watchlistLikeTools?: string[]
  todo?: string[]
  /** 定时自动取数（宽松形状：与 schema 推断对齐，source 不约束字面量）。 */
  refresh?: {
    enabled?: boolean
    times?: string[]
    weekdaysOnly?: boolean
    source?: string
    lastRunAt?: string | null
    lastRunSlot?: string | null
    lastRunResult?: string | null
    nextRunAt?: string | null
  }
}

function renderStatus(value: StatusView): string {
  const servers = value.servers ?? []
  const tools = value.tools ?? []
  const watchlist = value.watchlistLikeTools ?? []
  const todo = value.todo ?? []
  const refresh = value.refresh ?? {}
  const lines = [
    `投研工作台：${value.ready === true ? '✅ 就绪' : '⚠️ 未就绪'}（网关 ${value.connectedCount ?? 0}/${servers.length} 已连接）`,
    `地址　${value.baseUrl ?? '-'}`,
    `密钥　${value.keyRef ?? '-'} ${value.keyConfigured === true
      ? `已绑定（来源 ${value.keySource ?? '未知'}${value.keyTail ? `，尾号 ${value.keyTail}` : ''}${value.keyPrint ? `，指纹 ${value.keyPrint}` : ''}）`
      : '未绑定'}`,
    '网关',
  ]
  for (const item of servers) {
    lines.push(`　${item.state === 'ready' ? '✓' : '✗'} ${item.name}　${item.detail}　${item.toolCount} 个工具　${item.label}`)
  }
  lines.push(`工具　共 ${tools.length} 个${tools.length > 0 ? `：${tools.join('、')}` : ''}`)
  if (watchlist.length > 0) {
    lines.push(`自选股相关工具：${watchlist.join('、')}`)
  }
  if (refresh.enabled === true) {
    const when = refresh.nextRunAt ? new Date(refresh.nextRunAt).toLocaleString('zh-CN', { hour12: false }) : '—'
    const last = refresh.lastRunAt ? new Date(refresh.lastRunAt).toLocaleString('zh-CN', { hour12: false }) : '—'
    lines.push(`定时　${(refresh.times ?? []).join('、')}${refresh.weekdaysOnly === false ? '（含周末）' : '（仅工作日）'}　下次 ${when}　上次 ${last}${refresh.lastRunResult ? `（${refresh.lastRunResult}）` : ''}`)
  } else {
    lines.push('定时　已关闭。在面板右上「定时更新」里设置自动取数时段（默认工作日 09:30、12:00、16:00）。')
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
