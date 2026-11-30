/**
 * 网关自愈：把「重启客户端后不自动连」这件事从用户手里收回来。
 *
 * 为什么需要它（真机实测出来的两条）：
 *
 *   1) 面板只在生成任务运行时轮询。启动瞬间四个网关还在 connecting，
 *      面板拉一次状态就定格在「连接中 / 0 个工具」，后端两秒后连上了，
 *      界面却永远不会自己更新 —— 看起来就是「重开客户端不会自动连」。
 *      这一条由前端轮询解决（client 侧改了），但它还留了个尾巴：
 *      如果连接真的失败了，谁来发起重试？
 *
 *   2) mcp-client 的重连预算是有限的：默认 10 次、退避上限 30s，
 *      大约覆盖 2.5 分钟。超出后状态变成 failed(reason='gave-up')，
 *      并且**不再自动重试**，只有 `restart(name)` 或重启宿主才能恢复。
 *      桌面端启动时如果代理还没起来、或者网关短暂 502，就会正好掉进这个坑。
 *
 * 所以这里做一个看门狗：每 20 秒读一次各网关的运行时状态（只读 manager.list()，
 * 不打网络），发现「卡住」或「已放弃」就在后台重启那几台。
 *
 * 三道刹车，避免无网络时打成死循环：
 *   - 单台「连接中」超过 20 秒才算卡住（首连通常 1～3 秒）；
 *   - 两轮自愈之间至少隔 30 秒；
 *   - 连续 3 轮没连上就停手，等下一轮有网关连上后再重置计数。
 *
 * 只重启「该连而没连上」的网关：已连接的一律不碰（重启会短暂摘掉工具），
 * 等待密钥/已禁用的也不碰（重启解决不了）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'
import { activeDirect } from './direct.ts'
import { type McpStatus, type McpManagerLike, readStatus, registeredNames, reconnectServer } from './mcp.ts'

/** 单台网关停在非连接态多久算卡住。 */
const STUCK_MS = 20_000
/** 两轮自愈之间的最小间隔。 */
const THROTTLE_MS = 30_000
/** 连续自愈轮数上限。 */
const MAX_ROUNDS = 3
/**
 * 停手多久之后把配额还回去。
 *
 * 没有这一条的话，连不上 3 轮之后 `rounds` 永远不会归零——用户开着页面等网络恢复，
 * 或者笔记本合盖再打开，都再也等不到一次重试。五分钟是很保守的间隔：
 * 真断网时每 5 分钟试 3 轮，既不会打爆日志，也不会让人以为「它彻底坏了」。
 */
const RESET_MS = 5 * 60_000
/** 看门狗周期。 */
const WATCH_MS = 20_000

/** 连上且可用。 */
function isUp(status: McpStatus | undefined): boolean {
  return status?.state === 'ready' || status?.state === 'connected'
}

/** 重启解决不了的状态：没密钥、被禁用。 */
function isHopeless(status: McpStatus | undefined): boolean {
  return status?.state === 'waiting-credentials'
    || status?.state === 'waiting-credential'
    || status?.state === 'disabled'
}

export interface HealOutcome {
  /** 已排上重启（已注册）或重注册（未注册）的网关。 */
  restarted: string[]
  /** 有意跳过的网关（已连接 / 没密钥 / 已禁用）。 */
  skipped: string[]
  /** true 表示当前 profile 没有 mcp-manager，重启做不了。 */
  unavailable: boolean
}

export interface Healer {
  /** 看门狗是否仍在工作（单测与日志用）。 */
  readonly active: boolean
  /** 手动重连全部未连接的网关，串行执行。 */
  reconnect(): Promise<HealOutcome>
  /** 手动重连指定网关。 */
  reconnectOne(name: string): Promise<HealOutcome>
  /** 立即做一轮自愈判定（面板路由顺带调用，不必等看门狗）。 */
  tick(): void
  /** 停止看门狗。 */
  stop(): void
}

interface ManagerWithRestart extends McpManagerLike {
  restart?(name: string): Promise<void>
}

const TAG = '[research-workbench]'

/** 阈值可覆盖：单测不需要真等 20 秒。 */
export interface HealOptions {
  stuckMs?: number
  throttleMs?: number
  maxRounds?: number
  resetMs?: number
  watchMs?: number
}

export function createHealer(ctx: Context, config: ResolvedConfig, options: HealOptions = {}): Healer {
  const stuckMs = options.stuckMs ?? STUCK_MS
  const throttleMs = options.throttleMs ?? THROTTLE_MS
  const maxRounds = options.maxRounds ?? MAX_ROUNDS
  const resetMs = options.resetMs ?? RESET_MS
  const watchMs = options.watchMs ?? WATCH_MS

  /** 每台网关进入「非连接态」的时刻，用来判断是不是卡住了。 */
  const since = new Map<string, number>()
  let lastRound = 0
  let rounds = 0
  let busy = false
  let active = true
  let timer: ReturnType<typeof setInterval> | undefined

  const manager = (): ManagerWithRestart | undefined => ctx.get('mcpManager') as ManagerWithRestart | undefined

  const statusOf = (name: string): McpStatus | undefined => readStatus(ctx, name)

  async function restartNames(names: string[]): Promise<HealOutcome> {
    const target = manager()
    if (!target || (typeof target.restart !== 'function' && typeof target.register !== 'function')) {
      // 宿主没有 mcp-manager（版本差异 / 该行未激活）：走内置直连通道重连。
      // 此时「重启宿主」是无效建议——直连根本不经过宿主。
      const direct = activeDirect()
      if (direct === null) return { restarted: [], skipped: names, unavailable: true }
      const restarted: string[] = []
      const skipped: string[] = []
      for (const name of names) {
        try {
          await direct.reconnect(name)
          restarted.push(name)
          since.set(name, Date.now())
        } catch (error) {
          skipped.push(name)
          console.warn(`${TAG} 直连重连 ${name} 失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return { restarted, skipped, unavailable: false }
    }
    // 名单查一次：未注册的网关 restart 必抛 unknown server，走 register 重挂载。
    const known = registeredNames(target)
    const restarted: string[] = []
    const skipped: string[] = []
    for (const name of names) {
      try {
        await reconnectServer(target, config, name, known)
        restarted.push(name)
        since.set(name, Date.now())
      } catch (error) {
        skipped.push(name)
        console.warn(`${TAG} 重连 ${name} 失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { restarted, skipped, unavailable: false }
  }

  /** 判定这一轮该重启哪些网关；返回空数组表示不动。 */
  function pick(): string[] {
    const now = Date.now()
    const broken: string[] = []
    for (const server of config.servers) {
      const status = statusOf(server.name)
      if (isUp(status) || isHopeless(status)) {
        since.delete(server.name)
        continue
      }
      const startedAt = since.get(server.name)
      if (startedAt === undefined) {
        since.set(server.name, now)
        continue
      }
      // 明确失败（含 gave-up）立刻重启；还挂在 connecting 的要等够时间。
      if (status?.state === 'failed' || now - startedAt >= stuckMs) broken.push(server.name)
    }
    return broken
  }

  function tick(): void {
    if (!active || busy) return
    const target = manager()
    if (!target) return

    const broken = pick()
    // 有任何一台连上就把配额还回去——说明网络是通的，不需要继续刹车。
    if (config.servers.some(server => isUp(statusOf(server.name)))) rounds = 0
    // 停手够久了再给一轮：网络恢复、代理起来这类情况，用户不应该需要重启客户端。
    if (rounds >= maxRounds && Date.now() - lastRound >= resetMs) {
      rounds = 0
      console.info(`${TAG} 自愈配额已恢复（距上轮 ${Math.round((Date.now() - lastRound) / 60000)} 分钟）`)
    }
    if (broken.length === 0 || rounds >= maxRounds) return
    if (Date.now() - lastRound < throttleMs) return

    rounds += 1
    lastRound = Date.now()
    busy = true
    console.info(`${TAG} 自愈：重启 ${broken.join('、')}（第 ${rounds}/${maxRounds} 轮）`)
    void restartNames(broken).finally(() => { busy = false })
  }

  async function reconnect(): Promise<HealOutcome> {
    const names = config.servers
      .filter(server => !isUp(statusOf(server.name)) && !isHopeless(statusOf(server.name)))
      .map(server => server.name)
    if (names.length === 0) return { restarted: [], skipped: [], unavailable: false }
    rounds = 0
    lastRound = Date.now()
    const outcome = await restartNames(names)
    if (!outcome.unavailable) rounds = 1
    return outcome
  }

  async function reconnectOne(name: string): Promise<HealOutcome> {
    const status = statusOf(name)
    if (isUp(status) || isHopeless(status)) {
      return { restarted: [], skipped: [name], unavailable: false }
    }
    rounds = 0
    lastRound = Date.now()
    const outcome = await restartNames([name])
    if (!outcome.unavailable) rounds = 1
    return outcome
  }

  // 看门狗：不 inject mcpManager —— 精简组合里没有它，硬依赖会让插件起不来。
  // 拿不到 manager 时 tick 里直接返回，等它出现后下一次 tick 自然生效。
  if (typeof setInterval === 'function') {
    timer = setInterval(() => { try { tick() } catch (error) { console.warn(`${TAG} 自愈判定出错`, error) } }, watchMs)
    timer.unref?.()
  }

  return {
    get active() { return active },
    reconnect,
    reconnectOne,
    tick,
    stop() {
      active = false
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
  }
}
