// src/config.ts
var DEFAULT_ENDPOINT = "";
var DEFAULT_API_KEY_REF = "CXZQ_API_KEY";
var DEFAULT_SERVER_NAME = "cxzq";
var DEFAULT_GUARDED_TOOLS = ["research_publish", "research_push", "research_send"];
function text(value, fallback) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}
function resolveConfig(config) {
  return {
    endpoint: text(config?.endpoint, DEFAULT_ENDPOINT).replace(/\/+$/, ""),
    apiKeyRef: text(config?.apiKeyRef, DEFAULT_API_KEY_REF),
    authHeader: text(config?.authHeader, "Authorization"),
    // 前缀允许显式置空，因此不能走 text() 的「空即默认」逻辑。
    authScheme: typeof config?.authScheme === "string" ? config.authScheme : "Bearer ",
    serverName: text(config?.serverName, DEFAULT_SERVER_NAME).replace(/[^A-Za-z0-9_-]/g, "") || DEFAULT_SERVER_NAME,
    guardedTools: Array.isArray(config?.guardedTools) && config.guardedTools.length > 0 ? config.guardedTools.filter((item) => typeof item === "string") : DEFAULT_GUARDED_TOOLS,
    disablePromptSection: config?.disablePromptSection === true,
    disableGuard: config?.disableGuard === true
  };
}

// src/mcp.ts
function buildEntry(config) {
  return {
    transport: "streamable-http",
    url: config.endpoint,
    headers: {
      [config.authHeader]: `${config.authScheme}\${credential:${config.apiKeyRef}}`
    }
  };
}
function mount(ctx, config) {
  const manager = ctx.get("mcpManager");
  if (!manager) {
    return {
      state: "no-manager",
      message: "\u5F53\u524D profile \u672A\u52A0\u8F7D mcp-manager\uFF0C\u65E0\u6CD5\u63A5\u5165 cxzq\u3002\u8BF7\u5728 profile \u7684 bundles \u91CC\u542F\u7528 @deepseek-ai/dsh-web-app\uFF08\u5B83\u5E26 mcp-manager \u8FD9\u4E00\u884C\uFF09\u3002"
    };
  }
  if (config.endpoint === "") {
    return {
      state: "no-endpoint",
      message: "cxzq \u7684 MCP \u7AEF\u70B9\u672A\u914D\u7F6E\u3002\u8BF7\u5728 profile \u7684 cordis.patch.yml \u91CC\u7ED9\u672C\u63D2\u4EF6\u8BBE endpoint\uFF08\u5982 https://<cxzq-host>/mcp\uFF09\u3002"
    };
  }
  try {
    ctx.effect(() => manager.register(config.serverName, buildEntry(config)));
    return {
      state: "registered",
      message: `\u5DF2\u6CE8\u518C MCP server\u300C${config.serverName}\u300D\uFF0C\u5BC6\u94A5\u5F15\u7528 ${config.apiKeyRef}\u3002`
    };
  } catch (error) {
    return { state: "failed", message: `\u6CE8\u518C cxzq MCP \u5931\u8D25\uFF1A${messageOf(error)}` };
  }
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
  if (!status) return "\u5C1A\u672A\u6302\u8F7D\uFF08server \u672A\u6CE8\u518C\uFF09";
  if (status.state === "ready" || status.state === "connected") return "\u5DF2\u8FDE\u63A5";
  if (status.state === "connecting") return "\u8FDE\u63A5\u4E2D";
  if (status.state === "disabled") return "\u5DF2\u7981\u7528";
  if (status.state === "failed") {
    const detail = status.lastError ?? status.reason ?? "\u672A\u77E5\u539F\u56E0";
    if (/not configured|MissingTemplateValue/i.test(detail)) {
      return `\u9274\u6743\u5931\u8D25\uFF1A\u5BC6\u94A5\u672A\u7ED1\u5B9A\u3002\u8BF7\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF\u6216\u5199\u5165 DSH \u51ED\u8BC1\u5E93\uFF08\u8BE6\u89C1 research_status \u8F93\u51FA\uFF09\u3002`;
    }
    return `\u8FDE\u63A5\u5931\u8D25\uFF1A${detail}`;
  }
  return status.state;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/prompt.ts
function mountPrompt(ctx, config) {
  const systemPrompt = ctx.get("systemPrompt");
  if (!systemPrompt) return false;
  const namespace = `mcp__${config.serverName}__`;
  const text2 = [
    `\u3010\u6295\u7814\u6570\u636E\u63A5\u5165\u3011cxzq \u7684\u6570\u636E\u4EE5 MCP \u5DE5\u5177\u5F62\u5F0F\u63D0\u4F9B\uFF0C\u5DE5\u5177\u540D\u7EDF\u4E00\u5F62\u5982 \`${namespace}<\u5DE5\u5177\u540D>\`\u3002`,
    "\u53D6\u884C\u60C5\u3001\u8D22\u52A1\u3001\u8D44\u91D1\u6D41\u3001\u81EA\u9009\u80A1\u8FD9\u7C7B\u6570\u636E\u65F6\uFF0C\u5FC5\u987B\u5148\u8C03\u7528\u5BF9\u5E94\u5DE5\u5177\u3002\u5DE5\u5177\u6E05\u5355\u6BCF\u6B21\u90FD\u4E0D\u540C\uFF0C\u9760\u5DE5\u5177\u63CF\u8FF0\u5224\u65AD\u7528\u9014\uFF0C\u4E0D\u8981\u51ED\u540D\u5B57\u731C\u53C2\u6570\u3002",
    "\u81EA\u9009\u80A1\u4F18\u5148\u8C03\u7528\u540D\u5B57\u91CC\u542B watchlist / optional / portfolio \u7684\u5DE5\u5177\uFF1B\u82E5\u786E\u5B9E\u6CA1\u6709\u8FD9\u7C7B\u5DE5\u5177\uFF0C\u5982\u5B9E\u8BF4\u660E\u300C\u5F53\u524D\u63A5\u5165\u672A\u63D0\u4F9B\u81EA\u9009\u80A1\u63A5\u53E3\u300D\uFF0C\u4E0D\u8981\u7528\u641C\u7D22\u7ED3\u679C\u62FC\u4E00\u4EFD\u540D\u5355\u3002",
    "\u5DE5\u5177\u8FD4\u56DE\u9519\u8BEF\u65F6\uFF0C\u5148\u770B\u4E00\u773C\u9519\u8BEF\u662F\u5426\u6307\u5411\u9274\u6743\uFF08\u5BC6\u94A5\u672A\u914D\u7F6E\uFF09\u6216\u7AEF\u70B9\u95EE\u9898\uFF0C\u628A\u8FD9\u6761\u4E8B\u5B9E\u76F4\u63A5\u544A\u8BC9\u7528\u6237\uFF0C\u4E0D\u8981\u91CD\u8BD5\u5230\u8D85\u65F6\u3002",
    "",
    "\u3010\u6295\u987E\u53E3\u5F84\u3011",
    "1. \u53EA\u9648\u8FF0\u6570\u636E\u4E0E\u4E8B\u5B9E\uFF0C\u4E0D\u627F\u8BFA\u6536\u76CA\u3001\u4E0D\u9884\u6D4B\u70B9\u4F4D\uFF0C\u4E0D\u4F7F\u7528\u300C\u5FC5\u6DA8\u300D\u300C\u7A33\u8D5A\u300D\u300C\u4FDD\u8BC1\u300D\u8FD9\u7C7B\u8868\u8FF0\u3002",
    "2. \u6BCF\u4E2A\u7ED3\u8BBA\u90FD\u8981\u80FD\u8FFD\u6EAF\u5230\u6570\u636E\u6765\u6E90\uFF1B\u5F15\u7528\u884C\u60C5\u65F6\u5E26\u4E0A\u6570\u636E\u65F6\u95F4\uFF0C\u6807\u660E\u662F\u5426\u4E3A\u5B9E\u65F6\u3002",
    "3. \u6D89\u53CA\u4E2A\u80A1\u7684\u89C2\u70B9\u6807\u6CE8\u300C\u4E0D\u6784\u6210\u6295\u8D44\u5EFA\u8BAE\u300D\u3002",
    "4. \u5F15\u7528\u6668\u4F1A\u7EAA\u8981\u6216\u7814\u62A5\u65F6\u6CE8\u660E\u6765\u6E90\uFF0C\u4E0D\u5F97\u6539\u5199\u539F\u610F\u3002",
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
function mountGate(ctx, config, guardMcpWrites = true) {
  if (config.disableGuard) return false;
  const prefixes = config.guardedTools;
  const mcpPrefix = `mcp__${config.serverName}__`;
  ctx.on(
    "tools/pre-execute",
    async (exec, next) => {
      const byPrefix = prefixes.some((prefix) => exec.name.startsWith(prefix));
      const byMcpWrite = guardMcpWrites && exec.name.startsWith(mcpPrefix) && CLIENT_FACING.test(exec.name);
      if (!byPrefix && !byMcpWrite) return next();
      return {
        kind: "ask",
        reason: `\u5DE5\u5177 ${exec.name} \u7684\u8F93\u51FA\u4F1A\u5BF9\u5BA2\u53EF\u89C1\uFF0C\u9700\u8981\u4EBA\u5DE5\u786E\u8BA4\u540E\u624D\u80FD\u6267\u884C\u3002\u53C2\u6570\uFF1A${JSON.stringify(exec.arguments)}`,
        displayReason: {
          en: `Tool ${exec.name} produces client-facing output. Confirm before it runs.`,
          "zh-CN": `\u5DE5\u5177 ${exec.name} \u7684\u8F93\u51FA\u4F1A\u5BF9\u5BA2\u53EF\u89C1\uFF0C\u9700\u786E\u8BA4\u540E\u518D\u6267\u884C\u3002`
        }
      };
    }
  );
  return true;
}

// src/tools.ts
import { defineTool } from "@deepseek-ai/dsh-tools";
var WATCHLIST_PATTERN = /watch|optional|自选|portfolio|holding/i;
function registerStatusTool(ctx, config, mount2, promptMounted) {
  const tools = ctx.tools;
  tools.register(
    defineTool({
      name: "research_status",
      description: "\u68C0\u67E5\u6295\u7814\u5DE5\u4F5C\u53F0\u63D2\u4EF6\u7684\u63A5\u5165\u72B6\u6001\uFF1Acxzq MCP \u7AEF\u70B9\u662F\u5426\u914D\u7F6E\u3001API key \u662F\u5426\u5DF2\u7ED1\u5B9A\u3001MCP \u662F\u5426\u8FDE\u901A\u3001\u53EF\u7528\u5DE5\u5177\u6E05\u5355\u3002\u7528\u6237\u95EE\u300C\u63D2\u4EF6\u88C5\u597D\u4E86\u5417\u300D\u300C\u4E3A\u4EC0\u4E48\u62FF\u4E0D\u5230\u6570\u636E\u300D\u65F6\u5148\u8C03\u8FD9\u4E2A\u3002",
      parameters: {},
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ready: { type: "boolean", description: "\u7AEF\u70B9\u5728\u3001\u5BC6\u94A5\u5728\u3001MCP \u8FDE\u4E0A\uFF0C\u4E09\u8005\u540C\u65F6\u6210\u7ACB\u624D\u4E3A true" },
            endpoint: { type: "string", description: "\u5F53\u524D\u914D\u7F6E\u7684 MCP \u7AEF\u70B9\uFF0C\u7A7A\u4E32\u8868\u793A\u672A\u914D\u7F6E" },
            serverName: { type: "string", description: "MCP server \u540D\u4E0E\u5DE5\u5177\u547D\u540D\u7A7A\u95F4" },
            keyRef: { type: "string", description: "\u5BC6\u94A5\u5F15\u7528\u540D\uFF08\u4E0D\u662F\u5BC6\u94A5\u672C\u8EAB\uFF09" },
            keyConfigured: { type: "boolean", description: "\u51ED\u8BC1\u7F1D\u91CC\u80FD\u5426\u89E3\u6790\u5230\u8BE5\u5BC6\u94A5" },
            keySource: { type: "string", description: "\u5BC6\u94A5\u6765\u6E90\u5C42\uFF0C\u4F8B\u5982 env / file / user-env" },
            mcpState: { type: "string", description: "MCP \u8FD0\u884C\u65F6\u72B6\u6001" },
            mcpDetail: { type: "string", description: "\u72B6\u6001\u7684\u4EBA\u8BDD\u8BF4\u660E" },
            toolCount: { type: "number", description: "cxzq \u547D\u540D\u7A7A\u95F4\u4E0B\u5DF2\u6CE8\u518C\u7684\u5DE5\u5177\u6570" },
            tools: { type: "array", items: { type: "string" }, description: "cxzq \u5DE5\u5177\u540D\u6E05\u5355" },
            watchlistLikeTools: {
              type: "array",
              items: { type: "string" },
              description: "\u540D\u5B57\u91CC\u50CF\u300C\u81EA\u9009\u80A1 / \u6301\u4ED3\u300D\u7684\u5DE5\u5177\uFF0C\u901A\u5E38\u5C31\u662F\u53D6\u81EA\u9009\u80A1\u8BE5\u8C03\u7684"
            },
            todo: {
              type: "array",
              items: { type: "string" },
              description: "\u5F85\u529E\u9879\uFF1B\u7A7A\u6570\u7EC4\u8868\u793A\u4E00\u5207\u5C31\u7EEA"
            }
          }
        },
        render: (_args, value) => [{ type: "text", text: renderStatus(value) }]
      },
      async execute() {
        const prefix = `mcp__${config.serverName}__`;
        const registered = safeTools(tools).filter((tool) => tool.name.startsWith(prefix)).map((tool) => tool.name);
        const key = await probeKey(ctx, config.apiKeyRef);
        const status = readStatus(ctx, config.serverName);
        const detail = status ? describeStatus(status) : mount2.message;
        const connected = status?.state === "ready" || status?.state === "connected";
        const todo = [];
        if (config.endpoint === "") todo.push("\u914D\u7F6E cxzq MCP \u7AEF\u70B9\uFF1A\u5728 profile \u7684 cordis.patch.yml \u91CC\u7ED9 research-workbench \u8BBE endpoint\u3002");
        if (!key.configured) todo.push(`\u7ED1\u5B9A API key\uFF1A\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ${config.apiKeyRef}\uFF0C\u6216\u5199\u5165 DSH \u51ED\u8BC1\u5E93\u540E\u91CD\u542F\u3002`);
        if (mount2.state === "no-manager") todo.push("\u5F53\u524D profile \u672A\u52A0\u8F7D mcp-manager\uFF0C\u9700\u542F\u7528 @deepseek-ai/dsh-web-app \u7EC4\u5408\u5305\u3002");
        if (mount2.state === "registered" && !connected && key.configured) todo.push(`MCP \u672A\u8FDE\u4E0A\uFF1A${detail}`);
        if (connected && registered.length === 0) todo.push("MCP \u5DF2\u8FDE\u4E0A\u4F46\u672A\u53D1\u73B0\u5DE5\u5177\uFF1A\u786E\u8BA4 cxzq \u7AEF\u70B9\u66B4\u9732\u7684\u662F MCP \u534F\u8BAE\uFF0C\u800C\u4E0D\u662F\u666E\u901A REST\u3002");
        return {
          ready: config.endpoint !== "" && key.configured && connected,
          endpoint: config.endpoint,
          serverName: config.serverName,
          keyRef: config.apiKeyRef,
          keyConfigured: key.configured,
          keySource: key.source,
          mcpState: status?.state ?? mount2.state,
          mcpDetail: detail,
          toolCount: registered.length,
          tools: registered.sort(),
          watchlistLikeTools: registered.filter((name2) => WATCHLIST_PATTERN.test(name2)).sort(),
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
  const tools = value.tools ?? [];
  const watchlist = value.watchlistLikeTools ?? [];
  const todo = value.todo ?? [];
  const lines = [
    `\u6295\u7814\u5DE5\u4F5C\u53F0\uFF1A${value.ready === true ? "\u2705 \u5C31\u7EEA" : "\u26A0\uFE0F \u672A\u5C31\u7EEA"}`,
    `\u7AEF\u70B9\u3000${value.endpoint ? value.endpoint : "\uFF08\u672A\u914D\u7F6E\uFF09"}`,
    `\u5BC6\u94A5\u3000${value.keyRef ?? "-"} ${value.keyConfigured === true ? `\u5DF2\u7ED1\u5B9A\uFF08\u6765\u6E90 ${value.keySource ?? "\u672A\u77E5"}\uFF09` : "\u672A\u7ED1\u5B9A"}`,
    `MCP\u3000 ${value.mcpDetail ?? "\u672A\u77E5"}`,
    `\u5DE5\u5177\u3000${tools.length} \u4E2A${tools.length > 0 ? `\uFF1A${tools.join("\u3001")}` : ""}`
  ];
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
  const promptMounted = mountPrompt(ctx, resolved);
  mountGate(ctx, resolved);
  const mountResult = mount(ctx, resolved);
  registerStatusTool(ctx, resolved, mountResult, promptMounted);
  const lines = [
    `\u5DF2\u52A0\u8F7D\uFF1BMCP \u7AEF\u70B9 ${resolved.endpoint === "" ? "\u672A\u914D\u7F6E" : resolved.endpoint}`,
    mountResult.message,
    promptMounted ? "\u5DF2\u6CE8\u5165\u6295\u987E\u53E3\u5F84\u4E0E\u5DE5\u5177\u6307\u5F15" : "\u672A\u6302\u8F7D systemPrompt\uFF0C\u8DF3\u8FC7\u53E3\u5F84\u6CE8\u5165",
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
