/**
 * 投顾口径与工具使用指引。
 *
 * 工具清单不是猜的：2026-11-29 用真实密钥对四个网关做过 MCP 握手 + tools/list，
 * 共 20 个工具。把名字和关键参数写进提示词，是因为模型最容易犯的错就是
 * 「编一个听起来对的工具名」，而不是不会用工具。
 *
 * 其余每一条都来自原工作台踩过的坑（lz.py / etl.py / morning.py 的注释）：
 *   · 代码传纯数字 —— 带 .SH/.SZ 网关认不到
 *   · 财务接口要 reType —— 不传拿到的是另一套口径
 *   · 晨会只走 get_market_research + queryName="晨会" —— 掺个股研报会混进噪声
 *   · 零价 ≠ 缺失 —— 价格不采信时涨跌幅必须一起置空，否则渲染成 -100% 假跌幅
 *
 * 用 interpolate: false 关掉模板插值：提示词里会出现 `${…}` 这类字面量，
 * 一旦被当成插值就会报错或吞字。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedConfig } from './config.ts'

interface SystemPromptLike {
  section(input: Record<string, unknown>): () => void
}

/** 各命名空间的工具与关键参数（来自实测 tools/list）。 */
const INVENTORY: Record<string, string[]> = {
  market: [
    '`get_stock_realtime(code)` 实时价、涨跌幅、成交额',
    '`get_stock_detail_info(code)` 行业、PE、PB、总市值、EPS',
    '`get_stock_history(code, days)` 日线，算均线/回撤用',
    '`get_stock_fund_flow(code)` 主力/超大单/大单净额',
    '`get_stock_related_blocks(code)` 所属板块',
  ],
  finance: [
    '`get_finance_indicators(code, reType)` 毛利率、ROE、负债率等指标',
    '`get_finance_income(code, reType)` 利润表',
    '`get_finance_cashflow(code, reType)` 现金流量表',
    '`get_finance_balance(code, reType)` 资产负债表',
  ],
  news: [
    '`get_stock_announcement(code, page_num, page_size)` 个股公告',
    '`get_stock_research(code, page_num, page_size)` 个股研报',
    '`get_stock_news(code, page_num, page_size)` 个股新闻',
    '`get_news_information(date, page_num, page_size)` 按日资讯',
    '`get_hot_news(page_size)` / `get_hot_topic(page_num, page_size)` 热点',
    '`get_market_announcement(queryName)` 按关键词找市场公告',
    '`get_market_research(queryName)` 券商晨会/市场研报，晨会用 queryName="晨会"',
  ],
  'optional-stock': [
    '`get_optional_stock_list(group)` 账号下的自选股（group="all" 取全部）',
    '`add_optional_stock(code, codeType, group)` 加自选，**须先经用户同意**',
    '`delete_optional_stock(code, codeType)` 删自选，**须先经用户同意**',
  ],
}

/**
 * 注入口径提示词。
 *
 * 与 mcp 一样处理「服务晚到」：systemPrompt 也可能在本插件 apply 之后才注册，
 * 直接 `ctx.get()` 会静默丢掉整段投顾约束——那是最危险的一种失败，因为插件
 * 看起来一切正常，只是模型不再受口径约束。
 */
export function mountPrompt(ctx: Context, config: ResolvedConfig): void {
  if (installSection(ctx, config)) return

  const inject = (ctx as { inject?: (deps: string[], callback: (inner: Context) => void) => unknown }).inject
  if (typeof inject === 'function') {
    inject.call(ctx, ['systemPrompt'], inner => {
      installSection(inner, config)
    })
  }
}

function installSection(ctx: Context, config: ResolvedConfig): boolean {
  const systemPrompt = ctx.get('systemPrompt') as SystemPromptLike | undefined
  if (!systemPrompt) return false

  const sections: string[] = []
  for (const server of config.servers) {
    // 用 url 末段认网关（服务名可被配置改，路径末段是接口本身）
    const tail = server.url.split('/').pop() ?? ''
    const lines = INVENTORY[tail] ?? []
    sections.push(`· \`mcp__${server.name}__*\`　${server.label}`)
    for (const line of lines) sections.push(`　- ${line}`)
  }

  const text = [
    '【投研数据接入】行情与基本面数据以 MCP 工具提供，四个命名空间共 20 个工具：',
    ...sections,
    '工作台支持定时自动取数（默认工作日 09:30、12:00、16:00 自动更新全量数据）：时段在左侧面板右上「定时更新」里改，保存立即生效；用户问「定时更新在哪 / 怎么设置自动取数」时指引到那里。',
    '',
    '【取数口径（照做，别自己发挥）】',
    '1. 股票代码传纯数字（`600519`、`02400`），不要带 `.SH`/`.SZ`/`.HK` 后缀。',
    '2. 财务四个接口都要 `reType`（按报告期口径传 `"1"`）；不传会拿到另一套口径。',
    '3. 单季数据由累计值差分还原；接口若同时给了单季字段，只用来交叉校验，不一致时以差分值为准并标注。',
    '4. 券商晨会只用 `get_market_research`（`queryName: "晨会"`），不要掺个股研报或全量资讯；它只含接口当日可检索到的券商，不等于全市场。',
    '5. 自选股用 `get_optional_stock_list`（`group: "all"`），取账号下的清单，不要手写、不要用搜索结果拼。增删自选股属于改动用户账户，必须先说明并得到同意再调。',
    '6. 返回零价（`currentPrice <= 0`）不等于没有数据：那是代码变更或长期无成交。此时价格与涨跌幅一起置空并写明原因，绝不要算出 -100% 这种假跌幅。',
    '7. 市场码含义：7183 北交所、8448 港股（仅实时报价，无历史与财报）、4361/7172 为 ETF／债券，不在个股基本面研判范围。',
    '8. 某接口报错时，如实说明是哪个网关哪个工具失败、失败原因；不要用别的接口数据顶替，也不要静默降级成「无数据」。',
    '',
    '【先体检，再下结论】',
    '1. 个股研判前先调 `research_audit`（只传代码，插件会自动取财务数据），不要自己目测勾稽关系。',
    '2. `verdict=pass`：数据可直接用，正文标注报告期即可。',
    '3. `verdict=warn`：可用，但要把提示项的幅度写进结论，不要给精确到小数点后两位的说法。',
    '4. `verdict=fail`：相关口径必须替换。勾稽 fail 时本期经营现金流不可用，「含金量」改用「销售收现 ÷ 营业收入」并在正文写明原因。',
    '5. 阈值只有一套，不要自己另定：现金流勾稽差额占归母净利 ≤5% 通过、5%~15% 标注不确定度、>15% 或形态背离判不可用；',
    '   收现比看近 4 期均值 ≥0.90 且最新一期 ≥0.88（两条同时低于才算弱）；报告期相邻间隔应在 60~100 天。',
    '6. 用户问「为什么拿不到数据 / 插件装好了吗」时，先调 `research_status`，按它的待办项回答，不要猜。',
    '',
    '【投顾口径】',
    '1. 只陈述数据与事实，不承诺收益、不预测点位，不使用「必涨」「稳赚」「保证」这类表述。',
    '2. 每个结论都要能追溯到数据来源与数据时间；行情要标明是盘中实时还是收盘。',
    '3. 涉及个股的观点标注「不构成投资建议」。',
    '4. 引用晨会纪要或研报时注明来源机构，不得改写原意。',
    '5. 数据缺失就说缺失，不要用「大概」「预计」填补空白。',
  ].join('\n')

  systemPrompt.section({
    name: 'cxzq:research-workbench',
    order: 900,
    text,
    interpolate: false,
    retirement: '投研数据接入与投顾口径约束已随插件卸载失效。',
  })
  return true
}
