/**
 * 冒烟测试：不启动 DSH，用最小假 ctx 验证三件事
 *   1) apply 能加载、注册出 research_status
 *   2) MCP 条目里的 header 是 `${credential:REF}` 模板，而不是明文密钥
 *   3) research_status 在「端点未配 / 已配但没密钥」两种情况下给出正确待办
 */
import assert from 'node:assert/strict'
import { apply } from '../dist/index.js'

function makeCtx({ keyValue, endpoint }) {
  const tools = []
  let captured = null
  const sections = []
  // 模拟 cxzq MCP 已经把自己的工具注册进来（真实运行时由 mcp-client 注册）。
  const mcpTools = [
    { name: 'mcp__cxzq__get_watchlist' },
    { name: 'mcp__cxzq__get_quote' },
  ]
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
        return {
          resolve: async () =>
            keyValue === undefined ? undefined : { value: keyValue, source: 'env' },
        }
      }
      if (name === 'systemPrompt') {
        return { section: input => (sections.push(input), () => {}) }
      }
      if (name === 'mcpManager') {
        return {
          register: (serverName, entry) => {
            captured = { serverName, entry }
            return () => {}
          },
          list: () => [
            { name: 'cxzq', configured: true, status: { state: captured ? 'ready' : 'disabled' } },
          ],
        }
      }
      return undefined
    },
    on: () => () => {},
    effect: fn => {
      fn()
      return () => {}
    },
  }
  return { ctx, tools, sections, server: () => captured }
}

/* ---- 场景 1：端点已配、密钥已绑 ---- */
{
  const { ctx, tools, sections, server } = makeCtx({ keyValue: 'sk-test-123', endpoint: 'x' })
  apply(ctx, { endpoint: 'https://cxzq.example.com/mcp/' })

  const entry = server()
  assert.ok(entry, '应注册 MCP server')
  assert.equal(entry.serverName, 'cxzq')
  assert.equal(entry.entry.transport, 'streamable-http')
  assert.equal(entry.entry.url, 'https://cxzq.example.com/mcp', '尾部斜杠应被去掉')
  assert.equal(
    entry.entry.headers.Authorization,
    'Bearer ${credential:CXZQ_API_KEY}',
    'header 必须是凭证模板',
  )
  assert.ok(!JSON.stringify(entry.entry).includes('sk-test-123'), '产物里不得出现明文密钥')

  assert.equal(sections.length, 1, '应注入投顾口径')
  assert.equal(sections[0].interpolate, false, '提示词必须关闭插值')
  assert.match(sections[0].text, /mcp__cxzq__/)

  const status = tools.find(tool => tool.name === 'research_status')
  assert.ok(status, '应注册 research_status')

  const value = await status.execute({})
  assert.equal(value.keyConfigured, true)
  assert.equal(value.keySource, 'env')
  assert.equal(value.mcpState, 'ready')
  assert.equal(value.toolCount, 2, '应认出命名空间下的 2 个 MCP 工具')
  assert.deepEqual(value.watchlistLikeTools, ['mcp__cxzq__get_watchlist'], '应认出像自选股的工具')
  assert.deepEqual(value.todo, [], '一切就绪时不应有待办')
  console.log('✓ 场景1 端点+密钥齐备：ready =', value.ready, '| 工具', value.tools.join(','))
}

/* ---- 场景 2：什么都没配 ---- */
{
  const { ctx, tools } = makeCtx({ keyValue: undefined, endpoint: '' })
  apply(ctx, {})
  const status = tools.find(tool => tool.name === 'research_status')
  const value = await status.execute({})
  assert.equal(value.ready, false)
  assert.equal(value.endpoint, '')
  assert.equal(value.keyConfigured, false)
  assert.ok(value.todo.some(item => item.includes('端点')), '应提示配端点')
  assert.ok(value.todo.some(item => item.includes('CXZQ_API_KEY')), '应提示绑密钥')
  console.log('✓ 场景2 未配置：待办 =\n  - ' + value.todo.join('\n  - '))
}

/* ---- 场景 3：X-API-Key 风格鉴权 ---- */
{
  const { ctx, server } = makeCtx({ keyValue: 'k', endpoint: 'x' })
  apply(ctx, { endpoint: 'https://cxzq.example.com/mcp', authHeader: 'X-API-Key', authScheme: '' })
  assert.equal(server()?.entry.headers['X-API-Key'], '${credential:CXZQ_API_KEY}')
  console.log('✓ 场景3 自定义鉴权头：', JSON.stringify(server()?.entry.headers))
}

console.log('\n全部冒烟用例通过')
