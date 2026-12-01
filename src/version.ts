/**
 * 插件版本号（构建时由 scripts/build.mjs 用 esbuild define 注入）。
 *
 * 为什么要专门搞一个常量：插件升级后最常见的「改了没生效」其实是宿主进程
 * 还拿着旧代码——dist 被覆盖了，但模块在启动时就 import 完了。把版本写进
 * 快照、再让页面拿自己的版本去比，就能一眼看出「结果是哪个版本生成的」，
 * 而不是靠人猜「到底重启了没」。
 */
declare const __RW_VERSION__: string

export const PLUGIN_VERSION: string = typeof __RW_VERSION__ === 'string' ? __RW_VERSION__ : 'dev'
