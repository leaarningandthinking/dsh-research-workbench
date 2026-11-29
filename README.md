# dsh-research-workbench

把 **cxzq 的 MCP 数据**接进 DeepSeek Harness：装好插件、绑一个 API key，左侧多一个「智投工作台」——
点一下就把账号下的自选股取全，排成组合研判、跟踪卡片与券商晨会；同一套数据在对话里也能直接调。

不写代码、不改 DSH 源码、不需要构建授权——一条命令装上，端点与鉴权口径已经内置。

## 安装

### 方式 A：在 DSH 客户端界面里安装（推荐）

打开 **插件**，点右上角的 **＋**（添加插件），在输入框里填这一行：

```
https://github.com/leaarningandthinking/dsh-research-workbench
```

点**安装** → 装完点**立即启用**。侧栏立刻多出「智投工作台」。

> 这里**填仓库地址，不要填包名** `dsh-research-workbench`——本包没有发布到 npm，
> 填包名会报「未找到相关插件」。对话框的输入框本身就写着「输入插件的包名、GitHub 仓库地址或本地目录路径」，
> Git 地址是它原生支持的一种。

### 方式 A2：从插件市场索引装（可选，可搜索）

插件页 → **实验性插件 → 自定义插件索引**打开 → 插件页出现「发现」标签 → **添加索引源**，粘：

```
https://cdn.jsdelivr.net/gh/leaarningandthinking/dsh-research-workbench@main/index.json
```

加载后出现「投研工作台」卡片，点**安装**即可；搜索框里输 `dsh-research-workbench`、`投研`、`cxzq` 都能命中
（索引按 name / title / keywords / description 做模糊匹配，包名权重最高）。

这是本仓库自带的插件市场索引（format 1，由 DSH 官方 `@deepseek-ai/dsh-plugin-market-index` 校验通过），安装目标固定到提交，**不需要发 npm、不需要进公开收录列表、不需要构建授权**。适合「同一批人反复装、还想在界面里搜索」的场景；只装一次用方式 A 更快。

> 索引更新有缓存：jsDelivr 的 `@main` 最长 12 小时。刚发新版想让索引立刻指向新提交，
> 访问一次 `https://purge.jsdelivr.net/gh/leaarningandthinking/dsh-research-workbench@main/index.json`
> 即可刷新（CDN 与各镜像同时失效）。

### 方式 B：一条命令

```bash
dsh plugin --profile desktop add https://github.com/leaarningandthinking/dsh-research-workbench
```

（`github:leaarningandthinking/dsh-research-workbench` 等价。）`desktop` 换成你自己的 profile 名（`ls ~/.dsh/profiles/` 可以看）。

> 仓库里已提交构建产物 `dist/`，所以**不需要**给 pnpm 任何 `allowBuilds` 构建授权。
> 这是刻意的：从 git 装插件默认要用户授权「在安装时执行代码」，提交产物就绕开了这一步。

装完重启 DSH 生效。

## 绑定 API key（唯一必填的一步）

### 方式 ①：在面板里填（推荐，v0.5.0 起）

装好后左侧导航点「**智投工作台**」，页面顶部就是绑定卡片：粘贴 key → 回车或点「保存并连接」，四个网关会自己重建连接，几秒后整页变成「就绪」。

写入走宿主凭证服务的 `set()`，落在 `~/.dsh/.credentials.yaml`（权限 0600，带文件锁与原子写）。密钥只在这个请求里出现一次，不回显、不进日志、不写进任何配置文件。

### 方式 ②：手工写文件（没有面板时用）

插件不存密钥，只存**引用名**。DSH 在每次建连时用凭证缝把引用解析成真值，并在诊断信息里涂掉。任选一种：

```bash
# 用户级 .env
mkdir -p ~/.dsh && echo 'CXZQ_API_KEY=CXZQ_你的key' >> ~/.dsh/.env

# 终端启动时的环境变量
export CXZQ_API_KEY=CXZQ_你的key

# DSH 凭证库（优先级最高）
# ~/.dsh/.credentials.yaml
#   version: 1
#   refs:
#     CXZQ_API_KEY: CXZQ_你的key
```

解析顺序（宿主 `dsh-credentials-local` 的实测行为）：`~/.dsh/.credentials.yaml` → 启动它的进程环境 → 当前目录 `.env` → `~/.dsh/.env`。**桌面客户端启动的进程拿不到你终端里的环境变量**，所以客户端里请用面板或凭证库。`~/.dsh/.credentials.yaml` 被 chokidar 监听，改完即时生效不用重启；`~/.dsh/.env` 不监听，改完要重启 DSH。

> 想换 key 就在面板里点「更换」重新填；清除用 `POST /api/dsh-research-workbench/key` 带 `{"apiKey":""}`，或直接把 `.credentials.yaml` 里那一行删掉。

## 客户端工作台面板

装好重启后，左侧导航多一行「**智投工作台**」。面板分三种状态，按「此刻要做什么」排：

| 状态 | 界面 |
|---|---|
| 没绑 key | 绑定卡占第一屏：整行密码输入框（可从剪贴板一键粘贴）+「保存并连接」，存完自动重建四个网关连接 |
| 绑了没生成 | 一张引导卡 + 一个主按钮「**开始生成工作台**」，下面列四个网关的连接状态 |
| 生成好了 | 顶栏一行状态（只数 / 数据截止 / 生成时间），下面五个 tab |

点「开始生成工作台」后，宿主进程会一次性取完账号下自选股的全部数据，算完自动铺到页面上。
自选股 15 只实测约 **3 秒**（137 次 MCP 调用，6 路并发）；生成中显示进度条，切走页面也不会中断。

五个 tab：

| tab | 内容 |
|---|---|
| 概览 | 左侧自选股列表（可搜名称/代码）+ 右侧个股详情：价格与涨跌、市值/PE/PB/成交额、主力资金、区间表现（近一年/最大回撤/年化波动/对 MA60）、经营状态、命中卡片、单季财务表、研报公告 |
| 组合研判 | 四张 KPI + 一段结论（涨跌结构 / 估值分布 / 经营状态 / 集中度 / 覆盖缺口）+ 行业分布 + 经营状态分布 |
| 晨会摘要 | 当日可检索到的券商晨会，按机构列出，附原文链接 |
| 跟踪卡片 | 26 条规则里命中的全部卡片，可按「核心 / 恶化 / 强化 / 提示」筛；每张写实测值、判断标准、为什么值得看、下一步做什么 |
| 数据覆盖 | 按「覆盖完整 / 仅行情 / 无数据」分组，每只标的不覆盖的具体原因 |

### 判定口径

跟原工作台分发包（`triggers.py` / `thresholds.py`）是同一套，不是另起一套：

- **26 条跟踪规则，13 条核心。** 核心规则进「组合研判」与 tab 角标；全部规则在「跟踪卡片」里可筛。
- **资金看比例不看绝对额**：当日用「主力净额 ÷ 成交额」，五日用「五日净额 ÷ 总市值」。
  净流出 1 亿对茅台是噪声、对小盘股是崩塌，绝对额跨市值不可比。
- **财务单季由累计值差分还原**，接口直接给的 `quarterOperatingRevenue` 只用来交叉校验，
  偏差超过 1% 时以差分为准（该字段曾在个别标的上差两个数量级）。
- **经营状态看四路信号的方向**：单季营收同比、单季净利同比、毛利率变动、净利现金含量。
  「转弱」（同比为负）与「放缓」（还在长但增速掉了一半以上、且跌幅 ≥5 个百分点）分开记，
  混成一档会让「承压」失去信息量。
- **缺数据不填 0**：零价与「接口没给」分开记，价格不采信时涨跌幅一起置空——
  否则会渲染出 -100% 这种假跌幅。

### 接口

| 路由 | 用途 |
|---|---|
| `GET /api/dsh-research-workbench/status` | 四个网关连接状态、key 是否绑定、工具数（与 `research_status` 共用同一采集函数） |
| `GET /api/dsh-research-workbench/snapshot` | 已生成的快照 + 当前生成进度 |
| `POST /api/dsh-research-workbench/build` | 启动一轮生成，**立即返回**，页面靠轮询看进度 |
| `POST /api/dsh-research-workbench/key` | 写入或清除 API key（`credentials.set`，带文件锁 + 原子写 + 0600） |

快照落在 `$DSH_HOME/research-workbench/snapshot.json`，重装插件不丢；写盘用「临时文件 + rename」，
写一半被杀不会留下半个 JSON。生成进度是进程内单例，连点两次不会打两遍接口。

路由注册走宿主的 `connection` 服务（`dsh-web-app` 组合包的一部分）。精简 profile 里可能没有——
拿不到就只打一行警告，面板显示原因，插件本体（工具与四个 MCP 网关）照常工作。

图标是三根递升的柱子加一条上扬折线（`assets/icon.svg`）；侧边栏里是 16px 单色描边版，
随主题色走。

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

## 财务体检：`research_audit`

研判前先调它，一只票一次调用：

> 帮我体检一下 600519 的财务数据

插件自己通过宿主取数（`ctx.tools.execute` 调 MCP 工具，密钥仍不经过插件进程），返回四项判定：

| 项 | 判据 | 阈值 |
|---|---|---|
| 勾稽-现金流 | 明细加总 − 流出小计，占同期归母净利 | ≤5% 通过 / 5~15% 标注 / >15% 或形态背离不可用 |
| 回款-收现比 | 销售收现 ÷ 累计营收，4 期均值 + 最新一期 | 均值 <0.90 **且** 最新 <0.88 才算弱 |
| 完整-报告期 | 近 8 期相邻间隔 | 应在 60~100 天，缺期要人工复核同比 |
| 口径-单季字段 | 接口单季营收 vs 累计差分 | 偏差 >1% 则不采信该字段 |

实测输出（600519，2026Q3）：

```
600519 数据体检：fail　（8 期，最新 2026-09-30；来源 mcp）
　✗ 勾稽-现金流　2026-09-30 明细加总 856.95 亿 > 流出小计 648.05 亿，差 208.90 亿，
     且流出小计同比 -34.2% 而营收 +2.0%，方向背离，判定为报告期数据断点；本期经营现金流不可用
　✓ 回款-收现比〔信号〕　近 4 期均值 1.08，最新一期 1.10
　✓ 完整-报告期　近 8 期间隔 92/90/91/92 天，连续无缺期
　✓ 口径-单季字段　近 8 期接口单季营收与累计差分一致
```

`verdict` 只看「数据能不能用」三项；回款质量是业务信号，单列标注，不拉低 verdict——
「数据没问题但公司回款弱」和「数据本身有错」是两种完全不同的处理方式。

阈值只有一份（`src/thresholds.ts`），每个数字都带「为什么是这个数」的推导，
提示词、工具说明、结论措辞都读同一份，不允许各写一遍。

## 真机验证记录

不是「应该能跑」，是在本机桌面端实测过的：

| 验证 | 结果 |
|---|---|
| `dsh plugin --profile <t> add github:...` | 5.3 秒装完，无构建授权提示，`--dump-config` 出现本插件层 |
| 真实启动（web profile，`--no-open --port 0`） | 插件加载、注入口径、**4/4 网关挂载成功** |
| 工具注册 | 全库 30 个工具，其中 MCP 20 个，本插件 2 个 |
| `research_status` | `ready=true`，密钥来源 `env`，网关 4/4，工具 20 个 |
| `research_audit('600519')` | `completed=true`、`source=mcp`、8 期、`verdict=fail`（见上） |
| `node scripts/smoke.mjs` | 9 组用例全通过 |
| `test/audit.test.mts` | 7 组断言全通过（真实样本 600519/000858） |

**过程中修掉一个只有真跑才会暴露的 bug**：`mcp-manager` 自己 inject 了 `credentials`，
激活是异步的，而本插件只 inject `tools`，loader 会并行激活——于是 `apply` 时
`ctx.get('mcpManager')` 是 `undefined`，四个网关一个都没挂上，日志却显示「已加载」。
现在改成先试一次、拿不到就用 `ctx.inject(['mcpManager'])` 订阅，服务一到就挂载。
`systemPrompt` 同理（错过它就等于悄悄丢掉整段投顾约束）。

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
| 财务体检工具 | 勾稽 / 收现比 / 报告期 / 单季口径四条确定性判定，阈值单点维护；不让模型每轮现算，避免同一只票今天 pass 明天 warn |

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

- **已复用**：四网关配置与鉴权、20 个工具的调用口径、单季差分/零价/晨会等踩坑规则、对客与写操作门禁、
  `thresholds.py` 的阈值与推导、`etl.py` 的四项数据体检
- **未复用但值得做**：10 张表 schema → 本地缓存与运行台账；`triggers.py` 30 条规则 → 跟踪卡片；`build_page.py` → 侧栏看板
- **不再需要**：`state.py` 跨期状态（DSH 有存储）、资料库落表与发布（DSH 有产物与链接）、`_lib.zip` 导入接口

## 开发

```bash
npm install
npm run typecheck                    # tsc，需要 TypeScript 7.x + 只能有一份 zod
npm run build                        # esbuild → dist/index.js（外部化 @deepseek-ai/*）
node scripts/smoke.mjs               # 9 组：四网关、凭证模板、地址归一、状态、门禁、体检（含自动取数）
node --experimental-strip-types test/audit.test.mts   # 体检测试，吃真实接口样本
```

`dist/` 要跟着源码一起提交——原因写在 `scripts/build.mjs` 顶部。

```
src/config.ts       配置与默认值（网关地址、路径、头名都在这里）
src/mcp.ts          四网关注册（含服务晚到的订阅）、状态读取与翻译
src/tools.ts        research_status
src/audit-tool.ts   research_audit（工具定义与渲染）
src/audit.ts        体检的纯函数：归一化 + 四项判定
src/fetch.ts        经宿主批量取数（不碰密钥）
src/thresholds.ts   判定阈值单一事实源，每个数字带推导
src/prompt.ts       20 个工具清单 + 取数口径 + 体检口径 + 投顾表述约束
src/gate.ts         对客动作与账户改动门禁
src/index.ts        入口
test/               真实样本与体检测试
prototype/          M0 架构原型（六包分接缝版，不参与发布）
docs/               设计文档与源码复用评估
```

## 路线图

- **0.1** MCP 接入 + 密钥绑定 + 状态自检
- **0.2** 四网关真实配置 + 20 工具口径 + 加删自选股门禁
- **0.3** 财务体检：`thresholds.ts` 阈值表 + 四项确定性判定 + `research_audit`
- **0.4** 侧栏入口 + 面板内绑定密钥（`credentials.set`，带文件锁与原子写）
- **0.5** 面板内绑定密钥的完整闭环：保存即串行重启四个网关，前端轮询接入状态
- **0.6** 面板做减法：绑定区升为首要操作，排障信息全部撤出界面
- **0.7（当前）** 一键生成：宿主侧批量取数 + 26 条跟踪规则（`rules.ts`，与原工作台同一套阈值）
  + 五个 tab（概览 / 组合研判 / 晨会摘要 / 跟踪卡片 / 数据覆盖）
- **0.8** 快照增量化：只重取变化的那几只，以及定时刷新
- **0.9** 十表落库与 `runs` 运行台账（schema 已在 `prototype/core/src/domain.ts` 备好）

## 安全

- **不要把 key 写进仓库**。密钥只走环境变量或 DSH 凭证库。
- 测试环境 key 与原分发包里的明文 key 是同一套：如果这个 zip 曾外发过，建议换一个限额 key。
- 本插件只读为主；两个写工具（加/删自选股）默认被门禁拦住，需人工确认。

## 许可

MIT
