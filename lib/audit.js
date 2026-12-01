/**
 * 全书体检。
 *
 * 体检的每一条都必须能指到"哪一章、哪一句、差多少"，否则模型看完也不知道该改什么。
 * 所以这里只放**可判定**的规则：能用数字或字符串比较得出结论的，才进体检；
 * "这章好不好看"这类判断留给写的人。
 *
 * 级别：
 *   bad  —— 长篇结构已经受损（记忆断裂、伏笔逾期、定稿却是空的）
 *   warn —— 会累积成问题（字数长期偏离、套话密度高、卷摘要缺）
 *   info —— 只是值得看一眼（章末最后一句、对话比、重复串）
 */

import {
  countWords,
  dialogueRatio,
  fmtWords,
  formatLeads,
  heavyModifiers,
  longParagraphs,
  paragraphs,
  repeatTics,
  repeatedNgrams,
} from './text.js'
// 这里不再从 store 引 `arcWords`：它只累加 `card.words`，而导入书（卡上 0、正文在盘上）
// 用它算出来整卷是 0，于是「卷字数偏离计划」那一整节静默消失。卷字数改在下面用
// 体检自己的字数口径现算（见 arcWordsHere）。store 那边不改——那个函数还被摘要、
// 面板和卷表用着，换口径会连带改掉它们的数。
import { chapterHasFile, clampChapterWords, MIN_CHAPTER_WORDS, readChapterText } from './store.js'
import { checkReadiness } from './readiness.js'
import { ledgerConflicts, ledgerStats } from './ledger.js'
import { driftReport, driftLevel, DRIFT_EXCESS } from './drift.js'
import { chapterFlaws, FLAW_RULES, flawProfile, ticThreshold } from './flaws.js'
import { detectHookKind, HOOK_KINDS, isAphorismEnding, isExclaimFormula, lastSentence, trailerEnding } from './hook.js'
import { clauseHits, dialogueBySpeaker, isTruncated } from './text.js'
import { voiceReport } from './speech.js'
import { styleFit, styleFitLine } from './style.js'
import { knifeCheck } from './knife.js'
import { shuangCheck, shuangMetrics, SHUANG_GENRES } from './bizwar.js'
import { proseCheck } from './urbanprose.js'
import { normalizeGenre } from './stylelib.js'
import { detectOfficialese, maskOfficialese, officialeseCheck } from './officialese.js'
import { NEEDS_PENNAME, pennameIssues } from './penname.js'
import { contentGate } from './content.js'
import { estimateCapacity, sceneCoverage } from './capacity.js'
import { platformReport } from './platform.js'

const DEFAULTS = {
  gapChapters: 10,       // 人物连续多少章没露面就提醒
  wordsTolerance: 0.25,  // 字数偏离目标多少算超标
  flavorDensity: 12,     // 每千字「AI 味」命中上限（叙述口径，挖掉对话）
  patternMax: 6,         // 全书句式指纹（不是…而是… 等）超过多少处才报
  leadPer10k: 20,        // 每万字「动词 + 冒号 + 引文」的绝对地板（相对本书中位×2 取大）
  heavyDePer1k: 0.3,     // 每千字重定语（一个分句四个以上"的"）的绝对地板（同上）
  longParagraph: 220,
  repeatMin: 6,          // 四字串至少重复几次才算"重复"
  dialogueLow: 0.12,
  dialogueHigh: 0.75,
  driftWarn: 20,         // 超出"这本书自己的正常波动"多少分才报警
  driftInfo: 8,
  stateGap: 30,          // 人物状态台账多少章没更新算断档
  collision: 0.35,       // 两章 8 字切片重合多少算撞场
  collisionWindow: 10,   // 只在相邻多少章内比撞场
}

// focus 是给人用的粗分类；findings 的 code 才是具体的。这个表把两者对上。
//
// 这张表有两个方向都得对得上，而两个方向都是**静默**失效的：
//   ① 表里的 code 必须真是代码里 emit 的。写错一个字母，那个 focus 就少看一类问题，
//      而报告长得像"这一类没问题"。
//   ② 代码里 emit 的 code 必须至少被一个 focus 收着（或者 code 本身就是 focus 名，
//      走 want() 里的精确匹配）。否则这条检查只在 focus=all 里露过面，用户想单看它
//      时无路可走——而 focus 拼不对在 index.js 那层是**报错**，不是静默，所以
//      "没有这个 focus"至少是可见的；"有这个 focus 却查不到这一类"才是真的丢东西。
// 实测 C8：`timeline-recall` 由 ledger.js 的 ledgerConflicts 发出，白名单漏了它，
// 于是 `novel_audit({focus:'ledger'})` 在一本只有回叙段的书上返回
// 「没有发现结构性问题」——一句"这本书很干净"，而它明明有一条该看的提示。
//
// `timeline-order` 是同一张单子上的第二条：order 写成「入夜前」这类解析不出的写法时，
// 那条锚被整条踢出倒流检查，只有这个 code 会把它点出来——它要是不在 ledger 名下，
// 用户按 focus=ledger 查台账时同样看不到。
// tools/verify-audit-fix.mjs 把这两个方向都做成了断言（扫源文件里的 code 字面量，
// 不手抄清单，改一处漏一处都会被它抓住）。
export const FOCUS_ALIAS = {
  ledger: ['item-holder', 'timeline', 'timeline-recall', 'timeline-order', 'draft-pollution', 'state-gap', 'timeline-gap', 'wordsync'],
  drift: ['drift', 'freeze'],
  // 五层偏差里能查的那几项，既归 flaws，也归 style（都在问"这章读起来像不像 AI"）
  flaws: ['emotion', 'plastic', 'repeat', 'metronome', 'wording'],
  style: ['emotion', 'plastic', 'repeat', 'metronome', 'wording', 'formatlead', 'heavyde', 'truncated', 'collision', 'voice', 'hookformula'],
  // 发刀：只查声明过 knife 的章，查的是"有没有把该有的结构写出来"，不是"这一刀疼不疼"
  knife: ['knife'],
  // 爽点：类型/围观/落地动作/章末落点，以及整本书的爽点节律
  shuang: ['shuang', 'shuang-gap'],
  // 文笔：排版级标尺（段长/一句一段/纯台词段/标签率/引号体/数字写法/章末落点）
  prose: ['prose'],
  // 公文：查体例与语气刻度，不查政策内容
  officialese: ['officialese'],
  // 现实指涉：化名与真实层（通用，不分题材）
  reality: ['reality'],
  hooks: ['hookformula'],
  // 内容门禁与容量是一类：判的是"该不该落盘"，不是"像不像 AI"
  content: ['content', 'coverage', 'capacity'],
  // 数字类诊断：字数结构（stats）、空转（同一章反复写却不长）、会话疲劳（越写越短）、
  // 平台结构口径。这后三个 code 以前只在 focus=all 里出现过，用户看到「空转：3 章」
  // 想单看它时无路可走。它们量的都是"这本书写下去会不会出问题"，归在一起最顺手。
  stats: ['stats', 'spin', 'fatigue', 'platform'],
}

function levelRank(level) {
  return level === 'bad' ? 0 : level === 'warn' ? 1 : 2
}

function medianOf(list) {
  const v = (list || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return 0
  return v[Math.floor(v.length / 2)]
}

/**
 * 相对阈值的**样本量门槛**：这本书的"常态"要几章才量得出来。
 *
 * 为什么必须有这道门槛：`medianOf` 取的是**上中位**（`v[Math.floor(n/2)]`）。
 *   n=1 → 返回这一章自己；n=2 → 返回两者里大的那个。
 * 而两处相对阈值都是"中位 × 2 取大"（格式复读、重定语）。于是：
 *   1 章的书：阈值 = 自己的 2 倍 → 自己永远超不过自己；
 *   2 章的书：阈值 = 较大那条的 2 倍 → 大的那条超不过，小的更超不过。
 * 也就是说这两个检查在 1–2 章的书里**数学上不可能触发**，而且不是"没报"，是
 * 报告里连这一节都没有——读者会以为查过了。单章体检（opts.chapter）更糟：
 * 那一轮 texts 里只有一章，n 恒为 1，这两个检查在"修订某章"这个最常用的场景里
 * 一直等于不存在。
 *
 * 退化成绝对地板（不是"只要有重复就报"）：查的是同一件事——这一章的格式复读/
 * 重定语密不密集；只是没样本量去问"相对这本书自己算不算异常"。绝对地板是
 * DEFAULTS 里那两个按语料标定过的数，本来就是这个判据的下限。**退化要留痕**：
 * 报告里写明"只有 N 章，量不出常态，这一轮用绝对地板"，不许静默换口径。
 */
const MEDIAN_MIN_SAMPLES = 3
function bookFloor(list, absolute, multiplier = 2) {
  const n = (list || []).filter((x) => Number.isFinite(x)).length
  if (n < MEDIAN_MIN_SAMPLES) return { samples: n, median: null, floor: absolute, thin: true }
  const median = medianOf(list)
  return { samples: n, median, floor: Math.max(absolute, median * multiplier), thin: false }
}

export function auditProject(project, dir, opts = {}) {
  const rules = { ...DEFAULTS, ...(opts.rules || {}) }
  const limit = Math.max(1, Math.min(30, Number(opts.limit) || 6))
  const focus = String(opts.focus || 'all')
  const want = (code) => {
    if (focus === 'all' || focus === code) return true
    const alias = FOCUS_ALIAS[focus]
    return Boolean(alias && alias.includes(code))
  }

  const cards = [...project.chapters].sort((a, b) => a.no - b.no).filter((c) => c.status !== 'cut')
  // 单章体检：只读那一章的正文。自动推进的"修订"阶段用它——那时候要看的
  // 是"这一章有什么毛病"，全书体检会把它要改的那一章淹在几十条别的告警里。
  const onlyNo = Math.max(0, Number(opts.chapter) || 0)
  const texts = new Map()
  for (const card of cards) {
    if (onlyNo && card.no !== onlyNo) continue
    if (card.words > 0 || card.file || chapterHasFile(dir, card)) texts.set(card.no, readChapterText(dir, card))
  }
  const written = cards.filter((c) => (texts.get(c.no) || '').trim().length > 0)
  // 盘上**实测**字数：只对"真的读到正文"的章建表。
  //
  // 为什么不写成 `countWords(texts.get(no) || '')`：`texts` 只包含**这次读过**的章
  // （单章模式下只有 opts.chapter 那一章，读不出来的章也压根不在里面）。
  // 拿"没读到"当"0 字"，全书总字数会当场塌成被查那一章的字数，
  // 平均字数、卷字数、进度全部跟着错——这是把 C1 修成另一个 bug 的最短路径。
  const measured = new Map()
  for (const [no, text] of texts) {
    if (!String(text || '').trim()) continue
    measured.set(no, countWords(text))
  }
  const writtenSet = new Set(written.map((c) => c.no))
  // 「这一章多少字」的唯一口径。
  //
  // 旧版是"卡上有数就信卡"（`claimed > 0 ? claimed : 数盘上`），只在卡上为 0 时兜底。
  // 那一条把最要命的方向弄反了：**卡上偏高时，一章写着 1080 字、卡上记 2600，
  // 「低于硬下限 2000」一条都不会报**，同一份数据只报一句"字数记录对不上，可 fix:true 重算"
  // ——而用户读到的结论是"这章合格，只是记录要重算"。反过来卡上偏低时会**误报**：
  // 正文 2200 字、卡上 1000，明明够硬下限却判不合格。
  // 所以口径改成：**正文读得到就以盘上实测为准**（那才是正文的真实字数），
  // 读不到（没读、或文件不在）才退回卡上的数——这样单章模式不会把别的章算成 0。
  const wordsOf = (c) => {
    const real = measured.get(c.no)
    if (real != null) return real
    return Number(c.words) || 0
  }
  // 「现在写到第几章」必须按整本书算，不能按"这次读了哪几章"算。
  // 单章模式下 texts 里只有那一章，用 written 推出来的 currentNo 会被压成被查章号，
  // 于是逾期伏笔、久未露面的人物这些**书籍级**检查全部以错误的进度为基准——
  // 更糟的是它们会整条消失，看着像"这本书没问题"。
  const currentNo = cards.reduce((m, c) => (Number(c.words) > 0 || (texts.get(c.no) || '').trim() ? Math.max(m, c.no) : m), 0)
  const target = (card) => clampChapterWords(card.targetWords || project.chapterWords)
  const findings = []
  const add = (level, code, title, detail, items) => {
    if (!want(code)) return
    findings.push({ level, code, title, detail, items: items.slice(0, limit), more: Math.max(0, items.length - limit), total: items.length })
  }

  // ---- 开书清单：写正文之前该做完的事 ----
  const ready = checkReadiness(project, opts.rules && opts.rules.readiness)
  if (!ready.ready && want('gate')) {
    add(
      'warn',
      'gate',
      `开书清单 ${ready.done}/${ready.total}`,
      '这些不是"最好有"，是写长篇的地基：构想决定每一章往哪走，人物关系决定冲突从哪来，大纲字数决定能不能撑到结尾。',
      ready.items.filter((i) => !i.ok).map((i) => `${i.label} —— ${i.detail}`),
    )
  }

  // ---- 记忆：写了正文却没摘要，是长篇最快的死法 ----
  const noSummary = written.filter((c) => !c.summary)
  if (noSummary.length) {
    add(
      'bad',
      'memory',
      '有正文但没有摘要的章',
      '后文装配上下文时会在这里断一截；补一条 120–200 字摘要（novel_write 的 summary）比改三个错字重要得多。',
      // 字数走 wordsOf：导入书的卡上是 0，按 c.words 印出来就是「（0 字）」，
      // 和同一份报告抬头那句「已写 N 章 · X 字」自相矛盾。
      noSummary.map((c) => `第${c.no}章 ${c.title}（${fmtWords(wordsOf(c))}）`),
    )
  }

  // ---- 定稿却是空的 ----
  // 单章模式只读了一章：其余章根本不在 texts 里，拿"没读到"当"没有正文"，
  // 会把全书所有定稿章都报成"标了定稿却没有正文"（实测《某长篇》查第 10 章时报 49 条）。
  const emptyFinal = cards.filter((c) => {
    if (c.status !== 'final') return false
    if (onlyNo && c.no !== onlyNo) return false
    return !(texts.get(c.no) || '').trim()
  })
  if (emptyFinal.length) {
    add('bad', 'memory', '标了定稿却没有正文', '状态和文件不一致，导出时会缺章。', emptyFinal.map((c) => `第${c.no}章 ${c.title}`))
  }

  // ---- 伏笔：逾期与即将到期 ----
  const open = project.threads.filter((t) => t.status === 'open')
  const overdue = open.filter((t) => t.dueBy && currentNo && t.dueBy < currentNo)
  if (overdue.length) {
    add(
      'bad',
      'threads',
      '逾期未回收的伏笔',
      `当前写到第 ${currentNo} 章，这些线的预定收束章已经过去了。要么这章就收，要么把 dueBy 改成新的计划位置——别让它无声地烂掉。`,
      overdue.map((t) => `${t.id} ${t.title}（原定第${t.dueBy}章，已超 ${currentNo - t.dueBy} 章）`),
    )
  }
  const soon = open.filter((t) => t.dueBy && currentNo && t.dueBy >= currentNo && t.dueBy - currentNo <= 3)
  if (soon.length) {
    add(
      'warn',
      'threads',
      '三章内要收的线',
      '这批线该开始铺回收动作了，不要等到"该收的那一章"才突然想起来。',
      soon.map((t) => `${t.id} ${t.title}（第${t.dueBy}章前，剩 ${t.dueBy - currentNo} 章）`),
    )
  }
  // 埋了之后长期没人碰的线：读者会忘，作者更会忘
  const cold = open.filter((t) => {
    const anchor = t.lastTouched || t.plantedAt
    return anchor && currentNo && currentNo - anchor > 12
  })
  if (cold.length) {
    add(
      'warn',
      'threads',
      '埋下之后十几章没再露面的线',
      '不用马上收，但得让它露一次面——读者记不住一条只出现过一次的线；写的时候也会把它忘了。',
      cold.map((t) => `${t.id} ${t.title}（第${t.lastTouched || t.plantedAt}章之后没再提）`),
    )
  }

  // ---- 人物：消失 ----
  //
  // 判据不能只信 `card.lastChapter`：那是**写章时**顺手记的，而它会被两件事打歪——
  // ① 重写旧章（以前直接赋值、没有 max，重写第 1 章就把主角打回第 1 章，
  //    实测《某长篇》主角被判「49 章没露面」，而他在 50/50 章都在）；
  // ② 单字名（以前 `name.length < 2` 直接跳过，实测《某长篇》女主「苓」
  //    永远是"从没出场"，实际 39/40 章有她）。
  // 写入侧已经修了（lib/index.js 的 Math.max/min + 分词判单字名），但**存量书里的
  // 旧值不会自己变**——作者没有理由为了修一个告警去把 50 章重新落盘一遍。
  // 所以这里用已经读进内存的正文现算一次，和卡上的值取 max。两边的口径都是
  // "名字出现在正文里"，只是存量数据可能是错的，现算是权威。
  const seenIn = new Map()
  for (const c of project.characters) {
    if (!c.name) continue
    seenIn.set(c.name, 0)
  }
  for (const card of written) {
    const text = texts.get(card.no) || ''
    if (!text) continue
    for (const c of project.characters) {
      if (!c.name) continue
      if (card.no > (seenIn.get(c.name) || 0) && text.includes(c.name)) seenIn.set(c.name, card.no)
    }
  }
  const lastOf = (c) => Math.max(Number(c.lastChapter) || 0, seenIn.get(c.name) || 0)

  const missing = project.characters.filter(
    (c) => c.important && lastOf(c) > 0 && currentNo - lastOf(c) > rules.gapChapters,
  )
  if (missing.length) {
    add(
      'warn',
      'characters',
      `连续 ${rules.gapChapters} 章以上没露面的人物`,
      '不是必须让他出场，但读者会忘。要么安排一次露面，要么在事实里记一句"他现在在做什么"。',
      missing.map((c) => `${c.name}（上次第${lastOf(c)}章，已 ${currentNo - lastOf(c)} 章）`),
    )
  }
  const never = project.characters.filter((c) => c.important && lastOf(c) === 0 && currentNo > 5)
  if (never.length) {
    add('info', 'characters', '登记了但从没出场的人物', '设定集里的人如果一直不用，要么删掉，要么尽快让他有用。', never.map((c) => `${c.name}${c.role ? `（${c.role}）` : ''}`))
  }

  // ---- 卷摘要 ----
  const arcWeak = project.arcs.filter((arc) => {
    if (arc.summary) return false
    const done = project.chapters.filter((c) => c.arc === arc.id && c.status === 'final').length
    return done >= 6
  })
  if (arcWeak.length) {
    add(
      'warn',
      'memory',
      '卷摘要缺位',
      '一卷写了六章以上还不写卷摘要，后面装配上下文时只能塞近章摘要，越写越糊。用 novel_outline 写 arcs[].summary。',
      arcWeak.map((a) => `${a.title}（已定稿 ${project.chapters.filter((c) => c.arc === a.id && c.status === 'final').length} 章）`),
    )
  }

  // ---- 四张台账：百万字尺度的同一性全靠它们 ----
  const conflicts = ledgerConflicts(project, { stateGap: rules.stateGap })
  for (const conflict of conflicts) {
    add(conflict.level, conflict.code, conflict.title, conflict.detail, conflict.items)
  }

  // ---- 风格漂移：卷级校准，不逐章打扰 ----
  // 只看"正在写的这一卷"：漂移是这一卷内的问题，跨卷气质本来就可以变。
  //
  // `opts.arc` 必须**先解析成 project.arcs 里真实存在的卷**再交给 drift.js。
  // 不解析的代价（实测 C5）：driftReport 找不到卷时 `arc = null`，而它内部是按
  // `arc ? c.arc === arc.id : true` 过滤章节的——null 就是"整本书"。
  // 于是卷名拼错一个字，得到的不是"没有这一卷"，而是**拿全书当这一卷算**，
  // 报告还印成「卷内风格漂移：未分卷」。作者照那个结论去改，改的是不存在的卷。
  // 所以这里三件事：按 id 或标题解析（大小写手滑也认）、解析不到就明说、
  // 解析不到时**不退回全书**。
  const lastWritten = written[written.length - 1]
  const lastWithArc = [...written].reverse().find((c) => c.arc)
  const arcWanted = String(opts.arc || '').trim()
  const arcKey = (v) => String(v || '').trim().toLowerCase()
  const findArc = (want) => {
    const w = arcKey(want)
    if (!w) return null
    return project.arcs.find((a) => arcKey(a.id) === w) || project.arcs.find((a) => arcKey(a.title) === w) || null
  }
  // 交给 drift.js 的卷标识，三条路分开写清楚：
  //   ① 显式传了 arc 且解析到了 → 用解析出来的 id（drift.js 拿 id 找最稳，
  //      免得它再按"id 或标题"猜一遍，两处解析规则漂移）；
  //   ② 显式传了却查不到 → ''，这一轮不查漂移，只报一条「没有这一卷」；
  //   ③ 没传 → 沿用"最后写过的一章所属的卷"这个**原始字符串**，交给 drift.js 自己找。
  //      找不到时（章卡挂在没定义的卷上）它按全书算，和修复之前完全一样——
  //      用户没点名，这里不替他决定"不许查"。那种情况『plan』那条已经在报。
  const explicitArc = arcWanted ? findArc(arcWanted) : null
  const legacyArcRaw = (lastWritten && lastWritten.arc) || (lastWithArc && lastWithArc.arc) || ''
  // 解析出来的卷优先用 id；极少数手拼的 book 对象里卷可能没 id（store 归一化时会补，
  // 但 auditProject 也接受裸对象），那就退回标题——不能因为"没 id"把整节漂移静默跳过。
  const driftArcId = arcWanted ? (explicitArc ? explicitArc.id || explicitArc.title || '' : '') : String(legacyArcRaw)
  let driftWorst = null
  if (arcWanted && !explicitArc) {
    // 明确点名却查无此卷：一句人话，不拿全书凑数。
    const menu = project.arcs.length
      ? `这本书有 ${project.arcs.length} 卷：${project.arcs.map((a) => `${a.title}（id ${a.id || '无'}）`).join('、')}`
      : '这本书还没有建过卷（用 novel_outline 的 arcs 建卷，或者传卷 id 如 a1）'
    add(
      'warn',
      'drift',
      `没有这一卷：「${arcWanted}」`,
      '卷只能按 id（如 a1）或标题匹配，大小写不敏感。查不到的卷**不会**退化成"拿全书当这一卷算"——那样报出来的漂移属于别的卷，作者会照着改错地方。这一轮漂移没算。',
      [menu],
    )
  }
  if (driftArcId) {
    const report = driftReport(project, dir, {
      arc: driftArcId,
      // 用已经读进内存的 texts，不要再从磁盘读一遍：
      // 整卷重读实测 213 个文件各读两遍（89 万字多读 1.5 MB，机械盘上差一个数量级）。
      readText: (d, card) => {
        const cached = texts.get(card.no)
        return cached != null ? cached : readChapterText(d, card)
      },
    })
    if (report.enough && report.worst && report.worst.excess > rules.driftInfo) driftWorst = report.worst
    // 五层剖面不论 focus 都要拿到这个数（它自己会判断 mild/drift），
    // 只有人类可读的那条 finding 受 focus 控制。
    if (driftWorst && want('drift')) {
      const excess = driftWorst.excess
      const level = excess >= rules.driftWarn ? 'warn' : 'info'
      const rows = report.points
        .slice()
        .sort((a, b) => b.excess - a.excess)
        .slice(0, 5)
        .filter((p) => p.excess > rules.driftInfo)
        .map(
          (p) =>
            `第${p.card.no}章 ${p.card.title}：${p.score} 分，超出基线 ${Math.round(p.excess)}｜${p.parts
              .slice(0, 2)
              .filter((x) => x.d > 0.2)
              .map((x) => `${x.label} ${x.a} → ${x.b}`)
              .join('；') || '单看每一项都不大，合起来气质变了'}`,
        )
      add(
        level,
        'drift',
        `卷内风格漂移：${report.arc ? report.arc.title : '未分卷'}（最多超出基线 ${Math.round(excess)} 分 · ${driftLevel(excess).label}）`,
        `${
          // 用 report.pin 而不是 report.anchor.card：锚点被判离群之后，
          // drift.js 会把 anchor.card 置空（判据已经退回中位语感了），
          // 但 pin 还在——那才是"是哪一章把人骗了"的唯一线索。
          report.pin && report.pin.card
            ? report.anchorOff
              ? `锚点是第${report.pin.card.no}章，但那一章本身就偏离卷中位 ${Math.round(report.anchorDev || 0)} 分（离群线 ${DRIFT_EXCESS.anchorOff} 分），已按卷内中位语感判；想把钉子钉死就 setAnchor=0 拔掉`
              : `锚点是第${report.pin.card.no}章（手动钉死，偏离卷中位 ${Math.round(report.anchorDev || 0)} 分）`
            : '锚点是这一卷的中位语感（不取单章）'
        }，判定基线 ${report.base} 分（这本书自己的正常波动是 ${report.baseSpread} 分）。分数衡量的是"还像不像同一本书"，不是好坏。单章看着都不像八股，但连着读气质已经变了——这是百万字连载最隐蔽的敌人。换算的是句长分布、短句率、对话比、套话密度这些比值。`,
        rows,
      )
    }
  }

  // ---- 摘要冻结：滚动摘要撑不起百万字 ----
  const unfrozen = project.arcs.filter(
    (arc) => arc.summary && !arc.summaryFrozen && project.chapters.filter((c) => c.arc === arc.id && c.status === 'final').length >= 6,
  )
  if (unfrozen.length) {
    add(
      'info',
      'freeze',
      '卷摘要写了但没冻结',
      '没冻结的摘要就是"一份可以被任何一次重写覆盖的摘要"。冻结之后它不许再被静默改动，改要显式 force——这样后文引用的"前情"是稳定的。',
      unfrozen.map((arc) => `${arc.title}：${arc.summary.length} 字，未冻结（用 novel_freeze 冻结）`),
    )
  }
  if (!project.parts.length && project.arcs.length >= 3) {
    add(
      'info',
      'freeze',
      '还没有「部」（L2 摘要层）',
      '卷一多，写第 90 章时卷摘要本身也太长了。把几个卷合成一个部、写一份部摘要冻结住，前情才会一直保持在一两段的体量。',
      [`现有 ${project.arcs.length} 卷：${project.arcs.map((a) => a.title).slice(0, 6).join('、')}${project.arcs.length > 6 ? '…' : ''}`],
    )
  }

  // ---- 章卡挂在没定义的卷上 ----
  // 为什么单列：所有按卷的检查（卷字数、卷摘要、卷进度、风格漂移、上下文包的卷摘要层）
  // 都用 `c.arc === arc.id` 过滤。章卡上的 arc 一旦写成卷名、或者卷被删掉，
  // 这一章就从上面每一条里**静默消失**——体检看着干净，其实是少看了一整卷。
  const arcIdsLive = new Set(project.arcs.map((a) => a.id))
  const danglingArc = new Map()
  for (const card of cards) {
    const key = String(card.arc || '').trim()
    if (!key || arcIdsLive.has(key)) continue
    if (!danglingArc.has(key)) danglingArc.set(key, [])
    danglingArc.get(key).push(card.no)
  }
  if (danglingArc.size) {
    add(
      'warn',
      'plan',
      '章卡挂在没定义的卷上',
      '章卡上的 `arc` 要和卷的 `id`（如 a1）一致。写成卷名、或者卷被删掉之后，这一章就不会进卷字数、卷进度、卷摘要和风格漂移——所有按卷的检查都会漏掉它，而体检不会报错。用 `novel_outline` 把卷建出来，或者把这些章改到已有的卷 id 上。',
      [...danglingArc.entries()].map(
        ([key, nos]) => `「${key}」：第 ${nos.slice(0, 8).join('、')} 章${nos.length > 8 ? ` 等 ${nos.length} 章` : ''}`,
      ),
    )
  }

  // ---- 卷字数：计划 vs 实际 ----
  // 卷字数在**这里**自己算，不调 store 的 arcWords。为什么：
  //   `arcWords` 只累加 `card.words`。导入进来的书（把已有 .md 丢进 chapters/、
  //   卡上的 words 与 file 都是空）它的结果是 0，而下面 `if (!actual) continue`
  //   会把整卷跳过——于是「卷字数偏离计划」那一整节**从报告里消失**，
  //   看着像"这本书的卷字数都在计划内"。这比报错更坏：错的东西看起来像好消息。
  //   store 那边不能顺手改（摘要、面板、卷表都读它，换口径会连带改掉它们的数），
  //   所以用体检自己的口径（wordsOf：正文明细读得到就用实测）在这里现算一遍。
  const arcWordsHere = (arcId) =>
    project.chapters
      .filter((c) => c.arc === arcId && c.status !== 'cut')
      .reduce((sum, c) => sum + wordsOf(c), 0)
  const arcDrift = []
  for (const arc of project.arcs) {
    if (!arc.targetWords) continue
    const actual = arcWordsHere(arc.id)
    if (!actual) continue
    // 卷还没写完时比"已写 / 计划"没有意义：写第 1 章的书永远显示 -98%。
    // 只在接近计划章数、或者这一卷已经标完成时才比。
    const own = project.chapters.filter((c) => c.arc === arc.id && c.status !== 'cut')
    // 「写了几章」也不能只看 card.words：导入书的卡上一律是 0，
    // 那样这一卷会被判成"还没动笔"，上一行的 actual 算得再准也没机会被比。
    const writtenCount = own.filter((c) => wordsOf(c) > 0).length
    const plannedCount = arc.expectedChapters || own.length
    if (arc.status !== 'done' && plannedCount > 0 && writtenCount < plannedCount * 0.8) continue
    const dev = (actual - arc.targetWords) / arc.targetWords
    if (Math.abs(dev) > 0.3) {
      arcDrift.push(
        `${arc.title}：已写 ${fmtWords(actual)} / 计划 ${fmtWords(arc.targetWords)}（${dev > 0 ? '+' : ''}${Math.round(dev * 100)}%）`,
      )
    }
  }
  if (arcDrift.length) {
    add(
      'warn',
      'plan',
      '卷字数偏离计划',
      '计划是刹车。超了说明这一卷在膨胀（要考虑拆卷），少了说明没收住（要考虑补章）。要么改计划，要么改后面几卷。',
      arcDrift,
    )
  }

  // ---- 字数记录 vs 磁盘正文 ----
  // 为什么要单列这一条：**所有字数判断读的都是章卡上的 words**——硬下限、超长、
  // 卷进度、平台区间、总字数全在用它。而正文可以绕过 novel_write 被手改（编辑器、
  // 外部脚本、从别处粘贴回来），记录值就停在旧数上。
  // 实测《某长篇》三章：记录 2008 / 2000 / 2001，磁盘实际 2385 / 2200 / 2143。
  // 容差给 5% 或 30 字：换行、标点、空白差异不该报警。
  //
  // 这一节和上面的硬下限是两个问题：硬下限现在按**盘上实测**判（见 wordsOf），
  // 所以记录准不准不影响它；这一节查的是"记录本身要不要修"——fix:true、总字数、
  // 进度条、平台区间读的都是记录值，两个数差得远了就该对齐。
  //
  // 差值符号在这里定死：`delta` 是「正文 − 记录」，逐章条目按它印正负。
  // 旧版印的是 `r.diff`（取过 abs）的符号拼 `real - stored`，负数印成「+-558」。
  const wordRows = []
  for (const card of written) {
    const stored = Number(card.words) || 0
    if (!stored) continue
    // 实测走 wordsOf（= 上面已经数过的那一遍），不再数第二遍正文。
    const real = wordsOf(card)
    wordRows.push({ card, stored, real, delta: real - stored, diff: Math.abs(real - stored) })
  }
  const wordDrift = wordRows.filter((r) => r.diff > Math.max(30, r.stored * 0.05))
  if (wordDrift.length) {
    add(
      'warn',
      'wordsync',
      `字数记录和正文对不上：${wordDrift.length} 章`,
      '这些章卡上的 `words` 和磁盘正文差超过容差（5% 或 30 字）。字数类判断全部读这个值：记录偏低，总字数与进度偏小；记录偏高，一章没写够也会判过线。' +
        '`novel_audit` 传 `fix: true` 会按磁盘正文重算；或者把这一章原样再 `novel_write` 一次（会顺带重算字数）。' +
        '正文本身不会因为你查了这一条而改变。',
      wordDrift
        .sort((a, b) => b.diff - a.diff)
        .slice(0, limit)
        .map((r) => `第${r.card.no}章 ${r.card.title}：记录 ${r.stored} 字，正文 ${r.real} 字（差 ${r.delta > 0 ? '+' : ''}${r.delta}）`),
    )
  }

  // ---- 字数记录 vs 正文：书级聚合 ----
  // 为什么逐章那条看不见系统性偏移：容差问的是"这一章记错了吗"，而系统性偏移每章都
  // 正好躲在容差里面，加起来却让整本进度偏 1%。实测《某长篇》50 章：单章最大差 55 字
  // （2.5%，容差是 5%），一条 wordsync 都不响；合计记录比正文多 1076 字（+1.0%），
  // 其中 43/50 章同向偏高。
  // 三个条件缺一不可：章数 ≥5（只有两三章时"系统性"无从谈起，`chapter` 单章模式更只剩
  // 一章，这里必须不响）、偏离超过 max(200 字, 0.5%)（更小的差落在换行与标点的噪声里）、
  // 同向章 ≥70%（否则响的其实是几个大偏差章，那件事逐章那条已经在报）。
  // 报谁多谁少而不是一句"对不上"：方向决定后果——记录偏高会把没写够的章按过线算
  // （硬下限、平台区间、进度条一起错），偏低只是总字数虚高。
  // 为什么不让 fix:true 顺手抹平：fix 用的是同一个逐章容差（见 novel_audit 的 fix 分支），
  // 这种小偏移它一章都不会动；要对齐，只能把那几章原样再 novel_write 一遍。
  if (wordRows.length >= 5) {
    const storedSum = wordRows.reduce((s, r) => s + r.stored, 0)
    const realSum = wordRows.reduce((s, r) => s + r.real, 0)
    // 口径写死在变量名上，免得再犯一次符号错：over = 记录比正文多多少。
    // 逐章的 r.delta 是「正文 − 记录」，方向正好相反，所以这里比的是 r.stored - r.real。
    const over = storedSum - realSum
    const sameDir = wordRows.filter((r) => Math.sign(r.stored - r.real) === Math.sign(over)).length
    const share = sameDir / wordRows.length
    if (over !== 0 && Math.abs(over) > Math.max(200, storedSum * 0.005) && share >= 0.7) {
      const worst = wordRows
        .slice()
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
        .slice(0, 3)
      if (realSum > 0) {
        const pct = Math.round((over / realSum) * 1000) / 10
        add(
          'info',
          'wordsync',
          `字数记录系统性${over > 0 ? '偏高' : '偏低'}：${wordRows.length} 章合计比正文${over > 0 ? '多' : '少'} ${Math.abs(over)} 字（${pct > 0 ? '+' : ''}${pct}%）`,
          `逐章容差（5% 或 30 字）问的是"这一章记错了吗"，所以这种偏移它一条都报不出来：每章都在容差里，加起来整本偏 ${Math.abs(pct)}%。` +
            `方向很要紧——记录偏高时，一章实际不到 ${MIN_CHAPTER_WORDS} 字也会按 ${MIN_CHAPTER_WORDS} 判过线，硬下限、平台区间、进度条一起错；偏低只是总字数虚高。` +
            `\`fix: true\` 用的是同一个逐章容差，抹不平这种小偏移；要一次对齐，把这些章原样 \`novel_write\` 一遍（会按磁盘正文重算 words）。`,
          [
            `${wordRows.length} 章里 ${sameDir} 章（${Math.round(share * 100)}%）同向${over > 0 ? '偏高' : '偏低'}；记录合计 ${storedSum} 字 / 正文合计 ${realSum} 字`,
            ...worst.map((r) => `最大单章差：第${r.card.no}章 ${r.card.title}：记录 ${r.stored} 字，正文 ${r.real} 字（差 ${r.delta > 0 ? '+' : ''}${r.delta}）`),
          ],
        )
      } else {
        // realSum = 0：这几章**盘上正文一个可数的字都没有**（只剩标点、省略号、占位符）。
        // 没有分母就没有百分比——旧版在这里直接 `over / realSum`（除以 0），报告上印出
        // 一个没有意义的百分比（正无穷那种）。那一行会让人以为是显示小毛病，
        // 而真相是"这几章的正文已经空了，卡上还记着 2600 字/章"。
        // 所以这里不给百分比，给一句人话，并且把"数不出字"这件事本身说清楚。
        add(
          'warn',
          'wordsync',
          `字数记录系统性${over > 0 ? '偏高' : '偏低'}：${wordRows.length} 章正文里一个可数的字都没有（记录合计 ${storedSum} 字）`,
          `这不是"记错了百分之几"，而是**正文里数不出字**：这几章的文字只剩标点、省略号或占位符，` +
            `按磁盘正文数出来是 ${realSum} 字。分母是 0，所以这一条不给百分比（旧版在这里除零，` +
            `印出一个正无穷大的百分数——那是算错了，不是记错了）。` +
            `先去看这几章的文件到底还在不在、内容是不是被清空过；确认之后再决定是补写，还是把卡上的字数改成真实值（\`fix: true\` 只会按磁盘正文重算，数出 0 也不会替你补内容）。`,
          [
            `${wordRows.length} 章里 ${sameDir} 章（${Math.round(share * 100)}%）同向${over > 0 ? '偏高' : '偏低'}；记录合计 ${storedSum} 字 / 正文合计 ${realSum} 字`,
            ...worst.map((r) => `最大单章差：第${r.card.no}章 ${r.card.title}：记录 ${r.stored} 字，正文 ${r.real} 字（差 ${r.delta > 0 ? '+' : ''}${r.delta}）`),
          ],
        )
      }
    }
  }

  // ---- 硬下限：低于 2000 字的章不合格 ----
  // 这条和下面的"偏离目标"分开报：偏离是口味问题（长期偏长拖节奏），
  // 低于硬下限是"这一章没写够"的硬伤，级别直接给 bad。
  const belowFloor = written.filter((c) => wordsOf(c) > 0 && wordsOf(c) < MIN_CHAPTER_WORDS)
  if (belowFloor.length) {
    add(
      'bad',
      'stats',
      `低于硬下限 ${MIN_CHAPTER_WORDS} 字的章`,
      `单章硬下限是 ${MIN_CHAPTER_WORDS} 字，写死不可配置——一章不够厚，读者会觉得这一章什么都没发生。补的方式：加一场戏、补一段具体动作、把跳过的过程展开，而不是注水形容词。`,
      belowFloor.map((c) => `第${c.no}章 ${c.title}：${wordsOf(c)} 字，差 ${MIN_CHAPTER_WORDS - wordsOf(c)} 字`),
    )
  }

  // ---- 字数：只报「超出目标」，偏短交给硬下限那条 ----
  //
  // 为什么偏短不在这里管：硬下限 2000 已经是一条独立的 bad。
  // 如果这里再按「目标 ±25%」算一遍，就会把 3000 目标下写 2015 字的章
  // 判成 -33% —— 可它明明在硬下限之上，是合格的。
  // 判据只有一个：< 2000 报 bad（上面那条），> 目标×1.25 报超长（这里）。
  const overTarget = written
    .filter((c) => wordsOf(c) > 0)
    .map((c) => ({ c, dev: (wordsOf(c) - target(c)) / target(c) }))
    .filter((x) => x.dev > rules.wordsTolerance)
  if (overTarget.length) {
    add(
      'warn',
      'stats',
      `超出目标字数 ${Math.round(rules.wordsTolerance * 100)}% 的章`,
      `长期偏长会拖垮节奏。偏短不在这里报：只要不低于硬下限 ${MIN_CHAPTER_WORDS} 字就算合格（低于的话有单独一条 bad），目标是理想值，不是及格线。`,
      overTarget.map((x) => `第${x.c.no}章 ${x.c.title}：${wordsOf(x.c)} 字（目标 ${target(x.c)}，+${Math.round(x.dev * 100)}%）`),
    )
  }

  // 全书平均明显低于目标时提一句（逐章不骂，整体提醒）
  if (written.length >= 3) {
    const avg = Math.round(written.reduce((s, c) => s + wordsOf(c), 0) / written.length)
    const perChapter = project.chapterWords
    if (perChapter > 0 && avg < perChapter * 0.8) {
      add(
        'info',
        'stats',
        '平均字数低于目标',
        `目标 ${perChapter} 字是理想值，不是及格线——现在的及格线是硬下限 ${MIN_CHAPTER_WORDS}。但整本平均只有 ${avg} 字，说明目标定得比实际能力高，可以调低到接近真实水平，让"目标"重新有意义。`,
        [`${written.length} 章平均 ${avg} 字 / 目标 ${perChapter} 字（低 ${Math.round((1 - avg / perChapter) * 100)}%）`],
      )
    }
  }

  // ---- AI 味：句式指纹 + 套话的联合检测 ----
  // 上一版只数词表（微微/缓缓/仿佛），漏掉了最像 AI 的那一类：句子形状。
  // 这一版把「不是…而是…」「不仅…而且…」「段末升华」「过渡词」全算进来，
  // 密度只按叙述算（对话挖空）——人物说"其实"很自然，叙述里说才是模型在加戏。
  //
  // 五层偏差的度量也在这里一次算完：chapterFlaws 里已经带上了 scanAiFlavor 的结果，
  // 所以下面的套话/句式统计直接复用它，同一章不重复扫两遍。
  const flawEntries = []
  const whitelist = (project.style && project.style.whitelist) || []
  const maskedByNo = new Map()
  let docMaskedChapters = 0
  for (const card of written) {
    const text = texts.get(card.no) || ''
    // 分母只用正文实测：card.words 是落盘那一刻的字数，正文被手改过（体检自己会用
    // wordsync 报出来）之后它就是过期的，而分子数的是**现在的**正文——
    // 一个用旧分母、一个数新正文，"每万字几处"整体偏，阈值判定跟着错。
    const words = countWords(text)
    if (words < 200) continue
    // 公文段先掩掉再扫：套话、四字格、段末升华是公文的正确写法，
    // 拿 AI 味扫描去判它，等于让一份合格的通告把整章变成"模型手滑"。
    const masked = maskOfficialese(text)
    if (masked !== text) { maskedByNo.set(card.no, masked); docMaskedChapters += 1 }
    flawEntries.push({ no: card.no, title: card.title, f: chapterFlaws(masked, { rules: rules.flaws, whitelist }) })
  }
  const flawRules = { ...FLAW_RULES, ...(rules.flaws || {}) }

  const flavorRows = flawEntries
    .filter((e) => e.f.flavor.total)
    .map((e) => ({ card: { no: e.no, title: e.title, words: e.f.words }, scan: e.f.flavor }))

  // 阈值不能用一个绝对数。
  //   实测：模型写的《某长篇》40 章，密度 p50=0.0、max=1.5 —— 绝对阈值 12 一次都不会触发，
  //         这道检查对那本书等于不存在；
  //         人类写的《某网文》1922 章，p50=8.0、p90=12.5 —— 绝对阈值 12 会误报 238 章（12.4%）。
  // 所以改成**相对这本书自己**：只有同时超过"绝对地板"和"本书常态的 2 倍"才算异常章。
  // 这也是全插件其他检查（文风标尺、风格漂移）已经在用的口径。
  const allDensities = flawEntries.map((e) => e.f.flavor.density).sort((a, b) => a - b)
  // 阈值由 flaws.js 的 ticThreshold 统一算：focus=flaws 的五层表读同一个函数，
  // 两处各算一次就会报出不同的章数（见那个函数的注释）。
  const ticCut = ticThreshold(allDensities, rules.flavorDensity)
  const bookMedian = ticCut.median
  const relFloor = ticCut.floor
  const dynamic = ticCut.dynamic
  const dense = flavorRows.filter((r) => ticCut.hit(r.scan.density)).sort((a, b) => b.scan.density - a.scan.density)
  if (dense.length) {
    const severe = dense.some((r) => r.scan.density > rules.flavorDensity * 2)
    add(
      severe ? 'bad' : 'warn',
      'style',
      ticCut.degenerate
        ? `AI 味通篇偏重（本书常态 ${bookMedian.toFixed(1)}‰，已退回绝对线 ${rules.flavorDensity}‰）`
        : dynamic
          ? `AI 味异常章（本书常态 ${bookMedian.toFixed(1)}‰，这几章超过 ${relFloor.toFixed(1)}‰）`
          : `AI 味偏重的章（每千字超过 ${rules.flavorDensity} 处）`,
      ticCut.degenerate
        ? `阈值本该是"超过这本书自己的常态 2 倍"，但这本书的常态（中位 ${bookMedian.toFixed(1)}‰）已经高过两倍地板 ${(rules.flavorDensity * 2).toFixed(1)}‰——照那样算永远不会有章超线，检查等于消失。所以退回绝对地板 ${rules.flavorDensity}‰。这不是几章手滑，是整本的写法问题：先否定再立论、段末必升华、过渡词打骨架。改法见 novel_guide 的 anti-ai 主题。`
        : dynamic
          ? `阈值是**相对这本书自己**算的：全书 ${allDensities.length} 章的套话密度中位 ${bookMedian.toFixed(1)}‰，乘 2 得 ${(bookMedian * 2).toFixed(1)}‰，再和绝对地板 ${rules.flavorDensity}‰ 取大，得到 ${relFloor.toFixed(1)}‰。用绝对值会两头错：模型自己写的书常年 0–1‰（永不触发，等于没这道检查），人类网文常态就到 8‰（阈值 12 会误报一成）。它们不是错词，是"模型手滑"的形状：先否定再立论、段末必升华、过渡词打骨架。改法见 novel_guide 的 anti-ai 主题。`
          : '它们不是错词，是"模型手滑"的形状：先否定再立论、段末必升华、过渡词打骨架。改法见 novel_guide 的 anti-ai 主题——删掉段落最后一句、把抽象换成动作、让人物说一句废话。',
      dense.map(
        (r) =>
          `第${r.card.no}章 ${r.card.title}：${Math.round(r.scan.density)}‰（${r.scan.total} 处 / ${r.scan.words} 字）｜${r.scan.top
            .slice(0, 3)
            .map((x) => `${x.word}×${x.n}`)
            .join('、')}`,
      ),
    )
  }

  // 句式指纹单列一条：这是整份清单里最硬的部分，不该被"套话密度"淹掉
  const patternRows = flavorRows
    .map((r) => ({
      card: r.card,
      pats: r.scan.rows.filter((x) => x.type === 'pattern'),
    }))
    .filter((r) => r.pats.length)
    .sort((a, b) => b.pats.reduce((s, p) => s + p.total, 0) - a.pats.reduce((s, p) => s + p.total, 0))
  const patternTotal = patternRows.reduce((s, r) => s + r.pats.reduce((t, p) => t + p.total, 0), 0)
  if (patternTotal >= rules.patternMax) {
    add(
      patternTotal > rules.patternMax * 3 ? 'bad' : 'warn',
      'style',
      `句式指纹：${patternTotal} 处（不是…而是…／不仅…而且…／三连排比／中文夹英文）`,
      '这几条是"鱼八股"里最难自己发现的：单句读着都顺，连起来读就是朗诵稿。否定式定义砍掉一半，三连排比砍成两句，英文括号直接删。',
      patternRows.map((r) => `第${r.card.no}章 ${r.card.title}：${r.pats.map((p) => `${p.kind}×${p.total}`).join('；')}`),
    )
  }

  // ---- 格式路标复读：同一种"动词 + 冒号 + 整段引文"用了多少次 ----
  // 冒号不是病：中文小说拿它引对白、引输入、引清单都正当。病的是**同一个格式变成
  // 唯一的镜头语言**——整章都用"动词 + 冒号 + 空行 + 引文"往下推，动词还只有那一个。
  // 所以看两件事：总量（每万字几处）和集中度（最多的那个动词占几成）。
  //
  // 阈值照旧相对这本书自己。实测：《某长篇》卷内中位 14.3 处/万字，最高第 36 章
  // 134.4 处（57% 是「他敲：」）；同一作者的《某长篇》中位 0 处。用绝对阈值
  // 会把这整本书判成有病，而它只是选了另一种排版。
  const leadRows = []
  const heavyRows = []
  for (const card of written) {
    const text = texts.get(card.no) || ''
    // 分母只用正文实测：card.words 是落盘那一刻的字数，正文被手改过（体检自己会用
    // wordsync 报出来）之后它就是过期的，而分子数的是**现在的**正文——
    // 一个用旧分母、一个数新正文，"每万字几处"整体偏，阈值判定跟着错。
    const words = countWords(text)
    if (words < 200) continue
    const lead = formatLeads(text)
    leadRows.push({ card, ...lead, per10k: (lead.leads / words) * 10000 })
    const heavy = heavyModifiers(text)
    heavyRows.push({ card, ...heavy, per1k: (heavy.hits / words) * 1000 })
  }
  const leadCut = bookFloor(leadRows.map((r) => r.per10k), rules.leadPer10k)
  const leadFloor = leadCut.floor
  const leadHeavy = leadRows
    .filter((r) => r.leads >= 4 && r.per10k > leadFloor && (r.topCount >= 4 || r.topShare >= 0.5))
    .sort((a, b) => b.per10k - a.per10k)
  // 判定线的说法跟着口径走：样本够就说中位，不够就说"这一轮用绝对地板"。
  // 不写这句，报告上会出现"中线是每万字 0.0 处"这种自相矛盾的话（样本不足时中位数是 0 或自身）。
  const leadCutText = leadCut.thin
    ? `只有 ${leadCut.samples} 章，量不出"这本书的常态"（中位数要 3 章以上才有意义），这一轮直接按绝对地板 ${rules.leadPer10k} 处/万字判`
    : `中线是每万字 ${leadCut.median.toFixed(1)} 处，这几章的判定线是 ${leadFloor.toFixed(1)} 处/万字（和绝对地板 ${rules.leadPer10k} 取大）`
  if (leadHeavy.length) {
    const mechanical = leadHeavy.filter((r) => r.topShare >= 0.6 && r.topCount >= 8)
    add(
      mechanical.length ? 'warn' : 'info',
      'formatlead',
      `格式复读：${leadHeavy.length} 章把"动词 + 冒号 + 引文"用成了主推进方式`,
      `${leadCutText}。` +
        '这个格式本身没有错——错的是它成了唯一的镜头语言：读者连着看三十次"他敲："，看到的就不是紧张，是排版。' +
        '改法不是把冒号删光（那会把对白和引文一起弄坏），而是换着来：同一个动作分别写成叙述、对白、动作三种，' +
        '或者把其中几次并成一句间接引语。集中度超过六成的那几章，问题通常只在"动词只有一个"。',
      leadHeavy
        .slice(0, limit)
        .map(
          (r) =>
            `第${r.card.no}章 ${r.card.title}：${r.per10k.toFixed(1)} 处/万字（${r.leads} 处）｜${Math.round(
              r.topShare * 100,
            )}% 是「${r.topVerb}：」`,
        ),
    )
  }

  // ---- 重定语：一个分句四个以上"的" ----
  // 和"超长段落"是两个尺度：段落长可能是详写，定语链长一定是**主干来得太晚**
  // ——读者读到名词时已经忘了句首在说谁。按分句算，不按整句算：整句数"的"会把
  // 列举和算式一起算进来（实测误报过"e 的七百次方大约是 10 的 304 次方"）。
  // 实测：《某长篇》10.6 万字只有 1 处，《某长篇》8.4 万字 0 处——所以它只在
  // 定语套定语的长句书里触发，报的是"这一句值得拆"，不是"这本书有病"。
  // 样本量门槛同上一节（bookFloor）：1–2 章的书里"中位 × 2"数学上不可能被超过。
  const heavyCut = bookFloor(heavyRows.map((r) => r.per1k), rules.heavyDePer1k)
  const heavyFloor = heavyCut.floor
  const heavyCutText = heavyCut.thin
    ? `只有 ${heavyCut.samples} 章，量不出"这本书的常态"（中位数要 3 章以上才有意义），这一轮直接按绝对地板 ${rules.heavyDePer1k} 处/千字判`
    : `中线是每千字 ${heavyCut.median.toFixed(2)} 处，判定线 ${heavyFloor.toFixed(2)} 处/千字（和绝对地板 ${rules.heavyDePer1k} 取大）`
  const heavyDense = heavyRows.filter((r) => r.per1k > heavyFloor).sort((a, b) => b.per1k - a.per1k)
  if (heavyDense.length) {
    add(
      'info',
      'heavyde',
      `重定语：${heavyDense.length} 章的分句里堆了四个以上的"的"`,
      `${heavyCutText}。` +
        '这不是"文笔差"，是句子结构问题：定语一层套一层，主干就来得太晚。' +
        '改法固定——把最长的那句拆成两句，先让人和东西出现，再补它的来历、条件和限制。',
      heavyDense
        .slice(0, limit)
        .map((r) => `第${r.card.no}章 ${r.card.title}：${r.per1k.toFixed(2)} 处/千字（${r.hits} 句，最长 ${r.worst} 个"的"）｜例：${r.samples[0] || ''}`),
    )
  }

  // ---- 复读：同一个风格词跨了多章 ----
  // 为什么不用 n-gram：实测把《某短篇》切成六段跑，榜首是「妈妈×114、自己×58」，
  // 人类小说一样"复读"。真正的信号在**可替换的风格词**上，所以只看闭集。
  const repeat = repeatTics(
    flawEntries.map((e) => ({ no: e.no, text: texts.get(e.no) || '' })),
    { minChapters: flawRules.repeatChapters },
  ).slice(0, 10)
  if (repeat.length) {
    add(
      'info',
      'repeat',
      `复读：${repeat.length} 个风格词跨了 ${flawRules.repeatChapters} 章以上`,
      '同一个词在不同章里反复出现，读者不会说"用词重复"，会说"这本书有个人在念稿"。只统计可替换的套话/大词/塑料细节，人物名和常用词不算。删一半，剩下的换成具体动作或物件。',
      repeat.map(
        (r) => `${r.word} × ${r.count}，覆盖 ${r.chapters.length} 章（${r.chapters.slice(0, 8).join('/')}${r.chapters.length > 8 ? '…' : ''}）`,
      ),
    )
  }

  // ---- 五层里的三条：情绪真空 / 没有一处撑开 / 塑料细节 ----
  // 这三条是全套税则里**唯一实测能分离人和 AI** 的（方法见 lib/flaws.js 开头），
  // 其余九条要么反向、要么不分离，删掉了——留着它们的代价是每章都在误报。
  const lowEmotion = flawEntries.filter((e) => e.f.hits.emotion)
  const bareEmotion = flawEntries.filter((e) => e.f.hits.emotionBare)
  if (lowEmotion.length) {
    // 级别不再看"有几章为零"，看整本书的平均密度。
    // 原因：逐章为零在人类小说里太常见——实测作家丙《某长篇》23% 的章、作家甲 82%、作家丁 93%、
    // 三国 97% 的章情绪词为零（全是动作派写法）。拿"整章为零"当 bad，
    // 等于每本严肃文学的体检第一条永远是"情绪真空"，而它恰恰是禁令里要求的写法。
    const totalCh = flawEntries.length || 1
    const avgPerK = flawEntries.reduce((s, e) => s + (e.f.emotion ? e.f.emotion.perK : 0), 0) / totalCh
    // 情绪词密度是**代理指标**（flaws.js 里标的是 how:'proxy'），代理不该出 bad。
    // 三条实测量摆在一起就清楚了：AI 中位 0.36‰、人类下限 0.91‰、《三国演义》0.12‰——
    // 古典动作派的写法比 AI 还低。任何门槛都会误伤一头，所以它最高只到 warn。
    const level = avgPerK < flawRules.emotionBad ? 'warn' : 'info'
    add(
      level,
      'emotion',
      `情绪词偏少：${lowEmotion.length} 章每千字不到 ${flawRules.emotionWarn}（全书平均 ${avgPerK.toFixed(2)}‰）`,
      `这是一个代理指标，不是判决，所以它最高只到 warn。实测人类小说逐章为零很常见` +
        `（作家丙 23% 的章、三国 97%），而《三国演义》全书平均只有 0.12‰——比 AI 中位的 0.36‰ 还低。` +
        `它量的是文体，不是好坏。真要改，别加"他很难过"，写他做错的一件事、说错的一个字——` +
        `但先确认这一章本来就不是该用动作撑住的场面戏。`,
      lowEmotion
        .sort((a, b) => a.f.emotion.perK - b.f.emotion.perK)
        .map((e) => `第${e.no}章 ${e.title}：${e.f.emotion.perK.toFixed(2)}‰（${e.f.emotion.total} 处 / ${e.f.emotion.distinct} 种）`),
    )
  }

  // 「没有一处撑开」不再单独成一条：它和上面那句一段量的是同一件事，
  // 已经合并进 metronome（谁先命中都归那里）。分开报的代价是同一章出现两条同样的建议。

  const plasticCh = flawEntries.filter((e) => e.f.hits.plastic)
  if (plasticCh.length) {
    add(
      'info',
      'plastic',
      `塑料细节：${plasticCh.length} 章出现标准化描写`,
      '心脏狂跳、空气凝固、伸手不见五指、头皮发麻——这些不是错词，是**没有画面**的词。同一个情境下换成一个只有这个人才会做的动作，它会立刻有画面。',
      plasticCh.map((e) => `第${e.no}章 ${e.title}：${e.f.plastic.plasticHits.map(([w, n]) => `${w}×${n}`).join('、')}`),
    )
  }

  // 节奏：两个尺度、一个结论。
  //   - 章级：一句一段占比 ≥ 45%，或全章最长的一段不到 flawRules.longestPara 字（默认 40）——**同一条 finding**。
  //     这两个判据量的是同一件事（段落碎到没有一处展开），分开报会让同一章出现
  //     两条"你要合并段落"，那是重复告警。所以谁先命中都归到这一条里。
  //   - 书级：全书中位段均句 < 4 —— 整本都碎就不逐章骂，一句话说清。
  // 人类小说：一句一段 0–20%、段均 7.7–16.3 句，两个尺度在人类样本上都为 0。
  const metro = flawEntries.filter((e) => e.f.hits.metronome || e.f.hits.flatPace)
  const bookRhythm = medianOf(flawEntries.map((e) => e.f.rhythm.mean))
  if (metro.length || (flawEntries.length >= 3 && bookRhythm < flawRules.rhythmBook)) {
    const title = metro.length
      ? `段落太碎：${metro.length} 章一句一段超过 ${Math.round(flawRules.oneSentenceRatio * 100)}%，或全章没有一段撑到 ${flawRules.longestPara} 字`
      : `节奏偏碎：全书段均 ${bookRhythm.toFixed(1)} 句/段`
    add(
      'info',
      'metronome',
      title,
      `人类小说一段普遍是 7.7–16.3 句、一句一段只占 0–20%；这本书全书中位 ${bookRhythm.toFixed(1)} 句/段、一句一段占 ${Math.round(medianOf(flawEntries.map((e) => e.f.oneSentence.ratio)) * 100)}%。短段是网文的排版习惯，本身没错；问题是一整章每段都只有一句，读起来是均匀的鼓点。改法是**合并段落**——挑两三处把同一场戏里的三段并成一段，比加字有用得多。`,
      metro.length
        ? metro.map(
            (e) =>
              `第${e.no}章 ${e.title}：一句一段 ${Math.round(e.f.oneSentence.ratio * 100)}%（${e.f.oneSentence.hits}/${e.f.oneSentence.paragraphs} 段），段均 ${e.f.rhythm.mean.toFixed(2)} 句，最长段 ${e.f.para.max} 字`,
          )
        : [`${flawEntries.length} 章段均句数中位 ${bookRhythm.toFixed(2)}（每章都在 4 句以下，不是某一章的问题）`],
    )
  }

  // 单词超载：单个风格词每千字超过 3 个。整体密度不高但一个词反复用的章，
  // 只有这条能抓到——这是长篇最典型的"复读机"。
  const overload = flawEntries.filter((e) => e.f.hits.wording)
  if (overload.length) {
    add(
      'warn',
      'wording',
      `单词超载：${overload.length} 章有单个风格词每千字超过 ${flawRules.singleTicPerK} 个`,
      '整体套话密度不高、但某一个词反复用的章，只有这一项抓得到。微微/淡淡/缓缓这类弱化副词每千字超过 3 个就已经是 AI 特征。删掉大部分，只留真正需要强调"微弱"的地方。',
      overload
        .sort((a, b) => b.f.tic.perK - a.f.tic.perK)
        .map((e) => `第${e.no}章 ${e.title}：${e.f.tic.word}×${e.f.tic.count}（${e.f.tic.perK.toFixed(1)}‰）`),
    )
  }

  // ---- 重复四字串 ----
  if (written.length >= 3) {
    const grams = repeatedNgrams(
      written.map((c) => texts.get(c.no) || '').filter((t) => countWords(t) >= 200),
      4,
      rules.repeatMin,
    ).slice(0, 8)
    if (grams.length) {
      add('info', 'style', '反复出现的四字串', '同一组字在全书出现这么多次，读者会听出"同一句话"。挑几处换掉。', grams.map(([g, n]) => `${g} × ${n}`))
    }
  }

  // ---- 对话比 ----
  const dialogueRows = []
  for (const card of written) {
    const text = texts.get(card.no) || ''
    // 分母只用正文实测：card.words 是落盘那一刻的字数，正文被手改过（体检自己会用
    // wordsync 报出来）之后它就是过期的，而分子数的是**现在的**正文——
    // 一个用旧分母、一个数新正文，"每万字几处"整体偏，阈值判定跟着错。
    const words = countWords(text)
    if (words < 300) continue
    const ratio = dialogueRatio(text)
    if (ratio < rules.dialogueLow) dialogueRows.push(`第${card.no}章 ${card.title}：${Math.round(ratio * 100)}%（对话太少，容易变成说明书）`)
    else if (ratio > rules.dialogueHigh) dialogueRows.push(`第${card.no}章 ${card.title}：${Math.round(ratio * 100)}%（几乎全靠对话，画面是空的）`)
  }
  if (dialogueRows.length) {
    add('info', 'style', '对话比例异常', '网文的舒适区间大概在 20%–55%。', dialogueRows)
  }

  // ---- 超长段落 ----
  const paraRows = []
  for (const card of written) {
    const longs = longParagraphs(texts.get(card.no) || '', rules.longParagraph)
    if (longs.length >= 2) paraRows.push(`第${card.no}章 ${card.title}：${longs.length} 段超过 ${rules.longParagraph} 字（最长 ${longs[0].len} 字）`)
  }
  if (paraRows.length) {
    add('info', 'style', '段落偏长', '手机上一屏放不下的段落，读者会跳。', paraRows)
  }

  // ---- 引号风格：多模型流水线最容易踩的一脚 ----
  // 有的模型交回来的稿子用半角引号（这是它们的习惯，不是你写错了）。
  // 单章看没事，几章放在一起读会跳戏；而且它在正文里看起来像代码。
  //
  // 判据：**正文里出现了半角引号就该报**。旧版的守卫是
  //   `asciiChapters.length && fullCount > asciiCount * 3`
  // ——方向是反的：半角越多越安静。它想表达的是"中文全角为主才算正常"，
  // 可写成乘法之后得到的是"半角必须少于全角的 1/3 才报"，于是
  // ①一本**整本都用半角**的书（fullCount=0）永远不报，而那正是最该报的一种；
  // ②半角占四成的书也不报，只有"全角压倒性多数、却又混进几处半角"才报——
  //   这条检查实际上只在最轻微的形态上生效。
  // 现在把判据正过来：`asciiCount > 0` 就报。"全角为主才算正常"的意思改成写进
  // 文案与**级别**：全角占绝对多数时说明是"混进来几处"（warn 仍成立，因为
  // 混进来的正是多模型流水线的破口）；量很少（1–3 处）时降成 info——
  // 那可能只是一个英寸符号或英文引语，看一眼就够，但不许再说"没事"。
  let fullCount = 0
  let asciiCount = 0
  const asciiChapters = []
  for (const card of written) {
    const text = texts.get(card.no) || ''
    const full = (text.match(/[“”「」『』]/g) || []).length
    const ascii = (text.match(/"/g) || []).length
    fullCount += full
    asciiCount += ascii
    if (ascii >= 4) asciiChapters.push(`第${card.no}章 ${card.title}：半角 ${ascii} 处${full ? `，全角 ${full} 处` : '（全章没有全角引号）'}`)
  }
  if (asciiCount > 0) {
    const quoteTotal = fullCount + asciiCount
    const asciiShare = quoteTotal ? asciiCount / quoteTotal : 1
    // 全角为主 / 半角为主，决定文案说的那句"这本书现在是什么状态"：
    // 前者是"混进来了"，后者是"整本都换了引号家族"——两种改法不一样。
    const shape = fullCount > asciiCount ? '全角为主，半角是混进来的' : '半角已经占多数（这本书的引号家族整个换了）'
    const rows = asciiChapters.length
      ? asciiChapters
      : [
          `半角 ${asciiCount} 处，分散在 ${
            new Set(written.filter((c) => (texts.get(c.no) || '').includes('"')).map((c) => c.no)).size
          } 章里（单章都不到 4 处）`,
        ]
    add(
      asciiCount >= 4 ? 'warn' : 'info',
      'style',
      // 标题跟着形态变：全角为主时是"混进来了"，半角为主时那本书就是"在用半角引号"——
      // 两种改法不一样（前者找那一处改掉，后者统一换家族）。
      `引号风格不统一（${fullCount > asciiCount ? '半角混进来了' : '这本书在用半角引号'}）：${asciiCount} 处`,
      `全书引号：全角 ${fullCount} 处 / 半角 ${asciiCount} 处（半角占 ${Math.round(asciiShare * 100)}%，${shape}）。` +
        '多模型流水线最常见的破坏：某个模型交回来的段落用半角引号。单章看不出问题，几章连着读会跳戏；' +
        '它在正文里也像代码。统一成全角（「」或“”）再往下写。',
      rows,
    )
  }

  // ---- 截断草稿：模型输出被切断，或者复制时少了尾巴 ----
  const truncated = written.filter((c) => isTruncated(texts.get(c.no) || ''))
  if (truncated.length) {
    add(
      'warn',
      'truncated',
      `草稿可能被截断的章：${truncated.length} 章`,
      '正文停在一个不像句末的位置。最常见的原因是模型输出被 max_tokens 切断、或者复制时漏了尾巴；' +
        '但破折号收尾、冒号引语收尾（"…后人诗曰："）也会落在这里，看一眼再决定。' +
        '真被截断的章不要标定稿——先补齐，或者把这一章的重心挪到已写的部分重写。',
      truncated.map((c) => `第${c.no}章 ${c.title}：……${(texts.get(c.no) || '').slice(-28)}`),
    )
  }

  // ---- 撞场：两章正文高度重合 ----
  // 8 字切片 + Jaccard，只在最近 10 章窗口内比，阈值 0.35——判据与阈值取自
  // dsh-novel-forge（他们用 8 字 shingle 而不是 4 字串，正是因为 4 字串全是人名和常用词）。
  // 只报不改：重复的桥段有两种，抄自己（水文）和刻意的回环，后者该在章卡里写清楚。
  const SHINGLE = 8
  const shard = written.map((card) => {
    const s = (texts.get(card.no) || '').replace(/\s/g, '')
    const set = new Set()
    for (let i = 0; i + SHINGLE <= s.length; i += 1) set.add(s.slice(i, i + SHINGLE))
    return { card, set }
  })
  const collides = []
  for (let i = 0; i < shard.length; i += 1) {
    for (let j = i + 1; j < shard.length; j += 1) {
      if (shard[j].card.no - shard[i].card.no > rules.collisionWindow) break
      const a = shard[i]
      const b = shard[j]
      if (!a.set.size || !b.set.size) continue
      let inter = 0
      for (const x of a.set) if (b.set.has(x)) inter += 1
      const jac = inter / (a.set.size + b.set.size - inter)
      if (jac >= rules.collision) collides.push({ a: a.card, b: b.card, jac })
    }
  }
  if (collides.length) {
    add(
      'warn',
      'collision',
      `撞场：${collides.length} 对章节正文高度重合`,
      `判据是 8 字滑窗的重合率 ≥ ${Math.round(rules.collision * 100)}%，只在相邻 ${rules.collisionWindow} 章内比。相同的话反复出现是水文，整段相似多半是同一场戏写了两遍——如果确实是刻意的回环，在章卡里写清楚是哪一段在复现。`,
      collides
        .sort((a, b) => b.jac - a.jac)
        .slice(0, 8)
        .map((x) => `第${x.a.no}章 × 第${x.b.no}章：重合 ${Math.round(x.jac * 100)}%`),
    )
  }

  // ---- 人设核对：台词里出现了他的"绝不说"；有台词却一个口头禅都没有 ----
  // 自由文本的「说话方式」没法机检，所以人物卡上另有两栏可核对的短语：tics / taboo。
  // 判据是他自己在 forge 里踩出来的两条：taboo 用**子句起点**匹配（避免「在下」命中
  // 「坐在下手」），tics 要求"有台词就有口头禅"，否则这个人的声音没立起来。
  {
    const names = project.characters.map((c) => c.name)
    const tabooRows = []
    const silentRows = []
    for (const card of written) {
      const text = texts.get(card.no) || ''
      const d = dialogueBySpeaker(text, names)
      for (const row of d.rows) {
        const person = project.characters.find((c) => c.name === row.name)
        if (!person) continue
        for (const term of person.taboo || []) {
          const hits = clauseHits(row.lines.join('\n'), term)
          if (hits) tabooRows.push(`第${card.no}章 ${person.name}：说了禁词「${term}」×${hits}`)
        }
        if ((person.tics || []).length && row.n >= 4 && !(person.tics || []).some((t) => row.lines.join('').includes(t))) {
          silentRows.push(`第${card.no}章 ${person.name}：${row.n} 句台词，一个口头禅都没用`)
        }
      }
    }
    if (tabooRows.length) {
      add('warn', 'voice', `人设核对：${tabooRows.length} 处台词踩了「绝不说」`, '人物卡上 taboo 那一栏是这个人不会说的话。踩了只有两种可能：这句不该由他说，或者这一栏写错了。前者改台词，后者改卡——别放着不管。', tabooRows)
    }
    if (silentRows.length) {
      add('info', 'voice', `人设核对：${silentRows.length} 处有台词但没有口头禅`, '口头禅不是每句都要有，但一场戏里一次都不出现，这个人就和别人共用了一条舌头。要么用一次，要么把 tics 那一栏删掉——写了不用比不写更坏。', silentRows)
    }
  }

  // ---- 声音：卡上声明 vs 纸上实测 ----
  // 这一节管的是**声明与实测的差**，不是"写得好不好"：
  //   · 卡上写「短句」，实测句均 15 字 —— 卡过期了，或者这一章换人了；
  //   · 卡上声明了签名「没说完」，12 句台词一次没用 —— 写了不用比不写更坏；
  //   · 第 41 章起声明了声音变化，实测前后句均只差 0.3 字 —— 变化停在卡上，没落到纸上。
  // 判据全部要求样本量（15 句 / 12 句 / 每段 10 句），因为单章句均的 sd 能到 12，
  // 样本不够时"差异"和噪声分不开。
  {
    const chapters = written.map((c) => ({ no: c.no, text: texts.get(c.no) || '' }))
    const rep = voiceReport(project, chapters)
    const mismatch = []
    for (const row of rep.rows) {
      for (const issue of row.issues) mismatch.push(`${row.name}：${issue.message}`)
    }
    if (mismatch.length) {
      add(
        'warn',
        'voice',
        `人设核对：${mismatch.length} 处「卡上写的」和「纸上写的」对不上`,
        '这些不是文笔问题，是**声明和实际分叉**。两种修法都可以：改台词让它回到卡上，或者改卡承认这个人变了——但放着不管，那份卡就成了摆设，后面每一章都按一个假的人设写。',
        mismatch,
      )
    }
    if (rep.pairs.length) {
      add(
        'info',
        'voice',
        `七维全重合：${rep.pairs.length} 对人物说得一模一样`,
        '句均、短句率、没说完率、省略号率、问句率、语气词率、分句长——七项同时落在同一档。这不是判决（人类写的两个人也可能落在同一档），但值得看一眼他们是不是真的两个人。',
        rep.pairs.map((p) => `${p.a} 与 ${p.b}：七项全部重合`),
      )
    }
    // 归属率也是一条信息：低到一定程度，上面所有结论都只是在样本上成立
    if (rep.lines >= 60 && rep.coverage < 0.25) {
      add(
        'info',
        'voice',
        `台词归属率只有 ${Math.round(rep.coverage * 100)}%`,
        '归属只认「名字 + 言说动词」的稳形态（`X说：` / `……，X说`），认不出的一律不猜。归属率低意味着"每个人说话什么风格"的结论样本偏少；想让它准，写对话时给说话人加名字标签就行——这一条是提醒，不是要求每句都加。',
        [`${rep.attributed} / ${rep.lines} 条`],
      )
    }
  }

  // ---- 文风贴合度：这一章离"这本书自己的常态"多远 ----
  // 只用标尺维度（这本书逐章都稳的那几项）。判据是 ≥2 项越界才报：
  // 单项越界在真实书稿里很常见（一场打戏的句均天然会短），报它等于制造噪音。
  //
  // 合成标尺（synthesized，比如熔炉）不参与判定：它的区间是按几家语料加权拼出来的，
  // 不是"这本书逐章量出来的"，拿它当门槛等于用别人的尺子量自己——实测套到《某长篇》
  // 上 60/60 块全部越界。要量，用 novel_style action=fit 显式查。
  {
    const profile = project.style && project.style.profile
    if (profile && profile.synthesized) {
      // 不报，但在返回值里留一句说明，免得用户以为"绑了标尺却没反应"。
      // 走 add() 而不是直接 push：这条的 code 是 'style'，直接 push 会绕过 want()，
      // 于是 `focus=ledger` 这种请求也会混进一条文风标尺的说明——focus 的语义
      // 是"只看这一类"，漏一条就不是只看这一类了（C8 顺带修的同一类问题）。
      add(
        'info',
        'style',
        `文风标尺是合成的（${profile.label || '未命名'}）`,
        '这份区间是按几家语料加权拼出来的参考值，不是这本书逐章量出来的，' +
          '所以体检不拿它下判定。想知道这一章离它多远，用 `novel_style({ action: "fit" })` 单独查。',
        [],
      )
    } else if (profile && profile.gates && profile.gates.length) {
      const off = []
      let measured = 0
      for (const card of written) {
        const body = maskedByNo.get(card.no) || texts.get(card.no) || ''
        const fit = styleFit(profile, body)
        if (!fit) continue
        measured += 1
        if (fit.bad.length < 2) continue
        off.push(`第${card.no}章 ${card.title}：${styleFitLine(fit)}`)
      }
      if (off.length) {
        add(
          'warn',
          'style',
          `文风贴合：${off.length}/${measured} 章跑出标尺（≥2 项）`,
          `标尺是从《${profile.label || '样本书'}》量出来的 ${profile.gates.length} 项区间（${profile.gates.join('、')}），每一项在这本样书里逐章都稳。越界不代表写得差，代表**不像这本书**——如果是刻意的（比如打戏就该短），把这一章记下来当例外；如果不是，就按区间调。`,
          off.slice(0, 8),
        )
      }
    }
  }

  // ---- 发刀：只查声明过 knife 的章 ----
  // 这一块刻意不做"疼不疼"的判断：我试了两个检测器都失败（章尾判词、整章判词密度，
  // 刀章与反例章区间重叠），所以这里只查三件能查的事——有没有"希望最后一手"、
  // 落点是不是标在前段、落点之后 3 段有没有解释/总结句。
  {
    const declared = written.filter((c) => c.knife)
    if (declared.length) {
      const rows = []
      let bad = 0
      for (const card of declared) {
        const r = knifeCheck(card, texts.get(card.no) || '')
        if (!r.issues.length) continue
        if (r.issues.some((i) => i.level === 'bad')) bad += 1
        for (const i of r.issues) rows.push(`第${card.no}章 ${card.title}：${i.msg} —— ${i.fix}`)
      }
      if (rows.length) {
        add(
          bad ? 'bad' : 'warn',
          'knife',
          `发刀核对：${declared.length} 章声明了刀子，${rows.length} 处对不上`,
          '这两本样书里，刀子的成败落在信息结构上，不在断句上（网文甲刀章段长中位 33 字、网文乙 11 字，完全相反）。所以这里只校结构：希望最后一手、落点位置、刀后有没有解释。疼不疼仍然只能人读。',
          rows.slice(0, 8),
        )
      }
    }
  }

  // ---- 爽点：只查声明过 shuang 的章 ----
  // 同样不判"爽不爽"。查的是结构件在不在，十件（完整清单在 lib/bizwar.js 的 shuangCheck）：
  // 类型、围观装置、谁来念这个数、翻面点是不是主角自己、落地动作有没有数字和单位、
  // 章末那句多长、章末落不落在台词上、"震惊"多而围观为零、有没有一个真实商业动作、
  // 章卡上的在场人物出没出场。
  {
    const declared = written.filter((c) => c.shuang)
    if (declared.length) {
      const rows = []
      let bad = 0
      for (const card of declared) {
        const r = shuangCheck(card, texts.get(card.no) || '')
        if (!r.issues.length) continue
        if (r.issues.some((i) => i.level === 'bad')) bad += 1
        for (const i of r.issues) rows.push(`第${card.no}章 ${card.title}：${i.msg} —— ${i.fix}`)
      }
      if (rows.length) {
        add(
          bad ? 'bad' : 'warn',
          'shuang',
          `爽点核对：${declared.length} 章声明了爽点，${rows.length} 处对不上`,
          '那本 1204 章的样书里，爽感的装置是围观（网友 1122 / 直播间 444 / 热搜 346 / 弹幕 337），不是"众人震惊"（约 700 次）；收编（180 次）是打脸（82 次）的两倍。这里只校这些结构件，爽不爽仍然只能人读。',
          rows.slice(0, 8),
        )
      }
    }
  }

  // ---- 爽点节律：第三人称反应词的分布 ----
  // 这段的判据很窄：只数"别人身体上的反应"（震惊/愣住/下巴…）在每章里出现几次。
  // 它既认不出打脸、收编、数字排面这些别的写法，也数不到围观装置（网友/弹幕/热搜）
  // ——样书里两类是 2991 : 1030，不是一回事。所以要三道闸：
  //   1) 题材闸。八拍与反应装置整套是从都市商战那本 1204 章蒸馏出来的，只在都市题材、
  //      或作者自己在章卡上声明过 shuang 的书里跑——照下面 prose 那条的写法，读的是
  //      同一个 normalizeGenre(project.genre)。没有这道闸时，实测《某长篇》
  //      （genre 归一成「科幻」，40 章，一条反应词都没写）被报成"前后两次爽点章之间
  //      最长隔了 40 章""只有 0 章有爽点"——越界的判据比不报更坏。
  //   2) 过线章 ≥2 才谈空档。一个都没有的时候"最长空档"就是全书长度，那不是间隔，
  //      是"一次都没发生"，印成"前后两次"就是自己打自己。
  //   3) 文案只陈述分布（几章过线、命中数怎么分布、最长空档在第几章到第几章），
  //      不下"这本书没有爽点"的结论：判据不够格下那个结论。
  {
    const genre = normalizeGenre(project.genre)
    const declared = cards.some((c) => c.shuang)
    const m =
      declared || SHUANG_GENRES.includes(genre.genre)
        ? shuangMetrics(written.map((c) => ({ no: c.no, text: texts.get(c.no) || '' })))
        : null
    if (m && m.chapters >= 12) {
      const h = m.histogram || {}
      const dist = `命中 0 处 ${h[0] || 0} 章、1–2 处 ${(h[1] || 0) + (h[2] || 0)} 章、≥${m.threshold} 处 ${m.hot} 章`
      const rate = Math.round(m.rate * 1000) / 10
      if (m.hot >= 2 && m.gapAt && m.gapMax > 30) {
        add('warn', 'shuang-gap',
          `爽点节律：最长一段连续 ${m.gapMax} 章没有出现第三人称反应（第 ${m.gapAt.from}–${m.gapAt.to} 章）`,
          `这是分布陈述，不是判词。判据只数 ${m.vocab} 个第三人称反应词，一章 ${m.threshold} 处以上算"这章有人反应"，它认不出打脸、收编、数字排面。` +
            `全书 ${m.chapters} 章：${dist}。样书（1204 章都市商战）的空档 p90 = 26 章、中位 8 章。` +
            '空档长只说明"这一段没人做出反应"，不说明"这一段没有爽点"。真要补，把这段里的一章改成小爽点：给一笔钱、收一个人、露一次排面，让一个第三方把数念出来。',
          [])
      }
      if (m.rate < 0.03) {
        add('warn', 'shuang-gap',
          `爽点节律：${m.chapters} 章里 ${m.hot} 章的第三人称反应命中 ≥${m.threshold} 处（${rate}%；样书 7.2%）`,
          `分布陈述：${dist}。判据只认第三人称反应词，所以"过线的少"说的是"这本书没写别人做反应"，不是"这本书没有爽点"——` +
            '冷硬、纯谈判、第一人称的书本来就不写这类反应，样书 7.2% 是那本都市商战的下限，不是所有书的下限。' +
            '要让这个数有意义：在章卡上声明 `shuang`（那会逐章核对结构件），或者把某个第三方的反应写实（谁在念这个数、他念完群里怎么变）。',
          [])
      }
    }
  }

  // ---- 文笔：排版级标尺。只在题材是都市时跑 ----
  // 段中位 15、一句一段 77%、纯台词段 34.6%、标签率 0.4%——这些是"都市对话文"的质地。
  // 拿它去量玄幻（段均 1.4 句、句均 28 字）会全错，所以这里读 genre，是插件里唯一一处该读的。
  {
    const g = normalizeGenre(project.genre)
    if (g.genre === '都市' && written.length >= 3) {
      const rows = []
      let bad = 0
      for (const card of written) {
        const r = proseCheck(card, texts.get(card.no) || '')
        if (!r.issues || !r.issues.length) continue
        if (r.issues.some((i) => i.level === 'bad')) bad += 1
        for (const i of r.issues) rows.push(`第${card.no}章 ${card.title}：${i.msg} —— ${i.fix}`)
      }
      if (rows.length) {
        add(
          bad ? 'bad' : 'warn',
          'prose',
          `文笔排版核对：${written.length} 章里 ${rows.length} 处偏离（样书：段中位 15 字、一句一段 77%、纯台词段 34.6%、标签率 0.4%）`,
          '这几条是"都市对话文"的排版质地，不是文笔好坏。真要改，先改最便宜的：把长段按句切开、把"他说"删掉、把半角引号统一成全角。',
          rows.slice(0, 8),
        )
      }
    }
  }

  // ---- 公文／官方通告：小说里出现"发布出去的文件"就得按体例写 ----
  // 检出但没声明 → 提醒先调 novel_doc；声明了 → 按文种体例逐项对。
  // 只查体例与语气刻度，不查政策内容。
  {
    const found = []
    const bad = []
    let docHeavy = 0
    for (const card of written) {
      const text = texts.get(card.no) || ''
      const d = detectOfficialese(text)
      if (!d.hit) continue
      const total = text.split(/\n+/).filter((s) => s.trim()).length || 1
      if (d.spans.length / total >= 0.3) docHeavy += 1
      if (!card.doc) {
        const kinds = [...new Set(d.spans.map((s) => s.type))].join('、')
        found.push(`第${card.no}章 ${card.title}：检出 ${d.spans.length} 处公文段（像是「${kinds}」），章卡上没声明 doc`)
        continue
      }
      const r = officialeseCheck(text, card.doc.type)
      for (const i of r.issues) {
        if (i.level === 'info') continue
        bad.push(`第${card.no}章 ${card.title}（${r.type || card.doc.type}）：${i.msg} —— ${i.fix}`)
      }
    }
    if (found.length) {
      add(
        'warn',
        'officialese',
        `公文体例：${found.length} 章出现公文段但没声明文种`,
        '小说里的通告/通缉/公告/判决，读者一眼能看出真假。先 `novel_doc({ action: "types" })` 定文种，把那一段按骨架写，再 `novel_doc({ action: "check" })` 对一遍。章卡上写 `doc: { type: "通告" }`，novel_context 会自动把体例注入。',
        found.slice(0, 6),
      )
    }
    if (bad.length) {
      add('warn', 'officialese', `公文体例：${bad.length} 处不合格`, '这些是"看得出不是真文件"的地方：要素缺项、语气刻度用错、出现感叹号或黑名单词、句长离基线太远。逐条改，改完再跑一次。', bad.slice(0, 8))
    }
    if (docHeavy) {
      add(
        'info',
        'officialese',
        `有 ${docHeavy} 章以公文为主体，AI 味扫描跳过了其中的公文段`,
        '公文本来就"人机"：套话、四字格、顿号三连、段末升华，全是 AI 味扫描的靶子——但那是公文的正确写法，不是模型手滑。所以这些章的公文段已被掩掉（只掩汉字，保留标点与数字）再扫叙述，不参与套话密度、重复、句式指纹、文风贴合的判定。',
        [],
      )
    }
  }

  // ---- 现实指涉：通用底层逻辑（年份真、名字假） ----
  // 机器只能判"该换没换"和"这处可能不该换"。影射、黑料、作者有话说明示，工具判不了。
  {
    const rows = []
    const asks = []
    for (const card of written) {
      const text = texts.get(card.no) || ''
      const { bad, ask } = pennameIssues(text)
      for (const h of bad) rows.push({ no: card.no, title: card.title, h })
      for (const h of ask) asks.push(`第${card.no}章 ${card.title}：「${h.real}」${h.reason}`)
    }
    const modern = NEEDS_PENNAME.some((x) => String(project.genre || '').includes(x))
    if (rows.length) {
      const byWord = new Map()
      for (const r of rows) byWord.set(r.h.real, (byWord.get(r.h.real) || 0) + 1)
      add(
        modern ? 'warn' : 'info',
        'reality',
        `现实指涉：${rows.length} 处漏网的（${[...byWord.entries()].map(([w, n]) => `${w}×${n}`).join('、')}）`,
        '这是**兜底**——正常流程里，人设、大纲、章卡在落盘前就会被 novel_bible / novel_outline 自动转化，不会走到这里。真跑出结果说明有两种情况：①正文是手写或外部导入的，没过大纲这一层；②词出现得晚（比如刚写进去的新公司名）。补的办法是 `novel_pen({ action: "apply", write: true })`，它只换"安全"那一档。',
        rows.slice(0, 8).map((r) => `第${r.no}章 ${r.title}：「${r.h.real}」→「${r.h.fake}」`),
      )
    }
    if (asks.length) {
      add('info', 'reality', `现实指涉：${asks.length} 处需人判断`, '这些后面跟着"大学/学院"之类的词，可能是机构名——工具不敢替你决定。看一眼再定。', asks.slice(0, 6))
    }
  }

  // ---- 内容门禁：不是"写得好不好"，是"这段根本不该落盘" ----
  // 判据全是零容忍的：占位符没填、模型自言自语、整段复制粘贴、隐藏角色泄底。
  {
    const blocking = []
    const warns = []
    for (const card of written) {
      const g = contentGate(project, card, texts.get(card.no) || '', {
        engineeringLeak: Boolean(rules.content && rules.content.engineeringLeak),
      })
      for (const b of g.blocking) blocking.push(`第${card.no}章：${b.message}`)
      for (const w of g.warnings) warns.push(`第${card.no}章：${w.message}`)
    }
    if (blocking.length) {
      add('bad', 'content', `内容门禁：${blocking.length} 处不该落盘的东西`, '这些不是文笔问题——占位符没填、模型在正文里自我介绍、两段一字不差、还没揭面的人提前出场。命中就是命中，没有阈值可调。', blocking)
    }
    if (warns.length) {
      add('warn', 'content', `内容门禁（警告）：${warns.length} 处`, '工程术语、重复句、已死角色开口、本章禁项——都可能是刻意为之，所以只警告不拦，但每一条都值得看一眼。', warns)
    }
  }

  // ---- 容量：这一章写得出硬下限吗 ----
  // 「卡上写了几件事，正文就只能摊出几件事」。公式与标定来自 forge：
  // 场景数×300 + 拍数×160（每场景封顶 5 拍，151 章标定、精确率 87%）。
  {
    // "还没写"的判据必须是**盘上有没有正文**，不能只看 `card.words === 0`。
    // 旧版只看卡上字数，于是导入书（正文在 chapters/ 里、卡上的 words 与 file 都空）
    // 每一章都被当成"还没写"的空卡，报告里整齐地印出一排「估算 920 字，差 7 拍才到 2000」
    // ——那些章早就写完了，而且多数已经过了硬下限。这一条恰好长在最该闭嘴的地方：
    // 它为"还没动笔的章"服务，却对着写完的章喊。
    // 两个判据缺一不可：① 这次真读到了正文（writtenSet）就别再劝；
    // ② 卡上记着字数（非导入、只是没读）同样不算待写。
    const pending = cards
      .filter((c) => c.status !== 'cut' && !writtenSet.has(c.no) && !(Number(c.words) > 0) && c.scenes && c.scenes.length)
      .slice(0, 12)
    const short = []
    for (const card of pending) {
      const est = estimateCapacity(card, { minChars: target(card) })
      if (!est.short) continue
      short.push(
        `第${card.no}章 ${card.title}：${est.scenes} 场 / ${est.beats} 拍 → 估算 ${est.estimated} 字，差 ${est.neededBeats} 拍才到 ${est.minChars}${est.thinScenes.length ? `（只有一拍的场景：${est.thinScenes.join('、')}）` : ''}`,
      )
    }
    if (short.length) {
      add(
        'warn',
        'capacity',
        `容量不足：${short.length} 张卡写不到硬下限`,
        `估算用的是「场景数×300 + 拍数×160」——场景少、或者一个场景只有一拍，摊出来的正文就到不了 ${MIN_CHAPTER_WORDS}。补的方式是**加事**：多一个阻碍、多一个代价、多一个在场的人，不是加形容词。或者给场景拆出第二拍（一件事 + 它的后果）。`,
        short,
      )
    }
  }

  // ---- 覆盖率：卡上写明的场景，正文里兑现了几个 ----
  {
    const rows = []
    for (const card of written) {
      if (!card.scenes || !card.scenes.length) continue
      const cov = sceneCoverage(card, texts.get(card.no) || '')
      if (cov.percent == null || cov.percent >= 100) continue
      rows.push(`第${card.no}章 ${card.title}：${cov.covered}/${cov.total}（${cov.percent}%）漏掉：${cov.missed.join('；')}`)
    }
    if (rows.length) {
      add(
        'info',
        'coverage',
        `场景对不上：${rows.length} 章有细纲里的场景在正文里找不到痕迹`,
        '判据是 4 字滑窗（"老赵交出钥匙"能对上原文的"交出钥匙"）。它认的是**字面痕迹**，所以换个说法重写就会被判成对不上——这一条只提醒你回头看一眼，不是判决。对不上的有两种：真漏（这一章少了这场），和改了主意（那就回头改卡）。',
        rows,
      )
    }
  }

  // ---- 空转：同一章反复写，字数不涨 ----
  // forge 的熔断解决的是"连驳 3 次"，我这边没有驳回动作，等价的问题形态是
  // "反复落盘但净增不到 100 字"——那不是修改，是在同一个地方打转。
  {
    const byChapter = new Map()
    for (const w of project.writes || []) {
      const list = byChapter.get(w.chapter) || []
      list.push(w)
      byChapter.set(w.chapter, list)
    }
    const spin = []
    for (const [no, list] of byChapter) {
      if (list.length < 3) continue
      const words = list.map((w) => w.words)
      const spread = Math.max(...words) - Math.min(...words)
      if (spread < 100) spin.push(`第${no}章：落盘 ${list.length} 次，字数只在 ${Math.min(...words)}–${Math.max(...words)} 之间晃`)
    }
    if (spin.length) {
      add('info', 'spin', `空转：${spin.length} 章反复写但字数没变`, '同一章连续落盘好几次、字数净增不到 100，说明改的是同一处、或者根本没改。这种时候换一回合重写比继续打磨划算——模型的注意力已经耗在这一段的表述上了。', spin)
    }
  }

  // ---- 会话疲劳：同一批里首稿越写越短 ----
  // 判据取自 forge：把每章的**第一次**落盘按时间排好，后半段均值低于前半 75% 就报。
  {
    const firsts = []
    const seen = new Set()
    for (const w of [...(project.writes || [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      if (seen.has(w.chapter) || !w.words) continue
      seen.add(w.chapter)
      firsts.push(w)
    }
    if (firsts.length >= 6) {
      const half = Math.floor(firsts.length / 2)
      const head = firsts.slice(0, half).map((w) => w.words)
      const tail = firsts.slice(firsts.length - half).map((w) => w.words)
      const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1)
      const mh = mean(head)
      const mt = mean(tail)
      if (mh > 0 && mt < mh * 0.75) {
        add(
          'info',
          'fatigue',
          `会话疲劳：首稿越写越短（${Math.round(mh)} → ${Math.round(mt)} 字）`,
          '同一轮里连着写，后半段的首稿比前半段短了四分之一以上——不是这一章内容少，是注意力在掉。换个会话接着写，把交接摘要（上一章摘要 + 本章卡）带过去；比硬撑有效。',
          [`前 ${half} 章首稿均 ${Math.round(mh)} 字，后 ${half} 章 ${Math.round(mt)} 字（低 ${Math.round((1 - mt / mh) * 100)}%）`],
        )
      }
    }
  }

  // ---- 平台结构体检：只在显式指定平台时跑 ----
  // 敏感词自查刻意不做——那是内容审查，不是写作质量，且词库要跟着平台一直改。
  if (opts.platform) {
    const rows = written.map((card) => {
      const entry = flawEntries.find((e) => e.no === card.no)
      return {
        no: card.no,
        title: card.title,
        // 字数走 wordsOf，和上面所有字数判断同一个口径：平台区间量的是"这一章有多少字"，
        // 卡上的记录可能是旧值（正文被手改过），导入书更是 0——那样每一章都会被判成
        // "字数不在区间内"，而错的是这一行读的数，不是这一章。
        words: wordsOf(card),
        dialogue: entry && entry.f ? entry.f.dialog.ratio : null,
        paraAvg: entry && entry.f ? entry.f.para.mean : 0,
        // 这里自己判一次钩子，不复用后面 hooks 那一段的结果——
        // 两段代码的执行顺序不该被一个变量绑定住（第一版就踩了 TDZ）。
        hook: Boolean(detectHookKind(texts.get(card.no) || '')),
      }
    })
    const report = platformReport(rows, String(opts.platform))
    if (report) {
      const errors = report.issues.filter((i) => i.level === 'error')
      add(
        errors.length ? 'warn' : 'info',
        'platform',
        `平台体检（${report.label}）：${report.stats.errors} 项必须改 / ${report.stats.warnings} 项建议，结构分 ${report.stats.score}`,
        '只查结构项：字数区间、章末钩子、对话比、段均段长。这是"能不能上架"的口径，不是"写得好不好"的口径——两边打架时以你自己为准。敏感内容自查不在这一项里。',
        report.issues.slice(0, 8).map((i) => `第${i.chapter}章：${i.message}`),
      )
    }
  }

  // ---- 章号断档 ----
  const max = cards.reduce((m, c) => Math.max(m, c.no), 0)
  const have = new Set(cards.map((c) => c.no))
  const gaps = []
  for (let i = 1; i <= max; i += 1) if (!have.has(i)) gaps.push(`缺第 ${i} 章`)
  if (gaps.length) add('info', 'stats', '章号不连续', '可能是删过章，也可能是编号写错了。', gaps)

  // ---- 章末：收束形态分布 + 三种"给了句号"的收尾 ----
  // 在此之前，这一条只是把最近三章的结尾贴出来让人自己看。现在能判定了：
  // 末尾 160 字对照十种钩子形态（判定器移植自 dsh-novel-forge，逐条取窄）。
  // 但它**不是判决**：认不出来不代表没有钩子——《某短篇》切成十段，十段全不命中。
  // 所以报的是分布：一本书里所有章都收在同一种形态上，才是模板化。
  const hookRows = written.map((card) => {
    const text = texts.get(card.no) || ''
    return {
      card,
      kind: detectHookKind(text),
      exclaim: isExclaimFormula(text),
      trailer: trailerEnding(text),
      aphorism: isAphorismEnding(text),
    }
  })
  if (hookRows.length) {
    const kinds = new Map()
    for (const r of hookRows) {
      const key = r.kind || 'none'
      kinds.set(key, (kinds.get(key) || 0) + 1)
    }
    const typed = hookRows.length - (kinds.get('none') || 0)
    const dist = [...kinds.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k === 'none' ? '平叙/未识别' : HOOK_KINDS[k] || k} ${n}`)
      .join(' · ')
    const tail = hookRows.slice(-3).map((r) => {
      const ps = paragraphs(texts.get(r.card.no) || '')
      const last = ps.length ? ps[ps.length - 1] : ''
      const kind = r.kind ? `${HOOK_KINDS[r.kind] || r.kind}` : '平叙'
      return `第${r.card.no}章 ${r.card.title} → ${kind}｜「${last.slice(-70)}」`
    })
    add(
      'info',
      'hooks',
      `章末收束形态：${hookRows.length} 章里只有 ${typed} 章落在某种钩子形态上`,
      '判定器取窄（宁漏勿误）：对照问句／省略／悬念词／倒计时／打断／预告／宣告／拟声／欲言又止／在场／落在台词十一种。认不出来不代表没有钩子——人类小说同样大量不命中。所以看**分布**：如果所有章都收在同一种形态上，那才是模板化。',
      [`形态分布：${dist}`, ...tail],
    )

    const formula = hookRows.filter((r) => r.exclaim)
    if (formula.length) {
      add(
        'warn',
        'hookformula',
        `断章公式：${formula.length} 章用「短宣言＋叹号」收尾`,
        '一句二十字以内的宣言加一个感叹号，是最省力的断章位——它既满足"有钩子"的机械判定，又什么都没承诺。纯感叹不算钩子（判定器里刻意不返回任何 kind）：读者读完不知道接下来要看什么，只知道作者想让他激动。改法：换场景收束或对话收束，至少三分之一章节换掉。',
        formula.map((r) => `第${r.card.no}章 ${r.card.title}：${lastSentence(texts.get(r.card.no) || '')}`),
      )
    }

    const trailers = hookRows.filter((r) => r.trailer > 0)
    if (trailers.length) {
      add(
        'info',
        'hookformula',
        `预告式收尾：${trailers.length} 章章末三句里出现空泛预告`,
        '「他不知道的是……」「才刚刚开始」「更大的危机正在……」——越过本次揭露边界，替读者剧透后文。收在具体的场景／动作／对白上，别收在预告里。',
        trailers.map((r) => `第${r.card.no}章 ${r.card.title}`),
      )
    }

    const aphorisms = hookRows.filter((r) => r.aphorism)
    if (aphorisms.length) {
      add(
        'info',
        'hookformula',
        `格言式收尾：${aphorisms.length} 章末句是格言`,
        '末句读起来像结论（「原来……」「这就是……」「从今以后……」），不像断章——它替读者把这一章想完了。长篇要的是逗号，不是句号。',
        aphorisms.map((r) => `第${r.card.no}章 ${r.card.title}：${lastSentence(texts.get(r.card.no) || '')}`),
      )
    }
  }

  findings.sort((a, b) => levelRank(a.level) - levelRank(b.level) || a.code.localeCompare(b.code))

  const counts = { bad: 0, warn: 0, info: 0 }
  for (const f of findings) counts[f.level] += 1

  // 五层剖面：不受 focus 影响，永远算全的（它是面板上那张图的数据源）。
  const flaws = flawProfile(flawEntries, {
    repeat,
    ledgerConflicts: conflicts,
    driftScore: driftWorst,
    rules: rules.flaws,
  })

  const totalWords = written.reduce((s, c) => s + wordsOf(c), 0)
  const stats = {
    chapters: written.length,
    words: totalWords,
    avgWords: written.length ? Math.round(totalWords / written.length) : 0,
    currentNo,
    openThreads: open.length,
    characters: project.characters.length,
    facts: project.facts.length,
    items: project.items.length,
    timeline: project.timeline.length,
    ledger: ledgerStats(project),
    target: project.targetWords,
    flaws: flaws.totals,
  }
  return { findings, counts, stats, currentNo, flaws }
}

/** 把体检结果渲染成给模型看的 markdown。 */
export function renderAudit(project, result) {
  const icon = { bad: '✗', warn: '!', info: '·' }
  const label = { bad: '必须处理', warn: '该处理', info: '看一眼' }
  const out = []
  out.push(`# 《${project.title}》体检`)
  out.push('')
  const s = result.stats
  out.push(
    `- 已写 ${s.chapters} 章 · ${fmtWords(s.words)} · 平均 ${s.avgWords} 字/章 · 目标 ${fmtWords(s.target)}`,
  )
  out.push(`- 未回收的线 ${s.openThreads} 条 · 人物 ${s.characters} 人 · 既成事实 ${s.facts} 条`)
  if (s.ledger) {
    out.push(
      `- 台账：角色状态 ${s.ledger.states} 人 · 道具 ${s.ledger.itemsCommitted}/${s.ledger.items} 件 · 时间锚 ${s.ledger.timelineCommitted}/${s.ledger.timeline} 条 · 未定稿隔离 ${s.ledger.pending} 条`,
    )
  }
  if (result.flaws && result.flaws.totals.chapters) {
    const t = result.flaws.totals
    const parts = result.flaws.layers.map((l) => `${l.label} ${l.score == null ? '无检测' : `${l.fired}/${l.measured.length}`}`)
    out.push(`- 五层偏差（${t.measured} 项检查命中 ${t.fired} 项；另有 ${t.unmeasurable} 条只能人工、${t.quota} 条已改成配额）：${parts.join(' · ')}`)
    out.push('  - 看全表用 `novel_audit focus=flaws`；那四条查不了的，只有你的眼睛能查。')
    // 小样本提醒：密度类指标按千字换算，一章的书上"每千字"就是"这一章"，全部结论都只有 n=1
    if (t.chapters < 3) {
      out.push(`- ⚠ 只有 ${t.chapters} 章：密度类指标的参考性有限，写到 3 章以上再看体检。`)
    }
  }
  out.push('')
  if (!result.findings.length) {
    out.push('没有发现结构性问题。')
    return out.join('\n')
  }
  out.push(`结论：${result.counts.bad} 项必须处理 / ${result.counts.warn} 项该处理 / ${result.counts.info} 项看一眼。`)
  out.push('')
  for (const f of result.findings) {
    out.push(`## ${icon[f.level]} ${f.title}（${f.level === 'bad' ? '必须处理' : f.level === 'warn' ? '该处理' : '看一眼'} · ${f.total}）`)
    out.push('')
    out.push(f.detail)
    out.push('')
    for (const item of f.items) out.push(`- ${item}`)
    if (f.more) out.push(`- …还有 ${f.more} 条`)
    out.push('')
  }
  return out.join('\n').trimEnd()
}
