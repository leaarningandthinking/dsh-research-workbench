/**
 * callOne 防御解包的回归测试。
 *
 * 换新电脑后第一轮生成报「读取自选股失败：Cannot read properties of undefined
 * (reading '0')」：网关未注册时 tools.execute 返回没有 results 的对象，
 * `batch.results[0]` 直接炸 TypeError，把真正的「网关没连上」盖住了。
 *
 * 跑法：node --experimental-strip-types test/workbench.test.mts
 */
import assert from 'node:assert/strict'
import { buildSnapshot } from '../src/workbench.ts'
import { resolveConfig } from '../src/config.ts'

const config = resolveConfig({})
const SIGNAL = new AbortController().signal

/** 只需要 tools.execute 的最小 ctx；buildSnapshot 在第一条调用失败就抛，用不到别的。 */
function ctxWithExecute(execute: (input: { calls: { name: string }[] }) => Promise<unknown>) {
  return {
    tools: { execute },
    get: () => undefined,
  }
}

/* ---- results 字段缺失（未注册网关的真实返回）：人话原因，不能是 TypeError ---- */
{
  const ctx = ctxWithExecute(async () => ({}))
  await assert.rejects(
    () => buildSnapshot(ctx as never, config, { signal: SIGNAL }),
    (error: Error) => {
      assert.match(error.message, /读取自选股失败/)
      assert.match(error.message, /没有返回结果/)
      assert.ok(!error.message.includes("reading '0'"), '不能再抛 TypeError')
      return true
    },
  )
}

/* ---- 空 results 数组：同样一句人话 ---- */
{
  const ctx = ctxWithExecute(async () => ({ results: [] }))
  await assert.rejects(
    () => buildSnapshot(ctx as never, config, { signal: SIGNAL }),
    (error: Error) => {
      assert.match(error.message, /读取自选股失败/)
      assert.match(error.message, /没有返回结果/)
      return true
    },
  )
}

/* ---- results 是 null 这种半残形状：也归一成「没有返回结果」 ---- */
{
  const ctx = ctxWithExecute(async () => ({ results: null }))
  await assert.rejects(
    () => buildSnapshot(ctx as never, config, { signal: SIGNAL }),
    (error: Error) => {
      assert.match(error.message, /没有返回结果/)
      return true
    },
  )
}

/* ---- 网关返回错误：原因要透传，别只说「网关返回错误」 ---- */
{
  const ctx = ctxWithExecute(async () => ({
    results: [{ callId: 'x', result: { isError: true, content: [{ text: '鉴权被拒 401' }] } }],
  }))
  await assert.rejects(
    () => buildSnapshot(ctx as never, config, { signal: SIGNAL }),
    (error: Error) => {
      assert.match(error.message, /读取自选股失败/)
      assert.match(error.message, /鉴权被拒 401/)
      return true
    },
  )
}

console.log('取数防御解包全部通过')
