/**
 * 插件配置与默认值。
 *
 * 设计原则：装完不改任何配置就能跑起来，唯一的必填项是「绑一个 cxzq API key」——
 * 而那个 key 不走这里，走 DSH 的凭证缝（见 mcp.ts 的 `${credential:…}` 模板）。
 * 这样密钥永远不会出现在代码、配置文件或对话记录里。
 */

/**
 * cxzq 的 MCP 端点。
 *
 * 不猜：留空时插件不会注册 MCP server，`research_status` 会明确报
 * 「endpoint 未配置」而不是静默 401。拿到真实地址后改这一行，或在
 * profile 的 cordis.patch.yml 里给本行配置 `endpoint`。
 */
export const DEFAULT_ENDPOINT = ''

/** DSH 凭证缝里引用密钥的环境变量名（`$DSH_HOME/.credentials.yaml` 或进程环境）。 */
export const DEFAULT_API_KEY_REF = 'CXZQ_API_KEY'

/** MCP server 名，也是工具命名空间：工具会以 `mcp__<serverName>__<tool>` 出现。 */
export const DEFAULT_SERVER_NAME = 'cxzq'

/**
 * 默认拦截的对客动作。这些工具名在别的插件里可能不存在——不存在就不拦截，
 * 这是 fail-safe 而不是 fail-closed 的反面：门禁只对「确实存在且是对客动作」的工具生效。
 */
export const DEFAULT_GUARDED_TOOLS = ['research_publish', 'research_push', 'research_send']

export interface Config {
  /** cxzq MCP 端点（streamable-http）。留空即视为未配置。 */
  endpoint?: string
  /** 密钥引用名，默认 CXZQ_API_KEY。 */
  apiKeyRef?: string
  /** 鉴权头名，默认 Authorization。 */
  authHeader?: string
  /** 鉴权前缀，默认 "Bearer "（含尾空格）；若对方用 X-API-Key 就把它置空串。 */
  authScheme?: string
  /** MCP server 名 / 工具命名空间，默认 cxzq。 */
  serverName?: string
  /** 需要人工放行的对客工具名列表。 */
  guardedTools?: string[]
  /** 关掉投顾口径提示词注入（一般不需要）。 */
  disablePromptSection?: boolean
  /** 关掉对客发布门禁（一般不需要）。 */
  disableGuard?: boolean
}

export interface ResolvedConfig {
  endpoint: string
  apiKeyRef: string
  authHeader: string
  authScheme: string
  serverName: string
  guardedTools: string[]
  disablePromptSection: boolean
  disableGuard: boolean
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/** 把可选的用户配置补齐成确定值；非法输入回落到默认值，不抛错（装完必须能启动）。 */
export function resolveConfig(config: Config | undefined): ResolvedConfig {
  return {
    endpoint: text(config?.endpoint, DEFAULT_ENDPOINT).replace(/\/+$/, ''),
    apiKeyRef: text(config?.apiKeyRef, DEFAULT_API_KEY_REF),
    authHeader: text(config?.authHeader, 'Authorization'),
    // 前缀允许显式置空，因此不能走 text() 的「空即默认」逻辑。
    authScheme: typeof config?.authScheme === 'string' ? config.authScheme : 'Bearer ',
    serverName: text(config?.serverName, DEFAULT_SERVER_NAME).replace(/[^A-Za-z0-9_-]/g, '') || DEFAULT_SERVER_NAME,
    guardedTools:
      Array.isArray(config?.guardedTools) && config.guardedTools.length > 0
        ? config.guardedTools.filter((item): item is string => typeof item === 'string')
        : DEFAULT_GUARDED_TOOLS,
    disablePromptSection: config?.disablePromptSection === true,
    disableGuard: config?.disableGuard === true,
  }
}
