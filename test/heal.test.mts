/**
 * 自愈逻辑的回归测试。
 *
 * 这一块的失败模式很难靠手点复现：要等 mcp-client 把 10 次重连预算用完
 * （约 2.5 分钟），才会进入「永久放弃」——真机上复现一次的成本太高，
 * 所以把判定逻辑抽出来，用假 ctx + 假 manager 断言。
 *
 * 跑法：node --experimental-strip-types test/heal.test.mts
 */
import assert from 'node:assert/strict'
import { createHealer } from '../src/heal.ts'
import { type ResolvedConfig, resolveConfig } from '../src/config.ts'

interface FakeManager {
  restart(name: string): Promise<void>
  register(name: string, entry: unknown): () => void
  list(): { name: string; configured: boolean; status: { state: string } }[]
}

/**
 * 造一个只实现用到的那几个方法的 ctx。
 *
 * states 里有的名字算「已注册」，没有的算「未注册」——与 mcp-manager 的真实契约
 * 一致：restart 对未注册的名字必抛 unknown server，只有 register 能挂回去。
 */
function fakeCtx(states: Record<string, string>, calls: string[], options: { failRestart?: string; failRegister?: string } = {}) {
  const manager: FakeManager = {
    async restart(name: string) {
      calls.push(name)
      // 模拟失败：restart 抛错时不能被吞掉，也不能把其它网关卡住。
      if (options.failRestart === name) throw new Error('cleanup incomplete')
      if (!(name in states)) throw new Error('unknown server')
      states[name] = 'connecting'
    },
    register(name: string, _entry: unknown) {
      calls.push(`register:${name}`)
      if (options.failRegister === name) throw new Error('register failed')
      if (name in states) throw new Error('already registered')
      states[name] = 'connecting'
      return () => {}
    },
    list() {
      return Object.entries(states).map(([name, state]) => ({
        name,
        configured: true,
        status: { state },
      }))
    },
  }
  return {
    get(key: string) {
      return key === 'mcpManager' ? manager : undefined
    },
  }
}

const config: ResolvedConfig = resolveConfig({})
const names = config.servers.map(server => server.name)

/* ------------------------------------------------ 正常态：一律不碰 */

{
  const calls: string[] = []
  const states = Object.fromEntries(names.map(name => [name, 'connected']))
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 0, throttleMs: 0, watchMs: 1e9 })
  healer.tick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(calls, [], '四个网关都连着时不该重启任何一个')
  healer.stop()
}

{
  const calls: string[] = []
  // 等待密钥表示没绑 key，重启多少次都一样，属于「重启解决不了」。
  const states = Object.fromEntries(names.map(name => [name, 'waiting-credentials']))
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 0, throttleMs: 0, watchMs: 1e9 })
  healer.tick()
  healer.tick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(calls, [], '等密钥不算故障，不该触发自愈')
  healer.stop()
}

/* ------------------------------------------------ 卡住：要等够时间才动手 */

{
  const calls: string[] = []
  const states = Object.fromEntries(names.map(name => [name, 'connecting']))
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 60_000, throttleMs: 0, watchMs: 1e9 })
  // 第一次 tick 只记录起点，判定为「刚开始连，再等等」。
  healer.tick()
  healer.tick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(calls, [], '首连 2 秒内不该被判定为卡住')
  healer.stop()
}

{
  const calls: string[] = []
  const states = Object.fromEntries(names.map(name => [name, 'connecting']))
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 0, throttleMs: 0, watchMs: 1e9 })
  healer.tick() // 记起点
  healer.tick() // 已超过 stuckMs=0 → 重启
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(calls, names, '卡住的四台都要重启')
  healer.stop()
}

/* ------------------------------------------------ 已放弃：立刻重启，且不无限重试 */

{
  const calls: string[] = []
  const states = Object.fromEntries(names.map(name => [name, 'failed']))
  const ctx = fakeCtx(states, calls)
  // restart 后状态回到 connecting，下一轮 tick 会因为 stuckMs=0 再次判定卡住，
  // 正好用来验证「轮数上限」：maxRounds=2 时最多两轮，共 8 次 restart。
  const healer = createHealer(ctx as never, config, { stuckMs: 0, throttleMs: 0, maxRounds: 2, watchMs: 1e9 })
  for (let index = 0; index < 6; index += 1) {
    healer.tick()
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.equal(calls.length, names.length * 2, 'maxRounds=2：最多两轮，不能无限重启')
  healer.stop()
}

/* ------------------------------------------------ 单台失败不影响其它三台 */

{
  const calls: string[] = []
  const states: Record<string, string> = Object.fromEntries(names.map(name => [name, 'failed']))
  const broken = names[1]!
  const healer = createHealer(fakeCtx(states, calls, { failRestart: broken }) as never, config, {
    stuckMs: 0, throttleMs: 0, maxRounds: 1, watchMs: 1e9,
  })
  const outcome = await healer.reconnect()
  assert.deepEqual(outcome.restarted, names.filter(name => name !== broken), 'restart 抛错的那台不该让其它三台放弃')
  healer.stop()
}

/* ------------------------------------------------ 手动重连：跳过已连接/无密钥 */

{
  const calls: string[] = []
  const states: Record<string, string> = {
    [names[0]!]: 'connected',
    [names[1]!]: 'waiting-credentials',
    [names[2]!]: 'failed',
    [names[3]!]: 'reconnecting',
  }
  const healer = createHealer(fakeCtx(states, calls) as never, config, { watchMs: 1e9 })
  const outcome = await healer.reconnect()
  assert.deepEqual(outcome.restarted.sort(), [names[2]!, names[3]!].sort(), '只重启真正没连上的两台')
  assert.equal(outcome.unavailable, false)
  healer.stop()
}

/* ------------------------------------------------ 没有 mcp-manager：如实说做不了 */

{
  const healer = createHealer({ get: () => undefined } as never, config, { watchMs: 1e9 })
  const outcome = await healer.reconnect()
  assert.equal(outcome.unavailable, true, '精简 profile 没有 mcp-manager 时要报 unavailable，而不是假装成功')
  healer.stop()
}

/* ------------------------------------------------ stop 之后不再动作 */

{
  const calls: string[] = []
  const states = Object.fromEntries(names.map(name => [name, 'failed']))
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 0, throttleMs: 0, watchMs: 1e9 })
  healer.stop()
  healer.tick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(calls, [], 'stop() 之后不该再触发重启')
}

/* ------------------------------------------------ 未注册的网关：走 register 而不是 restart */

{
  const calls: string[] = []
  const states: Record<string, string> = Object.fromEntries(names.map(name => [name, 'connected']))
  const missing = names[0]!
  delete states[missing] // 新电脑场景：从未注册成功，restart 必抛 unknown server
  const healer = createHealer(fakeCtx(states, calls) as never, config, { watchMs: 1e9 })
  const outcome = await healer.reconnect()
  assert.deepEqual(outcome.restarted, [missing], '未注册的网关应重注册并算作已修复')
  assert.ok(calls.includes(`register:${missing}`), '未注册的网关应走 register 重挂载')
  assert.ok(!calls.includes(missing), '未注册的网关不该走 restart（会抛 unknown server）')
  healer.stop()
}

/* ------------------------------------------------ 看门狗同样把未注册的网关重注册 */

{
  const calls: string[] = []
  const states: Record<string, string> = Object.fromEntries(names.map(name => [name, 'connected']))
  const missing = names[2]!
  delete states[missing]
  const healer = createHealer(fakeCtx(states, calls) as never, config, { stuckMs: 0, throttleMs: 0, watchMs: 1e9 })
  healer.tick() // 记起点
  healer.tick() // 未注册且停在非连接态 → 重注册
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(calls.includes(`register:${missing}`), '看门狗应把未注册的网关重注册')
  healer.stop()
}

/* ------------------------------------------------ register 也失败：记 skipped，不连坐 */

{
  const calls: string[] = []
  const states: Record<string, string> = Object.fromEntries(names.map(name => [name, 'connected']))
  const missing = names[1]!
  delete states[missing]
  const healer = createHealer(fakeCtx(states, calls, { failRegister: missing }) as never, config, { watchMs: 1e9 })
  const outcome = await healer.reconnect()
  assert.deepEqual(outcome.restarted, [], 'register 失败不该算作已修复')
  assert.deepEqual(outcome.skipped, [missing], 'register 失败要记进 skipped')
  healer.stop()
}

console.log('自愈逻辑全部通过')
