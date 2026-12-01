/**
 * 底层写作技能库。
 *
 * 技能不是"文风标尺"：标尺是一串数值区间（句均 11–16 字、短句率 28%–51%），
 * 技能是**可判定的动作**（"每场戏里至少有一次没人回答的问题"、"打脸不许由主角自己宣布"）。
 * 前者能统计出来，后者只能读出来。
 *
 * 插件里不调模型，所以分两步：
 *   1. `skillBrief()` 把"读哪些书、按什么要求提炼、输出什么格式"写成一份说明（口令）；
 *   2. agent 读完书，调 `novel_skill action=add` 把结果写回来，池子那边自动标记炼化。
 *
 * 存 `书库/_skills.json`。勾选中的技能会进 `novel_context` 的硬约束。
 */

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { rootDir } from './store.js'

const SCHEMA = 1

/** 空库。只有"文件确实不存在"才走这里，别的异常一律往上抛（见 loadSkills）。 */
function emptySkills() {
  return { version: SCHEMA, updatedAt: '', skills: [] }
}

export function skillPath(config = {}) {
  return path.join(rootDir(config), '_skills.json')
}

function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const skills = (Array.isArray(src.skills) ? src.skills : [])
    .filter((x) => x && typeof x === 'object')
    .map((x, i) => ({
      id: String(x.id || `s${i + 1}`),
      title: String(x.title || `技能 ${i + 1}`),
      genre: String(x.genre || ''),
      summary: String(x.summary || ''),
      rules: (Array.isArray(x.rules) ? x.rules : []).map(String).filter(Boolean),
      tags: (Array.isArray(x.tags) ? x.tags : []).map(String).filter(Boolean),
      enabled: x.enabled !== false,
      sourceFiles: (Array.isArray(x.sourceFiles) ? x.sourceFiles : []).map(String).filter(Boolean),
      requirements: String(x.requirements || ''),
      createdAt: String(x.createdAt || ''),
    }))
  return { version: SCHEMA, updatedAt: String(src.updatedAt || ''), skills }
}

/**
 * 读技能库。
 *
 * 这里原来把**三种情况**都 catch 成空库返回：文件不存在、JSON 坏、读不到（被占锁／没权限）。
 * 而 `addSkill` / `toggleSkill` / `updateSkill` / `removeSkill` 全是「读 → 改 → 写回」，
 * 于是空库会被原样写回磁盘：**一次截断 + 再点一次"加一条" = 整库清空**，
 * 回执照旧说"技能已入库"，原来那几条连备份都没有。
 *
 * 现在的口径和 `lib/pool.js:76-99` 一致：
 *   · 只有 ENOENT（文件真不存在）算空库——那才是"第一次用"；
 *   · 其余读失败抛出，宁可这一步失败，也不拿空库去覆盖；
 *   · JSON 坏同样抛出，并先复制一份 `<文件>.corrupt-<大小>-<mtime>` 留证——
 *     坏文件多半还能手工救回几条规则，覆盖掉就一条都不剩了。
 *
 * **抛与不抛的分工**（这条分界是刻意的）：
 *   · 会**写回**的路径（上面那四个）必须抛 —— 那是"悄悄毁数据"的地方；
 *   · 只**读**的路径（`enabledSkills`，`novel_context` 每章都走一次）兜住，
 *     见那里的注释：一份附加文件坏掉不该把正在写的对话卡死。
 *
 * 调用方（`lib/index.js` 的工具执行体、HTTP 路由）本来就有 try/catch，
 * 抛出去的结果是回执上的「## 没做成 + 原因」，不会再出现"假成功"。
 */
export function loadSkills(config = {}) {
  const file = skillPath(config)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptySkills()
    const why = (error && error.code) || (error && error.message) || '未知错误'
    throw new Error(`技能库文件读不出来（${why}）：${file}。先确认它没被别的程序占着，再重试。`)
  }
  try {
    return normalize(JSON.parse(raw))
  } catch (error) {
    const bak = corruptBackup(file)
    throw new Error(
      `技能库文件损坏（${(error && error.message) || 'JSON 解析失败'}）。原文已留一份：${bak}。` +
        '把要救的规则抄出来之后，删掉这份坏文件，下次写入会重新起一个空库。',
    )
  }
}

/**
 * 坏文件的留证副本：名字带上**文件的大小与 mtime**，同一份坏文件只留一份。
 *
 * 为什么不能只用时间戳：只读路径（`enabledSkills`）每装配一章就跑一次，
 * 一份坏文件在长篇里能被读上千次——按时间戳命名，书库根目录会被几百份同样的坏文件填满，
 * 而用户只会看到"每次写正文都多一个怪文件"。用大小+mtime 当指纹之后，
 * "同一份坏文件"重复读只留一份；文件真的又变了（用户手改过）才再留一份。
 */
function corruptBackup(file) {
  let stamp = ''
  try {
    const st = fs.statSync(file)
    stamp = `${st.size}-${Math.round(st.mtimeMs)}`
  } catch {
    stamp = String(Date.now())
  }
  const bak = `${file}.corrupt-${stamp}`
  if (fs.existsSync(bak)) return bak
  try {
    fs.copyFileSync(file, bak)
  } catch {
    /* 留证失败也要把话说完：调用方的报错里照样给出路径 */
  }
  return bak
}

/**
 * 写技能库：原子写（写 tmp → rename）。
 *
 * 为什么要 tmp 而不是直接覆写：`addSkill` 是「读 → 改 → 写回」的第三步，
 * 写到一半断电／磁盘满，直接覆写会把**上一版**也搭进去；rename 在同一个卷上是原子的，
 * 最坏情况只是留下一个孤儿 tmp 文件。
 *
 * tmp 名带 uuid 而不是只用 pid：同一台机器上两个 DSH 进程（两个窗口、或者重启时旧的
 * 还没退干净）pid 不同但**这一层并不保证唯一**，撞名就会交叉覆盖。理由与
 * `lib/store.js` 的 writeFileAtomic 相同（那个函数没有导出，这里不复用是为了不把
 * 新依赖倒进 store.js——store 已经 import 了 knife/officialese，绕回去就是循环依赖）。
 */
export function saveSkills(config, data) {
  const file = skillPath(config)
  const next = normalize(data)
  next.updatedAt = new Date().toISOString()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    // 失败要把 tmp 清掉：一次失败留一个垃圾文件，加十条失败就在书库根目录堆十个。
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* 清不掉就算了，不能盖住真正的错误 */
    }
    throw error
  }
  return next
}

function nextId(list) {
  let max = 0
  for (const item of list) {
    const m = /^s(\d+)$/.exec(String(item.id || ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `s${max + 1}`
}

export function addSkill(config, { title = '', genre = '', summary = '', rules = [], tags = [], sourceFiles = [], requirements = '', enabled = true } = {}) {
  const data = loadSkills(config)
  const clean = (Array.isArray(rules) ? rules : []).map((r) => String(r).trim()).filter(Boolean)
  if (!clean.length) return { ok: false, reason: '技能里一条规则都没有' }
  const skill = {
    id: nextId(data.skills),
    title: String(title || `技能 ${data.skills.length + 1}`),
    genre: String(genre || ''),
    summary: String(summary || ''),
    rules: clean,
    tags: [...new Set((tags || []).map(String).filter(Boolean))],
    enabled: enabled !== false,
    sourceFiles: (sourceFiles || []).map(String).filter(Boolean),
    requirements: String(requirements || ''),
    createdAt: new Date().toISOString(),
  }
  data.skills.push(skill)
  saveSkills(config, data)
  return { ok: true, skill, skills: loadSkills(config).skills }
}

export function toggleSkill(config, id, enabled) {
  const data = loadSkills(config)
  const skill = data.skills.find((x) => x.id === id)
  if (!skill) return { ok: false, reason: '没有这条技能' }
  skill.enabled = Boolean(enabled)
  saveSkills(config, data)
  return { ok: true, skill, skills: loadSkills(config).skills }
}

export function updateSkill(config, id, patch = {}) {
  const data = loadSkills(config)
  const skill = data.skills.find((x) => x.id === id)
  if (!skill) return { ok: false, reason: '没有这条技能' }
  if (patch.title) skill.title = String(patch.title)
  if (patch.genre != null) skill.genre = String(patch.genre)
  if (patch.summary != null) skill.summary = String(patch.summary)
  if (patch.rules) skill.rules = patch.rules.map(String).filter(Boolean)
  if (patch.tags) skill.tags = [...new Set(patch.tags.map(String).filter(Boolean))]
  if (patch.requirements != null) skill.requirements = String(patch.requirements)
  saveSkills(config, data)
  return { ok: true, skill, skills: loadSkills(config).skills }
}

export function removeSkill(config, id) {
  const data = loadSkills(config)
  const before = data.skills.length
  data.skills = data.skills.filter((x) => x.id !== id)
  if (data.skills.length === before) return { ok: false, reason: '没有这条技能' }
  saveSkills(config, data)
  return { ok: true, skills: loadSkills(config).skills }
}

/**
 * 技能库体检：坏文件**不抛**，只报"读不出来 + 为什么"。
 *
 * 给只读路径与"包头要说一句"的地方用。形状固定：
 *   { ok, file, count, reason } —— count 是**库里一共几条**（不是按题材过滤后的条数）；
 *   ok=false 时 reason 就是给作者看的那句话（带文件路径和"删掉它会重新起一个空库"的处置办法）。
 *
 * 为什么单独有一条：`novel_context` 需要一句能在包头印出来的话，而它不该为此
 * 自己去认文件格式。这条就是那件事的唯一出口（`enabledSkills()` 里那份 `health`
 * 形状与它一致，只是顺手带出来的——两条都是"读一次，把状态和结果一起给"）。
 */
export function skillsHealth(config = {}) {
  const file = skillPath(config)
  try {
    const data = loadSkills(config)
    return { ok: true, file, count: data.skills.length, reason: '' }
  } catch (error) {
    return { ok: false, file, count: 0, reason: (error && error.message) || String(error) }
  }
}

/**
 * 勾选中的技能，按题材过滤：没写题材的算通用。
 *
 * 这是**只读**路径（`novel_context` 每章装配都走它），所以它和写路径的口径不一样：
 * **坏文件不抛**，返回空数组让这一章的上下文照常装出来。
 *
 * 为什么必须这样分：技能库是书库根目录里的一份附加文件，它坏了应该只让"技能规则"
 * 这一节缺一块；若为它抛错，整条上下文装配失败，正在写的那一章的对话会当场卡死——
 * 那是个比"没有注入技能"严重得多的新故障模式（A6 要治的是**覆盖丢数据**，不是让读路径硬失败）。
 *
 * 但"不静默"同样不能少：返回的数组上挂了一个**非枚举**的 `health`
 * （形状同 `skillsHealth()`），装配时把它印成一句话就行：
 *   「技能库读不出来，这一章没有注入任何技能规则（<路径>）：<原因>」
 * 非枚举是为了不影响 `skills.length` / `.map()` / `JSON.stringify()`——
 * 数组还是那个数组，只是多带了一行状态。
 */
export function enabledSkills(config, genre = '') {
  const g = String(genre || '')
  const file = skillPath(config)
  let health = { ok: true, file, count: 0, reason: '' }
  let list = []
  try {
    const data = loadSkills(config)
    health = { ok: true, file, count: data.skills.length, reason: '' }
    list = data.skills.filter((s) => s.enabled && (!s.genre || !g || s.genre === g))
  } catch (error) {
    health = { ok: false, file, count: 0, reason: (error && error.message) || String(error) }
  }
  Object.defineProperty(list, 'health', { value: health, enumerable: false })
  return list
}

/**
 * 提炼说明（口令正文）。
 * 它的读者是 agent，不是用户：要说清"读哪些、按什么要求、输出成什么形状"，
 * 否则提炼结果会是一堆形容词，回到上下文里等于没写。
 */
export function skillBrief({ files = [], title = '', genre = '', requirements = '', chapters = 0 } = {}) {
  const list = (files || []).map(String).filter(Boolean)
  const lines = []
  lines.push(`# 技能提炼 brief · ${title || '未命名组'}`)
  lines.push('')
  lines.push(`要读 ${list.length} 本：`)
  lines.push('')
  for (const file of list) lines.push(`- \`${file}\``)
  if (chapters) lines.push('')
  lines.push('')
  lines.push('## 用户给的提取要求')
  lines.push('')
  lines.push(requirements ? requirements.trim() : '（没写：按下面的默认口径提炼）')
  lines.push('')
  lines.push('## 默认口径')
  lines.push('')
  lines.push('- 只提取**能判定的动作**：写成一条，别人照着能检查这一章有没有做到。')
  lines.push('- 不写形容词和态度（"文笔要利落"这种不算技能，"每段不超过三句"才算）。')
  lines.push('- 不写具体句子、不抄原句；抽出来的是结构。')
  lines.push('- 一条一件事，8–15 条。宁少不凑：凑出来的条目会把真正有用的挤掉。')
  lines.push('- 每条以动词或"不"开头，长度控制在 40 字以内。')
  lines.push('')
  lines.push('## 输出')
  lines.push('')
  lines.push('读完之后调用：')
  lines.push('')
  lines.push('```')
  lines.push(
    `novel_skill ${JSON.stringify({
      action: 'add',
      title: title || '未命名技能',
      genre: genre || '',
      rules: ['第一条', '第二条', '…'],
      sourceFiles: list,
      requirements: requirements || '',
    })}`,
  )
  lines.push('```')
  lines.push('')
  lines.push('`sourceFiles` 原样带上——池子靠它把这几本标成"已炼化"，不带就会一直躺在未炼化里。')
  lines.push('')
  lines.push('## 不要做什么')
  lines.push('')
  lines.push('- 不要把这批书的世界观、人物、情节写成技能；技能只描述"怎么写"。')
  lines.push('- 不要把同一件事拆成好几条凑数。')
  lines.push('- 不要写"要写得好看"这类无法判定的要求。')
  return lines.join('\n')
}
