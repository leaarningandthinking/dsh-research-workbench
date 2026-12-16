# dsh-research-workbench

把 **cxzq 的 MCP 数据**接进 DeepSeek Harness：装好插件、绑一个 API key，左侧多一个「智投工作台」——
点一下就把账号下的自选股取全，排成组合研判、跟踪卡片与券商晨会；同一套数据在对话里也能直接调。

不写代码、不改 DSH 源码、不需要构建授权——一条命令装上，端点与鉴权口径已经内置。

## 安装

### 方式 A：在 DSH 客户端界面里安装（推荐）

打开 **插件**，点右上角的 **＋**（添加插件），在输入框里填包名：

```
dsh-research-workbench
```

点**安装** → 装完点**立即启用**。侧栏立刻多出「智投工作台」。

> 包已发布到 npm，填包名即从 npm 源安装（命令行 `npm install dsh-research-workbench` 同名）。
> 也可以填仓库地址 `https://github.com/leaarningandthinking/dsh-research-workbench` 从 Git 装——
> 对话框的输入框本身就写着「输入插件的包名、GitHub 仓库地址或本地目录路径」，两种都是原生支持的。

### 方式 A2：从插件市场索引装（可选，可搜索）

插件页 → **实验性插件 → 自定义插件索引**打开 → 插件页出现「发现」标签 → **添加索引源**，粘：

```
https://cdn.jsdelivr.net/gh/leaarningandthinking/dsh-research-workbench@main/index.json
```

加载后出现「投研工作台」卡片，点**安装**即可；搜索框里输 `dsh-research-workbench`、`投研`、`cxzq` 都能命中
（索引按 name / title / keywords / description 做模糊匹配，包名权重最高）。

这是本仓库自带的插件市场索引（format 1，由 DSH 官方 `@deepseek-ai/dsh-plugin-market-index` 校验通过），安装目标固定到提交，**不依赖 npm 源、不需要进公开收录列表、不需要构建授权**。适合「同一批人反复装、还想在界面里搜索」的场景；只装一次用方式 A 更快。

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

**卡片顶部会显示当前生效的那把 key 的尾号与指纹**（如 `尾号 E5F8 · 指纹 9f3a1c2b · 来源 file`）：换 key 之后保存，这一行会立刻变成新尾号；**如果尾号没变，说明这次没写进去**（看卡片上的报错，别急着点重新生成）。指纹是 SHA-256 前 8 位，用于区分尾号偶然相同的两把 key，两者都不可反推原文。

**key 失效时（线上原话 `apiKey 已失效，请重新申请!`）**：四个网关可能仍然显示「已连接」——连接是通的，
被拒的是每一次取数。这种状态现在会被识别出来：顶栏徽章变成「密钥失效」、密钥卡自动展开并把首行改成红色的
「当前密钥已失效」、失败条直接说明「上游原话 + 换一把 key 就行」（不再给一个注定失败的「重试」），
数据网关卡也给「重新领取」。判断依据是构建报错、快照错误、待办与各网关最近一次失败原文的合集。

**还没有 key 时，界面会直接给入口**：绑定卡里一条虚线框写明「还没有 API Key？」+ 右侧「前往注册领取」，
数据网关卡顶部也有一行「无 API Key？点击这里获取」——都指向智投工作台
（`https://lz.cfzq.com/ai-skill-client/home`，新窗口打开，不打断当前页面）。已绑定但网关没全连上时，
同一位置换成「重新领取」，用于密钥无效/过期时换一把。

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
| 概览 | 顶部 KPI（只数 / 经营状态分布 / 命中数），左侧自选股列表（可搜名称/代码）+ 右侧个股详情三个子页：**r 研判**（强度结论条 + 核心结论 + 九章研判报告 + 短期走势）、**c 合规**（客户合规版八章 + 免责声明）、**d 底稿**（数据底稿：档案指标行 / 短期走势条 / 数据校验灯 / 关键财务 8 期表 / 资金板块 / 公告研报 / 卡片五要素）。行情区含价格涨跌、市值/PE/PB/成交额、主力资金、区间表现（近一年/最大回撤/年化波动/对 MA60）。r/c 两页可**导出图片**（PNG，带抬头与页脚）；研判页在核心结论之后带**AI 解读**（报告级，一只一段，不进导出图） |
| 组合研判 | 倾向性判断条 + 组合层核心结论 + 净值曲线（等权再平衡）+ 相关性热图与等效独立标的数 `n_eff` + 行业/主题暴露（含 HHI 与 Top2 权重）+ 状态分桶（含桶内重叠）+ 单标的贡献 + 组合级风险与暗仓披露 + 校验旗标 |
| 晨会摘要 | **只取当日纪要**（当日没有就显示「今日暂无」提示，不拿更早的纪要顶包；当日条数/家数不够会标注「仍在陆续发布、还差几家」）+ **AI 导读**（默认开，大模型按「大势→主线→组合→风险」框架归纳总述 + 分维要点，校验不过自动退回规则稿）+ **汇总块**（盘面 / 宏观与事件 / 行业主线 / 我的票 / 覆盖说明）+ **逐股过票表**（标的 / 一句话结论 / 变化项 / 经营状态 / 待验证）+ 按机构列出的晨会原文与链接。整页可**导出图片** |
| 跟踪卡片 | 26 条规则里命中的全部卡片，可按「核心 / 恶化 / 强化 / 提示」筛；每张五要素：实测值、判断标准、为什么值得看、下一步做什么、一句话结论 |
| 数据覆盖 | 按「覆盖完整 / 仅行情 / 无数据」分组，每只标的不覆盖的具体原因 + 口径体检明细表（勾稽-现金流 / 回款-收现比 / 完整-报告期 / 口径-单季字段 / 输入-可比对数据） |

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
- **经营状态六档**（S1 全面向好 → S5 全面承压，S0 数据不足）：四路信号方向 + 历史往回看延续性，
  与原工作台 `research.py` 的 `judge_strength` 同一套判据。
- **勾稽 fail 整体退出现金流判断**：改走替代口径（不确定/替代说明），不用残缺的经营现金流硬凑结论。
- **短期走势三判据定档**：近 20 日涨幅 ±5%、现价对 MA20 ±1%、MA5 对 MA20 ±0.5%，
  三判据同向 ≥2 条才定上行/下行，否则记震荡。
- **组合层不套个股档位**：组合只出「倾向性判断」，不做 S1~S5 分档——几只票的强度不能直接平均。
- **AI 导读只归纳不编造**：只喂已抽事实（不喂原文），按「**大势→主线→组合→风险**」分析框架归纳成
  总述 + 分维要点（要点可综合多家券商事实成一条，来源并列标注），输出里的数字必须在事实池出现过、
  券商必须在名单内（src 支持顿号分隔多家逐一校验），校验不过宁可退回规则稿；导读与规则稿分区展示。
  未产出润色稿时分区不消失——保留占位卡并写明原因（宿主大模型不可用 / 非 JSON / 校验不过等）。
- **研判报告 AI 解读（报告级）**：同一套纪律用在个股报告上——只喂九章里已成句的结论与指标（表格、
  免责章不喂），按「结论→估值→走势→质量→风险」归纳成一段总述 + 2-5 条分维要点；数字必须逐字出现在
  报告里、出现买入/卖出/加仓/目标价/评级/仓位等字样直接判废。**每只标的各一次调用**，四路并发，
  每产出一条就写盘推进度（页面能看到解读逐只填上）；报告内容没变（指纹一致）就沿用上一轮，不重复调用。
- **AI 开关统一在右上角「AI 解读」**（`$DSH_HOME/research-workbench/ai.json`）：晨会摘要、研判报告各一项，
  默认全开。关掉会**连模型调用一起省掉**，不只是把卡片藏起来；已生成的内容立即从页面隐藏。
- **导出图片不含 AI**：导出图只留可回溯到数据底稿的规则稿——看图的人不必猜哪句是算出来的、哪句是模型改述的。

### 接口

| 路由 | 用途 |
|---|---|
| `GET /api/dsh-research-workbench/status` | 四个网关连接状态、key 是否绑定、工具数（与 `research_status` 共用同一采集函数） |
| `GET /api/dsh-research-workbench/snapshot` | 已生成的快照 + 当前生成进度 |
| `POST /api/dsh-research-workbench/build` | 启动一轮生成，**立即返回**，页面靠轮询看进度 |
| `POST /api/dsh-research-workbench/key` | 写入或清除 API key（`credentials.set`，带文件锁 + 原子写 + 0600） |
| `POST /api/dsh-research-workbench/reconnect` | 手动重连：串行重启未连接的网关，已连接的不动；body 可带 `{"name":"lz-market"}` 只重连一台 |
| `GET/POST /api/dsh-research-workbench/ai` | AI 解读开关（`{morning, report}`）：GET 读当前值，POST 只改传进来的项，写 `ai.json` |

快照落在 `$DSH_HOME/research-workbench/snapshot.json`，重装插件不丢；写盘用「临时文件 + rename」，
写一半被杀不会留下半个 JSON。生成进度是进程内单例，连点两次不会打两遍接口。

### 重开客户端会不会自动连上

会，而且这一版专门修过一次。原来的问题有两层：

1. **面板只在生成任务运行时轮询。** 重开客户端时面板第一帧读到的就是「连接中 / 0 个工具」，
   而网关其实一秒后就位了——界面却永远停在那一帧，看起来就是「不会自动连」。
   现在轮询按「还缺什么」走：绑了 key 但没连齐就每 2.5 秒看一次，连齐后停。
2. **mcp-client 的重连预算是有限的**（默认 10 次、退避到 30 秒，约 2.5 分钟），
   用完之后状态变成 `failed(gave-up)` 并且不再自理，只有 `restart` 或重启宿主能救。
   启动时代理还没起来、网关短暂 502，就会正好掉进这个坑。

对应两个动作：

- **自愈看门狗**（`src/heal.ts`）：每 20 秒只读地看一眼各网关状态。单台「连接中」超过 20 秒、
  或者已经 `failed`，就串行重启那几台。刹车三道——两轮之间至少 30 秒、连续 3 轮没连上就停手、
  停手 5 分钟后恢复配额——所以真断网时不会打成死循环，网络恢复后也不需要重启客户端。
  只重启该连没连上的：已连接的不碰（重启会短暂摘掉工具），等密钥/已禁用的也不碰（重启解决不了）。
- **手动「立即重连」**：面板右侧与引导卡里各一个入口，走 `POST /reconnect`。
  它不看自愈配额，点一次就试一次。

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

> **手工配 MCP 时 `transport` 只认 `streamable-http`（短横线）**。DSH 宿主对 transport 做精确字面量
> 校验（`z.const("streamable-http")`），没有别名、没有驼峰归一化——写成 `streamableHttp`（Cherry Studio
> 等客户端的习惯写法）或 `StreamableHTTP`（SDK 类名写法）会在组合加载时**把整行拒绝**，网关挂「未注册」
> 甚至整个 mcp-manager 都起不来。v0.9.2 起插件自带写法守卫：启动时扫描 profile 的组合文件
> （cordis.yml / cordis.patch.yml / settings.yaml），把 `streamableHttp` / `streamable_http` / `http`
> 等异名**自动改成 `streamable-http`**（原文件备份为 .bak），research_status 与面板会如实报告改了哪几处；
> 修正后重启 DSH 生效。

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

## 定时自动更新（v0.9.0 起）

客户端开着的时候，到点自动取一遍**全量**数据并更新工作台，不用手点「重新生成」。

**在哪里设置**：面板右上「**定时更新**」按钮（带状态点：绿=已开启，灰=已关闭）→
时段编辑卡。保存**立即生效**，无需重启；改动只影响本机。

| 项 | 默认 | 说明 |
|---|---|---|
| 时段 | `09:30 / 12:00 / 16:00` | 本地时间 24 小时制，可增删任意多个 |
| 仅工作日 | 开 | 跳过周六日；法定节假日暂不识别（照常跑一次，拿到的仍是上一交易日数据） |

边界语义（都实现在 `src/scheduler.ts`）：

- **客户端没开的时段不补跑**——打开客户端后只从下一个时段开始；
- **开着但休眠错过**的时段，唤醒后补跑一次（多个槽同时过期也只跑一轮）；
- 手动「重新生成」进行中时，到点**跳过本轮**（不重复打 137 个接口）；
- 取数失败照常留痕在生成进度里，下一时段照常再试。

对话里问「定时更新在哪」，模型也会指到面板这个入口（口径提示词已注入）；
`research_status` 的 `refresh` 字段返回当前时段与上次/下次触发时间。

配置层兜底（面板没开时用）：`cordis.patch.yml` 给本插件配 `refresh.schedule`（数组，
`[]` 表示关闭）与 `refresh.weekdaysOnly`。面板保存后以面板为准（`schedule.json` 优先）。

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
| `refresh.schedule` | `['09:30','12:00','16:00']` | 定时自动取数时段（`[]` 关闭；面板可改且优先） |
| `refresh.weekdaysOnly` | `true` | 定时取数是否只在工作日跑 |

## 常见问题

**`401` / `鉴权被拒`**
先确认头名：cxzq 要 `apiKey`，不是 `Authorization`。再确认值里没有多余的 `Bearer `。

**`鉴权失败：密钥未绑定`**
凭证缝没解析到 `CXZQ_API_KEY`。检查 `~/.env`，重启 DSH。改完不需要重装——凭证每次建连重新解析。

**`部分网关未连上`**
四个网关是独立实例，一个挂了不影响其余三个，状态工具会点名是哪个。

**`网关已连上但没发现工具`**
地址指到了 REST 而不是 MCP 端点（应为 `…/ai-gateway/mcp/<path>`）。

**`缺少 mcp-manager`（v0.9.3 起不再是死路）**
`mcpManager` 这个服务来自 `@deepseek-ai/dsh-web-app` 组合包里的 `mcp-manager` 行。
某些宿主版本 / 组合快照里这一行没有激活，插件就挂不上网关——这跟配置写法无关，
profile 的 `cordis.patch.yml` 是空数组也一样会缺。

v0.9.3 起插件自带**直连通道**：网关本身就是标准 MCP streamable-http 端点，
宿主没有 mcp-manager 时插件自己 `initialize` → `tools/list` → `tools/call`，
工作台照常取数（实测 4/4 网关、20 个工具、自选股与行情均正常）。

唯一差别：这几个网关不会出现在 Agent 的工具列表里（`mcp__lz-market__*` 这类名字
是宿主注册工具时才有的）。要让 Agent 也能直接调，就得让宿主的 mcp-manager 起来——
升级 DSH 到带这一行的版本，或确认 profile 的 `bundles` 里有 `@deepseek-ai/dsh-web-app`。
面板「数据网关」一栏会自动显示当前走的是宿主还是直连（直连时状态同样显示「已连接」）。

## 从原工作台复用了什么

这个插件是从 `touyan-wb`（Python + 资料库方案）演化来的，复用与未复用见
[`docs/源码复用评估.md`](docs/源码复用评估.md)。一句话版本：

- **已复用**：四网关配置与鉴权、20 个工具的调用口径、单季差分/零价/晨会等踩坑规则、对客与写操作门禁、
  `thresholds.py` 的阈值与推导、`etl.py` 的四项数据体检；
  v0.8 起把研判输出整套搬了进来：`research.py` 九章研判与强度分档 → `src/report.ts`、
  `portfolio.py` 等权组合层（相关性/行业暴露/等效标的）→ `src/portfolio.ts`、
  `morning.py` 晨会规则抽取 → `src/morning.ts`、`build_page.py` / `push_tables.py` 的渲染契约与卡片五要素 → `client/index.js`。
  生成逻辑全部在宿主侧算好放进快照，客户端只做渲染——与原工作台同一数据契约（`stocks / portfolio / morning`）。
- **未复用但值得做**：10 张表 schema → 本地缓存与运行台账
- **不再需要**：`state.py` 跨期状态（DSH 有存储）、资料库落表与发布（DSH 有产物与链接）、`_lib.zip` 导入接口

## 开发

```bash
npm install
npm run typecheck                    # tsc，需要 TypeScript 7.x + 只能有一份 zod
npm run build                        # esbuild → dist/index.js（外部化 @deepseek-ai/*）
npm test                             # 全链：audit + heal + report 单测 → 渲染冒烟（12 视图）→ smoke（9 组）
```

单跑某一层：

```bash
node --experimental-strip-types test/audit.test.mts    # 体检测试，吃真实接口样本
node --experimental-strip-types test/heal.test.mts     # 自愈判定：正常态不碰、卡住才动、轮数有上限
node --experimental-strip-types test/report.test.mts   # 九章/强度六档/口径纪律/组合层/晨会汇总与过票表
node --experimental-strip-types test/report-ai.test.mts # 报告级 AI 解读：事实包/校验门禁/通道降级/回填接线 + AI 开关
node scripts/render-smoke.mjs                          # React 桩渲染冒烟：五个 tab 与三个子页共 12 个视图
node scripts/smoke.mjs                                 # 9 组：四网关、凭证模板、地址归一、状态、门禁、体检（含自动取数）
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
src/rules.ts        26 条跟踪规则（与原工作台 triggers.py 同一套阈值）
src/report.ts       九章研判 + 强度六档 + 短期走势 + 卡片五要素（移植 research.py）
src/portfolio.ts    等权组合层：相关性/等效标的/行业暴露/状态分桶（移植 portfolio.py）
src/morning.ts      晨会规则抽取：盘面/宏观/主线/我的票（移植 morning.py，只取当日）
src/keyinfo.ts      密钥的「可公开形态」：尾号 + SHA-256 指纹（页面与状态只允许出现这两个字段）
src/polish.ts       晨会 AI 导读 + 共用模型通道（宿主 llm → OpenAI 兼容端点兜底）
src/report-ai.ts    研判报告 AI 解读（报告级）：事实打包 / 提示词 / 数字与合规校验
src/ai-settings.ts  AI 开关读写（ai.json，默认全开，坏文件回落默认）
src/workbench.ts    一键生成数据层：批量取数 → 快照组装（v2 契约：stocks/portfolio/morning）
src/prompt.ts       20 个工具清单 + 取数口径 + 体检口径 + 投顾表述约束
src/gate.ts         对客动作与账户改动门禁
src/panel.ts        侧栏面板（绑定卡 / 引导卡 / 进度 / 轮询 / 重连）
src/settings.ts     面板绑 key 的写入通道（credentials.set：文件锁 + 原子写 + 0600）
src/index.ts        入口
client/index.js     工作台面板 UI：五个 tab + 个股三子页（esbuild 打 CJS 进 dist/client.js）
test/               真实样本与单测（audit / heal / report）
scripts/            build.mjs（双产物打包）、smoke.mjs、render-smoke.mjs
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
- **0.7** 一键生成：宿主侧批量取数 + 26 条跟踪规则（`rules.ts`，与原工作台同一套阈值）
  + 五个 tab（概览 / 组合研判 / 晨会摘要 / 跟踪卡片 / 数据覆盖）
- **0.7.1** 连接自愈：面板按缺失轮询 + 看门狗自动重启 + 手动「立即重连」
- **0.8（当前）** 模块对齐原工作台 + UI 重做：个股研判九章 / 客户合规版 / 数据底稿三子页、
  组合层（相关性热图、等效独立标的、行业暴露、状态分桶）、晨会汇总块 + 逐股过票表、跟踪卡片五要素；
  视觉按参考设计稿重做（设计 token + `rw-` 前缀样式体系，A 股涨红跌绿）；
  深/浅双主题自适应（`--rw-*` 语义 token + 深色覆盖块，探测宿主主题/底色亮度/系统偏好后给 `.rw-root` 盖 `data-rw-mode`）；
  晨会 **AI 导读**（走 DSH 宿主 `ctx.llm` 内置大模型（`ctx.get('llm')` 兜底），只喂已抽事实、
  按「大势→主线→组合→风险」框架归纳总述 + 分维要点（要点可综合多家券商成一条，来源并列），
  数字/券商校验兜底，可一键隐藏/显示；没配模型或校验不过退回规则稿，原因写进快照 `polishReason`，
  页面出占位卡如实展示）；**导出图片**（晨会摘要 / 研判报告 / 客户合规版 → PNG，
  离屏克隆 + SVG foreignObject 分片合成，导出图强制浅色、带抬头与页脚；占位卡与开关按钮不进导出图）
- **0.9.7（当前）** 去掉 `engines.dsh` 版本限制——此前写死 `>=0.2.0-rc.2 <0.3.0-0`，
  DSH 客户端升到 0.3.0-rc.2 后被插件管理器判为不兼容、直接拒绝安装/加载（界面里插件整体不可用）。
  现在包清单不再声明 DSH 版本要求，宿主不再按版本拦截插件，升级客户端不再导致失效
- **0.9.6** 没有 API Key 时界面直接给领取入口：「还没有 API Key？前往注册领取」（绑定卡）、
  「无 API Key？点击这里获取」（数据网关卡），新窗口打开智投工作台注册领取 MCP；已绑定但网关没全连上时
  同一位置换成「重新领取」，不用再去翻文档或问人
- **0.9.5** 密钥卡显示当前生效 key 的**尾号 + 指纹**（换 key 有没有生效一眼可判）；**重新生成失败不再静默**——
  有旧结果时也会亮红条写明原因并给「重试」，网关未就绪时直接说「按钮为什么是灰的」；快照记下生成它的插件版本，
  与界面版本不一致时提示「宿主仍在跑旧代码，重启 DSH」——覆盖 dist 不会热更，这是升级后「改了没生效」的头号原因
- **0.9.4** 研判报告 AI 解读（报告级）+ AI 开关统一进右上角（晨会/研判各一项，关掉即省调用）；
  晨会摘要只取当日、条数不足给提示；修晨会行业主线长标签挤出正文的渲染问题；导出图不含 AI 内容
- **0.9.3** Windows 兼容：transport 写法归一（只认 `streamable-http`）+ 宿主无 mcp-manager 时的直连通道
- **1.0** 十表落库与 `runs` 运行台账（schema 已在 `prototype/core/src/domain.ts` 备好）

## 安全

- **不要把 key 写进仓库**。密钥只走环境变量或 DSH 凭证库。
- 测试环境 key 与原分发包里的明文 key 是同一套：如果这个 zip 曾外发过，建议换一个限额 key。
- 本插件只读为主；两个写工具（加/删自选股）默认被门禁拦住，需人工确认。

## 许可

MIT
