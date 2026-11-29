# dsh-research-workbench

把 **cxzq 的 MCP 数据**接进 DeepSeek Harness：装好插件、绑一个 API key，自选股、行情、财务、公告研报就能在对话里直接调用。

不写代码、不改 DSH 源码、不需要构建授权——一条命令装上，端点与鉴权口径已经内置。

## 安装

```bash
dsh plugin --profile desktop add github:leaarningandthinking/dsh-research-workbench
```

`desktop` 换成你自己的 profile 名（`ls ~/.dsh/profiles/` 可以看）。

> 仓库里已提交构建产物 `dist/`，所以**不需要**给 pnpm 任何 `allowBuilds` 构建授权。
> 这是刻意的：从 git 装插件默认要用户授权「在安装时执行代码」，提交产物就绕开了这一步。

装完重启 DSH 生效。

## 绑定 API key（唯一必填的一步）

插件不存密钥，只存**引用名**。DSH 在每次建连时用凭证缝把引用解析成真值，并在诊断信息里涂掉。

任选一种：

```bash
# ① 用户级 .env（桌面端也生效，最省事）
echo 'CXZQ_API_KEY=CXZQ_你的key' >> ~/.env

# ② 终端启动时的环境变量
export CXZQ_API_KEY=CXZQ_你的key

# ③ DSH 凭证库（由 DSH 凭证适配器管理，优先级高于环境变量）
$DSH_HOME/.credentials.yaml
```

## 端点为什么不用配

四个网关的地址、鉴权头名、路径末段都已内置（取自原工作台分发包的实测配置）：

```
baseUrl  https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp
头名     apiKey        ← 不是 Authorization
值       ~裸 key~      ← 没有 Bearer 前缀
子网关   /market  /finance  /news  /optional-stock
```

当前指向**测试环境**（host 里带 `stocktest`）。生产地址确认后，在 profile 的 `cordis.patch.yml` 覆盖一行即可：

```yaml
# ~/.dsh/profiles/desktop/cordis.patch.yml
- id: research-workbench
  name: dsh-research-workbench
  config:
    baseUrl: https://<生产域名>/ai-gateway/mcp
    apiKeyRef: CXZQ_API_KEY
    authHeader: apiKey
    authScheme: ''
    paths: [market, finance, news, optional-stock]
```

**DSH 的 patch 是「整行 config 替换」而不是深度合并**，所以上面的键要写全。

## 验证

装完直接问模型：

> 查一下投研工作台状态

会调到 `research_status`：

```
投研工作台：✅ 就绪（网关 4/4 已连接）
地址　https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp
密钥　CXZQ_API_KEY 已绑定（来源 env）
网关
　✓ lz-market　已连接　5 个工具　行情、日线、资金流、板块
　✓ lz-finance　已连接　4 个工具　利润表、资产负债表、现金流、财务指标
　✓ lz-news　已连接　8 个工具　公告、研报、资讯、券商晨会
　✓ lz-optional-stock　已连接　3 个工具　自选股列表
自选股相关工具：mcp__lz-optional-stock__get_optional_stock_list
```

没就绪时直接列待办（密钥没绑 / 某网关没连上 / 连上了但没工具），不用翻日志。

## 接进来的数据（20 个工具，实测 tools/list）

| 命名空间 | 工具 |
|---|---|
| `mcp__lz-market__` | `get_stock_realtime` `get_stock_detail_info` `get_stock_history` `get_stock_fund_flow` `get_stock_related_blocks` |
| `mcp__lz-finance__` | `get_finance_indicators` `get_finance_income` `get_finance_cashflow` `get_finance_balance` |
| `mcp__lz-news__` | `get_stock_announcement` `get_stock_research` `get_stock_news` `get_news_information` `get_hot_news` `get_hot_topic` `get_market_announcement` `get_market_research` |
| `mcp__lz-optional-stock__` | `get_optional_stock_list` `add_optional_stock` `delete_optional_stock` |

自选股就是 `get_optional_stock_list(group="all")`——取的是账号下客户端里的那份清单，不用手填。

## 它做了什么

| 做的事 | 为什么 |
|---|---|
| 注册四个 MCP 网关 | 走 `ctx.mcpManager.register()`，工具由 mcp-client 自动注册成 `mcp__lz-*__*`，模型可直接调 |
| 密钥走 `${credential:REF}` 模板 | 建连时才展开，插件全程不读不缓存不打印；代码与配置里只有引用名 |
| 注入 20 个工具的清单与取数口径 | 模型最容易犯的错是编工具名、传错参（带 `.SH` 后缀、财务不传 `reType`），把清单和口径写死比让它试错便宜 |
| 对客动作 + 账户改动门禁 | 发布/推送、**加删自选股**从 `tools/pre-execute` 返回 `{ kind: 'ask' }`，交人确认——提示词能被说服，决策不能 |

## 配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `baseUrl` | 测试网关 | 网关根地址，容忍误粘 `/market` 之类末段 |
| `apiKeyRef` | `CXZQ_API_KEY` | 密钥引用名（环境变量名），**不是密钥本身** |
| `authHeader` | `apiKey` | cxzq 的头名；换 Bearer 风格时改这里 |
| `authScheme` | `''` | 前缀，默认空（裸 key）；要 Bearer 就写 `'Bearer '` |
| `paths` | 四个末段 | 子网关路径，改这里 = 改全部 |
| `serverPrefix` | `lz` | 命名空间前缀，工具名变成 `mcp__lz-market__*` |
| `guardedTools` | `research_publish` 等 | 需人工放行的工具名前缀 |
| `disablePromptSection` | `false` | 关掉口径注入 |
| `disableGuard` | `false` | 关掉门禁 |

## 常见问题

**`401` / `鉴权被拒`**
先确认头名：cxzq 要 `apiKey`，不是 `Authorization`。再确认值里没有多余的 `Bearer `。

**`鉴权失败：密钥未绑定`**
凭证缝没解析到 `CXZQ_API_KEY`。检查 `~/.env`，重启 DSH。改完不需要重装——凭证每次建连重新解析。

**`部分网关未连上`**
四个网关是独立实例，一个挂了不影响其余三个，状态工具会点名是哪个。

**`网关已连上但没发现工具`**
地址指到了 REST 而不是 MCP 端点（应为 `…/ai-gateway/mcp/<path>`）。

## 从原工作台复用了什么

这个插件是从 `touyan-wb`（Python + 资料库方案）演化来的，复用与未复用见
[`docs/源码复用评估.md`](docs/源码复用评估.md)。一句话版本：

- **已复用**：四网关配置与鉴权、20 个工具的调用口径、单季差分/零价/晨会等踩坑规则、对客与写操作门禁
- **未复用但值得做**：10 张表 schema → 本地缓存与运行台账；`thresholds.py` 阈值表 → 体检工具；`build_page.py` → 侧栏看板
- **不再需要**：`state.py` 跨期状态（DSH 有存储）、资料库落表与发布（DSH 有产物与链接）、`_lib.zip` 导入接口

## 开发

```bash
npm install
npm run typecheck
npm run build          # esbuild → dist/index.js（外部化 @deepseek-ai/*）
node scripts/smoke.mjs # 假 ctx 跑 6 组用例：四网关、凭证模板、地址归一、状态判断、门禁
```

`dist/` 要跟着源码一起提交——原因写在 `scripts/build.mjs` 顶部。

```
src/config.ts   配置与默认值（网关地址、路径、头名都在这里）
src/mcp.ts      四网关注册、状态读取与翻译
src/tools.ts    research_status
src/prompt.ts   20 个工具清单 + 取数口径 + 投顾表述约束
src/gate.ts     对客动作与账户改动门禁
src/index.ts    入口
prototype/      M0 架构原型（六包分接缝版，不参与发布）
docs/           设计文档与源码复用评估
```

## 路线图

- **0.1** MCP 接入 + 密钥绑定 + 状态自检
- **0.2（当前）** 四网关真实配置 + 20 工具口径 + 加删自选股门禁
- **0.3** 自选股本地缓存与 `runs` 运行台账（10 表 schema 已在 `prototype/core/src/domain.ts` 备好）
- **0.4** 口径体检工具：把 `etl.py` 的三态判定与 `thresholds.py` 阈值搬成确定性代码
- **0.5** 侧栏看板：`build_page.py` 的版式与配色可复用，逻辑要重写成 React

## 安全

- **不要把 key 写进仓库**。密钥只走环境变量或 DSH 凭证库。
- 测试环境 key 与原分发包里的明文 key 是同一套：如果这个 zip 曾外发过，建议换一个限额 key。
- 本插件只读为主；两个写工具（加/删自选股）默认被门禁拦住，需人工确认。

## 许可

MIT
