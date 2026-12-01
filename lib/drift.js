/**
 * 风格漂移检测 —— 卷级校准。
 *
 * 为什么单章层面查不出来：八股是"这一章读起来像模型"，漂移是"这一章不像上一章"。
 * 前者靠词表，后者必须靠**指纹对比**：同一本书的语言质感体现在几个可测的比值上
 * （句长分布、短句率、对话比、套话密度、问号/感叹号/省略号密度、段均长度）。
 *
 * 做法：默认拿卷内逐维中位数合成的"中位语感"当锚点——任何单章都是样本，不是尺子。
 * 也允许显式钉死某一章（arc.styleAnchor），但钉子要先过一道离群校验：钉在冷开场那种章
 * 上，量出来的不是"这一卷漂没漂"，而是"锚点有多特殊"（见 driftReport 里的 anchorDev）。
 * 分数不是"好不好"，是"还像不像同一本书"。它只在卷级报警，单章不打扰。
 */

import { countTics, countWords, dialogueRatio, paragraphs } from './text.js'

/** 句子切分：中文句末标点 + 省略号 + 成对引号内部也算句子。 */
function sentences(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/[。！？!?…]+|\.{3,}/)
    .map((s) => s.replace(/\s+/g, ''))
    .filter(Boolean)
}

function rate(hits, total) {
  return total > 0 ? hits / total : 0
}

/**
 * 一章的语言指纹。
 * 所有比值都做了"每句/每千字"归一，长章短章可以直接比。
 */
export function fingerprint(text) {
  const s = String(text || '')
  const words = countWords(s)
  const sents = sentences(s)
  const n = sents.length || 1
  const lens = sents.map((x) => countWords(x))
  const short = lens.filter((l) => l > 0 && l <= 8).length
  const long = lens.filter((l) => l >= 30).length
  const paras = paragraphs(s)
  let tic = 0
  for (const [, count] of countTics(s)) tic += count
  return {
    words,
    sentences: sents.length,
    paragraphs: paras.length,
    avgSentence: words > 0 ? words / n : 0,
    shortRate: rate(short, n),
    longRate: rate(long, n),
    dialogue: dialogueRatio(s),
    ticPerK: words > 0 ? (tic / words) * 1000 : 0,
    questionRate: rate((s.match(/[？?]/g) || []).length, n),
    exclaimRate: rate((s.match(/[！!]/g) || []).length, n),
    ellipsisRate: rate((s.match(/……|\.\.\./g) || []).length, n),
    commaPerSentence: rate((s.match(/[，,]/g) || []).length, n),
    paraAvg: paras.length ? words / paras.length : 0,
  }
}

/**
 * 各维度的"一个刻度"是多少差异。
 * 刻度不是百分比而是绝对值：句长差 10 字、对话比差 0.2、套话每千字差 8 个，
 * 在中文小说里都已经是肉眼可感的变化。权重按"读者最先察觉"排序。
 */
export const DIMENSIONS = [
  { key: 'avgSentence', label: '平均句长', unit: '字', scale: 10, weight: 1.3, digits: 1 },
  { key: 'shortRate', label: '短句率', unit: '', scale: 0.25, weight: 1.1, digits: 0, pct: true },
  { key: 'dialogue', label: '对话比', unit: '', scale: 0.2, weight: 1.3, digits: 0, pct: true },
  { key: 'ticPerK', label: '套话密度', unit: '‰', scale: 8, weight: 1.0, digits: 1 },
  { key: 'paraAvg', label: '段均字数', unit: '字', scale: 55, weight: 0.9, digits: 0 },
  { key: 'questionRate', label: '问句率', unit: '', scale: 0.025, weight: 0.7, digits: 0, pct: true },
  { key: 'exclaimRate', label: '感叹句率', unit: '', scale: 0.02, weight: 0.8, digits: 0, pct: true },
  { key: 'ellipsisRate', label: '省略号率', unit: '', scale: 0.015, weight: 0.6, digits: 0, pct: true },
  { key: 'commaPerSentence', label: '逗号密度', unit: '', scale: 0.6, weight: 0.6, digits: 2 },
]

/** 单维度差异：超过 2 个刻度就封顶（再差也不会更差）。 */
function unitDistance(a, b, scale) {
  if (!scale) return 0
  return Math.min(2, Math.abs((Number(a) || 0) - (Number(b) || 0)) / scale)
}

function medianOf(values) {
  const v = (values || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return 0
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/**
 * 卷内中位语感：每个维度取全卷的中位数，合成一个"典型的这一章"。
 *
 * 为什么不再拿某一章当尺子：**任何单章都是样本，不是基准**。
 * 实测《某长篇》：卷首章（默认锚点）对话比 2%，全书其余章在 19%–44% 之间，
 * 于是后面每一章都在"对话比"这一项上被判成漂移——第 48 章报 39 分，
 * 而按全卷中位算，它离这本书的常态并不远，真正最不像的是卷首那一章自己。
 * 单章当锚点还有个更糟的情况：那一章恰好是特例（冷开场、视角切换、卷末崩塌），
 * 整卷的判定就跟着一起歪。
 *
 * 中位语感不是"平均章"，它对离群值不敏感：某一章特别碎、特别长，都不会把它拉走。
 */
export function medianProfile(fps) {
  const out = { words: medianOf(fps.map((f) => f.words)) }
  for (const dim of DIMENSIONS) out[dim.key] = medianOf(fps.map((f) => f[dim.key]))
  return out
}

/**
 * 两章之间的漂移分。
 * 0–100：0 = 指纹一致，50 = 平均差了整整一个刻度，100 = 每项都差两个刻度以上。
 */
export function driftScore(a, b) {
  let weighted = 0
  let total = 0
  const parts = []
  for (const dim of DIMENSIONS) {
    const d = unitDistance(a[dim.key], b[dim.key], dim.scale)
    weighted += d * dim.weight
    total += dim.weight
    parts.push({ ...dim, a: a[dim.key], b: b[dim.key], d })
  }
  parts.sort((x, y) => y.d * y.weight - x.d * x.weight)
  return { score: total ? Math.round((weighted / total / 2) * 100) : 0, parts }
}

export const DRIFT_EXCESS = {
  mild: 8,
  drift: 20,
  baseFloor: 12,
  // 锚点自己离卷中位多远，就不再算"这一卷的某一章"。取 2×mild：轻微漂移是"超出正常
  // 波动 8 分"，锚点离中位到两倍那个数，它已经不是偏了一点，而是另一种章（冷开场、
  // 视角切换、卷末崩塌）。实测《某长篇》卷一第 1 章对白 1.6%、全卷中位 14.4%，
  // 锚点对中位偏 18 分；正常卷首（实测 6–11 分）离这条线还有余量，不会误伤。
  anchorOff: 16,
}

/** 锚点离群时的整条结论：判据不成立，先别下判断。 */
export const DRIFT_INFO = { level: 'info', label: '提示' }

export const DRIFT_LEVELS = [
  { level: 'ok', label: '稳定' },
  { level: 'mild', label: '轻微漂移' },
  { level: 'drift', label: '明显漂移' },
  DRIFT_INFO, // 不进 driftLevel 的分级：它表示"这次判据不成立"，只由 anchorOff 给出
]

/**
 * 只看"超出这本书自己正常波动多少"，不看绝对分。
 * 为什么：真实书稿里 ch1 冷开场（对话 1%）对 ch2（对话 30%）就能有 34 分，
 * 那是章节类型不同，不是声音变了。所以先量出这一卷开头的自然波动当基线，
 * 超出去的才算漂移。用绝对阈值（比如"30 分以上报警"）实测会误报一半的章。
 */
export function driftLevel(excess) {
  const v = Number.isFinite(excess) ? excess : 0
  if (v > DRIFT_EXCESS.drift) return DRIFT_LEVELS[2]
  if (v > DRIFT_EXCESS.mild) return DRIFT_LEVELS[1]
  return DRIFT_LEVELS[0]
}

function fmtDim(part) {
  const v = (x) => {
    if (part.pct) return `${Math.round((Number(x) || 0) * 100)}%`
    return `${(Number(x) || 0).toFixed(part.digits)}${part.unit}`
  }
  return `${part.label} ${v(part.a)} → ${v(part.b)}`
}

/**
 * 一卷的漂移报告。
 * 锚点默认是卷内逐维中位数合成的"中位语感"；arc.styleAnchor 也可以钉死某一章
 * （换锚点是显式动作，避免"漂着漂着锚点自己也漂了"），但钉子钉在离群章上时判据作废。
 */
export function driftReport(project, dir, opts = {}) {
  const readText = opts.readText
  if (typeof readText !== 'function') throw new Error('driftReport 需要 readText(dir, card) 才能读正文')

  let arcId = String(opts.arc || '').trim()
  if (!arcId) {
    const last = [...(project.chapters || [])]
      .filter((c) => c.status !== 'cut' && c.words > 0)
      .sort((a, b) => b.no - a.no)[0]
    arcId = last ? last.arc : ''
  }
  const arc = (project.arcs || []).find((a) => a.id === arcId || a.title === arcId) || null
  const cards = (project.chapters || [])
    .filter((c) => c.status !== 'cut' && c.words > 0)
    .filter((c) => (arc ? c.arc === arc.id : true))
    .sort((a, b) => a.no - b.no)

  if (cards.length < 2) {
    return {
      arc,
      anchor: null,
      points: [],
      worst: null,
      level: DRIFT_LEVELS[0],
      // 字段凑齐：调用方（体检、面板）不必为"章节太少"这一条分支另写一套读法。
      anchorDev: 0,
      anchorOff: false,
      pin: null,
      enough: false,
      cards: cards.length,
    }
  }

  // 锚点：手动钉死的章（arc.styleAnchor）优先；否则用"卷内中位语感"。
  // 两者走的是同一套刻度，只是参照物不同——单章看不出自己是特例，中位看得出，
  // 所以钉子先跟中位语感对一次（anchorDev），对不上就不让它当尺子。
  const fps = new Map()
  const fpOf = (card) => {
    if (!fps.has(card.no)) fps.set(card.no, fingerprint(readText(dir, card)))
    return fps.get(card.no)
  }
  const usableFps = cards.map((c) => fpOf(c)).filter((fp) => fp.words >= 150)
  const medianFp = usableFps.length ? medianProfile(usableFps) : null

  const pinnedNo = Number(arc && arc.styleAnchor) || 0
  let anchorCard = null
  let anchorFp = null
  let anchorKind = 'median'
  let anchorDev = 0 // 锚点自己离卷中位多远；0 = 没量（没钉钉子，或章数不够量）
  let pin = null // 钉子本身：判据作废了也要留着，好告诉人是哪一章挡住了解读
  let anchorOff = false
  if (pinnedNo) {
    const found = cards.find((c) => c.no === pinnedNo)
    if (found) {
      const pinnedFp = fpOf(found)
      // 钉死一章是显式动作，但**钉子可能就钉在特例上**：插件自己的文档写着"单章可能是
      // 冷开场、视角切换"，可钉死之后没有任何一道校验，等于把这条警告作废。
      // 实测《某长篇》卷一：第 1 章对白 1.6%、全卷中位 14.4%、锚点对中位偏 18 分，
      // 26 章被判漂移（轻微 19 + 明显 7，最狠的一章超出基线 27 分）；拔掉钉子只报 2 章。
      //
      // 章数少到中位数本身没意义时不量（≥3 章才量）：两章的书，"中位"就是那两章的中间，
      // 判它离群没有信息量，还会让老书的结果平白翻转。
      const canMeasure = Boolean(medianFp) && usableFps.length >= 3
      anchorDev = canMeasure ? driftScore(pinnedFp, medianFp).score : 0
      pin = { card: found, dev: anchorDev, measured: canMeasure }
      if (anchorDev > DRIFT_EXCESS.anchorOff) {
        // 锚点自己就是那一卷里最不像自己的章：再拿它当尺子，量出来的是"锚点有多特殊"。
        // 判据退回卷内中位语感（跟没钉钉子完全一致），结论整条降 info，并提示拔钉子——
        // 拔钉子是个显式动作，擅自改 project 里的 styleAnchor 等于替用户做决定。
        anchorOff = true
      } else {
        anchorCard = found
        anchorFp = pinnedFp
        anchorKind = 'pinned'
      }
    }
  }
  if (!anchorFp) anchorFp = medianFp || fpOf(cards[0])

  // 基线：这一卷自己的正常波动。
  //
  // 钉死锚点时沿用原来的口径——拿锚点之后开头几章互相比，量出"开头还没漂的那一段"
  // 自然能差多少。中位语感没有"开头"了，改用全卷各章对它的偏差中位数：
  // 一个"典型的这一章"大约会差 X 分，超出 X 一个档才算值得看一眼。
  let baseSpread = 0
  let refCount = 0
  if (anchorKind === 'pinned') {
    // 为什么要把卷末几章排除掉：基线是拿"锚点 vs 参考组"量出来的，如果漂移从
    // 第 4 章就开始、而参考组正好取到 2/3/4，那漂移会被算进基线，把自己吃掉
    //（实测复现：4 章的书，参考组取 2/3/4，基线被抬到 59 分，第 4 章判成"稳定"）。
    // 所以参考组只取锚点之后、并且不含最后 20% 的章。
    const afterAnchor = cards.filter((c) => c.no > anchorCard.no)
    const tailCut = Math.floor(afterAnchor.length * 0.2)
    const rest = tailCut > 0 ? afterAnchor.slice(0, afterAnchor.length - tailCut) : afterAnchor
    const refCards = rest.filter((c) => c.no !== anchorCard.no).slice(0, 3)
    for (const card of refCards) {
      const fp = fpOf(card)
      if (fp.words < 150) continue
      baseSpread = Math.max(baseSpread, driftScore(anchorFp, fp).score)
    }
    refCount = refCards.length
  } else {
    const devs = usableFps.map((fp) => driftScore(anchorFp, fp).score)
    baseSpread = Math.round(medianOf(devs))
    refCount = devs.length
  }
  // 基线 = max(这一卷自己的正常波动, 下限, 锚点自己的偏心)。
  //
  // 为什么要把 anchorDev 算进来：钉子钉在一章略微偏心的章上（比如 15 分），这一卷每一章
  // 对它的距离都会平白多出那 15 分，不扣掉的话整卷一起报警。
  // 但锚点离群（anchorOff）时**不能**用它：那会把基线撑成"锚点有多特殊"，什么都报不出来
  // ——实测《某长篇》卷一钉死第 1 章，参考组跟它差 25 分，基线被抬到 25，
  // 35 章一个都不报，比误报更难发现。所以退回中位语感之后，这份偏心不再进基线。
  const base = Math.max(baseSpread, DRIFT_EXCESS.baseFloor, anchorKind === 'pinned' ? anchorDev : 0)

  const points = []
  for (const card of cards) {
    if (anchorCard && card.no === anchorCard.no) continue
    const fp = fpOf(card)
    if (fp.words < 150) continue
    const d = driftScore(anchorFp, fp)
    points.push({
      card,
      fp,
      score: d.score,
      excess: d.score - base,
      level: driftLevel(d.score - base),
      parts: d.parts,
    })
  }
  const worst = points.slice().sort((a, b) => b.excess - a.excess)[0] || null
  return {
    arc,
    anchor: { card: anchorCard, fp: anchorFp, kind: anchorKind },
    points,
    worst,
    base,
    baseSpread,
    refCount,
    // 锚点离群时整条降 info：这一卷的判据不成立，别把"锚点特殊"读成"这一卷漂了"。
    level: anchorOff ? DRIFT_INFO : driftLevel(worst ? worst.excess : 0),
    anchorDev,
    anchorOff,
    pin,
    enough: points.length > 0,
    cards: cards.length,
  }
}

export function renderDrift(project, report) {
  const out = [`# 《${project.title}》风格漂移`, '']
  if (!report.enough) {
    out.push(`这一卷只有 ${report.cards} 章有正文，还比不出漂移。至少两章。`)
    return out.join('\n')
  }
  const a = report.anchor
  const pin = report.pin
  out.push(
    a && a.card
      ? `- 锚点：第${a.card.no}章 ${a.card.title}（${a.fp.words} 字，手动钉死；传 setAnchor=0 可拔掉，回到卷内中位语感）`
      : pin && pin.card
        ? `- 锚点：第${pin.card.no}章 ${pin.card.title}（手动钉死，但这一章本身离群）`
        : `- 锚点：卷内 ${report.refCount} 章的中位语感（合成基准，不取单章——单章可能正好是特例）`,
  )
  if (pin && pin.measured) {
    // 只有基线真的按这份偏心抬过（base === anchorDev）才这么说：偏心不到下限时基线还是
    // 12 分，写成"算进去了"就成了假话。
    const devLine = `- 锚点本身偏离卷中位 ${report.anchorDev} 分（离群线 ${DRIFT_EXCESS.anchorOff} 分）`
    out.push(a && a.card && report.base === report.anchorDev ? `${devLine}，判定基线就是按这个数抬的` : devLine)
  }
  if (report.anchorOff) {
    // 这里不替用户改 project.styleAnchor：拔钉子是个显式动作。只把"这一章不适合当尺子"说清楚。
    out.push(
      `- 这一章比这一卷的多数章都特殊，拿它当尺子量出来的是"锚点有多特殊"，不是"这一卷漂没漂"：下面改按卷内 ${report.refCount} 章的中位语感判，跟不钉钉子时一致。传 setAnchor=0 把钉子正式拔掉。`,
    )
  }
  out.push(`- 对比：${report.points.length} 章`)
  out.push(
    a && a.card
      ? `- **这本书自己的正常波动**：${report.baseSpread} 分（拿锚点之后 ${report.refCount} 章互相比出来的；判定基线取 ${report.base}）`
      : `- **这本书自己的正常波动**：${report.baseSpread} 分（各章对中位语感的偏差中位数；判定基线取 ${report.base}）`,
  )
  out.push(
    report.anchorOff
      ? `- 结论：**${report.level.label}**（锚点离群，这一卷的漂移判据不成立；按中位语感看，最大超出基线 ${Math.round(report.worst.excess)} 分，实际 ${report.worst.score} 分）`
      : `- 结论：**${report.level.label}**（最大超出基线 ${Math.round(report.worst.excess)} 分，实际 ${report.worst.score} 分）`,
  )
  out.push('')
  out.push('| 章 | 标题 | 分 | 超出基线 | 判定 | 差异最大的三项 |')
  out.push('| --- | --- | --- | --- | --- | --- |')
  for (const p of report.points.slice().sort((x, y) => y.excess - x.excess)) {
    out.push(
      `| ${p.card.no} | ${p.card.title} | ${p.score} | ${p.excess > 0 ? '+' : ''}${Math.round(p.excess)} | ${p.level.label} | ${p.parts
        .slice(0, 3)
        .filter((x) => x.d > 0.2)
        .map(fmtDim)
        .join('；') || '—'} |`,
    )
  }
  out.push('')
  const worst = report.worst
  if (report.anchorOff) {
    out.push('## 先把钉子拔了，再谈漂移')
    out.push('')
    out.push(
      `锚点钉在第${pin.card.no}章，而它自己偏离卷中位 ${report.anchorDev} 分（离群线 ${DRIFT_EXCESS.anchorOff} 分）。这一卷的判据因此不成立：上面那张表是按卷内 ${report.refCount} 章的中位语感算的，跟不钉钉子的结果一样。`,
    )
    if (worst && worst.level.level !== 'ok') {
      out.push('')
      out.push(
        `按中位语感看，最靠前的是第${worst.card.no}章 ${worst.card.title}（${worst.level.label}，超出基线 ${Math.round(worst.excess)} 分）——仅供参考，拔掉钉子以后结论不会变。`,
      )
    }
    out.push('')
    out.push('> 传 setAnchor=0 把钉子正式拔掉。钉死一章是显式动作，插件不擅自改你的设置，只负责把「这一章不适合当尺子」讲明白。')
    return out.join('\n')
  }
  if (worst && worst.level.level !== 'ok') {
    out.push(`## 最需要看一眼：第${worst.card.no}章 ${worst.card.title}`)
    out.push('')
    out.push(`实际 ${worst.score} 分，其中 ${Math.round(worst.excess)} 分是超出这本书正常波动的那部分。逐项：`)
    out.push('')
    for (const part of worst.parts) {
      out.push(`- ${fmtDim(part)}｜差 ${part.d.toFixed(2)} 个刻度`)
    }
    out.push('')
    out.push('> 分数只说明"不像同一本书"，不说明写坏了。如果这一章本来就要换气质（卷末崩塌、视角切换），把锚点换成这一章，或者接受它并记住后面要往回走。')
    return out.join('\n')
  }
  out.push('这一卷的语言质感没有超出自己的正常波动。')
  return out.join('\n')
}
