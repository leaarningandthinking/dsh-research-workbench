/**
 * 插件配置与默认值。
 *
 * 默认值来自原工作台分发包里的 `data/mcp.local.json` 与 `lz.py`（不是猜的）：
 * 四个网关同 host 同 key，只差路径末段；鉴权头是 `apiKey`，值就是裸 key，没有 Bearer 前缀。
 * 所以装完只需要绑一个 key——端点、头名、路径都已经是默认值。
 */

/**
 * 网关根地址（去掉末段 /market 等之后的部分）。
 *
 * 注意这是**测试环境**（host 里带 stocktest）。生产网关地址确认后改这一行，
 * 或在 profile 的 cordis.patch.yml 里给本插件配 baseUrl。
 */
export const DEFAULT_BASE_URL = 'https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp'

/** DSH 凭证缝里的密钥引用名；环境变量同名即可绑定。 */
export const DEFAULT_API_KEY_REF = 'CXZQ_API_KEY'

/**
 * 四个子网关的路径末段，顺序即注册顺序。
 * 取自 lz.py 的 PATH_OF：改这里 = 改全部，不要在别处再写一遍路径。
 */
export const DEFAULT_PATHS = ['market', 'finance', 'news', 'optional-stock'] as const

/** server 名前缀，最终工具命名空间形如 mcp__lz-market__get_stock_realtime。 */
export const DEFAULT_SERVER_PREFIX = 'lz'

/** 各网关干什么用——提示词与 status 输出都用这一份，避免两处口径分裂。 */
export const PATH_LABEL: Record<string, string> = {
  market: '行情、日线、资金流、板块',
  finance: '利润表、资产负债表、现金流、财务指标',
  news: '公告、研报、资讯、券商晨会',
  'optional-stock': '自选股列表',
}

export const DEFAULT_GUARDED_TOOLS = ['research_publish', 'research_push', 'research_send']

export interface Config {
  /** 网关根地址，默认测试环境。 */
  baseUrl?: string
  /** 密钥引用名，默认 CXZQ_API_KEY。 */
  apiKeyRef?: string
  /** 鉴权头名，默认 apiKey（cxzq 网关的约定，不是 Authorization）。 */
  authHeader?: string
  /** 鉴权前缀，默认空串；若对方要 Bearer 就写 'Bearer '。 */
  authScheme?: string
  /** 子网关路径末段，默认 market/finance/news/optional-stock。 */
  paths?: string[]
  /** server 名前缀，默认 lz。 */
  serverPrefix?: string
  /** 需要人工放行的对客工具名前缀。 */
  guardedTools?: string[]
  /** 关掉投顾口径提示词注入。 */
  disablePromptSection?: boolean
  /** 关掉对客发布门禁。 */
  disableGuard?: boolean
}

export interface ServerSpec {
  name: string
  url: string
  label: string
}

export interface ResolvedConfig {
  baseUrl: string
  apiKeyRef: string
  authHeader: string
  authScheme: string
  servers: ServerSpec[]
  guardedTools: string[]
  disablePromptSection: boolean
  disableGuard: boolean
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/** 把网关根地址归一：去掉末尾斜杠，也容忍用户直接粘了带 /market 的完整地址。 */
function normalizeBase(value: string): string {
  let base = value.trim().replace(/\/+$/, '')
  for (const path of DEFAULT_PATHS) {
    if (base.endsWith('/' + path)) base = base.slice(0, -(path.length + 1))
  }
  return base
}

/** 补齐配置；非法输入回落默认值，不抛错——装完必须能启动。 */
export function resolveConfig(config: Config | undefined): ResolvedConfig {
  const baseUrl = normalizeBase(text(config?.baseUrl, DEFAULT_BASE_URL))
  const apiKeyRef = text(config?.apiKeyRef, DEFAULT_API_KEY_REF)
  const authHeader = text(config?.authHeader, 'apiKey')
  // 前缀允许显式置空（cxzq 就是裸 key），所以不能走 text() 的「空即默认」逻辑。
  const authScheme = typeof config?.authScheme === 'string' ? config.authScheme : ''
  const prefix = text(config?.serverPrefix, DEFAULT_SERVER_PREFIX).replace(/[^A-Za-z0-9_-]/g, '')

  const paths =
    Array.isArray(config?.paths) && config.paths.length > 0
      ? config.paths.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : [...DEFAULT_PATHS]

  const servers: ServerSpec[] = paths.map(rawPath => {
    const path = rawPath.trim().replace(/^\/+|\/+$/g, '')
    return {
      name: `${prefix}-${path}`.slice(0, 32),
      url: `${baseUrl}/${path}`,
      label: PATH_LABEL[path] ?? path,
    }
  })

  return {
    baseUrl,
    apiKeyRef,
    authHeader,
    authScheme,
    servers,
    guardedTools:
      Array.isArray(config?.guardedTools) && config.guardedTools.length > 0
        ? config.guardedTools.filter((item): item is string => typeof item === 'string')
        : DEFAULT_GUARDED_TOOLS,
    disablePromptSection: config?.disablePromptSection === true,
    disableGuard: config?.disableGuard === true,
  }
}
