/**
 * 上下文包装配器 —— 这个插件真正的核心。
 *
 * 长篇写不下去，从来不是"模型文笔不够"，而是三件事：
 *   1. 上下文装不下：百万字塞不进任何窗口，硬塞就只剩摘要，摘要又会丢细节；
 *   2. 记忆没有层次：人物上一章刚断手，这一章又双手抱拳；
 *   3. 计划漂移：章卡说这章只查到线索，写出来凶手已经认罪。
 *
 * 到了百万字，第一条会变成硬约束：**窗口再大也不等于记忆**——百万 token 里
 * 真正被读进去的不到四分之一，中间那段还会被注意力稀释。所以这里的做法不是
 * "塞更多前文"，而是把记忆拆成三层，每次只取这一章要用的那几片：
 *
 *   全局层（这本书是什么）  → 基调、语感、人设底线、主线、部摘要
 *   卷层（这一段要收什么）  → 卷目标、卷节拍、本卷到期/该碰的线、卷摘要
 *   章层（这一章要发生什么）→ 本章卡、上一章尾巴、近章摘要、在场人物、台账切片
 *
 * 三层都按优先级装箱：硬约束和本章卡永远先占位，台账切片和高优先级的线其次，
 * 世界规则和文风样本最后。被裁掉的层明确写出"省略了什么"——模型知道缺什么，
 * 才会去 novel_search / novel_ledger 补，而不是把没看到的当成不存在。
 *
 * 另外两件在百万字尺度上非做不可的事写在这里：
 *   - 台账切片只吃**定稿章**产生的条目（单向写回），未定稿的单独关进隔离区；
 *   - 包的大小与章数无关：所有列表都有上限，第 5 章和第 137 章一样厚。
 */

import { clip, countWords, fmtWords, tailParagraphs } from './text.js'
import fs from 'node:fs'
import { dirname, resolve as resolvePath, sep } from 'node:path'
import {
  chapterByIdOrNo,
  chapterFileRel,
  clampChapterWords,
  MIN_CHAPTER_WORDS,
  nextChapterNo,
  readChapterText,
  singleNumber,
  statusLabel,
} from './store.js'
import { renderSlice, viewLedger } from './ledger.js'
import { renderBansCompact } from './bans.js'
import { renderQuotasCompact } from './flaws.js'
import { speechLines } from './speech.js'
import { styleRules } from './style.js'
import { knifeLines } from './knife.js'
import { docLines } from './officialese.js'
import { realityLines, scanPennames, namingLine } from './penname.js'
import { shuangLines } from './bizwar.js'
import { enabledSkills } from './skills.js'

const DEFAULTS = { budget: 12000, recentChapters: 6, characters: 6, threads: 8, statePerWho: 2 }

/**
 * 字数区间。
 *
 * 下沿就是硬下限 2000，**不是**「目标的 85%」。
 * 为什么：目标只是理想值，不是及格线。目标 3000 的书，写 2015 字照样合格——
 * 如果区间给成 2550–3450，模型会以为 2200 不达标，白白去注水。
 * 上沿仍然跟着目标走（超了会拖节奏）。
 */
function pctTarget(target) {
  const low = MIN_CHAPTER_WORDS
  const high = Math.max(low + 100, Math.round(target * 1.15))
  return `${low}–${high} 字（目标 ${target}）`
}

function arcProgress(project, arcId, chapterNo) {
  const cards = project.chapters.filter((c) => c.arc === arcId && c.status !== 'cut')
  const done = cards.filter((c) => c.status === 'final').length
  const written = cards.filter((c) => c.words > 0).length
  return { total: cards.length, done, written, current: cards.findIndex((c) => c.no === chapterNo) + 1 }
}

/**
 * 这一章的正文实际躺在哪个文件里——按 readChapterText 的两条线索、同一个顺序找。
 *
 * 为什么包头不能只看 `card.file`：那是"记下来的路径"，不是"真实的路径"。
 * 《某长篇》380 张卡只有一张带 file；老书、或者只排了卡还没写的书，卡上 file 是空的，
 * 可文件好好躺在 `chapters/NNN-标题.md` 里（readChapterText 自己会退到约定路径，
 * 所以上一章结尾原文读得到、也确实进了包）。只认 card.file 的结果是：
 * 正文在包里，包头却不给路径——模型想读全章时只能满盘找
 * （真会话里见过它花七八步 glob 才摸到书目录）。所以这里和 readChapterText 对齐：
 * 先试 card.file，再试 chapterFileRel(card)，取第一个在盘上真的存在的。
 *
 * 都不存在但卡上记了 file 时，仍然把那个路径写出来（旧行为，不动）：文件不在了
 * 这件事本身要让人看见，而包头是模型唯一会读的地方。
 * 越界的路径（`../x`、绝对路径）不写——那是坏字段，指出去只会让人去目录外找。
 */
function chapterTextFile(dir, card) {
  if (!card) return ''
  const root = resolvePath(String(dir || '.'))
  const prefix = root.toLowerCase() + sep
  const inside = (abs) => abs === root || abs.toLowerCase().startsWith(prefix)
  const tries = []
  if (card.file) tries.push(String(card.file))
  try {
    const rel = chapterFileRel(card)
    if (rel && !tries.includes(rel)) tries.push(rel)
  } catch {
    /* 标题里全是非法字符时也不该让整包装配失败 */
  }
  for (const candidate of tries) {
    const abs = resolvePath(root, candidate)
    if (!inside(abs)) continue
    try {
      if (fs.statSync(abs).isFile()) return abs
    } catch {
      /* 不存在 / 读不了：试下一条线索 */
    }
  }
  if (card.file) {
    const abs = resolvePath(root, String(card.file))
    if (inside(abs)) return abs
  }
  return ''
}

/** 卷属于哪个部（L2 层）。没有部就返回 null。 */
export function partOf(project, arcId) {
  return (project.parts || []).find((p) => p.arcs.includes(arcId)) || null
}

/**
 * 按优先级装箱。
 * 为什么不是"从头往后塞"：包的顺序要按人读的逻辑排（硬约束在最前、草稿在最后），
 * 但预算要按"缺了会出事"的程度分配。两件事分开做才不会因为排版顺序吃亏。
 */
function pack(sections, budget) {
  const picked = new Map()
  const omitted = []
  let used = 0
  const order = sections
    .map((s, i) => ({ i, p: s.p, min: s.min }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
  for (const item of order) {
    const s = sections[item.i]
    const room = budget - used
    const headerLen = s.title.length + 8
    if (room < s.min + headerLen) {
      omitted.push(s.title)
      continue
    }
    let body = s.body
    const cap = Math.min(s.cap || Infinity, room - headerLen)
    if (body.length > cap) {
      body = clip(body, Math.max(120, cap - 1))
      omitted.push(`${s.title}（截断）`)
    }
    picked.set(item.i, body)
    used += body.length + headerLen
  }
  return { picked, omitted, used }
}

/**
 * 技能进硬约束时的装箱：按**字符预算**取，取不完的明确报出来。
 *
 * 以前这里写的是 `.slice(0, 12)`：一份 15 条的技能，后 3 条永远不会出现在页面上，
 * 而且没有任何提示——用户以为提炼的每条都在起作用，实际只到第 12 条。
 * 条数是人定的，字数是真成本，所以按字数装箱，剩下的点名说清楚。
 */
function pickSkillRules(skills, budget = 1000, skip = new Set()) {
  const flat = []
  // 已经在「文风规矩」里出现过的条目不再重复注入：熔炉这类"标尺 + 技能"成对安装的东西，
  // 绑定标尺时规则已并进 style.rules，技能再摊一遍等于同一段话写两遍，白占上下文。
  const norm = (text) => String(text || '').replace(/[\s，。；、：""''（）()]/g, '')
  for (const skill of skills) {
    for (const rule of skill.rules) {
      if (skip.has(norm(rule))) continue
      flat.push({ rule, id: skill.id })
    }
  }
  const picked = []
  let used = 0
  for (const item of flat) {
    const cost = item.rule.length + 1
    if (used + cost > budget) break
    picked.push(item.rule)
    used += cost
  }
  return { picked, rest: flat.length - picked.length, nextId: (flat[picked.length] || {}).id || '', deduped: !flat.length }
}

export function buildContext(project, dir, opts = {}) {
  const budget = Math.max(2000, Math.min(60000, Number(opts.budget) || DEFAULTS.budget))
  const requested = opts.chapter == null || opts.chapter === '' ? '' : String(opts.chapter).trim()
  let card = requested ? chapterByIdOrNo(project, requested) : null
  let chapterNo = 0
  if (card) {
    chapterNo = card.no
  } else {
    // 和 chapterByIdOrNo 走同一个判定（singleNumber）。这里原来自己拍平一次数字，
    // 于是「第1章~第2章」在选卡那一步已经不认第 12 章了，装配上下文这一步照样装出第 12 章。
    const asked = singleNumber(requested)
    chapterNo = Number.isFinite(asked) ? asked : nextChapterNo(project)
    // 没显式指定章号时，pendingChapter 给出的章号必须回到真实章卡上来，
    // 否则本章卡/在场人物/该碰的线全是空的——这是最容易"看起来正常但什么也没给"的一处。
    card = project.chapters.find((c) => c.no === chapterNo) || null
  }
  if (!card) card = { no: chapterNo, title: `第${chapterNo}章`, status: 'planned', threads: [], characters: [] }

  // 章级门禁：细纲不批准就不给包。
  //
  // 默认关着——"装配不出来"比"装配出来但带一行警告"更难排查，而大部分书是边写边排卡的。
  // 打开之后它就是硬拦截：章卡三个字段（目标/冲突/转折）缺任何一个就不装配，直接报缺什么。
  // 为什么值得有这么个开关：靠模型自觉守规则迟早会失效，做进工具层才拦得住。
  if (opts.strictCard) {
    const missing = [
      card.goal ? '' : 'goal（这一章谁想要什么）',
      card.conflict ? '' : 'conflict（谁挡着）',
      card.turn ? '' : 'turn（计划怎么失效）',
    ].filter(Boolean)
    if (missing.length) {
      throw new Error(
        `第${chapterNo}章的章卡不完整，拒绝装配（gate.strictCard 开着）。缺：${missing.join('、')}。` +
          `\n两种做法：① 先写卡：novel_outline({ chapters: [{ no: ${chapterNo}, goal: "…", conflict: "…", turn: "…", ending: "…" }] })；` +
          `② 这本书就是边写边排卡，那就在 cordis.patch.yml 里把 config.gate.strictCard 设成 false。`,
      )
    }
  }

  const sections = []
  // 正文之外被截掉的东西（目前只有"在场人物只列了 6 个"这一种）。
  // 它们不是"整节被挤掉"，而是"节里少了几项"，所以由装配方自己记账，
  // 最后和 pack() 的 omitted 合成一句话说出去（见下面 pack 的那一段）。
  const extraOmitted = []
  const push = (p, title, body, opts2 = {}) => {
    if (!body) return false
    sections.push({ p, title, body, min: Number(opts2.min) || 160, cap: Number(opts2.cap) || 0 })
    return true
  }

  const prev = project.chapters.filter((c) => c.no < chapterNo && c.status !== 'cut').sort((a, b) => b.no - a.no)[0]
  const prevText = prev ? readChapterText(dir, prev) : ''

  // ---- 0. 硬约束：先写这一节，模型才知道这次不是在自由发挥 ----
  const target = clampChapterWords(Number(card.targetWords) || project.chapterWords)
  const mustThreads = (card.threads || [])
    .map((id) => project.threads.find((t) => t.id === id || t.title === id))
    .filter(Boolean)
  const mustIds = new Set(mustThreads.map((t) => t.id))
  // 本章要碰的线不重复列进"别提前收"，否则两句话互相打架
  const laterThreads = project.threads
    .filter((t) => t.status === 'open' && t.dueBy && t.dueBy > chapterNo && t.dueBy - chapterNo <= 12 && !mustIds.has(t.id))
    .slice(0, 6)
  // 勾选中的底层技能：技能和禁令/配额一样进硬约束，但单独成一行——
  // 它是用户自己从样本书里提炼的，比通用禁令更贴这本书。
  // 技能存在书库根目录，这里用书目录的上一级推回去，避免 buildContext 再塞一个 config 参数。
  const skills = enabledSkills({ root: dirname(dir) }, project.genre)
  // 技能库读不出来时（文件截断/JSON 坏/读不动），skills.js 的口径是**读路径不拦路**：
  // 返回空数组，把状态挂成一个非枚举的 health。所以这里既不抛也不静默：
  // 这一章照常装配（正在写的章不该因为一份附加文件而卡死），但包头必须说一句——
  // 不说的话，用户会以为"提炼的技能都在起作用"，实际这一章一条都没注入。
  // 只读一次：用 skills.health，不再另调 skillsHealth()（两处都读等于两个口径）。
  const skillsNote =
    skills.health && !skills.health.ok
      ? `- ⚠ **技能库读不出来**，这一章没有注入任何技能规则（${skills.health.file}）：${skills.health.reason}`
      : ''
  const styleRuleKeys = new Set((project.style.rules || []).map((r) => String(r || '').replace(/[\s，。；、：""''（）()]/g, '')))
  const skillPack = skills.length ? pickSkillRules(skills, 1000, styleRuleKeys) : { picked: [], rest: 0, nextId: '' }
  const skillLine = skills.length
    ? skillPack.deduped
      ? `- **底层写作技能（勾选中）**：${skills.map((s) => s.title).join('、')}｜条目的规则已全部并进上面的「文风规矩」，不重复列。`
      : `- **底层写作技能（勾选中，逐条照做）**：${skills.map((s) => s.title).join('、')}｜${skillPack.picked.join('；')}` +
        (skillPack.rest
          ? `\n  - ⚠ 还有 ${skillPack.rest} 条没展开（这一行有字数上限）：\`novel_skill {action:'show',id:'${skillPack.nextId}'}\` 看全。`
          : '')
    : ''
  const hard = [    `- 字数：${pctTarget(target)}`,
    `- **${MIN_CHAPTER_WORDS} 字是硬下限**：低于这个数的这一章不合格，哪怕情节写完了也要补足。宁可多写一段没推进的日常，也不要交一节骨感的过渡。`,
    card.pov || project.style.pov ? `- 视角：${card.pov || project.style.pov}` : '',
    project.style.tense ? `- 时态：${project.style.tense}` : '',
    project.style.taboos.length ? `- 禁忌：${project.style.taboos.join('；')}` : '',
    project.style.rules.length ? `- 文风规矩：${project.style.rules.join('；')}` : '',
    project.style.whitelist && project.style.whitelist.length
      ? `- 文风白名单（这本书的合法用语，不算套话）：${project.style.whitelist.join('、')}`
      : '',
    // 文风剖面：从样本书量出来的标尺。它比"写冷硬一点"这种话有用——
    // 每一条都是一个区间，写完可以量。没有剖面时这一行不出现，不留空话。
    project.style.profile && styleRules(project.style.profile).length
      ? `- **文风标尺（照着这本样书的区间写，写完会量）**：${styleRules(project.style.profile).join('；')}`
      : '',
    skillLine,
    skillsNote,
    `- **写法禁令（AI 味）**：${renderBansCompact()}`,
    `- **反平均配额（每章都要有）**：${renderQuotasCompact()}。这几条是对抗"模型只会写最可能的那个词"的唯一办法——禁令让它别写成平均，配额逼它写出具体。`,
    '- 自查：每段最后一句删掉还算不算一段？算就删掉。每千字金句不超过 2 句。',
    mustThreads.length
      ? `- 本章必须触碰的线（可以推进，但按计划它还没到收的时候）：${mustThreads
          .slice(0, 6)
          .map((t) => `${t.title}（${t.id}${t.dueBy ? `，原定第${t.dueBy}章收` : ''}）`)
          .join('、')}`
      : '',
    laterThreads.length
      ? `- 别提前收的线：${laterThreads.map((t) => `${t.title}（计划第${t.dueBy}章）`).join('、')}`
      : '',
    card.ending ? `- 章末必须落到的钩子：${card.ending}` : '',
    '- 事实只认下面「台账切片」里给的。台账没写的细节用最小代价带过，不要现编——现编的那一句，六十章后会变成矛盾。',
    '- **人设锚定**：动笔前先看一眼这一章每个人上一章怎么说话（下面第 6 节给了声音）。写完**回头逐条核**：有没有人说了不符合设定的话？有没有人行为偏离？指出具体那一句并改掉，不要整体重写——模型不会主动回头审，这一步必须显式做。',
    '- 章末留钩子；不要替读者总结这一章讲了什么；不要把已发生的事重新解释一遍',
  ].filter(Boolean)
  // 这一节是整包里最不能截的：禁令 + 配额 + 禁忌 + 章节纪律合起来 2500 字上下。
  // 旧值是写死的 cap: 2400，与 budget 无关——预算给到 60000 也照样在 2400 处截，
  // 被砍掉的正好是尾部那几条（反平均配额、章末钩子、台账纪律），留下的是长文本。
  // 现在按预算给空间。
  //
  // 但上限必须**跟着预算走**：以前是 Math.max(2400, budget*0.45)，预算 2000–3000 时
  // 2400 就比整个预算还大——它在 p=0 先装箱，把预算吃光，台账切片、伏笔、卷层、
  // 在场人物全被挤掉，包只剩"硬约束 + 本章卡"。小预算时宁可截硬约束，也不能把
  // 章层的东西全丢了——那些才是这一章当场要用的。
  const hardCap = Math.max(600, Math.min(2400, Math.round(budget * 0.45)))
  push(0, '0 · 硬约束', hard.join('\n'), { min: 180, cap: hardCap })

  // ---- 1. 全局层：这本书是什么（不随章数变长） ----
  const globalLines = [
    `- 书名：《${project.title}》${project.genre ? ` · ${project.genre}` : ''}${project.style.tone ? ` · ${project.style.tone}` : ''}`,
    `- 目标：${fmtWords(project.targetWords)}，每章约 ${project.chapterWords} 字；已写 ${fmtWords(
      project.chapters.reduce((s, c) => s + (c.status === 'cut' ? 0 : c.words), 0),
    )}`,
    project.style.voice ? `- 语感：${project.style.voice}` : '',
    project.concept && project.concept.logline ? `- 一句话构想：${clip(project.concept.logline, 160)}` : '',
    project.concept && project.concept.mainArc ? `- 主线：${clip(project.concept.mainArc, 200)}` : '',
    project.premise ? `- 前提：${clip(project.premise.replace(/\n+/g, ' '), 200)}` : '',
  ].filter(Boolean)
  push(9, '1 · 全局层（这本书是什么）', globalLines.join('\n'), { min: 140, cap: 700 })

  // ---- 1b. 文风样本：一段原文比十条形容词都管用 ----
  if (project.style.sample) {
    push(7, '1b · 文风样本（照这个语感写，不要模仿它的内容）', clip(project.style.sample, 700), { min: 220, cap: 760 })
  }

  // ---- 2. 章层：本章卡 ----
  const cardLines = []
  if (!card.goal && !card.conflict && !card.turn) {
    cardLines.push('> ⚠ 本章还没有章卡。先用 novel_outline 写清"要发生什么"再动笔，否则这一章会漂。')
    cardLines.push('')
  }
  cardLines.push(`**第${card.no}章 ${card.title}**（${statusLabel(card.status)}）`)
  const cardRows = [
    card.goal ? `- 目标（本章要推进什么）：${card.goal}` : '',
    card.conflict ? `- 冲突（谁挡着）：${card.conflict}` : '',
    card.turn ? `- 转折（本章反转/升级）：${card.turn}` : '',
    card.ending ? `- 收尾（留下的钩子）：${card.ending}` : '',
    card.scenes && card.scenes.length
      ? `- 必写场景（这几场戏必须发生，正文里要能认出它们）：\n${card.scenes.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`
      : '',
    card.banned && card.banned.length ? `- 本章禁项（出现了就是偏离细纲）：${card.banned.join('、')}` : '',
    card.pov || card.place || card.time
      ? `- 场景：${[card.pov ? `视角 ${card.pov}` : '', card.place, card.time].filter(Boolean).join(' / ')}`
      : '',
    card.characters && card.characters.length ? `- 在场：${card.characters.join('、')}` : '',
    card.summary ? `- 已写摘要：${card.summary}` : '',
  ].filter(Boolean)
  cardLines.push(cardRows.join('\n'))
  push(1, '2 · 章层：本章卡', cardLines.join('\n'), { min: 160, cap: 1400 })

  // ---- 2b. 发刀声明：把卡上的结构变成写作时的硬要求 ----
  if (card.knife) {
    push(1, '2b · 本章要发刀', knifeLines(card.knife, card.no).join('\n'), { min: 240, cap: 1600 })
  }

  // ---- 2c. 公文声明：体例注入 ----
  if (card.doc) {
    push(1, '2c · 本章要出现公文', docLines(card.doc, card.no).join('\n'), { min: 240, cap: 1500 })
  }

  // ---- 2d. 现实指涉：通用底层逻辑（年份真、名字假） ----
  // 从章卡本身扫（正文还没写）：大纲里写"去北京""查百度"，就在动笔前点出来。
  {
    const cardText = [card.title, card.goal, card.conflict, card.turn, card.ending, card.summary]
      .concat(card.scenes || [])
      .filter(Boolean)
      .join('\n')
    const hits = scanPennames(cardText)
    const lines = realityLines(project.genre, hits)
    if (lines.length) {
      const naming = namingLine(project.genre)
      push(2, '2d · 现实指涉', lines.concat(naming ? ['', `- **本书命名规范**：${naming}`] : []).join('\n'), { min: 120, cap: 1100 })
    }
  }

  // ---- 2e. 爽点声明：四型七拍 ----
  if (card.shuang) {
    push(1, '2e · 本章要写爽点', shuangLines(card.shuang).join('\n'), { min: 240, cap: 1500 })
  }

  // ---- 3. 上一章：摘要 + 尾段原文 ----
  if (prev) {
    const parts = []
    parts.push(`**第${prev.no}章 ${prev.title}**（${statusLabel(prev.status)}，${fmtWords(prev.words)}）`)
    parts.push(prev.summary ? `\n摘要：${prev.summary}` : '\n> ⚠ 上一章没有摘要。记忆在这里断了一截，写之前先 novel_write 补摘要，或 novel_search 关键细节。')
    if (prevText) {
      const tail = tailParagraphs(prevText, 700)
      if (tail) parts.push(`\n**上一章结尾原文**（衔接语气、动作、场景，不要重复它的内容）：\n\n${tail}`)
    }
    push(2, '3 · 上一章', parts.join('\n'), { min: 320, cap: 2400 })
  }

  // ---- 3b. 本章已有草稿时，给个开头，便于修订 ----
  if (card.words > 0) {
    const draft = readChapterText(dir, card)
    if (draft) {
      const head = draft.slice(0, 900)
      push(11, '3b · 本章现有草稿（开头）', `${head}${draft.length > 900 ? '\n\n…' : ''}`, { min: 200, cap: 1100 })
    }
  }

  // ---- 4. 近章摘要 ----
  const recent = project.chapters
    .filter((c) => c.no < chapterNo && c.status !== 'cut' && c.summary)
    .sort((a, b) => b.no - a.no)
    .slice(0, DEFAULTS.recentChapters)
    .reverse()
  if (recent.length) {
    const body = recent
      .map((c) => `- **第${c.no}章 ${c.title}**：${clip(c.summary, 220)}`)
      .join('\n')
    push(3, `4 · 章层：最近 ${recent.length} 章摘要（由远及近）`, body, { min: 240, cap: 1600 })
  }

  // ---- 5. 卷层：当前卷 + 部 ----
  // 章卡没标卷时不能直接放弃这一层：新写的章经常还没排进大纲，
  // 那样就会把"卷目标/卷节拍/本卷该收的线"整层丢掉——这是最容易悄悄发生的一处退化。
  const arcId =
    card.arc ||
    (prev && prev.arc) ||
    (project.arcs.find((a) => a.status === 'active') || {}).id ||
    (project.arcs[0] || {}).id ||
    ''
  const arc = project.arcs.find((a) => a.id === arcId)
  if (arc) {
    const prog = arcProgress(project, arc.id, chapterNo)
    const part = partOf(project, arc.id)
    const lines = [`**${arc.title}**（第 ${Math.max(1, prog.current)} 章 / 共 ${prog.total || '?'} 章，已定稿 ${prog.done}）`]
    if (arc.goal) lines.push(`- 卷目标：${arc.goal}`)
    if (arc.beats.length) lines.push(`- 卷内节拍：\n${arc.beats.slice(0, 6).map((b) => `  - ${b}`).join('\n')}`)
    if (arc.summary) lines.push(`- 卷摘要（前情${arc.summaryFrozen ? '，已冻结' : ''}）：${clip(arc.summary, 500)}`)
    else if (prog.done >= 8)
      lines.push('- ⚠ 这一卷已定稿 8 章以上但没有卷摘要：上下文会越长越糊。用 novel_freeze 写卷摘要并冻结。')
    if (part && part.summary) lines.push(`- 部摘要（${part.title}${part.summaryFrozen ? '，已冻结' : ''}）：${clip(part.summary, 400)}`)
    // 本卷的线：到期在本卷范围内、或计划在本卷收的
    const arcLine = project.threads
      .filter((t) => t.status === 'open' && t.dueBy && t.dueBy >= chapterNo)
      .filter((t) => t.dueBy <= chapterNo + 12)
      .filter((t) => !mustIds.has(t.id))
      .slice(0, 4)
    if (arcLine.length) lines.push(`- 本卷该开始铺回收的线：${arcLine.map((t) => `${t.title}（第${t.dueBy}章）`).join('、')}`)
    // 一卷的节拍+卷摘要+部摘要本来就能到两千多字；预算 12000 时没必要在这里砍。
    // 真撞到预算上限时 pack() 会按优先级裁，并且明确写出"截断了哪一节"。
    push(6, '5 · 卷层：当前卷', lines.join('\n'), { min: 220, cap: 3000 })
  }

  // ---- 5b. 世界规则：已揭示的直接用，未揭示的只能暗示 ----
  if (project.world.length) {
    const open = project.world.filter((w) => w.revealed)
    const hidden = project.world.filter((w) => !w.revealed)
    const lines = []
    for (const w of open.slice(0, 8)) lines.push(`- ${w.topic}：${w.rule}`)
    if (hidden.length) {
      lines.push('')
      lines.push(`**还没揭示（本章别讲明白，最多暗示）**：`)
      for (const w of hidden.slice(0, 5)) lines.push(`- ${w.topic}：${w.rule}`)
      if (hidden.length > 5) lines.push(`- …还有 ${hidden.length - 5} 条`)
    }
    push(10, '5b · 世界规则', lines.join('\n'), { min: 190, cap: 1200 })
  }

  // ---- 6. 在场人物：这里只放人设，状态在下一节 ----
  const wantedNames = new Set([...(card.characters || []), card.pov].filter(Boolean))
  const picked = []
  for (const c of project.characters) {
    if (wantedNames.has(c.name)) picked.push(c)
  }
  const byRecent = [...project.characters]
    .filter((c) => !picked.includes(c) && c.lastChapter > 0)
    .sort((a, b) => b.lastChapter - a.lastChapter)
  for (const c of byRecent) {
    if (picked.length >= DEFAULTS.characters) break
    picked.push(c)
  }
  if (picked.length) {
    const shown = picked.slice(0, DEFAULTS.characters)
    // 截断要记账。以前 picked 可以收到 8 个人（章卡点 8 个），shown 只取 6 个，
    // 第 7/8 个人就这么没了：包里没有他，pack.omitted 也是空的，没有一句"还有 N 人"。
    // 模型以为在场人物就是这 6 个，写对话时那两个人一句话不说，或者干脆不出场。
    const dropped = picked.slice(DEFAULTS.characters)
    const blocks = shown.map((c) => {
      const rows = [
        `### ${c.name}${c.role ? ` · ${c.role}` : ''}`,
        c.voice ? `- 声音（总述）：${c.voice}` : '',
        ...speechLines(c, chapterNo),
        c.tics && c.tics.length ? `- 口头禅／专属用词（这一章至少用一次）：${c.tics.join('、')}` : '',
        c.taboo && c.taboo.length ? `- 绝不说：${c.taboo.join('、')}` : '',
        c.tic ? `- 习惯动作：${c.tic}` : '',
        c.want || c.fear ? `- 想要：${c.want || '—'} ｜ 害怕：${c.fear || '—'}` : '',
        c.arc ? `- 弧光：${c.arc}` : '',
        c.knows.length ? `- 他知道（设定层）：${c.knows.join('；')}` : '',
        c.lastChapter ? `- 上次出场：第${c.lastChapter}章` : '',
      ].filter(Boolean)
      return rows.join('\n')
    })
    if (shown.length >= 2) {
      blocks.push(
        [
          '### 这一章对话的硬要求',
          '- 判断标准是**去掉「X说」之后还认得出谁在说**。认不出，说明这两个人共用了一条舌头。',
          '- 在场每个人的口头禅、签名标记、称呼，各至少出现一次；写不进去就别写那栏（写了不用比不写更坏）。',
          '- 台词不许承担解释职能：不交代前情、不说明设定、不复述读者刚看过的事。要说，就在试探、回避、施压、求认同之中挑一件。',
          '- 人说话有身体：说的时候他在干什么、手在哪、看哪。不要只挂一个"说"字。',
        ].join('\n'),
      )
    }
    if (dropped.length) {
      blocks.push(
        `（这一节最多列 ${DEFAULTS.characters} 人，另外 ${dropped.length} 人没列：${dropped.map((c) => c.name).join('、')}。` +
          '他们这一章也在场——需要说话方式就用 novel_bible({ characters: [名字] }) 单独看，别当成"他们不在"。）',
      )
      // 同时记进整包的省略台账：面板/回执能看到"这一包少了什么"，
      // 而这正是 pack.omitted 存在的意义（以前它只记"哪一节被挤掉了"）。
      extraOmitted.push(`在场人物（${shown.length} 人之外还有 ${dropped.length} 人：${dropped.map((c) => c.name).join('、')}）`)
    }
    push(8, '6 · 章层：在场人物（人设，不是当前状态）', blocks.join('\n\n'), { min: 280, cap: 2300 })
  }

  // ---- 7. 待回收的线与伏笔 ----
  const openThreads = project.threads
    .filter((t) => t.status === 'open')
    .sort((a, b) => (a.dueBy || 99999) - (b.dueBy || 99999))
  if (openThreads.length) {
    const shown = openThreads.slice(0, DEFAULTS.threads)
    const body = shown
      .map((t) => {
        const bits = [
          `- **${t.title}**（${t.id}）`,
          t.plantedAt ? `第${t.plantedAt}章埋` : '埋设章未记',
          t.dueBy ? (t.dueBy < chapterNo ? `已逾期（原定第${t.dueBy}章）` : `第${t.dueBy}章前收，剩 ${t.dueBy - chapterNo} 章`) : '无期限',
          t.lastTouched && t.lastTouched !== t.plantedAt ? `上次碰到在第${t.lastTouched}章` : '',
          t.note ? `备注：${t.note}` : '',
        ].filter(Boolean)
        return bits.join(' · ')
      })
      .join('\n')
    const more = openThreads.length > shown.length ? `\n（还有 ${openThreads.length - shown.length} 条未列出，用 novel_status 看全表）` : ''
    push(5, '7 · 待回收的线与伏笔', body + more, { min: 190, cap: 1400 })
  }

  // ---- 8. 台账切片：状态、道具、时间锚 ----
  // 放在倒数第二节是有意的：百万 token 的窗口对中段最不敏感（U 形注意力），
  // 开头给硬约束、结尾给"世界现在什么样"，中间那些节才会被真读到。
  const ledgerWho = [...wantedNames].filter(Boolean)
  const view = viewLedger(project, {
    chapter: chapterNo,
    mode: 'snapshot',
    who: ledgerWho,
    keys: [...ledgerWho, card.place].filter(Boolean),
    perWho: DEFAULTS.statePerWho,
  })
  const slice = renderSlice(view, { maxState: Math.max(4, picked.length), maxItems: 6 })
  push(
    4,
    '8 · 章层：台账切片（只认定稿与已修订章，纯草稿的在最底下隔离）',
    slice,
    { min: 280, cap: 2600 },
  )

  // ---- 9. 这一章的开工顺序 ----
  // 优先级从 0.5 降到 12：这段是**工具说明书**，缺了它不会写错故事；
  // 本章卡（p=1）缺了，这一章一定写漂。小预算时先牺牲说明书。
  const crew = project.crew || {}
  const crewLine = [crew.draft, crew.backup, crew.audit].filter(Boolean).length
    ? `\n\n> 分工：执笔 ${crew.draft || '未指定'}${crew.backup ? ` · 备选 ${crew.backup}` : ''}${crew.audit ? ` · 对账 ${crew.audit}` : ''}。对账只读台账和摘要，不执笔。`
    : ''
  push(
    12,
    '9 · 写完要做',
    [
      `1. \`novel_write\`：novel="${project.slug}"，chapter=${chapterNo}，text=正文，summary=120–200 字摘要`,
      '2. facts 用对象写，一条一条对着台账：`[{text:"左腕骨裂，握不住刀", who:"王五", kind:"state"}]`、道具 `{"name":"裂纹扳手","holder":"小满"}`、时间 `{"when":"第 41 天 清晨","order":41}`',
      '3. 回收了线就把 thread.status 改成 paid（novel_bible）；埋了新线就加一条 threads',
      '4. 这一章标成 **final** 之后，它产生的事实才会真的进账——草稿期写错的东西，定稿前还能改',
      '5. 对话如果有两个以上的人在场：跑一次 `novel_handoff({ stage: "dialogue", chapter: N })`，它会算出每个人现在说多长，再把句长拉开——混在正文里改不出来',
    ].join('\n') + crewLine,
    { min: 140, cap: 900 },
  )

  // 头部（标题 + 预算行 + 两行说明 + 书目录路径）和"因预算省略"的脚注也占字符。
  // 以前 `used` 只累加小节，于是包自称"实际 11952 字符"而真实正文 12229——
  // 差的就是这两块，人拿这个数字去卡模型窗口时会算少。
  // 现在两块都进预算，并且**头部的真实长度**也进预算（原因见下面那段长注释）。
  const FOOT_RESERVE = 220
  /**
   * 这本书在盘上的位置。
   *
   * 为什么非写不可：真会话里见过这一幕——模型调完这个包，接着开始**满盘找正文**
   * （用 glob 找 chapters 下的 md、列工作区根目录、搜 DSH_HOME），花了七八步才摸到
   * `...\novelist\某长篇\chapters\050-…md`。它想做的事没错（要上一两章的原文来贴语气），
   * 错的是包里没说文件在哪，而工作区目录（用户当前对话的 cwd）根本不是书库。
   * 一行绝对路径比八个工具调用便宜。
   *
   * 注意别在这段注释里写 glob 通配符：`星号星号斜杠` 里的斜杠会把注释提前关掉，
   * 后面那段中文会被当成代码编译（实测报错 ReferenceError: chapters is not defined）。
   */
  // 上一章那一路径：用 chapterTextFile() 按 readChapterText 的两条线索找（card.file →
  // 约定路径），不再只看 `prev.file`。老书/只排了卡的书里 card.file 是空的，
  // 而正文好好地躺在 chapters/ 里——以前那一行会整条消失（见 chapterTextFile 的注释）。
  const prevFile = prev && prevText ? chapterTextFile(dir, prev) : ''
  const localHint = [
    `> 书目录 \`${dir}\`：正文在 \`chapters/\`（一章一个 \`NNN-章名.md\`）。要整章原文直接读那个文件；按关键词取用 novel_search。`,
    prevFile ? `> 上一章原文 \`${prevFile}\`（包里只给结尾几段，要全章读这个文件）。` : '',
  ]
    .filter(Boolean)
    .join('\n')
  const headOf = (usedN, omittedCount) =>
    `# 《${project.title}》第 ${chapterNo} 章 · 写作上下文包\n\n` +
    `预算 ${budget} 字符 · 实际 ${usedN} 字符 · ${sections.length} 节${omittedCount ? ` · 省略 ${omittedCount} 项` : ''}\n\n` +
    `> 记忆分三层：全局层（这本书是什么）→ 卷层（这一段要收什么）→ 章层（这一章要发生什么 + 台账切片）。\n` +
    `> 这个包的大小与章数无关——第 5 章和第 137 章一样厚。包里缺的细节，去 novel_search / novel_ledger 取，别凭印象补。\n` +
    `${localHint}\n`
  // 脚注要把"整节被挤掉"和"节里少了几项"一起说出来（两者都记在 omitted 里，
  // 这样包头的「省略 N 项」和脚注列出的条数永远是同一个数）。
  const footOf = (list) => (list.length ? `\n> 因预算省略/截断：${list.join('、')}。需要其中细节就用 novel_search 精确取。\n` : '')

  /**
   * 预算闭环：正文按"budget − 头部真实长度 − 脚注"切。
   *
   * 以前这里是一个写死的 `HEAD_RESERVE = 380`。短路径的书够用，书目录一长就不够了：
   * head 里有一段**书目录的绝对路径**，长度完全取决于这本书放在哪——实测短路径时
   * head 131 字符，`%TEMP%` 下的深目录 head 441 字符。于是 pack 照"预算 − 380"切正文，
   * 成品 2108 字符，包头却自称「预算 2000」；而且那句"实际 N 字符"也不是真实长度
   * （它按估算的 used 印，实测差 2）。
   *
   * 现在：① 用 headOf() 真算出来的长度定 packBudget；② 印完再按真实长度重印一次，
   * 直到"包里的数字 == text.length"（head 里的数字位数会随长度变，所以是个不动点）；
   * ③ 万一还是超了（标题特别长之类），把超出的部分从正文预算里扣掉再跑一轮。
   * 兜底判据只有一条：**报出去的 used 就是 text.length**，不估算。
   */
  let pickedPack = new Map()
  let omitted = []
  let body = ''
  let footText = ''
  let text = ''
  let used = 0
  let packBudget = Math.max(200, budget - headOf(budget, 0).length - FOOT_RESERVE)
  for (let pass = 0; pass < 5; pass += 1) {
    const result = pack(sections, packBudget)
    pickedPack = result.picked
    // pack() 记的是"哪一节没挤进去"；extraOmitted 记的是"节里少了几项"。合成同一张账。
    omitted = extraOmitted.length ? [...result.omitted, ...extraOmitted] : result.omitted
    body = sections
      .map((s, i) => (pickedPack.has(i) ? `## ${s.title}\n\n${pickedPack.get(i)}\n` : ''))
      .filter(Boolean)
      .join('\n')
    footText = footOf(omitted)
    text = `${headOf(used || budget, omitted.length)}\n${body}${footText}`
    for (let fix = 0; fix < 3; fix += 1) {
      const next = `${headOf(text.length, omitted.length)}\n${body}${footText}`
      if (next === text) break
      text = next
    }
    used = text.length
    if (used <= budget) break
    // 超预算：把超出的量从正文预算里扣掉再来一轮（脚注可能因为多省略一节而变长，
    // 所以这里给 4 个字符的余量，别在边界上抖）
    packBudget = Math.max(120, packBudget - (used - budget) - 4)
  }

  return {
    text,
    used,
    budget,
    chapterNo,
    card,
    omitted,
    hasCard: Boolean(card.goal || card.conflict || card.turn),
    prevNo: prev ? prev.no : 0,
    words: countWords(text),
    ledger: {
      states: view.states.length,
      items: view.items.length,
      timeline: view.timeline.length,
      pending: view.pending.length,
      committed: view.committedFacts.length,
    },
  }
}
