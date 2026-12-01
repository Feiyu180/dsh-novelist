/**
 * 世界观与大纲的「人可编辑」格式。
 *
 * 为什么要一个专门的文本格式，而不是直接让人改 novel.json：
 *   JSON 里的嵌套结构对手写不友好（少一个逗号整本书都读不出来）。
 *   所以给两份**线性、宽松、能一眼看懂**的文本：面板里编辑它，插件负责落回 novel.json。
 *
 * 设计原则：
 *   1. 一行一件事，冒号分隔，中文冒号也认（写作者不会切输入法）。
 *   2. 解析失败必须报「第几行、哪一句」，不能静默吞掉——静默吞掉等于偷偷改稿。
 *   3. 解析器是纯函数，可以脱离 DSH 单测（tools/smoke.mjs 里跑往返）。
 */

import { fmtWords } from './text.js'

const STATUS_TO_CN = { planned: '待写', draft: '草稿', revised: '修订', final: '定稿', cut: '废弃' }
const CN_TO_STATUS = { 待写: 'planned', 草稿: 'draft', 修订: 'revised', 定稿: 'final', 废弃: 'cut' }
const ARC_CN = { planned: '计划', active: '进行', done: '完结' }

/**
 * 「还没挂卷的那批章」在这个文本格式里的小标题。
 *
 * 它有两个身份，必须同时成立：
 *   · 写出去时是一级标题（不然那批章会掉到上一卷底下）；
 *   · 读回来时**不是一卷**——散章就是散章。
 *
 * 以前只做到前一半：`parseOutline` 把每个 `# ` 都当成用户起的卷名，于是
 * 「打开面板 → 一个字不改 → 点保存」就会凭空建出一个叫「未分卷」的卷，
 * 把散章全搬进去，开书清单那条「每卷都有卷目标与卷内节拍」当场从 ✓ 变 ✗。
 * 同一个坑的另一半是 `未登记卷（a9）`（章卡挂着一个不存在的卷 id）。
 */
export const LOOSE_TITLE = '未分卷'
/** `# 未登记卷（a9）` —— 章卡挂着一个不存在的卷 id 时 formatOutline 造的辅助标题。 */
const GHOST_TITLE_RE = /^未登记卷（([\w-]+)）$/
const ARC_CN_BACK = { 计划: 'planned', 进行: 'active', 完结: 'done' }

function splitKey(line) {
  const i = line.search(/[：:]/)
  if (i < 0) return null
  return [line.slice(0, i).trim(), line.slice(i + 1).trim()]
}

/**
 * 列表值切分：只认**明确的**列表分隔符。
 *
 * 上一版把空格和斜杠也当分隔符（`/[、,，;；/\s]+/`），于是：
 *   · `在场：张 三`（人名中间打了个空格）→ 一进一出变成两个名字「张」「三」，
 *     再保存一次就写进 novel.json 了——这是在改作者的人设，不是在解析格式；
 *   · `线：收购/A线` → 被劈成「收购」「A线」两条线，章节与伏笔的挂载关系断掉。
 *
 * 现在的口径：顿号、半/全角逗号、分号、换行才切。
 * 中文人名里的空格、词内的斜杠原样保留；`formatOutline` 写出去时用「、」连，
 * 所以往返仍旧一个字不差。
 */
function splitList(value) {
  return String(value || '')
    .split(/[、,，;；\n]+/)
    .map((v) => v.trim())
    .filter(Boolean)
}

// ---------------------------------------------------------------------------
// 世界观
// ---------------------------------------------------------------------------

export function formatWorld(project) {
  if (!project.world.length) return '// 还没有世界规则。一行一条，格式：[分类] 主题：规则\n'
  return project.world
    .map((w) => `[${w.category || '体系'}]${w.revealed === false ? '[未揭示]' : ''} ${w.topic}：${w.rule}`)
    .join('\n')
    .concat('\n')
}

export function parseWorld(text) {
  const items = []
  const errors = []
  const lines = String(text || '').split(/\r?\n/)
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('//') || line.startsWith('#')) return
    const m = /^\[([^\]]*)\]\s*(?:\[([^\]]*)\])?\s*(.+)$/.exec(line)
    if (!m) {
      errors.push(`第 ${index + 1} 行：要以 [分类] 开头，例如 [体系] 灵气分级：引气、凝脉、开府、化神`)
      return
    }
    const category = (m[1] || '体系').trim() || '体系'
    const flag = (m[2] || '').trim()
    const rest = m[3].trim()
    const pair = splitKey(rest)
    if (!pair) {
      errors.push(`第 ${index + 1} 行：缺少冒号，写成「主题：规则」`)
      return
    }
    const [topic, rule] = pair
    if (!topic) {
      errors.push(`第 ${index + 1} 行：主题是空的`)
      return
    }
    const hidden = /未揭示|未揭|隐藏|hidden|未公开/.test(flag)
    items.push({ topic, rule, category, revealed: !hidden })
  })
  return { items, errors }
}

// ---------------------------------------------------------------------------
// 大纲
// ---------------------------------------------------------------------------

export function formatOutline(project) {
  const lines = ['// 卷用 # 开头，章用 ## 开头，下面写「键：值」。删掉的行不会删数据，只是不再更新。', '']
  const byArc = new Map()
  for (const card of project.chapters) {
    const key = card.arc || ''
    if (!byArc.has(key)) byArc.set(key, [])
    byArc.get(key).push(card)
  }
  const arcIds = [...new Set([...project.arcs.map((a) => a.id), ...byArc.keys()])].filter(Boolean)
  const emitChapter = (card) => {
    lines.push(`## ${card.no} ${card.title}`)
    lines.push(`状态：${STATUS_TO_CN[card.status] || card.status}`)
    if (card.goal) lines.push(`目标：${card.goal}`)
    if (card.conflict) lines.push(`冲突：${card.conflict}`)
    if (card.turn) lines.push(`转折：${card.turn}`)
    if (card.ending) lines.push(`钩子：${card.ending}`)
    if (card.pov) lines.push(`视角：${card.pov}`)
    if (card.place) lines.push(`地点：${card.place}`)
    if (card.time) lines.push(`时间：${card.time}`)
    if (card.characters && card.characters.length) lines.push(`在场：${card.characters.join('、')}`)
    if (card.threads && card.threads.length) lines.push(`线：${card.threads.join('、')}`)
    lines.push('')
  }

  for (const arcId of arcIds) {
    const arc = project.arcs.find((a) => a.id === arcId)
    const cards = (byArc.get(arcId) || []).slice().sort((a, b) => a.no - b.no)
    if (!arc && !cards.length) continue
    lines.push(`# ${arc ? arc.title : `未登记卷（${arcId}）`}`)
    if (arc) {
      // 把卷 id 一起写出去。两个理由：
      //   ① 面板里改个卷名，保存时只按标题匹配就会**新建**一卷，旧的那卷连同挂在
      //      它下面的章一起悬空；
      //   ② 它是唯一不变的锚，`未分卷` / `未登记卷（a9）` 这两种辅助小标题才敢按
      //      名字认——否则用户真给一卷起名叫「未分卷」就会被吞掉。
      lines.push(`id：${arc.id}`)
      lines.push(`状态：${ARC_CN[arc.status] || arc.status}`)
      if (arc.goal) lines.push(`目标：${arc.goal}`)
      if (arc.beats && arc.beats.length) lines.push(`节拍：${arc.beats.join('；')}`)
      if (arc.summary) lines.push(`摘要：${arc.summary}`)
      if (arc.expectedChapters) lines.push(`计划章数：${arc.expectedChapters}`)
      if (arc.targetWords) lines.push(`计划字数：${arc.targetWords}`)
    }
    lines.push('')
    for (const card of cards) emitChapter(card)
  }

  // 没有卷的散章
  const loose = byArc.get('') || []
  if (loose.length) {
    lines.push(`# ${LOOSE_TITLE}`)
    lines.push('')
    for (const card of loose.slice().sort((a, b) => a.no - b.no)) emitChapter(card)
  }
  return lines.join('\n')
}
export function parseOutline(text) {
  const arcs = []
  const chapters = []
  const errors = []
  let currentArc = null
  let currentChapter = null

  const lines = String(text || '').split(/\r?\n/)
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('//')) return

    if (line.startsWith('## ')) {
      const rest = line.slice(3).trim()
      const m = /^(\d+)\s*[.．、]?\s*(.*)$/.exec(rest)
      // 章号必须是正整数。
      //
      // `/^(\d+)/` 认得出 `## 0 序章`，于是章卡里多出一张 no=0 的卡——errors 是空的，
      // 表面看解析成功。而下游 `lib/index.js` 的 markdown 通道（applyOutline）会拿它去
      // `ensureCard(0)`，store 那边的章号校验/索引是 1 起算的，B2 就是这么崩的
      // （JSON 通道有守卫，markdown 通道没有——所以闸要装在这里）。
      // 章号写错是**用户的输入错**，按本文件的设计原则 2 必须报行号，不能静默吞掉。
      const no = m ? Number(m[1]) : NaN
      if (!m || !Number.isSafeInteger(no) || no < 1) {
        errors.push(
          m
            ? `第 ${index + 1} 行：章号必须从 1 开始（「## ${m[1]}」不算一章）。序章请写成 ## 1 序章，或者把它当卷首语写在正文里。`
            : `第 ${index + 1} 行：「## 」后面要先写章号，例如 ## 4 收废铁的`,
        )
        currentChapter = null
        return
      }
      currentChapter = { no, title: (m[2] || '').trim() || `第${m[1]}章`, arcTitle: currentArc ? currentArc.title : '' }
      chapters.push(currentChapter)
      return
    }

    if (line.startsWith('# ')) {
      const title = line.slice(2).trim() || `卷 ${arcs.length + 1}`
      currentArc = { title, beats: [] }
      arcs.push(currentArc)
      currentChapter = null
      return
    }

    const pair = splitKey(line)
    if (!pair) {
      errors.push(`第 ${index + 1} 行：认不出「${line.slice(0, 12)}…」，要么是 # 卷 / ## 章，要么是 键：值`)
      return
    }
    const [rawKey, value] = pair
    const key = rawKey.replace(/\s+/g, '')
    const target = currentChapter || currentArc
    if (!target) {
      errors.push(`第 ${index + 1} 行：「${rawKey}」写在了任何卷/章之前`)
      return
    }

    const isChapter = Boolean(currentChapter)
    const assign = (field, val) => {
      if (isChapter) currentChapter[field] = val
      else currentArc[field] = val
    }

    if (key === '目标') assign('goal', value)
    else if (key === 'id' && !isChapter) assign('id', String(value).trim())
    else if (key === '冲突' && isChapter) assign('conflict', value)
    else if (key === '转折' && isChapter) assign('turn', value)
    else if (key === '钩子' || key === '收尾') assign('ending', value)
    else if (key === '视角' && isChapter) assign('pov', value)
    else if (key === '地点' && isChapter) assign('place', value)
    else if (key === '时间' && isChapter) assign('time', value)
    else if (key === '在场' && isChapter) assign('characters', splitList(value))
    else if ((key === '线' || key === '伏笔') && isChapter) assign('threads', splitList(value))
    else if (key === '字数' && isChapter) assign('targetWords', Number(value) || 0)
    else if (key === '状态') {
      const s = CN_TO_STATUS[value] || value
      if (isChapter) currentChapter.status = ['planned', 'draft', 'revised', 'final', 'cut'].includes(s) ? s : 'planned'
      else currentArc.status = ARC_CN_BACK[value] || (['planned', 'active', 'done'].includes(s) ? s : 'active')
    } else if (key === '节拍' && !isChapter) assign('beats', String(value).split(/[；;、]/).map((v) => v.trim()).filter(Boolean))
    else if (key === '摘要' && !isChapter) assign('summary', value)
    else if (key === '计划章数' && !isChapter) assign('expectedChapters', Number(value) || 0)
    else if (key === '计划字数' && !isChapter) assign('targetWords', Number(value) || 0)
    else if (key === '每章' && !isChapter) assign('wordsPerChapter', Number(value) || 0)
    else {
      errors.push(`第 ${index + 1} 行：不认识的键「${rawKey}」（可用：目标/冲突/转折/钩子/视角/地点/时间/在场/线/状态/节拍/摘要/计划章数/计划字数）`)
    }
  })

  const seen = new Set()
  for (const chapter of chapters) {
    if (seen.has(chapter.no)) errors.push(`章号 ${chapter.no} 重复出现`)
    seen.add(chapter.no)
  }
  // 最后才判"这两个小标题是不是辅助标题"：判据是**有没有 id 行**。
  // 真有一卷叫「未分卷」时，formatOutline 会连着 `id：a3` 一起写出去，
  // 那就得当成真卷——否则用户给卷起这个名字就会被静默吞掉。
  for (const arc of arcs) {
    if (arc.id) continue
    if (arc.title === LOOSE_TITLE) arc.loose = true
    const ghost = GHOST_TITLE_RE.exec(arc.title)
    if (ghost) arc.placeholder = ghost[1]
  }
  return { arcs, chapters, errors }
}

/** 给面板用的提示文本：当前规划一句话摘要。 */
export function outlineSummaryLine(project) {
  const planned = project.arcs.reduce((sum, a) => sum + (a.expectedChapters || 0), 0)
  const plannedWords = project.arcs.reduce((sum, a) => sum + (a.targetWords || 0), 0)
  const written = project.chapters.filter((c) => c.words > 0).length
  const words = project.chapters.reduce((sum, c) => sum + (c.words || 0), 0)
  return `${project.arcs.length} 卷 · 计划 ${planned || '?'} 章 / ${plannedWords ? fmtWords(plannedWords) : '?'} · 已写 ${written} 章 / ${fmtWords(words)}`
}
