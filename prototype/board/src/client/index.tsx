/**
 * research-board —— 侧栏看板（Client UI 插件）。
 *
 * M0/M1 不加载本包（bundle 的 cordis.patch.yml 里没有这一行），避免未完成的
 * 面板注册在启动期报错。M3 启用前需要补齐两件事：
 *
 *   1. 面板「图标」与面板「正文」是两个接缝：
 *      · 图标行 → sidebar.panellist（root 作用域 list，本文件已接）
 *      · 正文   → ui-layout 的 main 面板体系（按 MainPanelId 注册），M3 再接
 *      两处 id 必须一致，否则点了没反应。
 *   2. 数据不要从组件里直连 Host service：走注册项 inject factory 投影
 *      observable source，组件只拿 hooks。
 *
 * 类型说明：本机未安装 client runtime（其版本线是 0.1.x，与 Host 侧 0.2.x
 * 不同线），因此这里用结构类型断言取 slots 服务，而不是依赖模块声明合并。
 * 形状来自官方文档的 ctx.slots.register / ctx.slots.inject 用法。
 *
 * 视觉资产（配色、卡片栅格）可以直接搬旧单页看板，但旧代码是静态 HTML，
 * 组件必须重写——这里是 React 19 运行时，不是 DOM 字符串。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export const name = 'research-board'
/** 客户端插件同样用 inject 声明依赖：slots 就绪后才激活 */
export const inject = ['slots']

/** ctx.slots 的最小结构契约（见文件头类型说明） */
interface SlotsLike {
  inject(key: string, contribute: () => void): void
  register(options: { name: string; id: string; order: number }, component: () => unknown): () => void
}

export function apply(ctx: Context): void {
  const slots = ctx.get('slots') as SlotsLike | undefined
  if (!slots) {
    console.warn('[research-board] slots 服务未就绪，看板图标未注册')
    return
  }

  ctx.effect(() => {
    let dispose: (() => void) | undefined
    slots.inject('sidebar.panellist', () => {
      dispose = slots.register(
        { name: 'sidebar.panellist', id: 'research-board', order: 500 },
        ResearchBoardIcon,
      )
    })
    return () => dispose?.()
  })
}

/** 侧栏图标行。owner 会传入 size / active，这里先给一个稳定占位。 */
function ResearchBoardIcon() {
  return (
    <div
      aria-label="投研工作台"
      style={{
        width: '20px',
        height: '20px',
        borderRadius: '4px',
        background: '#E6F1FB',
        border: '0.5px solid #185FA5',
      }}
    />
  )
}
