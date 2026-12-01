/**
 * 冒烟测试：不启动 DSH，用最小假 ctx 验证四件事
 *   1) 默认配置就注册出四个网关，路径与用途对得上
 *   2) header 是 `${credential:REF}` 模板 + 头名 apiKey + 裸 key（无 Bearer），且产物里无明文密钥
 *   3) 网关根地址归一（粘了 /market 也能纠正）
 *   4) research_status 在全通 / 未绑密钥 / 部分网关失败 三种情况下的判断
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../dist/index.js'

// 快照与 transport 写法守卫都以 DSH_HOME 为根；冒烟必须隔离到临时目录，
// 既保证 todo 断言确定，也绝不扫描/改动真实 profile 的组合文件。
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-smoke-'))

const fixture = code => JSON.parse(fs.readFileSync(new URL(`../test/fixtures/${code}.json`, import.meta.url), 'utf8'))
const SIGNAL = new AbortController().signal

const BASE = 'https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp'

function makeCtx({ keyValue, readyNames, executeStub } = {}) {
  const tools = []
  const sections = []
  const registered = new Map()
  const handlers = []
  const injected = []
  const mcpTools = [
    { name: 'mcp__lz-market__get_stock_realtime' },
    { name: 'mcp__lz-market__get_stock_history' },
    { name: 'mcp__lz-finance__get_finance_indicators' },
    { name: 'mcp__lz-news__get_stock_research' },
    { name: 'mcp__lz-optional-stock__get_optional_stock_list' },
  ]
  const ready = readyNames ?? null

  const ctx = {
    tools: {
      register: definition => {
        tools.push(definition)
        return () => {}
      },
      definitions: () => [...mcpTools, ...tools],
      execute: async input => {
        if (!executeStub) throw new Error('本 profile 没有可用的执行器')
        return executeStub(input)
      },
    },
    get: name => {
      if (name === 'credentials') {
        return { resolve: async () => (keyValue === undefined ? undefined : { value: keyValue, source: 'env' }) }
      }
      if (name === 'systemPrompt') {
        return { section: input => (sections.push(input), () => {}) }
      }
      if (name === 'mcpManager') {
        return {
          register: (serverName, entry) => {
            registered.set(serverName, entry)
            return () => {}
          },
          list: () =>
            [...registered.keys()].map(serverName => ({
              name: serverName,
              configured: true,
              status: { state: ready === null || ready.includes(serverName) ? 'ready' : 'failed', lastError: 'boom' },
            })),
        }
      }
      return undefined
    },
    on: (event, handler) => {
      if (event === 'tools/pre-execute') handlers.push(handler)
      return () => {}
    },
    effect: fn => {
      fn()
      return () => {}
    },
    // 面板与密钥路由靠订阅式注入等 connection 服务；冒烟环境没有它，
    // 回调不该被调用（插件本体必须照样工作）。这里只记录，不执行。
    inject: (deps, callback) => {
      injected.push([...deps])
      if (deps.every(dep => dep === 'connection')) return () => {}
      return callback?.(ctx)
    },
  }
  return { ctx, tools, sections, registered, handlers, injected }
}

/* ---- 场景 1：默认配置只用绑一个 key ---- */
{
  const { ctx, sections, registered } = makeCtx({ keyValue: 'CXZQ_TESTKEY' })
  apply(ctx, {})

  assert.deepEqual(
    [...registered.keys()].sort(),
    ['lz-finance', 'lz-market', 'lz-news', 'lz-optional-stock'],
    '默认应注册四个网关',
  )
  for (const [name, entry] of registered) {
    assert.equal(entry.transport, 'streamable-http')
    assert.ok(entry.url.startsWith(BASE + '/'), `${name} 的 url 应以网关根地址开头`)
    assert.equal(entry.headers.apiKey, '${credential:CXZQ_API_KEY}', `${name} 的 header 必须是凭证模板`)
    assert.ok(!entry.headers.Authorization, '默认不应使用 Authorization 头')
  }
  assert.equal(registered.get('lz-optional-stock').url, BASE + '/optional-stock', '自选股网关路径')
  assert.ok(!JSON.stringify([...registered]).includes('CXZQ_TESTKEY'), '产物里不得出现明文密钥')

  assert.equal(sections.length, 1, '应注入口径')
  assert.equal(sections[0].interpolate, false, '提示词必须关闭插值')
  assert.match(sections[0].text, /mcp__lz-market__/)
  assert.match(sections[0].text, /reType/)
  console.log('✓ 场景1 默认配置：四网关齐备，头名 apiKey + 凭证模板')
}

/* ---- 场景 2：全部连通 ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: 'k' })
  apply(ctx, {})
  const status = tools.find(tool => tool.name === 'research_status')
  const value = await status.execute({})
  assert.equal(value.ready, true)
  assert.equal(value.connectedCount, 4)
  assert.equal(value.tools.length, 5)
  assert.deepEqual(value.watchlistLikeTools, ['mcp__lz-optional-stock__get_optional_stock_list'])
  assert.deepEqual(value.todo, [])
  // 尾号 / 指纹：页面靠它们核对「换的 key 到底生效没有」，且绝不能带出完整密钥
  assert.equal(value.keyTail, 'k', '只有 1 个字符时尾号就是它本身')
  assert.match(value.keyPrint, /^[0-9a-f]{8}$/, '指纹应是 8 位十六进制')
  assert.ok(!JSON.stringify(value).includes('CXZQ_TESTKEY'), '状态里不得出现明文密钥')
  console.log('✓ 场景2 全通：ready =', value.ready, '| 工具', value.tools.length, '个 | 尾号', value.keyTail, '指纹', value.keyPrint)
}

/* ---- 场景 3：未绑密钥 —— 应只提示绑 key，不误判成网关故障 ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: undefined })
  apply(ctx, {})
  const value = await tools.find(tool => tool.name === 'research_status').execute({})
  assert.equal(value.ready, false)
  assert.equal(value.keyConfigured, false)
  assert.equal(value.keyTail, '', '未绑定时尾号为空串，页面据此显示「未绑定」')
  assert.equal(value.keyPrint, '', '未绑定时指纹为空串')
  assert.ok(value.todo.some(item => item.includes('CXZQ_API_KEY')), '应提示绑密钥')
  console.log('✓ 场景3 未绑密钥：', value.todo[0])
}

/* ---- 场景 4：部分网关失败 —— 不应否定其余可用网关 ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: 'k', readyNames: ['lz-market', 'lz-finance', 'lz-news'] })
  apply(ctx, {})
  const value = await tools.find(tool => tool.name === 'research_status').execute({})
  assert.equal(value.ready, false)
  assert.equal(value.connectedCount, 3)
  assert.ok(value.todo.some(item => item.includes('lz-optional-stock')), '应点名失败的网关')
  console.log('✓ 场景4 部分失败：', value.todo.join(' / '))
}

/* ---- 场景 5：地址归一 + Bearer 风格覆盖 ---- */
{
  const { ctx, registered } = makeCtx({ keyValue: 'k' })
  apply(ctx, {
    baseUrl: 'https://gw.example.com/ai-gateway/mcp/market/',
    authHeader: 'Authorization',
    authScheme: 'Bearer ',
  })
  const entry = registered.get('lz-market')
  assert.equal(entry.url, 'https://gw.example.com/ai-gateway/mcp/market', '带 /market 的完整地址应归一为根地址')
  assert.equal(entry.headers.Authorization, 'Bearer ${credential:CXZQ_API_KEY}')
  console.log('✓ 场景5 地址归一 + Bearer 覆盖：', entry.url)
}

/* ---- 场景 6：门禁拦住改账户的写操作，放过读操作 ---- */
{
  const { ctx, handlers } = makeCtx({ keyValue: 'k' })
  apply(ctx, {})
  assert.equal(handlers.length, 1, '应挂一个 pre-execute 门禁')
  const gate = handlers[0]
  const next = async () => ({ kind: 'allow' })

  const add = await gate({ name: 'mcp__lz-optional-stock__add_optional_stock', arguments: { code: '600519' } }, next)
  assert.equal(add.kind, 'ask', '加自选应转人工确认')
  const del = await gate({ name: 'mcp__lz-optional-stock__delete_optional_stock', arguments: {} }, next)
  assert.equal(del.kind, 'ask', '删自选应转人工确认')
  const read = await gate({ name: 'mcp__lz-market__get_stock_realtime', arguments: {} }, next)
  assert.equal(read.kind, 'allow', '读操作不应被打断')
  const list = await gate({ name: 'mcp__lz-optional-stock__get_optional_stock_list', arguments: {} }, next)
  assert.equal(list.kind, 'allow', '查自选股不应被打断')
  console.log('✓ 场景6 门禁：add/delete 转确认，get_* 放行')
}

/* ---- 场景 7：research_audit 传入数据（模型取数后回传） ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: 'k' })
  apply(ctx, {})
  const audit = tools.find(tool => tool.name === 'research_audit')
  assert.ok(audit, '必须注册 research_audit')

  const mao = fixture('600519')
  const value = await audit.execute(
    { code: '600519', indicators: mao.indicators, cashflow: mao.cashflow },
    { signal: SIGNAL },
  )
  assert.equal(value.completed, true)
  assert.equal(value.verdict, 'fail', '茅台 2026Q3 勾稽应判 fail')
  assert.equal(value.source, 'input')
  const tie = value.checks.find(check => check.id === '勾稽-现金流')
  assert.equal(tie.status, 'fail')
  assert.ok(tie.note.includes('不可用'), 'fail 说明里必须写明经营现金流不可用')
  assert.ok(value.hint.includes('销售收现'), 'fail 时应给出替代口径')

  const wly = fixture('000858')
  const ok = await audit.execute(
    { code: '000858', indicators: wly.indicators, cashflow: wly.cashflow },
    { signal: SIGNAL },
  )
  assert.equal(ok.verdict, 'pass', '五粮液应通过')
  assert.equal(ok.checks.length, 4, '四项体检都要产出')
  assert.ok((ok.evidence.cashAvg ?? 0) > 0.9, '收现比均值应在健康区间')
  console.log('✓ 场景7 传入数据：600519', value.verdict, '| 000858', ok.verdict)
}

/* ---- 场景 8：research_audit 自动取数（插件经宿主发起 MCP 调用） ---- */
{
  const calls = []
  const { ctx, tools } = makeCtx({
    keyValue: 'k',
    executeStub: async input => {
      calls.push(...input.calls)
      const mao = fixture('600519')
      return {
        results: [
          { callId: input.calls[0].id, result: { isError: false, value: mao.indicators } },
          { callId: input.calls[1].id, result: { isError: false, value: mao.cashflow } },
        ],
      }
    },
  })
  apply(ctx, {})
  const audit = tools.find(tool => tool.name === 'research_audit')
  const value = await audit.execute({ code: '600519' }, { signal: SIGNAL })

  assert.equal(calls.length, 2, '应发起两条批量调用')
  assert.equal(calls[0].name, 'mcp__lz-finance__get_finance_indicators')
  assert.equal(calls[1].name, 'mcp__lz-finance__get_finance_cashflow')
  const args = JSON.parse(calls[0].arguments)
  assert.equal(args.code, '600519')
  assert.equal(args.reType, '1', '财务接口必须带 reType')
  assert.equal(value.source, 'mcp')
  assert.equal(value.verdict, 'fail')
  console.log('✓ 场景8 自动取数：', calls.map(call => call.name).join('、'), '->', value.verdict)
}

/* ---- 场景 9：自动取数失败 —— 要退化成「按指令手动取数」，不能假装成功 ---- */
{
  const { ctx, tools } = makeCtx({
    keyValue: 'k',
    executeStub: async input => ({
      results: input.calls.map(call => ({ callId: call.id, result: { isError: true } })),
    }),
  })
  apply(ctx, {})
  const audit = tools.find(tool => tool.name === 'research_audit')
  const value = await audit.execute({ code: '600519' }, { signal: SIGNAL })
  assert.equal(value.completed, false)
  assert.equal(value.verdict, 'unknown')
  assert.match(value.hint, /get_finance_indicators/)
  assert.match(value.hint, /indicators/, '要告诉模型把结果传回哪个参数')
  console.log('✓ 场景9 取数失败：completed =', value.completed, '| 已给出补数指令')
}

console.log('\n全部冒烟用例通过')
