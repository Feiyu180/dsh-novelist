/**
 * 开书清单（gate）。
 *
 * 为什么要把它做成可计算的检查，而不是写在提示词里的"请认真规划"：
 *   模型对"认真"没有刻度。但"大纲字数 ≥ 计划字数的 15%""每个主要人物至少一条关系"
 *   是可以数的。数得出来，才拦得住"三个名字 + 一句简介就开始写正文"。
 *
 * 检查结果会出现在：novel_new 的收尾、novel_status 的每一项、novel_context 的包顶、
 * novel_audit 的一条 finding，以及面板大纲页签的进度条。
 */

import { countWords, fmtWords } from './text.js'
import { speechGaps } from './speech.js'

export const DEFAULT_RULES = {
  outlineRatio: 0.15, // 大纲字数 ≥ 全书计划字数的这个比例
  minCharacters: 3, // 至少几个"写全了"的主要人物
}

/**
 * 大纲字数：只数"有信息量的散文"——目标/冲突/转折/钩子/卷摘要/节拍/章名。
 * 不数 yaml 键名、不数线索 id，否则字数会被格式撑虚。
 */
export function outlineWords(project) {
  const parts = []
  for (const arc of project.arcs) {
    parts.push(arc.title || '', arc.goal || '', arc.summary || '')
    for (const beat of arc.beats || []) parts.push(beat)
  }
  for (const card of project.chapters) {
    parts.push(
      card.title || '',
      card.goal || '',
      card.conflict || '',
      card.turn || '',
      card.ending || '',
      card.summary || '',
    )
  }
  return countWords(parts.join('\n'))
}

function conceptText(concept) {
  if (!concept) return ''
  return [concept.logline, concept.mainArc, concept.ending, ...(concept.sellingPoints || [])].filter(Boolean).join(' ')
}

export function checkReadiness(project, rules = {}) {
  const r = { ...DEFAULT_RULES, ...rules }
  const ratio = Number(r.outlineRatio) > 0 ? Number(r.outlineRatio) : DEFAULT_RULES.outlineRatio
  const minChars = Math.max(1, Number(r.minCharacters) || DEFAULT_RULES.minCharacters)
  // 计划字数：0／缺失／非数字都算"**未设置**"，不能当成 0 字来比。
  //
  // 上一版是 `Math.round((project.targetWords || 0) * ratio)`：没设计划字数 → required = 0
  // → `words >= required` 恒真 → 这一条**打勾**。于是"三个名字 + 一句简介"的书能过
  // 开书清单第 6 项，而它恰恰是这一项要拦的那种书（0/0 在数学上永远是 100%）。
  // 现在的口径：没设就等于这一条没做，`ok: false`，并在 detail 里说清为什么。
  const target = Number(project.targetWords)
  const hasTarget = Number.isFinite(target) && target > 0
  const required = hasTarget ? Math.round(target * ratio) : 0
  const words = outlineWords(project)

  const goodChars = project.characters.filter((c) => c.voice && (c.want || c.fear))
  const linked = new Set()
  for (const rel of project.relations || []) {
    if (rel.a) linked.add(rel.a)
    if (rel.b) linked.add(rel.b)
  }
  const unlinked = goodChars.filter((c) => !linked.has(c.name))
  const arcsOk = project.arcs.length > 0 && project.arcs.every((a) => a.goal && (a.beats || []).length > 0)
  // 说话方式只查"重要人物"：工具人不必有完整的声音，但主要人物没有，
  // 后面几十章就没人知道"这句该不该由他说"。
  const importantChars = (project.characters || []).filter((c) => c && c.important !== false)
  const incomplete = importantChars.filter((c) => speechGaps(c).length > 0)

  const items = [
    {
      key: 'genre',
      label: '类型',
      ok: Boolean(project.genre),
      detail: project.genre || '还没填',
      hint: 'novel_new 的 genre（如 科幻末世 / 都市悬疑），或 novel_bible 的 style',
    },
    {
      key: 'concept',
      label: '整本书的构想',
      ok: Boolean(project.concept && project.concept.logline && project.concept.mainArc),
      detail: project.concept && project.concept.logline
        ? `${project.concept.logline}${project.concept.mainArc ? `；主线：${project.concept.mainArc}` : '（还缺主线走向）'}`
        : '还没写',
      hint: 'novel_bible 的 concept：一句话 / 卖点 / 主线 / 结局',
    },
    {
      key: 'characters',
      label: `主要人物 ≥ ${minChars}（声音 + 想要/害怕 都写全）`,
      ok: goodChars.length >= minChars,
      detail: `${goodChars.length} 个写全了（共登记 ${project.characters.length} 人）`,
      hint: 'novel_bible 的 characters：voice 必填，want/fear 至少一个',
    },
    {
      key: 'speech',
      label: '每个人的说话方式写全（长度 / 签名 / 回避 / 口头禅 / 绝不说）',
      ok: importantChars.length > 0 && incomplete.length === 0,
      detail: !importantChars.length
        ? '还没有重要人物'
        : incomplete.length
          ? `${incomplete.length} 人还缺：${incomplete.slice(0, 3).map((c) => c.name).join('、')}${incomplete.length > 3 ? '…' : ''}`
          : `${importantChars.length} 人全部写全`,
      hint: 'novel_bible 的 characters[].speech（length/marks/evade）+ tics + taboo；用 novel_voice 看每个人具体缺哪栏',
    },
    {
      key: 'relations',
      label: '人物关系（每个主要人物至少一条）',
      ok: unlinked.length === 0 && (project.relations || []).length > 0,
      detail: `${(project.relations || []).length} 条关系${unlinked.length ? `；还没连上的：${unlinked.map((c) => c.name).join('、')}` : ''}`,
      hint: 'novel_bible 的 relations：[{a, b, kind, note}]',
    },
    {
      key: 'outline',
      label: hasTarget ? `全书大纲 ≥ ${fmtWords(required)}（计划字数的 ${Math.round(ratio * 100)}%）` : '全书大纲（还没设计划字数）',
      ok: hasTarget && words >= required,
      detail: hasTarget
        ? `${fmtWords(words)} / ${fmtWords(required)}（${required ? Math.round((words / required) * 100) : 0}%）`
        : `${fmtWords(words)}大纲；计划字数还是 0/未设，比例没法算——这一条按未设置算`,
      progress: hasTarget ? Math.min(1, words / required) : 0,
      hint: hasTarget
        ? 'novel_outline 把每一章写成"目标/冲突/转折/钩子"，写到够为止；不够的后果是写到一半开始漂'
        : '先定全书计划字数（novel_new 的 targetWords 或 novel_plan 的 targetWords），否则"大纲够不够"没有刻度',
    },
    {
      key: 'arcs',
      label: '每卷都有卷目标与卷内节拍',
      ok: arcsOk,
      detail: project.arcs.length ? `${project.arcs.filter((a) => a.goal && (a.beats || []).length).length} / ${project.arcs.length} 卷写全` : '还没有卷',
      hint: 'novel_outline 的 arcs：goal + beats',
    },
  ]

  const done = items.filter((i) => i.ok).length
  return {
    items,
    done,
    total: items.length,
    ready: done === items.length,
    requiredOutlineWords: required,
    outlineWords: words,
    ratio,
    minCharacters: minChars,
    conceptWords: countWords(conceptText(project.concept)),
  }
}

export function renderChecklist(result, title = '开书清单') {
  const mark = (ok) => (ok ? '✓' : '✗')
  const lines = [`## ${title}（${result.done}/${result.total}）`, '']
  for (const item of result.items) {
    lines.push(`- ${mark(item.ok)} **${item.label}** —— ${item.detail}`)
    if (!item.ok) lines.push(`  - 怎么做：${item.hint}`)
  }
  return lines.join('\n')
}

/** 一句话摘要，给面板的空位用。 */
export function readinessLine(result) {
  if (result.ready) return `开书清单已齐（${result.total}/${result.total}）`
  // 计划字数没设时不能印"大纲 X / 0"：那个 0 会被读成"要求 0 字"，和"还没定目标"是两件事。
  if (!result.requiredOutlineWords) return `开书清单 ${result.done}/${result.total} · 大纲 ${fmtWords(result.outlineWords)}（计划字数未设）`
  return `开书清单 ${result.done}/${result.total} · 大纲 ${fmtWords(result.outlineWords)} / ${fmtWords(result.requiredOutlineWords)}`
}
