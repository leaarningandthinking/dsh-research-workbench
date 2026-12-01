/**
 * 面板上「绑定 API key」的写入通道。
 *
 * 为什么要有这条路由：装完插件最卡人的一步是绑 key。原方案让用户自己往
 * `~/.dsh/.env` 追加一行——桌面客户端启动的进程拿不到终端环境变量，写错文件就
 * 是「已安装、网关未就绪」，而界面上没有任何地方能把 key 填进去。这条路由把
 * 那一步搬进面板，点一下就好。
 *
 * 写入走凭证服务自己的 `set()`，不是手改文件：
 *   - 它带跨进程文件锁与原子写（`withFileLock` + `writeFileAtomic`），
 *     两个人同时点不会互相截断；
 *   - 它把权限收紧到 0600，并保留 YAML 里的注释与顺序；
 *   - 它写进 `.credentials.yaml`，优先级高于进程环境变量与 `.env`，
 *     所以「保存了却仍读到旧 key」这类问题不会出现。
 *
 * 密钥只在这条路由里出现一次：写完即弃，不落日志、不进返回值、不回显。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'
import { activeDirect } from './direct.ts'
import { keyFingerprint } from './keyinfo.ts'
import { type McpManagerLike, registeredNames, reconnectServer } from './mcp.ts'

/** 与 client 侧 `api/dsh-research-workbench/key`（相对路径）对应。 */
export const KEY_PATH = '/api/dsh-research-workbench/key'

const TAG = '[research-workbench]'

/** cxzq 的 key 形如 `CXZQ_` + 32 位十六进制；给足余量但不接受明显垃圾。 */
const MIN_KEY_LENGTH = 8
const MAX_KEY_LENGTH = 512

/** 网关认的 key 前缀，仅用于提示，不作为硬校验（测试 key 可能是别的形态）。 */
const EXPECTED_PREFIX = 'CXZQ_'

interface CredentialsWriteLike {
  set?(ref: string, value: string): Promise<void>
  unset?(ref: string): Promise<void>
}

interface ManagerWithRestart extends McpManagerLike {
  restart?(name: string): Promise<void>
}

interface FetchRoute {
  path: string
  methods: readonly string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

interface ConnectionLike {
  fetch?: { register?: (route: FetchRoute) => () => void }
}

/**
 * 注册 `POST /api/dsh-research-workbench/key`。
 *
 * 与面板的只读路由同样订阅 `connection`：它由 `dsh-web-app` 提供，激活晚于本插件；
 * 拿不到就只警告，不影响插件本体（工具与 MCP 网关照常工作）。
 */
export function mountKeyRoute(ctx: Context, config: ResolvedConfig): void {
  ctx.inject(['connection'], (inner) => {
    const connection = (inner as unknown as { get(key: string): ConnectionLike | undefined }).get('connection')
    const register = connection?.fetch?.register?.bind(connection.fetch)
    if (typeof register !== 'function') {
      console.warn(`${TAG} 宿主没有 connection.fetch.register，面板里无法绑定密钥（可手工写 ~/.dsh/.env）`)
      return
    }

    inner.effect(
      () => register({
        path: KEY_PATH,
        methods: ['POST'],
        // buffered：body 由宿主读全再交给我们，直接 request.json() 即可。
        requestBody: 'buffered',
        fetch: (request: Request) => handleKey(request, inner, config),
      }),
      'research-workbench: panel key route',
    )

    console.info(`${TAG} 面板绑定密钥通道已就绪：POST ${KEY_PATH}`)
  })
}

async function handleKey(request: Request, ctx: Context, config: ResolvedConfig): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ ok: false, error: '只接受 POST' }, 405, { allow: 'POST' })
  }

  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return json({ ok: false, error: '请求体必须是 JSON' }, 400)
  }

  const raw = typeof payload === 'object' && payload !== null
    ? (payload as { apiKey?: unknown }).apiKey
    : undefined
  if (typeof raw !== 'string') {
    return json({ ok: false, error: '请求体缺少 apiKey 字段（传空字符串表示清除）' }, 400)
  }

  const key = raw.trim()
  const credentials = ctx.get('credentials') as CredentialsWriteLike | undefined

  if (key.length === 0) {
    return clearKey(ctx, config, credentials)
  }

  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH) {
    return json({ ok: false, error: `key 长度不对（应为 ${MIN_KEY_LENGTH}–${MAX_KEY_LENGTH} 个字符）` }, 400)
  }
  // 控制字符会被写进 YAML / .env 并破坏解析，直接拒绝。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    return json({ ok: false, error: 'key 里不能有换行或控制字符（大概是粘贴时带进了别的内容）' }, 400)
  }

  if (typeof credentials?.set !== 'function') {
    return json({
      ok: false,
      error: '当前 profile 没有可写的凭证服务，无法在面板保存。'
        + '请手工把 CXZQ_API_KEY 写进 ~/.dsh/.env，或启用带 credentials 的组合包。',
    }, 501)
  }

  try {
    await credentials.set(config.apiKeyRef, key)
  } catch (error) {
    return json({ ok: false, error: `写入凭证失败：${messageOf(error)}` }, 500)
  }

  const warnings: string[] = []
  if (!key.startsWith(EXPECTED_PREFIX)) {
    warnings.push(`这个 key 不以 ${EXPECTED_PREFIX} 开头，若网关报 401 请确认是不是 cxzq 的 key。`)
  }

  const restart = scheduleRestart(ctx, config, warnings)
  console.info(`${TAG} 已在面板绑定 ${config.apiKeyRef}（${key.length} 字符），网关重连：${restart}`)

  // 回尾号与指纹：页面保存后能立刻核对「写进去的是不是这把 key」，
  // 这也是排查「换了 key 却没生效」最直接的证据（完整密钥永不回显）。
  const fingerprint = keyFingerprint(key)
  return json({
    ok: true,
    value: {
      ref: config.apiKeyRef,
      saved: true,
      cleared: false,
      keyTail: fingerprint.tail,
      keyPrint: fingerprint.print,
      restart,
      warnings,
    },
  })
}

async function clearKey(ctx: Context, config: ResolvedConfig, credentials: CredentialsWriteLike | undefined): Promise<Response> {
  if (typeof credentials?.unset !== 'function') {
    return json({ ok: false, error: '当前 profile 没有可写的凭证服务，无法清除。' }, 501)
  }
  try {
    await credentials.unset(config.apiKeyRef)
  } catch (error) {
    return json({ ok: false, error: `清除凭证失败：${messageOf(error)}` }, 500)
  }

  const warnings = ['已清除凭证库里的 key。如果 shell 环境变量或 ~/.dsh/.env 里还有同名 key，它会继续生效。']
  const restart = scheduleRestart(ctx, config, warnings)
  console.info(`${TAG} 已在面板清除 ${config.apiKeyRef}，网关重连：${restart}`)

  return json({
    ok: true,
    value: { ref: config.apiKeyRef, saved: false, cleared: true, restart, warnings },
  })
}

/**
 * 让四个网关重建连接。
 *
 * 为什么要 restart 而不是等：mcp-manager 在 `register` 时把 `${credential:REF}`
 * 交给了 mcp-client，连接建好后不会再读一次凭证。密钥从「解析不到」变成「可解析」
 * 之后，旧连接仍是 failed 状态，只有 `restart(name)` 才会 dispose 旧实例、
 * 用新凭证重新建连。
 *
 * 串行而不是并发：四个网关同时连同一台主机，并发容易把首连超时拖成集体失败；
 * 串行的总耗时对用户来说也就是几秒，页面在轮询里能看到它们逐个变绿。
 */
function scheduleRestart(ctx: Context, config: ResolvedConfig, warnings: string[]): string {
  const manager = ctx.get('mcpManager') as ManagerWithRestart | undefined
  const usableManager = manager !== undefined
    && (typeof manager.restart === 'function' || typeof manager.register === 'function')
  const direct = activeDirect()

  if (!usableManager && direct === null) {
    warnings.push('当前既没有 mcp-manager 也没有直连通道，无法自动重连；重启 DSH 后生效。')
    return 'unavailable'
  }

  void (async () => {
    if (!usableManager) {
      // 宿主没有 mcp-manager：走内置直连，用新凭证重新 initialize。
      try {
        await direct!.reconnect()
        console.info(`${TAG} 四个网关已按新凭证直连重连完毕`)
      } catch (error) {
        console.warn(`${TAG} 直连重连失败：${messageOf(error)}`)
      }
      return
    }
    // 与自愈同一套语义：已注册走 restart，未注册走 register——
    // 新电脑上从未注册成功的网关，restart 必抛 unknown server，必须重挂载。
    const known = registeredNames(manager)
    for (const server of config.servers) {
      try {
        await reconnectServer(manager, config, server.name, known)
      } catch (error) {
        console.warn(`${TAG} 重连 ${server.name} 失败：${messageOf(error)}`)
      }
    }
    console.info(`${TAG} 四个网关已按新凭证重连完毕`)
  })()

  return 'scheduled'
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
