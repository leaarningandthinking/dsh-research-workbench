/**
 * 定时自动取数：客户端开着的时候，按设定时段自动跑一轮工作台生成（全量）。
 *
 * 为什么是进程内定时器而不是系统 cron：
 *   取数必须走宿主的 tools.execute（密钥在 MCP 客户端手里），客户端不开根本取不了数；
 *   「客户端在运行的时候才更新」正是需求语义，进程内定时器是唯一合理形态。
 *
 * 计时方式：60 秒一次的「槽位检查」，而不是一条长 setTimeout——
 * 合盖休眠、系统改时间、面板改时段都会让长定时器失真；tick 模式下最多延迟一分钟触发。
 *
 * 补跑语义（与用户约定）：
 *   · 启动前错过的槽位不补（启动时把当天已过的槽标记为已完成）；
 *   · 启动后因休眠错过的槽补跑一次（多个槽同时过期也只跑一轮，全部记为已完成）；
 *   · 手动生成进行中时到点跳过本轮（复用 workbench 的单飞保护）。
 *
 * 用户自定义：面板「定时更新」→ POST /api/dsh-research-workbench/schedule，
 * 持久化在 $DSH_HOME/research-workbench/schedule.json，保存即生效、无需重启。
 * 优先级：schedule.json（用户显式改过）> cordis.patch.yml 的 refresh > 默认值。
 *
 * 仅工作日（weekdaysOnly，默认开）：周六日不跑。节假日表不接——节日跑一次无害，
 * 只是拿的还是上一个交易日的数据。
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ResolvedConfig, normalizeTimes } from './config.ts'
import { readStatus } from './mcp.ts'
import { dataDir, isBuilding, startBuild } from './workbench.ts'

const TAG = '[research-workbench]'
/** tick 周期。 */
const WATCH_MS = 60_000
const SCHEDULE_FILE = 'schedule.json'

/* ── 纯函数（单测覆盖这一层） ───────────────────────────────────────────── */

/** 周一~周五。 */
export function isWorkday(date: Date): boolean {
  const day = date.getDay()
  return day >= 1 && day <= 5
}

/** 本地日期键 'YYYY-MM-DD'，用于识别跨天。 */
export function dateKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 'HH:MM' → 当天分钟数。调用方保证格式（config 归一化过）。 */
export function slotMinutes(hm: string): number {
  const [h, m] = hm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/**
 * 到点且还没跑过的槽位（升序）。doneToday 里是当天已处理过的 'HH:MM'。
 * 「已处理」含跑过与按约定跳过——每个槽每天最多触发一次。
 */
export function pickDueSlots(
  times: readonly string[],
  now: Date,
  doneToday: ReadonlySet<string>,
): string[] {
  const nowMin = now.getHours() * 60 + now.getMinutes()
  return times.filter(t => slotMinutes(t) <= nowMin && !doneToday.has(t))
}

/**
 * 下一次自动取数的时刻（ISO 字符串）；关闭或找不到（不可能）时为 null。
 * 严格取「现在之后」的最近槽位，跨天循环上限 8 天（覆盖周末跳过）。
 */
export function nextRunAt(times: readonly string[], weekdaysOnly: boolean, now: Date): string | null {
  if (times.length === 0) return null
  for (let day = 0; day <= 7; day++) {
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day)
    if (weekdaysOnly && !isWorkday(base)) continue
    for (const t of times) {
      const at = new Date(
        base.getFullYear(), base.getMonth(), base.getDate(),
        Math.floor(slotMinutes(t) / 60), slotMinutes(t) % 60, 0, 0,
      )
      if (at.getTime() > now.getTime()) return at.toISOString()
    }
  }
  return null
}

/* ── 设置持久化 ─────────────────────────────────────────────────────────── */

export interface PersistedSettings {
  times: string[]
  weekdaysOnly: boolean
}

function readSettingsFile(): PersistedSettings | null {
  try {
    const text = readFileSync(join(dataDir(), SCHEDULE_FILE), 'utf8')
    const value = JSON.parse(text) as { times?: unknown; weekdaysOnly?: unknown }
    const normalized = normalizeTimes(value?.times)
    if (!normalized.ok) return null
    return {
      times: normalized.times,
      weekdaysOnly: typeof value?.weekdaysOnly === 'boolean' ? value.weekdaysOnly : true,
    }
  } catch {
    return null
  }
}

function writeSettingsFile(settings: PersistedSettings): void {
  try {
    const dir = dataDir()
    mkdirSync(dir, { recursive: true })
    const target = join(dir, SCHEDULE_FILE)
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ version: 1, ...settings }), { mode: 0o600 })
    renameSync(temp, target)
  } catch (error) {
    console.warn(`${TAG} 定时设置写盘失败（本次会话内仍然生效）：${messageOf(error)}`)
    try {
      unlinkSync(join(dataDir(), `${SCHEDULE_FILE}.${process.pid}.tmp`))
    } catch {
      /* 清不掉就算了 */
    }
  }
}

/* ── 调度器 ─────────────────────────────────────────────────────────────── */

export interface SchedulerState {
  /** 有至少一个时段。 */
  enabled: boolean
  times: string[]
  weekdaysOnly: boolean
  /** user = 面板改过（schedule.json）/ config = patch 显式配置 / default = 内置默认。 */
  source: 'user' | 'config' | 'default'
  lastRunAt: string | null
  lastRunSlot: string | null
  /** '已触发' / '跳过：…' / '触发失败：…' */
  lastRunResult: string | null
  nextRunAt: string | null
}

export interface Scheduler {
  readonly active: boolean
  state(): SchedulerState
  /** 面板保存：立即生效并持久化。 */
  setSettings(input: PersistedSettings): SchedulerState
  /** 立即做一轮槽位判定（测试用；正常走 tick 定时器）。 */
  tick(): void
  stop(): void
}

/** 阈值可覆盖：单测不需要真等 60 秒。 */
export interface SchedulerOptions {
  watchMs?: number
}

/**
 * 四个网关是否全部连上。
 *
 * 到点时网关没就绪（启动中、断网、没绑 key）就别触发生成——否则必失败，
 * 还会在面板留一条「上次生成失败」的红条，让人以为数据坏了。
 * 与「手动生成进行中」同样的跳过语义：槽位记为已处理，等下一时段。
 */
function gatewaysReady(ctx: Context, config: ResolvedConfig): boolean {
  return config.servers.every(server => {
    const status = readStatus(ctx, server.name)
    return status?.state === 'ready' || status?.state === 'connected'
  })
}

export function createScheduler(ctx: Context, config: ResolvedConfig, options: SchedulerOptions = {}): Scheduler {
  const watchMs = options.watchMs ?? WATCH_MS

  const persisted = readSettingsFile()
  let settings: PersistedSettings & { source: 'user' | 'config' | 'default' } = persisted
    ? { ...persisted, source: 'user' }
    : {
      times: config.refresh.times,
      weekdaysOnly: config.refresh.weekdaysOnly,
      source: config.refresh.provided ? 'config' : 'default',
    }

  /** 当天已处理槽位（'HH:MM'）。跨天清零。 */
  let todayKey = dateKey(new Date())
  let doneToday = new Set<string>()
  let lastRunAt: string | null = null
  let lastRunSlot: string | null = null
  let lastRunResult: string | null = null
  let active = true
  let timer: ReturnType<typeof setInterval> | undefined

  /**
   * 启动/改设置时的水位：这一刻之前错过的槽不补。
   * 这就是「客户端没开着的时段不补跑」的实现——没有跨进程状态，靠启动时刻定水位。
   */
  function markPassed(now: Date): void {
    const nowMin = now.getHours() * 60 + now.getMinutes()
    for (const t of settings.times) {
      if (slotMinutes(t) <= nowMin) doneToday.add(t)
    }
  }
  markPassed(new Date())

  function state(): SchedulerState {
    return {
      enabled: settings.times.length > 0,
      times: [...settings.times],
      weekdaysOnly: settings.weekdaysOnly,
      source: settings.source,
      lastRunAt,
      lastRunSlot,
      lastRunResult,
      nextRunAt: nextRunAt(settings.times, settings.weekdaysOnly, new Date()),
    }
  }

  function tick(): void {
    if (!active) return
    const now = new Date()
    const key = dateKey(now)
    if (key !== todayKey) {
      todayKey = key
      doneToday = new Set()
    }
    if (settings.times.length === 0) return
    if (settings.weekdaysOnly && !isWorkday(now)) return

    const due = pickDueSlots(settings.times, now, doneToday)
    if (due.length === 0) return
    // 先记账再触发：tick 与触发之间哪怕有重入，同一槽位也只会触发一次。
    for (const slot of due) doneToday.add(slot)
    const slot = due[due.length - 1] ?? ''

    if (isBuilding()) {
      lastRunAt = now.toISOString()
      lastRunSlot = slot
      lastRunResult = '跳过：手动生成进行中'
      console.info(`${TAG} 定时取数到点（${due.join('、')}），手动生成进行中，本轮跳过`)
      return
    }

    if (!gatewaysReady(ctx, config)) {
      lastRunAt = now.toISOString()
      lastRunSlot = slot
      lastRunResult = '跳过：网关未就绪'
      console.info(`${TAG} 定时取数到点（${due.join('、')}），网关未就绪，本轮跳过（连上后可手动生成，或等下一时段）`)
      return
    }

    lastRunAt = now.toISOString()
    lastRunSlot = slot
    lastRunResult = '已触发'
    console.info(`${TAG} 定时取数触发（${due.join('、')}）`)
    try {
      startBuild(ctx, config)
    } catch (error) {
      lastRunResult = `触发失败：${messageOf(error)}`
      console.warn(`${TAG} 定时取数触发失败：${messageOf(error)}`)
    }
  }

  function setSettings(input: PersistedSettings): SchedulerState {
    settings = { times: [...input.times], weekdaysOnly: input.weekdaysOnly, source: 'user' }
    writeSettingsFile({ times: input.times, weekdaysOnly: input.weekdaysOnly })
    // 与启动同一语义：改配置这一刻之前错过的点不补——
    // 否则「加个 08:00 保存」会在上午十点立刻触发一轮，吓人一跳。
    markPassed(new Date())
    console.info(
      `${TAG} 定时设置已更新：${settings.times.length > 0 ? settings.times.join('、') : '已关闭'}`
      + `${settings.weekdaysOnly ? '（仅工作日）' : '（含周末）'}，立即生效`,
    )
    return state()
  }

  if (typeof setInterval === 'function') {
    timer = setInterval(() => {
      try { tick() } catch (error) { console.warn(`${TAG} 定时判定出错`, error) }
    }, watchMs)
    timer.unref?.()
  }

  return {
    get active() { return active },
    state,
    setSettings,
    tick,
    stop() {
      active = false
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
  }
}

/* ── 设置路由（面板「定时更新」保存） ───────────────────────────────────── */

/** 与 client 侧 `api/dsh-research-workbench/schedule`（相对路径）对应。 */
export const SCHEDULE_PATH = '/api/dsh-research-workbench/schedule'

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
 * 注册 `POST /api/dsh-research-workbench/schedule`。
 * 与 panel/key 路由同样订阅 `connection`：缺席时只警告，不影响定时器本体。
 */
export function mountScheduleRoute(ctx: Context, scheduler: Scheduler): void {
  ctx.inject(['connection'], (inner) => {
    const connection = (inner as unknown as { get(key: string): ConnectionLike | undefined }).get('connection')
    const register = connection?.fetch?.register?.bind(connection.fetch)
    if (typeof register !== 'function') {
      console.warn(`${TAG} 宿主没有 connection.fetch.register，面板里无法改定时时段（可用 cordis.patch.yml 的 refresh 配置）`)
      return
    }

    inner.effect(
      () => register({
        path: SCHEDULE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request: Request) => handleSchedule(request, scheduler),
      }),
      'research-workbench: schedule route',
    )

    console.info(`${TAG} 定时设置通道已就绪：POST ${SCHEDULE_PATH}`)
  })
}

async function handleSchedule(request: Request, scheduler: Scheduler): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ ok: false, error: '只接受 POST' }, 405, { allow: 'POST' })
  }

  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return json({ ok: false, error: '请求体必须是 JSON' }, 400)
  }

  const body = typeof payload === 'object' && payload !== null
    ? (payload as { times?: unknown; weekdaysOnly?: unknown })
    : {}

  if (body.times === undefined) {
    return json({ ok: false, error: '请求体缺少 times 字段（数组，例如 ["09:30", "12:00"]；传 [] 表示关闭自动更新）' }, 400)
  }
  const normalized = normalizeTimes(body.times)
  if (!normalized.ok) return json({ ok: false, error: normalized.error }, 400)

  let weekdaysOnly = scheduler.state().weekdaysOnly
  if (body.weekdaysOnly !== undefined) {
    if (typeof body.weekdaysOnly !== 'boolean') {
      return json({ ok: false, error: 'weekdaysOnly 必须是布尔值' }, 400)
    }
    weekdaysOnly = body.weekdaysOnly
  }

  const value = scheduler.setSettings({ times: normalized.times, weekdaysOnly })
  return json({ ok: true, value })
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
