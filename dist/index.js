// src/config.ts
var DEFAULT_BASE_URL = "https://lzcsnew.stocktest.hnchasing.com/ai-gateway/mcp";
var DEFAULT_API_KEY_REF = "CXZQ_API_KEY";
var DEFAULT_PATHS = ["market", "finance", "news", "optional-stock"];
var DEFAULT_SERVER_PREFIX = "lz";
var PATH_LABEL = {
  market: "\u884C\u60C5\u3001\u65E5\u7EBF\u3001\u8D44\u91D1\u6D41\u3001\u677F\u5757",
  finance: "\u5229\u6DA6\u8868\u3001\u8D44\u4EA7\u8D1F\u503A\u8868\u3001\u73B0\u91D1\u6D41\u3001\u8D22\u52A1\u6307\u6807",
  news: "\u516C\u544A\u3001\u7814\u62A5\u3001\u8D44\u8BAF\u3001\u5238\u5546\u6668\u4F1A",
  "optional-stock": "\u81EA\u9009\u80A1\u5217\u8868"
};
var DEFAULT_GUARDED_TOOLS = ["research_publish", "research_push", "research_send"];
function text(value, fallback) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}
function normalizeBase(value) {
  let base = value.trim().replace(/\/+$/, "");
  for (const path of DEFAULT_PATHS) {
    if (base.endsWith("/" + path)) base = base.slice(0, -(path.length + 1));
  }
  return base;
}
function resolveConfig(config) {
  const baseUrl = normalizeBase(text(config?.baseUrl, DEFAULT_BASE_URL));
  const apiKeyRef = text(config?.apiKeyRef, DEFAULT_API_KEY_REF);
  const authHeader = text(config?.authHeader, "apiKey");
  const authScheme = typeof config?.authScheme === "string" ? config.authScheme : "";
  const prefix = text(config?.serverPrefix, DEFAULT_SERVER_PREFIX).replace(/[^A-Za-z0-9_-]/g, "");
  const paths = Array.isArray(config?.paths) && config.paths.length > 0 ? config.paths.filter((item) => typeof item === "string" && item.trim() !== "") : [...DEFAULT_PATHS];
  const servers = paths.map((rawPath) => {
    const path = rawPath.trim().replace(/^\/+|\/+$/g, "");
    return {
      name: `${prefix}-${path}`.slice(0, 32),
      url: `${baseUrl}/${path}`,
      label: PATH_LABEL[path] ?? path
    };
  });
  return {
    baseUrl,
    apiKeyRef,
    authHeader,
    authScheme,
    servers,
    guardedTools: Array.isArray(config?.guardedTools) && config.guardedTools.length > 0 ? config.guardedTools.filter((item) => typeof item === "string") : DEFAULT_GUARDED_TOOLS,
    disablePromptSection: config?.disablePromptSection === true,
    disableGuard: config?.disableGuard === true
  };
}

// src/mcp.ts
function buildEntry(config, server) {
  return {
    transport: "streamable-http",
    url: server.url,
    headers: {
      [config.authHeader]: `${config.authScheme}\${credential:${config.apiKeyRef}}`
    }
  };
}
function mount(ctx, config) {
  const manager = ctx.get("mcpManager");
  if (!manager) {
    return { managerAvailable: false, outcomes: [] };
  }
  const outcomes = [];
  for (const server of config.servers) {
    try {
      ctx.effect(() => manager.register(server.name, buildEntry(config, server)));
      outcomes.push({ server, registered: true, message: `\u5DF2\u6CE8\u518C ${server.name}\uFF08${server.label}\uFF09` });
    } catch (error) {
      outcomes.push({ server, registered: false, message: `\u6CE8\u518C ${server.name} \u5931\u8D25\uFF1A${messageOf(error)}` });
    }
  }
  return { managerAvailable: true, outcomes };
}
function readStatus(ctx, serverName) {
  const manager = ctx.get("mcpManager");
  if (!manager) return void 0;
  try {
    return manager.list().find((view) => view.name === serverName)?.status;
  } catch {
    return void 0;
  }
}
function describeStatus(status) {
  if (!status) return "\u672A\u6CE8\u518C";
  if (status.state === "ready" || status.state === "connected") return "\u5DF2\u8FDE\u63A5";
  if (status.state === "connecting") return "\u8FDE\u63A5\u4E2D";
  if (status.state === "disabled") return "\u5DF2\u7981\u7528";
  if (status.state === "failed") {
    const detail = status.lastError ?? status.reason ?? "\u672A\u77E5\u539F\u56E0";
    if (/not configured|MissingTemplateValue/i.test(detail)) {
      return "\u9274\u6743\u5931\u8D25\uFF1A\u5BC6\u94A5\u672A\u7ED1\u5B9A";
    }
    if (/401|403|unauthor/i.test(detail)) {
      return `\u9274\u6743\u88AB\u62D2\uFF1A${detail}`;
    }
    return `\u8FDE\u63A5\u5931\u8D25\uFF1A${detail}`;
  }
  return status.state;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/prompt.ts
var INVENTORY = {
  market: [
    "`get_stock_realtime(code)` \u5B9E\u65F6\u4EF7\u3001\u6DA8\u8DCC\u5E45\u3001\u6210\u4EA4\u989D",
    "`get_stock_detail_info(code)` \u884C\u4E1A\u3001PE\u3001PB\u3001\u603B\u5E02\u503C\u3001EPS",
    "`get_stock_history(code, days)` \u65E5\u7EBF\uFF0C\u7B97\u5747\u7EBF/\u56DE\u64A4\u7528",
    "`get_stock_fund_flow(code)` \u4E3B\u529B/\u8D85\u5927\u5355/\u5927\u5355\u51C0\u989D",
    "`get_stock_related_blocks(code)` \u6240\u5C5E\u677F\u5757"
  ],
  finance: [
    "`get_finance_indicators(code, reType)` \u6BDB\u5229\u7387\u3001ROE\u3001\u8D1F\u503A\u7387\u7B49\u6307\u6807",
    "`get_finance_income(code, reType)` \u5229\u6DA6\u8868",
    "`get_finance_cashflow(code, reType)` \u73B0\u91D1\u6D41\u91CF\u8868",
    "`get_finance_balance(code, reType)` \u8D44\u4EA7\u8D1F\u503A\u8868"
  ],
  news: [
    "`get_stock_announcement(code, page_num, page_size)` \u4E2A\u80A1\u516C\u544A",
    "`get_stock_research(code, page_num, page_size)` \u4E2A\u80A1\u7814\u62A5",
    "`get_stock_news(code, page_num, page_size)` \u4E2A\u80A1\u65B0\u95FB",
    "`get_news_information(date, page_num, page_size)` \u6309\u65E5\u8D44\u8BAF",
    "`get_hot_news(page_size)` / `get_hot_topic(page_num, page_size)` \u70ED\u70B9",
    "`get_market_announcement(queryName)` \u6309\u5173\u952E\u8BCD\u627E\u5E02\u573A\u516C\u544A",
    '`get_market_research(queryName)` \u5238\u5546\u6668\u4F1A/\u5E02\u573A\u7814\u62A5\uFF0C\u6668\u4F1A\u7528 queryName="\u6668\u4F1A"'
  ],
  "optional-stock": [
    '`get_optional_stock_list(group)` \u8D26\u53F7\u4E0B\u7684\u81EA\u9009\u80A1\uFF08group="all" \u53D6\u5168\u90E8\uFF09',
    "`add_optional_stock(code, codeType, group)` \u52A0\u81EA\u9009\uFF0C**\u987B\u5148\u7ECF\u7528\u6237\u540C\u610F**",
    "`delete_optional_stock(code, codeType)` \u5220\u81EA\u9009\uFF0C**\u987B\u5148\u7ECF\u7528\u6237\u540C\u610F**"
  ]
};
function mountPrompt(ctx, config) {
  const systemPrompt = ctx.get("systemPrompt");
  if (!systemPrompt) return false;
  const sections = [];
  for (const server of config.servers) {
    const tail = server.url.split("/").pop() ?? "";
    const lines = INVENTORY[tail] ?? [];
    sections.push(`\xB7 \`mcp__${server.name}__*\`\u3000${server.label}`);
    for (const line of lines) sections.push(`\u3000- ${line}`);
  }
  const text2 = [
    "\u3010\u6295\u7814\u6570\u636E\u63A5\u5165\u3011\u884C\u60C5\u4E0E\u57FA\u672C\u9762\u6570\u636E\u4EE5 MCP \u5DE5\u5177\u63D0\u4F9B\uFF0C\u56DB\u4E2A\u547D\u540D\u7A7A\u95F4\u5171 20 \u4E2A\u5DE5\u5177\uFF1A",
    ...sections,
    "",
    "\u3010\u53D6\u6570\u53E3\u5F84\uFF08\u7167\u505A\uFF0C\u522B\u81EA\u5DF1\u53D1\u6325\uFF09\u3011",
    "1. \u80A1\u7968\u4EE3\u7801\u4F20\u7EAF\u6570\u5B57\uFF08`600519`\u3001`02400`\uFF09\uFF0C\u4E0D\u8981\u5E26 `.SH`/`.SZ`/`.HK` \u540E\u7F00\u3002",
    '2. \u8D22\u52A1\u56DB\u4E2A\u63A5\u53E3\u90FD\u8981 `reType`\uFF08\u6309\u62A5\u544A\u671F\u53E3\u5F84\u4F20 `"1"`\uFF09\uFF1B\u4E0D\u4F20\u4F1A\u62FF\u5230\u53E6\u4E00\u5957\u53E3\u5F84\u3002',
    "3. \u5355\u5B63\u6570\u636E\u7531\u7D2F\u8BA1\u503C\u5DEE\u5206\u8FD8\u539F\uFF1B\u63A5\u53E3\u82E5\u540C\u65F6\u7ED9\u4E86\u5355\u5B63\u5B57\u6BB5\uFF0C\u53EA\u7528\u6765\u4EA4\u53C9\u6821\u9A8C\uFF0C\u4E0D\u4E00\u81F4\u65F6\u4EE5\u5DEE\u5206\u503C\u4E3A\u51C6\u5E76\u6807\u6CE8\u3002",
    '4. \u5238\u5546\u6668\u4F1A\u53EA\u7528 `get_market_research`\uFF08`queryName: "\u6668\u4F1A"`\uFF09\uFF0C\u4E0D\u8981\u63BA\u4E2A\u80A1\u7814\u62A5\u6216\u5168\u91CF\u8D44\u8BAF\uFF1B\u5B83\u53EA\u542B\u63A5\u53E3\u5F53\u65E5\u53EF\u68C0\u7D22\u5230\u7684\u5238\u5546\uFF0C\u4E0D\u7B49\u4E8E\u5168\u5E02\u573A\u3002',
    '5. \u81EA\u9009\u80A1\u7528 `get_optional_stock_list`\uFF08`group: "all"`\uFF09\uFF0C\u53D6\u8D26\u53F7\u4E0B\u7684\u6E05\u5355\uFF0C\u4E0D\u8981\u624B\u5199\u3001\u4E0D\u8981\u7528\u641C\u7D22\u7ED3\u679C\u62FC\u3002\u589E\u5220\u81EA\u9009\u80A1\u5C5E\u4E8E\u6539\u52A8\u7528\u6237\u8D26\u6237\uFF0C\u5FC5\u987B\u5148\u8BF4\u660E\u5E76\u5F97\u5230\u540C\u610F\u518D\u8C03\u3002',
    "6. \u8FD4\u56DE\u96F6\u4EF7\uFF08`currentPrice <= 0`\uFF09\u4E0D\u7B49\u4E8E\u6CA1\u6709\u6570\u636E\uFF1A\u90A3\u662F\u4EE3\u7801\u53D8\u66F4\u6216\u957F\u671F\u65E0\u6210\u4EA4\u3002\u6B64\u65F6\u4EF7\u683C\u4E0E\u6DA8\u8DCC\u5E45\u4E00\u8D77\u7F6E\u7A7A\u5E76\u5199\u660E\u539F\u56E0\uFF0C\u7EDD\u4E0D\u8981\u7B97\u51FA -100% \u8FD9\u79CD\u5047\u8DCC\u5E45\u3002",
    "7. \u5E02\u573A\u7801\u542B\u4E49\uFF1A7183 \u5317\u4EA4\u6240\u30018448 \u6E2F\u80A1\uFF08\u4EC5\u5B9E\u65F6\u62A5\u4EF7\uFF0C\u65E0\u5386\u53F2\u4E0E\u8D22\u62A5\uFF09\u30014361/7172 \u4E3A ETF\uFF0F\u503A\u5238\uFF0C\u4E0D\u5728\u4E2A\u80A1\u57FA\u672C\u9762\u7814\u5224\u8303\u56F4\u3002",
    "8. \u67D0\u63A5\u53E3\u62A5\u9519\u65F6\uFF0C\u5982\u5B9E\u8BF4\u660E\u662F\u54EA\u4E2A\u7F51\u5173\u54EA\u4E2A\u5DE5\u5177\u5931\u8D25\u3001\u5931\u8D25\u539F\u56E0\uFF1B\u4E0D\u8981\u7528\u522B\u7684\u63A5\u53E3\u6570\u636E\u9876\u66FF\uFF0C\u4E5F\u4E0D\u8981\u9759\u9ED8\u964D\u7EA7\u6210\u300C\u65E0\u6570\u636E\u300D\u3002",
    "",
    "\u3010\u6295\u987E\u53E3\u5F84\u3011",
    "1. \u53EA\u9648\u8FF0\u6570\u636E\u4E0E\u4E8B\u5B9E\uFF0C\u4E0D\u627F\u8BFA\u6536\u76CA\u3001\u4E0D\u9884\u6D4B\u70B9\u4F4D\uFF0C\u4E0D\u4F7F\u7528\u300C\u5FC5\u6DA8\u300D\u300C\u7A33\u8D5A\u300D\u300C\u4FDD\u8BC1\u300D\u8FD9\u7C7B\u8868\u8FF0\u3002",
    "2. \u6BCF\u4E2A\u7ED3\u8BBA\u90FD\u8981\u80FD\u8FFD\u6EAF\u5230\u6570\u636E\u6765\u6E90\u4E0E\u6570\u636E\u65F6\u95F4\uFF1B\u884C\u60C5\u8981\u6807\u660E\u662F\u76D8\u4E2D\u5B9E\u65F6\u8FD8\u662F\u6536\u76D8\u3002",
    "3. \u6D89\u53CA\u4E2A\u80A1\u7684\u89C2\u70B9\u6807\u6CE8\u300C\u4E0D\u6784\u6210\u6295\u8D44\u5EFA\u8BAE\u300D\u3002",
    "4. \u5F15\u7528\u6668\u4F1A\u7EAA\u8981\u6216\u7814\u62A5\u65F6\u6CE8\u660E\u6765\u6E90\u673A\u6784\uFF0C\u4E0D\u5F97\u6539\u5199\u539F\u610F\u3002",
    "5. \u6570\u636E\u7F3A\u5931\u5C31\u8BF4\u7F3A\u5931\uFF0C\u4E0D\u8981\u7528\u300C\u5927\u6982\u300D\u300C\u9884\u8BA1\u300D\u586B\u8865\u7A7A\u767D\u3002"
  ].join("\n");
  systemPrompt.section({
    name: "cxzq:research-workbench",
    order: 900,
    text: text2,
    interpolate: false,
    retirement: "\u6295\u7814\u6570\u636E\u63A5\u5165\u4E0E\u6295\u987E\u53E3\u5F84\u7EA6\u675F\u5DF2\u968F\u63D2\u4EF6\u5378\u8F7D\u5931\u6548\u3002"
  });
  return true;
}

// src/gate.ts
var CLIENT_FACING = /(publish|broadcast|send_?message|push_?message|群发|推送)/i;
var MUTATING = /(add_|delete_|remove_|update_|create_)/i;
function mountGate(ctx, config, guardMcpWrites = true) {
  if (config.disableGuard) return false;
  const prefixes = config.guardedTools;
  const mcpPrefixes = config.servers.map((server) => `mcp__${server.name}__`);
  ctx.on(
    "tools/pre-execute",
    async (exec, next) => {
      const isMcp = mcpPrefixes.some((prefix) => exec.name.startsWith(prefix));
      const byPrefix = prefixes.some((prefix) => exec.name.startsWith(prefix));
      const kind = byPrefix || guardMcpWrites && isMcp && CLIENT_FACING.test(exec.name) ? "client" : guardMcpWrites && isMcp && MUTATING.test(exec.name) ? "mutation" : null;
      if (!kind) return next();
      const zh = kind === "client" ? `\u5DE5\u5177 ${exec.name} \u7684\u8F93\u51FA\u4F1A\u5BF9\u5BA2\u53EF\u89C1\uFF0C\u9700\u786E\u8BA4\u540E\u518D\u6267\u884C\u3002` : `\u5DE5\u5177 ${exec.name} \u4F1A\u6539\u52A8\u81EA\u9009\u80A1\u6216\u8D26\u6237\u72B6\u6001\uFF0C\u9700\u786E\u8BA4\u540E\u518D\u6267\u884C\u3002`;
      const en = kind === "client" ? `Tool ${exec.name} produces client-facing output. Confirm before it runs.` : `Tool ${exec.name} mutates the user's watchlist or account state. Confirm before it runs.`;
      return {
        kind: "ask",
        reason: `${zh}\u53C2\u6570\uFF1A${JSON.stringify(exec.arguments)}`,
        displayReason: { en, "zh-CN": zh }
      };
    }
  );
  return true;
}

// src/tools.ts
import { defineTool } from "@deepseek-ai/dsh-tools";
var WATCHLIST_PATTERN = /watch|optional|自选|portfolio|holding/i;
function registerStatusTool(ctx, config, mount2) {
  const tools = ctx.tools;
  tools.register(
    defineTool({
      name: "research_status",
      description: "\u68C0\u67E5\u6295\u7814\u5DE5\u4F5C\u53F0\u63D2\u4EF6\u63A5\u5165\u72B6\u6001\uFF1Acxzq \u56DB\u4E2A MCP \u7F51\u5173\uFF08\u884C\u60C5/\u8D22\u52A1/\u8D44\u8BAF/\u81EA\u9009\u80A1\uFF09\u5404\u81EA\u7684\u8FDE\u63A5\u72B6\u6001\u3001API key \u662F\u5426\u5DF2\u7ED1\u5B9A\u3001\u5DF2\u6CE8\u518C\u7684\u5DE5\u5177\u6E05\u5355\u3002\u7528\u6237\u95EE\u300C\u63D2\u4EF6\u88C5\u597D\u4E86\u5417\u300D\u300C\u4E3A\u4EC0\u4E48\u62FF\u4E0D\u5230\u6570\u636E\u300D\u65F6\u5148\u8C03\u8FD9\u4E2A\u3002",
      parameters: {},
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ready: { type: "boolean", description: "\u5BC6\u94A5\u5DF2\u7ED1\u5B9A\u4E14\u56DB\u4E2A\u7F51\u5173\u5168\u90E8\u8FDE\u4E0A\u624D\u4E3A true" },
            baseUrl: { type: "string", description: "\u7F51\u5173\u6839\u5730\u5740" },
            keyRef: { type: "string", description: "\u5BC6\u94A5\u5F15\u7528\u540D\uFF08\u4E0D\u662F\u5BC6\u94A5\u672C\u8EAB\uFF09" },
            keyConfigured: { type: "boolean", description: "\u51ED\u8BC1\u7F1D\u80FD\u5426\u89E3\u6790\u5230\u8BE5\u5BC6\u94A5" },
            keySource: { type: "string", description: "\u5BC6\u94A5\u6765\u6E90\u5C42\uFF0C\u4F8B\u5982 env / file / user-env" },
            connectedCount: { type: "number", description: "\u5DF2\u8FDE\u63A5\u6210\u529F\u7684\u7F51\u5173\u6570" },
            servers: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  name: { type: "string", description: "MCP server \u540D\uFF0C\u4E5F\u662F\u5DE5\u5177\u547D\u540D\u7A7A\u95F4" },
                  label: { type: "string", description: "\u8BE5\u7F51\u5173\u7684\u7528\u9014" },
                  url: { type: "string" },
                  state: { type: "string", description: "\u8FD0\u884C\u65F6\u72B6\u6001" },
                  detail: { type: "string", description: "\u72B6\u6001\u7684\u4EBA\u8BDD\u8BF4\u660E" },
                  toolCount: { type: "number", description: "\u8BE5\u547D\u540D\u7A7A\u95F4\u4E0B\u5DF2\u6CE8\u518C\u7684\u5DE5\u5177\u6570" }
                }
              }
            },
            tools: { type: "array", items: { type: "string" }, description: "\u5168\u90E8\u5DF2\u6CE8\u518C\u7684 MCP \u5DE5\u5177\u540D" },
            watchlistLikeTools: {
              type: "array",
              items: { type: "string" },
              description: "\u540D\u5B57\u91CC\u50CF\u300C\u81EA\u9009\u80A1 / \u6301\u4ED3\u300D\u7684\u5DE5\u5177\uFF0C\u53D6\u81EA\u9009\u80A1\u8BE5\u8C03\u7684\u5C31\u662F\u5B83"
            },
            todo: { type: "array", items: { type: "string" }, description: "\u5F85\u529E\u9879\uFF1B\u7A7A\u6570\u7EC4\u8868\u793A\u4E00\u5207\u5C31\u7EEA" }
          }
        },
        render: (_args, value) => [{ type: "text", text: renderStatus(value) }]
      },
      async execute() {
        const all = safeTools(tools);
        const mcpTools = all.filter((tool) => tool.name.startsWith("mcp__")).map((tool) => tool.name);
        const key = await probeKey(ctx, config.apiKeyRef);
        const servers = config.servers.map((spec) => {
          const status = readStatus(ctx, spec.name);
          const prefix = `mcp__${spec.name}__`;
          const own = mcpTools.filter((name2) => name2.startsWith(prefix));
          return {
            name: spec.name,
            label: spec.label,
            url: spec.url,
            state: status?.state ?? (mount2.managerAvailable ? "unregistered" : "no-manager"),
            detail: describeStatus(status),
            toolCount: own.length
          };
        });
        const connected = servers.filter((item) => item.detail === "\u5DF2\u8FDE\u63A5");
        const ready = key.configured && connected.length === servers.length && servers.length > 0;
        const todo = [];
        if (!mount2.managerAvailable) {
          todo.push("\u5F53\u524D profile \u672A\u52A0\u8F7D mcp-manager\uFF0C\u9700\u542F\u7528 @deepseek-ai/dsh-web-app \u7EC4\u5408\u5305\uFF08\u5B83\u624D\u5E26 mcp-manager \u8FD9\u4E00\u884C\uFF09\u3002");
        }
        if (!key.configured) {
          todo.push(`\u7ED1\u5B9A API key\uFF1A\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ${config.apiKeyRef}\uFF08\u6216\u5199\u8FDB ~/.env / DSH \u51ED\u8BC1\u5E93\uFF09\u540E\u91CD\u542F\u3002`);
        }
        if (key.configured && connected.length === 0) {
          todo.push("\u5BC6\u94A5\u89E3\u6790\u5230\u4E86\u4F46\u56DB\u4E2A\u7F51\u5173\u90FD\u6CA1\u8FDE\u4E0A\uFF1A\u68C0\u67E5\u7F51\u5173\u5730\u5740\u4E0E\u7F51\u7EDC\uFF0C\u6216\u786E\u8BA4\u8FD9\u4E2A key \u6CA1\u88AB\u9650\u989D/\u505C\u7528\u3002");
        } else if (connected.length > 0 && connected.length < servers.length) {
          const down = servers.filter((item) => item.detail !== "\u5DF2\u8FDE\u63A5");
          todo.push(`\u90E8\u5206\u7F51\u5173\u672A\u8FDE\u4E0A\uFF1A${down.map((item) => `${item.name}\uFF08${item.detail}\uFF09`).join("\u3001")}\u3002\u5176\u4F59\u7F51\u5173\u53EF\u6B63\u5E38\u4F7F\u7528\u3002`);
        }
        if (connected.length > 0 && mcpTools.length === 0) {
          todo.push("\u7F51\u5173\u5DF2\u8FDE\u4E0A\u4F46\u6CA1\u6709\u53D1\u73B0\u5DE5\u5177\uFF1A\u786E\u8BA4\u5730\u5740\u6307\u5411\u7684\u662F MCP \u7AEF\u70B9\uFF08\u2026/ai-gateway/mcp/market\uFF09\uFF0C\u800C\u4E0D\u662F\u666E\u901A REST \u5730\u5740\u3002");
        }
        return {
          ready,
          baseUrl: config.baseUrl,
          keyRef: config.apiKeyRef,
          keyConfigured: key.configured,
          keySource: key.source,
          connectedCount: connected.length,
          servers,
          tools: mcpTools.sort(),
          watchlistLikeTools: mcpTools.filter((name2) => WATCHLIST_PATTERN.test(name2)).sort(),
          todo
        };
      }
    })
  );
}
async function probeKey(ctx, ref) {
  const credentials = ctx.get("credentials");
  if (!credentials) return { configured: false, source: "credentials \u670D\u52A1\u672A\u6302\u8F7D" };
  try {
    const resolved = await credentials.resolve(ref);
    return resolved ? { configured: true, source: resolved.source } : { configured: false, source: "\u672A\u7ED1\u5B9A" };
  } catch (error) {
    return { configured: false, source: messageOf2(error) };
  }
}
function safeTools(tools) {
  try {
    return tools.definitions();
  } catch {
    return [];
  }
}
function renderStatus(value) {
  const servers = value.servers ?? [];
  const tools = value.tools ?? [];
  const watchlist = value.watchlistLikeTools ?? [];
  const todo = value.todo ?? [];
  const lines = [
    `\u6295\u7814\u5DE5\u4F5C\u53F0\uFF1A${value.ready === true ? "\u2705 \u5C31\u7EEA" : "\u26A0\uFE0F \u672A\u5C31\u7EEA"}\uFF08\u7F51\u5173 ${value.connectedCount ?? 0}/${servers.length} \u5DF2\u8FDE\u63A5\uFF09`,
    `\u5730\u5740\u3000${value.baseUrl ?? "-"}`,
    `\u5BC6\u94A5\u3000${value.keyRef ?? "-"} ${value.keyConfigured === true ? `\u5DF2\u7ED1\u5B9A\uFF08\u6765\u6E90 ${value.keySource ?? "\u672A\u77E5"}\uFF09` : "\u672A\u7ED1\u5B9A"}`,
    "\u7F51\u5173"
  ];
  for (const item of servers) {
    lines.push(`\u3000${item.state === "ready" ? "\u2713" : "\u2717"} ${item.name}\u3000${item.detail}\u3000${item.toolCount} \u4E2A\u5DE5\u5177\u3000${item.label}`);
  }
  lines.push(`\u5DE5\u5177\u3000\u5171 ${tools.length} \u4E2A${tools.length > 0 ? `\uFF1A${tools.join("\u3001")}` : ""}`);
  if (watchlist.length > 0) {
    lines.push(`\u81EA\u9009\u80A1\u76F8\u5173\u5DE5\u5177\uFF1A${watchlist.join("\u3001")}`);
  }
  if (todo.length > 0) {
    lines.push("", "\u9700\u8981\u5904\u7406\uFF1A");
    todo.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
  }
  return lines.join("\n");
}
function messageOf2(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/index.ts
var name = "research-workbench";
var inject = ["tools"];
var TAG = "[research-workbench]";
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  const promptMounted = resolved.disablePromptSection ? false : mountPrompt(ctx, resolved);
  mountGate(ctx, resolved);
  const mountResult = mount(ctx, resolved);
  registerStatusTool(ctx, resolved, mountResult);
  const registered = mountResult.outcomes.filter((item) => item.registered).length;
  const lines = [
    `\u5DF2\u52A0\u8F7D\uFF1B\u7F51\u5173\u6839\u5730\u5740 ${resolved.baseUrl}`,
    mountResult.managerAvailable ? `\u5DF2\u6CE8\u518C ${registered}/${resolved.servers.length} \u4E2A\u7F51\u5173\uFF1A${resolved.servers.map((server) => server.name).join("\u3001")}` : "\u5F53\u524D profile \u672A\u52A0\u8F7D mcp-manager\uFF0C\u56DB\u4E2A\u7F51\u5173\u90FD\u6CA1\u6302\u4E0A\uFF08\u72B6\u6001\u5DE5\u5177\u4F1A\u8BF4\u660E\u600E\u4E48\u8865\uFF09",
    promptMounted ? "\u5DF2\u6CE8\u5165\u53D6\u6570\u53E3\u5F84\u4E0E\u6295\u987E\u8868\u8FF0\u7EA6\u675F" : "\u672A\u6CE8\u5165\u53E3\u5F84\uFF08systemPrompt \u7F3A\u5931\u6216\u5DF2\u5173\u95ED\uFF09",
    `\u5BC6\u94A5\u5F15\u7528 ${resolved.apiKeyRef}\uFF08\u5934\u540D ${resolved.authHeader}${resolved.authScheme === "" ? "" : `\uFF0C\u524D\u7F00 "${resolved.authScheme}"`}\uFF09`,
    "\u5BF9\u7740\u6A21\u578B\u8BF4\u300C\u67E5\u4E00\u4E0B\u6295\u7814\u5DE5\u4F5C\u53F0\u72B6\u6001\u300D\u5373\u53EF\u81EA\u67E5\uFF08\u5DE5\u5177 research_status\uFF09"
  ];
  for (const line of lines) console.info(`${TAG} ${line}`);
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
