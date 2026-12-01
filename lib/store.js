/**
 * 项目存储层。
 *
 * 一本书 = 一个目录：
 *   <root>/<书名>/
 *     novel.json          唯一真相：设定、卷、章卡、摘要、伏笔、事实、进度
 *     chapters/001-标题.md 正文（一章一文件，纯手稿，不带标题行）
 *     outline.md          人读的大纲镜像（每次保存自动重写）
 *     bible.md            人读的设定集镜像
 *     exports/            导出物
 *
 * 为什么正文单独存文件而不是塞进 novel.json：
 *   1. 百万字的小说若全在 JSON 里，每次改一个字都要重写几 MB，工具调用会越来越慢；
 *   2. 用户会直接用编辑器/资源管理器翻这些文件，JSON 里的正文没法读；
 *   3. 出问题时手稿还在，索引丢了还能重建。
 *
 * 为什么索引镜像要重写而不是增量维护：镜像只是给人看的，几秒渲染几百章不值得为它
 * 引入状态机；真正的状态只有 novel.json 一份。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { countWords, fmtWords, safeName } from './text.js'
import { holderText, normalizeFact, normalizeItem, normalizeTimeline, orderTag, viewLedger } from './ledger.js'
import { normalizeSpeech, normalizeStages, speechLines, stageLines } from './speech.js'
import { normalizeProfile, styleRules } from './style.js'
import { normalizeKnife } from './knife.js'
import { normalizeDoc } from './officialese.js'
import { normalizeShuang } from './bizwar.js'

export const SCHEMA = 1

/**
 * 单章硬下限：2000 字，写死。
 *
 * 为什么是常量而不是配置项：这是"一章够不够"的物理底线，不是口味问题。
 * 允许配置的东西总会被配置掉——设成 1200 的人，最后写出来的就是一本书里
 * 两百章像摘要。所以这里不给入口：
 *   - chapterWords 无论传多少，归一化时都会被抬到至少 2000；
 *   - 上下文包给的字数区间，下沿永远不低于 2000；
 *   - 体检里低于 2000 字的章，直接报 bad，不跟"偏离目标"共用一档。
 */
export const MIN_CHAPTER_WORDS = 2000

/** 把一个"目标字数"抬到硬下限之上；非法值回落到默认 2100。 */
export function clampChapterWords(value) {
  const n = Number(value)
  const target = Number.isFinite(n) && n > 0 ? Math.round(n) : 2100
  return Math.max(MIN_CHAPTER_WORDS, target)
}

// ---------------------------------------------------------------------------
// 根目录
// ---------------------------------------------------------------------------

/**
 * 书库根目录。
 * 默认落在 DSH_HOME/novelist：跨工作区稳定（换会话、换项目都还在），而且一定有写权限。
 * 想放到自己的写作盘就在 cordis.patch.yml 的 config.root 里改。
 */
export function rootDir(config = {}) {
  const custom = config && typeof config.root === 'string' ? config.root.trim() : ''
  if (custom) return path.resolve(custom)
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'novelist')
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function nowIso() {
  return new Date().toISOString()
}

function pad3(n) {
  return String(n).padStart(3, '0')
}

/** 目录名安全化：保留中文（用户要在资源管理器里认得出），去掉路径非法字符。 */
export function slugOf(input, fallback) {
  const safe = safeName(input)
  return safe || fallback || `novel-${Date.now().toString(36)}`
}

// ---------------------------------------------------------------------------
// 项目读写
// ---------------------------------------------------------------------------

function novelFile(dir) {
  return path.join(dir, 'novel.json')
}

/**
 * 原子写：写 tmp 再 rename。
 *
 * tmp 名必须带 uuid，不能只用 pid：
 *   同一本书可以被两个 DSH 进程同时打开（两个窗口、或者重启时旧的还没退干净），
 *   两个进程的 pid 不同但**这一层并不保证**——最要命的是 `_auto.json` 和
 *   `novel.json` 共用一个 `${file}.${pid}.tmp` 命名方案时，两个进程若恰好同名
 *   就会交叉覆盖，rename 之后谁先谁后完全看调度，状态静默丢失。
 *   加 uuid 之后 tmp 名全局唯一，最坏情况只是多一个孤儿文件。
 *
 * guard 在 rename 之前跑：抛错就作废这次写（tmp 会被清掉）。
 * saveProject 用它做 compare-and-swap，堵住"比较"和"写入"之间的时间窗。
 */
function writeFileAtomic(file, content, guard) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    if (typeof guard === 'function') guard()
    fs.renameSync(tmp, file)
  } catch (error) {
    // 失败时把 tmp 清掉。以前留着，一本书改十次失败就在 chapters/ 里堆十个垃圾文件，
    // 而用户看到的是"保存失败"，根本不会想到去删这些。
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* 清不掉就算了，不影响结果 */
    }
    throw error
  }
}

function emptyProject(input = {}) {
  return normalizeProject({
    schema: SCHEMA,
    slug: input.slug,
    title: input.title,
    genre: input.genre || '',
    premise: input.premise || '',
    style: input.style || {},
    targetWords: input.targetWords,
    chapterWords: input.chapterWords,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  })
}

/**
 * normalizeProject 认识的字段。不在这个集合里的 key 会原样搬回 project——
 * 这是向前兼容：手写的 myNotes、新版本写进去的字段被旧版本读到，都得活着回去。
 * 少搬一个 key，下一次 saveProject 就会把它从文件里永久抹掉，而且没有撤销。
 * 反过来这个集合也不能多于下面对象字面量里的字段：多一个，末尾的搬运就会拿 raw 里的
 * 旧值盖掉刚归一化好的那一项（所以两边要一起改）。
 */
const PROJECT_KEYS = new Set([
  'schema',
  'slug',
  'title',
  'genre',
  'premise',
  'style',
  'concept',
  'targetWords',
  'chapterWords',
  'writes',
  'crew',
  'createdAt',
  'updatedAt',
  'arcs',
  'parts',
  'chapters',
  // 章号坏掉的章卡：原样存着，等作者把章号改对再回到 chapters（见下面 cards 那段）。
  // 为什么不塞回 chapters：那一层的每一条都被下游当成"no 是正整数"用
  //（chapterFileRel 的 003-标题.md、nextChapterNo 的 Math.max、按章号选章……），
  // 一张 no 为 null 的卡混进去，先坏的是这些算术，然后才是"卡丢了"这件事被发现。
  'chaptersBroken',
  'characters',
  'relations',
  'threads',
  'world',
  'facts',
  'items',
  'timeline',
  'log',
])

/**
 * 顶层"必须是数组"的字段，以及它们在界面上叫什么。
 *
 * 为什么单独列一张清单：normalizeProject 里每个字段都写着 `Array.isArray(x) ? x : []`。
 * 那行代码在正常的书上是对的（老版本缺字段时要补一个空的），但它把"这个字段坏了"和
 * "这个字段没有"变成了同一件事——盘上写成对象 / 字符串 / null，读出来同样是 []，
 * 下一次 saveProject 就把盘上那份整层写回去：正文 .md 还在目录里，工具却再也看不见它们，
 * 而且全程没有任何提示（用户通常几天后才发现"我的书变成空的了"）。
 * 所以这些字段类型不对时**不许降级成空数组**：
 *   - 读路径（assertBookShape / normalizeProject）抛可读错误，说清哪个字段坏了、怎么手修；
 *   - 写路径（saveProject）再挡一道，调用方自己拼出来的对象也别想写下去。
 */
const ARRAY_FIELDS = [
  ['chapters', '章卡列表'],
  ['chaptersBroken', '章号坏掉的章卡（原样留档）'],
  ['arcs', '卷列表'],
  ['parts', '部列表'],
  ['characters', '人物列表'],
  ['relations', '人物关系'],
  ['threads', '伏笔 / 线索'],
  ['world', '世界规则'],
  ['facts', '事实台账'],
  ['items', '道具台账'],
  ['timeline', '时间线台账'],
  ['writes', '写入日志'],
  ['log', '归一化日志'],
]

/** 给错误信息用的"这个值长什么样"。截断到 60 字，免得一份坏 JSON 把报错刷成一屏。 */
function describeValue(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `数组（${value.length} 项）`
  if (typeof value === 'object') return `对象（${Object.keys(value).slice(0, 6).join('、') || '空对象'}）`
  if (typeof value === 'string') {
    const text = value.length > 60 ? `${value.slice(0, 60)}…` : value
    return `字符串 ${JSON.stringify(text)}`
  }
  if (value === undefined) return 'undefined'
  return `${typeof value} ${String(value)}`
}

/** 哪些已知字段的类型不对（不是数组）。缺字段不算——那是老版本的书，补空即可。 */
function arrayFieldProblems(value) {
  const out = []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, label] of ARRAY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue
    if (Array.isArray(value[key])) continue
    out.push(`「${key}」（${label}）现在是 ${describeValue(value[key])}，不是数组`)
  }
  return out
}

/**
 * 数组字段坏掉时的可读错误。
 *
 * `mode` 只改前两句怎么说：
 *   read  盘上这份读不了 → 停在这里，什么都不改；
 *   save  要写回去的那份形状不对 → 不写，盘上那份原样留着。
 * 后半段是给作者看的操作步骤：这类坏法全是"手改 JSON 时把数组写成了对象"，
 * 不告诉他去改哪个文件的哪个字段，他唯一能做的就是猜。
 */
function arrayFieldError(problems, file, mode) {
  const head = mode === 'save' ? '这次要写回的数据里' : 'novel.json 里'
  const what = problems.length === 1 ? '有一个字段' : `有 ${problems.length} 个字段`
  const lines = [
    mode === 'save'
      ? `${head}${what}类型不对，所以没有写下去（盘上那份原样保留）：`
      : `${head}${what}类型不对，这次没有继续读：`,
    '',
    ...problems.map((p) => `  · ${p}`),
    '',
    '这几个字段都是**列表**，只能是 JSON 数组 `[ … ]`。写成对象、字符串或 null 之后，',
    '读出来会被当成"一条都没有"，而下一次保存就把盘上那份整层写回去——',
    '目录里的正文 .md 还在，但工具再也看不见它们。所以这里直接停住，一个字节都没动。',
    '',
    '手修：用文本编辑器打开',
    file ? `  ${file}` : '  这本书目录下的 novel.json',
    '把上面点名的字段改成 `[ … ]`（元素照原样挪进数组，别忘了逗号），保存，再调一次 novel_status。',
    '改之前先把 novel.json 复制一份——手改 JSON 漏一个逗号，整本就打不开了。',
  ]
  return new Error(lines.join('\n'))
}

/**
 * 一句人话：哪张卡坏了、坏在哪、原值是什么。
 *
 * "原值"不能省：`no: null` 和"压根没写 no"是两种手误，`"第三章"` 又是第三种，
 * 作者得能一眼认出自己写的是哪一个，否则只会去找那个不存在的 bug。
 */
function describeBrokenCard(raw, why) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return `章卡列表里有一项不是章卡对象（值是 ${describeValue(raw)}），已原样保留`
  }
  const name = raw.title ? `「${String(raw.title).slice(0, 20)}」` : '（无标题）'
  const noShown = Object.prototype.hasOwnProperty.call(raw, 'no') ? describeValue(raw.no) : '缺失'
  return `章卡${name}的章号${why}（原值：${noShown}），已原样保留在 chaptersBroken 里，没有丢`
}

/**
 * 归一化只负责"补齐"，不负责"删除"。
 *
 * 以前每个条目都是按固定字段表重建的：作者（或某个未来版本的工具）在章卡/人物卡/
 * 伏笔上多写一个字段，下一次 saveProject 就把它抹掉，而且是静默的——用户不会收到
 * 任何提示，只会在几天后发现"我记的东西不见了"。
 * 顶层有 PROJECT_KEYS 兜底，嵌套条目以前没有，这里补上：原始字段先铺开，再用归一化
 * 之后的值覆盖。多出来的字段留着，已知字段一律以归一化的结果为准。
 */
/**
 * 合并外部对象时绝不直接赋值的三个键。
 *
 * `JSON.parse('{"__proto__":{"x":1}}')` 会把 `__proto__` 当成**自身属性**，看着无害；
 * 可是 `Object.assign({}, base)` 是按赋值语义写的，碰到这个键会走 Object.prototype 的
 * setter，把目标对象的原型整个换掉。换完之后 `obj.constructor`、`obj.toString`、
 * `for...in` 全都来自外部 JSON——轻则字段读错，重则 `obj.toString()` 扔一个不是函数的错。
 * 手工改过的 novel.json、从别处拷来的书、以后哪天加的导入功能，都能把这种键送进来。
 * `constructor` / `prototype` 一起挡，是这类原型链污染的另外两个入口。
 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 只搬普通字段的浅拷贝。src 来自外部 JSON 时用它，别用 Object.assign。 */
export function safeAssign(target, src) {
  if (!src || typeof src !== 'object') return target
  for (const key of Object.keys(src)) {
    if (UNSAFE_KEYS.has(key)) continue
    target[key] = src[key]
  }
  return target
}

function keepExtra(raw, normalized) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  return base ? safeAssign(safeAssign({}, base), normalized) : normalized
}

/** 把任意读进来的 JSON 补成完整形状：老版本缺字段、手改过的字段都能吃下。 */
export function normalizeProject(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  // 已知数组字段类型不对时不许降级成 []（见 ARRAY_FIELDS 上面那段）。
  // readProjectAt 走 assertBookShape 时会先抛一次（那里能带上文件路径），这里是第二道：
  // normalizeProject 也是导出的，调用方手里的 raw 一样可能是手改过的 JSON。
  const shapeProblems = arrayFieldProblems(p)
  if (shapeProblems.length) throw arrayFieldError(shapeProblems, '', 'read')
  const style = p.style && typeof p.style === 'object' ? p.style : {}
  const concept = p.concept && typeof p.concept === 'object' ? p.concept : {}
  const project = {
    schema: SCHEMA,
    slug: String(p.slug || ''),
    title: String(p.title || '未命名长篇'),
    genre: String(p.genre || ''),
    premise: String(p.premise || ''),
    style: {
      tone: String(style.tone || ''),
      voice: String(style.voice || ''),
      pov: String(style.pov || ''),
      tense: String(style.tense || ''),
      sample: String(style.sample || ''),
      taboos: Array.isArray(style.taboos) ? style.taboos.map(String) : splitList(style.taboos),
      rules: Array.isArray(style.rules) ? style.rules.map(String) : splitList(style.rules),
      // 文风白名单：作者登记「这是我，别拦」的写法（例如《某长篇》里「锚」是核心设定词）。
      // 所有 AI 味扫描在计数前把这些字面串等长掩掉，避免把设定术语当套话报。
      whitelist: Array.isArray(style.whitelist) ? style.whitelist.map(String).filter(Boolean) : splitList(style.whitelist),
      // 文风剖面：从一本样本书量出来的标尺（见 lib/style.js）。
      // 有它，上下文包里就多七八条可判定的写法约束，体检也会拿每一章去比。
      profile: normalizeProfile(style.profile),
    },
    // 整本书的构想：一句话、卖点、主线走向、结局方向
    concept: {
      logline: String(concept.logline || ''),
      sellingPoints: Array.isArray(concept.sellingPoints)
        ? concept.sellingPoints.map(String)
        : splitList(concept.sellingPoints),
      mainArc: String(concept.mainArc || ''),
      ending: String(concept.ending || ''),
    },
    targetWords: Number(p.targetWords) > 0 ? Math.round(Number(p.targetWords)) : 800000,
    chapterWords: clampChapterWords(p.chapterWords),
    // 写入日志：只记"什么时候、第几章、多少字"。用途只有两个——
    // 会话疲劳（同一场会话里首稿越写越短）和空转（同一章反复写但字数不涨）。
    // 不记正文、不记内容，所以它不会变成第二份书稿。
    writes: (Array.isArray(p.writes) ? p.writes : [])
      .filter((w) => w && Number(w.chapter) > 0)
      .map((w) => ({ at: String(w.at || ''), chapter: Number(w.chapter), words: Number(w.words) || 0, status: String(w.status || 'draft') }))
      .slice(-400),
    // 模型分工：百万字尺度下"谁做哪一段"要写进项目，不能记在脑子里。
    // 六个环节各有各的要求（出结构的要稳、校准的要克制、对账的不许执笔），
    // 所以不是一个 draft 字段能装下的。backup 是老的"执笔备选"，保留兼容。
    crew: {
      skeleton: String((p.crew && p.crew.skeleton) || ''),
      cards: String((p.crew && p.crew.cards) || ''),
      bio: String((p.crew && p.crew.bio) || ''),
      calibrate: String((p.crew && p.crew.calibrate) || ''),
      draft: String((p.crew && p.crew.draft) || ''),
      backup: String((p.crew && p.crew.backup) || ''),
      audit: String((p.crew && p.crew.audit) || ''),
    },
    createdAt: String(p.createdAt || nowIso()),
    updatedAt: String(p.updatedAt || nowIso()),
    arcs: [],
    // 部：几个卷合成一层，给 L2 摘要用（几十卷的书没有这一层，前情就只剩"最近六章"）
    parts: [],
    chapters: [],
    // 章号不是正整数的章卡（「第三章」、null、0、1.5）与"根本不是章卡对象"的元素。
    // 它们不进 chapters（下游全按"no 是正整数"用），但也**绝不丢弃**：
    // 以前这里直接 continue，下一次保存之后那张卡永久消失，作者只会发现"少了一章"。
    chaptersBroken: [],
    characters: [],
    relations: [],
    threads: [],
    world: [],
    facts: [],
    items: [],
    timeline: [],
    log: Array.isArray(p.log) ? p.log.slice(-200) : [],
  }

  const chars = new Map()
  const blankCharacter = (name) => ({
    // id 留空：真正编号放到全部人物收齐之后统一做（ensureIds），
    // 否则手写的和自动编的会撞在同一个号上，而 chapters.arc、台账都按 id 引用
    id: '',
    name,
    role: '',
    age: '',
    look: '',
    voice: '',
    tic: '',
    tics: [],
    taboo: [],
    // 说话方式（结构化）：台词长度 / 签名标记 / 称呼 / 回避 / 被逼 / 破绽 / 用词。
    // 只写一段自由文本也能用，但只有结构化之后才能核对——见 lib/speech.js 的说明。
    speech: normalizeSpeech(null),
    // 声音阶段：[{from, note, speech}]。剧情推进到 from 章，说话方式换成 patch 里那几项。
    voiceStages: [],
    // 还没揭面的角色：正文里出现他的名字 = 泄底（内容门禁拦）。
    // 注意和世界规则的 revealed 不是一回事——那个说的是"这条设定读者知不知道"，
    // 这个说的是"这个人有没有露过面"。两个词分开，免得概念混用。
    hidden: false,
    want: '',
    fear: '',
    arc: '',
    knows: [],
    note: '',
    important: true,
    firstChapter: 0,
    lastChapter: 0,
  })
  for (const c of Array.isArray(p.characters) ? p.characters : []) {
    // 允许两种写法：人物对象（正常），或只给名字的字符串数组（快速登记）
    const name = typeof c === 'string' ? c.trim() : c && c.name ? String(c.name).trim() : ''
    if (!name) continue
    const base = blankCharacter(name)
    chars.set(name, keepExtra(c, {
      ...base,
      id: String((c && c.id) || ''),
      role: String((c && c.role) || ''),
      age: String((c && c.age) || ''),
      look: String((c && c.look) || ''),
      voice: String((c && c.voice) || ''),
      tic: String((c && c.tic) || ''),
      // 口头禅 / 绝不说：这两个字段存在的唯一理由是**可核对**。
      // 自由文本的「说话方式」没法机检，压成短语之后才能回答
      // 「这个人的台词里出现了他的禁词吗」「他有台词却一个口头禅都没有吗」。
      tics: Array.isArray(c && c.tics) ? c.tics.map(String).filter(Boolean) : splitList(c && c.tics),
      taboo: Array.isArray(c && c.taboo) ? c.taboo.map(String).filter(Boolean) : splitList(c && c.taboo),
      speech: normalizeSpeech(c && c.speech),
      voiceStages: normalizeStages(c && c.voiceStages),
      hidden: Boolean(c && c.hidden),
      want: String((c && c.want) || ''),
      fear: String((c && c.fear) || ''),
      arc: String((c && c.arc) || ''),
      knows: Array.isArray(c && c.knows) ? c.knows.map(String) : splitList(c && c.knows),
      note: String((c && c.note) || ''),
      important: !c || c.important !== false,
      firstChapter: Number(c && c.firstChapter) || 0,
      lastChapter: Number(c && c.lastChapter) || 0,
    }))
  }
  project.characters = [...chars.values()]
  ensureIds(project.characters, 'ch')

  // 人物关系：谁和谁是什么关系。用 a/b 两端描述，比塞进人物卡里好查、好排。
  for (const r of Array.isArray(p.relations) ? p.relations : []) {
    if (!r) continue
    const a = String(r.a || r.from || '').trim()
    const b = String(r.b || r.to || '').trim()
    if (!a || !b) continue
    project.relations.push(keepExtra(r, {
      id: String(r.id || ''),
      a,
      b,
      kind: String(r.kind || '关系'),
      note: String(r.note || ''),
    }))
  }
  ensureIds(project.relations, 'r')

  for (const a of Array.isArray(p.arcs) ? p.arcs : []) {
    if (!a) continue
    project.arcs.push(keepExtra(a, {
      id: String(a.id || ''),
      title: String(a.title || `卷 ${project.arcs.length + 1}`),
      goal: String(a.goal || ''),
      beats: Array.isArray(a.beats) ? a.beats.map(String) : splitList(a.beats),
      summary: String(a.summary || ''),
      status: normArcStatus(a.status),
      // 字数规划：每一卷计划写多少章、多少字。0 表示还没规划。
      expectedChapters: Number(a.expectedChapters) || 0,
      targetWords: Number(a.targetWords) || 0,
      // 摘要冻结：写定之后不许被"滚动摘要"覆盖。冻结了还改，必须显式 force。
      summaryFrozen: a.summaryFrozen === true,
      summaryAt: String(a.summaryAt || ''),
      // 风格锚点：这一卷拿哪一章当语言质感的基准（默认卷内第一个有正文的章）
      styleAnchor: Number(a.styleAnchor) || 0,
    }))
  }
  ensureIds(project.arcs, 'a')

  for (const raw of Array.isArray(p.parts) ? p.parts : []) {
    if (!raw) continue
    const title = String(raw.title || '').trim()
    if (!title) continue
    project.parts.push(keepExtra(raw, {
      id: String(raw.id || ''),
      title,
      arcs: Array.isArray(raw.arcs) ? raw.arcs.map(String) : splitList(raw.arcs),
      summary: String(raw.summary || ''),
      summaryFrozen: raw.summaryFrozen === true,
      summaryAt: String(raw.summaryAt || ''),
    }))
  }
  ensureIds(project.parts, 'p')

  // 章卡：p.chapters 是主表，p.chaptersBroken 是"章号坏掉、但一章都不许丢"的留档区。
  // 两边一起读：作者把章号改对之后（改哪边都行），那张卡会自己回到 chapters 里。
  const cards = [
    ...(Array.isArray(p.chapters) ? p.chapters : []),
    ...(Array.isArray(p.chaptersBroken) ? p.chaptersBroken : []),
  ]
  const droppedCards = []
  for (const c of cards) {
    // 非对象元素也要留着（null、或者手写成 `"第三章"` 这种裸字符串）。
    // 以前这里是 `if (!c) continue`：一次保存之后它们永久消失，连"曾经有过"都不剩。
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      project.chaptersBroken.push(c)
      droppedCards.push(describeBrokenCard(c, '不是章卡对象'))
      continue
    }
    const no = Number(c.no)
    // 章号必须是正整数：1.5 这种章号没有任何工具能寻址（chapterByIdOrNo('1.5') 永远是 null），
    // 留着只会生成一个叫 `1.5-标题.md` 的孤儿文件，还把"章数"统计弄脏。
    //
    // 但**不许把它丢掉**。以前这里就是 `continue`——「第三章」一声不吭消失，
    // `null` 走 Number(null)=0 之后被记成"第 0 章（章号不是正整数，已跳过）"，
    // 下一次保存之后这张卡永久没了，而作者只会发现"我少了一章"。
    // 现在改成原样挪进 chaptersBroken：`no` 的原始类型一起留着（**不把 null 洗成 0**），
    // 并在 log 里写一句人话。它不进 chapters 的理由见 chaptersBroken 的注释。
    if (!Number.isInteger(no) || no <= 0) {
      project.chaptersBroken.push(c)
      droppedCards.push(describeBrokenCard(c, '不是正整数'))
      continue
    }
    project.chapters.push(keepExtra(c, {
      id: String(c.id || `c${pad3(no)}`),
      no,
      title: String(c.title || `第${no}章`),
      arc: String(c.arc || ''),
      status: normStatus(c.status),
      words: Number(c.words) || 0,
      targetWords: Number(c.targetWords) || 0,
      pov: String(c.pov || ''),
      place: String(c.place || ''),
      time: String(c.time || ''),
      goal: String(c.goal || ''),
      conflict: String(c.conflict || ''),
      turn: String(c.turn || ''),
      ending: String(c.ending || ''),
      threads: Array.isArray(c.threads) ? c.threads.map(String) : splitList(c.threads),
      characters: Array.isArray(c.characters) ? c.characters.map(String) : splitList(c.characters),
      // 必写场景：写了就能核对覆盖率，也能估这一章能不能撑到硬下限
      //（场景数×300 + 拍数×160，forge 用 151 章标定过）。
      scenes: Array.isArray(c.scenes) ? c.scenes.map(String).filter(Boolean) : splitList(c.scenes),
      // 本章禁项：正文里出现即视为偏离细纲（与项目级 taboos 分开，那个是内容红线）。
      banned: Array.isArray(c.banned) ? c.banned.map(String).filter(Boolean) : splitList(c.banned),
      // 发刀声明：刀子的七拍。填了 novel_context 会把它变成硬要求，novel_audit 会查三件可查的事。
      knife: normalizeKnife(c.knife),
      // 公文声明：这一章要出现哪种官方文件。填了会把文种骨架注入上下文，体检按体例核对。
      doc: normalizeDoc(c.doc),
      // 爽点声明：这一章的爽点八拍。填了 novel_context 会给六条硬要求，novel_audit 查十件可查的事（见 lib/bizwar.js 的 shuangCheck）。
      shuang: normalizeShuang(c.shuang),
      summary: String(c.summary || ''),
      file: String(c.file || ''),
      updatedAt: String(c.updatedAt || ''),
    }))
  }
  // 同一章号出现两次：手改 novel.json、或两次拆卡撞在一起。章文件路径由 no+标题决定，
  // 两张同号卡写的是同一个文件，留着只会让"第 N 章"有两个不同的卡互相覆盖。
  // 留信息更全的那张（有正文的优先，其次字数多的），另一张记进写入日志，别静默吞掉。
  const byNo = new Map()
  for (const card of project.chapters) {
    const prev = byNo.get(card.no)
    if (!prev) {
      byNo.set(card.no, card)
      continue
    }
    const keep = Number(card.words || 0) > Number(prev.words || 0) ? card : prev
    const drop = keep === card ? prev : card
    byNo.set(card.no, keep)
    droppedCards.push(`第 ${card.no} 章重复（保留了「${keep.title}」，丢掉了「${drop.title}」）`)
  }
  if (droppedCards.length) {
    // 只有真出现同号重复时才重建一遍（条数变少就是有重复），否则保持原顺序。
    if (byNo.size !== project.chapters.length) project.chapters = [...byNo.values()]
    // 这些提示每读一次就会重算一次，所以只在 log 里还没有同一条时才写。
    // 不去重的话，"盘上一直有一张坏卡"这件事会让 log 每保存一次就长一截——
    // 而 log 本来只该记"发生过什么"，不是"这件事现在还在"。
    const known = new Set(project.log.map((e) => (e && e.note ? String(e.note) : '')))
    for (const note of droppedCards) {
      if (known.has(note)) continue
      known.add(note)
      project.log.push({ at: nowIso(), act: 'normalize', note })
    }
    if (project.log.length > 200) project.log = project.log.slice(-200)
  }
  // 章 id 是 c001 这种补零格式（不是 ensureIds 的 c1），而且被 chapters.arc、台账、HTTP 路由
  // 按 id 引用，所以能不碰就不碰：只在真撞车时才改，改也只改成"本来就该是它"的那个形式
  dedupeChapterIds(project.chapters)
  project.chapters.sort((a, b) => a.no - b.no)

  for (const t of Array.isArray(p.threads) ? p.threads : []) {
    if (!t || !t.title) continue
    project.threads.push(keepExtra(t, {
      id: String(t.id || ''),
      title: String(t.title),
      kind: String(t.kind || '伏笔'),
      plantedAt: Number(t.plantedAt) || 0,
      dueBy: Number(t.dueBy) || 0,
      status: normThreadStatus(t.status),
      note: String(t.note || ''),
      payoff: String(t.payoff || ''),
      // 填坑台账：在哪一章收的、最后一次被正文碰到的章
      payoffAt: Number(t.payoffAt) || 0,
      lastTouched: Number(t.lastTouched) || 0,
    }))
  }
  ensureIds(project.threads, 't')

  for (const w of Array.isArray(p.world) ? p.world : []) {
    if (!w) continue
    const topic = String(w.topic || w.title || '').trim()
    if (!topic) continue
    project.world.push(keepExtra(w, {
      id: String(w.id || ''),
      topic,
      rule: String(w.rule || w.text || ''),
      // 分类方便成组读；revealed=false 表示「设定里有、但正文还没揭」，写作时不能直接讲
      category: String(w.category || '体系'),
      revealed: w.revealed !== false,
    }))
  }
  ensureIds(project.world, 'w')

  // ---- 事实台账 ----
  // 老版本把时间线也写成 kind:'timeline' 的事实；新版本拆到 project.timeline。
  // 这一步是幂等的：迁完 facts 里就不再有时间线条目，重复读不会重复迁。
  for (const f of Array.isArray(p.facts) ? p.facts : []) {
    if (!f) continue
    const raw = typeof f === 'string' ? { text: f } : f
    if (String(raw.kind || '') === 'timeline') {
      // 老条目可能把时间写在 when 上而不是 text 上（两种手写法都有）。
      // 只读 text 的话，这种条目迁移时拿不到时间 → entry 为 null → 被静默丢掉，
      // 下次保存就永久消失。取不到内容就不迁移，原样留在 facts 里，宁可不迁也不删。
      const entry = normalizeTimeline({ when: raw.text || raw.when, at: raw.at, order: raw.order, note: raw.note }, {})
      if (entry) {
        project.timeline.push(keepExtra(raw, { id: String(raw.id || ''), ...entry }))
        continue
      }
      const kept = normalizeFact({ ...raw, kind: 'state' }, { characters: project.characters })
      if (kept) project.facts.push(keepExtra(raw, { id: String(raw.id || ''), ...kept }))
      continue
    }
    const fact = normalizeFact(raw, { characters: project.characters })
    if (fact) project.facts.push(keepExtra(raw, { id: String(raw.id || ''), ...fact }))
  }
  ensureIds(project.facts, 'f')
  project.facts.sort((a, b) => (a.at || 0) - (b.at || 0))

  for (const raw of Array.isArray(p.items) ? p.items : []) {
    if (!raw) continue
    const item = normalizeItem(raw, {})
    if (item) project.items.push(keepExtra(raw, { id: String((raw && raw.id) || ''), ...item }))
  }
  ensureIds(project.items, 'it')
  project.items.sort((a, b) => (a.at || 0) - (b.at || 0) || a.name.localeCompare(b.name, 'zh'))

  for (const raw of Array.isArray(p.timeline) ? p.timeline : []) {
    if (!raw) continue
    const entry = normalizeTimeline(raw, {})
    if (entry) project.timeline.push(keepExtra(raw, { id: String((raw && raw.id) || ''), ...entry }))
  }
  ensureIds(project.timeline, 'tm')
  project.timeline.sort((a, b) => (a.at || 0) - (b.at || 0))

  // 向前兼容：宁可留着一个不认识的字段，也不能替作者删数据。
  // 老版本读到新版本写的 novel.json（或者手改时加的 myNotes），只要过一遍这里再保存，
  // 认不出的 key 就会被静默抹掉——而且作者通常几天后才发现。原型链上的键单独跳过：
  // JSON 里的 __proto__ 是自有属性，照搬会给 project 换掉原型。
  for (const key of Object.keys(p)) {
    if (PROJECT_KEYS.has(key)) continue
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    project[key] = p[key]
  }

  return project
}

/**
 * 账本 id 去重。
 * 老文件里的 id 可能是手写的、重复的、空的；这里只做一件事：
 * 保住第一个出现过的 id，其余的重新编号。id 是给工具引用的，重复比没有更糟。
 */
export function ensureIds(list, prefix) {
  const seen = new Set()
  let max = 0
  for (const item of list) {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(item.id || ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  for (const item of list) {
    const id = String(item.id || '')
    if (!id || seen.has(id)) {
      max += 1
      item.id = `${prefix}${max}`
    }
    seen.add(item.id)
  }
  return list
}

/**
 * 章 id 去重。
 * 章 id 的形状是 c${pad3(no)}（c001），和 ensureIds 的 c1 不是一套编号，所以单独做。
 * 只改撞车的那些：章 id 被 chapters.arc、台账和 HTTP 路由按 id 引用，能不动就不动；
 * 真要改，也改成"本来就该是它"的形式，再撞就挂 -2。
 */
function dedupeChapterIds(list) {
  const seen = new Set()
  for (const card of list) {
    let id = String(card.id || '') || `c${pad3(card.no)}`
    if (seen.has(id)) {
      id = `c${pad3(card.no)}`
      let n = 2
      while (seen.has(id)) {
        id = `c${pad3(card.no)}-${n}`
        n += 1
      }
    }
    card.id = id
    seen.add(id)
  }
  return list
}

function splitList(value) {
  if (value == null) return []
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean)
  return String(value)
    .split(/[,，、;；\n]/)
    .map((v) => v.trim())
    .filter(Boolean)
}

function normStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'final' || s === '定稿') return 'final'
  if (s === 'revised' || s === '修订') return 'revised'
  if (s === 'draft' || s === '草稿') return 'draft'
  if (s === 'cut' || s === '废弃') return 'cut'
  return 'planned'
}

function normArcStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'done' || s === '完成') return 'done'
  if (s === 'planned' || s === '计划') return 'planned'
  return 'active'
}

function normThreadStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'paid' || s === 'paid_off' || s === '回收' || s === '已回收') return 'paid'
  if (s === 'dropped' || s === '废弃') return 'dropped'
  return 'open'
}

export function projectDir(config, slug) {
  return path.join(rootDir(config), slug)
}

/**
 * 读 novel.json 的正文。
 * 不走 readFileSync(file, 'utf8')：同一份字节，那条路要多做一次内部转码。
 * 500 章 535KB 的文件实测 1.97ms → 1.48ms。成本全在解码上，不在磁盘上，
 * 而书库每个工具调用都要读 2-3 遍，这是整条热路径上最贵的一段。
 */
function readJsonText(file) {
  // 剥 BOM：手改过的 novel.json 常被记事本之类写成带 BOM 的 UTF-8，那时 JSON.parse
  // 在第一个字符就报 "Unexpected token ''"，而错误信息看起来像整个文件坏了。
  const text = fs.readFileSync(file).toString('utf8')
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 形状检查：novel.json 里装的必须是一本书。
 *
 * 为什么要查：`[]`、`{}`、`null` 都是合法 JSON，normalizeProject 会把它们补成
 * "一本叫《未命名长篇》、0 章、slug 为空的书"。这本身不出错——错的是它**看起来正常**：
 * 界面上这本书变成空的，用户以为书丢了；然后任何一次保存都会把这个空壳写回去，
 * 全书索引就真的没了。所以宁可在读的时候就报"这个文件不像是书"。
 */
function assertBookShape(value, file) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    // 老版本没有 schema，所以不能只认 schema；只要求"有一点书的样子"
    const looksLikeBook =
      'chapters' in value ||
      'arcs' in value ||
      'title' in value ||
      'slug' in value ||
      'characters' in value ||
      'schema' in value
    // "有一点书的样子"只保证它不是 `[]`/`null` 那种整份坏掉的文件，**不代表每个字段都对**。
    // 以前这里 `'chapters' in value` 为真就放行，于是 `"chapters": {}` 一路走到
    // normalizeProject 被读成 []，下一次保存就把整本章卡写没。所以形状这关要往下多查一层。
    if (looksLikeBook) {
      const problems = arrayFieldProblems(value)
      if (problems.length) throw arrayFieldError(problems, file, 'read')
      return value
    }
  }
  const what = Array.isArray(value) ? '一个数组' : value === null ? 'null' : typeof value
  throw new Error(
    `novel.json 里${what}，不是一本书的数据。这个文件可能被别的程序覆盖过，先备份再从别处恢复，不要在这个状态下保存。` +
      (file ? `（${file}）` : ''),
  )
}

/**
 * 章号坏掉的卡："没丢"和"用户知道"是两件事，这里负责第二件。
 *
 * normalizeProject 会把它们原样留在 chaptersBroken 里（不丢、也不再让它们进 chapters），
 * 但一张静悄悄留在 JSON 里、任何界面都不提的卡，对作者来说和丢了没区别——他只会发现
 * "我少了一章"，然后开始写一章新的，旧的从此埋在文件里。
 *
 * 走 drainChapterReadWarnings 是为了有个人会念它：novel_audit 末尾那一节会把不认识的
 * kind 兜底列出来（renderReadFails 的 rest 分支）。每本书只记一条，几张卡拼进同一句——
 * noteReadIssue 是按 (书, 章号, kind) 去重的，而这一类卡的章号本身是坏的，没法当键。
 */
function noteBrokenCards(dir, project) {
  const list = Array.isArray(project && project.chaptersBroken) ? project.chaptersBroken : []
  if (!list.length) return
  const shown = list.slice(0, 5).map((card) => {
    if (!card || typeof card !== 'object' || Array.isArray(card)) return describeValue(card)
    return Object.prototype.hasOwnProperty.call(card, 'no') ? describeValue(card.no) : '缺 no'
  })
  const more = list.length > shown.length ? ` 等 ${list.length} 张` : ''
  noteReadIssue(
    dir,
    { no: '?', title: '' },
    'chaptersBroken',
    `${list.length} 张章卡的章号不是正整数（原值：${shown.join('、')}${more}）——` +
      '它们原样留在 novel.json 的 chaptersBroken 里，一章都没丢；' +
      '把章号改成 1、2、3…… 就会自动回到 chapters，不用手搬。',
    'badcard',
  )
}

/**
 * novel.json 的读取缓存：key = 书的目录，value = 读到那一刻的指纹 (mtimeMs, ctimeMs, size)
 * 与**解出来的文本**。
 *
 * 为什么要有：GET /state 与书单每本都 readProjectAt，面板 6 秒一轮。
 * 7 本书实测一次 /state 读盘 1.8 MB（回包只有 2 KB），一小时 1.68 GiB 盘读。
 * 而 novel.json 的 mtime 和 size 都没变，就说明盘上那份字节没变，读都不必读。
 *
 * 为什么缓存里放**文本**而不是解析好的 project 对象（这一点和 INDEX_CACHE 不一样）：
 * readProjectAt 的返回值是可写的——resolveProject 把它交给工具，工具直接改
 * `card.words`、`project.writes`、`project.chapters.push(...)`，改完才 saveProject。
 * 缓存里若放同一个对象，那么"读到 → 在内存里改 → saveProject 抛错/提前 return"之后，
 * 下一次任何工具读到的都是那份没落盘的脏状态，而界面上一切正常；更糟的是两次调用
 * 会共享同一个对象，一处改会凭空出现在另一处。所以命中时重新 parse 一遍，
 * 每次调用仍是全新对象（和以前逐字节一致的行为），省掉的是读盘和解码。
 * 实测（7 本真书，novel.json 合计 1,799,979 B，正是审计里一次 /state 的读盘量）：
 *   一轮读全部 project  约 15 ms → 约 9 ms，读盘 1.8 MB → 0（只剩 7 次 statSync）；
 *   GET /state 稳定态   读盘 1,799,979 B → 0 B（冷启动那一次照旧读 14 遍，
 *                       索引和项目各一遍，和改动前一样）。
 *
 * 命中判据照抄 INDEX_CACHE：mtime + size 都没变才算没变。size 那一半不多余——
 * 复制/同步工具常把时间戳一并保留，那时 mtime 相同而内容已经换了。
 *
 * 在 mtime + size 之上多比一个 ctime（inode 变更时间），因为实测有这么一个窗口：
 * 外部程序改写 novel.json 时若把 mtime 连**字节数**一起保持原样（同长替换 + 同步盘回滚
 * 时间戳，utimes 能做到），mtime 和 size 都完全一致，缓存会一直给旧快照、且永不自愈。
 * ctime 是同一个 stat 里就有的字段（不多一次系统调用），而它无法被 utimes 改写：
 * 内容一写它就动。200 次连读实测它稳如磐石，不会造成"永远不命中"。
 * 只读 path 上多这一项，最坏结果是多读一次盘，不会给出错的内容。
 */
const PROJECT_CACHE = new Map()

/** 读一个目录里的书。读不出来就抛错——上层会把它变成给模型看的失败说明。 */
export function readProjectAt(dir) {
  const file = novelFile(dir)
  const key = path.resolve(dir)
  // 先 stat 一次：命中时这就是全部成本，比读 500KB + 解码 + parse 便宜两个数量级。
  // stat 失败不在这里报错，交给下面的真实读去抛——上层靠 error.code 分辨
  // "这本不在书库里"（ENOENT）和"文件在但读不出来"，自己拼的错会丢掉那个 code。
  let before = null
  try {
    before = fs.statSync(file)
  } catch {
    before = null
  }
  const hit = before ? PROJECT_CACHE.get(key) : null
  if (hit && hit.mtimeMs === before.mtimeMs && hit.ctimeMs === before.ctimeMs && hit.size === before.size) {
    // 命中也要写 SRC_STAMP：那条老判据还在给"没有快照版本"的调用方兜底，
    // 而这条路以前是靠 stampOf(file) 再 stat 一遍来写的。用手里这次 stat 就够了。
    SRC_STAMP.set(key, { mtimeMs: before.mtimeMs, size: before.size })
    const cached = normalizeProject(assertBookShape(JSON.parse(hit.text), file))
    noteBrokenCards(key, cached)
    return stampSnapshot(cached, key, { mtimeMs: before.mtimeMs, size: before.size })
  }
  const text = readJsonText(file)
  // 读完之后再取一次指纹。stat 失败（文件刚好被删）不在这里抛：内容已经拿到手了，
  // 这次调用就把它交出去，指纹记成 0 让 saveProject 那边按"新建"处理。
  let after = null
  try {
    after = fs.statSync(file)
  } catch {
    after = null
  }
  const project = normalizeProject(assertBookShape(JSON.parse(text), file))
  // 只在"读之前"和"读之后"指纹一致时才缓存。中间被人改过的话，手里这段文本是旧的、
  // after 是新的——照 after 存下去就成了一份被贴上新鲜标签的陈货，而且再也不会自愈。
  // 这种情况宁可这次不缓存（下一轮重新读），也不要给出一个看起来最新的旧快照。
  if (before && after && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && before.size === after.size) {
    PROJECT_CACHE.set(key, { mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs, size: after.size, text })
  }
  // 记下这一版：saveProject 靠它发现"读完以后又被别人改过"。
  // 这里只放 mtime/size（和以前一样）——ctime 只用于缓存命中，不进 CAS 判据：
  // 它会被一次 chmod、一次改名、甚至备份工具碰一下就变，拿它判断"内容被改过"会误报冲突。
  SRC_STAMP.set(key, { mtimeMs: after ? after.mtimeMs : 0, size: after ? after.size : 0 })
  noteBrokenCards(key, project)
  // 把"我手里的这份是哪个版本"钉在这份快照上（不可枚举的 symbol，不进 JSON）。
  // 用 before 而不是 after：读之前、读之后指纹不一致时，手里这段文本是**读之前**那一版，
  // 拿 after 给它贴标签就等于"旧内容盖新时间戳"，保存时会被当成最新的一版写回去。
  return stampSnapshot(project, key, before
    ? { mtimeMs: before.mtimeMs, size: before.size }
    : { mtimeMs: after ? after.mtimeMs : 0, size: after ? after.size : 0 })
}

// ---------------------------------------------------------------------------
// 书库索引
// ---------------------------------------------------------------------------

/**
 * 书库索引缓存：key = 书的目录，value = 读到 novel.json 那一刻的 (mtimeMs, size) 与轻量索引。
 *
 * 为什么要有它：resolveProject 几乎每个工具调用都要跑 2-3 次，以前每次都把整个书库重读一遍
 * （20 本 × 500 章实测 72ms/次）。而这些调用真正需要的只有"哪一本、叫什么"——章卡、台账、
 * 正文都不参与选书。novel.json 的 mtime 和 size 都没变，就说明内容不会变，这时连文件都不开。
 */
const INDEX_CACHE = new Map()
/** 缓存属于哪个根目录。换了 config.root 必须整个清掉，否则两个书库的目录名会互相串。 */
let INDEX_ROOT = ''

/**
 * 一个目录的书索引。没有 novel.json 就返回 null（不是书库里的书，比如文风样本目录）。
 * novel.json 坏掉不抛：标 broken 交给 scanProjects 放进 unreadable——用户才知道书没丢，
 * 是文件被手改坏了。
 */
function indexEntry(dir, dirSlug) {
  const file = novelFile(dir)
  let stat = null
  try {
    stat = fs.statSync(file)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    // 不是"没有"，是"暂时读不到"：不写进缓存，下次再试
    return {
      mtimeMs: 0,
      size: 0,
      lite: { dir, dirSlug, slug: dirSlug, title: '', updatedAt: '', broken: error && error.message ? error.message : String(error) },
    }
  }
  const cached = INDEX_CACHE.get(dir)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached
  let lite = null
  try {
    const raw = JSON.parse(readJsonText(file))
    const slug = String((raw && raw.slug) || '')
    lite = {
      dir,
      dirSlug,
      // slug 为空时用目录名顶上，和 scanProjects 原来的形状保持一致
      slug: slug || dirSlug,
      title: String((raw && raw.title) || '') || '未命名长篇',
      updatedAt: String((raw && raw.updatedAt) || ''),
      // novel.json 里的 slug 和目录名对不上：目录被复制过，或者被手工改过名。
      // 这里只做标记，不在 saveProject 里"顺手同步"——那会改变现有书的行为，
      // 而这个标记足够让 resolveProject 在撞车时把话说清楚。
      slugMismatch: Boolean(slug) && slug !== dirSlug,
    }
  } catch (error) {
    lite = { dir, dirSlug, slug: dirSlug, title: '', updatedAt: '', broken: error && error.message ? error.message : String(error) }
  }
  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, lite }
  INDEX_CACHE.set(dir, entry)
  return entry
}

/**
 * 轻量扫一遍书库：[{dir, dirSlug, slug, title, updatedAt, slugMismatch?, broken?}]。
 * 只取 novel.json 的一角；要完整项目自己调 readProjectAt（那是每个工具有用的部分，
 * 拿它拼索引就是"为了选一本书把二十本都解析一遍"）。
 */
export function scanIndex(config = {}) {
  const root = rootDir(config)
  if (INDEX_ROOT !== root) {
    INDEX_CACHE.clear()
    INDEX_ROOT = root
  }
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items = []
  const alive = new Set()
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const hit = indexEntry(dir, entry.name)
    if (!hit) continue
    alive.add(dir)
    items.push(hit.lite)
  }
  // 目录被删或改名之后，缓存条目再也不会被读到；顺手清掉，
  // 否则一个长会话里反复复制/删书会把整库的旧快照一直攒在内存里
  for (const dir of [...INDEX_CACHE.keys()]) {
    if (!alive.has(dir)) INDEX_CACHE.delete(dir)
  }
  return items
}

/**
 * 扫书库。坏掉的 novel.json 不隐藏：返回在 unreadable 里，
 * 否则用户只会看到"我的书不见了"而不知道是 JSON 被手改坏了。
 */
export function scanProjects(config = {}) {
  const root = rootDir(config)
  const items = []
  const unreadable = []
  // 目录列表和"变了没有"交给 scanIndex；书单要的 summary 是 normalize 之后才算得出来的
  // 数字，所以每本还得拿到完整项目。拿到的方式是 readProjectAt——它自己按
  // mtime + ctime + size 判断盘上那份字节变没变（命中时只花一次 stat，不读盘）。
  // 注意：这里**不能**把 project 快照长期留在 items 里给下一次用，每次都是重新 parse 的
  // 新对象；书单要的是"现在"，不是"上一次扫描时"。
  const entries = scanIndex(config)
  for (const entry of entries) {
    if (entry.broken) {
      unreadable.push({ slug: entry.dirSlug, error: entry.broken })
      continue
    }
    try {
      const project = readProjectAt(entry.dir)
      items.push({
        slug: project.slug || entry.dirSlug,
        dir: entry.dir,
        project,
        // 传 dir：书单上那个进度条也要能自证。以前它只加 card.words，删掉一章正文之后
        // 照样显示 33.6%，而真实是 16.8%——唯一说得清的数字藏在 novel_audit 里。
        summary: projectSummary(project, entry.dir),
      })
    } catch (error) {
      if (fs.existsSync(novelFile(entry.dir))) {
        unreadable.push({ slug: entry.dirSlug, error: error && error.message ? error.message : String(error) })
      }
    }
  }
  // 目录被删或改名之后，PROJECT_CACHE 里那本的文本再也不会被读到（每本几百 KB）。
  // 一个长会话里反复复制/删书会把这些陈年快照一直攒在内存里，所以顺手清掉；
  // 只清本次书库根目录下的键——readProjectAt 也能被指到根目录外的目录（对账包之类），
  // 那些不归这次扫描管。
  const alive = new Set(entries.map((e) => path.resolve(e.dir)))
  for (const key of [...PROJECT_CACHE.keys()]) {
    if (!alive.has(key) && isInside(root, key)) PROJECT_CACHE.delete(key)
  }
  items.sort((a, b) => String(b.project.updatedAt).localeCompare(String(a.project.updatedAt)))
  return { root, items, unreadable }
}

/** 选中一本之后才读全文——索引里没有章卡、台账和正文。 */
function openProject(entry) {
  let project = null
  try {
    project = readProjectAt(entry.dir)
  } catch (error) {
    // 索引和磁盘对不上（刚被删、刚被改坏）。说清是哪个目录，否则模型只看到一句
    // JSON 语法错误，不知道该去哪个目录里找丢的那本。
    throw new Error(
      `读不出《${entry.title || entry.dirSlug}》（${entry.dir}）：${error && error.message ? error.message : String(error)}`,
    )
  }
  return { slug: project.slug || entry.dirSlug, dir: entry.dir, project, summary: projectSummary(project, entry.dir) }
}

function bookLabel(entry) {
  return `${entry.title || '未命名长篇'}（${entry.dirSlug}）`
}

/** 按 slug / 目录名 / 书名定位一本书。书名允许模糊（包含即可），因为模型常直接写书名。 */
export function resolveProject(config, key) {
  const index = scanIndex(config)
  const root = rootDir(config)
  const wanted = String(key || '').trim()
  const readable = index.filter((e) => !e.broken)
  const broken = index.filter((e) => e.broken)
  if (!readable.length) {
    throw new Error(
      `书库里还没有书（${root}）。先用 novel_new 建一本${broken.length ? `；另有 ${broken.length} 个目录读不出来：${broken.map((e) => e.dirSlug).join('、')}` : ''}。`,
    )
  }
  if (!wanted) {
    if (readable.length === 1) return openProject(readable[0])
    throw new Error(`有 ${readable.length} 本书，必须指定 novel：${readable.map((e) => e.slug).join('、')}`)
  }

  // ① slug 精确。命中多本必须报错：目录被复制之后，副本的 novel.json 里 slug 还是原来那个，
  // 挑一本写下去 = 这一章正文进了副本，而回执一切正常，等你发现已经是几十章之后。
  const bySlug = readable.filter((e) => e.slug === wanted)
  if (bySlug.length > 1) {
    const mismatched = bySlug.filter((e) => e.slugMismatch).map((e) => e.dirSlug)
    throw new Error(
      `有 ${bySlug.length} 本书的 slug 都是「${wanted}」：${bySlug.map((e) => `目录 ${e.dirSlug}`).join('、')}。` +
        `这通常是复制目录留下的（副本 novel.json 里的 slug 没跟着改），按 slug 选书会写进其中一本。` +
        `把 novel 写成目录名（${bySlug.map((e) => e.dirSlug).join(' / ')}）或完整书名再调一次。` +
        (mismatched.length ? `其中 ${mismatched.join('、')} 的 slug 与目录名不一致。` : ''),
    )
  }
  if (bySlug.length === 1) return openProject(bySlug[0])

  // ② 目录名精确：目录名唯一，所以「雨 备份」这种副本能被明确指出来
  const byDir = readable.filter((e) => e.dirSlug === wanted)
  if (byDir.length === 1) return openProject(byDir[0])

  // ③ 书名精确
  const byTitle = readable.find((e) => e.title === wanted)
  if (byTitle) return openProject(byTitle)

  // ④ 正向模糊：书名里包含用户写的那串，或者 slug 里包含（slug 通常就是目录名）。
  // 模型最常写的是少写后半截书名。
  const loose = readable.filter((e) => e.title.includes(wanted) || e.slug.includes(wanted))
  // 模糊到多本就**不能再挑一本**：写错书 = 把这一章的正文写进另一本书里，
  // 而且回执一切正常。宁可报错让人说清。
  if (loose.length > 1) {
    throw new Error(
      `「${wanted}」能对上 ${loose.length} 本书：${loose.map(bookLabel).join('、')}。把 novel 写成完整书名或目录名再调一次。`,
    )
  }
  if (loose.length === 1) return openProject(loose[0])

  // ⑤ 反向包含：用户写的比书名长（「某长篇（第一部）」→《某长篇》）。
  // 单字书名单独排除在这一步之外——「雨夜」不该命中《雨》、《坟前》不该命中《坟》：
  // 单字书名做反向匹配只会把正文写进另一本书，而且回执完全正常。
  const reverse = readable.filter((e) => e.title.length >= 2 && wanted.includes(e.title))
  if (reverse.length > 1) {
    throw new Error(
      `「${wanted}」按书名包含匹配到 ${reverse.length} 本书：${reverse.map(bookLabel).join('、')}（是"你写的这串里含它的书名"）。把 novel 写成完整书名或目录名再调一次。`,
    )
  }
  if (reverse.length === 1) return openProject(reverse[0])

  throw new Error(`没找到「${wanted}」。现有：${readable.map(bookLabel).join('、')}`)
}

export function projectSummary(project, dir) {
  const written = project.chapters.filter((c) => c.words > 0 && c.status !== 'cut')
  const words = written.reduce((sum, c) => sum + c.words, 0)
  const finalCount = project.chapters.filter((c) => c.status === 'final').length
  const draftCount = project.chapters.filter((c) => c.status === 'draft' || c.status === 'revised').length
  const openThreads = project.threads.filter((t) => t.status === 'open').length
  const planned = project.chapters.filter((c) => c.status === 'planned').length
  const plannedWords = project.arcs.reduce((sum, a) => sum + (a.targetWords || 0), 0)
  const expectedChapters = project.arcs.reduce((sum, a) => sum + (a.expectedChapters || 0), 0)
  const summary = {
    slug: project.slug,
    title: project.title,
    genre: project.genre,
    words,
    targetWords: project.targetWords,
    plannedWords,
    expectedChapters,
    chapters: { total: project.chapters.length, written: written.length, final: finalCount, draft: draftCount, planned },
    threadsOpen: openThreads,
    characters: project.characters.length,
    // 四张台账的规模：这三个数就是"记忆有多大"，它们不随正文增长而失控
    facts: project.facts.length,
    items: project.items.length,
    timeline: project.timeline.length,
    crew: project.crew,
    updatedAt: project.updatedAt,
    progress: project.targetWords > 0 ? Math.min(1, words / project.targetWords) : 0,
  }
  // 传了 dir 就顺带给出"盘上真有正文"的版本。这一步很便宜（一次 readdir + 两个 stat，
  // 结果带缓存，见 chapterTextAudit），挂在 `/state` 每 6 秒一次的轮询上也不会成为负担。
  // 不传 dir 时行为和以前完全一样——书单页、导出、别处那些只要"卡上记了多少"的调用不受影响。
  if (dir) {
    const files = chapterTextAudit(project, dir)
    summary.wordsOnDisk = Math.max(0, words - files.missingWords)
    summary.chaptersOnDisk = files.present
    summary.missingCount = files.missing.length
    summary.missingWords = files.missingWords
    // 只给前几个章号：面板要显示"哪几章"，但回包里不该塞几百个数字。
    summary.missingSample = files.missing.slice(0, 5).map((m) => m.no)
  }
  return summary
}

/** 某一卷已经写了多少字。卷字数偏离检查、卷表都要用。 */
export function arcWords(project, arcId) {
  return project.chapters
    .filter((c) => c.arc === arcId && c.status !== 'cut')
    .reduce((sum, c) => sum + (c.words || 0), 0)
}

export function createProject(config, input = {}) {
  const root = ensureDir(rootDir(config))
  const title = String(input.title || '').trim()
  if (!title) throw new Error('novel_new 需要 title（书名）')
  let slug = slugOf(input.slug || title, '')
  // 重名就加序号，别覆盖已有书——写了几十万字被一次手滑覆盖是灾难
  let n = 2
  while (fs.existsSync(path.join(root, slug))) {
    slug = `${slugOf(input.slug || title, 'novel')}-${n}`
    n += 1
    if (n > 99) throw new Error(`书库里同名目录太多：${slug}`)
  }
  const dir = ensureDir(path.join(root, slug))
  const project = emptyProject({
    slug,
    title,
    genre: input.genre,
    premise: input.premise,
    style: {
      tone: input.tone,
      voice: input.voice,
      pov: input.pov,
      tense: input.tense,
      taboos: input.taboos,
      rules: input.rules,
      sample: input.sample,
    },
    targetWords: input.targetWords,
    chapterWords: input.chapterWords,
  })
  if (input.crew && typeof input.crew === 'object') {
    for (const key of ['skeleton', 'cards', 'bio', 'calibrate', 'draft', 'backup', 'audit']) {
      if (input.crew[key] != null) project.crew[key] = String(input.crew[key])
    }
  }
  // concept 的四个字段在 `novel_new` 的 schema 上是**四个独立的顶层参数**，
  // 所以这一块不能只在给了 `concept` 或 `logline` 时才建。以前的条件就停在
  // `input.concept || input.logline`，于是 `novel_new({ mainArc, ending })` 填了也一样：
  // 回执只字未提、盘上 concept 四个字段全空、开书清单还写着「构想 还没写」——
  // 用户会以为没保存，再填一遍，还是没保存（因为他填的从来不是那两个键）。
  if (
    input.concept ||
    input.logline ||
    input.mainArc ||
    input.ending ||
    input.sellingPoints ||
    input.premise
  ) {
    project.concept = {
      logline: String(input.logline || (input.concept && input.concept.logline) || input.premise || ''),
      sellingPoints: splitList(input.sellingPoints || (input.concept && input.concept.sellingPoints)),
      mainArc: String(input.mainArc || (input.concept && input.concept.mainArc) || ''),
      ending: String(input.ending || (input.concept && input.concept.ending) || ''),
    }
  }
  ensureDir(path.join(dir, 'chapters'))
  saveProject(dir, project)
  return { dir, project }
}

/**
 * 上次读到/写下 novel.json 时的文件指纹（mtime + 大小）。
 *
 * 为什么要有：saveProject 是把**调用方手里那份快照**整份写回去。两个进程
 * （两个 DSH 窗口、或者你开着编辑器手改）同时改同一本书时，后写的那次会把先写的
 * 整个覆盖掉，而且是静默的——章卡、台账、伏笔一起回到旧状态。
 * 这里记下"我们上次看到的版本"，保存前比一次：变了就报错，让人重新读。
 *
 * 这个 Map 现在只是**兜底**：它记的是"本进程最后一次读到的那一版"，而"最后一次读"
 * 和"手里这份快照"经常不是同一版——面板每 6 秒一次的 /state 会调 scanProjects，
 * 它把每本书都 readProjectAt 一遍，于是这一格被刷成最新，冲突就再也拦不住
 *（盘上被写回旧版，谁也没收到提示）。真正的主判据是钉在快照上的 SNAPSHOT_STAMP，
 * 见下面 stampSnapshot。这里留着，只为"调用方自己拼了个对象、没有快照版本"那条路
 * 不至于完全没有防线。
 *
 * 只比 mtime 不够：复制/同步工具常把时间戳一并保留，改完内容 mtime 还是旧的，
 * 这次保存照样把别人的改动盖掉。加上 size 之后"内容变了而字节数恰好没变"的概率
 * 极低（手改 JSON 几乎不可能保持字节数），代价只是 stat 多读两个字段。
 */
const SRC_STAMP = new Map()

/**
 * "这份快照是从哪个版本读出来的"——钉在 project 对象自己身上。
 *
 * 为什么必须是不可枚举的 symbol：
 *   ① saveProject 会把 project 整个 JSON.stringify 写盘，可枚举属性会被写进
 *      novel.json，那就成了要维护的持久字段，还得处理"文件里那个值过期了"；
 *   ② symbol 键不会被 JSON.stringify、Object.keys、展开运算符看见，也不会和
 *      手写字段撞名——它对这本书的内容是**完全透明**的。
 * 值里带 key（书的目录）：同一个 project 对象被写进别的目录时（复制书、导出），
 * 版本号没有可比性，宁可当作"没有快照版本"，也不要拿 A 书的版本去卡 B 书的保存。
 */
const SNAPSHOT_STAMP = Symbol('novelist.snapshotStamp')

function stampSnapshot(project, key, stamp) {
  if (!project || typeof project !== 'object') return project
  try {
    Object.defineProperty(project, SNAPSHOT_STAMP, {
      value: { key, mtimeMs: Number(stamp && stamp.mtimeMs) || 0, size: Number(stamp && stamp.size) || 0 },
      enumerable: false,
      configurable: true,
      writable: true,
    })
  } catch {
    /* 冻结的对象挂不上就算了：退回 SRC_STAMP 那条兜底判据 */
  }
  return project
}

/** 这份快照读出来时是哪个版本；不是从盘上读出来的（新建/手拼的）返回 null。 */
function snapshotStampOf(project, key) {
  const stamp = project && typeof project === 'object' ? project[SNAPSHOT_STAMP] : null
  if (!stamp || stamp.key !== key) return null
  return { mtimeMs: stamp.mtimeMs, size: stamp.size }
}

function stampOf(file) {
  try {
    const st = fs.statSync(file)
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return { mtimeMs: 0, size: 0 }
  }
}

/** 文件不存在（stamp 全 0）时不判定为冲突：那是"新建"，不是"被改"。 */
function sameStamp(a, b) {
  if (!a || !b) return true
  if (!a.mtimeMs || !b.mtimeMs) return true
  return a.mtimeMs === b.mtimeMs && a.size === b.size
}

export function saveProject(dir, project) {
  const file = novelFile(dir)
  const key = path.resolve(dir)
  // 出门前先验一次形状：normalizeProject 已经把坏的字段拦在门外了，但 saveProject
  // 是导出的，调用方可以自己拼一个对象塞进来。真写下去，盘上那几层就整份没了，
  // 而且没有撤销——正文 .md 还在，工具再也看不见。
  const shapeProblems = arrayFieldProblems(project)
  if (shapeProblems.length) throw arrayFieldError(shapeProblems, file, 'save')
  // 冲突判据：**调用方手里这份快照**的版本 vs 盘上现在这一版。
  // 不是"本进程最后一次读到的那版"——那个会被只读的 /state 轮询刷成最新（A5）。
  // 快照上没有版本（新建的书、手拼的对象）才退回 SRC_STAMP。
  const known = snapshotStampOf(project, key) || SRC_STAMP.get(key)
  const now = stampOf(file)
  if (known && !sameStamp(known, now)) {
    throw new Error(
      `这本的 novel.json 在我手里这份快照之后被别的东西改过了（盘上现在是 ${new Date(now.mtimeMs).toLocaleString('zh-CN')}）。` +
        '这次保存没写，免得把别人的改动整份盖掉。重新读一遍再来：先调一次 novel_status。',
    )
  }
  project.updatedAt = nowIso()
  project.slug = project.slug || path.basename(dir)
  // 比较和 rename 之间还隔着几十毫秒（要序列化整本书），卡在这个窗口里的外部写入
  // 仍然会被盖掉。所以 tmp 写好之后、rename 之前再比一次真章——这才是真正的
  // compare-and-swap，而不是"进门时查一次证件"。
  writeFileAtomic(file, `${JSON.stringify(project, null, 2)}\n`, () => {
    const again = stampOf(file)
    if (known && !sameStamp(known, again)) {
      throw new Error(
        '刚准备写回的那一刻 novel.json 又被改了，这次作废（谁也没覆盖谁）。' +
          '先调一次 novel_status 重新读，再改。',
      )
    }
  })
  const written = stampOf(file)
  SRC_STAMP.set(key, written)
  // 自己刚写完的那一版就是手里这份快照的新版本。不更新它，同一个对象连续保存两次
  //（工具里很常见：先落正文、再补摘要）第二次会被自己刚才那次写判成冲突。
  stampSnapshot(project, key, written)
  // 自己写的这一版必须立刻作废缓存，**不能**指望上面的 mtime 变了。
  // mtime 粒度粗的地方（FAT32 两秒一跳、部分网络盘和同步盘）连续两次保存可能落在
  // 同一 tick，而 size 也常常一模一样——updatedAt 是定长的 ISO 串，改一下章状态
  // 字节数不变。那时命中判据会判"没变"，于是刚写进去的内容自己读不到，
  // 而回执一切正常。这是这个缓存唯一能造成数据错误的地方，所以写路径明确兜住它。
  // 代价是写完之后第一次读要回到盘上（一次读盘，2-4 ms），换来不猜"我刚写了什么"。
  PROJECT_CACHE.delete(key)
  try {
    syncMirrors(dir, project)
  } catch {
    // 镜像只是方便人看的，写不出来不影响真相
  }
  return project
}

// ---------------------------------------------------------------------------
// 章卡与正文
// ---------------------------------------------------------------------------

/**
 * 章号里的中文数字：只认到百位（十 / 百），因为一本书的章数到不了千。
 * 不认「两」——「两个人」「两天」在标题里是实数，当章号只会误伤。
 */
const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CN_UNITS = { 十: 10, 百: 100, 千: 1000 }

/**
 * 中文数字转整数：十=10、十二=12、二十=20、二十三=23、一百零五=105、九十九=99、
 * 一千二百三十四=1234。不是数字的字符当结束符，「第十二章」整串传进来也能得到 12。
 */
function cnNumber(str) {
  let total = 0
  let digit = -1
  let seen = false
  for (const ch of String(str == null ? '' : str)) {
    if (Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) {
      seen = true
      digit = CN_DIGITS[ch]
      continue
    }
    const unit = CN_UNITS[ch]
    if (!unit) continue
    seen = true
    // 「十二」里的十前面没有数字，按 1 算；「二十三」是 2×10
    total += (digit < 0 ? 1 : digit) * unit
    digit = -1
  }
  if (digit >= 0) total += digit
  return seen && total > 0 ? total : NaN
}

/**
 * 把用户写的那串里的"数字序列"切出来（阿拉伯一段、中文一段）。
 * 用来判断能不能按章号解析：「第1章~第2章」有两段，拍平就成了第 12 章——
 * 用户想要的是一个区间，这种时候必须放弃数字解析，交给标题匹配。
 */
function numberSequences(raw) {
  return String(raw).match(/[0-9]+|[零一二三四五六七八九十百千]+/g) || []
}

/**
 * 整串里恰好一个数字序列时返回它（阿拉伯或中文），否则 NaN。
 *
 * 这是"能不能把用户写的那串当章号"的唯一判定入口：`chapterByIdOrNo` 和
 * `context.js` 装配上下文时都要回答同一个问题。各写一份的结果是——
 * 前者已经不再把「第1章~第2章」当第 12 章，后者照样装出第 12 章的上下文包。
 */
export function singleNumber(raw) {
  const seqs = numberSequences(raw)
  if (seqs.length !== 1) return NaN
  const no = /^[0-9]+$/.test(seqs[0]) ? Number(seqs[0]) : cnNumber(seqs[0])
  return Number.isFinite(no) && no > 0 ? no : NaN
}

/**
 * 从"章号"里解析出一个正整数；解析不出来返回 **0**。
 *
 * 和 `singleNumber` 的分工：那个回答"这串里能不能拍出一个数"（上下文装配用它做模糊
 * 匹配，容忍度高是好事）；这个回答"它是不是一个**明确写下来的章号**"——写盘路径用，
 * 容忍度必须低。
 *
 * 为什么写盘路径不能顺手用 `singleNumber`：`numberSequences('-2')` 抠出来的是 `['2']`，
 * 于是负数被读成正数；`'1.7'` 读成 1；`'第1章~第2章'` 读成 12 或 1。这些落到
 * `novel_write` 上就是"章号写错一个字 → 覆盖掉另一章的正文"，而回执只说「已落盘」。
 * 实测 chapter = `0` / `-2` / `1.7` / `"abc"` / `"第1章~第2章"` 五种写法**全部**写进了
 * 第 2 章，把原来 2100 字的正文顶成新写的几十个字。
 *
 * 只认这四种：`12` / `"12"` / `"第12章"` / `"12章"`。
 */
export function chapterNoStrict(raw) {
  if (raw == null) return 0
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : 0
  const text = String(raw).trim()
  const m = /^(?:第\s*)?([0-9]+)\s*章?$/.exec(text)
  if (m) {
    const n = Number(m[1])
    return Number.isSafeInteger(n) && n > 0 ? n : 0
  }
  // 中文数字也认（「十二」/「第十二章」），但必须**整串就是它**——不去串里抠。
  // 「第1章~第2章」这种区间仍然解析不出来，那正是要的效果。
  const cn = /^(?:第\s*)?([零一二三四五六七八九十百千]+)\s*章?$/.exec(text)
  if (cn) {
    const n = cnNumber(cn[1])
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  return 0
}

/**
 * 按 id / 整串标题 / 章号 / 标题子串 找一张章卡。
 *
 * `fuzzy: false` 关掉最后那一级"标题包含"兜底。**写盘的一律用这个**：
 * 兜底本来是给"查一下某章"用的方便，放在写路径上就变成了错写——
 * 书里没有第 12 章、只有「第112章」时，`"第112章".includes("12")` 为真，
 * 于是"写第 12 章"会安静地覆盖掉第 112 章，而被覆盖的那一章再也不会自己回来。
 */
export function chapterByIdOrNo(project, key, opts) {
  const raw = String(key == null ? '' : key).trim()
  if (!raw) return null
  const fuzzy = !(opts && opts.fuzzy === false)
  const chapters = Array.isArray(project && project.chapters) ? project.chapters : []
  // 顺序是刻意的：id 和整串标题是写死的东西，比"里面有个数字"可靠得多。
  // 先按数字猜，会把自定 id（ch12）和区间（第1章~第2章）都猜错，而且是静默猜错。
  const byId = chapters.find((c) => c.id === raw)
  if (byId) return byId
  const byTitle = chapters.find((c) => c.title === raw)
  if (byTitle) return byTitle
  // 只有一个数字序列才按章号解析。两段以上的（区间、带日期的标题）拍平必然错，
  // 宁可返回 null 让调用方走"没指定第几章"的分支，也不能悄悄写到第 12 章。
  const no = singleNumber(raw)
  if (Number.isFinite(no)) {
    const byNo = chapters.find((c) => c.no === no)
    if (byNo) return byNo
  }
  if (!fuzzy) return null
  return chapters.find((c) => c.title.includes(raw)) || null
}

export function chapterFileRel(card) {
  const name = safeName(card.title || '') || 'untitled'
  return path.join('chapters', `${pad3(card.no)}-${name}.md`)
}

/**
 * 卡上记的 `file` 是不是**这一章**的文件。
 *
 * 为什么需要这个判断：writeChapterText 一直有一条"标题改了顺手把文件改名过去"的逻辑
 * （card.file 存在、约定路径不存在 → renameSync）。可 card.file 是持久化字段，
 * 手改过的 novel.json、从别处拷来的书、以前某个版本的 bug，都能让它指到**别的章**
 * 的文件上：写第 3 章时把 `chapters/002-二.md` 搬成 `chapters/003-三.md`，
 * 紧接着 writeFileAtomic 把它覆盖掉——第 2 章的正文当场没了，卡上还记着 480 字。
 *
 * 认法只有两种，都在"这是本章的稿子"这一边：
 *   ① 文件名和约定名一模一样（`003-三.md`），只是放在别的目录里；
 *   ② 文件名开头的三位章号就是本章的（`003-旧标题.md`——标题改过、文件还没挪）。
 * 都不满足就是别人的文件，一个字节都不碰。
 * 备份/临时文件即使同号也不算（`003-三.20261201…bak.md`）：搬它等于把上一版藏起来。
 */
function isOwnChapterFile(rel, card, expectedRel) {
  const base = path.basename(String(rel || ''))
  if (!base) return false
  if (base === path.basename(String(expectedRel || ''))) return true
  if (/\.bak\.md$/i.test(base) || /\.tmp$/i.test(base)) return false
  const m = /^(\d{1,9})-/.exec(base)
  const no = Number(card && card.no)
  return Boolean(m) && Number.isInteger(no) && no > 0 && Number(m[1]) === no
}

/**
 * 正文备份文件名：`003-标题.20261128T155409123.bak.md`，带毫秒时间戳。
 *
 * 以前是写死的 `003-标题.bak.md`：连续跑两次"写回"，第二次就把第一次的备份盖掉了。
 * 而备份的全部意义是"改坏了能回到动手之前"——只留最近一次，等于只能退回一步，
 * 第二次改坏了就没救了。同一毫秒内连写两次的极端情况再补 -2、-3。
 */
export function backupPathFor(dir, card) {
  const base = `${pad3(card.no)}-${safeName(card.title || '') || 'untitled'}`
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17)
  const chapters = path.join(dir, 'chapters')
  let file = path.join(chapters, `${base}.${stamp}.bak.md`)
  let i = 2
  while (fs.existsSync(file) && i < 1000) {
    file = path.join(chapters, `${base}.${stamp}-${i}.bak.md`)
    i += 1
  }
  return file
}

// ---------------------------------------------------------------------------
// 正文路径边界
// ---------------------------------------------------------------------------

/**
 * 路径越界的记录。读的时候不炸（老数据可能已经把 card.file 写坏了，
 * 一炸整本书都打不开），但也不能默不作声——那会表现成"这一章是空的"。
 * 攒起来由 novel_status 带出去，人能看见是哪一章的哪个路径出了问题。
 *
 * 按书目录隔离：一次 status 只能看到自己这本的。允许重复读取（不清空），
 * 因为面板会反复拉 status，清空式上报会让用户只看见一帧。
 * 真正写成功一章时把那一章的记录删掉——那才叫"修好了"。
 */
const PATH_WARNINGS = []

function notePathWarning(dir, rel, why) {
  const key = path.resolve(String(dir || '.'))
  const target = String(rel || '')
  const hit = PATH_WARNINGS.find((w) => w.key === key && w.rel === target)
  if (hit) {
    hit.why = why
    hit.at = Date.now()
    return
  }
  PATH_WARNINGS.push({ key, rel: target, why, at: Date.now() })
  if (PATH_WARNINGS.length > 100) PATH_WARNINGS.shift()
}

function clearPathWarning(dir, rel) {
  const key = path.resolve(String(dir || '.'))
  const target = String(rel || '')
  for (let i = PATH_WARNINGS.length - 1; i >= 0; i -= 1) {
    if (PATH_WARNINGS[i].key === key && PATH_WARNINGS[i].rel === target) PATH_WARNINGS.splice(i, 1)
  }
}

/** 这本书当前挂着的路径告警（只读，不清空）。 */
export function pathWarnings(dir) {
  const key = path.resolve(String(dir || '.'))
  return PATH_WARNINGS.filter((w) => w.key === key).map((w) => `${w.rel} —— ${w.why}`)
}

function normCase(p) {
  return String(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

function isInside(root, abs) {
  const r = normCase(root)
  const a = normCase(abs)
  return a === r || a.startsWith(`${r}/`)
}

/**
 * 把 novel.json 里的相对路径解析成绝对路径，并且**卡死在书籍目录里**。
 *
 * card.file 是持久化字段。`path.join(dir, card.file)` 不拦 `..`：手改过小说库、
 * 从别处拷来的 novel.json、或者哪天加的一个导入功能，都能让它变成 `../../某文件`，
 * 于是"读第 3 章"跑去读目录外的文件，"写第 3 章"往目录外写，全程没有任何提示。
 * path.resolve 还有一个作用：绝对路径（`D:\x`）会被它还原成真正的绝对路径，
 * 于是同样被下面的前缀检查拦下——path.join 做不到这一点。
 */
export function resolveBookPath(dir, rel) {
  const root = path.resolve(String(dir || '.'))
  const raw = String(rel == null ? '' : rel).trim()
  if (!raw) throw new Error('文件路径为空')
  const abs = path.resolve(root, raw)
  if (!isInside(root, abs)) {
    const why = `越界（不在书籍目录内）`
    notePathWarning(dir, raw, why)
    throw new Error(`正文文件必须位于书籍目录内：${raw}`)
  }
  return abs
}

/**
 * 符号链接兜底。
 *
 * 字符串检查挡得住 `..`，挡不住 `chapters/x.md` 实际是个指向别处的符号链接。
 * 只有真解析一次才看得见。做法：沿路径往上找到最近一个**存在**的祖先，
 * 把 root 和这个祖先都 realpath 一遍再比——这样文件还没创建（新章）时也能查。
 * realpath 失败（盘符暂时不在、权限不足）不在这里报错，交给随后的读写去报，
 * 免得把"网络盘掉线"误报成"路径越界"。
 */
function assertRealInside(dir, abs) {
  const root = path.resolve(String(dir || '.'))
  let probe = abs
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(probe)) break
    const parent = path.dirname(probe)
    if (parent === probe) return
    probe = parent
  }
  try {
    const realRoot = fs.realpathSync(root)
    const realProbe = fs.realpathSync(probe)
    if (!isInside(realRoot, realProbe)) {
      notePathWarning(dir, abs, '经符号链接指到目录外')
      throw new Error(`路径经符号链接指到了书籍目录外：${abs}`)
    }
  } catch (error) {
    if (error && /符号链接/.test(String(error.message || ''))) throw error
  }
}

/**
 * 一章正文的字节 → 文本。
 *
 * 为什么不能直接 `readFileSync(abs, 'utf8')`：它对**非 UTF-8 字节不抛错**，而是把每个
 * 解不出来的字节换成 U+FFFD。一份 GBK 稿子（8 个字节的「中文」）读出来是 "�������"、
 * countWords 得到 0，而 state 仍然是 ok；接着 mode:'append' 把这串乱码原样接上新内容
 * 写回去——原始 8 个字节就换成一串 U+FFFD 了，连 .history 里备份的都是这串乱码。
 * 中文作者把 .md 交给 Word/WPS/记事本"另存为"一次，出来的多半就是 GBK。
 *
 * 顺序是刻意的：**先严格 UTF-8**（绝大多数稿子就是 UTF-8，一次解码成功，零代价），
 * 失败再看 GBK；两边都不行才报错，绝不返回一串 U+FFFD 冒充正文。
 * 解出来的文本一定是合法 Unicode，回写成 UTF-8 是无损的。
 *
 * U+FFFD 那条判据不能省：GBK 解码器几乎对任何字节都能"解"出东西，
 * 真正会漏网的是"解出来仍带替换字符"——那说明这份字节既不是 UTF-8 也不是 GBK。
 */
const UTF8_STRICT_DECODER = (() => {
  try {
    return new TextDecoder('utf-8', { fatal: true })
  } catch {
    return null
  }
})()

/** GBK 解码器：懒建，建不出来记成 false（small-icu 的精简 Node 就是这样）。 */
let GBK_DECODER = null

function gbkDecoder() {
  if (GBK_DECODER !== null) return GBK_DECODER
  try {
    GBK_DECODER = new TextDecoder('gbk', { fatal: true })
  } catch {
    GBK_DECODER = false
  }
  return GBK_DECODER
}

function decodeChapterBytes(buf) {
  if (UTF8_STRICT_DECODER) {
    try {
      return { text: UTF8_STRICT_DECODER.decode(buf), encoding: 'utf-8' }
    } catch {
      /* 不是合法 UTF-8，往下试 GBK */
    }
  } else {
    // 没有 TextDecoder 的运行时（理论上不会发生）：退回 toString，但自己查替换字符。
    const text = buf.toString('utf8')
    if (!text.includes('\uFFFD')) return { text, encoding: 'utf-8' }
  }
  const gbk = gbkDecoder()
  if (!gbk) {
    throw new Error('这一章不是 UTF-8，而这个 Node 没有 GBK 解码器（编译时用了 small-icu）——先用记事本把它另存成 UTF-8 再打开')
  }
  let text = ''
  try {
    text = gbk.decode(buf)
  } catch {
    throw new Error('这一章的字节既不是 UTF-8 也不是 GBK（两种解码都失败）——先用记事本按 UTF-8 另存一份，别在这个状态上写回')
  }
  if (text.includes('\uFFFD')) {
    throw new Error('这一章的字节既不是 UTF-8 也不是 GBK（按 GBK 解出来仍有替换字符）——先用记事本按 UTF-8 另存一份，别在这个状态上写回')
  }
  return { text, encoding: 'gbk' }
}

/**
 * 读一章正文。
 *
 * 三种情况必须分清楚，以前它们都被吞成同一个 ''：
 *   ① 这一章还没写（card.file 为空，或者文件不存在）→ 返回 ''。这是正常状态，
 *      planned 章本来就没有文件，调用方靠 '' 判断"还没写"。
 *   ② card.file 越界/为空 → 返回 ''。这个返回本身是妥协：resolveBookPath 上面那段
 *      写了原因（老书里 card.file 可能已经被手改坏，一炸整本书都打不开），
 *      而越界已经记进 PATH_WARNINGS，novel_status 会把它带出去。
 *   ③ 文件在、但读不出来（被别的程序独占、权限、被换成目录、IO 错）→ **看调用方要什么**。
 *
 * 为什么 ③ 要分两种：以前它无条件返回 ''，于是 mode:'append' 拿到 0 字，把"追加"
 * 变成"用这次新写的几十个字覆盖掉整章"，而且是静默的——实测 801 字的章被 9 个字顶掉，
 * 连 .history 里都没有备份（备份只在 replace 且读到了旧正文时才留）。
 * 但无条件抛错是另一个方向的过头：一章读不出来，novel_audit / novel_context / novel_export
 * / novel_natural 会**整本**失败（实测把一章换成目录，这四个全返回「没做成」），
 * 而作者只是想查一下别的章。两种都错。
 *
 * 所以：
 *   - 写路径（append / replace / 任何会把文本写回去的地方）传 `{ strict: true }` → 抛错，
 *     文件一个字节都不会动。这是唯一能真正毁稿的路径，必须最严。
 *   - 只读路径（体检、上下文包、导出、风格贴合、检索）默认容错 → 返回 ''，
 *     和"这一章还没写"同一个语义。代价是那一章会被当成空章统计（体检可能报"太短"），
 *     但这个误报是可见的、可纠正的；整本书打不开是不可用的。
 *
 * 不用"返回带标记的对象"：调用方全都把它当字符串用（.trim()/.slice()/拼进导出），
 * 换成对象会在那些地方静默变成 "[object Object]"，比现在更糟。
 *
 * 还有一条容易漏的：找文件有**两条线索**——`card.file`（记下来的路径）和
 * `chapterFileRel` 算出来的约定路径。只认前者会把"卡上没记 file、文件却好好躺在
 * chapters/ 里"的章读成空，而这本书在别的工具里可能又是读得到的。两条都找不到、
 * 卡片又声称自己有正文时，那是**稿子丢了**，不是"还没写"。
 */
export function readChapterText(dir, card, opts) {
  const strict = Boolean(opts && opts.strict)
  // 可选的回执对象：调用方传进来，这里把"为什么读成空"填进去。
  // 面板阅读器要它——它以前只拿到 `text: ''`，于是把"稿子丢了"画成
  // 「这一章还没有正文」，同一屏上面还写着「2,100 字」，两句话自相矛盾。
  const report = opts && opts.report && typeof opts.report === 'object' ? opts.report : null
  const say = (state, why) => {
    if (!report) return
    report.state = state
    report.why = String(why || '')
  }
  if (!card) {
    say('empty', '')
    return ''
  }
  // 两条线索都试：`card.file` 是记下来的路径，`chapterFileRel` 是约定路径。
  //
  // 只认 `card.file` 会把"卡上没记 file、文件却好好躺在 chapters/ 里"的章读成空。
  // 这不是理论问题：《某长篇》380 张卡只有一张带 file。自然度那边早就自己兜了
  // 这一层（见 natural.js 的 readChapterForScan），而体检 / 上下文包 / 导出 / 检索
  // 全都没兜——于是同一本书在不同工具里的"写了多少章"能差一大截，而每个工具
  // 单独看都正常。兜在 store 这一层，所有调用方一次性对齐。
  const tries = []
  if (card.file) tries.push(String(card.file))
  const rel = chapterFileRel(card)
  if (rel && !tries.includes(rel)) tries.push(rel)

  // 每条线索都读，**不"读到就返回"**。
  //
  // 以前读成功（哪怕读出来是空串）就 return，于是：card.file 指着一个存在但空白的
  // 旧文件时，约定路径上那份 6300 字的真稿永远读不到；紧接着 append 拿到 '' 当旧正文，
  // index.js 的备份条件是 `old.trim()` 非空 → 不产生 .bak → 真稿被几十个字覆盖。
  // 空文件不是"这一章没有正文"，它只是这一条线索上没有——继续看下一条。
  //
  // 反过来，一条线索读不出来（EISDIR/EACCES）也不再立刻停：另一条线索上可能正是
  // 那份好稿子。两条都不行时才按老规矩走 ③。
  const picks = []
  let readError = null
  let readRel = ''
  let escaped = 0
  // 同一个文件被两条线索指到时只读一次：card.file 是手写或从别的系统拷来的话，
  // 分隔符可能写成 `chapters/003-三.md`，而约定路径是 `chapters\003-三.md`——
  // 字符串不同、文件相同。按真实绝对路径去重（大小写不敏感，Windows 上 `C:\x` 和 `c:\x`
  // 是同一个文件），否则一章要读两遍盘，还会白白比出一次"两份内容一样"。
  const readAbs = new Set()
  for (const candidate of tries) {
    let abs
    try {
      abs = resolveBookPath(dir, candidate)
    } catch {
      // 见上面 ②：宁可这一章读成空，也不能让一个坏字段把整本书的读取全炸掉
      escaped += 1
      continue
    }
    const absKey = normCase(abs)
    if (readAbs.has(absKey)) continue
    readAbs.add(absKey)
    let buf
    try {
      buf = fs.readFileSync(abs)
    } catch (error) {
      // 不存在 = 换下一条线索（可能 file 记的是旧名，约定路径才对）
      if (error && error.code === 'ENOENT') continue
      if (!readError) {
        readError = error
        readRel = candidate
      }
      continue
    }
    let decoded
    try {
      decoded = decodeChapterBytes(buf)
    } catch (error) {
      // 编码解不了 = 这条线索上读不出可用文本。说清楚是哪一份，别把两种坏法混成一句。
      if (!readError) {
        readError = error
        readRel = candidate
      }
      continue
    }
    clearPathWarning(dir, candidate)
    picks.push({ rel: candidate, text: decoded.text, encoding: decoded.encoding })
  }

  // 选哪一份：非空的优先（这是 A4 的关键——空文件不许把真稿挡在外面），
  // 都非空就按线索顺序取第一条（card.file 在前）。
  const filled = picks.filter((p) => p.text.trim())
  const chosen = filled[0] || picks[0] || null
  if (chosen) {
    // 两条线索各是一份**非空**而且内容不同的正文：选哪份都要让人知道，
    // 否则"第 3 章读到的是第 2 章的内容"这种事会一直没人发现。
    if (filled.length > 1 && filled[0].text !== filled[1].text) {
      const first = filled[0]
      const second = filled[1]
      const a = countWords(first.text).toLocaleString('zh-CN')
      const b = countWords(second.text).toLocaleString('zh-CN')
      noteReadIssue(
        dir,
        card,
        first.rel,
        `${first.rel}（${a} 字）和 ${second.rel}（${b} 字）都是这一章的正文，内容却不一样；这次按 ${first.rel} 用。` +
          '留一份、删一份，或者把卡上的 file 改成该留的那份。',
        'conflict',
      )
    }
    if (chosen.encoding !== 'utf-8') {
      // A2 的另一半：解码成功了，但作者该知道这一章的字节不是 UTF-8，
      // 以及下一次写回会把它们换成 UTF-8。这不是错误，是一条"你可能想知道"。
      noteReadIssue(
        dir,
        card,
        chosen.rel,
        `${chosen.rel} 不是 UTF-8（按 GBK 解码，共 ${countWords(chosen.text).toLocaleString('zh-CN')} 字）` +
          '——内容读到了，不是空章，也不是丢稿；下一次写回会按 UTF-8 存。',
        'gbk',
      )
    }
    // 读到了，但里面一片空白。卡上还记着字数的话，这两件事对不上：
    // "写了又被清空/写坏"和"还没写"在统计里长得一样，但处理方式完全不同。
    const blankBody = !chosen.text.trim()
    const claimed = claimsText(card)
    if (blankBody && claimed) {
      noteReadIssue(dir, card, chosen.rel, `${chosen.rel} 存在，但里面是空的`, 'blank')
    }
    say(blankBody ? (claimed ? 'blank' : 'empty') : 'ok', blankBody && claimed ? `${chosen.rel} 存在，但里面是空的` : '')
    return chosen.text
  }

  const label = card.title ? `第${card.no}章「${card.title}」` : `第${card.no}章`

  if (readError) {
    const code = readError && readError.code ? String(readError.code) : ''
    const raw = String((readError && readError.message) || readError)
    // Node 的 fs 错误 message 本身就以 code 开头（"EACCES: permission denied, open ..."），
    // 直接拼会变成"EACCES：EACCES: permission denied"，读起来像出了两个错。
    const why = code && !raw.startsWith(code) ? `${code}：${raw}` : raw
    if (!strict) {
      // 只读路径：记一笔，让下面检查过的人知道这一章被跳过了，而不是以为它是空的
      noteReadIssue(dir, card, readRel, why, 'unreadable')
      say('unreadable', why)
      return ''
    }
    const wrapped = new Error(
      `${label}的正文读不出来（${readRel}）：${why}。` +
        '文件在，内容读不到——它不是空章。' +
        '先把这个文件关掉/解除占用（或者从 chapters/ 与 .history 里核对它还在不在），再重试；' +
        '在这个状态上追加或改写，等于用这次的几十个字覆盖整章。',
    )
    // 保留原始错误码：上层若要区分"被占用"（EPERM/EBUSY）和"根本不是文件"（EISDIR），
    // 只能靠它，而 message 里塞一个 code 字符串既难解析又会随 Node 版本变。
    if (readError && readError.code) wrapped.code = readError.code
    wrapped.cause = readError
    throw wrapped
  }

  // 路径本身越界（card.file 被手改成了 `../x` 或绝对路径）：这是**路径写错**，
  // 不是**文件丢了**。越界已经记进 PATH_WARNINGS（novel_status 会念出来），
  // 再在这儿记一条 missing 会把"路径字段坏了"说成"稿子丢了"，
  // 把人指到 chapters/ 里白找一遍。两条通道各说各的，别合并。
  if (escaped) {
    say('unreadable', '卡片上写的路径落在书目录外面（比如 ../x）——先把这个字段改回来')
    return ''
  }

  // 两条线索都没有这个文件。卡上要是说自己有正文，那就是**丢了**，不是"还没写"。
  //
  // 写路径这里用**更硬**的判据（`words > 0`）而不是 claimsText 那个宽的：
  // 一章被标成 draft 但字数 0，很可能只是先标了个状态、正文还没动笔；
  // 拿它去拦住写入，会变成"我想写第 5 章，它说我的稿子丢了"。
  // 而 `words > 0` 是硬证据——那串数字只可能来自一次真的写盘。
  const claimsHard = Number(card.words) > 0
  if (claimsHard || claimsText(card)) {
    const why = claimsHard
      ? `卡上记着 ${Number(card.words).toLocaleString('zh-CN')} 字，但磁盘上找不到（${tries.join(' 或 ')}）`
      : `卡片状态是 ${card.status}，但磁盘上找不到（${tries.join(' 或 ')}）`
    if (!strict) {
      noteReadIssue(dir, card, tries[tries.length - 1] || '', why, 'missing')
      say('missing', why)
      return ''
    }
    if (claimsHard) {
      const gone = new Error(
        `${label}的正文文件不在了：${why}。` +
          '这不是"还没写"——卡上有字数记录。先在 chapters/ 和 .history 里找一下它是不是被改名或挪走了；' +
          '在这个状态上写下去，这一章会变成新的一章，字数也按新内容重算，旧的再也找不回来。',
      )
      // 标一个和 ENOENT 同形的 code：上层（导出、面板）要能分辨"文件没了"和"读不出来"，
      // 而这两种的处置方式完全不同——一个去 .history 里捞，一个是去关掉占用的程序。
      gone.code = 'ENOENT'
      throw gone
    }
  }
  say('empty', '')
  return ''
}

/**
 * 容错读取时记下的"文件在、但读不出来"的章。
 *
 * 只读路径返回 '' 会让体检把那一章当空章（报"太短"或"缺正文"），那是误报。
 * 这份清单让 novel_audit 能单独说一句"N 章正文读不出来"，点出真正的原因。
 * 进程内累积、有上限，不是持久状态。
 */
const CHAPTER_READ_WARNINGS = []

/**
 * 这张卡自己说"我有正文"吗（宽判据，只用于**只读路径的警告**）。
 *
 * `words > 0` 是硬证据。`status` 不是 planned/cut 也算——一章被标成 draft/revised/final
 * 却一个字都读不到，多半是正文丢了或者写盘失败过，值得让人看一眼。
 *
 * 这道门是防**假警告**的：《某长篇》380 张卡里 379 张是 `status: planned` + `words: 0`
 * ——它们不是读不到，是还没写。没有这道门会刷 379 条假警告，`novel_audit` 会印出
 * 「⚠ 有 379 章正文读不出来，不是还没写」这种自相矛盾的话。
 *
 * 写路径**不要**用它（见 readChapterText 末尾：那里只用 `words > 0`）。
 */
function claimsText(card) {
  if (!card) return false
  if (Number(card.words) > 0) return true
  const status = String(card.status || '')
  return Boolean(status) && status !== 'planned' && status !== 'cut'
}

/**
 * 记一条"这一章读不出来"。`kind` 决定上层怎么说这句话：
 *   unreadable  文件在、内容读不到（权限/被独占/被换成目录/IO 错）
 *   missing     卡上说自己有正文，磁盘上到处都找不到
 *   blank       文件在，但里面一片空白，而卡上记着字数
 *
 * 为什么要去重：同一章会被读很多次（体检、上下文包、导出、检索各一次），
 * 不去重的话一次体检后面会挂四五条一模一样的记录，读的人第一反应是"怎么这么多章坏了"。
 */
function noteReadIssue(dir, card, file, why, kind) {
  for (const w of CHAPTER_READ_WARNINGS) {
    if (w.dir === dir && w.no === card.no && w.kind === kind) return
  }
  CHAPTER_READ_WARNINGS.push({
    dir,
    no: card.no,
    title: String(card.title || ''),
    file,
    why,
    kind,
  })
  if (CHAPTER_READ_WARNINGS.length > 200) CHAPTER_READ_WARNINGS.shift()
}

/**
 * 这张卡在磁盘上到底有没有正文文件（两条线索都看，只 stat、不读）。
 *
 * 存在的理由是"卡上什么记号都没有、但 chapters/ 里真有文件"那种书——把已经写好的
 * `.md` 直接丢进 `chapters/` 导入，是最自然的一种用法，而那些卡的 `card.file` 和
 * `card.words` 都是空的。`readChapterText` 现在两条线索都会试，可 audit 前面还有一道
 * `if (card.words > 0 || card.file)` 的门：两个字段都说"没写"时它连读都不读，
 * 于是兜底路径对这类书等于不存在。
 *
 * 代价是一次 stat（380 张卡约 3–8 毫秒），换的是"导入的书能被体检看见"。
 */
export function chapterHasFile(dir, card) {
  if (!card) return false
  for (const rel of [card.file, chapterFileRel(card)]) {
    if (!rel) continue
    try {
      if (fs.statSync(resolveBookPath(dir, String(rel))).isFile()) return true
    } catch {
      // 不存在、越界、是目录——都算"这条线索上没有可读的正文文件"
    }
  }
  return false
}

/**
 * 全书正文文件的"在不在"快扫：**一次 readdir + 缓存**，不做逐章 stat。
 *
 * 它回答一个问题：`card.words` 加出来的"已写字数"，有多少是**盘上真有正文**的。
 * 以前 `novel_status` 和 `novel_audit` 报两个数（一个累加 card.words，一个数磁盘正文），
 * 删掉一章正文之后前者仍然乐观——实测 6,720 vs 3,360，面板进度条画的是 33.6% 而真实
 * 16.8%。这个函数给前者一个能自证的口径：缺了哪几章、共缺多少字。
 *
 * 为什么用 `readdir` 而不是逐章 `statSync`：一次系统调用就能拿到 `chapters/` 下所有
 * 文件名，和章数无关。380 张卡和 8 张卡一样便宜。
 *
 * 为什么缓存键里**必须**有 `chapters/` 目录自己的 mtime：这一项量的就是"文件还在不在"，
 * 而删掉/改名/新建一个 `.md` 会更新目录 mtime，改内容不会（改内容也不影响"在不在"）。
 * 只盯 `novel.json` 的指纹会把"正文被删了"这一类整个漏掉——而那正是这项要抓的东西。
 * 命中缓存时总共两次 stat（novel.json + chapters/），挂在 `/state` 每 6 秒一次的轮询上
 * 也不会成为负担。
 */
const TEXT_AUDIT_CACHE = new Map()
/** 缓存里最多留几本书。一个书库七八本，留 64 是给"临时拷来拷去"留的余量。 */
const TEXT_AUDIT_CACHE_MAX = 64

function fileSig(file) {
  try {
    const st = fs.statSync(file)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return '0:0'
  }
}

export function chapterTextAudit(project, dir) {
  const key = path.resolve(String(dir || ''))
  const novelSig = fileSig(novelFile(key))
  const chaptersSig = fileSig(path.join(key, 'chapters'))
  const hit = TEXT_AUDIT_CACHE.get(key)
  if (hit && hit.novelSig === novelSig && hit.chaptersSig === chaptersSig) return hit.result

  // 只收**普通文件**的名字（`withFileTypes` 那一次系统调用里就有这个信息，不额外 stat）。
  //
  // 以前这里是 `readdirSync(...).map(n => n.toLowerCase())`：一个叫 `003-雪夜.md` 的
  // **目录**、一个同名的 `.bak.md`、甚至 `.history` 都会进这个集合，于是"有正文"这件事
  // 全是假的——而这个函数存在的唯一理由就是让进度条别再说谎（实测 missingCount=0
  // 而直接读那一章是空串）。所以判据必须是"是个文件，而且是本章该有的那个文件名"。
  let names = new Set()
  try {
    for (const entry of fs.readdirSync(path.join(key, 'chapters'), { withFileTypes: true })) {
      if (entry.isFile()) {
        names.add(entry.name.toLowerCase())
        continue
      }
      // 符号链接单独看一眼：用户可能把稿子软链进 chapters/。只有链接才付这一次 stat，
      // 正常书走不到这里。断链、指到目录，都不算有正文。
      if (entry.isSymbolicLink()) {
        try {
          if (fs.statSync(path.join(key, 'chapters', entry.name)).isFile()) names.add(entry.name.toLowerCase())
        } catch {
          /* 断链：不算 */
        }
      }
    }
  } catch {
    names = new Set()
  }

  const missing = []
  let present = 0
  let missingWords = 0
  for (const card of (project && project.chapters) || []) {
    if (!card || card.status === 'cut') continue
    // 卡上既没记字数、也没记文件 —— 那就是还没写，不参与统计。
    const claims = Number(card.words) > 0 || Boolean(String(card.file || '').trim())
    if (!claims) continue
    const wantRel = chapterFileRel(card)
    // 快判据只认**本章约定的文件名**。卡上 file 记的名字不算：那个字段可以指到
    // 别的章的文件上（A3 那种坏法），拿它当"有正文"等于把别人的稿子算成本章已写。
    let ok = names.has(path.basename(wantRel).toLowerCase())
    if (!ok) {
      // chapters/ 里没有这个名字（老书把正文放别处、或者 file 记的是旧名）：
      // 只有这种情况才付一次 stat，而且仍然要求它是**本章**的文件
      //（同名、或者同章号前缀），否则别人那一章的稿子会被算成本章"已写"。
      for (const rel of [card.file, wantRel]) {
        if (!rel) continue
        if (!isOwnChapterFile(String(rel), card, wantRel)) continue
        try {
          if (fs.statSync(resolveBookPath(key, String(rel))).isFile()) {
            ok = true
            break
          }
        } catch {
          /* 越界或不存在，都算这条线索上没有 */
        }
      }
    }
    if (ok) {
      present += 1
      continue
    }
    const words = Number(card.words) || 0
    missing.push({ no: card.no, title: String(card.title || ''), words })
    missingWords += words
  }

  const result = { present, missing, missingWords }
  TEXT_AUDIT_CACHE.set(key, { novelSig, chaptersSig, result })
  if (TEXT_AUDIT_CACHE.size > TEXT_AUDIT_CACHE_MAX) {
    TEXT_AUDIT_CACHE.delete(TEXT_AUDIT_CACHE.keys().next().value)
  }
  return result
}

/**
 * 取走（并清空）本进程累积的读失败记录。
 *
 * 传 `dir` 时**只取这一本的、也只清这一本的**。以前是无参全取，调用方拿到之后才
 * `.filter(w => w.dir === item.dir)`——于是"先体检 A 书、再体检 B 书"这条路上，
 * A 那一次把 B 的记录连带取走了，B 的体检里那条 ⚠ 永远不出现。记录没丢过，
 * 只是被别人的一次体检吃掉了，而这恰好发生在"我明明有章读不出来"的时候。
 *
 * 不传 `dir` 时保持旧语义（全取全清），留给"把所有警告一次念完"的场合。
 */
export function drainChapterReadWarnings(dir) {
  const want = String(dir || '')
  if (!want) {
    const out = CHAPTER_READ_WARNINGS.slice()
    CHAPTER_READ_WARNINGS.length = 0
    return out
  }
  const out = []
  // 倒着删，删到哪一格都不影响前面还没看的下标；unshift 保住原来的先后顺序。
  for (let i = CHAPTER_READ_WARNINGS.length - 1; i >= 0; i -= 1) {
    if (String(CHAPTER_READ_WARNINGS[i].dir || '') !== want) continue
    out.unshift(CHAPTER_READ_WARNINGS.splice(i, 1)[0])
  }
  return out
}

/**
 * 写正文。标题改了会顺手把文件名改过去——但只改**这一章自己**的那个旧文件。
 *
 * 「这一章自己的」由 isOwnChapterFile 判定，不是"card.file 上写着的任何路径"：
 * 以前的条件只有一个"存在且约定路径不存在"，于是 card.file 指到别的章时，
 * 这里会把别人的文件 rename 过来、紧接着覆盖掉——那一章当场没了。
 */
export function writeChapterText(dir, card, text) {
  const body = String(text || '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd()
  const rel = chapterFileRel(card)
  const abs = resolveBookPath(dir, rel)
  assertRealInside(dir, abs)
  const wasFile = String(card.file || '')
  const prevIsOwn = Boolean(wasFile) && wasFile !== rel && isOwnChapterFile(wasFile, card, rel)
  ensureDir(path.dirname(abs))
  if (prevIsOwn) {
    // 老路径可能是坏的（被手改成目录外）。这种情况不改名、也不拦着写新文件：
    // 写这一步的目标是让这一章有内容，不是去追查老路径怎么了。
    try {
      const oldAbs = resolveBookPath(dir, wasFile)
      if (fs.existsSync(oldAbs) && !fs.existsSync(abs)) fs.renameSync(oldAbs, abs)
    } catch {
      /* 改名失败就留着旧文件，下面照样写新文件 */
    }
  }
  ensureDir(path.dirname(abs))
  writeFileAtomic(abs, `${body}\n`)
  // 写成功 = 这一章已经回到正确路径上，之前那条越界告警该消失了。
  clearPathWarning(dir, rel)
  if (wasFile && (prevIsOwn || wasFile === rel)) clearPathWarning(dir, wasFile)
  if (wasFile && wasFile !== rel && !prevIsOwn) {
    // card.file 指到一份**不是这一章**的稿子上（典型的：写第 3 章，卡上却说
    // chapters/002-二.md 是它的正文）。这里只写本章的约定路径，那个文件一个字节都不动，
    // 并且把这件事记进告警——不然下一次打开还是同一句"第 3 章怎么读到第 2 章的内容"。
    //
    // 为什么告警记在 `rel` 这个键上、而且放在最后：上面 clearPathWarning(dir, rel) 刚清过，
    // 现在记才留得住；而下一次这一章正常写入时（card.file 已经被改成 rel），
    // 同一句 clear 会把它清掉——告警的生命周期正好等于"这个不一致存在的时间"。
    notePathWarning(
      dir,
      rel,
      `卡片上记的正文是 ${wasFile}，它不是本章约定文件 ${path.basename(rel)}` +
        '——看起来是别的章的稿子，为了不搬走它，这次没有动那个文件。' +
        `本章写到 ${rel}，卡上的 file 已经改成它。`,
    )
  }
  card.file = rel
  card.words = countWords(body)
  card.updatedAt = nowIso()
  return { rel, abs, words: card.words, chars: body.length }
}

export function nextId(list, prefix) {
  let max = 0
  for (const item of list) {
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(item.id || ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}${max + 1}`
}

/** 待写章：优先"有计划但没正文"的章，其次"有草稿待修"的章。 */
export function pendingChapter(project) {
  const cards = project.chapters.filter((c) => c.status !== 'cut')
  const planned = cards.find((c) => c.status === 'planned' && !c.words)
  if (planned) return planned
  const stub = cards.find((c) => c.status === 'planned')
  if (stub) return stub
  const draft = cards.find((c) => c.status === 'draft' || c.status === 'revised')
  if (draft) return draft
  return null
}

export function nextChapterNo(project) {
  const pending = pendingChapter(project)
  if (pending) return pending.no
  const max = project.chapters.reduce((m, c) => Math.max(m, c.no), 0)
  return max + 1
}

/**
 * 取第 `no` 章的卡，没有就新建一张。
 *
 * 章号必须是正整数，否则**抛一句人话**。
 *
 * 为什么不能睁一只眼闭一只眼：下面这行以前直接
 * `normalizeProject({ chapters: [{ no }] }).chapters[0]`——章号是 0 或 NaN 时，
 * 新卡在 normalize 里就被判定"章号不是正整数"丢掉，`chapters[0]` 是 `undefined`，
 * 于是 `card.id = …` 崩在 TypeError 上（"Cannot set properties of undefined"）。
 * 而这条路是可达的：editor.js 的 `/^(\d+)/` 认 `## 0 序章`，errors 为空，
 * index.js 的 applyOutline 就拿着 0 进来了（JSON 通道有守卫，markdown 没有）。
 * 一句"章号要写正整数"比一屏 stack 有用得多，也顺手把"第 0 章"这种没有文件路径
 *（chapters/000-….md）的东西挡在门外。
 */
export function ensureCard(project, no) {
  if (!project || !Array.isArray(project.chapters)) {
    throw new Error('ensureCard 需要一本书的 project（带 chapters 数组），收到的是空值——先读一遍这本书再建卡')
  }
  // 先按原值精确找（老行为），再按数字等价找：`ensureCard(p, '12')` 以前会新建一张
  // no=12 的重复卡，因为 `12 === '12'` 为 false。多这一步只是少建一张重复卡。
  const n = Number(no)
  const hit =
    project.chapters.find((c) => c.no === no) ||
    (Number.isInteger(n) && n > 0 ? project.chapters.find((c) => c.no === n) : null)
  if (hit) return hit
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `ensureCard 需要一个正整数章号，收到的是 ${describeValue(no)}。` +
        '第 0 章 / 小数章号 / 非数字章号算不出正文文件路径（chapters/000-….md），' +
        '工具也没法按章号找到它。把它写成 1、2、3……再试。',
    )
  }
  const made = normalizeProject({ chapters: [{ no: n, title: `第${n}章`, status: 'planned' }] }).chapters[0]
  if (!made) {
    // 理论上到不了（上面的章号已经验过）。真到了也不许 undefined 往下传：
    // 调用方拿到 undefined 之后崩的地方离这里很远，读 stack 也看不出根因。
    throw new Error(`建不出第 ${n} 章的新卡（normalizeProject 没有返回章卡）——这多半是这本书的 chapters 里已经有坏数据，先调一次 novel_status 看看`)
  }
  made.id = `c${pad3(n)}`
  project.chapters.push(made)
  // 新卡的 c012 可能撞上另一张卡手写的 id（"c012" 被挪到第 34 章之类）。
  // 撞了不改的话，之后按 id 选章会选到错的那张——两条路都指向同一个 id，谁先谁赢。
  dedupeChapterIds(project.chapters)
  project.chapters.sort((a, b) => a.no - b.no)
  return made
}

// ---------------------------------------------------------------------------
// 人读镜像
// ---------------------------------------------------------------------------

const STATUS_LABEL = { planned: '待写', draft: '草稿', revised: '修订', final: '定稿', cut: '废弃' }

export function statusLabel(status) {
  return STATUS_LABEL[status] || status || '待写'
}

export function syncMirrors(dir, project) {
  const lines = []
  lines.push(`# 《${project.title}》大纲`)
  lines.push('')
  const meta = [
    project.genre ? `题材：${project.genre}` : '',
    `目标：${fmtWords(project.targetWords)} · 每章约 ${project.chapterWords} 字`,
    project.style.pov ? `视角：${project.style.pov}` : '',
    project.style.tone ? `基调：${project.style.tone}` : '',
  ].filter(Boolean)
  for (const line of meta) lines.push(`- ${line}`)
  if (project.premise) {
    lines.push('')
    lines.push(`> ${project.premise.replace(/\n+/g, ' ')}`)
  }
  lines.push('')

  const byArc = new Map()
  for (const card of project.chapters) {
    const key = card.arc || ''
    if (!byArc.has(key)) byArc.set(key, [])
    byArc.get(key).push(card)
  }
  const arcOrder = [...project.arcs.map((a) => a.id), ...byArc.keys()].filter(
    (v, i, arr) => arr.indexOf(v) === i,
  )
  for (const arcId of arcOrder) {
    const cards = byArc.get(arcId) || []
    if (!cards.length) continue
    const arc = project.arcs.find((a) => a.id === arcId)
    lines.push(`## ${arc ? arc.title : arcId ? `未登记卷（${arcId}）` : '未分卷'}`)
    if (arc) {
      lines.push('')
      if (arc.goal) lines.push(`**卷目标**：${arc.goal}`)
      if (arc.beats.length) {
        lines.push('')
        lines.push('**节拍**：')
        for (const beat of arc.beats) lines.push(`- ${beat}`)
      }
      if (arc.summary) {
        lines.push('')
        lines.push(`**卷摘要**${arc.summaryFrozen ? `（已冻结 ${String(arc.summaryAt || '').slice(0, 10)}）` : '（未冻结）'}：${arc.summary}`)
      }
    }
    lines.push('')
    for (const card of cards) {
      lines.push(`### 第${card.no}章 ${card.title} · ${statusLabel(card.status)} · ${fmtWords(card.words)}`)
      const rows = [
        card.goal ? `目标：${card.goal}` : '',
        card.conflict ? `冲突：${card.conflict}` : '',
        card.turn ? `转折：${card.turn}` : '',
        card.ending ? `收尾：${card.ending}` : '',
        card.pov || card.place || card.time
          ? `场景：${[card.pov, card.place, card.time].filter(Boolean).join(' / ')}`
          : '',
        card.summary ? `摘要：${card.summary}` : '',
      ].filter(Boolean)
      for (const row of rows) lines.push(`- ${row}`)
      lines.push('')
    }
  }
  writeFileAtomic(path.join(dir, 'outline.md'), `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`)

  const bible = []
  bible.push(`# 《${project.title}》设定集`)
  bible.push('')
  const concept = project.concept || {}
  if (concept.logline || concept.mainArc || concept.ending) {
    bible.push('## 构想')
    bible.push('')
    if (concept.logline) bible.push(`- 一句话：${concept.logline}`)
    if (concept.sellingPoints && concept.sellingPoints.length) bible.push(`- 卖点：${concept.sellingPoints.join('；')}`)
    if (concept.mainArc) bible.push(`- 主线：${concept.mainArc}`)
    if (concept.ending) bible.push(`- 结局：${concept.ending}`)
    bible.push('')
  }
  const profile = project.style.profile
  if (project.style.voice || project.style.pov || project.style.tense || project.style.taboos.length || profile) {
    bible.push('## 文风')
    bible.push('')
    if (project.style.pov) bible.push(`- 视角：${project.style.pov}`)
    if (project.style.tense) bible.push(`- 时态：${project.style.tense}`)
    if (project.style.voice) bible.push(`- 语感：${project.style.voice}`)
    if (project.style.taboos.length) bible.push(`- 禁忌：${project.style.taboos.join('、')}`)
    for (const rule of project.style.rules) bible.push(`- 规矩：${rule}`)
    if (profile) {
      bible.push('')
      bible.push(`### 文风剖面${profile.label ? `（${profile.label}）` : ''}`)
      for (const rule of styleRules(profile)) bible.push(`- ${rule}`)
      if (profile.sample) {
        bible.push('')
        bible.push(`> 语感样本（${profile.sampleFrom || '来源未记'}）：`)
        for (const line of profile.sample.split('\n')) bible.push(`> ${line}`)
      }
    }
    bible.push('')
  }
  if (project.characters.length) {
    bible.push('## 人物')
    bible.push('')
    for (const c of project.characters) {
      bible.push(`### ${c.name}${c.role ? `（${c.role}）` : ''}`)
      const rows = [
        c.age ? `年龄：${c.age}` : '',
        c.look ? `外貌：${c.look}` : '',
        c.voice ? `声音：${c.voice}` : '',
        ...speechLines(c, 0).map((line) => line.replace(/^- /, '')),
        ...stageLines(c),
        c.tic ? `习惯：${c.tic}` : '',
        c.tics && c.tics.length ? `口头禅：${c.tics.join('、')}` : '',
        c.taboo && c.taboo.length ? `绝不说：${c.taboo.join('、')}` : '',
        c.want ? `想要：${c.want}` : '',
        c.fear ? `害怕：${c.fear}` : '',
        c.arc ? `弧光：${c.arc}` : '',
        c.knows.length ? `知情：${c.knows.join('；')}` : '',
        c.note ? `备注：${c.note}` : '',
      ].filter(Boolean)
      for (const row of rows) bible.push(`- ${row}`)
      bible.push('')
    }
  }
  if (project.relations.length) {
    bible.push('## 人物关系')
    bible.push('')
    for (const r of project.relations) {
      bible.push(`- ${r.a} — ${r.b}：${r.kind}${r.note ? `（${r.note}）` : ''}`)
    }
    bible.push('')
  }
  if (project.world.length) {    bible.push('## 世界')
    bible.push('')
    const groups = new Map()
    for (const w of project.world) {
      if (!groups.has(w.category)) groups.set(w.category, [])
      groups.get(w.category).push(w)
    }
    for (const [category, list] of groups) {
      bible.push(`### ${category}`)
      for (const w of list) {
        bible.push(`- **${w.topic}**${w.revealed ? '' : '（未揭示）'}：${w.rule}`)
      }
      bible.push('')
    }
  }
  if (project.threads.length) {
    bible.push('## 伏笔 / 线索')
    bible.push('')
    for (const t of project.threads) {
      const where = t.plantedAt ? `第${t.plantedAt}章埋` : '未标注埋设章'
      const due = t.dueBy ? `，第${t.dueBy}章前收` : ''
      const status =
        t.status === 'paid'
          ? `已回收${t.payoffAt ? `（第${t.payoffAt}章）` : ''}`
          : t.status === 'dropped'
            ? '已放弃'
            : '待回收'
      bible.push(`- [${status}] ${t.title}（${where}${due}）${t.note ? ` — ${t.note}` : ''}`)
    }
    bible.push('')
  }
  if (project.facts.length || project.items.length || project.timeline.length) {
    const view = viewLedger(project, { mode: 'full' })
    const mark = (e) => (e.committed ? '' : '（未定稿）')
    bible.push('## 台账')
    bible.push('')
    bible.push(`> 只有定稿章产生的条目才算数。当前定稿到第 ${view.finalMax} 章；未定稿条目 ${view.pending.length} 条在隔离区。`)
    bible.push('')
    if (view.states.length) {
      bible.push('### 角色状态')
      for (const s of view.states) {
        bible.push(`- **${s.who}**`)
        for (const e of s.entries.slice(0, 8)) {
          bible.push(`  - 第${e.at}章｜${e.kind === 'knowledge' ? '知情' : e.kind === 'relation' ? '关系' : '状态'}：${e.text}${e.until ? `（有效至第${e.until}章）` : ''}${mark(e)}`)
        }
      }
      bible.push('')
    }
    if (view.items.length) {
      bible.push('### 道具 / 设定')
      for (const i of view.items) {
        // 持有者链不许用 `x.holder || '?'`：空串在契约里是"已丢失/已销毁"，`?` 会把它读成
        // "忘了记"——而"没说"和"明确丢了"对下游是两件事（模型会给沉海的刀补主人）。
        // 口径统一走 ledger 的 holderText，和切片 / 台账 / 前置对账同一句说法。
        bible.push(`- **${i.name}**${i.current && i.current.bounds ? `（${i.current.bounds}）` : ''}：${i.chain.map((x) => `第${x.at}章→${holderText(x, { short: true })}${mark(x)}`).join('，')}`)
      }
      bible.push('')
    }
    if (view.timeline.length) {
      bible.push('### 时间线')
      for (const t of view.timeline) {
        // order 同一句说法：`order` 解析不出来（写成"入夜前"）时以前这里什么都不印，
        // 读的人以为那条锚没有 order 字段。orderTag 会说出来。
        bible.push(`- 第${t.at}章｜${t.when}${orderTag(t)}${mark(t)}`)
      }
      bible.push('')
    }
    if (view.loose.length) {
      bible.push('### 其他既成事实')
      for (const f of view.loose.slice(-80)) bible.push(`- ${f.at ? `[第${f.at}章] ` : ''}${f.text}${mark(f)}`)
      bible.push('')
    }
  }
  writeFileAtomic(path.join(dir, 'bible.md'), `${bible.join('\n').replace(/\n{3,}/g, '\n\n')}\n`)
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

/**
 * 项目目录里不许导出覆盖的文件。
 * novel.json 是唯一真相——被导出的成品盖掉，正文文件还在，但章卡、台账、伏笔、
 * 进度全没了；另外两个 .md 是 syncMirrors 每次 saveProject 都会重写的镜像，
 * 写进去没有意义（下一次保存就盖回去），而且会让人误以为那是导出物。
 */
const UNWRITABLE_IN_PROJECT = ['novel.json', 'outline.md', 'bible.md']

/** child 在 parent 里面（或就是 parent 本身）。win32 下大小写不敏感由 path.relative 处理。 */
function isUnderOrSame(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 导出/落文件的目标检查。
 * 导到桌面（项目目录之外）放行——那是用户的自由；写进本书的 chapters/、
 * 镜像或索引，以及写进书库里另一本书的目录，都是在毁稿，一律拦下。
 *
 * 对账包（novel_reconcile）走的是同一条路：它也是"往磁盘写一个文件"，
 * 传 out:"novel.json" 就能把整本书的索引换成一份对账包——正文还在，章卡、台账、
 * 伏笔全没了。凡是用户能指定落点的写盘，都必须先过这里。
 */
export function assertExportTarget(config, dir, outAbs, opts) {
  const own = path.resolve(dir)
  const target = path.resolve(outAbs)
  // 允许写入的子目录：对账包默认就落在 reconcile/，所以它必须能写进去。
  // 除此之外 chapters/ 永远不许从这条路写。
  const allow = new Set((opts && Array.isArray(opts.allow) ? opts.allow : []).map((s) => String(s).toLowerCase()))
  const advice = '导出只能写进本书的 exports/（默认 exports/<书名>-<日期>.<格式>），或者项目目录之外。'
  if (isUnderOrSame(own, target)) {
    const rel = path.relative(own, target)
    if (!rel) throw new Error(`写入目标不能是项目目录本身：${target}。${advice}`)
    const segments = rel.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase())
    if ((segments[0] === 'chapters' || segments[0] === 'reconcile') && !allow.has(segments[0])) {
      throw new Error(`不能写进 ${segments[0]}/：那里是正文和对账包，${advice}`)
    }
    if (segments.length === 1 && UNWRITABLE_IN_PROJECT.includes(segments[0])) {
      const why =
        segments[0] === 'novel.json'
          ? 'novel.json 是这本书唯一的索引，被成品盖掉之后章卡、台账、伏笔就全没了'
          : `${segments[0]} 是每次保存都会重写的镜像，写进去既留不住也没有意义`
      throw new Error(`不能覆盖 ${segments[0]}：${why}。${advice}`)
    }
    return target
  }
  // 不在本书目录里，但可能正好落在书库里**另一本**书的目录里（out: "../别的书/novel.json"）
  const root = path.resolve(rootDir(config))
  if (isUnderOrSame(root, target)) {
    for (const entry of scanIndex(config)) {
      if (path.resolve(entry.dir) === own) continue
      if (isUnderOrSame(path.resolve(entry.dir), target)) {
        throw new Error(`不能写进另一本书的目录（${entry.dirSlug}）：${advice}`)
      }
    }
  }
  return target
}

/**
 * 挑出这本书要导出的章。
 *
 * 返回 `{ list, skipped }` 而不是裸数组：一章"还没写"和一章"文件在、读不出来"
 * 以前走同一个 `continue`，于是导出的成品稿缺了章、回执却报一切正常
 * （实测：第 1 章正文被换成同名目录，回执写「章数：1」，导出的 md 直接从第 2 章开始）。
 * 缺章是用户拿着去投稿的东西，必须在回执里点名。
 */
/**
 * 导出区间。给了值就必须解析得出章号，而且 from ≤ to。
 *
 * 以前是 `Number(opts.from) || 0`——算不出来就当 0（= 不限制）。于是两种错法都是静默的：
 *   `from: "第3章"`（最自然的写法）→ 静默导出**一整本**，用户拿着以为"只有第 3 章之后"
 *      的稿子去投；
 *   `from: 3, to: 1` → 导出 0 章，报的是「可能还没写」这种完全指错方向的诊断。
 */
function exportRange(opts) {
  const pick = (key) => {
    const value = opts ? opts[key] : null
    if (value == null || value === '') return 0
    const no = chapterNoStrict(value)
    if (!no) {
      throw new Error(
        `${key} 给的是 ${JSON.stringify(value)}，解析不出章号（这次没有导出任何东西）。` +
          '写正整数（3 / "3" / "第3章"）；不填就是不限制。',
      )
    }
    return no
  }
  const from = pick('from')
  const to = pick('to')
  if (from && to && from > to) {
    throw new Error(`from（${from}）比 to（${to}）大，这个区间里一章都不会有（这次没有导出任何东西）。`)
  }
  return { from, to }
}

function exportChapters(project, dir, opts) {
  const onlyFinal = opts.onlyFinal === true
  const { from, to } = exportRange(opts)
  const list = []
  const skipped = []
  for (const card of [...project.chapters].sort((a, b) => a.no - b.no)) {
    if (card.status === 'cut') continue
    if (onlyFinal && card.status !== 'final') continue
    if (from && card.no < from) continue
    if (to && card.no > to) continue
    let text
    try {
      text = readChapterText(dir, card, { strict: true })
    } catch (error) {
      // 卡上记着有正文（words>0）却读不出来 —— 这不是"还没写"，是丢章的前兆。
      // `kind` 一起给出去：面板要按原因分三句话说下一步该干什么，靠 why 里的字眼
      // 去猜（"不在了"/"读不出来"/"空的"）是脆的，改一次措辞就全错。
      const code = String((error && error.code) || '')
      skipped.push({
        no: card.no,
        title: card.title,
        words: Number(card.words) || 0,
        kind: code === 'ENOENT' ? 'missing' : 'unreadable',
        why: String((error && error.message) || error).split('。')[0],
      })
      continue
    }
    if (!text.trim()) {
      // 文件在、但里面是空的，而卡上说有正文 —— 这一章同样会从成品稿里消失。
      // 以前这里是一个裸 `continue`：导出的 md 少了它，回执一个字都不提，
      // 和"还没写"的章混在一起，谁也看不出区别。
      if (claimsText(card)) {
        skipped.push({
          no: card.no,
          title: card.title,
          words: Number(card.words) || 0,
          kind: 'blank',
          why: `${chapterFileRel(card)} 存在，但里面是空的`,
        })
      }
      continue
    }
    list.push({ card, text: text.trim() })
  }
  return { list, skipped }
}

export function exportBook(config, item, opts = {}) {
  const format = ['md', 'txt', 'html'].includes(opts.format) ? opts.format : 'md'
  const { project, dir } = item
  const { list: chapters, skipped } = exportChapters(project, dir, opts)
  if (!chapters.length) {
    // "一章都导不出来"有两种原因，处置方式完全不同：书还没写，还是写了但都读不出来。
    // 混成一句「可能还没写」，会让人以为稿子从来没写过。
    const tail = skipped.length
      ? `找到 ${skipped.length} 章的卡上记着正文，但一章都读不出来：`
        + skipped
          .slice(0, 6)
          .map((s) => `第${s.no}章（${s.kind === 'missing' ? '文件没了' : s.kind === 'blank' ? '文件是空的' : '读不出来'}）`)
          .join('、')
        + `${skipped.length > 6 ? ` 等 ${skipped.length} 章` : ''}。先去 chapters/ 和 .history 里看一眼。`
      : ''
    throw new Error(`没有可导出的正文（可能还没写，或 onlyFinal 过滤掉了草稿）。${tail}`)
  }
  const words = chapters.reduce((sum, c) => sum + countWords(c.text), 0)
  const stamp = new Date().toISOString().slice(0, 10)
  const base = `${safeName(project.title) || project.slug}-${stamp}`
  let outAbs
  if (opts.out) {
    outAbs = path.isAbsolute(opts.out) ? opts.out : path.join(dir, opts.out)
    if (!path.extname(outAbs)) outAbs += `.${format}`
  } else {
    outAbs = path.join(dir, 'exports', `${base}.${format}`)
  }
  // 先验目标再建目录：out:"novel.json" 这种手滑要在动磁盘之前就拦住，
  // 而不是建好目录、写进去、把索引覆盖了才想起来检查
  outAbs = assertExportTarget(config, dir, outAbs)
  ensureDir(path.dirname(outAbs))

  const arcTitle = (id) => {
    const arc = project.arcs.find((a) => a.id === id)
    return arc ? arc.title : ''
  }

  let body = ''
  if (format === 'html') {
    const parts = [
      '<!doctype html>',
      '<html lang="zh-CN"><head><meta charset="utf-8">',
      `<title>${escapeText(project.title)}</title>`,
      '<style>',
      'body{max-width:42em;margin:0 auto;padding:3em 1.2em 6em;font:16px/1.9 "Noto Serif SC","Songti SC",serif;color:#1a1a1a;background:#fbf9f4}',
      'h1{font-size:2em;text-align:center;margin:0 0 .3em}',
      '.meta{text-align:center;color:#777;margin-bottom:3em}',
      'h2{margin:3em 0 1.4em;font-size:1.3em;border-top:1px solid #ddd;padding-top:1.2em}',
      'h3{margin:2.6em 0 1em;font-size:1.15em}',
      'p{margin:0 0 .9em;text-indent:2em}',
      '</style></head><body>',
      `<h1>${escapeText(project.title)}</h1>`,
      `<div class="meta">${escapeText([project.genre, `${words.toLocaleString('zh-CN')} 字`].filter(Boolean).join(' · '))}</div>`,
    ]
    let lastArc = ''
    for (const { card, text } of chapters) {
      const arc = arcTitle(card.arc)
      if (arc && arc !== lastArc) {
        parts.push(`<h2>${escapeText(arc)}</h2>`)
        lastArc = arc
      }
      parts.push(`<h3>第${card.no}章 ${escapeText(card.title)}</h3>`)
      for (const p of text.split(/\n{2,}/)) {
        const line = p.trim()
        if (line) parts.push(`<p>${escapeText(line).replace(/\n/g, '<br>')}</p>`)
      }
    }
    parts.push('</body></html>')
    body = parts.join('\n')
  } else if (format === 'md') {
    const lines = [`# ${project.title}`, '', `> ${[project.genre, `${words.toLocaleString('zh-CN')} 字`].filter(Boolean).join(' · ')}`, '']
    let lastArc = ''
    for (const { card, text } of chapters) {
      const arc = arcTitle(card.arc)
      if (arc && arc !== lastArc) {
        lines.push(`## ${arc}`, '')
        lastArc = arc
      }
      lines.push(`### 第${card.no}章 ${card.title}`, '', text, '')
    }
    body = lines.join('\n')
  } else {
    const lines = [project.title, '='.repeat(Math.max(4, project.title.length * 2)), '']
    let lastArc = ''
    for (const { card, text } of chapters) {
      const arc = arcTitle(card.arc)
      if (arc && arc !== lastArc) {
        lines.push('', arc, '', '')
        lastArc = arc
      }
      lines.push(`第${card.no}章 ${card.title}`, '', text, '', '')
    }
    body = lines.join('\n')
  }

  fs.writeFileSync(outAbs, body, 'utf8')
  const bytes = Buffer.byteLength(body, 'utf8')
  return { path: outAbs, words, bytes, chapters: chapters.length, format, skipped }
}

function escapeText(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function revealInFileManager(target) {
  const dir = path.resolve(target)
  if (process.platform === 'win32') {
    spawn('explorer', [dir], { detached: true, stdio: 'ignore' }).unref()
  } else if (process.platform === 'darwin') {
    spawn('open', [dir], { detached: true, stdio: 'ignore' }).unref()
  } else {
    spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref()
  }
  return dir
}
