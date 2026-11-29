/**
 * 冒烟测试：不启动 DSH，用最小假 ctx 验证四件事
 *   1) 默认配置就注册出四个网关，路径与用途对得上
 *   2) header 是 `${credential:REF}` 模板 + 头名 apiKey + 裸 key（无 Bearer），且产物里无明文密钥
 *   3) 网关根地址归一（粘了 /market 也能纠正）
 *   4) research_status 在全通 / 未绑密钥 / 部分网关失败 三种情况下的判断
 */
import assert from 'node:assert/strict'
import { apply } from '../dist/index.js'

const BASE = 'https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp'

function makeCtx({ keyValue, readyNames } = {}) {
  const tools = []
  const sections = []
  const registered = new Map()
  const handlers = []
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
  }
  return { ctx, tools, sections, registered, handlers }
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
  console.log('✓ 场景2 全通：ready =', value.ready, '| 工具', value.tools.length, '个')
}

/* ---- 场景 3：未绑密钥 —— 应只提示绑 key，不误判成网关故障 ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: undefined })
  apply(ctx, {})
  const value = await tools.find(tool => tool.name === 'research_status').execute({})
  assert.equal(value.ready, false)
  assert.equal(value.keyConfigured, false)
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

console.log('\n全部冒烟用例通过')
