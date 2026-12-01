/**
 * 炼化池：待蒸馏的样本书清单。
 *
 * 为什么要有这个东西：文风标尺是"从一批样书里量出来的"，但"哪几本、量没量过、算哪一组"
 * 这些事在对话里记不住。池子把这件记账的活落到磁盘上——文件、分组、标签、炼没炼过。
 *
 * 它不属于任何一本书，所以放在书库根目录，跟 `_styles/` 平级：
 *   `_pool.json`        文风池（蒸馏成文风标尺）
 *   `_skill-pool.json`  技能池（蒸馏成底层写作技能）
 * 两个池子结构一样，逻辑共用，靠 opts.file 区分。
 *
 * 三个约束：
 *   1. 只记路径，不搬文件。用户的书在哪就在哪，池子只是索引。
 *   2. 路径按 realpath 归一后比对（Windows 大小写不敏感），同一个文件拖两次不会变两条。
 *   3. 炼化完成后由对应工具反向标记——口令里带的那几个文件，存完自动从"未炼化"里消失。
 */

import fs from 'node:fs'
import path from 'node:path'
import { rootDir } from './store.js'

const SCHEMA = 1
export const POOL_FILE = '_pool.json'
export const SKILL_POOL_FILE = '_skill-pool.json'

export function poolPath(config = {}, opts = {}) {
  return path.join(rootDir(config), opts.file || POOL_FILE)
}

function emptyPool() {
  return { version: SCHEMA, updatedAt: '', items: [], groups: [] }
}

function normalizePool(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const items = (Array.isArray(src.items) ? src.items : [])
    .filter((x) => x && typeof x.path === 'string' && x.path.trim())
    .map((x, i) => ({
      id: String(x.id || `p${i + 1}`),
      path: String(x.path),
      name: String(x.name || path.basename(x.path)),
      bytes: Number(x.bytes) || 0,
      chapters: Number(x.chapters) || 0,
      groupId: x.groupId ? String(x.groupId) : '',
      tags: (Array.isArray(x.tags) ? x.tags : []).map(String).filter(Boolean),
      status: x.status === 'refined' ? 'refined' : 'raw',
      addedAt: String(x.addedAt || ''),
      refinedAt: String(x.refinedAt || ''),
      styleId: String(x.styleId || ''),
      // 单本自己的题材：没进组、或者组不填题材时用它。
      // 没有它就等于"这本书永远炼不了"——标尺必须知道能用在哪。
      genre: String(x.genre || ''),
      // 技能池专用：这本书要"提取什么"。空着就是交给提取口令去判断。
      requirements: String(x.requirements || ''),
    }))
  const groups = (Array.isArray(src.groups) ? src.groups : []).map((g, i) => ({
    id: String(g.id || `g${i + 1}`),
    title: String(g.title || `第 ${i + 1} 组`),
    genre: String(g.genre || ''),
    // 组只会在两个分区里：未炼化 / 已炼化。组的归属决定组员的归属。
    section: g.section === 'refined' ? 'refined' : 'raw',
    tags: (Array.isArray(g.tags) ? g.tags : []).map(String).filter(Boolean),
    createdAt: String(g.createdAt || ''),
  }))
  return { version: SCHEMA, updatedAt: String(src.updatedAt || ''), items, groups }
}

/**
 * 读池子。
 *
 * 这里原来把**三种情况**都当成空池返回：文件不存在、JSON 坏、读不到（被占锁/没权限）。
 * 而所有写操作都是「loadPool → 改 → savePool」，于是空池被原样写回磁盘——
 * 一次截断或一次占锁，下一次「加一本书」就把整个池子清空了，回执照旧说"已加入"。
 * 现在只有 ENOENT 算空池；其余一律抛出并留证，宁可这一步失败，也不覆盖。
 */
export function loadPool(config = {}, opts = {}) {
  const file = poolPath(config, opts)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptyPool()
    throw new Error(`池子文件读不出来（${error.code || error.message}）：${file}。先确认它没被别的程序占着，再重试。`)
  }
  try {
    return normalizePool(JSON.parse(raw))
  } catch (error) {
    const bak = `${file}.corrupt-${Date.now()}`
    try {
      fs.copyFileSync(file, bak)
    } catch {
      /* 留证失败也要把话说完 */
    }
    throw new Error(
      `池子文件损坏（${error.message}）。原文已留一份：${bak}。` +
        '确认那份里没有要救的东西之后，把它和坏文件一起删掉，会重新起一个空池。',
    )
  }
}

export function savePool(config, pool, opts = {}) {
  const file = poolPath(config, opts)
  const data = normalizePool(pool)
  data.updatedAt = new Date().toISOString()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // tmp 带 pid：两个进程同时写不会互相踩到同一个临时文件
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 清不掉就留着，但不能盖住真正的错误 */
    }
    throw error
  }
  return data
}

/** 路径归一：绝对、去尾斜杠、Windows 下小写。用来判重和匹配。 */
export function keyOfPath(p) {
  let abs = String(p || '').trim()
  if (!abs) return ''
  try {
    abs = path.resolve(abs)
  } catch {
    /* 解析不了就用原串 */
  }
  abs = abs.replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function nextId(list, prefix) {
  let max = 0
  for (const item of list) {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(item.id || ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}${max + 1}`
}

/** 估章数：只数「第N章」这种标记，数不出来就是 0（不假装知道）。 */
export function estimateChapters(text) {
  // 中间允许空格/全角空格：「第 1 章」和「第1章」都是真写法，
  // 只认后者的话，用「第 1 章」分章的样书会显示 0 章、标尺也切不出章。
  const hits = String(text || '').match(/第\s*[0-9零一二三四五六七八九十百千两]{1,6}\s*章/g)
  return hits ? hits.length : 0
}

/**
 * 加文件。逐个校验：不存在 / 不是文件 / 重复 / 太大（>80MB 直接拒，量它也没意义）。
 * 返回 added / skipped，skipped 带原因——面板要把"为什么没加进来"原样显示。
 */
export function addFiles(config, paths = [], opts = {}) {
  const pool = loadPool(config, opts)
  const known = new Set(pool.items.map((x) => keyOfPath(x.path)))
  const added = []
  const skipped = []
  for (const raw of paths) {
    const p = String(raw || '').trim()
    if (!p) continue
    const key = keyOfPath(p)
    if (known.has(key)) {
      skipped.push({ path: p, reason: '已经在池子里了' })
      continue
    }
    let stat = null
    try {
      stat = fs.statSync(p)
    } catch {
      skipped.push({ path: p, reason: '找不到这个文件' })
      continue
    }
    if (!stat.isFile()) {
      skipped.push({ path: p, reason: '不是一个文件' })
      continue
    }
    if (stat.size > 80 * 1024 * 1024) {
      skipped.push({ path: p, reason: `文件太大（${(stat.size / 1048576).toFixed(0)} MB），超过 80 MB` })
      continue
    }
    // 章数：只读头 200KB 数「第N章」，避免把一个 50MB 的 txt 整个读进内存
    let chapters = 0
    try {
      const fd = fs.openSync(p, 'r')
      const buf = Buffer.alloc(Math.min(200 * 1024, stat.size))
      fs.readSync(fd, buf, 0, buf.length, 0)
      fs.closeSync(fd)
      chapters = estimateChapters(buf.toString('utf8'))
    } catch {
      chapters = 0
    }
    const ext = path.extname(p)
    const item = {
      id: nextId(pool.items, 'p'),
      path: path.resolve(p),
      name: path.basename(p).replace(new RegExp(`${ext.replace(/\./g, '\\.')}$`), ''),
      bytes: stat.size,
      chapters,
      groupId: '',
      tags: [],
      status: 'raw',
      addedAt: new Date().toISOString(),
      refinedAt: '',
      styleId: '',
      requirements: '',
    }
    pool.items.push(item)
    known.add(key)
    added.push(item)
  }
  if (added.length) savePool(config, pool, opts)
  return { pool: loadPool(config, opts), added, skipped }
}

export function updateItem(config, id, patch = {}, opts = {}) {
  const pool = loadPool(config, opts)
  const item = pool.items.find((x) => x.id === id)
  if (!item) return { ok: false, reason: '池子里没有这一条' }
  if (patch.groupId != null) {
    item.groupId = String(patch.groupId)
    // 进组就跟着组走：组在哪个分区，它就属于哪个分区。
    if (item.groupId) {
      const group = pool.groups.find((x) => x.id === item.groupId)
      if (group) {
        item.status = group.section
        item.refinedAt = group.section === 'refined' ? new Date().toISOString() : ''
        if (group.section === 'raw') item.styleId = ''
      }
    }
  }
  if (patch.tags) item.tags = [...new Set(patch.tags.map((t) => String(t).trim()).filter(Boolean))]
  if (patch.name) item.name = String(patch.name)
  if (patch.genre != null) item.genre = String(patch.genre).trim()
  if (patch.requirements != null) item.requirements = String(patch.requirements)
  if (patch.status === 'raw' || patch.status === 'refined') {
    // 单独改一本书的状态 = 它要退出这一组（组是"一起炼"的单位）
    if (patch.status !== item.status && item.groupId) item.groupId = ''
    item.status = patch.status
    item.refinedAt = patch.status === 'refined' ? new Date().toISOString() : ''
    if (patch.status === 'raw') item.styleId = ''
  }
  savePool(config, pool, opts)
  return { ok: true, pool: loadPool(config, opts) }
}

export function removeItem(config, id, opts = {}) {
  const pool = loadPool(config, opts)
  const before = pool.items.length
  pool.items = pool.items.filter((x) => x.id !== id)
  if (pool.items.length === before) return { ok: false, reason: '池子里没有这一条' }
  savePool(config, pool, opts)
  return { ok: true, pool: loadPool(config, opts) }
}

export function createGroup(config, { title = '', genre = '', tags = [], section = 'raw' } = {}, opts = {}) {
  const pool = loadPool(config, opts)
  const group = {
    id: nextId(pool.groups, 'g'),
    title: String(title || `第 ${pool.groups.length + 1} 组`),
    genre: String(genre || ''),
    section: section === 'refined' ? 'refined' : 'raw',
    tags: [...new Set((tags || []).map(String).filter(Boolean))],
    createdAt: new Date().toISOString(),
  }
  pool.groups.push(group)
  savePool(config, pool, opts)
  return { ok: true, group, pool: loadPool(config, opts) }
}

/**
 * 改组：名字 / 题材 / 标签 / 所在分区。
 * 换分区要把组员一起带走——"这一组炼完了"和"这一组还没炼"是同一件事的两面，
 * 只改组不改组员会留下一个既在已炼化、成员又算未炼化的怪状态。
 */
export function updateGroup(config, id, patch = {}, opts = {}) {
  const pool = loadPool(config, opts)
  const group = pool.groups.find((x) => x.id === id)
  if (!group) return { ok: false, reason: '没有这一组' }
  if (patch.title) group.title = String(patch.title)
  if (patch.genre != null) group.genre = String(patch.genre)
  if (patch.tags) group.tags = [...new Set(patch.tags.map(String).filter(Boolean))]
  if (patch.section === 'raw' || patch.section === 'refined') {
    group.section = patch.section
    for (const item of pool.items) {
      if (item.groupId !== id) continue
      item.status = patch.section
      item.refinedAt = patch.section === 'refined' ? new Date().toISOString() : ''
      if (patch.section === 'raw') item.styleId = ''
    }
  }
  savePool(config, pool, opts)
  return { ok: true, pool: loadPool(config, opts) }
}

export function removeGroup(config, id, opts = {}) {
  const pool = loadPool(config, opts)
  const existed = pool.groups.some((x) => x.id === id)
  if (!existed) return { ok: false, reason: '没有这一组' }
  pool.groups = pool.groups.filter((x) => x.id !== id)
  // 组没了，组员回到"未分组"，不跟着删——文件是用户的，池子只是索引
  for (const item of pool.items) if (item.groupId === id) item.groupId = ''
  savePool(config, pool, opts)
  return { ok: true, pool: loadPool(config, opts) }
}

/**
 * 炼化完：口令里带的那几个文件从"未炼化"变"已炼化"。
 * 只动状态，不动文件。匹配不上（文件被挪走、路径写法不同）就跳过，不报错。
 *
 * 组也要跟着归位：一组里的书都炼完了，这个组还挂在「未炼化」里显示 0 本，
 * 看上去就像"炼化完什么都没发生"。反过来，组里又放进了没炼的书，它要回未炼化。
 */
export function markRefined(config, paths = [], styleId = '', opts = {}) {
  const pool = loadPool(config, opts)
  const keys = new Set(paths.map(keyOfPath).filter(Boolean))
  let changed = 0
  for (const item of pool.items) {
    if (!keys.has(keyOfPath(item.path))) continue
    item.status = 'refined'
    item.refinedAt = new Date().toISOString()
    item.styleId = styleId
    changed += 1
  }
  if (changed) {
    for (const group of pool.groups) {
      const members = pool.items.filter((x) => x.groupId === group.id)
      if (!members.length) continue
      group.section = members.some((x) => x.status === 'raw') ? 'raw' : 'refined'
    }
    savePool(config, pool, opts)
  }
  return { changed, pool: loadPool(config, opts) }
}

/** 把池子按"组"分桶：同一个组的书要一起炼。没分组的每本单独一桶。 */
export function bucketRaw(config, opts = {}) {
  const pool = loadPool(config, opts)
  const raw = pool.items.filter((x) => x.status === 'raw')
  const groups = new Map(pool.groups.map((g) => [g.id, g]))
  const buckets = new Map()
  for (const item of raw) {
    const key = item.groupId && groups.has(item.groupId) ? item.groupId : `solo:${item.id}`
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(item)
  }
  return { pool, groups, buckets }
}

/**
 * 文风池的炼化口令：每组一条 novel_style save。
 *
 * 口令要能**独立站得住**：粘到对话里就是一句可执行的活儿，不用再解释"存哪儿"。
 * 所以每条前面带一句人话（存进文风库、按题材归档、存完池子自动归位），
 * 后面才是那行 JSON。group 没填题材时也照给，但把 `missing` 标出来——
 * 面板据此提示"先填题材"，而不是让 agent 跑到一半被拒。
 */
export function buildCommands(config, opts = {}) {
  const { groups, buckets } = bucketRaw(config, opts)
  const commands = []
  for (const [key, items] of buckets) {
    const group = groups.get(key) || null
    const label = group ? group.title : items[0].name
    // 题材：组的题材优先；没进组（或组没填）时看这几本自己的题材。
    // 都不填就是真不知道，标 `missing` 让面板拦住——标尺没有题材等于没有尺度。
    const ownGenres = [...new Set(items.map((x) => String(x.genre || '').trim()).filter(Boolean))]
    const genre = group && group.genre ? String(group.genre) : ownGenres.length === 1 ? ownGenres[0] : ''
    const paths = items.map((x) => x.path)
    const args = { action: 'save' }
    if (paths.length === 1) args.file = paths[0]
    else args.files = paths
    args.genre = genre
    args.label = label
    const missing = genre ? [] : ['genre']
    const head = genre
      ? `把下面${items.length > 1 ? `这 ${items.length} 本` : '这一本'}炼成一份标尺，存进文风库（题材：${genre}）：`
      : `把下面${items.length > 1 ? `这 ${items.length} 本` : '这一本'}炼成一份标尺——但「${label}」还没填题材，标尺不知道能用在哪，先补题材再跑：`
    commands.push({
      key,
      label,
      genre,
      ids: items.map((x) => x.id),
      paths,
      missing,
      text: `${head}\nnovel_style ${JSON.stringify(args)}`,
    })
  }
  return { commands, total: groups.size ? buckets.size : commands.length }
}

/**
 * 技能池的炼化口令：每组一条 novel_skill brief。
 * 技能是定性的，量不出来——口令只负责把"读哪些书、按什么要求提炼"说清楚，
 * 提炼由 agent 做，做完回来调 novel_skill add，池子这边自动标记。
 *
 * 所以口令里必须把**最后那一步**写死：只给 brief 的话，agent 往往把提炼结果
 * 贴在对话里就停了，库里一本都没有。这里直接说明"提炼完必须写进技能库"。
 */
export function buildSkillCommands(config, opts = {}) {
  const { groups, buckets } = bucketRaw(config, opts)
  const commands = []
  for (const [key, items] of buckets) {
    const group = groups.get(key) || null
    const label = group ? group.title : items[0].name
    const requirements = [...new Set(items.map((x) => String(x.requirements || '').trim()).filter(Boolean))].join('；')
    const args = {
      action: 'brief',
      files: items.map((x) => x.path),
      title: label,
    }
    if (group && group.genre) args.genre = group.genre
    if (requirements) args.requirements = requirements
    const missing = []
    if (!requirements) missing.push('requirements')
    const head =
      `读下面${items.length > 1 ? `这 ${items.length} 本` : '这一本'}、按备注提炼成底层写作技能，` +
      '提炼完**必须写进技能库**（`novel_skill` 的 `action:"add"`，`sourceFiles` 原样带上，池子会自动归位）；' +
      `${requirements ? `提炼要求：${requirements}。` : '这一组还没写提炼要求（备注），会提炼得比较泛。'}` +
      '\n先取提炼说明：'
    commands.push({
      key,
      label,
      genre: group ? group.genre : '',
      ids: items.map((x) => x.id),
      paths: items.map((x) => x.path),
      requirements,
      missing,
      text: `${head}\nnovel_skill ${JSON.stringify(args)}`,
    })
  }
  return { commands }
}
