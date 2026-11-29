# 投研工作台 · DeepSeek Harness 插件系统方案

> 版本 v0.3（已发布：`github:leaarningandthinking/dsh-research-workbench`，见 §0）· 2026-11-29
> 目标读者：投研工作台维护者、参加 2026 AI 应用竞赛的评审

---

## 0. 发布形态（0.3 已发布，与后文分层的差异）

后文描述的是**设计分层**（core / data / agent / ops / board / bundle 六个包）。实际
发布给同事的是**一个包、一个入口**：`dsh-research-workbench`。

差异不是我改了主意，而是分发现实决定的：

| 约束 | 后果 |
|---|---|
| DSH 从 git 安装拉的是源码，不跑 build，除非用户为 `prepare` 授权 | 发布物必须是**预构建产物**，`dist/` 随仓库提交 |
| pnpm 安装 git 依赖时不会解析 `workspace:*` | 六包 monorepo 不能作为单个 git 包安装，必须收成一个入口 |
| 存储后端只有 json、且领域表要 `storageDomain` 注入 | 存储层会在「装上能不能用」上增加失败面，0.3 仍不引入 |

于是发布版只保留四件事（`src/`）：MCP 接入 + 密钥绑定 + 状态自检 + 口径/门禁。
六包原型完整保留在 `prototype/`，作为设计对照与后续复用来源。

**0.2 相对 0.1 的实质变化**

0.1 的「单端点 + `Authorization: Bearer`」是错的假设。拿到原工作台分发包（`touyan-wb`）后按实测纠正：

| 项 | 0.1（错） | 0.2（实测） |
|---|---|---|
| 网关数 | 1 个 | **4 个**：`/market` `/finance` `/news` `/optional-stock` |
| 鉴权头 | `Authorization: Bearer <key>` | **`apiKey: <裸 key>`**（无前缀） |
| 端点 | 需用户手填 | 内置默认（测试环境 `stocktest`），末端不用配 |
| 工具面 | 未知 | **20 个**（MCP `initialize` + `tools/list` 实测） |
| 提示词 | 通用建议 | 20 工具清单 + 7 条取数口径（代码格式、`reType`、单季差分、晨会入口、零价语义、市场码） |
| 门禁 | 只拦对客动作 | 增加「加/删自选股」写操作 → `ask` |

```
dsh plugin --profile desktop add github:leaarningandthinking/dsh-research-workbench
echo 'CXZQ_API_KEY=CXZQ_…' >> ~/.env          # 唯一必填
```

已实测（非推测）：真实 GitHub 安装 → 临时 profile 装成功且 `--dump-config` 出现组合层；
用真实 key 对四网关做 MCP 握手（protocolVersion 2025-06-18）+ `tools/list` 全通，
`get_stock_realtime(600519)` 返回实时价；6 组冒烟用例覆盖四网关、凭证模板、地址归一、
状态判断、门禁。

**遗留项**：默认端点是测试环境，生产地址确认后改 `baseUrl` 一行。
源码复用/不复用清单见 [`源码复用评估.md`](./源码复用评估.md)。

---

## 1. 结论先行

**这不是把旧代码迁移成插件，而是按 DSH 的能力接缝重建。**

理由不是「重构更好看」，而是旧工程在本机已不存在：`morning.py`、`refresh.sh`、`etl.py`、
`push_tables.py`、`build_page.py`、`publish_page.py`、`thresholds.py` 与 `data/` 全部缺失，
`mdfind` 全盘零命中；同期 5 个自动化连续 4 天因「脚本不存在 + lz-* MCP 未挂载」空跑。
没有可迁移的源文件，只有可迁移的**业务语义**——而这些语义恰好能一一映射到 DSH 的扩展点。

重建反而解决了旧架构的三个结构性问题：

| 旧架构问题 | 表现 | 新架构的解法 |
|---|---|---|
| 取数通道与脚本强耦合 | 一个 MCP 没挂载，整条链路当天报废 | 数据源做成可注册的 `QuoteSource`，按优先级降级 |
| 运行结果不可观测 | 连续 4 天空跑无人知 | 每次运行写 `runs` 台账，降级/失败即刻可见 |
| 合规约束写在提示词里 | 模型可被说服绕过 | `tools/pre-execute` 门禁返回 `deny`，不可绕过 |

---

## 2. 目标与非目标

**目标**

1. 投顾在本机装一条命令即可用：对话里问一只票，出结论 + 卡片 + 看板同步。
2. 数据通道可降级、可替换，任何单点故障不导致整链路中断。
3. 对客可见的动作必须过人工审批，且留痕。
4. 能随公司 DSH 版本升级而不需要大改（版本边界收敛在少数文件）。

**非目标（本期不做）**

- 服务端多租户、团队共享数据（当前形态是「投顾个人本地」）。
- 替代公司现有行情终端；本插件只做投顾侧的研判与呈现。
- 自建 LLM 调用链：一律用宿主 DSH 的 `ctx.llm` / agent，不自己发请求。

---

## 3. 总体架构

```mermaid
flowchart TB
  subgraph RT["DeepSeek Harness 运行时（Cordis 插件树）"]
    B["分发层<br/>dsh-research-bundle → cordis.patch.yml"]

    subgraph HOST["Host 侧插件"]
      CORE["research-core<br/>Service · 领域模型 + 8 表"]
      DATA["research-data<br/>lz-* MCP + 快照降级"]
      AGENT["research-agent<br/>工具 + 投顾口径"]
      OPS["research-ops<br/>审批门禁 + 台账"]
    end

    ST["ctx.storageDomain<br/>json 后端 · research 领域"]
    BOARD["research-board<br/>侧栏看板（M3）"]
    CLIENT["Client 侧（Web UI）"]
  end

  GW["公司模型网关<br/>aiportal.stock.hnchasing.com"]
  MCP["lz-market / lz-news<br/>lz-finance / lz-optional-stock"]

  MCP --> DATA
  DATA --> CORE
  CORE --> ST
  AGENT --> CORE
  OPS --> AGENT
  ST --> BOARD
  BOARD --> CLIENT
  RT --> GW
```

四个 Host 包互为 peer，**谁也不 import 谁的实现**：`agent` 只依赖 `core` 暴露的
`ctx.research` 服务接口，`data` 只往这个接口上注册数据源。这就是换数据源、换看板
都不动上层的原因。

---

## 4. 插件拆分

| 包 | 形态 | 职责 | inject |
|---|---|---|---|
| `dsh-research-core` | Service（class，`super(ctx,'research')`） | 8 张表定义、行情调度、台账读写 | `storageDomain` |
| `dsh-research-data` | 插件 | 注册 lz-* MCP server；注册 live / snapshot 两个行情源 | `research`（可选 `mcpManager`） |
| `dsh-research-agent` | 插件 | 面向模型的工具 + 合规提示词节 | `tools`、`research`（可选 `systemPrompt`） |
| `dsh-research-ops` | 插件 | `tools/pre-execute` 审批门禁 | `research`（可选 `approval`） |
| `dsh-research-board` | Client 插件 | 侧栏看板 + 工具卡片 | `slots` |
| `dsh-research-bundle` | 组合包 | `dsh.bundle.patch` + `engines.dsh` | — |

**为什么 `core` 必须是独立 Service 包**：它是「能力定义」，`agent`、`board`、未来的
`ops` 都只依赖这个定义。若核心逻辑放进工具包，工具包就变成了既定义又实现又呈现的
上帝包，接下一升级必然全改。

---

## 5. 数据模型（8 张表）

| 表 | 关键字段 | 旧系统对应 |
|---|---|---|
| `watchlist` | code / market / tags / enabled | 自选股表 |
| `quotes` | price / pct / pe / pb / mktCap / **source** / **stale** | 行情表 |
| `financials` | period / roe / revenueYoy / grossMargin | 财务指标表 |
| `moneyflow` | mainNet / northbound | 资金流表 |
| `morning` | date / broker / title / summary | `10_晨会摘要` |
| `verdicts` | stance / strength / 四维分析 / **evidence** / stale | 研判表 |
| `thresholds` | key / value | `thresholds.py` |
| `runs` | kind / status / stats / **blockedBy** | 新增 |

两个字段是这次重构的关键：

- `quotes.stale`：数据是降级快照时必须为 `true`，工具渲染与卡片都要显式提示截止时间。
  投顾拿旧数据当实时用，是这类系统最严重的错误。
- `runs.blockedBy`：把「今天为什么没出数」写成一条可读记录。旧系统这个问题靠人肉发现
  用了四天。

领域用 zod 声明（`defineDomain` + `domainTable`），**zod 必须用 v4**（宿主依赖的是
`zod@4.6.6`，v3 的 schema 类型不兼容），存储层对记录做 schema 校验，读不出来直接报
`invalid-record`，不会静默用错值。版本从 `version: 1` 起，字段只增不改语义。

---

## 6. 关键链路：盘前刷新

```mermaid
sequenceDiagram
  participant T as 定时触发
  participant D as research-data
  participant C as research-core
  participant S as storage（research 领域）
  participant U as 看板 / 对话卡片

  T->>D: 触发 preopen
  D->>D: 按 priority 排序取源（lz-mcp 10 → snapshot 900）
  alt lz-* 可达
    D-->>C: rows（stale=false）
  else 不可达或返回空
    D->>D: 读本地快照，stale=true
    D-->>C: rows（stale=true）
  end
  C->>S: put quotes / verdicts
  C->>S: put runs（status=ok|degraded，blockedBy=原因）
  S-->>U: domain/changed 事件
  U->>U: 看板刷新 + 卡片提示数据截止时间
```

要点：**逐源判定，不整体失败**。`refreshQuotes` 只有在所有源都失败时才抛
`ALL_SOURCES_FAILED`；单源异常只进 `failures` 列表，供台账和卡片提示。

---

## 7. 合规与权限

三层，缺一不可：

1. **口径层**——`ctx.systemPrompt.section({ name: 'caixin:research-compliance', interpolate: false })`
   注入「不承诺收益、结论须可追溯、标注不构成投资建议、引用须注明券商」。插件卸载时
   该节自动撤回，模型立刻知道约束失效。
2. **门禁层**——`ctx.on('tools/pre-execute')` 拦截 `research_publish*` / `research_push*`，
   返回 `{ kind: 'ask', reason, displayReason }`，由 DSH 的权限通道交给用户确认。
   不用自建审批 API：`ask` 是框架原生决策，比插件自己发明一套更难绕过。
3. **留痕层**——`runs` 表记录每次运行的触发方式、状态、阻断原因；发布动作额外记录审批结果。

为什么不用「在提示词里写不要承诺收益」了事：提示词是建议，门禁是决定。投顾对客材料
出问题，追的是发布动作，不是模型措辞。

---

## 8. 分发与版本

```bash
# 安装（tarball，不需要给构建授权）
pnpm --filter dsh-research-bundle pack
dsh plugin --profile caixin add ./dsh-research-bundle-0.1.0.tgz

# 安装（内网 registry / dshmarket 通道，若公司已开）
dsh plugin --profile caixin add @caixin/dsh-research-bundle

# 只验证配置层，不启动
dsh --profile caixin --dump-config
```

版本边界三处收敛：

- `packages/bundle/package.json` 的 `engines.dsh: ">=0.2.0-rc.2 <0.3.0-0"`
- 各包 `peerDependencies` 的 `@deepseek-ai/*` 范围
- `core/src/domain.ts`（storage API）与 `core/src/index.ts`（KvTable 调用）两个文件

DSH 官方标注 developer preview，会有破坏性变更。**升级时先跑通这两个文件**，其余
代码不该动——这是当前架构最重要的可维护性保证。

---

## 9. 环境事实（本机实测，非推测）

| 项 | 实测结果 |
|---|---|
| DSH 形态 | `/Applications/DeepSeek Harness.app` 桌面端；`~/.dsh/profiles/{desktop,web}` |
| 模型通道 | profile 内 `dsh-llm-pi-ai` 指向 `https://aiportal.stock.hnchasing.com/gateway/v1`（provider `free`，qwen3 系列） |
| 插件市场 | profile 已装 `dshmarket`，存在 `.dsh-market` 发现缓存 |
| 存储后端 | 仅有 `@deepseek-ai/dsh-storage-json`；**无 sqlite 后端**，故方案默认走 json |
| 生态版本 | `cordis 4.1.0`；`dsh-tools` / `dsh-storage-domain` 等宿主包 `0.2.2-rc.5`；客户端包是 `0.1.x` 另一条版本线 |
| schema 与编译 | 领域 schema 必须 `zod 4.6.6`；编译用 TypeScript 7.x（TS 5.6 会 OOM） |
| CLI | `dsh` 未在全局 PATH；桌面端自带 node 24.21.0 / pnpm 11.28.5 |

据此调整了原方案两个假设：存储后端由 sqlite 改为 json；分发通道优先考虑
`dshmarket` 而非私有 npm。

---

## 10. 里程碑

| 阶段 | 交付 | 验收标准 |
|---|---|---|
| **M0（已完成）** | bundle 骨架 + core 领域 + data 双源 + 1 个工具 + 门禁 | `dsh web --patch ./cordis.yml` 启动，问一句「看下 300750」能返回带 stale 标注的结果 |
| **M1（已完成，0.2）** | lz-* 四源真实接入（四网关、`apiKey` 裸 key、20 工具） | 真机启动后 4/4 网关连接、`tools/list` 20 个工具；单网关失败不连坐 |
| **M2（部分完成，0.3）** | 状态自检 + 财务体检 + 口径注入 + 写操作门禁 | `research_status` 全绿；`research_audit(600519)` 返回 fail 并给出替代口径；加删自选股转人工确认 |
| M3 | 报告产出与对客发布审批（`research_publish` 骨架已有门禁） | 一段话出完整研判；发布动作被拦截且要求审批 |
| M4 | 侧栏看板 + `domain/changed` 实时刷新 | 写表后 2 秒内看板变化 |
| M5 | 三条定时（盘前/晨会/周度）+ 运行台账 | 连续失败自动降级告警，不再每日空跑 |
| **M6（已完成，0.1~0.3）** | 打包分发 + 安装文档 | 同事机器一条命令装齐，`--dump-config` 可见配置层 |

---

## 11. 验证状态

M0 骨架不是「照文档写完就交」，而是对着**官方发布包**做过一轮类型验证。

### 已用真实包验证通过

验证方式：从 npm 安装 `@deepseek-ai/{cordis,dsh-tools,dsh-storage-domain,dsh-client-ui-sidebar,dsh-client-ui-slots}` 的真实版本（`cordis 4.1.0`、其余 `0.2.2-rc.5`），
用 TypeScript 7 对全部 5 个包做 `tsc --noEmit`，结果 **0 错误**。

| 曾以为 | 实际 | 影响 |
|---|---|---|
| zod 用 v3 | 宿主依赖 **zod 4.6.6**，v3 schema 类型不兼容 | `domain.ts` 全部改 v4 写法；`z.record` 必须传 key schema |
| `KvTable` 有 `.values()` | 只有 `get` / `entries` / `keys` / `put` / `delete` / `deleteMany` / `update` | `core` 里 4 处遍历改为 `entries()` |
| 自建 `ctx.approval` 调用 | 门禁应返回原生 `PreToolDecision` 的 `{ kind: 'ask' }` | `ops` 去掉自造审批接口，改用框架决策 |
| `sidebar.panellist` 在 slots 包 | 在 **`dsh-client-ui-sidebar/client`**，且图标行与面板正文是两个接缝 | `board` 改 import；文档标注 M3 要补正文 |

顺带记两条踩坑结论，对后续维护有用：

- **TypeScript 必须 7.x**。TS 5.6 在 zod v4 + `defineDomain` 的泛型推导上会吃满 2 GB 堆直接 OOM，TS 7 秒过。
- **zod 只能有一份**。装出版本不一致时会出两份 zod 副本，报「类型实例化过深」这种看似无解的错，实为类型身份不匹配。

### 0.2 / 0.3 真机验证（已从「未验证」转为「已实测」）

上一版这里列了四条「需要真机启动才能确认」，现在全部有了结论——办法是找到桌面端自带的 CLI
（`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，0.2.2-rc.3），
用临时 profile 装、再真启动一次，并用一个临时探针插件在运行时里调用本插件工具。

| 原未验证项 | 结论 |
|---|---|
| 运行时能否真正起来 | **能**。`dsh plugin add` 5.3 秒装完、无构建授权，`--dump-config` 出现本插件层，启动无报错 |
| 插件树是否真的加载 | **加载**。启动日志依次出现「已加载 → 已挂载 4/4 个网关 → 工具清单」 |
| lz-* 四个 MCP 的连接形态 | **HTTP streamable-http + `apiKey` 裸 key 头**，`initialize` 返回 `protocolVersion 2025-06-18`，`tools/list` 共 20 个工具 |
| 审批 `ask` 落到哪个通道 | 未挂审批插件时表现为「无法确认即不执行」，方向安全；挂上后由审批 UI 接管，本插件不感知 |

运行时实测数据（web profile，`--no-open --port 0`，密钥经环境变量注入）：

```
[research-workbench] 已挂载 4/4 个网关：lz-market、lz-finance、lz-news、lz-optional-stock
[probe] 已注册工具 30 个；MCP 20 个；本插件 research_status,research_audit
[probe] status -> ready=true key=true(env) 网关=4/4 工具=20
[probe] audit  -> completed=true verdict=fail source=mcp 期数=8
```

**这一轮抓到的真问题（只有真跑才会暴露）**：`mcp-manager` 自己 `inject` 了 `credentials`，
激活是异步的，而本插件只 `inject tools`，两者没有依赖边，loader 会并行激活——
于是 `apply` 时 `ctx.get('mcpManager')` 是 `undefined`，四个网关一个都没挂上，
而日志仍显示「已加载」。修法是 `ctx.inject(['mcpManager'], …)` 订阅：服务一出现就挂载，
且随插件卸载。`systemPrompt` 同理——错过它等于悄悄丢掉整段投顾约束，这类失败最危险，
因为插件看起来一切正常。

### 仍未验证

1. **模型在主循环里调 `research_audit` 时的嵌套 dispatch**：探针是在无 agent 上下文里调的，
   走的是同一个 `ctx.tools.execute` 批量入口；若某些组合里嵌套批量被拒，工具会退化为
   「请模型先取数再把数组传进来」，提示词里已写清这条退路。
2. **生产网关地址**：当前默认值指向测试环境（host 含 `stocktest`），生产确认后覆盖一行 config。
3. **Client runtime 版本线**：看板（`prototype/board`）仍未接入，M3 时按实装版本校准。

### 结构性风险

- DSH 处于 developer preview，升级可能破坏 `storage` 与 `tools` 两处 API。缓解：见 §8 的三个收敛点。
- 旧单页看板是静态 HTML，Client 插件是 React 19 运行时：视觉可复用，代码不可复用。

---

## 附录 A：旧架构 → 新接缝对照

| 旧脚本 | 旧职责 | 新归属 |
|---|---|---|
| `morning.py` | 晨会纪要取数与落表 | `research-agent` 的 `research_morning_digest` 工具（M2） |
| `etl.py` | 行情/财务/资金流清洗入库 | `research-data` 的源 + `core` 的领域写入 |
| `push_tables.py` | 写数据表 | 取消——由 `core` 直接写领域表 |
| `build_page.py` | 生成静态单页 | 取消——由 `board` Client 插件渲染 |
| `import_html.py` | 页面模板拼装 | 取消 |
| `publish_page.py` | 发布到 workbuddy.link | `research_publish` 工具 + 审批门禁（M2） |
| `push_daily.py` | 推送日报 | `research_push` 工具 + 审批门禁（M2） |
| `thresholds.py` | 阈值常量 | `thresholds` 表 + 配置 |
| `refresh.sh` | 串起全流程 | `research-ops` 的定时任务（M4） |

注意最后一行：旧架构靠一个 shell 脚本串流程，任何一个环节失败整条中断；新架构里
没有「总脚本」，只有定时触发 + 各插件独立失败。

## 附录 B：旧自动化处置建议

`aa3ce296`（晨会）、`1a8b7032`（全站刷新）、`20b76a49`（周度）、`cbb02c62`（盘前）、
`aceb5abc`（晨会补跑）——五个任务的上下文均已失效（脚本不存在、lz-* MCP 未挂载），
建议暂停，待 M4 用 `research-ops` 的定时任务替代后删除。**保留它们的执行记忆**，
那是旧系统唯一还在的事实记录。

## 附录 C：命令速查

```bash
pnpm install                     # 装 devDependencies（含 @deepseek-ai/* 类型）
pnpm typecheck                   # tsc 全量类型检查
pnpm dev                         # dsh web --patch ./cordis.yml
pnpm dev:no-open                 # 同上，不自动开浏览器
dsh --profile caixin --dump-config   # 只看配置层，不启动
```
