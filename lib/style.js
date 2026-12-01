/**
 * 文风蒸馏：把一本书量成一把尺子。
 *
 * ## 它是什么，不是什么
 *
 * 它不是"AI 检测器"。同一套维度在人类作品之间差得更远——作家甲的段中位 139/277 字，
 * 《某网文》37 字，书库里的模型稿 11–18 字。所以拿它判"像不像 AI"是错的。
 *
 * 它是**照着写的标尺**：从目标作品里量出这本书自己的常态区间，
 * 写作时以区间为硬约束，写完再量一次看跑出几项。
 *
 * ## 哪些维度配当标尺：只看这本书自己稳不稳
 *
 * 实测《某网文》900 章，各维度逐章的相对幅度（`p90 / p10 − 1`，p90 比 p10 涨了多少）：
 *
 *   段中位 20% ｜ 逗号 25% ｜ 段均句数 37% ｜ 句均 41% ｜ 的字 61% ｜ 长句率 77%
 *   问号 108% ｜ 短句率 163% ｜ 感叹 179% ｜ 拟声 197% ｜ 语气词 219%
 *   具体 261% ｜ 他 293% ｜ 对话比 528%
 *
 * 前六项每章都在窄带里，可以当门禁；另外八项这本书自己每章就能差一倍以上，
 * 拿它当门禁等于天天误报——它们只能当"量级说明"，写在剖面里给人看，不参与判定。
 * （表里只列了 14 维：`塑料` 这一维没量逐章幅度，所以不在这张表上。它仍然按
 * `STYLE_DIMS` 上的 `gate: true` 当候选，进不进标尺由下面那个 `spread <= maxSpread` 决定。）
 *
 * 这个门槛是算出来的，不是选的：`maxSpread`（默认 0.8，p90 最多比 p10 涨 80%）。
 */
import fs from 'node:fs'
import {
  countWords,
  dialogueSpans,
  paragraphs,
  scanPlasticity,
  splitSentences,
  concreteness,
  emotionStats,
  repeatedNgrams,
} from './text.js'

/**
 * 参与剖面的全部维度。gate=true 的那些才可能进"标尺"。
 *
 * `floor` 是 p10 的下限：`短板` 的维度（拟声、对话比）p10 可能正好是 0，
 * 直接拿它当分母会得到 Infinity——那是"量不出来"，不是"不稳"，所以要兜一个下限。
 * 而 `p90/p10` 这个口径本身为什么比 `(p90-p10)/p50` 好：
 * 一本书一半章极长一半章极短时，中位数正好落在峰上，(63-2)/63 = 0.97 看着只差 3%，
 * 实际区间是 2 到 63。用比值算：63/2-1 = 30。双峰立刻暴露。
 */
export const STYLE_DIMS = [
  { key: '句均', label: '句均', unit: '字', floor: 5, how: '每个句号/感叹号/问号之间算一句', gate: true },
  { key: '长句率', label: '长句率（≥30 字）', unit: '%', rate: true, floor: 0.08, gate: true },
  { key: '短句率', label: '短句率（≤8 字）', unit: '%', rate: true, floor: 0.08, gate: true },
  { key: '段中位', label: '段长中位', unit: '字', floor: 5, gate: true },
  { key: '段均句数', label: '段均句数', unit: '句', floor: 0.5, gate: true },
  { key: '逗号', label: '逗号', unit: '‰', floor: 8, gate: true },
  { key: '的字', label: '「的」', unit: '‰', floor: 5, gate: true },
  { key: '对话比', label: '对话比', unit: '%', rate: true, floor: 0.05, gate: true },
  { key: '感叹', label: '感叹号', unit: '‰', floor: 3, gate: false },
  { key: '问号', label: '问号', unit: '‰', floor: 3, gate: false },
  { key: '拟声', label: '拟声词', unit: '‰', floor: 1, gate: false },
  { key: '语气词', label: '语气词', unit: '‰', floor: 2, gate: false },
  { key: '具体', label: '具体物（数字/量词/身体）', unit: '‰', floor: 3, gate: false },
  { key: '他', label: '「他」', unit: '‰', floor: 3, gate: false },
  { key: '塑料', label: '塑料细节', unit: '‰', floor: 1, gate: false },
]

const ONOMATOPOEIA = /(哎呦|哎呀|嘿嘿|哈哈|呵呵|噗嗤|噗通|轰隆|轰然|砰|哗啦|啪|咚|咕咚|咔嚓|嘎吱|呜呜|嗡嗡|嘶|嗷)/g
const PARTICLES = /[啊呀吧呢嘛哦唉诶欸喔哟啦喽]/g

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
/**
 * 分位数（线性插值）。
 *
 * 旧版是 `sorted[floor(n*p)]`，不插值：n=8/9/10 时 p90 直接取到最大值、p10 取到最小值，
 * band 退化成"全距"——8–10 章的样本拿到的区间是所有可能里最宽的，等于没有约束。
 * 短篇集（《彷徨》9 篇）正好落在这个区间里。
 */
const quantile = (sorted, p) => {
  if (!sorted.length) return 0
  const x = (sorted.length - 1) * Math.min(1, Math.max(0, p))
  const i = Math.floor(x)
  const f = x - i
  return i + 1 < sorted.length ? sorted[i] * (1 - f) + sorted[i + 1] * f : sorted[i]
}

/**
 * 解码语料。先按 UTF-8 严格试；失败退 GB18030（中文 txt 最常见的两种）。
 * 用 fatal 判据而不是看替换符数量：一个 GBK 文件按 UTF-8 解出来会有大量 U+FFFD，
 * 而一个真 UTF-8 文件里本来也可能出现一两个。
 */
export function decodeCorpus(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'gb18030' }
    } catch {
      return { text: bytes.toString('utf8'), encoding: 'utf-8(loose)' }
    }
  }
}

export function readCorpusFile(file, opts = {}) {
  const p = String(file || '')
  if (!p) throw new Error('没有给文件路径')
  if (!fs.existsSync(p)) throw new Error(`文件不存在：${p}`)
  const stat = fs.statSync(p)
  if (stat.isDirectory()) throw new Error('这是目录，不是文本文件')
  const raw = fs.readFileSync(p)
  const { text, encoding } = decodeCorpus(raw)
  // 默认不截断：截断会让"切出几章"变成 7，标尺直接算不出来。
  // 调用方要控成本就显式给 maxChars。
  const asked = Number(opts.maxChars)
  const cap = Number.isFinite(asked) && asked > 0 ? asked : 0
  return {
    path: p,
    bytes: stat.size,
    encoding,
    text: cap && text.length > cap ? text.slice(0, cap) : text,
    truncated: Boolean(cap && text.length > cap),
    totalChars: text.length,
  }
}

/** 按「第X章」切章。切不出来（没有章节标记）就返回空数组，调用方退化成一整段。 */
export function splitChapters(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n')
  // 「第1章」和「第 1 章」都是真写法（后一种在样书里很常见）。只认前一种的话，
  // 一整本会被当成"没有章节标记"，量出来的标尺直接没有判定区间。
  const re = /(?:^|\n)\s*(第\s*[0-9一二三四五六七八九十百千零两]{1,8}\s*章[^\n]{0,40})/g
  const marks = []
  let m
  // 记下标记本身的起点（含它前面的空白）：一章的结束位置就是下一章的标记起点。
  // 原来用 `next.start - (title.length + 1)` 反推，"第 1 章"（章节号带空格）
  // 或者章节间空两行的时候会差几个字符，短章直接掉到 120 字下限以下被丢掉。
  while ((m = re.exec(s))) marks.push({ title: m[1].trim(), from: m.index, start: m.index + m[0].length })
  const out = []
  for (let i = 0; i < marks.length; i += 1) {
    const to = i + 1 < marks.length ? marks[i + 1].from : s.length
    const body = s.slice(marks[i].start, Math.max(marks[i].start, to)).trim()
    // 120 字的下限：再短的多半是"第三章讲过"这种正文里的引用，不是真章节。
    // 但不能设成 400——微小说集一章就两三百字，那样会一章都切不出来。
    if (body.length > 120) out.push({ no: out.length + 1, title: marks[i].title, text: body })
  }
  return out
}

function perK(count, words) {
  return words > 0 ? (count / words) * 1000 : 0
}

/**
 * 一段文本的剖面数字。
 * 所有维度都是"每千字"或"每句"口径，与篇幅无关，所以短章长章可以直接比。
 */
export function measureStyle(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n')
  const words = countWords(s)
  if (words < 50) return null
  const paras = paragraphs(s)
  const paraLens = paras.map((p) => countWords(p)).filter((n) => n > 0)
  const sents = splitSentences(s)
    .map((x) => countWords(x))
    .filter((n) => n > 0)
  const spans = dialogueSpans(s).filter((x) => !x.citation)
  const dialogueChars = spans.reduce((n, x) => n + countWords(x.body), 0)
  const sortedPara = [...paraLens].sort((a, b) => a - b)
  const sortedSent = [...sents].sort((a, b) => a - b)
  const rhythm = paraLens.length ? mean(paras.map((p) => splitSentences(p).length || 1)) : 0
  return {
    words,
    paragraphs: paras.length,
    sentences: sents.length,
    句均: mean(sents),
    长句率: sents.length ? sents.filter((n) => n >= 30).length / sents.length : 0,
    短句率: sents.length ? sents.filter((n) => n <= 8).length / sents.length : 0,
    段中位: quantile(sortedPara, 0.5),
    段p90: quantile(sortedPara, 0.9),
    段均句数: rhythm,
    逗号: perK((s.match(/[，,]/g) || []).length, words),
    的字: perK((s.match(/的/g) || []).length, words),
    对话比: words ? dialogueChars / words : 0,
    台词均长: mean(spans.map((x) => countWords(x.body)).filter((n) => n > 0)),
    台词每千字: perK(spans.length, words),
    感叹: perK((s.match(/[！!]/g) || []).length, words),
    问号: perK((s.match(/[？?]/g) || []).length, words),
    拟声: perK((s.match(ONOMATOPOEIA) || []).length, words),
    语气词: perK((s.match(PARTICLES) || []).length, words),
    具体: concreteness(s).perK,
    情绪: emotionStats(s).perK,
    塑料: scanPlasticity(s).perK,
    他: perK((s.match(/他/g) || []).length, words),
    句最长: sortedSent[sortedSent.length - 1] || 0,
  }
}

/**
 * 蒸馏一本书。
 *
 * @param {string} text 全文（或足够长的抽样）
 * @param {{label?:string, source?:string, maxChapters?:number, maxSpread?:number, sampleChars?:number}} opts
 */
export function styleProfile(text, opts = {}) {
  const s = String(text || '').replace(/\r\n?/g, '\n')
  const overall = measureStyle(s)
  if (!overall) throw new Error('文本太短（不到 50 字），量不出文风')
  const maxSpread = Number(opts.maxSpread) > 0 ? Number(opts.maxSpread) : 0.8
  const maxChapters = Math.max(20, Number(opts.maxChapters) || 240)

  const chapters = splitChapters(s)
  // 抽样：章数超过上限时**等距取**，不是取前 240 章。
  // 取前 240 章的后果是标尺只代表"开篇"，却被拿去判第 1000 章；
  // 性能上没必要——110 万字 styleProfile 实测 227ms，全量 2000 章 577ms。
  const picked =
    chapters.length <= maxChapters
      ? chapters
      : Array.from({ length: maxChapters }, (_, i) => chapters[Math.floor((i * chapters.length) / maxChapters)])
  const rows = picked.map((c) => measureStyle(c.text)).filter(Boolean)
  // 章数不够时（短篇/没章节标记）就没有"这本书自己的波动带"，只留整体值
  const band = {}
  if (rows.length >= 8) {
    for (const dim of STYLE_DIMS) {
      const vals = rows.map((r) => r[dim.key]).filter((v) => Number.isFinite(v))
      if (vals.length < 8) continue
      vals.sort((a, b) => a - b)
      const p10 = quantile(vals, 0.1)
      const p50 = quantile(vals, 0.5)
      const p90 = quantile(vals, 0.9)
      // 幅度口径：p90 相对 p10 涨了多少。
      // 这里**不许**用 floor 兜 p10——旧版写的是 `Math.max(p10, floor)`，
      // 于是 p10 掉到 floor 以下的维度（短句率、感叹、拟声、塑料这些）算出负的 spread，
      // `spread <= maxSpread` 必然成立，它就成了"最稳的维度"并排到 gates 第一位。
      // p10 = 0 的意思是"这本书自己会掉到 0"，那是**最不稳**，不是最稳。
      const spread = p10 > 0 ? p90 / p10 - 1 : Number.POSITIVE_INFINITY
      band[dim.key] = { p10, p50, p90, spread: Number.isFinite(spread) ? spread : 99, n: vals.length }
    }
  }
  // 标尺维度：这本书自己稳（相对幅度 ≤ maxSpread）、中位不为零、且被标了 gate
  const gates = STYLE_DIMS.filter((d) => d.gate)
    .map((d) => ({ dim: d, b: band[d.key] }))
    .filter((x) => x.b && x.b.spread <= maxSpread && x.b.p50 > 0)
    .sort((a, b) => a.b.spread - b.b.spread)
    .map((x) => x.dim.key)

  const profile = {
    label: String(opts.label || ''),
    source: String(opts.source || ''),
    chars: s.length,
    words: overall.words,
    paragraphs: overall.paragraphs,
    chapters: chapters.length,
    measuredChapters: rows.length,
    maxSpread,
    overall,
    band,
    gates,
    // 非标尺维度：这本书自己的量级，写进剖面给人看，不参与判定
    loose: STYLE_DIMS.filter((d) => !gates.includes(d.key)).map((d) => d.key),
    at: new Date().toISOString(),
  }
  if (Number(opts.sampleChars) > 0) {
    const sample = pickSample(s, Number(opts.sampleChars))
    if (sample) {
      profile.sample = sample
      profile.sampleFrom = opts.source || ''
    }
  }
  return profile
}

/**
 * 取一段"最像这本书"的样本：挑一个既不是对话为主、也不是纯描写的段落群，
 * 长度控制在 chars 附近。用途只有一个——给写的人一个语感锚。
 */
export function pickSample(text, chars = 240) {
  const paras = paragraphs(String(text || ''))
  if (!paras.length) return ''
  const want = Math.max(80, Math.min(2000, chars))
  // 从全书 1/3 处开始找，避开开篇的"序"和结尾的完本感言
  const start = Math.floor(paras.length / 3)
  for (let i = start; i < Math.min(paras.length, start + 400); i += 1) {
    const chunk = []
    let used = 0
    for (let j = i; j < Math.min(paras.length, i + 12); j += 1) {
      const p = paras[j]
      if (used + p.length > want * 1.25 && chunk.length) break
      chunk.push(p)
      used += p.length
      if (used >= want * 0.8) break
    }
    const body = chunk.join('\n')
    if (body.length < want * 0.6) continue
    // 跳过以引号开头的（纯对话段落群），那种样本教不会句式
    if (/^[“「『"]/.test(chunk[0])) continue
    return body.slice(0, Math.floor(want * 1.25))
  }
  return paras.slice(start, start + 4).join('\n').slice(0, want)
}

const fmt = (v, dim) => {
  if (!Number.isFinite(v)) return '—'
  if (dim.rate) return `${Math.round(v * 100)}%`
  return v >= 10 ? v.toFixed(0) : v.toFixed(1)
}

/** 人读的一页剖面：标尺在前，量级在后。 */
export function renderStyleProfile(profile) {
  const lines = []
  const over = profile.overall
  lines.push(`## 文风剖面${profile.label ? ` · ${profile.label}` : ''}`, '')
  lines.push(
    `${profile.words.toLocaleString('zh-CN')} 字 / ${profile.paragraphs.toLocaleString('zh-CN')} 段` +
      (profile.chapters ? ` / 切出 ${profile.chapters} 章，量了 ${profile.measuredChapters} 章` : '（没找到章节标记，只有整体值）') +
      (profile.genre ? `\n题材：${profile.genre}` : '') +
      (profile.source ? `\n来源：\`${profile.source}\`` : ''),
  )
  lines.push('')
  lines.push(
    '> 这是一本**具体的书**的区间，不是"好文笔"的区间。换题材会立刻全错：' +
      '玄幻的段均 1.4 句、句均 28 字，套进都市对话文，每一章都会被判跑出区间。',
  )
  lines.push('')
  if (profile.gates.length) {
    lines.push('### 标尺（这本书自己每章都稳，可以当硬约束）', '')
    lines.push('| 维度 | 常态区间 p10–p90 | 中位 | 相对幅度 |')
    lines.push('| --- | --- | --- | --- |')
    for (const key of profile.gates) {
      const dim = STYLE_DIMS.find((d) => d.key === key)
      const b = profile.band[key]
      const unit = dim.unit && dim.unit !== '%' ? ` ${dim.unit}` : ''
      lines.push(
        `| ${dim.label} | ${fmt(b.p10, dim)}${unit} – ${fmt(b.p90, dim)}${unit} | ${fmt(b.p50, dim)} | ${Math.round(b.spread * 100)}% |`,
      )
    }
    lines.push('')
    lines.push('> 判据是「这本书自己逐章的相对幅度 ≤ ' + Math.round(profile.maxSpread * 100) + '%」。幅度大的维度一律不进标尺——')
    lines.push('> 它们在这本书里本来就能差一倍，拿来当门禁只会天天误报。')
  } else {
    lines.push('### 没有可用的标尺', '')
    lines.push('章节太少（< 8 章）或者这本书每章波动太大，量不出稳定区间。只有整体值，不给判定。')
  }
  lines.push('')
  lines.push('### 量级（不参与判定，只用来说明这本书长什么样）', '')
  const looseDims = STYLE_DIMS.filter((d) => !profile.gates.includes(d.key))
  for (const dim of looseDims) {
    const b = profile.band[dim.key]
    const v = over[dim.key]
    lines.push(
      `- ${dim.label}：${fmt(v, dim)}${dim.unit && dim.unit !== '%' ? ` ${dim.unit}` : ''}` + (b ? `（逐章 ${fmt(b.p10, dim)}–${fmt(b.p90, dim)}）` : ''),
    )
  }
  if (over.台词均长) lines.push(`- 台词均长：${over.台词均长.toFixed(1)} 字，每千字 ${over.台词每千字.toFixed(1)} 条`)
  return lines.join('\n')
}

/** 把标尺翻成写作用的话。上下文包里用这一段，不用整页剖面。 */
export function styleRules(profile, opts = {}) {
  if (!profile || !profile.gates || !profile.gates.length) return []
  const rows = []
  const band = profile.band
  const pct = (v) => Math.round(v * 100)
  for (const key of profile.gates) {
    const b = band[key]
    if (!b) continue
    switch (key) {
      case '句均':
        rows.push(`句子长度 ${b.p10.toFixed(0)}–${b.p90.toFixed(0)} 字（中位 ${b.p50.toFixed(0)}）：长句是常态，不要把句子剁成短句`)
        break
      case '长句率':
        rows.push(`${pct(b.p10)}%–${pct(b.p90)}% 的句子在 30 字以上`)
        break
      case '短句率':
        rows.push(`${pct(b.p10)}%–${pct(b.p90)}% 的句子在 8 字以内（用来砸节奏，不是常态）`)
        break
      case '段中位':
        rows.push(`段长中位 ${b.p10.toFixed(0)}–${b.p90.toFixed(0)} 字`)
        break
      case '段均句数':
        rows.push(`每段 ${b.p10.toFixed(1)}–${b.p90.toFixed(1)} 句；不要整章一句一段`)
        break
      case '逗号':
        rows.push(`每千字 ${b.p10.toFixed(0)}–${b.p90.toFixed(0)} 个逗号：长句靠逗号串起来，不要用句号切碎`)
        break
      case '的字':
        rows.push(`每千字 ${b.p10.toFixed(0)}–${b.p90.toFixed(0)} 个「的」`)
        break
      case '对话比':
        rows.push(`对话占 ${pct(b.p10)}%–${pct(b.p90)}%`)
        break
      default:
        rows.push(`${key} ${fmt(b.p10, STYLE_DIMS.find((d) => d.key === key))}–${fmt(b.p90, STYLE_DIMS.find((d) => d.key === key))}`)
    }
  }
  if (opts.max) return rows.slice(0, opts.max)
  return rows
}

/**
 * 一章贴合度：逐维和标尺比。
 *
 * 返回的 bad 只数**标尺维度**越界；量级维度（对话比不稳的书）不参与。
 * 章太小（< 400 字）直接返回 null——短样本的比率不可比。
 */
export function styleFit(profile, text) {
  if (!profile || !profile.gates || !profile.gates.length) return null
  const m = measureStyle(text)
  if (!m || m.words < 400) return null
  const dims = []
  for (const key of profile.gates) {
    const b = profile.band[key]
    const dim = STYLE_DIMS.find((d) => d.key === key)
    if (!b || !dim) continue
    const value = m[key]
    if (!Number.isFinite(value)) continue
    const ok = value >= b.p10 && value <= b.p90
    dims.push({ key, label: dim.label, value, lo: b.p10, hi: b.p90, ok, dim })
  }
  const bad = dims.filter((d) => !d.ok)
  return { words: m.words, dims, bad, ok: bad.length === 0 }
}

/** 一行摘要，给体检和上下文用。 */
export function styleFitLine(fit) {
  if (!fit) return ''
  if (!fit.bad.length) return `贴合 ${fit.dims.length} 项标尺`
  return `${fit.bad.length}/${fit.dims.length} 项跑出区间：${fit.bad.slice(0, 3).map((d) => `${d.label} ${fmt(d.value, d.dim)}（应 ${fmt(d.lo, d.dim)}–${fmt(d.hi, d.dim)}）`).join('、')}`
}

/** 高频四字串：这本书反复用的说法。只报次数，不当作好坏。 */
export function styleNgrams(text, opts = {}) {
  const n = Math.max(2, Number(opts.n) || 4)
  const chunk = String(text || '').slice(0, Number(opts.maxChars) || 300000)
  const words = countWords(chunk) || 1
  const minCount = Math.max(4, Math.round(words / 12000))
  return repeatedNgrams([chunk], n, minCount).slice(0, Number(opts.limit) || 12)
}

/**
 * 从存档里读回来的剖面要过一遍：novel.json 是用户可以直接手改的，
 * 一个坏掉的数字进来，后面每一次 styleFit 都会算出垃圾。
 */
export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null
  const overall = raw.overall && typeof raw.overall === 'object' ? raw.overall : null
  if (!overall || !Number.isFinite(Number(overall.words))) return null
  const band = {}
  for (const [key, v] of Object.entries(raw.band || {})) {
    if (!v || !Number.isFinite(Number(v.p10))) continue
    band[key] = {
      p10: Number(v.p10),
      p50: Number(v.p50) || 0,
      p90: Number(v.p90) || 0,
      spread: Number(v.spread) || 0,
      n: Number(v.n) || 0,
    }
  }
  return {
    label: String(raw.label || ''),
    source: String(raw.source || ''),
    genre: String(raw.genre || ''),
    chars: Number(raw.chars) || 0,
    words: Number(overall.words) || 0,
    paragraphs: Number(raw.paragraphs) || 0,
    chapters: Number(raw.chapters) || 0,
    measuredChapters: Number(raw.measuredChapters) || 0,
    maxSpread: Number(raw.maxSpread) || 0.8,
    overall,
    band,
    gates: (Array.isArray(raw.gates) ? raw.gates : []).map(String).filter((k) => band[k]).slice(0, 12),
    loose: Array.isArray(raw.loose) ? raw.loose.map(String) : [],
    // 合成标尺（熔炉那类按权重拼出来的区间）：保留标记，用于"别拿它当实测尺子"的判断
    synthesized: raw.synthesized === true,
    sample: String(raw.sample || '').slice(0, 2000),
    sampleFrom: String(raw.sampleFrom || ''),
    at: String(raw.at || ''),
  }
}
