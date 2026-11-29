/**
 * research-data —— 数据接入层。
 *
 * 两个职责：
 *   1) 把 lz-* 四个 MCP server 挂进当前 profile（可选依赖 mcpManager，缺失时降级）
 *   2) 向 core 注册行情源：live（MCP）+ fallback（本地快照）
 *
 * M0 状态：fallback 源可用，live 源是明确的占位（抛错），因此整条链路
 * 会真实走到降级分支——这是 M0 要验证的行为，而不是假装接通。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { QuoteSource } from 'dsh-research-core'
import { createSnapshotSource } from './snapshot.ts'

export const name = 'research-data'
export const inject = ['research']

export interface McpServerConfig {
  name: string
  enabled?: boolean
  transport: 'stdio' | 'http'
  /** transport=stdio */
  command?: string
  args?: string[]
  /** transport=http */
  url?: string
  headers?: Record<string, string>
}

export interface Config {
  mcpServers?: McpServerConfig[]
  /** 快照目录，默认 packages/data/snapshot */
  snapshotDir?: string
  /** live 源是否启用（M1 接通 MCP 后置 true） */
  enableLiveSource?: boolean
}

interface McpManagerLike {
  register(name: string, entry: unknown): () => void
}

const DEFAULT_SERVERS: McpServerConfig[] = [
  { name: 'lz-market', enabled: false, transport: 'stdio', command: 'lz-market-mcp' },
  { name: 'lz-news', enabled: false, transport: 'stdio', command: 'lz-news-mcp' },
  { name: 'lz-finance', enabled: false, transport: 'stdio', command: 'lz-finance-mcp' },
  { name: 'lz-optional-stock', enabled: false, transport: 'stdio', command: 'lz-optional-stock-mcp' },
]

function logger(ctx: Context) {
  const candidate = ctx.get('logger') as { info?: (msg: string) => void; warn?: (msg: string) => void } | undefined
  return {
    info: (msg: string) => (candidate?.info ?? console.info)(`[research-data] ${msg}`),
    warn: (msg: string) => (candidate?.warn ?? console.warn)(`[research-data] ${msg}`),
  }
}

/**
 * live 源：M1 才接线。目前明确抛错，让 core 走降级分支。
 * TODO(M1)：二选一 —— ① 在 data 包内直连 lz-* 的 stdio/HTTP 接口；
 *            ② 由 MCP 工具产出的行情写入 quotes 表，data 只读表。
 */
function createLiveSource(): QuoteSource {
  return {
    name: 'lz-mcp',
    priority: 10,
    kind: 'live',
    async fetch() {
      throw new Error('M1 未接线：lz-* MCP 行情通道尚未接入')
    },
  }
}

export function apply(ctx: Context, config: Config = {}): void {
  const log = logger(ctx)

  ctx.effect(() => ctx.research.registerSource(createLiveSource()))
  ctx.effect(() =>
    ctx.research.registerSource(
      config.snapshotDir ? createSnapshotSource(config.snapshotDir) : createSnapshotSource(),
    ),
  )

  const manager = ctx.get('mcpManager') as McpManagerLike | undefined
  const servers = config.mcpServers ?? DEFAULT_SERVERS
  const enabled = servers.filter(server => server.enabled !== false)

  if (!manager) {
    log.warn('未挂载 mcpManager：跳过 lz-* MCP 注册，仅剩快照源可用')
    return
  }
  if (enabled.length === 0) {
    log.info('没有启用的 MCP server（config.mcpServers 全部 enabled:false），仅剩快照源可用')
    return
  }

  for (const server of enabled) {
    const entry =
      server.transport === 'http'
        ? { transport: 'http' as const, url: server.url, headers: server.headers }
        : { transport: 'stdio' as const, command: server.command, args: server.args ?? [] }
    ctx.effect(() => manager.register(server.name, entry))
    log.info(`已注册 MCP server：${server.name}`)
  }
}
