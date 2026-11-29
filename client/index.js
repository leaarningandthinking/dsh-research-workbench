/**
 * 智投工作台 · 客户端面板。
 *
 * 三件事：
 *   1) 往侧边栏导航列表里加一行「智投工作台」（带图标）—— `sidebar.panellist`
 *   2) 点它时在右侧主区域渲染仪表盘 —— `main` keyed slot，key 与 id 必须同名
 *   3) 面板里直接绑 API key —— 装完最卡人的一步，不再需要用户去改文件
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
 * 万一变量改名也不会变成透明字。品牌蓝是唯一硬编码色，深浅底上都够对比。
 */
const CSS = `
.rw-root{height:100%;overflow:auto;padding:26px 30px 48px;color:var(--dsw-alias-label-primary,#1a1a1a);font-family:inherit;box-sizing:border-box}
.rw-inner{max-width:1120px;margin:0 auto}
.rw-head{display:flex;align-items:center;gap:12px;margin-bottom:6px}
.rw-brand{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,#0B3D91,#1B62D6);box-shadow:0 8px 18px -8px rgba(11,61,145,.55);flex:0 0 auto}
.rw-title{font-size:21px;font-weight:600;line-height:1.25;margin:0;letter-spacing:-.01em}
.rw-sub{color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:12.5px;margin:0 0 20px;line-height:1.6}
.rw-spacer{flex:1}
.rw-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l,#e3e3e3);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:13px;cursor:pointer}
.rw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,#f2f2f2)}
.rw-btn[disabled]{opacity:.5;cursor:default}
.rw-badge{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid transparent;flex:0 0 auto;white-space:nowrap}
.rw-badge.ok{color:var(--dsw-alias-state-success-primary,#0a7f4b);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 10%,transparent)}
.rw-badge.warn{color:var(--dsw-alias-state-warn-primary,#a86400);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 12%,transparent)}
.rw-badge.idle{color:var(--dsw-alias-label-secondary,#6b6b6b);background:color-mix(in srgb,var(--dsw-alias-label-secondary,#6b6b6b) 10%,transparent)}
.rw-dot{width:6px;height:6px;border-radius:50%;background:currentColor}

/* ── 绑 key 卡片：未绑定时是页面上第一块该动的东西 ── */
.rw-key{position:relative;border-radius:14px;padding:18px 20px 18px 22px;margin-bottom:14px;border:1px solid var(--dsw-alias-border-l,#e6e6e6);background:
linear-gradient(100deg,color-mix(in srgb,#0B3D91 7%,transparent),transparent 62%),var(--dsw-alias-bg-layer-1,#fff);overflow:hidden}
.rw-key::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,#0B3D91,#3B82F6)}
.rw-key.done{background:linear-gradient(100deg,color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 8%,transparent),transparent 62%),var(--dsw-alias-bg-layer-1,#fff)}
.rw-key.done::before{background:linear-gradient(180deg,#0A7F4B,#22B573)}
.rw-key.compact{padding:13px 18px 13px 22px}
.rw-key-head{display:flex;align-items:center;gap:10px;margin-bottom:7px}
.rw-key-icon{width:28px;height:28px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;background:color-mix(in srgb,#0B3D91 11%,transparent);color:#1552C4}
.rw-key.done .rw-key-icon{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7f4b) 13%,transparent);color:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-key-title{font-size:14.5px;font-weight:600;letter-spacing:-.01em}
.rw-key-desc{font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary,#606060);margin:0 0 14px;max-width:780px}
.rw-key-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.rw-input-wrap{position:relative;flex:1 1 340px;min-width:220px;display:flex;align-items:center}
.rw-input{width:100%;height:40px;padding:0 42px 0 13px;border-radius:10px;border:1px solid var(--dsw-alias-border-l,#dcdcdc);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);font-size:13.5px;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);outline:none;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.rw-input:focus{border-color:#2E7BEA;box-shadow:0 0 0 3px color-mix(in srgb,#2E7BEA 18%,transparent)}
.rw-input::placeholder{color:var(--dsw-alias-label-tertiary,#9a9a9a);font-family:inherit}
.rw-eye{position:absolute;right:5px;width:30px;height:30px;border-radius:8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#707070);cursor:pointer;display:flex;align-items:center;justify-content:center}
.rw-eye:hover{background:var(--dsw-alias-interactive-bg-hover,#f0f0f0)}
.rw-primary{height:40px;padding:0 18px;border-radius:10px;border:0;background:linear-gradient(135deg,#0B3D91,#1B62D6);color:#fff;font-size:13.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;box-shadow:0 6px 14px -8px rgba(11,61,145,.75)}
.rw-primary:hover{filter:brightness(1.09)}
.rw-primary[disabled]{opacity:.62;cursor:default;filter:none;box-shadow:none}
.rw-key-hint{margin-top:11px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);line-height:1.6}
.rw-key-msg{margin-top:11px;font-size:12.5px;line-height:1.6;display:flex;gap:7px;align-items:flex-start}
.rw-key-msg.error{color:var(--dsw-alias-state-error-primary,#c0392b)}
.rw-key-msg.success{color:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-key-msg.warn{color:var(--dsw-alias-state-warn-primary,#a86400)}
.rw-key-line{display:flex;align-items:center;gap:9px;font-size:13px;color:var(--dsw-alias-label-secondary,#606060);flex:1 1 auto;flex-wrap:wrap;line-height:1.5}
.rw-key-line b{color:var(--dsw-alias-label-primary,#1a1a1a);font-weight:600}
.rw-chip{font-size:11.5px;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f2f2f2);color:var(--dsw-alias-label-tertiary,#8a8a8a);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace)}
.rw-link{background:none;border:0;padding:0 2px;color:#1552C4;font-size:13px;cursor:pointer;white-space:nowrap}
.rw-link:hover{text-decoration:underline}
.rw-spin{width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.42);border-top-color:#fff;animation:rw-rot .7s linear infinite}
@keyframes rw-rot{to{transform:rotate(360deg)}}

/* ── 指标与网关 ── */
.rw-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:12px}
.rw-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:15px 17px}
.rw-metric-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);margin-bottom:8px}
.rw-metric-value{font-size:24px;font-weight:600;line-height:1.1;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.rw-metric-note{font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);margin-top:6px;line-height:1.5}
.rw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px}
.rw-server{position:relative;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:15px 17px 15px 19px;display:flex;flex-direction:column;gap:10px;min-height:146px;box-sizing:border-box;overflow:hidden;transition:border-color .2s}
.rw-server::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--dsw-alias-border-l,#e0e0e0);transition:background .3s}
.rw-server.is-ok::before{background:var(--dsw-alias-state-success-primary,#0a7f4b)}
.rw-server.is-bad::before{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#a86400) 70%,transparent)}
.rw-server-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rw-server-name{font-size:14px;font-weight:600;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);white-space:nowrap}
.rw-server-role{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8a8a);line-height:1.55}
.rw-server-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b6b6b);border-top:1px solid var(--dsw-alias-border-l,#efefef);padding-top:10px;margin-top:auto}
.rw-pill{font-size:12px;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:var(--dsw-alias-label-secondary,#6b6b6b)}
.rw-todo{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#e8e8e8);border-radius:12px;padding:16px 18px;margin-bottom:12px}
.rw-todo h3{margin:0 0 10px;font-size:13px;font-weight:600}
.rw-todo ol{margin:0;padding-left:18px;font-size:13px;line-height:1.8;color:var(--dsw-alias-label-secondary,#555)}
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

function Glyph({ size = 16, children }) {
  // 只有一个子节点时 React 给的是元素本身而不是数组，直接展开会抛
  // “Spread syntax requires ...iterable”。统一成数组再铺。
  const parts = Array.isArray(children) ? children : children === undefined ? [] : [children]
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

const SOURCE_LABEL = {
  file: '本机凭证库',
  env: '环境变量',
  'user-env': '.env 文件',
  'project-env': '项目 .env',
}

function sourceLabel(source) {
  if (typeof source !== 'string' || source === '') return '未知来源'
  return SOURCE_LABEL[source] ?? source
}

/* ── 绑 key 卡片 ─────────────────────────────────────────────────────────── */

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
      setMessage('先粘贴 API key，或者点右上角「刷新」看当前状态。')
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

  const onKeyDown = event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  }

  // 已绑定且不编辑 —— 收成一行，把版面让给指标与网关。
  if (configured && !open) {
    const done = phase === 'saved'
    return h('div', { className: `rw-key compact${done || following ? ' done' : ''}` },
      h('div', { className: 'rw-key-head', style: { marginBottom: 0 } },
        h('span', { className: 'rw-key-icon', style: { width: 24, height: 24, borderRadius: 8 } },
          h(CheckIcon, { size: 14 })),
        h('div', { className: 'rw-key-line' },
          h('b', null, 'API key 已绑定'),
          h('span', { className: 'rw-chip' }, value?.keyRef ?? 'CXZQ_API_KEY'),
          h('span', null, `来源 ${sourceLabel(value?.keySource)}`),
          following
            ? h('span', { className: 'rw-key-msg success', style: { margin: 0 } },
              `正在重建网关连接 ${value?.connectedCount ?? 0}/${(value?.servers ?? []).length}…`)
            : null,
        ),
        h('div', { className: 'rw-spacer' }),
        h('button', { className: 'rw-link', onClick: () => { setPhase('idle'); setMessage(''); setOpen(true) } }, '更换'),
      ),
      warnings.length === 0 ? null : h('div', { style: { marginTop: 8 } },
        ...warnings.map((text, index) => h('div', { className: 'rw-key-msg warn', key: String(index) }, text))),
    )
  }

  const saving = phase === 'saving'
  const title = configured ? '更换 API key' : '先绑定 cxzq API key，四个网关才会连上'

  return h('div', { className: 'rw-key' },
    h('div', { className: 'rw-key-head' },
      h('span', { className: 'rw-key-icon' }, h(LockIcon, { size: 15 })),
      h('div', { className: 'rw-key-title' }, title),
      h('div', { className: 'rw-spacer' }),
      configured ? h('button', { className: 'rw-link', onClick: () => { setOpen(false); setPhase('idle'); setMessage('') } }, '取消') : null,
    ),

    h('p', { className: 'rw-key-desc' },
      '密钥只写进本机的 DSH 凭证库（文件权限 0600），保存后在宿主进程内展开给四个网关，'
      + '不经过对话、不进日志、不随报告上传。'),

    writable
      ? h('div', { className: 'rw-key-row' },
        h('div', { className: 'rw-input-wrap' },
          h('input', {
            ref: inputRef,
            className: 'rw-input',
            type: reveal ? 'text' : 'password',
            value: draft,
            placeholder: 'CXZQ_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
            spellCheck: false,
            autoComplete: 'off',
            disabled: saving,
            onChange: event => { setDraft(event.target.value); if (phase === 'error') { setPhase('idle'); setMessage('') } },
            onKeyDown,
            'aria-label': 'cxzq API key',
          }),
          h('button', {
            type: 'button',
            className: 'rw-eye',
            onClick: () => setReveal(current => !current),
            'aria-label': reveal ? '隐藏密钥' : '显示密钥',
            title: reveal ? '隐藏' : '显示',
          }, h(reveal ? EyeOffIcon : EyeIcon, { size: 15 })),
        ),
        h('button', { className: 'rw-primary', onClick: submit, disabled: saving },
          saving ? h('span', { className: 'rw-spin' }) : h(CheckIcon, { size: 15 }),
          saving ? '正在保存…' : (configured ? '保存新 key' : '保存并连接'),
        ),
      )
      : h('div', { className: 'rw-key-msg warn' },
        '当前 profile 没有可写的凭证服务，面板里存不了 key。请把 CXZQ_API_KEY 写进 ~/.dsh/.env 后重启 DSH。'),

    // 状态行：错误 > 成功 > 默认提示。
    phase === 'error'
      ? h('div', { className: 'rw-key-msg error' }, message)
      : phase === 'saved'
        ? h('div', { className: 'rw-key-msg success' },
          following
            ? `已保存。正在用新密钥重建四个网关连接（${value?.connectedCount ?? 0}/${(value?.servers ?? []).length}），几秒后这里会变成已连接。`
            : '已保存并生效。')
        : h('div', { className: 'rw-key-hint' },
          writable
            ? 'key 由 cxzq 平台发放，形如 CXZQ_xxxx…。粘贴后回车即可保存；只填一次，之后可以随时在这里更换。'
            : null),

    warnings.length === 0 ? null : h('div', null,
      ...warnings.map((text, index) => h('div', { className: 'rw-key-msg warn', key: String(index) }, text))),
  )
}

/* ── 面板 ────────────────────────────────────────────────────────────────── */

function metric(label, value, note) {
  return h('div', { className: 'rw-card', key: label },
    h('div', { className: 'rw-metric-label' }, label),
    h('div', { className: 'rw-metric-value' }, value),
    note === undefined ? null : h('div', { className: 'rw-metric-note' }, note),
  )
}

function serverCard(server) {
  const ok = server.detail === '已连接'
  return h('div', { className: `rw-server ${ok ? 'is-ok' : 'is-bad'}`, key: server.name },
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
      h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }), h('div', { className: 'rw-skel' }))
  }
  if (state.ok !== true) {
    return h('div', { className: 'rw-todo' },
      h('h3', null, '面板取不到数据'),
      h('ol', null, h('li', null, state.error)),
      h('div', { style: { marginTop: 12 } },
        h('button', { className: 'rw-btn', onClick: () => { void reload() } }, '重试')),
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
      metric('API key', value.keyConfigured === true ? '已绑定' : '未绑定', value.keyConfigured === true ? `来源 ${sourceLabel(value.keySource)}` : `引用名 ${value.keyRef ?? '-'}`),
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
  const [following, setFollowing] = useState(false)
  const value = state.value
  const ready = state.ok === true && value?.ready === true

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

  const badge = state.phase === 'loading' && value === undefined
    ? h('span', { className: 'rw-badge idle' }, h('span', { className: 'rw-dot' }), '读取中')
    : ready
      ? h('span', { className: 'rw-badge ok' }, h('span', { className: 'rw-dot' }), '就绪')
      : h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }), '未就绪')

  return h('div', { className: 'rw-root' },
    h('div', { className: 'rw-inner' },
      h('div', { className: 'rw-head' },
        h('div', { className: 'rw-brand' }, h(WorkbenchIcon, { size: 23 })),
        h('h1', { className: 'rw-title' }, '智投工作台'),
        badge,
        h('div', { className: 'rw-spacer' }),
        h('button', { className: 'rw-btn', onClick: () => { void reload() }, disabled: state.phase === 'loading' }, '刷新'),
      ),
      h('p', { className: 'rw-sub' }, 'cxzq 四网关 · 行情 / 财务 / 资讯 / 自选股，数据经 MCP 直连，密钥不出宿主进程'),
      value === undefined ? null : h(KeyCard, { value, following, onBound: () => setFollowing(true) }),
      body(state, reload),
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
      h('div', { className: 'rw-inner' },
        h('div', { className: 'rw-todo' },
          h('h3', null, '工作台面板渲染失败'),
          h('pre', {
            className: 'rw-foot',
            style: { whiteSpace: 'pre-wrap', margin: '8px 0 0', fontSize: 12 },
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
