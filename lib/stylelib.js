/**
 * 文风库：把蒸馏出来的文风按题材存起来，写同题材的书时直接取用。
 *
 * 为什么必须分题材存：
 *   标尺量的是"这一本书长什么样"，不是"好文笔长什么样"。
 *   玄幻的段均 1.4 句、句均 28 字；都市对话文的对话比能到 40%、短句为主。
 *   把玄幻的区间套进都市，每一章都会被判"跑出区间"——那不是作者写错了，是尺子拿错了。
 *
 * 存储：<书库根>/_styles/<id>.json，外加一份 index.json 供快速列目录。
 * 这个目录没有 novel.json，scanProjects 会自动跳过，不会出现在书单里。
 */
import fs from 'node:fs'
import path from 'node:path'
import { normalizeProfile, styleRules } from './style.js'
import { safeName } from './text.js'
import { rootDir } from './store.js'

/**
 * 题材词表。`aliases` 收的是实际会被写出来的说法——用户和模型都不会老实只写"玄幻"。
 * 归一化只做"能对上就对上"，对不上就保留原串，绝不硬塞进某个类。
 */
export const GENRES = [
  { key: '玄幻', aliases: ['东方玄幻', '异世大陆', '高武', '高武世界', '玄幻奇幻', '热血玄幻'] },
  { key: '仙侠', aliases: ['修真', '修仙', '古典仙侠', '仙侠修真', '洪荒'] },
  { key: '都市', aliases: ['都市重生', '现代都市', '都市异能', '商战', '职场', '重生', '校园'] },
  { key: '科幻', aliases: ['末世', '星际', '赛博', '硬科幻', '科幻末世', '科技'] },
  { key: '悬疑', aliases: ['推理', '惊悚', '灵异', '悬疑推理', '犯罪'] },
  { key: '历史', aliases: ['架空历史', '历史穿越', '穿越历史', '古代'] },
  { key: '武侠', aliases: ['传统武侠', '国术', '江湖'] },
  { key: '军事', aliases: ['战争', '谍战', '军旅'] },
  { key: '游戏', aliases: ['网游', '电子竞技', '电竞', '虚拟网游'] },
  { key: '奇幻', aliases: ['西幻', '剑与魔法', '西式奇幻'] },
  { key: '言情', aliases: ['现言', '古言', '甜宠', '虐恋', '情感'] },
  { key: '二次元', aliases: ['轻小说', '同人', 'ACG'] },
  { key: '现实', aliases: ['现实主义', '乡土', '年代', '纪实'] },
]

export const GENRE_KEYS = GENRES.map((g) => g.key)
const SEPARATOR = /[／/、,，·|｜]+|\s{2,}/

/**
 * 把用户写的题材归到词表上。
 * 一本书的 genre 常常是一长串（"科幻 / 都市 · 穿越 · 科技商战"），
 * 所以按分隔符切成词，逐个试：先精确、再别名、最后包含。
 */
export function normalizeGenre(raw) {
  const text = String(raw || '').trim()
  if (!text) return { genre: '', matched: false, raw: text }
  const parts = text.split(SEPARATOR).map((x) => x.trim()).filter(Boolean)
  const tokens = parts.length ? parts : [text]
  for (const token of tokens) {
    const exact = GENRES.find((g) => g.key === token)
    if (exact) return { genre: exact.key, matched: true, raw: text }
    const alias = GENRES.find((g) => g.aliases.includes(token))
    if (alias) return { genre: alias.key, matched: true, raw: text }
  }
  for (const token of tokens) {
    for (const g of GENRES) {
      if (token.includes(g.key)) return { genre: g.key, matched: true, raw: text }
      if (g.aliases.some((a) => token.includes(a))) return { genre: g.key, matched: true, raw: text }
    }
  }
  return { genre: '', matched: false, raw: text }
}

const INDEX_FILE = 'index.json'

export function styleDir(config = {}) {
  return path.join(rootDir(config), '_styles')
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 索引损坏时按文件名重建，不让一份坏 index 把整个库变成空的。 */
function readIndex(dir) {
  const file = path.join(dir, INDEX_FILE)
  const raw = readJson(file)
  if (Array.isArray(raw)) return raw
  const rebuilt = []
  let names = []
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== INDEX_FILE)
  } catch {
    return rebuilt
  }
  for (const name of names) {
    const rec = readJson(path.join(dir, name))
    if (rec && rec.label) rebuilt.push(metaOf(rec))
  }
  if (rebuilt.length) writeIndex(dir, rebuilt)
  return rebuilt
}

function metaOf(record) {
  return {
    id: record.id,
    label: record.label,
    genre: record.genre || '',
    genreRaw: record.genreRaw || '',
    source: record.source || '',
    words: record.words || 0,
    chapters: record.chapters || 0,
    gates: Array.isArray(record.gates) ? record.gates.length : 0,
    rules: Array.isArray(record.rules) ? record.rules.length : 0,
    // 量过多少章：0 表示区间不是逐章量出来的（合成标尺），推荐时要区别对待
    measured: record.measuredChapters || 0,
    synthesized: record.synthesized === true,
    at: record.at || '',
  }
}

function writeIndex(dir, list) {
  const sorted = [...list].sort((a, b) => String(b.at).localeCompare(String(a.at)))
  fs.writeFileSync(path.join(dir, INDEX_FILE), JSON.stringify(sorted, null, 1), 'utf8')
}

function idFor(label, dir) {
  const base = safeName(String(label || '').replace(/\s+/g, '-'), 40) || `style-${Date.now().toString(36)}`
  let id = base
  let n = 2
  while (fs.existsSync(path.join(dir, `${id}.json`))) {
    id = `${base}-${n}`
    n += 1
  }
  return id
}

/**
 * 存一份文风。
 * profile 就是 novel_style 量出来的那个对象；rules 是笔法卡里那些可判定的动作。
 */
export function saveStyle(config, { profile, rules = [], label = '', genre = '', at } = {}) {
  const dir = styleDir(config)
  ensureDir(dir)
  const normalized = normalizeProfile(profile)
  if (!normalized) throw new Error('剖面为空或不合法，存不进库')
  const g = normalizeGenre(genre || normalized.genre)
  const record = {
    ...normalized,
    id: idFor(label || normalized.label, dir),
    label: String(label || normalized.label || '未命名样本'),
    genre: g.genre,
    genreRaw: g.raw,
    at: at || new Date().toISOString(),
    rules: (Array.isArray(rules) ? rules : []).map(String).map((x) => x.trim()).filter(Boolean),
  }
  fs.writeFileSync(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 1), 'utf8')
  const list = readIndex(dir).filter((m) => m.id !== record.id)
  list.push(metaOf(record))
  writeIndex(dir, list)
  return metaOf(record)
}

/** 列库。给了 genre 就按题材筛（先归一再比）。 */
export function listStyles(config, opts = {}) {
  const dir = styleDir(config)
  const list = readIndex(dir)
  const want = opts.genre ? normalizeGenre(opts.genre) : null
  const filtered = want && want.genre ? list.filter((m) => m.genre === want.genre) : list
  return {
    dir,
    total: list.length,
    items: filtered.sort((a, b) => String(b.at).localeCompare(String(a.at))),
    wantedGenre: want ? want.genre : '',
    genresWithStyles: [...new Set(list.map((m) => m.genre).filter(Boolean))],
  }
}

/** 按 id / 书名 / 题材取一份完整记录。题材有多份时取最新的一份。 */
export function loadStyle(config, key) {
  const dir = styleDir(config)
  const list = readIndex(dir)
  const want = String(key || '').trim()
  if (!want) return null
  let meta = list.find((m) => m.id === want) || list.find((m) => m.label === want)
  if (!meta) meta = list.find((m) => String(m.label).includes(want))
  if (!meta) {
    const g = normalizeGenre(want)
    if (g.genre) {
      const same = list.filter((m) => m.genre === g.genre).sort((a, b) => String(b.at).localeCompare(String(a.at)))
      meta = same[0] || null
    }
  }
  if (!meta) return null
  const record = readJson(path.join(dir, `${meta.id}.json`))
  if (!record) return null
  return { ...record, rules: Array.isArray(record.rules) ? record.rules : [] }
}

export function removeStyle(config, key) {
  const dir = styleDir(config)
  const record = loadStyle(config, key)
  if (!record) return null
  try {
    fs.unlinkSync(path.join(dir, `${record.id}.json`))
  } catch {
    /* 文件已经不在了，索引照删 */
  }
  writeIndex(dir, readIndex(dir).filter((m) => m.id !== record.id))
  return metaOf(record)
}

/**
 * 把这个题材该用哪份标尺挑出来。
 * 不猜：同一题材有多份时按最近更新取，并在返回里说明"还有几份同类"，
 * 让调用方（模型或人）知道这不是唯一答案。
 */
export function pickStyle(config, genre) {
  const g = normalizeGenre(genre)
  const all = listStyles(config)
  if (!g.genre) return { normalized: g, record: null, others: [] }
  const same = all.items.filter((m) => m.genre === g.genre)
  const first = same[0] || null
  return {
    normalized: g,
    record: first ? loadStyle(config, first.id) : null,
    others: same.slice(1),
    sameCount: same.length,
  }
}

/**
 * 把一份库里的文风绑到书上。
 * 题材不一致时**不绑**，理由写在返回值里——这条是用户提出来的：
 * "这些东西更适合写进玄幻小说里"。尺子拿错，后面每一章都是误报。
 */
export function applyStyle(project, record, opts = {}) {
  if (!record) return { ok: false, reason: '没有这份文风' }
  const bookGenre = normalizeGenre(project.genre)
  const styleGenre = record.genre ? normalizeGenre(record.genre) : { genre: '', matched: false, raw: '' }
  if (bookGenre.genre && styleGenre.genre && bookGenre.genre !== styleGenre.genre && !opts.force) {
    return {
      ok: false,
      code: 'genre-mismatch',
      reason:
        `这本书是**${bookGenre.genre}**，那份标尺是**${styleGenre.genre}**（《${record.label}》）。` +
        '标尺量的是"这本书长什么样"，不是"好文笔长什么样"——拿错了，后面每一章都会被判跑出区间。',
    }
  }
  const profile = normalizeProfile(record)
  if (!profile) return { ok: false, reason: '这份文风的剖面读不出来' }
  if (record.rules && record.rules.length) profile.rules = [...record.rules]
  project.style.profile = profile
  if (record.sample) project.style.sample = record.sample
  // 规矩按"去掉标点空格"后的串去重：同一句话换个顿号写法也算同一条，
  // 否则反复绑定会让硬约束那一行越堆越长，最后把真正要看的挤掉。
  const keyOf = (text) => String(text || '').replace(/[\s/·、，,。；;：:]/g, '')
  const before = project.style.rules.length
  const merged = [...project.style.rules]
  const seen = new Set(merged.map(keyOf))
  for (const rule of record.rules || []) {
    const text = String(rule || '').trim()
    const key = keyOf(text)
    if (!text || seen.has(key)) continue
    seen.add(key)
    merged.push(text)
  }
  project.style.rules = merged
  return { ok: true, profile, rulesAdded: merged.length - before }
}

/** 一句话摘要：这本书现在拿的是哪把尺子。 */
export function styleLine(profile) {
  if (!profile) return '还没绑文风标尺'
  const label = profile.label ? `《${profile.label}》` : '（样本名未记）'
  const genre = profile.genre ? `（${profile.genre}）` : ''
  const gates = profile.gates ? profile.gates.length : 0
  return `文风标尺：${label}${genre}，${gates} 项`
}

/** 把库里的文风写成一段人读的清单。 */
export function renderLibrary(list) {
  const lines = [`## 文风库（${list.total} 份）`, '']
  lines.push(`目录：\`${list.dir}\``)
  if (list.wantedGenre) lines.push(`筛选题材：${list.wantedGenre}`)
  lines.push('')
  if (!list.items.length) {
    lines.push('还没有符合条件的文风。先蒸馏一本：`novel_style({ action: "save", file: "…", genre: "玄幻", label: "…" })`。')
    return lines.join('\n')
  }
  lines.push('| id | 样本书 | 题材 | 字数 | 标尺 | 规则 | 蒸馏时间 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const m of list.items) {
    lines.push(
      `| \`${m.id}\` | ${m.label} | ${m.genre || '未标'} | ${(m.words || 0).toLocaleString('zh-CN')} | ${m.gates} 项 | ${m.rules} 条 | ${String(m.at).slice(0, 10)} |`,
    )
  }
  lines.push('')
  if (list.genresWithStyles.length) lines.push(`库里有标尺的题材：${list.genresWithStyles.join('、')}`)
  lines.push('')
  lines.push('用哪份：`novel_style({ action: "use", novel: "书名", style: "id 或题材" })`。')
  lines.push('题材不是装饰——拿玄幻的尺子量都市对话文，每一章都会被判跑出区间。')
  return lines.join('\n')
}

/** 给 novel_new 用：这个题材有没有现成的尺子。 */
export function genreHint(config, genre) {
  const picked = pickStyle(config, genre)
  if (!picked.normalized.genre) return ''
  // 通用标尺（没标题材的那些）优先说，但只推**逐章量过**的：
  // 熔炉那类是加权合成出来的区间（measured=0），拿它去判每章会 100% 越界，
  // 它更适合当"参考"，不适合当"这本书的尺子"。
  const universal = listStyles(config).items.filter((m) => !m.genre && (m.measured || 0) > 0)
  const universalLine = universal.length
    ? `文风库里有通用标尺《${universal[0].label}》（${universal[0].gates} 项，量过 ${universal[0].measured} 章，没标题材，任何书都能绑）：\`novel_style({ action: "use", novel: "<这本书>", style: "${universal[0].id}" })\`。`
    : ''
  const synth = listStyles(config).items.filter((m) => !m.genre && !(m.measured || 0))
  const synthLine = synth.length
    ? `另有合成标尺《${synth[0].label}》——区间是按几家语料加权拼出来的，可以当参照（\`novel_style action=fit\` 看差在哪），但它不是某本书的实测，别拿它的越界当"写错了"。`
    : ''
  if (!picked.record) {
    const known = listStyles(config).genresWithStyles
    if (universalLine) return `${universalLine}另有 ${known.length ? known.join('、') : '其他题材'} 的同题材标尺，但没有「${picked.normalized.genre}」的。`
    if (synthLine) return `${synthLine}另外，${known.length ? `库里有 ${known.join('、')} 的同题材标尺，` : ''}但没有「${picked.normalized.genre}」的实测标尺——有认它文笔的样书就蒸一本：\`novel_style({ action: "save", file: "…", genre: "${picked.normalized.genre}" })\`。`
    return known.length
      ? `文风库里有 ${known.join('、')} 的标尺，还没有「${picked.normalized.genre}」的——可以蒸馏一本同题材的样书：\`novel_style({ action: "save", file: "…", genre: "${picked.normalized.genre}", label: "…" })\`。`
      : `文风库还是空的。有认它文笔的同题材样书，可以 \`novel_style({ action: "save", file: "…", genre: "${picked.normalized.genre}" })\` 量一把尺子出来。`
  }
  const extra = picked.sameCount > 1 ? `（同题材还有 ${picked.sameCount - 1} 份，用 \`action: "list"\` 看）` : ''
  return `${universalLine}${universalLine ? '' : synthLine}同题材也有：《${picked.record.label}》，${(picked.record.gates || []).length || picked.record.gates} 项${extra}。绑上：\`novel_style({ action: "use", novel: "<这本书>", style: "${picked.record.id}" })\`。`
}
