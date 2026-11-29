/**
 * 智投工作台 · 客户端面板。
 *
 * 四件事：
 *   1) 侧边栏加一行「智投工作台」——`sidebar.panellist`
 *   2) 点它时在右侧主区域渲染面板 —— `main` keyed slot，key 与 id 必须同名
 *   3) 面板里绑 API key —— 装完最卡人的一步，不需要用户去改文件
 *   4) 连上之后一键生成工作台，生成完按五个 tab 看研判
 *
 * 版面按「用户此刻要做什么」排，三态分明：
 *   没绑 key  → 绑定卡占第一屏
 *   绑了没生成 → 一张引导卡 + 一个主按钮「开始生成工作台」
 *   生成了    → 顶栏一行状态 + 五个 tab（概览/组合研判/晨会摘要/跟踪卡片/数据覆盖）
 *
 * 数据只认宿主那几条路由（status / snapshot / build / key），页面自己不做任何
 * 「连没连上」「数据够不够」的推断——否则面板和 research_status 会出现两套口径。
 *
 * 打包约束：本文件由 scripts/build.mjs 打成 CJS，再裹进
 * `window.__ModuleLoader__.load({ id, factory })`。react 走 external。
 *
 * 三条硬规矩，都是踩过坑写下的：
 *   · 宽度用 grid 的 minmax(0,1fr) 定，不靠 flex-basis —— 宿主全局样式会压掉
 *     flex 子项基准宽度，输入框会缩成一百多像素。
 *   · 任何 `...children` 展开前先归一化成数组，否则单节点会抛 iterable 错误。
 *   · 涨红跌绿（A 股惯例），与美股相反。
 */
import { Component, createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react'

const PANEL_ID = 'research-workbench'
const STATUS_URL = 'api/dsh-research-workbench/status'
const SNAPSHOT_URL = 'api/dsh-research-workbench/snapshot'
const BUILD_URL = 'api/dsh-research-workbench/build'
const KEY_URL = 'api/dsh-research-workbench/key'

/* ── 配色 ─────────────────────────────────────────────────────────────────
 * 牌蓝色系沿用原工作台（#1A4E7A）；涨跌按 A 股惯例：涨红 #C8322B、跌绿 #12805C。
 * 其余颜色一律走宿主别名变量，深浅主题自动跟随；括号里是兜底值。
 */
const BRAND_DEEP = '#123B5E'
const BRAND = '#1A4E7A'
const BRAND_LIGHT = '#2C6699'
const UP = '#C8322B'
const DOWN = '#12805C'
const WARN = '#B26A00'
const FAIL = '#C0392B'

const CSS = `
.rw-root{height:100%;overflow:auto;box-sizing:border-box;padding:20px 26px 60px;color:var(--dsw-alias-label-primary,#111417);font-family:inherit;-webkit-font-smoothing:antialiased;text-align:left;font-variant-numeric:tabular-nums}
.rw-shell{max-width:1180px;margin:0 auto}
.rw-shell *{box-sizing:border-box}

/* ── 顶栏 ── */
.rw-top{display:flex;align-items:center;gap:12px;margin-bottom:16px;flex-wrap:wrap}
.rw-mark{width:40px;height:40px;border-radius:12px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#fff;
background:linear-gradient(140deg,${BRAND_DEEP},${BRAND} 62%,${BRAND_LIGHT});box-shadow:0 8px 20px -12px rgba(18,59,94,.95)}
.rw-titlebox{min-width:0}
.rw-h1{margin:0;font-size:18px;line-height:1.3;font-weight:600;letter-spacing:-.01em;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rw-sub{margin:4px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 auto}

/* 涨红跌绿：A 股惯例。类名带 rw- 前缀是必须的 —— 裸 .up/.down 会被宿主的
   全局样式覆盖，实测把「涨」渲染成了绿色。 */
.rw-up{color:${UP}}
.rw-down{color:${DOWN}}

/* ── 按钮与徽章 ── */
.rw-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 13px;border-radius:9px;
border:1px solid var(--dsw-alias-border-l,#DDE1E7);background:var(--dsw-alias-bg-layer-1,#fff);
color:var(--dsw-alias-label-secondary,#5B6472);font-size:12.5px;font-family:inherit;cursor:pointer;white-space:nowrap;transition:.15s}
.rw-btn:hover{background:var(--dsw-alias-bg-layer-2,#F1F4F8);color:var(--dsw-alias-label-primary,#111417);border-color:#C9D2DC}
.rw-btn:disabled{opacity:.55;cursor:default}
.rw-btn.primary{border-color:${BRAND};background:linear-gradient(135deg,${BRAND_DEEP},${BRAND});color:#fff;font-weight:500;
box-shadow:0 6px 16px -10px rgba(18,59,94,.95)}
.rw-btn.primary:hover{filter:brightness(1.08);color:#fff}
.rw-btn.lg{height:44px;padding:0 22px;font-size:13.5px;border-radius:11px}
.rw-btn.dot{padding-left:10px}
.rw-badge{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;font-weight:500;white-space:nowrap}
.rw-badge.ok{color:var(--dsw-alias-state-success-primary,#12805C);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12805C) 12%,transparent)}
.rw-badge.warn{color:${WARN};background:color-mix(in srgb,${WARN} 13%,transparent)}
.rw-badge.idle{color:var(--dsw-alias-label-secondary,#5B6472);background:color-mix(in srgb,var(--dsw-alias-label-secondary,#5B6472) 10%,transparent)}
.rw-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}
.rw-link{background:none;border:0;padding:0;color:${BRAND_LIGHT};font-size:12.5px;font-family:inherit;cursor:pointer}
.rw-link:hover{text-decoration:underline}

/* ── 卡片 ── */
.rw-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;
box-shadow:0 1px 2px rgba(16,24,40,.03),0 8px 24px -18px rgba(16,24,40,.18)}
.rw-card-hd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-card-t{margin:0;font-size:13px;font-weight:600;letter-spacing:.01em}
.rw-card-note{margin-left:auto;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-card-bd{padding:14px 16px}

/* ── 引导卡 ── */
.rw-guide{position:relative;overflow:hidden;border-radius:16px;padding:22px 24px;margin-bottom:18px;
border:1px solid color-mix(in srgb,${BRAND} 26%,var(--dsw-alias-border-l,#E6E8EC));
background:linear-gradient(135deg,color-mix(in srgb,${BRAND} 8%,var(--dsw-alias-bg-layer-1,#fff)) 0%,var(--dsw-alias-bg-layer-1,#fff) 58%)}
.rw-guide::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,${BRAND_DEEP},${BRAND_LIGHT})}
.rw-guide-hd{display:flex;align-items:flex-start;gap:11px;margin-bottom:6px}
.rw-guide-icon{width:32px;height:32px;border-radius:9px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
background:color-mix(in srgb,${BRAND} 13%,transparent);color:${BRAND}}
.rw-guide h2{margin:0 0 5px;font-size:15px;font-weight:600;line-height:1.35}
.rw-guide p{margin:0;font-size:12.8px;line-height:1.7;color:var(--dsw-alias-label-secondary,#5B6472);max-width:720px}
.rw-guide-foot{display:flex;align-items:center;gap:14px;margin-top:16px;flex-wrap:wrap}
.rw-guide-hint{font-size:11.8px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.5}

/* ── 进度 ── */
.rw-prog{margin-top:14px}
.rw-prog-top{display:flex;align-items:baseline;gap:8px;font-size:12.5px;margin-bottom:7px}
.rw-prog-stage{color:var(--dsw-alias-label-primary,#111417);font-weight:500}
.rw-prog-num{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11.5px}
.rw-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#E8ECF1);overflow:hidden}
.rw-bar-in{height:100%;border-radius:999px;background:linear-gradient(90deg,${BRAND},${BRAND_LIGHT});transition:width .35s ease}
.rw-bar-in.err{background:${FAIL}}
.rw-err{display:flex;gap:7px;margin-top:10px;font-size:12.3px;line-height:1.6;color:${FAIL}}

/* ── tabs ── */
.rw-tabs{display:flex;gap:8px;margin:0 0 14px;overflow-x:auto;padding-bottom:2px;scrollbar-width:none}
.rw-tabs::-webkit-scrollbar{display:none}
.rw-tab{border:1px solid var(--dsw-alias-border-l,#DDE1E7);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5B6472);
font:inherit;font-size:12.8px;padding:7px 16px;border-radius:9px;cursor:pointer;white-space:nowrap;transition:.15s;display:inline-flex;align-items:center;gap:6px}
.rw-tab:hover{background:var(--dsw-alias-bg-layer-2,#F1F4F8);color:var(--dsw-alias-label-primary,#111417);border-color:#C9D2DC}
.rw-tab.on{background:${BRAND};border-color:${BRAND};color:#fff;font-weight:500}
.rw-tab.on:hover{background:#17456C;border-color:#17456C;color:#fff}
.rw-tab .n{font-size:11px;opacity:.72;font-variant-numeric:tabular-nums}

/* ── KPI ── */
.rw-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media (max-width:900px){.rw-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.rw-kpi{position:relative;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:13px;
padding:13px 15px 12px 17px;min-width:0;overflow:hidden}
.rw-kpi::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:#CBD5E1}
.rw-kpi.ok::before{background:${DOWN}}
.rw-kpi.bad::before{background:${UP}}
.rw-kpi.warn::before{background:${WARN}}
.rw-kpi-k{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-bottom:6px;line-height:1.3}
.rw-kpi-v{font-size:23px;font-weight:600;line-height:1.1;letter-spacing:-.02em}
.rw-kpi-v small{font-size:12px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-left:4px;letter-spacing:0}
.rw-kpi-v.rw-up{color:${UP}}
.rw-kpi-v.rw-down{color:${DOWN}}
.rw-kpi-s{margin-top:5px;font-size:11.3px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.45}

/* ── 概览：列表 + 详情 ── */
.rw-split{display:grid;grid-template-columns:284px minmax(0,1fr);gap:12px;align-items:start}
@media (max-width:880px){.rw-split{grid-template-columns:minmax(0,1fr)}}
.rw-side{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;overflow:hidden}
.rw-search{padding:9px 11px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-search input{width:100%;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:8px;padding:7px 10px;
font:inherit;font-size:12.3px;background:var(--dsw-alias-bg-layer-2,#FCFCFD);color:var(--dsw-alias-label-primary,#111417);outline:none}
.rw-search input:focus{border-color:${BRAND_LIGHT};background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-list{max-height:calc(100vh - 300px);min-height:220px;overflow:auto}
@media (max-width:880px){.rw-list{max-height:260px}}
.rw-item{display:flex;align-items:center;gap:9px;padding:9px 13px;border-bottom:1px solid var(--dsw-alias-border-l,#F2F4F7);cursor:pointer;transition:background .12s}
.rw-item:hover{background:var(--dsw-alias-bg-layer-2,#FAFBFC)}
.rw-item.on{background:color-mix(in srgb,${BRAND} 7%,transparent)}
.rw-item-main{min-width:0;flex:1 1 auto}
.rw-item-n{font-size:12.8px;font-weight:500;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-item-c{font-size:10.8px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-top:2px;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace)}
.rw-item-rt{text-align:right;flex:0 0 auto}
.rw-item-p{font-size:12.8px;font-weight:500;line-height:1.3}
.rw-item-pc{font-size:11px;margin-top:2px}

.rw-detail{padding:0;min-width:0}
.rw-dt-head{padding:14px 16px 12px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-dt-top{display:flex;align-items:flex-start;gap:12px}
.rw-dt-name{font-size:16px;font-weight:600;line-height:1.3;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rw-dt-code{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);margin-top:3px}
.rw-dt-price{margin-left:auto;text-align:right;flex:0 0 auto}
.rw-dt-p{font-size:24px;font-weight:600;letter-spacing:-.02em;line-height:1.1}
.rw-dt-pc{font-size:12.3px;margin-top:3px}
.rw-dt-attr{display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;font-size:11.8px;color:var(--dsw-alias-label-secondary,#5B6472);line-height:1.5}
.rw-dt-attr b{font-weight:500;color:var(--dsw-alias-label-primary,#111417)}
.rw-dt-body{padding:14px 16px}

.rw-sec{margin-bottom:16px}
.rw-sec:last-child{margin-bottom:0}
.rw-sec-t{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#5B6472);margin:0 0 9px;letter-spacing:.02em}
.rw-sec-t .aux{margin-left:auto;font-weight:400;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11.3px}

/* 经营状态条 */
.rw-state{display:flex;align-items:flex-start;gap:9px;padding:11px 13px;border-radius:11px;line-height:1.55;
background:color-mix(in srgb,${BRAND} 6%,transparent);border:1px solid color-mix(in srgb,${BRAND} 16%,transparent)}
.rw-state-l{font-size:12.8px;font-weight:600;color:${BRAND};white-space:nowrap}
.rw-state-r{font-size:11.6px;color:var(--dsw-alias-label-secondary,#5B6472);min-width:0}

/* 指标网格 */
.rw-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
@media (max-width:720px){.rw-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
.rw-metric{padding:9px 11px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#F7F8FA);min-width:0}
.rw-metric-k{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.35}
.rw-metric-v{font-size:14.5px;font-weight:600;margin-top:4px;line-height:1.25;letter-spacing:-.01em}
.rw-metric-v.rw-up{color:${UP}}
.rw-metric-v.rw-down{color:${DOWN}}

/* 表格 */
.rw-tbl{width:100%;border-collapse:collapse;font-size:12px}
.rw-tbl th{text-align:right;font-weight:500;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11px;padding:0 8px 7px;white-space:nowrap;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-tbl th:first-child,.rw-tbl td:first-child{text-align:left;padding-left:0}
.rw-tbl th:last-child,.rw-tbl td:last-child{padding-right:0}
.rw-tbl td{text-align:right;padding:7px 8px;border-bottom:1px solid var(--dsw-alias-border-l,#F5F6F8);white-space:nowrap;font-variant-numeric:tabular-nums}
.rw-tbl tbody tr:last-child td{border-bottom:0}
.rw-tbl .rw-up{color:${UP}}
.rw-tbl .rw-down{color:${DOWN}}
.rw-tbl .period{color:var(--dsw-alias-label-secondary,#5B6472);font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:11.3px}
.rw-tbl-wrap{overflow-x:auto}

/* 命中卡片 */
.rw-hits{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
@media (max-width:880px){.rw-hits{grid-template-columns:minmax(0,1fr)}}
.rw-hit{border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;padding:11px 13px;min-width:0;position:relative;
background:var(--dsw-alias-bg-layer-1,#fff);border-left-width:3px}
.rw-hit.bad{border-left-color:${UP}}
.rw-hit.good{border-left-color:${DOWN}}
.rw-hit.info{border-left-color:${WARN}}
.rw-hit-hd{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px}
.rw-hit-tag{font-size:10.5px;padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-layer-2,#F1F4F8);color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-hit-name{font-size:12.6px;font-weight:600;line-height:1.35}
.rw-hit-stock{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);white-space:nowrap}
.rw-hit-val{font-size:12.3px;color:var(--dsw-alias-label-primary,#111417);line-height:1.55}
.rw-hit-val b{font-weight:600}
.rw-hit-why{margin-top:5px;font-size:11.3px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-hit-act{margin-top:4px;font-size:11.3px;line-height:1.55;color:color-mix(in srgb,${BRAND_LIGHT} 74%,var(--dsw-alias-label-secondary,#5B6472))}

/* 晨会 */
.rw-morn{padding:13px 15px;border-bottom:1px solid var(--dsw-alias-border-l,#F2F4F7)}
.rw-morn:last-child{border-bottom:0}
.rw-morn-hd{display:flex;align-items:center;gap:8px;margin-bottom:5px;flex-wrap:wrap}
.rw-morn-media{font-size:12.6px;font-weight:600}
.rw-morn-date{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-morn-txt{font-size:12.3px;line-height:1.7;color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-morn-more{margin-left:auto;font-size:11.5px}

/* 覆盖 */
.rw-cov{display:flex;align-items:center;gap:10px;padding:10px 2px;border-bottom:1px solid var(--dsw-alias-border-l,#F2F4F7);font-size:12.3px;line-height:1.5}
.rw-cov:last-child{border-bottom:0}
.rw-cov-code{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);flex:0 0 52px}
.rw-cov-name{font-weight:500;flex:0 0 96px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-cov-note{color:var(--dsw-alias-label-secondary,#5B6472);min-width:0}

/* 行业条 */
.rw-bars{display:flex;flex-direction:column;gap:7px}
.rw-barrow{display:grid;grid-template-columns:92px minmax(0,1fr) 52px;gap:9px;align-items:center;font-size:11.8px}
.rw-barlabel{color:var(--dsw-alias-label-secondary,#5B6472);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-bartrack{height:7px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#EEF1F5);overflow:hidden}
.rw-barfill{height:100%;border-radius:999px;background:${BRAND_LIGHT};opacity:.85}
.rw-barval{text-align:right;color:var(--dsw-alias-label-tertiary,#8C95A3);font-variant-numeric:tabular-nums}

/* 空态 */
.rw-empty{padding:26px 16px;text-align:center;font-size:12.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.7}
.rw-foot{margin-top:18px;font-size:11.3px;line-height:1.65;color:var(--dsw-alias-label-tertiary,#8C95A3)}

/* 绑定卡 */
.rw-bind{position:relative;overflow:hidden;border-radius:16px;padding:20px 22px;margin-bottom:16px;
border:1px solid color-mix(in srgb,${BRAND} 28%,var(--dsw-alias-border-l,#E6E8EC));
background:linear-gradient(135deg,color-mix(in srgb,${BRAND} 9%,var(--dsw-alias-bg-layer-1,#fff)) 0%,var(--dsw-alias-bg-layer-1,#fff) 56%)}
.rw-bind::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,${BRAND_DEEP},${BRAND_LIGHT})}
.rw-bind-hd{display:flex;align-items:flex-start;gap:11px;margin-bottom:14px}
.rw-bind-icon{width:34px;height:34px;border-radius:10px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
background:color-mix(in srgb,${BRAND} 14%,transparent);color:${BRAND}}
.rw-bind h2{margin:0 0 4px;font-size:15px;font-weight:600;line-height:1.35}
.rw-bind p{margin:0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-secondary,#5B6472);max-width:700px}
.rw-form{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:9px}
@media (max-width:620px){.rw-form{grid-template-columns:minmax(0,1fr)}}
.rw-input{width:100%;height:44px;padding:0 74px 0 14px;border-radius:11px;border:1px solid var(--dsw-alias-border-l,#DCDCDC);
background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111417);font-size:13px;outline:none;
font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);transition:.15s}
.rw-input:focus{border-color:${BRAND_LIGHT};box-shadow:0 0 0 3px color-mix(in srgb,${BRAND_LIGHT} 18%,transparent)}
.rw-input::placeholder{color:var(--dsw-alias-label-tertiary,#9AA3AF)}
.rw-field{position:relative;display:flex;align-items:center;min-width:0}
.rw-field-tools{position:absolute;right:6px;display:flex;gap:2px}
.rw-iconbtn{width:30px;height:30px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#707070);
cursor:pointer;display:flex;align-items:center;justify-content:center}
.rw-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,#F0F0F0);color:var(--dsw-alias-label-primary,#111417)}
.rw-submit{height:44px;padding:0 20px;border-radius:11px;border:0;cursor:pointer;white-space:nowrap;font-family:inherit;
background:linear-gradient(135deg,${BRAND_DEEP},${BRAND});color:#fff;font-size:13px;font-weight:500;
display:inline-flex;align-items:center;justify-content:center;gap:6px}
.rw-submit:hover{filter:brightness(1.08)}
.rw-submit:disabled{opacity:.6;cursor:default;filter:none}
.rw-msg{display:flex;align-items:flex-start;gap:6px;margin-top:10px;font-size:12.2px;line-height:1.6}
.rw-msg.ok{color:var(--dsw-alias-state-success-primary,#12805C)}
.rw-msg.err{color:${FAIL}}
.rw-msg.warn{color:${WARN}}
.rw-spin{width:13px;height:13px;border-radius:50%;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;animation:rw-rot .7s linear infinite;flex:0 0 auto}
@keyframes rw-rot{to{transform:rotate(360deg)}}
`

/* ── 图标 ─────────────────────────────────────────────────────────────── */

function Glyph(props) {
  const size = props.size ?? 16
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: props.strokeWidth ?? 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    style: props.style,
  }, ...(Array.isArray(props.children) ? props.children : props.children === undefined ? [] : [props.children]))
}

const LockIcon = props => h(Glyph, props,
  h('rect', { x: 3.2, y: 6.6, width: 9.6, height: 6.6, rx: 1.6 }),
  h('path', { d: 'M5.6 6.6V4.9a2.4 2.4 0 0 1 4.8 0v1.7' }),
)

const CheckIcon = props => h(Glyph, props, h('path', { d: 'M3.2 8.4l3.1 3.1 6.5-6.9' }))
const WarnIcon = props => h(Glyph, props,
  h('path', { d: 'M8 2.2l6 10.8H2z' }),
  h('path', { d: 'M8 6.4v3.1' }),
  h('path', { d: 'M8 11.4h.01' }),
)
const RefreshIcon = props => h(Glyph, props,
  h('path', { d: 'M13.4 8a5.4 5.4 0 1 1-1.9-4.1' }),
  h('path', { d: 'M13.6 2.9v3.4h-3.4' }),
)
const PlayIcon = props => h(Glyph, props, h('path', { d: 'M5.4 3.4l6.6 4.6-6.6 4.6z', fill: 'currentColor', stroke: 'none' }))
const SearchIcon = props => h(Glyph, props,
  h('circle', { cx: 7.1, cy: 7.1, r: 4.2 }),
  h('path', { d: 'M10.4 10.4l3 3' }),
)
const ClipIcon = props => h(Glyph, props,
  h('rect', { x: 4.6, y: 2.6, width: 6.8, height: 10.8, rx: 1.4 }),
  h('path', { d: 'M6.6 1.6h2.8v2H6.6z', fill: 'currentColor' }),
)
const KeyIcon = props => h(Glyph, props,
  h('circle', { cx: 5.6, cy: 10.4, r: 2.6 }),
  h('path', { d: 'M7.5 8.5l6 -6.3' }),
  h('path', { d: 'M11.6 4.2l1.8 1.8' }),
)

/* ── 小工具 ───────────────────────────────────────────────────────────── */

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const digits = (value, count = 2) => (value === null ? '—' : value.toFixed(count))
const price = value => (value === null ? '—' : value >= 1000 ? value.toFixed(2) : value.toFixed(2))
const pctText = value => (value === null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`)
const yi = (value, count = 1) => (value === null ? '—' : `${(value / 1e8).toFixed(count)}`)
const tone = value => (value === null || value === 0 ? '' : value > 0 ? 'rw-up' : 'rw-down')

function median(values) {
  const list = values.filter(value => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b)
  if (list.length === 0) return null
  const middle = Math.floor(list.length / 2)
  return list.length % 2 === 0 ? (list[middle - 1] + list[middle]) / 2 : list[middle]
}

function norm(children) {
  return Array.isArray(children) ? children : children === undefined || children === null ? [] : [children]
}

const STATUS_LABEL = { full: '覆盖完整', quote: '仅行情', none: '无数据' }
const STATUS_TONE = { full: 'ok', quote: 'warn', none: 'idle' }

/* ── 数据 ─────────────────────────────────────────────────────────────── */

async function getJSON(url, options) {
  const response = await fetch(url, {
    ...(options ?? {}),
    headers: { accept: 'application/json', ...(options?.headers ?? {}) },
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/**
 * 面板的数据源：接入状态 + 已生成的快照 + 生成进度。
 *
 * 生成中按 1.5s 轮询（后端是「点一下就走」的语义，进度只能靠问）；
 * 空闲时只拉一次，除非用户点刷新。轮询定时器挂在 ref 上，卸载时清掉。
 */
function useWorkbench() {
  const [status, setStatus] = useState(null)
  const [snapshot, setSnapshot] = useState(null)
  const [build, setBuild] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const timer = useRef(null)
  const alive = useRef(true)

  const load = useCallback(async () => {
    try {
      const [statusBody, snapshotBody] = await Promise.all([getJSON(STATUS_URL), getJSON(SNAPSHOT_URL)])
      if (!alive.current) return
      if (statusBody.ok === true) setStatus(statusBody.value)
      if (snapshotBody.ok === true) {
        setSnapshot(snapshotBody.value ?? null)
        setBuild(snapshotBody.build ?? null)
      }
      setError(null)
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [load])

  // 生成中持续轮询；状态一变就重排下一次，避免固定间隔堆积请求。
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    if (build?.state !== 'running') return undefined
    timer.current = setTimeout(() => { void load() }, 1500)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [build, load])

  const start = useCallback(async () => {
    setError(null)
    try {
      const body = await getJSON(BUILD_URL, { method: 'POST' })
      if (body.ok !== true) throw new Error(body.error ?? '生成没启动')
      setBuild(body.build)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => { void load() }, 900)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [load])

  return { status, snapshot, build, error, loading, reload: load, start }
}

/* ── 绑定密钥 ─────────────────────────────────────────────────────────── */

function BindCard({ value, onDone }) {
  const [draft, setDraft] = useState('')
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const input = useRef(null)

  const submit = async () => {
    const key = draft.trim()
    if (key === '') {
      setPhase('error')
      setMessage('先粘贴 key 再保存')
      input.current?.focus()
      return
    }
    setPhase('saving')
    setMessage('')
    try {
      const response = await fetch(KEY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: key }),
      })
      const body = await response.json()
      if (body.ok !== true) throw new Error(body.error ?? '保存失败')
      setDraft('')
      setPhase('saved')
      setMessage('已保存。四个网关正在用新密钥重连，几秒后这里会自动刷新。')
      if (onDone) onDone()
    } catch (failure) {
      setPhase('error')
      setMessage(failure instanceof Error ? failure.message : String(failure))
    }
  }

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (typeof text === 'string' && text.trim() !== '') {
        setDraft(text.trim())
        setPhase('idle')
      }
    } catch {
      input.current?.focus()
    }
  }

  const saving = phase === 'saving'

  return h('div', { className: 'rw-bind' },
    h('div', { className: 'rw-bind-hd' },
      h('span', { className: 'rw-bind-icon' }, h(LockIcon, { size: 17, strokeWidth: 1.7 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, '绑定 cxzq API key'),
        h('p', null, '粘贴一次即可。密钥只写进本机凭证库（权限 0600），不经过对话、不进日志，也不会随报告上传。'),
      ),
    ),
    h('div', { className: 'rw-form' },
      h('div', { className: 'rw-field' },
        h('input', {
          ref: input,
          className: 'rw-input',
          type: 'password',
          value: draft,
          placeholder: 'CXZQ_……',
          spellCheck: false,
          autoComplete: 'off',
          onChange: event => { setDraft(event.target.value); if (phase !== 'idle') { setPhase('idle'); setMessage('') } },
          onKeyDown: event => { if (event.key === 'Enter' && !saving) void submit() },
        }),
        h('div', { className: 'rw-field-tools' },
          h('button', { className: 'rw-iconbtn', title: '从剪贴板粘贴', onClick: () => { void paste() } }, h(ClipIcon, { size: 15 })),
        ),
      ),
      h('button', { className: 'rw-submit', onClick: () => { void submit() }, disabled: saving },
        saving ? h('span', { className: 'rw-spin' }) : h(KeyIcon, { size: 15 }),
        saving ? '保存中' : '保存并连接'),
    ),
    phase === 'error' ? h('div', { className: 'rw-msg err' }, h(WarnIcon, { size: 13 }), h('span', null, message)) : null,
    phase === 'saved' ? h('div', { className: 'rw-msg ok' }, h(CheckIcon, { size: 13, strokeWidth: 2 }), h('span', null, message)) : null,
    value?.keyWritable === false
      ? h('div', { className: 'rw-msg warn' }, h(WarnIcon, { size: 13 }),
        h('span', null, '当前 profile 没有可写的凭证服务，这里存不了 key。请把 CXZQ_API_KEY 写进 ~/.dsh/.env 后重启 DSH。'))
      : null,
  )
}

/* ── 引导：首次生成 ───────────────────────────────────────────────────── */

function GuideCard({ pool, running, onStart, error }) {
  const estimate = pool > 0 ? `约 ${Math.max(10, Math.round(pool * 9 / 6 * 0.6))} 秒` : '二十秒左右'
  return h('div', { className: 'rw-guide' },
    h('div', { className: 'rw-guide-hd' },
      h('span', { className: 'rw-guide-icon' }, h(WorkbenchIcon, { size: 17 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, running ? '正在生成工作台' : '工作台还没生成'),
        h('p', null, running
          ? '正在读取自选股的行情、财务与资讯，算完会自动铺到下面。这个页面可以先放着，切走也不会中断。'
          : '点一下，把账号下的自选股一次性取全：实时行情、财务指标与现金流、资金流、研报公告、券商晨会，'
            + '再算成组合研判与跟踪卡片。数据只留在本机，下次打开直接看，不用重新取。'),
      ),
    ),
    running ? null : h('div', { className: 'rw-guide-foot' },
      h('button', { className: 'rw-btn primary lg', onClick: onStart },
        h(PlayIcon, { size: 14 }), '开始生成工作台'),
      h('span', { className: 'rw-guide-hint' }, `${estimate} · 生成后可随时点右上角刷新`),
    ),
    error ? h('div', { className: 'rw-err' }, h(WarnIcon, { size: 13 }), h('span', null, error)) : null,
  )
}

function ProgressBar({ build }) {
  const done = build?.done ?? 0
  const total = build?.total ?? 0
  const ratio = total > 0 ? Math.min(1, done / total) : 0
  const failed = build?.state === 'error'
  return h('div', { className: 'rw-prog' },
    h('div', { className: 'rw-prog-top' },
      h('span', { className: 'rw-prog-stage' }, build?.stage ?? '准备中'),
      h('span', { className: 'rw-prog-num' }, total > 0 ? `${done} / ${total}` : ''),
    ),
    h('div', { className: 'rw-bar' }, h('div', { className: `rw-bar-in${failed ? ' err' : ''}`, style: { width: `${Math.round(ratio * 100)}%` } })),
    failed ? h('div', { className: 'rw-err' }, h(WarnIcon, { size: 13 }), h('span', null, build.error)) : null,
  )
}

/* ── 概览 ─────────────────────────────────────────────────────────────── */

function Spark({ data, className }) {
  const list = norm(data).filter(value => typeof value === 'number' && Number.isFinite(value))
  if (list.length < 2) return null
  const min = Math.min(...list)
  const max = Math.max(...list)
  const range = max - min || 1
  const step = 100 / (list.length - 1)
  const points = list.map((value, index) => `${(index * step).toFixed(2)},${(28 - ((value - min) / range) * 28).toFixed(2)}`)
  const up = list[list.length - 1] >= list[0]
  return h('svg', {
    className,
    viewBox: '0 0 100 28',
    preserveAspectRatio: 'none',
    width: '100%',
    height: 34,
    style: { display: 'block', overflow: 'visible' },
    'aria-hidden': 'true',
  },
    h('polyline', {
      points: points.join(' '),
      fill: 'none',
      stroke: up ? UP : DOWN,
      strokeWidth: 1.6,
      strokeLinejoin: 'round',
      strokeLinecap: 'round',
      vectorEffect: 'non-scaling-stroke',
    }),
  )
}

function HitCard({ hit, stock }) {
  const cls = hit.kind === '恶化' ? 'bad' : hit.kind === '强化' ? 'good' : 'info'
  return h('div', { className: `rw-hit ${cls}` },
    h('div', { className: 'rw-hit-hd' },
      h('span', { className: 'rw-hit-tag' }, hit.tag),
      h('span', { className: 'rw-hit-name' }, hit.name),
      stock ? h('span', { className: 'rw-hit-stock' }, `${stock.name} ${stock.code}`) : null,
    ),
    h('div', { className: 'rw-hit-val' }, '实测 ', h('b', null, hit.actual), h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#8C95A3)' } }, `　${hit.cond}`)),
    h('div', { className: 'rw-hit-why' }, hit.why),
    hit.kind === '恶化' && hit.act ? h('div', { className: 'rw-hit-act' }, '对策 ', hit.act) : null,
  )
}

function StockDetail({ stock }) {
  if (!stock) {
    return h('div', { className: 'rw-card rw-detail' }, h('div', { className: 'rw-empty' }, '左侧选一只标的看详情'))
  }
  const fin = norm(stock.fin).slice(-4)
  const last = fin[fin.length - 1]
  const cards = norm(stock.cards)
  const events = norm(stock.events)
  const metrics = stock.metrics ?? {}

  return h('div', { className: 'rw-card rw-detail' },
    h('div', { className: 'rw-dt-head' },
      h('div', { className: 'rw-dt-top' },
        h('div', { style: { minWidth: 0 } },
          h('div', { className: 'rw-dt-name' },
            stock.name,
            h('span', { className: `rw-badge ${STATUS_TONE[stock.status] ?? 'idle'}` }, STATUS_LABEL[stock.status] ?? stock.status),
          ),
          h('div', { className: 'rw-dt-code' }, `${stock.code} · ${stock.marketLabel}${stock.industry ? ` · ${stock.industry}` : ''}`),
        ),
        h('div', { className: 'rw-dt-price' },
          h('div', { className: `rw-dt-p ${tone(stock.pct)}` }, price(stock.price)),
          h('div', { className: `rw-dt-pc ${tone(stock.pct)}` }, pctText(stock.pct)),
        ),
      ),
      h('div', { className: 'rw-dt-attr' },
        h('span', null, '市值 ', h('b', null, stock.mv === null ? '—' : `${stock.mv} 亿`)),
        h('span', null, 'PE ', h('b', null, digits(stock.pe, 1))),
        h('span', null, 'PB ', h('b', null, digits(stock.pb, 2))),
        h('span', null, '成交额 ', h('b', null, stock.amount === null ? '—' : `${stock.amount} 亿`)),
        stock.flow ? h('span', null, '主力当日 ', h('b', { className: tone(stock.flow.main) }, stock.flow.main === null ? '—' : `${stock.flow.main} 万`)) : null,
        stock.flow ? h('span', null, '5 日 ', h('b', { className: tone(stock.flow.main5) }, stock.flow.main5 === null ? '—' : `${stock.flow.main5} 万`)) : null,
      ),
      stock.trend && stock.trend.length > 2
        ? h('div', { style: { marginTop: 10 } }, h(Spark, { data: stock.trend }))
        : null,
      stock.note ? h('div', { className: 'rw-msg warn', style: { marginTop: 8 } }, h(WarnIcon, { size: 13 }), h('span', null, stock.note)) : null,
    ),

    h('div', { className: 'rw-dt-body' },
      h('div', { className: 'rw-sec' },
        h('div', { className: 'rw-sec-t' }, '经营状态'),
        h('div', { className: 'rw-state' },
          h('span', { className: 'rw-state-l' }, stock.strength?.label ?? '数据不足'),
          h('span', { className: 'rw-state-r' }, stock.strength?.reason ?? ''),
        ),
      ),

      h('div', { className: 'rw-sec' },
        h('div', { className: 'rw-sec-t' }, '区间表现', h('span', { className: 'aux' }, stock.win ? `${stock.win.from} 至 ${stock.win.to}（${stock.win.days} 交易日）` : '无日线')),
        h('div', { className: 'rw-metrics' },
          metric('近一年', stock.ret1y === null ? '—' : pctText(stock.ret1y), tone(stock.ret1y)),
          metric('最大回撤', stock.mdd1y === null ? '—' : `${stock.mdd1y.toFixed(1)}%`, 'rw-down'),
          metric('年化波动', stock.vol1y === null ? '—' : `${stock.vol1y.toFixed(1)}%`, ''),
          metric('对 MA60', metrics.ma60Gap === null || metrics.ma60Gap === undefined ? '—' : pctText(metrics.ma60Gap), tone(metrics.ma60Gap)),
        ),
      ),

      cards.length === 0 ? null : h('div', { className: 'rw-sec' },
        h('div', { className: 'rw-sec-t' }, '跟踪卡片', h('span', { className: 'aux' }, `${cards.length} 张命中`)),
        h('div', { className: 'rw-hits' }, ...cards.map(hit => h(HitCard, { key: hit.id, hit }))),
      ),

      fin.length === 0 ? null : h('div', { className: 'rw-sec' },
        h('div', { className: 'rw-sec-t' }, '单季财务', h('span', { className: 'aux' }, '单季由累计值差分还原')),
        h('div', { className: 'rw-tbl-wrap' },
          h('table', { className: 'rw-tbl' },
            h('thead', null, h('tr', null,
              h('th', null, '报告期'),
              h('th', null, '单季营收'),
              h('th', null, '同比'),
              h('th', null, '单季净利'),
              h('th', null, '同比'),
              h('th', null, '毛利率'),
              h('th', null, '现金含量'),
            )),
            h('tbody', null, ...fin.map(row => h('tr', { key: row.period },
              h('td', { className: 'period' }, row.period),
              h('td', null, yi(row.sinRev)),
              h('td', { className: tone(row.sinRevYoy) }, row.sinRevYoy === null ? '—' : pctText(row.sinRevYoy)),
              h('td', null, yi(row.sinNp)),
              h('td', { className: tone(row.sinNpYoy) }, row.sinNpYoy === null ? '—' : pctText(row.sinNpYoy)),
              h('td', null, row.gm === null ? '—' : `${row.gm.toFixed(1)}%`),
              h('td', null, digits(row.ocfNp, 2)),
            ))),
          ),
        ),
        last ? h('div', { className: 'rw-foot', style: { marginTop: 8 } },
          `金额单位：亿元。最新报告期 ${last.period}；单季营收由累计值逐季差分，与接口单季字段偏差超过 1% 时以差分为准。`)
          : null,
      ),

      events.length === 0 ? null : h('div', { className: 'rw-sec' },
        h('div', { className: 'rw-sec-t' }, '研报与公告', h('span', { className: 'aux' }, `${events.length} 条`)),
        h('div', null, ...events.map((event, index) => h('div', {
          key: `${event.date}-${index}`,
          style: { display: 'flex', gap: 8, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border-l,#F5F6F8)', fontSize: 12.2, lineHeight: 1.5 },
        },
          h('span', { style: { flex: '0 0 74px', fontSize: 11.3, color: 'var(--dsw-alias-label-tertiary,#8C95A3)', fontFamily: 'var(--ds-font-family-code,ui-monospace,Menlo,monospace)' } }, event.date.slice(5)),
          h('span', { style: { flex: '0 0 auto', fontSize: 10.5, padding: '1px 5px', borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2,#F1F4F8)', color: 'var(--dsw-alias-label-secondary,#5B6472)' } }, event.type),
          h('span', { style: { minWidth: 0, color: 'var(--dsw-alias-label-secondary,#5B6472)' } }, event.title),
          event.org ? h('span', { style: { marginLeft: 'auto', flex: '0 0 auto', fontSize: 11.3, color: 'var(--dsw-alias-label-tertiary,#8C95A3)' } }, event.org) : null,
        ))),
      ),
    ),
  )
}

function metric(label, value, cls) {
  return h('div', { className: 'rw-metric' },
    h('div', { className: 'rw-metric-k' }, label),
    h('div', { className: `rw-metric-v ${cls ?? ''}` }, value),
  )
}

function Overview({ snapshot }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(null)
  const stocks = norm(snapshot.stocks)
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (keyword === '') return stocks
    return stocks.filter(stock => stock.name.toLowerCase().includes(keyword) || stock.code.includes(keyword))
  }, [stocks, query])

  const current = filtered.find(stock => stock.code === selected) ?? filtered[0] ?? stocks[0]

  return h('div', { className: 'rw-split' },
    h('div', { className: 'rw-side' },
      h('div', { className: 'rw-search' },
        h('input', {
          value: query,
          placeholder: `搜索名称或代码（${stocks.length} 只）`,
          onChange: event => setQuery(event.target.value),
        })),
      h('div', { className: 'rw-list' },
        filtered.length === 0
          ? h('div', { className: 'rw-empty' }, '没匹配到')
          : filtered.map(stock => h('div', {
            key: stock.code,
            className: `rw-item${stock.code === current?.code ? ' on' : ''}`,
            onClick: () => setSelected(stock.code),
          },
            h('div', { className: 'rw-item-main' },
              h('div', { className: 'rw-item-n' }, stock.name),
              h('div', { className: 'rw-item-c' }, `${stock.code}${stock.industry ? ` · ${stock.industry.slice(0, 6)}` : ''}`),
            ),
            h('div', { className: 'rw-item-rt' },
              h('div', { className: `rw-item-p ${tone(stock.pct)}` }, price(stock.price)),
              h('div', { className: `rw-item-pc ${tone(stock.pct)}` }, pctText(stock.pct)),
            ),
          )),
      ),
    ),
    h(StockDetail, { stock: current }),
  )
}

/* ── 组合研判 ─────────────────────────────────────────────────────────── */

function Portfolio({ snapshot }) {
  const stocks = norm(snapshot.stocks)
  const stats = snapshot.stats ?? {}
  const covered = stocks.filter(stock => stock.status === 'full')
  const quotes = stocks.filter(stock => stock.price !== null)

  const up = quotes.filter(stock => (stock.pct ?? 0) > 0).length
  const down = quotes.filter(stock => (stock.pct ?? 0) < 0).length
  const flat = quotes.length - up - down
  const medianPct = median(quotes.map(stock => stock.pct))

  const industries = useMemo(() => {
    const bucket = new Map()
    for (const stock of covered) {
      const name = stock.industry === '' ? '未分类' : stock.industry
      const entry = bucket.get(name) ?? { name, count: 0, pcts: [], mv: 0 }
      entry.count += 1
      if (stock.pct !== null) entry.pcts.push(stock.pct)
      entry.mv += stock.mv ?? 0
      bucket.set(name, entry)
    }
    return [...bucket.values()]
      .map(item => ({ name: item.name, count: item.count, avg: median(item.pcts), mv: item.mv }))
      .sort((a, b) => b.count - a.count)
  }, [covered])

  const peList = covered.map(stock => stock.pe).filter(value => typeof value === 'number' && value > 0)
  const peMedian = median(peList)
  const cheap = peList.filter(value => value <= 12).length

  const strengthBucket = new Map()
  for (const stock of covered) {
    const label = stock.strength?.label ?? '数据不足'
    strengthBucket.set(label, (strengthBucket.get(label) ?? 0) + 1)
  }
  const strongCount = (strengthBucket.get('全面向好') ?? 0) + (strengthBucket.get('多数向好') ?? 0)
  const weakCount = (strengthBucket.get('承压') ?? 0) + (strengthBucket.get('全面承压') ?? 0)

  const totalMv = covered.reduce((sum, stock) => sum + (stock.mv ?? 0), 0)
  const top3 = [...covered].sort((a, b) => (b.mv ?? 0) - (a.mv ?? 0)).slice(0, 3)
  const top3Share = totalMv > 0 ? top3.reduce((sum, stock) => sum + (stock.mv ?? 0), 0) / totalMv * 100 : null

  const best = [...quotes].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))[0]
  const worst = [...quotes].sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0))[0]

  const maxCount = Math.max(1, ...industries.map(item => item.count))

  return h('div', null,
    h('div', { className: 'rw-kpis' },
      kpi('自选股', String(stats.pool ?? stocks.length), `其中 ${stats.covered ?? 0} 只数据完整`, ''),
      kpi('当期涨跌', `${up} 涨 / ${down} 跌`, `中位 ${medianPct === null ? '—' : pctText(medianPct)}`, medianPct === null ? '' : medianPct > 0 ? 'rw-up' : 'rw-down'),
      kpi('核心命中', String(stats.coreHits ?? 0), `全部命中 ${stats.hits ?? 0} 张，覆盖 ${stats.cardsEvaluated ?? 0} 只`, 'warn'),
      kpi('PE 中位', digits(peMedian, 1), `${cheap} 只低于 12 倍`, ''),
    ),

    h('div', { className: 'rw-card', style: { marginBottom: 12 } },
      h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '这组标的当前在什么位置'),
        h('span', { className: 'rw-card-note' }, snapshot.tradeDate)),
      h('div', { className: 'rw-card-bd' },
        h('div', { style: { display: 'grid', gap: 9, fontSize: 12.6, lineHeight: 1.75, color: 'var(--dsw-alias-label-secondary,#5B6472)' } },
          h('div', null, '· ', h('b', { style: { color: 'var(--dsw-alias-label-primary,#111417)' } }, '涨跌结构 '),
            `${quotes.length} 只有报价，${up} 只上涨、${down} 只下跌${flat > 0 ? `、${flat} 只平盘` : ''}`
            + `${best && worst ? `；最强 ${best.name} ${pctText(best.pct)}，最弱 ${worst.name} ${pctText(worst.pct)}` : ''}。`),
          h('div', null, '· ', h('b', { style: { color: 'var(--dsw-alias-label-primary,#111417)' } }, '估值分布 '),
            peMedian === null ? '没有可用的 PE 数据。' : `PE 中位 ${digits(peMedian, 1)} 倍，${cheap} 只低于 12 倍、${peList.filter(value => value >= 50).length} 只高于 50 倍。跨行业不可直接比较，仅作粗筛。`),
          h('div', null, '· ', h('b', { style: { color: 'var(--dsw-alias-label-primary,#111417)' } }, '经营状态 '),
            `${covered.length} 只有财务数据：${strongCount} 只向好、${weakCount} 只承压，其余好坏参半或数据不足。`),
          h('div', null, '· ', h('b', { style: { color: 'var(--dsw-alias-label-primary,#111417)' } }, '集中度 '),
            top3Share === null ? '市值数据不足，无法计算。'
              : `前三大合计占 ${top3Share.toFixed(1)}%（${top3.map(stock => stock.name).join('、')}），${top3Share > 60 ? '组合结果高度依赖这几只，需重点关注其个股风险' : '单一个股对组合的影响相对可控'}。`),
          stats.missing > 0 ? h('div', null, '· ', h('b', { style: { color: 'var(--dsw-alias-label-primary,#111417)' } }, '覆盖缺口 '),
            `${stats.missing} 只因数据源不覆盖不做推算，${stats.quoteOnly} 只仅有行情，详见「数据覆盖」。`) : null,
        ),
      ),
    ),

    h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 } },
      h('div', { className: 'rw-card' },
        h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '行业分布'),
          h('span', { className: 'rw-card-note' }, `${industries.length} 个行业`)),
        h('div', { className: 'rw-card-bd' },
          industries.length === 0 ? h('div', { className: 'rw-empty' }, '没有行业数据')
            : h('div', { className: 'rw-bars' }, ...industries.map(item => h('div', { className: 'rw-barrow', key: item.name },
              h('span', { className: 'rw-barlabel', title: item.name }, item.name),
              h('div', { className: 'rw-bartrack' }, h('div', { className: 'rw-barfill', style: { width: `${Math.round(item.count / maxCount * 100)}%` } })),
              h('span', { className: 'rw-barval' }, `${item.count} 只`),
            ))),
        ),
      ),
      h('div', { className: 'rw-card' },
        h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '经营状态分布'),
          h('span', { className: 'rw-card-note' }, '四路信号定档')),
        h('div', { className: 'rw-card-bd' },
          covered.length === 0 ? h('div', { className: 'rw-empty' }, '没有可评估的财务数据')
            : h('div', { className: 'rw-bars' }, ...['全面向好', '多数向好', '好坏参半', '承压', '全面承压'].map(label => {
              const count = strengthBucket.get(label) ?? 0
              return h('div', { className: 'rw-barrow', key: label },
                h('span', { className: 'rw-barlabel' }, label),
                h('div', { className: 'rw-bartrack' }, h('div', {
                  className: 'rw-barfill',
                  style: { width: `${Math.round(count / Math.max(1, covered.length) * 100)}%`, background: label.includes('向好') ? DOWN : label.includes('承压') ? UP : BRAND_LIGHT },
                })),
                h('span', { className: 'rw-barval' }, `${count} 只`),
              )
            })),
        ),
      ),
    ),
  )
}

function kpi(label, value, note, cls) {
  return h('div', { className: `rw-kpi ${cls === 'rw-up' ? 'bad' : cls === 'rw-down' ? 'ok' : cls === 'warn' ? 'warn' : ''}` },
    h('div', { className: 'rw-kpi-k' }, label),
    h('div', { className: `rw-kpi-v ${cls ?? ''}` }, value),
    h('div', { className: 'rw-kpi-s' }, note),
  )
}

/* ── 晨会 ─────────────────────────────────────────────────────────────── */

function Morning({ snapshot }) {
  const items = norm(snapshot.morning)
  if (items.length === 0) {
    return h('div', { className: 'rw-card' }, h('div', { className: 'rw-empty' }, '这一轮没有取到券商晨会。'))
  }
  return h('div', { className: 'rw-card' },
    h('div', { className: 'rw-card-hd' },
      h('h3', { className: 'rw-card-t' }, '券商晨会'),
      h('span', { className: 'rw-card-note' }, `${items.length} 家 · 仅供参考，不改写原意`)),
    h('div', null, ...items.map((item, index) => h('div', { className: 'rw-morn', key: `${item.date}-${index}` },
      h('div', { className: 'rw-morn-hd' },
        h('span', { className: 'rw-morn-media' }, item.media),
        h('span', { className: 'rw-morn-date' }, item.date),
        item.url ? h('a', { className: 'rw-link rw-morn-more', href: item.url, target: '_blank', rel: 'noreferrer' }, '原文 ›') : null,
      ),
      h('div', { className: 'rw-morn-txt' }, item.content),
    ))),
  )
}

/* ── 跟踪卡片 ─────────────────────────────────────────────────────────── */

function CardsView({ snapshot }) {
  const [filter, setFilter] = useState('all')
  const stocks = norm(snapshot.stocks)
  const rows = []
  for (const stock of stocks) {
    for (const hit of norm(stock.cards)) rows.push({ stock, hit })
  }
  const counts = {
    all: rows.length,
    core: rows.filter(row => row.hit.core).length,
    恶化: rows.filter(row => row.hit.kind === '恶化').length,
    强化: rows.filter(row => row.hit.kind === '强化').length,
    提示: rows.filter(row => row.hit.kind === '提示').length,
  }
  const shown = filter === 'all'
    ? rows
    : filter === 'core'
      ? rows.filter(row => row.hit.core)
      : rows.filter(row => row.hit.kind === filter)

  const order = { 恶化: 0, 提示: 1, 强化: 2 }
  shown.sort((a, b) => (order[a.hit.kind] ?? 9) - (order[b.hit.kind] ?? 9))

  const tabs = [
    ['all', '全部', counts.all],
    ['core', '核心', counts.core],
    ['恶化', '恶化', counts.恶化],
    ['强化', '强化', counts.强化],
    ['提示', '提示', counts.提示],
  ]

  return h('div', null,
    h('div', { className: 'rw-tabs', style: { marginBottom: 12 } },
      ...tabs.map(([key, label, count]) => h('button', {
        key,
        className: `rw-tab${filter === key ? ' on' : ''}`,
        onClick: () => setFilter(key),
      }, label, h('span', { className: 'n' }, String(count)))),
    ),
    shown.length === 0
      ? h('div', { className: 'rw-card' }, h('div', { className: 'rw-empty' }, '这一档没有命中。'))
      : h('div', { className: 'rw-hits' }, ...shown.map((row, index) => h(HitCard, {
        key: `${row.stock.code}-${row.hit.id}-${index}`,
        hit: row.hit,
        stock: row.stock,
      }))),
    h('div', { className: 'rw-foot' },
      '卡片只判「条件有没有满足」，不构成买卖建议。阈值与判断标准写在各卡右上；'
      + '资金类用「净额 ÷ 成交额」与「五日净额 ÷ 总市值」，避免大小盘不可比。'),
  )
}

/* ── 数据覆盖 ─────────────────────────────────────────────────────────── */

function Coverage({ snapshot }) {
  const stocks = norm(snapshot.stocks)
  const stats = snapshot.stats ?? {}
  const groups = [
    ['full', '覆盖完整', '有行情、有财务，可做基本面研判'],
    ['quote', '仅行情', '只有实时报价，无财务数据，不做基本面判断'],
    ['none', '无数据', '行情与财务都取不到，列在下面说明原因'],
  ]

  return h('div', null,
    h('div', { className: 'rw-kpis', style: { gridTemplateColumns: 'repeat(3,minmax(0,1fr))', marginBottom: 12 } },
      kpi('覆盖完整', `${stats.covered ?? 0} 只`, `占 ${stats.pool ? Math.round((stats.covered ?? 0) / stats.pool * 100) : 0}%`, ''),
      kpi('仅行情', `${stats.quoteOnly ?? 0} 只`, '行情可用，财务不覆盖', 'warn'),
      kpi('无数据', `${stats.missing ?? 0} 只`, '见下方归因', (stats.missing ?? 0) > 0 ? 'rw-up' : ''),
    ),
    ...groups.map(([key, title, note]) => {
      const list = stocks.filter(stock => stock.status === key)
      if (list.length === 0) return null
      return h('div', { className: 'rw-card', key, style: { marginBottom: 12 } },
        h('div', { className: 'rw-card-hd' },
          h('h3', { className: 'rw-card-t' }, title),
          h('span', { className: 'rw-card-note' }, `${list.length} 只 · ${note}`)),
        h('div', { className: 'rw-card-bd', style: { paddingTop: 4, paddingBottom: 6 } },
          ...list.map(stock => h('div', { className: 'rw-cov', key: stock.code },
            h('span', { className: 'rw-cov-code' }, stock.code),
            h('span', { className: 'rw-cov-name', title: stock.name }, stock.name),
            h('span', { className: 'rw-cov-note' }, key === 'full'
              ? `${stock.industry || stock.marketLabel} · ${stock.fin?.length ?? 0} 期财务 · ${stock.win?.days ?? 0} 根日线`
              : stock.note || '—'),
          )),
        ),
      )
    }),
    norm(snapshot.errors).length > 0
      ? h('div', { className: 'rw-card' },
        h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '取数告警'),
          h('span', { className: 'rw-card-note' }, `${norm(snapshot.errors).length} 条`)),
        h('div', { className: 'rw-card-bd', style: { fontSize: 12, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#5B6472)' } },
          ...norm(snapshot.errors).map((message, index) => h('div', { key: index }, '· ', message))),
      )
      : null,
    h('div', { className: 'rw-foot' },
      `数据来源：行情/日线/资金流 ${snapshot.baseUrl ?? ''} 的 market 网关；财务指标与现金流 finance 网关；`
      + '研报、公告、晨会 news 网关；自选股清单 optional-stock 网关。'
      + '覆盖不到的一律标注原因，不以 0 或空值代替。'),
  )
}

/* ── 主体 ─────────────────────────────────────────────────────────────── */

const TABS = [
  ['overview', '概览'],
  ['portfolio', '组合研判'],
  ['morning', '晨会摘要'],
  ['cards', '跟踪卡片'],
  ['coverage', '数据覆盖'],
]

function Workbench() {
  const { status, snapshot, build, error, loading, reload, start } = useWorkbench()
  const [tab, setTab] = useState('overview')
  const [showKey, setShowKey] = useState(false)

  const bound = status?.keyConfigured === true
  const connected = status?.connectedCount ?? 0
  const servers = status?.servers?.length ?? 4
  const running = build?.state === 'running'
  const ready = bound && connected === servers && servers > 0

  const badge = loading
    ? h('span', { className: 'rw-badge idle' }, h('span', { className: 'rw-dot' }), '检查中')
    : ready
      ? h('span', { className: 'rw-badge ok' }, h('span', { className: 'rw-dot' }), '就绪')
      : h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }), bound ? '连接中' : '待绑定密钥')

  const stats = snapshot?.stats

  return h('div', { className: 'rw-root' },
    h('div', { className: 'rw-shell' },
      h('div', { className: 'rw-top' },
        h('div', { className: 'rw-mark' }, h(WorkbenchIcon, { size: 21 })),
        h('div', { className: 'rw-titlebox' },
          h('h1', { className: 'rw-h1' }, '智投工作台', badge),
          h('p', { className: 'rw-sub' }, snapshot
            ? `自选股 ${stats.pool} 只 · 数据 ${snapshot.tradeDate}${snapshot.session === 'intraday' ? '（盘中）' : '收盘'} · 生成于 ${new Date(snapshot.generatedAt).toLocaleString('zh-CN', { hour12: false })}`
            : '行情 · 财务 · 资讯 · 自选股，一个 key 全部接通'),
        ),
        h('div', { className: 'rw-actions' },
          snapshot || running
            ? h('button', {
              className: 'rw-btn',
              onClick: () => { void start() },
              disabled: running || !ready,
              title: ready ? '重新取一遍数，算完替换当前结果' : '先绑定密钥、等网关连上再生成',
            }, h(RefreshIcon, { size: 14 }), running ? '生成中' : '重新生成')
            : null,
          h('button', {
            className: 'rw-btn dot',
            onClick: () => setShowKey(current => !current),
            title: bound ? '密钥已绑定，点击更换' : '绑定密钥',
          },
            h('span', { className: `rw-dot` , style: { color: bound ? DOWN : WARN } }),
            bound ? '密钥' : '绑定密钥'),
        ),
      ),

      !bound ? h(BindCard, { value: status, onDone: () => { void reload() } }) : null,
      bound && showKey ? h(BindCard, { value: status, onDone: () => { void reload() } }) : null,

      error ? h('div', { className: 'rw-msg err', style: { marginBottom: 12 } }, h(WarnIcon, { size: 13 }), h('span', null, error)) : null,

      !snapshot && bound
        ? h('div', null,
          h(GuideCard, { pool: 0, running, onStart: () => { void start() }, error: build?.state === 'error' ? build.error : null }),
          running ? h(ProgressBar, { build }) : null,
          h('div', { className: 'rw-card' },
            h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '数据网关'),
              h('span', { className: 'rw-card-note' }, `${connected} / ${servers} 已连接`)),
            h('div', { className: 'rw-card-bd', style: { display: 'grid', gap: 8 } },
              ...norm(status?.servers).map(server => h('div', {
                key: server.name,
                style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.3, lineHeight: 1.5 },
              },
                h('span', { className: `rw-badge ${server.detail === '已连接' ? 'ok' : 'warn'}`, style: { height: 20 } },
                  h('span', { className: 'rw-dot' }), server.detail),
                h('span', { style: { fontWeight: 500 } }, gatewayName(server.name)),
                h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#8C95A3)' } }, server.label),
                h('span', { style: { marginLeft: 'auto', color: 'var(--dsw-alias-label-tertiary,#8C95A3)', fontSize: 11.5 } }, `${server.toolCount} 个工具`),
              )),
            ),
          ),
        )
        : null,

      snapshot
        ? h('div', null,
          running ? h('div', { className: 'rw-guide', style: { marginBottom: 14 } },
            h('div', { className: 'rw-guide-hd' },
              h('span', { className: 'rw-guide-icon' }, h(RefreshIcon, { size: 17 })),
              h('div', { style: { minWidth: 0 } },
                h('h2', null, '正在重新生成'),
                h('p', null, '下面是上一次的结果，新的算完会直接替换。'),
              ),
            ),
            h(ProgressBar, { build }),
          ) : null,
          !bound ? h('div', { className: 'rw-msg warn', style: { marginBottom: 12 } },
            h(WarnIcon, { size: 13 }),
            h('span', null, '当前没有绑定密钥，下面是上次生成的结果，可以继续看；重新绑定后点右上「重新生成」更新。')) : null,
          h('div', { className: 'rw-tabs' },
            ...TABS.map(([key, label]) => h('button', {
              key,
              className: `rw-tab${tab === key ? ' on' : ''}`,
              onClick: () => setTab(key),
            },
              label,
              key === 'cards' && stats?.hits ? h('span', { className: 'n' }, String(stats.hits)) : null,
              key === 'coverage' && stats ? h('span', { className: 'n' }, `${stats.covered}/${stats.pool}`) : null,
            )),
          ),
          tab === 'overview' ? h(Overview, { snapshot }) : null,
          tab === 'portfolio' ? h(Portfolio, { snapshot }) : null,
          tab === 'morning' ? h(Morning, { snapshot }) : null,
          tab === 'cards' ? h(CardsView, { snapshot }) : null,
          tab === 'coverage' ? h(Coverage, { snapshot }) : null,
          h('div', { className: 'rw-foot' },
            '本页为研究辅助与信息整理，全部内容基于公开数据接口，不构成投资建议或收益承诺。市场有风险，决策需谨慎。'),
        )
        : null,

      !bound
        ? h('div', { className: 'rw-foot', style: { marginTop: 4 } },
          `四个网关位于 ${status?.baseUrl ?? '-'}；绑定 key 后这里会出现「开始生成工作台」。`)
        : null,
    ),
  )
}

/**
 * 网关名 → 业务名。
 *
 * 不能按 `split('-').pop()` 取末段：`lz-optional-stock` 拆出来是 `stock`，
 * 匹配不到任何一项。按「整段后缀」匹配才认得出多词路径。
 */
const GATEWAY_LABEL = {
  'optional-stock': '自选股',
  market: '行情',
  finance: '财务',
  news: '资讯',
}

function gatewayName(name) {
  const text = String(name ?? '')
  for (const [tail, label] of Object.entries(GATEWAY_LABEL)) {
    if (text === tail || text.endsWith(`-${tail}`)) return label
  }
  return text
}

/* ── 错误边界 ─────────────────────────────────────────────────────────── */

class PanelBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error) {
    console.error('[research-workbench] 面板渲染失败', error)
  }

  render() {
    if (this.state.error) {
      return h('div', { className: 'rw-root' },
        h('div', { className: 'rw-shell' },
          h('div', { className: 'rw-card' },
            h('div', { className: 'rw-card-bd' },
              h('div', { className: 'rw-msg err' }, h(WarnIcon, { size: 13 }), h('span', null, '面板渲染出错')),
              h('div', { className: 'rw-foot' }, String(this.state.error?.message ?? this.state.error)),
              h('div', { style: { marginTop: 10 } },
                h('button', { className: 'rw-btn', onClick: () => this.setState({ error: null }) }, '重试')),
            ),
          ),
        ),
      )
    }
    return this.props.children ?? null
  }
}

/* ── 注册 ─────────────────────────────────────────────────────────────── */

export const name = PANEL_ID
export const inject = ['slots']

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

export function WorkbenchIcon(props) {
  const size = typeof props?.size === 'number' ? props.size : 16
  return h(Glyph, { size }, 
    h('path', { d: 'M2.6 13.2V7.4' }),
    h('path', { d: 'M6.6 13.2V3.4' }),
    h('path', { d: 'M10.6 13.2V9.2' }),
    h('path', { d: 'M14.2 13.2V5.6' }),
  )
}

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

export default { name, inject, apply }
