/**
 * 人物声音：人设卡上的「说话方式」怎么写、怎么核对、怎么随剧情变。
 *
 * 为什么要把"说话方式"从一段自由文本压成结构化字段：
 *   自由文本能表达，但不能核对。写到第 60 章，没人能回答"他还是那个说话的人吗"。
 *   结构化之后，每一项都对应一个可测的量，于是"人设漂移"从文学判断变成一次比对。
 *
 * 但也不是所有项都能测，所以每栏都标了 check：
 *   measured = 从正文里实测，和卡上声明对不上会报
 *   read     = 只当写作指令用，不机检（宁可明说测不了，也不假装测）
 *
 * 长度档的边界是实测定出来的（四本书 + 人类短篇，约 2900 条台词）：
 *   中文台词中位数 5 字，1–4 字占 46%，p90 = 17。
 *   库里人物的台词均长落在 5.8（小深）到 17.6（钱老板）之间。
 * 所以三档的分界不是"感觉"，是分布。
 *
 * 有一条实测结论必须写在最前面，它决定了本模块**不做什么**：
 * 句均分不开人。王五 10.7±1.7 与赵六 9.8±1.2（差 0.9 落在噪声里），
 * 人类语料《某短篇》里某甲和店家只差 1.6 字。所以这里**没有**"全员同声检测器"。
 * 真正分得开的是**签名**：苓 45% 的台词带省略号、41% 没说完；钱七 12% / 13%。
 * 于是判据从"你们说得一样长"换成"你们的签名完全重合"——要求七维同时重合才报。
 */

import { countWords, dialogueBySpeaker, paragraphs, splitSentences } from './text.js'

/**
 * 台词长度档。
 * mean / shortRate 是双信号：只有**两个都**越界才报。
 * 单信号在真实书稿上误报太多——一个人的台词均长会被场景拉着走（钱七在 40 章里从 4.7 到 14.7）。
 */
export const LENGTH_LEVELS = {
  short: { label: '短', mean: [0, 9], shortRate: [0.3, 1], hint: '惜字如金：一句话三五字，能点头就不开口' },
  medium: { label: '中', mean: [6, 16], shortRate: [0.12, 0.55], hint: '正常：一句话十来个字，说完一件事' },
  long: { label: '长', mean: [12, 99], shortRate: [0, 0.35], hint: '话多：一口气铺一段，爱解释、爱举例' },
  varies: { label: '长短交替', mean: [5, 30], shortRate: null, hint: '忽长忽短：短句砸人，长句铺开' },
}

/**
 * 签名标记：他说话时反复出现、别人没有的东西。
 *
 * 选这十种的唯一标准是**可数**：一行正则就能判，不需要理解语义。
 * 这也是把它们写进人设卡的意义——"性格内向"没法核对，"十句里有四句没说完"可以。
 */
export const MARKS = {
  省略: { label: '省略号', test: (l) => /…|\.{3}/.test(l) },
  没说完: { label: '话没说完', test: (l) => /[，,、—…]+$/.test(l) },
  反问: { label: '反问', test: (l) => /[？?]/.test(l) },
  感叹: { label: '感叹', test: (l) => /[！!]/.test(l) },
  语气词: { label: '语气词', test: (l) => /[吗呢吧啊呀嘛哦嗯唉诶欸]/.test(l) },
  敬语: { label: '敬语', test: (l) => /(您|劳驾|先生|大人|阁下|姑娘|少爷|夫人)/.test(l) },
  夹西文: { label: '夹西文', test: (l) => /[A-Za-z]{2,}/.test(l) },
  数字: { label: '带数字', test: (l) => /\d|[一二三四五六七八九十百千万]+(块|元|万|千|百|天|年)/.test(l) },
  文言: { label: '文白夹杂', test: (l) => /(矣|焉|哉|吾|汝|岂|之谓|者也|乃敢|莫要)/.test(l) },
  叠词: { label: '叠词', test: (l) => /([\u4e00-\u9fff])\1/.test(l) },
}

/** 人设卡「说话方式」的七栏。check 说明这一栏能不能机检。 */
export const SPEECH_FIELDS = [
  { key: 'length', label: '台词长度', check: 'measured', hint: '短 / 中 / 长 / 长短交替（取值见 LENGTH_LEVELS）' },
  { key: 'marks', label: '签名标记', check: 'measured', hint: `1–3 个可数特征：${Object.keys(MARKS).join(' / ')}` },
  { key: 'address', label: '称呼', check: 'measured', hint: '他把谁叫成什么，如 [{to:"李四",as:"师兄"}]' },
  { key: 'evade', label: '不想答时', check: 'read', hint: '反问 / 沉默 / 装傻 / 讽刺 / 换话题 / 说一句废话' },
  { key: 'pressed', label: '被逼到墙角', check: 'read', hint: '急了骂人 / 冷下来 / 笑 / 重复同一句 / 压低声' },
  { key: 'tell', label: '说谎的破绽', check: 'read', hint: '手上的小动作，或者一句口头禅忽然变调' },
  { key: 'register', label: '用词层次', check: 'read', hint: '文白 / 粗俗 / 术语 / 方言 / 孩子气' },
]

const SPEECH_KEYS = SPEECH_FIELDS.map((f) => f.key)

const asList = (value) => {
  if (value == null) return []
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean)
  return String(value)
    .split(/[,，、;；\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/** 称呼表：接受 [{to, as}] / {"李四":"师兄"} / "李四→师兄" 三种写法。 */
function normAddress(value) {
  if (!value) return []
  const rows = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        const hit = item.split(/→|->|=|：|:/)
        if (hit.length >= 2) rows.push({ to: hit[0].trim(), as: hit.slice(1).join(':').trim() })
        continue
      }
      if (item && item.to && item.as) rows.push({ to: String(item.to).trim(), as: String(item.as).trim() })
    }
  } else if (typeof value === 'object') {
    for (const [to, as] of Object.entries(value)) rows.push({ to: String(to).trim(), as: String(as).trim() })
  } else {
    for (const item of String(value).split(/[,，;；\n]/)) {
      const hit = item.split(/→|->|=|：|:/)
      if (hit.length >= 2) rows.push({ to: hit[0].trim(), as: hit.slice(1).join(':').trim() })
    }
  }
  return rows.filter((r) => r.to && r.as)
}

export function normalizeSpeech(raw) {
  const out = {}
  for (const key of SPEECH_KEYS) out[key] = key === 'address' ? [] : key === 'marks' ? [] : ''
  if (!raw) return out
  if (typeof raw === 'string') {
    // 整段字符串也收：写成一长句的自由文本放进 length 没意义，所以整段进 register
    out.register = raw.trim()
    return out
  }
  const length = String(raw.length || '').toLowerCase()
  out.length = LENGTH_LEVELS[length] ? length : ''
  out.marks = asList(raw.marks).filter((m) => MARKS[m] || MARKS[m.trim()])
  out.address = normAddress(raw.address)
  for (const key of ['evade', 'pressed', 'tell', 'register']) out[key] = String(raw[key] || '')
  return out
}

/**
 * 声音阶段：{from, note, speech}。from 是"从第几章起变"，speech 只写变了的项。
 *
 * **from 必须是一个真正的章号。** 这里以前写的是：
 *     const from = Math.max(1, Number(raw.from) || 0)
 *     if (!from) continue
 * ——`Math.max(1, 0)` 永远是 1，所以那行 `if (!from) continue` 是**死代码**，
 * 「三十」/漏写 / null 全都变成"第 1 章起"：一条本该在第 30 章才生效的人设变化，
 * 从第一章就开始用，而且没有任何提示。人设漂移里最难查的一种不是"写偏了"，
 * 是"声明的和实际生效的不是一回事"，而后者全靠这一行挡。
 *
 * 现在的口径：
 *   - 合法章号（正整数，`30` / `'30'` / `'第30章'`）→ 照旧，按 from 升序；
 *   - 非法或缺失 → 这一条**不生效**（应用路径一律跳过），但**留在数组里**，
 *     标 `invalid: true`、`from: 0`，原文放 `fromRaw`。
 *
 * 为什么留着而不是直接丢掉：store 的 normalizeProject 会把这个函数的返回值写回项目，
 * 丢掉等于下次存盘就把作者写的那条永久删了——记录被删比"没生效"更坏，因为他连
 * 自己写过什么都不知道了。留下的代价是别处可能读到 from:0（面板会显示「第0章起」），
 * 那是个只有数据本来就坏时才会出现的显示问题；而 stageLines / speechLines /
 * voiceReport 都会把它点名说出来，人一眼能对上。
 */
export function normalizeStages(list) {
  const rows = []
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw) continue
    // 已经标记过一轮的（store 读盘时会再归一化一次）沿用上一轮留下的原文，
    // 否则「三十」会被洗成「0」，第二次加载就连"当初写的是什么"都报不出来了。
    const fromRaw = raw.fromRaw != null && String(raw.fromRaw).trim() ? String(raw.fromRaw).trim() : raw.from == null ? '' : String(raw.from).trim()
    const speech = raw.speech && typeof raw.speech === 'object' ? raw.speech : {}
    const from = CHAPTER_FROM(fromRaw)
    if (!from) {
      rows.push({ from: 0, invalid: true, fromRaw, note: String(raw.note || ''), speech: renameSpeech(speech) })
      continue
    }
    rows.push({ from, note: String(raw.note || ''), speech: renameSpeech(speech) })
  }
  // 有效的按章号升序；invalid 的一律排到最后——它们不生效，排在最前面会让
  // `voiceStages[0].from` 这类只读展示印出"第 0 章起"，看着像另一个 bug。
  return rows.sort((a, b) => (a.invalid ? 1 : 0) - (b.invalid ? 1 : 0) || a.from - b.from)
}

/** 声音阶段的 from 解析：`30` / `'30'` / `'第30章'` 认，其它一律 0（=不生效）。 */
function CHAPTER_FROM(v) {
  if (v == null || v === '') return 0
  const direct = Number(v)
  if (Number.isFinite(direct)) return Number.isSafeInteger(direct) && direct > 0 ? direct : 0
  const m = /^(?:第\s*)?([0-9]+)\s*章?$/.exec(String(v).trim())
  if (!m) return 0
  const n = Number(m[1])
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

/** patch 里允许直接写 length/marks/address/...，不必套一层 speech。 */
function renameSpeech(raw) {
  const out = {}
  for (const key of SPEECH_KEYS) if (raw[key] != null) out[key] = raw[key]
  return out
}

/**
 * 解析这个人在某一章的声音。
 *
 * 合并顺序：基础 speech → 每个 from ≤ chapterNo 的阶段依次覆盖。
 * 没给 chapterNo 时**不合并任何阶段**，只返回基础值——不然查全书时会把最后一阶段
 * 当成"他一贯的说话方式"，反而看不清演变。
 */
export function resolveVoice(character, chapterNo = 0) {
  const base = normalizeSpeech(character && character.speech)
  const stages = normalizeStages(character && character.voiceStages)
  const applied = []
  const merged = { ...base, address: [...base.address], marks: [...base.marks] }
  if (chapterNo) {
    for (const stage of stages) {
      // invalid 的一律不参与合并：它的 from 不是章号，原来会被当成"第 1 章起"
      // 直接生效（见 normalizeStages 的长注释）。
      if (stage.invalid) continue
      if (stage.from > chapterNo) continue
      const patch = stage.speech
      for (const key of ['length', 'evade', 'pressed', 'tell', 'register']) {
        if (patch[key] != null) merged[key] = String(patch[key])
      }
      if (patch.marks != null) merged.marks = asList(patch.marks)
      if (patch.address != null) merged.address = normAddress(patch.address)
      applied.push(stage)
    }
  }
  const current = applied.length ? applied[applied.length - 1] : null
  return { speech: merged, base, stages, applied, current }
}

/** 这一章该把哪些项写进上下文（只写有内容的）。 */
export function speechLines(character, chapterNo = 0) {
  const { speech, current, stages } = resolveVoice(character, chapterNo)
  const rows = []
  if (speech.register) rows.push(`- 用词：${speech.register}`)
  if (speech.length && LENGTH_LEVELS[speech.length]) {
    const lv = LENGTH_LEVELS[speech.length]
    const band = speech.length === 'varies' ? '' : `（目标句均 ${lv.mean[0]}–${lv.mean[1]} 字）`
    rows.push(`- 台词长度：${lv.label}${band}`)
  }
  if (speech.marks.length) {
    rows.push(`- 签名（这一章每样至少出现一次）：${speech.marks.map((m) => (MARKS[m] ? MARKS[m].label : m)).join('、')}`)
  }
  if (speech.address.length) {
    rows.push(`- 称呼：${speech.address.map((a) => `${a.to}→「${a.as}」`).join('；')}`)
  }
  if (speech.evade) rows.push(`- 不想答时：${speech.evade}`)
  if (speech.pressed) rows.push(`- 被逼到墙角：${speech.pressed}`)
  if (speech.tell) rows.push(`- 说谎的破绽：${speech.tell}`)
  if (current && current.from > 1) {
    const changed = []
    for (const key of ['length', 'evade', 'pressed', 'tell', 'register']) {
      if (current.speech[key] != null) changed.push(`${speechLabel(key)}→${speechValue(key, current.speech[key])}`)
    }
    if (current.speech.marks) changed.push(`签名→${asList(current.speech.marks).join('、')}`)
    rows.push(`- 声音阶段：第${current.from}章起${current.note ? `（${current.note}）` : ''}${changed.length ? `：${changed.join('；')}` : ''}`)
  }
  // 有一条 from 不是章号的人设阶段：它没有生效，这一节用的是基础值。
  // 不写这一行的话，作者（和模型）永远不知道"第 30 章起他会变冷"这件事没落地。
  //
  // 只在真正写某一章时（chapterNo > 0）提：设定集/面板那边读的是 speechLines(c, 0)，
  // 而 stageLines 已经会把这一条完整报出来——两处都报等于同一件事说两遍。
  if (chapterNo && (stages || []).some((s) => s.invalid)) {
    rows.push('- ⚠ 人设卡上有一条声音阶段的 from 不是章号（那条没有生效），这一节用的是基础值——在 novel_bible 里把 from 改成章号（如 30）再保存。')
  }
  return rows
}

function speechLabel(key) {
  const hit = SPEECH_FIELDS.find((f) => f.key === key)
  return hit ? hit.label : key
}

/** 一栏的显示值：length 是枚举（short/medium/long），其余是自由文本。 */
function speechValue(key, value) {
  if (key === 'length' && LENGTH_LEVELS[value]) return LENGTH_LEVELS[value].label
  return value
}

/** 全书视角的声音阶段列表（人读的设定集用）。 */
export function stageLines(character) {
  const stages = normalizeStages(character && character.voiceStages)
  const lines = stages
    .filter((stage) => !stage.invalid)
    .map((stage) => {
      const bits = []
      for (const key of ['length', 'evade', 'pressed', 'tell', 'register']) {
        if (stage.speech[key] != null) bits.push(`${speechLabel(key)}→${speechValue(key, stage.speech[key])}`)
      }
      if (stage.speech.marks != null) bits.push(`签名→${asList(stage.speech.marks).join('、')}`)
      if (stage.speech.address != null) {
        bits.push(`称呼→${normAddress(stage.speech.address).map((a) => `${a.to}「${a.as}」`).join('、')}`)
      }
      return `声音阶段：第${stage.from}章起${stage.note ? `（${stage.note}）` : ''}${bits.length ? `：${bits.join('；')}` : ''}`
    })
  // 非法 from 的那几条要报出来：它们**没有生效**。不报的话，作者以为人设从第 30 章起
  // 变了，实际从头到尾都是基础值——"静默不生效"和"静默生效"一样坏。
  for (const bad of stages.filter((stage) => stage.invalid)) {
    lines.push(
      `⚠ 声音阶段里有一条的 from 写的是「${bad.fromRaw || '（没写）'}」：看不出从第几章起，这条**没有生效**——改成章号（如 from: 30）再保存。`,
    )
  }
  return lines
}

/** 缺了哪几栏。important=false 的人不查。 */
export function speechGaps(character) {
  const { speech } = resolveVoice(character, 0)
  const gaps = []
  if (!speech.length) gaps.push('length（台词长度）')
  if (!speech.marks.length) gaps.push('marks（签名标记）')
  if (!speech.evade) gaps.push('evade（不想答时）')
  if (!((character && character.tics) || []).length) gaps.push('tics（口头禅）')
  if (!((character && character.taboo) || []).length) gaps.push('taboo（绝不说）')
  return gaps
}

/**
 * 说话指纹：把一组台词压成可比的数字。
 *
 * 七个维度是按"实测能不能分开人"筛过的：
 *   句均、短句率、没说完率、省略号率、问句率、语气词率、分句长度。
 * 句均单独用不成立（见文件头），所以永远和其他六维一起看。
 */
export function speechPrint(lines) {
  const list = (Array.isArray(lines) ? lines : []).map((l) => String(l || '').trim()).filter(Boolean)
  const n = list.length
  if (!n) return null
  const lens = list.map((l) => countWords(l))
  const mean = lens.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / n)
  const sorted = [...lens].sort((a, b) => a - b)
  const rate = (f) => list.filter(f).length / n
  const clauseMean =
    list.reduce((acc, line) => {
      const parts = line.split(/[，,。！？；、…—]+/).filter((x) => x.trim())
      return acc + (parts.length ? parts.reduce((q, x) => q + countWords(x), 0) / parts.length : 0)
    }, 0) / n
  const marks = {}
  for (const [key, def] of Object.entries(MARKS)) marks[key] = rate(def.test)
  return {
    n,
    mean,
    sd,
    median: sorted[Math.floor(n / 2)],
    max: sorted[n - 1],
    se: sd / Math.sqrt(n),
    shortRate: rate((l) => countWords(l) <= 4),
    longRate: rate((l) => countWords(l) >= 17),
    stubRate: marks['没说完'],
    ellipRate: marks['省略'],
    qRate: marks['反问'],
    exclaimRate: marks['感叹'],
    particleRate: marks['语气词'],
    clauseMean,
    marks,
  }
}

/** 声明的长度档与实测是否对得上（双信号都越界才报）。 */
export function checkLength(print, declared) {
  const level = LENGTH_LEVELS[declared]
  if (!level || !print) return null
  if (print.n < 8) return null
  const inMean = print.mean >= level.mean[0] && print.mean <= level.mean[1]
  const inShort = level.shortRate == null ? true : print.shortRate >= level.shortRate[0] && print.shortRate <= level.shortRate[1]
  if (inMean || inShort) return null
  return {
    code: 'length-mismatch',
    message: `卡上写「${level.label}」（句均 ${level.mean[0]}–${level.mean[1]} 字），实测 ${print.n} 句台词句均 ${print.mean.toFixed(1)} 字、${Math.round(print.shortRate * 100)}% 在 4 字以内`,
  }
}

/** 声明了签名，实测一次都没有（样本够才判）。 */
export function checkMarks(print, declared) {
  if (!print || print.n < 8) return []
  const issues = []
  for (const mark of declared || []) {
    const def = MARKS[mark]
    if (!def) continue
    const hit = print.marks[mark] || 0
    if (hit === 0) {
      issues.push({ code: 'mark-unused', message: `签名「${def.label}」写进了卡，${print.n} 句台词里一次都没出现` })
    }
  }
  return issues
}

/** 称呼：写了但一次没用过（样本够才判）。 */
export function checkAddress(lines, address) {
  const joined = (Array.isArray(lines) ? lines : []).join('\n')
  if (!joined || joined.length < 80) return []
  const issues = []
  for (const row of address || []) {
    if (!joined.includes(row.as)) {
      issues.push({ code: 'address-unused', message: `称呼表里写了叫 ${row.to}「${row.as}」，他的台词里一次都没用过` })
    }
  }
  return issues
}

/**
 * 两个人在七维上完全重合。
 *
 * 这不是"同声判据"——人类写的两个人也可能落在同一档（实测《某短篇》里就差 1.6 字）。
 * 它的用途是**提问**：七个维度同时重合，值得你看一眼他们是不是真的两个人。
 */
export function pairOverlap(a, b) {
  if (!a || !b) return null
  if (a.n < 8 || b.n < 8) return null
  const close = (x, y, tol) => Math.abs(x - y) <= tol
  const dims = {
    '句均': close(a.mean, b.mean, 2.5),
    '短句率': close(a.shortRate, b.shortRate, 0.15),
    '没说完率': close(a.stubRate, b.stubRate, 0.12),
    '省略号率': close(a.ellipRate, b.ellipRate, 0.12),
    '问句率': close(a.qRate, b.qRate, 0.15),
    '语气词率': close(a.particleRate, b.particleRate, 0.15),
    '分句长': close(a.clauseMean, b.clauseMean, 1.2),
  }
  const same = Object.values(dims).filter(Boolean).length
  return { same, total: Object.keys(dims).length, dims }
}

/**
 * 声音阶段是否真的落到了纸上。
 *
 * 两侧各要 10 句以上才判：阶段之间的差异在真实书稿里是"均值挪一两个字"，
 * 样本不够时这个差值和噪声分不开。
 */
export function checkStages(character, buckets) {
  const stages = normalizeStages(character && character.voiceStages).filter((s) => !s.invalid)
  if (!stages.length || !buckets || buckets.length < 2) return []
  const issues = []
  for (let i = 1; i < buckets.length; i += 1) {
    const prev = buckets[i - 1]
    const cur = buckets[i]
    if (!prev.print || !cur.print) continue
    if (prev.print.n < 10 || cur.print.n < 10) continue
    const declared = cur.stage && cur.stage.speech ? cur.stage.speech : {}
    const changedLength = declared.length && declared.length !== (prev.stage && prev.stage.speech ? prev.stage.speech.length : null)
    if (!changedLength) continue
    const before = prev.print
    const after = cur.print
    const moved = Math.abs(after.mean - before.mean) + Math.abs(after.shortRate - before.shortRate) * 20
    if (moved < 2.5) {
      issues.push({
        code: 'stage-flat',
        message: `第${cur.from}章起声明了声音变化（${LENGTH_LEVELS[declared.length] ? LENGTH_LEVELS[declared.length].label : declared.length}），实测没变：第${prev.from}章起 ${before.n} 句句均 ${before.mean.toFixed(1)} 字、${Math.round(before.shortRate * 100)}% 短句 → 第${cur.from}章起 ${after.n} 句 ${after.mean.toFixed(1)} 字、${Math.round(after.shortRate * 100)}% 短句`,
      })
    }
  }
  return issues
}

/**
 * 这个人"有没有台词"的旁证（只判有没有，不判是谁的）。
 *
 * 为什么需要它：`dialogueBySpeaker` 只返回**每人够 3 句**的行（阈值在 text.js，
 * 是给"句均"用的——1–2 句算不出稳定均值，那个过滤本身是对的）。于是"说了两句"和
 * "一句没说"在它眼里是同一件事：都不在 rows 里。可报告里这两句话的意思完全不同
 * （"他人设就是这样" vs "他的名字从没紧挨着言说动词"），混成一句就是误报。
 *
 * 判据故意宽松：名字后面 4 个字以内出现言说动词，或者名字紧跟在收引号之后。
 * 宽松的方向是安全的——多认一个人只是"样本太少、不判"，不会编出数据；
 * 反过来（把说过话的人判成"一句都没有"）才是这条 bug 原本的样子。
 * 言说动词表和 text.js 的 SPEECH_TAIL_RE 同一路（那边没导出，这里只做旁证，
 * 不做归属计数，所以不需要与它逐字对齐）。
 */
const SPEECH_VERBS = [
  '说',
  '道',
  '问',
  '答',
  '喊',
  '叫',
  '嘟囔',
  '嘀咕',
  '念叨',
  '开口',
  '应',
  '骂',
  '嚷',
  '吼',
  '补充',
  '插嘴',
  '接话',
  '回话',
  '解释',
  '提醒',
  '宣布',
  '低声',
  '沉声',
  '轻声',
  '笑道',
  '冷哼一声',
]

function hasSpeechEvidence(text, name) {
  const s = String(text || '')
  if (!s || !name) return false
  let from = 0
  for (;;) {
    const i = s.indexOf(name, from)
    if (i < 0) return false
    const tail = s.slice(i + name.length, i + name.length + 4).replace(/^[，,。：:、；;！？…—\s]+/, '')
    if (SPEECH_VERBS.some((verb) => tail.startsWith(verb))) return true
    // 后置写法：「……」王五说。/ 名字紧跟收引号
    if (/[”」』"]/.test(s.slice(Math.max(0, i - 2), i))) return true
    from = i + name.length
  }
}

/**
 * 全书声音体检。
 *
 * chapters: [{ no, text }]，按章号升序。
 */
export function voiceReport(project, chapters = []) {
  const people = (project.characters || []).filter((c) => c && c.name)
  const names = people.map((c) => c.name)
  const linesByChar = new Map()
  const chapterLines = []
  for (const ch of chapters) {
    if (!ch || !ch.text) continue
    const d = dialogueBySpeaker(ch.text, names)
    chapterLines.push({ no: ch.no, attributed: d.attributed, unattributed: d.unattributed, lines: d.lines })
    for (const row of d.rows) {
      if (!linesByChar.has(row.name)) linesByChar.set(row.name, [])
      const bag = linesByChar.get(row.name)
      for (const line of row.lines) bag.push({ no: ch.no, line })
    }
  }
  // ---- 全书再归属一次（D9 的核心）----
  //
  // `dialogueBySpeaker` 只返回**每章够 3 句**的人，而本函数是按章累加的：
  // 于是"一章说一两句"的人在每一章都被滤掉——表里 0 句、又被塞进「一句台词都没有」，
  // 而报告头按 attributed 算（实测：18 条认出 18 条，表里三个人全是 0）。
  // 同一份数据三个口径。按**全书**再归属一遍，阈值就落到全书总量上；
  // 顺带修好了"一人一句、散在二十章"的写法（那种人以前表里恒为 0）。
  //
  // 代价是整本书多扫一遍（连接后一次 dialogueSpans），换掉的是"表头和表身对不上"。
  const bookText = chapters
    .map((ch) => (ch && ch.text) || '')
    .filter(Boolean)
    .join('\n\n')
  const book = bookText ? dialogueBySpeaker(bookText, names) : { rows: [], lines: 0, attributed: 0, unattributed: 0 }
  const bookLines = new Map()
  for (const row of book.rows) bookLines.set(row.name, row.lines)
  const bookedLines = book.rows.reduce((n, row) => n + row.n, 0)
  // 被 3 句阈值滤掉的台词总数：>0 就说明确实有人说过话，只是太少。
  const thinLines = Math.max(0, book.attributed - bookedLines)

  const rows = []
  for (const person of people) {
    const bag = linesByChar.get(person.name) || []
    const chapterBag = bag.map((x) => x.line)
    // 指标一律用全书那一份（不受"每章 3 句"影响）；章节级那份只给阶段分桶用。
    const lines = bookLines.get(person.name) || chapterBag
    const print = speechPrint(lines)
    const { speech, stages, current } = resolveVoice(person, 0)
    const liveStages = stages.filter((s) => !s.invalid)
    const buckets = []
    if (liveStages.length) {
      const edges = [{ from: 1, stage: null }, ...liveStages.map((s) => ({ from: s.from, stage: s }))]
      for (let i = 0; i < edges.length; i += 1) {
        const from = edges[i].from
        const to = i + 1 < edges.length ? edges[i + 1].from : Number.POSITIVE_INFINITY
        const chunk = bag.filter((x) => x.no >= from && x.no < to).map((x) => x.line)
        if (!chunk.length) continue
        buckets.push({ from, stage: edges[i].stage, print: speechPrint(chunk) })
      }
    }
    const issues = []
    // 非法 from 的声音阶段：它没有生效（以前会静默变成"第 1 章起"）。
    for (const bad of stages.filter((s) => s.invalid)) {
      issues.push({
        code: 'stage-invalid',
        message: `声音阶段的 from 写的是「${bad.fromRaw || '（没写）'}」，看不出从第几章起，这条**没有生效**——改成一个章号（如 from: 30）再保存`,
      })
    }
    const lenIssue = checkLength(print, speech.length)
    if (lenIssue) issues.push(lenIssue)
    issues.push(...checkMarks(print, speech.marks))
    issues.push(...checkAddress(lines, speech.address))
    issues.push(...checkStages(person, buckets))
    // 有台词、但少到判不了：库里的指标表放不下（<3 句），正文里却有旁证。
    // 既不进指标表，也不进"一句台词都没有"——它俩是两件事。
    const thin = !lines.length && thinLines > 0 && hasSpeechEvidence(bookText, person.name)
    rows.push({
      name: person.name,
      role: person.role,
      important: person.important !== false,
      print,
      lines,
      speech,
      stages,
      current,
      buckets,
      issues,
      samples: lines.slice(0, 4),
      tics: person.tics || [],
      taboo: person.taboo || [],
      gaps: speechGaps(person),
      thin,
    })
  }
  // 两两重合：只对有样本的人算，避免把"没人说话的人"也算进去
  const speakable = rows.filter((r) => r.print && r.print.n >= 8)
  const pairs = []
  for (let i = 0; i < speakable.length; i += 1) {
    for (let j = i + 1; j < speakable.length; j += 1) {
      const ov = pairOverlap(speakable[i].print, speakable[j].print)
      if (ov && ov.same === ov.total) pairs.push({ a: speakable[i].name, b: speakable[j].name, ...ov })
    }
  }
  const totalLines = bookText ? book.lines : chapterLines.reduce((n, c) => n + c.lines, 0)
  const totalAttr = bookText ? book.attributed : chapterLines.reduce((n, c) => n + c.attributed, 0)
  return {
    rows,
    pairs,
    chapters: chapterLines,
    lines: totalLines,
    attributed: totalAttr,
    coverage: totalLines ? totalAttr / totalLines : 0,
    speaking: rows.filter((r) => r.print && r.print.n > 0).length,
    // 「没有台词」与「台词太少」分开：前者一句都没有，后者有 1–2 句、指标判不了。
    silent: rows.filter((r) => !r.thin && (!r.print || r.print.n === 0)),
    thin: rows.filter((r) => r.thin),
    thinLines,
  }
}

const pct = (x) => `${Math.round((x || 0) * 100)}%`

export function renderVoice(report, opts = {}) {
  const lines = []
  const limit = Math.max(1, Math.min(12, Number(opts.limit) || 6))
  lines.push('## 人物声音体检', '')
  lines.push(
    `台词 ${report.lines} 条，认出说话人 ${report.attributed} 条（${pct(report.coverage)}）——归属只认「名字 + 言说动词」的稳形态，认不出的一律计入未归属，不猜。`,
  )
  // 表头这句和表身必须同一口径：认出来的台词里有 ${thinLines} 条属于"说得太少、
  // 指标判不了"的人，那些人不进下面的表（也不进「一句台词都没有」）。
  // 以前表头按 attributed 算、表身按 rows 算，两边对不上，读的人只会觉得表格坏了。
  if (report.thinLines > 0) {
    lines.push(
      `> 其中 ${report.thinLines} 条属于台词不足 3 句的人：句均、签名率在这种样本上算出来是噪声，所以他们不在下表里，也不算「一句台词都没有」（单列在下面）。`,
    )
  }
  lines.push('')
  lines.push('| 人物 | 台词 | 句均 | 短句 | 没说完 | 省略号 | 问句 | 语气词 | 卡上长度 | 卡上签名 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  // 指标表里不放"台词不足 3 句"的人：给他们印一行 0，正是这条 bug 原来的样子
  // （表里 0 句、表头说认出了 5 条）。他们在下面单列，名字一个不少。
  const tableRows = report.rows.filter((r) => !r.thin)
  for (const row of tableRows.slice(0, limit)) {
    const p = row.print
    const declaredLen = row.speech.length && LENGTH_LEVELS[row.speech.length] ? LENGTH_LEVELS[row.speech.length].label : '—'
    lines.push(
      `| ${row.name} | ${p ? p.n : 0} | ${p ? p.mean.toFixed(1) : '—'} | ${p ? pct(p.shortRate) : '—'} | ${p ? pct(p.stubRate) : '—'} | ${p ? pct(p.ellipRate) : '—'} | ${p ? pct(p.qRate) : '—'} | ${p ? pct(p.particleRate) : '—'} | ${declaredLen} | ${row.speech.marks.join('、') || '—'} |`,
    )
  }
  if (tableRows.length > limit) lines.push('', `（还有 ${tableRows.length - limit} 人未列出）`)

  const withIssues = report.rows.filter((r) => r.issues.length)
  lines.push('')
  if (withIssues.length) {
    lines.push(`### 卡上和纸上对不上的（${withIssues.length} 人）`, '')
    for (const row of withIssues) {
      lines.push(`- **${row.name}**`)
      for (const issue of row.issues) lines.push(`  - ${issue.message}`)
    }
  } else {
    // 没有命中不等于"对得上"：先看有没有人真的被判过。
    // 旧版这里无条件写"对得上（样本不足 12 句的不判）"，
    // 而实测四本真书里够 15 句的人几乎是 0——等于每次都在零证据的情况下报绿。
    const judged = report.rows.filter((r) => r.print && r.print.n >= 8)
    lines.push(
      judged.length
        ? `卡上写的和纸上写的对得上（判了 ${judged.length} 人；台词认不出 8 句以上的不判）。`
        : '样本不足：全书没有一个人能被认出 8 句以上的台词（归属只认「名字 + 言说动词」的稳形态）。这一节**没有做任何判定**，不是"对得上"。',
    )
  }

  // 「有台词、但少到判不了」单列：这类人以前被算进下面那节「一句台词都没有」，
  // 而同一份报告的表头明明写着"认出说话人 N 条"——两句话互相打脸。
  const thin = report.thin || []
  if (thin.length) {
    lines.push('', `### 有台词、但少到判不了（${thin.length} 人）`, '')
    lines.push(thin.slice(0, 8).map((r) => r.name).join('、') + (thin.length > 8 ? ` …共 ${thin.length} 人` : ''))
    lines.push(
      '',
      `每人只有一两句（全书这类台词共 ${report.thinLines} 条）：句均、签名率、称呼都没法判（样本太少，差异和噪声分不开），所以不进上表。要判就让他们多说几句，或者用 \`novel_voice({ character: "名字" })\` 单看。`,
    )
  } else if (report.thinLines > 0) {
    // 有 1–2 句的台词，但那些名字没被认出来（归属只认「名字 + 言说动词」的稳形态）。
    // 不说这一句的话，这些台词会在"认出 18 条"和"表里加起来 17 条"之间凭空消失。
    lines.push('', `> 另有 ${report.thinLines} 条台词属于台词不足 3 句的人，但没落到具体某个人头上——它们既不在指标表里，也不算「一句台词都没有」。`)
  }

  const gapped = report.rows.filter((r) => r.important && r.gaps.length)
  if (gapped.length) {
    lines.push('', `### 人设卡还缺栏（${gapped.length} 人）`, '')
    for (const row of gapped) lines.push(`- ${row.name}：${row.gaps.join('、')}`)
    lines.push('', '缺栏的后果不是报错，是**没法核对**——没写的项，谁也不知道有没有写错。')
  }

  if (report.pairs.length) {
    lines.push('', `### 七维全重合（${report.pairs.length} 对）`, '')
    for (const p of report.pairs) {
      lines.push(
        `- ${p.a} 与 ${p.b}：句均 / 短句率 / 没说完率 / 省略号率 / 问句率 / 语气词率 / 分句长——七项全部落在同一档`,
      )
    }
    lines.push('', '这不是判决：人类写的两个人也可能落在同一档。但七维同时重合，值得看一眼他们是不是真的两个人。')
  }

  if (report.silent.length) {
    lines.push('', `### 登记了却一句台词都没有（${report.silent.length} 人）`, '')
    lines.push(report.silent.slice(0, 8).map((r) => r.name).join('、') + (report.silent.length > 8 ? ` …共 ${report.silent.length} 人` : ''))
    lines.push('', '要么他真的不说话（那也是一种人设），要么他的名字从没紧挨着言说动词出现过。')
  }
  return lines.join('\n')
}
