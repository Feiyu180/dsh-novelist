/**
 * 长篇小说工坊 —— host 半边。
 *
 * 装配规则（写错会静默失效，见 dsh-plugin-forge 的协议体检）：
 *   name 必须等于 cordis.patch.yml 的 id；inject 必须是数组；每个注册都要返回卸载函数。
 *
 * 这个插件只做一件事：让"一本几十万字的书"变成一个可以反复执行、可检查的项目。
 * 到百万字，靠的不再是"写得好"，而是四张台账加三层记忆。工具按写作循环排：
 *   novel_new       立项目
 *   novel_bible     设定集（人物声音/世界规则/伏笔/构想）
 *   novel_outline   卷、部与章卡
 *   novel_plan      字数规划（卷 → 章 → 每章）
 *   novel_context   开写前装配有界上下文（三层记忆 + 台账切片）
 *   novel_write     落盘 + 记摘要 + 记台账
 *   novel_ledger    四张台账：角色状态 / 道具 / 时间线 / 伏笔
 *   novel_audit     结构性体检（含台账冲突与风格漂移）
 *   novel_anchor    卷级风格锚定
 *   novel_freeze    分层摘要冻结（L1 卷 / L2 部）
 *   novel_reconcile 对账包：交给长上下文模型做全局核验
 *   novel_status    现在到哪了
 *   novel_search    回到原文找细节
 *   novel_list      多本书的索引
 *   novel_export    出成品
 *   novel_guide     方法论
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  assertExportTarget,
  backupPathFor,
  chapterByIdOrNo,
  chapterNoStrict,
  clampChapterWords,
  createProject,
  drainChapterReadWarnings,
  ensureCard,
  exportBook,
  MIN_CHAPTER_WORDS,
  nextChapterNo,
  nextId,
  pathWarnings,
  pendingChapter,
  projectSummary,
  readChapterText,
  resolveProject,
  revealInFileManager,
  rootDir,
  saveProject,
  scanProjects,
  writeChapterText,
} from './store.js'
import { buildContext } from './context.js'
import { autoWriteError, installAutoDriver, LEASE_MS } from './auto.js'
import { NATURAL_TYPES, recordDecision, renderNaturalReport, renderRewriteBrief, scanNatural } from './natural.js'
import { auditProject, renderAudit } from './audit.js'
import { renderFlaws } from './flaws.js'
import { contentGate } from './content.js'
import { guide, GUIDE_TOPICS } from './guide.js'
import { formatOutline, formatWorld, parseOutline, parseWorld } from './editor.js'
import { checkReadiness, DEFAULT_RULES, renderChecklist } from './readiness.js'
import { clauseHits, countWords, dialogueBySpeaker, fmtWords, safeName } from './text.js'
import {
  buildForwardPack,
  buildReconcilePack,
  currentChapter,
  FACT_FIELDS,
  FORWARD_CHECKS,
  isCommitted,
  ITEM_FIELDS,
  ledgerConflicts,
  ledgerStats,
  maxFinalChapter,
  normalizeFact,
  normalizeItem,
  normalizeTimeline,
  RECONCILE_CHECKS,
  renderLedger,
  TIMELINE_FIELDS,
  viewLedger,
} from './ledger.js'
import { driftReport, renderDrift } from './drift.js'
import { buildHandoff, CREW_STAGES, crewLine, STAGE_KEYS } from './handoff.js'
import { LENGTH_LEVELS, MARKS, normalizeSpeech, normalizeStages, renderVoice, resolveVoice, speechLines, voiceReport } from './speech.js'
import { normalizeProfile, readCorpusFile, renderStyleProfile, STYLE_DIMS, styleFit, styleNgrams, styleProfile } from './style.js'
import { addFiles, buildCommands, buildSkillCommands, createGroup, loadPool, markRefined, removeGroup, removeItem, SKILL_POOL_FILE, updateGroup, updateItem } from './pool.js'
import { addSkill, loadSkills, removeSkill, skillBrief, skillPath, toggleSkill, updateSkill } from './skills.js'
import { KNIFE_FIELDS, normalizeKnife } from './knife.js'
import { normalizeShuang, SHUANG_FIELDS } from './bizwar.js'
import { ALL_TYPES, DOC_FIELDS, DOC_TYPES, HOT_TYPES, detectOfficialese, findDocType, normalizeDoc, officialeseCheck, renderDocCard } from './officialese.js'
import { NEEDS_PENNAME, PENNAME_MAP, PEN_RULES, REALITY_LAYERS, WATCH_LIST, applyPennames, convertDeep, pennameIssues, scanPennames, scanUnlisted } from './penname.js'

/**
 * 覆盖写之前留一份旧正文。
 *
 * 为什么要留：`novel_write` 不给 chapter 时会接到"待写的那一章"上，而那一章可能已经
 * 有草稿；`mode` 默认又是 replace。一次调用就可能把八百字换成另外八百字，旧版没有任何痕迹。
 * 稿子不是代码，没有 git 兜底，所以这里落一份到 chapters/.history/——不进正文、不进章卡，
 * 只在真的要手工找回时有用。
 */
function keepOldChapter(dir, card, text) {
  try {
    const histDir = path.join(dir, 'chapters', '.history')
    fs.mkdirSync(histDir, { recursive: true })
    // 留到毫秒，再撞就加序号。精确到秒的话，同一秒里连着覆盖两次，
    // 后一次会把前一份旧版顶掉——而"连着重写两次"正是修章时最常见的事。
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
    const pad = String(card.no).padStart(3, '0')
    let file = path.join(histDir, `${pad}-${stamp}.md`)
    for (let i = 2; fs.existsSync(file); i += 1) file = path.join(histDir, `${pad}-${stamp}-${i}.md`)
    fs.writeFileSync(file, text, 'utf8')
    return path.relative(dir, file)
  } catch {
    return ''
  }
}

/**
 * 中文分词器：只用来回答"这个单字名算不算出场"。
 *
 * 为什么非要用它：人物出场统计原来是 `body.includes(名字)`，而且名字短于 2 字直接跳过。
 * 跳过是为了躲开「遥远」「遥控器」这种撞车，代价是单字名（《某长篇》的女主「苓」）
 * 永远记不上出场——体检判她「从没出场」，实际 39/40 章都有她。
 * 中文没有空格，光看"两边是不是标点"分不开「苓说」和「遥远」：两种都是"汉字+汉字"，
 * 这活只能交给词典。Intl.Segmenter 自带 ICU 的中文分词，零依赖，实测：
 *   遥远 →「遥远」、遥控器 →「遥控」、苓看着他 →「苓」、他看着苓，→「苓」。
 * 裁剪过的运行时可能没有分词器，那就退回 clauseHits（子句起点匹配，和 taboo 同一个口径）：
 * 宁可漏记一次出场，也不要把"遥远"算成她出场。
 */
const WORD_SEGMENTER = (() => {
  try {
    return typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      : null
  } catch {
    return null
  }
})()

/** 数字字面：单字数词被分词切开时（「一点八七九」里的七），靠左右邻字认出来。 */
const NUMBER_CHAR = /[0-9０-９零〇一二三四五六七八九十百千万亿两兆.．]/

/**
 * 一篇正文里"独立成词的单字"。
 * 左右紧贴数字的不收：名字叫「七」的人，和「二十七岁」「一点八七九」里的七是两回事——
 * 实测《某长篇》里正是这一处会把人名数进来。
 * 没有分词器时返回 null，让 characterSeen 退回子句起点匹配（返回空 Set 会变成"永不出场"）。
 */
function soloTokensOf(body) {
  if (!WORD_SEGMENTER) return null
  const out = new Set()
  for (const seg of WORD_SEGMENTER.segment(body)) {
    const word = seg.segment
    if (word.length !== 1 || out.has(word)) continue
    const prev = body[seg.index - 1] || ''
    const next = body[seg.index + 1] || ''
    if (NUMBER_CHAR.test(prev) || NUMBER_CHAR.test(next)) continue
    out.add(word)
  }
  return out
}

/**
 * 正文里这个人算不算出场。
 * @param body 这一章正文
 * @param name 人物名
 * @param soloTokens 正文分好的词集合；只有这本书里真有单字名时才需要（分一次词，多个单字名共用）
 */
function characterSeen(body, name, soloTokens) {
  const n = String(name || '').trim()
  if (!n || !body) return false
  // 两字以上照旧按整串找：「张三」这种组合撞不出别的词
  if ([...n].length >= 2) return body.includes(n)
  if (soloTokens) return soloTokens.has(n)
  return clauseHits(body, n) > 0
}

/**
 * 台词长度档的中文别名。
 *
 * 文档上写的是「短|中|长|交替」，而 lib/speech.js 的 LENGTH_LEVELS 只认
 * short/medium/long/varies——照文档写就落成空串：人设卡上「台词长度：短」存了个寂寞，
 * novel_voice 比对那一栏永远是「—」。两边不能各写一套取值，所以映射只放在写入这一层，
 * 落盘的永远是 LENGTH_LEVELS 的键（speech.js 那边继续只认四个英文键，不加中文）。
 */
const LENGTH_ALIAS = { 短: 'short', 中: 'medium', 长: 'long', 交替: 'varies', 长短交替: 'varies', 长短: 'varies' }

function lengthKey(value) {
  const raw = String(value == null ? '' : value).trim()
  if (!raw) return ''
  const lower = raw.toLowerCase()
  // 认不认某个键，问 LENGTH_LEVELS 本身，不在这里再抄一份档位表。
  // 用 hasOwn：`length:'constructor'` 会走原型链拿到一个真值，那就把函数名当成档位存进去了。
  if (Object.hasOwn(LENGTH_LEVELS, lower)) return lower
  const alias = raw.replace(/\s/g, '')
  return Object.hasOwn(LENGTH_ALIAS, alias) ? LENGTH_ALIAS[alias] : ''
}

/**
 * speech 补丁里的 length 换成 LENGTH_LEVELS 认的键。
 * 认不出的档位整条摘掉：lib/speech.js 的归一本来就对认不出的值取空串，摘掉之后
 * 保留的是这个人原来写着的那一档——一个写错的档位不该把已经对准的东西清掉。
 */
function withLengthAlias(speechPatch) {
  if (!speechPatch || typeof speechPatch !== 'object' || speechPatch.length == null) return speechPatch
  const key = lengthKey(speechPatch.length)
  if (key) return { ...speechPatch, length: key }
  const rest = { ...speechPatch }
  delete rest.length
  return rest
}

/** 把转化记录压成一行。 */
function summarizeChanges(changes) {
  const m = new Map()
  for (const c of changes) m.set(`${c.real}→${c.fake}`, (m.get(`${c.real}→${c.fake}`) || 0) + 1)
  return [...m.entries()].slice(0, 6).map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join('、')
}
import { applyStyle, GENRE_KEYS, genreHint, listStyles, loadStyle, normalizeGenre, pickStyle, removeStyle, renderLibrary, saveStyle, styleLine } from './stylelib.js'
import { ALWAYS_ON, createSurface } from './surface.js'

export const name = 'novelist'
export const inject = ['tools', 'webServer']

const ROUTE_SEGMENT = '/dsh-novelist'

const textOut = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

function fail(error) {
  // 回执里只该有 error.message（调用栈对模型没意义），代价是排查时"哪个文件哪一行"没了。
  // 调工具内异常时用 `NVL_STACK=1 node tools/smoke.mjs` 跑一次，栈会打到 stderr——
  // 1.12.1 那条"JSDoc 里的 `星号星号斜杠` 提前闭合注释"就是靠它一分钟定位的。
  if (process.env.NVL_STACK) console.error('[novelist]', error && error.stack)
  const msg = error && error.message ? error.message : String(error)
  return ['## 没做成', '', '```', msg.split(/\r?\n/).slice(0, 12).join('\n'), '```'].join('\n')
}

/**
 * 工具参数里能写哪些键。
 *
 * 为什么需要运行时检查：这几个 schema 原来靠「每个字段一个 {type,description} 壳」让模型
 * 看见合法键，24 个工具加起来 3.3 万字符（约 2.2 万 token），每一轮对话都背着，跟写不写
 * 小说无关。折叠成一张字段表之后省掉三成，代价是 schema 不再替我们拦错键名——
 * 于是改成运行时检查：写错就报错并列出合法键，比让模型猜一个静默吞掉的字段好。
 *
 * 顶层管住了，**嵌一层却一直没人管**：characters[0].speach 少一个 h，回执照样说
 * 「设定集已更新」，speech 一个字没写进去；chapters[0].titel 被吞，章名悄悄退回
 * 「第N章」。所以下面这组表既是 schema 的来源，也是嵌套校验的来源——
 * 一份表同时生成 properties、description 里那句「字段：…」和校验名单，
 * 才不会有"改了 schema 忘了校验"的第二种可能。
 *
 * alias=true 的项：写入路径真的会认它们（人物对象上直写 marks 等于 speech.marks；
 * items 里的 who 就是 holder；timeline 里的 time 就是 when——都发生在 lib/ledger.js 与
 * lib/speech.js 的归一里），以及工具自己维护、允许被原样贴回来的系统字段（id、
 * firstChapter/lastChapter）。它们照收，但不进 description——那不是要教给模型的写法，
 * 写进去只会让字段表更长。
 */
const NESTED_FIELDS = {
  characters: [
    { key: 'name', required: true, hint: '（唯一键）' },
    { key: 'role', hint: '定位（主角/对手/配角/工具人）' },
    { key: 'age' },
    { key: 'look', hint: '外貌' },
    { key: 'voice', hint: '自由文本的说话样子' },
    {
      key: 'speech',
      hint:
        '说话方式（结构化才可核对：length short|medium|long|varies（也认 短/中/长/交替，落盘一律存英文档位）、marks 签名标记 1–3 个：'
        + '省略/没说完/反问/感叹/语气词/敬语/夹西文/数字/文言/叠词、address [{to,as}] 称呼表、evade 不想答时、'
        + 'pressed 被逼到墙角时、tell 说谎的破绽、register 用词层次）',
    },
    { key: 'voiceStages', hint: '[{from*, note, speech}] 声音阶段（剧情推进到第 from 章换掉哪几项，只写变了的）' },
    { key: 'tic', hint: '习惯动作' },
    { key: 'tics', hint: '口头禅（≤12 字，1–3 条，有台词却一次不用会被报）' },
    { key: 'taboo', hint: '绝不会说的词' },
    { key: 'want', hint: '想要什么' },
    { key: 'fear', hint: '怕什么' },
    { key: 'arc', hint: '弧光' },
    { key: 'knows', hint: '他知道的秘密' },
    { key: 'note' },
    { key: 'important', hint: '默认 true' },
    { key: 'hidden', hint: '还没揭面（正文出现名字会被内容门禁拦，与世界规则的 revealed 不是一回事）' },
    // 说话方式的直写入口（等价于 speech.*），以及系统维护的出场章
    { key: 'length', alias: true },
    { key: 'marks', alias: true },
    { key: 'address', alias: true },
    { key: 'evade', alias: true },
    { key: 'pressed', alias: true },
    { key: 'tell', alias: true },
    { key: 'register', alias: true },
    { key: 'firstChapter', alias: true },
    { key: 'lastChapter', alias: true },
    { key: 'id', alias: true },
  ],
  threads: [
    { key: 'id', hint: '（如 t3，新建可省）' },
    { key: 'title', required: true, hint: '（一句话说清欠读者什么）' },
    { key: 'kind', hint: '伏笔|悬念|承诺|道具' },
    { key: 'plantedAt', hint: '第几章埋' },
    { key: 'dueBy', hint: '计划第几章前收' },
    { key: 'status', hint: 'open 未收|paid 已收|dropped 放弃' },
    { key: 'payoff', hint: '回收方式' },
    { key: 'payoffAt', hint: '第几章收的' },
    { key: 'note' },
    { key: 'lastTouched', alias: true },
  ],
  world: [
    { key: 'topic', required: true, hint: '（规则名，如 灵气分级/门规/货币）' },
    { key: 'rule', hint: '规则内容（写可判定的那种）' },
    { key: 'category', hint: '体系|地理|势力|历史|规矩|物产' },
    { key: 'revealed', hint: '读者是否已知（默认 true；false = 设定里有但正文还没揭，写作时只能暗示）' },
    { key: 'id', alias: true },
  ],
  // 台账三块的字段表和各自的 normalize* 一起住在 lib/ledger.js：那张表既是这里的
  // schema properties，也是写入前的键名闸，一处定义两处用。别在这里再抄一份。
  facts: FACT_FIELDS,
  items: ITEM_FIELDS,
  timeline: TIMELINE_FIELDS,
  relations: [
    { key: 'a', required: true, hint: '这一头' },
    { key: 'b', required: true, hint: '那一头' },
    { key: 'kind', hint: '关系名（师徒/债主与欠债人/互相利用）' },
    { key: 'note', hint: '这条关系里的张力或秘密' },
    { key: 'id', alias: true },
  ],
  chapters: [
    { key: 'no', required: true, hint: '（唯一键）' },
    { key: 'title', hint: '章名' },
    { key: 'arc', hint: '所属卷 id' },
    { key: 'goal', hint: '本章目标（谁想要什么）' },
    { key: 'conflict', hint: '阻碍' },
    { key: 'turn', hint: '转折（计划怎么失效）' },
    { key: 'ending', hint: '章末钩子' },
    { key: 'summary', hint: '120–200 字摘要（写完后补，是后文记忆锚点）' },
    { key: 'pov', hint: '视角' },
    { key: 'place' },
    { key: 'time' },
    { key: 'characters', hint: '在场人物' },
    { key: 'threads', hint: '本章要碰/回收的伏笔 id' },
    { key: 'scenes', hint: '必写场景（每场约 300 字，用「、；→」分隔多一拍多 160 字——用来估撑不撑得到 2000 字下限）' },
    { key: 'banned', hint: '本章禁项' },
    { key: 'targetWords' },
    { key: 'status', hint: 'planned|draft|revised|final' },
    { key: 'knife', hint: '发刀' },
    { key: 'doc', hint: '公文' },
    { key: 'shuang', hint: '爽点' },
    // 卷名当 arc 写是极常见的手写习惯（arcTitle 也收）。
    { key: 'arcTitle', alias: true },
    { key: 'id', alias: true },
    // words / file / updatedAt 是**落盘时插件自己写上去的**。它们不该出现在文档里
    // （用户不用填），但必须收：把 novel_outline 的整表读出来再贴回去，是最自然的
    // 修数据方式；不收的话 6 本真书的章卡回灌会全部被自家闸拦下（实测 6/6 本）。
    { key: 'words', alias: true },
    { key: 'file', alias: true },
    { key: 'updatedAt', alias: true },
  ],
}

/**
 * 卷这一层能写哪些键 —— 卷没有独立的 normalize 函数，写入就是 novel_outline 里那段
 * `target.title = …`，所以表放在这里，**同一张表既生成 schema 的 properties、也当键名闸**。
 *
 * 只列写入路径真的读的键：多列一个（比如 wordsPerChapter）等于给它发一张"写了也没用"的
 * 通行证；少列一个（比如 styleAnchor）就等于把一条现在能用的写法判成非法。
 */
const ARC_FIELDS = [
  { key: 'id', hint: '（如 a1，新建可省）' },
  { key: 'title', required: true, hint: '（如 卷一 山门血夜）' },
  { key: 'goal', hint: '（这一卷主角要什么、被什么挡住）' },
  { key: 'beats', hint: '卷内节拍 3–6 条' },
  { key: 'summary', hint: '卷摘要 300–500 字（写完用 novel_freeze 冻结）' },
  { key: 'expectedChapters', hint: '计划章数' },
  { key: 'targetWords', hint: '计划字数（不填按 章数×每章字数 估）' },
  { key: 'status', hint: 'planned|active|done' },
  { key: 'styleAnchor', hint: '拿第几章当这一卷的语言基准' },
  // summaryFrozen / summaryAt 由 novel_freeze 写上去，同 chapters.words 的道理：
  // 读出来再贴回去不该被拦（实测 5/6 本真书会中）。
  { key: 'summaryFrozen', alias: true },
  { key: 'summaryAt', alias: true },
]

/** 部（L2 层）：title / arcs / summary 三个键，同上。 */
const PART_FIELDS = [
  { key: 'title', required: true, hint: '（如 第一部 · 锈带）' },
  { key: 'arcs', hint: '包含哪些卷（id 或标题）' },
  { key: 'summary', hint: '部摘要（写完用 novel_freeze 冻结）' },
  // id / summaryFrozen / summaryAt 同 arcs：插件自己写的，回灌必须放行（实测 2/2 本会中）
  { key: 'id', alias: true },
  { key: 'summaryFrozen', alias: true },
  { key: 'summaryAt', alias: true },
]

/**
 * 文风与构想：两个对象 section。它们的键直接从这两张表生成 schema.properties，
 * 键名闸再从这个 schema 读回来 —— 一份数据，不存在"文档认、闸不认"。
 *
 * 这里显式写 type：这两栏的值不做归一（taboos 收数组，字符串由 store 的 splitList 兜底），
 * 写错类型也能落盘，所以让 schema 把类型说出来。
 */
const STYLE_FIELDS = [
  { key: 'tone', type: 'string', hint: '基调' },
  { key: 'voice', type: 'string', hint: '语感' },
  { key: 'pov', type: 'string', hint: '视角' },
  { key: 'tense', type: 'string', hint: '时态' },
  { key: 'sample', type: 'string', hint: '文风样本（一段原文，比十条形容词管用）' },
  { key: 'taboos', type: 'array', hint: '内容红线' },
  { key: 'rules', type: 'array', hint: '写法规矩' },
  { key: 'whitelist', type: 'array', hint: '文风白名单（登记「这是我，别拦」的写法——所有 AI 味扫描计数前会把它等长掩掉，字数与行号不变）' },
  // profile 是 novel_style 绑标尺时写上去的（store.js 的 normalizeProject 也让它天生存在），
  // 不是用户填的字段。aliasing 它不是为了"允许乱写"，是因为 novel_bible 的读模式会把整份
  // 设定集打出来，贴回去是最自然的修数据方式——不收就自相矛盾（实测 5/7 本会中）。
  { key: 'profile', alias: true },
]

const CONCEPT_FIELDS = [
  { key: 'logline', type: 'string', hint: '一句话（谁+处境+要做什么+最大的阻碍）' },
  { key: 'sellingPoints', type: 'array', hint: '卖点 3–5 条' },
  { key: 'mainArc', type: 'string', hint: '主线走向（从哪开始、经过什么、到哪结束）' },
  { key: 'ending', type: 'string', hint: '结局方向' },
]

/** 一张字段表 → schema 的 properties。 */
function fieldProps(fields) {
  const out = {}
  // 默认只圈键名，不写 type：这些值在写入路径上本来就会归一（marks 既收 ['省略'] 也收
  // "省略、反问"）。在 schema 这一层写死 type，会把合法的简写挡在模型看得见的地方。
  // 少数几栏（style/concept）在字段表里显式给了 type，那就照写——它们的值不做归一。
  //
  // `alias: true` 是给折叠器看的标记（见 wireSchema）：别名是**收但不宣传**的键
  // （fieldDoc 里被 filter 掉了），折 schema 时不能因为"模型看不见它"就当成丢了信息
  // 再把一串 holder/owner/capability 补进描述里——那会把一个 5 键的 section 说成 19 键。
  for (const f of fields) {
    const prop = f.type ? { type: f.type } : {}
    if (f.alias) prop.alias = true
    out[f.key] = prop
  }
  return out
}

/** 一张字段表 → description 里那句「字段：…」（别名不进文档）。 */
function fieldDoc(fields) {
  return fields
    .filter((f) => !f.alias)
    // 必填项写成 name*（唯一键）：星号后面不再空一格，读起来和原来的字段表一样
    .map((f) => `${f.key}${f.required ? '*' : ''}${f.hint ? (f.hint.startsWith('（') ? f.hint : ` ${f.hint}`) : ''}`)
    .join('、')
}

/**
 * 工具**注册到线上**的那份 parameters：把两层的结构壳折成一句尾注。
 *
 * 1.9.0 时没敢做这一步，理由是"再往下压要用 additionalProperties 配运行时校验，
 * 那是另一件事，得先有回归基线"。现在两件事都有了，所以可以折：
 *
 *   1. **宿主根本不看结构。** 2026-12-01 拿真宿主实测：`novel_list` 带一个
 *      `bogusKey` 照跑，`limit:'abc'` 也照跑——`additionalProperties:false` 和
 *      `type` 对宿主是零作用，schema 唯一的作用是给模型看的文档。
 *   2. **"能写哪几个键"另有一道闸。** strayNestedKeys / strayObjectSections /
 *      strayCardDeclarations 逐个 section 报「X[0] 里有不认识的字段：wh。这一层能写的键：
 *      who、text、…」，白名单用 nestedKeys() 从**没折过的** schema 读。
 *
 * 所以折掉的是壳，不是话：每个 section 的字段表原样留在 description 里，
 * 只把 `items.properties` 那串 `"name":{}, "role":{}, …` 换成尾注
 * 「必填键：name。speech 是对象」——这两条原来是靠结构表达的，它们有信息量，得留下。
 *
 * 顶层的 properties **不折**：那是模型认参数名的唯一依据，折了工具就叫不动了。
 * 折的起点因此是深度 2（patch.characters 这一层）。
 */
/** 尾注：这一段结构里"必须写哪个键""哪个键是对象不是字符串"。 */
function wireTail(holder, ownDesc) {
  const tail = []
  const req = Array.isArray(holder.required) ? holder.required : []
  if (req.length) tail.push(`必填键：${req.join(' / ')}`)
  const notes = []
  for (const [k, v] of Object.entries(holder.properties)) {
    if (!v || typeof v !== 'object') continue
    if (v.description) {
      // 子键自带一句话（例如 patch.remove 的四个数组）：它原本靠 properties 传达，
      // 折掉就没了，所以整句搬进尾注——除非父级表里已经说过同一句话。
      // 只取第一句（分号/句号为止），不截断词：截到一半的句子比没有更糟。
      const first = String(v.description).split(/[。；]/)[0]
      if (first && !(ownDesc || '').includes(first)) notes.push(`${k}：${first}`)
    } else if (v.type === 'object' || v.type === 'array') {
      notes.push(`${k} 是${v.type === 'object' ? '对象' : '数组'}`)
    }
  }
  if (notes.length) tail.push(notes.join('；'))
  return tail
}

/** 折掉这一层时被替换掉的键名（只到这一层的直接子键；再往下的由它们自己那一层负责）。
 *  别名字段（fieldProps 打的 alias 标记）不算：它们本来就是"收但不宣传"的键，
 *  在 fieldDoc 那张表里也没有，补进来等于把 5 键的 section 说成 19 键。 */
function wireKeyNames(node) {
  const out = new Set()
  const holder = node && node.properties ? node : node && node.items && node.items.properties ? node.items : null
  if (!holder) return out
  for (const [k, v] of Object.entries(holder.properties)) {
    if (v && v.alias === true) continue
    out.add(k)
  }
  return out
}

/** 递归折一层；depth 从工具的 parameters.properties 算起（那一层是 1）。 */
function wireShape(node, depth, ctx = '') {
  if (!node || typeof node !== 'object') return node
  const holder =
    node.type === 'object' && node.properties
      ? node
      : node.type === 'array' && node.items && node.items.properties
        ? node.items
        : null
  if (!holder) return node
  // 祖辈说过的字段表算数：novel_ledger 那三节的字段表写在 patch 的描述里（不在本节），
  // 只看本节就会把 who/kind/at 这些名字重复抄一遍。
  const own = ctx + (node.description || '')
  for (const k of Object.keys(holder.properties)) {
    holder.properties[k] = wireShape(holder.properties[k], depth + 1, own)
  }
  if (depth < 2) return node
  const tail = wireTail(holder, own)
  const desc = [node.description, tail.length ? `（${tail.join('。')}）` : ''].filter(Boolean).join('')
  // 折掉的那一层（以及再往下）里每一个键名都必须还在**上下文可见的文字**里。少了就补名字——
  // 实证过这条是必要的：novel_bible.patch.crew 的子键是 {type:'string'} 且没有描述，
  // 光靠 fieldDoc 那张表说不出 skeleton/cards/bio 这些英文键名，折完模型就再也
  // 写不出 crew 了（"字段名从模型眼前消失"是最难查的一类退化：工具还能调）。
  const lost = [...wireKeyNames(holder)].filter((k) => !(own + desc).includes(k))
  const full = lost.length ? `${desc}${desc ? '。' : ''}键：${lost.join(' / ')}` : desc
  const out = { type: node.type }
  if (full) out.description = full
  // 只在**折了更短**的时候折。折完更长说明这一节的结构本来就没几个字节，
  // 那堆空壳（"name":{} 之类）比一句尾注还便宜，留着更好读。
  if (JSON.stringify(out).length >= JSON.stringify(node).length) return node
  return out
}

/** fieldProps 打的 alias 标记只给折叠器看：注册前从**线上**那份 parameters 里抹掉。
 *  在注册这一处统一抹，是因为 fieldProps 还用在没走 wireSchema 的 schema 上
 *  （arcs / parts 的 items 就是），漏一处 `"alias":true` 就变成模型眼里的噪音。 */
function stripAliasMarkers(node) {
  const copy = JSON.parse(JSON.stringify(node || {}))
  ;(function walk(v) {
    if (!v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach(walk)
    delete v.alias
    for (const x of Object.values(v)) walk(x)
  })(copy)
  return copy
}

/**
 * 线上那份 schema（深拷贝后再折，原对象留给键名闸用）。
 *
 * `childDepth` 是这个 schema 的 properties 在工具参数里的深度：
 * 传它自己的 schema（patch / chapters）就是 1；传一个"从别的 schema 借来的
 * properties"（novel_write.ledger 借 LEDGER_SECTION_SCHEMA）就是 2。
 */
function wireSchema(schema, childDepth = 1) {
  const copy = JSON.parse(JSON.stringify(schema))
  if (copy.properties) {
    for (const k of Object.keys(copy.properties)) copy.properties[k] = wireShape(copy.properties[k], childDepth)
  }
  return copy
}

/**
 * 一层里最多点几条坏行。
 *
 * 上限不是为了好看，是因为**同类错误天然成片出现**：把 380 张章卡整批贴进来、
 * 其中 `title` 全部拼成 `titel`，逐行报一遍就是 380 段话、72,495 个字符——
 * 这条报错会变成整个工具返回里最长的一段，把后面的正文和提示全挤掉，
 * 而读的人从第 4 条起就已经看不出还有信息了。
 * 三条足够看出规律，足够定位，也足够照着改。
 */
const STRAY_ROW_LIMIT = 3

/**
 * 一批条目里不认识的键，按「chapters[0] 里有不认识的字段：titel」一条一行列出来。
 *
 * 白名单只在**最后说一次**，不跟着每一条走：一层合法的键二三十个，逐行重复一遍，
 * 光是那些重复的部分就上万字——而它其实是个"这一层能写什么"的常量，
 * 说一遍和说 380 遍是同一句话。
 *
 * 字符串行分两种：`characters: ['张三']` / `threads: ['左腕的旧伤']` 是合法快写形态
 * （在 withFastRows 里归一成对象，这里没有键可查，直接跳过）；其余 section 里的
 * 字符串是错的，但那个由 strayStringRows 负责报，不在这里重复。
 */
function strayRowKeys(rows, allowed, label) {
  const out = []
  const list = Array.isArray(rows) ? rows : []
  let bad = 0
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i]
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const keys = unknownKeys(row, allowed)
    if (!keys.length) continue
    bad += 1
    if (bad > STRAY_ROW_LIMIT) continue
    out.push(`${label}[${i}] 里有不认识的字段：${keys.join('、')}`)
  }
  if (!bad) return out
  if (bad > STRAY_ROW_LIMIT) {
    // 说清"还有多少条没列"，否则读的人会以为只有这三行错了，改完再报一次。
    out.push(`（${label} 里还有 ${bad - STRAY_ROW_LIMIT} 条同样的错没列出来……先改这三条，剩下的照同一个规律改）`)
  }
  out.push(`${label}[] 这一层能写的键：${allowed.join('、')}`)
  return out
}

/**
 * 一层里的键名报错口径。label 是这个对象在报错里的叫法（states[0] / patch.style）。
 *
 * 用词和 strayRowKeys 统一（都是「这一层能写的键：」）：同一个概念（"这个位置允许哪些键"）
 * 在报错里出现两种说法，读的人会以为它们是两件不同的事——而这正是这一整类闸门
 * 想避免的困惑。**顶层 patch** 的报错另算，它说的是"整个 patch 能写哪几栏"，用「能写的是：」。
 */
function strayKeysMessage(obj, allowed, label) {
  const bad = unknownKeys(obj, allowed)
  if (!bad.length) return ''
  return `${label} 里有不认识的字段：${bad.join('、')}。这一层能写的键：${allowed.join('、')}`
}

/**
 * 一个 section 现在能收哪些键——**从 schema 读**，不另抄一份。
 * 两种形状都认：数组 section 的字段在 items.properties，对象 section（style/concept/crew）
 * 的字段就在 properties。白名单和模型看到的 schema 因此永远是同一份数据。
 */
function nestedKeys(schema, section) {
  const node = schema && schema.properties ? schema.properties[section] : null
  if (!node) return []
  const props = node.items ? node.items.properties : node.properties
  return props ? Object.keys(props) : []
}

/** 按 section 批量查：每一节都可能有一批条目。prefix 用来点明是在哪个对象底下（ledger.states[0]）。 */
function strayNestedKeys(schema, patch, sections, prefix = '') {
  const out = []
  for (const section of sections) {
    const allowed = nestedKeys(schema, section)
    if (!allowed.length) continue
    out.push(...strayRowKeys(patch && patch[section], allowed, prefix ? `${prefix}.${section}` : section))
  }
  return out
}

/**
 * 对象型 section（style / concept / crew）：键写在对象本身上，没有条目数组。
 * 写成数组时不是"没键可查"，而是这个 section 根本没生效——以前会被静默吞掉，
 * 回执照样说「设定集已更新」。所以这里显式点出来。
 */
function strayObjectSections(schema, patch, sections) {
  const out = []
  for (const section of sections) {
    const allowed = nestedKeys(schema, section)
    if (!allowed.length) continue
    const value = patch && patch[section]
    if (value == null) continue
    if (Array.isArray(value)) {
      out.push(`${section} 要写成对象（{ … }），现在拿到的是数组`)
      continue
    }
    if (typeof value !== 'object') {
      out.push(`${section} 要写成对象（{ … }），现在拿到的是${typeof value}`)
      continue
    }
    if (!Object.keys(value).length) {
      out.push(`${section} 是空对象（{}）——这一栏给空等于没写`)
      continue
    }
    const msg = strayKeysMessage(value, allowed, section)
    if (msg) out.push(msg)
  }
  return out
}

/** 报错里怎么称呼这个值的形状。中文，因为读的人是要去改 JSON 的。 */
function valueKind(value) {
  if (Array.isArray(value)) return '数组'
  if (value === null) return 'null'
  return (
    { object: '对象', string: '字符串', number: '数字', boolean: '布尔值', undefined: '空值' }[
      typeof value
    ] || typeof value
  )
}

/**
 * 本该是数组的 section，给成了对象（或别的什么）。
 *
 * 比键名错更难发现：`characters: { name: '张三' }`（忘了方括号）**顶层键是对的**，
 * 键名闸一个字都不会说；而下面的写盘循环写成 `Array.isArray(x) ? x : []`，
 * 于是整个循环一次都不进——回执照样说「设定集已更新」，一个人物都没落地。
 *
 * 和 `remove: ['张三']`（忘了外层要写 `characters`）是同一类：**形状错 = 静默不生效**。
 * 这一类最该在入口挡住，因为用户改完之后看到的回执和成功时完全一样。
 */
function strayNotArrays(sections, patch) {
  const out = []
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out
  for (const key of sections) {
    const value = patch[key]
    if (value == null || Array.isArray(value)) continue
    const kind = valueKind(value)
    out.push(`${key} 要写成数组（[ ... ]），现在拿到的是${kind}——写成${kind}的话这个 section 会被整个跳过，一条都进不去`)
  }
  return out
}

/**
 * 字符串行只在这两个 section 里成立：
 *   characters: ['张三']        → 只登记这个人（其余字段留空，之后再用对象补）
 *   threads:    ['左腕的旧伤']  → 只登记这条线（title 是它唯一的必填项）
 * facts 的字符串本来就是设计（一句一条事实，由 normalizeFact 接管），不在这里管。
 *
 * 其余几个 section 的条目**至少两个必填字段**（world 要 topic、relations 要 a+b、
 * items 要 name、timeline 要 when + order），一个字符串压根表达不了。以前它们会被
 * `raw.topic` 取成 undefined 然后 `continue`——回执照样说成功，一条都没写。
 * 所以这里显式报错，并给一条能直接抄的例子。
 */
const STRING_ROW_EXAMPLE = {
  states: "{ who: '张三', text: '左腕的旧伤在雨天会疼' }",
  world: "{ topic: '灵气分级', rule: '一到九品，每品三层' }",
  relations: "{ a: '张三', b: '李四', kind: '互相利用' }",
  items: "{ name: '断刀', holder: '张三', bounds: '能斩灵体，斩不动凡人' }",
  timeline: "{ when: '第 41 天 清晨', order: 41 }",
}

function strayStringRows(sections, patch) {
  const out = []
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out
  for (const section of sections) {
    const rows = patch[section]
    if (!Array.isArray(rows)) continue
    const bad = []
    for (let i = 0; i < rows.length; i += 1) if (typeof rows[i] === 'string') bad.push(i)
    if (!bad.length) continue
    const shown = bad.slice(0, STRAY_ROW_LIMIT).join('、')
    out.push(
      `${section} 里的第 ${shown} 条写成了字符串——这一层的每一条至少要两个字段，一个字符串表达不了` +
        `（以前它会被整个跳过，回执照样说成功）。写成对象，例如 ${STRING_ROW_EXAMPLE[section] || '{ … }'}`,
    )
    if (bad.length > STRAY_ROW_LIMIT) out.push(`（${section} 里还有 ${bad.length - STRAY_ROW_LIMIT} 条同样的）`)
  }
  return out
}

/**
 * `remove` 底下每一栏都必须是数组。
 *
 * 写成字符串的后果分两种，都不好：`novel_bible` 那边会 `.map` 到一个字符串上，抛一句
 * "characters.map is not a function"（看得见，但看不出该改成什么）；`novel_outline`
 * 那边 `Array.isArray` 判 false 就直接当成空数组——一张卡都不删，回执照样说成功。
 * 一句闸把两种都收成人话。
 */
function strayRemoveArrays(remove, keys, where) {
  const out = []
  if (!remove || typeof remove !== 'object' || Array.isArray(remove)) return out
  for (const key of keys) {
    const value = remove[key]
    if (value == null || Array.isArray(value)) continue
    const kind = valueKind(value)
    out.push(`${where}.${key} 要写成数组（['…']），现在拿到的是${kind}——写成${kind}一条都删不掉`)
  }
  return out
}

/**
 * 部里挂的卷必须是数组。
 *
 * `arcs: '卷一 山门'`（只挂一卷、懒得写方括号）会让 `Array.isArray` 判 false——
 * 那个部照样建出来，但一个卷都没挂进去，回执说「部 1 条」。部是百万字前情的
 * L2 摘要层，空部等于这层不存在，而它看起来和"建成了一个部"完全一样。
 */
function strayPartArcs(parts) {
  const out = []
  if (!Array.isArray(parts)) return out
  for (let i = 0; i < parts.length; i += 1) {
    const row = parts[i]
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    if (row.arcs == null || Array.isArray(row.arcs)) continue
    out.push(
      `parts[${i}].arcs 要写成数组（['a1', 'a2'] 或 ['卷一 山门']），现在拿到的是${valueKind(row.arcs)}——这样这个部一个卷都挂不上`,
    )
  }
  return out
}

/**
 * 快写形态归一：`characters: ['张三']` / `threads: ['左腕的旧伤']` → 对象。
 *
 * 必须在**任何 `raw.xxx` 之前**做，而且理由比"少写几个字"硬得多：
 * 字符串有 `.length`。人物那一层要合并说话方式，而 `directSpeech` 的键里正好有
 * `length`（句长档位）——`if (raw[key] != null)` 拿到字符串的 `.length`（2）当成真值，
 * 于是一个只有名字的人物会被写成"说话很短：两个字"。同理 `raw[0]` 会取到首字。
 * 先归一，下面那些字段循环就永远只会见到对象。
 *
 * 浅拷贝：归一不改调用方传进来的对象（那个对象还要给 convertDeep 的一系列下游用）。
 */
function withFastRows(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = { ...patch }
  for (const key of ['characters', 'threads']) {
    if (!Array.isArray(out[key])) continue
    out[key] = out[key].map((row) => {
      if (typeof row !== 'string') return row
      const text = row.trim()
      // 空串原样留着：下面的 `if (!name) continue` 会跳过它，不必在这里另造一个错误。
      if (!text) return row
      return key === 'characters' ? { name: text } : { title: text }
    })
  }
  return out
}

/**
 * 必填项空着 = 这一条根本不会落地。
 *
 * 刀卡的 hope 是唯一的必填：40 例里 40 例都有"希望最后一手"，漏了它就是一张空刀卡。
 * 拼错（hop）会被键名闸拦住，但"只写了 setup/blow、压根没写 hope"能一路写进章卡，
 * 直到 novel_audit 才报——那时章已经写完了。所以在写入口挡住，和键名闸同一层。
 */
function missingRequired(obj, fields, label) {
  const out = []
  for (const f of fields) {
    if (!f.required) continue
    const v = obj[f.key]
    const empty = Array.isArray(v) ? v.length === 0 : v == null || String(v).trim() === ''
    if (!empty) continue
    out.push(`${label} 缺 ${f.key}（${(f.hint || '').split('（')[0] || '必填'}）——这一项是必填，漏了它这一条等于没写`)
  }
  return out
}

function unknownKeys(obj, allowed) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

/**
 * 章卡上三个声明对象（knife / doc / shuang）的静默失效，三类一起查：
 *   1. 键名写错（hop 拼 hope、typo 拼 type、wnt 拼 want）——最阴的一种：
 *      回执照样说"大纲已更新"，卡上一个字都没进去；
 *   2. 给了个空对象 {} —— normalizeX 返回 null，"写了"等于没写；
 *   3. 必填项空着（knife 的 hope；doc 的 type 和 title 两个都没写）。
 *
 * 字符串形态（knife: "落点" / doc: "通告" / shuang: "派活"）是合法的快写形态，这里不碰。
 * 白名单从 CARD_ITEM_SCHEMA 读，也就是从 knife.js / officialese.js / bizwar.js 的字段表读——
 * 不在这里另抄一份键名。
 */
function strayCardDeclarations(cards) {
  const out = []
  for (const section of ['knife', 'doc', 'shuang']) {
    const allowed = nestedKeys(CARD_ITEM_SCHEMA, section)
    // schema 里要是哪天没给这一栏 properties，allowed 会是空的——那不能当"全都不认识"，
    // 那是这一层没定义，跳过（宁可漏查，也不要把整张卡判死）。
    if (!allowed.length) continue
    ;(Array.isArray(cards) ? cards : []).forEach((card, i) => {
      if (!card || typeof card !== 'object' || Array.isArray(card)) return
      const value = card[section]
      if (value == null || typeof value === 'string') return
      const label = `chapters[${i}].${section}`
      if (Array.isArray(value) || typeof value !== 'object') {
        out.push(`${label} 要写成对象（{ … }），现在拿到的是${Array.isArray(value) ? '数组' : typeof value}`)
        return
      }
      if (!Object.keys(value).length) {
        out.push(`${label} 是空对象（{}）——这一栏给空等于没写`)
        return
      }
      const msg = strayKeysMessage(value, allowed, label)
      if (msg) out.push(msg)
      if (section === 'knife') out.push(...missingRequired(value, KNIFE_FIELDS, label))
      // doc 的兜底是"没 type 就按 通告 算"，所以真正会静默的是**两个都没写**：
      // 那样 normalizeDoc 直接返回 null，回执却说"大纲已更新"。
      if (section === 'doc' && !String(value.type || value.name || '').trim() && !String(value.title || '').trim()) {
        out.push(`${label} 里 type 和 title 都没写——归一之后是空的，什么都不会落盘`)
      }
    })
  }
  return out
}

/**
 * 从工具自己的 schema 里取一个枚举，别在 execute 里另抄一份。
 *
 * 抄一份的代价已经出过两次：novel_pen 的 action 只 if 掉了 list 和 scan/check，
 * 剩下的**无条件落到 apply**——action:"scna" + write:true 就把正文里的真名换掉了，
 * 而回执写的是「化名替换」。白名单必须和 schema 的 enum 是同一份数据，
 * 这样"schema 里加了新动作、入口却忘了放行"不可能发生。
 */
function enumOf(tool, key) {
  const prop = tool && tool.parameters && tool.parameters.properties && tool.parameters.properties[key]
  return Array.isArray(prop && prop.enum) ? prop.enum : []
}

/**
 * 带 enum 的参数在入口拦一次。
 *
 * 为什么不能只靠 schema：宿主不一定替我们执行 JSON Schema 的 enum 约束，而**写路径上的
 * 拼错会毁稿**。实测 `mode:'apend'` 落进 replace 分支，2083 字的第 1 章被 121 字顶掉，
 * 回执照写「已落盘」；`status:'fianl'` 静默丢弃，章卡还是 draft。这和 1.10.0 修的
 * `novel_pen action:'scna'` 是同一个形状——那一次它直接把正文改了 20 处。
 *
 * 所以凡是「取值集合决定了行为」的参数，都在执行前用一次这张表。空值/缺省放过
 * （大多数参数是可选的），只有给了值又不在集合里才报。
 */
function requireEnum(tool, key, value, label) {
  const allowed = enumOf(tool, key)
  if (!allowed.length) return value
  if (value === undefined || value === null || value === '') return value
  if (allowed.includes(value)) return value
  throw new Error(
    `不认识的 ${label || key}：${value}。能写的是：${allowed.join('、')}（这一轮什么都没做）`,
  )
}

/**
 * 故意**不**做枚举校验的参数。见 apply() 里包装层那段注释。
 *
 * novel_guide.topic：`guide()` 归一别名后回落到 overview（lib/guide.js:1158），
 * 写一个不存在的主题会拿到总纲——这是"随手写也能用"，不是"拼错"。
 * smoke 里有一条断言就锁着这个行为。
 */
const LENIENT_ENUMS = { novel_guide: ['topic'] }

/**
 * 这些 enum 允许**大小写不同**，因为工具内部自己会 `toLowerCase()` 再比。
 *
 * 和 LENIENT_ENUMS 是两件不同的事：那个是"值不在集合里也行，实现会归一或回落到默认"；
 * 这个是"值必须在这个集合里，只是大小写不算错"。
 *
 * `novel_audit.focus` 和 `novel_pen.action` 都写了 `String(x).toLowerCase()`——那是
 * 刻意的"随手写也能用"。但 1.11.1 那道统一枚举闸在工具之前按**原样**比，于是那两处
 * 归一一辈子执行不到：`focus:'STYLE'` 被报成「不认识」，`action:'Apply'` 同理。
 *
 * **不能**把这条规则推广到所有 enum。`mode:'APPEND'` 一旦被放过去，写盘那边用的是
 * 严格比较 `=== 'append'`，它就会落进 replace 分支——那正是 1.10.0 毁稿的那个 bug。
 * 所以只对"实现里确实先小写再比"的参数开这个口子。
 */
const CASEFOLD_ENUMS = { novel_audit: ['focus'], novel_pen: ['action'] }

/** novel_bible 的 patch schema：一份（不是两份），工具注册和嵌套校验都用它。 */
const BIBLE_PATCH_SCHEMA = {
  type: 'object',
  description: '要写入的内容。省略则只读。',
  properties: {
    characters: {
      type: 'array',
      description: `人物：按 name 匹配，存在就合并给出的字段，不存在就新建。字段：${fieldDoc(NESTED_FIELDS.characters)}`,
      items: { type: 'object', required: ['name'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.characters) },
    },
    threads: {
      type: 'array',
      description: `伏笔/线索：按 id 匹配，没有 id 就按 title 匹配。字段：${fieldDoc(NESTED_FIELDS.threads)}`,
      items: { type: 'object', required: ['title'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.threads) },
    },
    world: {
      type: 'array',
      description: `世界规则：按 topic 匹配。字段：${fieldDoc(NESTED_FIELDS.world)}`,
      items: { type: 'object', required: ['topic'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.world) },
    },
    facts: {
      type: 'array',
      description:
        `状态/知情/关系台账（追加，不覆盖）。字段：${fieldDoc(NESTED_FIELDS.facts)}。`
        + 'kind=timeline 自动归到时间线；写了 who 的会进角色状态台账',
      items: { type: 'object', required: ['text'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.facts) },
    },
    items: {
      type: 'array',
      description:
        `道具/设定台账：一件东西的持有者链与能力边界，每次换手记一条，取 at 最新的一条为当前持有者。字段：${fieldDoc(NESTED_FIELDS.items)}`,
      items: { type: 'object', required: ['name'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.items) },
    },
    timeline: {
      type: 'array',
      description:
        `时间线台账：每章记一条「现在是什么时候」。字段：${fieldDoc(NESTED_FIELDS.timeline)}。`
        + '夹一段回叙不算倒流——把 order 写小并在 note 注明「回叙」；连退多章回不到主线才算',
      items: { type: 'object', required: ['when'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.timeline) },
    },
    crew: {
      type: 'object',
      description: '模型分工：骨架 / 章卡 / 小传 / 校准 / 执笔 / 对账',
      properties: {
        skeleton: { type: 'string' },
        cards: { type: 'string' },
        bio: { type: 'string' },
        calibrate: { type: 'string' },
        draft: { type: 'string' },
        backup: { type: 'string' },
        audit: { type: 'string' },
      },
      additionalProperties: false,
    },
    style: {
      type: 'object',
      description: `文风设置，合并覆盖。字段：${fieldDoc(STYLE_FIELDS)}`,
      properties: fieldProps(STYLE_FIELDS),
      additionalProperties: true,
    },
    concept: {
      type: 'object',
      description: `整本书的构想（开书清单的一项，缺了 novel_context 会提醒）。字段：${fieldDoc(CONCEPT_FIELDS)}`,
      properties: fieldProps(CONCEPT_FIELDS),
      additionalProperties: true,
    },
    relations: {
      type: 'array',
      description: `人物关系：按 (a,b) 或 (b,a) 匹配，存在就覆盖。字段：${fieldDoc(NESTED_FIELDS.relations)}`,
      items: { type: 'object', required: ['a', 'b'], additionalProperties: true, properties: fieldProps(NESTED_FIELDS.relations) },
    },
    remove: {
      type: 'object',
      description: '删除条目',
      properties: {
        characters: { type: 'array', items: { type: 'string' }, description: '按姓名删' },
        threads: { type: 'array', items: { type: 'string' }, description: '按 id 或标题删' },
        world: { type: 'array', items: { type: 'string' }, description: '按 topic 删' },
        relations: { type: 'array', items: { type: 'string' }, description: '按「甲—乙」删，如 ["张三—李四"]' },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
}

// 顶层合法键也从 schema 取：schema 加了字段，这里跟着有，不会再出现"文档认、闸不认"。
const BIBLE_PATCH_KEYS = Object.keys(BIBLE_PATCH_SCHEMA.properties)

/**
 * 台账三块（states / items / timeline）的 schema —— novel_ledger 的 patch、
 * novel_write 的 ledger、novel_bible 的 facts/items/timeline 用的是同一组字段表
 * （lib/ledger.js 里那些），所以这份 schema 只在这里定义一次：
 *   - 工具参数里它是 properties（模型看得见）
 *   - 写入前它是键名闸的白名单（strayNestedKeys 从 schema 读）
 * 两处是同一份数据，加字段只改 lib/ledger.js，不会漏。
 */
const LEDGER_SECTION_SCHEMA = {
  type: 'object',
  properties: {
    states: {
      type: 'array',
      items: { type: 'object', required: ['text'], additionalProperties: true, properties: fieldProps(FACT_FIELDS) },
    },
    items: {
      type: 'array',
      items: { type: 'object', required: ['name'], additionalProperties: true, properties: fieldProps(ITEM_FIELDS) },
    },
    timeline: {
      type: 'array',
      items: { type: 'object', required: ['when'], additionalProperties: true, properties: fieldProps(TIMELINE_FIELDS) },
    },
  },
}

/**
 * novel_ledger 的 patch：三块条目 + remove。
 * 顶层键、每一块的键、remove 底下的键都从这一份 schema 读——写错哪一层都当场报。
 * additionalProperties 留 true 是有意的：未知键要在运行时用中文说清"能写的是哪几个"，
 * 交给 schema 层去拦只会得到一句看不懂的校验错误。
 */
const LEDGER_PATCH_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  description:
    '要写入的条目（省略则只读）。四块——'
    + 'states [{who*, text*, kind state|knowledge|relation, at, until}] 角色状态／知情／关系；'
    + 'items [{name*, holder, at, bounds, note}] 道具持有者，每次换手记一条（holder 空字符串=丢失/销毁）；'
    + 'timeline [{when*, at, order, note}] 时间锚（order 是可比较的时序数；夹回叙不算倒流，在 note 写「回叙」）；'
    + 'remove {items: [道具名] 删整条持有者链, states: [id 或原文], timeline: [id 或 when]} 删掉记错的条目'
    + '——台账是记忆，记错了要能擦掉，否则只能改正文去迁就它',
  properties: {
    ...LEDGER_SECTION_SCHEMA.properties,
    remove: {
      type: 'object',
      additionalProperties: false,
      description: '删掉记错的条目：items 按道具名删整条持有者链，states/timeline 按 id 或原文删',
      properties: {
        items: { type: 'array', items: { type: 'string' } },
        states: { type: 'array', items: { type: 'string' } },
        timeline: { type: 'array', items: { type: 'string' } },
      },
    },
  },
}

const LEDGER_PATCH_KEYS = Object.keys(LEDGER_PATCH_SCHEMA.properties)

/** novel_outline 的章卡 schema：同一份表既生成 properties，也拿来做嵌套校验。 */
const CARD_ITEM_SCHEMA = {
  type: 'object',
  required: ['no'],
  additionalProperties: true,
  properties: {
    ...fieldProps(NESTED_FIELDS.chapters),
    // 这三个是对象。字段表住在各自的归一函数旁边（knife.js / officialese.js / bizwar.js），
    // 这里只负责把它变成 schema：描述文案和键名闸读的是同一张表，写错键名不会再静默。
    knife: {
      type: 'object',
      additionalProperties: true,
      description: `发刀声明，**不看题材**。字段：${fieldDoc(KNIFE_FIELDS)}`,
      properties: fieldProps(KNIFE_FIELDS),
    },
    doc: {
      type: 'object',
      additionalProperties: true,
      description:
        `公文声明：要出现通告/公告/通缉/判决/批复等官方文件时填。字段：${fieldDoc(DOC_FIELDS)}。`
        + '不填也不拦着写，但体检会提示「检出公文段但没声明」',
      properties: fieldProps(DOC_FIELDS),
    },
    shuang: {
      type: 'object',
      additionalProperties: true,
      description:
        '爽点声明（商战/老板流）。type 四型：give 超预期给 / crush 降维打击 / recruit 收编 / scale 排面（写中文名也认）。'
        + `字段：${fieldDoc(SHUANG_FIELDS)}`,
      properties: fieldProps(SHUANG_FIELDS),
    },
  },
}

/** 卷与部：同一条纪律——表既生成 schema，也当键名闸（见 ARC_FIELDS 上面的说明）。 */
const ARC_ITEM_SCHEMA = {
  type: 'object',
  required: ['title'],
  additionalProperties: true,
  properties: fieldProps(ARC_FIELDS),
}

const PART_ITEM_SCHEMA = {
  type: 'object',
  required: ['title'],
  additionalProperties: true,
  properties: fieldProps(PART_FIELDS),
}

/** novel_outline 的 remove：只有 chapters 一个键。schema 和写入前的键名闸共用这一份。 */
const OUTLINE_REMOVE_SCHEMA = {
  type: 'object',
  properties: { chapters: { type: 'array', items: { type: 'number' }, description: '删掉这些章的卡（仅限还没写正文的）' } },
  additionalProperties: false,
}

/**
 * 这本书现在是不是在自动推进里跑。
 *
 * 自动推进的四个刹车（步数上限 / 人工插话 / 那一步出事 / 没得补）都只管"什么时候停"，
 * 没有一条管"落下去的东西合不合格"。而它偏偏是没人看着的时候跑的——一章不合格，
 * 后面的摘要、台账、卷摘要全会跟着它走，纠正成本是收不回来的。
 * 所以这里拿状态，给 novel_write 加一道只有自动模式下才收紧的闸。
 */
function autoModeOn(getAuto, slug) {
  try {
    const driver = typeof getAuto === 'function' ? getAuto() : null
    if (!driver || typeof driver.stateOf !== 'function') return false
    const state = driver.stateOf(slug)
    return Boolean(state && state.enabled === true)
  } catch {
    return false
  }
}

const STATUS_WORD = { planned: '待写', draft: '草稿', revised: '修订', final: '定稿', cut: '废弃' }
/** 章卡状态只有这五个。`cut` 是"这一章不算了"，但它仍然是一张卡（不删卡、不删正文）。 */
const CHAPTER_STATUSES = ['planned', 'draft', 'revised', 'final', 'cut']
/** 面板上写中文也认——但只有这五个，别的拼写一律报错，不许静默忽略。 */
const CHAPTER_STATUS_ALIAS = { 待写: 'planned', 草稿: 'draft', 修订: 'revised', 定稿: 'final', 废弃: 'cut', 砍掉: 'cut' }

/**
 * 自动推进的状态回执。工具、HTTP、面板读的是同一份 `_auto.json`，
 * 所以这里只写"现在是什么"，不写"应该怎么办"——怎么办由调用方决定。
 */
function renderAutoState(auto) {
  if (!auto) return '## 自动推进\n\n读不到状态（这本书可能刚被删）。'
  const on = auto.enabled === true
  const lines = [`## 自动推进：${on ? '开着' : '关着'}`, '']
  lines.push(
    `- 已跑 ${auto.done}/${auto.maxChapters} 步${auto.stageLabel ? `，这一步在做「${auto.stageLabel}」` : ''}`,
  )
  // 开关亮着、计数不动，是这套东西最难自查的一种状态：没排上队、排上了但模型卡住、
  // 已经因为出错停了，从"0/3"这一个数字上完全一样。所以把真实状态单独报一行。
  if (auto.phase) {
    const word = { paused: '已暂停', queued: '排队中', running: '执行中', idle: '空转' }[auto.phase] || auto.phase
    const rt = auto.runtime || {}
    const bits = [word]
    if (rt.queuedFor > 3000) bits.push(`这条指令已排 ${Math.round(rt.queuedFor / 1000)} 秒还没被接走`)
    if (rt.lastEvent) bits.push(`最近事件 \`${rt.lastEvent}\`${rt.lastEventAgo > 0 ? `（${Math.round(rt.lastEventAgo / 1000)} 秒前）` : ''}`)
    lines.push(`- 真实状态：${bits.join(' · ')}`)
  }
  // 谁在推这本书。补的是"开关亮着、字一个不出"里**最没线索**的一类：同一本书正被
  // 另一个窗口拿着租约，本进程每一轮 drive 都只是静默返回一句理由。盘上那份租约
  // 不在本进程的任何其他状态里（它连文件都在书目录下），不显示就等于"插件坏了"。
  const lease = auto.lease
  if (lease && (lease.session || lease.bad)) {
    // ageMs 现在是**带符号**的（lib/auto.js 的 leaseInfo 不再 Math.max(0, …)）：
    // 负数 = 心跳时间落在未来，也就是系统时钟被改过。这里不能拿绝对值直接说
    // "N 秒前"，也不能把它抹成 0——那会印出「已经 0 秒没有心跳、超过 90 秒的期限」
    // 这种自相矛盾的话，而它恰恰是排查时钟问题时最该看清的一行。
    const ageRaw = Number(lease.ageMs) || 0
    const ago = Math.round(Math.abs(ageRaw) / 1000)
    const future = ageRaw < 0
    const beatWord = future ? `心跳时间落在未来 ${ago} 秒（系统时钟被改过？）` : `最后一次心跳 ${ago} 秒前`
    const limit = Math.round(LEASE_MS / 1000)
    if (lease.bad) {
      // 文件在、读不出形状。说不清是谁，但也不能假装它不存在。
      lines.push(`- ⚠ 租约文件读不出来：${lease.bad}（判断不了谁在推这本书，接管时机可能不准）`)
    } else if (lease.live) {
      // 绑定了才敢说"另一个对话"；没绑定时连自己是谁都不知道，只报 id。
      const who = lease.mine
        ? '这个对话'
        : auto.bound
          ? `另一个对话（\`${lease.short}\`，pid ${lease.pid}）`
          : `对话 \`${lease.short}\`（pid ${lease.pid}）`
      lines.push(
        `- 租约：${who}正拿着这本书${lease.mine ? '' : `——这一轮轮不到你，那边 ${limit} 秒没有心跳才会自动接管`}（${beatWord}）`,
      )
    } else {
      lines.push(
        `- 租约：盘上那条是 \`${lease.short}\`（pid ${lease.pid}）留下的，${beatWord}，已经超出 ${limit} 秒的持有期限——下一次推进谁都能接管`,
      )
    }
    // blocked 和 phase 里的 idle 不是一回事：idle 是"该动但没动"，这一句说的是
    // "没动是因为别人在推"。两个都显示才分得清"卡住了"和"轮不到"。
    if (lease.blocked) {
      // `why` 是 host 侧生成的一整句中文，到了英文界面没法治。`how` 是种类
      // （held / busy / repaired …），有它就能自己拼一句；认不出来才退回整句原文。
      const who = lease.mine ? '这个对话' : `另一个对话（\`${lease.short}\`，pid ${lease.pid}）`
      const byHow =
        lease.how === 'held'
          ? `${who}正拿着这本书`
          : lease.how === 'busy'
            ? '租约文件正在被改写，等一下再试'
            : lease.how === 'repaired'
              ? '租约文件是坏的，已经顺手重写成一份新的'
              : ''
      lines.push(`- 上一轮没排上：${byHow || lease.why || '租约在别人手上'}`)
    }
  }
  lines.push(
    `- 绑定：${
      auto.bound
        ? `往对话 \`${String(auto.agentId || '').slice(-8)}\` 发${auto.sessionKind === 'auto' ? '（插件为这本书开的对话）' : '（借用的是你自己的对话）'}`
        : `**还没绑**——先在对话里让它调一次这本书的 novel_ 工具（\`novel_status({ novel: ${JSON.stringify(auto.slug)} })\` 就行），否则开了也没人执行`
    }（${auto.slug}）`,
  )
  if (auto.lastError) lines.push(`- 上次停下：${auto.lastError}`)
  // 新对话没挂进工作区 = 侧栏里根本看不见它，用户会以为"没建出来"。
  if (auto.attachError) lines.push(`- ⚠ 这个对话没挂到工作区（侧栏看不见）：${auto.attachError}`)
  // 运行态写不进去时，开关的状态只活在内存里：重启就没了。不写这一行的话，
  // 用户看到的是"明明开着，怎么重启后不记得"，而盘满/只读/被杀毒锁住全都没有痕迹。
  if (auto.writeError) lines.push(`- ⚠ 自动状态写不进磁盘：${auto.writeError}（重启后这个开关会丢失）`)
  const stages = Array.isArray(auto.stages) ? auto.stages : []
  if (stages.length) {
    lines.push('', '## 接下来还要做（按顺序，每一步一轮）', '')
    stages.slice(0, 8).forEach((s, i) => lines.push(`${i + 1}. **${s.label}** —— ${s.need}`))
    if (stages.length > 8) lines.push(`…… 还有 ${stages.length - 8} 步`)
  } else if (auto.readError) {
    // 「没有缺口」和「读不出来」是两件事，不能共用一句话：书目录被改名、novel.json
    // 被改坏之后 stages 同样是空的，但那时候说"都补齐了"是在骗人，而且会让人
    // 一直等一个永远不动的开关。
    lines.push('', `这本书现在读不出来（${auto.readError}），所以没有任何可推进的步骤。`)
    lines.push('修好之后再打开开关；在此之前它不会自动写任何东西。')
  } else {
    lines.push('', '这本书的构想、人物、人设、世界规则、大纲、细纲、正文都没有缺口了。')
  }
  lines.push('')
  lines.push(
    on
      ? '> 现在每一步结束都会自动排下一步。你想接管就在对话里说一句话——那会立刻暂停它。'
      : '> `action=on` 打开，`maxChapters` 是本次最多跑几步；中途你插话就会停。',
  )
  return lines.join('\n')
}

/**
 * 导出只为测试。
 *
 * 这条回执是本插件唯一会"解释为什么不动"的地方，上面挂着十几个分支：租约在别人手上、
 * 自动状态写不进盘、没绑对话、书读不出来、已经因为出错停了……而它们在生产里全都要靠
 * 一个真宿主（有 agents 服务、有真窗口）才会被走到。花不起那个代价，就退一步测这个
 * 纯函数——喂一个 stateOf 形状的对象，验它有没有把该说的话说出来。
 */
export { renderAutoState }

/**
 * 「有 N 章正文读不出来」那一节。
 *
 * 三种原因不是同一句话，混成一句就会把人指错方向：
 *   unreadable  文件在、内容读不到 → 去关掉占用它的程序
 *   missing     卡上记着字数、磁盘上找不到 → 稿子丢了，去 .history 里找
 *   blank       文件在、里面是空的 → 写盘写坏了或被清空过，.history 里还有上一版
 *
 * 以前只有第一种，而且说明写死了「不是还没写」。第二、三种当时根本没被记下来——
 * 于是"稿子丢了"在体检里看起来和"这一章还没写"一模一样，而这两件事该做的事完全不同。
 */
function renderReadFails(list) {
  // 六个小节，`lost` 区分"正文真的不在了"和"正文在、只是要你看一眼"。
  //
  // 后三种是 store 那边新记的（它们出现时正文往往一点没丢）：
  //   conflict  卡上记的文件和约定路径上都有一份正文，内容不同——现在用的是前一份
  //   gbk       文件不是 UTF-8，已按 GBK 解出来了——**读到了**，只是编码不同
  //   badcard   章卡章号坏了（`"第三章"` / null），卡原样留着但进不了按章号排的表
  // 把它们混进「有 N 章读不出来」的抬头是错的：GBK 那一章明明读出来了。
  const groups = [
    {
      kind: 'missing',
      title: '卡上记着有正文，磁盘上找不到文件',
      hint: '这是稿子丢了，不是还没写。先看 chapters/ 和 .history 里有没有被改名或挪走的版本。',
      lost: true,
    },
    {
      kind: 'blank',
      title: '文件在，但里面是空的',
      hint: '卡上记着字数，文件却是空白——写盘写坏了，或者内容被清空过。.history 里可能还有上一版。',
      lost: true,
    },
    {
      kind: 'unreadable',
      title: '文件在、但内容读不到',
      hint: '多半是被别的程序占着、权限不对，或者这个"文件"其实是个目录。',
      lost: true,
    },
    {
      kind: 'conflict',
      title: '两处都有正文，内容不一样',
      hint: '卡上记的文件和按章号排出来的路径上都有一份，而两份内容不同。工具按线索顺序用了前一份（card.file 那条）。确认哪份是对的，把另一份改名或删掉——两份都留着，下一次写盘就会盖掉其中一份。',
      lost: false,
    },
    {
      kind: 'gbk',
      title: '文件不是 UTF-8，已按 GBK 解码（文字没丢）',
      hint: '读出来是对的，字数也照常算。提醒一句：下一次落盘会把这一章存成 UTF-8；想保持原样就先别写这一章。',
      lost: false,
    },
    {
      kind: 'badcard',
      title: '章号坏掉的章卡（原样留着，没有丢）',
      hint: '这些卡的章号不是正整数（`"第三章"`、null、0），所以进不了按章号排的表、也不参与统计。卡本身原样留在 novel.json 里：把 no 改成正整数，下次读它就自己回到章卡列表里。',
      lost: false,
    },
  ]
  const LOST_KINDS = new Set(['missing', 'blank', 'unreadable'])
  // 同一章可能留下两条记录：先读到"文件是空的"，后来文件又被删了 → blank + missing。
  // store 那边的去重是按 (章号, kind) 做的，所以两种 kind 各留一条。以前这里直接按
  // **记录条数**印「有 2 章读不出来」，再在两个小节里各列一次第 2 章——章数虚高，
  // 读的人还会以为坏了两章、去 .history 里翻两份东西。这里按章号归并成一章一条：
  // 症状归到最要紧的那一类（稿子丢了 > 文件是空的 > 读不出来），其余的挂在行尾。
  // 非"丢正文"的三种（conflict/gbk/badcard）**不参与归并**：badcard 的 no 可能是 null，
  // 按章号归并会把几张坏卡并成一条。
  const rank = (kind) => {
    const i = ['missing', 'blank', 'unreadable'].indexOf(kind)
    return i < 0 ? 3 : i
  }
  const merged = new Map()
  const others = []
  list.forEach((w, index) => {
    const kind = w.kind || 'unreadable'
    if (!LOST_KINDS.has(kind)) {
      others.push({ ...w, kind, also: [], at: index })
      return
    }
    const key = `no:${w.no}`
    const prev = merged.get(key)
    if (!prev) {
      merged.set(key, { ...w, kind, also: [] })
      return
    }
    if (rank(kind) < rank(prev.kind)) {
      merged.set(key, { ...w, kind, also: prev.also.concat([{ kind: prev.kind, why: prev.why }]) })
    } else {
      prev.also.push({ kind, why: w.why })
    }
  })
  const lostRows = [...merged.values()]
  const one = [...lostRows, ...others]
  const alsoWord = (kind) => (kind === 'missing' ? '文件后来又不在了' : kind === 'blank' ? '文件里是空的' : '内容读不到')
  const lines = []
  if (lostRows.length) {
    lines.push(
      `## ⚠ 有 ${lostRows.length} 章正文读不出来`,
      '',
      '这些章在下面的统计里被当成空章算了。它们**不是"还没写"**。',
    )
  } else {
    lines.push(`## ⚠ 正文 / 章卡有 ${one.length} 处要你看一眼（正文没丢）`)
  }
  for (const g of groups) {
    const rows = one.filter((w) => w.kind === g.kind)
    if (!rows.length) continue
    const unit = g.kind === 'badcard' ? '张' : '章'
    lines.push('', `**${g.title}（${rows.length} ${unit}）**`, '', g.hint, '')
    for (const w of rows) {
      // 名字已经在 why 里说过了就不再重复一遍（"第3章「雪夜」：…「雪夜」…"）
      const name = w.title && !String(w.why).includes('「') ? `「${w.title}」` : ''
      const also = w.also && w.also.length ? `（同一章另外还${w.also.map((a) => alsoWord(a.kind)).join('、')}）` : ''
      const where = g.kind === 'badcard' ? `- 章号 ${JSON.stringify(w.no === undefined ? null : w.no)}${name}` : `- 第${w.no}章${name}`
      lines.push(`${where}：${w.why}${also}`)
    }
  }
  // 兜底：万一将来又加了新 kind，别让那些记录凭空消失。
  const known = new Set(groups.map((g) => g.kind))
  for (const w of one.filter((x) => !known.has(x.kind))) lines.push(`- 第${w.no}章：${w.why}`)
  return `\n\n${lines.join('\n')}`
}

function chapterLine(card) {
  return `| ${card.no} | ${card.title} | ${STATUS_WORD[card.status] || card.status} | ${card.words ? card.words.toLocaleString('zh-CN') : '—'} |`
}

function tableHead() {
  return ['| 章 | 标题 | 状态 | 字数 |', '| --- | --- | --- | --- |']
}

function summaryText(project, dir) {
  const s = projectSummary(project, dir)
  const pct = s.targetWords ? ((s.words / s.targetWords) * 100).toFixed(1) : '0.0'
  // 章数在这里自己按"扣掉 cut 之后"的一套口径重算，不再拿 projectSummary 里那几个数。
  // 两处并存的后果是同一屏出现两个"共几章"：抬头用 `project.chapters.length`（含 cut），
  // 而正下方的大纲表按 `status !== 'cut'` 过滤——4 张卡里有 1 张 cut，就成了「总共 4 章」
  // 底下只有 3 行，看着像漏了一章。分类也必须互斥：一张卡有正文、状态又被改回 planned
  // 时，以前"已写"和"待写"各算它一次，印出「已写 2 · 待写 1 · 总共 2」（1+2>2）。
  const live = project.chapters.filter((c) => c.status !== 'cut')
  const hasWords = (c) => (Number(c.words) || 0) > 0
  const counted = {
    total: live.length,
    written: live.filter(hasWords).length,
    final: live.filter((c) => c.status === 'final').length,
    draft: live.filter((c) => c.status === 'draft' || c.status === 'revised').length,
    // "待写"只算**真没写**的：有正文却挂着 planned 的那种，算在"已写"里，不该再点一次名
    planned: live.filter((c) => c.status === 'planned' && !hasWords(c)).length,
  }
  const lines = [
    `- 进度：${fmtWords(s.words)} / ${fmtWords(s.targetWords)}（${pct}%）`,
    `- 章：已写 ${counted.written} · 定稿 ${counted.final} · 待修 ${counted.draft} · 待写 ${counted.planned} · 总共 ${counted.total} 章有卡${live.length < project.chapters.length ? `（另有 ${project.chapters.length - live.length} 章标了 cut，不计）` : ''}`,
    `- 每章目标 ${project.chapterWords.toLocaleString('zh-CN')} 字（**硬下限 ${MIN_CHAPTER_WORDS}**）· 人物 ${s.characters} 人 · 未回收的线 ${s.threadsOpen} 条`,
    `- 台账：角色状态 ${new Set(project.facts.filter((f) => f.who).map((f) => f.who)).size} 人 · 道具 ${project.items.length} 件 · 时间锚 ${project.timeline.length} 条 · 事实 ${project.facts.length} 条`,
    project.style.profile ? `- ${styleLine(project.style.profile)}` : '',
  ].filter(Boolean)
  if (s.plannedWords || s.expectedChapters) {
    const gap = s.plannedWords && s.targetWords ? Math.round(((s.plannedWords - s.targetWords) / s.targetWords) * 100) : 0
    lines.push(
      `- 规划：${s.expectedChapters || '?'} 章 / ${fmtWords(s.plannedWords)}${gap ? `（与全书目标差 ${gap > 0 ? '+' : ''}${gap}%）` : ''}`,
    )
  }
  const crew = project.crew || {}
  const line = crewLine(crew)
  if (line) lines.push(`- 分工：${line}`)
  // 上面那个进度是从 `card.words` 加出来的，而它只说明"卡上记着多少字"。正文文件被删/
  // 被改名之后它照样乐观，而 `novel_audit` 是按磁盘正文数的——于是同一个"这本书多少字"
  // 会报出两个数（实测删掉一章正文后：status 6,720 / audit 3,360，面板进度条画的是
  // 33.6%，真实 16.8%）。传了 dir 就在这里把差额说清楚，别让人对着一个乐观数字安排进度。
  if (dir && s.missingCount) {
    const real = s.wordsOnDisk
    const realPct = s.targetWords ? ((real / s.targetWords) * 100).toFixed(1) : '0.0'
    const who = (s.missingSample || []).map((no) => `第${no}章`).join('、')
    lines.push(
      `- ⚠ 上面那个进度偏乐观：${who}${s.missingCount > (s.missingSample || []).length ? ` 等 ${s.missingCount} 章` : ''}`
        + `的卡上记着 ${s.missingWords.toLocaleString('zh-CN')} 字，磁盘上却找不到正文。`
        + `按盘上真有的算，是 ${fmtWords(real)} / ${fmtWords(s.targetWords)}（${realPct}%）。`
        + '先看 chapters/ 和 .history —— 这是稿子丢了，不是还没写。',
    )
  }
  return lines.join('\n')
}

/** 分工的完整表：每一环该谁做、做完该落到哪。 */
function crewTable(project) {
  const crew = project.crew || {}
  const out = []
  out.push('| 环节 | 谁 | 做什么 | 产出落到 |')
  out.push('| --- | --- | --- | --- |')
  for (const stage of CREW_STAGES) {
    const who = String(crew[stage.key] || '').trim()
    out.push(`| ${stage.label} | ${who || '—'} | ${stage.brief} | ${stage.writes.map((w) => `\`${w.split('(')[0]}\``).join(' ')} |`)
  }
  const backup = String(crew.backup || '').trim()
  if (backup) out.push(`| 执笔备选 | ${backup} | 台账没喂全时最不容易崩的那个 | \`novel_write\` |`)
  return out.join('\n')
}

function nextSteps(project) {
  const pending = pendingChapter(project)
  const nextNo = nextChapterNo(project)
  const open = project.threads.filter((t) => t.status === 'open' && t.dueBy)
  const overdue = open.filter((t) => pending && t.dueBy < pending.no)
  const lines = []
  if (pending && !pending.words) {
    lines.push(`- 下一章：第 ${pending.no} 章 ${pending.title}（待写）→ 先 \`novel_context\` 再动笔`)
  } else if (pending) {
    lines.push(`- 待修的章：第 ${pending.no} 章 ${pending.title}（${STATUS_WORD[pending.status]}，${fmtWords(pending.words)}）→ \`novel_context\` 会把现有草稿开头一起给你`)
  } else {
    const max = project.chapters.reduce((m, c) => Math.max(m, c.no), 0)
    lines.push(`- 还没有第 ${max + 1} 章的章卡：先 \`novel_outline\` 排卡，再写`)
  }
  if (overdue.length) lines.push(`- ⚠ 逾期未收的线：${overdue.map((t) => `${t.title}（原定第${t.dueBy}章）`).join('、')}`)
  const gaps = project.chapters.filter((c) => c.words > 0 && !c.summary)
  if (gaps.length) lines.push(`- ⚠ 缺摘要的章：${gaps.slice(0, 6).map((c) => `第${c.no}章`).join('、')}${gaps.length > 6 ? ` 等 ${gaps.length} 章` : ''}——记忆缺口，补上再往下写`)
  if (pending && pending.no !== nextNo) lines.push(`- 下一个空章号：${nextNo}`)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 台账写入：唯一入口
// ---------------------------------------------------------------------------

/**
 * 把一批台账输入写进项目。
 * 为什么要一个统一入口：facts 用字符串、items 用 {name,holder}、timeline 用 {when,order}，
 * 三个形状各不相同；写入口一旦分叉，"这一条到底进没进账"就说不清了。
 *
 * 字符串仍然吃：老调用（facts: ["张三左腕骨裂"]）照样有效，只是没有 who——
 * 会从正文里认人名，认不出就落在"其他既成事实"里。
 */
function applyLedgerPatch(project, patch, at) {
  const counts = { facts: 0, items: 0, timeline: 0, skipped: 0, created: [] }
  const put = (list, entry) => {
    project[list].push(entry)
    counts.created.push({ list, entry })
  }
  const characters = project.characters || []
  // states 和 facts 是同一种东西（角色状态就是"谁 + 怎么了"），schema 上分了两栏只是为了让
  // 调用方好写。这里必须一起收——否则 novel_ledger 的 states 会被静默丢掉，
  // 回执只说"没有写入任何条目"，看起来像输入为空。
  const facts = [
    ...(Array.isArray(patch?.facts) ? patch.facts : []),
    ...(Array.isArray(patch?.states) ? patch.states : []),
  ]
  for (const raw of facts) {
    const isObj = raw && typeof raw === 'object'
    const kind = isObj && raw.kind ? String(raw.kind) : ''
    // 时间线条目可能写成 {when, order}，也可能写在 facts 里带 kind:'timeline'。
    // time 必须一起认：normalizeTimeline 收它当 when 的别名，这里少判一个，
    // {time:'第三天'} 就会落到 normalizeFact 变成空条目——合法别名被静默丢掉。
    if (kind === 'timeline' || (isObj && !raw.text && (raw.when || raw.order || raw.time))) {
      const entry = normalizeTimeline(raw, { at })
      if (!entry) {
        counts.skipped += 1
        continue
      }
      put('timeline', { id: nextId(project.timeline, 'tm'), ...entry, at: entry.at || at })
      counts.timeline += 1
      continue
    }
    // 没写 text 但写了名字：这是道具，不是事实。
    // item / title 是 normalizeItem 认的 name 别名，路由条件里必须一起认——
    // 只盯着 raw.name 的话，{item:'铜钥匙'} 会掉进事实分支变成空条目被跳过。
    if (isObj && !raw.text && (raw.name || raw.item || raw.title)) {
      const item = normalizeItem(raw, { at })
      if (!item) {
        counts.skipped += 1
        continue
      }
      put('items', { id: nextId(project.items, 'it'), ...item, at: item.at || at })
      counts.items += 1
      continue
    }
    const fact = normalizeFact(raw, { characters, at })
    if (!fact) {
      counts.skipped += 1
      continue
    }
    if (project.facts.some((f) => f.text === fact.text)) {
      counts.skipped += 1
      continue
    }
    put('facts', { id: nextId(project.facts, 'f'), ...fact, at: fact.at || at })
    counts.facts += 1
  }

  for (const raw of Array.isArray(patch?.items) ? patch.items : []) {
    const item = normalizeItem(raw, { at })
    if (!item) {
      counts.skipped += 1
      continue
    }
    const atOf = item.at || at
    // 同章同名同持有者 = 重复写，不是换手。不拦的话一次重试就把台账写成两倍。
    if (project.items.some((i) => i.name === item.name && i.at === atOf && i.holder === item.holder)) {
      counts.skipped += 1
      continue
    }
    put('items', { id: nextId(project.items, 'it'), ...item, at: atOf })
    counts.items += 1
  }
  for (const raw of Array.isArray(patch?.timeline) ? patch.timeline : []) {
    const entry = normalizeTimeline(raw, { at })
    if (!entry) {
      counts.skipped += 1
      continue
    }
    const atOf = entry.at || at
    if (project.timeline.some((t) => t.at === atOf && t.when === entry.when)) {
      counts.skipped += 1
      continue
    }
    put('timeline', { id: nextId(project.timeline, 'tm'), ...entry, at: atOf })
    counts.timeline += 1
  }

  // 保持时序：装配上下文时"取 at 最新的一条"依赖这个顺序
  project.facts.sort((a, b) => (a.at || 0) - (b.at || 0))
  project.items.sort((a, b) => (a.at || 0) - (b.at || 0))
  project.timeline.sort((a, b) => (a.at || 0) - (b.at || 0))
  return counts
}

function ledgerLine(counts, at) {
  const bits = [
    counts.facts ? `事实 ${counts.facts}` : '',
    counts.items ? `道具 ${counts.items}` : '',
    counts.timeline ? `时间锚 ${counts.timeline}` : '',
    counts.skipped ? `跳过 ${counts.skipped}（重复或空）` : '',
  ].filter(Boolean)
  if (!bits.length) return ''
  return `- 台账：${bits.join(' · ')}（记在第${at}章）`
}

/**
 * 删台账条目。
 * 为什么必须有：台账是"记忆"，记错了却没有擦除手段时，人会去改正文迁就台账——
 * 那就把错误永久固化进了故事。宁可允许删，也不要让错的那一条被供起来。
 */
function removeLedgerEntries(project, remove) {
  const out = { items: 0, states: 0, timeline: 0, removed: [], ambiguous: [], missing: [] }
  if (!remove || typeof remove !== 'object') return out
  const itemNames = (Array.isArray(remove.items) ? remove.items : []).map(String).filter(Boolean)
  if (itemNames.length) {
    const before = project.items.length
    const hit = new Set(project.items.filter((i) => itemNames.includes(i.name)).map((i) => i.name))
    // 删没删到要说出来：工具回执以前只印「没有写入任何条目（输入为空，或者全部和已有条目重复）」，
    // 那是写入口径的话——而用户做的是**删**。他去看"是不是重复了"，真正的原因是
    // 名字对不上（`断刀` vs `断刀（缺刃）`）。
    for (const n of itemNames) if (!hit.has(n)) out.missing.push(`道具「${n}」`)
    project.items = project.items.filter((i) => !itemNames.includes(i.name))
    out.items = before - project.items.length
  }
  // 状态/时间锚有两种删法：按 id 精确删，或者按文本片段删。
  //
  // 片段删以前是无条件的 `f.text.includes(k)`：传一个"伤"字，会一次删掉所有提到伤的
  // 事实（骨裂、旧伤、伤疤…），而且回执只写"删了 3 条"，人根本不知道删了哪三条。
  // 现在要求片段至少 4 个字、而且**只命中一条**才删；命中多条就拒删并说明。
  const stateKeys = (Array.isArray(remove.states) ? remove.states : []).map(String).filter(Boolean)
  if (stateKeys.length) {
    const before = project.facts.length
    const drop = new Set()
    for (const f of project.facts) {
      if (stateKeys.includes(f.id)) {
        drop.add(f.id)
        out.removed.push(`事实 ${f.id}「${String(f.text).slice(0, 30)}」`)
      }
    }
    for (const key of stateKeys) {
      if (key.length < 4) {
        if (project.facts.some((f) => f.id === key)) continue
        out.ambiguous.push(`「${key}」太短，不做片段匹配（至少 4 个字），要删请用条目 id`)
        continue
      }
      const hits = project.facts.filter((f) => String(f.text).includes(key))
      if (hits.length === 1) {
        drop.add(hits[0].id)
        out.removed.push(`事实 ${hits[0].id}「${String(hits[0].text).slice(0, 30)}」`)
      } else if (hits.length > 1) {
        out.ambiguous.push(`「${key}」命中了 ${hits.length} 条（${hits.map((f) => f.id).join('、')}），没删——用 id 删，或者写得更具体`)
      }
    }
    project.facts = project.facts.filter((f) => !drop.has(f.id))
    out.states = before - project.facts.length
  }
  const tlKeys = (Array.isArray(remove.timeline) ? remove.timeline : []).map(String).filter(Boolean)
  if (tlKeys.length) {
    const before = project.timeline.length
    const drop = new Set()
    for (const t of project.timeline) {
      if (tlKeys.includes(t.id)) {
        drop.add(t.id)
        out.removed.push(`时间锚 ${t.id}「${String(t.when).slice(0, 30)}」`)
      }
    }
    for (const key of tlKeys) {
      if (key.length < 4) {
        if (project.timeline.some((t) => t.id === key)) continue
        out.ambiguous.push(`「${key}」太短，不做片段匹配（至少 4 个字），要删请用条目 id`)
        continue
      }
      const hits = project.timeline.filter((t) => String(t.when || '').includes(key))
      if (hits.length === 1) {
        drop.add(hits[0].id)
        out.removed.push(`时间锚 ${hits[0].id}「${String(hits[0].when).slice(0, 30)}」`)
      } else if (hits.length > 1) {
        out.ambiguous.push(`「${key}」命中了 ${hits.length} 条（${hits.map((t) => t.id).join('、')}），没删——用 id 删，或者写得更具体`)
      }
    }
    project.timeline = project.timeline.filter((t) => !drop.has(t.id))
    out.timeline = before - project.timeline.length
  }
  return out
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/**
 * 插件配置的读法。
 *
 * cordis.patch.yml 里写的是：
 *   config: { root: ..., chapterWords: ..., platform: qidian, readiness: {...}, audit: {...}, flaws: {...}, content: {...}, gate: {...} }
 * 所以每一处要用的地方都必须取到自己的子对象。直接把整个 config 交给
 * checkReadiness 会得到 {...DEFAULT_RULES, ...config}——只多出一个 readiness 键，
 * 里面的阈值一个都不生效。这种"配置写了但不起作用"是最坏的一类 bug：
 * 用户以为自己调过了，于是再也不看那几个数字。
 *
 * 这份清单是 `config` 唯一被读到的键表，改 schema 时对着它核对一遍：
 * root / chapterWords / platform 是标量（不是子对象，漏在 sub() 外面就会静默失效）。
 */
function settingsOf(config) {
  const c = config && typeof config === 'object' ? config : {}
  const sub = (v) => (v && typeof v === 'object' ? v : {})
  // platform 不是对象而是一个 key（qidian / fanqie …），以前漏在这一行之外，
  // 于是 cordis.patch.yml 里写 `platform: qidian` 永远不生效、也不报错。
  return { root: c.root, platform: c.platform, readiness: sub(c.readiness), audit: sub(c.audit), flaws: sub(c.flaws), gate: sub(c.gate) }
}

function buildTools(config, getAuto = () => null, surface = null, getAgentId = () => '') {
  const root = () => rootDir(config)
  /** 本函数构建出的全部工具名（novel_open 的回执要用，见文件末尾）。 */
  const toolNames = []

  const novelNew = {
    name: 'novel_new',
    description:
      '开一本新的长篇：建项目目录、写清题材/前提/文风/目标字数。之后每一章的正文、摘要、伏笔、事实都沉在这本书里，换会话也能接着写。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '书名' },
        slug: { type: 'string', description: '目录名，默认取书名（保留中文）' },
        genre: { type: 'string', description: '题材，如 仙侠 / 都市悬疑 / 科幻' },
        premise: { type: 'string', description: '一句话前提：谁、想要什么、被什么挡住' },
        targetWords: { type: 'number', description: '全书目标字数，默认 80 万' },
        chapterWords: {
          type: 'number',
          description: `单章目标字数，默认 2100。**下限写死 ${MIN_CHAPTER_WORDS} 字**：传比这更小的值会被抬到 ${MIN_CHAPTER_WORDS}`,
        },
        pov: { type: 'string', description: '视角与人称，如 第三人称限知（张三）' },
        tone: { type: 'string', description: '基调，如 冷硬 / 热血 / 荒诞' },
        voice: { type: 'string', description: '语感要求，如 短句为主、少形容词' },
        tense: { type: 'string', description: '时态（中文小说多数是过去时叙述）' },
        taboos: { type: 'string', description: '禁忌清单，逗号分隔，如 不出现现代词汇,不解释灵气体系' },
        rules: { type: 'string', description: '其他硬规矩，逗号分隔' },
        sample: { type: 'string', description: '文风样本（一段示范文字），后续每章都会带上' },
        logline: { type: 'string', description: '整本书的一句话构想（比 premise 更"卖点化"）' },
        sellingPoints: { type: 'array', items: { type: 'string' }, description: '卖点，3–5 条：读者为什么要看这本' },
        mainArc: { type: 'string', description: '主线走向：从哪开始、经过什么、到哪结束' },
        ending: { type: 'string', description: '结局方向（可以先粗略，后面对着写）' },
        crew: {
          type: 'object',
          description: '模型分工：六个环节各填一个模型（都能改，但写下来的比记在脑子里靠谱）',
          properties: {
            skeleton: { type: 'string', description: '出卷级骨架：卷级冲突/升级路径/伏笔节点' },
            cards: { type: 'string', description: '把卷拆成章卡' },
            bio: { type: 'string', description: '写人物小传' },
            calibrate: { type: 'string', description: '人味/情感校准（只改句子，不改情节）' },
            draft: { type: 'string', description: '执笔写正文' },
            backup: { type: 'string', description: '执笔备选' },
            audit: { type: 'string', description: '对账巡检' },
          },
          additionalProperties: false,
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const input = Object.assign({}, args || {})
        if (!input.chapterWords && config && config.chapterWords) input.chapterWords = config.chapterWords
        // 建书就转化：题材、前提、主线、结局里写的真名，在这里一次性归一
        const conv = convertDeep(input)
        const { dir, project } = createProject(config, conv.value)
        const ready = checkReadiness(project, settingsOf(config).readiness)
        return [
          `# 已建项目：《${project.title}》`,
          '',
          `- 目录：\`${dir}\``,
          `- 目标：${fmtWords(project.targetWords)} · 每章 ${project.chapterWords} 字（**硬下限 ${MIN_CHAPTER_WORDS} 字，写死**）`,
          project.genre ? `- 题材：${project.genre}` : '',
          conv.changes.length ? `- 化名（建书时已转化 ${conv.changes.length} 处：${summarizeChanges(conv.changes)}）` : '',
          '',
          renderChecklist(ready, '开书清单'),
          '',
          '## 顺序（做完上一件再做下一件）',
          '',
          '1. `novel_bible`：先写构想（一句话 / 卖点 / 主线 / 结局），再写 3 个以上主要人物。**每个人物的说话方式要写全**：voice（总述）+ speech（length 台词长度 / marks 签名标记 / evade 不想答时）+ tics 口头禅 + taboo 绝不说——这五样缺一样，开书清单就过不了，因为缺了就没法核对"他还是那个说话的人吗"。然后再写人物关系。',
          `2. \`novel_outline\`：卷目标 + 卷内节拍 + 逐章卡（目标/冲突/转折/钩子）。**大纲要写到 ${fmtWords(ready.requiredOutlineWords)} 以上**（计划字数的 ${Math.round(ready.ratio * 100)}%），不够就会写到一半开始漂。`,
          '3. `novel_context` 装配第 1 章 → 动笔 → `novel_write`（带摘要和事实）。',
          '4. 从第 1 章起就养四张台账（`novel_ledger`）：谁在哪、伤了哪、东西在谁手上、现在第几天。**这是写到几十万字之后唯一还靠得住的东西**，跟正文一起长，别等崩了才补。',
          '',
          // 文风：只在有同题材标尺时才提，没有就不要占一行空话
          genreHint(config, project.genre) ? `文风：${genreHint(config, project.genre)}` : '',
          // 商战/爽文/老板流：题材一进门就把模板点出来，别让作者写到 40 章才发现有规则书
          /商战|爽文|老板|职场|经营|创业|都市/.test(String(project.genre || ''))
            ? '爽点：这本题材有整本蒸馏过的模板（1204 章样本）——`novel_guide({ topic: "商战" })` 看四型八拍；逐章在卡上加 `shuang`（type/want/slight/hold/act/flip/crowd/settle/hook），`novel_context` 会摊成六条硬要求，`novel_audit focus=shuang` 查结构。**最要紧的一条：翻面那一句不许由主角说。**'
            : '',
          // 都市：笔法那一份（排版级），和上面的结构模板是两件事
          /都市/.test(String(project.genre || ''))
            ? '文笔：还有一份排版级的笔法（同一本样本，11 万段逐段统计）——`novel_guide({ topic: "都市文笔" })`。一句话版：一句一段、段中位 15 字、台词独立成段且不写"他说"、钱用阿拉伯数字。`novel_audit focus=prose` 逐章查排版。'
            : '',
          '',
          '清单没做完时 novel_context 会在包顶提醒你；novel_status 里随时能看到完成度。',
        ]
          .filter((line) => line !== '')
          .join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelList = {
    name: 'novel_list',
    description: '列出书库里所有长篇与进度。不确定 slug、或者用户说"继续写小说"但没说哪本时，先看这里。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '最多列几本，默认 20' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const scan = scanProjects(config)
        const limit = Math.max(1, Math.min(100, Number(args?.limit) || 20))
        if (!scan.items.length) {
          return `书库是空的。\n\n- 位置：\`${scan.root}\`\n- 建一本：\`novel_new\``
        }
        const rows = ['| 书 | 题材 | 进度 | 章 | 伏笔 | 更新 |', '| --- | --- | --- | --- | --- | --- |']
        for (const item of scan.items.slice(0, limit)) {
          const s = item.summary
          rows.push(
            `| ${s.title}（${s.slug}） | ${s.genre || '—'} | ${fmtWords(s.words)} / ${fmtWords(s.targetWords)} | ${s.chapters.written}/${s.chapters.total} | ${s.threadsOpen} | ${String(s.updatedAt).slice(0, 10)} |`,
          )
        }
        const out = [`# 书库（${scan.items.length} 本）`, '', ...rows]
        if (scan.items.length > limit) out.push('', `还有 ${scan.items.length - limit} 本未列出。`)
        if (scan.unreadable.length) {
          out.push('', `⚠ 读不出来的目录：${scan.unreadable.map((u) => `${u.slug}（${u.error}）`).join('；')}`)
        }
        out.push('', `- 位置：\`${scan.root}\``)
        const hint = surface ? surface.hint(getAgentId()) : ''
        if (hint) out.push('', hint)
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  /**
   * 工具面开关的**入口**：整套工具默认看不见，调一次这个才打开。
   *
   * 为什么值得单独做一个工具，而不是让模型去猜：按需模式下模型只看得到
   * `novel_open` / `novel_list` 两个。它必须能一眼看出"这插件有 24 个工具、
   * 门在这一句上"，否则它会直接回"没有写小说的工具"——那是这种设计唯一的失败方式。
   *
   * 所以回执要三件事一起给：打开了哪些（名单）、下一步先调哪个、书库现在什么样。
   * 第一次调用因此不是空走一步。
   */
  const novelOpen = {
    name: 'novel_open',
    description:
      '小说插件的入口：打开整套写作工具。平时模型只看得见这一个入口和 novel_list——'
      + 'novel_write（落盘正文）、novel_outline（章卡）、novel_bible（设定集）、novel_ledger（台账）、'
      + 'novel_audit（体检）、novel_context（写作上下文包）等 20 多个工具都还关着，调一次这个就全开'
      + '（本会话有效，之后每一步都可见）。它顺手列出书库，所以第一次调用不算白走。',
    parameters: {
      type: 'object',
      properties: {
        novel: {
          type: 'string',
          description: '书名或目录名（可选）：给出来就顺手把它记成本会话正在写的那本，省掉之后一次确认',
        },
        limit: { type: 'number', description: '书库列表最多列几本，默认 8' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const agentId = getAgentId()
        const mode = surface ? surface.mode() : 'all'
        const wasOpen = surface ? surface.unlocked(agentId) : true
        const changed = surface ? surface.unlock(agentId, { slug: args?.novel }) : false
        const scan = scanProjects(config)
        const limit = Math.max(1, Math.min(50, Number(args?.limit) || 8))
        const out = ['# 小说工具已打开', '']

        if (mode === 'all') {
          out.push('工具面是**常驻**模式：24 个工具一直都在，不需要这一步。')
        } else if (wasOpen) {
          out.push('这个会话之前已经打开过了——工具一直在。')
        } else if (changed) {
          out.push('已启用整套工具，**下一步起**就能调用（同一轮里，不用再说一句话）。')
        } else {
          out.push('已启用整套工具。')
        }

        const names = toolNames.filter((n) => n !== 'novel_open')
        out.push('', `可用：${names.join(' / ')}`)
        out.push(
          '',
          '下一步通常是这样：',
          '- 不知道写哪本 / 不确定 slug：`novel_list`',
          '- 接着往下写：`novel_context`（拿这一章的上下文包）→ `novel_write`（落盘，带摘要和台账）',
          '- 看看哪儿不对：`novel_audit`（focus 可选 style / memory / ledger / drift …）',
        )

        if (!scan.items.length) {
          out.push('', `书库是空的。\n\n- 位置：\`${scan.root}\`\n- 建一本：\`novel_new\``)
          return out.join('\n')
        }
        const rows = ['', `## 书库（${scan.items.length} 本）`, '', '| 书 | 题材 | 进度 | 章 | 更新 |', '| --- | --- | --- | --- | --- |']
        for (const item of scan.items.slice(0, limit)) {
          const s = item.summary
          rows.push(
            `| ${s.title}（${s.slug}） | ${s.genre || '—'} | ${fmtWords(s.words)} / ${fmtWords(s.targetWords)} | ${s.chapters.written}/${s.chapters.total} | ${String(s.updatedAt).slice(0, 10)} |`,
          )
        }
        out.push(...rows)
        if (scan.items.length > limit) out.push('', `还有 ${scan.items.length - limit} 本没列出来（\`novel_list\` 能看到全部）。`)
        // 书库在盘上哪儿：模型下一步常用到的就是"读某一章原文"，而它默认会去工作区找。
        out.push('', `- 位置：\`${scan.root}\`（每本书一个目录，正文在 \`chapters/\`）`)
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  /**
   * 自动推进开关。
   *
   * 和顶栏那个按钮、以及 HTTP 的 `/auto` 是同一件事的三个门——都落到
   * `_auto.json` 的 `enabled` 上，再由驱动在 agent 空闲时排下一轮。
   *
   * 为什么值得给模型一个工具：模型自己知道"这一章还没写完，但我要先落盘"，
   * 它比用户更清楚该不该再推一轮。人只需要在开始和收尾时出现。
   */
  const novelAuto = {
    name: 'novel_auto',
    description:
      '自动推进开关：一条流水线跑到底。每一步推进一个阶段——构想 → 人物 → 人设 → 世界规则 → 大纲 → 细纲 → ' +
      '写正文（含体检与修改）——哪一步有缺口就补哪一步，补完自动接下一步。打开后宿主在每一步结束时自己排下一步，' +
      '直到跑满步数、全都没有缺口，或者你在对话里说了一句话（人一插话就暂停，把方向盘还回去）。' +
      'action=status 看还差哪几步；on 打开（默认 3 步）；off 关掉；run 立刻推进一步。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        action: { type: 'string', enum: ['status', 'on', 'off', 'run'], description: '默认 status' },
        maxChapters: { type: 'number', description: 'action=on 时本次最多跑几步（1–50，默认 3）' },
        mode: {
          type: 'string',
          enum: ['new', 'reuse'],
          description:
            'action=on 时怎么选会话：new=新开一个（只在后台跑、不占当前对话），reuse=只用这本书上次那个。不填则：先看这本书绑着的对话，再看上次那个，都没有就新开。',
        },
        cwd: { type: 'string', description: 'action=on 且要新开对话时用哪个工作区（绝对路径）；不填沿用现有对话的工作区' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const driver = getAuto ? getAuto() : null
        if (!driver) {
          return fail(
            new Error(
              '这个 profile 里没有 agents 服务，自动推进用不了。手动写不受影响——novel_context / novel_write 照旧。',
            ),
          )
        }
        const item = resolveProject(config, args?.novel)
        const action = String(args?.action || 'status')
        if (action === 'on' || action === 'off') {
          // configure 现在是异步的：开的时候可能要新开一个对话给它跑。
          const after = await driver.configure(item.slug, {
            enabled: action === 'on',
            maxChapters: args?.maxChapters,
            mode: args?.mode,
            cwd: args?.cwd,
          })
          return renderAutoState(after)
        }
        if (action === 'run') {
          const r = driver.driveNow(item.slug)
          return [
            '## 立刻推进一步',
            '',
            r.started
              ? `已排一步：**${r.label}**${r.chapter ? `（第 ${r.chapter} 章）` : ''}，这是本次第 ${r.done}/${r.max} 步。` +
                '跑完之后如果开关还开着，下一轮会自己来。'
              : `没排上：${r.why}`,
          ].join('\n')
        }
        return renderAutoState(driver.stateOf(item.slug))
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelStatus = {
    name: 'novel_status',
    description:
      '一本书的全景：进度、卷、最近的章卡表、未回收的线与到期情况、下一步该干什么。动笔前用它确认"现在到哪了"。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        recent: { type: 'number', description: '章表显示最近几章，默认 10' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const recent = Math.max(3, Math.min(60, Number(args?.recent) || 10))
        const written = project.chapters.filter((c) => c.words > 0 && c.status !== 'cut')
        const cards = [...project.chapters].sort((a, b) => a.no - b.no).filter((c) => c.status !== 'cut')
        const shown = cards.slice(-recent)
        const planned = cards.filter((c) => c.status === 'planned' && !c.words).slice(0, 3)
        const out = [`# 《${project.title}》${project.genre ? ` · ${project.genre}` : ''}`, '', summaryText(project, item.dir), '']
        out.push(`- 目录：\`${item.dir}\``)
        const pathWarn = pathWarnings(item.dir)
        if (pathWarn.length) {
          // 这几章在 novel.json 里的 file 指到了书籍目录外面（多半被手改过）。
          // 不报出来，表现就是"这几章是空的"，而用户会以为是内容丢了。
          out.push('')
          out.push('## ⚠ 正文路径越界（这几章读不到）')
          out.push('')
          for (const w of pathWarn.slice(0, 8)) out.push(`- ${w}`)
          if (pathWarn.length > 8) out.push(`- …… 还有 ${pathWarn.length - 8} 条`)
          out.push('')
          out.push('> `novel.json` 里这几章的 `file` 指到了书目录外面，为了不读写到别处，读操作直接返回空。')
          out.push('> 想让它们回来：`novel_write({ chapter: 章号, text: "…", mode: "replace" })` 会用正确路径重写一份。')
        }
        out.push('')
        const ready = checkReadiness(project, settingsOf(config).readiness)
        out.push(`## 开书清单（${ready.done}/${ready.total}）`)
        out.push('')
        for (const check of ready.items) {
          out.push(`- ${check.ok ? '✓' : '✗'} ${check.label} —— ${check.detail}`)
        }
        if (!ready.ready) {
          out.push('', '→ 没补完就开写，写到一半会开始漂。缺哪项按 novel_new 里的顺序补。')
        }
        out.push('')
        if (project.arcs.length) {
          out.push('## 卷')
          out.push('')
          out.push('| 卷 | 状态 | 章（已写/计划） | 字数（已写/计划） | 卷摘要 |')
          out.push('| --- | --- | --- | --- | --- |')
          for (const arc of project.arcs) {
            const own = project.chapters.filter((c) => c.arc === arc.id && c.status !== 'cut')
            const done = own.filter((c) => c.words > 0).length
            const wrote = own.reduce((sum, c) => sum + (c.words || 0), 0)
            const planCh = arc.expectedChapters ? String(arc.expectedChapters) : '—'
            const planW = arc.targetWords ? fmtWords(arc.targetWords) : '—'
            const memo = arc.summary ? (arc.summaryFrozen ? '冻结' : '未冻结') : '缺'
            out.push(
              `| ${arc.title} | ${arc.status === 'done' ? '完结' : arc.status === 'planned' ? '计划' : '进行'} | ${done}/${planCh} | ${fmtWords(wrote)} / ${planW} | ${memo} |`,
            )
          }
          out.push('')
        }
        if (shown.length) {
          out.push(`## 章表（最近 ${shown.length} 章）`)
          out.push('')
          out.push(...tableHead())
          for (const card of shown) out.push(chapterLine(card))
          out.push('')
        }
        if (planned.length) {
          out.push('## 已排卡的待写章')
          out.push('')
          out.push(...tableHead())
          for (const card of planned) out.push(chapterLine(card))
          out.push('')
        }
        const openThreads = project.threads.filter((t) => t.status === 'open')
        const paidThreads = project.threads.filter((t) => t.status === 'paid')
        if (openThreads.length || paidThreads.length) {
          const current = written.length ? written[written.length - 1].no : 0
          out.push(`## 伏笔与填坑（未回收 ${openThreads.length} · 已回收 ${paidThreads.length}）`)
          out.push('')
          for (const t of openThreads.sort((a, b) => (a.dueBy || 99999) - (b.dueBy || 99999)).slice(0, 12)) {
            const bits = [
              `${t.id} **${t.title}**`,
              t.plantedAt ? `第${t.plantedAt}章埋` : '埋设章未记',
              t.dueBy
                ? t.dueBy < current
                  ? `原定第${t.dueBy}章收 · ⚠ 已逾期 ${current - t.dueBy} 章`
                  : `第${t.dueBy}章前收 · 剩 ${t.dueBy - current} 章`
                : '无期限',
              t.lastTouched ? `上次碰到第${t.lastTouched}章` : '',
              t.note || '',
            ].filter(Boolean)
            out.push(`- ${bits.join(' · ')}`)
          }
          if (paidThreads.length) {
            out.push('', `已回收：${paidThreads.map((t) => `${t.title}（第${t.payoffAt || '?'}章）`).join('、')}`)
          }
          out.push('')
        }
        const last = written[written.length - 1]
        const ls = ledgerStats(project)
        const conflicts = ledgerConflicts(project)
        out.push('## 台账（四张账）')
        out.push('')
        out.push(
          `- 角色状态 ${ls.states} 人 · 道具 ${ls.itemsCommitted}/${ls.items} 件 · 时间锚 ${ls.timelineCommitted}/${ls.timeline} 条 · 事实 ${ls.factsCommitted}/${ls.facts} 条`,
        )
        out.push(`- 定稿到第 ${maxFinalChapter(project)} 章；未定稿条目 ${ls.pending} 条在隔离区（还不算既成事实）`)
        if (conflicts.length) {
          for (const c of conflicts.slice(0, 6)) {
            out.push(`- ${c.level === 'bad' ? '✗' : c.level === 'warn' ? '!' : '·'} ${c.title}`)
          }
          out.push('- 明细：`novel_audit`（focus=ledger）或 `novel_ledger`')
        } else {
          out.push('- 四张台账之间没有可判定的冲突。')
        }
        out.push('')
        if (Object.values(project.crew || {}).some((v) => String(v || '').trim())) {
          out.push('## 分工（六环）')
          out.push('')
          out.push(crewTable(project))
          out.push('')
          out.push('→ 每一环的交接单：`novel_handoff({ stage: "…" })`——带这本书的真实输入切片、硬约束、回写命令和验收标准。')
          out.push('')
        }
        if (last) {
          const tailText = readChapterText(item.dir, last).replace(/\s+/g, ' ').slice(-120)
          out.push('## 最新章节的最后一句')
          out.push('')
          out.push(`第${last.no}章 ${last.title} → 「${tailText}」`)
          out.push('')
        }
        out.push('## 下一步')
        out.push('')
        out.push(nextSteps(project))
        return out.join('\n').trimEnd()
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelBible = {
    name: 'novel_bible',
    description:
      '设定集读写。不给 patch 就返回紧凑设定集（人物声音/动机/知情、伏笔线、世界规则、既成事实）；给 patch 就按名字 upsert 人物、按 id 或标题 upsert 伏笔、追加事实与世界规则。人物的说话方式用 speech（结构化，可核对）+ voiceStages（随剧情变）+ tics/taboo 三处写；写完用 novel_voice 对账。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        patch: wireSchema(BIBLE_PATCH_SCHEMA, 2),
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const patchInput = args?.patch
        if (!patchInput) return renderBible(project)
        // 数组也会被 typeof 认成 object，但它没有键可查：不挡的话会一路走到
        // 「设定集已更新」而一个字段都没写（比报错难查得多）。
        if (typeof patchInput !== 'object' || Array.isArray(patchInput)) {
          const kind = Array.isArray(patchInput) ? '数组' : typeof patchInput === 'string' ? '字符串' : '非对象值'
          throw new Error(`patch 要写成对象（{ characters: [...] } 这种），现在拿到的是${kind}（没写进去任何东西）`)
        }
        // schema 为了省上下文把深层字段折叠成一张字段表，代价是写错键名时 schema 拦不住了。
        // 这里补两道闸：顶层键、以及**每个条目里的键**。宁可当回报错（并列出合法键），
        // 也不要把"人物写成了 character""speach 少一个 h"静默吞掉——后者尤其阴：
        // 回执照样说「设定集已更新」，speech 一个字都没落地。
        const stray = unknownKeys(patchInput, BIBLE_PATCH_KEYS)
        if (stray.length) {
          throw new Error(
            `patch 里有不认识的字段：${stray.join('、')}。能写的是：${BIBLE_PATCH_KEYS.join('、')}（没写进去任何东西）`,
          )
        }
        // 七个数组型 section 一次说清。形状错（该给数组、给了对象）和字符串行错在这里挡，
        // 因为下面那条键名闸对非数组值是**静默**的：strayRowKeys 只遍历数组，
        // 传进去一个对象它就一条都不查，于是"什么都没写"和"全都写好了"看起来一样。
        const patchSections = ['characters', 'threads', 'world', 'facts', 'items', 'timeline', 'relations']
        const strayShapes = [
          ...strayNotArrays(patchSections, patchInput),
          ...strayStringRows(['world', 'items', 'timeline', 'relations'], patchInput),
        ]
        if (strayShapes.length) {
          throw new Error(`${strayShapes.join('；')}（没写进去任何东西）`)
        }
        const strayInner = strayNestedKeys(BIBLE_PATCH_SCHEMA, patchInput, patchSections)
        if (strayInner.length) {
          throw new Error(`${strayInner.join('；')}（没写进去任何东西）`)
        }
        // 对象型的三个 section（style / concept / crew）：写错键名（tnoe 拼 tone、
        // loglinez 拼 logline）以前一样静默——回执「设定集已更新」，值一个字没进去。
        // 白名单从 BIBLE_PATCH_SCHEMA 读：style/concept 由字段表生成，crew 是显式 properties。
        const strayObjects = strayObjectSections(BIBLE_PATCH_SCHEMA, patchInput, ['style', 'concept', 'crew'])
        if (strayObjects.length) {
          throw new Error(`${strayObjects.join('；')}（没写进去任何东西）`)
        }
        // remove 也是"写错键名就静默什么也没删"：remove.charcter 拼错一个字，
        // 回执照样说「设定集已更新」，人却还在设定集里。合法键照样从 schema 取。
        const removeKeys = Object.keys(BIBLE_PATCH_SCHEMA.properties.remove.properties)
        // `remove: ['张三']` 看着很像"删掉张三"，但 remove 底下分 characters / threads /
        // world / relations 四栏——不说清删的是哪一种就没法执行。不挡的话
        // `patch.remove.characters` 是 undefined，一个人都不删，而回执照样说「设定集已更新」。
        if (patchInput.remove != null && (Array.isArray(patchInput.remove) || typeof patchInput.remove !== 'object')) {
          throw new Error(
            `patch.remove 要写成对象（{ characters: ['张三'] } 这种），现在拿到的是${valueKind(patchInput.remove)}`
            + `。能写的是：${removeKeys.join('、')}（没写进去任何东西）`,
          )
        }
        const strayRemove = unknownKeys(patchInput.remove, removeKeys)
        const removeShape = strayRemoveArrays(patchInput.remove, removeKeys, 'patch.remove')
        if (removeShape.length) {
          throw new Error(`${removeShape.join('；')}（没写进去任何东西）`)
        }
        if (strayRemove.length) {
          throw new Error(
            `patch.remove 里有不认识的字段：${strayRemove.join('、')}。能写的是：${removeKeys.join('、')}（没写进去任何东西）`,
          )
        }
        // 人设、关系、世界规则、构想：落盘前先把真名归一。
        // 这一步在源头做，比写完再查省事——人设卡写着"对标李彦宏"，后面三十章都跟着那个原型走。
        const conv = convertDeep(args.patch)
        // 快写形态（characters: ['张三'] / threads: ['左腕的旧伤']）在这里展开成对象。
        // 放在 convertDeep 之后：改名表要能作用到那个名字本身；放在写盘之前：
        // 字符串有 `.length`，而人物那一层会去读 `raw.length`（句长档位）。
        const patch = withFastRows(conv.value)

        const changed = { characters: 0, threads: 0, world: 0, facts: 0, items: 0, timeline: 0, style: 0, concept: 0, relations: 0, crew: 0, removed: 0 }
        const position = nextChapterNo(project)

        if (patch.concept && typeof patch.concept === 'object') {
          for (const key of ['logline', 'mainArc', 'ending']) {
            if (patch.concept[key] != null) project.concept[key] = String(patch.concept[key])
          }
          if (Array.isArray(patch.concept.sellingPoints)) {
            project.concept.sellingPoints = patch.concept.sellingPoints.map(String)
          }
          changed.concept = 1
        }

        for (const raw of Array.isArray(patch.relations) ? patch.relations : []) {
          const a = String((raw && raw.a) || '').trim()
          const b = String((raw && raw.b) || '').trim()
          if (!a || !b || a === b) continue
          let target = project.relations.find(
            (r) => (r.a === a && r.b === b) || (r.a === b && r.b === a),
          )
          if (!target) {
            target = { id: nextId(project.relations, 'r'), a, b, kind: '关系', note: '' }
            project.relations.push(target)
          }
          if (raw.kind != null) target.kind = String(raw.kind)
          if (raw.note != null) target.note = String(raw.note)
          changed.relations += 1
        }

        for (const raw of Array.isArray(patch.characters) ? patch.characters : []) {
          const name = String((raw && raw.name) || '').trim()
          if (!name) continue
          let target = project.characters.find((c) => c.name === name)
          if (!target) {
            target = {
              id: nextId(project.characters, 'ch'),
              name,
              role: '',
              age: '',
              look: '',
              voice: '',
              tic: '',
              tics: [],
              taboo: [],
              want: '',
              fear: '',
              arc: '',
              knows: [],
              note: '',
              important: true,
              firstChapter: 0,
              lastChapter: 0,
            }
            project.characters.push(target)
          }
          for (const key of ['role', 'age', 'look', 'voice', 'tic', 'want', 'fear', 'arc', 'note']) {
            if (raw[key] != null) target[key] = String(raw[key])
          }
          // 口头禅 / 绝不说：这两栏存在的唯一理由是**可核对**，所以要收得进项目字段。
          // 用纯字段白名单的写法最容易漏掉它们——漏了不会报错，只会静默不生效。
          for (const key of ['tics', 'taboo']) {
            if (raw[key] == null) continue
            target[key] = Array.isArray(raw[key])
              ? raw[key].map(String).map((x) => x.trim()).filter(Boolean)
              : String(raw[key]).split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean)
          }
          // 说话方式：patch 里可以直接写 length/marks/address/...，也可以套一层 speech。
          // 阶段用 voiceStages（from + note + 只写变了的项），合成逻辑在 lib/speech.js。
          if (raw.speech != null) {
            const speechPatch = raw.speech && typeof raw.speech === 'object' ? raw.speech : { register: raw.speech }
            target.speech = normalizeSpeech({ ...target.speech, ...withLengthAlias(speechPatch) })
          }
          const directSpeech = {}
          for (const key of ['length', 'marks', 'address', 'evade', 'pressed', 'tell', 'register']) {
            if (raw[key] != null) directSpeech[key] = raw[key]
          }
          if (Object.keys(directSpeech).length) {
            target.speech = normalizeSpeech({ ...target.speech, ...withLengthAlias(directSpeech) })
          }
          if (raw.voiceStages != null) {
            const stages = Array.isArray(raw.voiceStages)
              ? raw.voiceStages
              : [{ from: Number(raw.voiceStages.from) || 0, note: raw.voiceStages.note, speech: raw.voiceStages }]
            target.voiceStages = normalizeStages(
              stages.map((stage) =>
                stage && stage.speech && typeof stage.speech === 'object'
                  ? { ...stage, speech: withLengthAlias(stage.speech) }
                  : stage,
              ),
            )
          }
          if (Array.isArray(raw.knows)) target.knows = raw.knows.map(String)
          if (raw.hidden != null) target.hidden = raw.hidden === true || raw.hidden === 'true'
          if (raw.important != null) target.important = raw.important !== false
          if (raw.lastChapter != null) target.lastChapter = Number(raw.lastChapter) || 0
          changed.characters += 1
        }

        for (const raw of Array.isArray(patch.threads) ? patch.threads : []) {
          const title = String((raw && raw.title) || '').trim()
          if (!title) continue
          let target = raw.id ? project.threads.find((t) => t.id === raw.id) : null
          if (!target) target = project.threads.find((t) => t.title === title)
          if (!target) {
            target = { id: nextId(project.threads, 't'), title, kind: '伏笔', plantedAt: 0, dueBy: 0, status: 'open', note: '', payoff: '' }
            project.threads.push(target)
          }
          target.title = title
          if (raw.kind != null) target.kind = String(raw.kind)
          if (raw.plantedAt != null) target.plantedAt = Number(raw.plantedAt) || 0
          if (raw.dueBy != null) target.dueBy = Number(raw.dueBy) || 0
          if (raw.status != null) {
            const s = String(raw.status).toLowerCase()
            target.status = s === 'paid' ? 'paid' : s === 'dropped' ? 'dropped' : 'open'
          }
          if (raw.note != null) target.note = String(raw.note)
          if (raw.payoff != null) target.payoff = String(raw.payoff)
          if (raw.payoffAt != null) target.payoffAt = Number(raw.payoffAt) || 0
          changed.threads += 1
        }

        for (const raw of Array.isArray(patch.world) ? patch.world : []) {
          const topic = String((raw && raw.topic) || '').trim()
          if (!topic) continue
          let target = project.world.find((w) => w.topic === topic)
          if (!target) {
            target = { id: nextId(project.world, 'w'), topic, rule: '', category: '体系', revealed: true }
            project.world.push(target)
          }
          if (raw.rule != null) target.rule = String(raw.rule)
          if (raw.category != null) target.category = String(raw.category)
          if (raw.revealed != null) target.revealed = raw.revealed !== false
          changed.world += 1
        }

        // 台账：facts / items / timeline 三个入口走同一套归一。
        // kind:'timeline' 的事实会自动归到时间线，写 who 的会进角色状态表。
        const ledger = applyLedgerPatch(project, patch, position)
        changed.facts += ledger.facts
        changed.items += ledger.items
        changed.timeline += ledger.timeline
        if (patch.crew && typeof patch.crew === 'object') {
          for (const key of ['skeleton', 'cards', 'bio', 'calibrate', 'draft', 'backup', 'audit']) {
            if (patch.crew[key] != null) project.crew[key] = String(patch.crew[key])
          }
          changed.crew = 1
        }

        if (patch.style && typeof patch.style === 'object') {
          for (const key of ['tone', 'voice', 'pov', 'tense', 'sample']) {
            if (patch.style[key] != null) project.style[key] = String(patch.style[key])
          }
          if (Array.isArray(patch.style.taboos)) project.style.taboos = patch.style.taboos.map(String)
          if (Array.isArray(patch.style.rules)) project.style.rules = patch.style.rules.map(String)
          if (Array.isArray(patch.style.whitelist)) project.style.whitelist = patch.style.whitelist.map(String).filter(Boolean)
          changed.style = 1
        }

        // 删了没删到，必须说一句。以前删错名字（多打一个空格、用了别名、`张三 ` 带尾空格）
        // → 回执「设定集已更新」+「现在共有：人物 0」，人以为删掉了。同一个产品里
        // novel_ledger 至少会印「没有写入任何条目」、novel_freeze 会说「找不到卷」——
        // 三种口径，只有这一处是真的一声不吭。
        const removeMissed = []
        if (patch.remove && typeof patch.remove === 'object') {
          const names = (patch.remove.characters || []).map(String)
          const before = project.characters.length
          const gone = new Set(project.characters.filter((c) => names.includes(c.name)).map((c) => c.name))
          for (const n of names) if (n && !gone.has(n)) removeMissed.push(`人物「${n}」`)
          project.characters = project.characters.filter((c) => !names.includes(c.name))
          changed.removed += before - project.characters.length
          // 删人物要连带清关系，否则体检里的"消失的人物"会把这个已经不存在的名字
          // 当成"连续十章没露面"报出来——每轮体检都报，而人根本无从处理。
          if (gone.size) {
            const beforeRel = project.relations.length
            project.relations = project.relations.filter((r) => !gone.has(String(r.a || '')) && !gone.has(String(r.b || '')))
            changed.removed += beforeRel - project.relations.length
            // 章卡上的在场人物也清掉：留着的话"谁在这一章"的统计会飘。
            for (const card of project.chapters) {
              if (!Array.isArray(card.characters) || !card.characters.length) continue
              const kept = card.characters.filter((n) => !gone.has(String(n)))
              if (kept.length !== card.characters.length) card.characters = kept
            }
          }
          const threadKeys = (patch.remove.threads || []).map(String)
          const beforeT = project.threads.length
          const goneThreads = project.threads.filter((t) => threadKeys.includes(t.id) || threadKeys.includes(t.title))
          project.threads = project.threads.filter((t) => !threadKeys.includes(t.id) && !threadKeys.includes(t.title))
          changed.removed += beforeT - project.threads.length
          for (const k of threadKeys) {
            if (k && !goneThreads.some((t) => t.id === k || t.title === k)) removeMissed.push(`伏笔「${k}」`)
          }
          // 章卡上挂的线也要摘掉，不然 novel_context 会去取一条已经不存在的线。
          if (threadKeys.length) {
            for (const card of project.chapters) {
              if (!Array.isArray(card.threads) || !card.threads.length) continue
              const kept = card.threads.filter((id) => !threadKeys.includes(String(id)))
              if (kept.length !== card.threads.length) card.threads = kept
            }
          }
          const topics = (patch.remove.world || []).map(String)
          const beforeW = project.world.length
          const goneWorld = project.world.filter((w) => topics.includes(w.topic))
          project.world = project.world.filter((w) => !topics.includes(w.topic))
          changed.removed += beforeW - project.world.length
          for (const t of topics) {
            if (t && !goneWorld.some((w) => w.topic === t)) removeMissed.push(`世界规则「${t}」`)
          }
          const pairs = (patch.remove.relations || []).map(String)
          const beforeR = project.relations.length
          const matched = (r) => pairs.includes(`${r.a}—${r.b}`) || pairs.includes(`${r.a}-${r.b}`)
          const goneRel = project.relations.filter(matched)
          project.relations = project.relations.filter((r) => !matched(r))
          changed.removed += beforeR - project.relations.length
          for (const key of pairs) {
            const side = String(key).split(/[—\-]/).map((x) => x.trim())
            const hit = goneRel.some(
              (r) =>
                (r.a === side[0] && r.b === side[1]) ||
                (r.a === side[1] && r.b === side[0]),
            )
            if (key && !hit) removeMissed.push(`关系「${key}」`)
          }
        }

        project.log.push({ at: new Date().toISOString(), act: 'bible', detail: changed })
        if (project.log.length > 200) project.log = project.log.slice(-200)
        saveProject(item.dir, project)

        return [
          `# 设定集已更新：《${project.title}》`,
          '',
          `- 人物 ${changed.characters} 条 · 关系 ${changed.relations} 条 · 伏笔 ${changed.threads} 条 · 世界 ${changed.world} 条`,
          `- 台账：事实 ${changed.facts} 条 · 道具 ${changed.items} 条 · 时间锚 ${changed.timeline} 条${changed.concept ? ' · 构想已写' : ''}${changed.crew ? ' · 分工已记' : ''}${changed.removed ? ` · 删除 ${changed.removed} 条` : ''}`,
          conv.changes.length ? `- 化名（落盘前已转化 ${conv.changes.length} 处：${summarizeChanges(conv.changes)}）` : '',
          removeMissed.length
            ? `- ⚠ 这些没删到（名字对不上）：${removeMissed.slice(0, 6).join('、')}`
              + `${removeMissed.length > 6 ? ` 等 ${removeMissed.length} 项` : ''}`
              + '——先确认名字和设定集里写的一模一样（多一个空格也算不一样）。'
            : '',
          `- 现在共有：人物 ${project.characters.length} · 关系 ${project.relations.length} · 伏笔 ${project.threads.length}（未回收 ${project.threads.filter((t) => t.status === 'open').length}）· 世界 ${project.world.length} · 事实 ${project.facts.length} · 道具 ${project.items.length} · 时间锚 ${project.timeline.length}`,
          '',
          renderBible(project),
        ].join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelOutline = {
    name: 'novel_outline',
    description:
      '卷与章卡的读写。不给 arcs/chapters 就返回大纲全表（默认最多列 80 张，大书用 from/to 翻页）；给了就 upsert（卷按 id/标题，章按 no）。章卡是"这一章要发生什么"的最小契约，novel_context 会把它变成写作指令。要往读者心里捅一刀的章，在卡上加 knife（hope 必填）；写爽文的章在卡上加 shuang（八拍：派活/轻蔑/不解释/动作/第三方翻面/围观/结算/落钩），novel_context 会把它摊成六条硬要求，novel_audit 会查结构对不对。规则见 novel_guide topic=knife 和 topic=商战。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        from: { type: 'number', description: '只读模式：从第几章开始列（大书翻页用）' },
        to: { type: 'number', description: '只读模式：列到第几章为止' },
        limit: { type: 'number', description: '只读模式：最多列几张卡，默认 80；超了会在表尾说明被截短' },
        arcs: {
          type: 'array',
          description: `卷：按 id 或 title 匹配。字段：${fieldDoc(ARC_FIELDS)}`,
          items: ARC_ITEM_SCHEMA,
        },
        parts: {
          type: 'array',
          description: `部（L2 层）：把几个卷合成一层，给百万字的前情一个稳定的摘要层。字段：${fieldDoc(PART_FIELDS)}`,
          items: PART_ITEM_SCHEMA,
        },
        chapters: {
          type: 'array',
          description: `章卡：按 no 匹配，存在就合并给出的字段。字段：${fieldDoc(NESTED_FIELDS.chapters)}`,
          items: wireSchema(CARD_ITEM_SCHEMA, 2),
        },
        remove: OUTLINE_REMOVE_SCHEMA,
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        // 章卡写错键名要当场报：chapters[0].titel 这种拼错，以前是标题被吞、
        // 默认名「第N章」顶上——回执还写着「大纲已更新」，看起来一切正常。
        // 再往下一层（knife / doc / shuang）是同一个毛病：hop 拼错 hope，回执照样说
        // "大纲已更新"，刀卡一个字都没落地。卷与部同理（titl 拼错 title，卷根本建不出来）。
        // 所以三层一起查，一次把话说全。
        const strayOutline = [
          // `chapters: { 1: {...} }`（按章号写成对象）是很自然的手写习惯，但这一层要数组。
          // 形状错排在最前面：它一旦成立，下面几条对同一个 section 的检查全是空转。
          ...strayNotArrays(['chapters', 'arcs', 'parts'], args),
          ...strayRowKeys(args?.chapters, Object.keys(CARD_ITEM_SCHEMA.properties), 'chapters'),
          ...strayCardDeclarations(args?.chapters),
          ...strayRowKeys(args?.arcs, Object.keys(ARC_ITEM_SCHEMA.properties), 'arcs'),
          ...strayRowKeys(args?.parts, Object.keys(PART_ITEM_SCHEMA.properties), 'parts'),
          ...strayPartArcs(args?.parts),
        ]
        // remove 底下同理：remove.chapter（少一个 s）会一张卡都不删，回执照样说「大纲已更新」。
        if (args?.remove != null) {
          if (Array.isArray(args.remove) || typeof args.remove !== 'object') {
            strayOutline.push('remove 要写成对象（{ chapters: [1, 2] }）')
          } else {
            // `remove.chapters: 3`（漏了方括号）会被 `Array.isArray` 判 false 当成空数组：
            // 一张卡都不删，回执照样说「大纲已更新」。
            strayOutline.push(...strayRemoveArrays(args.remove, Object.keys(OUTLINE_REMOVE_SCHEMA.properties), 'remove'))
            const msg = strayKeysMessage(args.remove, Object.keys(OUTLINE_REMOVE_SCHEMA.properties), 'remove')
            if (msg) strayOutline.push(msg)
          }
        }
        if (strayOutline.length) {
          throw new Error(`${strayOutline.join('；')}（没写进去任何东西）`)
        }
        // 卷与章卡：落盘前先把真名归一（大纲是源头，正文只是它的展开）
        const convOutline = convertDeep({ arcs: args?.arcs, chapters: args?.chapters, parts: args?.parts })
        const arcs = Array.isArray(convOutline.value.arcs) ? convOutline.value.arcs : []
        const chapters = Array.isArray(convOutline.value.chapters) ? convOutline.value.chapters : []
        const parts = Array.isArray(convOutline.value.parts) ? convOutline.value.parts : []
        // 章号统一过 chapterNoStrict：`"5"` / `"第5章"` 也认，而 `-2` / `1.7` / `"abc"`
        // 直接报错。以前这里原样用字符串，`remove.chapters: ["5"]` 一张卡都删不掉
        // （`includes` 比的是数字 5），而回执照样写「删除 1 章卡」。
        const removeAsked = []
        const removeBad = []
        for (const raw of Array.isArray(args?.remove?.chapters) ? args.remove.chapters : []) {
          const no = chapterNoStrict(raw)
          if (no) removeAsked.push(no)
          else removeBad.push(raw)
        }
        if (removeBad.length) {
          throw new Error(
            `remove.chapters 里有 ${removeBad.length} 个解析不出章号：`
            + `${removeBad.slice(0, 3).map((x) => JSON.stringify(x)).join('、')}（这次一张卡都没删）。`
            + '写正整数，或者 "5" / "第5章"。',
          )
        }

        let arcTouched = 0
        for (const raw of arcs) {
          const title = String(raw.title || '').trim()
          if (!title) continue
          let target = raw.id ? project.arcs.find((a) => a.id === raw.id) : null
          if (!target) target = project.arcs.find((a) => a.title === title)
          if (!target) {
            target = { id: nextId(project.arcs, 'a'), title, goal: '', beats: [], summary: '', status: 'planned' }
            project.arcs.push(target)
          }
          target.title = title
          if (raw.goal != null) target.goal = String(raw.goal)
          if (Array.isArray(raw.beats)) target.beats = raw.beats.map(String)
          if (raw.summary != null) target.summary = String(raw.summary)
          if (raw.expectedChapters != null) target.expectedChapters = Number(raw.expectedChapters) || 0
          if (raw.targetWords != null) target.targetWords = Number(raw.targetWords) || 0
          if (raw.status) target.status = ['planned', 'active', 'done'].includes(raw.status) ? raw.status : 'active'
          if (raw.styleAnchor != null) target.styleAnchor = Number(raw.styleAnchor) || 0
          arcTouched += 1
        }

        let partsTouched = 0
        // 部里挂的卷名对不上（或还没建）时，以前是被 `.filter(Boolean)` 一把滤掉：
        // 回执照样说「部 1 条」，可那个部一个卷都没装，L2 摘要层等于不存在。
        // 和下面章卡的 unresolvedArcs 是同一个毛病——都是"输入被吞掉、回执说成功"。
        const unresolvedPartArcs = new Set()
        for (const raw of parts) {
          const title = String((raw && raw.title) || '').trim()
          if (!title) continue
          let part = project.parts.find((p) => p.title === title)
          if (!part) {
            part = { id: nextId(project.parts, 'p'), title, arcs: [], summary: '', summaryFrozen: false, summaryAt: '' }
            project.parts.push(part)
          }
          if (Array.isArray(raw.arcs)) {
            part.arcs = raw.arcs
              .map((k) => {
                const key = String(k).trim()
                const arc = project.arcs.find((a) => a.id === key || a.title === key)
                if (arc) return arc.id
                if (key) unresolvedPartArcs.add(key)
                return ''
              })
              .filter(Boolean)
          }
          if (raw.summary != null && !part.summaryFrozen) part.summary = String(raw.summary)
          partsTouched += 1
        }

        const touched = []
        // 章卡写卷名（"卷一 山门"）而不是卷 id（a1）是极常见的手写习惯。
        // 以前原样存下来，于是这一章从"卷字数/卷摘要/风格漂移/卷进度"里全部掉出去——
        // 体检看着干净，其实是少看了一整卷。这里统一解析成 id，对不上的要报出来。
        const unresolvedArcs = new Set()
        for (const raw of chapters) {
          const no = Number(raw.no)
          if (!Number.isFinite(no) || no <= 0) continue
          const card = ensureCard(project, Math.round(no))
          if (raw.title != null) card.title = String(raw.title).trim() || card.title
          const arcKey = raw.arc != null ? raw.arc : raw.arcTitle
          if (arcKey != null) {
            const key = String(arcKey).trim()
            if (key) {
              const hit =
                project.arcs.find((a) => a.id === key) || project.arcs.find((a) => a.title === key)
              if (hit) card.arc = hit.id
              else {
                card.arc = key
                unresolvedArcs.add(key)
              }
            } else {
              card.arc = ''
            }
          }
          for (const key of ['goal', 'conflict', 'turn', 'ending', 'pov', 'place', 'time', 'summary']) {
            if (raw[key] != null) card[key] = String(raw[key])
          }
          if (Array.isArray(raw.characters)) card.characters = raw.characters.map(String)
          if (Array.isArray(raw.threads)) card.threads = raw.threads.map(String)
          // 这三个以前只在面板的 markdown 通道（applyOutline）里生效，JSON 通道漏掉了；
          // schema 早就写了 scenes / banned，所以这里补上，不然"填了没反应"。
          if (raw.scenes != null) {
            card.scenes = Array.isArray(raw.scenes) ? raw.scenes.map(String).filter(Boolean) : String(raw.scenes).split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean)
          }
          if (raw.banned != null) {
            card.banned = Array.isArray(raw.banned) ? raw.banned.map(String).filter(Boolean) : String(raw.banned).split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean)
          }
          // 发刀声明：没给就不动（改标题不该把刀卡抹掉）
          if (raw.knife != null) {
            const kn = normalizeKnife(raw.knife)
            if (kn) card.knife = kn
          }
          // 公文声明：同上
          if (raw.doc != null) {
            const dc = normalizeDoc(raw.doc)
            if (dc) card.doc = dc
          }
          // 爽点声明：同上（这是同一类坑——schema 里写了、JSON 通道漏了，就是"填了没反应"）
          if (raw.shuang != null) {
            const sh = normalizeShuang(raw.shuang)
            if (sh) card.shuang = sh
          }
          if (raw.targetWords != null) card.targetWords = Number(raw.targetWords) || 0
          // 状态：以前这里是一个 `includes(['planned','draft','revised','final'])` 的静默过滤，
          // 两件事因此坏了：① `cut`（废弃）根本写不进去——用户把一章标成废弃，回执说
          // 「章卡 N 张」更新了，盘上一次都没变，那张卡照样占着进度和统计；
          // ② 拼错（`status:'done'`、`'待写'`）也是静默忽略，同样是"填了没反应"。
          // 现在只认五个合法值（含 cut 与中文写法），写错就报错并列出能写的。
          if (raw.status != null && raw.status !== '') {
            const asked = String(raw.status).trim()
            const st = CHAPTER_STATUS_ALIAS[asked] || asked
            if (!CHAPTER_STATUSES.includes(st)) {
              throw new Error(`第 ${raw.no} 章的 status「${asked}」不认得。能写的是：${CHAPTER_STATUSES.join(' / ')}（或 待写 / 草稿 / 修订 / 定稿 / 废弃）。没写进去任何东西。`)
            }
            card.status = st
          }
          // 章卡上挂了伏笔，说明这章要碰它：没标过埋设章的就以本章为埋设章
          for (const id of card.threads) {
            const thread = project.threads.find((t) => t.id === id || t.title === id)
            if (thread && !thread.plantedAt) thread.plantedAt = card.no
          }
          touched.push(card.no)
        }

        const removeSkipped = []
        const removeMissing = []
        let removeDone = 0
        if (removeAsked.length) {
          // "删了几张"必须照**盘上真的少了几张**算，不能照请求里写了几个章号算：
          // 以前是 `remove.length - removeSkipped.length`，于是删一个根本不存在的
          // 章号（手滑多打一位）也得到「删除 1 章卡」，而卡一张没动。
          const existed = new Set(project.chapters.map((c) => c.no))
          for (const no of removeAsked) if (!existed.has(no)) removeMissing.push(no)
          const before = project.chapters.length
          project.chapters = project.chapters.filter((c) => {
            if (!removeAsked.includes(c.no)) return true
            // 有正文的章卡不许删：删了卡，磁盘上的正文就成了没人认领的孤儿。
            // 以前这里是静默跳过，回执照样说"删除 N 章卡"。
            if (c.words > 0) {
              removeSkipped.push(c.no)
              return true
            }
            return false
          })
          removeDone = before - project.chapters.length
        }

        project.chapters.sort((a, b) => a.no - b.no)
        project.log.push({ at: new Date().toISOString(), act: 'outline', arcs: arcTouched, parts: partsTouched, chapters: touched.length })
        if (project.log.length > 200) project.log = project.log.slice(-200)
        saveProject(item.dir, project)

        if (!arcs.length && !chapters.length && !parts.length && !removeAsked.length) {
          return renderOutline(project, { from: args?.from, to: args?.to, limit: args?.limit, dir: item.dir })
        }
        return [
          `# 大纲已更新：《${project.title}》`,
          '',
          [
            `- 卷 ${arcTouched} 条 · 部 ${partsTouched} 条 · 章卡 ${touched.length} 张${removeAsked.length ? ` · 删除 ${removeDone} 章卡` : ''}`,
            unresolvedArcs.size
              ? `- ⚠ 有 ${unresolvedArcs.size} 个卷名对不上已登记的卷：${[...unresolvedArcs].join('、')}。挂在这些卷下的章不会进卷字数、卷进度和风格漂移——先用本工具把卷建出来，或者直接写卷 id。`
              : '',
            unresolvedPartArcs.size
              ? `- ⚠ 部里有 ${unresolvedPartArcs.size} 个卷名对不上已登记的卷：${[...unresolvedPartArcs].join('、')}。这些卷没被挂进部里——先建卷，或者直接写卷 id。`
              : '',
            removeSkipped.length
              ? `- 第 ${removeSkipped.join('、')} 章有正文，卡没删（删了正文就成孤儿）。要删先把正文清掉，或者把状态改成 cut。`
              : '',
            removeMissing.length
              ? `- 第 ${removeMissing.join('、')} 章本来就没有卡（这一号没删到任何东西）——先看一眼章号是不是写错了。`
              : '',
            `- 现在共有：卷 ${project.arcs.length} · 部 ${project.parts.length} · 章卡 ${project.chapters.length}（待写 ${project.chapters.filter((c) => c.status === 'planned' && !c.words).length}）`,
            convOutline.changes.length ? `- 化名（落盘前已转化 ${convOutline.changes.length} 处：${summarizeChanges(convOutline.changes)}）` : '',
            '- 卷与章卡见下；只看某一批用 `novel_outline({ from, to })`，只看"写到哪了"用 `novel_status`。',
          ]
            .filter(Boolean)
            .join('\n'),
          '',
          // 写回执只带回一段摘要，不回全表：380 章的书，全表是 6.7 万字符，
          // 而自动推进每拆一次卡都会调这个工具——那不是回执，是往上下文里灌整本书。
          renderOutline(project, { limit: 40, tail: true, dir: item.dir }),
        ].join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelPlan = {
    name: 'novel_plan',
    description:
      '全书字数规划：把目标字数拆成「卷 → 章 → 每章字数」，写进项目并核对是否对得上。之后 novel_status 会拿实际字数逐卷对计划，novel_audit 会报卷字数偏离。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        targetWords: { type: 'number', description: '全书目标字数；省略则沿用现值' },
        chapterWords: { type: 'number', description: `单章基准字数；省略则沿用现值（下限写死 ${MIN_CHAPTER_WORDS}）` },
        arcs: {
          type: 'array',
          description: '每卷的计划：按 id 或 title 匹配已有卷，没有就新建',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              goal: { type: 'string' },
              chapters: { type: 'number', description: '这一卷计划写多少章' },
              wordsPerChapter: { type: 'number', description: '这一卷单章字数；省略就用全书基准' },
              targetWords: { type: 'number', description: '直接给卷字数（与 chapters 二选一）' },
            },
            required: ['title'],
            additionalProperties: true,
          },
        },
        commit: { type: 'boolean', description: '默认 true 写入项目；false 只试算不落盘' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const targetWords = Number(args?.targetWords) || project.targetWords
        const chapterWords = clampChapterWords(Number(args?.chapterWords) || project.chapterWords)
        const commit = args?.commit !== false
        const rows = []
        let plannedWords = 0
        let plannedChapters = 0

        for (const raw of Array.isArray(args?.arcs) ? args.arcs : []) {
          const title = String((raw && raw.title) || '').trim()
          if (!title) continue
          let arc = raw.id ? project.arcs.find((a) => a.id === raw.id) : null
          if (!arc) arc = project.arcs.find((a) => a.title === title)
          if (!arc) {
            arc = {
              id: nextId(project.arcs, 'a'),
              title,
              goal: String(raw.goal || ''),
              beats: [],
              summary: '',
              status: 'planned',
              expectedChapters: 0,
              targetWords: 0,
            }
            if (commit) project.arcs.push(arc)
          }
          const chapters = Number(raw.chapters) || arc.expectedChapters || 0
          const wpc = Number(raw.wordsPerChapter) || chapterWords
          const words = Number(raw.targetWords) || (chapters ? chapters * wpc : arc.targetWords || 0)
          if (commit) {
            if (raw.goal != null) arc.goal = String(raw.goal)
            if (chapters) arc.expectedChapters = Math.round(chapters)
            if (words) arc.targetWords = Math.round(words)
          }
          plannedWords += words
          plannedChapters += chapters
          const actual = project.chapters
            .filter((c) => c.arc === arc.id && c.status !== 'cut')
            .reduce((sum, c) => sum + (c.words || 0), 0)
          rows.push({ arc, chapters, wpc, words, actual })
        }

        if (!rows.length) {
          // 没给计划就按现有的卷摊一遍，方便先看个大概
          for (const arc of project.arcs) {
            const actual = project.chapters
              .filter((c) => c.arc === arc.id && c.status !== 'cut')
              .reduce((sum, c) => sum + (c.words || 0), 0)
            plannedWords += arc.targetWords || 0
            plannedChapters += arc.expectedChapters || 0
            rows.push({ arc, chapters: arc.expectedChapters || 0, wpc: chapterWords, words: arc.targetWords || 0, actual })
          }
        }

        if (commit) {
          project.targetWords = targetWords
          project.chapterWords = chapterWords
          saveProject(item.dir, project)
        }

        const out = [`# 《${project.title}》字数规划`, '']
        out.push(`- 全书目标：${fmtWords(targetWords)} · 每章基准 ${chapterWords} 字`)
        if (!rows.length) {
          out.push('- 还没有卷。先用 novel_outline 建卷，或者把 arcs 传给本工具一并建。')
          return out.join('\n')
        }
        out.push('')
        out.push('| 卷 | 计划章数 | 每章 | 计划字数 | 已写 | 完成度 |')
        out.push('| --- | --- | --- | --- | --- | --- |')
        for (const row of rows) {
          const pct = row.words ? Math.min(100, Math.round((row.actual / row.words) * 100)) : 0
          out.push(
            `| ${row.arc.title} | ${row.chapters || '—'} | ${row.wpc || '—'} | ${fmtWords(row.words)} | ${fmtWords(row.actual)} | ${row.words ? `${pct}%` : '—'} |`,
          )
        }
        out.push('')
        out.push(`- 计划合计：**${plannedChapters} 章 / ${fmtWords(plannedWords)}**`)
        if (plannedWords && targetWords) {
          const diff = plannedWords - targetWords
          const ratio = Math.round((diff / targetWords) * 100)
          if (Math.abs(ratio) >= 10) {
            out.push(
              `- ⚠ 与全书目标差 ${diff > 0 ? '+' : ''}${fmtWords(Math.abs(diff))}（${ratio > 0 ? '+' : ''}${ratio}%）：${diff > 0 ? '计划超了，删卷或降目标' : '计划不够，加卷或提高每章字数'}`,
            )
          } else {
            out.push(`- 与全书目标差 ${ratio > 0 ? '+' : ''}${ratio}%，对得上。`)
          }
        }
        out.push('')
        out.push(
          '接下来：novel_outline 把每卷拆成章卡（或直接写），每章写完 novel_write 会自动累计字数；novel_status 里能看到「已写 / 计划」逐卷对照。',
        )
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelContext = {
    name: 'novel_context',
    description:
      '装配某一章的写作上下文包（默认下一章待写章）：硬约束、本章卡、上一章摘要与结尾原文、近章摘要、当前卷、在场人物、到期伏笔、相关事实，按 budget 字符预算分层裁剪。长篇能接着写靠它，不靠记忆。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        chapter: { type: 'number', description: '章号；省略则取下一章待写章' },
        budget: { type: 'number', description: '上下文字符预算，默认 12000（约 8–10k token），上限 60000' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const pack = buildContext(item.project, item.dir, {
          chapter: args?.chapter,
          budget: args?.budget,
          strictCard: Boolean(settingsOf(config).gate.strictCard),
        })
        const ready = checkReadiness(item.project, settingsOf(config).readiness)
        const firstRun = !item.project.chapters.some((c) => c.words > 0)
        if (!ready.ready && firstRun) {
          return [
            renderChecklist(ready, '开书清单没做完 —— 先把这些补上再写正文'),
            '',
            '> 这本书还一个字都没写。按上面缺的项补：构想 / 人物 / 关系 / 大纲字数，然后重新调 novel_context。',
            '',
            '---',
            '',
            pack.text,
          ].join('\n')
        }
        return pack.text
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelWrite = {
    name: 'novel_write',
    description:
      '落盘一章：正文写进 chapters/，同步字数、状态、摘要与新事实，并回写大纲/设定镜像。summary 和 facts 是后文的记忆锚点，别省——省下的几十个字，后面要用几十章来找。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        chapter: { type: 'number', description: '章号；省略则取下一章待写章' },
        text: { type: 'string', description: '本章正文（不要带章名标题行，段落用空行分隔）' },
        summary: { type: 'string', description: '120–200 字摘要：谁做了什么、结果与代价、留下什么线索。不写感受。' },
        force: {
          type: 'boolean',
          description: '内容门禁拦下时仍然落盘。force 不会让问题消失——它只是让这次落盘进体检，而不是被挡住',
        },
        facts: {
          type: 'array',
          items: { type: 'string' },
          description: '本章新产生的既成事实，一句一条（快写形式：伤/物/位置/知情/关系）。要记 who 和失效章就用 ledger。',
        },
        ledger: {
          // 三块的键名由键名闸说（strayNestedKeys 读**没折过**的 LEDGER_SECTION_SCHEMA），
          // 线上这份只留一张字段表和"必填键"——见 wireSchema 上面的说明。
          ...wireSchema({ type: 'object', properties: LEDGER_SECTION_SCHEMA.properties }, 2),
          additionalProperties: true,
          description:
            '结构化台账（推荐）：同一章一次写全，后文才查得到。三块——'
            + 'states [{who*, text*, kind state|knowledge|relation, until 到第几章失效}] 角色状态：谁、在哪、伤哪、知道什么、和谁的关系变了；'
            + 'items [{name*, holder, bounds, note}] 道具：一件东西从这一章起在谁手上（holder 空字符串=丢失/销毁；bounds 是能力边界：能做什么、绝不能做什么）；'
            + 'timeline [{when*, order, note}] 时间锚：这一章发生在什么时候（order 是可比较的时序数，如第 41 天；夹一段回叙不算倒流，在 note 里写「回叙」）',
        },
        resolves: {
          type: 'array',
          items: { type: 'string' },
          description: '本章回收掉的伏笔（thread 的 id 或标题）。填了就会自动标成已回收、记下回收章，并写进填坑台账',
        },
        status: { type: 'string', enum: ['draft', 'revised', 'final'], description: '默认 draft；作者认可了再写 final' },
        title: { type: 'string', description: '章名；给了就更新（会同步文件名）' },
        mode: { type: 'string', enum: ['replace', 'append'], description: 'replace 覆盖（默认），append 追加到已有正文后' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const text = String(args?.text || '')
        if (!text.trim()) throw new Error('text 是空的：先把这一章的正文写出来')

        // 台账键名先查，再动正文：错的时候一个字都不该落盘。
        // 以前 ledger: { states: [{ wh: '张三', text: '…' }] } 会一路走到底——
        // 正文照写、回执「已落盘」，而 wh 拼错的 who 让这条状态记不到人名上。
        // 白名单从 LEDGER_SECTION_SCHEMA 读（= lib/ledger.js 的字段表）。
        if (args?.ledger != null) {
          if (Array.isArray(args.ledger) || typeof args.ledger !== 'object') {
            throw new Error('ledger 要写成对象（{ states: [...], items: [...], timeline: [...] }）（没写进去任何东西）')
          }
          const ledgerKeys = Object.keys(LEDGER_SECTION_SCHEMA.properties)
          const strayLedger = strayNestedKeys(LEDGER_SECTION_SCHEMA, args.ledger, ledgerKeys, 'ledger')
          const topMsg = strayKeysMessage(args.ledger, ledgerKeys, 'ledger')
          if (topMsg) {
            // facts 是顶层的快写形态（字符串），塞进 ledger 里不会被读——点一句比只说"不认识"有用
            const hint = unknownKeys(args.ledger, ledgerKeys).includes('facts')
              ? '。快写形态的事实用顶层的 facts（字符串数组）；ledger.states 收的是对象'
              : ''
            strayLedger.push(topMsg + hint)
          }
          if (strayLedger.length) throw new Error(`${strayLedger.join('；')}（没写进去任何东西）`)
        }

        // 枚举先拦：mode/status 决定"覆盖还是追加"「写成什么状态」，拼错一个字母就是
        // 整章被顶掉或者状态没写上，而回执照样像成功。必须在碰任何文件之前。
        requireEnum(novelWrite, 'mode', args?.mode, 'mode')
        requireEnum(novelWrite, 'status', args?.status, 'status')

        // 写盘这一条路不许用"标题包含"兜底：没有第 12 章、只有「第112章」时，
        // 兜底会把"写第 12 章"落到第 112 章上，覆盖掉一整章正文。
        //
        // 也别再"算不出来就落到待写章"那次兜底：`Math.round(Number(x)) || nextChapterNo()`
        // 的右半边正是**最常被写的那一章**。实测 chapter = 0 / -2 / 1.7 / "abc" /
        // "第1章~第2章" 五种写法全部静默写进了第 2 章，把原来 2100 字的正文顶成
        // 新写的几十个字，回执只说「已落盘：第 2 章」。章号给了就必须落在正整数上。
        let card = null
        if (args?.chapter != null) {
          const no = chapterNoStrict(args.chapter)
          if (!no) {
            throw new Error(
              `chapter 给的是 ${JSON.stringify(args.chapter)}，解析不出一个正文章号（没写进去任何东西）。` +
                '写正整数（12 / "12" / "第12章"）；不填就是"接着待写的那一章"。',
            )
          }
          // 只按章号找，**不走 chapterByIdOrNo 的模糊路径**：它内部会用 singleNumber 兜底，
          // 而 singleNumber('-2') 得到的是 2（负号被忽略）——那正是这次要修的 bug。
          // 把严判据放在它前面，两个数就不可能在这一点上打架。
          card = chapterByIdOrNo(project, no, { fuzzy: false }) || ensureCard(project, no)
        }
        if (!card) card = pendingChapter(project) || ensureCard(project, nextChapterNo(project))
        if (args?.title) card.title = String(args.title).trim() || card.title
        // 新章没标卷就继承前一章的卷。不继承的话，这一章会从"卷字数/卷摘要/风格漂移"
        // 所有按卷的检查里悄悄掉出去——体检看着干净，其实少看了一整卷。
        if (!card.arc) {
          const withArc = [...project.chapters]
            .filter((c) => c.no < card.no && c.arc)
            .sort((a, b) => b.no - a.no)[0]
          if (withArc) card.arc = withArc.arc
        }

        let body = text
        let overwrote = null
        let appended = null
        if (args?.mode === 'append') {
          const old = readChapterText(item.dir, card, { strict: true })
          if (old.trim()) {
            body = `${old.trim()}\n\n${text.trim()}`
            // 追加看着"不删旧字"，可它同样会把这一章的正文变成另一份东西：
            // 截断式重写（只想改后半段，手上只有新写的那一段）、或者本来想覆盖却写成
            // append，旧版都找不回来。replace 分支一直有备份，append 没有——那是漏洞，
            // 不是设计。备份照旧落在内容门禁之前：门禁拦下时，旧版已经在磁盘上了。
            appended = { words: countWords(old), backup: keepOldChapter(item.dir, card, old) }
          }
        } else {
          // 默认 mode 是 replace。这一章要是有正文、而且这次写的不一样，
          // 先留一份旧版再覆盖：稿子没有 git 兜底，一次手滑就是永久损失。
          const old = readChapterText(item.dir, card, { strict: true })
          if (old.trim() && old.trim() !== text.trim()) {
            overwrote = {
              words: old.trim() ? countWords(old) : 0,
              backup: keepOldChapter(item.dir, card, old),
              auto: args?.chapter == null,
            }
          }
        }
        // 内容门禁：命中即拦（除非显式 force）。
        // 拦的是"这段根本不该落盘"——占位符、模型自我介绍、整段重复、隐藏角色泄底。
        // 它和"硬下限"不是一回事：下限是写得不够，这里是写错了。
        // 自动推进模式下 force 不生效：没有人在旁边看过，就没有人能替它说"这次算了"。
        const autoOn = autoModeOn(getAuto, item.project.slug)
        const gate = contentGate(item.project, card, body)
        if (!gate.ok && (!args?.force || autoOn)) {
          return fail(
            new Error(
              `内容门禁拦下（第${card.no}章）：${gate.blocking.map((b) => b.message).join('；')}。` +
                (autoOn
                  ? '\n自动推进模式下不接受 force：门禁拦下的东西没有人看过，改掉再落盘。'
                  : '\n改掉再落盘；如果确实要保留，传 force:true——force 不会让问题消失，只会让它进体检。'),
            ),
          )
        }

        // 自动推进：硬下限在落盘前就卡住，不是写完只给一句警告。
        // 有人看着的时候"先落盘再看体检"是合理的；没人看着的时候，落下去的每个字
        // 都会变成后面几章的既有事实。
        if (autoOn) {
          const wordsNow = countWords(body)
          if (wordsNow < MIN_CHAPTER_WORDS) {
            return fail(
              new Error(
                `自动推进：这一章 ${wordsNow} 字，比硬下限 ${MIN_CHAPTER_WORDS} 少 ${MIN_CHAPTER_WORDS - wordsNow} 字，没有落盘。` +
                  '\n补的方式是加一场戏、或者把跳过的过程展开，不是加形容词。',
              ),
            )
          }
        }

        const written = writeChapterText(item.dir, card, body)
        card.status = args?.status && ['draft', 'revised', 'final'].includes(args.status) ? args.status : card.status === 'planned' ? 'draft' : card.status
        if (args?.summary) card.summary = String(args.summary).trim()
        // 字数/状态写在卡上，索引里才有得看
        card.words = written.words
        // 写入日志：只记时间/章号/字数，给"空转"和"会话疲劳"两条判据用。
        // 不记正文——这个日志不是第二份书稿，也不该成为泄漏面。
        project.writes = [...(project.writes || []), { at: new Date().toISOString(), chapter: card.no, words: written.words, status: card.status }].slice(-400)

        // 人物出场：正文里出现过名字就更新 lastChapter，体检的"人物消失"靠它。
        // 单字名要先过词边界（「遥远」「遥控器」不算她出场），所以按需给正文分一次词。
        const needSolo = project.characters.some((c) => [...String(c.name || '').trim()].length === 1)
        const soloTokens = needSolo ? soloTokensOf(body) : null
        for (const character of project.characters) {
          if (!characterSeen(body, character.name, soloTokens)) continue
          // 重写旧章不许把 lastChapter 打回去：以前是直接赋值，重写第 1 章之后这个人的
          // "上次露面"就退回第 1 章，体检立刻报「49 章没露面」——而他一章都没缺。
          // firstChapter 同理取最小：先写第 20 章再补第 1 章，首次出场是第 1 章。
          character.lastChapter = Math.max(Number(character.lastChapter) || 0, card.no)
          const first = Number(character.firstChapter) || 0
          character.firstChapter = first ? Math.min(first, card.no) : card.no
        }

        const ledgerInput = args?.ledger && typeof args.ledger === 'object' ? args.ledger : {}
        const counts = applyLedgerPatch(
          project,
          {
            facts: [...(Array.isArray(args?.facts) ? args.facts : []), ...(Array.isArray(ledgerInput.states) ? ledgerInput.states : [])],
            items: ledgerInput.items,
            timeline: ledgerInput.timeline,
          },
          card.no,
        )

        // 章卡上挂了伏笔：以本章为埋设章（如果之前没标），并记下"最后一次被碰到"
        for (const id of card.threads || []) {
          const thread = project.threads.find((t) => t.id === id || t.title === id)
          if (!thread) continue
          if (!thread.plantedAt) thread.plantedAt = card.no
          thread.lastTouched = card.no
        }

        // 本章回收的线：直接结账，别让人事后翻半天。
        // 但"哪条线"必须认准：以前是 `t.title.includes(needle)` 取第一条命中，
        // 传一个「刀」字就会把第一条带"刀"的线标成已回收——而那是**台账**，
        // 结错账比不结账糟得多，后面的对账全跟着错。
        const resolved = []
        const unresolved = []
        for (const key of Array.isArray(args?.resolves) ? args.resolves : []) {
          const needle = String(key || '').trim()
          if (!needle) continue
          const exact = project.threads.filter((t) => t.id === needle || t.title === needle)
          const loose = exact.length ? exact : project.threads.filter((t) => String(t.title || '').includes(needle))
          if (!loose.length) {
            unresolved.push(`「${needle}」对不上任何一条线`)
            continue
          }
          if (loose.length > 1) {
            unresolved.push(`「${needle}」对得上 ${loose.length} 条（${loose.map((t) => `${t.id} ${t.title}`).join('、')}），没结账——写全名或用 id`)
            continue
          }
          const thread = loose[0]
          thread.status = 'paid'
          thread.payoffAt = card.no
          thread.lastTouched = card.no
          if (!thread.payoff) thread.payoff = `第${card.no}章回收`
          resolved.push(thread)
        }

        project.log.push({ at: new Date().toISOString(), act: 'write', chapter: card.no, words: card.words })
        if (project.log.length > 200) project.log = project.log.slice(-200)
        saveProject(item.dir, project)

        const target = clampChapterWords(card.targetWords || project.chapterWords)
        const dev = target ? Math.round(((card.words - target) / target) * 100) : 0
        const shortBy = MIN_CHAPTER_WORDS - card.words
        const open = project.threads.filter((t) => t.status === 'open')
        const overdue = open.filter((t) => t.dueBy && t.dueBy < card.no)
        const dueSoon = open.filter((t) => t.dueBy && t.dueBy >= card.no && t.dueBy - card.no <= 3)
        const missingSummary = project.chapters.filter((c) => c.words > 0 && !c.summary)

        const out = [
          `# 已落盘：第 ${card.no} 章 ${card.title}`,
          '',
          `- 字数：${card.words.toLocaleString('zh-CN')}（目标 ${target}，${dev > 0 ? '+' : ''}${dev}%）`,
          shortBy > 0
            ? `- ⚠ **没到硬下限**：${card.words} 字，比 ${MIN_CHAPTER_WORDS} 少 ${shortBy} 字。这一章不合格，补足再标定稿——补的方式是加一场戏或把跳过的过程展开，不是加形容词。`
            : `- 硬下限：${MIN_CHAPTER_WORDS} 字 —— 已达标（多 ${card.words - MIN_CHAPTER_WORDS} 字）`,
          `- 状态：${STATUS_WORD[card.status] || card.status}`,
          `- 文件：\`${path.join(item.dir, written.rel)}\``,
          `- 摘要：${card.summary ? `已记（${card.summary.length} 字）` : '⚠ 没给 summary —— 后文会在这里断记忆，补上再往下写'}`,
        ]
        if (overwrote) {
          out.push(
            `- ⚠ 覆盖了原有 ${overwrote.words} 字正文，旧版留在 \`${overwrote.backup || '（留副本失败，没写成）'}\`` +
              `${overwrote.auto ? `。注意：这次没给 chapter，接的是"待写的那一章"，正好就是它——要接着往下写就显式给 chapter，要续写本章用 mode:"append"` : ''}`,
          )
        }
        if (appended) {
          // 明确写出"旧版存了几字、存到哪"：append 的回执原来只有总字数，
          // 读的人没法判断这次是先有 3000 字再添 800，还是从 0 加到 800。
          out.push(
            `- 追加：原有 ${appended.words} 字，旧版留在 \`${appended.backup || '（留副本失败，没写成）'}\``,
          )
        }
        const line = ledgerLine(counts, card.no)
        if (line) out.push(line)
        if (counts.facts + counts.items + counts.timeline > 0) {
          if (card.status === 'final') {
            out.push(`- 台账状态：这一章是定稿，上面这些条目已经入账，后文装配上下文时会被带走。`)
          } else {
            out.push(`- 台账状态：⚠ 这一章还是${STATUS_WORD[card.status] || card.status}，条目在**隔离区**——不会进后文上下文。核对无误后标成 final 才生效。`)
          }
        }
        if (resolved.length) out.push(`- 已回收的线：${resolved.map((t) => `${t.title}（${t.id}）`).join('、')}`)
        if (unresolved.length) {
          out.push('')
          out.push('## 没结账的线')
          out.push('')
          for (const why of unresolved) out.push(`- ${why}`)
          out.push('')
          out.push('> 结错账比不结账糟：台账里一条线的状态错了，后面每一次对账都跟着错。用 `novel_bible` 把状态改成 paid，或者写全标题再试。')
        }
        if (overdue.length) out.push(`- ⚠ 逾期未收：${overdue.map((t) => `${t.title}（原定第${t.dueBy}章）`).join('、')}`)
        if (dueSoon.length) out.push(`- 三章内该收：${dueSoon.map((t) => `${t.title}（第${t.dueBy}章）`).join('、')}`)
        if (missingSummary.length > 1) out.push(`- ⚠ 全书有 ${missingSummary.length} 章缺摘要：${missingSummary.slice(0, 5).map((c) => `第${c.no}章`).join('、')}…`)
        out.push('')
        out.push('## 下一步')
        out.push('')
        out.push(nextSteps(project))
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelLedger = {
    name: 'novel_ledger',
    description:
      '四张台账（角色状态/道具/时间线/伏笔）的读写。不给 patch 就返回截至某章的台账快照 + 可判定冲突；给了 patch 就追加条目。**只有定稿章产生的条目才算数**，草稿章的进隔离区。写到几十万字之后，这本账比任何摘要都靠得住——它不随正文变长。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        chapter: { type: 'number', description: '快照到第几章；写条目时用作出生章，默认下一章待写章' },
        who: { type: 'array', items: { type: 'string' }, description: '只读模式：只看这几个人' },
        patch: wireSchema(LEDGER_PATCH_SCHEMA, 2),
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        // 数组也会被 typeof 认成 object：`patch: [{ who: '张三', text: '…' }]` 以前会一路
        // 走到「台账已写入」而一条都没进账（unknownKeys 对数组返回空，applyLedgerPatch
        // 遍历 patch.states 拿到 undefined）。和 novel_bible 的 patch 闸是同一条理由。
        const patchInput = args?.patch
        if (patchInput != null && (typeof patchInput !== 'object' || Array.isArray(patchInput))) {
          throw new Error(
            `patch 要写成对象（{ states: [...], items: [...], timeline: [...] }），现在拿到的是${valueKind(patchInput)}（没写进去任何东西）`,
          )
        }
        const patch = patchInput || null
        if (patch) {
          const stray = unknownKeys(patch, LEDGER_PATCH_KEYS)
          if (stray.length) {
            // states 就是 facts：写 facts 是老书/别的工具的写法，这里点一句，免得人以为台账不收这一块
            const hint = stray.includes('facts') ? '。角色状态就写在 states 里（novel_bible 的 patch.facts 是同一个东西）' : ''
            throw new Error(
              `patch 里有不认识的字段：${stray.join('、')}。能写的是：${LEDGER_PATCH_KEYS.join('、')}（没写进去任何东西）${hint}`,
            )
          }
          // 再往下一层：states[0].txt（拼错 text）、items[0].holdr、timeline[0].whn 以前全都静默，
          // 回执「台账已写入」而条目一条也没进账。白名单从 LEDGER_PATCH_SCHEMA 读。
          // 形状错排在前面：`states: { who: … }`（忘了方括号）会让下面那条键名闸整个空转。
          const strayShapes = [
            ...strayNotArrays(['states', 'items', 'timeline'], patch),
            ...strayStringRows(['states', 'items', 'timeline'], patch),
          ]
          if (strayShapes.length) {
            throw new Error(`${strayShapes.join('；')}（没写进去任何东西）`)
          }
          const strayInner = strayNestedKeys(LEDGER_PATCH_SCHEMA, patch, ['states', 'items', 'timeline'])
          if (strayInner.length) {
            throw new Error(`${strayInner.join('；')}（没写进去任何东西）`)
          }
          // remove 底下也是同一类坑：remove.state（少一个 s）会一条都删不掉，回执却说"台账已写入"。
          const removeKeys = nestedKeys(LEDGER_PATCH_SCHEMA, 'remove')
          if (patch.remove != null && (Array.isArray(patch.remove) || typeof patch.remove !== 'object')) {
            throw new Error(
              `remove 要写成对象（{ states: ['…'], items: ['断刀'] }），现在拿到的是${valueKind(patch.remove)}。`
              + `这一层能写的键：${removeKeys.join('、')}（没写进去任何东西）。删人物/伏笔/世界规则用 novel_bible 的 patch.remove`,
            )
          }
          const strayRemove = unknownKeys(patch.remove, removeKeys)
          if (strayRemove.length) {
            throw new Error(
              `remove 里有不认识的字段：${strayRemove.join('、')}。这一层能写的键：${removeKeys.join('、')}` +
                '（没写进去任何东西）。删人物/伏笔/世界规则用 novel_bible 的 patch.remove',
            )
          }
        }
        const at = Number(args?.chapter) > 0 ? Math.round(Number(args.chapter)) : nextChapterNo(project)
        const lines = []
        if (patch) {
          const removed = removeLedgerEntries(project, patch.remove)
          const counts = applyLedgerPatch(project, patch, at)
          project.log.push({ at: new Date().toISOString(), act: 'ledger', detail: counts, removed })
          if (project.log.length > 200) project.log = project.log.slice(-200)
          saveProject(item.dir, project)
          const line = ledgerLine(counts, at)
          lines.push(`# 台账已写入：《${project.title}》`, '')
          // 这句话以前只有"写"的口径。用户做的是"删"的时候，它会把"名字对不上"
          // 说成"重复了"，把人指去检查重复。
          const askedRemove = ['items', 'states', 'timeline'].reduce(
            (sum, key) => sum + (Array.isArray(patch.remove && patch.remove[key]) ? patch.remove[key].length : 0),
            0,
          )
          lines.push(
            line ||
              (askedRemove
                ? `- 没有删到任何条目：remove 里给的 ${askedRemove} 个名字在台账里都对不上（名字要一模一样，多一个空格也算不一样）。`
                : '- 没有写入任何条目（输入为空，或者全部和已有条目重复）'),
          )
          if (removed.missing && removed.missing.length) {
            lines.push(
              `- ⚠ 这些没删到：${removed.missing.slice(0, 8).join('、')}`
                + `${removed.missing.length > 8 ? ` 等 ${removed.missing.length} 项` : ''}`,
            )
          }
          const removedCount = removed.items + removed.states + removed.timeline
          if (removedCount) {
            lines.push(`- 删除：道具 ${removed.items} 条 · 状态 ${removed.states} 条 · 时间锚 ${removed.timeline} 条`)
            // 删了什么必须点名：只回"删了 3 条"，人没法判断删对没删对。
            for (const one of (removed.removed || []).slice(0, 10)) lines.push(`  - 删掉了 ${one}`)
            if ((removed.removed || []).length > 10) lines.push(`  - …还有 ${removed.removed.length - 10} 条`)
          }
          if (removed.ambiguous && removed.ambiguous.length) {
            lines.push('')
            lines.push('## 没删的')
            lines.push('')
            for (const why of removed.ambiguous) lines.push(`- ${why}`)
          }
          const committedCount = counts.created.filter((x) =>
            isCommitted(new Map(project.chapters.map((c) => [c.no, c.status])), x.entry.at, maxFinalChapter(project)),
          ).length
          const total = counts.created.length
          if (total) {
            lines.push(
              committedCount === total
                ? `- 已入账 ${committedCount} 条：这些都是定稿章产生的，后文装配上下文时会被带走。`
                : committedCount
                  ? `- 入账 ${committedCount} 条 · **隔离 ${total - committedCount} 条**（所在章还没定稿，标成 final 才生效）`
                  : `- **全部 ${total} 条在隔离区**：它们所在的章还不是定稿。核对无误、把章标成 final 之后才生效。`,
            )
          }
          lines.push('')
        }
        const body = renderLedger(project, { chapter: args?.chapter, who: args?.who })
        return [...lines, body].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelAnchor = {
    name: 'novel_anchor',
    description:
      '卷级风格锚定：把一卷的语言指纹（句长/短句率/对话比/套话密度/标点密度）跟这一卷的中位语感逐项比，给出 0–100 的漂移分。默认不取单章当基准——单章可能正好是特例（冷开场、视角切换），拿它当尺子会把后面所有章判成漂移；要用某一章当基准就显式 setAnchor。每卷开始时跑一次：百万字连载里，风格漂移比八股更隐蔽——单章都不八股，三十章之后气质就变了。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        arc: { type: 'string', description: '卷 id 或标题；省略则用最后写过的那一卷' },
        setAnchor: { type: 'number', description: '把这一卷的锚点钉死在第几章；传 0 拔掉钉子、回到卷内中位语感（省略则沿用当前设置）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const arcKey = String(args?.arc || '').trim()
        let arc = arcKey ? project.arcs.find((a) => a.id === arcKey || a.title === arcKey) : null
        // setAnchor 传 0 是"拔钉子"，不是"没传"——老书里已经钉死过的卷需要一条出路，
        // 否则新默认（卷内中位语感）永远轮不到它。用 null/undefined 区分"没说"和"说 0"。
        const hasAnchorArg = args?.setAnchor !== undefined && args?.setAnchor !== null && args?.setAnchor !== ''
        const setTo = hasAnchorArg ? Math.round(Number(args.setAnchor)) : 0
        let cleared = false
        if (hasAnchorArg) {
          if (setTo > 0) {
            const card = chapterByIdOrNo(project, setTo)
            if (!card) throw new Error(`没有第 ${setTo} 章`)
            if (!arc) arc = project.arcs.find((a) => a.id === card.arc)
            if (!arc) throw new Error(`第 ${setTo} 章没有归属的卷，先 novel_outline 给它标上 arc`)
            arc.styleAnchor = setTo
            project.log.push({ at: new Date().toISOString(), act: 'anchor', arc: arc.id, chapter: setTo })
            saveProject(item.dir, project)
          } else if (setTo === 0) {
            const targets = arc ? [arc] : project.arcs.filter((a) => Number(a.styleAnchor) > 0)
            if (targets.length) {
              for (const a of targets) a.styleAnchor = 0
              project.log.push({ at: new Date().toISOString(), act: 'anchor-auto', arc: targets.map((a) => a.id).join(',') })
              saveProject(item.dir, project)
              cleared = true
            }
          } else {
            throw new Error('setAnchor 只能是 0（拔钉子，回到卷内中位语感）或正整数的章号')
          }
        }
        const report = driftReport(project, item.dir, {
          arc: arc ? arc.id : arcKey,
          readText: (dir, card) => readChapterText(dir, card),
        })
        const head = cleared
          ? '锚点已拔掉，改回卷内中位语感。\n'
          : setTo > 0
            ? `锚点已钉在第 ${setTo} 章（${arc.title}）。\n`
            : ''
        return `${head}${renderDrift(project, report)}`
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelFreeze = {
    name: 'novel_freeze',
    description:
      '分层摘要冻结（L1 卷摘要 / L2 部摘要）。冻结之后就禁止被静默覆盖——改要显式 force。这是百万字与几十万字的真正差别：不能靠"一份不断被覆盖的前文摘要"撑到结尾。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        arcs: {
          type: 'array',
          description: '卷摘要：写定并冻结',
          items: {
            type: 'object',
            properties: {
              arc: { type: 'string', description: '卷 id 或标题' },
              summary: { type: 'string', description: '300–500 字：这一卷发生了什么、谁变了、留下什么' },
              force: { type: 'boolean', description: '已经冻结还要改写时才传 true' },
            },
            required: ['arc'],
            additionalProperties: true,
          },
        },
        parts: {
          type: 'array',
          description: '部（L2）：几个卷合成一层，写一份部摘要',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '如 第一部 · 锈带' },
              arcs: { type: 'array', items: { type: 'string' }, description: '包含哪些卷（id 或标题）' },
              summary: { type: 'string' },
              force: { type: 'boolean' },
            },
            required: ['title'],
            additionalProperties: true,
          },
        },
        unfreeze: {
          type: 'object',
          description: '解冻（显式操作）',
          properties: {
            arcs: { type: 'array', items: { type: 'string' } },
            parts: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const now = new Date().toISOString()
        const done = []
        const blocked = []
        // 卷名对不上就报错，不猜：以前这里是 `a.title.includes(key) || key.includes(a.title)`，
        // 传「山门血夜」会命中「卷一 山门血夜」和「卷二 山门血夜·下」里的第一个——
        // 于是可能把**另一卷**的摘要冻结掉，而冻结之后就不许静默覆盖了。
        const findArc = (key) => {
          const k = String(key || '').trim()
          if (!k) return null
          const exact = project.arcs.filter((a) => a.id === k || a.title === k)
          if (exact.length === 1) return exact[0]
          if (exact.length > 1) throw new Error(`卷 id「${k}」有 ${exact.length} 个（${exact.map((a) => a.title).join('、')}），先 novel_outline 把它们分开`)
          const loose = project.arcs.filter((a) => String(a.title || '').includes(k) || k.includes(String(a.title || '')))
          if (loose.length === 1) return loose[0]
          if (loose.length > 1) {
            throw new Error(`「${k}」对得上 ${loose.length} 个卷：${loose.map((a) => `${a.id} ${a.title}`).join('、')}。写全名或者用卷 id，别让它自己挑一个。`)
          }
          return null
        }

        for (const raw of Array.isArray(args?.arcs) ? args.arcs : []) {
          const arc = findArc(String((raw && (raw.arc || raw.title || raw.id)) || '').trim())
          if (!arc) {
            blocked.push(`找不到卷：${raw && (raw.arc || raw.title || raw.id)}`)
            continue
          }
          const summary = raw.summary != null ? String(raw.summary) : ''
          if (!summary && !arc.summary) {
            blocked.push(`${arc.title}：没有摘要可冻结`)
            continue
          }
          if (arc.summaryFrozen && summary && summary !== arc.summary && raw.force !== true) {
            blocked.push(`${arc.title}：已冻结，拒绝覆盖（要改就传 force: true，并想清楚为什么之前那份是错的）`)
            continue
          }
          if (summary) arc.summary = summary
          arc.summaryFrozen = true
          arc.summaryAt = now
          done.push({ level: 'L1', title: arc.title, words: arc.summary.length })
        }

        for (const raw of Array.isArray(args?.parts) ? args.parts : []) {
          const title = String((raw && raw.title) || '').trim()
          if (!title) continue
          let part = project.parts.find((p) => p.title === title)
          if (!part) {
            part = { id: nextId(project.parts, 'p'), title, arcs: [], summary: '', summaryFrozen: false, summaryAt: '' }
            project.parts.push(part)
          }
          if (Array.isArray(raw.arcs)) {
            const ids = raw.arcs
              .map((k) => {
                const arc = findArc(String(k).trim())
                return arc ? arc.id : ''
              })
              .filter(Boolean)
            if (ids.length) part.arcs = ids
          }
          const summary = raw.summary != null ? String(raw.summary) : ''
          if (part.summaryFrozen && summary && summary !== part.summary && raw.force !== true) {
            blocked.push(`部「${title}」：已冻结，拒绝覆盖（force: true 才能改）`)
            continue
          }
          if (summary) part.summary = summary
          if (summary || part.summary) {
            part.summaryFrozen = true
            part.summaryAt = now
            done.push({ level: 'L2', title, words: part.summary.length })
          }
        }

        for (const key of (args?.unfreeze && args.unfreeze.arcs) || []) {
          const arc = findArc(String(key).trim())
          if (!arc) {
            blocked.push(`解冻失败，找不到卷：${key}`)
            continue
          }
          arc.summaryFrozen = false
          done.push({ level: 'L1', title: `${arc.title}（已解冻）`, words: arc.summary.length })
        }
        for (const key of (args?.unfreeze && args.unfreeze.parts) || []) {
          const part = project.parts.find((p) => p.title === String(key).trim() || p.id === String(key).trim())
          if (!part) {
            blocked.push(`解冻失败，找不到部：${key}`)
            continue
          }
          part.summaryFrozen = false
          done.push({ level: 'L2', title: `${part.title}（已解冻）`, words: part.summary.length })
        }

        if (done.length || blocked.length) {
          project.log.push({ at: now, act: 'freeze', done: done.length, blocked: blocked.length })
          saveProject(item.dir, project)
        }

        const out = [`# 摘要冻结：《${project.title}》`, '']
        if (done.length) {
          out.push('| 层 | 名称 | 字数 | 状态 |', '| --- | --- | --- | --- |')
          for (const d of done) out.push(`| ${d.level} | ${d.title} | ${d.words} | 已冻结 |`)
        } else {
          out.push('这次没有冻结任何东西。')
        }
        if (blocked.length) {
          out.push('', '## 没做成', '')
          for (const b of blocked) out.push(`- ${b}`)
        }
        out.push('')
        out.push('## 分层摘要现状')
        out.push('')
        for (const arc of project.arcs) {
          const finals = project.chapters.filter((c) => c.arc === arc.id && c.status === 'final').length
          out.push(
            `- L1 ${arc.title}：${arc.summary ? `${arc.summary.length} 字` : '缺'}${arc.summaryFrozen ? '（冻结）' : '（未冻结）'}｜已定稿 ${finals} 章`,
          )
        }
        for (const part of project.parts) {
          out.push(`- L2 ${part.title}：${part.summary ? `${part.summary.length} 字` : '缺'}${part.summaryFrozen ? '（冻结）' : '（未冻结）'}｜含 ${part.arcs.length} 卷`)
        }
        out.push('')
        out.push('> 冻结的意义：后文引用的"前情"从此是稳定的。没冻结的摘要每改一次，之前几十章里所有基于它的判断都要重算——那正是百万字崩掉的起点。')
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelHandoff = {
    name: 'novel_handoff',
    description:
      '分工交接单：按环节（skeleton 骨架 / cards 章卡 / bio 小传 / calibrate 校准 / draft 执笔 / audit 对账 / dialogue 对话分层）生成一份可直接粘给对应模型的任务书——带这本书的真实输入切片、硬约束、回写命令和验收标准。dialogue 会先算出每个角色现在说多长（句均/最长/样本），再要求把句长拉开。换模型时不用重讲一遍规矩，也不会有"聊完了但项目里什么都没多"的环节。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        stage: {
          type: 'string',
          enum: STAGE_KEYS,
          description:
            '要交接的环节：skeleton=卷级骨架，cards=章卡，bio=人物小传，calibrate=人味校准，draft=执笔，audit=对账，dialogue=对话分层（只改对话，把每个角色的句长拉开）',
        },
        arc: { type: 'string', description: 'cards 环节用：哪一卷（id 或标题）；省略则挑还没排卡的那一卷' },
        character: { type: 'string', description: 'bio 环节用：写谁的小传；省略则挑第一个还没写 voice 的人' },
        target: { type: 'string', description: 'calibrate 环节用：bio:人名 / card:章号 / sample / 直接给原文' },
        chapter: { type: 'number', description: 'dialogue 环节用：改哪一章的对话；省略则取最后写过的那一章' },
        from: { type: 'number', description: 'cards 环节用：从第几章开始拆，默认接在这一卷最后一张卡后面' },
        count: { type: 'number', description: 'cards 环节用：这一次拆几张卡，默认 8，最多 20' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        return buildHandoff(item.project, { ...(args || {}), dir: item.dir })
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelReconcile = {
    name: 'novel_reconcile',
    description:
      '对账包。scope=full（默认）：台账 + 最近若干章摘要 + 冻结的卷摘要 + 12 条核验清单，交给长上下文的模型查**错**；scope=forward：拿下一卷的章卡去查**缺**——这一卷要用的东西，账上有没有。落成文件，正文不进包。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        scope: {
          type: 'string',
          enum: ['full', 'forward'],
          description: 'full=卷末对账（查错，默认）；forward=开卷前置对账（查缺）',
        },
        arc: { type: 'string', description: 'forward 用：哪一卷（id 或标题）；省略则挑正在写的那一卷' },
        recent: { type: 'number', description: 'full 模式：带最近多少章的摘要进包，默认 30' },
        out: { type: 'string', description: '输出路径；相对路径按书目录解析，默认 reconcile/<日期-时间>.md' },
        inline: { type: 'boolean', description: '把整包内容也直接返回（默认只回路径和清单，包本身留给对账模型读）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/(\d{8})(\d{4})/, '$1-$2')

        // ---- 前置对账：查这一卷缺什么，不查已写的哪里错 ----
        if (String(args?.scope || '') === 'forward') {
          const pack = buildForwardPack(project, { arc: args?.arc })
          const name = `forward-${safeName(pack.arc.title) || 'arc'}-${stamp}.md`
          const wanted = args?.out ? (path.isAbsolute(args.out) ? args.out : path.join(item.dir, args.out)) : path.join(item.dir, 'reconcile', name)
          // 落点检查：这个文件路径是调用方给的，而写进去的是**整份对账包**。
          // 不查的话 out:"novel.json" 就把这本书的索引换成了对账包——正文还在，
          // 章卡、台账、伏笔、进度全没了。
          const abs = assertExportTarget(config, item.dir, wanted, { allow: ['reconcile'] })
          fs.mkdirSync(path.dirname(abs), { recursive: true })
          fs.writeFileSync(abs, `${pack.text}\n`, 'utf8')
          const out = [
            `# 前置对账包已生成：《${project.title}》· ${pack.arc.title}`,
            '',
            `- 文件：\`${abs}\``,
            `- 这一卷：要出场 ${pack.cast} 人（**${pack.castGaps} 人没有状态记录**）· 要碰 ${pack.threads} 条线（**${pack.threadGaps} 条还没埋**）· 点名道具 ${pack.items} 件 · 待写卡 ${pack.planned} 张`,
            '',
            '## 开卷前必须补掉的缺口',
            '',
            pack.castGaps
              ? `- 人物状态：${pack.castGaps} 人没有已入账状态。用 \`novel_ledger({ patch: { states: [...] } })\` 补，别让执笔时现编。`
              : '- 人物状态：这一卷的出场人物都有记录。',
            pack.threadGaps
              ? `- 伏笔：${pack.threadGaps} 条还没埋。要么在本卷开头补埋设章，要么把线从章卡上摘掉。`
              : '- 伏笔：这一卷要碰的线都已埋。',
            '',
            '## 清单（包里已包含，这里复核一遍）',
            '',
            ...FORWARD_CHECKS.map((text, i) => `${i + 1}. ${text}`),
            '',
            '> 前置对账查的是**缺**，不是错。写到第 40 章才发现那把刀没有持有者记录，前面 39 章都要回头核——开卷前花五分钟查缺，比事后查错便宜一个量级。',
          ]
          if (args?.inline) out.push('', '---', '', pack.text)
          return out.join('\n')
        }

        const pack = buildReconcilePack(project, { recent: args?.recent })
        const rel = args?.out ? String(args.out) : path.join('reconcile', `${stamp}.md`)
        const abs = assertExportTarget(config, item.dir, path.isAbsolute(rel) ? rel : path.join(item.dir, rel), { allow: ['reconcile'] })
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, `${pack.text}\n`, 'utf8')
        const out = [
          `# 对账包已生成：《${project.title}》`,
          '',
          `- 文件：\`${abs}\``,
          `- 覆盖：第 ${Math.max(1, pack.now - pack.chapters + 1)}–${pack.now} 章的摘要（${pack.chapters} 章）· 定稿到第 ${pack.finalMax} 章`,
          `- 体积：${(pack.text.length / 1024).toFixed(1)} KB · ${pack.text.length.toLocaleString('zh-CN')} 字符`,
          '',
          '## 怎么用',
          '',
          '1. 把上面这个文件和最近若干章正文一起交给对账模型（长上下文的那个），让它按包里第四节的 12 条清单逐条核。',
          '2. 只收"能指到章号和原文"的结论。没有证据的怀疑一律退回——对账的价值是可复核，不是多列几条。',
          '3. 核出来的问题分两类：台账漏记（用 novel_ledger 补）、正文写错（改正文，别改台账去迁就正文）。',
          '',
          `## 清单（包里已包含，这里复核一遍）`,
          '',
          ...RECONCILE_CHECKS.map((text, i) => `${i + 1}. ${text}`),
        ]
        if (args?.inline) out.push('', '---', '', pack.text)
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelAudit = {
    name: 'novel_audit',
    description:
      '全书体检：缺摘要的章、逾期/将到期的伏笔、消失的人物、卷摘要缺位、章字数偏离、字数记录与正文是否对得上（fix:true 可重算）、AI 套话密度、句式指纹、格式复读（"动词 + 冒号 + 引文"用成唯一镜头语言）、重定语（一个分句四个以上"的"）、复读、情绪真空、没有一处撑开的章、塑料细节、对话比、超长段落、章末最后一句；以及台账冲突（道具双持有者、时间倒流、草稿污染、状态断档）和卷内风格漂移、爽点节律（相邻爽点章隔多久）、文笔排版（段长/一句一段/纯台词段/标签率/引号体/分号/数字写法，只在题材是都市时跑）。focus=flaws 出五层偏差全表（哪层能查、哪层只能人工、哪层已改成配额）；focus=shuang 只看爽点结构件与节律；focus=prose 只看排版。每 5–10 章跑一次。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        focus: {
          type: 'string',
          enum: [
            'all', 'gate', 'memory', 'threads', 'characters', 'plan', 'ledger', 'drift', 'style',
            'flaws', 'knife', 'shuang', 'prose', 'officialese', 'reality', 'stats', 'hooks',
            // 这三项检查一直在 audit.js 里（FOCUS_ALIAS.content 收着 content/coverage/capacity），
            // 但 1.11.1 那张统一枚举闸上线时漏了它们，于是 `focus=capacity` 会被报成
            // 「不认识」。而 content/capacity/coverage 的提示天天出现在 novel_context 里
            // （容量估不够 2000 字、场景没兑现），用户想只看这两条时无从下手。
            'content', 'capacity', 'coverage',
          ],
          description:
            '只看一类；gate=开书清单，ledger=四张台账的冲突，drift=卷内风格漂移，flaws=五层偏差全表（含查不了的那几条怎么落地），style=套话/句式/格式复读/重定语/复读/塑料细节，shuang=爽点结构件与全书爽点节律，默认 all',
        },
        limit: { type: 'number', description: '每类最多列几条，默认 6' },
        chapter: {
          type: 'number',
          description: '只体检这一章（章号）。自动推进的修订阶段用它——全书体检会把要改的那一章淹在几十条告警里',
        },
        fix: {
          type: 'boolean',
          description: '按磁盘正文重算章卡上的字数再体检（默认 false，只报告不改数据）。手改过正文、或从别处粘贴回来之后用它对齐',
        },
        arc: { type: 'string', description: '风格漂移只看这一卷（卷 id 或标题）。省略则看最后写过的那一卷' },
        platform: {
          type: 'string',
          enum: ['qidian', 'fanqie', 'jinjiang', 'qimao', 'feilu'],
          description: '按某个平台的结构口径体检（字数区间/章末钩子/对话比/段均）。省略则不做——这一项跟"写得好不好"无关，看的是"能不能上架"',
        },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        // focus 拼错会变成一次**假绿**：lib/audit.js 的 want() 只认白名单，拼错的 focus
        // 谁都不匹配，于是全部 findings 被过滤光，回执是「没有发现结构性问题」——
        // 143 个字符，看起来像"这本书很干净"。白名单取自本工具 schema 的 enum，
        // 不手抄（改 audit.js 里的分支是别人的地盘，入口这一层就能拦住）。
        const focuses = enumOf(novelAudit, 'focus')
        const asked = args?.focus == null ? '' : String(args.focus).trim()
        const focus = asked ? asked.toLowerCase() : 'all'
        if (!focuses.includes(focus)) {
          throw new Error(`不认识的 focus：${asked || '（空）'}。能写的是：${focuses.join('、')}（这一轮什么都没查）`)
        }
        const item = resolveProject(config, args?.novel)
        const s = settingsOf(config)
        // fix=true：按磁盘正文重算章卡上的 words 再体检。
        // 为什么是显式开关而不是体检时顺手改：体检默认只读，写盘必须是用户点的那一下。
        let fixedWords = 0
        if (args?.fix) {
          for (const card of item.project.chapters) {
            if (card.status === 'cut') continue
            const text = readChapterText(item.dir, card)
            if (!text.trim()) continue
            const real = countWords(text)
            const stored = Number(card.words) || 0
            if (real && Math.abs(real - stored) > Math.max(30, stored * 0.05)) {
              card.words = real
              fixedWords += 1
            }
          }
          if (fixedWords) {
            item.project.updatedAt = new Date().toISOString()
            saveProject(item.dir, item.project)
          }
        }
        const result = auditProject(item.project, item.dir, {
          focus,
          limit: args?.limit,
          arc: args?.arc,
          chapter: args?.chapter,
          platform: args?.platform || s.platform,
          rules: { ...s.audit, readiness: s.readiness, flaws: s.flaws },
        })
        const head = fixedWords ? `已按磁盘正文重算 ${fixedWords} 章的字数记录。\n\n` : ''
        // 只读路径读不出来的章会被当成空章跳过（不能因为一章坏了就整本查不了），
        // 但「被当成空章」和「真的空章」在报告里长得一样——所以要单独说一句。
        // 传 item.dir 只取这一本的：无参全取会让"先体检 A、再体检 B"把 B 的记录
        // 连带吃掉，于是 B 的那条 ⚠ 永远不出现。
        const readFails = drainChapterReadWarnings(item.dir)
        const warn = readFails.length ? renderReadFails(readFails) : ''
        if (focus === 'flaws') return `${head}${renderFlaws(item.project, result.flaws)}${warn}`
        return `${head}${renderAudit(item.project, result)}${warn}`
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelVoice = {
    name: 'novel_voice',
    description:
      '人物声音体检：把台词按说话人切出来，实测每个人的句均/短句率/没说完率/省略号率/问句率/语气词率/分句长，和人物卡上声明的说话方式比对。character 看单人（附台词样本），chapter 看单章，都不给看全书。归属只认「名字 + 言说动词」的稳形态，认不出的计入未归属、不猜。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        character: { type: 'string', description: '只看这个人：台词样本 + 实测七维 + 卡上声明 + 声音阶段' },
        chapter: { type: 'number', description: '只看这一章：谁说了多少句、谁一句话没说' },
        limit: { type: 'number', description: '总表最多列几个人，默认 8' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const cards = [...project.chapters].filter((c) => c.status !== 'cut' && c.words > 0).sort((a, b) => a.no - b.no)
        if (!cards.length) return '还没有写过的章。novel_voice 读的是正文，不是章卡。'
        // 单章只读那一章：以前是先无条件把全书正文读进来、跑一遍全书统计，再进单章分支——
        // 380 章的书查一章要读 80 万字，而结果一个字都用不上。
        const onlyNo = Number(args?.chapter) || 0
        const scope = onlyNo ? cards.filter((c) => c.no === onlyNo) : cards
        const chapters = scope.map((card) => ({ no: card.no, text: readChapterText(item.dir, card) }))
        const rep = voiceReport(project, chapters)

        // 单章：这一章谁说了多少、谁没开口
        if (args?.chapter) {
          const card = cards.find((c) => c.no === Number(args.chapter))
          if (!card) return `第${args.chapter}章还没有正文。写过的章：${cards.map((c) => c.no).slice(0, 20).join('、')}`
          const text = readChapterText(item.dir, card)
          const d = dialogueBySpeaker(text, project.characters.map((c) => c.name))
          const lines = [`## 第${card.no}章 ${card.title} · 台词分布`, '']
          lines.push(`台词 ${d.lines} 条，认出说话人 ${d.attributed} 条，未归属 ${d.unattributed} 条（认不出的不猜）。`)
          lines.push('')
          if (!d.rows.length) {
            lines.push('这一章没有一条台词能归属到人。要么没有对话，要么对话没有名字标签。')
          } else {
            lines.push('| 人物 | 句数 | 句均 | 最短 | 最长 | 卡上长度 |')
            lines.push('| --- | --- | --- | --- | --- | --- |')
            for (const row of d.rows) {
              const person = project.characters.find((c) => c.name === row.name)
              const { speech } = resolveVoice(person, card.no)
              const lv = speech.length && LENGTH_LEVELS[speech.length] ? LENGTH_LEVELS[speech.length].label : '—'
              const lens = row.lines.map((l) => countWords(l))
              lines.push(
                `| ${row.name} | ${row.n} | ${row.mean.toFixed(1)} | ${Math.min(...lens)} | ${Math.max(...lens)} | ${lv} |`,
              )
            }
            const inCard = (card.characters || []).filter(Boolean)
            const silent = project.characters.filter(
              (c) => c.important !== false && !d.rows.some((r) => r.name === c.name),
            )
            const silentInCard = inCard.length ? silent.filter((c) => inCard.includes(c.name)) : []
            if (silentInCard.length) {
              lines.push('')
              lines.push(`章卡里写了在场、这一章却没开口：${silentInCard.map((c) => c.name).join('、')}`)
            } else if (!inCard.length && silent.length) {
              lines.push('')
              lines.push(
                `本章没开口的重要人物：${silent.slice(0, 6).map((c) => c.name).join('、')}${silent.length > 6 ? '…' : ''}——章卡里没写在场人物，所以只能列全部；写了就不会这么吵。`,
              )
            }
          }
          lines.push('')
          lines.push('看全书：`novel_voice` 不带参数；看单人：`novel_voice({ character: "名字" })`。')
          return lines.join('\n')
        }

        // 单人：台词样本 + 七维 + 卡上声明 + 阶段
        if (args?.character) {
          const name = String(args.character).trim()
          const row = rep.rows.find((r) => r.name === name)
          if (!row) return `没有这个人：${name}。登记的人物：${project.characters.map((c) => c.name).join('、')}`
          const person = project.characters.find((c) => c.name === name)
          const lines = [`## ${name}${person.role ? ` · ${person.role}` : ''} · 声音`, '']
          lines.push(`台词 ${row.print ? row.print.n : 0} 条。`)
          if (row.print) {
            const p = row.print
            const cell = (label, value, hint) => `- ${label}：${value}${hint ? `（${hint}）` : ''}`
            lines.push('')
            lines.push(cell('句均', `${p.mean.toFixed(1)} 字`, `中位 ${p.median}，最长 ${p.max}，离散 ${p.sd.toFixed(1)}`))
            lines.push(cell('短句（≤4 字）', `${Math.round(p.shortRate * 100)}%`))
            lines.push(cell('长句（≥17 字）', `${Math.round(p.longRate * 100)}%`))
            lines.push(cell('话没说完', `${Math.round(p.stubRate * 100)}%`))
            lines.push(cell('省略号', `${Math.round(p.ellipRate * 100)}%`))
            lines.push(cell('问句', `${Math.round(p.qRate * 100)}%`))
            lines.push(cell('语气词', `${Math.round(p.particleRate * 100)}%`))
            lines.push(cell('分句长', `${p.clauseMean.toFixed(1)} 字`))
            const declared = row.speech
            lines.push('')
            lines.push('### 卡上写的')
            lines.push('')
            const decl = speechLines(person, 0)
            if (decl.length) for (const line of decl) lines.push(line)
            else lines.push('- （还没写说话方式。用 novel_bible 补：speech.length / speech.marks / speech.evade + tics + taboo）')
            if (declared.length) lines.push(`- 台词长度档：${LENGTH_LEVELS[declared.length] ? LENGTH_LEVELS[declared.length].label : declared.length}`)
            if (person.tics && person.tics.length) lines.push(`- 口头禅：${person.tics.join('、')}`)
            if (person.taboo && person.taboo.length) lines.push(`- 绝不说：${person.taboo.join('、')}`)
            if (row.issues.length) {
              lines.push('')
              lines.push('### 对不上的地方')
              lines.push('')
              for (const issue of row.issues) lines.push(`- ${issue.message}`)
            }
            if (row.buckets.length > 1) {
              lines.push('')
              lines.push('### 分阶段实测（声音有没有真的变）')
              lines.push('')
              for (const bucket of row.buckets) {
                const b = bucket.print
                lines.push(
                  `- 第${bucket.from}章起${bucket.stage && bucket.stage.note ? `（${bucket.stage.note}）` : ''}：${b.n} 句，句均 ${b.mean.toFixed(1)}，短句 ${Math.round(b.shortRate * 100)}%，没说完 ${Math.round(b.stubRate * 100)}%，省略 ${Math.round(b.ellipRate * 100)}%`,
                )
              }
            }
            if (row.samples.length) {
              lines.push('')
              lines.push('### 实际台词样本（最早出现的几句）')
              lines.push('')
              for (const sample of row.samples) lines.push(`> ${sample}`)
            }
          } else {
            lines.push('')
            lines.push('一句台词都没归属到他。要么他真的不说话，要么写对话时名字从没紧挨着言说动词（`X说：` / `……，X说`）。')
          }
          return lines.join('\n')
        }

        return renderVoice(rep, { limit: args?.limit })
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelStyle = {
    name: 'novel_style',
    description:
      '文风库：把一本样本书量成一把可执行的尺子，按题材存进库里；写同题材的书时直接取用。action=save 蒸馏并存库（给了 novel 就顺手绑上；一次喂多本用 files，会拼成同一份标尺），use 把库里的标尺绑到某本书，list 列库，fit 量某一章贴不贴，show 看这本书当前绑的。只把"这本书自己每章都稳"的维度当标尺，不稳的只写进量级说明。文件支持 UTF-8 / GB18030。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['save', 'use', 'list', 'fit', 'show', 'remove', 'measure'],
          description:
            'save=蒸馏并存入库；use=从库绑到书；list=列库；fit=量某一章；show=看当前绑定；remove=从库删；measure=只量不存。不给时按参数推断（有 file 就 measure，有 chapter 就 fit）',
        },
        novel: { type: 'string', description: '哪本书（save/use/fit/show 用）' },
        file: { type: 'string', description: '样本书的本地路径（txt）。save / measure 用' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '一次喂多本（和 file 可并用）：同一组的几本拼起来量成一份标尺',
        },
        style: { type: 'string', description: 'use / remove 用：文风 id，或样本书名，或题材（按题材取最近一份）' },
        genre: { type: 'string', description: '题材：玄幻 / 仙侠 / 都市 / 科幻 / 悬疑 / 历史 / 武侠 / 军事 / 游戏 / 奇幻 / 言情 / 二次元 / 现实。存库时必填，绑定时用于校验' },
        label: { type: 'string', description: '样本书的名字（存库时用），默认取文件名' },
        rules: {
          type: 'array',
          items: { type: 'string' },
          description: '顺便存进库的写法规矩（笔法卡里那些可判定的动作）。绑定时会并入 style.rules，只并不要覆盖',
        },
        sampleChars: { type: 'number', description: '顺便取一段语感样本的字数，默认 240；传 0 不取' },
        maxChars: { type: 'number', description: '最多读源文件的多少字符，默认 400 万' },
        maxSpread: { type: 'number', description: '进标尺的容忍度：p90 相对 p10 最多涨多少，默认 0.8（80%）' },
        force: { type: 'boolean', description: '题材不一致时仍然绑定/存（默认挡住）' },
        chapter: { type: 'number', description: 'fit 用：量第几章' },
        limit: { type: 'number', description: 'list 最多列几条，默认 40' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const sampleChars = args?.sampleChars == null ? 240 : Math.max(0, Number(args.sampleChars) || 0)
        // 不传 action 时的推断。注意没有 `save` 这一支：schema 里没有 `save` 这个
        // 参数（additionalProperties: false 会直接拒掉），想存进文风库必须显式
        // `action: "save"`。以前这里写了 `args?.save ? 'save' : 'measure'`，
        // 那一支永远走不到，读代码的人会以为"给 file 就会存"。
        const action = String(args?.action || '').trim() ||
          (args?.file ? 'measure' : args?.chapter ? 'fit' : args?.style ? 'use' : 'show')

        // ---- 列库 ----
        if (action === 'list') {
          const list = listStyles(config, { genre: args?.genre })
          const limit = Math.max(1, Math.min(200, Number(args?.limit) || 40))
          const shown = { ...list, items: list.items.slice(0, limit) }
          return renderLibrary(shown)
        }

        // ---- 从库删 ----
        if (action === 'remove') {
          const meta = removeStyle(config, args?.style || args?.label || '')
          if (!meta) return `库里没有这份：${args?.style || args?.label || '（没给 style）'}`
          return `已从库里删掉《${meta.label}》（${meta.genre || '未标题材'}）。书里已经绑过的标尺不受影响——那是各本书自己的存档。`
        }

        // ---- 蒸馏 + 存库（可选顺手绑定） ----
        if (action === 'save' || action === 'measure') {
          // 支持一次喂多本：炼化池里同一组的几本要蒸馏成同一份标尺。
          // 拼的时候按文件顺序接起来，量的是"这一组整体"，不是其中某一本的。
          const listed = (Array.isArray(args?.files) ? args.files : [])
            .map((x) => String(x || '').trim())
            .filter(Boolean)
          if (args?.file) listed.unshift(String(args.file))
          const files = [...new Set(listed)]
          if (!files.length) return '要给样本书的路径：`novel_style({ action: "save", file: "~/小说/某某.txt", genre: "玄幻" })`。'
          const corpora = files.map((f) =>
            readCorpusFile(f, { maxChars: args?.maxChars == null ? 4000000 : Number(args.maxChars) }),
          )
          const corpus =
            corpora.length === 1
              ? corpora[0]
              : {
                  path: corpora.map((c) => c.path).join(' + '),
                  encoding: [...new Set(corpora.map((c) => c.encoding))].join('/'),
                  bytes: corpora.reduce((a, c) => a + c.bytes, 0),
                  truncated: corpora.some((c) => c.truncated),
                  totalChars: corpora.reduce((a, c) => a + (c.totalChars || 0), 0),
                  text: corpora.map((c) => c.text).join('\n\n'),
                }
          const g = normalizeGenre(args?.genre || '')
          const label =
            args?.label ||
            (corpora.length === 1
              ? safeName(path.basename(corpora[0].path).replace(/\.[^.]+$/, ''))
              : safeName(`合并 ${corpora.length} 本`))
          const profile = styleProfile(corpus.text, {
            label,
            source: corpus.path,
            sampleChars,
            maxSpread: args?.maxSpread,
          })
          profile.genre = g.genre
          const lines = [renderStyleProfile(profile), '']
          const grams = styleNgrams(corpus.text, { limit: 12 })
          if (grams.length) {
            lines.push('### 这本书反复用的说法（四字串，只报次数）', '')
            lines.push(grams.map(([w, n]) => `\`${w}\`×${n}`).join('　'))
            lines.push('')
            lines.push('按 `novel_guide topic=style` 的纪律：**抄结构，不抄句子**。这些词告诉你这本书的取材领域，不构成可以搬走的句子。')
            lines.push('')
          }
          lines.push(
            `语料：${corpus.encoding}，${corpus.bytes.toLocaleString('zh-CN')} 字节${corpus.truncated ? `，只读了前 ${corpus.text.length.toLocaleString('zh-CN')} 字符（源文件共 ${corpus.totalChars.toLocaleString('zh-CN')}）` : ''}。`,
          )
          if (action === 'measure') {
            lines.push('')
            lines.push('只量不存。要存进文风库：`action: "save"` + `genre`。')
            return lines.join('\n')
          }
          if (!g.genre) {
            lines.push('')
            lines.push(`⛔ 没有存：没给题材，或者「${g.raw || '（空）'}」不在词表里。`)
            lines.push('')
            lines.push(`词表：${GENRE_KEYS.join(' / ')}。`)
            lines.push('')
            lines.push('题材不是标签，是"这把尺子能用在哪"的唯一依据——标了才能防止拿玄幻的尺子量都市。')
            return lines.join('\n')
          }
          const meta = saveStyle(config, { profile, rules: args?.rules || [], label, genre: g.genre })
          lines.push('')
          lines.push(`已存进文风库：\`${meta.id}\`（${meta.genre}，${meta.gates} 项标尺，${meta.rules} 条规则）。`)
          // 炼化池反向标记：口令里带的那几本，存完自动从「未炼化」消失。
          const refined = markRefined(config, corpora.map((c) => c.path), meta.id)
          if (refined.changed) lines.push(`炼化池：${refined.changed} 本已移到「已炼化」。`)
          if (args?.novel) {
            const item = resolveProject(config, args.novel)
            const record = loadStyle(config, meta.id)
            const applied = applyStyle(item.project, record, { force: args?.force })
            if (!applied.ok) {
              lines.push('')
              lines.push(`⛔ 没绑到《${item.project.title}》：${applied.reason}`)
            } else {
              saveProject(item.dir, item.project)
              lines.push(`已绑到《${item.project.title}》${applied.rulesAdded ? `（并入 ${applied.rulesAdded} 条规矩）` : ''}。`)
              lines.push('- `novel_context` 的硬约束里会出现「文风标尺」那一行')
              lines.push('- `novel_audit` 会拿每一章去比，≥2 项越界才报')
              lines.push(`- 只看某一章：\`novel_style({ action: "fit", novel: "${item.project.title}", chapter: N })\``)
            }
          } else {
            lines.push('')
            lines.push(`绑到书上：\`novel_style({ action: "use", novel: "书名", style: "${meta.id}" })\`。`)
          }
          return lines.join('\n')
        }

        // ---- 从库绑到书 ----
        if (action === 'use') {
          const item = resolveProject(config, args?.novel)
          const key = args?.style || args?.genre || ''
          const record = loadStyle(config, key)
          if (!record) {
            const list = listStyles(config, { genre: key })
            return [
              `库里没有「${key || '（没给 style）'}」。`,
              '',
              list.items.length
                ? `这个题材下有：${list.items.map((m) => `${m.label}（${m.id}）`).join('、')}`
                : list.total
                  ? `库里现有：${list.items.map((m) => `${m.label}（${m.genre || '未标'}）`).join('、')}`
                  : '库还是空的。先蒸馏一本：`novel_style({ action: "save", file: "…", genre: "…" })`。',
            ].join('\n')
          }
          const applied = applyStyle(item.project, record, { force: args?.force })
          if (!applied.ok) {
            return [
              `⛔ 没有绑：《${item.project.title}》是**${normalizeGenre(item.project.genre).genre || item.project.genre || '未标题材'}**，这份标尺是**${record.genre}**（《${record.label}》）。`,
              '',
              '标尺量的是"这本书长什么样"，不是"好文笔长什么样"——拿错了，后面每一章都会被判跑出区间。',
              '',
              '确实要这么做（同题材只是分类标错），带 `force: true`。',
            ].join('\n')
          }
          saveProject(item.dir, item.project)
          const lines = [
            `已绑：《${item.project.title}》← 《${record.label}》（${record.genre}）`,
            '',
            `- 标尺 ${applied.profile.gates.length} 项：${applied.profile.gates.join('、')}`,
            `- 规矩 ${applied.rulesAdded ? `并入 ${applied.rulesAdded} 条` : '已在书里'}`,
            record.sample ? `- 语感样本 ${record.sample.length} 字已写入 style.sample` : '',
            '',
            '下一章的 `novel_context` 硬约束里会多一行「文风标尺（照着这本样书的区间写，写完会量）」。',
          ].filter(Boolean)
          return lines.join('\n')
        }

        // ---- 量某一章贴不贴 ----
        if (action === 'fit') {
          const item = resolveProject(config, args?.novel)
          const profile = item.project.style && item.project.style.profile
          if (!profile) {
            return `《${item.project.title}》还没有文风标尺。\`novel_style({ action: "use", novel: "${item.project.title}", style: "玄幻" })\`，或者先蒸馏一本。`
          }
          const no = Number(args?.chapter) || 0
          if (!no) return '要给章号：`novel_style({ action: "fit", novel: "书名", chapter: 12 })`。'
          const card = item.project.chapters.find((c) => c.no === no)
          if (!card) return `没有第${no}章。`
          const fit = styleFit(profile, readChapterText(item.dir, card))
          if (!fit) return `第${card.no}章正文太短（<400 字）或还没有正文，量不出贴合度。`
          const fmt = (v) => (v >= 10 ? v.toFixed(0) : v.toFixed(1))
          const lines = [`## 第${card.no}章 ${card.title} · 文风贴合`, '']
          lines.push(`标尺来自《${profile.label || '样本书'}》${profile.genre ? `（${profile.genre}）` : ''}，${profile.gates.length} 项：${profile.gates.join('、')}`)
          lines.push('')
          lines.push('| 维度 | 本章 | 标尺区间 | |')
          lines.push('| --- | --- | --- | --- |')
          for (const d of fit.dims) {
            const isRate = d.dim.rate
            const show = (v) => (isRate ? `${Math.round(v * 100)}%` : fmt(v))
            lines.push(`| ${d.label} | ${show(d.value)} | ${show(d.lo)}–${show(d.hi)} | ${d.ok ? '✓' : '✗'} |`)
          }
          lines.push('')
          lines.push(
            fit.ok
              ? '全部落在区间内。'
              : `${fit.bad.length} 项越界：${fit.bad.map((d) => d.label).join('、')}。越界不等于写得差，代表不像这本书——打戏章句均偏短是正常的，记成例外即可。`,
          )
          return lines.join('\n')
        }

        // ---- 看这本书当前绑的 ----
        const item = resolveProject(config, args?.novel)
        const profile = item.project.style && item.project.style.profile
        if (!profile) {
          const hint = genreHint(config, item.project.genre)
          return [
            `《${item.project.title}》还没有文风标尺。`,
            '',
            hint || '先蒸馏一本样书：`novel_style({ action: "save", file: "~/小说/某某.txt", genre: "玄幻" })`。',
            '',
            '它只量**这本书自己每章都稳**的维度（p90 相对 p10 涨幅 ≤ maxSpread，默认 80%）。不稳的维度只写进"量级"说明，不参与判定——不然天天误报。',
          ].join('\n')
        }
        const lines = [renderStyleProfile(profile)]
        if (item.project.style.rules && item.project.style.rules.length) {
          lines.push('', `### 这本书的写法规矩（${item.project.style.rules.length} 条）`, '')
          for (const rule of item.project.style.rules) lines.push(`- ${rule}`)
        }
        lines.push('', '换一把尺子：`novel_style({ action: "use", novel: "' + item.project.title + '", style: "玄幻" })`。')
        return lines.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelSearch = {
    name: 'novel_search',
    description:
      '在已写的正文、章摘要、设定里检索关键词（中文按段落匹配）。用来确认"这件事之前到底怎么写的"——写到具体细节时别凭印象。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        query: { type: 'string', description: '关键词（会按原样匹配，不要写正则）' },
        limit: { type: 'number', description: '最多返回几条，默认 8' },
        scope: { type: 'string', enum: ['text', 'summary', 'all'], description: '默认 all（正文 + 摘要 + 设定）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const project = item.project
        const query = String(args?.query || '').trim()
        if (!query) throw new Error('query 不能为空')
        const limit = Math.max(1, Math.min(40, Number(args?.limit) || 8))
        const scope = args?.scope || 'all'
        const hits = []

        if (scope !== 'summary') {
          for (const card of [...project.chapters].sort((a, b) => a.no - b.no)) {
            const text = readChapterText(item.dir, card)
            if (!text) continue
            const paragraphs = text.split(/\n{2,}/)
            for (const para of paragraphs) {
              const at = para.indexOf(query)
              if (at < 0) continue
              const start = Math.max(0, at - 40)
              const end = Math.min(para.length, at + query.length + 60)
              hits.push({
                where: `第${card.no}章 ${card.title}`,
                snippet: `${start > 0 ? '…' : ''}${para.slice(start, end).replace(/\s+/g, ' ')}${end < para.length ? '…' : ''}`,
                kind: '正文',
              })
              if (hits.length >= limit * 3) break
            }
            if (hits.length >= limit * 3) break
          }
        }

        if (scope !== 'text' && hits.length < limit) {
          for (const card of project.chapters) {
            if (!card.summary || !card.summary.includes(query)) continue
            hits.push({ where: `第${card.no}章 摘要`, snippet: card.summary, kind: '摘要' })
          }
          for (const c of project.characters) {
            const blob = [c.role, c.voice, c.want, c.fear, c.arc, c.note, ...c.knows].join(' ')
            if (blob.includes(query)) hits.push({ where: `人物 ${c.name}`, snippet: blob.slice(0, 140), kind: '设定' })
          }
          for (const t of project.threads) {
            if (`${t.title} ${t.note} ${t.payoff}`.includes(query)) {
              hits.push({ where: `伏笔 ${t.id} ${t.title}`, snippet: `${t.status} · ${t.note || t.payoff || ''}`.slice(0, 140), kind: '设定' })
            }
          }
          for (const f of project.facts) {
            if (f.text.includes(query)) hits.push({ where: `事实${f.at ? `（第${f.at}章）` : ''}`, snippet: f.text, kind: '事实' })
          }
          for (const w of project.world) {
            if (`${w.topic} ${w.rule}`.includes(query)) hits.push({ where: `世界 ${w.topic}`, snippet: w.rule.slice(0, 140), kind: '设定' })
          }
        }

        if (!hits.length) return `《${project.title}》里没找到「${query}」。\n\n换个更短的关键词，或先 \`novel_status\` 看看这本书写到哪了。`
        const out = [`# 检索「${query}」· 《${project.title}》`, '', `命中 ${hits.length} 条（最多显示 ${limit} 条）`, '']
        for (const hit of hits.slice(0, limit)) {
          out.push(`- **[${hit.kind}] ${hit.where}**：${hit.snippet}`)
        }
        if (hits.length > limit) out.push('', `还有 ${hits.length - limit} 条未显示，加 limit 或换更精确的词。`)
        return out.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelExport = {
    name: 'novel_export',
    description: '导出全书单文件（md / txt / html），按卷章排序，可只导定稿、可限定章号区间。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        format: { type: 'string', enum: ['md', 'txt', 'html'], description: '默认 md' },
        out: { type: 'string', description: '输出路径；相对路径按书目录解析，默认 exports/<书名>-<日期>.<格式>' },
        onlyFinal: { type: 'boolean', description: '只导定稿章，默认 false' },
        from: { type: 'number', description: '起始章号（含）' },
        to: { type: 'number', description: '结束章号（含）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const result = exportBook(config, item, args || {})
        const lines = [
          `# 导出完成：《${item.project.title}》`,
          '',
          `- 文件：\`${result.path}\``,
          `- 章数：${result.chapters} · 字数：${result.words.toLocaleString('zh-CN')} · 体积：${(result.bytes / 1024).toFixed(1)} KB`,
          `- 格式：${result.format}`,
        ]
        // 缺章必须在回执里点名：用户是拿着这份文件去投稿的，不是拿它当缓存。
        // 以前读不出来的章和"还没写"走同一个 continue，回执一切正常（实测回执写「章数：1」，
        // 导出的 md 直接从第 2 章开始）。
        const skipped = Array.isArray(result.skipped) ? result.skipped : []
        if (skipped.length) {
          lines.push(
            '',
            `## ⚠ 有 ${skipped.length} 章没导出来`,
            '',
            '这些章的正文文件在、但读不出来（被占用/权限/被换成目录），**不是还没写**。成品稿里会缺它们：',
            '',
            ...skipped.map((s) => `- 第${s.no}章${s.title ? ` ${s.title}` : ''}${s.words ? `（卡上记着 ${s.words} 字）` : ''}：${s.why}`),
            '',
            '> 先让那个文件不再被占用（或从 chapters/.history 里核对它还在不在），再导出一次。',
          )
        }
        return lines.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelGuide = {
    name: 'novel_guide',
    description:
      '长篇写作规则书：总纲与调用顺序、结构、章法、钩子、人物、对话、节奏、写情感、发刀子、现实指涉（化名与真实层）、公文／官方通告、去 AI 味、长篇记忆管理。动笔前查对应主题，比凭感觉给方案稳。',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: GUIDE_TOPICS, description: '默认 overview（总纲 + 一轮写作循环）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      return guide(args?.topic)
    },
  }

  const novelDoc = {
    name: 'novel_doc',
    description:
      '公文／官方通告的体例卡与核对。小说里只要出现"发布出去的文件"——通告、公告、通缉、判决、批复、命令、檄文——就先用这个定文种、拿骨架，写完再 `action: "check"` 逐项对。15 种法定文种，带行文方向铁律（上行文不能下指令、平行文不能用"请遵照执行"）、语气刻度（必须/严禁是钢，要/支持是木，可以/原则上是水）、量化基线（中位句长 34 字）、以及小说里最常写错的几处。同义词也认：告示→通告、通缉令→通缉、判决书→判决、敕令→命令、公示→公告。只查体例，不查政策内容。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['types', 'card', 'check', 'scan'],
          description: 'types=列 15 种文种（默认）；card=取某一文种的写作卡；check=按体例核对一段公文；scan=扫一章/全书，找疑似公文段',
        },
        type: { type: 'string', description: 'card 用：文种名，如 通告 / 公告 / 通缉 / 判决 / 批复 / 命令' },
        text: { type: 'string', description: 'check 用：要核对的公文正文（可以直接贴那一段）' },
        novel: { type: 'string', description: 'check / scan 用：书名（给了 chapter 就查那一章）' },
        chapter: { type: 'number', description: 'check / scan 用：章号；不给 chapter 的 scan 会扫已写的全部章' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const action = String(args?.action || 'types')
        if (action === 'types') {
          const lines = [
            '# 十五种法定公文（＋小说里常见的变体）',
            '',
            '| 文种 | 方向 | 什么时候用 |',
            '| --- | --- | --- |',
          ]
          for (const t of ALL_TYPES) {
            lines.push(`| **${t.name}**${HOT_TYPES.includes(t.name) ? ' ⭐' : ''}${t.extra ? '（小说常用）' : ''} | ${String(t.direction || '—').split('（')[0]} | ${t.def.replace(/^适用于/, '')} |`)
          }
          lines.push('')
          lines.push(`**同名变体也认**：告示→通告、布告→通告、公示/声明→公告、通缉令→通缉、判决书/判词→判决、敕令/政令→命令、复函→函。`)
          lines.push('')
          lines.push('定文种先看方向：**上行**（报告/请示/议案）不能对上级下指令；**平行**（函）不能用「请遵照执行」；**下行**（命令/决定/通知/通报/批复/意见）才用「请认真贯彻执行」。')
          lines.push('')
          lines.push('取某一文种的写法：`novel_doc({ action: "card", type: "通告" })`')
          return lines.join('\n')
        }

        if (action === 'card') {
          if (!args?.type) return '要给文种：`novel_doc({ action: "card", type: "通告" })`。不知道有哪些就先 `action: "types"`。'
          return renderDocCard(args.type)
        }

        if (action === 'check') {
          let body = String(args?.text || '')
          if (!body && args?.novel && args?.chapter) {
            const item = resolveProject(config, args.novel)
            const card = chapterByIdOrNo(item.project, args.chapter)
            if (!card) return `《${item.project.title}》里没有第 ${args.chapter} 章。`
            body = readChapterText(item.dir, card) || ''
            if (!body.trim()) return `第 ${card.no} 章还没有正文。`
          }
          if (!body.trim()) return '要给 `text`，或者 `novel` + `chapter`。'
          const r = officialeseCheck(body, args?.type)
          const out = [`# 公文核对${r.type ? `：${r.type}` : ''}`, '']
          if (!r.issues.length) {
            out.push('体例、语气刻度、格式要素都过了。')
            out.push('')
            out.push('> 工具只查得到"像不像一份真文件"，查不到"内容对不对"。政策与法律效力由作者负责。')
            return out.join('\n')
          }
          const bad = r.issues.filter((i) => i.level === 'bad')
          const warn = r.issues.filter((i) => i.level === 'warn')
          const info = r.issues.filter((i) => i.level === 'info')
          out.push(`- 硬伤 ${bad.length} · 提醒 ${warn.length} · 参考 ${info.length}`)
          out.push('')
          for (const i of [...bad, ...warn, ...info]) {
            out.push(`- ${i.level === 'bad' ? '✗' : i.level === 'warn' ? '!' : '·'} **${i.msg}**`)
            out.push(`  ${i.fix}`)
          }
          return out.join('\n')
        }

        if (action === 'scan') {
          const item = resolveProject(config, args?.novel)
          let pool
          if (args?.chapter != null) {
            const card = chapterByIdOrNo(item.project, args.chapter)
            // 章号不存在时，pool 变空 → 回执"没检出公文段"，把"没这一章"说成了"很干净"。
            if (!card) return `《${item.project.title}》里没有第 ${args.chapter} 章。用 novel_status 看一眼章号。`
            if (!(card.words > 0)) return `第 ${card.no} 章 ${card.title} 还没有正文，没什么可扫的。`
            pool = [card]
          } else {
            pool = item.project.chapters.filter((c) => c.words > 0)
          }
          const rows = []
          for (const card of pool) {
            const text = readChapterText(item.dir, card) || ''
            const d = detectOfficialese(text)
            if (!d.hit) continue
            const kinds = [...new Set(d.spans.map((s) => s.type))].join('、')
            rows.push(`第${card.no}章 ${card.title}：${d.spans.length} 处（像是「${kinds}」）${card.doc ? ` · 已声明 ${card.doc.type}` : ' · **没声明 doc**'}`)
          }
          const out = [`# 《${item.project.title}》里的公文段`, '']
          if (!rows.length) {
            out.push('没检出公文段。')
            return out.join('\n')
          }
          out.push(`检出 ${rows.length} 章：`, '')
          for (const r of rows) out.push(`- ${r}`)
          if (rows.some((r) => r.includes('没声明'))) {
            out.push('')
            out.push('没声明的那些：先在章卡上写 `doc: { type: "通告" }`，`novel_context` 就会把体例注入；写完 `novel_doc({ action: "check" })` 对一遍。')
          }
          return out.join('\n')
        }

        return `不知道 action=${action}。可选：types / card / check / scan。`
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelPen = {
    name: 'novel_pen',
    description:
      '现实指涉与化名：现实分三层——真实层（年份／事件／公共记忆，不许动）、化名层（公司／高校／公众人物／城市名，默认换）、身份层（不点名，最稳）。一句话记法：**年份真、名字假**。这个工具扫出书里的真实名字，逐条标"安全／需人判断／必须保留"，只自动换安全那一档。历史事件（北京奥运会、汶川地震）和同形词（苹果是水果、小米是粮食、联想是动词、南京路在上海）会被锁住不动。规则见 novel_guide topic=reality。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'scan', 'check', 'apply'], description: 'list=化名表（默认）；scan=扫真名；check=扫+按体例判定；apply=替换（默认 dryRun）' },
        novel: { type: 'string', description: '书名' },
        chapter: { type: 'number', description: '章号；不给就扫已写的全部章' },
        text: { type: 'string', description: '直接给一段文字（小说 / 大纲 / 简介都行），不用 novel' },
        write: { type: 'boolean', description: 'apply 时真的写回章文件（默认 false，只回显 diff）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        // 入口白名单，取自 schema 的 enum。以前这里是"list 走一条，scan/check 走一条，
        // 剩下的全当 apply"——于是 action 拼错（scna）不是报错，而是**直接改写正文**：
        // 第 4 章 20 处「腾讯」被换成「腾信」，文件真的变了，而回执只写着「化名替换」。
        // 未知值必须是错误，尤其这里 write:true 会动磁盘上的书稿。
        const actions = enumOf(novelPen, 'action')
        const asked = args?.action == null ? '' : String(args.action).trim()
        const action = asked ? asked.toLowerCase() : 'list'
        if (!actions.includes(action)) {
          throw new Error(`不认识的 action：${asked || '（空）'}。能写的是：${actions.join('、')}（没写进去任何东西）`)
        }
        if (action === 'list') {
          const L = ['# 化名表（`年份真、名字假`）', '']
          for (const [cat, m] of Object.entries(PENNAME_MAP)) {
            L.push(`## ${cat}`)
            for (const [real, fake] of Object.entries(m)) L.push(`- ${real === fake ? `${real}（库标为不换）` : `${real} → **${fake}**`}`)
            L.push('')
          }
          L.push('## 三条锁（扫到也不换）')
          L.push('- 历史事件：北京奥运会 / 汶川地震 / 南京大屠杀——换了会毁掉时间锚点')
          L.push('- 同形词：苹果（水果）、小米（粮食）、联想（动词）、南京路（在上海）')
          L.push('- 库本身标"不换"的：联想')
          L.push('')
          L.push('## 避坑规则')
          for (const r of PEN_RULES) L.push(`- ${r}`)
          return L.join('\n')
        }

        const collect = () => {
          if (args?.text) return [{ label: '你给的这段', text: String(args.text) }]
          const item = resolveProject(config, args?.novel)
          if (args?.chapter != null) {
            const card = chapterByIdOrNo(item.project, args.chapter)
            // 章号打错时别装作"这本书很干净"：以前 pool 变成空数组，
            // 回执是"没有需要处理的真实名字"——把"没找到这一章"说成了"没问题"。
            if (!card) throw new Error(`《${item.project.title}》里没有第 ${args.chapter} 章。用 novel_status 看一眼章号。`)
            const t = readChapterText(item.dir, card) || ''
            if (!t.trim()) throw new Error(`第 ${card.no} 章 ${card.title} 还没有正文。`)
            return [{ label: `第${card.no}章 ${card.title}`, text: t, card, dir: item.dir, project: item.project }]
          }
          const pool = item.project.chapters.filter((c) => (c.words || 0) > 0)
          const out = []
          for (const card of pool) {
            const t = readChapterText(item.dir, card) || ''
            if (t.trim()) out.push({ label: `第${card.no}章 ${card.title}`, text: t, card })
          }
          return out.map((x) => ({ ...x, dir: item.dir, project: item.project }))
        }

        if (action === 'scan' || action === 'check') {
          const units = collect()
          if (!units.length) return '没找到正文。给 `novel`（和可选 `chapter`），或者直接给 `text`。'
          const L = [`# 现实指涉扫描（${action === 'scan' ? '清单' : '判定'}）`, '']
          let total = 0
          const all = { safe: 0, ask: 0, keep: 0, noop: 0 }
          for (const u of units) {
            const hits = scanPennames(u.text)
            if (!hits.length) continue
            total += hits.length
            for (const h of hits) all[h.verdict] += 1
            L.push(`**${u.label}**`)
            for (const h of hits) {
              const tag = h.verdict === 'safe' ? `→ 建议改成「${h.fake}」` : h.verdict === 'ask' ? '需人判断' : h.verdict === 'noop' ? '库标为不换' : '**必须保留**'
              L.push(`- 「${h.real}」${tag}${h.reason ? ` —— ${h.reason}` : ''}`)
            }
            L.push('')
          }
          if (!total) {
            L.push('表里没有需要处理的真实名字。')
            L.push('')
            L.push('> 注意：工具只认表里的词。表外的真名（见下）以及"影射""黑料""作者有话说明示"这些，工具判不了。')
          } else {
            L.push(`小计：安全 ${all.safe} · 需人判断 ${all.ask} · 必须保留 ${all.keep}${all.noop ? ` · 库标不换 ${all.noop}` : ''}`)
            L.push('')
            if (all.safe) L.push('要换就 `novel_pen({ action: "apply", write: true })`——只换"安全"那一档。')
          }
          // 表外真名：库没收、工具也不替你定化名
          const unlisted = new Map()
          for (const u of units) for (const r of scanUnlisted(u.text)) unlisted.set(r.word, (unlisted.get(r.word) || 0) + r.n)
          if (unlisted.size) {
            L.push('')
            L.push(`## 表外真名（${[...unlisted.values()].reduce((a, b) => a + b, 0)} 处，工具不替你定化名）`)
            L.push('')
            L.push('这些是年代文里高频、但你那份化名库没收的产品名／公司名。**要不要改、改成什么，你自己定**——不地道的化名比真名更像低级影射。')
            for (const [w, n] of [...unlisted.entries()].sort((a, b) => b[1] - a[1])) {
              const info = (WATCH_LIST.find((x) => x.word === w) || {}).note
              L.push(`- 「${w}」×${n}${info ? ` —— ${info}` : ''}`)
            }
          }
          return L.join('\n')
        }

        // apply
        const units = collect()
        if (!units.length) return '没找到正文。'
        const L = ['# 化名替换' + (args?.write ? '' : '（dryRun，不写盘）'), '']
        let changedAny = false
        let wroteAny = false
        for (const u of units) {
          const r = applyPennames(u.text)
          if (!r.applied.length) continue
          changedAny = true
          // 逐条列会失控：一本 50 章的书里一个常见公司名就能命中 300 处，回执 305 行 /
          // 4,270 字符，一次工具结果吃掉小半个上下文，而信息量只有"换了哪几个词、各几次"。
          // 所以按 (真名 → 化名) 归并计数，最多列 12 类。
          const tally = new Map()
          for (const h of r.applied) {
            const key = `${h.real}\u0000${h.fake}`
            tally.set(key, (tally.get(key) || 0) + 1)
          }
          const pairs = [...tally.entries()]
            .map(([key, n]) => {
              const [real, fake] = key.split('\u0000')
              return { real, fake, n }
            })
            .sort((a, b) => b.n - a.n || String(a.real).localeCompare(String(b.real)))
          L.push(`**${u.label}**：换 ${r.applied.length} 处（${pairs.length} 类）`)
          for (const p of pairs.slice(0, 12)) L.push(`- 「${p.real}」→「${p.fake}」×${p.n}`)
          if (pairs.length > 12) L.push(`- …还有 ${pairs.length - 12} 类没列`)
          if (r.skipped.length) L.push(`  （跳过 ${r.skipped.length} 处：${r.skipped.map((h) => `${h.real}·${h.verdict === 'keep' ? '必须保留' : h.verdict === 'ask' ? '需人判断' : '不换'}`).join('、')}）`)
          if (args?.write && u.card) {
            const bak = backupPathFor(u.dir, u.card)
            let bakError = ''
            try {
              fs.writeFileSync(bak, u.text, 'utf8')
            } catch (error) {
              bakError = String((error && error.message) || error)
            }
            if (bakError) {
              // 备份失败却照样写回、还宣布"已写回（原文件备份：xxx）"，是最坏的一种谎报：
              // 用户以为有退路，实际没有。没有退路就别动原文。
              L.push(`  **没写回**：原文件备份失败（${bakError}）。没有退路就不改原文，这一段你自己动手。`)
              L.push('')
              continue
            }
            writeChapterText(u.dir, u.card, r.text)
            wroteAny = true
            L.push(`  已写回（原文件备份：${path.basename(bak)}）`)
          }
          L.push('')
        }
        // 写完必须把 card.words 落盘。`writeChapterText` 只在**内存**里更新 words，而这里
        // 以前没有 saveProject——实测 300 处替换后正文 1800→2400 字，novel.json 里仍旧
        // 是 1800，于是下一次体检、进度条、字数规划全拿旧数字判断，还反过来在体检里报
        // 「字数记录对不上」，让人以为是体检算错。工具顺手改了正文，就得顺手把账记上。
        if (wroteAny) {
          const withProject = units.find((u) => u.project && u.dir)
          if (withProject) saveProject(withProject.dir, withProject.project)
        }
        if (!changedAny) {
          L.push('没有可自动替换的地方——要么本来就干净，要么命中的都锁在"必须保留"里。')
          return L.join('\n')
        }
        if (!args?.write) {
          L.push('---')
          L.push('这是 dryRun。确认无误后加 `write: true` 写回（会先留一份 `.bak.md`）。')
        }
        return L.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  const novelSkill = {
    name: 'novel_skill',
    description:
      '底层写作技能：从样本书里提炼**能判定的写作动作**（不是文风区间，也不是世界观设定），勾选中的会进 novel_context 的硬约束。brief 出提炼说明（读哪些书、按什么要求、输出什么格式）；add 把提炼结果写成一条技能，并把它来源的那几本从技能炼化池里标成已炼化；toggle 勾选/取消；list 列库；show 看单条；remove 删。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'show', 'add', 'toggle', 'update', 'remove', 'brief'],
          description: 'list=列库（默认）；brief=出提炼说明；add=写回一条技能；toggle=勾选；update=改；remove=删；show=看单条',
        },
        id: { type: 'string', description: '技能 id（show / toggle / update / remove 用）' },
        enabled: { type: 'boolean', description: 'toggle 用：true 勾上，false 取消' },
        title: { type: 'string', description: '技能名（add / brief 用）' },
        genre: { type: 'string', description: '题材；留空＝通用技能，所有书都吃' },
        summary: { type: 'string', description: '一句话说明这条技能解决什么' },
        rules: {
          type: 'array',
          items: { type: 'string' },
          description: '可判定的动作，一条一行（"每场戏至少有一次没人回答的问题"），不要形容词',
        },
        tags: { type: 'array', items: { type: 'string' } },
        sourceFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'add 用：这条技能是从哪几本书提炼的。技能炼化池靠它把对应几本标成已炼化',
        },
        requirements: { type: 'string', description: '用户给的提取要求（brief 用；add 时原样存下）' },
        files: { type: 'array', items: { type: 'string' }, description: 'brief 用：要读的书' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const action = String(args?.action || 'list')
        if (action === 'brief') {
          return skillBrief({
            files: args?.files || [],
            title: args?.title || '',
            genre: args?.genre || '',
            requirements: args?.requirements || '',
          })
        }
        if (action === 'add') {
          const result = addSkill(config, {
            title: args?.title,
            genre: args?.genre,
            summary: args?.summary,
            rules: args?.rules || [],
            tags: args?.tags || [],
            sourceFiles: args?.sourceFiles || [],
            requirements: args?.requirements || '',
            enabled: args?.enabled !== false,
          })
          if (!result.ok) return `## 没做成\n\n${result.reason}`
          const marked = markRefined(config, args?.sourceFiles || [], result.skill.id, { file: SKILL_POOL_FILE })
          const lines = [
            `# 技能已入库：${result.skill.title}`,
            '',
            `- id：\`${result.skill.id}\` · ${result.skill.rules.length} 条 · ${result.skill.genre || '通用'} · ${result.skill.enabled ? '已勾选' : '未勾选'}`,
          ]
          if (marked.changed) lines.push(`- 技能炼化池：${marked.changed} 本已移到「已炼化」。`)
          lines.push('', `进不进硬约束看勾选：\`novel_skill action=toggle id=${result.skill.id} enabled=true\`。`)
          return lines.join('\n')
        }
        if (action === 'toggle') {
          const result = toggleSkill(config, args?.id, args?.enabled !== false)
          if (!result.ok) return `## 没做成\n\n${result.reason}`
          return `技能「${result.skill.title}」${result.skill.enabled ? '已勾选，下一章的硬约束里会带上它' : '已取消勾选，不再进硬约束'}。`
        }
        if (action === 'update') {
          const result = updateSkill(config, args?.id, { title: args?.title, genre: args?.genre, rules: args?.rules })
          if (!result.ok) return `## 没做成\n\n${result.reason}`
          return `已更新技能「${result.skill.title}」（${result.skill.rules.length} 条）。`
        }
        if (action === 'remove') {
          const result = removeSkill(config, args?.id)
          if (!result.ok) return `## 没做成\n\n${result.reason}`
          return `已删除。剩下 ${result.skills.length} 条技能。`
        }
        if (action === 'show') {
          const skill = loadSkills(config).skills.find((x) => x.id === args?.id)
          if (!skill) return `## 没做成\n\n没有这条技能：${args?.id || '（没给 id）'}`
          return [
            `# ${skill.title}`,
            '',
            `- id：\`${skill.id}\` · ${skill.genre || '通用'} · ${skill.enabled ? '已勾选' : '未勾选'} · ${skill.rules.length} 条`,
            skill.requirements ? `- 提炼要求：${skill.requirements}` : '',
            '',
            ...skill.rules.map((rule, i) => `${i + 1}. ${rule}`),
          ]
            .filter(Boolean)
            .join('\n')
        }
        const data = loadSkills(config)
        if (!data.skills.length) {
          return [
            '# 底层写作技能',
            '',
            '库是空的。',
            '',
            '先用技能炼化池，或者直接：`novel_skill action=brief files=["~/小说/某某.txt"] requirements="只提取对话节奏和爽点结构"`，读完回来 `action=add`。',
          ].join('\n')
        }
        const lines = [`# 底层写作技能（${data.skills.length} 条，勾选 ${data.skills.filter((s) => s.enabled).length} 条）`, '']
        for (const skill of data.skills) {
          lines.push(`- ${skill.enabled ? '[x]' : '[ ]'} \`${skill.id}\` ${skill.title} · ${skill.genre || '通用'} · ${skill.rules.length} 条`)
          for (const rule of skill.rules.slice(0, 2)) lines.push(`    · ${rule}`)
        }
        lines.push('', `存盘：\`${skillPath(config)}\``)
        return lines.join('\n')
      } catch (error) {
        return fail(error)
      }
    },
  }

  /**
   * 自然度审计。
   *
   * 和 novel_audit 刻意分开：体检判"该有的有没有、冲突没冲突"，它的每一条都是硬结论；
   * 这里判"叙述有没有替读者把该他自己走的那一步走完"，没有对错，只有"相对这本书
   * 自己偏了多少"。分开之后：用户能单独关掉它，它也不会把文学建议混进"必须处理"的统计。
   *
   * 三条原则写进回执里，因为它们决定这个工具该怎么用：
   *   1. 不出 bad —— 自然度不进上架判断；
   *   2. 不出总分 —— 分数会变成优化目标，模型会去迎合它（把段尾全删、把句子全写短）；
   *   3. 不改正文 —— rewrite 只出任务单，落盘必须经过作者的确认和 novel_write。
   */
  const novelNatural = {
    name: 'novel_natural',
    description:
      '自然度审计（独立于体检，**不产生"必须处理"**）：情绪重复解释、动作后补动机、段尾结论过密、因果链过完整、' +
      '对话只在递信息、每问必直答、场景细节稀薄、章末全部交代完、人物说话没差异。每条带原文片段、字符区间、' +
      '置信度和证据词，作者可以逐条判"这是误报"并记下来。**不出总分**——只给"相对这本书自己偏了多少"（全书/本卷两级基线）。' +
      'action=status 看报告；decide 记保留/忽略同类/接受（下次扫描就不报了）；rewrite 出改写任务单（不自动改正文）。',
    parameters: {
      type: 'object',
      properties: {
        novel: { type: 'string', description: '书名或目录名；只有一本书时可省略' },
        action: { type: 'string', enum: ['status', 'decide', 'rewrite'], description: '默认 status' },
        chapter: { type: 'number', description: '只看这一章' },
        from: { type: 'number', description: '章号区间起点' },
        to: { type: 'number', description: '章号区间终点' },
        types: {
          type: 'array',
          items: { type: 'string' },
          description: '只看这几类（emotion_explained / mind_explained / motive_explained / paragraph_closure / causal_chain / dialogue_flat / dialogue_direct / scene_thin / chapter_tied / voice_same）',
        },
        limit: { type: 'number', description: '每类最多列几条（默认 8）' },
        id: { type: 'string', description: 'action=decide/rewrite 用：那条提示的 id' },
        decision: { type: 'string', enum: ['keep', 'mute', 'accept', 'clear'], description: 'keep=这是误报，以后不再报（只作用于这一条）；mute=这一卷同类都别报（别的卷照旧）；accept=我认同这个建议，但正文还没改（问题**继续显示**，只是记下你的判断）；clear=撤销' },
        reason: { type: 'string', description: '为什么这么判（会存下来，以后能统计误报）' },
        arc: { type: 'string', description: 'action=decide + decision=mute 时按哪一卷忽略；不填=全书' },
        count: { type: 'number', description: 'action=rewrite 时给几个改法方向（默认 3）' },
      },
      additionalProperties: false,
    },
    output: textOut,
    async execute(args) {
      try {
        const item = resolveProject(config, args?.novel)
        const action = String(args?.action || 'status')
        // 未知 action 不能静默当 status（HTTP 那边同一条规矩）
        if (!['status', 'decide', 'rewrite'].includes(action)) {
          return fail(new Error(`不认识的 action：${action}（可用 status / decide / rewrite）`))
        }

        if (action === 'decide') {
          const id = String(args?.id || '')
          if (!id) {
            return fail(new Error('decide 需要 id。先跑 action=status，从每条下面的 id 那一行抄过来。'))
          }
          // 从当前扫描里找出这条，把 type/chapter/arc 一并记进决定里——
          // 只凭 id 存的话，以后想统计"哪类最常被判误报"就没法归组了。
          const now = scanNatural(item.project, item.dir, { limit: 60, decisions: false })
          const hit = now.findings.find((f) => f.id === id)
          // 找不到就直说，别让 recordDecision 抛一句"需要 type"——那读起来像是参数用错了，
          // 实际是"这句话已经不在稿子里了"（id 跟的是文本本身）。
          if (!hit && !String(args?.type || '')) {
            return fail(
              new Error(
                `这条 id 不在当前的扫描结果里（${id}）。多半是正文改过了——原句不在了，这条本来也该消失。先跑一次 action=status 看现在的列表。`,
              ),
            )
          }
          const r = recordDecision(item.dir, {
            id,
            type: String(args?.type || (hit && hit.type) || ''),
            decision: String(args?.decision || 'keep'),
            reason: String(args?.reason || ''),
            chapter: Number(args?.chapter) || (hit ? hit.chapter : 0),
            arc: String(args?.arc || (hit ? hit.arc : '')),
            text: hit ? hit.text : '',
          })
          const what =
            r.decision === 'keep'
              ? '这条保留，以后不再报（id 跟的是那句话本身；那句话改掉了，这条自然消失）'
              : r.decision === 'mute'
                ? `这一卷的「${NATURAL_TYPES[hit ? hit.type : ''] || '同类'}」以后都不报了（范围：${args?.arc || '全书'}）`
                : r.decision === 'accept'
                  ? '记下了「你认同这条」。正文没动，所以它**还会继续显示**——要真正消掉它得改文本：先 action=rewrite 出任务单，改完用 novel_write 落盘（有备份）。'
                  : '已撤销这条决定'
          return [`## 记下了：${what}`, '', `- id：\`${id}\``, `- 存在：\`${item.dir}\\${'_natural.json'}\``].join('\n')
        }

        const result = scanNatural(item.project, item.dir, {
          chapter: args?.chapter,
          from: args?.from,
          to: args?.to,
          types: args?.types,
          limit: Math.max(1, Math.min(40, Number(args?.limit) || 8)),
        })

        if (action === 'rewrite') {
          const id = String(args?.id || '')
          // 找不到就用**不套决定**的扫描再找一遍。
          // "还要不要继续报"和"要不要改这条"是两件事：作者完全可能先点了"保留"，
          // 过两天又改主意想把那段改掉。保留过就出不了任务单，是很别扭的。
          const pool = result.findings.some((f) => f.id === id)
            ? result
            : scanNatural(item.project, item.dir, { limit: 60, decisions: false })
          const hit = pool.findings.find((f) => f.id === id)
          if (!hit) {
            return fail(
              new Error(
                `没找到 id 为 ${id} 的提示。正文可能已经改过了——改过之后原句不在了，这条本来就该消失。先跑 action=status 看现在有哪些。`,
              ),
            )
          }
          return renderRewriteBrief(pool, hit, args?.count)
        }

        return renderNaturalReport(result, { limit: Math.max(1, Math.min(40, Number(args?.limit) || 8)) })
      } catch (error) {
        return fail(error)
      }
    },
  }

  const all = [
    novelOpen,
    novelNew,
    novelList,
    novelStatus,
    novelBible,
    novelOutline,
    novelPlan,
    novelContext,
    novelWrite,
    novelLedger,
    novelAudit,
    novelVoice,
    novelStyle,
    novelSkill,
    novelAnchor,
    novelFreeze,
    novelHandoff,
    novelReconcile,
    novelSearch,
    novelExport,
    novelGuide,
    novelDoc,
    novelPen,
    novelNatural,
    novelAuto,
  ]
  // novel_open 的回执要报"哪些工具打开了"，而它自己在这个数组里是同一次构建的产物——
  // 这里把名单填进它闭包里的那个数组，避免再抄一份会漂移的名字列表。
  toolNames.push(...all.map((t) => t.name))
  return all
}

// ---------------------------------------------------------------------------
// 渲染（给模型的紧凑视图）
// ---------------------------------------------------------------------------

function renderBible(project) {
  const out = [`# 《${project.title}》设定集`, '']
  const style = project.style
  const concept = project.concept || {}
  out.push('## 构想')
  out.push('')
  out.push(
    [
      concept.logline ? `- 一句话：${concept.logline}` : '',
      concept.sellingPoints && concept.sellingPoints.length ? `- 卖点：${concept.sellingPoints.join('；')}` : '',
      concept.mainArc ? `- 主线：${concept.mainArc}` : '',
      concept.ending ? `- 结局：${concept.ending}` : '',
    ]
      .filter(Boolean)
      .join('\n') || '（还没写。开书清单要求：一句话 + 主线走向）',
  )
  out.push('')
  out.push('## 文风')
  out.push('')
  out.push(
    [
      style.pov ? `- 视角：${style.pov}` : '',
      style.tense ? `- 时态：${style.tense}` : '',
      style.tone ? `- 基调：${style.tone}` : '',
      style.voice ? `- 语感：${style.voice}` : '',
      style.taboos.length ? `- 禁忌：${style.taboos.join('；')}` : '',
      style.rules.length ? `- 规矩：${style.rules.join('；')}` : '',
    ]
      .filter(Boolean)
      .join('\n') || '（还没设）',
  )
  out.push('')
  out.push(`## 人物（${project.characters.length}）`)
  out.push('')
  if (!project.characters.length) out.push('（还没有人物。先写 3–5 个核心人物，别一次写 30 个）')
  for (const c of project.characters) {
    const rows = [
      c.voice ? `声音：${c.voice}` : '',
      c.speech && c.speech.length && LENGTH_LEVELS[c.speech.length] ? `台词长度：${LENGTH_LEVELS[c.speech.length].label}` : '',
      c.speech && c.speech.marks && c.speech.marks.length ? `签名：${c.speech.marks.join('、')}` : '',
      c.speech && c.speech.evade ? `不想答时：${c.speech.evade}` : '',
      c.tics && c.tics.length ? `口头禅：${c.tics.join('、')}` : '',
      c.taboo && c.taboo.length ? `绝不说：${c.taboo.join('、')}` : '',
      // voiceStages 里 from 非法（"三十"、漏写）的那几段**不会生效**，但它们仍留在数组里
      // （不丢作者原文）。以前这里直接印 `第${[0].from}章起` → 「第0章起」，看着像生效了。
      c.voiceStages && c.voiceStages.length
        ? (() => {
            const live = c.voiceStages.filter((s) => Number(s.from) > 0)
            const dead = c.voiceStages.length - live.length
            const tail = dead ? `${dead} 段起点无效、不会生效` : `第${live[0].from}章起…`
            return `声音阶段：${c.voiceStages.length} 段（${tail}）`
          })()
        : '',
      c.tic ? `习惯：${c.tic}` : '',
      c.want || c.fear ? `想要 ${c.want || '—'} ｜ 怕 ${c.fear || '—'}` : '',
      c.knows.length ? `知情：${c.knows.join('；')}` : '',
      c.lastChapter ? `上次出场：第${c.lastChapter}章` : '',
    ].filter(Boolean)
    out.push(`- **${c.name}**${c.role ? `（${c.role}）` : ''}${rows.length ? ` · ${rows.join(' · ')}` : ''}`)
  }
  out.push('')
  out.push(`## 人物关系（${project.relations.length}）`)
  out.push('')
  if (!project.relations.length) {
    out.push('（还没有关系。每个人物至少连一条——关系是冲突的来源）')
  }
  for (const r of project.relations) {
    out.push(`- ${r.a} — ${r.b}：${r.kind}${r.note ? `（${r.note}）` : ''}`)
  }
  out.push('')
  out.push(`## 伏笔 / 线索（未回收 ${project.threads.filter((t) => t.status === 'open').length} / 共 ${project.threads.length}）`)
  out.push('')
  if (!project.threads.length) out.push('（还没埋线）')
  for (const t of project.threads) {
    const bits = [
      t.status === 'paid' ? `已回收${t.payoffAt ? `（第${t.payoffAt}章）` : ''}` : t.status === 'dropped' ? '已放弃' : '待回收',
      t.plantedAt ? `第${t.plantedAt}章埋` : '',
      t.dueBy ? `第${t.dueBy}章前收` : '',
      t.lastTouched ? `上次碰到第${t.lastTouched}章` : '',
      t.note,
    ].filter(Boolean)
    out.push(`- ${t.id} **${t.title}** · ${bits.join(' · ')}`)
  }
  out.push('')
  out.push(`## 世界规则（${project.world.length}）`)
  out.push('')
  if (!project.world.length) out.push('（还没写）')
  const worldGroups = new Map()
  for (const w of project.world) {
    if (!worldGroups.has(w.category)) worldGroups.set(w.category, [])
    worldGroups.get(w.category).push(w)
  }
  for (const [category, list] of worldGroups) {
    out.push(`### ${category}`)
    for (const w of list) {
      out.push(`- **${w.topic}**${w.revealed ? '' : '（未揭示，别在正文里讲明白）'}：${w.rule}`)
    }
    out.push('')
  }
  out.push(`## 既成事实（最近 ${Math.min(15, project.facts.length)} / 共 ${project.facts.length}）`)
  out.push('')
  if (!project.facts.length) out.push('（还没记）')
  for (const f of project.facts.slice(-15)) out.push(`- ${f.at ? `[第${f.at}章] ` : ''}${f.text}`)
  return out.join('\n')
}

/**
 * 大纲全表。
 *
 * 为什么要分页：一本书 380 章时，这张表是六万七千字符——一次工具调用就能把
 * 半个上下文窗口吃掉，而调用它的往往只是想知道"现在到第几章了"。
 * 所以默认最多列 80 张，超了就明说被截断、并给出 from/to 的翻页写法。
 */
function renderOutline(project, opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  // 表格是 markdown，`|` 是列分隔符。章卡标题里写「雪夜|第一」（用竖线分隔副标题是常见
  // 写法）会把这行顶到状态列去，整张表的列全错位；换行同理会把一行拆成两行。
  const cell = (v) => String(v == null ? '' : v).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
  // 截断要留痕迹。以前的 160/200/90 三处是裸 slice：断在词里、也不说"还有"，
  // 读的人以为卷摘要就到这里为止；同一屏上 4967 行那处却规规矩矩加了 `…`。
  const clip = (v, n) => {
    const t = String(v == null ? '' : v)
    return t.length > n ? `${t.slice(0, n)}…` : t
  }
  // summaryText 要 dir：不传的话「正文丢了」那一节在 novel_outline 里一个字都没有
  // （novel_status 传了），同一本书两个工具说着两套话。
  const out = [`# 《${project.title}》大纲`, '', summaryText(project, o.dir), '']
  if (project.arcs.length) {
    out.push('## 卷')
    out.push('')
    for (const arc of project.arcs) {
      const own = project.chapters.filter((c) => c.arc === arc.id && c.status !== 'cut')
      const done = own.filter((c) => c.status === 'final').length
      // 卷目标有的写得极长（《某长篇》十卷光这一项就两万字符）。表是给人看结构的，
      // 不是给模型背原文的——截到 300 字，想读全文用 novel_status 或直接看 novel.json。
      const goal = arc.goal ? `：${clip(arc.goal, 300)}` : ''
      out.push(`- **${arc.id} ${arc.title}**（${arc.status} · 定稿 ${done}/${own.length}）${goal}`)
      if (arc.beats.length) for (const beat of arc.beats) out.push(`  - ${clip(beat, 160)}`)
      if (arc.summary) out.push(`  - 卷摘要：${clip(arc.summary, 200)}`)
    }
    out.push('')
  }
  // 部（L2 摘要层）：写进去之后以前**任何只读视图都不渲染**，模型据此以为部根本没存下来，
  // 于是每轮重写一遍。这里给一行；摘要只印开头，全文看 novel_status / novel.json。
  if (project.parts.length) {
    out.push('## 部')
    out.push('')
    for (const part of project.parts) {
      const own = project.arcs.filter((a) => (part.arcs || []).includes(a.id)).length
      const frozen = part.summaryFrozen ? ' · 摘要已冻结' : ''
      const head = part.summary ? `：${clip(part.summary, 200)}` : '（还没写部摘要）'
      out.push(`- **${part.id} ${part.title}**（含 ${own} 卷${frozen}）${head}`)
    }
    out.push('')
  }
  const all = [...project.chapters].sort((a, b) => a.no - b.no).filter((c) => c.status !== 'cut')
  const from = Number(o.from) || 0
  const to = Number(o.to) || 0
  const ranged = Boolean(from || to)
  const pool = ranged ? all.filter((c) => (!from || c.no >= from) && (!to || c.no <= to)) : all
  const cap = Math.max(20, Number(o.limit) || 80)
  const line = (card) => {
    // 目标/冲突/转折合成一格，先拼再截再转义：先转义会让 `\|` 里的反斜杠也算进长度。
    const tri = clip([card.goal, card.conflict, card.turn].filter(Boolean).join(' / '), 90)
    return `| ${card.no} | ${cell(card.title)}${card.arc ? `（${cell(card.arc)}）` : ''} | ${cell(STATUS_WORD[card.status] || card.status)} | ${card.words || '—'} | ${cell(tri) || '—'} |`
  }
  out.push(`## 章卡（共 ${all.length}）`)
  out.push('')
  if (!all.length) {
    // 单边给 from/to 时，另一侧是 0，以前 `from || all[0].no` 在空数组上取 `.no` 直接崩：
    // 回执只有「## 没做成 / Cannot read properties of undefined」。空书不是错，说明白就行。
    out.push(project.chapters.length ? '（全书的章卡都标了 cut）' : '（还没有章卡。用 `novel_outline({ chapters: [...] })` 建第一张。）')
    return out.join('\n')
  }
  out.push('| 章 | 标题 | 状态 | 字数 | 目标 / 冲突 / 转折 |')
  out.push('| --- | --- | --- | --- | --- |')
  const truncated = pool.length > cap
  // 折叠行里那个数字以前是用**章号差**当张数（b - a + 1）：41 张连号卡中间藏了 37 张，
  // 印成「中间 899 张没列」。章号会跳（cut 掉的、改过号的、导入书从 101 起），
  // 所以这里只能数**张数**，范围单独括出来。
  const hidden = Math.max(0, pool.length - cap)
  const hint = (a, b) => `| … | 中间 ${hidden} 张没列（第 ${a}–${b} 章） | | | 用 \`novel_outline({ from: ${a}, to: ${b} })\` 看 |`
  if (!truncated) {
    for (const card of pool) out.push(line(card))
  } else if (o.tail) {
    // 写回执要的是"刚动过的那几张"：列最后 cap 张
    out.push(hint(pool[0].no, pool[pool.length - cap - 1].no))
    for (const card of pool.slice(-cap)) out.push(line(card))
  } else {
    // 读全表要的是"开头和最近"：两头各列一半，中间折起来
    const head = Math.ceil(cap / 2)
    const tail = cap - head
    for (const card of pool.slice(0, head)) out.push(line(card))
    out.push(hint(pool[head].no, pool[pool.length - tail - 1].no))
    for (const card of pool.slice(-tail)) out.push(line(card))
  }
  out.push('')
  if (truncated) {
    out.push(
      `> 表被截短了：这本书有 ${all.length} 张卡，这里只列了 ${cap} 张。` +
        '整表对上下文不划算——翻页用 `novel_outline({ from: 120, to: 200 })`，' +
        '只想看进度用 `novel_status`。',
    )
  } else if (ranged) {
    if (!pool.length) {
      out.push(`> 第 ${from || '?'}–${to || '?'} 章之间一张卡都没有（全书 ${all.length} 张卡）。`)
    } else {
      out.push(`> 只列了第 ${pool[0].no}–${pool[pool.length - 1].no} 章（全书 ${all.length} 张卡）。`)
    }
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------
// HTTP：给面板用
// ---------------------------------------------------------------------------

/**
 * 跨站写请求检查。
 *
 * 为什么需要：这些路由挂在宿主的 webServer 上，而它不做 Origin 校验（只绑 loopback）。
 * 浏览器里任何一个网页都能对 `http://127.0.0.1:<port>/dsh-novelist/...` 发请求——
 * 用 `content-type: text/plain` 还能绕开预检，因为服务端不看 Content-Type。
 * 于是"你随手打开的某个页面"可以替你 `/new` 建书、`/world/save` 清空设定、
 * `/reveal` 拉起资源管理器。写入不该由第三方页面触发。
 *
 * 判据只用一件事：带 Origin 的请求，Origin 的 host 必须与 Host 相同。
 * - 浏览器对同源请求：Origin 与 Host 一致 → 放行
 * - 浏览器对跨站请求：Origin 是攻击者的站点 → 拒绝
 * - 非浏览器客户端（curl、脚本）：不发 Origin → 放行（它们本来就能直接读写文件）
 */
function crossSiteWrite(req) {
  const method = String((req && req.method) || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  const headers = (req && req.headers) || {}
  const origin = String(headers.origin || '')
  if (!origin) return false
  const host = String(headers.host || '')
  try {
    return new URL(origin).host !== host
  } catch {
    // `Origin: null`（沙箱 iframe、file:// 页面）也是跨源，不能放
    return true
  }
}

function sendJson(res, status, payload) {
  // 请求体超限时服务端会先 destroy 连接；这时候再写响应只会再抛一次。
  if (!res || res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    let overflow = false
    const chunks = []
    req.on('data', (chunk) => {
      if (overflow) return
      size += chunk.length
      if (size > limit) {
        // 以前这里 resolve('')：路由把"太大"当成"空 body"，回一句"书名不能为空"
        // 这种业务错，而客户端其实是连接被重置。超限就说超限。
        overflow = true
        const error = new Error(`请求体超过 ${Math.round(limit / 1024 / 1024)} MB 上限`)
        error.statusCode = 413
        reject(error)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!overflow) resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => reject(error))
  })
}

/**
 * 面板要用的台账视图。
 * 为什么要单独整形：viewLedger 返回的是给装配器用的结构（含 Map），
 * 直接 JSON 化会把 statuses 序列化成 {}，面板上就会看到一片空。
 */
function ledgerPayload(project) {
  const view = viewLedger(project, { mode: 'full' })
  return {
    stats: ledgerStats(project),
    finalMax: view.finalMax,
    current: currentChapter(project),
    states: view.states.map((s) => ({ who: s.who, latest: s.latest, entries: s.entries.slice(0, 8) })),
    items: view.items.map((i) => ({ name: i.name, current: i.current, chain: i.chain })),
    timeline: view.timeline.slice(-60),
    loose: view.loose.slice(-40),
    pending: view.pending.slice(-40),
    conflicts: ledgerConflicts(project),
  }
}

function detailPayload(item, config) {
  const { project } = item
  return {
    slug: project.slug,
    title: project.title,
    genre: project.genre,
    premise: project.premise,
    style: project.style,
    targetWords: project.targetWords,
    chapterWords: project.chapterWords,
    updatedAt: project.updatedAt,
    dir: item.dir,
    // 传 dir：面板顶部那个进度条读的就是这一份，它必须能自证"盘上到底有多少字"。
    summary: projectSummary(project, item.dir),
    concept: project.concept,
    readiness: checkReadiness(project, settingsOf(config).readiness),
    arcs: project.arcs,
    chapters: project.chapters.map((c) => ({
      no: c.no,
      title: c.title,
      status: c.status,
      words: c.words,
      targetWords: c.targetWords,
      arc: c.arc,
      goal: c.goal,
      conflict: c.conflict,
      turn: c.turn,
      ending: c.ending,
      pov: c.pov,
      place: c.place,
      time: c.time,
      summary: c.summary,
      characters: c.characters,
      threads: c.threads,
      // 章卡上的三类"声明"：面板要显示它们，否则写手看不出这一章挂了刀子/爽点/公文
      knife: c.knife || null,
      shuang: c.shuang || null,
      doc: c.doc || null,
      banned: c.banned || [],
      scenes: c.scenes || [],
    })),
    characters: project.characters,
    relations: project.relations,
    threads: project.threads,
    world: project.world,
    crew: project.crew,
    parts: project.parts,
    ledger: ledgerPayload(project),
    facts: project.facts.slice(-80),
  }
}

/** 世界观整体替换：按 topic 保留原 id，删掉的行就是删掉。 */
function applyWorld(project, items) {
  const byTopic = new Map(project.world.map((w) => [w.topic, w]))
  let maxId = 0
  for (const w of project.world) {
    const m = /^w(\d+)$/.exec(w.id || '')
    if (m) maxId = Math.max(maxId, Number(m[1]))
  }
  project.world = items.map((item) => {
    const old = byTopic.get(item.topic)
    if (old) return { ...old, ...item }
    maxId += 1
    return { id: `w${maxId}`, ...item }
  })
  return project.world.length
}

/** 大纲：只 upsert，不删除——删章卡会留下孤儿正文，那个交给 novel_outline 的 remove。 */
function applyOutline(project, parsed) {
  const arcByTitle = new Map()
  let realArcs = 0
  for (const raw of parsed.arcs) {
    // `未分卷` / `未登记卷（a9）` 是 formatOutline 自己造的两个辅助标题，**不是真卷**：
    //   未分卷          → 这批章还没挂卷，映射回空 arc
    //   未登记卷（a9）  → 章卡挂着一个不存在的卷 id，原样留着（那正是体检该报的事）
    // 以前它们会被当成用户起的卷名建出来，于是「打开面板 → 一个字不改 → 点保存」
    // 就凭空多出一卷「未分卷」，散章全被搬进去，开书清单那条「每卷都有卷目标与
    // 卷内节拍」当场从 ✓ 变 ✗，而回执只写了一句 ok。
    if (raw.loose) {
      // 真卷里可能正好有一卷就叫「未分卷」（作者自己起的名）。formatOutline 先按真卷
      // 输出一次 `# 未分卷`（带 `id：`），末尾又给散章补一个**无 id 的同名标题**——
      // 处理到后者时 `set` 一次就把前面真卷那条覆盖成 `{id:''}`，接着每张章卡
      // `card.arc = ''`，整卷的章被踢出卷。真卷的 id 优先：这个空 id 只在没登记过时放。
      if (!arcByTitle.has(raw.title)) arcByTitle.set(raw.title, { id: '' })
      continue
    }
    if (raw.placeholder) {
      arcByTitle.set(raw.title, { id: raw.placeholder })
      continue
    }
    realArcs += 1
    // **按 id 优先匹配**：面板里改个卷名，只按标题找就会新建一卷，旧的那卷连同挂在
    // 它下面的章一起悬空。id 是唯一不变的锚。
    let arc =
      (raw.id && project.arcs.find((a) => a.id === raw.id)) ||
      project.arcs.find((a) => a.title === raw.title)
    if (!arc) {
      arc = {
        id: raw.id && !project.arcs.some((a) => a.id === raw.id) ? raw.id : nextId(project.arcs, 'a'),
        title: raw.title,
        goal: '',
        beats: [],
        summary: '',
        status: 'planned',
        expectedChapters: 0,
        targetWords: 0,
      }
      project.arcs.push(arc)
    }
    // 改了名就改名。这一步以前没有——标题只在建卷时写一次，之后面板里改名它就只是
    // 匹配失败、然后建出一卷同名不同 id 的"新卷"。
    arc.title = raw.title
    if (raw.goal != null) arc.goal = raw.goal
    if (raw.beats) arc.beats = raw.beats
    if (raw.summary != null) arc.summary = raw.summary
    if (raw.status) arc.status = raw.status
    if (raw.expectedChapters != null) arc.expectedChapters = raw.expectedChapters
    if (raw.targetWords != null) arc.targetWords = raw.targetWords
    else if (raw.expectedChapters && raw.wordsPerChapter) arc.targetWords = raw.expectedChapters * raw.wordsPerChapter
    arcByTitle.set(raw.title, arc)
  }

  let touched = 0
  const skipped = []
  for (const raw of parsed.chapters) {
    // 章号必须是正整数。JSON 通道在工具层就拦了（novel_outline 的 chapters[]），
    // markdown 通道以前没有这层守卫：`## 0 序章` 一路走到 ensureCard(0) 崩在
    // undefined 上，回执只剩「## 没做成」。这里拦住并记下来，不许静默丢卡。
    const no = Number(raw.no)
    if (!Number.isInteger(no) || no < 1) {
      skipped.push(raw.no)
      continue
    }
    const card = ensureCard(project, no)
    if (raw.title) card.title = raw.title
    for (const key of ['goal', 'conflict', 'turn', 'ending', 'pov', 'place', 'time', 'summary']) {
      if (raw[key] != null) card[key] = raw[key]
    }
    if (raw.characters) card.characters = raw.characters
    if (raw.threads) card.threads = raw.threads
    if (raw.scenes) card.scenes = Array.isArray(raw.scenes) ? raw.scenes.map(String).filter(Boolean) : []
    if (raw.banned) card.banned = Array.isArray(raw.banned) ? raw.banned.map(String).filter(Boolean) : []
    // 发刀声明：只在这一栏真给了东西时才覆盖，不然改个标题会把刀卡抹掉
    if (raw.knife != null) {
      const kn = normalizeKnife(raw.knife)
      if (kn) card.knife = kn
    }
    if (raw.targetWords) card.targetWords = raw.targetWords
    if (raw.status) card.status = raw.status
    if (raw.arcTitle) {
      const arc = arcByTitle.get(raw.arcTitle) || project.arcs.find((a) => a.title === raw.arcTitle)
      // 只有真卷（有 id）才写回 card.arc：空 id 写进去等于把这张卡从卷里摘出来，
      // 那是"散章"该有的样子，不是"未分卷"这一卷该有的样子（见上面 raw.loose 那段）。
      if (arc && arc.id) card.arc = arc.id
    }
    touched += 1
  }
  project.chapters.sort((a, b) => a.no - b.no)
  return { arcs: realArcs, chapters: touched, skipped }
}

/**
 * 导出只为测试。
 *
 * `formatOutline → parseOutline → applyOutline` 是一次**往返**，而它最容易坏的地方
 * 恰恰是"往返之后盘上的东西变了"——这个在面板上表现为"我什么都没改，保存一下卷就
 * 多了一个"。走 HTTP 路由测要造 req/res，走工具测要造整本书，所以退一步测这个纯函数：
 * 喂一份 project，来回一趟，比对前后的 arcs / 章卡归属。
 */
export { applyOutline }

function registerRoutes(ctx, config, getAuto, surface = null) {
  return ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_SEGMENT,
    handler: async (req, res) => {
      try {
        if (crossSiteWrite(req)) {
          return sendJson(res, 403, { ok: false, error: '这个请求来自别的站点（Origin 与 Host 不一致），已拒绝。' })
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        let pathname = url.pathname
        if (pathname.startsWith(ROUTE_SEGMENT)) pathname = pathname.slice(ROUTE_SEGMENT.length)
        if (!pathname) pathname = '/'
        const method = req.method || 'GET'

        if (method === 'GET' && pathname === '/state') {
          const scan = scanProjects(config)
          return sendJson(res, 200, {
            ok: true,
            root: scan.root,
            unreadable: scan.unreadable,
            novels: scan.items.map((i) => ({
              slug: i.summary.slug,
              title: i.summary.title,
              genre: i.summary.genre,
              words: i.summary.words,
              targetWords: i.summary.targetWords,
              chapters: i.summary.chapters,
              threadsOpen: i.summary.threadsOpen,
              progress: i.summary.progress,
              updatedAt: i.summary.updatedAt,
              // 盘上真有正文的那一份口径。`words` 只是"卡上记着多少字"，
              // 正文被删/被改名之后它仍然乐观；这四个字段让面板能自己说清差在哪。
              wordsOnDisk: i.summary.wordsOnDisk,
              chaptersOnDisk: i.summary.chaptersOnDisk,
              missingCount: i.summary.missingCount,
              missingWords: i.summary.missingWords,
              missingSample: i.summary.missingSample,
            })),
          })
        }

        // ---- 工具面（常驻 / 按需）----
        // 面板上那个开关落到 _surface.json 的 mode 上。它不改注册，只改每个模型步
        // 现算的那个条件（lib/surface.js），所以切换是**立刻**生效的，不用重启。
        if (method === 'GET' && pathname === '/surface') {
          return sendJson(res, 200, { ok: true, surface: surface ? surface.stateOf(url.searchParams.get('agent') || '') : { mode: 'all' } })
        }

        if (method === 'POST' && pathname === '/surface') {
          if (!surface) return sendJson(res, 200, { ok: false, error: '工具面开关不可用' })
          const body = JSON.parse((await readBody(req)) || '{}')
          if (body.mode !== undefined) surface.setMode(body.mode)
          if (body.unlock) surface.unlock(String(body.unlock), { slug: body.slug })
          return sendJson(res, 200, { ok: true, surface: surface.stateOf(String(body.agent || '')) })
        }

        // ---- 自动推进 ----
        // 这三个口只做一件事：把顶栏那个开关的意图翻译成 _auto.json 里的一个字段，
        // 再让驱动在 agent 空闲时排下一轮。真正的写作仍然由模型在对话里做。
        if (method === 'GET' && pathname === '/auto') {
          const driver = getAuto ? getAuto() : null
          if (!driver) return sendJson(res, 200, { ok: true, supported: false, auto: null })
          return sendJson(res, 200, { ok: true, supported: true, auto: driver.stateOf(url.searchParams.get('slug') || '') })
        }

        if (method === 'POST' && pathname === '/auto') {
          const driver = getAuto ? getAuto() : null
          if (!driver) return sendJson(res, 200, { ok: false, error: '这个 profile 里没有 agents 服务，自动推进用不了' })
          const body = JSON.parse((await readBody(req)) || '{}')
          const out = await driver.configure(body.slug, {
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            maxChapters: body.maxChapters,
            reset: body.reset === true,
            // 面板点名的会话（"发到这个对话"）。不传就按"这本书上次那个 > 新开一个"。
            agentId: body.agentId,
            // 'new' = 一定新开一个；'reuse' = 只用上次那个，不新开。
            mode: body.mode,
            // 新开对话时用哪个工作区（面板里选的）。不传就沿用现有对话的工作区。
            cwd: body.cwd,
          })
          return sendJson(res, 200, { ok: true, auto: out })
        }

        if (method === 'POST' && pathname === '/auto/run') {
          const driver = getAuto ? getAuto() : null
          if (!driver) return sendJson(res, 200, { ok: false, error: '这个 profile 里没有 agents 服务，自动推进用不了' })
          const body = JSON.parse((await readBody(req)) || '{}')
          return sendJson(res, 200, { ok: true, result: driver.driveNow(body.slug) })
        }

        // ---- 新建 ----
        // 建一本书是纯机械操作（建目录 + 写 novel.json），模型没有参与的必要。
        // 工具 novel_new 和这个口走同一个 createProject —— 界面上点一下和在对话里说
        // "开一本新书"必须产生完全一样的项目。
        if (method === 'POST' && pathname === '/new') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const title = String(body.title || '').trim()
          if (!title) return sendJson(res, 200, { ok: false, error: '书名不能为空' })
          const created = createProject(config, {
            title,
            genre: body.genre,
            premise: body.premise,
            targetWords: body.targetWords,
            chapterWords: body.chapterWords,
            tone: body.tone,
            voice: body.voice,
            pov: body.pov,
          })
          return sendJson(res, 200, {
            ok: true,
            novel: { slug: created.project.slug, title: created.project.title, dir: created.dir },
          })
        }

        if (method === 'GET' && pathname === '/novel') {
          const slug = url.searchParams.get('slug') || ''
          const item = resolveProject(config, slug)
          return sendJson(res, 200, { ok: true, novel: detailPayload(item, config) })
        }

        if (method === 'GET' && pathname === '/chapter') {
          const slug = url.searchParams.get('slug') || ''
          const id = url.searchParams.get('id') || ''
          const item = resolveProject(config, slug)
          const card = chapterByIdOrNo(item.project, id)
          if (!card) return sendJson(res, 404, { ok: false, error: `没有这一章：${id}` })
          // 正文之外还要回一句"为什么是空的"。面板阅读器以前只拿到 `text: ''`，
          // 于是把"稿子丢了"画成「这一章还没有正文」——同一屏上面还写着「2,100 字」，
          // 两句话自相矛盾，最可能的解释是"面板坏了"。
          const readReport = { state: '', why: '' }
          const text = readChapterText(item.dir, card, { report: readReport })
          const ordered = [...item.project.chapters].sort((a, b) => a.no - b.no).filter((c) => c.status !== 'cut')
          const index = ordered.findIndex((c) => c.no === card.no)
          return sendJson(res, 200, {
            ok: true,
            chapter: {
              no: card.no,
              title: card.title,
              status: card.status,
              words: card.words,
              summary: card.summary,
              text,
              // ok / empty（还没写）/ blank / missing / unreadable
              textState: readReport.state || 'ok',
              textIssue: readReport.why || '',
              prev: index > 0 ? ordered[index - 1].no : null,
              next: index >= 0 && index < ordered.length - 1 ? ordered[index + 1].no : null,
            },
          })
        }

        if (method === 'GET' && pathname === '/world') {
          const item = resolveProject(config, url.searchParams.get('slug') || '')
          return sendJson(res, 200, { ok: true, text: formatWorld(item.project), count: item.project.world.length })
        }

        if (method === 'POST' && pathname === '/world/save') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const item = resolveProject(config, body.slug)
          // 空文本不许静默清空：面板里 textarea 还没加载出来、或者手滑全选删掉，
          // 一按保存就把整份世界观抹了，而成品稿子上什么都没了。
          // 要清空就必须显式说明（wipe:true）——"删"这个动作不能是顺手做出来的。
          const incoming = String(body.text == null ? '' : body.text)
          if (!incoming.trim() && item.project.world.length && body.wipe !== true) {
            return sendJson(res, 200, {
              ok: false,
              errors: [
                `文本是空的。这本书现在有 ${item.project.world.length} 条世界规则，这一保存会把它们全清掉。` +
                  '确实要清空就把 wipe 传 true；只是没改就想退出，直接关掉编辑框。',
              ],
            })
          }
          const parsed = parseWorld(incoming)
          if (parsed.errors.length) return sendJson(res, 200, { ok: false, errors: parsed.errors })
          applyWorld(item.project, parsed.items)
          saveProject(item.dir, item.project)
          return sendJson(res, 200, {
            ok: true,
            count: item.project.world.length,
            hidden: item.project.world.filter((w) => !w.revealed).length,
            text: formatWorld(item.project),
          })
        }

        if (method === 'GET' && pathname === '/outline') {
          const item = resolveProject(config, url.searchParams.get('slug') || '')
          return sendJson(res, 200, {
            ok: true,
            text: formatOutline(item.project),
            arcs: item.project.arcs.length,
            chapters: item.project.chapters.length,
          })
        }

        if (method === 'POST' && pathname === '/outline/save') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const item = resolveProject(config, body.slug)
          const parsed = parseOutline(body.text)
          if (parsed.errors.length) return sendJson(res, 200, { ok: false, errors: parsed.errors })
          const applied = applyOutline(item.project, parsed)
          saveProject(item.dir, item.project)
          return sendJson(res, 200, {
            ok: true,
            arcs: item.project.arcs.length,
            chapters: item.project.chapters.length,
            touched: applied.chapters,
            // 章号非法被拦下的那几个（`## 0 序章` 之类）。parseOutline 那边也会报，
            // 这里是最后一道：applyOutline 是导出给测试用的纯函数，别人也可能直接调它。
            skipped: applied.skipped || [],
            text: formatOutline(item.project),
          })
        }

        if (method === 'POST' && pathname === '/audit') {
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const item = resolveProject(config, body.slug)
          const s = settingsOf(config)
          const result = auditProject(item.project, item.dir, {
            focus: body.focus,
            limit: body.limit,
            rules: { ...s.audit, readiness: s.readiness, flaws: s.flaws },
          })
          return sendJson(res, 200, {
            ok: true,
            counts: result.counts,
            stats: result.stats,
            findings: result.findings,
            flaws: result.flaws,
          })
        }

        if (method === 'POST' && pathname === '/natural') {
          // 自然度：和 /audit 并列的**独立**通道。面板的"自然度"页签只从这里拿数，
          // 关掉它不影响体检，体检的"必须处理"里也永远不会有它。
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const item = resolveProject(config, body.slug)
          const action = String(body.action || 'status')
          // 未知 action 必须报错，不能静默当 status：前端拼错一个字母（stauts），
          // 拿回来是一份完整的报告，看着像成功，实际那个"decide"根本没执行。
          if (!['status', 'decide', 'rewrite'].includes(action)) {
            return sendJson(res, 400, {
              ok: false,
              error: `不认识的 action：${action}（可用 status / decide / rewrite）`,
            })
          }
          if (action === 'decide') {
            const id = String(body.id || '')
            if (!id) return sendJson(res, 400, { ok: false, error: 'decide 需要 id（从 findings[].id 抄）' })
            const decision = String(body.decision || 'keep')
            if (!['keep', 'mute', 'accept', 'clear'].includes(decision)) {
              return sendJson(res, 400, { ok: false, error: `decision 只能是 keep / mute / accept / clear，收到 ${decision}` })
            }
            const hit = scanNatural(item.project, item.dir, { limit: 60, decisions: false }).findings.find((f) => f.id === id)
            const r = recordDecision(item.dir, {
              id,
              type: String(body.type || (hit && hit.type) || ''),
              decision,
              reason: String(body.reason || ''),
              chapter: Number(body.chapter) || (hit ? hit.chapter : 0),
              arc: String(body.arc || (hit ? hit.arc : '')),
              text: hit ? hit.text : '',
            })
            return sendJson(res, 200, { ok: true, ...r })
          }
          const result = scanNatural(item.project, item.dir, {
            chapter: body.chapter,
            from: body.from,
            to: body.to,
            types: body.types,
            limit: body.limit,
          })
          if (action === 'rewrite') {
            const id = String(body.id || '')
            // 同工具里那条注释：保留过的也能出任务单，所以用不套决定的扫描兜底
            const pool = result.findings.some((f) => f.id === id)
              ? result
              : scanNatural(item.project, item.dir, { limit: 60, decisions: false })
            const hit = pool.findings.find((f) => f.id === id)
            return sendJson(res, hit ? 200 : 404, {
              ok: Boolean(hit),
              id,
              brief: hit ? renderRewriteBrief(pool, hit, body.count) : '',
              why: hit ? '' : '这条已经不在现在的扫描结果里了（正文改过，或者被标成了保留）',
            })
          }
          return sendJson(res, 200, {
            ok: true,
            scope: result.scope,
            title: result.title,
            counts: result.counts,
            totals: result.totals,
            findings: result.findings,
            chapters: result.chapters,
            baselines: result.baselines,
            trends: result.trends,
            voice: result.voice,
            decisions: result.decisions,
            types: NATURAL_TYPES,
            text: renderNaturalReport(result, { limit: body.limit }),
          })
        }

        if (method === 'POST' && pathname === '/pool') {
          // 炼化池：待蒸馏的样本书清单（路径 / 分组 / 标签 / 炼没炼过）。
          // kind=skill 时读写技能池（_skill-pool.json），结构完全一样，逻辑复用。
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const action = String(body.action || 'view')
          const kind = String(body.kind || 'style') === 'skill' ? 'skill' : 'style'
          const poolOpts = kind === 'skill' ? { file: SKILL_POOL_FILE } : {}
          // 写操作的返回值里 pool 是嵌套的，摊平后再回给面板——面板只认 items/groups 在顶层
          const flat = (result) => {
            const { pool: next, ...rest } = result || {}
            return { ...rest, ...(next || {}) }
          }
          if (action === 'add') {
            const result = addFiles(config, body.paths || [], poolOpts)
            return sendJson(res, 200, { ok: true, ...result.pool, added: result.added, skipped: result.skipped })
          }
          if (action === 'update') {
            const result = updateItem(config, body.id, body.patch || {}, poolOpts)
            return sendJson(res, result.ok ? 200 : 404, flat(result))
          }
          if (action === 'remove') {
            const result = removeItem(config, body.id, poolOpts)
            return sendJson(res, result.ok ? 200 : 404, flat(result))
          }
          if (action === 'group') {
            const op = String(body.op || 'create')
            if (op === 'create') return sendJson(res, 200, flat(createGroup(config, body.group || {}, poolOpts)))
            if (op === 'update') {
              const result = updateGroup(config, body.id, body.patch || {}, poolOpts)
              return sendJson(res, result.ok ? 200 : 404, flat(result))
            }
            if (op === 'remove') {
              const result = removeGroup(config, body.id, poolOpts)
              return sendJson(res, result.ok ? 200 : 404, flat(result))
            }
          }
          if (action === 'commands') {
            const result = kind === 'skill' ? buildSkillCommands(config, poolOpts) : buildCommands(config, poolOpts)
            return sendJson(res, 200, { ok: true, ...result })
          }
          if (action === 'mark') {
            const result = markRefined(config, body.paths || [], body.styleId || '', poolOpts)
            return sendJson(res, 200, { ok: true, ...result.pool, changed: result.changed })
          }
          // 不认识的 action 以前会静静回落成"看一遍"，面板写错了也看不出来。
          if (action !== 'view') {
            return sendJson(res, 400, { ok: false, error: `不认识的 action：${action}（可用 add / update / remove / group / commands / mark / view）` })
          }
          return sendJson(res, 200, { ok: true, ...loadPool(config, poolOpts) })
        }

        if (method === 'POST' && pathname === '/skills') {
          // 底层写作技能库：勾选中的技能会进 novel_context 的硬约束。
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const action = String(body.action || 'view')
          if (action === 'add') {
            const result = addSkill(config, body)
            if (!result.ok) return sendJson(res, 400, result)
            const marked = markRefined(config, body.sourceFiles || [], result.skill.id, { file: SKILL_POOL_FILE })
            return sendJson(res, 200, { ok: true, skill: result.skill, skills: result.skills, marked: marked.changed })
          }
          if (action === 'toggle') {
            const result = toggleSkill(config, body.id, body.enabled !== false)
            return sendJson(res, result.ok ? 200 : 404, result)
          }
          if (action === 'update') {
            const result = updateSkill(config, body.id, body.patch || {})
            return sendJson(res, result.ok ? 200 : 404, result)
          }
          if (action === 'remove') {
            const result = removeSkill(config, body.id)
            return sendJson(res, result.ok ? 200 : 404, result)
          }
          if (action === 'brief') {
            return sendJson(res, 200, {
              ok: true,
              text: skillBrief({
                files: body.files || [],
                title: body.title || '',
                genre: body.genre || '',
                requirements: body.requirements || '',
              }),
            })
          }
          if (action !== 'view' && action !== 'list') {
            return sendJson(res, 400, { ok: false, error: `不认识的 action：${action}（可用 add / toggle / update / remove / brief / view）` })
          }
          return sendJson(res, 200, { ok: true, skills: loadSkills(config).skills, path: skillPath(config) })
        }

        if (method === 'POST' && pathname === '/style') {
          // 文风看板：标尺 / 文风库 / 卷级漂移。只有 action=use 会写盘。
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const action = String(body.action || 'view')
          if (action !== 'view' && action !== 'use') {
            return sendJson(res, 400, { ok: false, error: `不认识的 action：${action}（可用 view / use）` })
          }
          const item = resolveProject(config, body.slug)
          if (action === 'use') {
            const record = loadStyle(config, body.style || '')
            if (!record) return sendJson(res, 404, { ok: false, error: `文风库里没有这份：${body.style || '（没给 style）'}` })
            const applied = applyStyle(item.project, record, { force: Boolean(body.force) })
            if (!applied.ok) return sendJson(res, 400, { ok: false, error: applied.reason, code: applied.code || '' })
            saveProject(item.dir, item.project)
            return sendJson(res, 200, {
              ok: true,
              bound: record.label || record.id,
              rules: (item.project.style.rules || []).length,
            })
          }
          const list = listStyles(config, {})
          const drift = driftReport(item.project, item.dir, {
            readText: (dir, card) => readChapterText(dir, card),
          })
          return sendJson(res, 200, {
            ok: true,
            dims: STYLE_DIMS.map((d) => ({ key: d.key, label: d.label, unit: d.unit, rate: Boolean(d.rate) })),
            profile: item.project.style.profile || null,
            settings: {
              pov: item.project.style.pov || '',
              tense: item.project.style.tense || '',
              tone: item.project.style.tone || '',
              voice: item.project.style.voice || '',
              rules: item.project.style.rules || [],
              taboos: item.project.style.taboos || [],
              whitelist: item.project.style.whitelist || [],
              sample: item.project.style.sample || '',
            },
            library: {
              dir: list.dir,
              total: list.total,
              items: list.items.slice(0, 40).map((m) => ({
                id: m.id,
                label: m.label || m.id,
                genre: m.genre || '',
                at: m.at || '',
                chapters: m.chapters || 0,
                words: m.words || 0,
                gates: m.gates || 0,
              })),
            },
            drift: drift.enough
              ? {
                  kind: drift.anchor.kind,
                  card: drift.anchor.card ? drift.anchor.card.no : null,
                  base: drift.base,
                  baseSpread: drift.baseSpread,
                  cards: drift.cards,
                  points: drift.points
                    .slice()
                    .sort((a, b) => b.excess - a.excess)
                    .slice(0, 6)
                    .map((p) => ({ no: p.card.no, title: p.card.title, score: p.score, excess: Math.round(p.excess), level: p.level.label })),
                }
              : null,
          })
        }

        if (method === 'POST' && pathname === '/context') {
          // 上下文包预览：面板里能看见"下一章会拿到什么"，不用切回对话去调工具。
          // 只读——buildContext 不写盘。
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const item = resolveProject(config, body.slug)
          const pack = buildContext(item.project, item.dir, {
            chapter: body.chapter,
            budget: body.budget,
            strictCard: Boolean(settingsOf(config).gate.strictCard),
          })
          return sendJson(res, 200, {
            ok: true,
            chapter: pack.chapterNo,
            words: pack.words,
            budget: pack.budget,
            used: pack.used,
            omitted: pack.omitted,
            hasCard: pack.hasCard,
            text: pack.text,
          })
        }

        if (method === 'POST' && pathname === '/export') {
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const item = resolveProject(config, body.slug)
          // 面板传的参数要原样接住：只接 format / onlyFinal 时，界面上选了章号区间
          // 也照样导全书，而回执一切正常——用户只会以为"过滤坏了"。
          const result = exportBook(config, item, {
            format: body.format,
            onlyFinal: body.onlyFinal,
            from: body.from,
            to: body.to,
            out: body.out,
          })
          return sendJson(res, 200, { ok: true, ...result })
        }

        if (method === 'POST' && pathname === '/reveal') {
          const raw = await readBody(req)
          const body = raw ? JSON.parse(raw) : {}
          const item = resolveProject(config, body.slug)
          revealInFileManager(body.root === true ? rootDir(config) : item.dir)
          return sendJson(res, 200, { ok: true, path: item.dir })
        }

        return sendJson(res, 404, { ok: false, error: `unknown ${method} ${pathname}` })
      } catch (error) {
        // 只有"请求本身太大"有独立状态码；其余一律 400。
        // 不去猜"这个错是参数错还是内部错"——猜错了反而更难查。
        const status = Number(error && error.statusCode) || 400
        return sendJson(res, status, { ok: false, error: error && error.message ? error.message : String(error) })
      }
    },
  })
}

// ---------------------------------------------------------------------------
// 挂载
// ---------------------------------------------------------------------------

export function apply(ctx, config = {}) {
  const root = rootDir(config)
  try {
    fs.mkdirSync(root, { recursive: true })
  } catch {
    /* 建不出来就让工具调用时报错，别在加载期炸掉整个 profile */
  }

  // ---- 工具面（常驻 / 按需）----
  // 24 个工具的定义挂在每一轮上下文里，跟这一轮写不写小说无关。按需模式下模型只看得见
  // novel_open / novel_list 两个入口，调一次 open 之后下一步就整套可见。
  // 判定函数每 step 每工具都会被调一次（23 × step），所以它不碰盘、也不抛错。
  const surface = createSurface(config)

  // ---- 自动推进 ----
  // 它靠宿主注入的 agents 服务排"下一轮"消息。这里用 ctx.get 探测、用 ctx.inject
  // 声明依赖：没有 agents 的 profile 里插件照样要能开（书库、面板、导出都不依赖它），
  // 但一旦有，就必须在它挂载完成之后再取，否则拿到的是半个对象。
  let auto = null
  // inject 就绪前发生的工具调用先攒在这里，等驱动装好回灌——
  // 否则"用户先点了开关、模型后调工具"这条最常见的顺序会绑不上书。
  const earlyBooks = new Map()
  const noteBook = (agentId, slug) => {
    const id = String(agentId || '')
    const name = String(slug || '').trim()
    if (!id || !name) return
    earlyBooks.set(id, name)
    // 只增不减的话，一个长跑的 profile 里这条 map 会按"历史上开过多少个会话"长下去。
    // 它只是"驱动装好之前先攒着"的暂存区，攒够 64 个就丢最老的——被丢的那些
    // 在驱动装好之后也还能靠下一次工具调用重新绑上。
    if (earlyBooks.size > 64) earlyBooks.delete(earlyBooks.keys().next().value)
    try {
      auto?.noteBook(id, name)
    } catch {
      /* 记不上只是开关绑不上，不该让工具失败 */
    }
  }

  // 只有这些工具代表"这个会话在写这本书"。只读工具（novel_status / novel_search /
  // novel_audit / novel_export …）不该改绑定：查一眼别的书就把自动推进的归属抢走，
  // 是那种"什么都没干，开关却绑到另一本书上"的来源。
  const WRITE_TOOLS = new Set([
    'novel_new',
    'novel_bible',
    'novel_outline',
    'novel_plan',
    'novel_context',
    'novel_write',
    'novel_ledger',
    'novel_freeze',
    'novel_auto',
    // 这三个也会往书里写：novel_style 的 use 绑标尺、novel_pen 的 apply 改写、
    // novel_anchor 的 setAnchor 钉锚点。漏掉它们的话，只做过这些事的会话不会被
    // 记成"在写这本书"，面板点开关时 pickAgent 可能挑到另一个会话，开关亮着不动。
    'novel_style',
    'novel_pen',
    'novel_anchor',
    // novel_open 带可选 novel：调它就是"我要写这本"，顺手绑定省掉之后一次确认。
    'novel_open',
  ])

  // 当前步骤是哪个 agent 在调工具。拿不到返回 ''（调用方一律按"认不出"处理：放行）。
  const getAgentId = () => {
    try {
      const svc = ctx.get('agents')
      const agent = svc && typeof svc.currentInitiator === 'function' ? svc.currentInitiator() : null
      return agent && agent.id ? String(agent.id) : ''
    } catch {
      return ''
    }
  }

  for (const tool of buildTools(config, () => auto, surface, getAgentId)) {
    const original = tool.execute
    // 总是包一层记录，其余字段原样透传（少一个 name/description/parameters 都会静默失效）。
    // agents 服务**每次执行时现取**，不在 apply 里判断一次：它可能比本插件晚挂载，
    // 那种 profile 里"先探测再决定"会让绑定永远不发生，而且不报错。
    const wrapped = {
      ...tool,
      // 线上那份 parameters 是深拷贝：别名字段标记在这一处抹掉（见 stripAliasMarkers），
      // 键名闸仍然读 tool.parameters 那份（= 模块里的 schema 常量，标记还在）。
      parameters: stripAliasMarkers(tool.parameters),
      execute: async (...args) => {
        // 统一枚举闸：schema 里声明了 enum 的顶层参数，在执行前拦一次。
        //
        // 为什么在包装层而不是各个工具里：17 个带 enum 的参数，逐个加必然漏。
        // 而宿主不保证替我们执行 enum 约束，拼错的枚举在写路径上是会毁稿的——
        // 实测 mode:'apend' 落进 replace 分支，2083 字的章被 121 字顶掉、回执照写「已落盘」；
        // status:'fianl' 静默丢弃、章卡还是 draft；export.format:'txx' 静默按 md 导。
        // 这和 1.10.0 修的 novel_pen action:'scna' 是同一个形状，那一次它真的改了正文。
        //
        // 放在最前面而不是 WRITE_TOOLS 分支里：只读工具的拼错同样会给出"看着像成功"的结果
        // （search.scope:'txt' 等价于 all，回执 12 条命中）。
        const input = args && args[0]
        if (input && typeof input === 'object' && !Array.isArray(input)) {
          const props = (tool.parameters && tool.parameters.properties) || {}
          const lenient = LENIENT_ENUMS[tool.name] || []
          for (const [key, prop] of Object.entries(props)) {
            if (!prop || !Array.isArray(prop.enum)) continue
            // 这几个是**故意**宽容的：值不在集合里时实现会归一或回落到默认，
            // 属于"随手写也能用"而不是"拼错"。拦了会破坏既有行为（smoke 里有断言）。
            if (lenient.includes(key)) continue
            const value = input[key]
            // undefined / null / '' 都算"没给"，交给工具自己的缺省逻辑
            if (value === undefined || value === null || value === '') continue
            if (prop.enum.includes(value)) continue
            // 大小写不算拼错——只对"实现里确实先 toLowerCase 再比"的那几个参数开
            const foldable = (CASEFOLD_ENUMS[tool.name] || []).includes(key)
            if (foldable && typeof value === 'string' && prop.enum.includes(value.toLowerCase())) continue
            return fail(
              new Error(`不认识的 ${key}：${value}。能写的是：${prop.enum.join('、')}（这一轮什么都没做）`),
            )
          }
        }
        // 只读工具直接透传。这一句必须在 try 外面：放进 try 里的话，
        // 原工具抛的错会被那个空 catch 吃掉，然后往下又调一次——等于每个只读工具
        // 都可能被执行两遍（导出两次、体检两次）。
        if (!WRITE_TOOLS.has(tool.name)) return original.apply(tool, args)
        try {
          const svc = ctx.get('agents')
          // currentInitiator 是 process-local 归属：只有真的在某个 agent 的一轮里
          // 执行工具时才拿得到。拿不到就跳过。
          const agent = svc && typeof svc.currentInitiator === 'function' ? svc.currentInitiator() : null
          const first = args && args[0]
          if (agent && first && typeof first === 'object' && first.novel) noteBook(agent.id, first.novel)
        } catch {
          /* 归属读不到不是错误 */
        }
        return original.apply(tool, args)
      },
    }
    // 按需模式下除入口外一律挂 `when`：host 在**每个模型步**调一次
    // tools.resolve({agent})（dsh-agent-loop 的 prepare），条件在那里现算，
    // 所以在第 N 步调了 novel_open、第 N+1 步工具就都在了，同一轮里不需要用户再说话。
    // 两个入口不挂条件，它们必须永远可见——模型至少要知道这个插件存在。
    const gated = !ALWAYS_ON.has(tool.name) && surface
    ctx.effect(
      () =>
        gated
          ? ctx.tools.register(wrapped, { when: (context) => surface.visible(context && context.agent) })
          : ctx.tools.register(wrapped),
      `novelist: tool ${tool.name}`,
    )
  }

  // 无条件声明依赖：agents 什么时候就绪，驱动就什么时候装上。profile 里根本没有
  // agents 服务时这个回调永不执行，插件其余部分照常——这就是我们要的降级。
  // typeof 检查是为了让不完整的 ctx（测试夹具、未来某个裁剪过的宿主）也能加载插件。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['agents'], (sub) => {
      auto = installAutoDriver(sub, config, surface)
      for (const [id, slug] of earlyBooks) {
        auto.noteBook(id, slug)
        // 这些会话在驱动装好之前就碰过书了 —— 它们是被自动推进接管的，把工具面打开，
        // 否则"开关亮着、每轮却一个工具都调不到"。
        surface.unlock(id, { slug })
      }
    })
  }

  if (ctx.webServer && typeof ctx.webServer.register === 'function') {
    ctx.effect(() => registerRoutes(ctx, config, () => auto, surface), 'novelist: /dsh-novelist routes')
  }

  ctx.logger?.info?.(`[novelist] 书库：${root}`)
}
