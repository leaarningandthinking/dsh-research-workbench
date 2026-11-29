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
function mountInto(ctx, config, state) {
  const manager = ctx.get("mcpManager");
  if (!manager) {
    state.managerAvailable = false;
    state.outcomes = [];
    return;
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
  state.managerAvailable = true;
  state.outcomes = outcomes;
}
function attach(ctx, config, report) {
  const state = { managerAvailable: false, outcomes: [] };
  mountInto(ctx, config, state);
  report?.(state);
  if (!state.managerAvailable) {
    ctx.inject(["mcpManager"], (inner) => {
      mountInto(inner, config, state);
      report?.(state);
    });
  }
  return state;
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
  if (installSection(ctx, config)) return;
  const inject2 = ctx.inject;
  if (typeof inject2 === "function") {
    inject2.call(ctx, ["systemPrompt"], (inner) => {
      installSection(inner, config);
    });
  }
}
function installSection(ctx, config) {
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
    "\u3010\u5148\u4F53\u68C0\uFF0C\u518D\u4E0B\u7ED3\u8BBA\u3011",
    "1. \u4E2A\u80A1\u7814\u5224\u524D\u5148\u8C03 `research_audit`\uFF08\u53EA\u4F20\u4EE3\u7801\uFF0C\u63D2\u4EF6\u4F1A\u81EA\u52A8\u53D6\u8D22\u52A1\u6570\u636E\uFF09\uFF0C\u4E0D\u8981\u81EA\u5DF1\u76EE\u6D4B\u52FE\u7A3D\u5173\u7CFB\u3002",
    "2. `verdict=pass`\uFF1A\u6570\u636E\u53EF\u76F4\u63A5\u7528\uFF0C\u6B63\u6587\u6807\u6CE8\u62A5\u544A\u671F\u5373\u53EF\u3002",
    "3. `verdict=warn`\uFF1A\u53EF\u7528\uFF0C\u4F46\u8981\u628A\u63D0\u793A\u9879\u7684\u5E45\u5EA6\u5199\u8FDB\u7ED3\u8BBA\uFF0C\u4E0D\u8981\u7ED9\u7CBE\u786E\u5230\u5C0F\u6570\u70B9\u540E\u4E24\u4F4D\u7684\u8BF4\u6CD5\u3002",
    "4. `verdict=fail`\uFF1A\u76F8\u5173\u53E3\u5F84\u5FC5\u987B\u66FF\u6362\u3002\u52FE\u7A3D fail \u65F6\u672C\u671F\u7ECF\u8425\u73B0\u91D1\u6D41\u4E0D\u53EF\u7528\uFF0C\u300C\u542B\u91D1\u91CF\u300D\u6539\u7528\u300C\u9500\u552E\u6536\u73B0 \xF7 \u8425\u4E1A\u6536\u5165\u300D\u5E76\u5728\u6B63\u6587\u5199\u660E\u539F\u56E0\u3002",
    "5. \u9608\u503C\u53EA\u6709\u4E00\u5957\uFF0C\u4E0D\u8981\u81EA\u5DF1\u53E6\u5B9A\uFF1A\u73B0\u91D1\u6D41\u52FE\u7A3D\u5DEE\u989D\u5360\u5F52\u6BCD\u51C0\u5229 \u22645% \u901A\u8FC7\u30015%~15% \u6807\u6CE8\u4E0D\u786E\u5B9A\u5EA6\u3001>15% \u6216\u5F62\u6001\u80CC\u79BB\u5224\u4E0D\u53EF\u7528\uFF1B",
    "   \u6536\u73B0\u6BD4\u770B\u8FD1 4 \u671F\u5747\u503C \u22650.90 \u4E14\u6700\u65B0\u4E00\u671F \u22650.88\uFF08\u4E24\u6761\u540C\u65F6\u4F4E\u4E8E\u624D\u7B97\u5F31\uFF09\uFF1B\u62A5\u544A\u671F\u76F8\u90BB\u95F4\u9694\u5E94\u5728 60~100 \u5929\u3002",
    "6. \u7528\u6237\u95EE\u300C\u4E3A\u4EC0\u4E48\u62FF\u4E0D\u5230\u6570\u636E / \u63D2\u4EF6\u88C5\u597D\u4E86\u5417\u300D\u65F6\uFF0C\u5148\u8C03 `research_status`\uFF0C\u6309\u5B83\u7684\u5F85\u529E\u9879\u56DE\u7B54\uFF0C\u4E0D\u8981\u731C\u3002",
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
function registerStatusTool(ctx, config, mount) {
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
            state: status?.state ?? (mount.managerAvailable ? "unregistered" : "no-manager"),
            detail: describeStatus(status),
            toolCount: own.length
          };
        });
        const connected = servers.filter((item) => item.detail === "\u5DF2\u8FDE\u63A5");
        const ready = key.configured && connected.length === servers.length && servers.length > 0;
        const todo = [];
        if (!mount.managerAvailable) {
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

// src/audit-tool.ts
import { defineTool as defineTool2 } from "@deepseek-ai/dsh-tools";

// src/thresholds.ts
var TIE_PASS_PCT = 5;
var TIE_WARN_PCT = 15;
var TIE_DIVERGE_SUB_YOY = -30;
var TIE_DIVERGE_REV_YOY = -5;
var CASH_AVG_N = 4;
var CASH_AVG_MIN = 0.9;
var CASH_LAST_MIN = 0.88;
var CASH_RATIO_MIN = 0.2;
var CASH_RATIO_MAX = 2.5;
var FIN_WIN = 8;
var PERIOD_GAP_MIN_DAYS = 60;
var PERIOD_GAP_MAX_DAYS = 100;
var SINGLE_QUARTER_TOL_PCT = 1;

// src/audit.ts
function num(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const text2 = value.replace(/[,\s]/g, "");
    if (text2 === "") return null;
    const parsed = Number(text2);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function msToDate(ms) {
  return new Date(ms + 8 * 3600 * 1e3).toISOString().slice(0, 10);
}
function toPeriod(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return msToDate(raw < 1e11 ? raw * 1e3 : raw);
  }
  if (typeof raw !== "string") return null;
  const text2 = raw.trim();
  if (/^\d{13}$/.test(text2)) return msToDate(Number(text2));
  if (/^\d{10}$/.test(text2)) return msToDate(Number(text2) * 1e3);
  if (/^\d{8}$/.test(text2)) return `${text2.slice(0, 4)}-${text2.slice(4, 6)}-${text2.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(text2)) return text2.slice(0, 10);
  return null;
}
function quarterOf(period, raw) {
  const given = num(raw);
  if (given !== null && given >= 1 && given <= 4) return Math.trunc(given);
  return Math.floor((Number(period.slice(5, 7)) - 1) / 3) + 1;
}
function revenueOf(row) {
  return num(row.operatingReenue) ?? num(row.operatingRevenue);
}
function asRows(input) {
  if (Array.isArray(input)) return input.filter((item) => typeof item === "object" && item !== null);
  return [];
}
function normalize(indicators, cashflow) {
  const byPeriod = /* @__PURE__ */ new Map();
  const ensure = (period, quarter) => {
    const existing = byPeriod.get(period);
    if (existing) return existing;
    const created = {
      period,
      quarter,
      cumRev: null,
      cumNp: null,
      cashFromSales: null,
      ocf: null,
      singleRevRaw: null,
      revYoy: null,
      subOut: null,
      partsSum: null
    };
    byPeriod.set(period, created);
    return created;
  };
  for (const row of asRows(indicators)) {
    const period = toPeriod(row.endDate);
    if (!period) continue;
    const target = ensure(period, quarterOf(period, row.quarter));
    target.cumRev = revenueOf(row);
    target.cumNp = num(row.npFromParentCompanyOwners);
    target.cashFromSales = num(row.goodsSaleServiceRenderCash);
    target.ocf = num(row.netOperateCashFlow);
    target.revYoy = num(row.operatingRevenueGrowRate);
    target.singleRevRaw = num(row.quarterOperatingRevenue) ?? num(row.operatingRevenue);
  }
  for (const row of asRows(cashflow)) {
    const period = toPeriod(row.endDate);
    if (!period) continue;
    const target = ensure(period, quarterOf(period, row.quarter));
    target.subOut = num(row.subtotalOperateCashOutflow);
    const parts = [
      num(row.goodsServicesCashPaid),
      num(row.allTaxesPaid),
      num(row.staffBehalfPaid),
      num(row.otherCashInRelatedOperate)
    ].filter((item) => item !== null);
    target.partsSum = parts.length === 0 ? null : parts.reduce((sum, item) => sum + item, 0);
  }
  return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
}
var round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
var yi = (value) => (value / 1e8).toFixed(2);
function samePeriodLastYear(rows, period) {
  const target = `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`;
  return rows.find((row) => row.period === target);
}
function checkCashTie(rows, window) {
  const withTie = window.filter((row) => row.subOut !== null && row.subOut > 0 && row.partsSum !== null && row.partsSum > 0);
  const current = withTie.at(-1);
  if (!current) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "warn",
      note: "\u73B0\u91D1\u6D41\u91CF\u8868\u7F3A\u300C\u6D41\u51FA\u5C0F\u8BA1\u300D\u6216\u56DB\u9879\u660E\u7EC6\uFF0C\u672C\u6B21\u65E0\u6CD5\u505A\u52FE\u7A3D\uFF1B\u7ECF\u8425\u73B0\u91D1\u6D41\u6309\u53C2\u8003\u503C\u5904\u7406\u3002"
    };
  }
  const subOut = current.subOut;
  const partsSum = current.partsSum;
  const gap = partsSum - subOut;
  const netProfit = current.cumNp;
  if (gap <= 0) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "pass",
      note: `${current.period} \u6D41\u51FA\u5C0F\u8BA1 ${yi(subOut)} \u4EBF \u2265 \u660E\u7EC6\u52A0\u603B ${yi(partsSum)} \u4EBF\uFF0C\u5DEE ${yi(-gap)} \u4EBF\u4E3A\u672A\u5355\u5217\u7684\u6D41\u51FA\u9879\u76EE\uFF0C\u5C5E\u6B63\u5E38\u5217\u62A5\uFF1B\u7ECF\u8425\u73B0\u91D1\u6D41\u53EF\u7528\u3002`
    };
  }
  const ratio = netProfit !== null && netProfit > 0 ? gap / netProfit * 100 : null;
  const lastYear = samePeriodLastYear(rows, current.period);
  const subYoy = lastYear?.subOut && lastYear.subOut > 0 ? (subOut - lastYear.subOut) / lastYear.subOut * 100 : null;
  const diverge = subYoy !== null && subYoy <= TIE_DIVERGE_SUB_YOY && current.revYoy !== null && current.revYoy > TIE_DIVERGE_REV_YOY;
  const head = `${current.period} \u660E\u7EC6\u52A0\u603B ${yi(partsSum)} \u4EBF > \u6D41\u51FA\u5C0F\u8BA1 ${yi(subOut)} \u4EBF\uFF0C\u5DEE ${yi(gap)} \u4EBF`;
  if (diverge) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "fail",
      note: `${head}\uFF0C\u4E14\u6D41\u51FA\u5C0F\u8BA1\u540C\u6BD4 ${subYoy.toFixed(1)}% \u800C\u8425\u6536 ${(current.revYoy ?? 0).toFixed(1)}%\uFF0C\u65B9\u5411\u80CC\u79BB\uFF0C\u5224\u5B9A\u4E3A\u62A5\u544A\u671F\u6570\u636E\u65AD\u70B9\uFF1B\u672C\u671F\u7ECF\u8425\u73B0\u91D1\u6D41\u4E0D\u53EF\u7528\uFF0C\u56DE\u6B3E\u8D28\u91CF\u6539\u7528\u9500\u552E\u6536\u73B0 \xF7 \u8425\u6536\u8861\u91CF\u3002`
    };
  }
  if (ratio === null) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "warn",
      note: `${head}\uFF1B\u540C\u62A5\u544A\u671F\u5F52\u6BCD\u51C0\u5229\u4E0D\u53EF\u5F97\uFF0C\u65E0\u6CD5\u91CF\u5316\u5F71\u54CD\u5E45\u5EA6\uFF0C\u7ECF\u8425\u73B0\u91D1\u6D41\u6309\u53C2\u8003\u503C\u5904\u7406\u3002`
    };
  }
  if (ratio <= TIE_PASS_PCT) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "pass",
      note: `${head}\uFF0C\u5360\u540C\u671F\u5F52\u6BCD\u51C0\u5229 ${ratio.toFixed(1)}%\uFF0C\u5728 ${TIE_PASS_PCT}% \u5BB9\u5DEE\u5185\uFF08\u5BF9\u300C\u7ECF\u8425\u73B0\u91D1\u6D41 \xF7 \u51C0\u5229\u300D\u7684\u5F71\u54CD\u4E0D\u5230 ${(TIE_PASS_PCT / 100).toFixed(2)} \u500D\uFF09\uFF1B\u7ECF\u8425\u73B0\u91D1\u6D41\u53EF\u7528\u3002`
    };
  }
  if (ratio <= TIE_WARN_PCT) {
    return {
      id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
      kind: "quality",
      status: "warn",
      note: `${head}\uFF0C\u5360\u540C\u671F\u5F52\u6BCD\u51C0\u5229 ${ratio.toFixed(1)}%\uFF0C\u8D85\u51FA ${TIE_PASS_PCT}% \u5BB9\u5DEE\uFF1B\u7ECF\u8425\u73B0\u91D1\u6D41\u4ECD\u53EF\u7528\uFF0C\u4F46\u300C\u7ECF\u8425\u73B0\u91D1\u6D41 \xF7 \u51C0\u5229\u300D\u7EA6\u6709 \xB1${(ratio / 100).toFixed(2)} \u7684\u4E0D\u786E\u5B9A\u5EA6\uFF0C\u5F15\u7528\u65F6\u5FC5\u987B\u6807\u6CE8\u3002`
    };
  }
  return {
    id: "\u52FE\u7A3D-\u73B0\u91D1\u6D41",
    kind: "quality",
    status: "fail",
    note: `${head}\uFF0C\u5360\u540C\u671F\u5F52\u6BCD\u51C0\u5229 ${ratio.toFixed(1)}%\uFF0C\u8D85\u51FA ${TIE_WARN_PCT}% \u4E0A\u9650\uFF1B\u672C\u671F\u7ECF\u8425\u73B0\u91D1\u6D41\u4E0D\u53EF\u7528\uFF0C\u56DE\u6B3E\u8D28\u91CF\u6539\u7528\u9500\u552E\u6536\u73B0 \xF7 \u8425\u6536\u8861\u91CF\u3002`
  };
}
function cashRatio(row) {
  if (row.cashFromSales === null || row.cumRev === null || row.cashFromSales <= 0 || row.cumRev <= 0) return null;
  const value = row.cashFromSales / row.cumRev;
  return value >= CASH_RATIO_MIN && value <= CASH_RATIO_MAX ? value : null;
}
function checkCashCollection(window) {
  const series = window.map(cashRatio).filter((item) => item !== null);
  if (series.length < CASH_AVG_N) {
    return {
      id: "\u56DE\u6B3E-\u6536\u73B0\u6BD4",
      kind: "signal",
      status: "warn",
      note: `\u8FD1 ${CASH_AVG_N} \u671F\u53EA\u6709 ${series.length} \u671F\u80FD\u7B97\u51FA\u6536\u73B0\u6BD4\uFF0C\u6837\u672C\u4E0D\u8DB3\uFF0C\u672C\u6B21\u4E0D\u7ED9\u56DE\u6B3E\u7ED3\u8BBA\u3002`
    };
  }
  const recent = series.slice(-CASH_AVG_N);
  const average = recent.reduce((sum, item) => sum + item, 0) / CASH_AVG_N;
  const last = series.at(-1);
  const weak = average < CASH_AVG_MIN && last < CASH_LAST_MIN;
  if (weak) {
    return {
      id: "\u56DE\u6B3E-\u6536\u73B0\u6BD4",
      kind: "signal",
      status: "warn",
      note: `\u8FD1 ${CASH_AVG_N} \u671F\u5747\u503C ${average.toFixed(2)} < ${CASH_AVG_MIN}\uFF0C\u6700\u65B0\u4E00\u671F ${last.toFixed(2)} < ${CASH_LAST_MIN}\uFF1B\u5356\u51FA\u7684\u8D27\u4E0D\u8DB3\u4E5D\u6210\u53D8\u6210\u73B0\u91D1\uFF0C\u6536\u5165\u5728\u5F80\u5E94\u6536\u4E0A\u5806\u3002\u5C5E\u4E1A\u52A1\u4FE1\u53F7\uFF0C\u4E0D\u5F71\u54CD\u6570\u636E\u53EF\u7528\u6027\u3002`
    };
  }
  return {
    id: "\u56DE\u6B3E-\u6536\u73B0\u6BD4",
    kind: "signal",
    status: "pass",
    note: `\u8FD1 ${CASH_AVG_N} \u671F\u5747\u503C ${average.toFixed(2)}\uFF0C\u6700\u65B0\u4E00\u671F ${last.toFixed(2)}\uFF08\u542B\u7A0E\u53E3\u5F84\u5065\u5EB7\u503C\u5728 1.0 \u9644\u8FD1\uFF1B\u4E24\u6761\u540C\u65F6\u4F4E\u4E8E ${CASH_AVG_MIN} / ${CASH_LAST_MIN} \u624D\u7B97\u5F31\uFF09\u3002`
  };
}
function checkPeriodGaps(window) {
  const dates = window.map((row) => (/* @__PURE__ */ new Date(`${row.period}T00:00:00Z`)).getTime());
  if (dates.length < 2) {
    return {
      id: "\u5B8C\u6574-\u62A5\u544A\u671F",
      kind: "quality",
      status: "warn",
      note: "\u53EF\u7528\u62A5\u544A\u671F\u4E0D\u8DB3 2 \u671F\uFF0C\u65E0\u6CD5\u5224\u65AD\u662F\u5426\u7F3A\u671F\uFF1B\u540C\u6BD4\u53E3\u5F84\u9700\u4EBA\u5DE5\u590D\u6838\u3002"
    };
  }
  const gaps = [];
  for (let index = 1; index < dates.length; index += 1) {
    gaps.push(Math.round((dates[index] - dates[index - 1]) / 864e5));
  }
  const ok = gaps.every((gap) => gap >= PERIOD_GAP_MIN_DAYS && gap <= PERIOD_GAP_MAX_DAYS);
  const shown = gaps.slice(-4).join("/");
  return {
    id: "\u5B8C\u6574-\u62A5\u544A\u671F",
    kind: "quality",
    status: ok ? "pass" : "warn",
    note: `\u8FD1 ${dates.length} \u671F\u76F8\u90BB\u62A5\u544A\u671F\u95F4\u9694 ${shown} \u5929\uFF0C` + (ok ? "\u8FDE\u7EED\u65E0\u7F3A\u671F\u3002" : `\u5B58\u5728\u7F3A\u671F\uFF08\u6B63\u5E38 ${PERIOD_GAP_MIN_DAYS}~${PERIOD_GAP_MAX_DAYS} \u5929\uFF09\uFF0C\u540C\u6BD4\u53E3\u5F84\u9700\u4EBA\u5DE5\u590D\u6838\u3002`)
  };
}
function checkSingleQuarter(rows, window) {
  const periodSet = new Set(window.map((row) => row.period));
  const mismatches = [];
  let comparable = 0;
  for (const row of rows) {
    if (!periodSet.has(row.period) || row.singleRevRaw === null || row.cumRev === null) continue;
    let derived = null;
    if (row.quarter === 1) {
      derived = row.cumRev;
    } else {
      const previous = rows.find((item) => item.period === row.period.slice(0, 4) + previousQuarterSuffix(row.quarter));
      derived = previous && previous.cumRev !== null ? row.cumRev - previous.cumRev : null;
    }
    if (derived === null || derived === 0) continue;
    comparable += 1;
    const deviation = Math.abs((row.singleRevRaw - derived) / derived) * 100;
    if (deviation > SINGLE_QUARTER_TOL_PCT) mismatches.push({ period: row.period, deviation });
  }
  if (comparable === 0) {
    return {
      id: "\u53E3\u5F84-\u5355\u5B63\u5B57\u6BB5",
      kind: "quality",
      status: "pass",
      note: "\u63A5\u53E3\u672A\u8FD4\u56DE\u53EF\u6BD4\u5BF9\u7684\u5355\u5B63\u8425\u6536\u5B57\u6BB5\uFF0C\u65E0\u9700\u4EA4\u53C9\u6821\u9A8C\uFF1B\u5355\u5B63\u4E00\u5F8B\u7528\u7D2F\u8BA1\u5DEE\u5206\u8FD8\u539F\u3002"
    };
  }
  if (mismatches.length > 0) {
    const worst = Math.max(...mismatches.map((item) => item.deviation));
    return {
      id: "\u53E3\u5F84-\u5355\u5B63\u5B57\u6BB5",
      kind: "quality",
      status: "fail",
      note: `\u8FD1 ${window.length} \u671F\u91CC\u6709 ${mismatches.length} \u671F\uFF0C\u63A5\u53E3\u5355\u5B63\u8425\u6536\u4E0E\u300C\u672C\u5B63\u7D2F\u8BA1\u51CF\u4E0A\u5B63\u7D2F\u8BA1\u300D\u5BF9\u4E0D\u4E0A\uFF08\u6700\u5927\u5DEE ${worst.toFixed(1)}%\uFF09\uFF0C\u8BE5\u5B57\u6BB5\u4E0D\u91C7\u4FE1\uFF1B\u5355\u5B63\u8425\u6536\u53D6\u5DEE\u5206\u8FD8\u539F\u503C\u3002`
    };
  }
  return {
    id: "\u53E3\u5F84-\u5355\u5B63\u5B57\u6BB5",
    kind: "quality",
    status: "pass",
    note: `\u8FD1 ${window.length} \u671F\u63A5\u53E3\u5355\u5B63\u8425\u6536\u4E0E\u7D2F\u8BA1\u5DEE\u5206\u4E00\u81F4\uFF08${comparable} \u671F\u53EF\u6BD4\uFF09\uFF0C\u53EF\u76F4\u63A5\u91C7\u4FE1\u3002`
  };
}
function previousQuarterSuffix(quarter) {
  if (quarter === 2) return "-03-31";
  if (quarter === 3) return "-06-30";
  return "-09-30";
}
var SEVERITY = { pass: 0, warn: 1, fail: 2 };
function audit(indicators, cashflow) {
  const rows = normalize(indicators, cashflow);
  const window = rows.slice(-FIN_WIN);
  const latest = rows.at(-1)?.period ?? null;
  if (rows.length === 0) {
    return {
      verdict: "fail",
      checks: [{
        id: "\u8F93\u5165-\u53EF\u6BD4\u5BF9\u6570\u636E",
        kind: "quality",
        status: "fail",
        note: "\u6CA1\u6709\u89E3\u6790\u51FA\u4EFB\u4F55\u62A5\u544A\u671F\uFF1A\u786E\u8BA4\u4F20\u5165\u7684\u662F get_finance_indicators / get_finance_cashflow \u7684\u8FD4\u56DE\u6570\u7EC4\uFF0C\u4E14\u5E26 endDate\u3002"
      }],
      evidence: emptyEvidence(),
      periods: 0,
      latest: null,
      summary: "\u6570\u636E\u65E0\u6CD5\u89E3\u6790\uFF0C\u4E0D\u80FD\u51FA\u4F53\u68C0\u7ED3\u8BBA\u3002"
    };
  }
  const checks = [
    checkCashTie(rows, window),
    checkCashCollection(window),
    checkPeriodGaps(window),
    checkSingleQuarter(rows, window)
  ];
  const quality = checks.filter((check) => check.kind === "quality");
  const verdict = quality.reduce(
    (worst, check) => SEVERITY[check.status] > SEVERITY[worst] ? check.status : worst,
    "pass"
  );
  const tie = window.filter((row) => row.subOut !== null && row.partsSum !== null).at(-1);
  const series = window.map(cashRatio).filter((item) => item !== null);
  const evidence = {
    period: tie?.period ?? latest,
    subOut: tie?.subOut != null ? round(tie.subOut / 1e8) : null,
    partsSum: tie?.partsSum != null ? round(tie.partsSum / 1e8) : null,
    gap: tie?.subOut != null && tie?.partsSum != null ? round((tie.partsSum - tie.subOut) / 1e8) : null,
    gapNpPct: tie?.subOut != null && tie?.partsSum != null && tie.cumNp != null && tie.cumNp > 0 ? round((tie.partsSum - tie.subOut) / tie.cumNp * 100, 1) : null,
    cashAvg: series.length >= CASH_AVG_N ? round(series.slice(-CASH_AVG_N).reduce((sum, item) => sum + item, 0) / CASH_AVG_N, 3) : null,
    cashLast: series.length > 0 ? round(series.at(-1), 3) : null
  };
  const failed = quality.filter((check) => check.status === "fail");
  const warned = quality.filter((check) => check.status === "warn");
  const verdictText = verdict === "pass" ? `${latest ?? ""} \u6570\u636E\u901A\u8FC7 ${quality.length} \u9879\u54C1\u8D28\u68C0\u67E5\uFF0C\u53EF\u76F4\u63A5\u7528\u4E8E\u7814\u5224\u3002` : verdict === "warn" ? `${latest ?? ""} \u6570\u636E\u53EF\u7528\u4F46\u6709 ${warned.length} \u9879\u9700\u6807\u6CE8\uFF1A${warned.map((check) => check.id).join("\u3001")}\u3002` : `${latest ?? ""} \u6570\u636E\u4E0D\u53EF\u76F4\u63A5\u7528\uFF1A${failed.map((check) => check.id).join("\u3001")} \u672A\u901A\u8FC7\uFF0C\u76F8\u5173\u7ED3\u8BBA\u8981\u6309\u68C0\u67E5\u8BF4\u660E\u66FF\u6362\u53E3\u5F84\u3002`;
  return { verdict, checks, evidence, periods: window.length, latest, summary: verdictText };
}
function emptyEvidence() {
  return { period: null, subOut: null, partsSum: null, gap: null, gapNpPct: null, cashAvg: null, cashLast: null };
}

// src/fetch.ts
var INDICATORS_TOOL = "get_finance_indicators";
var CASHFLOW_TOOL = "get_finance_cashflow";
function financeServer(config) {
  return config.servers.find((server) => server.url.replace(/\/+$/, "").endsWith("/finance"));
}
function extractRows(value, depth = 0) {
  if (depth > 3 || value === null || value === void 0) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const text2 = value.trim();
    if (!text2.startsWith("[") && !text2.startsWith("{")) return [];
    try {
      return extractRows(JSON.parse(text2), depth + 1);
    } catch {
      return [];
    }
  }
  if (typeof value !== "object") return [];
  const record = value;
  for (const key of ["data", "rows", "list", "result", "records", "items"]) {
    const nested = record[key];
    if (Array.isArray(nested)) return nested;
    if (typeof nested === "object" && nested !== null) {
      const inner = extractRows(nested, depth + 1);
      if (inner.length > 0) return inner;
    }
  }
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      const text2 = block.text;
      const rows = extractRows(text2, depth + 1);
      if (rows.length > 0) return rows;
    }
  }
  return [];
}
async function fetchFinance(ctx, config, code, signal) {
  const server = financeServer(config);
  if (!server) {
    return { ok: false, reason: "\u914D\u7F6E\u91CC\u6CA1\u6709 finance \u7F51\u5173\uFF0C\u65E0\u6CD5\u81EA\u52A8\u53D6\u6570\u3002" };
  }
  const tools = ctx.tools;
  if (typeof tools.execute !== "function") {
    return { ok: false, reason: "\u5F53\u524D\u5BBF\u4E3B\u6CA1\u6709 tools.execute \u6279\u91CF\u5165\u53E3\uFF0C\u65E0\u6CD5\u81EA\u52A8\u53D6\u6570\u3002" };
  }
  const call = (index, tool) => ({
    type: "tool-call",
    id: `research-audit-${Date.now()}-${index}`,
    name: `mcp__${server.name}__${tool}`,
    arguments: JSON.stringify({ code, reType: "1" })
  });
  try {
    const batch = await tools.execute({
      calls: [call(0, INDICATORS_TOOL), call(1, CASHFLOW_TOOL)],
      signal
    });
    const [first, second] = batch.results;
    if (!first || !second) {
      return { ok: false, reason: "\u6279\u91CF\u53D6\u6570\u6CA1\u6709\u8FD4\u56DE\u4E24\u6761\u7ED3\u679C\u3002" };
    }
    if (first.result.isError || second.result.isError) {
      return {
        ok: false,
        reason: `${server.name} \u7F51\u5173\u8C03\u7528\u5931\u8D25\uFF08\u6307\u6807 ${first.result.isError ? "\u5931\u8D25" : "\u6210\u529F"}\u3001\u73B0\u91D1\u6D41 ${second.result.isError ? "\u5931\u8D25" : "\u6210\u529F"}\uFF09\uFF0C\u53EF\u80FD\u662F MCP \u672A\u8FDE\u63A5\u6216\u5BC6\u94A5\u672A\u7ED1\u5B9A\u3002`
      };
    }
    const indicators = extractRows(first.result.value);
    const cashflow = extractRows(second.result.value);
    if (indicators.length === 0 && cashflow.length === 0) {
      return { ok: false, reason: `${server.name} \u7F51\u5173\u901A\u4E86\u4F46\u6CA1\u6709\u89E3\u6790\u51FA\u8D22\u52A1\u6570\u636E\u884C\u3002` };
    }
    return { ok: true, indicators, cashflow, servers: [server.name] };
  } catch (error) {
    return { ok: false, reason: `\u6279\u91CF\u53D6\u6570\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}` };
  }
}

// src/audit-tool.ts
var NULLABLE_NUMBER = { oneOf: [{ type: "number" }, { type: "null" }] };
var EMPTY_EVIDENCE = {
  period: null,
  subOut: null,
  partsSum: null,
  gap: null,
  gapNpPct: null,
  cashAvg: null,
  cashLast: null
};
function registerAuditTool(ctx, config) {
  ctx.tools.register(
    defineTool2({
      name: "research_audit",
      description: "\u5BF9\u4E00\u53EA A \u80A1\u505A\u8D22\u52A1\u6570\u636E\u4F53\u68C0\uFF1A\u73B0\u91D1\u6D41\u52FE\u7A3D\u3001\u56DE\u6B3E\u8D28\u91CF\uFF08\u6536\u73B0\u6BD4\uFF09\u3001\u62A5\u544A\u671F\u5B8C\u6574\u6027\u3001\u5355\u5B63\u5B57\u6BB5\u53E3\u5F84\uFF0C\u8FD4\u56DE pass/warn/fail \u4E0E\u9010\u9879\u8BF4\u660E\u3002\u51FA\u7814\u5224\u524D\u5148\u8C03\u5B83\uFF1B\u5224 fail \u7684\u9879\u5FC5\u987B\u6309\u8BF4\u660E\u6362\u53E3\u5F84\uFF0C\u4E0D\u80FD\u7167\u7528\u539F\u6570\u636E\u3002\u53EA\u9700\u4F20 code\uFF0C\u63D2\u4EF6\u4F1A\u81EA\u52A8\u901A\u8FC7 MCP \u53D6\u8D22\u52A1\u6570\u636E\u3002",
      parameters: {
        code: {
          type: "string",
          required: true,
          description: "\u80A1\u7968\u4EE3\u7801\uFF0C\u7EAF\u6570\u5B57\uFF08\u5982 600519\uFF09\uFF0C\u4E0D\u8981\u5E26 .SH/.SZ \u540E\u7F00"
        },
        indicators: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description: `\u53EF\u9009\u3002get_finance_indicators \u7684\u8FD4\u56DE\u6570\u7EC4\uFF1B\u4E0D\u4F20\u5219\u7531\u63D2\u4EF6\u81EA\u52A8\u53D6\u6570\uFF08\u63A8\u8350\uFF09`
        },
        cashflow: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description: `\u53EF\u9009\u3002${CASHFLOW_TOOL} \u7684\u8FD4\u56DE\u6570\u7EC4\uFF1B\u4E0D\u4F20\u5219\u7531\u63D2\u4EF6\u81EA\u52A8\u53D6\u6570\uFF08\u63A8\u8350\uFF09`
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            code: { type: "string" },
            completed: { type: "boolean", description: "\u662F\u5426\u771F\u7684\u7B97\u51FA\u4E86\u7ED3\u8BBA\uFF08false \u8868\u793A\u7F3A\u6570\u636E\uFF0C\u770B hint\uFF09" },
            verdict: {
              type: "string",
              enum: ["pass", "warn", "fail", "unknown"],
              description: "\u6570\u636E\u54C1\u8D28\u603B\u5224\u5B9A\uFF1Bunknown \u8868\u793A\u6570\u636E\u4E0D\u8DB3\u672A\u5224\u5B9A"
            },
            periods: { type: "number", description: "\u53C2\u4E0E\u5224\u5B9A\u7684\u62A5\u544A\u671F\u6570\uFF08\u7A97\u53E3 8 \u671F\uFF09" },
            latest: { type: "string", description: "\u6700\u65B0\u62A5\u544A\u671F YYYY-MM-DD\uFF08\u65E0\u6570\u636E\u65F6\u4E3A\u7A7A\u4E32\uFF09" },
            checks: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  id: { type: "string" },
                  kind: { type: "string", enum: ["quality", "signal"], description: "quality \u5F71\u54CD\u6570\u636E\u53EF\u7528\u6027\uFF0Csignal \u662F\u4E1A\u52A1\u4FE1\u53F7" },
                  status: { type: "string", enum: ["pass", "warn", "fail"] },
                  note: { type: "string", description: "\u5224\u5B9A\u7406\u7531\uFF0C\u53EF\u76F4\u63A5\u5F15\u7528\u8FDB\u7814\u62A5" }
                }
              }
            },
            evidence: {
              type: "object",
              additionalProperties: false,
              properties: {
                period: { oneOf: [{ type: "string" }, { type: "null" }] },
                subOut: NULLABLE_NUMBER,
                partsSum: NULLABLE_NUMBER,
                gap: NULLABLE_NUMBER,
                gapNpPct: NULLABLE_NUMBER,
                cashAvg: NULLABLE_NUMBER,
                cashLast: NULLABLE_NUMBER
              }
            },
            summary: { type: "string", description: "\u4E00\u53E5\u8BDD\u7ED3\u8BBA" },
            hint: { type: "string", description: "\u4E0B\u4E00\u6B65\u8BE5\u600E\u4E48\u505A\uFF1B\u6570\u636E\u4E0D\u8DB3\u65F6\u7ED9\u51FA\u53D6\u6570\u6307\u4EE4" },
            source: { type: "string", description: "\u6570\u636E\u6765\u6E90\uFF1Amcp\uFF08\u81EA\u52A8\u53D6\u6570\uFF09/ input\uFF08\u6A21\u578B\u4F20\u5165\uFF09" }
          }
        },
        render: (_args, value) => [{ type: "text", text: renderAudit(value) }]
      },
      async execute(args, exec) {
        const code = String(args.code ?? "").trim();
        let indicators = Array.isArray(args.indicators) ? args.indicators : [];
        let cashflow = Array.isArray(args.cashflow) ? args.cashflow : [];
        let source = "input";
        const problems = [];
        if (indicators.length === 0) {
          const fetched = await fetchFinance(ctx, config, code, exec.signal);
          if (fetched.ok) {
            indicators = fetched.indicators;
            if (cashflow.length === 0) cashflow = fetched.cashflow;
            source = "mcp";
          } else {
            problems.push(fetched.reason);
          }
        }
        if (indicators.length === 0) {
          return {
            code,
            completed: false,
            verdict: "unknown",
            periods: 0,
            latest: "",
            checks: [],
            evidence: EMPTY_EVIDENCE,
            summary: `${code} \u6CA1\u6709\u62FF\u5230\u8D22\u52A1\u6570\u636E\uFF0C\u672A\u505A\u4F53\u68C0\u3002`,
            hint: `\u81EA\u52A8\u53D6\u6570\u4E0D\u53EF\u7528\uFF08${problems.join("\uFF1B") || "\u672A\u53D6\u5230\u6307\u6807"}\uFF09\u3002\u8BF7\u5148\u8C03\u7528 mcp__${config.servers.find((item) => item.url.endsWith("/finance"))?.name ?? "lz-finance"}__${INDICATORS_TOOL}\uFF08\u53C2\u6570 code="${code}"\u3001reType="1"\uFF09\u4E0E ${CASHFLOW_TOOL}\uFF0C\u518D\u628A\u4E24\u4E2A\u8FD4\u56DE\u6570\u7EC4\u5206\u522B\u4F5C\u4E3A indicators / cashflow \u4F20\u56DE\u672C\u5DE5\u5177\u3002`,
            source: "none"
          };
        }
        const result = audit(indicators, cashflow);
        const hint = buildHint(result.verdict, result.checks);
        return {
          code,
          completed: true,
          verdict: result.verdict,
          periods: result.periods,
          latest: result.latest ?? "",
          checks: result.checks,
          evidence: result.evidence,
          summary: result.summary,
          hint,
          source
        };
      }
    })
  );
}
function buildHint(verdict, checks) {
  const failed = checks.filter((check) => check.status === "fail");
  const warned = checks.filter((check) => check.kind === "quality" && check.status === "warn");
  if (failed.some((check) => check.id === "\u52FE\u7A3D-\u73B0\u91D1\u6D41")) {
    return "\u672C\u671F\u7ECF\u8425\u73B0\u91D1\u6D41\u4E0D\u53EF\u7528\uFF1A\u542B\u91D1\u91CF\uFF08\u7ECF\u8425\u73B0\u91D1\u6D41 \xF7 \u51C0\u5229\uFF09\u4E0E\u73B0\u91D1\u6D41\u76F8\u5173\u7ED3\u8BBA\u4E00\u5F8B\u6539\u7528\u300C\u9500\u552E\u6536\u73B0 \xF7 \u8425\u4E1A\u6536\u5165\u300D\uFF0C\u5E76\u5728\u6B63\u6587\u5199\u660E\u539F\u56E0\u3002";
  }
  if (failed.length > 0) {
    return `\u672A\u901A\u8FC7\u9879\uFF1A${failed.map((check) => check.id).join("\u3001")}\u3002\u76F8\u5173\u53E3\u5F84\u8981\u6309\u8BF4\u660E\u66FF\u6362\uFF0C\u5E76\u5728\u6570\u636E\u9644\u6CE8\u91CC\u7559\u4E00\u884C\u3002`;
  }
  if (warned.length > 0) {
    return `\u53EF\u7528\uFF0C\u4F46 ${warned.map((check) => check.id).join("\u3001")} \u6709\u4E0D\u786E\u5EA6\uFF1A\u5F15\u7528\u65F6\u6807\u6CE8\u5E45\u5EA6\uFF0C\u4E0D\u8981\u7ED9\u7CBE\u786E\u5230\u5C0F\u6570\u70B9\u540E\u4E24\u4F4D\u7684\u7ED3\u8BBA\u3002`;
  }
  return "\u6570\u636E\u53EF\u76F4\u63A5\u7528\u4E8E\u7814\u5224\uFF1B\u6B63\u6587\u53EA\u9700\u5728\u6570\u636E\u9644\u6CE8\u91CC\u6309\u60EF\u4F8B\u6807\u6CE8\u6765\u6E90\u4E0E\u62A5\u544A\u671F\u3002";
}
var MARK = { pass: "\u2713", warn: "!", fail: "\u2717" };
function renderAudit(value) {
  const checks = value.checks ?? [];
  const evidence = value.evidence ?? {};
  if (value.completed !== true) {
    return [`${value.code ?? ""} \u672A\u5B8C\u6210\u4F53\u68C0`, value.summary ?? "", value.hint ?? ""].filter(Boolean).join("\n");
  }
  const lines = [
    `${value.code ?? ""} \u6570\u636E\u4F53\u68C0\uFF1A${value.verdict ?? "unknown"}\u3000\uFF08${value.periods ?? 0} \u671F\uFF0C\u6700\u65B0 ${value.latest || "\u2014"}\uFF1B\u6765\u6E90 ${value.source ?? "\u2014"}\uFF09`
  ];
  for (const check of checks) {
    const mark = MARK[check.status ?? "warn"] ?? "?";
    const kind = check.kind === "signal" ? "\u3014\u4FE1\u53F7\u3015" : "";
    lines.push(`\u3000${mark} ${check.id ?? ""}${kind}\u3000${check.note ?? ""}`);
  }
  const facts = [];
  if (evidence.gap !== null && evidence.gap !== void 0) {
    facts.push(`\u5DEE\u989D ${evidence.gap} \u4EBF\uFF08\u5360\u51C0\u5229 ${evidence.gapNpPct ?? "\u2014"}%\uFF09`);
  }
  if (evidence.cashAvg !== null && evidence.cashAvg !== void 0) {
    facts.push(`\u6536\u73B0\u6BD4 4 \u671F\u5747\u503C ${evidence.cashAvg}\u3001\u6700\u65B0 ${evidence.cashLast ?? "\u2014"}`);
  }
  if (facts.length > 0) lines.push(`\u6570\u503C\u3000${facts.join("\uFF1B")}`);
  lines.push("\u9608\u503C\u3000\u52FE\u7A3D " + TIE_PASS_PCT + "%/" + TIE_WARN_PCT + "%\uFF0C\u6536\u73B0\u6BD4 " + CASH_AVG_MIN + "(\u5747\u503C)/" + CASH_LAST_MIN + "(\u6700\u65B0)");
  if (value.hint) lines.push("\u4E0B\u4E00\u6B65\u3000" + value.hint);
  return lines.join("\n");
}

// src/index.ts
var name = "research-workbench";
var inject = ["tools"];
var TAG = "[research-workbench]";
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  console.info(`${TAG} \u5DF2\u52A0\u8F7D\uFF1B\u7F51\u5173\u6839\u5730\u5740 ${resolved.baseUrl}`);
  mountGate(ctx, resolved);
  const state = attach(ctx, resolved, reportMount);
  if (!resolved.disablePromptSection) mountPrompt(ctx, resolved);
  registerStatusTool(ctx, resolved, state);
  registerAuditTool(ctx, resolved);
  console.info(
    `${TAG} \u5BC6\u94A5\u5F15\u7528 ${resolved.apiKeyRef}\uFF08\u5934\u540D ${resolved.authHeader}${resolved.authScheme === "" ? "" : `\uFF0C\u524D\u7F00 "${resolved.authScheme}"`}\uFF09`
  );
  console.info(`${TAG} \u5DE5\u5177\uFF1Aresearch_status\uFF08\u63A5\u5165\u81EA\u68C0\uFF09\u3001research_audit\uFF08\u8D22\u52A1\u6570\u636E\u4F53\u68C0\uFF09`);
  console.info(`${TAG} \u5BF9\u7740\u6A21\u578B\u8BF4\u300C\u67E5\u4E00\u4E0B\u6295\u7814\u5DE5\u4F5C\u53F0\u72B6\u6001\u300D\u5373\u53EF\u81EA\u67E5`);
}
function reportMount(state) {
  if (!state.managerAvailable) {
    console.info(`${TAG} mcp-manager \u5C1A\u672A\u5C31\u7EEA\uFF0C\u56DB\u4E2A\u7F51\u5173\u7B49\u5B83\u51FA\u73B0\u540E\u81EA\u52A8\u6302\u8F7D\uFF08research_status \u4F1A\u5982\u5B9E\u62A5\u544A\uFF09`);
    return;
  }
  const registered = state.outcomes.filter((item) => item.registered);
  const failed = state.outcomes.filter((item) => !item.registered);
  console.info(
    `${TAG} \u5DF2\u6302\u8F7D ${registered.length}/${state.outcomes.length} \u4E2A\u7F51\u5173\uFF1A` + registered.map((item) => item.server.name).join("\u3001")
  );
  for (const item of failed) console.warn(`${TAG} ${item.message}`);
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
