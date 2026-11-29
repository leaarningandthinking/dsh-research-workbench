/**
 * 工作台面板的数据出口。
 *
 * 面板是纯前端渲染，「这四个网关现在连上没有、key 绑了没、工具进来几个」这些事实
 * 只能在宿主进程里拿到。所以这里开一条只读路由，把 research_status 的同一份
 * 采集结果交给页面——页面不重新推断任何东西，避免两处口径分裂。
 *
 * 路由注册走宿主的 connection 服务（`connection.fetch.register`）。它是 `dsh-web-app`
 * 组合包的一部分，精简 profile 里可能没有；拿不到就只打一行警告，面板显示「无数据」，
 * 绝不影响插件本体（工具与 MCP 网关）继续工作。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'
import type { MountResult } from './mcp.ts'
import { collectStatus } from './tools.ts'

/** 与 client 侧 `api/dsh-research-workbench/status`（相对路径）对应。 */
export const STATUS_PATH = '/api/dsh-research-workbench/status'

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

export function mountPanel(ctx: Context, config: ResolvedConfig, mount: MountResult): void {
  // connection 由 dsh-web-app 提供，激活晚于本插件；订阅式注入才能等到它。
  ctx.inject(['connection'], (inner) => {
    const connection = (inner as unknown as { get(key: string): ConnectionLike | undefined }).get('connection')
    const register = connection?.fetch?.register?.bind(connection.fetch)
    if (typeof register !== 'function') {
      console.warn(`${TAG} 宿主没有 connection.fetch.register，工作台面板取不到数（其余功能不受影响）`)
      return
    }

    inner.effect(
      () => register({
        path: STATUS_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (): Promise<Response> => {
          try {
            const value = await collectStatus(inner, config, mount)
            return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return Response.json({ ok: false, error: message }, { status: 500 })
          }
        },
      }),
      'research-workbench: panel status route',
    )

    console.info(`${TAG} 工作台面板数据已就绪：GET ${STATUS_PATH}`)
  })
}
