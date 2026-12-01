/**
 * DSH 的工作区列表。
 *
 * 为什么要读它：DSH 的侧栏是"工作区 → 其中的会话"，会话按 cwd 分目录存。
 * 插件新开的对话要出现在用户眼前那一栏里，cwd 就必须是**某个已登记的工作区**。
 * 让用户手打 `E:\小说` 太容易打错一个字符，而错了的表现是"看不见"，很难自查。
 *
 * 数据源是宿主自己的 storages/workspace.json（只读）。它属于内部格式，所以：
 *   · 读不到就返回空数组，绝不抛；
 *   · 调用方必须能在空数组下退回"现有对话用过的 cwd"。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv && fromEnv.trim() ? fromEnv.trim() : path.join(os.homedir(), '.dsh')
}

/** [{ path, title, sessions }]，按 title 排序；读不到就 []。 */
export function loadWorkspaces() {
  const file = path.join(dshHome(), 'storages', 'workspace.json')
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const table = raw && raw.tables && raw.tables.workspaces
    const list = table && typeof table === 'object' ? Object.values(table) : []
    const out = []
    for (const w of list) {
      const p = String((w && w.path) || '').trim()
      if (!p) continue
      out.push({
        path: p,
        title: String((w && w.title) || path.basename(p)),
        sessions: Array.isArray(w && w.sessionIds) ? w.sessionIds.length : 0,
      })
    }
    out.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
    return out
  } catch {
    return []
  }
}
