/**
 * 工具面：24 个工具是**常驻**还是**按需**。
 *
 * 为什么要有这个东西：24 个工具的定义挂在每一轮上下文里，跟这一轮写不写小说无关，
 * 合计 26,076 字符（1.11.6 折过一轮之后仍是这个数）。一个只在偶尔写小说的人，
 * 每一轮都在为这 26k 付钱。
 *
 * 关掉之后模型只看得见两个入口：`novel_open`（开门）和 `novel_list`（看书库）。
 * 它调一次 `novel_open`，下一个模型步就能看见整套工具——host 每个 step 调一次
 * `tools.resolve({agent})`（dsh-agent-loop 的 prepare 那一步），条件在那里现算，
 * 所以是同一轮里"下一步就可见"，不需要用户再说一句话。
 *
 * 三条不能赌的事：
 *   1. **条件抛错会让整个 step 准备失败**（dsh-tools 的 resolve 把异常包成
 *      ToolActivationError 往上抛）。所以 visible() 里所有东西都包在 try 里，
 *      出错一律放行。
 *   2. **认不出调用者时放行**，不是隐藏。隐藏的后果是"工具永远不在"，而工具不在
 *      时用户看不出错，只会以为插件坏了。宁可少省几个 token。
 *   3. **状态必须落盘**：不解锁的会话重启后应该还是不解锁；解锁过的会话重启后
 *      不该被重新关起来（那会让正在写的对话突然看不见工具）。
 *
 * 文件是 `_surface.json`，落在书库根目录（和 `_auto.json` 同一层）：
 *   { mode: 'lazy' | 'all', agents: { [agentId]: { at, slug? } } }
 * 跨进程只做到"写不互相吞"：另一个窗口把 mode 改掉，本窗口要重读文件才知道
 * （见 refresh）。做到租约那个级别不值得——这个开关不需要强一致。
 */
import fs from 'node:fs'
import path from 'node:path'
import { rootDir } from './store.js'

export const SURFACE_FILE = '_surface.json'

/** 永远可见的两个入口。它们不参与 when 条件，所以模型至少知道这个插件存在。 */
export const ALWAYS_ON = new Set(['novel_open', 'novel_list'])

/** mode 只有两个值。写错了按默认走，不报错——这是个开关，不是命令。 */
export function normalizeMode(value) {
  const v = String(value || '').trim().toLowerCase()
  return v === 'all' ? 'all' : 'lazy'
}

/** agents 表最多记这么多会话，超了从最老的开始丢（避免这个文件无限长）。 */
const MAX_AGENTS = 200

export function createSurface(config = {}) {
  const root = rootDir(config)
  const file = path.join(root, SURFACE_FILE)
  // 配置里的默认值：没写过 _surface.json 时用它。cordis.patch.yml 里能写 surface: all。
  const configMode = normalizeMode(config.surface)
  let state = { mode: configMode, agents: {} }
  let stamp = 0 // 读盘时的 mtime，用来发现"另一个窗口改过"
  let loaded = false

  function read() {
    try {
      const st = fs.statSync(file)
      const mtime = st.mtimeMs || st.mtime.getTime()
      if (loaded && mtime === stamp) return
      stamp = mtime
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      const agents = {}
      for (const [k, v] of Object.entries((raw && raw.agents) || {})) {
        if (!k) continue
        agents[k] = { at: Number(v && v.at) || 0, slug: (v && v.slug) || '' }
      }
      state = { mode: normalizeMode(raw && raw.mode), agents }
      loaded = true
    } catch {
      // 文件不存在 / 坏了：用配置里的默认值，不建文件（等真的改一次再建）
      if (!loaded) {
        state = { mode: configMode, agents: {} }
        loaded = true
      }
    }
  }

  function flush() {
    try {
      fs.mkdirSync(root, { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      fs.renameSync(tmp, file)
      try {
        const st = fs.statSync(file)
        stamp = st.mtimeMs || st.mtime.getTime()
        // 刚写完的那份就是内存里这份：把节流窗口一并推后，别马上又读一遍
        checkedAt = Date.now()
      } catch {
        /* 读不到 mtime 就下次再说 */
      }
    } catch {
      /* 写不进去不该让工具失败：内存里那份仍然是新的 */
    }
  }

  /**
   * 重新对齐盘上那份。**必须定期走到**，否则另一窗口改了开关本窗口看不见。
   *
   * 以前每个读接口都是 `if (!loaded) read()`——首读写过一次之后就再也不碰盘，
   * 于是 read() 里那套 mtime 判断一次都执行不到。用户在 A 窗口把开关拨成「常驻」，
   * B 窗口里的模型还是看不见工具，面板上那句"切换不用重启"只在同一个进程里成立。
   *
   * 节流 250ms：visible() 是每个 step 每个被门控的工具都调一次（二十几次），
   * 一次 statSync 约 5–20µs，重复 20 遍也就半毫秒——但没必要，250ms 内只认一次。
   */
  let checkedAt = 0
  const REFRESH_MS = 250
  function refresh() {
    if (!loaded) return read()
    const now = Date.now()
    if (now - checkedAt < REFRESH_MS) return
    checkedAt = now
    read()
  }

  /** 每步都会调（23 个工具 × 每个 step），所以读盘被 refresh 节流挡住了。 */
  function mode() {
    refresh()
    return state.mode
  }

  function unlocked(agentId) {
    refresh()
    const id = String(agentId || '')
    return Boolean(id && state.agents[id])
  }

  /**
   * 这一步要不要让这个 agent 看见这个工具。
   *
   * 绝不抛错（见文件头第 1 条）；认不出 agent 时放行（第 2 条）。
   */
  function visible(agent) {
    try {
      refresh()
      if (state.mode === 'all') return true
      const id = agent && (agent.id || agent.agentId)
      if (!id) return true
      return Boolean(state.agents[String(id)])
    } catch {
      return true
    }
  }

  function unlock(agentId, opts = {}) {
    refresh()
    const id = String(agentId || '')
    if (!id) return false
    if (state.mode === 'all') return false
    const prev = state.agents[id]
    const slug = String(opts.slug || '') || (prev && prev.slug) || ''
    // 已经在册且没有新信息：一次盘都不碰。这个函数会被自动推进每轮调一次
    // （agentForSlug 里那一下），写成"每次都 flush"就是每几秒一次无意义的写盘。
    if (prev && prev.slug === slug) return false
    state.agents[id] = { at: Date.now(), slug }
    // 只留最近的 MAX_AGENTS 个
    const keys = Object.keys(state.agents)
    if (keys.length > MAX_AGENTS) {
      keys
        .sort((a, b) => (state.agents[a].at || 0) - (state.agents[b].at || 0))
        .slice(0, keys.length - MAX_AGENTS)
        .forEach((k) => delete state.agents[k])
    }
    flush()
    return true
  }

  function setMode(value) {
    refresh()
    const next = normalizeMode(value)
    const changed = next !== state.mode
    state.mode = next
    flush()
    return changed
  }

  /** 面板/路由用的快照。 */
  function stateOf(agentId) {
    refresh()
    const id = String(agentId || '')
    return {
      mode: state.mode,
      alwaysOn: [...ALWAYS_ON],
      unlockedCount: Object.keys(state.agents).length,
      // 面板不知道当前对话的 agentId，所以这里只回"本进程见过的最后一个"
      last: Object.entries(state.agents)
        .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
        .slice(0, 5)
        .map(([k, v]) => ({ id: k, at: v.at, slug: v.slug })),
      thisAgent: id ? { id, unlocked: Boolean(state.agents[id]) } : null,
      file,
    }
  }

  /** 工具回执里那一行提示。模型看到它就知道"还有一整套工具没打开"。 */
  function hint(agentId) {
    if (mode() === 'all') return ''
    if (unlocked(agentId)) return ''
    return '工具面：按需 —— 现在只有这一个入口可见。要读写正文/大纲/设定，先调 `novel_open`（一次就够，之后本会话里 24 个工具都在）。'
  }

  return { file, mode, visible, unlocked, unlock, setMode, stateOf, hint }
}
