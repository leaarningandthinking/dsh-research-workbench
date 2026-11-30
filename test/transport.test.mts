/**
 * transport 写法守卫的回归测试。
 *
 * 覆盖三层：
 *   1) normalizeTransport：驼峰/下划线/http 异名归一，未知值不瞎改
 *   2) scanTransportText / repairTransportText：YAML 与 JSON 两种形态、
 *      注释跳过、maxTransport 之类不误伤、引号保留
 *   3) inspectAndRepairTransport：落盘修正 + .bak 备份 + 幂等（二次跑无改动）
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  inspectAndRepairTransport,
  normalizeTransport,
  repairTransportText,
  resetTransportReport,
  scanTransportText,
  transportReport,
} from '../src/transport.ts'

// ---- 1) 归一 ----
assert.equal(normalizeTransport('streamableHttp'), 'streamable-http')
assert.equal(normalizeTransport('streamable_http'), 'streamable-http')
assert.equal(normalizeTransport('StreamableHTTP'), 'streamable-http')
assert.equal(normalizeTransport('streamable-http'), 'streamable-http')
assert.equal(normalizeTransport('http'), 'streamable-http')
assert.equal(normalizeTransport('https'), 'streamable-http')
assert.equal(normalizeTransport('stdio'), 'stdio')
// 认识不了的值不动它——宁可报出来，也不能瞎改
assert.equal(normalizeTransport('sse'), 'sse')
console.log('✓ 归一：驼峰/下划线/http 异名 → streamable-http，未知值原样')

// ---- 2) 扫描 ----
const yaml = [
  'servers:',
  '  a:',
  '    transport: streamableHttp',
  '  b:',
  '    transport: "streamable_http"',
  '  c:',
  "    transport: 'stdio'",
  '  d:',
  '    transport: streamable-http',
  '  e:',
  '    transport: sse',
  '  maxTransport: nope',
  '  # transport: streamableHttp 注释里的不修',
].join('\n')
const hits = scanTransportText(yaml)
assert.equal(hits.length, 3, `应命中 3 处：驼峰、下划线、sse，实得 ${JSON.stringify(hits)}`)
assert.deepEqual(hits.map(hit => hit.line), [3, 5, 11])
assert.equal(hits[0].to, 'streamable-http')
assert.equal(hits[2].to, null, 'sse 只报不改')

const json = '{ "transport": "streamableHttp" }'
const jsonHits = scanTransportText(json)
assert.equal(jsonHits.length, 1)
assert.equal(jsonHits[0].found, 'streamableHttp')
console.log('✓ 扫描：YAML/JSON 形态命中，注释与 maxTransport 不误伤')

// ---- 3) 修正（纯文本）----
const repaired = repairTransportText(yaml)
assert.equal(repaired.fixes.length, 2, '只改可归一的两处，sse 不动')
assert.ok(repaired.text.includes('transport: streamable-http'))
assert.ok(repaired.text.includes('transport: "streamable-http"'))
assert.ok(repaired.text.includes("transport: 'stdio'"), '规范值原样保留')
assert.ok(repaired.text.includes('transport: sse'), '未知值不改')
assert.ok(repaired.text.includes('# transport: streamableHttp'), '注释不改')
assert.ok(repaired.text.includes('maxTransport: nope'), '别的键不误伤')
console.log('✓ 修正：只改写法非法的值，引号/注释/其余内容不动')

// ---- 4) 落盘：备份 + 幂等 ----
const home = mkdtempSync(join(tmpdir(), 'rw-transport-'))
const profile = join(home, 'profiles', 'desktop')
mkdirSync(profile, { recursive: true })
const patch = join(profile, 'cordis.patch.yml')
const original = '- id: mcp\n  config:\n    servers:\n      x:\n        transport: streamableHttp\n        url: https://example.com/mcp\n'
writeFileSync(patch, original, 'utf8')

resetTransportReport()
const report = inspectAndRepairTransport(home)
assert.equal(report.fixes.length, 1)
assert.equal(report.fixes[0].from, 'streamableHttp')
assert.equal(report.fixes[0].to, 'streamable-http')
assert.equal(report.issues.length, 0)
assert.ok(readFileSync(patch, 'utf8').includes('transport: streamable-http'), '文件已修好')
assert.ok(existsSync(`${patch}.bak`), '应有 .bak 备份')
assert.equal(readFileSync(`${patch}.bak`, 'utf8'), original, '备份保留原文')
assert.equal(transportReport(), report, '报告存档供诊断引用')

// 幂等：再跑一遍不应重复改动、不应堆备份
const again = inspectAndRepairTransport(home)
assert.equal(again.fixes.length, 0, '二次扫描应无待修项')
assert.equal(readFileSync(`${patch}.bak`, 'utf8'), original, '备份不被覆盖')
console.log('✓ 落盘：自动修正 + .bak 备份 + 幂等')

console.log('transport 写法守卫全部通过')
