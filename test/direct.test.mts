/**
 * 内置直连通道的回归测试。
 *
 * 全部走假 fetch，不碰真实网关：这里要锁死的是协议细节——
 * SSE 里先来 notification 再来结果、会话头只在 initialize 出现、
 * 没绑 key 时状态必须是 blocked 而不是 failed。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DirectGateway, decodePayload, normalizeContent, readKeyFromFile } from '../src/direct.ts'

console.log('直连通道测试开始')

/* ── 1. SSE 解码：多条消息 + [DONE] + 心跳 ─────────────────────────────── */
{
  const raw = [
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"x":1}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n')

  const messages = decodePayload(raw, 'text/event-stream;charset=UTF-8')
  assert.equal(messages.length, 2, 'SSE 应解出 2 条 JSON-RPC 消息（[DONE] 丢弃）')
  assert.equal(messages[0]?.method, 'notifications/progress')
  assert.equal(messages[1]?.id, 2)

  // 单个 JSON 与数组两种形态也要认
  assert.equal(decodePayload('{"jsonrpc":"2.0","id":1}', 'application/json').length, 1)
  assert.equal(decodePayload('[{"id":1},{"id":2}]', 'application/json').length, 2)
  assert.equal(decodePayload('', 'application/json').length, 0)
  // 有 SSE 头但正文是普通 JSON（部分网关会这样回）
  assert.equal(decodePayload('{"jsonrpc":"2.0","id":9}', 'text/event-stream').length, 1)
  console.log('  ✓ SSE / JSON 解码')
}

/* ── 2. 完整握手：session 头复用 + 结果按 id 匹配 ──────────────────────── */
{
  const seen: { url: string; method: string; headers: Record<string, string>; body: string }[] = []
  let calls = 0

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers = (init?.headers ?? {}) as Record<string, string>
    const body = String(init?.body ?? '')
    const parsed = JSON.parse(body) as { method: string; id?: number }
    seen.push({ url, method: parsed.method, headers, body })

    if (parsed.method === 'initialize') {
      return new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","serverInfo":{"name":"lz-market-mcp"}}}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-123' } },
      )
    }
    if (parsed.method === 'notifications/initialized') {
      return new Response('', { status: 202 })
    }
    if (parsed.method === 'tools/list') {
      return new Response(
        `event: message\ndata: {"jsonrpc":"2.0","id":${String(parsed.id)},"result":{"tools":[{"name":"get_stock_realtime"},{"name":"get_stock_history"}]}}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }
    if (parsed.method === 'tools/call') {
      calls += 1
      return new Response(
        `event: message\ndata: {"jsonrpc":"2.0","id":${String(parsed.id)},"result":{"content":[{"type":"text","text":"ok"}],"structuredContent":{"price":12.3}}}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }
    throw new Error(`没预料的方法 ${parsed.method}`)
  }

  const gateway = new DirectGateway(
    { name: 'lz-market', url: 'https://example.test/market', label: '行情' },
    { key: async () => 'CXZQ_test_key', header: 'apiKey', scheme: '', fetchImpl: fakeFetch },
  )

  assert.equal(gateway.getStatus().state, 'connecting')
  await gateway.ensure()
  assert.equal(gateway.getStatus().state, 'ready')
  assert.deepEqual(gateway.getTools(), ['get_stock_realtime', 'get_stock_history'])

  // 第一次 initialize 没有会话头；后续请求必须带上服务端下发的会话
  assert.equal(seen[0]?.headers['mcp-session-id'], undefined)
  assert.equal(seen[0]?.headers['apiKey'], 'CXZQ_test_key', '鉴权头应是裸 key（无 Bearer）')
  const afterInit = seen.filter(item => item.method === 'tools/list')
  assert.equal(afterInit[0]?.headers['mcp-session-id'], 'sess-123', '后续请求要复用 mcp-session-id')

  const value = await gateway.call('get_stock_realtime', { code: '300601' })
  assert.deepEqual(value, { price: 12.3 }, '应优先取 structuredContent')
  assert.equal(calls, 1)

  // ensure 幂等：再调一次不会重复 initialize
  const initCount = seen.filter(item => item.method === 'initialize').length
  await gateway.ensure()
  assert.equal(seen.filter(item => item.method === 'initialize').length, initCount, 'ensure 不该重复 initialize')
  console.log('  ✓ 握手 / 会话复用 / tools.call')
}

/* ── 3. 没绑 key：状态是 blocked，不是 failed ──────────────────────────── */
{
  const gateway = new DirectGateway(
    { name: 'lz-news', url: 'https://example.test/news', label: '公告' },
    { key: async () => undefined, header: 'apiKey', scheme: '', fetchImpl: (async () => new Response('', { status: 200 })) as typeof fetch },
  )
  await assert.rejects(() => gateway.ensure(), /未绑定 API key/)
  assert.equal(gateway.getStatus().state, 'blocked')
  console.log('  ✓ 未绑 key → blocked')
}

/* ── 4. HTTP 401 与 JSON-RPC error 都要报出可读原因 ────────────────────── */
{
  const unauthorized = new DirectGateway(
    { name: 'lz-finance', url: 'https://example.test/finance', label: '财务' },
    {
      key: async () => 'bad',
      header: 'apiKey',
      scheme: '',
      fetchImpl: (async () => new Response('{"error":"invalid key"}', { status: 401 })) as typeof fetch,
    },
  )
  await assert.rejects(() => unauthorized.ensure(), /HTTP 401/)
  assert.equal(unauthorized.getStatus().state, 'failed')

  const rpcError = new DirectGateway(
    { name: 'lz-market', url: 'https://example.test/market', label: '行情' },
    {
      key: async () => 'k',
      header: 'apiKey',
      scheme: '',
      fetchImpl: (async () => new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"method not found"}}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )) as typeof fetch,
    },
  )
  await assert.rejects(() => rpcError.ensure(), /method not found/)
  console.log('  ✓ HTTP / JSON-RPC 错误可读')
}

/* ── 5. 从凭证文件里抠 key（宿主服务不可用时的兜底） ──────────────────── */
{
  const dir = mkdtempSync(join(tmpdir(), 'rw-direct-'))
  const yaml = join(dir, '.credentials.yaml')
  writeFileSync(yaml, [
    'version: 1',
    'refs:',
    '  OTHER_KEY: abc',
    '  CXZQ_API_KEY: "CXZQ_from_file"',
    'records:',
    '  client-connection/browser-session:',
    '    payload:',
    '      secret: not-this-one',
    '',
  ].join('\n'), 'utf8')

  assert.equal(readKeyFromFile(yaml, 'CXZQ_API_KEY'), 'CXZQ_from_file')
  assert.equal(readKeyFromFile(yaml, 'MISSING_KEY'), undefined)
  assert.equal(readKeyFromFile(join(dir, 'nope.yaml'), 'CXZQ_API_KEY'), undefined)

  const dotenv = join(dir, '.env')
  writeFileSync(dotenv, '# 注释\nCXZQ_API_KEY=CXZQ_from_env_file\n', 'utf8')
  assert.equal(readKeyFromFile(dotenv, 'CXZQ_API_KEY'), 'CXZQ_from_env_file')

  // 注释里的同名行不能被当成配置
  const commented = join(dir, '.env.commented')
  writeFileSync(commented, '# CXZQ_API_KEY=should_not_match\n', 'utf8')
  assert.equal(readKeyFromFile(commented, 'CXZQ_API_KEY'), undefined)
  console.log('  ✓ 凭证文件解析')
}

/* ── 6. content 归一：真机载荷是「文本块里塞 JSON」 ────────────────────── */
{
  // 真机实测形状：{ content: [{type:'text', text:'[{...}]'}] }，没有 structuredContent
  const rows = normalizeContent({
    content: [{ type: 'text', text: '[{"code":"000568","name":"泸州老窖"}]' }],
  })
  assert.ok(Array.isArray(rows), '应解析成数组，而不是把 {type,text} 当数据行')
  assert.equal((rows as { code: string }[])[0]?.code, '000568')

  // 纯文本结果原样保留字符串
  assert.equal(normalizeContent({ content: [{ type: 'text', text: 'ok' }] }), 'ok')

  // 多块：逐块归一
  const multi = normalizeContent({
    content: [{ type: 'text', text: '{"a":1}' }, { type: 'text', text: 'plain' }],
  })
  assert.deepEqual(multi, [{ a: 1 }, 'plain'])

  // structuredContent 优先
  assert.deepEqual(normalizeContent({ structuredContent: { price: 1 }, content: [] }), { price: 1 })

  // 格式错但看起来像 JSON：退回原始文本，不吞掉内容
  const broken = normalizeContent({ content: [{ type: 'text', text: '[not json' }] })
  assert.equal(broken, '[not json')
  console.log('  ✓ content 归一')
}

console.log('直连通道测试全部通过')
