/**
 * AI 解读开关（晨会摘要 / 研判报告各一个）。
 *
 * 为什么落在宿主进程而不是浏览器 localStorage：
 *   关掉 AI 之后最该省的是「那 15 次模型调用」，调用发生在生成那一侧（宿主进程），
 *   前端记住开关只能藏卡片、省不了钱和时间。所以开关写进
 *   `$DSH_HOME/research-workbench/ai.json`，生成时先读一遍。
 *
 * 默认全开：装完就该有 AI 解读，用户觉得慢或不想看再到右上角关。
 * 读写都不抛错——读不到按默认、写不进只警告，绝不让设置文件挡住生成。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const TAG = '[research-workbench]'
const FILE = 'ai.json'

export interface AiSettings {
  /** 晨会摘要的 AI 导读（1 次调用） */
  morning: boolean
  /** 研判报告的 AI 解读（每只标的 1 次调用） */
  report: boolean
}

export const AI_DEFAULTS: AiSettings = { morning: true, report: true }

/** 与 workbench.dataDir() 同一目录；这里单独拼路径，避免与 workbench 形成循环依赖。 */
function file(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'research-workbench', FILE)
}

/** 读设置：缺文件、坏 JSON、字段缺失一律回落默认值 true。 */
export function readAiSettings(): AiSettings {
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8')) as Partial<AiSettings> | null
    return {
      morning: typeof raw?.morning === 'boolean' ? raw.morning : AI_DEFAULTS.morning,
      report: typeof raw?.report === 'boolean' ? raw.report : AI_DEFAULTS.report,
    }
  } catch {
    return { ...AI_DEFAULTS }
  }
}

/** 只改传进来的那几项，其余保持原样；返回写后的完整设置。 */
export function writeAiSettings(patch: Partial<AiSettings>): AiSettings {
  const next: AiSettings = { ...readAiSettings() }
  if (typeof patch.morning === 'boolean') next.morning = patch.morning
  if (typeof patch.report === 'boolean') next.report = patch.report
  try {
    const target = file()
    mkdirSync(dirname(target), { recursive: true })
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(temp, target)
  } catch (error) {
    console.warn(`${TAG} AI 开关写盘失败（本次仍按新设置执行）：${error instanceof Error ? error.message : String(error)}`)
  }
  return next
}
