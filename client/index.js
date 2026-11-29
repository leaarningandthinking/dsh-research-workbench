/**
 * 智投工作台 · 客户端面板。
 *
 * 两件事：
 *   1) 往侧边栏导航列表里加一行「智投工作台」（带图标）—— `sidebar.panellist`
 *   2) 点它时在右侧主区域渲染仪表盘 —— `main` keyed slot，key 与 id 必须同名
 *
 * 数据只认宿主那条只读路由（`api/dsh-research-workbench/status`），页面自己不做任何
 * 关于「连没连上」的推断 —— 否则面板和 research_status 会出现两套口径。
 *
 * 打包约束：本文件由 scripts/build.mjs 打成 CJS，再裹进
 * `window.__ModuleLoader__.load({ id, factory })`。react 走 external，
 * 由宿主的加载器在 factory(require) 里提供。
 */
import { createElement as h, useCallback, useEffect, useState } from 'react'

const PANEL_ID = 'research-workbench'
const STATUS_URL = 'api/dsh-research-workbench/status'

/* ── 样式 ─────────────────────────────────────────────────────────────────
 * 全部走宿主的别名变量（--dsw-alias-*），深浅主题自动跟随；括号里是兜底值，
 * 万一变量改名也不会变成透明字。
 */
const CSS = `
.rw-root{height:100%;overflow:auto;padding:28px 32px 48px;color:var(--dsw-alias-label-primary,#1a1a1a);font-family:inherit;box-sizing:border-box}
.rw-inner{max-width:1120px;margin:0 auto}
.rw-head{display:flex;align-items:center;gap:12px;margin-bottom:4px}
.rw-title{font-size:22px;font-weight:600;line-height:1.3;margin:0;display:flex;align-items:center;gap:10px}
.rw-sub{color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:13px;margin:0 0 22px}
.rw-spacer{flex:1}
.rw-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l,#e3e3e3);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:13px;cursor:pointer}
.rw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,#f2f2f2)}
.rw-btn[disabled]{opacity:.5;cursor:default}
.rw-badge{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid transparent;flex:0 0 auto;white-space:nowrap}
.rw-badge.ok{color:var(--dsw-alias-state-success-primary,#0a7f4b);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 10%,transparent)}
.rw-badge.warn{color:var(--dsw-alias-state-warn-primary,#a86400);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 12%,transparent)}
.rw-badge.idle{color:var(--dsw-alias-label-secondary,#6b6b6b);background:color-mix(in srgb,var(--dsw-alias-label-secondary,#6b6b6b) 10%,transparent)}
.rw-dot{width:6px;height:6px;border-radius:50%;background:currentColor}
.rw-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:12px}
.rw-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:16px 18px}
.rw-metric-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);margin-bottom:8px}
.rw-metric-value{font-size:24px;font-weight:600;line-height:1.1;letter-spacing:-.01em}
.rw-metric-note{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);margin-top:6px}
.rw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px}
.rw-server{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:10px;min-height:150px;box-sizing:border-box}
.rw-server-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rw-server-name{font-size:14px;font-weight:600;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);white-space:nowrap}
.rw-server-state{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b)}
.rw-server-role{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);line-height:1.5}
.rw-server-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);border-top:1px solid var(--dsw-alias-border-l,#efefef);padding-top:10px;margin-top:auto}
.rw-pill{font-size:12px;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:var(--dsw-alias-label-secondary,#6b6b6b)}
.rw-todo{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:16px 18px;margin-bottom:12px}
.rw-todo h3{margin:0 0 10px;font-size:13px;font-weight:600}
.rw-todo ol{margin:0;padding-left:18px;font-size:13px;line-height:1.75;color:var(--dsw-alias-label-secondary,#555)}
.rw-empty{color:var(--dsw-alias-state-success-primary,#0a7f4b);font-size:13px}
.rw-tools{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.rw-tool{font-size:11.5px;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);padding:2px 7px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:var(--dsw-alias-label-secondary,#555)}
.rw-foot{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);word-break:break-all}
.rw-skel{height:96px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#f4f4f4);animation:rw-pulse 1.4s ease-in-out infinite}
@keyframes rw-pulse{0%,100%{opacity:.55}50%{opacity:1}}
`

let stylesInjected = false
function injectStyles() {
  if (stylesInjected || typeof document === 'undefined') return
  if (document.getElementById(`${PANEL_ID}-styles`) !== null) {
    stylesInjected = true
    return
  }
  const element = document.createElement('style')
  element.id = `${PANEL_ID}-styles`
  element.textContent = CSS
  document.head.appendChild(element)
  stylesInjected = true
}

/* ── 图标 ──────────────────────────────────────────────────────────────────
 * 侧边栏是 16px 多色环境：只用 currentColor 描边，不填色，缩到 16px 仍可辨。
 * 语义取「三根递升的柱子 + 一条上扬折线」= 行情 + 趋势，正是工作台干的事。
 */
export function WorkbenchIcon(props) {
  const size = typeof props?.size === 'number' ? props.size : 16
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    h('path', { d: 'M3.2 13.3h9.6' }),
    h('path', { d: 'M5 13.3V9.7' }),
    h('path', { d: 'M8 13.3V7' }),
    h('path', { d: 'M11 13.3V4.3' }),
    h('path', { d: 'M3 8 6.1 5.7l2.4 1.3L11.9 4' }),
  )
}

/* ── 面板 ────────────────────────────────────────────────────────────────── */

const EMPTY = {
  phase: 'loading',
  ok: true,
  value: undefined,
  error: '',
  at: 0,
}

function useStatus() {
  const [state, setState] = useState(EMPTY)

  const load = useCallback(async () => {
    setState(previous => ({ ...previous, phase: 'loading' }))
    try {
      const url = new URL(STATUS_URL, document.baseURI).href
      const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' })
      const body = await response.json()
      if (body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      setState({ phase: 'ready', ok: true, value: body.value, error: '', at: Date.now() })
    } catch (error) {
      setState({ phase: 'error', ok: false, value: undefined, error: String(error?.message ?? error), at: Date.now() })
    }
  }, [])

  useEffect(() => { void load() }, [load])
  return { state, reload: load }
}

function metric(label, value, note) {
  return h('div', { className: 'rw-card', key: label },
    h('div', { className: 'rw-metric-label' }, label),
    h('div', { className: 'rw-metric-value' }, value),
    note === undefined ? null : h('div', { className: 'rw-metric-note' }, note),
  )
}

function serverCard(server) {
  const ok = server.detail === '已连接'
  return h('div', { className: 'rw-server', key: server.name },
    h('div', { className: 'rw-server-head' },
      h('span', { className: `rw-badge ${ok ? 'ok' : 'warn'}` }, h('span', { className: 'rw-dot' }), ok ? '已连接' : '未连接'),
      h('span', { className: 'rw-server-name' }, server.name),
    ),
    h('div', { className: 'rw-server-role' }, server.label),
    h('div', { className: 'rw-server-foot' },
      h('span', null, server.detail),
      h('span', { className: 'rw-pill' }, `${server.toolCount} 个工具`),
    ),
  )
}

function body(state, reload) {
  if (state.phase === 'loading' && state.value === undefined) {
    return h('div', { className: 'rw-metrics' },
      h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }) )
  }
  if (state.ok !== true) {
    return h('div', { className: 'rw-todo' },
      h('h3', null, '面板取不到数据'),
      h('ol', null, h('li', null, state.error)),
      h('div', { style: { marginTop: 12 } },
        h('button', { className: 'rw-btn', onClick: reload }, '重试')),
      h('div', { className: 'rw-foot', style: { marginTop: 10 } },
        '宿主未注册 api/dsh-research-workbench/status，通常是 profile 里缺 connection 服务。'),
    )
  }

  const value = state.value
  const servers = value.servers ?? []
  const tools = value.tools ?? []
  const todo = value.todo ?? []
  const watchlist = value.watchlistLikeTools ?? []

  return h('div', null,
    h('div', { className: 'rw-metrics' },
      metric('网关连接', `${value.connectedCount ?? 0} / ${servers.length}`, value.ready === true ? '四个网关全部在线' : '见下方逐项状态'),
      metric('已注册工具', String(tools.length), tools.length === 0 ? '还没有工具进来' : '来自四个 MCP 网关'),
      metric('API key', value.keyConfigured === true ? '已绑定' : '未绑定', value.keyConfigured === true ? `来源 ${value.keySource ?? '未知'}` : `引用名 ${value.keyRef ?? '-'}`),
      metric('自选股工具', String(watchlist.length), watchlist.length === 0 ? '当前网关未提供' : '可直接让 agent 调用'),
    ),
    h('div', { className: 'rw-grid' }, ...servers.map(serverCard)),
    todo.length === 0
      ? h('div', { className: 'rw-todo' }, h('h3', null, '待办'), h('div', { className: 'rw-empty' }, '没有待办，直接开始提问即可。'))
      : h('div', { className: 'rw-todo' }, h('h3', null, `待办（${todo.length}）`), h('ol', null, ...todo.map((item, index) => h('li', { key: String(index) }, item)))),
    tools.length === 0 ? null : h('div', { className: 'rw-todo' },
      h('h3', null, `已接入工具（${tools.length}）`),
      h('div', { className: 'rw-tools' }, ...tools.map(name => h('span', { className: 'rw-tool', key: name }, name))),
    ),
    h('div', { className: 'rw-foot' }, `网关根地址 ${value.baseUrl ?? '-'}　·　最后刷新 ${new Date(state.at).toLocaleTimeString()}`),
  )
}

export function Workbench() {
  const { state, reload } = useStatus()
  const ready = state.ok === true && state.value?.ready === true
  const badge = state.phase === 'loading' && state.value === undefined
    ? h('span', { className: 'rw-badge idle' }, h('span', { className: 'rw-dot' }), '读取中')
    : ready
      ? h('span', { className: 'rw-badge ok' }, h('span', { className: 'rw-dot' }), '就绪')
      : h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }), '未就绪')

  return h('div', { className: 'rw-root' },
    h('div', { className: 'rw-inner' },
      h('div', { className: 'rw-head' },
        h('h1', { className: 'rw-title' },
          h(WorkbenchIcon, { size: 22 }),
          h('span', null, '智投工作台'),
        ),
        badge,
        h('div', { className: 'rw-spacer' }),
        h('button', { className: 'rw-btn', onClick: reload, disabled: state.phase === 'loading' }, '刷新'),
      ),
      h('p', { className: 'rw-sub' }, 'cxzq 四网关 · 行情 / 财务 / 资讯 / 自选股，数据经 MCP 直连，密钥不出宿主进程'),
      body(state, reload),
    ),
  )
}

/* ── 注册 ────────────────────────────────────────────────────────────────── */

export const name = PANEL_ID
export const inject = ['slots']

export function apply(ctx) {
  injectStyles()

  // 主区域：keyed slot，key 必须与下面 panellist 的 id 一致，宿主靠它配对。
  ctx.slots.inject('main', () => ctx.slots.register(
    { name: 'main', key: PANEL_ID },
    () => h(Workbench, null),
  ))

  // 侧边栏导航行：order 30 落在社区插件那一档，位于「更多」之前。
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => '智投工作台' },
    props => h(WorkbenchIcon, { size: props?.size }),
  ))
}
