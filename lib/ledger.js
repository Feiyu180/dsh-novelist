/**
 * 四张台账 —— 百万字档的核心。
 *
 * 为什么不是"更长的提示词"：百万 token 的窗口里真正被用上的不到四分之一，
 * 关键信息落在中段时模型基本不看（U 形注意力）。所以百万字的第一原则是
 * **不试图让模型记住整本书**，而是把"世界现在是什么状态"记成四张可审计的台账，
 * 每一章只取这一章要用的那几片：
 *
 *   角色状态  who + at + 一句话          → 防"左臂受伤下一章双手持剑"
 *   道具/设定 items[] 持有者链 + 能力边界 → 防物品属性前后矛盾
 *   伏笔线索  project.threads（另一层）   → 防漏收、重复埋
 *   时间线    timeline[] at + when + order → 防时间倒流
 *
 * 单向写回：只有**定稿章**产生的条目才算数。这里不做"写的时候拦下来"，
 * 而是按章状态现算——草稿章写的事实永远待在隔离区，直到那一章变成 final。
 * 好处是只有一处真相（章状态），不会出现"台账说定稿、章还是草稿"的分裂。
 */

import { countWords, clip } from './text.js'

export const FACT_KINDS = ['state', 'knowledge', 'relation', 'item']

const KIND_LABEL = {
  state: '状态',
  knowledge: '知情',
  relation: '关系',
  item: '物件',
}

export function kindLabel(kind) {
  return KIND_LABEL[kind] || kind || '状态'
}

// ---------------------------------------------------------------------------
// 形状归一：写入口和读入口共用，避免两处解析不一致
// ---------------------------------------------------------------------------

/**
 * 台账三块各自能写哪些键。
 *
 * **这张表和下面三个 normalize* 是同一份契约，所以放在同一个文件里。** 以前它写在
 * index.js 的 NESTED_FIELDS 里，和归一逻辑隔着一个模块：往 normalizeFact 加一个
 * `until` 却忘了加表，那条就会在写入前被判成"不认识的字段"；反过来表里留着一个
 * 归一函数已经不读的键，它会静默地什么也不做。两种都是"回执说写进去了、其实没有"。
 *
 * 表里的 alias 是**归一函数真的认**的别名（`item`/`title` 之于 name、`who`/`owner`
 * 之于 holder、`note` 之于 text……）。别名的存在有代价：它们不进"字段：…"那句文档，
 * 但必须放行——判成非法等于打断一条现在能用的写法。
 *
 * 改任何一个 normalize*，同一处把表改了；不允许在别处另抄一份白名单。
 */
export const FACT_FIELDS = [
  { key: 'text', required: true, hint: '一句话（如 张三左腕的旧伤在雨天会疼）' },
  { key: 'who', hint: '涉及谁（留空会从 text 里自动认人）' },
  { key: 'at', hint: '第几章（省略=当前写作位置）' },
  { key: 'until', hint: '第几章失效（留空=一直有效）' },
  { key: 'kind', hint: 'state|knowledge|item|relation|timeline（默认 state）' },
  { key: 'keys', hint: '关键词（按人筛选用）' },
  // 这一块不只是"事实"：没写 text 的行会被路由到道具或时间线（见 index.js 的 applyLedgerPatch），
  // 所以道具/时间线两边的别名在这儿也得放行，否则 routes 得进去、闸先拦下来。
  // 只写 name 不写 text 的一条会被当成道具，note 是 text 的别名。
  { key: 'note', alias: true },
  { key: 'name', alias: true },
  { key: 'holder', alias: true },
  { key: 'bounds', alias: true },
  { key: 'item', alias: true },
  { key: 'title', alias: true },
  { key: 'owner', alias: true },
  { key: 'capability', alias: true },
  { key: 'rule', alias: true },
  { key: 'when', alias: true },
  { key: 'order', alias: true },
  { key: 'time', alias: true },
  { key: 'id', alias: true },
]

export const ITEM_FIELDS = [
  { key: 'name', required: true },
  { key: 'holder', hint: '从 at 章起谁拿着（不写=还没记；空字符串=丢失/销毁）' },
  { key: 'at', hint: '从第几章起' },
  { key: 'bounds', hint: '能力边界（能做什么、绝不能做什么）' },
  { key: 'note' },
  // normalizeItem 认这些别名（一件东西可能被叫 item/title，持有人可能被叫 who/owner）
  { key: 'item', alias: true },
  { key: 'title', alias: true },
  { key: 'who', alias: true },
  { key: 'owner', alias: true },
  { key: 'capability', alias: true },
  { key: 'rule', alias: true },
  { key: 'id', alias: true },
]

export const TIMELINE_FIELDS = [
  { key: 'when', required: true, hint: '正文内时间（如 第 41 天 清晨）' },
  { key: 'at', hint: '第几章' },
  { key: 'order', hint: '可比较的时序数（如 41，用来检测倒流）' },
  { key: 'note', hint: '离期限还剩几天' },
  // text / time 是 when 的别名（normalizeTimeline 真读它们）。
  // 这里**没有 name**：老表为了整齐给每张表都挂了 name，但 normalizeTimeline 从头到尾
  // 不读它——留着就是"收了、写了个空"。同理 id 只为了让人能把一条读出来的条目原样写回去。
  { key: 'text', alias: true },
  { key: 'time', alias: true },
  { key: 'id', alias: true },
]

function str(v) {
  return v == null ? '' : String(v).trim()
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/**
 * 时序数：`41` / `'41'` / `'第41天'` / `'41天'` / `'第 41 天'` / `'第41日'` 都认。
 *
 * 为什么不直接用 num()：order 这一栏的提示写的是「可比较的时序数（如 41）」，
 * 但正文里的说法是「第 41 天」——作者（和模型）照着正文写，很正常。
 * `Number('第41天')` 是 NaN，num() 就返回 0，于是这条锚**整条从倒流检查里消失**：
 * 下游 `.filter((t) => t.order > 0)` 把它踢掉，渲染里 `t.order ? … : ''` 也不显示，
 * 两头都不吭声。一本 40 章的书写了「第41天」之后，体检照样报"时间线没问题"。
 *
 * 解析不出来的（「入夜前」「三天后」）返回 0，但原文留在 orderRaw 上，
 * 由 ledgerConflicts 明确报出来——静默丢弃是同一个 bug 的另一半。
 *
 * 只在"整串就是一个数（可带第/单位）"时才认：不在一句话里抠数字。
 * 「三天后」抠出 3 是猜，猜错的 order 会和别的锚互相比较，比没有更坏。
 */
function orderNum(v) {
  if (v == null || v === '') return 0
  const direct = Number(v)
  if (Number.isFinite(direct)) return direct > 0 ? Math.round(direct) : 0
  const m = /^(?:第\s*)?([0-9]+(?:\.[0-9]+)?)\s*(?:天|日|年|月|周|号|章|夜)?$/.exec(String(v).trim())
  if (!m) return 0
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/**
 * 一条道具记录里的持有者：三种状态必须分开说。
 *
 *   state: 'unset'  这一栏**没写**（键都不在）——老书、或者这一章没打算换手
 *   state: 'lost'   写了空串 = 丢了 / 销毁了（契约见 ITEM_FIELDS 的 holder 一栏）
 *   state: 'held'   在某人手上
 *
 * 为什么不能用 `entry.holder || '未记'`：那个写法把"丢了"读成"没记"，上下文包里
 * 就变成「持有者 未记」——模型下一章很自然地给一把已经沉海三章的刀补一个主人。
 * 判据只能是"有没有这个键"（`holder === undefined` / hasOwnProperty），因为
 * normalizeItem 现在只在实际写了这一栏时才设键（见那里的长注释）。
 */
export function holderState(entry) {
  const has = Boolean(entry) && Object.prototype.hasOwnProperty.call(entry, 'holder') && entry.holder !== undefined
  if (!has) return { state: 'unset', who: '' }
  const who = str(entry.holder)
  return who ? { state: 'held', who } : { state: 'lost', who: '' }
}

/** 一处渲染里用的说法。三处渲染（切片 / 台账 / 前置对账）都从这里取，口径一致。 */
export function holderText(entry, opts = {}) {
  const h = holderState(entry)
  if (h.state === 'held') return h.who
  if (h.state === 'lost') return opts.short ? '已丢失' : '已丢失/已销毁'
  return '未记'
}

/**
 * 事实输入 → 台账条目。
 * 允许字符串（快写）和对象（带 who/kind/until）。字符串会从正文里认人：
 * 一句话里出现了哪个角色的名字，就记成 "who"，这样老书换新版本也能用。
 */
export function normalizeFact(raw, opts = {}) {
  const characters = opts.characters || []
  const at = num(opts.at)
  const source = typeof raw === 'string' ? { text: raw } : raw || {}
  const text = str(source.text || source.note || '')
  if (!text) return null
  const names = characters.map((c) => (typeof c === 'string' ? c : c && c.name)).filter(Boolean)
  let keys = Array.isArray(source.keys) ? source.keys.map(str).filter(Boolean) : []
  // who 优先取显式字段，其次取 keys 里的人名，最后从正文里认
  let who = str(source.who)
  if (!who) who = keys.find((k) => names.includes(k)) || ''
  if (!who) {
    const hit = names.find((n) => n.length >= 2 && text.includes(n))
    if (hit) who = hit
  }
  if (who && !keys.includes(who)) keys = [who, ...keys]
  const kind = FACT_KINDS.includes(str(source.kind)) ? str(source.kind) : 'state'
  return {
    text,
    at: num(source.at) || at,
    kind,
    keys,
    who,
    until: num(source.until),
  }
}

export function normalizeItem(raw, opts = {}) {
  const source = typeof raw === 'string' ? { name: raw } : raw || {}
  const name = str(source.name || source.item || source.title)
  if (!name) return null
  /**
   * holder：**"没记"和"记为空"要分开存**。
   *
   * 契约是"空字符串=丢失/销毁"（见 ITEM_FIELDS 的 holder 提示）。可这里以前无条件写
   * `holder: str(source.holder || source.who || source.owner)`，也就是不管写没写都存成
   * `''`——于是"没记主人"和"这一章丢了"在盘上长得一模一样，读的时候只能一律当"没记"，
   * 上下文包里就成了「持有者 未记」，模型下一章很自然地给一把已经沉海三章的刀补个主人。
   *
   * 现在的写法：没写这几个键就**不设 holder**（undefined / 键不在），写了空串才设成 ''。
   * 读的三处（renderSlice / renderLedger / buildForwardPack）统一走 holderState()，
   * 不会再有一处按 `|| '未记'` 猜。
   *
   * 老数据的坑，写在这里免得下次有人以为是新 bug：这个修复之前的版本每次存盘都会写
   * `holder: ''`，所以那些书里本来只是"没记"的道具，读出来是"已丢失/已销毁"。
   * 这是有意的取舍——空串在契约里就是这个意思。宁可让人看见一句"已丢失"再补一条换手，
   * 也不要让模型替一把沉海的刀编一个新主人。
   */
  const entry = {
    name,
    at: num(source.at) || num(opts.at),
    bounds: str(source.bounds || source.capability || source.rule),
    note: str(source.note),
  }
  // holder → who → owner 依次取；三者都没写才算"没记"（null 同"没写"，见上面老数据那段）
  const holderRaw = source.holder != null ? source.holder : source.who != null ? source.who : source.owner
  if (holderRaw != null) entry.holder = str(holderRaw)
  return entry
}

export function normalizeTimeline(raw, opts = {}) {
  const source = typeof raw === 'string' ? { when: raw } : raw || {}
  const when = str(source.when || source.text || source.time)
  if (!when) return null
  const rawOrder = source.order == null ? '' : str(source.order)
  const order = orderNum(rawOrder)
  return {
    when,
    at: num(source.at) || num(opts.at),
    order,
    note: str(source.note),
    // 解析不出来的原文要留住：order 变成 0 之后，这条锚就不参与倒流检查了，
    // 不留原文的话连"作者当初写的是什么"都无从报出来（见 ledgerConflicts 里 2b）。
    // 已经存过一轮的条目带着 orderRaw 回来（store 的 normalizeProject 会再归一化一次），
    // 这时优先用上一轮留下的原文，免得读一次就把「第41天」洗成「0」。
    orderRaw: order ? '' : str(source.orderRaw) || (rawOrder && !/^0+$/.test(rawOrder) ? rawOrder : ''),
  }
}

// ---------------------------------------------------------------------------
// 章状态：单向写回的唯一判据
// ---------------------------------------------------------------------------

export function chapterStatuses(project) {
  const map = new Map()
  for (const c of project.chapters || []) map.set(c.no, c.status)
  return map
}

export function maxFinalChapter(project) {
  let max = 0
  for (const c of project.chapters || []) {
    // 和 isCommitted 同一口径：revised 也算"已经稳定"的章。
    if ((c.status === 'final' || c.status === 'revised') && c.no > max) max = c.no
  }
  return max
}

/**
 * 一条 at 章产生的条目算不算"已入账"。
 *
 * `final` 和 `revised` 都算。`revised` 的语义是"过了一遍自检、改了毛病、等人确认"——
 * 它的正文已经稳定，事实可以往后文引用；只认 final 的话，一期自动修订跑下来
 * 整卷的事实全部关在隔离区，下一章的上下文包里一条都看不到，
 * 人物在第八章还记得的伤，第九章就没了。真正还没稳定的只有 `draft` 和 `planned`。
 *
 * 没有章卡（早期手记的事实）落在已入账区之内就算已入账，否则算未定稿——
 * 宁可多隔离，也不要把草稿当成既成事实喂进正文。
 */
export function isCommitted(statuses, at, finalMax) {
  if (!at) return false
  if (statuses.has(at)) {
    const s = statuses.get(at)
    return s === 'final' || s === 'revised'
  }
  return at <= finalMax
}

export function currentChapter(project) {
  let max = 0
  for (const c of project.chapters || []) {
    if (c.no > max && (c.words > 0 || c.status === 'final')) max = c.no
  }
  if (max) return max
  for (const c of project.chapters || []) max = Math.max(max, c.no || 0)
  return max
}

// ---------------------------------------------------------------------------
// 快照：写到第 N 章时，这四张台账"此刻"长什么样
// ---------------------------------------------------------------------------

function latestBy(list, keyFn, sortFn) {
  const map = new Map()
  for (const item of list) {
    const key = keyFn(item)
    if (!key) continue
    const cur = map.get(key)
    if (!cur || sortFn(item, cur) > 0) map.set(key, item)
  }
  return map
}

/**
 * 某一章的台账切片。
 *   mode='snapshot'（装配上下文用）：只给"到这一章为止仍然有效"的最新状态；
 *   mode='full'（面板、对账用）：给全量历史，但标出 committed / pending。
 */
export function viewLedger(project, opts = {}) {
  const statuses = chapterStatuses(project)
  const finalMax = maxFinalChapter(project)
  const asOf = Number(opts.chapter) > 0 ? Math.round(Number(opts.chapter)) : currentChapter(project)
  const mode = opts.mode === 'full' ? 'full' : 'snapshot'
  const wantWho = new Set((opts.who || []).map(str).filter(Boolean))
  const wantKeys = new Set((opts.keys || []).map(str).filter(Boolean))
  // full 是"给全量历史"（面板台账页、对账包），默认不该只留一条；
  // snapshot 多留几条有个具体原因：最新那条可能来自草稿章，得往后找"最近一条已入账"的。
  const perWhoDefault = mode === 'full' ? 50 : 6
  const perWho = Math.max(1, Math.min(200, Number(opts.perWho) || perWhoDefault))

  const facts = []
  // 没记章号的条目：它们进不了状态表（不知道从第几章起成立），但也**不能凭空消失**。
  // 以前 viewLedger 直接 continue，而 ledgerStats 仍把它们算进 pending——
  // 同一本书面板上写"隔离区 1 条"、体检写"隔离区 3 条"，人对不上账就不信这张表了。
  const unanchored = []
  for (const f of project.facts || []) {
    if (!f.at) {
      unanchored.push({ ...f, committed: false })
      continue
    }
    if (mode === 'snapshot' && f.at > asOf) continue
    // until：这条状态在第 until 章之后不再成立
    if (mode === 'snapshot' && f.until && asOf > f.until) continue
    facts.push({ ...f, committed: isCommitted(statuses, f.at, finalMax) })
  }

  const itemsRaw = []
  for (const i of project.items || []) {
    if (!i.at) {
      unanchored.push({ ...i, committed: false })
      continue
    }
    if (mode === 'snapshot' && i.at > asOf) continue
    itemsRaw.push({ ...i, committed: isCommitted(statuses, i.at, finalMax) })
  }

  const timelineRaw = []
  for (const t of project.timeline || []) {
    if (!t.at) {
      unanchored.push({ ...t, committed: false })
      continue
    }
    if (mode === 'snapshot' && t.at > asOf) continue
    timelineRaw.push({ ...t, committed: isCommitted(statuses, t.at, finalMax) })
  }

  // ---- 角色状态：每人取最近 perWho 条 ----
  const byWho = new Map()
  for (const f of facts) {
    if (!f.who) continue
    if (wantWho.size && !wantWho.has(f.who)) continue
    if (!byWho.has(f.who)) byWho.set(f.who, [])
    byWho.get(f.who).push(f)
  }
  const states = []
  for (const [who, list] of byWho) {
    const sorted = list.sort((a, b) => b.at - a.at || String(b.id).localeCompare(String(a.id)))
    const picked = sorted.slice(0, perWho)
    // perWho 是"每人最多留几条"，但它不能把**最近一条已入账**挤掉。
    //
    // 具体场景：第 20 章定稿记了「左腕骨裂」，第 25/26 章还是草稿、各记一条状态。
    // perWho=2 时 picked = [26, 25]，两条都是未定稿 → latestCommitted = null →
    // renderSlice 只认 latestCommitted，于是这个人在上下文包里**一条状态都没有**，
    // 而正在写的第 27 章里他还断着腕子（第 26 章的草稿条目会进"隔离区"，但那条
    // 恰恰写着"今晚才受的伤"，救不了第 20 章那条）。
    // 修法：给"最近一条已入账"钉一个必留席位。它一般就在 sorted 最前面几条里，
    // 只有被草稿挤出去时才补进 picked 的末尾（顺序仍是时间倒序，渲染不用改）。
    const latestCommitted = sorted.find((x) => x.committed) || null
    if (latestCommitted && !picked.includes(latestCommitted)) picked.push(latestCommitted)
    // latest 是"最新一条"；latestCommitted 是"最新的、已入账的一条"。
    // 装配上下文必须用后者：写完第 N 章（还是草稿）就写第 N+1 章时，
    // 第 N 章记的伤如果因为"最新一条未定稿"被整块丢掉，模型会接着写"用左手撑住"。
    states.push({ who, entries: picked, latest: picked[0], latestCommitted })
  }
  states.sort((a, b) => (b.latest ? b.latest.at : 0) - (a.latest ? a.latest.at : 0) || a.who.localeCompare(b.who, 'zh'))

  // ---- 道具：每个名字一条持有者链，取链上 at 最大的一条为当前 ----
  const byItem = new Map()
  for (const i of itemsRaw) {
    if (!byItem.has(i.name)) byItem.set(i.name, [])
    byItem.get(i.name).push(i)
  }
  const items = []
  for (const [name, chain] of byItem) {
    chain.sort((a, b) => a.at - b.at)
    const currentEntry = chain[chain.length - 1]
    // 同 states：最后一手可能记在草稿章，装配时要退到"最后一次已入账的换手"
    const lastCommitted = [...chain].reverse().find((x) => x.committed) || null
    items.push({ name, chain, current: currentEntry, currentCommitted: lastCommitted })
  }
  items.sort((a, b) => (b.current ? b.current.at : 0) - (a.current ? a.current.at : 0) || a.name.localeCompare(b.name, 'zh'))

  // ---- 时间线：按章号排，order 用来判倒流 ----
  const timeline = [...timelineRaw].sort((a, b) => a.at - b.at)

  // ---- 无主事实（who 为空）单列：它们仍然有用，但不进角色状态表 ----
  const loose = facts
    .filter((f) => !f.who)
    .filter((f) => {
      // 有 keys 的按"这一场会不会用到"筛；**没 keys 的必须留下**。
      // 以前这里对空 keys 一律判 false，而装配上下文时 wantKeys 永远非空（在场人物），
      // 于是"其他既成事实"那一节在所有上下文包里恒为空——112 条无主事实一条都进不去。
      if (wantKeys.size && f.keys.length && !f.keys.some((k) => wantKeys.has(k))) return false
      return true
    })
    .sort((a, b) => a.at - b.at)

  const committedFacts = facts.filter((f) => f.committed)
  const pending = [...facts.filter((f) => !f.committed), ...itemsRaw.filter((i) => !i.committed), ...timelineRaw.filter((t) => !t.committed), ...unanchored]

  return { asOf, mode, states, items, timeline, loose, pending, committedFacts, statuses, finalMax }
}

// ---------------------------------------------------------------------------
// 冲突：只报能指到章和原文的
// ---------------------------------------------------------------------------

export function ledgerConflicts(project, opts = {}) {
  const statuses = chapterStatuses(project)
  const finalMax = maxFinalChapter(project)
  const out = []
  const add = (level, code, title, detail, items) => out.push({ level, code, title, detail, items: items || [] })

  // 1. 同一章出现两个持有者：道具不可能同时在两个人手上
  const byName = new Map()
  for (const i of project.items || []) {
    if (!i.name || !i.at) continue
    if (!byName.has(i.name)) byName.set(i.name, [])
    byName.get(i.name).push(i)
  }
  const holderClashes = []
  for (const [name, list] of byName) {
    const byAt = new Map()
    for (const i of list) {
      if (!byAt.has(i.at)) byAt.set(i.at, [])
      byAt.get(i.at).push(i)
    }
    for (const [at, group] of byAt) {
      const holders = [...new Set(group.map((g) => g.holder).filter(Boolean))]
      if (holders.length > 1) {
        holderClashes.push(`「${name}」第${at}章同时记了两个持有者：${holders.join(' / ')}`)
      }
    }
  }
  if (holderClashes.length) {
    add(
      'bad',
      'item-holder',
      '道具持有者冲突',
      '同一章里一件东西记了两个主人。第 80 章写着刀在甲身上、第 82 章又写成乙的，读者会当成作家忘了——而且后文所有"用刀"的段落都会错。',
      holderClashes,
    )
  }

  // 2. 时间倒流：order 是"正文内第几个时间单位"，递减就是倒流。
  //
  // 但"递减"本身不是错——闪回也递减。区别在于**退回去之后有没有回来**：
  //   第 4 章 order 100 → 第 5 章 order 1 → 第 6 章 order 100  = 夹了一段回叙，主线没动
  //   第 9 章 order 100 → 第 10 章 order 60 → 之后一路 60–70 = 主线真的往回写了
  // 旧判据只看相邻两章，于是**每一次闪回都报两次**（进去一次、出来一次），
  // 《某长篇》这类多时间线的书满屏红字，作者学会的第一件事是忽略这条检查。
  // 现在往后看：能在后面某一章回到 prev.order，就是回叙（info）；回不来才是倒流（bad）。
  const ordered = (project.timeline || []).filter((t) => t.at > 0 && t.order > 0).sort((a, b) => a.at - b.at)
  const reversals = []
  const recalls = []
  let skipUntil = -1
  for (let i = 1; i < ordered.length; i += 1) {
    if (i <= skipUntil) continue
    const prev = ordered[i - 1]
    const cur = ordered[i]
    // 同章的两条锚**不互相比**。
    //
    // 一章里本来就可以先写清晨、再闪回昨夜，或者同一天里两个场景各记一条。
    // 以前这里拿它们互相比较，于是「第4章 order 11」对「第4章 order 9」会被报成
    // 「第4章插了一段回叙（order 9 < 第4章的 11，第5章回到主线）」——章号前后一模一样，
    // 作者看完只会觉得这个检查坏了，然后学会忽略它（这一节最怕的就是这个）。
    if (cur.at === prev.at) continue
    if (cur.order >= prev.order) continue
    // 往后找"回到主线"的位置：第一个 order >= prev.order 的章
    let backAt = i + 1
    while (backAt < ordered.length && ordered[backAt].order < prev.order) backAt += 1
    const returns = backAt < ordered.length
    // 这一段倒退的终点（含）：回来的前一章，或者队尾。
    // 连续倒退（100 → 60 → 50）算**一次**：以前每对相邻章各报一条，
    // 同一段倒退在体检里出现两三次，作者只会学会忽略这条检查。
    const endIdx = returns ? backAt - 1 : ordered.length - 1
    skipUntil = endIdx
    const span = ordered.slice(i, endIdx + 1)
    // 回叙标记按**这一整段**认，不是只看第一条。
    //
    // 实测写法：作者把 note:'回叙' 标在那段倒叙的第二三条上（那里才是正文里真正
    // 开始往回讲的地方）。只查 cur.note 的话，这一段会被报成"时间倒流"——
    // 标注明明写了，工具不认，那这个字段就没人会再填。
    const marked = span.some((t) => /回叙|闪回|倒叙|回忆|回溯/.test(String(t.note || '')))
    const low = span.reduce((m, t) => (t.order < m.order ? t : m), span[0])
    const spanText = span.length > 1 ? `第${span[0].at}–${span[span.length - 1].at}章` : `第${span[0].at}章`
    if (!returns) {
      // 作者标了"回叙/闪回/倒叙"而时间一路退下去回不来：这可能是整本倒着讲的书
      // （从结局往回写），也可能是单纯的错。工具的立场是**相信标注**，但要把话写准：
      // 以前这条路也会进 recalls，文案却是"下一章即回主线"——那是硬编的，与实际相反。
      if (marked) {
        recalls.push(
          `${spanText}：时间从第${prev.at}章的 order ${prev.order} 退到 ${low.order}，之后一直没回来（note 标了回叙，按倒叙处理）。` +
            '如果只是夹一段闪回，记得后面回到主线；如果是整本倒着讲，忽略这条。',
        )
        continue
      }
      reversals.push(
        `${spanText}：时间从第${prev.at}章的 order ${prev.order} 退到 ${low.order}，` +
          `后面${span.length > 1 ? ` ${span[span.length - 1].at - span[0].at + 1} 章` : ''}` +
          `一直没回到 ${prev.order}。要么把这一段真的写成回叙、后面回到主线，要么把 order 改回来；` +
          '整本倒着讲的书可以在 note 里标「倒叙」，那样不会报错。',
      )
      continue
    }
    recalls.push(
      span.length > 1
        ? `第${span[0].at}–${span[span.length - 1].at}章插了一段回叙（order ${low.order} 起，回到第${prev.at}章之前的时间，第${ordered[backAt].at}章回到主线）`
        : `第${span[0].at}章插了一段回叙（order ${ordered[i].order} < 第${prev.at}章的 ${prev.order}，第${ordered[backAt].at}章回到主线）`,
    )
  }
  if (reversals.length) {
    add(
      'bad',
      'timeline',
      '时间线倒流',
      '跨章的时间锚点往后退了，而且**后面没有回来**——这不是闪回，是主线时间被写回去了。闪回请把 order 写成更小的值、并在 note 里写「回叙」，那样只会记一条提示，不算倒流。',
      reversals,
    )
  }
  if (recalls.length) {
    add(
      'info',
      'timeline-recall',
      '回叙段',
      '这几处时间往后退过，但后面回到了主线时间，按闪回处理——不报错。确认一下读者分得清"现在是哪一年"就够了。',
      recalls,
    )
  }

  // 2b. order 解析不出来的锚：不许静默丢掉。
  //
  // 上面那条 `filter((t) => t.order > 0)` 会把它们整条踢出倒流检查，而渲染里
  // `t.order ? … : ''` 也不显示——作者把 order 写成「第41天」时，这条锚就这么从
  // 对账里消失了，两头都不吭声。现在的口径是：能解析的按数算（orderNum），
  // 解析不出来的在这里点名，让人改成数字。只报"写了但解析不出来"的，
  // 完全没写 order 的锚不报（很多书根本不用 order，每条都报等于噪音）。
  const badOrder = (project.timeline || [])
    .filter((t) => t.at > 0 && !(t.order > 0) && t.orderRaw)
    .sort((a, b) => a.at - b.at)
  if (badOrder.length) {
    add(
      'warn',
      'timeline-order',
      '时间锚的 order 解析不出先后顺序',
      '这几条的 order 不是数，没进倒流检查——同一本书里一半是数、一半是字时，时间线只查得出一半，而结论照样是"没问题"。把「第 41 天」化成 41（「第 41 天」这种写法本身会在入库时被解析，这里报的是「入夜前」「三天后」这类解析不出的）。',
      badOrder.map(
        (t) => `第${t.at}章「${clip(t.when, 30)}」的 order 写的是「${clip(t.orderRaw, 20)}」——化成数字（如 41）才会进对账`,
      ),
    )
  }

  // 3. 草稿污染：非定稿章写进来的条目，一律还不能算既成事实
  const dirty = []
  for (const f of project.facts || []) {
    if (f.at && !isCommitted(statuses, f.at, finalMax)) dirty.push({ at: f.at, what: '事实', text: f.text })
  }
  for (const i of project.items || []) {
    if (i.at && !isCommitted(statuses, i.at, finalMax)) dirty.push({ at: i.at, what: '道具', text: `${i.name} → ${holderText(i)}` })
  }
  for (const t of project.timeline || []) {
    if (t.at && !isCommitted(statuses, t.at, finalMax)) dirty.push({ at: t.at, what: '时间', text: t.when })
  }
  if (dirty.length) {
    const byChapter = new Map()
    for (const d of dirty) {
      if (!byChapter.has(d.at)) byChapter.set(d.at, [])
      byChapter.get(d.at).push(d)
    }
    add(
      'warn',
      'draft-pollution',
      '未定稿章写进来的台账条目（隔离中）',
      '这些条目现在被关在隔离区，不会被装配进上下文——但一旦那一章被标成定稿，它们会立刻生效。定稿之前先回头核一遍：写错的事实比没写更贵。',
      [...byChapter.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([at, list]) => `第${at}章：${list.length} 条（${list.slice(0, 2).map((x) => clip(x.text, 24)).join('；')}${list.length > 2 ? '…' : ''}）`),
    )
  }

  // 4. 状态断档：重要人物几十章没有任何状态记录
  const gap = Math.max(10, Number(opts.stateGap) || 30)
  const now = currentChapter(project)
  const lastState = new Map()
  for (const f of project.facts || []) {
    if (!f.at || !f.who) continue
    if (!isCommitted(statuses, f.at, finalMax)) continue
    lastState.set(f.who, Math.max(lastState.get(f.who) || 0, f.at))
  }
  const silent = []
  for (const c of project.characters || []) {
    if (!c.important) continue
    if (!c.lastChapter) continue
    const at = lastState.get(c.name) || 0
    if (!at) {
      if (now - c.firstChapter > gap) silent.push(`${c.name}：从第${c.firstChapter || 1}章出场至今没有任何状态记录`)
    } else if (now - at > gap) {
      silent.push(`${c.name}：上次记状态在第${at}章，已 ${now - at} 章`)
    }
  }
  if (silent.length) {
    add(
      'warn',
      'state-gap',
      `连续 ${gap} 章以上没更新状态的人物`,
      '状态台账断档≠人物没问题，只说明你最近没记。百万字的同一性错误几乎都是从这种断档里长出来的。',
      silent,
    )
  }

  // 5. 时间锚缺口：连着几章都没有时间记录，跨章的时间就无从对账
  const written = (project.chapters || [])
    .filter((c) => c.status !== 'cut' && (c.words > 0 || c.status === 'final'))
    .sort((a, b) => a.no - b.no)
  const anchors = new Set((project.timeline || []).map((t) => t.at))
  const noAnchor = written.filter((c) => !anchors.has(c.no)).map((c) => c.no)
  if (written.length >= 8 && noAnchor.length > written.length * 0.5) {
    add(
      'info',
      'timeline-gap',
      '过半的章没有时间锚点',
      '每章记一条"现在是什么时候"（第几天/季节/离期限还剩多久），才有可能发现时间倒流和期限对不上。',
      [`${noAnchor.length} / ${written.length} 章没有记录：${noAnchor.slice(-8).map((n) => `第${n}章`).join('、')}${noAnchor.length > 8 ? '…' : ''}`],
    )
  }

  return out
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

function atTag(entry) {
  return entry.at ? `第${entry.at}章` : '章号未记'
}

/**
 * 时间锚的 order 怎么显示。
 *
 * 解析不出来的也要显示（`order「入夜前」解析不出`）：以前这里写的是
 * `t.order ? （order N） : ''`，于是"写了但解析不出"的锚在渲染里彻底隐形，
 * 作者看不出那条根本没进对账（见 ledgerConflicts 里 2b 那一段）。
 * 完全没写 order 的锚仍然什么都不显示——那是常态，不是问题。
 */
export function orderTag(t) {
  if (t.order > 0) return `（order ${t.order}）`
  if (t.orderRaw) return `（order「${clip(t.orderRaw, 16)}」解析不出，没进对账）`
  return ''
}

function commitMark(entry) {
  return entry.committed ? '' : '（未定稿）'
}

/** 上下文包里那一节：只给这一章要用的几片，不铺全表。 */
export function renderSlice(view, opts = {}) {
  const lines = []
  const statuses = view.statuses
  const maxState = Math.max(1, Number(opts.maxState) || 6)
  const maxItems = Math.max(1, Number(opts.maxItems) || 6)

  // 用"最近一条已入账"而不是"最新一条"：最新一条常常来自刚写完、还没标 final 的那一章，
  // 拿它当门槛会把这个人已经入账的全部历史一起丢掉（详见 viewLedger 里 latestCommitted 的注释）。
  const fresh = view.states
    .map((s) => ({ s, e: s.latestCommitted }))
    .filter((x) => x.e)
    .sort((a, b) => b.e.at - a.e.at)
    .slice(0, maxState)
  if (fresh.length) {
    lines.push('**角色状态（截至本章前，按最后更新倒序）**')
    for (const { s, e } of fresh) {
      const mine = (s.entries || []).filter((x) => x.committed).slice(0, 2)
      for (const row of mine.length ? mine : [e]) {
        lines.push(`- ${s.who}｜${atTag(row)}｜${kindLabel(row.kind)}：${clip(row.text, 90)}${row.until ? `（有效至第${row.until}章）` : ''}`)
      }
    }
  }

  const holding = view.items
    .map((i) => ({ i, c: i.currentCommitted }))
    .filter((x) => x.c)
    .sort((a, b) => b.c.at - a.c.at)
    .slice(0, maxItems)
  if (holding.length) {
    lines.push('')
    lines.push('**道具 / 设定（持有者与能力边界）**')
    for (const { i, c } of holding) {
      const chain = i.chain.filter((x) => x.committed)
      // 持有者这一栏三种说法（在谁手上 / 已丢失 / 未记），口径见 holderState 的长注释。
      // 以前这里写的是 `c.holder || '未记'`：一把沉海的道具被读成"没记主人"，
      // 模型下一章就会给它补一个主人。
      const h = holderState(c)
      const head =
        h.state === 'held'
          ? `持有者 ${h.who}｜${atTag(c)}`
          : h.state === 'lost'
            ? `**${atTag(c)}起已丢失/已销毁**（holder 记为空＝丢了，不是"还没记"）`
            : `持有者 未记｜${atTag(c)}`
      const trail = chain.length > 1 ? `（换手：${chain.slice(-3).map((x) => `第${x.at}章→${holderText(x, { short: true })}`).join('，')}）` : ''
      lines.push(`- ${i.name}：${head}${c.bounds ? `｜边界：${clip(c.bounds, 60)}` : ''}${trail}`)
    }
  }

  const anchors = view.timeline.filter((t) => t.committed).slice(-3)
  if (anchors.length) {
    lines.push('')
    lines.push('**时间锚（跨章别倒流）**')
    for (const t of anchors) lines.push(`- ${atTag(t)}：${clip(t.when, 60)}${orderTag(t)}`)
  }

  const loose = view.loose.filter((f) => f.committed).slice(-4)
  if (loose.length) {
    lines.push('')
    lines.push('**其他既成事实**')
    for (const f of loose) lines.push(`- ${atTag(f)}：${clip(f.text, 90)}`)
  }

  const pending = view.pending.slice(-4)
  if (pending.length) {
    lines.push('')
    lines.push(`**未定稿（隔离区，共 ${view.pending.length} 条——不许当成已发生的事）**`)
    for (const p of pending) {
      const text = p.text || (p.name ? `${p.name} → ${holderText(p)}` : p.when || '')
      lines.push(`- 第${p.at}章：${clip(text, 70)}`)
    }
  }

  if (!lines.length) lines.push('（这条书还没有台账条目。第一次写的时候用 novel_write 的 facts 记三条：谁伤了、东西在谁手上、现在第几天。）')
  return lines.join('\n')
}

/** 面板 / 工具用的全量台账。 */
export function renderLedger(project, opts = {}) {
  const view = viewLedger(project, { ...opts, mode: 'full' })
  const out = [`# 《${project.title}》台账`, '']
  const now = currentChapter(project)
  out.push(
    `- 角色状态 ${view.states.length} 人 · 道具 ${view.items.length} 件 · 时间锚 ${view.timeline.length} 条 · 事实 ${(project.facts || []).length} 条`,
  )
  out.push(`- 当前写到第 ${now} 章；已定稿到第 ${view.finalMax} 章`)
  out.push(
    `- 单向写回：只有定稿章产生的条目才算数。现在有 **${view.pending.length} 条在隔离区**（未定稿），它们不会被装配进上下文——那一章标成 final 之后才自动生效。`,
  )
  out.push('')

  out.push(`## 角色状态（${view.states.length}）`)
  out.push('')
  if (!view.states.length) out.push('（还没有按人记的状态。用 novel_ledger 的 patch.states 或 novel_write 的 facts 对象形式加。）')
  for (const s of view.states) {
    out.push(`### ${s.who}`)
    for (const e of s.entries.slice(0, 6)) {
      out.push(`- ${atTag(e)}｜${kindLabel(e.kind)}：${clip(e.text, 110)}${e.until ? `（有效至第${e.until}章）` : ''}${commitMark(e)}`)
    }
    out.push('')
  }

  out.push(`## 道具 / 设定（${view.items.length}）`)
  out.push('')
  if (!view.items.length) out.push('（还没有道具台账。关键物件要有：名字、属性、能力边界、每一手的持有者。）')
  for (const i of view.items) {
    out.push(`### ${i.name}`)
    if (i.current && i.current.bounds) out.push(`- 能力边界：${i.current.bounds}`)
    for (const e of i.chain) {
      // 三种说法分开（在谁手上 / 已丢失 / 未记），口径同 renderSlice 与 buildForwardPack：
      // `e.holder || '未记'` 会把"记为空=丢了"读成"没记"，人就会去给沉海的东西补主人。
      const h = holderState(e)
      const who = h.state === 'held' ? h.who : h.state === 'lost' ? '已丢失/已销毁（holder 记为空）' : '未记'
      out.push(`- ${atTag(e)}：持有者 ${who}${e.note ? `（${clip(e.note, 50)}）` : ''}${commitMark(e)}`)
    }
    out.push('')
  }

  out.push(`## 时间线（${view.timeline.length}）`)
  out.push('')
  if (!view.timeline.length) out.push('（还没有时间锚。每章记一条：第几天、什么时辰、离期限还有多久。）')
  for (const t of view.timeline) {
    out.push(`- ${atTag(t)}｜${clip(t.when, 70)}${orderTag(t)}${t.note ? ` · ${clip(t.note, 40)}` : ''}${commitMark(t)}`)
  }
  out.push('')

  out.push('## 伏笔（账本在 novel_bible，这里只列到期情况）')
  out.push('')
  const open = (project.threads || []).filter((t) => t.status === 'open')
  if (!open.length) out.push('（没有未回收的线）')
  for (const t of open) {
    const due = t.dueBy ? (t.dueBy < now ? `⚠ 逾期 ${now - t.dueBy} 章（原定第${t.dueBy}章）` : `第${t.dueBy}章前收，剩 ${t.dueBy - now} 章`) : '无期限'
    out.push(`- ${t.id} ${t.title}｜${t.plantedAt ? `第${t.plantedAt}章埋` : '埋设章未记'}｜${due}`)
  }
  out.push('')

  const conflicts = ledgerConflicts(project, opts)
  out.push(`## 冲突（${conflicts.length}）`)
  out.push('')
  if (!conflicts.length) out.push('四张台账之间没有发现可判定的冲突。')
  for (const c of conflicts) {
    out.push(`### [${c.level}] ${c.title}`)
    out.push(c.detail)
    for (const item of c.items.slice(0, 8)) out.push(`- ${item}`)
    out.push('')
  }
  return out.join('\n').trimEnd()
}

// ---------------------------------------------------------------------------
// 对账包：交给另一个模型（或下一卷的自己）去交叉核验
// ---------------------------------------------------------------------------

export const RECONCILE_CHECKS = [
  '每章出场人物，是否都能在该章所在位置找到状态记录？缺的列出来。',
  '道具持有者链是否单线无冲突？有没有一件东西同时挂在两个人身上？',
  '有没有角色在受伤 / 死亡 / 被囚 / 失去能力的状态下，做出了不可能的动作？',
  '伏笔台账里的 plantedAt，正文里是否真有那一段？找不到的标出来。',
  '标了已回收的线，payoffAt 那一章是否真的收尾了，还是只提了一句？',
  '时间锚的 order 是否单调不减？章内时间跨度与事件量是否匹配（一晚上办完三天的事）？',
  '知情边界：谁在第几章知道了什么，正文里有没有更早泄露？',
  '关系变化是否只发生在记了那一笔的章里？有没有"忽然就熟了"。',
  '期限类数字（三天、七日、月底）是否前后一致？',
  '摘要与正文是否矛盾？摘要说 A 做的，正文是 B 做的。',
  '卷摘要与卷内各章摘要是否冲突？',
  '同一人物的称呼、口头禅、习惯动作，跨 50 章有没有变样？',
]

export function buildReconcilePack(project, opts = {}) {
  const recent = Math.max(1, Math.min(120, Number(opts.recent) || 30))
  const now = currentChapter(project)
  const statuses = chapterStatuses(project)
  const finalMax = maxFinalChapter(project)
  const out = []
  out.push(`# 《${project.title}》对账包`)
  out.push('')
  out.push(
    `- 题材：${project.genre || '—'} · 目标 ${project.targetWords} 字 · 每章 ${project.chapterWords} 字 · 当前第 ${now} 章 · 定稿到第 ${finalMax} 章`,
  )
  out.push(`- 生成时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')}`)
  out.push(`- 用途：把这份东西和最近 ${recent} 章正文一起交给对账模型（长上下文的那个），让它按下面的清单逐条核。正文不在包里，避免包被正文撑爆。`)
  out.push('')

  out.push('## 一、台账')
  out.push('')
  out.push('### 1. 角色状态')
  const view = viewLedger(project, { mode: 'full' })
  if (!view.states.length) out.push('（空）')
  for (const s of view.states) {
    for (const e of s.entries.filter((x) => x.committed).slice(0, 8)) {
      out.push(`- ${s.who}｜第${e.at}章｜${kindLabel(e.kind)}：${clip(e.text, 100)}${e.until ? `（有效至第${e.until}章）` : ''}`)
    }
  }
  out.push('')
  out.push('### 2. 道具 / 设定')
  if (!view.items.length) out.push('（空）')
  for (const i of view.items) {
    out.push(
      `- ${i.name}${i.current && i.current.bounds ? `（边界：${clip(i.current.bounds, 60)}）` : ''}：${i.chain
        .filter((x) => x.committed)
        .map((x) => `第${x.at}章→${holderText(x)}`)
        .join('，')}`,
    )
  }
  out.push('')
  out.push('### 3. 伏笔 / 线索')
  for (const t of project.threads || []) {
    const state =
      t.status === 'paid'
        ? `已回收（第${t.payoffAt || '?'}章）`
        : t.status === 'dropped'
          ? '已放弃'
          : t.dueBy
            ? t.dueBy < now
              ? `未回收，逾期 ${now - t.dueBy} 章`
              : `未回收，第${t.dueBy}章前收`
            : '未回收，无期限'
    out.push(`- ${t.id} ${t.title}｜${t.plantedAt ? `第${t.plantedAt}章埋` : '埋设章未记'}｜${state}${t.payoff ? `｜${clip(t.payoff, 50)}` : ''}`)
  }
  out.push('')
  out.push('### 4. 时间线')
  if (!view.timeline.length) out.push('（空）')
  for (const t of view.timeline.filter((x) => x.committed)) {
    out.push(`- 第${t.at}章｜${clip(t.when, 70)}${orderTag(t)}`)
  }
  out.push('')

  out.push(`## 二、最近 ${recent} 章的章摘要`)
  out.push('')
  const tail = (project.chapters || [])
    .filter((c) => c.status !== 'cut' && c.no <= now)
    .sort((a, b) => a.no - b.no)
    .slice(-recent)
  if (!tail.length) out.push('（还没有章）')
  for (const c of tail) {
    out.push(`- 第${c.no}章 ${c.title}（${c.status === 'final' ? '定稿' : '未定稿'}）：${c.summary ? clip(c.summary, 220) : '⚠ 无摘要'}`)
  }
  out.push('')

  out.push('## 三、卷摘要（冻结过的才是可信的）')
  out.push('')
  for (const a of project.arcs || []) {
    if (!a.summary) continue
    out.push(`- ${a.title}${a.summaryFrozen ? `（冻结于 ${String(a.summaryAt || '').slice(0, 10)}）` : '（未冻结）'}：${clip(a.summary, 300)}`)
  }
  out.push('')

  out.push('## 四、核验清单（逐条给结论，能指到章号和原文才写）')
  out.push('')
  RECONCILE_CHECKS.forEach((text, i) => out.push(`${i + 1}. ${text}`))
  out.push('')
  out.push('## 五、回报格式')
  out.push('')
  out.push('| # | 结论 | 章号 | 台账条目 | 正文依据（10–30 字原文） | 建议 |')
  out.push('| --- | --- | --- | --- | --- | --- |')
  out.push('| 1 | OK / BAD | 137 | 张三｜第131章｜状态：左腕骨裂 | 「他用左手撑住舱壁」 | 改成右手，或在第132章补一句恢复 |')
  out.push('')
  out.push('只报能指到原文的。没有证据的怀疑不要写进来——对账的价值在于"可复核"，不在于"多列几条"。')
  return { text: out.join('\n'), chapters: tail.length, now, finalMax }
}

export const FORWARD_CHECKS = [
  '这一卷每一章里点名的出场人物，是否都有已入账的状态记录？没有的列出来（这一卷他是什么状态，得先定）。',
  '这一卷要碰的伏笔，是否都已经埋了？埋在哪一章？没埋的，是不是该在本卷开头补埋。',
  '这一卷要收的伏笔，回收动作需要用到的东西（道具、人物、地点）是否都已经在台账里？',
  '这一卷章卡里提到的关键物件，是否有持有者记录？没有的话，谁拿着？从哪一章起？',
  '这一卷的起始时间锚是哪一天？上一卷结束时 order 是多少？两个数对得上吗？',
  '有没有"必须先发生"的事件被排在了后面（因果顺序错）？',
  '这一卷的反派/障碍，在本卷之前是否已经出现过、或者交代过存在？空降的标出来。',
  '这一卷的章卡之间有没有"同一件事写两遍"或"什么都没发生"的章？',
]

/**
 * 开卷前置对账。
 * 和卷末对账（查错）不同，这一步查的是**缺**：这一卷要用的东西，账上有没有。
 * 为什么值得单独做：写到第 40 章才发现那把刀没有持有者记录，前面 39 章都要回头核；
 * 开卷前花五分钟查缺，比事后查错便宜一个量级。
 */
export function buildForwardPack(project, opts = {}) {
  const key = String(opts.arc || '').trim()
  const lastWritten = [...(project.chapters || [])].filter((c) => c.status !== 'cut' && c.words > 0).sort((a, b) => b.no - a.no)[0]
  const arc =
    (key && (project.arcs || []).find((a) => a.id === key || a.title === key || a.title.includes(key))) ||
    (project.arcs || []).find((a) => a.id === (lastWritten ? lastWritten.arc : '')) ||
    (project.arcs || []).find((a) => a.status !== 'done') ||
    (project.arcs || [])[0] ||
    null
  if (!arc) throw new Error('还没有卷。先用 novel_outline 建卷。')

  const statuses = chapterStatuses(project)
  const finalMax = maxFinalChapter(project)
  const now = currentChapter(project)
  const view = viewLedger(project, { mode: 'full' })
  const all = (project.chapters || []).filter((c) => c.status !== 'cut').sort((a, b) => a.no - b.no)
  const inArc = all.filter((c) => c.arc === arc.id)
  const planned = inArc.filter((c) => !c.words).slice(0, 20)
  const wrote = inArc.filter((c) => c.words > 0)

  // 这一卷要出场的人 / 要碰的线 / 要点名的道具
  const castSet = new Set()
  const threadSet = new Set()
  for (const card of inArc) {
    for (const name of card.characters || []) castSet.add(name)
    for (const id of card.threads || []) threadSet.add(id)
  }
  const cast = [...castSet]
  const threads = [...threadSet]
    .map((id) => (project.threads || []).find((t) => t.id === id || t.title === id))
    .filter(Boolean)

  // 查缺的口径必须和"什么算已入账"一致：取 latestCommitted，不取 latest。
  //
  // 以前这里放的是 s.latest，然后判 `!latest.committed`——于是第 30 章定稿记了
  // "左腕骨裂"、第 31 章还是草稿又记了一条的书，前置对账会报
  // 「王五：没有已入账的状态记录」。写的和查的是同一份数据，两句话却打架：
  // 作者要么去补一条早就有的状态，要么从此不信"缺状态"这一节。
  const stateOf = new Map()
  for (const s of view.states) stateOf.set(s.who, s.latestCommitted)
  const castGaps = cast.filter((name) => !stateOf.get(name))

  const threadGaps = threads.filter((t) => !t.plantedAt || t.plantedAt > (planned[0] ? planned[0].no : now))
  const threadOverdue = threads.filter((t) => t.status === 'open' && t.dueBy && t.dueBy < now)

  // 章卡文本里点名的道具
  const cardText = inArc.map((c) => [c.title, c.goal, c.conflict, c.turn, c.ending, c.summary].filter(Boolean).join(' ')).join('\n')
  const itemHits = (project.items || []).length
    ? [...new Set((project.items || []).map((i) => i.name))].filter((name) => name && cardText.includes(name))
    : []
  // 「⚠ 无主」只说"这一栏没写"。记为空（丢了/销毁）是另一件事：那不是缺记录，
  // 而是**这条道具已经不在任何手上**——催人补主人正是 C10 那条 bug 干的事。
  const itemNoHolder = (project.items || [])
    .filter((i) => itemHits.includes(i.name) && holderState(i).state === 'unset')
    .map((i) => i.name)

  const anchors = view.timeline.filter((t) => t.committed)
  const lastAnchor = anchors[anchors.length - 1] || null
  const arcAnchor = view.timeline.find((t) => inArc.some((c) => c.no === t.at)) || null

  const out = []
  out.push(`# 《${project.title}》前置对账 · ${arc.title}`)
  out.push('')
  out.push(`- 卷目标：${arc.goal || '（没写）'}`)
  out.push(`- 计划 ${arc.expectedChapters || inArc.length} 章 · 已写 ${wrote.length} 章 · 待写卡 ${planned.length} 张`)
  out.push(`- 当前写到第 ${now} 章 · 已定稿到第 ${finalMax} 章`)
  out.push(`- 这一卷要出场 ${cast.length} 人、要碰 ${threads.length} 条线`)
  out.push('')
  out.push('## 一、这一卷的章卡')
  out.push('')
  if (!inArc.length) out.push('（这一卷还没有章卡。先跑 `novel_handoff({ stage: "cards" })` 拆卡。）')
  for (const c of planned.length ? planned : inArc.slice(-10)) {
    out.push(
      `- 第${c.no}章 ${c.title}｜${c.words ? '已写' : '待写'}｜目标：${clip(c.goal || '（空）', 60)}｜在场：${(c.characters || []).join('、') || '未标'}${(c.threads || []).length ? `｜线：${c.threads.join('、')}` : ''}`,
    )
  }
  out.push('')
  out.push('## 二、查缺（这一卷要用的东西，账上有没有）')
  out.push('')
  out.push(`### 出场人物（${castGaps.length} / ${cast.length} 缺状态）`)
  if (!cast.length) out.push('（章卡还没标在场人物）')
  for (const name of cast) {
    const latest = stateOf.get(name)
    if (!latest) out.push(`- **${name}**：没有已入账的状态记录（上一章他是什么处境？伤在哪？知道什么？）`)
    else out.push(`- ${name}：最后一次状态在第${latest.at}章 —— ${clip(latest.text, 60)}`)
  }
  out.push('')
  out.push(`### 伏笔（${threadGaps.length} / ${threads.length} 还没埋）`)
  if (!threads.length) out.push('（章卡没有挂线。这一卷一条线都不碰的话，读者会觉得在原地）')
  for (const t of threads) {
    const bits = [
      t.plantedAt ? `第${t.plantedAt}章埋` : '**埋设章未记**',
      t.status === 'paid' ? `已回收（第${t.payoffAt || '?'}章）` : t.dueBy ? `计划第${t.dueBy}章收` : '无期限',
    ]
    if (threadOverdue.includes(t)) bits.push(`⚠ 已逾期 ${now - t.dueBy} 章`)
    if (threadGaps.includes(t)) bits.push('⚠ 还没埋就打算碰，先安排埋设章')
    out.push(`- ${t.id} ${t.title}：${bits.join('｜')}`)
  }
  out.push('')
  out.push('### 道具')
  if (!itemHits.length) out.push('（章卡没有点名台账里的道具。如果这一卷要靠某件东西推进，先给它记一条持有者）')
  for (const name of itemHits) {
    const chain = (project.items || []).filter((i) => i.name === name)
    const cur = chain[chain.length - 1]
    // 三种状态三种说法（C10）。记为空的那一手**不是**缺记录：
    // 它说明这件东西已经不在任何人手上，催模型去补主人等于把剧情改成"还在"。
    const h = holderState(cur)
    const head =
      h.state === 'held'
        ? `第${cur.at}章起在 ${h.who} 手上`
        : h.state === 'lost'
          ? `第${cur.at}章起已丢失/已销毁（holder 记为空，不需要再记主人）`
          : '**没有持有者记录**'
    out.push(`- ${name}：${head}${itemNoHolder.includes(name) ? '（⚠ 无主）' : ''}`)
  }
  out.push('')
  out.push('### 时间锚')
  out.push(
    lastAnchor
      ? `- 全书最后一个已入账时间锚：第${lastAnchor.at}章「${clip(lastAnchor.when, 40)}」${orderTag(lastAnchor)}`
      : '- 全书还没有任何时间锚。这一卷开写前先定：现在第几天。',
  )
  out.push(
    arcAnchor
      ? `- 本卷已有的锚：第${arcAnchor.at}章「${clip(arcAnchor.when, 40)}」`
      : '- 本卷还没有时间锚。第一卷第一章就要记一条，否则后面所有倒计时都无从对账。',
  )
  out.push('')
  out.push('## 三、前置清单（开卷前逐条给结论）')
  out.push('')
  FORWARD_CHECKS.forEach((text, i) => out.push(`${i + 1}. ${text}`))
  out.push('')
  out.push('## 四、回报格式')
  out.push('')
  out.push('| # | 结论 | 缺什么 | 章号 | 建议怎么补 |')
  out.push('| --- | --- | --- | --- | --- |')
  out.push('| 1 | OK / 缺 | 王五在第 41–60 章没有任何状态记录 | 41 | 开卷先补一条：左腕好了没有、人在哪 |')
  out.push('')
  out.push('只报能指到章号和字段的。"我觉得这里可能有问题"不要写进来——前置对账的价值是把缺口列成待办。')
  return {
    text: out.join('\n'),
    arc,
    cast: cast.length,
    castGaps: castGaps.length,
    threads: threads.length,
    threadGaps: threadGaps.length,
    items: itemHits.length,
    planned: planned.length,
    now,
  }
}

export function ledgerStats(project) {
  const statuses = chapterStatuses(project)
  const finalMax = maxFinalChapter(project)
  const committed = (list) => (list || []).filter((x) => x.at && isCommitted(statuses, x.at, finalMax)).length
  return {
    facts: (project.facts || []).length,
    factsCommitted: committed(project.facts),
    items: (project.items || []).length,
    itemsCommitted: committed(project.items),
    timeline: (project.timeline || []).length,
    timelineCommitted: committed(project.timeline),
    states: new Set((project.facts || []).filter((f) => f.who).map((f) => f.who)).size,
    pending:
      (project.facts || []).length -
      committed(project.facts) +
      ((project.items || []).length - committed(project.items)) +
      ((project.timeline || []).length - committed(project.timeline)),
    words: (project.facts || []).reduce((sum, f) => sum + countWords(f.text), 0),
  }
}
