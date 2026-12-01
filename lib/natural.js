/**
 * 自然度审计。
 *
 * ## 为什么不塞进 audit.js
 *
 * 体检（`lib/audit.js`）判的是**结构**：该有的有没有、冲突没冲突、能不能上架。
 * 它的每条结论都是"这里缺了东西"或"这里有矛盾"，改法是确定的。
 *
 * 这里判的是**叙述行为**：有没有把读者该自己完成的那一步替他完成。它没有"错"，
 * 只有"这一章相对这本书自己，某种行为变多了"。所以：
 *
 *   - 这里**永远不出 bad**。自然度不参与"必须处理"的统计，关掉它不影响上架判断。
 *   - 这里**不出总分**。分数会变成优化目标，模型会反过来迎合分数（把段尾全删了
 *     一样难看）。只给"高于本卷中位值 31%"这种趋势，比的是这本书自己。
 *   - 每个问题都带**原文片段 + 字符区间**。作者能一眼判"这是误报"，也能一键保留。
 *
 * ## 能测的和不能测的
 *
 * 能测的：同一句里"动作 → 情绪命名"两件事都写了、连续五段段尾都是结论句、
 * 一整个段落里因果六环一环不落、连续四句对话只在递信息、这一章的感官细节
 * 低于同卷中位数。
 *
 * 不能测的：「这句话不好」「这个比喻假」。硬查出来的一定是误报，所以这里不做，
 * 只给代理指标和证据，判断权留给作者。
 *
 * ## 误报的四个出口
 *
 * 1. 转折词豁免：`他握拳。愤怒没消失。` 里第二句是对照，不是解释。
 * 2. 台词豁免：人物嘴上直说情绪，是人物性格，不是叙述者替读者解释。
 * 3. 作者保留记录：判过一次"保留"的写法（同类型 + 文本相似），下次不再报。
 * 4. 相对基线：只在"比这本书自己平时的写法更密"时才提，不用绝对阈值。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { countWords, dialogueSpans, EMOTION, stripDialogue } from './text.js'
import { chapterFileRel, readChapterText, resolveBookPath } from './store.js'
import { voiceReport } from './speech.js'
import { detectHookKind } from './hook.js'

/** 决策文件名。跟 `_auto.json` 一个思路：不进 novel.json。 */
export const NATURAL_FILE = '_natural.json'

// ---------------------------------------------------------------------------
// 词表
// ---------------------------------------------------------------------------

/**
 * 情绪状态词：**作者直接命名**的那个东西。
 *
 * 和 text.js 的 EMOTION 不是一回事：那边用来量"情绪真空还是情绪说明书"，
 * 这里用来判"这一句里动作已经表达过了，后面又把它命名了一遍"。
 * 所以这里放的是"可以当结论说的词"，不包括"发麻""发凉"这类身体反应（那些在下面）。
 */
export const EMOTION_STATES = [
  ...new Set([
    ...EMOTION,
    '欣慰', '失望', '感动', '震怒', '崩溃', '煎熬', '释然', '怅然', '惶恐', '窘迫',
    '羞愤', '不甘', '无力', '麻木', '空虚', '踏实', '烦躁', '恼怒', '哀伤', '悲凉',
  ]),
]

/**
 * 身体动作与生理表现：**已经在表达情绪**的那些。
 *
 * 判据是"读者看见这个动作就知道他什么感觉"。所以「握拳」「咬牙」「发抖」「低头」
 * 在，而「走过去」「坐下」不在——后者是中性动作，不承载情绪。
 *
 * 这里刻意收了**词根**（握紧、攥、低头）而不只是完整短语：中文动作变体太多，
 * 「握拳」和「握紧拳头」是同一个动作，只收前者的话后者永远匹配不上——
 * 实测第一版就是这样漏掉「他握紧拳头，脸色发白，心里充满了愤怒」的。
 * 反过来也不能收到「嘴角」「喉咙」这种名词：那会把「她嘴角沾了米粒」也算进来。
 *
 * ## 缺席不是动作（本版）
 *
 * 这一版把「没说话」「一句话也没说」「沉默」「不敢看」「没敢看」删掉了。
 * 判据是这个函数在上面承诺的那句"读者看见这个动作就知道他什么感觉"——
 * 沉默当然也传递情绪，但它**没有动作**，而"动作已经把情绪写出来了，作者又命名一遍"
 * 这个结论必须真的有一个动作在前。把它算进动作词表，报出来的第一条就是
 * 「他记得十二月那几天……」这类句子：前一句只是"没说话"，根本没有动作与被解释的东西，
 * 结论里的"动作（没说话）已经把情绪写出来了"是硬凑的（实测《某长篇》ch5）。
 * 连带后果比误报更糟：这条 finding 的 metrics 里 emotionTerms 是空的，
 * 于是"情绪重复解释"这个类型的统计被一批准情绪的东西撑大。
 */
export const BODY_ACTIONS = [
  '握拳', '握紧', '攥', '捏紧', '掐', '咬牙', '咬住',
  '发抖', '颤抖', '哆嗦', '打颤', '发颤',
  // 「低头」和「低下头」不是同一个字符串——"低下头"里"低"和"头"被"下"隔开了。
  // 中文里这种"动词 + 下/上 + 部位"的形态非常常见，只收一个永远匹配不到另一个。
  '低头', '低下头', '低了头', '低下头去',
  '垂下眼', '垂眼', '别过脸', '移开视线', '避开目光',
  '脸色发白', '脸色变', '脸白', '血色',
  '红了眼', '眼睛红', '眼眶热', '哽咽', '哽住', '咽了口',
  '深吸一口气', '深吸', '屏住呼吸', '喘不过气', '手指发凉', '后背发凉', '头皮发麻',
  '笑了笑', '笑了一下', '扯了扯嘴角', '笑容僵', '笑容凝',
  // 「愣了」「僵住」「站住」「停住」收在这里，是从"镜头里能看见的一拍"这个判据来的：
  // 读者看得见他停下来了。它们不是动作戏，但不是缺席。
  '愣了', '僵住', '站住', '停住',
  '揉了揉脸', '捂住脸', '闭上了眼', '闭上眼', '闭眼', '叹了口气', '叹气',
]

/**
 * 心理解释词：作者**替读者总结**的那些。
 *
 * 「心里」「意识到」「明白了」本身不是病——病的是它们紧跟在一个已经写完的动作后面。
 * 「她低下头。她意识到自己错了。」＝ 动作说完了，作者不放心，再总结一遍。
 *
 * **心理解释 ≠ 情绪命名**（本版）。前者是"他在想什么"，后者是"他什么感觉"。
 * 1.9.0 把两者混在 `emotion_explained` 一条里，实测《长篇甲》+《长篇乙》
 * 两本书共 19 条里 15 条（79%）正文里根本没有情绪词，报的全是"他记得…""他明白了…"。
 * 现在纯心理的另出一条 `mind_explained`（info 级）：它提示的东西不同——
 * 不是"情绪被重复命名了"，是"这一拍该给画面，作者给了一句心里话"。
 *
 * 这里**不收**「说明 / 意味着 / 表明 / 证明了 / 可见」：那几个不是心理动词，
 * 是解释连接词（在 CLOSURE_MARKS 和 text.js 的 EXPLAIN_LINKS 里各有一份）。
 * 收进来的后果实测过：一句「低头把操作说明又理了一遍」里，"操作说明"是名词，
 * 却被当成"他在心里解释了一遍"，报成 82% 确信的情绪解释。
 */
export const MIND_VERBS = [
  '心里', '内心深处', '心底', '心中', '心头', '脑海里', '脑中',
  '意识到', '察觉', '发觉', '明白', '明白了', '懂了', '知道自己', '清楚',
  '感到', '感觉到', '感受到', '体会到', '记得', '忘了', '想起',
]

/** 动机连词：动作 + 它 = 作者把动机也写了。 */
export const MOTIVE_LINKS = ['因为', '为了', '是因为', '是由于', '为的是', '之所以', '缘故', '是因为他', '是因为她']

/** 段尾结论的典型形状。命中即"这一段最后一句是总结而不是画面"。 */
export const CLOSURE_MARKS = [
  '这意味着', '也就是说', '换句话说', '换言之', '这说明', '一切都说明', '事情变得清楚',
  '显然', '说到底', '归根结底', '总之', '从此', '从那以后',
  '终于明白', '这才明白', '这才意识到', '她意识到', '他意识到', '终于懂了',
  '他明白了', '她明白了', '他知道了', '她知道了',
  '已经不重要了', '再也不重要', '只剩下', '再也回不去',
]

/** 转折词：两句之间出现它，就不是"解释"，是对照。 */
export const TURN_WORDS = ['但', '却', '然而', '可是', '不过', '偏偏', '反而', '倒是', '虽然', '尽管', '即使', '哪怕']

/** 回避与闪躲：台词里出现它，说明这句不是"直答"。 */
export const EVADE_WORDS = [
  '不知道', '不清楚', '不能说', '不好说', '没什么', '随便', '看情况', '再说吧',
  '你觉得呢', '你猜', '也许', '可能吧', '大概', '也许吧', '算了', '随你',
]

/** 感官通道：数"这一章动用了几个"。 */
export const SENSES = {
  视: ['看见', '看到', '瞧', '望', '盯', '瞥', '亮', '暗', '光', '影', '颜色', '红', '白', '黑', '灰'],
  听: ['听见', '听到', '响声', '声音', '响', '吵', '静', '嗡', '哗', '叮', '噪', '吼', '喊'],
  嗅: ['气味', '味道', '腥', '香', '臭', '霉', '烟味', '闻到'],
  味: ['嘴里', '舌尖', '苦', '甜', '咸', '涩', '尝', '咬了一口'],
  触: ['冷', '热', '烫', '凉', '湿', '硬', '软', '粗糙', '光滑', '扎', '痒', '麻', '疼', '痛'],
}

/** 打断与停顿：人物没把话说完，是最像真人的地方。 */
export const INTERRUPT_MARKS = ['——', '…', '打断', '抢过', '没说完', '顿了顿', '停了一下', '咽回去', '没往下说']

/** 规则类型 → 中文名。也决定了渲染顺序。 */
export const NATURAL_TYPES = {
  emotion_explained: '情绪重复解释',
  // 本版从 emotion_explained 里拆出来的：动作之后补一句心理，不是补一份情绪。
  // 排在情绪后面，是因为它是同一处病灶的轻症，面板上要挨着看。
  mind_explained: '动作后补心理',
  motive_explained: '动作后补动机',
  paragraph_closure: '段尾结论过密',
  causal_chain: '因果链过完整',
  dialogue_flat: '对话只在递信息',
  dialogue_direct: '每问必直答',
  scene_thin: '场景细节稀薄',
  chapter_tied: '章末全部交代完',
  voice_same: '人物说话没差异',
}

const TYPE_ORDER = Object.keys(NATURAL_TYPES)

// ---------------------------------------------------------------------------
// 切分（带字符偏移）
// ---------------------------------------------------------------------------

/** 段落：按换行切，保留在正文里的绝对偏移。 */
export function splitParagraphs(text) {
  const s = String(text || '')
  const out = []
  const re = /[^\n]+/g
  let m
  while ((m = re.exec(s))) {
    const raw = m[0]
    const lead = raw.length - raw.trimStart().length
    const body = raw.trim()
    if (!body) continue
    out.push({ start: m.index + lead, end: m.index + lead + body.length, text: body })
  }
  return out
}

/**
 * 句末标点之后**仍然属于这一句**的字符：收尾引号与收尾括号。
 *
 * 为什么 `”` 必须在这里（本版修的）：中文小说的标准写法是
 * `“走吧。”他攥紧拳头，心里充满了愤怒。` —— `。` 后面紧跟一个收尾引号。
 * 旧表里没有 `”`，切句时 `“走吧。` 就断在这里，下一句变成 `”他攥紧拳头…`。
 * 而 `”` 这个字符的位置**落在引号区间内部**（区间是含引号的 `[start, end)`），
 * 于是 buildDialogueMask 把这一整句判成台词（inDialogue = true）——
 * 叙述句被当成人物说的话，而"台词里直说情绪不算叙述者解释"是三条判据的豁免条件，
 * 结果是**情绪重复解释 / 动作后补心理 / 动作后补动机 在 “” 写法的稿子上全部静默关掉**。
 * 同一张表里已经有 `」` `』` `"`，唯独漏了中文最常用的那个收尾引号。
 *
 * 一并补上 `’`（中文单引号收尾）、`】` `》`（收尾括号）：它们的形态和 `）` 一样，
 * 都是"这句话已经完了"的记号。
 */
const SENT_TAIL = new Set(['。', '！', '？', '!', '?', '…', '"', '”', '’', '」', '』', '）', ')', '】', '》'])

/**
 * 句子：按句末标点切，保留绝对偏移。
 *
 * 为什么不用 text.js 的 splitSentences：那个只返回字符串，丢掉了位置。
 * 而这里的每条结论都必须能指回"第几章、第几个字到第几个字"——
 * 作者要能一眼看到原文，系统也要能在他改完之后认出"这条已经没了"。
 */
export function splitSentencesAt(body, base = 0) {
  const text = String(body || '')
  const out = []
  let from = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (!'。！？!?…'.includes(ch)) continue
    let j = i + 1
    while (j < text.length && SENT_TAIL.has(text[j])) j += 1
    const raw = text.slice(from, j)
    const lead = raw.length - raw.trimStart().length
    const piece = raw.trim()
    if (piece) out.push({ start: base + from + lead, end: base + from + lead + piece.length, text: piece })
    from = j
    i = j - 1
  }
  const rest = text.slice(from)
  const lead = rest.length - rest.trimStart().length
  const piece = rest.trim()
  if (piece) out.push({ start: base + from + lead, end: base + from + lead + piece.length, text: piece })
  return out
}

/** 句子落在哪些对话区间里。台词里直说情绪是人物性格，不是叙述者解释。 */
function buildDialogueMask(text) {
  const spans = dialogueSpans(String(text || ''))
  return (pos) => spans.some((sp) => pos >= sp.start && pos < sp.end)
}

function countIn(text, words) {
  const s = String(text || '')
  const hits = []
  for (const w of words) {
    let from = 0
    for (;;) {
      const at = s.indexOf(w, from)
      if (at < 0) break
      hits.push({ word: w, at })
      from = at + w.length
    }
  }
  return hits.sort((a, b) => a.at - b.at)
}

function uniq(list) {
  return [...new Set(list.filter(Boolean))]
}

// ---------------------------------------------------------------------------
// 单句分析
// ---------------------------------------------------------------------------

/**
 * 把"假心理词"等长掩掉，位置不变。
 *
 * 中文子串陷阱有两类，实测都踩过：
 *   1. 「他攥在手心里」里有"心里"，但那是"手心"+"里"，不是心理活动。
 *      （真稿第一条 warn 就是这么来的。）
 *   2. 「没往心里去」「放在心上」「心里有数」是**习语**，整体是"不在意"，
 *      拿它当"作者在命名情绪"就是误报。
 *   3. 「睡得不安稳」里的"不安"是"不稳"的一部分，说的是睡眠质量，不是命名情绪。
 *      这个掩码**只能做到这么窄**：真稿里还有「那五千块，他花得不安稳」——
 *      那一句是货真价实的不安，把"不安稳"整个掩掉会把真阳性一起杀掉。
 *      所以只认「睡(得)不安稳」，不认通用的"不安稳"。
 * 用等长占位替掉，后面的偏移量全部照旧可用。
 */
const TRAP_RE =
  /手心里|脚心里|掌心里|手心头|(往|放在|记在|搁在)心里|心里(去|有数|有底|打鼓|发毛|发怵|没底)|睡(得)?不安稳/g
function maskTraps(text) {
  return String(text || '').replace(TRAP_RE, (m) => m[0] + '\u3000'.repeat(m.length - 1))
}

/**
 * 一句话里出现了什么。
 *
 * `emotion` 只在**叙述**里算：台词里的"我很害怕"是人物在说话，不是作者在解释。
 * 这不是宽松，是因为台词直说情绪本来就有另一个指标管（见 text.js 的 dialogueStats）。
 *
 * 每个词都带上它在句中的位置（*At）：判"重复解释"靠的不是有没有，而是**先后**——
 * 动作在前、情绪命名在后才是"补一句结论"；反过来（"恼火地按了两下鼠标"）是描写。
 *
 * `emotionStrong` / `emotionStrongAt`（本版）：**去掉状语用法之后**的情绪词。
 * "兴奋地"是修饰动作的，"兴奋"才是命名。原来只有一个整句级的 `emotionAdverbial`
 * 布尔值，判不了"这一句里既有命名又有状语"的情况；改成逐个命中词判，
 * `emotion_explained` 才能只认真的命名了情绪的那几句。
 */
function analyzeSentence(sent, inDialogue) {
  const t = sent.text
  const masked = maskTraps(t)
  const pick = (words) => countIn(masked, words).map((h) => h.word)
  const firstAt = (words) => {
    const hit = countIn(masked, words)[0]
    return hit ? hit.at : -1
  }
  const emotionHits = countIn(masked, EMOTION_STATES)
  // 「恼火地按了两下鼠标」：情绪在修饰动作，不是在命名情绪。
  // 这种句子里动作和情绪都是必要的，报出来就是纯误报。
  const isAdverbial = (hit) => masked.slice(hit.at + hit.word.length, hit.at + hit.word.length + 1) === '地'
  const strongAt = emotionHits.find((h) => !isAdverbial(h))
  // 复用同一份命中（不再扫第二遍）：情绪词在一句里多的时候，扫描是纯重复劳动。
  const emotion = uniq(emotionHits.map((h) => h.word))
  const body = pick(BODY_ACTIONS)
  const mind = pick(MIND_VERBS)
  const motive = pick(MOTIVE_LINKS)
  return {
    ...sent,
    inDialogue,
    emotion,
    // 这一句真的"命名"了情绪吗？只有这几个算数（见上面 emotionStrong 的说明）。
    emotionStrong: uniq(emotionHits.filter((h) => !isAdverbial(h)).map((h) => h.word)),
    body: uniq(body),
    mind: uniq(mind),
    motive: uniq(motive),
    emotionAt: emotionHits.length ? emotionHits[0].at : -1,
    emotionStrongAt: strongAt ? strongAt.at : -1,
    bodyAt: firstAt(BODY_ACTIONS),
    mindAt: firstAt(MIND_VERBS),
    emotionAdverbial: emotionHits.some(isAdverbial),
    words: countWords(t),
    isQuestion: /[？?]\s*$/.test(t) || /[吗呢吧]\s*[。？?！!]?\s*$/.test(t),
  }
}

// ---------------------------------------------------------------------------
// 规则：一类 —— 重复表达
// ---------------------------------------------------------------------------

/**
 * 「动作 → 情绪命名 → 心理解释」三件事挤在一起。
 *
 * 为什么要有距离：`他握紧拳头，脸色发白，心里充满了愤怒。` 三件事一句里，
 * 后两件都是多余的——读者已经从握拳和脸色读出来了。
 *
 * 但 `他握紧拳头。愤怒并没有消失。` **不能报**：第二句是"以为会消失"的对照，
 * 是主题句不是解释句。所以两句之间出现但/却/然而这类词就豁免。
 *
 * ## 一条规则，两种提示（本版）
 *
 * 1.9.0 的进门条件是"这一句有情绪词**或**心理动词"。于是「他记得十二月那几天……」
 * 这种纯心理、零情绪的句子也被报成"情绪重复解释"：两本书 19 条里 15 条（79%）
 * 正文根本没有情绪词，其中 6 条的动作还是"没说话"——"动作已经把情绪写出来了"
 * 这个前提整句都是假的。判据一错，后面所有建议（删掉命名情绪的那半句）
 * 也没法照着做：原文里根本没有那半句。
 *
 * 现在按"这句到底命名了什么"分成两条，**都必须先有一个动作**：
 *   - 命名的是一份情绪（而且不是"恼火地"这种状语）→ `emotion_explained`。
 *   - 命名的是一句心理（记得、明白、心里）      → `mind_explained`，只给 info。
 * 心理补写不是错，是"这一拍本可以给画面"；跟"情绪被重复命名"不是一回事，
 * 所以不能共用一个类型名，否则面板上那个数字永远说不清在数什么。
 */
function ruleNamingAfterAction(sentences, opts) {
  const out = []
  const win = Math.max(0, Number(opts.window) || 1)
  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i]
    if (s.inDialogue) continue
    // 只有"真的命名了情绪"或"真的写了心理"才进得来。
    // 状语形式的情绪（"恼火地"）不算命名，理由见 analyzeSentence 的 emotionStrong。
    const narrates = s.emotionStrong.length > 0
    const minds = s.mind.length > 0
    if (!narrates && !minds) continue
    const named = uniq([...s.emotionStrong, ...s.mind])

    // 同句：动作 + 情绪命名 / 动作 + 心理解释。
    //
    // 三条判据缺一不可，都是从真稿误报里长出来的：
    //   1. 动作必须**在前**（"他攥紧拳头，心里充满了愤怒"）。
    //      反过来的「他恼火地按了两下鼠标，又停住」是描写，不是补结论。
    //   2. 情绪不能是状语（「恼火地」修饰的是"按"，不是命名）。
    //      这一条不在下面这行判：进循环之前 `narrates` 已经只认 emotionStrong 了。
    //   3. 「攥在手心里」不算——那是"手心"+"里"（见 maskTraps）。
    const later = Math.max(s.emotionStrongAt, s.mindAt)
    const sameBoth = s.bodyAt >= 0 && later >= 0 && s.bodyAt < later
    if (sameBoth) {
      if (narrates) {
        out.push({
          type: 'emotion_explained',
          level: 'warn',
          confidence: 0.82,
          start: s.start,
          end: s.end,
          text: s.text,
          reason: `动作（${s.body.join('、')}）已经把情绪写出来了，同一句里又直接命名（${named.join('、')}）。`,
          suggestion: '保留动作，把直接命名情绪的那半句删掉或改成另一个具体表现（手、视线、说错的一个字）。',
          metrics: { distance: 0, emotionTerms: s.emotionStrong, mindTerms: s.mind, actionTerms: s.body },
        })
      } else {
        out.push({
          type: 'mind_explained',
          level: 'info',
          confidence: 0.66,
          start: s.start,
          end: s.end,
          text: s.text,
          reason: `动作（${s.body.join('、')}）已经把这一拍写完了，同一句里又补了一句心理（${s.mind.join('、')}）。`,
          suggestion:
            '把「心里/意识到/明白」那半句删掉，看读者还懂不懂——懂就该删。要留，就换成他说出口的一句话，或者下一个动作。',
          metrics: { distance: 0, emotionTerms: [], mindTerms: s.mind, actionTerms: s.body },
        })
      }
      continue
    }

    // 跨句：前一句是动作，这一句是情绪命名 / 心理补写
    for (let d = 1; d <= win; d += 1) {
      const prev = sentences[i - d]
      if (!prev || prev.inDialogue) continue
      if (!prev.body.length) continue
      const between = sentences.slice(i - d + 1, i).map((x) => x.text).join('')
      // 转折词 → 对照；「愤怒并没有消失」这种"没有/仍然 + 情绪"也是对照，
      // 不是把前面那句重说一遍。不放这个豁免，主题句会被当成解释句报出来。
      const counter = /(并没有|没有|仍在|仍然|依然|始终|从未|再也|反倒)/.test(s.text)
      if (counter || TURN_WORDS.some((w) => between.includes(w) || s.text.startsWith(w))) {
        continue
      }
      if (narrates) {
        out.push({
          type: 'emotion_explained',
          level: 'info',
          confidence: 0.56,
          start: s.start,
          end: s.end,
          text: s.text,
          reason: `上一句已经是动作（${prev.body.join('、')}），这一句又把它命名成${named.join('、')}。隔了 ${d} 句。`,
          suggestion: '如果删掉这一句读者仍然懂，就该删；如果它是对照（"愤怒并没有消失"），保留，并在面板上标记保留。',
          metrics: { distance: d, emotionTerms: s.emotionStrong, mindTerms: s.mind, actionTerms: prev.body },
        })
      } else {
        out.push({
          type: 'mind_explained',
          level: 'info',
          confidence: 0.45,
          start: s.start,
          end: s.end,
          text: s.text,
          reason: `上一句是动作（${prev.body.join('、')}），这一句没有接着往下写，而是转成一句心理（${s.mind.join('、')}）。隔了 ${d} 句。`,
          suggestion:
            '这里是"该给画面还是给心里话"的选择，不是错。想试的话：把这句改成他手上的下一个动作，让读者自己把"他在想什么"补出来；留着也行，但连着几章都这样，读起来会像有人在旁边解说。',
          metrics: { distance: d, emotionTerms: [], mindTerms: s.mind, actionTerms: prev.body },
        })
      }
      break
    }
  }
  return out
}

/**
 * 动作后面紧跟"因为/为了"——作者把动机也写了。
 *
 * 这条**永远不硬判**：中文小说里"她关上门，因为她不想再听见那个声音"完全可以是
 * 正常叙述，甚至是必要的。所以只标 info + 低置信度，提示"待判断"。
 *
 * 关键是下面这个豁免：如果"因为"后面接的是**一个画面**而不是一句解释，就不能报。
 * 实测真稿里就有一条 ——「项目的内部代号是他起的——因为那东西在黑屋子里亮着」：
 * 原因是可见的（亮着、照多远），读者自己就能懂，这不是替读者总结。
 * 判据：后半截没有心理动词/情绪命名，却有数字或感官词。
 */
function ruleMotiveExplained(sentences) {
  const out = []
  for (const s of sentences) {
    if (s.inDialogue) continue
    if (!s.motive.length) continue
    if (s.words < 8) continue
    // 只在这句话前半截确实有个动作时才提：纯粹的解释句不归这条管
    const head = s.text.split(s.motive[0])[0]
    if (countWords(head) < 4) continue
    const tail = s.text.split(s.motive[0]).slice(1).join('')
    const tailHasMind =
      MIND_VERBS.some((w) => tail.includes(w)) || EMOTION_STATES.some((w) => tail.includes(w))
    // "因为"后面有数量/频次，说明作者在**描述一件具体发生过的事**，不是在给抽象动机。
    // 真稿那一例：「这个号码他记了十年，因为这十年里他每个月都拨一次」——
    // 这不是替读者总结，这是把动机写成了行为，比解释高一级。
    const tailIsPicture =
      /[0-9一二三四五六七八九十百千万两半]|每天|每月|每年|每次|每回|经常|一直|总是/.test(tail) ||
      Object.keys(SENSES).some((k) => SENSES[k].some((w) => tail.includes(w)))
    // 原因写成画面 = 最高级的写法，不是"替读者总结"
    if (!tailHasMind && tailIsPicture) continue
    out.push({
      type: 'motive_explained',
      level: 'info',
      confidence: 0.46,
      start: s.start,
      end: s.end,
      text: s.text,
      reason: `动作之后紧跟「${s.motive[0]}」把动机写明了。读的人本来可以从动作里猜，这一步被作者替做了。`,
      suggestion: '试着删掉「因为…」那半句；如果删了读不懂，说明动作本身没选好，换一个动作比补解释有效。',
      metrics: { links: s.motive, headWords: countWords(head), tailIsPicture },
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// 规则：二类 —— 叙述过度完整
// ---------------------------------------------------------------------------

function isClosureSentence(text) {
  const t = String(text || '')
  if (t.length > 40) return false
  return CLOSURE_MARKS.some((w) => t.includes(w))
}

/**
 * 段尾结论过密。
 *
 * 为什么必须看"连续"而不是词频：一整章里三处"她明白了"完全正常；
 * 但**连着五段每段最后一句都是结论**，读者就没有自己推断的空间了——
 * 而词频上看，这两种情况的密度一模一样。
 */
function ruleParagraphClosure(paragraphs, sentencesByPara) {
  const flags = paragraphs.map((p) => {
    const list = sentencesByPara.get(p.start) || []
    const last = list[list.length - 1]
    return last ? isClosureSentence(last.text) : false
  })
  const total = flags.length
  if (!total) return []
  const out = []

  // 小段落（不到 5 段）：没有"连续五段"可说，只能用"这一章过半都在段尾总结"。
  // 但门槛要更高——3 段里 2 段是结论，太容易碰上了。
  if (total < 5) {
    const hit = flags.filter(Boolean).length
    if (hit < 3 || hit / total < 0.7) return []
    const firstIdx = flags.indexOf(true)
    const span = paragraphs.slice(firstIdx, firstIdx + 3)
    out.push({
      type: 'paragraph_closure',
      level: 'info',
      confidence: 0.48,
      start: span[0].start,
      end: span[span.length - 1].end,
      text: span.map((p) => p.text).join('\n').slice(0, 300),
      reason: `这一章只有 ${total} 段，其中 ${hit} 段以结论句收尾。段落太少，段尾结论就没法靠"连续性"判，只能看占比。`,
      suggestion: '挑一段把最后那句结论删掉，让段末停在一个动作或一个物件上。',
      metrics: { paragraphs: total, hit, paragraphClosureDensity: Number((hit / total).toFixed(2)) },
    })
    return out
  }

  const winSize = 5
  const dense = []
  for (let i = 0; i + winSize <= total; i += 1) {
    const slice = flags.slice(i, i + winSize)
    const hit = slice.filter(Boolean).length
    if (hit >= 4) dense.push({ from: i, hit })
  }
  if (!dense.length) return []
  const first = dense[0]
  const paras = paragraphs.slice(first.from, first.from + winSize)
  const text = paras.map((p) => p.text).join('\n')
  out.push({
    type: 'paragraph_closure',
    level: 'warn',
    confidence: 0.74,
    start: paras[0].start,
    end: paras[paras.length - 1].end,
    text: text.length > 400 ? `${text.slice(0, 400)}…` : text,
    key: text,
    reason: `连着 ${winSize} 段里有 ${first.hit} 段以结论句收尾（"这意味着""她终于明白"这类）。读者该自己走到的那一步被写完了。`,
    suggestion:
      '不是删掉所有总结句——挑其中一两段，把最后那句结论删掉，让段末停在一个动作或一个物件上。段落密度统计见 metrics。',
    metrics: {
      window: winSize,
      hit: first.hit,
      paragraphClosureDensity: Number((flags.filter(Boolean).length / total).toFixed(2)),
      spans: dense.length,
    },
  })
  return out
}

/** 因果六环：事件 → 原因 → 情绪 → 判断 → 行动 → 结果。 */
function causalRings(paragraph, sentences) {
  const t = paragraph.text
  const rings = new Set()
  const hasAction = sentences.some((s) => s.body.length > 0 || /[了过][，。、]/.test(s.text))
  if (hasAction) rings.add('行动')
  if (/因为|由于|缘故|之所以|是因为/.test(t)) rings.add('原因')
  if (sentences.some((s) => s.emotion.length > 0)) rings.add('情绪')
  if (sentences.some((s) => s.mind.length > 0)) rings.add('判断')
  if (/于是|所以|因此|结果|最后|终于/.test(t)) rings.add('结果')
  if (sentences.length >= 2) rings.add('事件')
  return rings
}

/**
 * 一个短段落里六环全被写明。
 *
 * 为什么限定"短段"：长段落里六环齐全很正常（那叫叙事）。病的是**五句话里
 * 把起因、情绪、判断、行动、结果全交代完**——那不是叙事，是流程图。
 */
function ruleCausalChain(paragraphs, sentencesByPara) {
  const out = []
  for (const p of paragraphs) {
    const list = sentencesByPara.get(p.start) || []
    if (list.length < 3 || list.length > 6) continue
    if (list.some((s) => s.inDialogue)) continue
    if (countWords(p.text) > 160) continue
    const rings = causalRings(p, list)
    if (rings.size < 5) continue
    out.push({
      type: 'causal_chain',
      level: 'info',
      confidence: 0.5,
      start: p.start,
      end: p.end,
      text: p.text.length > 300 ? `${p.text.slice(0, 300)}…` : p.text,
      key: p.text,
      reason: `这一段的 ${list.length} 句里，${[...rings].join('、')} 六个环节都被明写了。每一步都齐，读的人没有一处需要自己想。`,
      suggestion: '留一个缺口：保留事件和行动，删掉其中一个心理环节（情绪或判断），让动作承担部分动机；或者在动作和结果之间空一句。',
      metrics: { sentences: list.length, rings: [...rings], ringCount: rings.size },
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// 规则：三类 —— 对话工具化
// ---------------------------------------------------------------------------

/**
 * 给一句台词估功能。
 *
 * 这是**启发式分类**，不是理解。九个类里只有前两个（给事实、推任务）能从字符串上
 * 比较可靠地认出来——判据是"没有情绪、没有语气、没有回避、没有问"。其余全靠排除。
 * 所以分类结果只进 metrics 给人看，**真正报警只用两个可判定的量**：
 * 连续信息句的长度、问句被直答的比例。
 */
function dialogueFunction(line) {
  const t = String(line || '').trim()
  if (!t) return 'empty'
  if (/[？?]/.test(t)) {
    if (EVADE_WORDS.some((w) => t.includes(w))) return 'evade'
    return 'ask'
  }
  if (EVADE_WORDS.some((w) => t.includes(w))) return 'evade'
  if (EMOTION_STATES.some((w) => t.includes(w)) || /我觉得|我感觉|我不想|我恨|我怕/.test(t)) return 'attitude'
  if (/[—…]/.test(t) || INTERRUPT_MARKS.some((w) => t.includes(w))) return 'pause'
  if (/(不是|难道|怎么可能|你也|凭什么)/.test(t)) return 'mislead'
  // 寒暄必须是"整句就是一个招呼"。「你在车里等」里有个"你"，但那是任务。
  // 这一条判宽了会让整段递信息的对话被判成"有人情味"，flat 规则就永远不触发了。
  if (/^(喂|哟|嘿|嗯|哦|啊|哎|你好|在吗|早|晚上好|辛苦了)[。！？…]?$/.test(t)) return 'greet'
  if (/\d|点|号|楼|路|块|元|昨天|今天|明天|刚才/.test(t)) return 'fact'
  if (/(去|来|走|拿|给我|帮我|快点|走不走|办|签|交)/.test(t)) return 'task'
  return 'fact'
}

/** 一场对话的跨度上限（字）：超过它就不是"同一场对话"了，章内对话本来就会换场。 */
const BLOCK_MAX_SPAN = 2400
/** 一场对话的句数上限。 */
const BLOCK_MAX_LINES = 40
/** 两个引号之间夹了几句话，就说明对话被打断过（不是一问一答的间隙）。 */
const BLOCK_GAP_SENTENCES = 2
/** 引号之间隔了多远还算同一场（原有判据，不动）。 */
const BLOCK_MAX_GAP = 240

/**
 * 把台词切成"对话块"。
 *
 * ## 为什么要切（本版修的）
 *
 * 旧版只有一条判据：两个引号之间隔了超过 240 字就另起一块。这在真章里几乎不成立——
 * 实测《紅樓夢》一章 200–400 个引号，间隔多在几字到几十字之间，一整章会合成**一块**。
 * 后果有两个，都不是排版问题：
 *   1. `dialogue_flat` 报出来的"这段对话"其实是整章，`metrics.lines` 写 400，
 *      区间覆盖 0..章末——作者拿这个区间去定位，等于没定位；
 *   2. `dialogue_direct` 拿"问句的下一条"当回答，跨场景配对：第 1 场末尾的问句
 *      和第 2 场开头的陈述被算成一问一答。
 *
 * 所以现在按**场**切，四条边界：
 *   1. 空行（`\n` + 只有空白的行 + `\n`）＝ 段落/场景切换，必切；
 *   2. 引号之间夹了两句以上叙述＝对话被打断过，必切（只夹一句"他说。"照旧同一场）；
 *   3. 距离 > 240 字（原有判据）；
 *   4. 一块已经跨过 40 句或 2400 字＝这一章里的另一场了。
 *
 * 第 4 条是"区间不能覆盖全章"的硬保证：一条 finding 的区间必须小到作者能一眼找到。
 */
function dialogueBlocks(text) {
  const s = String(text || '')
  const spans = dialogueSpans(s).filter((x) => !x.citation)
  const blocks = []
  let cur = null
  for (const sp of spans) {
    const line = sp.body.replace(/\s+/g, '').trim()
    if (!line) continue
    if (!cur) {
      cur = { start: sp.start, end: sp.end, lines: [] }
      blocks.push(cur)
    } else {
      const gapText = s.slice(cur.end, sp.start)
      const sceneBreak =
        sp.start - cur.end > BLOCK_MAX_GAP ||
        /\n[ \t\u3000]*\n/.test(gapText) ||
        (gapText.match(/[。！？!?…]/g) || []).length >= BLOCK_GAP_SENTENCES ||
        cur.lines.length >= BLOCK_MAX_LINES ||
        sp.end - cur.start > BLOCK_MAX_SPAN
      if (sceneBreak) {
        cur = { start: sp.start, end: sp.end, lines: [] }
        blocks.push(cur)
      } else {
        cur.end = sp.end
      }
    }
    cur.lines.push({ start: sp.start, end: sp.end, text: line, fn: dialogueFunction(line) })
  }
  return blocks.filter((b) => b.lines.length >= 2)
}

/**
 * 对话里的"人际张力"标记。
 *
 * 为什么必须有这张表：只按"这句是给事实还是推任务"分类，会把两段完全不同的对话
 * 判成一样——「车三点到南门／钱带够／我去接人」和
 * 「不许写／给我／你爸当年也这样／犟」在形式上都是短陈述句。
 * 实测量过：《某长篇》第 1 章那段十五句对抗，第一版把 longestFlatRun 算成 15，
 * 报成"这段对话信息密度很高但人物关系较少"——正好说反了。
 *
 * 所以制度从"正面认功能"换成"负面查张力"：只要有一处禁止、命令、反问、称呼、
 * 或一个两字以内的短回应，这段对话就有关系在跑，不报。
 * 宁可漏：这条规则一旦爱报，用户关掉它，报得再准也没用了。
 */
const TENSION_MARKS = [
  '不许', '不准', '不能', '不要', '别', '给我', '出去', '滚', '闭嘴', '放下', '放开',
  '谁说', '凭什么', '你以为', '难道', '怎么', '为什么', '哪',
  '爸', '妈', '爹', '娘', '叔', '姨', '哥', '姐', '老师', '师傅', '先生', '小姐',
  '怕', '敢', '想', '要是', '如果',
]

function blockHasTension(lines) {
  for (const l of lines) {
    const t = l.text
    if (TENSION_MARKS.some((w) => t.includes(w))) return true
    // 两字以内的回应（「犟。」「迟。」）本身就是张力：真人在顶人，不在汇报
    if (countWords(t) <= 2) return true
  }
  return false
}

/**
 * 连续只递信息的那一段对话。
 *
 * 一章只报**最严重的一块**。理由：切成"场"之后（见 dialogueBlocks），一章里会有几块
 * 各自合格；每块都报一条，同一章就会出现三五条文案几乎一样的「这段对话只在递信息」，
 * 而作者要改的时候只会改最明显的那个。留最严重的一块，其余数量记在 metrics 里。
 *
 * 这条也顺手挡住了旧版的一个副作用：整章合成一块时它只报一条，看着"没问题"；
 * 真切成多块之后如果还按块报，同一个毛病会被报十次。
 */
function ruleDialogueFlat(blocks) {
  let worst = null
  let qualified = 0
  for (const b of blocks) {
    if (blockHasTension(b.lines)) continue
    let run = 0
    let best = 0
    for (const l of b.lines) {
      if (l.fn === 'fact' || l.fn === 'task') {
        run += 1
        best = Math.max(best, run)
      } else {
        run = 0
      }
    }
    if (best < 4 || b.lines.length < 5) continue
    qualified += 1
    if (!worst || best > worst.best || (best === worst.best && b.lines.length > worst.b.lines.length)) {
      worst = { b, best }
    }
  }
  if (!worst) return []
  const b = worst.b
  const text = b.lines.map((l) => l.text).join(' / ')
  return [
    {
      type: 'dialogue_flat',
      level: 'info',
      confidence: 0.58,
      start: b.start,
      end: b.end,
      text: text.length > 300 ? `${text.slice(0, 300)}…` : text,
      key: b.lines.map((l) => l.text).join('|'),
      reason: `这段对话有 ${b.lines.length} 句，其中连续 ${worst.best} 句只在递信息或推任务，整段没有一处禁止、反问、称呼或短促回应。`,
      suggestion: '让其中一个人答非所问、或者把一句信息拆成两半（先回避，再被追问），也可以让一个人听懂一半。',
      metrics: {
        lines: b.lines.length,
        longestFlatRun: worst.best,
        functions: uniq(b.lines.map((l) => l.fn)),
        blocks: blocks.length,
        qualified,
      },
    },
  ]
}

/**
 * 每问必直答。
 *
 * ## 证据必须是"直答"的那几条（本版）
 *
 * 这条规则说的是"问句全被直接回答了"，所以贴给作者的原文**必须**是一问一答的直答。
 * 1.9.0 收的却是反例：只把"下一个还是问句 / 下一个在回避"的配对存进 `first`，
 * 然后拿它当 `text` 打印。实测《某长篇》ch1 报出来是
 *
 *     原文：「多到什么程度？ → 听得到吗？」
 *
 * ——一条问句接问句的对话，被当成"每问必直答"的证据贴在同一条里；
 * 而同一份 metrics 写着 directAnswerRate 0.91。
 *
 * 现在两个数组分工：
 *   - `directSamples`：真直答，给 `text` 看（作者要能一眼认出"就是这段对话"）。
 *   - `counterExamples`：那几条没被直答的。**只在**说明"11 个里就这 1 条是回避的"
 *     时引用——它不是证据，是同一枚硬币的反面，数量一多（>3）就不该再举例子。
 */
function ruleDialogueDirect(blocks) {
  const out = []
  let asked = 0
  let answered = 0
  /** 直答的例子：`text` 的唯一来源。 */
  const directSamples = []
  /** 反例：只进 reason，不进 text。 */
  const counterExamples = []
  let counterCount = 0
  let where = null
  for (const b of blocks) {
    for (let i = 0; i < b.lines.length - 1; i += 1) {
      if (b.lines[i].fn !== 'ask') continue
      asked += 1
      const next = b.lines[i + 1]
      if (next.fn !== 'ask' && next.fn !== 'evade') {
        answered += 1
        // 位置取**第一条真直答**，不是第一条问句：报告上那句"第 x–y 字"
        // 要能和 text 里贴的原文对得上。
        if (!where) where = { start: b.lines[i].start, end: next.end }
        if (directSamples.length < 3) directSamples.push(`${b.lines[i].text} → ${next.text}`)
      } else {
        counterCount += 1
        if (counterExamples.length < 3) counterExamples.push(`${b.lines[i].text} → ${next.text}`)
      }
    }
  }
  const rate = asked ? answered / asked : 0
  if (asked < 6 || rate < 0.85) return { findings: out, asked, answered, rate, counterCount }
  if (where) {
    // 只剩 1–3 条没直答时，把它指出来才有意义（"就是这一条"）；多了就成了常态，不必举例。
    const aside =
      counterCount > 0 && counterCount <= 3
        ? `剩下 ${counterCount} 条是反问或回避${counterExamples.length ? `——就是「${counterExamples[0]}」这一条` : ''}。`
        : counterCount > 3
          ? `剩下 ${counterCount} 条是反问或回避，已经不算"每问必直答"了，举证用上面的直答。`
          : ''
    out.push({
      type: 'dialogue_direct',
      level: 'info',
      confidence: 0.44,
      start: where.start,
      end: where.end,
      text: directSamples.length ? directSamples.join('\n') : `（本章 ${asked} 个问句，${answered} 个被直接回答）`,
      key: `${where.start}:${where.end}`,
      reason: `本章 ${asked} 个问句里有 ${answered} 个被直接回答（${Math.round(rate * 100)}%）。真人对话里回避、反问、答一半是常态。${aside}`,
      suggestion: '挑一个问句，让回答绕开它——或者让被问的人先反问回去。不必多，一处就够。',
      metrics: { asked, answered, directAnswerRate: Number(rate.toFixed(2)), counterExamples: counterCount },
    })
  }
  return { findings: out, asked, answered, rate, counterCount }
}

// ---------------------------------------------------------------------------
// 规则：四类 —— 场景过于干净
// ---------------------------------------------------------------------------

/**
 * 场景具体性。
 *
 * 三个都能数：具体物件（数字/量词/身体部位，复用 text.js 的 concreteness 思路）、
 * 感官通道（这一章动用了几个）、打断与停顿。
 *
 * 不给目标数，只跟这本书自己比——所以这里只产出 metrics，报警在 compareNatural 之后。
 */
function sceneMetrics(text) {
  const s = String(text || '')
  const words = countWords(s) || 1
  const num = (s.match(/\d+/g) || []).length
  const measure = (s.match(/[一二三四五六七八九十百千万两]+(块|毛|元|米|里|斤|岁|点|分钟|小时|天|年|层|楼|号)/g) || []).length
  const bodyPart = (s.match(/(手|指|脚|膝盖|肩|背|脖子|脸|眼|牙|嘴角|喉咙|胸口)/g) || []).length
  const objectish = num + measure + bodyPart
  let channels = 0
  for (const key of Object.keys(SENSES)) {
    if (SENSES[key].some((w) => s.includes(w))) channels += 1
  }
  const interrupt = countInterrupt(s)
  return {
    concretePerK: Number(((objectish / words) * 1000).toFixed(2)),
    senses: channels,
    sensePerK: Number(((channels / words) * 1000).toFixed(2)),
    interruptPerK: Number(((interrupt / words) * 1000).toFixed(2)),
    interrupt,
    words,
  }
}

function countInterrupt(text) {
  let n = 0
  for (const w of INTERRUPT_MARKS) {
    let from = 0
    for (;;) {
      const at = text.indexOf(w, from)
      if (at < 0) break
      n += 1
      from = at + w.length
    }
  }
  return n
}

// ---------------------------------------------------------------------------
// 规则：五类 —— 模型式完整表达
// ---------------------------------------------------------------------------

/**
 * 章末"该交代的都交代完了"的四个判据。**都取窄**。
 *
 * 为什么旧版不取窄（本版修的）：旧版的四环分别是
 * `CLOSURE_MARKS`、"任意 MIND_VERBS"、`因为|所以|原来|终于|这才`、`明天|接下来|下一|将要|等到|还不知道`。
 * 后三个里 `心里`、`终于`、`明天` 在中文叙述里出现率高得离谱，
 * 于是**普通章末三句几乎必然凑满 3 环**——实测普通收尾 3/8 命中，
 * 分线报的是 3/4。一条规则在正常文本上大面积命中，等于没写：作者会直接关掉它。
 *
 * 现在判的是"交代完"这件事本身，不是"出现了哪个词"：
 *   - 主题总结：只用 CLOSURE_MARKS 里那些明确的总结短语（`只剩下`/`终于明白`/`再也回不去`）。
 *   - 人物判断：必须是一个**落定**的明白——`终于/这才/总算/到底 + 明白/知道/懂/想通/看清`。
 *     光有"心里""记得"不算：那只是叙述里提到心理，不是把人物钉在结论上。
 *   - 冲突解释：`因为/所以/原来/这才/因此/于是`。**去掉 `终于`**——它多半只是"终于哭了"。
 *   - 下章预告：必须是**真的指向前文之外**的形态（`明天就要…`/`下一章`/`接下来要…`），
 *     不是句子里随便有个"明天"（"明天还要上班"是生活，不是预告）。
 */
const TIED_CAUSE_RE = /因为|所以|原来|这才|因此|于是/
const TIED_JUDGE_RE = /(终于|这才|总算|到底|终究)(明白|知道|懂|想通|看清|清楚|意识到)/
const TIED_PREVIEW_RE =
  /接下来|下一(?:章|次|回|天)|从今往后|(?:明天|明早|明天一早|等到|以后|将要)(?:再|就|要|还|会|得|能)/

/**
 * 章末把该交代的全交代完：冲突解释 + 人物判断 + 主题总结 + 下章预告。
 *
 * 一次全做完，读者没有"想看下一章"的动机——因为已经没有悬着的东西了。
 * 但这不是错：爽文和悬疑的收束方式本来不同，所以只给 info，并且跟基线比。
 *
 * ## 两条必须先走的豁免（本版）
 *
 * 1. **章末真的抛了钩子就不报**。判据交给 hook.js 的 detectHookKind（问句 / 落在台词 /
 *    省略 / 悬念词 / 倒计时 / 打断 / 预告 …）：读者手里已经有"下一章要发生什么"的疑问，
 *    这时再说"全都放下了"是假的。旧版没有这一步——它只看词。
 * 2. 四环从"出现即算"收紧成"落定的形态才累算"（见上面 4 个常量）。旧版在普通章末
 *    3/8 命中，收紧后 0/8，而真正把四件事都做完的收尾照旧报。
 */
function ruleChapterTied(sentences, hookKind) {
  if (!sentences.length) return []
  // 章末的窗口取最后 4 句：一章的收尾通常是一小段（"后来/原来/所以"起头的那个因果
  // 往往落在第 4 句上），只取 3 句会把因果环整个切掉，判据就只剩"终于/明天"两个词。
  const tail = sentences.slice(-4)
  const text = tail.map((s) => s.text).join('')
  // 钩子豁免：章末已经悬着东西了（hookKind 由 analyzeChapter 算好传进来）
  if (hookKind) return []
  let rings = 0
  const why = []
  if (CLOSURE_MARKS.some((w) => text.includes(w))) {
    rings += 1
    why.push('主题总结')
  }
  if (TIED_JUDGE_RE.test(text)) {
    rings += 1
    why.push('人物判断')
  }
  if (TIED_CAUSE_RE.test(text)) {
    rings += 1
    why.push('冲突解释')
  }
  if (TIED_PREVIEW_RE.test(text)) {
    rings += 1
    why.push('下章预告')
  }
  if (rings < 3) return []
  const first = tail[0]
  const last = tail[tail.length - 1]
  return [
    {
      type: 'chapter_tied',
      level: 'info',
      confidence: 0.45,
      start: first.start,
      end: last.end,
      text: text.length > 300 ? `${text.slice(0, 300)}…` : text,
      key: text,
      reason: `章末这三句同时做了 ${rings} 件事：${why.join('、')}。该悬着的都放下了，读者手里没有剩下什么。`,
      suggestion: '删掉其中一件（通常是主题总结），让最后一句停在一个具体的东西上。悬疑/爽文尤其不该把解释和预告一起给完。',
      metrics: { rings: why, ringCount: rings },
    },
  ]
}

// ---------------------------------------------------------------------------
// 单章分析
// ---------------------------------------------------------------------------

/**
 * 一章的全部指标 + findings。
 *
 * 这是整个模块唯一读正文的地方：规则全部在内存里的 sentences / paragraphs 上跑，
 * 不再重复读文件、不再重复切句。全书扫描时每章调用一次。
 */
export function analyzeChapter(text, opts = {}) {
  const raw = String(text || '')
  const inDialogueAt = buildDialogueMask(raw)
  const paragraphs = splitParagraphs(raw)
  const sentencesByPara = new Map()
  const sentences = []
  for (const p of paragraphs) {
    const list = splitSentencesAt(p.text, p.start).map((s) => analyzeSentence(s, inDialogueAt(s.start)))
    sentencesByPara.set(p.start, list)
    sentences.push(...list)
  }

  // 章末钩子算一次，两处用：chapter_tied 的豁免条件，以及回包里的 hook 字段。
  const hookKind = detectHookKind(raw)
  const ruleWin = { window: opts.window }
  const findings = [
    ...ruleNamingAfterAction(sentences, ruleWin),
    ...ruleMotiveExplained(sentences),
    ...ruleParagraphClosure(paragraphs, sentencesByPara),
    ...ruleCausalChain(paragraphs, sentencesByPara),
    ...ruleChapterTied(sentences, hookKind),
  ]

  const blocks = dialogueBlocks(raw)
  findings.push(...ruleDialogueFlat(blocks))
  const direct = ruleDialogueDirect(blocks)
  findings.push(...direct.findings)

  const words = countWords(raw) || 1
  const narration = stripDialogue(raw)
  const scene = sceneMetrics(raw)
  const countType = (type) => findings.filter((f) => f.type === type).length

  const metrics = {
    words,
    sentences: sentences.length,
    paragraphs: paragraphs.length,
    // 每千字：和章长无关，长短章可以直接比
    emotionExplainPerK: Number(((countType('emotion_explained') / words) * 1000).toFixed(2)),
    // 情绪解释和心理补写分开统计：合成一个数，读者会以为"情绪重复解释 3.2‰"里
    // 真的有三成是情绪——1.9.0 就是这个问题，19 条里 15 条没有情绪词。
    mindExplainPerK: Number(((countType('mind_explained') / words) * 1000).toFixed(2)),
    motivePerK: Number(((countType('motive_explained') / words) * 1000).toFixed(2)),
    causalPerK: Number(((countType('causal_chain') / words) * 1000).toFixed(2)),
    emotionWordPerK: Number(((countIn(narration, EMOTION_STATES).length / words) * 1000).toFixed(2)),
    mindVerbPerK: Number(((countIn(narration, MIND_VERBS).length / words) * 1000).toFixed(2)),
    // 比例：和章长无关
    paragraphClosure: paragraphs.length
      ? Number(
          (
            paragraphs.filter((p) => {
              const list = sentencesByPara.get(p.start) || []
              const last = list[list.length - 1]
              return last ? isClosureSentence(last.text) : false
            }).length / paragraphs.length
          ).toFixed(2),
        )
      : 0,
    dialogueLines: blocks.reduce((n, b) => n + b.lines.length, 0),
    directAnswerRate: Number(direct.rate.toFixed(2)),
    asked: direct.asked,
    concretePerK: scene.concretePerK,
    senses: scene.senses,
    sensePerK: scene.sensePerK,
    interruptPerK: scene.interruptPerK,
  }

  return { findings, metrics, sentences, paragraphs, blocks, scene, hook: hookKind }
}

// ---------------------------------------------------------------------------
// 决策（作者保留 / 忽略 / 接受）
// ---------------------------------------------------------------------------

export function naturalFile(dir) {
  return path.join(dir, NATURAL_FILE)
}

function emptyBook() {
  return { version: 1, decisions: {}, muted: {}, updatedAt: '' }
}

export function readNatural(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(naturalFile(dir), 'utf8'))
    if (!raw || typeof raw !== 'object') return emptyBook()
    const decisions = raw.decisions && typeof raw.decisions === 'object' ? raw.decisions : {}
    const muted = raw.muted && typeof raw.muted === 'object' ? raw.muted : {}
    return { version: 1, decisions, muted, updatedAt: String(raw.updatedAt || '') }
  } catch {
    return emptyBook()
  }
}

export function writeNatural(dir, book) {
  const next = {
    version: 1,
    decisions: book && book.decisions ? book.decisions : {},
    muted: book && book.muted ? book.muted : {},
    updatedAt: new Date().toISOString(),
  }
  const tmp = `${naturalFile(dir)}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, naturalFile(dir))
  } catch {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* 清不掉就算了 */
    }
  }
  return next
}

/**
 * finding 的稳定 id。
 *
 * 不能用"第几条"——正文一改，序号全变，作者标过的"保留"就失效了，
 * 下次扫描同一条又会冒出来。所以用 `类型 + 归一化文本` 的 hash。
 *
 * 哈希必须吃**完整文本**。1.8.0 里截到 160 字符，两个后果都是坏的：
 *   - 前 160 字相同、后面不同的两段会撞成同一个 id，标了"保留"的那条把另一条也压掉；
 *   - 作者只改 160 字之后的部分时，旧决定继续作用在新文本上。
 * 而 `text` 本身是**显示用的截断文本**（最长 400 字），拿它当哈希输入等于先截 400 再截 160。
 * 所以规则要另外给一个 `key`（完整内容），这里优先用它。
 *
 * ## 章号由调用方拼进 `text` 里（applyDecisions）
 *
 * 这个函数的第二个参数是"哈希输入"，不一定是给人看的文本。`dialogue_direct`
 * 给的 key 是 `起始偏移:结束偏移`（刻意不带正文，正文一改偏移才变，改动别的章不该影响它），
 * 于是**两章里落在同一偏移上的两条不同问题会撞成同一个 id**：
 * 在第 X 章标"保留"，第 Y 章那条也被一起压掉，而且 ID 印在面板上是同一个。
 * 所以 applyDecisions 现在会在哈希输入前面加一段章号标记，见那里的注释。
 * 本函数签名与语义不变：它只负责"把给定的串哈希成 id"。
 */
export function findingId(type, text) {
  const norm = String(text || '').replace(/\s+/g, '')
  const h = createHash('sha1').update(`${type}\u0000${norm}`).digest('hex').slice(0, 8)
  return `natural-${type}-${h}`
}

/**
 * 1.8.0 的算法（截到 160 字符）。**只用来读旧账**：
 * `_natural.json` 里已经存了一批按旧算法算的 id，直接换算法等于把作者的
 * "保留"记录整批作废，下次扫描全部重新冒出来。
 */
function legacyFindingId(type, text) {
  const norm = String(text || '').replace(/\s+/g, '').slice(0, 160)
  const h = createHash('sha1').update(`${type}\u0000${norm}`).digest('hex').slice(0, 8)
  return `natural-${type}-${h}`
}

/**
 * 作者的决定挂到 finding 上。mute 按"类型 + 卷"生效。
 *
 * ## 章号进 id（本版修的）
 *
 * 旧版 id = `type + key`。而 `dialogue_direct` 的 key 是 `起始:结束` 偏移，
 * 于是两章里第一个问句都从第 0 字开始时，两条 finding 的 id 一模一样：
 * 在第 X 章点"保留"，第 Y 章那条就一起消失了，而且面板上两条印的是同一个 id。
 * 现在把章号拼进哈希输入（`voice_same` 这种全书级的 chapter 为 0，不拼）。
 *
 * 迁移链必须是**两段**，否则升级一次就把作者的老记录全废掉：
 *   ① 1.9.x：`type + key`（没有章号）——本版之前的账；
 *   ② 1.8.0：`type + text.slice(0,160)` ——最早那批账。
 * 命中任一段都往新 id 上搬一次，之后文件里只剩新 id（migrateDecisions 负责落盘）。
 *
 * `migrations`：命中旧 id 时记一条"旧 → 新"，由 scanNatural 落盘迁移。
 * 不迁的话，同一条决定每次扫描都要再走一遍旧算法，而且一旦作者在新版里
 * 再标一次别的条目，旧记录就永远留在文件里没人认领了。
 *
 * ## 旧 id 一轮扫描只认一次（claimed）
 *
 * 旧 id 里**没有章号**，这是它的信息缺失，不是能补回来的。如果照旧"每条 finding 各自去查
 * 旧 id"，那么一个旧 id 会把所有章里 key 相同的 finding 一起压掉——那正是本版要修的病灶，
 * 只不过换到了迁移路上：实测两章同偏移的书里，给第 1 章标过"保留"，
 * 迁移之后**两章一起消失**。所以这里记一份 claimed：同一个旧 id 只认给**第一条**命中的
 * finding（findings 按章号升序进来），其余章重新露面，由作者自己再判一次。
 * 宁可多露一条，也不要继续静默地压掉别的章。
 */
function applyDecisions(findings, book, arcOf, migrations) {
  const decisions = (book && book.decisions) || {}
  const muted = (book && book.muted) || {}
  const claimed = new Set()
  return findings.map((f) => {
    const chapterNo = Number(f.chapter) || 0
    // 章号标记单独一段，用 \u0000 隔开：正常文本里不会出现它，
    // 所以 `第1章 + "abc"` 和 `第11章 + "bc"` 不会拼出同一个串。
    const tag = chapterNo > 0 ? `\u0000#${chapterNo}` : ''
    const key = f.key || f.text
    const id = findingId(f.type, `${tag}${key}`)
    let d = decisions[id] || null
    if (!d && migrations) {
      const legacy19 = findingId(f.type, key)
      if (legacy19 !== id && !claimed.has(legacy19) && decisions[legacy19]) {
        d = decisions[legacy19]
        claimed.add(legacy19)
        migrations.push({ from: legacy19, to: id })
      }
    }
    if (!d && migrations) {
      const old = legacyFindingId(f.type, f.text)
      if (old !== id && !claimed.has(old) && decisions[old]) {
        d = decisions[old]
        claimed.add(old)
        migrations.push({ from: old, to: id })
      }
    }
    const arc = arcOf ? arcOf(f.chapter) : ''
    const muteKey = `${f.type}@${arc || '*'}`
    const mutedHere = Boolean(muted[muteKey] || muted[`${f.type}@*`])
    return {
      ...f,
      id,
      decision: d ? String(d.decision || '') : null,
      decisionReason: d ? String(d.reason || '') : '',
      muted: mutedHere,
    }
  })
}

/** 把旧 id 的决定搬到新 id 上。只搬一次，之后文件里就只剩新 id。 */
function migrateDecisions(dir, migrations) {
  if (!migrations || !migrations.length) return 0
  const book = readNatural(dir)
  let moved = 0
  for (const m of migrations) {
    if (!book.decisions[m.from] || book.decisions[m.to]) continue
    book.decisions[m.to] = { ...book.decisions[m.from], findingId: m.to, migratedFrom: m.from }
    delete book.decisions[m.from]
    moved += 1
  }
  if (moved) writeNatural(dir, book)
  return moved
}

/**
 * 记一条决定。
 *
 * 三种效果的差别是刻意的：
 *   保留   —— 只关掉这一条（同 id）。别的章里一模一样的句子也不报了，因为它们
 *             本来就是同一条（id 一样）。
 *   忽略同类 —— 关掉"这个类型 + 这一卷"的全部提示，别的卷照旧。
 *             范围限定在卷是因为：这一卷你就要这种写法，不代表全书都要。
 *   接受建议 —— 只是记录"同意"，不改正文，也不改阈值。真正的改写走 rewrite。
 *
 * 三者都**不动全书阈值**：阈值一旦被个别决定推动，这本书的尺子就不稳了，
 * 下一次扫出来的东西和上一次不可比。
 */
export function recordDecision(dir, payload) {
  const book = readNatural(dir)
  const id = String(payload && payload.id ? payload.id : '')
  const type = String(payload && payload.type ? payload.type : '')
  const decision = String(payload && payload.decision ? payload.decision : '')
  if (!id || !type) throw new Error('决策需要 finding 的 id 和 type')
  if (!['keep', 'mute', 'accept', 'clear'].includes(decision)) {
    throw new Error(`decision 只能是 keep / mute / accept / clear，收到 ${decision}`)
  }
  if (decision === 'clear') {
    delete book.decisions[id]
    const key = `${type}@${String(payload.arc || '*')}`
    delete book.muted[key]
    writeNatural(dir, book)
    return { ok: true, decision: 'clear', id }
  }
  book.decisions[id] = {
    findingId: id,
    type,
    decision: decision === 'mute' ? 'keep' : decision,
    reason: String(payload.reason || ''),
    scope: decision === 'mute' ? 'arc' : 'chapter',
    chapter: Number(payload.chapter) || 0,
    arc: String(payload.arc || ''),
    text: String(payload.text || '').slice(0, 200),
    at: new Date().toISOString(),
  }
  if (decision === 'mute') {
    const key = `${type}@${String(payload.arc || '*')}`
    book.muted[key] = { type, arc: String(payload.arc || ''), at: new Date().toISOString() }
  }
  writeNatural(dir, book)
  return { ok: true, decision, id, muted: decision === 'mute' ? `${type}@${payload.arc || '*'}` : '' }
}

// ---------------------------------------------------------------------------
// 基线
// ---------------------------------------------------------------------------

/** 基线用的指标：都是"每千字"或"比例"，和章长无关，长短章可以直接比。 */
export const BASELINE_KEYS = [
  'emotionExplainPerK',
  // 基线里必须有它，否则"这一章心理补写突然变多"这件真事在趋势表里是看不见的——
  // 拆出 mind_explained 之后，原来那个"情绪重复解释"的密度会整体下降，
  // 少了这一行，作者会以为是问题消失了，其实只是换了名字。
  'mindExplainPerK',
  'motivePerK',
  'causalPerK',
  'emotionWordPerK',
  'mindVerbPerK',
  'paragraphClosure',
  'concretePerK',
  'sensePerK',
  'interruptPerK',
  'directAnswerRate',
]

export const BASELINE_LABELS = {
  emotionExplainPerK: '情绪重复解释（每千字）',
  mindExplainPerK: '动作后补心理（每千字）',
  motivePerK: '动作后补动机（每千字）',
  causalPerK: '因果链过完整（每千字）',
  emotionWordPerK: '情绪词密度（每千字）',
  mindVerbPerK: '心理动词密度（每千字）',
  paragraphClosure: '段尾结论占比',
  concretePerK: '具体物件（每千字）',
  sensePerK: '感官通道（每千字）',
  interruptPerK: '打断与停顿（每千字）',
  directAnswerRate: '对话直答率',
}

function median(list) {
  const v = (list || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return 0
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

function medianProfile(rows) {
  const out = {}
  for (const key of BASELINE_KEYS) out[key] = Number(median(rows.map((r) => r[key])).toFixed(2))
  out.samples = rows.length
  return out
}

/**
 * 全书 / 卷级基线。
 *
 * 刻意**不做**"全部角色放在一个池子里比"（那样一个沉默寡言的人和一个话痨会互相
 * 抵消），也刻意不做绝对阈值：同一套阈值在《长篇甲》和《长篇乙》上会给出完全
 * 相反的结论。这里只回答一个问题：这一章相对这本书自己，某个行为变多了没有。
 */
export function buildBaseline(chapterRows) {
  const book = medianProfile(chapterRows.map((r) => r.metrics))
  const arcs = {}
  const byArc = new Map()
  for (const r of chapterRows) {
    const key = r.arc || ''
    if (!byArc.has(key)) byArc.set(key, [])
    byArc.get(key).push(r.metrics)
  }
  for (const [key, rows] of byArc) {
    if (!key) continue
    arcs[key] = medianProfile(rows)
  }
  return { book, arcs, chapters: chapterRows.length }
}

/**
 * 一章相对基线偏了多少。
 *
 * 只报**超过 15%**的项：文本指标的章间波动本来就有 ±10%，小于这个数的差别
 * 在真稿子里分不出来，报了只会让人习惯性忽略。
 */
export function compareNatural(project, current, baseline) {
  const rows = []
  const metrics = (current && current.metrics) || {}
  const levels = [
    { key: 'arc', label: '本卷', base: baseline && baseline.arcs && baseline.arcs[current && current.arc] },
    { key: 'book', label: '全书', base: baseline && baseline.book },
  ]
  for (const key of BASELINE_KEYS) {
    const now = Number(metrics[key])
    if (!Number.isFinite(now)) continue
    const arcBase = baseline && baseline.arcs && baseline.arcs[current && current.arc]
    const bookBase = baseline && baseline.book
    const use = arcBase && Number(arcBase[`${key}`]) ? arcBase : bookBase
    if (!use) continue
    const base = Number(use[key])
    if (!Number.isFinite(base) || base <= 0) continue
    const delta = (now - base) / base
    if (Math.abs(delta) < 0.15) continue
    rows.push({
      key,
      label: BASELINE_LABELS[key] || key,
      now: Number(now.toFixed(2)),
      base: Number(base.toFixed(2)),
      unit: key === 'paragraphClosure' || key === 'directAnswerRate' ? '' : '‰',
      deltaPct: Math.round(delta * 100),
      dir: delta > 0 ? 'high' : 'low',
      against: Number(use.samples) >= 3 ? '卷级' : '全书',
      levels,
    })
  }
  return rows.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct))
}

// ---------------------------------------------------------------------------
// 读正文
// ---------------------------------------------------------------------------

/**
 * `readChapterText` 把四种"没读到"都返回成 `''`：路径越界、文件不在、文件在但读不出来、
 * 文件在但内容全是空白。自然度的报告要把这四种分开说（越界和读失败是两件事），
 * 所以这里自己再探一次。
 *
 * 只在"已经确定读空了"这一支上跑，正常的书里几乎不会执行到。多读的那一次只为把
 * EISDIR（拿目录当章文件）和"文件是空的"分开——这两种最容易被当成同一件事，
 * 而它们的改法完全相反：一个是把占着文件名的目录挪走，一个是去补正文。
 */
function whyNoText(dir, rel) {
  let abs = ''
  try {
    abs = resolveBookPath(dir, rel)
  } catch {
    // resolveBookPath 自己已经把越界记进 store 的 PATH_WARNINGS 了（novel_status 会念），
    // 这里补的是"哪一章、哪个路径"，给自然度报告用。
    return { kind: 'escape', why: `路径越界（不在书籍目录内），读不到：${rel}` }
  }
  if (!fs.existsSync(abs)) return { kind: 'missing', why: `文件不存在：${rel}` }
  try {
    fs.readFileSync(abs, 'utf8')
  } catch (error) {
    const code = error && error.code ? `${String(error.code)}：` : ''
    return { kind: 'unreadable', why: `文件在，读不出来：${code}${rel}` }
  }
  return { kind: 'blank', why: `文件在，但内容全是空白：${rel}` }
}

/**
 * 两条路径指向同一个文件吗？
 *
 * 导入进来的书里 card.file 常写成 `chapters/x.md`，而 `chapterFileRel` 在 Windows 上
 * 给的是 `chapters\x.md`。不认成同一条的话，兜底分支会为同一个文件再读一遍；读不出来时
 * 还会记第二条警告——一章两条，`novel_audit` 上就变成"有 2 章正文读不出来"。
 */
function sameChapterPath(a, b) {
  return String(a || '').replace(/\\/g, '/') === String(b || '').replace(/\\/g, '/')
}

/**
 * 读一章正文给自然度用：`{ text, issue }`。text 非空就是读到了，issue 是"为什么没读到"。
 *
 * ## 这条路曾经是裸的
 *
 * 最早的写法是 `fs.existsSync` + `fs.readFileSync` 套一个空 catch，位置在兜底分支里——
 * 定位是"卡上没 file 时的边角料"，于是写得很随意：读失败、路径越界、文件被改名，
 * 三种完全不同的故障在报告里都表现成同一件事（这一章不存在），而且不留痕。
 *
 * ## 兜底反而成了主路径
 *
 * 《某长篇》380 张章卡，只有第 1 张带 file 字段，其余 379 张是 `file: ""`。也就是说
 * 这条"兜底"每轮扫描都被走 379 次，而它一次都没成功过——那 379 章是 planned 章，
 * 磁盘上本来就没有文件（全库七本书都是这个样子：靠兜底读到正文 0 章）。
 * 它唯一做到过的事，是在真出问题的时候保持安静：报告上那句"扫了 1 章"既可能是
 * "只写了一章"，也可能是"三百八十章全部读不到"，两者长得一模一样。
 *
 * ## 现在读不到会被看见两处
 *
 *   ① 真读不出来（EISDIR / EACCES / 被别的程序独占）：兜底这一路也交给 store 的
 *      `readChapterText`（伪造一张 `file: rel` 的卡——它只认 card.file），于是它同样
 *      记进 CHAPTER_READ_WARNINGS，`novel_audit` 的「⚠ 有 N 章正文读不出来」盖得住。
 *   ② 文件根本不在 / 路径越界：记成 issue 带回去，由 `renderNaturalReport` 逐条说出来。
 *      **不塞进那份清单**：novel_audit 那句说明写的是"文件在、内容读不到，不是还没写"，
 *      而"文件不在"这一类恰恰多半就是还没写——混进去会把假警报变成真结论
 *      （《某长篇》会一口气刷 379 条），也让那句话自相矛盾。
 */
function readChapterForScan(dir, card) {
  const rel = chapterFileRel(card)
  // 这张卡"应该"有正文吗？planned + 0 字是还没写：连载书的章卡总是先排几百张。
  // 反过来，卡上记着 2085 字、状态是 draft/revised/final，正文却读不到，那就是稿子丢了。
  // 这两件事必须分开——"还没写"和"写丢了"的改法完全不一样。
  const shouldHaveText = Number(card.words) > 0 || (card.status && card.status !== 'planned')
  const issues = []
  const note = (kind, file, why) => {
    // 越界不看写没写：那条路径本身就是坏数据，不管这一章写没写都该知道。
    if (!shouldHaveText && kind !== 'escape') return
    issues.push({ no: card.no, title: String(card.title || ''), file: String(file || ''), rel, kind, why })
  }

  let text = ''
  let tried = ''
  if (card.file) {
    tried = String(card.file)
    text = readChapterText(dir, card)
    if (!String(text || '').trim()) {
      const why = whyNoText(dir, tried)
      // 读不出来那一种，readChapterText 已经记过警告了，这里只把章号带进报告，不重复记。
      const extra = sameChapterPath(tried, rel) && why.kind === 'missing' ? '。卡上记的就是约定路径，没有第二条线索可试' : ''
      note(why.kind, tried, `${why.why}${extra}`)
    }
  }

  // 卡上记的和约定路径是同一条（包括只差斜杠方向的写法）→ 没有第二条线索可试。
  const noSecondClue = Boolean(tried) && sameChapterPath(tried, rel)
  if (!String(text || '').trim() && !noSecondClue) {
    // 第二条线索：约定路径。卡上的 file 可能是空的（别的版本写的书、导入进来的老库），
    // 也可能还停在改标题之前的旧文件名上。这两种都是"名字变了、稿子还在"，
    // 而只认 card.file 的读法会让这些章整章消失。
    let abs = ''
    try {
      abs = resolveBookPath(dir, rel)
    } catch {
      abs = ''
    }
    if (!abs) {
      note('escape', rel, `按约定路径算出来的路径越界，读不到：${rel}`)
    } else if (!fs.existsSync(abs)) {
      note(
        'missing',
        rel,
        tried
          ? `卡上记的 ${tried} 上没有文件，约定路径 ${rel} 上也没有`
          : `卡上没有 file 字段，约定路径 ${rel} 上也没有文件`,
      )
    } else {
      // 这里不自己 readFileSync：走 store 的 readChapterText，真读不出来时它会记进
      // CHAPTER_READ_WARNINGS，novel_audit 才盖得住这条兜底路。
      text = readChapterText(dir, { ...card, file: rel })
      if (!String(text || '').trim()) {
        const why = whyNoText(dir, rel)
        note(why.kind, rel, why.why)
      }
    }
  }

  // 一章最多一条：两条都失败时，第一条（卡上记的路径）离根因最近，后面的只是它的后果。
  const trimmed = String(text || '').trim()
  return { text: trimmed, issue: trimmed ? null : issues[0] || null }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 全书 / 单章自然度扫描。
 *
 * options:
 *   chapter   只扫这一章
 *   from/to   章号区间
 *   types     只看这几类（数组）
 *   limit     每类最多几条（默认 12）
 *   window    跨句规则的距离（默认 1）
 *   decisions 是否套用作者决定（默认 true）
 */
export function scanNatural(project, dir, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const onlyNo = Math.max(0, Number(opts.chapter) || 0)
  const from = Math.max(0, Number(opts.from) || 0)
  const to = Math.max(0, Number(opts.to) || 0)
  const limit = Math.max(1, Math.min(60, Number(opts.limit) || 12))
  const wantTypes = Array.isArray(opts.types) && opts.types.length ? new Set(opts.types.map(String)) : null

  const cards = [...(project.chapters || [])]
    .filter((c) => c && c.status !== 'cut')
    .sort((a, b) => a.no - b.no)
  const arcTitle = new Map((project.arcs || []).map((a) => [a.id, a.title || a.id]))
  const arcByNo = new Map(cards.map((c) => [c.no, String(c.arc || '')]))
  const arcOf = (no) => arcByNo.get(Number(no)) || ''

  // 正文一次读完：基线要**全书**，目标章只报范围内。分两轮读盘的话同一章会读三遍
  // （目标轮、基线圈、人物声音），百万字书就是三百次文件读。
  //
  // 读不到的章连同原因一起收进 readIssues：在这条路上"没有正文"曾经是个静默结局，
  // 为什么以及现在谁看得见，写在 readChapterForScan 顶上。
  const textOf = new Map()
  const readIssues = []
  for (const card of cards) {
    const got = readChapterForScan(dir, card)
    if (got.text) textOf.set(card.no, got.text)
    else if (got.issue) readIssues.push(got.issue)
  }
  const inRange = (no) => {
    if (onlyNo) return no === onlyNo
    if (from && no < from) return false
    if (to && no > to) return false
    return true
  }

  const rows = []
  for (const card of cards) {
    const trimmed = textOf.get(card.no)
    if (!trimmed || !inRange(card.no)) continue
    const scored = analyzeChapter(trimmed, { window: opts.window })
    rows.push({
      no: card.no,
      title: card.title,
      arc: String(card.arc || ''),
      arcTitle: arcTitle.get(String(card.arc || '')) || '',
      words: scored.metrics.words,
      metrics: scored.metrics,
      findings: scored.findings,
      hook: scored.hook,
    })
  }

  // 基线永远是全书：单章模式下如果只拿这一章当基线，那每一章的偏离都恒等于 0——
  // 看着永远"正常"。阈值不随查询范围变，这也是"可比"的前提。
  const baselineRows = []
  for (const card of cards) {
    const trimmed = textOf.get(card.no)
    if (!trimmed) continue
    const scored = analyzeChapter(trimmed, { window: 0 })
    baselineRows.push({ no: card.no, arc: String(card.arc || ''), metrics: scored.metrics })
  }
  const baseline = buildBaseline(baselineRows)

  // 人物声音：只在全书扫描时算（单章模式下没有意义，两两比较需要整本样本）
  let voice = null
  if (!onlyNo) {
    const texts = rows.filter((r) => textOf.has(r.no)).map((r) => ({ no: r.no, text: textOf.get(r.no) }))
    try {
      voice = voiceReport(project, texts)
    } catch {
      voice = null
    }
  }

  const book = opts.decisions === false ? emptyBook() : readNatural(dir)
  const raw = []
  for (const row of rows) {
    for (const f of row.findings) raw.push({ ...f, chapter: row.no, arc: row.arc })
  }
  if (voice && voice.pairs && voice.pairs.length) {
    // 只报**七项全部重合**的人，而且只当 **info**，不 warn。
    //
    // 这里必须记住 speech.js 里那条实测结论：单看"句均多长"分不开人——
    // 王五与赵六差 0.9 字、标准误 1.2，《某短篇》里某甲和店家的只差 1.6 字。
    // 实跑七本书的结果：三本书里各有一对"七项全重合"，而那几个角色读起来明明不同。
    // 所以**统计上分不开 ≠ 读起来一样**。这条只能当线索给人看，不能当成问题报出去。
    for (const pair of voice.pairs) {
      raw.push({
        type: 'voice_same',
        level: 'info',
        confidence: 0.4,
        chapter: 0,
        arc: '',
        start: 0,
        end: 0,
        text: `${pair.a} 与 ${pair.b}`,
        key: `${pair.a}|${pair.b}`,
        reason: `两个人的台词在句均、短句率、没说完率、省略号率、问句率、语气词率、分句长七项上统计不出来差别。注意：**统计分不开不等于读起来一样**——人和人的句长本来就接近（实测同一本书里两个角色只差 0.9 字）。`,
        // 这里**不能**给"把句均压到 6 字、另一个放到 15 字"这种建议。
        // 那是在教人制造统计差异，和整个模块"不输出可被迎合的指标"的立场直接打架，
        // 而且真照着做的结果是两个人一起变得不自然。要给的是行为层面的问题。
        suggestion:
          '回去读这两个人对话的原文，看行为而不是看数字：一个人是不是总在直接回答、另一个是不是总在回避？' +
          '同一条信息从他嘴里和她嘴里出来，带的态度、利益和顾忌是不是一样？' +
          '被逼问时一个往前顶、一个往后退吗？这些地方一样，才是真的像同一个人。' +
          '只是统计重合的话，不用管。',
        metrics: pair,
      })
    }
  }
  const migrations = []
  const withIds = applyDecisions(raw, book, arcOf, migrations)
    .filter((f) => !wantTypes || wantTypes.has(f.type))
    // 作者标过"保留"的不再出现；"接受建议"的**继续显示**（正文还没改，问题还在），
    // 但列表里带上"你已认同"的标记，所以它不是"没处理"，是"还没改"。
    .filter((f) => f.decision !== 'keep')
  // 旧算法算出来的 id 搬到新 id 上。这一步必须做，否则 1.8.0 里标过的"保留"
  // 会在升级之后全部失效，同一条重新冒出来——那是最容易让作者对这个功能失去信任的事。
  if (migrations.length) migrateDecisions(dir, migrations)

  const byType = new Map()
  for (const f of withIds) {
    if (!byType.has(f.type)) byType.set(f.type, [])
    byType.get(f.type).push(f)
  }
  const findings = []
  for (const type of TYPE_ORDER) {
    const list = (byType.get(type) || []).sort((a, b) => (a.chapter || 0) - (b.chapter || 0) || a.start - b.start)
    findings.push(...list.slice(0, limit))
    byType.delete(type)
  }
  for (const [, list] of byType) findings.push(...list.slice(0, limit))

  // 章级趋势：每章相对基线的偏离。这是"面板上要显示的东西"，不是分数。
  const trends = rows.map((row) => ({
    no: row.no,
    title: row.title,
    arc: row.arc,
    words: row.words,
    rows: compareNatural(project, row, baseline),
  }))

  const counts = { warn: 0, info: 0, muted: 0 }
  for (const f of findings) {
    if (f.muted) counts.muted += 1
    else if (f.level === 'warn') counts.warn += 1
    else counts.info += 1
  }

  // key 是哈希输入（完整内容），不进回包——400 字以上的段落整段塞进 HTTP 响应没有意义，
  // 界面上要显示的是 text 那份截断版。
  for (const f of findings) delete f.key

  return {
    scope: onlyNo ? onlyNo : from || to ? `${from || 1}-${to || '末'}` : 'all',
    title: project.title,
    chapters: rows.map((r) => ({ no: r.no, title: r.title, arc: r.arc, arcTitle: r.arcTitle, words: r.words, metrics: r.metrics })),
    findings,
    counts,
    // 不是总分。只给"哪几类问题、几条、其中几条是作者自己保留过的"。
    // cards 与 withText 单独给出：扫了 1 章可能不是"只有一章有问题"，而是"只有一章取得到正文"——
    // 这两件事在报告上必须分得开，否则用户会以为模块漏扫了。
    totals: {
      findings: findings.length,
      chapters: rows.length,
      cards: cards.length,
      withText: textOf.size,
      migrated: migrations.length,
      // 读不到正文的章。和 withText 分开：withText 少可能是"只写了一章"，
      // 也可能是"写了但读不到"——后者这才是那个数字的答案。
      unread: readIssues.length,
    },
    // 逐章的读不到原因（哪一章、哪个路径、为什么）。渲染时由 renderReadIssues 说出来；
    // 只带章号和路径，不带正文，塞进 HTTP 回包也不会变大。
    readIssues,
    baselines: baseline,
    trends,
    voice: voice
      ? {
          rows: (voice.rows || []).map((r) => ({
            name: r.name,
            n: r.print ? r.print.n : 0,
            mean: r.print ? Number(r.print.mean.toFixed(1)) : 0,
            shortRate: r.print ? Number(r.print.shortRate.toFixed(2)) : 0,
            issues: (r.issues || []).length,
          })),
          pairs: voice.pairs || [],
        }
      : null,
    decisions: { total: Object.keys(book.decisions || {}).length, muted: Object.keys(book.muted || {}).length },
  }
}

/** 单章扫描：就是 scanNatural 的窄调用。留成独立函数是因为调用方语义不同。 */
export function scanChapterNatural(project, dir, chapter, options = {}) {
  return scanNatural(project, dir, { ...(options || {}), chapter })
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

const LEVEL_WORD = { warn: '留意', info: '待判断', bad: '问题' }

export function formatNaturalFinding(finding) {
  if (!finding) return ''
  const f = finding
  const where = f.chapter ? `第${f.chapter}章` : '全书'
  const span = f.start || f.end ? ` · 第 ${f.start}–${f.end} 字` : ''
  const lines = [
    `- **[${LEVEL_WORD[f.level] || f.level}] ${NATURAL_TYPES[f.type] || f.type}**（${where}${span} · 置信度 ${Math.round((f.confidence || 0) * 100)}%${f.muted ? ' · 已忽略同类' : ''}）`,
    `  - 原文：「${String(f.text || '').replace(/\n/g, ' ').slice(0, 120)}」`,
    `  - 为什么：${f.reason}`,
    `  - 可以怎么改：${f.suggestion}`,
  ]
  if (f.decision) lines.push(`  - 你的决定：${f.decision === 'keep' ? '保留' : f.decision === 'accept' ? '接受建议' : f.decision}`)
  lines.push(
    '  - id：`' +
      f.id +
      '`（`novel_natural({ action: "decide", id: "' +
      f.id +
      '", decision: "keep" })` 就保留这条）',
  )
  return lines.join('\n')
}

/**
 * "哪几章没读到、为什么"单独一节。
 *
 * novel_audit 那边也有一份清单（store 的 CHAPTER_READ_WARNINGS），但那份只收
 * "文件在、读不出来"——它下一步就是把这几章当空章算，所以只对"不是还没写"成立。
 * 自然度这条路还多出两种：文件根本不在、路径越界。这两种不能塞进那份清单
 * （理由写在 readChapterForScan 顶上），于是只能在这里说。不说的话，报告上就只剩
 * "扫了 1 章"这一句——而它既可能是"只写了一章"，也可能是"三百八十章全丢"。
 */
function renderReadIssues(result, limit) {
  const issues = (result && result.readIssues) || []
  if (!issues.length) return []
  const L = []
  L.push(`## ⚠ 有 ${issues.length} 章正文没读到`)
  L.push('')
  L.push('这些章**根本不在**下面的统计里——不是"没有问题"，是正文没进来。')
  L.push('')
  for (const it of issues.slice(0, limit)) {
    const who = it.title ? `第${it.no}章「${it.title}」` : `第${it.no}章`
    L.push(`- ${who}：${it.why}`)
  }
  if (issues.length > limit) L.push(`- …… 还有 ${issues.length - limit} 章（\`limit\` 调大，或按章查）`)
  L.push('')
  L.push('> 先看 `chapters/` 里那个文件还在不在、名字对不对得上（改过标题的章，文件名跟着变过）。')
  L.push('> 文件找回来之后这些章会自动回到报告里。还没写的计划章不算在这里面——它们本来就没有正文。')
  return L
}

/**
 * 报告的写法有一条硬规矩：**不给总分**。
 *
 * 分数会变成优化目标——模型看到 62 分就会去把段尾结论全删掉，把句子全写短，
 * 换一个同样难看的形状。所以这里只给"高于本卷中位值 31%"这种相对位置，
 * 比的是这本书自己，作者关心的是"这一章相对我平时的写法发生了什么变化"。
 */
export function renderNaturalReport(result, opts = {}) {
  const r = result || {}
  const limit = Math.max(1, Math.min(40, Number(opts.limit) || 8))
  const L = []
  L.push(`# 自然度${r.scope === 'all' ? '（全书）' : `（第 ${r.scope} 章）`}`)
  L.push('')
  if (!r.totals || !r.totals.chapters) {
    L.push('没有可分析的正文。先写一章，或者确认书目录里 chapters/ 下有文件。')
    // 这一句以前是死胡同：一张正文都读不到时，"为什么一张都读不到"就没人说了。
    // 越是在这种时候越要说清楚，否则用户看到的就是"模块没反应"。
    const none = renderReadIssues(r, limit)
    if (none.length) L.push('', ...none)
    return L.join('\n')
  }
  const totals = r.totals || {}
  L.push(
    `扫了 ${totals.chapters} 章，${r.findings.length} 条提示（留意 ${r.counts.warn} · 待判断 ${r.counts.info}${r.counts.muted ? ` · 你标了忽略的 ${r.counts.muted}` : ''}）。`,
  )
  // "扫了 1 章"有两种完全不同的原因：这本书只有一章有正文，或者绝大部分章的正文取不到。
  // 不分开说，用户会以为模块漏扫了。
  const cardCount = Number(totals.cards) || 0
  const withText = Number(totals.withText) || 0
  if (cardCount > withText && cardCount > 0) {
    L.push('')
    L.push(`> 这本书有 ${cardCount} 张章卡，其中 **${withText} 章**能读到正文，其余 ${cardCount - withText} 章只有卡。`)
    L.push('> 自然度只能分析有正文的章。如果这个数字和你以为的不一样，先查 `novel_audit({ focus: "stats" })` 里')
    L.push('> 「字数记录与正文对不对得上」，或者直接看 `chapters/` 目录下有没有文件。')
  }
  const issues = renderReadIssues(r, limit)
  if (issues.length) L.push('', ...issues)
  if (totals.migrated) {
    L.push('')
    L.push(`> 顺手迁移了 ${totals.migrated} 条旧版（1.8.0）的决定记录到新的 id 算法上——你之前标过的"保留"没有丢。`)
  }
  L.push('')
  L.push('> 自然度**不出总分**。同一段文字，删掉段尾结论和把句子全写短，分数可能一样高——')
  L.push('> 所以这里只给"相对这本书自己偏了多少"，判断权在你。')
  L.push('')

  // 趋势：这是主体
  const one = Array.isArray(r.trends) ? r.trends.find((t) => String(t.no) === String(r.scope)) : null
  const trendRows = one ? one.rows : []
  if (trendRows.length) {
    L.push(`## 相对基线的偏离（第 ${one.no} 章）`)
    L.push('')
    L.push('| 指标 | 本章 | 基线 | 偏离 | 比的是 |')
    L.push('| --- | --- | --- | --- | --- |')
    for (const row of trendRows.slice(0, 12)) {
      L.push(
        `| ${row.label} | ${row.now}${row.unit} | ${row.base}${row.unit} | ${row.deltaPct > 0 ? '+' : ''}${row.deltaPct}% | ${row.against} |`,
      )
    }
    L.push('')
    L.push('> 低于 15% 的偏离不列——真稿子里那点差别和噪声分不开。')
    L.push('')
  } else if (r.scope === 'all' && r.trends && r.trends.length) {
    const hot = r.trends
      .map((t) => ({ no: t.no, worst: t.rows && t.rows[0] }))
      .filter((x) => x.worst && Math.abs(x.worst.deltaPct) >= 30)
      .slice(0, 6)
    if (hot.length) {
      L.push('## 偏离最明显的章')
      L.push('')
      for (const h of hot) L.push(`- 第${h.no}章：${h.worst.label} ${h.worst.deltaPct > 0 ? '+' : ''}${h.worst.deltaPct}%（${h.worst.now} vs ${h.worst.base}${h.worst.unit}）`)
      L.push('')
    }
  }

  // 分类型列
  const byType = new Map()
  for (const f of r.findings) {
    if (!byType.has(f.type)) byType.set(f.type, [])
    byType.get(f.type).push(f)
  }
  if (!r.findings.length) {
    L.push('没有可判定的自然度问题。这不代表"没有 AI 味"——只代表下面这十类结构性行为都没超线。')
    L.push('')
  } else {
    L.push('## 具体是哪几类')
    L.push('')
    for (const type of TYPE_ORDER) {
      const list = byType.get(type) || []
      if (!list.length) continue
      const head = list.filter((f) => !f.muted).length
      L.push(`### ${NATURAL_TYPES[type]}（${head} 条${list.length > head ? `，另 ${list.length - head} 条你标了忽略` : ''}）`)
      L.push('')
      for (const f of list.slice(0, limit)) L.push(formatNaturalFinding(f))
      if (list.length > limit) L.push(`- …… 还有 ${list.length - limit} 条（\`limit\` 调大，或按章查）`)
      L.push('')
    }
  }

  if (r.voice && r.voice.rows && r.voice.rows.length) {
    L.push('## 人物声音（只看有 8 句以上样本的人）')
    L.push('')
    L.push('| 人物 | 台词数 | 句均 | 短句率 | 提示 |')
    L.push('| --- | --- | --- | --- | --- |')
    for (const row of r.voice.rows.slice(0, 10)) {
      L.push(`| ${row.name} | ${row.n} | ${row.mean} | ${Math.round(row.shortRate * 100)}% | ${row.issues ? `${row.issues} 条` : '—'} |`)
    }
    L.push('')
    if (r.voice.pairs.length) {
      L.push('**七项全重合的人**（读起来像同一个人）：')
      for (const p of r.voice.pairs) L.push(`- ${p.a} 与 ${p.b}`)
      L.push('')
    }
  }

  L.push('## 下一步')
  L.push('')
  L.push('- 逐条看：`novel_natural({ action: "status", chapter: 12 })` 只看那一章')
  L.push('- 判误报：`novel_natural({ action: "decide", id: "…", decision: "keep" })`（保留这条）')
  L.push('  或 `decision: "mute"`（这一卷同类都别报了）')
  L.push('- 要改：`novel_natural({ action: "rewrite", chapter: 12, id: "…" })` 出改写任务单，确认后再写回')
  L.push('')
  L.push('> 自然度只报**结构**：同一句里动作和情绪都写了、连着五段段尾都是结论、一段里因果六环齐全、')
  L.push('> 连续四句对话只递信息、这一章感官细节低于同卷中位。')
  L.push('> 「这句不好」「这个比喻假」查不出来，那要靠通读。')
  return L.join('\n')
}

// ---------------------------------------------------------------------------
// 改写任务单
// ---------------------------------------------------------------------------

/**
 * 改写任务单。
 *
 * 这里**不生成候选文本**。插件是确定性代码，它不知道"她低下头"和"她把袖子拉下来盖住手背"
 * 哪个更好——那是模型的活，也是作者的活。硬生成三个候选，最容易的后果是把有意的
 * 直白表达抹成另一种规整。
 *
 * 所以这里给的是：原文、为什么被标、三种**改法方向**（不写具体句子）、硬约束、
 * 以及写回的确切命令。这一步很重要——自动修复"去 AI 味"是这类工具最容易做坏的地方。
 */
export function renderRewriteBrief(result, finding, count = 3) {
  const f = finding || {}
  const n = Math.max(1, Math.min(5, Number(count) || 3))
  const L = []
  L.push(`# 改写任务单：${NATURAL_TYPES[f.type] || f.type}`)
  L.push('')
  L.push(`- 位置：第 ${f.chapter} 章${f.start || f.end ? `，第 ${f.start}–${f.end} 字` : ''}`)
  L.push(`- 置信度：${Math.round((f.confidence || 0) * 100)}%`)
  L.push(`- 触发规则：${f.type}（${f.reason}）`)
  L.push('')
  L.push('## 原文（**不许改以外的部分**）')
  L.push('')
  L.push('```text')
  L.push(String(f.text || ''))
  L.push('```')
  L.push('')
  L.push(`## 要 ${{ 3: '三', 2: '两', 1: '一', 4: '四', 5: '五' }[n] || n} 个候选，每个候选是一种不同的改法`)
  L.push('')
  const dirs = {
    emotion_explained: [
      '删掉直接命名情绪的那半句，只留动作',
      '把情绪换成一个具体的身体反应或一个动作细节',
      '保留情绪但把它挪到人物的台词里（让人物自己说出来）',
      '只删掉心理解释，留下情绪命名',
      '把这一句和上一句合并，用句号变逗号把解释吞掉',
    ],
    // 这条不能套 emotion_explained 的改法：原文里根本没有"命名情绪的那半句"，
    // 照着删会删掉真正的动作。这里要动的是"心里话"那一半。
    mind_explained: [
      '删掉「心里/意识到/明白」那半句，只留动作，看读的人还懂不懂',
      '把那句心理换成一个他手上的下一个动作',
      '把心里话挪进台词（让人物自己说出来），或者干脆不让他说',
      '把这条判断挪到前文去，这里就只剩事件本身',
      '留心理、删前面的动作：一拍只给一样，不要动作和心里话两头都写满',
    ],
    motive_explained: [
      '删掉「因为…」，让动作自己承担动机',
      '把动机挪到前文（让读者早就知道，这里就不必说）',
      '把动机换成一个具体的动作或物件',
      '让另一个人物把动机说出来（成为他的判断，不是叙述者的）',
      '保留但改成反问（"她不想再听见那个声音——难道不是吗"）',
    ],
    paragraph_closure: [
      '删掉段末那句结论，停在前一句的动作上',
      '把结论换成一个具体的物件或动作',
      '把结论挪到下一段开头，当作下一段的前提',
      '换成人物没说完的一句话',
      '保留结论但压成四个字以内的短句',
    ],
    causal_chain: [
      '删掉其中一个心理环节（情绪或判断），让动作承担',
      '在动作和结果之间空一句（不解释这中间发生了什么）',
      '把原因挪到前文，这一段只留事件和行动',
      '把六环压成三环：事件 → 动作 → 停住',
      '让结果不如人所愿（打破"所以必然如此"）',
    ],
    dialogue_flat: [
      '让其中一个人答非所问',
      '把一句信息拆成两半：先回避，被追问后才说',
      '让一个人听懂一半、或者听错一个字',
      '插一句完全跑题的废话（真人会这样）',
      '把其中一句改成反问',
    ],
    dialogue_direct: [
      '挑一个问句，让回答绕开它',
      '让被问的人先反问回去',
      '让回答只说一半，剩下用动作表示',
      '让一个人替另一个人回答',
      '把直答改成沉默 + 一个动作',
    ],
    scene_thin: [
      '加一个能表现人物状态的物件（不是随便加景物）',
      '把一处抽象描写换成一个可数的具体细节（数字、尺寸、牌子）',
      '补一个感官通道（本章缺的那个，不是全部）',
      '让一个动作做到一半被打断',
      '加一处不服务剧情、但属于这个空间的细节',
    ],
    chapter_tied: [
      '删掉章末的主题总结，停在具体画面上',
      '把"下章预告"那半句删掉，让悬着的东西继续悬着',
      '把人物判断改成一个人没说完的动作',
      '只保留冲突解释，删掉其余三件',
      '把最后一句换成一个物件或一个声音',
    ],
    voice_same: [
      '把其中一个人的句均压短（6 字以内）',
      '让一个人频繁用省略号，另一个从不用',
      '给一个人加一句专属的口头禅',
      '让一个人从不直接回答问题',
      '把一个人的用词层次拉开（文白 / 粗俗 / 术语）',
    ],
  }
  const pool = dirs[f.type] || dirs.emotion_explained
  for (let i = 0; i < n; i += 1) L.push(`${i + 1}. ${pool[i % pool.length]}`)
  L.push('')
  L.push('## 硬约束（违反任何一条，这个候选就不用）')
  L.push('')
  L.push('- 不改情节、不增删事实、不改人物知道的东西')
  L.push('- 不超出上面那段原文的范围（不要把改动扩散到别的句子）')
  L.push('- 保留作者登记在 `style.whitelist` 里的写法')
  L.push('- 不改字数太多：一个候选的字数在原文的 60%–140% 之间')
  L.push('- 不要为了"自然"加形容词、加比喻、加环境描写——那是另一种 AI 味')
  L.push('')
  L.push('## 写回（**不要自动执行**）')
  L.push('')
  L.push('选好一个候选、并且作者点头之后，才用下面这条命令覆盖这一段：')
  L.push('')
  L.push('```text')
  L.push(`novel_write({ novel: ${JSON.stringify((result && result.title) || '')}, chapter: ${f.chapter || 0}, text: "<改完的整章正文>", mode: "replace", status: "draft" })`)
  L.push('```')
  L.push('')
  L.push('`novel_write` 会先留备份、再写盘、最后把旧文件改名，diff 在回执里。手写改动不要绕过它——')
  L.push('绕过就没有备份，也拿不到 word/字符的对比。')
  return L.join('\n')
}
