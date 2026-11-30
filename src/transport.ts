/**
 * transport 写法守卫。
 *
 * 真机踩出来的坑：DSH 的 mcp-manager / mcp-client 对 transport 做**精确字面量**
 * 校验（`z.const("streamable-http")` / `z.union(["stdio", "streamable-http"])`），
 * 没有别名、没有驼峰归一化——写成 `streamableHttp`（Cherry Studio 等客户端的
 * 习惯写法）或 `StreamableHTTP`（SDK 类名写法）会在**组合加载时把整行拒绝**，
 * 表现为「缺少 mcp-manager」或某个 MCP 行整个消失，报错还看不出是拼写问题。
 *
 * 这里做三件事：
 *   1) normalizeTransport：把已知异名归一到规范值（stdio / streamable-http）；
 *   2) 扫描 profile 的组合文件（cordis.yml / cordis.patch.yml / settings.yaml），
 *      找出写法非法的 transport 条目；
 *   3) 自动修正为规范写法（原文件备份为 .bak，不覆盖已有备份），并在
 *      research_status / 面板的诊断里如实报告改了什么、重启后生效。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** 规范值。DSH 的 schema 只认这两个，别名全部归一到这里。 */
export const CANONICAL_TRANSPORT = ['streamable-http', 'stdio'] as const

/**
 * 异名归一：大小写与下划线先归一，再查表。
 * `streamableHttp` / `streamable_http` / `StreamableHTTP` / `http` / `https`
 * 都归到 `streamable-http`；不认识的值原样返回（由扫描层报「不认识」）。
 */
export function normalizeTransport(value: string): string {
  const key = value.trim().toLowerCase().replace(/_/g, '-')
  const table: Record<string, string> = {
    'streamable-http': 'streamable-http',
    streamablehttp: 'streamable-http',
    http: 'streamable-http',
    https: 'streamable-http',
    stdio: 'stdio',
  }
  return table[key] ?? value.trim()
}

/**
 * 一行里 `transport` 赋值的匹配：兼容 YAML（`transport: x` / `transport: "x"`）
 * 与 JSON（`"transport": "x"`）两种写法。捕获：前缀、引号、值。
 */
const TRANSPORT_ASSIGN = /(\btransport\b['"]?\s*[:=]\s*)(['"]?)([A-Za-z0-9_/-]+)\2/gi

export interface ScanHit {
  /** 1 起的行号。 */
  line: number
  /** 配置里实际写的值。 */
  found: string
  /** 可自动修正时的目标值；null 表示不认识、只能报不能改。 */
  to: string | null
  hint: string
}

/** 扫描一段文本里的 transport 写法问题（纯函数，不落盘）。 */
export function scanTransportText(text: string): ScanHit[] {
  const hits: ScanHit[] = []
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^\s*#/.test(line)) continue // 注释里的示例不修也不报
    TRANSPORT_ASSIGN.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = TRANSPORT_ASSIGN.exec(line)) !== null) {
      const found = match[3] ?? ''
      const normalized = normalizeTransport(found)
      if (normalized !== found) {
        hits.push({
          line: index + 1,
          found,
          to: normalized,
          hint: `写法不合法，应改成「${normalized}」`,
        })
      } else if (!(CANONICAL_TRANSPORT as readonly string[]).includes(found)) {
        hits.push({
          line: index + 1,
          found,
          to: null,
          hint: `不认识的 transport；DSH 只认 ${CANONICAL_TRANSPORT.join(' / ')}（短横线写法）`,
        })
      }
    }
  }
  return hits
}

/** 把可修正的写法改成规范值；返回新文本与改动清单。 */
export function repairTransportText(text: string): { text: string; fixes: { line: number; from: string; to: string }[] } {
  const fixes: { line: number; from: string; to: string }[] = []
  const lines = text.split(/\r?\n/)
  const out = lines.map((line, index) => {
    if (/^\s*#/.test(line)) return line
    TRANSPORT_ASSIGN.lastIndex = 0
    return line.replace(TRANSPORT_ASSIGN, (whole, prefix: string, quote: string, value: string) => {
      const normalized = normalizeTransport(value)
      if (normalized === value) return whole
      fixes.push({ line: index + 1, from: value, to: normalized })
      return `${prefix}${quote}${normalized}${quote}`
    })
  })
  return { text: out.join('\n'), fixes }
}

export interface TransportFix {
  file: string
  line: number
  from: string
  to: string
}

export interface TransportIssue {
  file: string
  line: number
  found: string
  hint: string
}

export interface TransportReport {
  scanned: string[]
  /** 已自动修正的写法。 */
  fixes: TransportFix[]
  /** 检出但没法自动改的（不认识的值），只能报。 */
  issues: TransportIssue[]
}

/** DSH 家目录：与 workbench 的 dataDir 同一口径（DSH_HOME 可覆盖）。 */
export function harnessHome(): string {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/** 候选组合文件：harness 根与每个 profile 目录下的组合/设置文件。 */
function candidateFiles(home: string): string[] {
  const names = ['cordis.yml', 'cordis.patch.yml', 'settings.yaml']
  const dirs = [home]
  const profiles = join(home, 'profiles')
  if (existsSync(profiles)) {
    for (const entry of readdirSync(profiles)) {
      const dir = join(profiles, entry)
      try {
        if (existsSync(join(dir, 'cordis.yml')) || existsSync(join(dir, 'cordis.patch.yml'))) dirs.push(dir)
      } catch {
        // 目录读不了就跳过，守卫不能因为权限问题把插件搞挂
      }
    }
  }
  const files: string[] = []
  for (const dir of dirs) {
    for (const name of names) {
      const file = join(dir, name)
      if (existsSync(file)) files.push(file)
    }
  }
  return files
}

let lastReport: TransportReport | null = null

/**
 * 扫描并**自动修正**所有组合文件里的 transport 写法（原文件备份 .bak，已有备份不覆盖）。
 * apply() 启动时调用一次；报告存下来供 research_status / 面板诊断引用。
 */
export function inspectAndRepairTransport(home: string = harnessHome()): TransportReport {
  const report: TransportReport = { scanned: [], fixes: [], issues: [] }
  for (const file of candidateFiles(home)) {
    report.scanned.push(file)
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const hits = scanTransportText(text)
    if (hits.length === 0) continue
    for (const hit of hits) {
      if (hit.to === null) {
        report.issues.push({ file, line: hit.line, found: hit.found, hint: hit.hint })
      }
    }
    const repaired = repairTransportText(text)
    if (repaired.fixes.length === 0) continue
    const backup = `${file}.bak`
    try {
      if (!existsSync(backup)) writeFileSync(backup, text, 'utf8')
      writeFileSync(file, repaired.text, 'utf8')
      for (const fix of repaired.fixes) {
        report.fixes.push({ file, line: fix.line, from: fix.from, to: fix.to })
      }
    } catch {
      // 写不动就只报不改，绝不因为守卫把插件搞挂
    }
  }
  lastReport = report
  return report
}

/** 最近一次 inspectAndRepairTransport 的报告；没跑过为 null。 */
export function transportReport(): TransportReport | null {
  return lastReport
}

/** 测试用：清掉模块里记住的报告。 */
export function resetTransportReport(): void {
  lastReport = null
}

/** 报告里文件的展示名（路径太长时只留文件名）。 */
export function shortFile(file: string): string {
  return basename(file)
}
