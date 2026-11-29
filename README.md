# dsh-research-workbench

把 **cxzq 的 MCP 数据**接进 DeepSeek Harness：装好插件、绑一个 API key，自选股、行情、财务这类数据就能在对话里直接被调用。

不写代码、不改 DSH 源码、不需要构建授权——一条命令装上，密钥不进代码也不进配置文件。

## 安装

```bash
dsh plugin --profile desktop add github:leaarningandthinking/dsh-research-workbench
```

`desktop` 换成你自己的 profile 名（`ls ~/.dsh/profiles/` 可以看）。

> 仓库里已经提交了构建产物 `dist/`，所以**不需要**给 pnpm 任何 `allowBuilds` 构建授权。
> 这是刻意为之：从 git 装插件默认要用户授权「在安装时执行代码」，提交产物就绕开了这一步。

装完重启 DSH 生效。

## 绑定 API key（唯一必需的一步）

插件不存密钥，只存**引用名**。DSH 在每次建连时用凭证缝把引用解析成真值，并在诊断信息里把它涂掉。

任选一种：

**① 写进用户级 `.env`（桌面端也生效，最省事）**

```bash
echo 'CXZQ_API_KEY=你的key' >> ~/.env
```

**② 用环境变量（终端启动时）**

```bash
export CXZQ_API_KEY=你的key
```

**③ 写进 DSH 凭证库**

```
$DSH_HOME/.credentials.yaml   # 由 DSH 的凭证适配器管理，优先级高于环境变量
```

密钥名想换？改配置里的 `apiKeyRef` 即可，默认是 `CXZQ_API_KEY`。

## 配置 cxzq 的 MCP 端点

端点不写死在代码里（不同环境的 cxzq 网关地址不一样）。在 profile 的 `cordis.patch.yml` 里加一层覆盖：

```yaml
# ~/.dsh/profiles/desktop/cordis.patch.yml
- id: research-workbench
  name: dsh-research-workbench
  config:
    endpoint: https://<cxzq-host>/mcp
    apiKeyRef: CXZQ_API_KEY
    authHeader: Authorization
    authScheme: 'Bearer '
    serverName: cxzq
```

**注意 DSH 的 patch 是「整行 config 替换」而不是深度合并**，所以上面的键要写全，别只写 `endpoint`。

`endpoint` 写成 `https://<host>/mcp/` 也能用，尾部斜杠会自动去掉。

## 验证

装完直接问模型：

> 查一下投研工作台状态

会调到 `research_status` 工具，输出长这样：

```
投研工作台：✅ 就绪
端点　https://cxzq.example.com/mcp
密钥　CXZQ_API_KEY 已绑定（来源 env）
MCP　 已连接
工具　7 个：mcp__cxzq__get_quote、mcp__cxzq__get_watchlist、mcp__cxzq__get_financials …
自选股相关工具：mcp__cxzq__get_watchlist
```

没就绪时会直接列出待办（端点没配 / 密钥没绑 / MCP 连不上 / 连上了但没工具），不用去翻日志。

## 它到底做了什么

只有三件事，都围绕「让模型找得到数据」：

| 做的事 | 为什么这么做 |
|---|---|
| 把 cxzq 注册成 MCP server | 走 `ctx.mcpManager.register()`，工具由 mcp-client 自动注册成 `mcp__cxzq__*`，模型可直接调用 |
| 密钥走 `${credential:REF}` 模板 | 密钥由凭证缝在**建连时**展开，插件全程不读取、不缓存、不打印；代码和配置里只有引用名 |
| 注入投顾口径 + 工具使用指引 | 数据在 MCP 里，模型得知道先去调工具、别凭记忆编；对客表述的硬约束也一并注入 |
| 对客动作门禁 | 发布/推送类工具从 `tools/pre-execute` 返回 `{ kind: 'ask' }`，交人确认——提示词能被说服，决策不能 |

**不含**存储层和前端看板。这两块是失败面最大、对「能不能用」贡献最小的部分，见路线图。

## 配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `endpoint` | `''` | cxzq 的 MCP 端点（streamable-http）。留空 = 不注册 server，`research_status` 会报未配置 |
| `apiKeyRef` | `CXZQ_API_KEY` | 密钥引用名（环境变量名），**不是密钥本身** |
| `authHeader` | `Authorization` | 鉴权头名 |
| `authScheme` | `'Bearer '` | 鉴权前缀，含尾空格。用 `X-API-Key` 风格时置为 `''` |
| `serverName` | `cxzq` | MCP server 名，也是工具命名空间 |
| `guardedTools` | `research_publish` 等 | 需要人工放行的对客工具名前缀 |
| `disablePromptSection` | `false` | 关掉口径注入 |
| `disableGuard` | `false` | 关掉门禁 |

## 常见问题

**`鉴权失败：密钥未绑定`**
凭证缝没解析到 `CXZQ_API_KEY`。检查 `~/.env` 是否写了、进程环境是否带上，然后重启 DSH。改完不需要重装插件——凭证是每次建连时重新解析的。

**`MCP 已连上但未发现工具`**
端点通了但没返回 MCP 协议内容。多半是填成了 REST 地址，或者少了 `/mcp` 这类路径后缀。

**`当前 profile 未加载 mcp-manager`**
该 profile 的 bundles 里没有 `@deepseek-ai/dsh-web-app`。插件不会因此崩掉，但确实接不上 MCP。

**cxzq 用 `X-API-Key` 而不是 Bearer**

```yaml
config:
  authHeader: X-API-Key
  authScheme: ''
```

## 开发

```bash
npm install            # 只为构建与类型检查
npm run typecheck
npm run build          # esbuild → dist/index.js（外部化 @deepseek-ai/*）
node scripts/smoke.mjs # 假 ctx 冒烟：验证凭证模板、状态工具、待办分支
```

`dist/` 要跟着源码一起提交——原因写在 `scripts/build.mjs` 顶部。

```
src/config.ts   配置解析与默认值
src/mcp.ts      MCP 挂载、状态读取、状态翻译
src/tools.ts    research_status
src/prompt.ts   投顾口径 + 工具使用指引
src/gate.ts     对客动作门禁
src/index.ts    入口
prototype/      M0 架构原型（六包分接缝版，不参与发布，见其 README）
docs/           设计文档
```

## 路线图

- **0.1（当前）** MCP 接入 + 密钥绑定 + 状态自检 + 口径/门禁
- **0.2** 自选股本地缓存与增删（`watchlist` 领域表 + 工具），断网也能看名单
- **0.3** 运行台账 `runs`：定时任务失败可见，不再「连续几天空跑没人知道」
- **0.4** 侧栏看板（`sidebar.panellist` 双接缝）

## 许可

MIT
