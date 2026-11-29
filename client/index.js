/**
 * 智投工作台 · 客户端面板。
 *
 * 三件事：
 *   1) 往侧边栏导航列表里加一行「智投工作台」（带图标）—— `sidebar.panellist`
 *   2) 点它时在右侧主区域渲染仪表盘 —— `main` keyed slot，key 与 id 必须同名
 *   3) 面板里直接绑 API key —— 装完最卡人的一步，不再需要用户去改文件
 *
 * 版面按「用户此刻要做什么」排，不按「我们有几块数据」排：
 *   未绑 key —— 整块首要操作区占第一屏，输入框整行铺开，按钮独立成块；
 *   已绑 key —— 收成一条窄状态带，把版面让给网关与工具。
 *
 * 数据只认宿主那两条路由（`api/dsh-research-workbench/status` 读、
 * `.../key` 写），页面自己不做任何关于「连没连上」的推断 —— 否则面板和
 * research_status 会出现两套口径。
 *
 * 打包约束：本文件由 scripts/build.mjs 打成 CJS，再裹进
 * `window.__ModuleLoader__.load({ id, factory })`。react 走 external，
 * 由宿主的加载器在 factory(require) 里提供。
 */
import { Component, createElement as h, useCallback, useEffect, useRef, useState } from 'react'

const PANEL_ID = 'research-workbench'
const STATUS_URL = 'api/dsh-research-workbench/status'
const KEY_URL = 'api/dsh-research-workbench/key'

/* ── 样式 ─────────────────────────────────────────────────────────────────
 * 全部走宿主的别名变量（--dsw-alias-*），深浅主题自动跟随；括号里是兜底值，
 * 万一变量改名也不会变成透明字。
 *
 * 两条硬规矩，都是踩过坑写下的：
 *   · 宽度一律用 grid 的 minmax(0,1fr) 定，不靠 flex-basis。宿主的全局样式
 *     会把 flex 子项的基准宽度压掉，输入框会缩成一百多像素。
 *   · 任何 `...children` 展开前先归一化成数组，否则单个子节点会抛
 *     "Spread syntax requires ...iterable"。
 */
const BRAND_DEEP = '#0B3D91'
const BRAND = '#1B62D6'

const CSS = `
.rw-root{height:100%;overflow:auto;box-sizing:border-box;padding:22px 28px 64px;color:var(--dsw-alias-label-primary,#1a1a1a);font-family:inherit;-webkit-font-smoothing:antialiased;text-align:left}
.rw-shell{max-width:1080px;margin:0 auto}

/* ── 顶栏 ── */
.rw-top{display:flex;align-items:flex-start;gap:13px;margin-bottom:20px}
.rw-mark{width:44px;height:44px;border-radius:13px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(140deg,${BRAND_DEEP},${BRAND} 68%,#3B82F6);box-shadow:0 10px 24px -13px rgba(11,61,145,.95)}
.rw-toptext{min-width:0;padding-top:1px}
.rw-h1{margin:0;font-size:19px;line-height:1.28;font-weight:600;letter-spacing:-.012em;display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.rw-tagline{margin:6px 0 0;font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.rw-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 auto;padding-top:3px}

/* ── 通用件 ── */
.rw-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 13px;border-radius:9px;border:1px solid var(--dsw-alias-border-l,#e3e3e3);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5f5f5f);font-size:12.5px;font-family:inherit;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.rw-btn:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-btn[disabled]{opacity:.5;cursor:default}
.rw-badge{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;font-size:11.8px;font-weight:500;white-space:nowrap;flex:0 0 auto}
.rw-badge.ok{color:var(--dsw-alias-state-success-primary,#0a7f4b);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 11%,transparent)}
.rw-badge.warn{color:var(--dsw-alias-state-warn-primary,#a86400);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 13%,transparent)}
.rw-badge.idle{color:var(--dsw-alias-label-secondary,#6b6b6b);background:color-mix(in srgb,var(--dsw-alias-label-secondary,#6b6b6b) 10%,transparent)}
.rw-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}
.rw-dot.live{box-shadow:0 0 0 3px color-mix(in srgb,currentColor 22%,transparent)}
.rw-link{background:none;border:0;padding:0 2px;color:color-mix(in srgb,#2E7BEA 86%,var(--dsw-alias-label-primary,#1a1a1a));font-size:12.8px;font-family:inherit;cursor:pointer;white-space:nowrap}
.rw-link:hover{text-decoration:underline}

/* ── 首要操作区：未绑 key 时占第一屏 ── */
.rw-setup{position:relative;border-radius:16px;padding:20px 22px 19px;margin-bottom:24px;overflow:hidden;
border:1px solid color-mix(in srgb,${BRAND} 32%,var(--dsw-alias-border-l,#e3e3e3));
background:linear-gradient(135deg,color-mix(in srgb,${BRAND} 10%,var(--dsw-alias-bg-layer-1,#fff)) 0%,var(--dsw-alias-bg-layer-1,#fff) 56%);
box-shadow:0 14px 34px -26px rgba(11,61,145,.85)}
.rw-setup::after{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,${BRAND_DEEP},${BRAND} 55%,#3B82F6)}
.rw-setup-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:15px}
.rw-setup-icon{width:36px;height:36px;border-radius:11px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
background:color-mix(in srgb,${BRAND} 15%,transparent);color:color-mix(in srgb,#2E7BEA 82%,var(--dsw-alias-label-primary,#1a1a1a))}
.rw-setup-title{margin:0 0 5px;font-size:15.5px;font-weight:600;line-height:1.35;letter-spacing:-.01em}
.rw-setup-desc{margin:0;font-size:12.8px;line-height:1.65;color:var(--dsw-alias-label-secondary,#5f5f5f);max-width:740px}

.rw-form{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:stretch}
@media (max-width:620px){.rw-form{grid-template-columns:minmax(0,1fr)}}
.rw-field{position:relative;display:flex;align-items:center;min-width:0}
.rw-input{width:100%;height:46px;box-sizing:border-box;padding:0 76px 0 15px;border-radius:11px;
border:1px solid var(--dsw-alias-border-l,#dcdcdc);background:var(--dsw-alias-bg-layer-1,#fff);
color:var(--dsw-alias-label-primary,#1a1a1a);font-size:13.5px;letter-spacing:.02em;
font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);outline:none;
transition:border-color .15s,box-shadow .15s}
.rw-input:focus{border-color:#2E7BEA;box-shadow:0 0 0 3px color-mix(in srgb,#2E7BEA 20%,transparent)}
.rw-input::placeholder{color:var(--dsw-alias-label-tertiary,#9a9a9a);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);letter-spacing:0}
.rw-field-tools{position:absolute;right:6px;display:flex;align-items:center;gap:1px}
.rw-iconbtn{width:32px;height:32px;border-radius:8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#707070);cursor:pointer;display:flex;align-items:center;justify-content:center}
.rw-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,#f0f0f0);color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-submit{height:46px;padding:0 22px;border-radius:11px;border:0;cursor:pointer;white-space:nowrap;
background:linear-gradient(135deg,${BRAND_DEEP},${BRAND});color:#fff;font-size:13.5px;font-weight:500;font-family:inherit;
display:inline-flex;align-items:center;justify-content:center;gap:7px;
box-shadow:0 8px 18px -11px rgba(11,61,145,.95);transition:filter .15s,box-shadow .15s}
.rw-submit:hover{filter:brightness(1.08)}
.rw-submit[disabled]{opacity:.6;cursor:default;filter:none;box-shadow:none}
.rw-spin{width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;animation:rw-rot .7s linear infinite;flex:0 0 auto}
@keyframes rw-rot{to{transform:rotate(360deg)}}

.rw-steps{display:flex;align-items:center;gap:7px 20px;flex-wrap:wrap;margin-top:14px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);line-height:1.5}
.rw-step{display:inline-flex;align-items:center;gap:7px}
.rw-step-n{width:16px;height:16px;border-radius:50%;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;
font-size:10px;font-weight:600;font-variant-numeric:tabular-nums;
background:color-mix(in srgb,${BRAND} 15%,transparent);color:color-mix(in srgb,#2E7BEA 80%,var(--dsw-alias-label-primary,#1a1a1a))}
.rw-msg{display:flex;align-items:flex-start;gap:7px;margin-top:12px;font-size:12.5px;line-height:1.6}
.rw-msg svg{flex:0 0 auto;margin-top:2px}
.rw-msg.error{color:var(--dsw-alias-state-error-primary,#c0392b)}
.rw-msg.success{color:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-msg.warn{color:var(--dsw-alias-state-warn-primary,#a86400)}

/* ── 已绑定：收成一条窄带 ── */
.rw-bound{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:12px;align-items:center;
border-radius:14px;padding:12px 16px;margin-bottom:22px;
border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 26%,var(--dsw-alias-border-l,#e3e3e3));
background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 6%,var(--dsw-alias-bg-layer-1,#fff))}
.rw-bound-mark{width:28px;height:28px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
background:var(--dsw-alias-state-success-primary,#0a7f4b);color:#fff}
.rw-bound-main{min-width:0;display:flex;align-items:center;gap:9px;flex-wrap:wrap;font-size:12.8px;color:var(--dsw-alias-label-secondary,#5f5f5f);line-height:1.5}
.rw-bound-main b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:600;font-size:13px}
.rw-bound-live{display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-state-warn-primary,#a86400);font-size:12px}

/* ── 区块 ── */
.rw-block{margin-bottom:24px}
.rw-block-head{display:flex;align-items:center;gap:9px;margin-bottom:10px;min-height:20px}
.rw-block-title{margin:0;font-size:13px;font-weight:600;letter-spacing:.005em;color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-block-note{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}

/* 网关卡 */
.rw-servers{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
@media (max-width:780px){.rw-servers{grid-template-columns:minmax(0,1fr)}}
.rw-server{position:relative;display:grid;grid-template-rows:auto auto auto;gap:7px;min-height:0;
background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:14px;
padding:14px 16px 13px 18px;overflow:hidden;transition:border-color .2s,box-shadow .2s}
.rw-server::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--dsw-alias-border-l,#e0e0e0);transition:background .3s}
.rw-server.is-ok::before{background:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-server.is-bad::before{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 68%,transparent)}
.rw-server-head{display:flex;align-items:center;gap:8px;min-width:0}
.rw-server-name{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-server-state{margin-left:auto;flex:0 0 auto;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-variant-numeric:tabular-nums}
.rw-server.is-ok .rw-server-state{color:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-server.is-bad .rw-server-state{color:var(--dsw-alias-state-warn-primary,#a86400)}
.rw-server-role{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#5f5f5f)}

/* 待办 */
.rw-todo{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:14px;padding:15px 18px 16px}
.rw-todo-list{display:grid;gap:9px;margin:0;padding:0;list-style:none}
.rw-todo-item{display:grid;grid-template-columns:18px minmax(0,1fr);gap:9px;font-size:12.8px;line-height:1.62;color:var(--dsw-alias-label-secondary,#4f4f4f)}
.rw-todo-n{width:18px;height:18px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:600;
margin-top:1px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 14%,transparent);color:var(--dsw-alias-state-warn-primary,#a86400);font-variant-numeric:tabular-nums}
.rw-ready{display:flex;align-items:center;gap:8px;font-size:12.8px;line-height:1.6;color:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-ready svg{flex:0 0 auto}

/* 只有排障页用得上的等宽块（渲染崩溃时的堆栈） */
.rw-foot{margin-top:22px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;
color:var(--dsw-alias-label-tertiary,#9a9a9a);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);word-break:break-all;line-height:1.6}
.rw-skel{height:104px;border-radius:14px;background:var(--dsw-alias-bg-layer-2,#f4f4f4);animation:rw-pulse 1.4s ease-in-out infinite}
@keyframes rw-pulse{0%,100%{opacity:.5}50%{opacity:1}}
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

function Glyph({ size = 16, strokeWidth = 1.5, children }) {
  // 只有一个子节点时 React 给的是元素本身而不是数组，直接展开会抛
  // "Spread syntax requires ...iterable"。统一成数组再铺。
  const parts = Array.isArray(children) ? children : children === undefined ? [] : [children]
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    ...parts,
  )
}

const LockIcon = props => h(Glyph, props,
  h('rect', { x: 3.2, y: 7, width: 9.6, height: 6.6, rx: 1.6 }),
  h('path', { d: 'M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7' }),
)

const CheckIcon = props => h(Glyph, props, h('path', { d: 'M3.4 8.4 6.4 11.3 12.6 5' }))

const EyeIcon = props => h(Glyph, props,
  h('path', { d: 'M1.6 8s2.4-4.1 6.4-4.1S14.4 8 14.4 8 12 12.1 8 12.1 1.6 8 1.6 8Z' }),
  h('circle', { cx: 8, cy: 8, r: 1.7 }),
)

const EyeOffIcon = props => h(Glyph, props,
  h('path', { d: 'M2 8s2.4-4.1 6-4.1c1 0 1.9.2 2.7.6' }),
  h('path', { d: 'M13.4 6.1c.6.9.9 1.9.9 1.9S12 12.1 8 12.1c-1 0-1.9-.2-2.7-.6' }),
  h('path', { d: 'M3 3l10 10' }),
)

const PasteIcon = props => h(Glyph, props,
  h('rect', { x: 5.2, y: 3.2, width: 7.4, height: 10, rx: 1.4 }),
  h('path', { d: 'M6.6 3.2V2.3a1 1 0 0 1 1-1' }),
  h('path', { d: 'M8.4 1.3a1 1 0 0 1 1 1v.9' }),
  h('path', { d: 'M3.4 5.4v8.2a1.2 1.2 0 0 0 1.2 1.2h1' }),
)

const RefreshIcon = props => h(Glyph, props,
  h('path', { d: 'M13.2 7.4a5.2 5.2 0 1 0-1.3 3.6' }),
  h('path', { d: 'M13.4 2.9v4.5H8.9' }),
)

const WarnIcon = props => h(Glyph, props,
  h('path', { d: 'M8 2.4 14.2 13H1.8L8 2.4Z' }),
  h('path', { d: 'M8 6.4v3.1' }),
  h('path', { d: 'M8 11.3h.01' }),
)

const InfoIcon = props => h(Glyph, props,
  h('circle', { cx: 8, cy: 8, r: 6.2 }),
  h('path', { d: 'M8 7.2v4' }),
  h('path', { d: 'M8 4.9h.01' }),
)

/* ── 数据 ────────────────────────────────────────────────────────────────── */

const EMPTY = { phase: 'loading', ok: true, value: undefined, error: '', at: 0 }

function useStatus() {
  const [state, setState] = useState(EMPTY)

  // silent：轮询时不动骨架屏，否则网关卡会每 1.2 秒闪一次。
  const load = useCallback(async (silent = false) => {
    if (!silent) setState(previous => ({ ...previous, phase: 'loading' }))
    try {
      const url = new URL(STATUS_URL, document.baseURI).href
      const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' })
      const body = await response.json()
      if (body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      setState({ phase: 'ready', ok: true, value: body.value, error: '', at: Date.now() })
    } catch (error) {
      // 轮询里偶尔失败不该把已经画好的面板打散：静默模式只更新错误文案。
      setState(previous => (silent && previous.value !== undefined
        ? { ...previous, error: String(error?.message ?? error), at: Date.now() }
        : {
          phase: 'error',
          ok: false,
          value: undefined,
          error: String(error?.message ?? error),
          at: Date.now(),
        }))
    }
  }, [])

  useEffect(() => { void load() }, [load])
  return { state, reload: load }
}

/* ── 绑 key ───────────────────────────────────────────────────────────────
 * 两个形态：
 *   · 未绑定 / 点了「更换」—— 首要操作区，输入框整行铺开；
 *   · 已绑定 —— 一条 56px 高的窄带，不再抢版面。
 */
function KeyCard(props) {
  const { value, following, onBound } = props
  const configured = value?.keyConfigured === true
  const writable = value?.keyWritable !== false
  const [open, setOpen] = useState(configured !== true)
  const [draft, setDraft] = useState('')
  const [reveal, setReveal] = useState(false)
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const [warnings, setWarnings] = useState([])
  const inputRef = useRef(null)

  // 未绑定时必须展开：这是页面上唯一该做的事。
  useEffect(() => {
    if (!configured) setOpen(true)
  }, [configured])

  useEffect(() => {
    if (open && inputRef.current) inputRef.current.focus()
  }, [open])

  const submit = useCallback(async () => {
    const apiKey = draft.trim()
    if (apiKey === '') {
      setPhase('error')
      setMessage('还没粘贴 key。从 cxzq 平台复制一串 CXZQ_ 开头的密钥，贴进上面的框里。')
      inputRef.current?.focus()
      return
    }
    setPhase('saving')
    setMessage('')
    setWarnings([])
    try {
      const response = await fetch(new URL(KEY_URL, document.baseURI).href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ apiKey }),
      })
      const body = await response.json().catch(() => null)
      if (body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      setPhase('saved')
      setWarnings(Array.isArray(body.value?.warnings) ? body.value.warnings : [])
      setDraft('')
      setReveal(false)
      setOpen(false)
      onBound?.()
    } catch (error) {
      setPhase('error')
      setMessage(String(error?.message ?? error))
    }
  }, [draft, onBound])

  const paste = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText()
      const cleaned = String(text ?? '').trim()
      if (cleaned === '') {
        inputRef.current?.focus()
        return
      }
      setDraft(cleaned)
      setPhase('idle')
      setMessage('')
      inputRef.current?.focus()
    } catch {
      // 剪贴板被浏览器策略挡了：退回到「自己去按 ⌘V」，不弹错误打扰。
      inputRef.current?.focus()
      setPhase('warn')
      setMessage('浏览器没让读剪贴板，点进输入框按 ⌘V 粘贴即可。')
    }
  }, [])

  const onKeyDown = event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  }

  // 已绑定且不编辑 —— 收成一条窄带，把版面让给网关。
  if (configured && !open) {
    return h('div', { className: 'rw-bound' },
      h('span', { className: 'rw-bound-mark' }, h(CheckIcon, { size: 15, strokeWidth: 2 })),
      h('div', { className: 'rw-bound-main' },
        h('b', null, 'API key 已绑定'),
        h('span', null, '只存在本机'),
        following
          ? h('span', { className: 'rw-bound-live' },
            h('span', { className: 'rw-dot live' }),
            '正在连接…')
          : null,
      ),
      h('button', {
        className: 'rw-btn',
        onClick: () => { setPhase('idle'); setMessage(''); setOpen(true) },
      }, '更换'),
    )
  }

  const saving = phase === 'saving'
  const title = configured ? '更换 API key' : '绑定 API key'
  const desc = configured
    ? '粘贴新的 key 保存后，四个数据网关会用新密钥重新连接。'
    : '粘贴 cxzq 平台的 API key，行情、财务、资讯、自选股四个网关自动连上。密钥只存在本机。'

  return h('div', { className: 'rw-setup' },
    h('div', { className: 'rw-setup-head' },
      h('span', { className: 'rw-setup-icon' }, h(LockIcon, { size: 18, strokeWidth: 1.7 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', { className: 'rw-setup-title' }, title),
        h('p', { className: 'rw-setup-desc' }, desc),
      ),
      configured
        ? h('button', {
          className: 'rw-link',
          style: { marginLeft: 'auto', flex: '0 0 auto' },
          onClick: () => { setOpen(false); setPhase('idle'); setMessage('') },
        }, '取消')
        : null,
    ),

    writable
      ? h('div', { className: 'rw-form' },
        h('div', { className: 'rw-field' },
          h('input', {
            ref: inputRef,
            className: 'rw-input',
            type: reveal ? 'text' : 'password',
            value: draft,
            placeholder: 'CXZQ_xxxxxxxxxxxx…',
            spellCheck: false,
            autoComplete: 'off',
            autoCorrect: 'off',
            autoCapitalize: 'off',
            disabled: saving,
            onChange: event => {
              setDraft(event.target.value)
              if (phase === 'error' || phase === 'warn') { setPhase('idle'); setMessage('') }
            },
            onKeyDown,
            'aria-label': 'cxzq API key',
          }),
          h('div', { className: 'rw-field-tools' },
            h('button', {
              type: 'button',
              className: 'rw-iconbtn',
              onClick: paste,
              title: '从剪贴板粘贴',
              'aria-label': '从剪贴板粘贴',
            }, h(PasteIcon, { size: 15 })),
            h('button', {
              type: 'button',
              className: 'rw-iconbtn',
              onClick: () => setReveal(current => !current),
              title: reveal ? '隐藏' : '显示',
              'aria-label': reveal ? '隐藏密钥' : '显示密钥',
            }, h(reveal ? EyeOffIcon : EyeIcon, { size: 15 })),
          ),
        ),
        h('button', { className: 'rw-submit', onClick: submit, disabled: saving },
          saving ? h('span', { className: 'rw-spin' }) : h(CheckIcon, { size: 15, strokeWidth: 2 }),
          saving ? '正在保存…' : (configured ? '保存新 key' : '保存并连接'),
        ),
      )
      : h('div', { className: 'rw-msg warn' }, h(WarnIcon, { size: 13 }),
        h('span', null, '这个运行环境不允许在面板里保存密钥，请改用环境变量 CXZQ_API_KEY 注入后重启。')),

    phase === 'error'
      ? h('div', { className: 'rw-msg error' }, h(WarnIcon, { size: 13 }), h('span', null, message))
      : phase === 'saved'
        ? h('div', { className: 'rw-msg success' }, h(CheckIcon, { size: 13, strokeWidth: 2 }),
          h('span', null, following ? '已保存，正在连接四个网关…' : '已保存并生效。'))
        : phase === 'warn'
          ? h('div', { className: 'rw-msg warn' }, h(InfoIcon, { size: 13 }), h('span', null, message))
          : writable
            ? h('div', { className: 'rw-steps' },
              h('span', { className: 'rw-step' }, h('span', { className: 'rw-step-n' }, '1'), '在 cxzq 平台复制 API key'),
              h('span', { className: 'rw-step' }, h('span', { className: 'rw-step-n' }, '2'), '粘贴进来，回车即保存'),
              h('span', { className: 'rw-step' }, h('span', { className: 'rw-step-n' }, '3'), '几秒后四个网关自动连上'),
            )
            : null,

    warnings.length === 0 ? null : h('div', null,
      ...warnings.map((text, index) => h('div', { className: 'rw-msg warn', key: String(index) },
        h(WarnIcon, { size: 13 }), h('span', null, text)))),
  )
}

/* ── 仪表盘 ──────────────────────────────────────────────────────────────── */

// 网关 id（lz-market 之类）对用户没意义，只留业务名。
const GATEWAY_LABEL = {
  market: '行情',
  finance: '财务',
  news: '资讯',
  'optional-stock': '自选股',
}

const GATEWAY_KEYS = Object.keys(GATEWAY_LABEL).sort((a, b) => b.length - a.length)

const DETAIL_LABEL = {
  'waiting-credentials': '等待密钥',
  connecting: '连接中',
  error: '连接失败',
  disabled: '已停用',
}

function gatewayName(name) {
  const text = String(name ?? '')
  // 长 key 优先：optional-stock 不能被更短的 stock 抢走。
  for (const key of GATEWAY_KEYS) {
    if (text === key || text.endsWith(`-${key}`)) return GATEWAY_LABEL[key]
  }
  return text
}

// 后端偶尔会吐英文状态值，界面上不能直接露给用户。
function detailLabel(detail) {
  const text = String(detail ?? '')
  if (text === '已连接') return '已连接'
  if (DETAIL_LABEL[text] !== undefined) return DETAIL_LABEL[text]
  if (/[\u4e00-\u9fa5]/.test(text)) return text
  return '未连接'
}

// 未绑 key 时四个网关都是「等待密钥」，原因写在卡片右侧就够了，不必每张卡
// 再拖一行分隔线 —— 四行重复的灰字会把版面撑散。
function serverCard(server) {
  const ok = server.detail === '已连接'
  return h('div', { className: `rw-server ${ok ? 'is-ok' : 'is-bad'}`, key: server.name },
    h('div', { className: 'rw-server-head' },
      h('span', { className: `rw-badge ${ok ? 'ok' : 'warn'}` }, h('span', { className: 'rw-dot' }), ok ? '已连接' : '未连接'),
      h('span', { className: 'rw-server-name' }, gatewayName(server.name)),
      // 已连接不用再解释一遍；没连上才需要一个原因，比如「等待密钥」。
      ok ? null : h('span', { className: 'rw-server-state' }, detailLabel(server.detail)),
    ),
    h('div', { className: 'rw-server-role' }, server.label),
  )
}

function block(title, note, children) {
  const parts = Array.isArray(children) ? children : children === undefined ? [] : [children]
  return h('div', { className: 'rw-block' },
    h('div', { className: 'rw-block-head' },
      h('h2', { className: 'rw-block-title' }, title),
      note === undefined || note === null ? null : h('span', { className: 'rw-block-note' }, note)),
    ...parts,
  )
}

function Dashboard({ state, reload }) {
  if (state.phase === 'loading' && state.value === undefined) {
    return h('div', { className: 'rw-servers' },
      h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }),
      h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }))
  }
  if (state.ok !== true) {
    return h('div', { className: 'rw-todo' },
      h('div', { className: 'rw-msg error' }, h(WarnIcon, { size: 13 }), h('span', null, '面板暂时取不到状态')),
      h('div', { style: { marginTop: 12 } },
        h('button', { className: 'rw-btn', onClick: () => { void reload() } }, '重试')),
    )
  }

  const value = state.value
  const servers = value.servers ?? []
  const connected = value.connectedCount ?? 0
  const bound = value.keyConfigured === true
  const allConnected = servers.length > 0 && connected === servers.length
  // 未绑定时「去绑 key / 去改文件」这类待办已经被上面的卡片接管，留着只是噪音；
  // 提到 profile、MCP 端点的那几条是给开发者看的，普通用户读不懂。
  const todo = (value.todo ?? []).filter(item => {
    const text = String(item)
    if (!bound && text.startsWith('绑定 API key')) return false
    return !/mcp-manager|MCP 端点|profile/i.test(text)
  })

  return h('div', null,
    block('数据网关', `${connected} / ${servers.length} 已连接`, h('div', { className: 'rw-servers' },
      ...servers.map(serverCard))),

    bound && todo.length > 0
      ? block('待办', null, h('div', { className: 'rw-todo' }, h('ol', { className: 'rw-todo-list' },
        ...todo.map((item, index) => h('li', { className: 'rw-todo-item', key: String(index) },
          h('span', { className: 'rw-todo-n' }, String(index + 1)),
          h('span', null, item))))))
      : null,

    allConnected && todo.length === 0
      ? h('div', { className: 'rw-ready' }, h(CheckIcon, { size: 13, strokeWidth: 2 }),
        h('span', null, '四个网关已就绪，直接在对话框里提问即可，例如「看一下贵州茅台最近的资金流」。'))
      : null,
  )
}

export function Workbench() {
  const { state, reload } = useStatus()
  const [following, setFollowing] = useState(false)
  const value = state.value
  const ready = state.ok === true && value?.ready === true
  const bound = value?.keyConfigured === true

  // 保存 key 之后网关要串行重建连接（每个几秒）。这里轻量轮询，
  // 让卡片从「正在重建」自然过渡到「已连接」，用户不用手动刷新。
  // 只依赖 ready 这一位：依赖整个 value 会让定时器每轮重建，超时永远不触发。
  useEffect(() => {
    if (!following) return undefined
    if (ready) {
      setFollowing(false)
      return undefined
    }
    const timer = setInterval(() => { void reload(true) }, 1200)
    const stop = setTimeout(() => setFollowing(false), 40000)
    return () => { clearInterval(timer); clearTimeout(stop) }
  }, [following, ready, reload])

  const loading = state.phase === 'loading' && value === undefined
  const badge = loading
    ? h('span', { className: 'rw-badge idle' }, h('span', { className: 'rw-dot' }), '读取中')
    : ready
      ? h('span', { className: 'rw-badge ok' }, h('span', { className: 'rw-dot' }), '就绪')
      : bound
        ? h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }), '连接中')
        : h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }), '待绑定')

  return h('div', { className: 'rw-root' },
    h('div', { className: 'rw-shell' },
      h('div', { className: 'rw-top' },
        h('div', { className: 'rw-mark' }, h(WorkbenchIcon, { size: 24 })),
        h('div', { className: 'rw-toptext' },
          h('h1', { className: 'rw-h1' }, '智投工作台', badge),
          h('p', { className: 'rw-tagline' }, '行情 · 财务 · 资讯 · 自选股，一个 key 全部接通'),
        ),
        h('div', { className: 'rw-actions' },
          h('button', { className: 'rw-btn', onClick: () => { void reload() }, disabled: state.phase === 'loading' },
            h(RefreshIcon, { size: 13 }), '刷新'),
        ),
      ),
      value === undefined ? null : h(KeyCard, { value, following, onBound: () => setFollowing(true) }),
      h(Dashboard, { state, reload }),
    ),
  )
}

/* ── 错误兜底 ─────────────────────────────────────────────────────────────
 * 面板崩了要能看见原因，而不是给宿主留一片空白。宿主的 main slot 没有自己的
 * 错误边界，一处渲染异常就会把整个工作台变成白屏，排查时毫无线索。
 */
class PanelBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[research-workbench] 工作台面板渲染失败', error, info)
  }

  render() {
    const error = this.state.error
    if (error === null || error === undefined) return this.props.children
    return h('div', { className: 'rw-root' },
      h('div', { className: 'rw-shell' },
        h('div', { className: 'rw-todo' },
          h('div', { className: 'rw-msg error' }, h(WarnIcon, { size: 13 }), h('span', null, '工作台面板渲染失败')),
          h('pre', {
            className: 'rw-foot',
            style: { whiteSpace: 'pre-wrap', margin: '10px 0 0', fontSize: 12 },
          }, String(error?.stack ?? error)),
        ),
      ),
    )
  }
}

/* ── 注册 ────────────────────────────────────────────────────────────────── */

export const name = PANEL_ID
export const inject = ['slots']

export function apply(ctx) {
  injectStyles()

  // 主区域：keyed slot，key 必须与下面 panellist 的 id 一致，宿主靠它配对。
  ctx.slots.inject('main', () => ctx.slots.register(
    { name: 'main', key: PANEL_ID },
    () => h(PanelBoundary, null, h(Workbench, null)),
  ))

  // 侧边栏导航行：order 30 落在社区插件那一档，位于「更多」之前。
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => '智投工作台' },
    props => h(WorkbenchIcon, { size: props?.size }),
  ))
}
