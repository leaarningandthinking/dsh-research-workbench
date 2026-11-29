/**
 * 快照降级源：MCP 不可达时读本地快照，结果标记 stale。
 *
 * 这是旧系统最致命问题的解药——旧链路里「取数通道不通」等于「整条流水线死」，
 * 而这里它只是一个优先级更低的源。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { QuoteSource } from 'dsh-research-core'
import type { QuoteRow } from 'dsh-research-core/domain'

interface SnapshotFile {
  asOf: string
  /** 演示数据标记：true 时卡片必须显式提示「示例数据」 */
  demo?: boolean
  data: Record<string, Omit<QuoteRow, 'source' | 'stale'>>
}

export function createSnapshotSource(dir: string | URL = new URL('../snapshot/', import.meta.url)): QuoteSource {
  const base = typeof dir === 'string' ? dir : fileURLToPath(dir)

  return {
    name: 'snapshot',
    priority: 900,
    kind: 'fallback',
    async fetch(codes) {
      const raw = await readFile(join(base, 'quotes.json'), 'utf8')
      const file = JSON.parse(raw) as SnapshotFile
      const rows: QuoteRow[] = []
      for (const code of codes) {
        const row = file.data[code]
        if (!row) continue
        rows.push({ ...row, ts: row.ts ?? file.asOf, source: 'snapshot', stale: true })
      }
      if (rows.length === 0) {
        throw new Error(`快照中没有这些标的：${codes.join(', ')}`)
      }
      return rows
    },
  }
}
