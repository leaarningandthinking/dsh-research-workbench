/**
 * 工作台面板的数据出口。
 *
 * 面板是纯前端渲染，三件事只能在宿主进程里做，所以这里开三条路由：
 *
 *   GET  /status    四个网关连上没有、key 绑了没、工具进来几个（与 research_status 同源）
 *   GET  /snapshot  已经生成好的工作台快照 + 当前生成进度
 *   POST /build     点一下开始生成（立即返回，页面靠轮询看进度）
 *
 * 为什么生成不在浏览器里做：取数要走 MCP 客户端（密钥在那边），浏览器拿不到工具。
 * 为什么 POST 立刻返回：15 只 × 9 接口要二十秒上下，同步等会把请求挂死，
 * 中途切走页面也拿不到进度。
 *
 * 路由注册走宿主的 connection 服务（`connection.fetch.register`）。它是 `dsh-web-app`
 * 组合包的一部分，精简 profile 里可能没有；拿不到就只打一行警告，面板显示「无数据」，
 * 绝不影响插件本体（工具与 MCP 网关）继续工作。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'
import type { MountResult } from './mcp.ts'
import type { Healer } from './heal.ts'
import type { Scheduler } from './scheduler.ts'
import { collectStatus } from './tools.ts'
import { buildProgress, readSnapshot, startBuild } from './workbench.ts'
import { readAiSettings, writeAiSettings } from './ai-settings.ts'

/** 与 client 侧同名相对路径。 */
export const STATUS_PATH = '/api/dsh-research-workbench/status'
export const SNAPSHOT_PATH = '/api/dsh-research-workbench/snapshot'
export const BUILD_PATH = '/api/dsh-research-workbench/build'
export const RECONNECT_PATH = '/api/dsh-research-workbench/reconnect'
export const AI_PATH = '/api/dsh-research-workbench/ai'

interface FetchRoute {
  path: string
  methods: readonly string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

interface ConnectionLike {
  fetch?: { register?: (route: FetchRoute) => () => void }
}

const TAG = '[research-workbench]'

const NO_STORE = { 'cache-control': 'no-store' }

export function mountPanel(
  ctx: Context,
  config: ResolvedConfig,
  mount: MountResult,
  healer: Healer,
  scheduler?: Scheduler,
): void {
  // connection 由 dsh-web-app 提供，激活晚于本插件；订阅式注入才能等到它。
  ctx.inject(['connection'], (inner) => {
    const connection = (inner as unknown as { get(key: string): ConnectionLike | undefined }).get('connection')
    const register = connection?.fetch?.register?.bind(connection.fetch)
    if (typeof register !== 'function') {
      console.warn(`${TAG} 宿主没有 connection.fetch.register，工作台面板取不到数（其余功能不受影响）`)
      return
    }

    const routes = [
      {
        path: STATUS_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (): Promise<Response> => {
          try {
            const value = await collectStatus(inner, config, mount, scheduler)
            // 打开面板本身就顺带做一轮自愈判定：不需要等看门狗的 20 秒节拍，
            // 也不依赖用户点「重新连接」——「重新打开就该自己连上」是默认预期。
            try { healer.tick() } catch (error) { console.warn(`${TAG} 自愈判定出错`, error) }
            return Response.json({ ok: true, value }, { headers: NO_STORE })
          } catch (error) {
            return fail(error)
          }
        },
      },
      {
        path: SNAPSHOT_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (): Promise<Response> => {
          try {
            return Response.json(
              { ok: true, value: readSnapshot(), build: buildProgress() },
              { headers: NO_STORE },
            )
          } catch (error) {
            return fail(error)
          }
        },
      },
      {
        path: BUILD_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (): Promise<Response> => {
          try {
            return Response.json({ ok: true, build: startBuild(inner, config) }, { headers: NO_STORE })
          } catch (error) {
            return fail(error)
          }
        },
      },
      {
        // 手动重连：mcp-client 放弃重试之后（reason='gave-up'），只有 restart 能救。
        // 串行重启未连接的网关，已连接的不动，几秒内页面就能看到它们逐个变绿。
        path: RECONNECT_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request: Request): Promise<Response> => {
          try {
            const body = await readJson(request)
            const only = typeof body.name === 'string' && body.name !== '' ? body.name : undefined
            const outcome = only === undefined ? await healer.reconnect() : await healer.reconnectOne(only)
            console.info(`${TAG} 手动重连：${outcome.restarted.join('、') || '无需重连'}`)
            return Response.json({ ok: true, value: outcome }, { headers: NO_STORE })
          } catch (error) {
            return fail(error)
          }
        },
      },
      {
        // AI 解读开关：GET 读，POST 改（只写传进来的那几项）。
        // 放在宿主侧而不是 localStorage——关了就该省掉模型调用，而不只是藏起卡片。
        path: AI_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async (request: Request): Promise<Response> => {
          try {
            if (request.method === 'GET') {
              return Response.json({ ok: true, value: readAiSettings() }, { headers: NO_STORE })
            }
            const body = await readJson(request)
            const value = writeAiSettings({
              morning: typeof body.morning === 'boolean' ? body.morning : undefined,
              report: typeof body.report === 'boolean' ? body.report : undefined,
            })
            console.info(`${TAG} AI 解读开关已更新：晨会 ${value.morning ? '开' : '关'}、研判报告 ${value.report ? '开' : '关'}`)
            return Response.json({ ok: true, value }, { headers: NO_STORE })
          } catch (error) {
            return fail(error)
          }
        },
      },
    ] satisfies FetchRoute[]

    for (const route of routes) {
      inner.effect(() => register(route), `research-workbench: panel route ${route.path}`)
    }

    console.info(`${TAG} 工作台面板已就绪：GET ${STATUS_PATH}、GET ${SNAPSHOT_PATH}、POST ${BUILD_PATH}、POST ${RECONNECT_PATH}`)
  })
}

/** 请求体是可选的，读不出来就当作「什么都没传」。 */
async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text()
    if (text.trim() === '') return {}
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function fail(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error)
  return Response.json({ ok: false, error: message }, { status: 500, headers: NO_STORE })
}
