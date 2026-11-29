/**
 * research-core —— 服务定义包（Service）。
 *
 * 只暴露能力契约，不含任何取数实现：具体数据由 dsh-research-data 注册的
 * QuoteSource 提供。这样换数据源、换 UI 都不需要改上层。
 *
 * 【版本敏感点】本文件内所有对 storage 的调用集中在 #table() 与 refreshQuotes()，
 * 若 KvTable 的方法签名变化，改这两处即可。
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  researchDomain,
  type MorningRow,
  type QuoteRow,
  type RunRow,
  type VerdictRow,
  type WatchlistRow,
} from './domain.ts'

export const name = 'research-core'
export const inject = ['storageDomain']

export class ResearchError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ResearchError'
  }
}

/** 行情源契约：live + fallback 都由 data 包注册，core 只负责按优先级调度 */
export interface QuoteSource {
  readonly name: string
  /** 越小越优先 */
  readonly priority: number
  /** fallback 源命中的结果会被标记 stale */
  readonly kind: 'live' | 'fallback'
  fetch(codes: string[]): Promise<QuoteRow[]>
}

export interface RefreshResult {
  source: string
  stale: boolean
  rows: QuoteRow[]
  /** 失败但被跳过的源，用于台账与卡片提示 */
  failures: Array<{ source: string; reason: string }>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    research: ResearchService
  }
}

export default class ResearchService extends Service {
  static inject = ['storageDomain']

  #domain: Domain<typeof researchDomain> | undefined
  #ready: Promise<void>
  #sources: QuoteSource[] = []

  constructor(ctx: Context) {
    super(ctx, 'research')

    let resolveReady!: () => void
    let rejectReady!: (error: unknown) => void
    this.#ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })

    ctx.effect(() => {
      let alive = true
      void (async () => {
        try {
          this.#domain = await ctx.storageDomain.open(researchDomain)
          if (alive) resolveReady()
        } catch (error) {
          rejectReady(error)
        }
      })()

      return async () => {
        alive = false
        await this.#domain?.close()
      }
    })
  }

  async #db() {
    await this.#ready
    if (!this.#domain) {
      throw new ResearchError('DOMAIN_UNAVAILABLE', 'research 领域未打开')
    }
    return this.#domain
  }

  /* ---------------- 数据源注册 ---------------- */

  registerSource(source: QuoteSource): () => void {
    this.#sources = [...this.#sources.filter(item => item !== source), source].sort(
      (a, b) => a.priority - b.priority,
    )
    return () => {
      this.#sources = this.#sources.filter(item => item !== source)
    }
  }

  listSources(): string[] {
    return this.#sources.map(source => source.name)
  }

  /* ---------------- 行情 ---------------- */

  /**
   * 按优先级逐个尝试数据源，第一个成功即返回。
   * 关键：单源失败不抛出，只有在「所有源都失败」时才失败——避免旧系统
   * 「一个通道挂掉整条链路死掉」的问题。
   */
  async refreshQuotes(codes: string[]): Promise<RefreshResult> {
    const db = await this.#db()
    const wanted = [...new Set(codes.map(code => code.trim().toUpperCase()).filter(Boolean))]
    if (wanted.length === 0) {
      throw new ResearchError('EMPTY_CODES', 'codes 为空')
    }

    const failures: Array<{ source: string; reason: string }> = []
    const table = db.table('quotes')

    for (const source of this.#sources) {
      try {
        const rows = await source.fetch(wanted)
        if (rows.length === 0) {
          failures.push({ source: source.name, reason: '返回空结果' })
          continue
        }
        const stale = source.kind === 'fallback'
        for (const row of rows) {
          await table.put(row.code, { ...row, source: source.name, stale })
        }
        return { source: source.name, stale, rows, failures }
      } catch (error) {
        failures.push({ source: source.name, reason: messageOf(error) })
      }
    }

    throw new ResearchError(
      'ALL_SOURCES_FAILED',
      `所有行情源均失败：${failures.map(item => `${item.source}=${item.reason}`).join('; ')}`,
    )
  }

  async getQuote(code: string): Promise<QuoteRow | undefined> {
    const db = await this.#db()
    return db.table('quotes').get(code.trim().toUpperCase())
  }

  /* ---------------- 自选股 ---------------- */

  async listWatchlist(): Promise<WatchlistRow[]> {
    const db = await this.#db()
    return [...db.table('watchlist').entries()].map(([, row]) => row).filter(row => row.enabled)
  }

  async upsertWatch(row: WatchlistRow): Promise<void> {
    const db = await this.#db()
    await db.table('watchlist').put(row.code, row)
  }

  /* ---------------- 研判 / 晨会 ---------------- */

  async latestVerdict(code: string): Promise<VerdictRow | undefined> {
    const db = await this.#db()
    const rows = [...db.table('verdicts').entries()]
      .map(([, row]) => row)
      .filter(row => row.code === code)
      .sort((a, b) => b.date.localeCompare(a.date))
    return rows[0]
  }

  async putVerdict(row: VerdictRow): Promise<void> {
    const db = await this.#db()
    await db.table('verdicts').put(row.id, row)
  }

  async morningDigest(date: string): Promise<MorningRow[]> {
    const db = await this.#db()
    return [...db.table('morning').entries()].map(([, row]) => row).filter(row => row.date === date)
  }

  /* ---------------- 台账 ---------------- */

  async recordRun(row: RunRow): Promise<void> {
    const db = await this.#db()
    await db.table('runs').put(row.id, row)
  }

  async recentRuns(limit = 10): Promise<RunRow[]> {
    const db = await this.#db()
    return [...db.table('runs').entries()]
      .map(([, row]) => row)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
  }
}
