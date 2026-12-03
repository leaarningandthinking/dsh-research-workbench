/**
 * 智投工作台 · 客户端面板（版式重做版）。
 *
 * 四件事：
 *   1) 侧边栏加一行「智投工作台」——`sidebar.panellist`
 *   2) 点它时在右侧主区域渲染面板 —— `main` keyed slot，key 与 id 必须同名
 *   3) 面板里绑 API key —— 装完最卡人的一步，不需要用户去改文件
 *   4) 连上之后一键生成工作台，生成完按五个 tab 看研判
 *
 * 版式对照原工作台生成页（touyan-wb / build_page.py）逐模块补齐：
 *   · 个股研判 = 强度结论 + 核心结论 + 九章报告（研判报告 / 客户合规版 / 数据底稿 三个子页）
 *   · 组合研判 = 倾向性判断 + 组合层核心结论 + 净值曲线 + 相关性热图 + 行业/主题暴露
 *   · 晨会摘要 = 汇总块（盘面/宏观/行业主线/我的票/覆盖）+ 逐只过票表
 *   · 跟踪卡片 = 五要素（核心判断/关键证据/反向证据/触发条件/待观察指标）+ 规则命中
 *
 * 打包约束：本文件由 scripts/build.mjs 打成 CJS，再裹进
 * `window.__ModuleLoader__.load({ id, factory })`。react 走 external。
 *
 * 三条硬规矩，都是踩过坑写下的：
 *   · 宽度用 grid 的 minmax(0,1fr) 定，不靠 flex-basis —— 宿主全局样式会压掉
 *     flex 子项基准宽度，输入框会缩成一百多像素。
 *   · 任何 `...children` 展开前先归一化成数组，否则单节点会抛 iterable 错误。
 *   · 涨红跌绿（A 股惯例），与美股相反；类名一律带 rw- 前缀防宿主样式覆盖。
 */
import { Component, createElement as h, useCallback, useEffect, useRef, useState } from 'react'

const PANEL_ID = 'research-workbench'
const STATUS_URL = 'api/dsh-research-workbench/status'
const SNAPSHOT_URL = 'api/dsh-research-workbench/snapshot'
const BUILD_URL = 'api/dsh-research-workbench/build'
const RECONNECT_URL = 'api/dsh-research-workbench/reconnect'
const KEY_URL = 'api/dsh-research-workbench/key'
const SCHEDULE_URL = 'api/dsh-research-workbench/schedule'
const AI_URL = 'api/dsh-research-workbench/ai'

/** 构建时注入的本插件版本（见 scripts/build.mjs 的 define）。 */
const VERSION = typeof __RW_VERSION__ === 'string' ? __RW_VERSION__ : 'dev'

/**
 * 领取 MCP / API Key 的官方入口。
 *
 * 界面上所有「没有 key」的地方都指到这里：不带 key 的用户不该在页面里
 * 找不到下一步，只能去翻文档或者来问人。新窗口打开，不打断当前工作台。
 */
const GET_KEY_URL = 'https://lz.cfzq.com/ai-skill-client/home?opentype=newpage&fullscreen=1&navcolor=2B313D&darkbar=1'

/* ── 配色（与原工作台生成页同一套 token） ─────────────────────────────────
 * 涨红 #C8322B、跌绿 #12805C（A 股惯例）；品牌深蓝 #1A4E7A。
 * 表面与文字走宿主别名变量（深浅主题自动跟随），括号里是参考稿兜底值。
 */
const BRAND_DEEP = '#123B5E'
const BRAND = '#1A4E7A'
const BRAND_LIGHT = '#2C6699'
const UP = '#C8322B'
const DOWN = '#12805C'
const WARN = '#B26A00'
const FAIL = '#C0392B'

const CSS = `
.rw-root{height:100%;overflow:auto;box-sizing:border-box;padding:20px 26px 60px;color:var(--dsw-alias-label-primary,#111417);
  font-family:inherit;-webkit-font-smoothing:antialiased;text-align:left;font-variant-numeric:tabular-nums;
  font-size:14px;line-height:1.6}
.rw-shell{max-width:1240px;margin:0 auto}
.rw-shell *{box-sizing:border-box}
.rw-up{color:var(--rw-up)}
.rw-down{color:var(--rw-down)}
.rw-mut{color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-mut2{color:var(--dsw-alias-label-secondary,#5B6472)}

/* ── 顶栏 ── */
.rw-top{display:flex;align-items:center;gap:12px;margin-bottom:16px;flex-wrap:wrap}
.rw-mark{width:40px;height:40px;border-radius:12px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#fff;
  background:linear-gradient(140deg,${BRAND_DEEP},${BRAND} 62%,${BRAND_LIGHT});box-shadow:0 8px 20px -12px rgba(18,59,94,.95)}
.rw-titlebox{min-width:0}
.rw-h1{margin:0;font-size:18px;line-height:1.3;font-weight:600;letter-spacing:-.01em;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rw-sub{margin:4px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 auto}

/* ── 按钮与徽章 ── */
.rw-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 13px;border-radius:9px;
  border:1px solid var(--dsw-alias-border-l,#DDE1E7);background:var(--dsw-alias-bg-layer-1,#fff);
  color:var(--dsw-alias-label-secondary,#5B6472);font-size:12.5px;font-family:inherit;cursor:pointer;white-space:nowrap;transition:.15s}
.rw-btn:hover{background:var(--dsw-alias-bg-layer-2,#F1F4F8);color:var(--dsw-alias-label-primary,#111417);border-color:var(--rw-bd-btn-hover)}
.rw-btn:disabled{opacity:.55;cursor:default}
.rw-btn.primary{border-color:var(--rw-accent);background:linear-gradient(135deg,${BRAND_DEEP},${BRAND});color:#fff;font-weight:500;
  box-shadow:0 6px 16px -10px rgba(18,59,94,.95)}
.rw-btn.primary:hover{filter:brightness(1.08);color:#fff}
.rw-btn.lg{height:44px;padding:0 22px;font-size:13.5px;border-radius:11px}
.rw-btn.dot{padding-left:10px}
.rw-badge{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;font-weight:500;white-space:nowrap}
.rw-badge.ok{color:var(--rw-down);background:color-mix(in srgb,var(--rw-down) 12%,transparent)}
.rw-badge.warn{color:var(--rw-warn);background:color-mix(in srgb,var(--rw-warn) 13%,transparent)}
.rw-badge.idle{color:var(--dsw-alias-label-secondary,#5B6472);background:color-mix(in srgb,var(--dsw-alias-label-secondary,#5B6472) 10%,transparent)}
.rw-badge.err{color:var(--rw-fail);background:color-mix(in srgb,var(--rw-fail) 12%,transparent)}
.rw-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}
.rw-link{background:none;border:0;padding:0;color:var(--rw-accent);font-size:12.5px;font-family:inherit;cursor:pointer}
.rw-link:hover{text-decoration:underline}

/* ── 卡片 ── */
.rw-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;
  box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-card-hd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-card-t{margin:0;font-size:13px;font-weight:600;letter-spacing:.01em}
.rw-card-note{margin-left:auto;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-card-bd{padding:14px 16px}
.rw-empty{padding:34px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:12.8px}

/* ── 引导卡 / 进度 / 表单 ── */
.rw-guide{position:relative;overflow:hidden;border-radius:16px;padding:22px 24px;margin-bottom:18px;
  border:1px solid color-mix(in srgb,${BRAND} 26%,var(--dsw-alias-border-l,#E6E8EC));
  background:linear-gradient(135deg,color-mix(in srgb,${BRAND} 8%,var(--dsw-alias-bg-layer-1,#fff)) 0%,var(--dsw-alias-bg-layer-1,#fff) 58%)}
.rw-guide::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,${BRAND_DEEP},${BRAND_LIGHT})}
.rw-guide-hd{display:flex;align-items:flex-start;gap:11px;margin-bottom:6px}
.rw-guide-icon{width:32px;height:32px;border-radius:9px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
  background:color-mix(in srgb,${BRAND} 13%,transparent);color:var(--rw-accent)}
.rw-guide h2{margin:0 0 5px;font-size:15px;font-weight:600;line-height:1.35}
.rw-guide p{margin:0;font-size:12.8px;line-height:1.7;color:var(--dsw-alias-label-secondary,#5B6472);max-width:720px}
.rw-guide-foot{display:flex;align-items:center;gap:14px;margin-top:16px;flex-wrap:wrap}
.rw-guide-hint{font-size:11.8px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.5}
.rw-prog{margin-top:14px}
.rw-prog-top{display:flex;align-items:baseline;gap:8px;font-size:12.5px;margin-bottom:7px}
.rw-prog-stage{color:var(--dsw-alias-label-primary,#111417);font-weight:500}
.rw-prog-num{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11.5px}
.rw-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#E8ECF1);overflow:hidden}
.rw-bar-in{height:100%;border-radius:999px;background:linear-gradient(90deg,${BRAND},${BRAND_LIGHT});transition:width .35s ease}
.rw-bar-in.err{background:var(--rw-fail)}
.rw-err{display:flex;gap:7px;margin-top:10px;font-size:12.3px;line-height:1.6;color:var(--rw-fail)}
/* 密钥卡里的「当前已连接 · 尾号 / 指纹」：换 key 后靠这一行对账 */
.rw-keynow{display:flex;flex-wrap:wrap;align-items:center;margin:0 0 14px;padding:9px 12px;border-radius:10px;background:var(--rw-wash-hover2);font-size:12px;color:var(--dsw-alias-label-secondary,#5B6472)}
/* 间距用 margin 而不是只靠 gap：部分 Windows 客户端的 Chromium 较老，
   flex gap 不生效会把「尾号/指纹/来源」挤成一句连在一起的字。 */
.rw-keynow > *{margin-right:10px}
.rw-keynow > *:last-child{margin-right:0}
.rw-keynow-lb{color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-keynow-lb.bad{color:var(--rw-fail);font-weight:500}
.rw-keynow-v{font-family:var(--rw-mono,ui-monospace,Menlo,monospace);font-size:12px;color:var(--dsw-alias-label-primary,#111417);background:var(--rw-wash-mut);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:6px;padding:1px 7px;white-space:nowrap}
.rw-keynow-src{color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-keynow-tip{flex:1 1 100%;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.5}
/* 「无 API Key？点击这里获取」：没有 key 的人最需要的那一个入口，做成能点的胶囊，
   而不是一句躺着的说明文字。颜色全走主题变量，深浅色都不糊。 */
.rw-getkey{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;height:27px;padding:0 11px;
  border-radius:999px;border:1px solid var(--rw-bd-accent2);background:var(--rw-wash-accent);
  color:var(--rw-accent);font-size:12px;font-weight:500;line-height:1;text-decoration:none;
  white-space:nowrap;transition:background .15s,border-color .15s}
.rw-getkey:hover{background:var(--rw-wash-hover2);border-color:var(--rw-accent);text-decoration:none}
.rw-getkey svg{flex:0 0 auto;opacity:.85}
/* 大号入口块：绑定卡里「还没有 key」时占一整行，说明 + 按钮一次说清 */
.rw-getcall{display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;margin:0 0 14px;padding:11px 13px;
  border-radius:11px;border:1px dashed var(--rw-bd-accent2);background:var(--rw-wash-accent)}
.rw-getcall-tx{flex:1 1 200px;min-width:0;font-size:12.2px;line-height:1.6;
  color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-getcall-tx b{display:block;margin-bottom:2px;font-size:12.6px;font-weight:600;
  color:var(--dsw-alias-label-primary,#111417)}
/* 网关卡里的一行提示：比 rw-getcall 轻，不与上方的服务器列表抢视线 */
.rw-getline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 11px;margin:0 0 2px;
  border-radius:9px;background:var(--rw-wash-warn);font-size:12px;line-height:1.55;
  color:var(--dsw-alias-label-primary,#111417)}
.rw-getline .rw-getkey{margin-left:auto}
/* 重新生成失败：有旧结果时也必须看得见，否则就是「点了没反应」 */
.rw-failbar{display:flex;align-items:flex-start;gap:8px;padding:11px 13px;border-radius:10px;margin-bottom:12px;background:var(--rw-wash-warn);color:var(--dsw-alias-label-primary,#111417);font-size:12.5px;line-height:1.55;border:1px solid var(--rw-bd-warn)}
.rw-failbar b{font-weight:600}
.rw-failbar .rw-failbar-go{margin-left:auto;flex:0 0 auto}
.rw-bind{border-radius:16px;padding:20px 22px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l,#E6E8EC);
  background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-bind-hd{display:flex;gap:11px;align-items:flex-start;margin-bottom:14px}
.rw-bind-icon{width:32px;height:32px;border-radius:9px;display:flex;align-items:center;justify-content:center;
  background:color-mix(in srgb,${BRAND} 12%,transparent);color:var(--rw-accent);flex:none}
.rw-bind h2{margin:0 0 4px;font-size:14.5px;font-weight:600}
.rw-bind p{margin:0;font-size:12.3px;line-height:1.65;color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-form{display:flex;gap:10px;align-items:stretch;flex-wrap:wrap}
.rw-field{position:relative;flex:1 1 320px;min-width:0;display:flex}
.rw-input{width:100%;border:1px solid var(--dsw-alias-border-l,#DDE1E7);border-radius:10px;padding:10px 40px 10px 12px;
  font:inherit;font-size:13px;background:var(--dsw-alias-bg-layer-2,#FCFCFD);color:var(--dsw-alias-label-primary,#111417);outline:none}
.rw-input:focus{border-color:var(--rw-accent);background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-field-tools{position:absolute;right:8px;top:50%;transform:translateY(-50%);display:flex;gap:4px}
.rw-iconbtn{border:0;background:none;cursor:pointer;color:var(--dsw-alias-label-tertiary,#8C95A3);padding:4px;border-radius:6px;display:flex}
.rw-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,#F1F4F8);color:var(--rw-accent)}
.rw-submit{display:inline-flex;align-items:center;gap:6px;height:40px;padding:0 18px;border-radius:10px;border:0;cursor:pointer;
  background:linear-gradient(135deg,${BRAND_DEEP},${BRAND});color:#fff;font-size:13px;font-weight:500;font-family:inherit}
.rw-submit:disabled{opacity:.6;cursor:default}
.rw-spin{width:13px;height:13px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:rw-spin .8s linear infinite}
@keyframes rw-spin{to{transform:rotate(360deg)}}
.rw-msg{display:flex;align-items:flex-start;gap:7px;margin-top:10px;font-size:12.3px;line-height:1.6}
.rw-msg.err{color:var(--rw-fail)} .rw-msg.ok{color:var(--rw-down)} .rw-msg.warn{color:var(--rw-warn)}

/* ── 定时更新 ── */
.rw-sched-times{display:flex;flex-direction:column;gap:8px;margin:2px 0 12px}
.rw-sched-row{display:flex;align-items:center;gap:8px}
.rw-sched-row .rw-input{flex:0 0 140px;padding:8px 10px}
.rw-sched-check{display:flex;align-items:center;gap:8px;font-size:12.8px;color:var(--dsw-alias-label-secondary,#5B6472);cursor:pointer;user-select:none;white-space:nowrap}
.rw-sched-check input{accent-color:${BRAND};width:15px;height:15px;cursor:pointer;margin:0}
.rw-sched-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:2px}
.rw-sched-meta{margin-top:12px;font-size:12px;line-height:1.8;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-sched-hint{margin-top:10px;padding:10px 12px;border-radius:10px;font-size:12px;line-height:1.7;
  background:color-mix(in srgb,${BRAND} 7%,transparent);color:var(--dsw-alias-label-secondary,#5B6472)}

/* ── tabs（白底按钮 + 品牌色实心选中） ── */
.rw-tabs{display:flex;gap:8px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);
  padding:10px;border-radius:12px;width:max-content;max-width:100%;overflow:auto;margin-bottom:16px;scrollbar-width:none}
.rw-tabs::-webkit-scrollbar{display:none}
.rw-tab{border:1px solid var(--rw-bd-btn);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5B6472);
  font:inherit;font-size:12.8px;padding:7px 16px;border-radius:9px;cursor:pointer;white-space:nowrap;transition:.15s;
  display:inline-flex;align-items:center;gap:6px}
.rw-tab:hover{background:var(--rw-wash-hover2);color:var(--dsw-alias-label-primary,#111417);border-color:var(--rw-bd-btn-hover)}
.rw-tab.on{background:${BRAND};border-color:var(--rw-accent);color:#fff;font-weight:500}
.rw-tab.on:hover{background:var(--rw-brand-deep2);border-color:var(--rw-brand-deep2);color:#fff}
.rw-tab .n{font-size:11px;opacity:.72;font-variant-numeric:tabular-nums}

/* ── KPI（概览仪表） ── */
.rw-kpis{display:grid;grid-template-columns:minmax(240px,.68fr) 1fr 1fr;gap:12px;margin:14px 0 18px;align-items:stretch}
@media (max-width:900px){.rw-kpis{grid-template-columns:minmax(0,1fr)}}
.rw-kpi{position:relative;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;
  padding:15px 17px 14px 20px;min-width:0;display:flex;flex-direction:column;overflow:hidden;
  box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-kpi::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--rw-bar-mut)}
.rw-kpi.warn::before{background:var(--rw-warn)}
.rw-kpi.bad::before{background:var(--rw-fail)}
.rw-kpi .k{font-size:12px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-bottom:7px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rw-kpi .v{font-size:26px;font-weight:600;line-height:1.1;letter-spacing:-.3px}
.rw-kpi .v small{font-size:12px;color:var(--dsw-alias-label-tertiary,#8C95A3);font-weight:400;margin-left:5px;letter-spacing:0;vertical-align:2px}
.rw-kpi.bad .v{color:var(--rw-fail)} .rw-kpi.warn .v{color:var(--rw-warn)}
.rw-kpi .s{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-top:auto;padding-top:7px;line-height:1.55}

/* ── 概览：列表 + 详情 ── */
.rw-split{display:grid;grid-template-columns:284px minmax(0,1fr);gap:14px;align-items:start;padding-bottom:32px}
@media (max-width:980px){.rw-split{grid-template-columns:minmax(0,1fr)}}
.rw-side{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;overflow:hidden;
  box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-side h3{margin:0;padding:13px 16px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary,#8C95A3);
  border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4);letter-spacing:.4px;display:flex;align-items:center}
.rw-side h3 .rw-card-note{margin-left:auto}
.rw-search{padding:9px 11px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-search input{width:100%;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:8px;padding:7px 10px;
  font:inherit;font-size:12.3px;background:var(--dsw-alias-bg-layer-2,#FCFCFD);color:var(--dsw-alias-label-primary,#111417);outline:none}
.rw-search input:focus{border-color:var(--rw-accent);background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-list{max-height:calc(100vh - 260px);overflow:auto;min-width:0}
.rw-item{display:flex;align-items:center;gap:10px;padding:11px 16px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4);
  cursor:pointer;transition:.12s}
.rw-item:hover{background:var(--rw-wash-hover)}
.rw-item.on{background:var(--rw-wash-accent)}
.rw-item .nm{font-size:13px;font-weight:500;line-height:1.3}
.rw-item .cd{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-top:2px}
.rw-item .rt{margin-left:auto;text-align:right;font-size:13px}
.rw-item .rt .p{font-size:11px}
.rw-chip{display:inline-block;font-size:10px;padding:1px 6px;border-radius:5px;background:var(--rw-wash-mut);color:var(--dsw-alias-label-secondary,#5B6472);
  margin-left:6px;line-height:1.6}
.rw-chip.miss{background:var(--rw-wash-up);color:var(--rw-fail)}
.rw-chip.only{background:var(--rw-wash-warn);color:var(--rw-warn)}

/* ── 个股详情 ── */
.rw-detail{padding:20px;scroll-margin-top:74px;min-width:0}
.rw-dt-head{padding-bottom:16px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-dt-top{display:flex;align-items:flex-start;gap:16px;flex-wrap:wrap}
.rw-dt-top .nm{font-size:20px;font-weight:600;line-height:1.25}
.rw-dt-top .cd{font-size:12px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-top:3px}
.rw-dt-top .px{margin-left:auto;text-align:right}
.rw-dt-top .px .p{font-size:28px;font-weight:600;line-height:1.1;letter-spacing:-.3px}
.rw-dt-top .px .c{font-size:13px;margin-top:2px}
.rw-subtabs{display:flex;gap:8px;margin:14px 0 4px;flex-wrap:wrap}
.rw-subtab{border:1px solid var(--rw-bd-btn);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5B6472);
  font:inherit;font-size:12.5px;padding:6px 14px;border-radius:8px;cursor:pointer;transition:.15s}
.rw-subtab:hover{background:var(--rw-wash-hover2);color:var(--dsw-alias-label-primary,#111417)}
.rw-subtab.on{background:${BRAND};border-color:var(--rw-accent);color:#fff;font-weight:500}
.rw-metrics{display:grid;grid-template-columns:repeat(6,1fr);gap:1px;background:var(--dsw-alias-border-l,#EFF1F4);
  border-radius:10px;overflow:hidden;margin:16px 0}
@media (max-width:880px){.rw-metrics{grid-template-columns:repeat(3,1fr)}}
.rw-metrics div{background:var(--dsw-alias-bg-layer-1,#fff);padding:10px 12px}
.rw-metrics .k{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-metrics .v{font-size:14px;font-weight:600;margin-top:2px}

/* ── 研判报告 ── */
.rw-vbar{display:flex;align-items:flex-start;gap:12px;padding:13px 15px;border-radius:12px;background:var(--rw-wash-accent2);
  border:1px solid var(--rw-bd-accent);margin-top:14px}
.rw-vbar .tx{font-size:13.2px;line-height:1.75;min-width:0}
.rw-vbar .tx b{font-weight:600}
.rw-lv{flex:none;display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:3px 9px;border-radius:6px;
  background:#fff;border:1px solid var(--rw-bd-accent2);color:var(--rw-accent);font-weight:500;line-height:1.5;white-space:nowrap}
.rw-lv.S1{color:var(--rw-up-deep);border-color:var(--rw-bd-up);background:var(--rw-wash-up)}
.rw-lv.S2{color:var(--rw-up);border-color:var(--rw-bd-up);background:var(--rw-wash-up)}
.rw-lv.S3{color:var(--rw-warn);border-color:var(--rw-bd-warn);background:var(--rw-wash-warn)}
.rw-lv.S4{color:var(--rw-down);border-color:var(--rw-bd-down);background:var(--rw-wash-down)}
.rw-lv.S5{color:var(--rw-down-deep);border-color:var(--rw-bd-down);background:var(--rw-wash-down)}
.rw-lv.S0{color:var(--dsw-alias-label-tertiary,#8C95A3);border-color:var(--dsw-alias-border-l,#E6E8EC);background:#fff}
.rw-strength{display:inline-block;font-size:11px;padding:1px 7px;border-radius:5px;background:var(--rw-wash-mut);color:var(--dsw-alias-label-tertiary,#8C95A3);font-weight:500;white-space:nowrap}
.rw-strength.S1{background:var(--rw-wash-up);color:var(--rw-up-deep)}
.rw-strength.S2{background:var(--rw-wash-up);color:var(--rw-up)}
.rw-strength.S3{background:var(--rw-wash-warn);color:var(--rw-warn)}
.rw-strength.S4{background:var(--rw-wash-down);color:var(--rw-down)}
.rw-strength.S5{background:var(--rw-wash-down);color:var(--rw-down-deep)}
.rw-strength.S0{background:var(--rw-wash-mut);color:var(--dsw-alias-label-tertiary,#8C95A3)}

.rw-rsec{margin-top:22px;scroll-margin-top:74px}
.rw-rsec>h4{margin:0 0 10px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#111417);
  display:flex;align-items:center;gap:8px}
.rw-rsec>h4::before{content:'';width:3px;height:13px;background:${BRAND};border-radius:2px;flex:none}
.rw-rsec .no{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;
  border-radius:6px;background:var(--rw-wash-accent);color:var(--rw-accent);font-size:11px;font-weight:600}
.rw-rsec .no::before{display:none}
.rw-lead{margin:0 0 10px;font-size:13.2px;line-height:1.8;color:var(--dsw-alias-label-primary,#111417)}
.rw-note{margin:10px 0 0;font-size:11.5px;line-height:1.7;color:var(--dsw-alias-label-tertiary,#8C95A3)}

.rw-concl{display:grid;gap:8px}
.rw-cc{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.7}
.rw-ccn{flex:none;width:20px;height:20px;border-radius:6px;background:var(--rw-wash-accent);color:var(--rw-accent);font-size:11px;font-weight:600;
  display:inline-flex;align-items:center;justify-content:center;margin-top:2px}
.rw-cctag{display:inline-block;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);border:1px solid var(--dsw-alias-border-l,#E6E8EC);
  border-radius:4px;padding:0 5px;margin-right:7px;white-space:nowrap;vertical-align:1px}
.rw-cct.neg{color:var(--rw-down)} .rw-cct.pos{color:var(--rw-up)}

.rw-kv{margin:0;display:grid;gap:1px;background:var(--dsw-alias-border-l,#EFF1F4);border-radius:10px;overflow:hidden}
.rw-kvr{display:grid;grid-template-columns:132px minmax(0,1fr);gap:12px;background:var(--dsw-alias-bg-layer-1,#fff);padding:9px 12px}
.rw-kvr dt{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.7}
.rw-kvr dd{margin:0;font-size:12.6px;line-height:1.7;color:var(--dsw-alias-label-primary,#111417);min-width:0}
.rw-kvr dd.neg{color:var(--rw-down)} .rw-kvr dd.pos{color:var(--rw-up)}
.rw-kvr dd.st-pass{color:var(--rw-down)} .rw-kvr dd.st-warn{color:var(--rw-warn)} .rw-kvr dd.st-fail{color:var(--rw-fail)}
.rw-bgrp{grid-column:1/-1;padding:11px 12px 4px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);letter-spacing:.4px;background:var(--dsw-alias-bg-layer-1,#fff);font-weight:500}
.rw-warnbox{margin-top:10px;border-radius:10px;background:var(--rw-wash-warn);border:1px solid var(--rw-bd-warn);padding:10px 13px}
.rw-warnbox p{margin:0 0 6px;font-size:12.2px;line-height:1.7;color:var(--rw-warn)}
.rw-warnbox p:last-child{margin-bottom:0}
.rw-cases{display:grid;gap:10px;margin-top:12px}
@media (min-width:880px){.rw-cases{grid-template-columns:repeat(3,1fr)}}
.rw-case{border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;padding:12px 13px;background:var(--rw-wash-card2)}
.rw-case .ct{font-size:12px;font-weight:600;color:var(--rw-accent);margin-bottom:7px}
.rw-case .cl{font-size:11.8px;line-height:1.7;color:var(--dsw-alias-label-primary,#111417);margin-bottom:4px}
.rw-case .cl b{color:var(--dsw-alias-label-tertiary,#8C95A3);font-weight:500;margin-right:6px}
.rw-case .cl.dim{color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-risk,.rw-chkol{margin:0;padding:0;list-style:none;counter-reset:r}
.rw-risk li,.rw-chkol li{position:relative;padding-left:26px;margin:0 0 9px;font-size:12.6px;line-height:1.75}
.rw-risk li::before{counter-increment:r;content:counter(r);position:absolute;left:0;top:3px;width:17px;height:17px;border-radius:50%;
  background:var(--rw-wash-up);color:var(--rw-fail);font-size:10px;display:flex;align-items:center;justify-content:center}
.rw-chk{margin-top:12px;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;padding:12px 14px;background:var(--rw-wash-card2)}
.rw-chk .h{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-bottom:8px;letter-spacing:.3px}
.rw-chkol li::before{counter-increment:r;content:'';position:absolute;left:3px;top:9px;width:7px;height:7px;border-radius:2px;
  border:1.5px solid ${BRAND}}
.rw-srcline{margin:6px 0;font-size:11.8px;line-height:1.8;color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-tstate{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:2px 0 12px;font-size:12.3px}
.rw-tstate .tag{display:inline-block;font-size:11px;padding:2px 9px;border-radius:6px;font-weight:500}
.rw-tstate .tag.up{background:var(--rw-wash-up);color:var(--rw-up)}
.rw-tstate .tag.down{background:var(--rw-wash-down);color:var(--rw-down)}
.rw-tstate .tag.neu{background:var(--rw-wash-warn);color:var(--rw-warn)}

/* 表格 */
.rw-tblwrap{overflow:auto;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-tblwrap table{width:100%;border-collapse:collapse;font-size:12.3px;min-width:640px}
.rw-tblwrap th{text-align:right;font-weight:400;color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11px;
  padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l,#E6E8EC);white-space:nowrap}
.rw-tblwrap th:first-child,.rw-tblwrap td:first-child{text-align:left}
.rw-tblwrap td{text-align:right;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4);white-space:nowrap}
.rw-tblwrap tbody tr:hover{background:var(--rw-wash-hover)}

/* ── 客户合规版 ── */
.rw-cmp{margin-top:6px}
.rw-lead2{border-radius:11px;background:var(--rw-wash-accent2);border:1px solid var(--rw-bd-accent);padding:12px 15px;font-size:12.6px;line-height:1.8;
  color:var(--dsw-alias-label-primary,#111417);margin-bottom:6px}
.rw-cols{display:grid;grid-template-columns:110px minmax(0,1fr);gap:12px;padding:9px 2px;border-top:1px solid var(--dsw-alias-border-l,#EFF1F4);
  font-size:12.6px;line-height:1.75}
.rw-cols:first-of-type{border-top:0}
.rw-cols .lb{color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11.5px;line-height:1.9}
.rw-pos{min-width:0}
.rw-pos .track{position:relative;height:6px;border-radius:999px;background:var(--rw-track);margin:8px 0 6px}
.rw-pos .track i{position:absolute;top:-3px;width:12px;height:12px;border-radius:50%;background:${BRAND};
  border:2px solid var(--dsw-alias-bg-layer-1,#fff);transform:translateX(-6px);box-shadow:0 1px 4px rgba(26,78,122,.4)}
.rw-pos .lb2{display:flex;justify-content:space-between;font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-decl{margin-top:22px;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;padding:14px 16px;
  background:var(--rw-wash-hover);font-size:11.8px;line-height:1.85;color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-decl b{color:var(--dsw-alias-label-primary,#111417)}

/* ── 校验灯 ── */
.rw-lights{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
@media (max-width:880px){.rw-lights{grid-template-columns:1fr}}
.rw-light{border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:10px;padding:10px 12px;background:var(--rw-wash-card2)}
.rw-light .t{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500}
.rw-light .n{font-size:11px;color:var(--dsw-alias-label-secondary,#5B6472);margin-top:5px;line-height:1.6}
.rw-led{width:7px;height:7px;border-radius:50%;flex:none}
.rw-led.pass{background:var(--rw-down)} .rw-led.warn{background:var(--rw-warn)} .rw-led.fail{background:var(--rw-fail)}

/* ── 组合研判 ── */
.rw-pfk{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:16px 0 6px}
@media (max-width:900px){.rw-pfk{grid-template-columns:repeat(2,1fr)}}
.rw-pfk>div{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:13px;padding:14px 16px}
.rw-pfk .k{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-bottom:6px}
.rw-pfk .v{font-size:23px;font-weight:600;line-height:1.1}
.rw-pfk .v small{font-size:12px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-left:4px}
.rw-pfk .s{margin-top:5px;font-size:11.3px;color:var(--dsw-alias-label-tertiary,#8C95A3);line-height:1.5}
.rw-pfchart{margin:10px 0 4px;border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:11px;padding:8px 6px 2px;background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-heat{overflow:auto;margin-top:12px}
.rw-heat table{border-collapse:collapse;font-size:11px}
.rw-heat th{font-weight:400;color:var(--dsw-alias-label-tertiary,#8C95A3);padding:5px 7px;white-space:nowrap}
.rw-heat th.rowh{text-align:right;color:var(--dsw-alias-label-primary,#111417);font-size:11.5px}
.rw-heat td{padding:6px 8px;text-align:center;border-radius:4px;min-width:42px;font-variant-numeric:tabular-nums}
.rw-heat td.diag{color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-barlist{display:grid;gap:8px;margin-top:12px}
.rw-bl{display:grid;grid-template-columns:110px minmax(0,1fr) 56px;gap:10px;align-items:center;font-size:12px}
.rw-bl .bn{color:var(--dsw-alias-label-secondary,#5B6472);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rw-bl .bt{height:8px;border-radius:999px;background:var(--rw-track);overflow:hidden}
.rw-bl .bf{height:100%;border-radius:999px;background:${BRAND_LIGHT}}
.rw-bl.hot .bf{background:var(--rw-warn)}
.rw-bl .bv{text-align:right;color:var(--dsw-alias-label-primary,#111417);font-weight:500}

/* ── 晨会 ── */
.rw-mb{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;
  overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-mb-hd{padding:14px 18px 12px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-mb-hd h4{margin:0;font-size:15px;font-weight:600}
.rw-mb-hd h4 small{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3);margin-left:8px;font-weight:400}
.rw-mb-meta{margin-top:5px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-mb-mk{display:flex;gap:10px;align-items:baseline;padding:12px 18px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4);
  font-size:13px;line-height:1.7}
.rw-mb-lb0{flex:none;font-size:11px;color:#fff;background:${BRAND};border-radius:5px;padding:1px 8px;font-weight:500}
.rw-mb-sec{padding:12px 18px;border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4)}
.rw-mb-sec h5{margin:0 0 8px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-tertiary,#8C95A3);letter-spacing:.4px}
.rw-mb-r{display:grid;grid-template-columns:96px minmax(0,1fr) 130px;gap:10px;align-items:baseline;padding:5px 0;font-size:12.5px;line-height:1.7}
/* 标签列固定 96px：长标签（海外市场：MINIMAX…）必须自行省略，
   否则 nowrap 会溢出格子压到右侧正文上——截图里那两行就是这么挤的。 */
.rw-mb-tg{font-size:11px;color:var(--rw-accent);background:var(--rw-wash-accent);border-radius:5px;padding:1px 7px;
  white-space:nowrap;justify-self:start;max-width:100%;overflow:hidden;text-overflow:ellipsis;display:block}
.rw-mb-tx{min-width:0;overflow-wrap:anywhere}
.rw-mb-sc{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-mb-rt{display:inline-block;margin-left:6px;font-size:10px;color:var(--rw-warn);background:var(--rw-wash-warn);border-radius:4px;padding:0 5px}
.rw-mb-cov{margin:0;font-size:12.5px;line-height:1.8;color:var(--dsw-alias-label-primary,#111417)}
.rw-mb-ft{margin:0;padding:11px 18px;font-size:11px;line-height:1.75;color:var(--dsw-alias-label-tertiary,#8C95A3);background:var(--rw-wash-hover)}
.rw-mb-div{margin:18px 2px 10px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8C95A3);display:flex;align-items:center;gap:10px}
.rw-mb-div::before,.rw-mb-div::after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l,#E6E8EC)}
.rw-morn{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:14px;
  overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-morn table{width:100%;border-collapse:collapse;font-size:13px}
.rw-morn th{background:var(--rw-wash-hover);padding:12px 14px;text-align:left;font-weight:500;font-size:11.5px;
  color:var(--dsw-alias-label-tertiary,#8C95A3);border-bottom:1px solid var(--dsw-alias-border-l,#E6E8EC);white-space:nowrap}
.rw-morn td{padding:13px 14px;white-space:normal;line-height:1.55;text-align:left;
  border-bottom:1px solid var(--dsw-alias-border-l,#EFF1F4);vertical-align:top}
.rw-morn td.n{font-weight:500;white-space:nowrap}
.rw-nochg{color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-hitflag{color:var(--rw-warn);font-weight:500}

/* ── 跟踪卡片 ── */
.rw-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px;padding-bottom:32px}
.rw-ccard{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:13px;
  padding:14px 16px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.05)}
.rw-ccard-hd{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.rw-ccard-hd .nm{font-size:14px;font-weight:600}
.rw-ccard-hd .cd{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-five{display:grid;gap:7px}
.rw-five .row{display:grid;grid-template-columns:70px minmax(0,1fr);gap:9px;font-size:11.8px;line-height:1.7}
.rw-five .row .lb{color:var(--dsw-alias-label-tertiary,#8C95A3);font-size:11px;line-height:1.8}
.rw-hits{margin-top:10px;display:grid;gap:8px}
.rw-hit{border:1px solid var(--dsw-alias-border-l,#E6E8EC);border-radius:10px;padding:9px 11px;background:var(--rw-wash-card2)}
.rw-hit.bad{border-color:var(--rw-bd-up);background:var(--rw-wash-up)}
.rw-hit.good{border-color:var(--rw-bd-down);background:var(--rw-wash-down)}
.rw-hit-hd{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:12px;font-weight:500}
.rw-hit-tag{font-size:10px;padding:1px 6px;border-radius:4px;background:var(--rw-wash-mut);color:var(--dsw-alias-label-secondary,#5B6472)}
.rw-hit-val{margin-top:4px;font-size:11.5px;color:var(--dsw-alias-label-primary,#111417)}
.rw-hit-why{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary,#5B6472);line-height:1.6}
.rw-hit-act{margin-top:3px;font-size:11px;color:var(--rw-warn);line-height:1.6}

/* ── 覆盖 ── */
.rw-cov{padding-bottom:32px}
.rw-foot{margin:22px 2px 0;font-size:11.5px;line-height:1.7;color:var(--dsw-alias-label-tertiary,#8C95A3)}

/* ── 主题 token（浅色基准 + 深色覆盖；data-rw-mode 由 JS 探测后盖章） ── */
.rw-root{color-scheme:light;--rw-up:#C8322B;--rw-down:#12805C;--rw-warn:#B26A00;--rw-fail:#C0392B;--rw-accent:#1A4E7A;--rw-up-deep:#8B2420;--rw-down-deep:#0B5C42;--rw-brand-deep2:#17456C;--rw-wash-accent:#EDF3F9;--rw-wash-accent2:#FBFCFE;--rw-wash-hover:#FAFBFC;--rw-wash-hover2:#F1F4F8;--rw-wash-card2:#FCFCFD;--rw-wash-mut:#F3F4F6;--rw-wash-up:#FBEBEA;--rw-wash-down:#EEF7F2;--rw-wash-warn:#FFF6E6;--rw-bd-accent:#E3EBF4;--rw-bd-accent2:#D8E2EE;--rw-bd-btn:#DDE1E7;--rw-bd-btn-hover:#C9D2DC;--rw-bd-up:#E9C4C1;--rw-bd-warn:#F0DDBC;--rw-bd-down:#C9E2D7;--rw-bar-mut:#CBD5E1;--rw-track:#EDF0F4;--rw-chart-grid:#EFF1F4;--rw-chart-label:#9AA3AF;--rw-chart-bar:#CFDFEC;--rw-chart-zero:#D8DDE4;--rw-hc1b:#E8EEF3;--rw-hc1f:#33445A;--rw-hc2b:#CBD9E5;--rw-hc2f:#33445A;--rw-hc3b:#A3BDD2;--rw-hc3f:#33445A;--rw-hc4b:#6E94B4;--rw-hc4f:#fff;--rw-hc5b:#3A6D95;--rw-hc5f:#fff;--rw-hc6b:#1A4E7A;--rw-hc6f:#fff}
@media (prefers-color-scheme:dark){.rw-root:not([data-rw-mode='light']){color-scheme:dark;--dsw-alias-bg-layer-1:#191D24;--dsw-alias-bg-layer-2:#1F252D;--dsw-alias-bg-layer-3:#262D37;--dsw-alias-border-l:#2A323C;--dsw-alias-label-primary:#E9ECF1;--dsw-alias-label-secondary:#A9B2BE;--dsw-alias-label-tertiary:#737D8B;--rw-up:#FF7A6E;--rw-down:#3DBB8E;--rw-warn:#E8B25E;--rw-fail:#FF8A7A;--rw-accent:#6FA8D6;--rw-up-deep:#FF9B93;--rw-down-deep:#6FD6AE;--rw-brand-deep2:#215A8C;--rw-wash-accent:#1B2C3E;--rw-wash-accent2:#161C24;--rw-wash-hover:#1C2129;--rw-wash-hover2:#232A33;--rw-wash-card2:#1A2027;--rw-wash-mut:#242A32;--rw-wash-up:#2C1614;--rw-wash-down:#12241C;--rw-wash-warn:#2A2113;--rw-bd-accent:#27394C;--rw-bd-accent2:#2C4257;--rw-bd-btn:#2A313B;--rw-bd-btn-hover:#3A4451;--rw-bd-up:#4A2A26;--rw-bd-warn:#4A3A1E;--rw-bd-down:#23443A;--rw-bar-mut:#3A4451;--rw-track:#232A33;--rw-chart-grid:#2A313B;--rw-chart-label:#8C95A3;--rw-chart-bar:#2C4257;--rw-chart-zero:#3A4451;--rw-hc1b:#1E2830;--rw-hc1f:#A8B0BB;--rw-hc2b:#24384A;--rw-hc2f:#C4CDD8;--rw-hc3b:#2C4E68;--rw-hc3f:#D6DEE8;--rw-hc4b:#35688F;--rw-hc4f:#E8EEF5;--rw-hc5b:#3F82B8;--rw-hc5f:#0C1B27;--rw-hc6b:#5FA8DE;--rw-hc6f:#0C1B27}}
.rw-root[data-rw-mode='dark']{color-scheme:dark;--dsw-alias-bg-layer-1:#191D24;--dsw-alias-bg-layer-2:#1F252D;--dsw-alias-bg-layer-3:#262D37;--dsw-alias-border-l:#2A323C;--dsw-alias-label-primary:#E9ECF1;--dsw-alias-label-secondary:#A9B2BE;--dsw-alias-label-tertiary:#737D8B;--rw-up:#FF7A6E;--rw-down:#3DBB8E;--rw-warn:#E8B25E;--rw-fail:#FF8A7A;--rw-accent:#6FA8D6;--rw-up-deep:#FF9B93;--rw-down-deep:#6FD6AE;--rw-brand-deep2:#215A8C;--rw-wash-accent:#1B2C3E;--rw-wash-accent2:#161C24;--rw-wash-hover:#1C2129;--rw-wash-hover2:#232A33;--rw-wash-card2:#1A2027;--rw-wash-mut:#242A32;--rw-wash-up:#2C1614;--rw-wash-down:#12241C;--rw-wash-warn:#2A2113;--rw-bd-accent:#27394C;--rw-bd-accent2:#2C4257;--rw-bd-btn:#2A313B;--rw-bd-btn-hover:#3A4451;--rw-bd-up:#4A2A26;--rw-bd-warn:#4A3A1E;--rw-bd-down:#23443A;--rw-bar-mut:#3A4451;--rw-track:#232A33;--rw-chart-grid:#2A313B;--rw-chart-label:#8C95A3;--rw-chart-bar:#2C4257;--rw-chart-zero:#3A4451;--rw-hc1b:#1E2830;--rw-hc1f:#A8B0BB;--rw-hc2b:#24384A;--rw-hc2f:#C4CDD8;--rw-hc3b:#2C4E68;--rw-hc3f:#D6DEE8;--rw-hc4b:#35688F;--rw-hc4f:#E8EEF5;--rw-hc5b:#3F82B8;--rw-hc5f:#0C1B27;--rw-hc6b:#5FA8DE;--rw-hc6f:#0C1B27}
.rw-hc1{background:var(--rw-hc1b);color:var(--rw-hc1f)}.rw-hc2{background:var(--rw-hc2b);color:var(--rw-hc2f)}.rw-hc3{background:var(--rw-hc3b);color:var(--rw-hc3f)}.rw-hc4{background:var(--rw-hc4b);color:var(--rw-hc4f)}.rw-hc5{background:var(--rw-hc5b);color:var(--rw-hc5f)}.rw-hc6{background:var(--rw-hc6b);color:var(--rw-hc6f)}
/* ── AI 导读（晨会；可隐藏，与规则稿分区展示） ── */
.rw-ai{background:var(--rw-wash-accent);border:1px solid var(--rw-bd-accent);border-radius:14px;margin:14px 0 4px;overflow:hidden}
.rw-ai-hd{display:flex;align-items:center;gap:9px;padding:11px 18px;border-bottom:1px solid var(--rw-bd-accent)}
.rw-ai-badge{flex:none;font-size:11px;font-weight:600;color:#fff;background:var(--rw-accent);border-radius:5px;padding:2px 8px;letter-spacing:.3px}
.rw-ai-meta{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-ai-tgl{flex:none;font:inherit;font-size:11px;color:var(--rw-accent);background:none;border:1px solid var(--rw-bd-accent);border-radius:6px;padding:2px 9px;cursor:pointer}
.rw-ai-tgl:hover{background:var(--dsw-alias-bg-layer-1,#fff)}
.rw-ai-bd{padding:6px 18px 10px}
.rw-ai-sum{padding:8px 0 6px;font-size:13px;line-height:1.85;font-weight:600;color:var(--dsw-alias-label-primary,#1F252D);border-bottom:1px dashed var(--rw-bd-accent);margin-bottom:4px}
.rw-ai-row{display:grid;grid-template-columns:52px minmax(0,1fr) 120px;gap:10px;align-items:baseline;padding:5px 0;font-size:12.5px;line-height:1.75}
.rw-ai-lb{flex:none;font-size:11px;color:var(--rw-accent);background:var(--dsw-alias-bg-layer-1,#fff);border-radius:5px;padding:1px 7px;white-space:nowrap;justify-self:start}
.rw-ai-sc{font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rw-ai-ft{margin:0;padding:9px 18px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8C95A3);background:var(--rw-wash-hover);border-top:1px solid var(--rw-bd-accent)}
.rw-ai-ph{background:var(--rw-wash-hover2);border-style:dashed}
.rw-ai-ph .rw-ai-badge{background:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-ai-ph .rw-ai-lb{color:var(--dsw-alias-label-secondary,#5B6472)}
/* AI 解读开关（右上角设置卡）：一行一项，说明写在标题下面 */
.rw-ai-sw{display:flex;align-items:flex-start;gap:10px;padding:11px 0;border-bottom:1px dashed var(--dsw-alias-border-l,#EFF1F4)}
.rw-ai-sw:last-of-type{border-bottom:none}
.rw-ai-sw input{accent-color:${BRAND};width:15px;height:15px;cursor:pointer;margin:2px 0 0;flex:0 0 auto}
.rw-ai-sw .tx{min-width:0}
.rw-ai-sw .t{font-size:12.8px;font-weight:500;color:var(--dsw-alias-label-primary,#111417);line-height:1.5}
.rw-ai-sw .d{font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8C95A3)}
.rw-ai-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px}
/* ── 导出图片（按钮 + 离屏导出容器；.exp-* 只存在于导出容器） ── */
.rw-expbar{display:flex;justify-content:flex-end;margin:2px 0 6px}
.rw-subtabs-row{display:flex;align-items:flex-end;gap:14px}
.rw-subtabs-row .rw-subtabs{flex:1;min-width:0}
.rw-dlbtn{flex:none;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 11px;margin-bottom:5px;border:1px solid var(--rw-bd-btn);background:var(--dsw-alias-bg-layer-1,#fff);border-radius:8px;color:var(--dsw-alias-label-secondary,#5B6472);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;transition:.15s}
.rw-dlbtn:hover{border-color:var(--rw-accent);background:var(--rw-wash-accent);color:var(--rw-accent)}
.rw-dlbtn:active{transform:translateY(1px)}
.rw-dlbtn:disabled{cursor:default;transform:none;opacity:.72}
.rw-dlbtn .sp{display:none;width:11px;height:11px;border:1.6px solid var(--rw-bd-accent2);border-top-color:var(--rw-accent);border-radius:50%}
.rw-dlbtn.busy .sp{display:inline-block;animation:rw-spin .8s linear infinite}
.rw-dlbtn.busy svg{display:none}
@keyframes rw-spin{to{transform:rotate(360deg)}}
.rw-toast{position:fixed;left:50%;bottom:28px;transform:translate(-50%,12px);background:#111417;color:#fff;font-size:12.5px;padding:9px 16px;border-radius:9px;opacity:0;pointer-events:none;transition:.22s;z-index:99;box-shadow:0 6px 22px rgba(16,24,40,.22);max-width:86vw;text-align:center}
.rw-toast.on{opacity:1;transform:translate(-50%,0)}
.exp-shot{background:#fff;color:#111417;font:400 14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
.exp-hd{display:flex;align-items:flex-start;gap:11px;padding-bottom:13px;border-bottom:1px solid #E6E8EC;margin-bottom:20px}
.exp-logo{width:23px;height:23px;border-radius:6px;background:#1A4E7A;flex:none;margin-top:2px}
.exp-nm{font-size:16px;font-weight:600;letter-spacing:.2px;line-height:1.3}
.exp-nm b{font-size:11.5px;font-weight:400;color:#8C95A3;margin-left:8px;letter-spacing:0}
.exp-sub{font-size:11.5px;color:#8C95A3;margin-top:4px}
.exp-mt{margin-left:auto;text-align:right;font-size:11px;color:#8C95A3;line-height:1.75;white-space:nowrap}
.exp-mt span{display:block}
.exp-ft{margin-top:22px;padding-top:11px;border-top:1px solid #E6E8EC;display:flex;justify-content:space-between;font-size:10.5px;color:#8C95A3}
/* 导出容器强制浅色：重定义宿主别名变量，深色主题下导出的图也是浅色。
 * 同时中和 .rw-root 面板容器规则（height:100%/overflow:auto 在 SVG foreignObject
 * 渲染里会把超出部分裁掉——页脚就是这样丢的），导出容器要 height:auto;overflow:visible。 */
.exp-root{height:auto;overflow:visible;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#FCFCFD;--dsw-alias-bg-layer-3:#E8ECF1;--dsw-alias-border-l:#E6E8EC;--dsw-alias-label-primary:#111417;--dsw-alias-label-secondary:#5B6472;--dsw-alias-label-tertiary:#8C95A3}`

/* ── 格式化 ─────────────────────────────────────────────────────────────── */

const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(Number(v))) ? '—' : Number(v).toFixed(d)
const sgn = (v, d = 1) => {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—'
  const abs = Math.abs(Number(v))
  const digits = abs > 0 && abs < 1 ? 2 : d
  return (Number(v) > 0 ? '+' : '') + Number(v).toFixed(digits)
}
const pctSgn = (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v))) ? '—' : sgn(v, d) + '%'
const pct = (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v)))
  ? '—'
  : ((Math.abs(Number(v)) > 0 && Math.abs(Number(v)) < 1) ? Number(v).toFixed(2) : Number(v).toFixed(d)) + '%'
const cls = v => (v === null || v === undefined || Number(v) === 0) ? '' : Number(v) > 0 ? 'rw-up' : 'rw-down'
const yi = (v, d = 2) => (v === null || v === undefined) ? '—' : (Number(v) / 1e8).toFixed(d)
const norm = children => (Array.isArray(children) ? children : children === undefined || children === null ? [] : [children])
const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/* ── 字典 ───────────────────────────────────────────────────────────────── */

const SL = {
  S1: { label: '全面向好', rank: 4, hint: '全部可用指标都向好，没有一项转弱或增速放缓' },
  S2: { label: '多数向好', rank: 3, hint: '向好的项最多，边上还有个别项转弱或增速放缓' },
  S3: { label: '好坏参半', rank: 2, hint: '向好、转弱、增速放缓三方没有一方占多数，给不出方向' },
  S4: { label: '承压', rank: 1, hint: '转弱的项最多，个别项还在向好' },
  S5: { label: '全面承压', rank: 0, hint: '全部可用指标都转弱，没有一项在向好' },
  S0: { label: '数据不足', rank: 9, hint: '可用报告期不足，看不出状态' },
}
const slCode = v => {
  const t = String(v ?? '').trim().toUpperCase()
  return SL[t] ? t : 'S0'
}
const slLabel = v => SL[slCode(v)].label

const HM = {
  '勾稽-现金流': { title: '现金流出明细是否对得上小计', act: '不合格时本期不用经营现金流，回款质量改用销售收现 ÷ 营业收入' },
  '回款-收现比': { title: '收现比是否在合理区间', act: '弃用接口原字段，改用销售商品收到现金 ÷ 累计营业收入自算' },
  '完整-报告期': { title: '报告期是否连续', act: '缺期时不做同比推算，明确标注缺口' },
  '口径-单季字段': { title: '单季营收是否可直接采信', act: '该字段不再直接使用，单季数据一律由累计值相减还原' },
  '输入-可比对数据': { title: '是否有可比对的原始数据', act: '不做推算、不用 0 填充，在覆盖矩阵如实列示原因' },
}

/* ── 图标 ───────────────────────────────────────────────────────────────── */

function Glyph(props) {
  const size = typeof props?.size === 'number' ? props.size : 16
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: props?.strokeWidth ?? 1.5,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
  }, ...norm(props?.children))
}
const LockIcon = props => h(Glyph, props,
  h('rect', { x: 3.2, y: 7, width: 9.6, height: 6.4, rx: 1.4 }),
  h('path', { d: 'M5.6 7V5.2a2.4 2.4 0 014.8 0V7' }))
const CheckIcon = props => h(Glyph, props, h('path', { d: 'M3.2 8.4l3.1 3.1 6.5-6.9' }))
/** 外链箭头：表示「点了会开新页面」，别让人以为是在本页内跳转。 */
const OutIcon = props => h(Glyph, props,
  h('path', { d: 'M10.4 3.4h2.2v2.2' }),
  h('path', { d: 'M12.6 3.4L7.2 8.8' }),
  h('path', { d: 'M11.4 9.4v2.4a1 1 0 01-1 1H4.6a1 1 0 01-1-1V5.6a1 1 0 011-1h2.4' }))
const WarnIcon = props => h(Glyph, props,
  h('path', { d: 'M8 2.8L14 12.6H2z' }), h('path', { d: 'M8 6.6v2.8' }), h('path', { d: 'M8 11.2h.01' }))
const RefreshIcon = props => h(Glyph, props,
  h('path', { d: 'M13.2 8a5.2 5.2 0 11-1.6-3.7' }), h('path', { d: 'M13.6 2.6v3h-3' }))
const PlayIcon = props => h(Glyph, props, h('path', { d: 'M5.4 3.4l6.6 4.6-6.6 4.6z', fill: 'currentColor', stroke: 'none' }))
const SearchIcon = props => h(Glyph, props,
  h('circle', { cx: 7.2, cy: 7.2, r: 4 }), h('path', { d: 'M10.2 10.2L13.4 13.4' }))
const ClipIcon = props => h(Glyph, props,
  h('rect', { x: 4.4, y: 3.2, width: 7.2, height: 9.6, rx: 1.3 }),
  h('path', { d: 'M6.4 3.2V2.4h3.2v.8' }))
const KeyIcon = props => h(Glyph, props,
  h('circle', { cx: 5.6, cy: 8, r: 2.6 }), h('path', { d: 'M8.2 8h5' }), h('path', { d: 'M11.4 8v2' }))
const XIcon = props => h(Glyph, props, h('path', { d: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6' }))
const ClockIcon = props => h(Glyph, props,
  h('circle', { cx: 8, cy: 8, r: 5.6 }), h('path', { d: 'M8 4.8V8l2.2 1.6' }))

/** ISO → 「今天 12:00 / 明天 09:30 / 周一 09:30 / 12-01 09:30」。 */
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
function fmtWhen(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const now = new Date()
  const dayDiff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000)
  if (dayDiff === 0) return `今天 ${hm}`
  if (dayDiff === 1) return `明天 ${hm}`
  if (dayDiff > 1 && dayDiff < 7) return `${WD[d.getDay()]} ${hm}`
  return `${d.getMonth() + 1}-${d.getDate()} ${hm}`
}

/* ── 数据 ───────────────────────────────────────────────────────────────── */

async function getJSON(url, options) {
  const response = await fetch(url, {
    ...(options ?? {}),
    headers: { accept: 'application/json', ...(options?.headers ?? {}) },
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function useWorkbench() {
  const [status, setStatus] = useState(null)
  const [snapshot, setSnapshot] = useState(null)
  const [build, setBuild] = useState(null)
  const [ai, setAi] = useState({ morning: true, report: true })
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [reconnecting, setReconnecting] = useState(false)
  const timer = useRef(null)
  const alive = useRef(true)

  const load = useCallback(async () => {
    try {
      const [statusBody, snapshotBody, aiBody] = await Promise.all([
        getJSON(STATUS_URL),
        getJSON(SNAPSHOT_URL),
        // 老版本宿主没有这条路由：读不到就按默认（全开），不影响面板其余部分。
        getJSON(AI_URL).catch(() => ({ ok: false })),
      ])
      if (!alive.current) return
      if (statusBody.ok === true) setStatus(statusBody.value)
      if (snapshotBody.ok === true) {
        setSnapshot(snapshotBody.value ?? null)
        setBuild(snapshotBody.build ?? null)
      }
      if (aiBody?.ok === true && aiBody.value) setAi(aiBody.value)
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

  const running = build?.state === 'running'
  const waiting = status !== null && status.keyConfigured === true
    && (status.connectedCount ?? 0) < (status.servers?.length ?? 0)
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    if (!running && !waiting) return undefined
    timer.current = setTimeout(() => { void load() }, running ? 1500 : 2500)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [build, status, running, waiting, load])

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

  const reconnect = useCallback(async () => {
    setReconnecting(true)
    setError(null)
    try {
      const body = await getJSON(RECONNECT_URL, { method: 'POST' })
      if (body.ok !== true) throw new Error(body.error ?? '重连没有启动')
      if (body.value?.unavailable === true) throw new Error('当前客户端没有 MCP 管理器，重连做不了')
      setTimeout(() => { if (alive.current) void load() }, 900)
      setTimeout(() => { if (alive.current) setReconnecting(false) }, 12000)
    } catch (failure) {
      setReconnecting(false)
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [load])

  // 「连上会自动开始」的兑现：从「等网关连上」翻成全部就绪，且从没生成过、
  // 也没有失败残留时，自动跑一轮。只在该过渡触发一次；失败不自动重试（交给用户）。
  const wasWaiting = useRef(false)
  const autoStarted = useRef(false)
  useEffect(() => {
    if (waiting) {
      wasWaiting.current = true
      return
    }
    if (!wasWaiting.current || autoStarted.current) return
    wasWaiting.current = false
    const readyNow = status !== null && status.keyConfigured === true
      && (status.connectedCount ?? 0) >= (status.servers?.length ?? 0)
      && (status.servers?.length ?? 0) > 0
    const fresh = snapshot === null && build?.state !== 'running' && build?.state !== 'error'
    if (readyNow && fresh) {
      autoStarted.current = true
      void start()
    }
  }, [waiting, status, snapshot, build, start])

  return { status, snapshot, build, ai, setAi, error, loading, reconnecting, reload: load, start, reconnect }
}

/* ── 绑定密钥 ───────────────────────────────────────────────────────────── */

/* ── 领取 MCP / API Key 的入口 ────────────────────────────────────────────
 * key 是唯一的前置条件，所以「没有 key 该去哪拿」必须在界面上能直接点，
 * 而不是靠文档或口头告知。所有入口共用同一条 URL（GET_KEY_URL）。
 */

/**
 * 从后端任意文案里判断 key 处于什么状态：
 *   'missing' 没有配 key（网关会说没有 apiKey / 未绑定）
 *   'invalid' 配了但不被接受（上游原话常见：apiKey 已失效，请重新申请! / 401 / 过期）
 *   ''        与 key 无关
 *
 * 为什么要归成一类：这两种情况页面上的表现几乎一样（都取不到数），
 * 但要做的事完全不同——一个是去领，一个是去换。混在一起用户就只能猜。
 */
function keyProblemOf(texts) {
  const all = (Array.isArray(texts) ? texts : [texts])
    .filter(t => typeof t === 'string' && t !== '')
    .join(' ')
  if (all === '') return ''
  // 「没配」优先判：这类文案里通常也带 apiKey 字样，先命中能避免误判成失效
  if (/没有\s*apiKey|未绑定|no\s*key|缺少\s*apiKey|未配置/i.test(all)) return 'missing'
  if (/已失效|失效|过期|expired|invalid|无效|未授权|鉴权失败|401|403/i.test(all)) return 'invalid'
  return ''
}

/** 「无 API Key？点击这里获取」胶囊：新窗口打开领取页，不顶掉当前工作台。 */
function GetKeyLink({ label }) {
  return h('a', {
    className: 'rw-getkey',
    href: GET_KEY_URL,
    target: '_blank',
    rel: 'noopener noreferrer',
    title: '在浏览器打开「智投工作台」，注册后即可领取 MCP 与 API Key',
  },
    label || '无 API Key？点击这里获取',
    h(OutIcon, { size: 12, strokeWidth: 1.9 }))
}

/** 大号入口：一句「为什么需要」+ 一个按钮，用在绑定卡里。 */
function GetKeyCall({ title, text, action }) {
  return h('div', { className: 'rw-getcall' },
    h('span', { className: 'rw-getcall-tx' },
      h('b', null, title || '还没有 API Key？'),
      text || '到「智投工作台」注册后即可领取 MCP 与 API Key，四个数据网关都靠这把 key 建连。'),
    h(GetKeyLink, { label: action || '前往注册领取' }))
}

/**
 * 数据网关卡顶部那一行提示。三种状态：
 *   未绑定            → 明说「没有 key，所以连不上」+ 领取入口
 *   已绑定但没全连上  → 指向「密钥无效/过期」时换一把的出口
 *   全连上            → 不渲染（连上了就别再劝人领 key）
 */
function GatewayKeyHint({ bound, connected, servers, invalid }) {
  // 全部连上也不代表能用：key 被服务端拒绝时连接照样是通的（每调一次才报错）。
  // 所以 invalid 优先级最高，不能因为「4/4 已连接」就把提示藏了。
  if (bound === true && connected >= servers && invalid !== true) return null
  const text = invalid === true
    ? '网关能连上，但每次取数都被拒绝——服务端认为这把 key 已失效，换一把（或重新申请）即可。'
    : bound === true
      ? '网关没全连上。若上方状态提示密钥无效或已过期，可以重新领取一把再粘贴进来。'
      : '还没绑定 API Key，四个网关因此都没法建连。'
  return h('div', { className: 'rw-getline' },
    h(WarnIcon, { size: 12, style: { flexShrink: 0 } }),
    h('span', { style: { flex: '1 1 200px', minWidth: 0 } }, text),
    h(GetKeyLink, { label: bound === true ? '重新领取' : '无 API Key？点击这里获取' }))
}

function BindCard({ value, onDone, invalid }) {
  const [draft, setDraft] = useState('')
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const [warnings, setWarnings] = useState([])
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
    setWarnings([])
    try {
      const response = await fetch(KEY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: key }),
      })
      const body = await response.json()
      if (body.ok !== true) throw new Error(body.error ?? '保存失败')
      setDraft('')
      // 按后端如实汇报，别把「排上了重连」说成「正在重连」——
      // 旧版这里写死「四个网关正在用新密钥重连」，实际可能根本没排上（unavailable）。
      const result = body.value ?? {}
      const warns = Array.isArray(result.warnings) ? result.warnings : []
      setPhase('saved')
      const stamp = typeof result.keyTail === 'string' && result.keyTail !== ''
        ? `已保存，写入的 key 尾号 ${result.keyTail}${typeof result.keyPrint === 'string' && result.keyPrint !== '' ? `（指纹 ${result.keyPrint}）` : ''}。`
        : '已保存。'
      setMessage(result.restart === 'unavailable'
        ? `${stamp}但当前客户端无法自动重连（没有 MCP 管理器）：请完全退出并重启 DSH，重启后网关会用新密钥建连。`
        : `${stamp}四个网关正在用新密钥重连，几秒后这里会自动刷新。`)
      setWarnings(warns)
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
  const connected = value?.keyConfigured === true
  const tail = typeof value?.keyTail === 'string' ? value.keyTail : ''
  const print = typeof value?.keyPrint === 'string' ? value.keyPrint : ''

  // 已连接时把「当前生效的那把 key」的尾号与指纹摆出来：
  // 换 key 之后尾号没变 = 根本没写进去（这次就是这个问题），一眼可判。
  // 本地有 key、但服务端拒绝它：说清是「这把不能用」，否则「已连接」会误导人。
  const keyNow = h('div', { className: 'rw-keynow' },
    h('span', { className: `rw-keynow-lb${connected && invalid ? ' bad' : ''}` },
      connected ? (invalid ? '当前密钥已失效' : '当前已连接') : '当前未绑定密钥'),
    connected
      ? h('span', { className: 'rw-keynow-v' }, tail === '' ? '尾号 —' : `尾号 ${tail}`)
      : null,
    connected && print !== '' ? h('span', { className: 'rw-keynow-v' }, `指纹 ${print}`) : null,
    connected && value?.keySource ? h('span', { className: 'rw-keynow-src' }, `来源 ${value.keySource}`) : null,
    h('span', { className: 'rw-keynow-tip' }, connected
      ? (invalid
        ? '服务端已判定这把 key 失效（到期或被重新生成过），取数会全部失败。去下面链接重新申请一把，粘进来保存即可。'
        : '保存后这一行会换成新 key 的尾号与指纹；如果还显示旧尾号，说明没写进去（看下面的报错）。')
      : '把 key 粘进下面输入框，保存后这里会显示它的尾号，便于下次核对。'),
  )

  return h('div', { className: 'rw-bind' },
    h('div', { className: 'rw-bind-hd' },
      h('span', { className: 'rw-bind-icon' }, h(LockIcon, { size: 17, strokeWidth: 1.7 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, '绑定 cxzq API key'),
        h('p', null, '粘贴一次即可。密钥只写进本机凭证库（权限 0600），不经过对话、不进日志，也不会随报告上传。'),
      ),
    ),
    keyNow,
    connected && !invalid
      ? null
      : h(GetKeyCall, {
        title: connected ? '这把 key 已失效，重新申请一把' : '还没有 API Key？',
        text: connected
          ? '在智投工作台重新申请后用新 key 覆盖这里即可，不用改其他配置。'
          : '到「智投工作台」注册后即可领取 MCP 与 API Key；已经领过的，直接粘到下面输入框。',
        action: connected ? '重新申请' : '前往注册领取',
      }),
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
    phase === 'saved' && warnings.length > 0
      ? h('div', { className: 'rw-msg warn' }, h(WarnIcon, { size: 13 }), h('span', null, warnings.join(' ')))
      : null,
    value?.keyWritable === false
      ? h('div', { className: 'rw-msg warn' }, h(WarnIcon, { size: 13 }),
        h('span', null, '当前 profile 没有可写的凭证服务，这里存不了 key。请把 CXZQ_API_KEY 写进 ~/.dsh/.env 后重启 DSH。'))
      : null,
  )
}

/* ── 定时更新 ───────────────────────────────────────────────────────────── */

const SCHED_DEFAULTS = ['09:30', '12:00', '16:00']

function ScheduleCard({ value, onSaved }) {
  const refresh = value?.refresh ?? {}
  const [times, setTimes] = useState(() => (Array.isArray(refresh.times) ? [...refresh.times] : [...SCHED_DEFAULTS]))
  const [weekdaysOnly, setWeekdaysOnly] = useState(refresh.weekdaysOnly !== false)
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')

  const saving = phase === 'saving'

  const save = async () => {
    // 空行忽略；全部为空 = 关闭自动更新（服务端同样接受 []）。
    const clean = times.map(t => String(t ?? '').trim()).filter(t => t !== '')
    setPhase('saving')
    setMessage('')
    try {
      const response = await fetch(SCHEDULE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ times: clean, weekdaysOnly }),
      })
      const body = await response.json()
      if (body.ok !== true) throw new Error(body.error ?? '保存失败')
      setPhase('saved')
      setMessage(clean.length === 0
        ? '已关闭定时自动取数。随时可以重新设置。'
        : `已保存并立即生效：${clean.join(' / ')}${weekdaysOnly ? '（仅工作日）' : '（含周末）'}。客户端开着就会到点自动更新。`)
      if (onSaved) onSaved()
    } catch (failure) {
      setPhase('error')
      setMessage(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return h('div', { className: 'rw-bind' },
    h('div', { className: 'rw-bind-hd' },
      h('span', { className: 'rw-bind-icon' }, h(ClockIcon, { size: 17, strokeWidth: 1.7 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, '定时自动更新'),
        h('p', null, '客户端开着的时候，到点自动取一遍全量数据并更新工作台。'
          + '关掉客户端的时段不补跑；手动点「重新生成」进行中时，到点会跳过本轮。'),
      ),
    ),
    h('div', { className: 'rw-sched-times' },
      ...times.map((t, i) => h('div', { className: 'rw-sched-row', key: `t${i}` },
        h('input', {
          className: 'rw-input',
          type: 'time',
          value: t,
          onChange: e => setTimes(cur => cur.map((x, j) => (j === i ? e.target.value : x))),
        }),
        h('button', {
          className: 'rw-iconbtn',
          title: '删掉这个时段',
          onClick: () => setTimes(cur => cur.filter((_, j) => j !== i)),
        }, h(XIcon, { size: 14 })),
      )),
      times.length === 0
        ? h('div', { className: 'rw-mut', style: { fontSize: 12.3 } }, '还没有时段。保存空列表 = 关闭自动更新。')
        : null,
    ),
    h('div', { className: 'rw-sched-actions' },
      h('button', {
        className: 'rw-btn',
        onClick: () => setTimes(cur => [...cur, '']),
      }, '＋ 添加时段'),
      h('button', {
        className: 'rw-btn',
        title: '恢复默认时段',
        onClick: () => { setTimes([...SCHED_DEFAULTS]); setPhase('idle'); setMessage('') },
      }, '恢复默认 09:30 / 12:00 / 16:00'),
      h('label', { className: 'rw-sched-check' },
        h('input', {
          type: 'checkbox',
          checked: weekdaysOnly,
          onChange: e => setWeekdaysOnly(e.target.checked),
        }),
        '仅工作日（跳过周六日）'),
      h('button', {
        className: 'rw-submit',
        style: { marginLeft: 'auto', height: 36 },
        onClick: () => { void save() },
        disabled: saving,
      },
        saving ? h('span', { className: 'rw-spin' }) : h(CheckIcon, { size: 15, strokeWidth: 2 }),
        saving ? '保存中' : '保存'),
    ),
    h('div', { className: 'rw-sched-meta' },
      h('div', null, `上次自动更新：${refresh.lastRunAt ? new Date(refresh.lastRunAt).toLocaleString('zh-CN', { hour12: false }) : '—'}`
        + (refresh.lastRunResult ? `（${refresh.lastRunResult}）` : '')),
      h('div', null, `下次自动更新：${refresh.enabled === true ? fmtWhen(refresh.nextRunAt) : '已关闭'}`),
    ),
    h('div', { className: 'rw-sched-hint' },
      '提示：保存后立即生效、无需重启；改动只影响本机。时段为本地时间 24 小时制。'
      + '默认仅工作日运行，法定节假日暂不识别（照常跑一次，拿到的仍是上一交易日数据）。'),
    phase === 'error' ? h('div', { className: 'rw-msg err' }, h(WarnIcon, { size: 13 }), h('span', null, message)) : null,
    phase === 'saved' ? h('div', { className: 'rw-msg ok' }, h(CheckIcon, { size: 13, strokeWidth: 2 }), h('span', null, message)) : null,
  )
}

/* ── AI 解读开关（右上角统一入口，晨会摘要与研判报告各一项） ─────────────── */

function AiCard({ value, onSaved }) {
  const [morning, setMorning] = useState(value?.morning !== false)
  const [report, setReport] = useState(value?.report !== false)
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const saving = phase === 'saving'

  const save = async () => {
    setPhase('saving')
    setMessage('')
    try {
      const response = await fetch(AI_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ morning, report }),
      })
      const body = await response.json()
      if (body.ok !== true) throw new Error(body.error ?? '保存失败')
      setPhase('saved')
      setMessage(morning || report
        ? '已保存。关闭的项目在下次生成时不再调用模型（已有内容会立即从页面隐藏）。'
        : '已全部关闭：下次生成不再调用模型，页面只留规则稿。')
      if (onSaved) onSaved(body.value ?? { morning, report })
    } catch (failure) {
      setPhase('error')
      setMessage(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return h('div', { className: 'rw-bind' },
    h('div', { className: 'rw-bind-hd' },
      h('span', { className: 'rw-bind-icon' }, h(SearchIcon, { size: 17, strokeWidth: 1.7 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, 'AI 解读'),
        h('p', null, '用宿主内置大模型把已算好的规则稿改述一遍：只重排已有事实，不新增数字，不给买卖建议。'
          + '关掉后连模型调用一起省掉（不是只把卡片藏起来）。'),
      ),
    ),
    h('div', null,
      h('label', { className: 'rw-ai-sw' },
        h('input', { type: 'checkbox', checked: morning, onChange: e => setMorning(e.target.checked) }),
        h('div', { className: 'tx' },
          h('div', { className: 't' }, '晨会摘要 · AI 导读'),
          h('div', { className: 'd' }, '按「大势→主线→组合→风险」归纳当日纪要，每次生成 1 次调用。'),
        ),
      ),
      h('label', { className: 'rw-ai-sw' },
        h('input', { type: 'checkbox', checked: report, onChange: e => setReport(e.target.checked) }),
        h('div', { className: 'tx' },
          h('div', { className: 't' }, '研判报告 · AI 解读'),
          h('div', { className: 'd' }, '每只有财务数据的标的各一段，按标的数量逐只调用（约 15 只 = 15 次）；'
            + '报告内容没变时沿用上次结果，不重复调用。'),
        ),
      ),
    ),
    h('div', { className: 'rw-sched-actions' },
      h('button', {
        className: 'rw-submit',
        style: { marginLeft: 'auto', height: 36 },
        onClick: () => { void save() },
        disabled: saving,
      },
        saving ? h('span', { className: 'rw-spin' }) : h(CheckIcon, { size: 15, strokeWidth: 2 }),
        saving ? '保存中' : '保存'),
    ),
    h('div', { className: 'rw-sched-hint' },
      '取不到可用模型时，规则稿照常出，AI 区显示未产出原因（点「重新生成」可再试一次）。'
      + 'AI 解读只进页面，不进导出的图片。'),
    phase === 'error' ? h('div', { className: 'rw-msg err' }, h(WarnIcon, { size: 13 }), h('span', null, message)) : null,
    phase === 'saved' ? h('div', { className: 'rw-msg ok' }, h(CheckIcon, { size: 13, strokeWidth: 2 }), h('span', null, message)) : null,
  )
}

/* ── 引导与进度 ─────────────────────────────────────────────────────────── */

function GuideCard({ pool, running, ready, reconnecting, onStart, onReconnect, error }) {
  const estimate = pool > 0 ? `约 ${Math.max(10, Math.round(pool * 9 / 6 * 0.6))} 秒` : '二十秒左右'
  const blocked = !running && !ready
  return h('div', { className: 'rw-guide' },
    h('div', { className: 'rw-guide-hd' },
      h('span', { className: 'rw-guide-icon' }, h(WorkbenchIcon, { size: 17 })),
      h('div', { style: { minWidth: 0 } },
        h('h2', null, running ? '正在生成工作台' : blocked ? '正在连接数据网关' : '工作台还没生成'),
        h('p', null, running
          ? '正在读取自选股的行情、财务与资讯，算完会自动铺到下面。这个页面可以先放着，切走也不会中断。'
          : blocked
            ? '四个网关连上后按钮会亮。这通常只需要几秒；如果一直停在这里，点「立即重连」或稍等自动重试。'
            : '点一下，把账号下的自选股一次性取全：实时行情、财务指标与现金流、资金流、研报公告、券商晨会，'
              + '再算成九章研判、组合研判、晨会摘要与跟踪卡片。数据只留在本机，下次打开直接看，不用重新取。'),
      ),
    ),
    running ? null : h('div', { className: 'rw-guide-foot' },
      h('button', {
        className: 'rw-btn primary lg',
        onClick: onStart,
        disabled: blocked,
        title: blocked ? '等网关连上再生成（也可点右侧「立即重连」）' : '取一遍数据，生成工作台',
      }, h(PlayIcon, { size: 14 }), blocked ? '等待连接' : '开始生成工作台'),
      blocked
        ? h('span', { className: 'rw-guide-hint' },
          h('button', {
            className: 'rw-link',
            onClick: onReconnect,
            disabled: reconnecting,
          }, reconnecting ? '正在重连…' : '立即重连'),
          ' 或稍等，连上会自动开始')
        : h('span', { className: 'rw-guide-hint' }, `${estimate} · 生成后可随时点右上角刷新`),
    ),
    error ? h('div', { className: 'rw-err' }, h(WarnIcon, { size: 13 }), h('span', null, `上次生成失败：${error}`)) : null,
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

/* ── 研判报告（九章） ───────────────────────────────────────────────────── */

/** 单季增速图：营收柱 + 同比折线（与原工作台 chart() 同构）。 */
function TrendChart({ fin }) {
  const f = norm(fin)
  if (f.length === 0) return h('div', { className: 'rw-empty' }, '无财务数据')
  const W = 680, H = 230, L = 46, R = 52, T = 26, B = 30
  const iw = W - L - R, ih = H - T - B
  const revs = f.map(x => (x.sinRev ?? 0) / 1e8)
  const yoys = f.map(x => x.sinRevYoy).filter(v => v !== null && v !== undefined)
  const rmax = Math.max(...revs, 0.01) * 1.18, rmin = 0
  const ymax = Math.max(...(yoys.length ? yoys : [1]), 1) * 1.25
  const ymin = Math.min(...(yoys.length ? yoys : [-1]), -1) * 1.25
  const bw = Math.min(iw / f.length * 0.5, 42), step = iw / f.length
  const yY = v => T + ih - (v - rmin === 0 && ymax === ymin ? 0 : (v - ymin) / (ymax - ymin || 1)) * ih
  const yR = v => T + ih - (v - rmin) / (rmax - rmin || 1) * ih
  const nodes = []
  for (let i = 0; i <= 4; i += 1) {
    const p = i / 4, y = T + ih * p
    nodes.push(h('line', { key: `g${i}`, x1: L, y1: y, x2: W - R, y2: y, stroke: 'var(--rw-chart-grid)', strokeWidth: 1 }))
    nodes.push(h('text', { key: `la${i}`, x: L - 8, y: y + 3.5, textAnchor: 'end', fontSize: 10, fill: 'var(--rw-chart-label)' }, (rmax * (1 - p)).toFixed(1)))
    nodes.push(h('text', { key: `ra${i}`, x: W - R + 8, y: y + 3.5, textAnchor: 'start', fontSize: 10, fill: 'var(--rw-chart-label)' }, `${(ymax - (ymax - ymin) * p).toFixed(0)}%`))
  }
  const pts = []
  f.forEach((x, i) => {
    const cx = L + step * i + step / 2
    const hh = Math.max(yR(0) - yR((x.sinRev ?? 0) / 1e8), 1.5)
    nodes.push(h('rect', { key: `b${i}`, x: cx - bw / 2, y: T + ih - hh, width: bw, height: hh, rx: 3, fill: 'var(--rw-chart-bar)' }))
    nodes.push(h('text', { key: `lb${i}`, x: cx, y: H - 9, textAnchor: 'middle', fontSize: 10, fill: 'var(--rw-chart-label)' }, String(x.period ?? '').slice(2, 7)))
    if (x.sinRevYoy !== null && x.sinRevYoy !== undefined) pts.push([cx, yY(x.sinRevYoy), x.sinRevYoy])
  })
  if (pts.length > 1) {
    nodes.push(h('polyline', {
      key: 'line', fill: 'none', stroke: 'var(--rw-accent)', strokeWidth: 1.8,
      points: pts.map(p => `${p[0]},${p[1]}`).join(' '),
    }))
    pts.forEach((p, i) => {
      nodes.push(h('circle', { key: `p${i}`, cx: p[0], cy: p[1], r: 2.8, fill: 'var(--dsw-alias-bg-layer-1,#fff)', stroke: 'var(--rw-accent)', strokeWidth: 1.6 }))
      nodes.push(h('text', {
        key: `pt${i}`, x: p[0], y: p[1] + (p[2] < 0 ? 16 : -10), textAnchor: 'middle',
        fontSize: 9.5, fill: 'var(--rw-accent)', stroke: 'var(--dsw-alias-bg-layer-1,#fff)', strokeWidth: 3, paintOrder: 'stroke',
      }, `${fmt(p[2], 1)}%`))
    })
  }
  const zero = yY(0)
  return h('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', style: { display: 'block' } },
    ...nodes,
    h('line', { key: 'zero', x1: L, y1: zero, x2: W - R, y2: zero, stroke: 'var(--rw-chart-zero)', strokeWidth: 1, strokeDasharray: '3 3' }),
    h('text', { key: 'u1', x: L - 8, y: T - 10, textAnchor: 'end', fontSize: 10, fill: 'var(--rw-chart-label)' }, '亿元'),
    h('text', { key: 'u2', x: W - R + 8, y: T - 10, textAnchor: 'start', fontSize: 10, fill: 'var(--rw-accent)' }, '同比'),
  )
}

function FinTable({ fin }) {
  const f = norm(fin).slice().reverse()
  if (f.length === 0) return h('div', { className: 'rw-empty' }, '无财务数据')
  return h('div', { className: 'rw-tblwrap' },
    h('table', null,
      h('thead', null, h('tr', null,
        h('th', null, '报告期'), h('th', null, '单季营收(亿)'), h('th', null, '同比'),
        h('th', null, '单季归母(亿)'), h('th', null, '同比'), h('th', null, '毛利率'),
        h('th', null, '净资产收益率'), h('th', null, '负债率'),
        h('th', null, '经营现金流/净利'), h('th', null, '销售收现/营收'),
      )),
      h('tbody', null, ...f.map((x, i) => h('tr', { key: i },
        h('td', null, x.period, x.quarter === 4 ? h('span', { className: 'rw-chip' }, '年报') : null),
        h('td', null, yi(x.sinRev)),
        h('td', { className: cls(x.sinRevYoy) }, x.sinRevYoy === null ? '—' : pctSgn(x.sinRevYoy)),
        h('td', null, yi(x.sinNp)),
        h('td', { className: cls(x.sinNpYoy) }, x.sinNpYoy === null ? '—' : pctSgn(x.sinNpYoy)),
        h('td', null, `${fmt(x.gm)}%`),
        h('td', null, `${fmt(x.roe)}%`),
        h('td', null, `${fmt(x.debt)}%`),
        h('td', null, fmt(x.ocfNp)),
        h('td', null, fmt(x.cashToRev)),
      ))),
    ),
  )
}

function SectionBody({ sec, fin }) {
  const nodes = []
  if (sec.chart === 'trend') nodes.push(h('div', { key: 'chart', className: 'rw-pfchart' }, h(TrendChart, { fin })))
  if (sec.table === 'fin') nodes.push(h('div', { key: 'fin' }, h(FinTable, { fin })))

  const bullets = norm(sec.bullets)
  if (bullets.length > 0) {
    // 分组渲染：组名与「本组已累积的行」必须分开存两个变量。
    // 早前把两者塞进同一个 cur：先 `g !== cur` 与字符串比较，再把 cur 覆写成数组，
    // 于是第二轮起「字符串 !== 数组」恒为真——每一行都会重印一次组标签，
    // 带 grp 的章节看起来就是「价格走势 / 价格走势 / 价格走势」堆三遍。
    const rows = []
    let curGroup = null
    let curRows = []
    const flush = () => {
      if (curRows.length > 0) rows.push(curRows)
      curRows = []
    }
    bullets.forEach((b, i) => {
      const g = b.grp || ''
      if (g !== curGroup) {
        flush()
        curGroup = g
        if (g) rows.push(h('div', { key: `g${i}`, className: 'rw-bgrp' }, g))
      }
      const cl = b.status ? `st-${b.status}` : (b.tone || '')
      curRows.push(h('div', { key: `b${i}`, className: 'rw-kvr' },
        h('dt', null, b.k),
        h('dd', { className: cl }, b.url
          ? h('a', { href: b.url, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--rw-accent)' } }, b.v)
          : b.v),
      ))
    })
    flush()
    nodes.push(h('dl', { key: 'kv', className: 'rw-kv' }, ...rows.map((row, i) =>
      Array.isArray(row) ? h('div', { key: `r${i}`, style: { display: 'contents' } }, ...row) : row)))
  }

  const warns = norm(sec.warns)
  if (warns.length > 0) {
    nodes.push(h('div', { key: 'warn', className: 'rw-warnbox' },
      ...warns.map((w, i) => h('p', { key: i }, `需先核实：${w}`))))
  }

  const cases = norm(sec.cases)
  if (cases.length > 0) {
    nodes.push(h('div', { key: 'cases', className: 'rw-cases' },
      ...cases.map((c, i) => h('div', { key: i, className: 'rw-case' },
        h('div', { className: 'ct' }, c.tag),
        h('div', { className: 'cl' }, h('b', null, '成立条件'), c.cond),
        h('div', { className: 'cl' }, h('b', null, '对判断的含义'), c.mean),
        h('div', { className: 'cl dim' }, h('b', null, '要看的数据'), c.watch),
      ))))
  }

  const risks = norm(sec.risks)
  if (risks.length > 0) {
    nodes.push(h('ol', { key: 'risks', className: 'rw-risk' }, ...risks.map((x, i) => h('li', { key: i }, x))))
  }

  const checks = norm(sec.checks)
  if (checks.length > 0) {
    nodes.push(h('div', { key: 'chk', className: 'rw-chk' },
      h('div', { className: 'h' }, '需要盯住的验证点'),
      h('ol', { className: 'rw-chkol' }, ...checks.map((x, i) => h('li', { key: i }, x)))))
  }

  const lines = norm(sec.lines)
  lines.forEach((l, i) => nodes.push(h('p', { key: `l${i}`, className: 'rw-srcline' }, l)))

  return nodes
}

/* ── 研判报告的 AI 解读卡（报告级：一只标的各一段） ───────────────────────── */

function ReportAiCard({ stock, ai, build }) {
  if (ai?.report === false) return null
  const A = stock?.reportAi
  if (A) {
    return h('div', { className: 'rw-ai' },
      h('div', { className: 'rw-ai-hd' },
        h('span', { className: 'rw-ai-badge' }, 'AI 解读'),
        h('span', { className: 'rw-ai-meta' }, `按本页报告结论改述 · ${A.model} · ${A.at}`),
      ),
      h('div', { className: 'rw-ai-bd' },
        A.summary ? h('div', { className: 'rw-ai-sum' }, A.summary) : null,
        ...norm(A.points).map((p, i) => h('div', { key: `p${i}`, className: 'rw-ai-row' },
          h('span', { className: 'rw-ai-lb' }, p.dim || '结论'),
          h('span', null, p.text),
          h('span', { className: 'rw-ai-sc' }, ''))),
      ),
      h('p', { className: 'rw-ai-ft' },
        `${A.basis || '依据本页九章报告改述'} · 只重排本页已有的事实与数字，不做新判断，不构成投资建议。`),
    )
  }
  const running = build?.state === 'running'
  const reason = stock?.reportAiReason
    || (running
      ? '规则稿已出，AI 解读正在逐只生成，稍等片刻会自动填上。'
      : '本轮没有生成 AI 解读（生成时可能关着开关，或没有可用模型）。点右上「重新生成」可再试一次。')
  return h('div', { className: 'rw-ai rw-ai-ph' },
    h('div', { className: 'rw-ai-hd' },
      h('span', { className: 'rw-ai-badge' }, 'AI 解读'),
      h('span', { className: 'rw-ai-meta' }, running ? '生成中 · 规则稿不受影响' : '本轮未产出 · 规则稿不受影响'),
    ),
    h('div', { className: 'rw-ai-bd' },
      h('div', { className: 'rw-ai-row' },
        h('span', { className: 'rw-ai-lb' }, '说明'),
        h('span', null, reason),
        h('span', { className: 'rw-ai-sc' }, '')),
    ),
    h('p', { className: 'rw-ai-ft' }, '解读位：模型产出后在此展示；开关在右上角「AI 解读」，导出图片不含本卡。'),
  )
}

function ReportView({ stock, tradeDate, ai, build }) {
  const r = stock.report
  if (!r) {
    return h('div', { className: 'rw-empty' }, stock.note || '该品种无财务数据，不出具研判报告。')
  }
  const fin = norm(stock.fin)

  const trendBar = () => {
    const t = stock.trendState
    if (!t) return null
    const TJ = { 上行: 'up', 下行: 'down', 震荡: 'neu' }
    return h('div', { className: 'rw-tstate' },
      h('span', { className: `tag ${TJ[t.state] || 'neu'}` }, `短期 ${t.state}`),
      h('span', null, '近 5 日 ', h('b', { className: cls(t.r5) }, pctSgn(t.r5))),
      h('span', null, '近 20 日 ', h('b', { className: cls(t.r20) }, pctSgn(t.r20))),
      t.g20 !== null ? h('span', null, `现价在 MA20 ${t.g20 > 0 ? '上方' : '下方'} `,
        h('b', { className: cls(t.g20) }, pct(Math.abs(t.g20)))) : null,
      t.hi60 !== null ? h('span', null, '距 60 日高 ', h('b', null, pctSgn(t.hi60))) : null,
    )
  }

  return h('div', {
    className: 'rw-rpt',
    'data-exp': 'report',
    'data-exp-name': stock.name,
    'data-exp-code': `${stock.code} · ${stock.marketLabel}`,
    'data-exp-sub': `个股研判报告 · 报告期 ${(fin[fin.length - 1] || {}).period || '—'}`,
    'data-exp-date': tradeDate || '',
    'data-exp-meta': (tradeDate ? `行情截至 ${tradeDate}` : '') + '|' + (stock.industry || ''),
  },
    h('div', { className: 'rw-vbar' },
      h('div', { className: `rw-lv ${slCode(r.strength)}`, title: r.strengthReason || '' }, slLabel(r.strength)),
      h('div', { className: 'tx' }, h('b', null, r.verdict)),
    ),
    h('section', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '◎'), '核心结论'),
      h('div', { className: 'rw-concl' },
        ...norm(r.conclusions).map((x, i) => h('div', { key: i, className: 'rw-cc' },
          h('span', { className: 'rw-ccn' }, String(i + 1)),
          h('div', null, h('span', { className: 'rw-cctag' }, x.tag), h('span', { className: `rw-cct ${x.tone}` }, x.text)),
        )),
      ),
    ),
    h(ReportAiCard, { stock, ai, build }),
    ...norm(r.sections).map((sec, i) => h('section', { key: i, className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, sec.no), sec.title),
      sec.title.startsWith('市场反应') ? trendBar() : null,
      h('p', { className: 'rw-lead' }, sec.lead),
      h(SectionBody, { sec, fin }),
      sec.note ? h('p', { className: 'rw-note' }, sec.note) : null,
    )),
  )
}

/* ── 客户合规版 ─────────────────────────────────────────────────────────── */

function ClientView({ stock, tradeDate }) {
  if (!stock || stock.status !== 'full') {
    return h('div', { className: 'rw-cmp' }, h('div', { className: 'rw-empty' }, '该品种当前无财务数据，不具备出具合规版材料的条件。'))
  }
  const fins = norm(stock.fin)
  const lt = fins[fins.length - 1] || {}
  const rows8 = fins.slice(-8).reverse()
  const T = stock.trendState || {}
  const flow = stock.flow || {}
  const pos = (stock.price && stock.high1y && stock.low1y && stock.high1y > stock.low1y)
    ? Math.max(0, Math.min(1, (stock.price - stock.low1y) / (stock.high1y - stock.low1y)))
    : null
  const ocfVals = fins.map(x => x.ocfNp).filter(v => v !== null && v !== undefined)
  const ocfAvg = ocfVals.length ? ocfVals.reduce((a, b) => a + b, 0) / ocfVals.length : null
  const gms = fins.map(x => x.gm).filter(v => v !== null && v !== undefined)
  const fails = norm(stock.health).filter(x => x.status === 'fail')
  const OCK = '勾稽-现金流'
  const cashOut = fails.some(x => x.id === OCK)
  const marked = fails.filter(x => x.id !== OCK).map(x => (HM[x.id] || { title: x.id }).title)

  const caveat = (cashOut
    ? h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '口径提示'),
      h('div', null, '本期经营现金流数据无法核验，相关比例已改用「销售收现 ÷ 营业收入」列示。'))
    : null)
    || (marked.length > 0
      ? h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '口径提示'),
        h('div', null, `本标的的 ${marked.length} 项指标在内部校验中未通过（${marked.join('、')}），相关字段已按替代口径处理或整体退出计算，本材料只列示处理后的结果；逐项判定规则与处理方式见内部研判版本。`))
      : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '口径提示'),
        h('div', null, '本标的所列指标均通过内部数据校验，与内部研判报告使用同一份底稿。')))

  const stripName = (t, nm) => {
    const t0 = String(t ?? '')
    const p1 = `${nm}:`, p2 = `${nm}：`
    if (t0.indexOf(p1) === 0) return t0.slice(p1.length).trim()
    if (t0.indexOf(p2) === 0) return t0.slice(p2.length).trim()
    return t0
  }
  const anns = norm(stock.events).filter(e => e.type === '公告').slice(0, 6)
  const annHtml = anns.length > 0
    ? h('ul', { className: 'rw-events', style: { listStyle: 'none', margin: 0, padding: 0 } },
      ...anns.map((e, i) => h('li', {
        key: i,
        style: { display: 'flex', gap: 12, padding: '9px 0', borderBottom: '1px dashed var(--dsw-alias-border-l,#EFF1F4)', fontSize: '12.5px' },
      },
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#8C95A3)', fontSize: 11, width: 76, flex: 'none' } }, e.date || '—'),
        h('span', { style: { fontSize: 10, padding: '1px 6px', borderRadius: 4, background: '#F1F3F6', color: 'var(--dsw-alias-label-secondary,#5B6472)', height: 18, lineHeight: '18px', flex: 'none' } }, '公告'),
        h('a', { href: e.url || '#', target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--rw-accent)' } }, stripName(e.title, stock.name)),
      )))
    : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '公告'),
      h('div', null, '接口本期未返回该标的的公告记录，不以空白充作「无重大事项」。'))

  const perY = Number(String(lt.period ?? '').slice(0, 4))
  const perQ = lt.quarter
  const nextPer = (perY && perQ) ? (perQ >= 4 ? `${perY + 1}Q1` : `${perY}Q${perQ + 1}`) : '—'
  const pctOf = v => (v === null || v === undefined) ? '—' : pctSgn(v)

  return h('div', {
    className: 'rw-cmp',
    'data-exp': 'client',
    'data-exp-name': stock.name,
    'data-exp-code': `${stock.code} · ${stock.marketLabel}`,
    'data-exp-sub': `客户合规版 · 不含投资评级、目标价与买卖建议 · 报告期 ${lt.period || '—'}`,
    'data-exp-date': tradeDate || '',
    'data-exp-meta': (tradeDate ? `行情截至 ${tradeDate}` : '') + '|' + (stock.industry || ''),
  },
    h('div', { className: 'rw-lead2' },
      '本材料与内部研判报告', h('b', null, '共用同一份数据底稿'),
      '，只保留客观数据与公开信息，', h('b', null, '不含投资评级、目标价、盈利预测与买卖建议'),
      '；所列金额与比例均可回溯至公开披露来源。报告期为 ', lt.period || '—', '，行情截至 ', stock.win ? stock.win.to : '—', '。'),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '一'), '公司与主营业务'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '证券名称'), h('div', null, stock.name)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '证券代码'), h('div', null, `${stock.code} · ${stock.marketLabel}`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '所属行业'), h('div', null, stock.industry || '—')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '主营业务'), h('div', null, stock.business || '接口未返回主营业务描述')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '实际控制人'), h('div', null, stock.controller || '—')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '注册地'), h('div', null, stock.city || '—')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '指数与板块'),
        h('div', null, norm(stock.blocks).length
          ? norm(stock.blocks).slice(0, 8).join('、') + (stock.blocks.length > 8 ? ` 等 ${stock.blocks.length} 项` : '')
          : '—')),
      h('p', { className: 'rw-note' }, '以上为公司公开披露的静态资料，用于识别标的，不构成对业务前景的评价。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '二'), '价格与区间表现'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '最新价格'),
        h('div', null, stock.price === null
          ? '无有效报价，行情接口未返回可用价格'
          : `${fmt(stock.price)} 元，当日 ${sgn(stock.pct)}%，成交额 ${fmt(stock.amount)} 亿元`)),
      pos === null ? null : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '区间位置'),
        h('div', { className: 'rw-pos' },
          h('div', null, '当前价位于近一年区间的 ', h('b', null, `${(pos * 100).toFixed(0)}% 分位`)),
          h('div', { className: 'rw-track' }, h('i', { style: { left: `${(pos * 100).toFixed(1)}%` } })),
          h('div', { className: 'rw-lb2' },
            h('span', null, `区间低 ${fmt(stock.low1y)}`),
            h('span', null, stock.win ? `${stock.win.from} ~ ${stock.win.to}` : ''),
            h('span', null, `区间高 ${fmt(stock.high1y)}`)),
        )),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '区间涨跌'),
        h('div', null, `近一年 ${sgn(stock.ret1y)}%，最大回撤 ${fmt(stock.mdd1y)}%，年化波动 ${fmt(stock.vol1y)}%`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '近期涨跌'),
        h('div', null, `近 5 日 ${pctOf(T.r5)}，近 20 日 ${pctOf(T.r20)}，近 60 日 ${pctOf(T.r60)}（按未复权收盘价计算）`)),
      (flow.main === undefined || flow.main === null) ? null
        : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '资金流向'),
          h('div', null, `当日主力净额 ${fmt(flow.main, 0)} 万元，近 5 日累计 ${fmt(flow.main5, 0)} 万元（${flow.date || ''}）`)),
      h('p', { className: 'rw-note' },
        '区间位置为历史价格数据的算术结果，只描述当前价落在近一年高低之间的相对位置，不代表估值高低；资金流向按单笔成交金额分档统计，各数据接口口径存在差异，仅作交易活跃度的客观记录。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '三'), '估值指标'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '估值水平'),
        h('div', null, `总市值 ${fmt(stock.mv, 0)} 亿元，市盈率 PE(TTM) ${fmt(stock.pe)}，市净率 PB ${fmt(stock.pb)}`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '每股指标'),
        h('div', null, `每股收益 ${fmt(stock.eps)} 元，每股净资产 ${fmt(stock.bps)} 元（${lt.period || '—'} 累计口径）`)),
      h('p', { className: 'rw-note' }, '接口未返回历史 PE 序列与行业估值中枢，因此本材料只给绝对水平，不做跨期估值分位与同业比较。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '四'), `已披露经营数据（近 ${rows8.length} 个报告期）`),
      h('div', { className: 'rw-tblwrap' },
        h('table', null,
          h('thead', null, h('tr', null,
            h('th', null, '报告期'), h('th', null, '单季营收(亿)'), h('th', null, '营收同比'),
            h('th', null, '单季归母(亿)'), h('th', null, '归母同比'), h('th', null, '毛利率'), h('th', null, '资产负债率'))),
          h('tbody', null, ...rows8.map((x, i) => h('tr', { key: i },
            h('td', null, x.period),
            h('td', null, yi(x.sinRev)),
            h('td', { className: cls(x.sinRevYoy) }, x.sinRevYoy === null ? '—' : pctSgn(x.sinRevYoy)),
            h('td', null, yi(x.sinNp)),
            h('td', { className: cls(x.sinNpYoy) }, x.sinNpYoy === null ? '—' : pctSgn(x.sinNpYoy)),
            h('td', null, `${fmt(x.gm)}%`),
            h('td', null, `${fmt(x.debt)}%`),
          )))),
      ),
      h('p', { className: 'rw-note' },
        '单季金额由累计披露值差分倒算，可与年度、半年度累计数直接对上；毛利率、资产负债率为报告期累计口径，与单季金额不同口径，不可直接相除。空白表示该期接口未返回，不以 0 代替。以上为按披露口径整理的客观数据，不构成对经营质量或投资价值的评价。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '五'), '盈利能力与现金转化'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '毛利率'),
        h('div', null, `${fmt(lt.gm)}%（近 ${gms.length} 期区间 ${fmt(gms.length ? Math.min(...gms) : null)}% ~ ${fmt(gms.length ? Math.max(...gms) : null)}%）`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '净利率与 ROE'),
        h('div', null, `累计净利率 ${fmt(lt.netMargin)}%，加权净资产收益率 ${fmt(lt.roe)}%（${lt.period || '—'} 累计口径）`)),
      cashOut
        ? h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '回款质量'),
          h('div', null, `销售商品收到现金 ÷ 营业收入 ${fmt(lt.cashToRev)}；本期经营现金流数据无法核验，不以该字段计算比例。`))
        : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '经营现金流'),
          h('div', null, `最新一期净额 ${yi(lt.ocf)} 亿元，经营现金流 ÷ 归母净利 ${fmt(lt.ocfNp)} 倍（近 ${ocfVals.length} 期均值 ${fmt(ocfAvg)} 倍）`)),
      cashOut ? null
        : h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '回款质量'),
          h('div', null, `销售商品收到现金 ÷ 营业收入 ${fmt(lt.cashToRev)}`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '营运效率'),
        h('div', null, `存货周转 ${fmt(lt.invDays, 1)} 天，应收账款周转 ${fmt(lt.artDays, 1)} 天（接口原值，季节性波动较大，只作方向参考）`)),
      h('p', { className: 'rw-note' },
        '上述比例由公开披露的财务报表数据计算，只描述历史期间的现金转化情况，不代表未来现金流水平。经营现金流 ÷ 归母净利为累计口径比值；销售收现比为自算值。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '六'), '近期公开信息（公告）'),
      annHtml,
      h('p', { className: 'rw-note' }, '仅列示公司公告原文标题与发布时间，不含机构研报观点与评级；点击可查看公告原文。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '七'), '数据来源与口径说明'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '数据来源'),
        h('div', null, '行情与资金：交易所公开行情；财务报表：上市公司定期报告；公告与研报：公开信息披露平台。')),
      caveat,
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '通用口径'),
        h('div', null, '近一年价格变动、区间位置与最大回撤按未复权收盘价计算，除权除息日附近存在偏差；销售收现比由公开披露自行计算（接口同名字段量纲不稳定，已弃用）；上述指标只描述历史价格与财务表现，不代表未来。')),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '八'), '后续披露节点'),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '下一报告期'),
        h('div', null, `${nextPer}（上一期为 ${lt.period || '—'}）`)),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '披露节奏'),
        h('div', null, '年度报告与第一季度报告于 4 月底前、半年度报告于 8 月底前、第三季度报告于 10 月底前披露；具体日期以交易所预约披露时间与公司公告为准。')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '可核查字段'),
        h('div', null, '单季营业收入与同比、归母净利润与同比、毛利率、经营活动现金流净额、应收账款与存货周转天数。上述均为公开披露信息，不涉及对未来的预测。')),
      h('div', { className: 'rw-cols' }, h('div', { className: 'lb' }, '跟踪方式'),
        h('div', null, '在工作台的「跟踪卡片」中按标的查看数据变化；本材料不提供评级、目标价与买卖时机，如需进一步信息请以公司公告与定期报告原文为准。')),
    ),

    h('div', { className: 'rw-decl' },
      h('b', null, '重要声明'), h('br'),
      '1. 本材料由程序依据公开数据自动生成，仅作信息整理与客观数据说明，', h('b', null, '不构成任何投资建议、要约或承诺'),
      '，亦不包含证券投资顾问服务。本材料不涉及机构评级、目标价、盈利预测、买卖时机与仓位建议。', h('br'),
      '2. 数据来源为公开接口，可能存在延迟、缺漏或口径差异；已识别的口径问题在上文逐项披露并说明处理方式，未披露字段不代表不存在偏差。', h('br'),
      '3. 历史行情与财务数据不代表未来表现。证券价格受宏观经济、行业政策、公司经营等多重因素影响，投资者应结合自身风险承受能力独立决策，据此操作风险自担。'),
  )
}

/* ── 数据底稿 ───────────────────────────────────────────────────────────── */

function DraftView({ stock }) {
  const fin = norm(stock.fin)
  const flow = stock.flow || {}
  const T = stock.trendState
  const health = norm(stock.health)
  const card = stock.card || {}
  const metrics = stock.metrics || {}

  return h('div', null,
    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '一'), '标的档案与指标行'),
      h('div', { className: 'rw-metrics' },
        h('div', null, h('div', { className: 'k' }, '最新价'), h('div', { className: 'rw-v' }, stock.price === null ? '—' : `${fmt(stock.price)} 元`)),
        h('div', null, h('div', { className: 'k' }, '当日涨跌'), h('div', { className: `rw-v ${cls(stock.pct)}` }, stock.pct === null ? '—' : pctSgn(stock.pct))),
        h('div', null, h('div', { className: 'k' }, 'PE(TTM)'), h('div', { className: 'rw-v' }, fmt(stock.pe))),
        h('div', null, h('div', { className: 'k' }, 'PB'), h('div', { className: 'rw-v' }, fmt(stock.pb))),
        h('div', null, h('div', { className: 'k' }, '总市值'), h('div', { className: 'rw-v' }, stock.mv === null ? '—' : `${fmt(stock.mv, 0)} 亿`)),
        h('div', null, h('div', { className: 'k' }, '成交额'), h('div', { className: 'rw-v' }, stock.amount === null ? '—' : `${fmt(stock.amount)} 亿`)),
      ),
      h('div', { className: 'rw-metrics' },
        h('div', null, h('div', { className: 'k' }, 'EPS'), h('div', { className: 'rw-v' }, fmt(stock.eps))),
        h('div', null, h('div', { className: 'k' }, '每股净资产'), h('div', { className: 'rw-v' }, fmt(stock.bps))),
        h('div', null, h('div', { className: 'k' }, '行业'), h('div', { className: 'rw-v', style: { fontSize: 12.5 } }, stock.industry || '—')),
        h('div', null, h('div', { className: 'k' }, '注册地'), h('div', { className: 'rw-v', style: { fontSize: 12.5 } }, stock.city || '—')),
        h('div', null, h('div', { className: 'k' }, '实际控制人'), h('div', { className: 'rw-v', style: { fontSize: 12.5 } }, stock.controller || '—')),
        h('div', null, h('div', { className: 'k' }, '区间收益/回撤'), h('div', { className: 'rw-v', style: { fontSize: 12.5 } }, `${sgn(stock.ret1y)}% / ${fmt(stock.mdd1y)}%`)),
      ),
    ),

    T ? h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '二'), '短期走势条'),
      h('div', { className: 'rw-tstate' },
        h('span', { className: `tag ${T.state === '上行' ? 'up' : T.state === '下行' ? 'down' : 'neu'}` }, `短期 ${T.state}`),
        h('span', null, '近 5 日 ', h('b', { className: cls(T.r5) }, pctSgn(T.r5))),
        h('span', null, '20 日 ', h('b', { className: cls(T.r20) }, pctSgn(T.r20))),
        h('span', null, '60 日 ', h('b', { className: cls(T.r60) }, pctSgn(T.r60))),
        T.g20 !== null ? h('span', null, `距 MA20 ${sgn(T.g20)}%`) : null,
        T.g60 !== null ? h('span', null, `距 MA60 ${sgn(T.g60)}%`) : null,
        T.g520 !== null ? h('span', null, `MA5 距 MA20 ${sgn(T.g520)}%`) : null,
        T.hi60 !== null ? h('span', null, `距 60 日高 ${sgn(T.hi60)}%`) : null,
        T.lo60 !== null ? h('span', null, `距 60 日低 ${sgn(T.lo60)}%`) : null,
        T.dnStreak >= 2 ? h('span', { className: 'rw-down' }, `连续收跌 ${T.dnStreak} 日`) : null,
      ),
      h('p', { className: 'rw-note' }, '定档规则：近 20 日 ±5%、现价对 MA20 ±1%、MA5 对 MA20 ±0.5%，三条判据同向 ≥2 条才定上行/下行，否则归为震荡。只描述价格状态，不构成买卖时点建议。'),
    ) : null,

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '三'), '数据校验（口径体检）'),
      health.length === 0
        ? h('div', { className: 'rw-empty' }, '本次未取得口径体检结果')
        : h('div', { className: 'rw-lights' },
          ...health.map((x, i) => h('div', { key: i, className: 'rw-light' },
            h('div', { className: 't' },
              h('span', { className: `rw-led ${x.status}` }),
              (HM[x.id] || { title: x.id }).title,
              h('span', { className: 'rw-card-note' }, x.status === 'pass' ? '通过' : x.status === 'warn' ? '提示' : '不通过')),
            h('div', { className: 'n' }, x.note),
          ))),
      h('p', { className: 'rw-note' }, '体检不通过不等于数据错，而是指该字段不可直接采信；处理方式见每条说明。fail 项已整体退出研判报告的对应判断，改用替代口径。'),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '四'), `关键财务（近 ${fin.length} 期）`),
      h(FinTable, { fin }),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '五'), '资金与板块'),
      h('dl', { className: 'rw-kv' },
        h('div', { className: 'rw-kvr' }, h('dt', null, '当日资金'),
          h('dd', { className: flow.main > 0 ? 'pos' : flow.main < 0 ? 'neg' : '' },
            flow.main === null || flow.main === undefined ? '未取得'
              : `主力 ${fmt(flow.main, 0)} 万 · 超大单 ${fmt(flow.super, 0)} 万 · 大单 ${fmt(flow.large, 0)}`)),
        h('div', { className: 'rw-kvr' }, h('dt', null, '5 日资金'),
          h('dd', { className: flow.main5 > 0 ? 'pos' : flow.main5 < 0 ? 'neg' : '' },
            flow.main5 === null || flow.main5 === undefined ? '未取得' : `主力 ${fmt(flow.main5, 0)} 万`)),
        h('div', { className: 'rw-kvr' }, h('dt', null, '所属板块'),
          h('dd', null, norm(stock.blocks).length > 0 ? stock.blocks.join('、') : '未取得')),
        h('div', { className: 'rw-kvr' }, h('dt', null, '主营业务'),
          h('dd', null, stock.business || '接口未返回')),
      ),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '六'), '公告与研报'),
      norm(stock.events).length === 0
        ? h('div', { className: 'rw-empty' }, '接口本期未返回公告与研报记录')
        : h('ul', { style: { listStyle: 'none', margin: 0, padding: 0 } },
          ...norm(stock.events).map((e, i) => h('li', {
            key: i,
            style: { display: 'flex', gap: 12, padding: '9px 0', borderBottom: '1px dashed var(--dsw-alias-border-l,#EFF1F4)', fontSize: '12.5px' },
          },
            h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#8C95A3)', fontSize: 11, width: 76, flex: 'none' } }, e.date || '—'),
            h('span', { style: { fontSize: 10, padding: '1px 6px', borderRadius: 4, background: '#F1F3F6', color: 'var(--dsw-alias-label-secondary,#5B6472)', height: 18, lineHeight: '18px', flex: 'none' } }, e.type),
            e.url
              ? h('a', { href: e.url, target: '_blank', rel: 'noopener noreferrer', style: { color: 'var(--rw-accent)' } }, e.title)
              : h('span', null, e.title),
            e.org ? h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#8C95A3)', marginLeft: 6 } }, e.org) : null,
            e.rating ? h('span', { className: 'rw-mb-rt' }, e.rating) : null,
          ))),
    ),

    h('div', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '七'), '跟踪卡片五要素'),
      h('div', { className: 'rw-five' },
        h('div', { className: 'row' }, h('div', { className: 'lb' }, '核心判断'), h('div', null, card.thesis || '—')),
        h('div', { className: 'row' }, h('div', { className: 'lb' }, '关键证据'), h('div', null, card.keyEvidence || '—')),
        h('div', { className: 'row' }, h('div', { className: 'lb' }, '反向证据'), h('div', null, card.counter || '—')),
        h('div', { className: 'row' }, h('div', { className: 'lb' }, '触发条件'), h('div', null, card.trigger || '—')),
        h('div', { className: 'row' }, h('div', { className: 'lb' }, '待观察指标'), h('div', null, card.watch || '—')),
      ),
      norm(stock.cards).length > 0
        ? h('div', { className: 'rw-hits' },
          h('div', { className: 'rw-bgrp' }, `规则命中 ${stock.cards.length} 条`),
          ...norm(stock.cards).map((hit, i) => h(HitCard, { key: i, hit, stock: null })))
        : null,
    ),

    h('p', { className: 'rw-note' },
      `派生指标快照：单季营收同比 ${fmt(metrics.sinRevYoy)} · 净利同比 ${fmt(metrics.sinNpYoy)} · 毛利率 ${fmt(metrics.gm)} · 现金含量 ${fmt(metrics.ocfNp)} · 收现比均值 ${fmt(metrics.cashAvg4)} · 5 日主力占成交 ${fmt(metrics.mainRatio)}% · 20 日收益 ${fmt(metrics.ret20)}% · MA20 偏离 ${fmt(metrics.ma20Gap)}%。卡片规则只读这一张表。`),
  )
}

/* ── 个股详情（三个子页） ───────────────────────────────────────────────── */

function HitCard({ hit, stock }) {
  const kindCls = hit.kind === '恶化' ? 'bad' : hit.kind === '强化' ? 'good' : ''
  return h('div', { className: `rw-hit ${kindCls}` },
    h('div', { className: 'rw-hit-hd' },
      h('span', { className: 'rw-hit-tag' }, hit.tag),
      h('span', null, hit.name),
      stock ? h('span', { className: 'rw-mut' }, `${stock.name} ${stock.code}`) : null,
    ),
    h('div', { className: 'rw-hit-val' }, '实测 ', h('b', null, hit.actual), h('span', { className: 'rw-mut' }, `　${hit.cond}`)),
    h('div', { className: 'rw-hit-why' }, hit.why),
    hit.kind === '恶化' && hit.act ? h('div', { className: 'rw-hit-act' }, '对策 ', hit.act) : null,
  )
}

function StockDetail({ stock, tradeDate, ai, build }) {
  const [sub, setSub] = useState('r')
  useEffect(() => { setSub('r') }, [stock?.code])
  if (!stock) {
    return h('div', { className: 'rw-card rw-detail' }, h('div', { className: 'rw-empty' }, '左侧选一只标的看详情'))
  }
  const fin = norm(stock.fin)
  return h('div', { className: 'rw-card rw-detail' },
    h('div', { className: 'rw-dt-head' },
      h('div', { className: 'rw-dt-top' },
        h('div', { style: { minWidth: 0 } },
          h('div', { className: 'nm' }, stock.name,
            stock.status !== 'full' ? h('span', { className: `rw-chip ${stock.status === 'quote' ? 'only' : 'miss'}` },
              stock.status === 'quote' ? '仅行情' : '无数据') : null),
          h('div', { className: 'cd' }, `${stock.code} · ${stock.marketLabel} · ${stock.industry || '行业未标注'}`),
        ),
        h('div', { className: 'px' },
          h('div', { className: `p ${cls(stock.pct)}` }, stock.price === null ? '无报价' : fmt(stock.price)),
          h('div', { className: `c ${cls(stock.pct)}` }, stock.price === null ? '' : `${sgn(stock.pct)}%`)),
      ),
      stock.note ? h('div', { className: 'rw-note', style: { marginTop: 8 } }, stock.note) : null,
    ),
    h('div', { className: 'rw-subtabs-row' },
      h('div', { className: 'rw-subtabs' },
        h('button', { className: `rw-subtab${sub === 'r' ? ' on' : ''}`, onClick: () => setSub('r') }, '研判报告'),
        h('button', { className: `rw-subtab${sub === 'c' ? ' on' : ''}`, onClick: () => setSub('c') }, '客户合规版'),
        h('button', { className: `rw-subtab${sub === 'd' ? ' on' : ''}`, onClick: () => setSub('d') }, '数据底稿'),
      ),
      sub !== 'd' ? h(DownloadBtn, { kind: sub === 'r' ? 'report' : 'client', label: '下载图片' }) : null,
    ),
    sub === 'r' ? h(ReportView, { stock, tradeDate, ai, build }) : null,
    sub === 'c' ? h(ClientView, { stock, tradeDate }) : null,
    sub === 'd' ? h(DraftView, { stock }) : null,
    fin.length === 0 ? null : h('p', { className: 'rw-note' },
      `经营状态口径：${Object.keys(SL).map(k => `${SL[k].label}——${SL[k].hint}`).join('；')}。`),
  )
}

/* ── 概览 ───────────────────────────────────────────────────────────────── */

function Overview({ snapshot, ai, build }) {
  const [query, setQuery] = useState('')
  const [cur, setCur] = useState(snapshot?.stocks?.[0]?.code ?? null)
  const stocks = norm(snapshot?.stocks)
  const q = query.trim().toLowerCase()
  const arr = q ? stocks.filter(s => (s.name ?? '').toLowerCase().includes(q) || String(s.code).includes(q)) : stocks
  const stock = stocks.find(s => s.code === cur) ?? arr[0] ?? null

  const stats = snapshot?.stats ?? {}
  const failChecks = stocks.reduce((sum, s) => sum + norm(s.health).filter(x => x.status === 'fail').length, 0)
  const warnChecks = stocks.reduce((sum, s) => sum + norm(s.health).filter(x => x.status === 'warn').length, 0)
  const failStocks = stocks.filter(s => norm(s.health).some(x => x.status === 'fail')).length

  return h('div', null,
    h('div', { className: 'rw-kpis' },
      h('div', { className: 'rw-kpi' },
        h('div', { className: 'k' }, '自选股基数'),
        h('div', { className: 'v' }, String(stats.pool ?? 0), h('small', null, `只 · 覆盖 ${stats.covered ?? 0}`)),
        h('div', { className: 's' }, `仅行情 ${stats.quoteOnly ?? 0} · 无数据 ${stats.missing ?? 0}${stats.truncated ? ' · 清单已截断' : ''}`),
      ),
      h('div', { className: 'rw-kpi' },
        h('div', { className: 'k' }, '规则触发'),
        h('div', { className: 'v' }, String(stats.hits ?? 0), h('small', null, ` 张 · 重点 ${stats.coreHits ?? 0}`)),
        h('div', { className: 's' }, `可评估 ${stats.cardsEvaluated ?? 0} 只（有财务数据）；卡片规则与研判报告读同一张指标表`),
      ),
      h('div', { className: failChecks > 0 ? 'rw-kpi bad' : warnChecks > 0 ? 'rw-kpi warn' : 'rw-kpi' },
        h('div', { className: 'k' }, '数据校验'),
        h('div', { className: 'v' }, failChecks > 0 ? String(failChecks) : '通过', h('small', null, failChecks > 0 ? ' 项不通过' : ` · 提示 ${warnChecks}`)),
        h('div', { className: 's' }, failChecks > 0
          ? `涉及 ${failStocks} 只标的；不通过字段已改用替代口径或退出判断`
          : '口径体检：勾稽 / 收现比 / 报告期完整性 / 单季字段'),
      ),
    ),
    h('div', { className: 'rw-split' },
      h('div', { className: 'rw-side' },
        h('h3', null, '自选股', h('span', { className: 'rw-card-note' }, `${arr.length} / ${stocks.length}`)),
        h('div', { className: 'rw-search' },
          h('input', {
            value: query,
            placeholder: '搜索名称或代码',
            onChange: e => setQuery(e.target.value),
          })),
        h('div', { className: 'rw-list' },
          ...arr.map(s => h('div', {
            key: s.code,
            className: `rw-item${s.code === (stock?.code ?? null) ? ' on' : ''}`,
            onClick: () => setCur(s.code),
          },
            h('div', null,
              h('div', { className: 'nm' }, s.name,
                s.status !== 'full' ? h('span', { className: `rw-chip ${s.status === 'quote' ? 'only' : 'miss'}` },
                  s.status === 'quote' ? '仅行情' : '无数据') : null),
              h('div', { className: 'cd' }, s.code)),
            h('div', { className: 'rt' },
              h('div', null, s.price === null ? '—' : fmt(s.price)),
              h('div', { className: `p ${cls(s.pct)}` }, s.price === null
                ? h('span', { className: 'rw-mut' }, '无报价')
                : `${sgn(s.pct)}%`)),
          )),
          arr.length === 0 ? h('div', { className: 'rw-empty' }, '没有匹配的标的') : null,
        ),
      ),
      h(StockDetail, { stock, tradeDate: snapshot?.tradeDate, ai, build }),
    ),
  )
}

/* ── 组合研判 ───────────────────────────────────────────────────────────── */

function pfNav(p) {
  const c = p.curve || []
  if (c.length < 2) return null
  const W = 940, H = 250, L = 52, R = 16, T = 22, B = 34
  const iw = W - L - R, ih = H - T - B
  const vs = c.map(x => x.v)
  let lo = Math.min(...vs), hi = Math.max(...vs)
  const pad = (hi - lo) * 0.12 || 0.01
  lo -= pad; hi += pad
  const x = i => L + iw * i / (c.length - 1)
  const y = v => T + ih - (v - lo) / (hi - lo) * ih
  const nodes = []
  for (let k = 0; k <= 4; k += 1) {
    const vv = lo + (hi - lo) * k / 4, yy = y(vv)
    nodes.push(h('line', { key: `g${k}`, x1: L, y1: yy, x2: W - R, y2: yy, stroke: 'var(--rw-chart-grid)', strokeWidth: 1 }))
    nodes.push(h('text', { key: `t${k}`, x: L - 8, y: yy + 4, textAnchor: 'end', fontSize: 10, fill: 'var(--rw-chart-label)' }, vv.toFixed(3)))
  }
  const one = y(1)
  const line = c.map((pt, i) => `${x(i)},${y(pt.v)}`).join(' ')
  const area = `${L},${y(c[0].v)} ${line} ${x(c.length - 1)},${y(lo)} ${L},${y(lo)}`
  const neg = p.perf.ret < 0
  const col = neg ? 'var(--rw-down)' : 'var(--rw-up)'
  ;[0, Math.floor(c.length / 3), Math.floor(c.length * 2 / 3), c.length - 1].forEach((i, k) => {
    nodes.push(h('text', {
      key: `x${k}`, x: x(i), y: H - 12,
      textAnchor: k === 0 ? 'start' : k === 3 ? 'end' : 'middle',
      fontSize: 10, fill: 'var(--rw-chart-label)',
    }, String(c[i].d).slice(2)))
  })
  return h('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', style: { display: 'block' } },
    ...nodes,
    h('line', { key: 'one', x1: L, y1: one, x2: W - R, y2: one, stroke: 'var(--rw-chart-zero)', strokeWidth: 1, strokeDasharray: '4 3' }),
    h('text', { key: 'onet', x: W - R, y: one - 6, textAnchor: 'end', fontSize: 10, fill: 'var(--rw-chart-label)' }, '等权起点 = 1.000'),
    h('polygon', { key: 'area', points: area, fill: col, opacity: 0.07 }),
    h('polyline', { key: 'line', fill: 'none', stroke: col, strokeWidth: 1.9, points: line }),
    h('circle', { key: 'dot', cx: x(c.length - 1), cy: y(c[c.length - 1].v), r: 3.4, fill: 'var(--dsw-alias-bg-layer-1,#fff)', stroke: col, strokeWidth: 2 }),
    h('text', {
      key: 'end', x: W - R, y: y(c[c.length - 1].v) - 10, textAnchor: 'end',
      fontSize: 11, fill: col, fontWeight: 500,
    }, c[c.length - 1].v.toFixed(3)),
  )
}

function pfHeat(m) {
  if (!m) return null
  const nm = m.names, mat = m.mat, n = nm.length
  // 相关系数热图分桶；配色走 --rw-hcN* token（浅/深主题各一套）
  const bucket = v => v >= 0.75 ? 6 : v >= 0.55 ? 5 : v >= 0.4 ? 4 : v >= 0.25 ? 3 : v >= 0.1 ? 2 : 1
  const head = [h('th', { key: 'h0' })].concat(nm.map((x, i) => h('th', { key: `h${i}` }, String(x).slice(0, 4))))
  const rows = []
  for (let i = 0; i < n; i += 1) {
    const cells = [h('th', { key: 'r', className: 'rw-rowh' }, String(nm[i]).slice(0, 5))]
    for (let j = 0; j < n; j += 1) {
      const v = mat[i][j]
      cells.push(i === j
        ? h('td', { key: j, className: 'diag' }, '—')
        : h('td', { key: j, className: `rw-hc${bucket(v)}` }, Number(v).toFixed(2)))
    }
    rows.push(h('tr', { key: i }, ...cells))
  }
  return h('div', { className: 'rw-heat' }, h('table', null, h('tr', null, ...head), ...rows))
}

function pfBars(rows, key) {
  if (!rows || rows.length === 0) return null
  const mx = Math.max(...rows.map(r => r.share), 1)
  return h('div', { className: 'rw-barlist' },
    ...rows.map((r, i) => h('div', { key: i, className: `rw-bl${r.share >= 40 ? ' hot' : ''}` },
      h('div', { className: 'bn', title: (r.names || []).join('、') }, r[key]),
      h('div', { className: 'rw-bt' }, h('div', { className: 'rw-bf', style: { width: `${(r.share / mx * 100).toFixed(1)}%` } })),
      h('div', { className: 'rw-bv' }, `${Number(r.share).toFixed(1)}%`),
    )))
}

function PortfolioView({ snapshot }) {
  const p = snapshot?.portfolio
  if (!p) {
    return h('div', { className: 'rw-card rw-detail' },
      h('div', { className: 'rw-empty' }, '组合数据不足（可纳入计算的标的少于 3 只或共同交易日不足 60 个）'))
  }
  return h('div', { className: 'rw-card rw-detail' },
    h('div', { className: 'rw-vbar' },
      h('div', { className: 'rw-lv', title: p.strengthReason || '' }, p.strengthLabel || '倾向性判断'),
      h('div', { className: 'tx' }, h('b', null, p.verdict)),
    ),
    h('div', { className: 'rw-pfk' },
      h('div', null,
        h('div', { className: 'k' }, '等权组合区间'),
        h('div', { className: `v ${p.perf.ret < 0 ? 'rw-down' : 'rw-up'}` }, pctSgn(p.perf.ret, 1)),
        h('div', { className: 's' }, `单只中位数 ${fmt(p.perf.medStock, 1)}%`)),
      h('div', null,
        h('div', { className: 'k' }, '最大回撤'),
        h('div', { className: 'v rw-down' }, pct(p.perf.mdd, 1)),
        h('div', { className: 's' }, `单只中位数 ${fmt(p.perf.medMdd, 1)}%`)),
      h('div', null,
        h('div', { className: 'k' }, '等效独立标的'),
        h('div', { className: 'v' }, fmt(p.corr.nEff, 1), h('small', null, `只 / ${p.n} 只`)),
        h('div', { className: 's' }, `平均相关 ${fmt(p.corr.avg, 2)}`)),
      h('div', null,
        h('div', { className: 'k' }, '前两大行业'),
        h('div', { className: 'v' }, fmt(p.top2, 1), h('small', null, '%')),
        h('div', { className: 's' }, (p.industries || []).slice(0, 2).map(r => `${r.industry} ${fmt(r.share, 1)}%`).join(' · ') || '—')),
    ),
    h('section', { className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, '◎'), '组合层核心结论'),
      h('div', { className: 'rw-concl' },
        ...norm(p.conclusions).map((x, i) => h('div', { key: i, className: 'rw-cc' },
          h('span', { className: 'rw-ccn' }, String(i + 1)),
          h('div', null, h('span', { className: 'rw-cctag' }, x.tag), h('span', { className: `rw-cct ${x.tone}` }, x.text)),
        )),
      ),
      h('p', { className: 'rw-note' },
        `组合层不是个股结论的拼接：相关性、等效独立标的数、主题集中度只能在这一层算出来。窗口 ${p.win.from} 至 ${p.win.to}（${p.win.days} 个交易日），等权假设，无指数基准。`),
    ),
    ...norm(p.sections).map((sec, i) => h('section', { key: i, className: 'rw-rsec' },
      h('h4', null, h('span', { className: 'no' }, sec.no), sec.title),
      h('p', { className: 'rw-lead' }, sec.lead),
      sec.no === '二' ? h('div', { className: 'rw-pfchart' }, pfNav(p)) : null,
      h(SectionBody, { sec, fin: [] }),
      sec.no === '三' ? pfHeat(p.corr) : null,
      sec.no === '四' ? pfBars(p.industries, 'industry') : null,
      sec.no === '五' ? pfBars(p.buckets, 'bucket') : null,
      sec.note ? h('p', { className: 'rw-note' }, sec.note) : null,
    )),
  )
}

/* ── 晨会摘要（汇总块 + 逐只过票表） ─────────────────────────────────────── */

function MorningView({ snapshot, ai }) {
  const M = snapshot?.morningBrief
  // AI 导读的显隐统一由右上角「AI 解读」设置决定；本页不再单独放开关，
  // 免得「页面里关了、设置里还开着」两套状态互相打脸。
  const showAi = ai?.morning !== false
  const stocks = norm(snapshot?.stocks).filter(s => s.status === 'full' || (s.fin || []).length > 0)
  const P = M?.polish

  // AI 导读分区：与规则稿上下分区展示；开关放在导出工具行（不进导出图）。
  // 有润色稿出导读卡；没润色稿也保留分区（占位卡写明原因），入口与开关不消失。
  let aiCard = null
  if (M && showAi) {
    if (P) {
      const sec = P.sections
      aiCard = h('div', { className: 'rw-ai' },
        h('div', { className: 'rw-ai-hd' },
          h('span', { className: 'rw-ai-badge' }, 'AI 导读'),
          h('span', { className: 'rw-ai-meta' }, `大模型按分析框架归纳 · ${P.model} · ${P.polishedAt}`),
        ),
        h('div', { className: 'rw-ai-bd' },
          sec.summary ? h('div', { className: 'rw-ai-sum' }, sec.summary) : null,
          ...norm(sec.points).map((p, i) => h('div', { key: `p${i}`, className: 'rw-ai-row' },
            h('span', { className: 'rw-ai-lb' }, p.dim || '要点'),
            h('span', null, p.text),
            h('span', { className: 'rw-ai-sc' }, p.src || ''))),
          sec.rating ? h('div', { className: 'rw-ai-row' },
            h('span', { className: 'rw-ai-lb' }, '覆盖'),
            h('span', null, sec.rating),
            h('span', { className: 'rw-ai-sc' }, '')) : null,
        ),
        h('p', { className: 'rw-ai-ft' },
          '导读按「大势→主线→组合→风险」框架归纳，只用已抽事实、来源可回原文核对；下方汇总块为规则抽取的原文句子。'),
      )
    } else {
      aiCard = h('div', { className: 'rw-ai rw-ai-ph' },
        h('div', { className: 'rw-ai-hd' },
          h('span', { className: 'rw-ai-badge' }, 'AI 导读'),
          h('span', { className: 'rw-ai-meta' }, '本轮生成未产出润色稿 · 规则稿在下方，内容不受影响'),
        ),
        h('div', { className: 'rw-ai-bd' },
          h('div', { className: 'rw-ai-row' },
            h('span', { className: 'rw-ai-lb' }, '原因'),
            h('span', null, M.polishReason || '模型通道未配置或调用未成功；重新生成工作台可再试。'),
            h('span', { className: 'rw-ai-sc' }, '')),
        ),
        h('p', { className: 'rw-ai-ft' },
          '本分区为 AI 导读位：模型润色成功后在此展示（徽章 + 模型名 + 时间）；开关在右上角「AI 解读」，不影响下方规则稿。'),
      )
    }
  }

  let brief = null
  if (M) {
    const meta = [`今日 ${M.count} 条纪要`, `${M.brokersN} 家券商`, `${(M.chars / 10000).toFixed(2)} 万字`, P ? 'AI 导读 + 规则抽取' : '规则抽取']
    if (M.partial) {
      meta.push(`截至 ${(M.stamp || '').slice(11, 16)} 收录 ${M.brokersN} 家，比常用口径少 ${M.shortfall} 家，晨会仍在陆续发布`)
    }
    brief = h('div', { className: 'rw-mb' },
      h('div', { className: 'rw-mb-hd' },
        h('h4', null, '今日晨会摘要', h('small', null, M.day)),
        h('div', { className: 'rw-mb-meta' }, meta.join(' · ')),
      ),
      M.market ? h('div', { className: 'rw-mb-mk' },
        h('span', { className: 'rw-mb-lb0' }, '盘面'),
        h('span', null, M.market),
        h('span', { className: 'rw-mb-sc' }, M.marketSrc || '')) : null,
      norm(M.macro).length > 0 ? h('div', { className: 'rw-mb-sec' },
        h('h5', null, '宏观与事件'),
        ...norm(M.macro).map((m, i) => h('div', { key: i, className: 'rw-mb-r' },
          h('span', { className: 'rw-mb-tg' }, '宏观'),
          h('span', { className: 'rw-mb-tx' }, m.t),
          h('span', { className: 'rw-mb-sc' }, m.b)))) : null,
      norm(M.themes).length > 0 ? h('div', { className: 'rw-mb-sec' },
        h('h5', null, '行业主线'),
        ...norm(M.themes).map((t, i) => h('div', { key: i, className: 'rw-mb-r' },
          h('span', { className: 'rw-mb-tg', title: t.tag }, t.tag),
          h('span', { className: 'rw-mb-tx' }, t.text),
          h('span', { className: 'rw-mb-sc' }, t.broker,
            t.rating ? h('span', { className: 'rw-mb-rt' }, t.rating) : null)))) : null,
      norm(M.mine).length > 0 ? h('div', { className: 'rw-mb-sec' },
        h('h5', null, '我的票'),
        ...norm(M.mine).map((x, i) => h('div', { key: i, className: 'rw-mb-r' },
          h('span', { className: 'rw-mb-tg' }, (x.names || []).join('、')),
          h('span', { className: 'rw-mb-tx' }, `${x.broker} 晨会提及`),
          h('span', { className: 'rw-mb-sc' }, '')))) : null,
      M.rating ? h('div', { className: 'rw-mb-sec' }, h('h5', null, '覆盖'), h('p', { className: 'rw-mb-cov' }, M.rating)) : null,
      h('p', { className: 'rw-mb-ft' },
        `今日晨会 · 抓取 ${M.stamp} · ${P ? '上方导读由 AI 润色，本块为规则抽取的原文句子，未做改写' : '摘要为规则抽取的原文句子，未做改写'} · 盘面为券商晨会复述的上一交易日收盘，与本页行情时点不同，不可直接对比 · 数据源 lz-news-mcp / get_market_research`),
    )
  }

  // 当日没有纪要：不拿旧日期顶包，直接把「为什么是空的」写在最上面
  const emptyHint = M ? null : h('div', {
    className: 'rw-msg warn',
    style: { padding: '12px 14px', borderRadius: 10, background: 'var(--rw-wash-warn)', margin: '0 2px 14px' },
  },
    h(WarnIcon, { size: 14 }),
    h('span', null, `今日（${snapshot?.tradeDate || '—'}）还没有拿到券商晨会纪要：数据源当日未返回，通常是尚未发布。`
      + '摘要只取当日内容，不会用更早的纪要顶替；稍后点右上「重新生成」再试。'))

  return h('div', null,
    h('div', { className: 'rw-expbar' },
      h(DownloadBtn, { kind: 'morning', label: '下载图片' }),
    ),
    h('div', {
      'data-exp': 'morning',
      'data-exp-name': '晨会摘要',
      'data-exp-code': '',
      'data-exp-sub': M
        ? `今日 ${M.day} · 规则抽取 · 个股逐只过票`
        : '今日暂无纪要',
      'data-exp-date': M?.day || snapshot?.tradeDate || '',
      'data-exp-meta': M ? `抓取 ${M.stamp}|${M.brokersN} 家券商 · ${M.count} 条纪要` : '',
    },
      aiCard,
      emptyHint,
      brief,
      brief ? h('div', { className: 'rw-mb-div' }, '以下为个股逐只过票') : null,
      h('div', { className: 'rw-morn' },
        h('table', null,
          h('thead', null, h('tr', null,
            h('th', { style: { width: 110 } }, '标的'),
            h('th', null, '一句话结论'),
            h('th', { style: { width: 140 } }, '变化项'),
            h('th', { style: { width: 96 } }, '经营状态'),
            h('th', { style: { width: 210 } }, '待验证'),
          )),
          h('tbody', null, ...stocks.map(s => h('tr', { key: s.code },
            h('td', { className: 'n' }, s.name, h('br'),
              h('span', { className: 'rw-mut', style: { fontSize: 11 } }, s.code)),
            h('td', null, s.brief || '—'),
            h('td', { style: { whiteSpace: 'nowrap' } },
              s.same
                ? (String(s.same).includes('无实质变化')
                  ? h('span', { className: 'rw-nochg' }, s.same)
                  : h('span', { className: 'rw-hitflag' }, s.same))
                : h('span', { className: 'rw-mut' }, '首次建档')),
            h('td', null, h('span', { className: `rw-strength ${slCode(s.strength?.code ?? s.strength)}`, title: (s.strength?.hint ?? '') }, slLabel(s.strength?.code ?? s.strength))),
            h('td', { className: 'rw-mut2' }, s.watchShort || ''),
          ))),
        ),
      ),
      h('p', { className: 'rw-note', style: { margin: '12px 2px 32px' } },
        `晨会版只保留结论、变化与验证点，证据与数据校验回到底稿查看。经营状态：${Object.keys(SL).map(k => `${SL[k].label}——${SL[k].hint}`).join('；')}。`),
    ),
  )
}

/* ── 跟踪卡片 ───────────────────────────────────────────────────────────── */

function CardsView({ snapshot }) {
  const stocks = norm(snapshot?.stocks).filter(s => norm(s.cards).length > 0 || (s.card && s.card.thesis))
  const [onlyCore, setOnlyCore] = useState(false)
  const visible = onlyCore
    ? stocks.map(s => ({ ...s, cards: norm(s.cards).filter(c => c.core) })).filter(s => s.cards.length > 0)
    : stocks
  return h('div', null,
    h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' } },
      h('span', { className: 'rw-mut2', style: { fontSize: 12 } },
        `${stocks.length} 只标的有跟踪卡片 · 全部命中 ${norm(snapshot?.stats ? snapshot.stats.hits : 0)} 张 · 重点 ${snapshot?.stats?.coreHits ?? 0} 张`),
      h('button', { className: `rw-btn${onlyCore ? ' primary' : ''}`, onClick: () => setOnlyCore(v => !v) },
        onlyCore ? '只看重点' : '全部命中'),
    ),
    h('div', { className: 'rw-cards' },
      ...visible.map(s => h('div', { key: s.code, className: 'rw-ccard' },
        h('div', { className: 'rw-ccard-hd' },
          h('span', { className: 'nm' }, s.name),
          h('span', { className: 'cd' }, s.code),
          h('span', { style: { marginLeft: 'auto' } },
            h('span', { className: `rw-strength ${slCode(s.strength?.code ?? s.strength)}`, title: (s.strength?.hint ?? '') },
              slLabel(s.strength?.code ?? s.strength))),
        ),
        h('div', { className: 'rw-five' },
          h('div', { className: 'row' }, h('div', { className: 'lb' }, '核心判断'), h('div', null, s.card?.thesis || '—')),
          h('div', { className: 'row' }, h('div', { className: 'lb' }, '关键证据'), h('div', null, s.card?.keyEvidence || '—')),
          h('div', { className: 'row' }, h('div', { className: 'lb' }, '反向证据'), h('div', null, s.card?.counter || '—')),
          h('div', { className: 'row' }, h('div', { className: 'lb' }, '触发条件'), h('div', null, s.card?.trigger || '—')),
          h('div', { className: 'row' }, h('div', { className: 'lb' }, '待观察指标'), h('div', null, s.card?.watch || '—')),
        ),
        norm(s.cards).length > 0
          ? h('div', { className: 'rw-hits' },
            ...norm(s.cards).map((hit, i) => h(HitCard, { key: i, hit, stock: null })))
          : null,
      )),
      visible.length === 0 ? h('div', { className: 'rw-empty' }, '没有命中的规则') : null,
    ),
  )
}

/* ── 数据覆盖 ───────────────────────────────────────────────────────────── */

function Coverage({ snapshot }) {
  const stocks = norm(snapshot?.stocks)
  const stats = snapshot?.stats ?? {}
  const rows = []
  for (const s of stocks) {
    for (const c of norm(s.health)) {
      rows.push({ code: s.code, name: s.name, ...c })
    }
  }
  return h('div', { className: 'rw-cov' },
    h('div', { className: 'rw-kpis' },
      h('div', { className: 'rw-kpi' },
        h('div', { className: 'k' }, '覆盖'),
        h('div', { className: 'v' }, String(stats.covered ?? 0), h('small', null, ` / ${stats.pool ?? 0}`)),
        h('div', { className: 's' }, `完整覆盖 ${stats.covered ?? 0} · 仅行情 ${stats.quoteOnly ?? 0} · 无数据 ${stats.missing ?? 0}`)),
      h('div', { className: 'rw-kpi' },
        h('div', { className: 'k' }, '晨会'),
        h('div', { className: 'v' }, String(snapshot?.morningBrief?.count ?? stats.morning ?? 0), h('small', null, ' 条')),
        h('div', { className: 's' }, snapshot?.morningBrief
          ? `${snapshot.morningBrief.brokersN} 家券商 · ${snapshot.morningBrief.day}`
          : '本次未取到晨会数据')),
      h('div', { className: 'rw-kpi' },
        h('div', { className: 'k' }, '取数异常'),
        h('div', { className: 'v' }, String(stats.errors ?? 0)),
        h('div', { className: 's' }, `生成耗时 ${Math.round((snapshot?.tookMs ?? 0) / 1000)}s${stats.truncated ? ' · 自选股清单已截断' : ''}`)),
    ),
    h('div', { className: 'rw-card', style: { marginBottom: 14 } },
      h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '口径体检明细'),
        h('span', { className: 'rw-card-note' }, `${rows.length} 条`)),
      h('div', { className: 'rw-card-bd' },
        rows.length === 0
          ? h('div', { className: 'rw-empty' }, '本次没有口径体检记录')
          : h('div', { className: 'rw-tblwrap' },
            h('table', null,
              h('thead', null, h('tr', null,
                h('th', null, '标的'), h('th', null, '检查项'), h('th', null, '结论'), h('th', null, '说明'))),
              h('tbody', null, ...rows.map((r, i) => h('tr', { key: i },
                h('td', null, r.name, h('span', { className: 'rw-mut', style: { fontSize: 11, marginLeft: 6 } }, r.code)),
                h('td', null, (HM[r.id] || { title: r.id }).title),
                h('td', { className: r.status === 'fail' ? 'rw-down' : r.status === 'warn' ? '' : '' },
                  h('span', { className: `rw-led ${r.status}`, style: { display: 'inline-block', marginRight: 6 } }),
                  r.status === 'pass' ? '通过' : r.status === 'warn' ? '提示' : '不通过'),
                h('td', { style: { whiteSpace: 'normal', minWidth: 260 } }, r.note),
              )))),
          ),
      ),
    ),
    norm(snapshot?.errors).length > 0
      ? h('div', { className: 'rw-card' },
        h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '取数异常')),
        h('div', { className: 'rw-card-bd' },
          ...norm(snapshot.errors).map((e, i) => h('div', { key: i, className: 'rw-srcline' }, e))))
      : null,
  )
}

/* ── 工作台外壳 ─────────────────────────────────────────────────────────── */

const TABS = [
  ['overview', '概览'],
  ['portfolio', '组合研判'],
  ['morning', '晨会摘要'],
  ['cards', '跟踪卡片'],
  ['coverage', '数据覆盖'],
]

function Workbench() {
  const { status, snapshot, build, ai, setAi, error, loading, reconnecting, reload, start, reconnect } = useWorkbench()
  const [tab, setTab] = useState('overview')
  const [showKey, setShowKey] = useState(false)
  const [showSchedule, setShowSchedule] = useState(false)
  const [showAi, setShowAi] = useState(false)

  // 主题盖章：把探测到的深/浅写进 .rw-root 的 data-rw-mode，CSS 换 token 组
  useEffect(() => { stampRwThemes() }, [])

  const bound = status?.keyConfigured === true
  const connected = status?.connectedCount ?? 0
  const servers = status?.servers?.length ?? 4
  const running = build?.state === 'running'
  const ready = bound && connected === servers && servers > 0

  // key 到底怎么了：把「构建报错 + 快照错误 + 待办 + 各网关最近失败原文」一起看，
  // 因为上游鉴权失败可能只出现在其中一个地方（例如没点过生成时只有网关状态）。
  // 注意这里不改 ready：连接仍然是通的，「重新生成」要留着能点，否则换完 key 反而没入口。
  const keyProblem = keyProblemOf([
    build?.error,
    ...norm(snapshot?.errors),
    ...norm(status?.todo),
    ...norm(status?.servers).map(server => server.lastError),
  ])
  const keyInvalid = bound && keyProblem === 'invalid'
  const sched = status?.refresh ?? null
  const schedEnabled = sched?.enabled === true

  const gatewayStates = norm(status?.servers).map(server => String(server.state ?? ''))
  const failed = gatewayStates.filter(state => state.startsWith('fail')).length
  const retrying = gatewayStates.some(state => state === 'reconnecting')
  const badge = loading
    ? h('span', { className: 'rw-badge idle' }, h('span', { className: 'rw-dot' }), '检查中')
    : ready && keyInvalid
      ? h('span', { className: 'rw-badge err' }, h('span', { className: 'rw-dot' }), '密钥失效')
      : ready
        ? h('span', { className: 'rw-badge ok' }, h('span', { className: 'rw-dot' }), '就绪')
      : h('span', { className: 'rw-badge warn' }, h('span', { className: 'rw-dot' }),
        !bound ? '待绑定密钥' : reconnecting || retrying ? '重连中' : failed > 0 ? `${failed} 个网关连接失败` : '连接中')

  const stats = snapshot?.stats

  // 重建失败时，旧结果会继续显示——不主动说一句，用户只会觉得「点了没反应」。
  // 旧版这里只有 running 才渲染进度条（错误写在里面），所以失败等于静默。
  const failedBuild = build?.state === 'error'
  // key 失效时「重试」是假按钮：网关每调必拒，点几次都一样。改成给能解决它的两件事。
  const failStrip = failedBuild && keyInvalid
    ? h('div', { className: 'rw-failbar' },
      h(WarnIcon, { size: 14 }),
      h('span', { style: { flex: '1 1 260px', minWidth: 0 } },
        h('b', null, 'API Key 已失效，取数全部被拒：'),
        '上游原话「', build?.error || '未知原因', '」。配置和网络都没问题，换一把 key 就行——'
          + '上面已自动展开密钥卡，粘贴新 key 保存后点「重新生成」。',
        h('span', { className: 'rw-mut', style: { display: 'block', marginTop: 2 } },
          'key 有有效期，到期或重新申请过之后，旧的那把就作废了；同一台机器换 key 不需要改任何其它配置。')),
      h(GetKeyLink, { label: '重新申请' }),
    )
    : failedBuild
      ? h('div', { className: 'rw-failbar' },
        h(WarnIcon, { size: 14 }),
        h('span', null,
          h('b', null, '上次重新生成失败：'),
          build?.error || '未知原因',
          snapshot ? `（下面仍然是 ${new Date(snapshot.generatedAt).toLocaleString('zh-CN', { hour12: false })} 生成的旧结果）` : ''),
        h('button', { className: 'rw-btn rw-failbar-go', onClick: () => { void start() }, disabled: running || !ready }, '重试'),
      )
      : null

  // 结果是谁生成的：快照里的版本与本页版本不一致，说明宿主进程还拿着旧代码。
  // 覆盖 dist 不会热更，只有重启 DSH 才会重新 import——这是「升级了没生效」的头号原因。
  const madeBy = snapshot ? (typeof snapshot.pluginVersion === 'string' ? snapshot.pluginVersion : '') : VERSION
  const versionSkew = snapshot !== null && madeBy !== VERSION
  const skewStrip = versionSkew
    ? h('div', { className: 'rw-msg warn', style: { marginBottom: 12 } },
      h(WarnIcon, { size: 13 }),
      h('span', null, `界面已是 v${VERSION}，但这份结果由 ${madeBy === '' ? '旧版本' : `v${madeBy}`} 生成：宿主仍在跑旧代码。`
        + '请完全退出并重启 DSH，再点右上「重新生成」；不重启的话新功能不会生效。'))
    : null

  return h('div', { className: 'rw-root' },
    h('div', { className: 'rw-shell' },
      h('div', { className: 'rw-top' },
        h('div', { className: 'rw-mark' }, h(WorkbenchIcon, { size: 21 })),
        h('div', { className: 'rw-titlebox' },
          h('h1', { className: 'rw-h1' }, '智投工作台', badge),
          h('p', { className: 'rw-sub' }, snapshot
            ? `自选股 ${stats.pool} 只 · 数据 ${snapshot.tradeDate}${snapshot.session === 'intraday' ? '（盘中）' : '收盘'} · 生成于 ${new Date(snapshot.generatedAt).toLocaleString('zh-CN', { hour12: false })}`
              + ` · v${madeBy === '' ? VERSION : madeBy}`
              + (schedEnabled ? ` · 下次自动更新 ${fmtWhen(sched?.nextRunAt)}` : '')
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
            onClick: () => setShowSchedule(current => !current),
            title: '设置自动取数时段（默认工作日 09:30 / 12:00 / 16:00），保存立即生效',
          },
            h('span', {
              className: 'rw-dot',
              style: { color: schedEnabled ? 'var(--rw-down)' : 'var(--dsw-alias-label-tertiary,#8C95A3)' },
            }),
            '定时更新'),
          h('button', {
            className: 'rw-btn dot',
            onClick: () => setShowAi(current => !current),
            title: '开关 AI 解读（晨会摘要 / 研判报告共用这一个设置）',
          },
            h('span', {
              className: 'rw-dot',
              style: { color: ai?.morning === false && ai?.report === false ? 'var(--dsw-alias-label-tertiary,#8C95A3)' : 'var(--rw-down)' },
            }),
            'AI 解读'),
          h('button', {
            className: 'rw-btn dot',
            onClick: () => setShowKey(current => !current),
            title: bound ? '密钥已绑定，点击更换' : '绑定密钥',
          },
            h('span', { className: 'rw-dot', style: { color: bound ? 'var(--rw-down)' : 'var(--rw-warn)' } }),
            bound ? '密钥' : '绑定密钥'),
        ),
      ),

      !bound ? h(BindCard, { value: status, onDone: () => { void reload() }, invalid: false }) : null,
      // 失效时直接展开：用户下一步只能是「换 key」，把这步藏在按钮后面等于多绕一圈。
      bound && (showKey || keyInvalid)
        ? h(BindCard, { value: status, onDone: () => { void reload() }, invalid: keyInvalid })
        : null,
      showSchedule ? h(ScheduleCard, { value: status, onSaved: () => { void reload() } }) : null,
      showAi ? h(AiCard, { value: ai, onSaved: next => { setAi(next); void reload() } }) : null,

      error ? h('div', { className: 'rw-msg err', style: { marginBottom: 12 } }, h(WarnIcon, { size: 13 }), h('span', null, error)) : null,
      skewStrip,
      failStrip,
      snapshot !== null && !ready && !running
        ? h('div', { className: 'rw-msg warn', style: { marginBottom: 12 } },
          h(WarnIcon, { size: 13 }),
          h('span', null, `网关只有 ${connected}/${servers} 连上，右上「重新生成」因此是灰的、点不动。`
            + (bound ? '先看左侧「智投工作台」的网关状态：失败的卡上写了原因，点卡片上的「重连」可以逐台重试。' : '先绑定密钥。')))
        : null,

      !snapshot && bound
        ? h('div', null,
          h(GuideCard, {
            pool: 0,
            running,
            ready,
            reconnecting,
            onStart: () => { void start() },
            onReconnect: () => { void reconnect() },
            error: build?.state === 'error' && !keyInvalid ? build.error : null,
          }),
          running ? h(ProgressBar, { build }) : null,
          h('div', { className: 'rw-sched-hint', style: { marginBottom: 14 } },
            schedEnabled
              ? `定时更新已开启：${sched.weekdaysOnly === false ? '每天' : '工作日'} ${(sched.times ?? []).join(' / ')} 自动取数更新；点右上「定时更新」可改时段或关闭。`
              : '提示：点右上「定时更新」可设置自动取数时段（默认工作日 09:30 / 12:00 / 16:00），客户端开着就会到点自动更新数据。'),
          h('div', { className: 'rw-card' },
            h('div', { className: 'rw-card-hd' }, h('h3', { className: 'rw-card-t' }, '数据网关'),
              h('span', { className: 'rw-card-note' }, `${connected} / ${servers} 已连接`),
              bound && connected < servers
                ? h('button', {
                  className: 'rw-link',
                  style: { marginLeft: 10 },
                  onClick: () => { void reconnect() },
                  disabled: reconnecting,
                }, reconnecting ? '正在重连…' : '立即重连')
                : null),
            h('div', { className: 'rw-card-bd', style: { display: 'grid', gap: 8 } },
              // 网关是「连不上」最直观的地方，领取/更换入口就摆在这里。
              h(GatewayKeyHint, { bound, connected, servers, invalid: keyInvalid }),
              ...norm(status?.servers).map(server => h('div', {
                key: server.name,
                style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.3, lineHeight: 1.5 },
              },
                h('span', { className: `rw-badge ${server.detail === '已连接' ? 'ok' : 'warn'}`, style: { height: 20 } },
                  h('span', { className: 'rw-dot' }), server.detail),
                h('span', { style: { fontWeight: 500 } }, gatewayName(server.name)),
                h('span', { className: 'rw-mut' }, server.label),
                h('span', { className: 'rw-mut', style: { marginLeft: 'auto', fontSize: 11.5 } }, `${server.toolCount} 个工具`),
              )),
              ...norm(status?.todo).map((item, i) => h('div', {
                key: `todo-${i}`,
                style: { display: 'flex', gap: 6, fontSize: 12, lineHeight: 1.6, color: 'var(--rw-warn)' },
              },
                h(WarnIcon, { size: 12, style: { flexShrink: 0, marginTop: 3 } }),
                h('span', null, item))),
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
          !bound ? h('div', { className: 'rw-msg warn', style: { marginBottom: 12, flexWrap: 'wrap' } },
            h(WarnIcon, { size: 13 }),
            h('span', { style: { flex: '1 1 240px', minWidth: 0 } },
              '当前没有绑定密钥，下面是上次生成的结果，可以继续看；绑定后点右上「重新生成」更新。'),
            h(GetKeyLink, { label: '还没有 key？点这里获取' })) : null,
          !schedEnabled && !showSchedule
            ? h('div', { className: 'rw-sched-hint', style: { marginBottom: 12 } },
              '定时自动取数当前是关闭的。点右上「定时更新」设置时段（默认工作日 09:30 / 12:00 / 16:00），到点自动更新下面的数据。')
            : null,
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
          tab === 'overview' ? h(Overview, { snapshot, ai, build }) : null,
          tab === 'portfolio' ? h(PortfolioView, { snapshot }) : null,
          tab === 'morning' ? h(MorningView, { snapshot, ai }) : null,
          tab === 'cards' ? h(CardsView, { snapshot }) : null,
          tab === 'coverage' ? h(Coverage, { snapshot }) : null,
          h('div', { className: 'rw-foot' },
            '本页为研究辅助与信息整理，全部内容基于公开数据接口，不构成投资建议或收益承诺。市场有风险，决策需谨慎。'),
        )
        : null,

      !bound
        ? h('div', { className: 'rw-foot', style: { marginTop: 4 } },
          `四个网关位于 ${status?.baseUrl ?? '-'}；绑定 key 后这里会出现「开始生成工作台」。右上「定时更新」可设置自动取数时段。`)
        : null,
    ),
  )
}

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

/* ── 错误边界 ───────────────────────────────────────────────────────────── */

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

/* ── 主题探测（深/浅） ─────────────────────────────────────────────────────
 * 面板颜色全部走 .rw-root 上的 --rw-* token，深色覆盖见 CSS 尾部两组选择器：
 *   · `@media (prefers-color-scheme:dark)` —— 盖章前一帧也正确，防闪白
 *   · `.rw-root[data-rw-mode='dark']` —— 宿主自带主题不跟系统时靠这里盖章
 * 探测顺序：宿主显式主题 → 宿主底色亮度 → 系统偏好。
 */
function detectRwMode() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'light'
  try {
    const docEl = document.documentElement
    const t = String(docEl.getAttribute('data-theme') ?? '').toLowerCase()
    if (t === 'dark' || docEl.classList.contains('dark') || docEl.classList.contains('theme-dark')) return 'dark'
    if (t === 'light' || docEl.classList.contains('light') || docEl.classList.contains('theme-light')) return 'light'
    // 宿主 Electron 主题常只改背景色：探 body 底色亮度（透明底不算）
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(window.getComputedStyle(document.body).backgroundColor)
    if (m && !(m[4] !== undefined && Number(m[4]) === 0)) {
      const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255
      if (lum < 0.35) return 'dark'
    }
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark'
  } catch { /* 探测失败按浅色处理 */ }
  return 'light'
}

function stampRwThemes() {
  if (typeof document === 'undefined') return
  const mode = detectRwMode()
  for (const el of document.querySelectorAll('.rw-root')) el.setAttribute('data-rw-mode', mode)
}

function setupRwTheme() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  try {
    const onChange = () => { stampRwThemes() }
    const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)')
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', onChange)
      else if (mq.addListener) mq.addListener(onChange)
    }
    // 宿主换主题通常改 <html> 的 class/属性，跟住它
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(onChange).observe(document.documentElement, {
        attributes: true, attributeFilter: ['class', 'style', 'data-theme'],
      })
    }
    stampRwThemes()
  } catch { /* 老环境静默降级为系统偏好兜底 */ }
}

/* ── 导出图片（离屏克隆 → SVG foreignObject 分片 → canvas → PNG） ─────────
 * 移植自原工作台 build_page.py 页面的 downloadShot：导出容器自带样式与
 * 浅色 token（深色主题下导出的图也是白底浅色），分片绘制规避超高画布截断。 */

const EXP_CHUNK = 2400, EXP_MAX_H = 10000, EXP_MAX_W = 2600, EXP_MAX_PX = 15e6
let _expCss = null

function expCssText() {
  if (_expCss) return _expCss
  const raw = [].map.call(document.querySelectorAll('style'), x => x.textContent).join('\n')
  return _expCss = raw.replace(/:root\s*\{/g, '.exp-root{')
}

function expEsc(t) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function expImg(uri) {
  return new Promise((res, rej) => {
    const i = new Image()
    i.onload = () => res(i)
    i.onerror = () => rej(new Error('图片渲染失败'))
    i.src = uri
  })
}

function shotHead(name, code, sub, meta) {
  return '<div class="exp-hd"><span class="exp-logo"></span>'
    + '<div style="flex:1;min-width:0"><div class="exp-nm">' + expEsc(name)
    + (code ? '<b>' + expEsc(code) + '</b>' : '') + '</div>'
    + '<div class="exp-sub">' + expEsc(sub) + '</div></div>'
    + '<div class="exp-mt">' + meta.map(m => '<span>' + expEsc(m) + '</span>').join('') + '</div></div>'
}

function shotFoot() {
  const d = new Date(), p = n => String(n).padStart(2, '0')
  const ts = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  return '<div class="exp-ft"><span>投研工作台自动生成 · 所列数值与页面一致，可回溯至数据底稿</span><span>生成于 ' + ts + '</span></div>'
}

function shotFrame(node, headHtml, W) {
  const wrap = document.createElement('div')
  wrap.className = 'rw-root exp-root exp-shot'
  wrap.setAttribute('data-rw-mode', 'light')
  wrap.setAttribute('style', 'width:' + W + 'px;padding:30px 34px 26px')
  const cs = document.createElement('style')
  cs.textContent = expCssText()
  wrap.appendChild(cs)
  wrap.insertAdjacentHTML('beforeend', headHtml)
  const body = node.cloneNode(true)
  body.querySelectorAll('.rw-ai-tgl').forEach(e => e.remove())
  // AI 解读整体不进导出图：图里是「可回溯到数据底稿」的规则稿，
  // 混进模型改述会让看图的人分不清哪句是算出来的、哪句是模型写的。
  body.querySelectorAll('.rw-ai').forEach(e => e.remove())
  // 占位卡也不进：空壳留在图里只剩一句「未产出」。
  body.querySelectorAll('.rw-ai-ph').forEach(e => e.remove())
  wrap.appendChild(body)
  wrap.insertAdjacentHTML('beforeend', shotFoot())
  return wrap
}

async function shotCanvas(node, headHtml) {
  const W = Math.max(720, Math.round(node.getBoundingClientRect().width)) + 68
  const wrap = shotFrame(node, headHtml, W)
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-99999px;top:0;'
  host.appendChild(wrap)
  document.body.appendChild(host)
  const H = Math.ceil(wrap.getBoundingClientRect().height)
  const xml = new XMLSerializer().serializeToString(wrap)
  document.body.removeChild(host)

  let sc = Math.min(2, EXP_MAX_W / W)
  if (H * sc > EXP_MAX_H) sc = EXP_MAX_H / H
  if (W * sc * H * sc > EXP_MAX_PX) sc = Math.sqrt(EXP_MAX_PX / (W * H))
  const cv = document.createElement('canvas')
  cv.width = Math.round(W * sc)
  cv.height = Math.round(H * sc)
  const ctx = cv.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, cv.width, cv.height)
  for (let y = 0; y < H; y += EXP_CHUNK) {
    const hh = Math.min(EXP_CHUNK, H - y)
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + hh
      + '" viewBox="0 ' + y + ' ' + W + ' ' + hh + '"><foreignObject x="0" y="0" width="' + W + '" height="' + H + '">'
      + xml + '</foreignObject></svg>'
    const img = await expImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg))
    const dy = Math.round(y * sc), dh = Math.round((y + hh) * sc) - dy
    ctx.drawImage(img, 0, dy, cv.width, dh)
  }
  return cv
}

function expSave(blob, name) {
  const url = URL.createObjectURL(blob)
  if (/iPad|iPhone|iPod/.test(navigator.userAgent)) {
    window.open(url, '_blank')
    toast('已生成图片，长按可保存到相册')
    return
  }
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url) }, 5000)
}

function toast(msg) {
  let el = document.getElementById('rw-toast')
  if (!el) {
    el = document.createElement('div')
    el.id = 'rw-toast'
    el.className = 'rw-toast'
    document.body.appendChild(el)
  }
  el.textContent = msg
  el.classList.add('on')
  clearTimeout(el._t)
  el._t = setTimeout(() => el.classList.remove('on'), 2400)
}

async function downloadShot(kind) {
  const node = document.querySelector('[data-exp="' + kind + '"]')
  if (!node) return
  const name = node.getAttribute('data-exp-name') || '投研工作台'
  const code = node.getAttribute('data-exp-code') || ''
  const sub = node.getAttribute('data-exp-sub') || ''
  const meta = (node.getAttribute('data-exp-meta') || '').split('|').filter(Boolean)
  try {
    const cv = await shotCanvas(node, shotHead(name, code, sub, meta))
    const blob = await new Promise(res => cv.toBlob(res, 'image/png'))
    if (!blob) throw new Error('图片生成为空')
    const date = (node.getAttribute('data-exp-date') || '').replace(/-/g, '') || '导出'
    const label = kind === 'morning' ? '晨会摘要' : kind === 'report' ? '研判报告' : '客户合规版'
    expSave(blob, (kind === 'morning' ? name : name + '-') + label + '-' + date + '.png')
    toast('图片已生成，请查看下载')
  } catch (e) {
    toast('生成失败：' + (e.message || '浏览器不支持'))
  }
}

function DownloadBtn({ kind, label }) {
  const [busy, setBusy] = useState(false)
  return h('button', {
    className: 'rw-dlbtn' + (busy ? ' busy' : ''), disabled: busy, type: 'button',
    title: '把当前这一版导出为图片',
    onClick: async () => {
      if (busy) return
      setBusy(true)
      try { await downloadShot(kind) } finally { setBusy(false) }
    },
  },
    h('svg', {
      viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    },
      h('path', { d: 'M8 2.6v7.1' }),
      h('path', { d: 'M5.2 6.9 8 9.7l2.8-2.8' }),
      h('path', { d: 'M3 11.5v1c0 .6.5 1.1 1.1 1.1h7.8c.6 0 1.1-.5 1.1-1.1v-1' }),
    ),
    h('span', { className: 'sp' }),
    h('span', { className: 'lb' }, busy ? '生成中' : (label || '下载图片')),
  )
}

/* ── 注册 ───────────────────────────────────────────────────────────────── */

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
  setupRwTheme()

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

/* 供渲染冒烟（scripts/render-smoke.mjs）引用的视图组件；不影响插件默认导出契约。 */
export { Overview, PortfolioView, MorningView, CardsView, Coverage, StockDetail, ReportView, ClientView, DraftView, AiCard, ReportAiCard, BindCard, GetKeyCall, GetKeyLink, GatewayKeyHint, keyProblemOf }
