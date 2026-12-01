/**
 * 密钥的「可公开显示」形态。
 *
 * 面板与状态接口只允许出现这两个短串，绝不出现完整密钥：
 *   - `tail`  尾号（最后 4 位）——给人对账：换了 key 到底生效没有，看一眼就知道；
 *   - `print` 指纹（SHA-256 前 8 位）——给机器对账：尾号偶然相同的两把 key 也能区分。
 *
 * 两者都不可反推原文（指纹是单向哈希），因此可以安全地写进返回值、页面与日志。
 */
import { createHash } from 'node:crypto'

export interface KeyFingerprint {
  /** 最后 4 位；空串表示没有密钥。 */
  tail: string
  /** SHA-256 前 8 位十六进制；空串表示没有密钥。 */
  print: string
}

export function keyFingerprint(value: string): KeyFingerprint {
  const trimmed = value.trim()
  if (trimmed === '') return { tail: '', print: '' }
  return {
    tail: trimmed.slice(-4),
    print: createHash('sha256').update(trimmed).digest('hex').slice(0, 8),
  }
}
