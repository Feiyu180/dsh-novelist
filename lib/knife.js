/**
 * 情感与刀子：从两本长篇里蒸馏出来的可执行条款。
 *
 * 为什么单开一个文件：
 *   情感和"发刀子"是长篇里唯一一块**机器判不了**的东西。我试过两个检测器（章尾判词、
 *   整章判词密度），都不成立——刀章的句法在两本书里完全相反（网文甲段长中位 33 字、
 *   网文乙 11 字），词表检测在刀章和反例章上区间重叠。
 *   所以这里不写检测器，写两样东西：
 *     ① 能测的书级标尺（章尾收敛、行为占比）——拿去量整本书，别拿去判单章；
 *     ② 写作期的结构声明 + 硬要求——写之前先填，写完对着数。
 *
 * 数据来源：《网文甲》《网文乙》共 40 例刀、24 例情，8 个子代理分段读 + 主控精读 5 章。
 * 详细手册见 docs/情感与刀子.md。
 */

/** 刀子的七拍。顺序固定，缺一拍就钝。 */
export const KNIFE_BEATS = [
  { key: 'setup', label: '铺垫', ask: '从第几章起、靠什么攒的（物件／承诺／习惯／误会）', why: '没有铺垫的死亡只是消息，不是刀。' },
  { key: 'hope', label: '希望最后一手', ask: '读者以为会好的那一下具体是什么', why: '40 例里 40 例都有。这是全套材料里唯一的 100%。' },
  { key: 'blow', label: '落点', ask: '刀落在哪一句／哪一个动作', why: '38 例里 24 例在全章 75% 之后，9 例就在最后一行。' },
  { key: 'carrier', label: '落点载体', ask: '靠什么落地：够不着的手／实物／第三方的话／系统提示', why: '两本书撞在同一个动作上：失去 = 手停在半空。' },
  { key: 'silence', label: '不写哭', ask: '在场的人做了什么而不写什么（扑空、吃土、关灯、喊错名字）', why: '写哭是在替读者算账；写够不着是让读者自己算。' },
  { key: 'echo', label: '余震', ask: '在第几章、由谁来说（换人／隔章／隔几十章）', why: '40 例几乎没有当章写悼词的。' },
  { key: 'exit', label: '章末停法', ask: '停在哪：实物／动作／一句短台词／空白', why: '两本 28%–37% 的章末段不到 10 字（爽文参照 11%）。' },
]

/** 写刀时必须守的条文。每条后面挂着证据，方便反驳我。 */
export const KNIFE_RULES = [
  {
    id: 'hope-first',
    text: '落点之前必须有一手"看起来要好了"，而且必须是具体的、有价钱的、有经手人的。',
    why: '不能写"情况好像还有转机"。网文甲 #1172 的写法是：前半句全是家常（今天见了谁、吃了什么），最后半句才把刀递出来，而且不解释。',
  },
  {
    id: 'no-naming',
    text: '不许让旁白命名情绪。写身体、写动作、写够不着，不写"他很难过"。',
    why: '这是 24 条反例里的头号病根（8 条）。网文乙 #962 连写三句"他忽然意识到……"、网文甲 #1427 让角色当场总结"这不过是弱者的自我安慰"、#1416 章末又补一句抽象的判词——三处都把已经赚到的疼退了回去。',
  },
  {
    id: 'no-explain',
    text: '落点之后不许解释机制、设定或意义。要解释，放到后面的章。',
    why: '网文甲 #813 刀刚落下，下一章第一句就站到高处去审看自己刚做的事，然后整段拆解弱点。疼被解释成了聪明。',
  },
  {
    id: 'third-party',
    text: '死状／死因尽量交给第三方说：一个孩子、一份名单、一块面板、一句闲话。',
    why: '网文甲 #693 交给旁边那个孩子，让他用断续的短句说一遍他看见的东西；网文乙 #196 交给一张名单，让一个名字单独占一行。',
  },
  {
    id: 'dont-retract',
    text: '死了就是死了。不要下一章用一颗药、一句"万分之一的失败几率"、一句"这是游戏"退回来。',
    why: '6 条反例是这个。网文乙 #567 一句"他死了。"→ #568 用事后补种的一件小道具救活；代价是 #569 真有人死时读者先起疑心。',
  },
  {
    id: 'daily-line',
    text: '最痛的那一句，写成日常话或玩笑。',
    why: '"万一我死了，做鬼也不会放过你！"（#1172）／"猫不存在……"（#1031）／"臭小子……"（#136）／"哥，你学会了吗？"（#406）／"真美啊……"（#307）。',
  },
  {
    id: 'echo-later',
    text: '余震不写在刀的同一段。优先换人、隔章，或者隔几十上百章让第三者当闲话讲出来。',
    why: '网文乙 #740 让一个人把"环游世界"当玩笑说出来，其实那是遗言，直到 #970 才由旁人当闲话复述出来。',
  },
  {
    id: 'one-each',
    text: '同一种死法、同一句比喻，一本书只用一次。',
    why: '网文甲 #883 与 #892 相隔九章，同一段死状几乎逐字重合（连血落在地上的位置都一样）。第二次读者已经看过这部片。',
  },
]

/** 写「情」的条文。 */
export const EMOTION_RULES = [
  { id: 'object', text: '情靠一个具体的东西落地，不靠形容词。', why: '奶奶是"小熊睡衣／光脚／草莓蛋糕发夹"；父子是一场碰拳；师徒是一块涂了黄油的面包；师门是"四只碗，唯有大师兄的大了一圈"。' },
  { id: 'hide-then-give', text: '先写被照顾的人怎么掩饰需要，再让照顾的人一句话不说破。', why: '网文乙 #442：写饿不写饿，写他肚子响、咽口水，然后扭过头去不让自己多看；对面的人只说四个字。' },
  { id: 'borrowed-sentence', text: '让角色为别人的句子崩溃——他想说的全在被引用的文本里，他只要念不下去。', why: '网文乙 #390：念一本旧童话，念到某一句就念不下去了。' },
  { id: 'hands-busy', text: '让告白的人手里有活儿，话的长度由手的长度决定。', why: '网文甲 #1350：一边说"把你一个人留在这儿，我做不到"，一边点蜡烛——上百支点完，那句话也正好说完。' },
  { id: 'curse-as-love', text: '把最深的爱写进一句骂人的话，再让它多年后字面成真。', why: '网文乙 #1072：她流着泪说一句骂人的话，那句话其实是夸他。' },
  { id: 'action-promise', text: '把承诺交给动作（碰拳、递烟、倒酒），把爱交给一件当年的小事。', why: '网文乙 #484：父子之间只说两个字，然后碰一下拳；父亲的爱埋在二十年前产房外那一声喊里。' },
  { id: 'useless-deed', text: '无解的处境里，让主角做一件没用的小事，并且认真做。', why: '网文乙 #299：某乙是鬼，不吃人会饿死；某甲只按了一下遥控器，把天花板变成天井，给一颗星起名"某乙星"。' },
  { id: 'naming-shift', text: '称呼切换一次，就是一次卸妆。', why: '网文乙 #484 把称呼从"爸爸"换成"男人"，换完那一句里一个字都不许提情绪——只写他不再开口。' },
]

/** 书级标尺：量整本书，别量单章。 */
export const EMOTION_METRICS = [
  { key: 'endShort', label: '章末尾段 ≤10 字占比', human: [0.28, 0.37], plain: 0.11, unit: '%', note: '两本 28%–37%，爽文参照 11%。这是"章尾要塌下去"。' },
  { key: 'endDialog', label: '章末停在台词上的占比', human: [0.33, 0.46], plain: 0.29, unit: '%', note: '情感向更爱用人物的话收尾。' },
  { key: 'behaveRatio', label: '行为证据 ÷（行为+情绪标签）', human: [0.70, 0.80], plain: 0.70, unit: '', note: '低于 0.5 就是明显在"命名情绪"（两本的 p10 分别是 0.50 / 0.36）。' },
  { key: 'paraMedian', label: '段长中位', human: [21, 25], plain: 34, unit: '字', note: '情感向段落明显更短。' },
  { key: 'dialogue', label: '对话比', human: [0.23, 0.25], plain: 0.15, unit: '%', note: '情感向对话更多。' },
]

/** 两派刀法。句法完全相反，信息结构一致。选一个当底子，别混。 */
export const KNIFE_SCHOOLS = [
  {
    name: '快刀（网文）',
    from: '《网文甲》《网文乙》40 例',
    unit: '一章一刀',
    surface: '短段（段中位 21–25 字）、短句率 27–30%、十连短段、感叹号 5–6‰',
    moves: [
      '刀落在章末最后一行，或全章 75% 之后（38 例里 24 例）',
      '希望最后一手在章内付清：赢了／救活了／文件递到手上',
      '死讯交给系统面板、一张名单、一个刚领到面包的孩子',
      '主角反应是生理的：吃土、耳鸣、想封闭感情连报三次失败',
      '余震隔 1–3 章，换人写',
    ],
  },
  {
    name: '慢刀（作家丙）',
    from: '《长篇甲》《长篇乙》14 例',
    unit: '一本书七刀，间距递减',
    surface: '分段极端不均匀（一句台词成一段，段中位 17–34 字，叙述段可到 400–550 字）、句均 30–34 字、短句率 2–13%、**感叹号 0–0.4‰**（网文 5–7.4‰）',
    moves: [
      '死亡间距递减：16% → 32% → 35% → 66% → 85% → 89% → 89% → 93% → 97%',
      '七次至亲之死，主角只有一次在场；死讯靠外人一句话，而且一句比一句短（7 字→2 字）',
      '希望最后一手跨章：先写儿子一天能跑五十里，再写他躺在坑里"越看越小"',
      '主角反应是测量：尺寸、重量、温度、位置——四样各管一种情绪',
      '余震隔几十年：同一句吆喝牛的话，开头读者不懂，结尾全懂',
    ],
  },
]

/** 慢刀派（作家丙）的条文。 */
export const SLOW_KNIFE_RULES = [
  {
    id: 'physical',
    text: '用物理量代替情绪词：尺寸、重量、温度、位置。',
    why: '变「小」（越看越小，像是某丁才把他生出来）是"不该这么小"；变「轻」（扶着她像扶着一捆柴禾）是"不该这么轻"；「一截一截凉下去」是"正在走"；「那张床是用砖头搭成的」是"他不该在这儿"。四样各管一种，读者自己换算。',
  },
  {
    id: 'shorter-report',
    text: '死讯由外人一句话送到，而且一次比一次短。',
    why: '「老爷怕是不行了。」（7 字，连"死"都没有）→「某丙快不行了，在医院。」（12 字）→「听不到心跳。」（6 字）→「死了。」（2 字）。死亡在语言里越来越轻，读者身上越来越重。',
  },
  {
    id: 'name-shift',
    text: '改称呼就是哭。平时的名字，死到临头改成"我儿子"。',
    why: '《某长篇》里"我儿子"出现 23 次，其中 14 次挤在某丙从输血到埋葬的那 68 段里（占全书 5.4% 的篇幅，密度十倍）。所有格反复出现的地方，就是哭声的位置。',
  },
  {
    id: 'handset',
    text: '刀落地之后立刻把话筒交给不懂事的人。',
    why: '爹死→某己问"是风吹的吗"；某戊死→某庚以为爹喊他干活，"叫我干什么""知道啦"；某己死→某戊说"我要大的，他们给了我小的"。这些接手句都极短且不带情绪词——短句长在人物嘴里，不长在作者笔下。',
  },
  {
    id: 'no-exclaim',
    text: '把感叹号压到一个数量级以下：一部书 0–0.4‰。',
    why: '《长篇甲》74,932 字、《长篇乙》130,207 字，感叹号都是 0 个；《长篇丙》96,875 字里有 39 个（0.40‰）。32 篇中短篇三十年最高 2.8‰。对照网文 5–7.4‰。用他自己的话："它的力量不是来自于喊叫，也不是来自于进攻，而是忍受。"感叹号是作者替读者喊，喊完读者就不喊了。',
  },
  {
    id: 'second-time',
    text: '同一个句子，让读者听第二遍。',
    why: '开头"某戊，某丙不要偷懒；某丁，某己耕得好；某庚也行啊。"结尾"今天某丙，某戊耕了一亩，某丁，某己耕了也有七、八分田……"。开头读者一个字都不懂，结尾全懂，中间一个字都不提醒。',
  },
]

const POS_RE = /因为|所以|原来|这意味着|也就是说|换句话说|之所以|其实|事实上|说明|证明|显然|可见|有时候|真正的|这就是|所谓的|与其说|不如说/
const EMOTION_LABEL_RE = /悲伤|伤心|难过|痛苦|绝望|悲恸|哀伤|心痛|心碎|愤怒|恐惧|害怕|惊恐|开心|高兴|喜悦|激动|感动|委屈|愧疚|羞愧|不安|焦虑|孤独|落寞|欣慰|惆怅|苦涩/

/**
 * 刀卡这一层能写哪些键 —— **和 normalizeKnife 是同一份契约，所以放在同一个文件里**。
 *
 * 为什么不是抄在 index.js 的 schema 里：schema 为了省上下文把深层字段折叠成一句话，
 * 折叠之后写错键名（hop / blows / higlight）就没有任何东西会拦，回执照样说"大纲已更新"，
 * 刀卡一个字都没进去。所以这里既当 schema 的 properties（模型看得见），也当写入前的
 * 键名闸（写错就报错并列出合法键）。加字段时改这里 + normalizeKnife，两处都在本文件里，
 * 不会出现"schema 加了、闸没加"或反过来的漂移。
 *
 * hope 带 required：40 例刀卡里 40 例都有"希望最后一手"，漏了它就是一张空刀卡；
 * 拼错成 hop 由键名闸挡，压根没写由必填闸挡（见 index.js 的 missingRequired）。
 */
export const KNIFE_FIELDS = [
  { key: 'setup', hint: '铺垫（从第几章起靠什么攒的）' },
  { key: 'hope', required: true, hint: '希望最后一手（读者以为会好的那一下，40 例里 40 例都有，必填）' },
  { key: 'blow', hint: '落点（刀落在哪一句/哪个动作）' },
  { key: 'at', hint: '落点位置 0–1（38 例里 24 例在 0.75 之后，标在前段要理由）' },
  { key: 'carrier', hint: '载体（够不着的手/实物/第三方的话/系统提示）' },
  { key: 'silence', hint: '不写哭写这个' },
  { key: 'echo', hint: '余震放第几章' },
  { key: 'exit', hint: '章末停在哪' },
]

/**
 * 只认"真的写了一个数"。
 *
 * 上一版是 `const at = Number(raw.at)`，而 `Number(null) === 0`、`Number('') === 0`、
 * `Number(false) === 0`（`Number(undefined)` 才是 NaN）。于是**每一张没标落点的刀卡
 * 落地时 at 都变成 0**：
 *   · `knifeCheck` 恒报一条「落点标在章内 0%，属于前段」的假警（0 < 0.5）；
 *   · `knifeLines` 把「（章内约 0% 处）」写进 `novel_context`，模型照着这句话去安排节奏。
 * 现在 null / '' / 未填 / 布尔 一律回到 null（=没标），只有 number 和数字字符串算标了。
 * 注意 `0` 仍然算标了——真有人把刀放在第一段，那是要报出来给他看的，不是没填。
 */
function numOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const t = value.trim()
    if (!t) return null
    const n = Number(t)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** 归一化章卡上的 knife 声明。没填就是 null —— 不逼人写卡。 */
export function normalizeKnife(raw) {
  if (!raw) return null
  if (typeof raw === 'string') {
    const text = raw.trim()
    return text ? { setup: '', hope: '', blow: text, at: null, echo: null, carrier: '', silence: '', exit: '' } : null
  }
  if (typeof raw !== 'object') return null
  const str = (v) => String(v == null ? '' : v).trim()
  const at = numOrNull(raw.at)
  const echo = numOrNull(raw.echo)
  const out = {
    setup: str(raw.setup),
    hope: str(raw.hope),
    blow: str(raw.blow),
    carrier: str(raw.carrier),
    silence: str(raw.silence),
    exit: str(raw.exit),
    at: at != null && at >= 0 && at <= 1 ? at : null,
    echo: echo != null && echo > 0 ? Math.round(echo) : null,
  }
  const any = Object.values(out).some((v) => (typeof v === 'string' ? v : v != null))
  return any ? out : null
}

/** 把 knife 声明变成写作期的硬约束（塞进章卡那段）。 */
export function knifeLines(knife, chapterNo) {
  if (!knife) return []
  const L = []
  L.push('')
  L.push('## 这一章要发刀（结构已声明，写的时候逐条对上）')
  if (knife.setup) L.push(`- **铺垫**：${knife.setup}`)
  if (knife.hope) L.push(`- **必须有的那一手（看起来要好了）**：${knife.hope}`)
  // 落点位置：标了才写百分比。没标就直说没标——以前 null 被读成 0，
  // 这里会写出「（章内约 0% 处）」，模型照着这句把刀挪到第一段。
  if (knife.blow) {
    L.push(`- **落点**：${knife.blow}${knife.at != null ? `（章内约 ${Math.round(knife.at * 100)}% 处）` : '（没标章内位置：补一个 0–1 的 at，写完才好核对是不是在后段）'}`)
  }
  if (knife.carrier) L.push(`- **载体**：${knife.carrier}`)
  if (knife.silence) L.push(`- **不写哭，写这个**：${knife.silence}`)
  if (knife.echo) L.push(`- **余震**：第 ${knife.echo} 章再说${knife.echo === chapterNo ? '（章号和本章相同，等于当场结算——通常这是错的）' : ''}`)
  if (knife.exit) L.push(`- **章末停在**：${knife.exit}`)
  L.push('- **硬要求**（这几条不是风格偏好，是那两本书里刀刃不钝的原因）：')
  L.push('  1. 那一手希望必须在刀之前写足，让读者先信一次；希望要具体、有价钱、有经手人，不能是"好像还有转机"。')
  L.push('  2. 落点用一句、单独成段。不解释、不抒情、不总结。')
  L.push('  3. 不许让旁白命名情绪（"他很悲伤""语言安慰是弱者的妥协"）。写身体、写动作、写够不着。')
  L.push('  4. 不许在本章解释机制或设定。要解释，放到后面的章。')
  L.push('  5. 在场的人不许扑上去抱、不许喊名字、不许跪地嘶吼。写他做错的那一下（扑空、吃土、关灯、喊错名字）。')
  L.push('  6. 章末停在实物、动作或一句短台词上，不停在总结句上。')
  return L
}

/**
 * 声明式检查：只看卡上填了什么，以及落点之后那几段有没有解释句。
 * 不做"这一刀疼不疼"的判断——那件事机器做不到（见文件头）。
 */
export function knifeCheck(card, text) {
  const knife = normalizeKnife(card && card.knife)
  const issues = []
  if (!knife) return { declared: false, issues }
  const add = (level, msg, fix) => issues.push({ level, msg, fix })
  if (!knife.hope) {
    add('bad', '声明了发刀但没写"希望最后一手"', '40 例里 40 例都有这一手。补一句：读者以为会好的那一下具体是什么。')
  }
  if (!knife.blow) {
    add('warn', '声明了发刀但没写落点', '写清楚刀落在哪一句／哪一个动作，否则写完没人能核对。')
  }
  // 落点位置：**只有真标了一个数**才判。
  //
  // 卡上写了 at 但写成了读不懂的东西（'一半'、'后段'、1.5、一个对象），
  // 与"压根没标"是两件事：前者要报出来（否则用户以为标上了），后者不判、也不许
  // 用 0 代替（C26：以前没标一律当 0，于是每张刀卡都恒报"落在前段 0%"）。
  const rawAt = card && card.knife && typeof card.knife === 'object' ? card.knife.at : undefined
  const atGiven = rawAt != null && String(rawAt).trim() !== ''
  if (atGiven && knife.at == null) {
    add('warn', `落点位置（at）看不懂：${String(rawAt).slice(0, 12)}`, 'at 要写 0–1 之间的小数（0.88 = 章内 88% 处）。现在按"没标"处理，不判前段后段。')
  }
  if (knife.at != null && knife.at < 0.5) {
    add('warn', `落点标在章内 ${Math.round(knife.at * 100)}%，属于前段`,
      '38 例里只有 5 例落在前 1/3，而且都是铺垫在几十章之前就付清了的。新刀放在后段。')
  }
  if (knife.echo != null && card && knife.echo === Number(card.no)) {
    add('warn', '余震章号 = 本章', '余震不要当场结算。换人、隔章，或者让第三者隔几十章当闲话讲。')
  }
  // 落点之后的解释句
  const body = String(text || '')
  if (body) {
    const paras = body.split(/\n+/).map((s) => s.trim()).filter(Boolean)
    let at = -1
    if (knife.blow) {
      const keys = knife.blow.replace(/\s/g, '').slice(0, 12)
      if (keys.length >= 3) {
        at = paras.findIndex((p) => p.replace(/\s/g, '').includes(keys))
      }
    }
    if (at < 0 && knife.at != null) at = Math.floor(paras.length * knife.at) - 1
    if (at >= 0 && at < paras.length - 1) {
      const after = paras.slice(at + 1, at + 4)
      const hits = after.filter((p) => POS_RE.test(p))
      if (hits.length) {
        add('warn', `落点之后 3 段内出现解释／总结句（${hits.length} 处）`,
          `"${hits[0].slice(0, 30)}…" —— 刀后解释会把疼换成理解。要么删，要么挪到后面的章。`)
      }
    }
    const labels = (body.match(EMOTION_LABEL_RE) || []).length
    if (knife.blow && at >= 0) {
      const knifePart = paras.slice(Math.max(0, at - 2), at + 1).join('')
      const inKnife = (knifePart.match(EMOTION_LABEL_RE) || []).length
      if (inKnife >= 2) {
        add('warn', `落点前后 3 段里命名情绪 ${inKnife} 次`, '那两本书的刀章里，情绪标签几乎为零。改名称为动作。')
      }
    }
    void labels
  }
  return { declared: true, issues }
}

export function renderKnifeGuide() {
  const L = []
  L.push('# 发刀子')
  L.push('')
  L.push('来源：《网文甲》《网文乙》40 例刀逐例解剖，加《长篇甲》《长篇乙》14 例纯文学对照。先说一条最重要的：**刀子的力量不在句法层。**')
  L.push('')
  L.push('**这套东西不挂题材闸。** 没有任何一条规则是"某题材专用"。插件里不读 `genre`——要不要发刀由你判断，章卡上写了 `knife` 才有那六条硬要求，不写也不拦着写正文。题材决定的不是"能不能发刀"，是"刀长什么样"（玄幻死一个人、言情散一段关系、悬疑揭一个真相、都市熄一家店，都是刀）。题材闸只装在文风标尺那一侧，因为标尺量的是"这本书长什么样"，刀子校的是"信息结构对不对"。')
  L.push('')
  L.push('我拿四本最著名的刀章去测断句，结果完全相反——网文甲 #1172 段长中位 33 字、最长连续短段 2；网文乙 #569 段长中位 11 字、最长连续短段 10；《长篇甲》段长中位 18 字（台词一句成段，叙述段却可到 402 字）、**感叹号 0.0‰**；《长篇乙》段中位 40 字（最长段 553 字）、短句率 2%、**感叹号也是 0.0‰**。')
  L.push('也就是说：一个作者可以靠"碎"落刀，也可以靠"整"落刀，甚至同一本书里段落长短相差几十倍。')
  L.push('所以"短句排比"不是刀子的必要条件，任何靠断句密度或感叹号密度做判定的检测器都是错的。')
  L.push('')
  L.push('## 七拍')
  for (const b of KNIFE_BEATS) {
    L.push(`- **${b.label}**：${b.ask}。${b.why}`)
  }
  L.push('')
  L.push('## 落点在哪')
  L.push('38 例给得出位置：**24 例在全章 75% 之后**，其中 **9 例就在最后一行**；只有 **5 例**在前 1/3，而那 5 例的铺垫都在几十章之前就付清了（网文乙 #1799 有人从第 1592 章起三次说同一句"让我来做第一个"。）')
  L.push('')
  L.push('## 条文')
  for (const r of KNIFE_RULES) L.push(`- **${r.text}**\n  ${r.why}`)
  L.push('')
  L.push('## 两派刀法（句法相反，信息结构一致；选一个当底子，别混）')
  for (const s of KNIFE_SCHOOLS) {
    L.push('')
    L.push(`**${s.name}** —— ${s.from}，单位是「${s.unit}」。底层：${s.surface}`)
    for (const m of s.moves) L.push(`- ${m}`)
  }
  L.push('')
  L.push('## 慢刀派条文（作家丙）')
  for (const r of SLOW_KNIFE_RULES) L.push(`- **${r.text}**\n  ${r.why}`)
  L.push('')
  L.push('## 二十四条反例的病根排序')
  L.push('- **旁白替读者命名或总结**（8/24）——头号杀手。')
  L.push('- **撤销与大喘气**（6/24）："他死了。"→下一章"其实还活着"。')
  L.push('- **刀后立刻讲解机制**（3/24）：疼被解释成了聪明。')
  L.push('- **同一个死法用两遍**（2/24）。')
  L.push('- **给了尸体，没给死者**（1/24）：路人甲的死写得像至亲。')
  L.push('- **剩下四条**：用伤害数字把情绪切成段、把歌词抄进正文、让反派自辩说出口、死被太快回收。')
  L.push('')
  L.push('## 怎么用')
  L.push('章卡上加 `knife`，写的时候 `novel_context` 会把它变成硬要求：')
  L.push('')
  L.push('```js')
  L.push('novel_outline({ chapters: [{')
  L.push('  no: 42, goal: "…", conflict: "…", turn: "…", ending: "…",')
  L.push('  knife: {')
  L.push('    setup: "从第 31 章起，他一直答应给她买一双红鞋",')
  L.push('    hope: "鞋买到了，她说等春天穿",')
  L.push('    blow: "她把鞋放进棺材里",')
  L.push('    at: 0.88, carrier: "实物——一双没穿过的鞋",')
  L.push('    silence: "他蹲下来把鞋带系好，系了两遍",')
  L.push('    echo: 51,')
  L.push('  },')
  L.push('}] })')
  L.push('```')
  L.push('')
  L.push('`novel_audit` 会检查三件能查的事：有没有"希望最后一手"、落点是不是在前段、落点之后 3 段有没有解释句。')
  L.push('**它不判断这一刀疼不疼** —— 那件事我试了两个检测器都失败，不再往插件里塞假检测器。')
  return L.join('\n')
}

export function renderEmotionGuide() {
  const L = []
  L.push('# 写情感')
  L.push('')
  L.push('来源：《网文甲》《网文乙》24 例情感场面。情感戏不是抒情戏，是**物件戏**。')
  L.push('')
  L.push('## 条文')
  for (const r of EMOTION_RULES) L.push(`- **${r.text}**\n  ${r.why}`)
  L.push('')
  L.push('## 书级标尺（量整本，别量单章）')
  L.push('')
  L.push('| 维度 | 情感向（两本实测） | 爽文参照 | 说明 |')
  L.push('| --- | --- | --- | --- |')
  for (const m of EMOTION_METRICS) {
    const human = m.unit === '%' ? m.human.map((v) => `${Math.round(v * 100)}%`) : m.human.map((v) => `${v}${m.unit}`)
    const plain = m.unit === '%' ? `${Math.round(m.plain * 100)}%` : `${m.plain}${m.unit}`
    L.push(`| ${m.label} | ${human.join('–')} | ${plain} | ${m.note} |`)
  }
  L.push('')
  L.push('## 三条不能反用的')
  L.push('1. **章尾收敛只当书级标尺。** 网文甲 #1172 末段是一句 43 字的长台词，照样是全书最狠的一刀。')
  L.push('2. **"章末不解释"不是特色，是底线。** 三本书末 5 段的解释词密度 p50 全是 0.00‰（章前半是 1.0–1.5‰）。它只能当下限。')
  L.push('3. **两本书的刀法不能混用。** 网文甲越冷越狠（段长 33、对话比 23%、绝不靠短句落刀），网文乙越碎越痛（段长 11、对话比 25%、十连短段）。混着学，两样都不像。')
  return L.join('\n')
}
