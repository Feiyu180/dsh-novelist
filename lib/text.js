/**
 * 文本度量：中文字数、段落、对话比、n-gram。
 *
 * 为什么单独一层：长篇小说的一切判断（进度、偏离、体检）都建立在"这章多少字"上，
 * 而中文的"字"没有空格可数。这里统一口径：一个汉字 = 1 字，一个西文/数字词 = 1 字，
 * 标点、空白、Markdown 记号不算。起点/番茄的"字数"大致就是这个口径。
 */

const HAN = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff'
const HAN_RE = new RegExp(`[${HAN}]`, 'g')
const HAN_SPLIT_RE = new RegExp(`[${HAN}]`, 'g')
const LATIN_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g

/**
 * 中文字数：汉字 + 西文词。
 *
 * 为什么写成单次扫描而不是三个正则：
 *   旧版是 `match(HAN_RE)` + `replace(HAN_SPLIT_RE)` + `match(LATIN_RE)`——
 *   对 3000 字的一段要建一个 3000 元素的数组、再整串替换一次、再扫一遍。
 *   CPU profile 实测这一个函数占 `novel_audit` 总时间的 34%（15 万字 5 次调用 810ms）。
 *   改成一遍 for 循环只数不计数组，同一批语料逐字比对过，结果完全一致。
 */
export function countWords(text) {
  if (!text) return 0
  const s = String(text)
  let n = 0
  let inLatin = false
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff)) {
      n += 1
      inLatin = false
      continue
    }
    const isAlnum = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)
    if (isAlnum) {
      if (!inLatin) { n += 1; inLatin = true }
      continue
    }
    // 词内连接符（' ’ ‘ -）不算断词，其余字符一律断
    if (inLatin && (c === 0x27 || c === 0x2018 || c === 0x2019 || c === 0x2d)) continue
    inLatin = false
  }
  return n
}

/** 0 字显示成 0；上万按「12.4 万字」，方便一眼看进度。 */
export function fmtWords(n) {
  const v = Number(n) || 0
  if (v >= 10000) {
    const w = v / 10000
    return `${w >= 100 ? Math.round(w) : w.toFixed(1)} 万字`
  }
  return `${v.toLocaleString('zh-CN')} 字`
}

/** 一行"已经收过一句"的形态：句末标点、收尾引号/括号、破折号、省略号、Markdown 分隔线。 */
const PARA_TERMINAL_RE = /[。！？…!?.;:：；）)」』”"’'】》—]$/
/** 一行"一看就是新单元开头"的形态：引号开场、Markdown 记号、列表序号。 */
const PARA_OPEN_RE = /^[“「『#\-*>|]/
/** 行首缩进（全角空格 / 两个以上半角空格 / 制表符）：中文稿里这是"新起一段"的硬信号。 */
const PARA_INDENT_RE = /^(?:\u3000| {2,}|\t)/

/** 硬折行拼接：中文直接粘，西文之间补一个空格（PDF 抽出来的行是按视觉宽度断的）。 */
function joinHardWrap(prev, body) {
  const a = prev.slice(-1)
  const b = body.slice(0, 1)
  if (!a || !b) return prev + body
  // 行尾连字符 = 单词被断开（inter-\nnational），接回去时把连字符去掉
  if (a === '-' && /[a-z]/.test(b)) return prev.slice(0, -1) + body
  if (/[A-Za-z0-9]/.test(a) && /[A-Za-z0-9]/.test(b)) return `${prev} ${body}`
  return prev + body
}

/**
 * 这一行要不要接在上一行后面（=硬折行）？
 *
 * 判据只有"上一行没写完"，其余全是"别合"的否决票：
 *   1. 上一行以句末标点/收尾引号收尾 → 那本来就是一段的结尾，不能接；
 *   2. 这一行开头是引号/Markdown/列表号 → 新单元，不接；
 *   3. 这一行有行首缩进 → 中文稿里缩进就是"新起一段"；
 *   4. 上一行比这一块最宽的行短太多（< 75%）→ 它不是被折出来的，是另一段的末行。
 *
 * 第 3 条是唯一用到"原始行"而不是 trim 后文本的地方：硬折行的续行几乎不会缩进，
 * 而被 PDF/网页抽出来的正文，只有每段第一行带缩进。
 *
 * 第 4 条是"硬折行"的定义本身：折行是按**固定宽度**断的，所以除了末行，
 * 每一行都贴着这一块的最大宽度。短行 + 下一行只有两种可能：真段落的末行，
 * 或者夹在正文里的导航行（`第001回` / `==註釋==`）。实测真实语料上，
 * 不加这一条会多合并 44 处，全是这类导航行，而且会把紧随其后的第一段正文吞进去。
 */
function isHardWrap(prev, rawLine, body, maxLen) {
  if (PARA_TERMINAL_RE.test(prev)) return false
  if (PARA_OPEN_RE.test(body)) return false
  if (PARA_INDENT_RE.test(rawLine)) return false
  if (prev.length < maxLen * 0.75) return false
  return true
}

/**
 * 切段。
 * 小说里"空行分段"和"单换行分段"都常见，两种都认：先按空行切，
 * 再把单段里夹着的单换行也切开（网页排版里那通常就是一个自然段）。
 *
 * ## 为什么要再分一轮"硬折行"（本版）
 *
 * 旧版把**每一个**单换行都当分段。这对"一行一段"的中文稿是对的，但 PDF / 网页 /
 * 公众号复制出来的稿子是按**视觉宽度**折行的：一个自然段被切成八九行，行尾什么标点都没有。
 * 旧版于是把它数成 8–9 个"段落"，直接后果是「碎段」「节拍器」「一句一段占比」
 * 三条判据一起误报——而这三种稿子在真实用户里很常见（复制粘贴进编辑器的第一稿）。
 *
 * 所以现在多一道判据：上一行**没写完**（没有句末标点/收尾引号）且这一行不是新单元
 * （不以引号/Markdown/序号开头、没有行首缩进）时，两行合成一段。
 * 正常"一行一段"的稿子每一行都以 `。` 或 `”` 收尾，第 1 条就把它挡在外面，**一个都不合**。
 */
export function paragraphs(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').trim()
  if (!s) return []
  const out = []
  for (const block of s.split(/\n{2,}/)) {
    const rawLines = block.split('\n')
    let maxLen = 0
    for (const line of rawLines) {
      const body = line.trim()
      if (body.length > maxLen) maxLen = body.length
    }
    let cur = ''
    for (const rawLine of rawLines) {
      const body = rawLine.trim()
      if (!body) continue
      if (!cur) {
        cur = body
        continue
      }
      if (isHardWrap(cur, rawLine, body, maxLen)) {
        cur = joinHardWrap(cur, body)
        continue
      }
      out.push(cur)
      cur = body
    }
    if (cur) out.push(cur)
  }
  return out
}

/** 对话占比：引号内（且判定为台词）的字数 / 全文非空白字符数。 */
export function dialogueRatio(text) {
  const s = String(text || '').replace(/\s+/g, '')
  if (!s.length) return 0
  let inside = 0
  for (const span of dialogueSpans(text)) {
    if (span.citation) continue
    inside += span.body.replace(/\s+/g, '').length
  }
  return Math.min(1, inside / s.length)
}

/** 只留汉字，供 n-gram 用（标点/数字/空白都要去掉，否则重复统计会被标点撑爆）。 */
function hanOnly(text) {
  const m = String(text || '').match(HAN_RE)
  return m ? m.join('') : ''
}

/**
 * 高频 n-gram。
 * 中文没有分词，但"重复的四字串"是 AI 味最直接的指纹（同一种比喻、同一套动作描写）。
 * 只在纯汉字序列上滑窗，跨标点不算重复——这能过滤掉大部分误报。
 */
export function repeatedNgrams(texts, n = 4, minCount = 4) {
  const counter = new Map()
  for (const text of texts) {
    const body = hanOnly(text)
    for (let i = 0; i + n <= body.length; i += 1) {
      const g = body.slice(i, i + n)
      counter.set(g, (counter.get(g) || 0) + 1)
    }
  }
  return [...counter.entries()]
    .filter(([, c]) => c >= minCount)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
}

/**
 * AI 套话词表。
 * 选词标准：模型写中文小说时高频、且在好小说里密度明显更低。
 * 只报密度，不追求精确——它的用途是提醒"这章读起来像模型写的"，不是文字狱。
 */
export const AI_TICS = [
  '不由得',
  '不由自主',
  '下意识',
  '仿佛',
  '似乎',
  '一瞬间',
  '一时间',
  '一丝',
  '微微',
  '缓缓',
  '淡淡',
  '轻轻',
  '深吸一口气',
  '空气仿佛凝固',
  '时间仿佛静止',
  '不知过了多久',
  '眼中闪过',
  '嘴角勾起',
  '嘴角微微',
  '勾起一抹',
  '心中一紧',
  '心头一紧',
  '瞳孔一缩',
  '头皮发麻',
  '后背发凉',
  '与此同时',
  '然而',
  '顿时',
  '瞬间',
  '猛地',
  '深深地',
  '由衷地',
  '若有所思',
  '意味深长',
  '不容置疑',
  '不可思议',
  '无法言说',
  '前所未有',
  '缓缓开口',
  '沉声道',
  '低声道',
  '淡淡道',
  '冷笑一声',
  // 长篇里反复出现的那几个（来自逐章排查清单）。不禁 / 暗自思忖 这类
  // 问题不在难懂，在于它们替读者把主动性写完了。
  '不禁',
  '嘴角微扬',
  '勾起弧度',
  '弧度',
  '心中暗道',
  '暗自思忖',
  '暗自',
]

/**
 * 去重叠词频统计：同一处文字只算一次，长词优先。
 *
 * ## 为什么必须去重叠（本版）
 *
 * AI_TICS 是一张**互相包含**的表：`微微 ⊂ 嘴角微微`、`瞬间 ⊂ 一瞬间`、
 * `淡淡 ⊂ 淡淡道`、`缓缓 ⊂ 缓缓开口`、`弧度 ⊂ 勾起弧度`、`暗自 ⊂ 暗自思忖`、
 * `仿佛 ⊂ 空气仿佛凝固`。旧实现每个词各扫一遍，于是同一处文字被数成好几次——
 * 实测「他嘴角微微勾起一抹弧度。」11 个字命中 4 次（微微 / 嘴角微微 / 勾起一抹 / 弧度），
 * 密度 364‰。任何按密度设的阈值在这张表上都是虚的：写得越"成套"（越像模型），
 * 反而越容易命中，因为长短语本身就包含短词。
 *
 * ## 做法
 *
 * 按词长从长到短扫，命中后用一份位图把那几个字符占掉，后面的短词跳过已占位的位置。
 * 这样「嘴角微微」吃掉 4 个字之后，「微微」不再命中；而单独出现的「微微」照旧算一次。
 * 位置是**字符下标**，所以掩掉长词不会让后面的短词错位。
 */
function countDistinct(s, words) {
  const order = []
  for (const w of words) {
    const t = String(w == null ? '' : w)
    if (t) order.push(t)
  }
  const byLength = [...order].sort((a, b) => b.length - a.length)
  const used = new Uint8Array(s.length)
  const counts = new Map()
  for (const word of byLength) {
    let from = 0
    let n = 0
    for (;;) {
      const at = s.indexOf(word, from)
      if (at < 0) break
      from = at + word.length
      let free = true
      for (let k = at; k < at + word.length; k += 1) {
        if (used[k]) {
          free = false
          break
        }
      }
      if (!free) continue
      used.fill(1, at, at + word.length)
      n += 1
    }
    if (n) counts.set(word, n)
  }
  return { counts, order }
}

/**
 * 统计每个套话出现了几次，返回 Map<词, 次数>。
 * 顺序沿用 AI_TICS 的表顺序（面板上要看得出"最该改的排前面"由调用方再排一次）。
 */
export function countTics(text) {
  const s = String(text || '')
  const { counts, order } = countDistinct(s, AI_TICS)
  const out = new Map()
  for (const word of order) {
    if (counts.has(word)) out.set(word, counts.get(word))
  }
  return out
}

// ---------------------------------------------------------------------------
// AI 味的完整检测：词表上面覆盖"手滑用词"，这里覆盖"手滑写法"
// ---------------------------------------------------------------------------
//
// 为什么要做到句式级：模型写小说最像 AI 的地方，往往没有一处"微微/缓缓"，
// 而是整段的形状——先否定再立论、三连排比、段末必升华、过渡词打骨架。
// 这些用词表查不出来，只能上正则。下面每一类都对应"改前/改后"里的一条。
/**
 * 结构外露：小说的骨架不该露出来。
 *
 * 为什么没有「最后」和「再次」：它们在小说里是日常词（最后一次、他再次抬头），
 * 放进来会让每一章都误报。这里只留论说文的专属路标。
 */
export const AI_CONNECTORS = [
  '首先',
  '其次',
  '与此同时',
  '值得注意的是',
  '不难发现',
  '换句话说',
  '总而言之',
  '综上所述',
  '由此可见',
  '简而言之',
  '总的来说',
  '一言以蔽之',
  '毋庸置疑',
  '显而易见',
  '更重要的是',
]

/** 伪洞察：这些词本身没有信息，只是让人以为有。 */
export const AI_HEDGES = ['其实', '本质上', '说到底', '归根结底', '某种意义上', '某种程度上', '客观来讲', '严格来说']

/** 商业黑话：小说里出现，基本是走错片场。 */
export const AI_JARGON = [
  '赋能',
  '闭环',
  '抓手',
  '颗粒度',
  '颗粒感',
  '认知升级',
  '认知壁垒',
  '祛魅',
  '缝合',
  '范式',
  '生态位',
  '底层逻辑',
  '组合拳',
  '拉齐',
  '沉淀',
  '复用',
  '链路',
  '漏斗',
  '护城河',
  '飞轮',
  '降维打击',
  '水位',
  '对齐',
]

/** 段末升华 / 空预告：替读者激动，而不是让读者激动。 */
export const AI_UPGRADES = [
  '这告诉我们',
  '这或许就是',
  '或许正是',
  '这大概就是',
  '仿佛在诉说',
  '仿佛在告诉',
  '仿佛在等待',
  '仿佛在等',
  '某种意义上说',
  '他不知道，这一切',
  '他知道，从今往后',
  '而这一切',
  '命运的齿轮',
  '这就是生活的',
  '人生的意义',
  '时代的缩影',
]

/** 号召式收尾：公众号体。 */
export const AI_CTA = ['那么，我们该如何', '让我们一起', '不妨', '或许你也能', '你是否也', '愿你']

/**
 * 句式指纹。
 *
 * 这几条只抓**论说文专属**的形状，宁窄不宽。两个被砍掉的候选：
 *   「不是A。是B」（句号版）——中文小说里大量合法用法（"不是室温的那种温。是刚刚还在炉子上的
 *     的那种温"），抓它会把好句子也报出来。句号版请按 guide 的自查清单人工过。
 *   「三连顿号」——实测抓到的全是金额清单和日期列表（"一百的、五十的、十块的"），
 *     误报率太高。真三连抽象词（赋能、闭环、抓手）已经由 AI_JARGON 覆盖。
 */
export const AI_PATTERNS = [
  {
    key: 'notAbutB',
    label: '否定式定义（不是…而是…）',
    re: /不是[^。；！？\n]{1,40}而是/g,
  },
  { key: 'notOnly', label: '三段递进（不仅…而且…）', re: /不仅[^。\n]{1,60}而且/g },
  { key: 'bothAnd', label: '并列堆叠（既是…也是…）', re: /既是[^。\n]{1,40}也是/g },
  { key: 'enBracket', label: '中文夹英文括号', re: /[\u4e00-\u9fa5][（(][A-Za-z][A-Za-z .\-]{1,20}[)）]/g },
]

// ---- 引号扫描：区分「台词」和「引字」 ----

// 四种引号的开/收字符。顺序 = 原正则的四条分支顺序（首字符互斥，所以"最左的开引号"
// 就是原正则的最左匹配）。
const QUOTE_PAIRS = [
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
]
const QUOTE_CLOSER = new Map(QUOTE_PAIRS)

/**
 * 线性引号扫描。
 *
 * ## 为什么不写一个正则（本版）
 *
 * 旧版是 `/[^”]{0,600}/` 四条分支。那个 `{0,600}` 是**人为上限**，后果很具体：
 * 600 字以上的一段独白（内心独白、长篇陈词、一整段引文）**一条都不算台词**，
 * 静默退回叙述——对话比、每千字台词数、`stripDialogue` 的分母全部跟着错。
 *
 * 直接把上限去掉（`[^”]*`）会把 ReDoS 请回来：**未闭合**的左引号每试一个起点都要
 * 一路扫到文末才失败，n 个未闭合引号就是 O(n²)。实测 20000 个未闭合「“」在
 * 旧版 23.6 ms，改成无界 `*` 之后是十几秒。
 *
 * 所以改成手写扫描，代价是 O(n)、和有没有闭合无关：
 *   1. 只在"开引号"上起跳，用 `indexOf` 找它对应的收引号；
 *   2. 某个收引号**在当前位置之后再也没出现过**（`indexOf` 返回 -1），
 *      这种开引号就被判死（dead），后面不再找它——否则 n 个未闭合引号会各扫一遍全文，又回到 O(n²)；
 *   3. 都找不到闭合时，从下一个开引号继续，不重扫已经扫过的区间。
 *
 * 半角引号沿用旧口径：不跨行（`[^"\n]`）、至少一个字符（`{1,}` 而不是 `{0,}`）。
 * 其余三种引号允许空内容和跨行，与旧版一致。
 *
 * `visit(start, end, body)`：start/end 是**含引号**的绝对区间，body 是引号内的原文。
 */
function scanQuoteSpans(s, visit) {
  const len = s.length
  const dead = new Set()
  let i = 0
  while (i < len) {
    // 1) 找最左的那个开引号
    let open = ''
    let at = -1
    for (let k = 0; k < QUOTE_PAIRS.length; k += 1) {
      const o = QUOTE_PAIRS[k][0]
      if (dead.has(o)) continue
      const found = s.indexOf(o, i)
      if (found >= 0 && (at < 0 || found < at)) {
        at = found
        open = o
      }
    }
    if (at < 0) return
    const close = QUOTE_CLOSER.get(open)
    // 2) 找它对应的收引号
    const end = s.indexOf(close, at + 1)
    if (end < 0) {
      // 这个收引号之后再也不会出现 → 这类开引号从此不可能再闭合
      dead.add(open)
      i = at + 1
      continue
    }
    if (open === '"') {
      // 半角引号不跨行：中间出现换行就不算这一对
      const nl = s.indexOf('\n', at + 1)
      if (nl >= 0 && nl < end) {
        i = end
        continue
      }
      if (end === at + 1) {
        // 空引号（`""`）不是台词，旧版 `{1,}` 也不认
        i = end
        continue
      }
    }
    visit(at, end + 1, s.slice(at + 1, end))
    i = end + 1
  }
}
const HAN_ANY_RE = /[\u4e00-\u9fff]/
const CJK_TAIL_RE = /[\u4e00-\u9fff]$/
const CJK_HEAD_RE = /^[\u4e00-\u9fff]/
// 真正用来定位说话人的是"贴边"的形态：`X把碗放下，说：` 里动词收尾，`“…”X说。` 里动词起头。
// 用整段模糊匹配不行——`苓看了他一眼，没说话。` 里的"说"不是说话，会把人挂错。
const SPEECH_TAIL_RE = /(说|道|问|答|喊|叫|嘟囔|嘀咕|念叨|开口|应|骂|嚷|吼|补充|插嘴|接话|回话|解释|提醒|宣布)$/
const SPEECH_HEAD_RE = /^(说|道|问|答|喊|叫|嘟囔|嘀咕|念叨|开口|应|骂|嚷|吼|补充|插嘴|接话|回话|解释|提醒|宣布)/
const TRAIL_PUNCT_RE = /[，,。：:、；;！？…—\s]+$/
// 宾语标记：名字前面出现这些，说明它是"听话的人"而不是"说话的人"
const OBJECT_MARK_RE = /[对向朝冲给跟和与同]\s*$/

/**
 * 这个引号里包的是台词，还是被引用的字？
 *
 * 为什么要分：`刻得很深的"早"字`、`挡住半个"3"`、`停在"光"字最后一钩上`——
 * 这三处都被 DIALOGUE_RE 当成了对话。实测《某长篇》2508 个引号里 140 个是引字，
 * 全书的对话比、每千字台词数、人均台词长度都被它们污染。
 * 《某长篇》更极端：13 条"台词"里 4 条是引字，剩下的还全是没有人名的单句。
 *
 * 判据只有两条，都很硬：
 *   1. 里面没有一个汉字（纯数字/西文/符号）——小说里没人这么说话；
 *   2. ≤6 字、且前后都紧贴汉字——这是句子里的引字，不是台词。
 * 第二条的两个"紧贴"缺一不可：`"坐下吧。"` 前面是句号或换行、后面是"老师说"，
 * 都过不了，所以照旧算台词；`"早"` 前后是"的"和"字"，两条都过得了，算引字。
 */
function isCitation(body, source, start, spanLength) {
  const b = String(body || '').trim()
  if (!b) return true
  if (!HAN_ANY_RE.test(b)) return true
  if (countWords(b) > 6) return false
  const before = String(source || '').slice(Math.max(0, start - 1), start)
  const after = String(source || '').slice(start + spanLength, start + spanLength + 1)
  return CJK_TAIL_RE.test(before) && CJK_HEAD_RE.test(after)
}

/**
 * 扫出正文里所有引号及其位置。
 * 返回 [{ body, start, end, citation }]，citation=true 的调用方一般要跳过。
 */
export function dialogueSpans(text) {
  const s = String(text || '')
  const out = []
  if (!s) return out
  scanQuoteSpans(s, (start, end, body) => {
    out.push({ body, start, end, citation: isCitation(body, s, start, end - start) })
  })
  return out
}

/**
 * 一条台词是谁说的。
 *
 * 只在「名字 + 言说动词」同时出现时才认，并且排除宾语位置（对/向/朝…+名字），
 * 因为 `钱七对苓说：“…”` 里说话的是钱七——取"离引号最近的名字"会取到苓。
 *
 * 认不出来的就返回 null 让他算 unattributed。宁可漏，不可错：
 * 名字挂错会让"这个人说话什么风格"整份报告都失真，而漏掉只是样本少几条。
 */
// 否定的"说"不是说话：「看了他一眼，没说话」
const NEGATED_VERB_RE = /(没|不|未|别|无需|没有)(说|道|问|答|喊|叫|开口|应|出声)/

/** 引号前：同一行里、离引号最近的那个「名字 + 言说动词」。 */
function speakerBefore(s, spanStart, names) {
  const seg = s.slice(Math.max(0, spanStart - 28), spanStart)
  // 只看同一行：上一句的人不该为这一句负责
  const nl = seg.lastIndexOf('\n')
  const line = nl < 0 ? seg : seg.slice(nl + 1)
  let best = null
  for (const name of names) {
    let i = line.lastIndexOf(name)
    while (i >= 0) {
      const gap = line.slice(i + name.length)
      // 跨句的不算：`苓看了他一眼，没说话。` 后面接的引号不归苓
      const head = gap.split(/[。！？\n]/)[0].replace(TRAIL_PUNCT_RE, '')
      const ok =
        gap.length <= 12 &&
        SPEECH_TAIL_RE.test(head) &&
        !NEGATED_VERB_RE.test(head) &&
        // 宾语位置：这个名字是被说的对象，不是说话的人
        !OBJECT_MARK_RE.test(line.slice(Math.max(0, i - 2), i))
      if (ok) {
        // 取「名字与引号之间最短的那个」——它才是这句的主语
        if (!best || gap.length < best.gap) best = { name, gap: gap.length }
        break
      }
      i = i < 1 ? -1 : line.lastIndexOf(name, i - 1)
    }
  }
  return best ? best.name : null
}

/** 引号后：紧贴引号结尾的「名字 + 言说动词」，中间只允许一个标点。 */
function speakerAfter(s, spanEnd, names) {
  const seg = s.slice(spanEnd, spanEnd + 22)
  const head = seg.match(/^[，,。：:]?/)
  const body = seg.slice(head[0].length)
  for (const name of names) {
    if (!body.startsWith(name)) continue
    const gap = body.slice(name.length, name.length + 10)
    const lead = gap.replace(TRAIL_PUNCT_RE, '')
    if (SPEECH_HEAD_RE.test(lead) && !NEGATED_VERB_RE.test(lead)) return name
  }
  return null
}

/**
 * 按角色切对话并归属。
 *
 * 它的用途**不是**检测"全员同声"——实测过：王五与赵六的台词均长差 0.9 字、
 * 标准误 1.2，落在噪声里；人类语料《某短篇》里某甲和店家的句均只差 1.6 字。
 * 单看"说多长"，人和人本来就分不开，所以不做那个检测器。
 *
 * 它真正的用途是两个：
 *   1. 给「对话分层」那一环提供原料：每个角色现在说多长、说过什么，让改的人知道往哪拉开；
 *   2. 给「人设核对」提供样本：卡上写的口头禅/禁词/签名，得先知道哪些话是他说的才能核对。
 * 所以归属率比精细度重要，但**宁可漏不可错**——名字挂错，整份报告都不可信。
 */
export function dialogueBySpeaker(text, names = []) {
  const known = [...new Set((names || []).filter(Boolean))].sort((a, b) => b.length - a.length)
  const s = String(text || '')
  const spans = dialogueSpans(s).filter((x) => !x.citation)
  const per = new Map()
  let unattributed = 0
  for (const span of spans) {
    const who = speakerBefore(s, span.start, known) || speakerAfter(s, span.end, known)
    if (!who) {
      unattributed += 1
      continue
    }
    const rec = per.get(who) || { name: who, lens: [], samples: [], lines: [] }
    rec.lens.push(countWords(span.body))
    rec.lines.push(span.body)
    if (rec.samples.length < 3) rec.samples.push(span.body.slice(0, 60))
    per.set(who, rec)
  }
  const rows = [...per.values()]
    .filter((r) => r.lens.length >= 3)
    .map((r) => {
      const mean = meanOf(r.lens)
      return {
        name: r.name,
        n: r.lens.length,
        mean,
        sd: sdOf(r.lens),
        max: Math.max(...r.lens),
        samples: r.samples,
        lines: r.lines,
        stable: r.lens.length >= 4,
      }
    })
    .sort((a, b) => b.n - a.n)
  // 句均跨度只用样本够数的那几个算（3 句的均值太容易被一句话带跑）；
  // 但人太少时会退化用全部——否则短场景永远比不出东西。
  const stable = rows.filter((r) => r.stable)
  const pool = stable.length >= 2 ? stable : rows
  const means = pool.map((r) => r.mean)
  return {
    lines: spans.length,
    attributed: spans.length - unattributed,
    unattributed,
    rows,
    spread: means.length >= 2 ? Math.max(...means) - Math.min(...means) : null,
    spreadFrom: pool.length,
  }
}

/**
 * 闭集词频：[词, 次数] 数组，只列命中过的。
 *
 * 走 countDistinct（长词优先、占位抹掉），不是每个词各扫一遍——理由写在 countDistinct 顶上：
 * 这张表里的词互相包含，各扫一遍会让"密度"和"命中数"同时虚高，
 * 而 lib/flaws.js 的阈值正是在这两个数上做判断。
 * 返回顺序仍按词表顺序，调用方（面板、体检）排序口径不变。
 */
function countIn(text, list) {
  const s = String(text || '')
  const { counts, order } = countDistinct(s, list)
  const hits = []
  for (const word of order) {
    if (counts.has(word)) hits.push([word, counts.get(word)])
  }
  return hits
}

/**
 * 扫一段正文的 AI 味，按"叙述"（挖掉对话）算密度。
 * 返回的 rows 按命中数降序，方便体检直接列出最该改的几项。
 */
export function scanAiFlavor(text) {
  const raw = String(text || '')
  const narration = stripDialogue(raw)
  const words = countWords(narration)
  const rows = []

  const addWords = (kind, list) => {
    const hits = countIn(narration, list)
    if (!hits.length) return
    rows.push({ kind, hits, total: hits.reduce((a, [, n]) => a + n, 0), type: 'word' })
  }

  addWords('套话', AI_TICS)
  addWords('过渡词', AI_CONNECTORS)
  addWords('伪洞察', AI_HEDGES)
  addWords('商业黑话', AI_JARGON)
  addWords('段末升华', AI_UPGRADES)
  addWords('号召收尾', AI_CTA)

  for (const p of AI_PATTERNS) {
    const found = narration.match(p.re)
    const n = found ? found.length : 0
    if (n) rows.push({ kind: p.label, hits: [[p.label, n]], total: n, type: 'pattern' })
  }

  rows.sort((a, b) => b.total - a.total)
  const total = rows.reduce((a, r) => a + r.total, 0)
  const flat = []
  for (const r of rows) for (const [word, n] of r.hits) flat.push({ kind: r.kind, word, n })
  flat.sort((a, b) => b.n - a.n)
  return {
    words,
    total,
    density: words > 0 ? (total / words) * 1000 : 0,
    rows,
    top: flat.slice(0, 8),
  }
}

/**
 * 把对话挖空。
 * 为什么要挖：人物说话用"其实"很自然，叙述里用"其实"才是模型在给自己加戏。
 * 不区分的话，每章都会误报一堆。
 *
 * 挖成一个全角空格（等宽、不算字），不是删掉：删掉会让上下文的字符区间整体前移，
 * 调用方手里的偏移量全部作废。
 */
export function stripDialogue(text) {
  const s = String(text || '')
  if (!s) return s
  // 引字（"早"字 / 挡住半个"3"）留在叙述里：它不是台词，挖掉只会让叙述的字数虚低。
  const cuts = []
  scanQuoteSpans(s, (start, end, body) => {
    if (!isCitation(body, s, start, end - start)) cuts.push([start, end])
  })
  if (!cuts.length) return s
  let out = ''
  let from = 0
  for (const [start, end] of cuts) {
    out += s.slice(from, start) + '　'
    from = end
  }
  return out + s.slice(from)
}

// ---------------------------------------------------------------------------
// 五层偏差的度量原子：语言 / 叙事 / 人物 / 长篇 / 成因
// ---------------------------------------------------------------------------
//
// 这一层的立场：**能测的测，测不了的别假装测**。
// 「逻辑太顺」「比喻空洞」「人物太清醒」没有可判定的字符串形态，
// 硬查出来的一定是误报；对它们只给代理指标（比如因果连接密度）和人工清单。
// 下面每个函数返回的都是可解释的数字，不做"打分"——打分在 lib/flaws.js 里。

/** 缩写点：遮掉之后不参与切句（`Mr. Smith` / `etc.` / 拉丁缩写 `cf.` `od.`）。 */
const EN_ABBR = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'jr', 'sr', 'vs', 'etc',
  'inc', 'ltd', 'co', 'corp', 'dept', 'est', 'no', 'fig', 'vol', 'p', 'pp', 'al',
  'cf', 'ed', 'eds', 'ib', 'od',
])
/** 遮掉的点用的占位符（还原时按等长替换回 `.`）。 */
const DOT_MASK = '\u0000'
/** 句号后面跟这些字符，才可能是句末（`3.5` 的后面是数字，直接出局）。 */
const DOT_END_NEXT_RE = /[\s"'”’)）】》]/

/** 这个 `.` 是不是句末候选：后面必须是空白/收尾引号/结尾。 */
function isDotEnd(s, i) {
  const next = s[i + 1]
  return next === undefined || DOT_END_NEXT_RE.test(next)
}

/** 这个 `.` 是不是缩写的一部分（`e.g.` / `U.S.` / `Mr.` / `Ch. Darwin` / `W. von Goethe`）。 */
function isAbbrevDot(s, i) {
  const prev = s[i - 1]
  if (!prev || !/[A-Za-z]/.test(prev)) return false
  // 字母.字母. 的链：U.S. / e.g. / i.e. / a.m. / Ph.D.
  if (s[i - 2] === '.') return true
  let k = i - 1
  while (k >= 0 && /[A-Za-z]/.test(s[k])) k -= 1
  const word = s.slice(k + 1, i)
  if (EN_ABBR.has(word.toLowerCase())) return true
  // 单个大写字母：西文人名的首字母（`J. Smith` / `W. von Goethe` / `K. von Linné`）。
  // 单字母不看成句末，是因为西文里几乎没有"一个字母的句子"；而 `W. von Goethe`
  // 这种"首字母 + 小写介词"的形态如果不认，会把夹注切成两句（实测《墳》里有）。
  if (word.length === 1 && /[A-Z]/.test(word)) return true
  // 大写开头的短词 + 空格 + 大写开头：`Ch. Darwin` / `E. Haeckel`。
  // 只认单字母的话，真实语料里 `（Ch. Darwin）` 这种夹注会被切成两句（实测一章多出 4 句）。
  // 放宽的代价是"…got an A. Then he left."这种句子不切——少切一刀只是句子变长，
  // 切错一刀会让句长分布整个偏掉，两害相权取前者。
  if (word.length <= 3 && /^[A-Z]/.test(word) && /^\s+[A-Z]/.test(s.slice(i + 1, i + 12))) return true
  return false
}

/**
 * 把"不可能是句末"的点换成占位符（等长，不影响任何偏移）。三类：
 *   1. 后面不是空白/收尾引号/结尾 —— 那是小数（`3.5`）或网址，本来就不是句末候选；
 *   2. 前面不是字母 —— 那是列表序号（`:1.` / `3.`）或数字后面，不切；
 *   3. 缩写（见 isAbbrevDot）。
 *
 * 第 2 条是刻意加的边界：中文稿里的 `1.` `:2.` 这种编号很常见，把它们当句末会切出一堆
 * 两三个字的碎片句，句长分布整个偏掉。代价是"He scored 9. Everybody cheered."不切——
 * 少切一刀只是句子变长，切错一刀会让统计跟着错。
 */
function maskNonSentenceDots(s) {
  let out = ''
  let from = 0
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== '.') continue
    if (isDotEnd(s, i) && /[A-Za-z]/.test(s[i - 1] || '') && !isAbbrevDot(s, i)) continue
    out += s.slice(from, i) + DOT_MASK
    from = i + 1
  }
  return from ? out + s.slice(from) : s
}

/**
 * 贴在句首的收尾引号/括号（它们属于上一句）。
 * 只收**方向明确**的收尾字符：半角 `"` `'` 开合同形，收进来会把下一句的**开**引号
 * 拉到上一句句尾（英文 `He left. "Come back."` 就是这种情况），所以不收。
 */
const LEAD_CLOSER_RE = /^[」』”’）)】》]+/

/**
 * 句子切分。省略号也算句末：它在中文里就是停顿。
 *
 * ## 英文句号（本版）
 *
 * 旧版只认 `。！？!?…` 和 `...`（三个点以上）。纯英文或中英混排的稿子里
 * `He opened the door. The room was empty.` 整段是一"句"→ 句长只有一个样本 →
 * `cv = 0` → 被判"句子太整齐"。这是最典型的一类误判：不是写得整齐，是没切开。
 *
 * 现在单个 `.` 也算句末，但要挡住三类不该切的：
 *   1. 小数/网址：句点后面不是空白、也不是收尾引号 → 不可能是句末（`isDotEnd` 直接否掉）；
 *   2. 编号：句点前面不是字母（`1.` / `:2.`）→ 中文稿里的列表号，不当句末；
 *   3. 缩写：`U.S.` / `e.g.` / `Mr.` / `Ch. Darwin` —— 用等长占位符遮掉（见 maskNonSentenceDots）。
 * 遮罩与切分是两步：先遮（等长占位，偏移不变），再用一条只会命中真句末的正则切，
 * 最后把占位符还原。这样正则本身不需要任何 lookbehind，读起来也短。
 *
 * ## 收尾引号归上一句
 *
 * `“走吧。”他攥紧拳头。` 按 `。` 切出来是 `“走吧` + `”他攥紧拳头`——
 * 收尾引号粘到了下一句的开头。字数口径不受影响（标点不算字），但
 * "这句话是不是台词""这句多长"这类按字符串判断的地方会看错。
 * 所以切开后把句首的收尾引号还回上一句。
 */
export function splitSentences(text) {
  const s = maskNonSentenceDots(String(text || '').replace(/\r\n?/g, '\n'))
  const parts = s.split(/[。！？!?…]+|\.{3,}|\.(?=[\s"'”’)）】》]|$)/)
  const out = []
  for (const raw of parts) {
    // 空白压成一个空格，不是删掉：中文里删不删都一样（标点不算字），
    // 但英文里删掉就把 `The room` 粘成了 `Theroom` —— countWords 会数成 1 个词，
    // 整句长度全变成 1，"句子太整齐"这条误判就换个方式又冒出来了。
    const piece = raw.replace(/\s+/g, ' ').trim()
    if (!piece) continue
    const lead = piece.match(LEAD_CLOSER_RE)
    if (lead && out.length) {
      out[out.length - 1] += lead[0]
      const rest = piece.slice(lead[0].length).trim()
      if (rest) out.push(rest)
      continue
    }
    out.push(piece)
  }
  return out.map((piece) => piece.replace(/\u0000/g, '.'))
}

function meanOf(list) {
  return list.length ? list.reduce((s, x) => s + x, 0) / list.length : 0
}

function sdOf(list) {
  if (list.length < 2) return 0
  const m = meanOf(list)
  return Math.sqrt(list.reduce((s, x) => s + (x - m) ** 2, 0) / list.length)
}

/**
 * 句长分布。
 *
 * cv（变异系数 = 标准差/均值）是这里最有用的一个数：模型写的句子长度太整齐，
 * 而人写的东西长短差得厉害。它与"字数多少"无关，长章短章可以直接比。
 */
export function sentenceStats(text) {
  const lens = splitSentences(text).map((s) => countWords(s)).filter((n) => n > 0)
  const m = meanOf(lens)
  const d = sdOf(lens)
  return {
    n: lens.length,
    mean: m,
    sd: d,
    cv: m > 0 ? d / m : 0,
    short: lens.length ? lens.filter((l) => l <= 8).length / lens.length : 0,
    long: lens.length ? lens.filter((l) => l >= 30).length / lens.length : 0,
    longest: lens.length ? Math.max(...lens) : 0,
  }
}

/**
 * 短语级排版：以冒号收尾的行（"他敲："这种引文路标）。
 *
 * 为什么值得单独量：冒号本身不是病——中文小说里它引对白、引输入、引清单都是正当用法。
 * 病的是**同一个格式变成唯一的镜头语言**：一整章都用"动词 + 冒号 + 空行 + 引文"往下推，
 * 动词还只有那一个。所以要同时给出总量（每万字几处）和集中度（最多的那个动词占几成）。
 *
 * 实测：《某长篇》卷内中位 14.3 处/万字，第 36 章 134 处/万字、其中 57% 是「他敲：」；
 *      同一作者的《某长篇》中位 0 处——阈值必须相对这本书自己，不能用一个绝对数。
 */
export function formatLeads(text) {
  const s = String(text || '')
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const leads = lines.filter((l) => /[：:]$/.test(l))
  const verbs = new Map()
  for (const l of leads) {
    const m = l.match(/([\u4e00-\u9fff]{1,4})[：:]$/)
    if (m) verbs.set(m[1], (verbs.get(m[1]) || 0) + 1)
  }
  const top = [...verbs.entries()].sort((a, b) => b[1] - a[1])[0] || null
  return {
    lines: lines.length,
    leads: leads.length,
    topVerb: top ? top[0] : '',
    topCount: top ? top[1] : 0,
    topShare: leads.length && top ? top[1] / leads.length : 0,
  }
}

/**
 * 重定语：一个**分句**里四个以上"的"。
 *
 * 为什么按分句不按整句：中文一句话可以用逗号串起好几个短分句，
 * 整句数"的"会把列举和算式一起算进去（实测误报："e 的七百次方大约是 10 的 304 次方"、
 * "主板上有一个 AGP 插槽，褐色的，空的"）。定语链长不长，看的是**一个分句内部**
 * 叠了几层——那才是"读到名词时已经忘了句首在说谁"。
 *
 * 这条在短句书里几乎不触发，那是对的：实测《某长篇》10.6 万字只有 1 处，
 * 《某长篇》8.4 万字 0 处。它存在的意义是抓住那种整段定语套定语的长句书。
 */
export function heavyModifiers(text, max = 2) {
  const hits = []
  for (const s of splitSentences(text)) {
    for (const raw of s.split(/[，,；;、]/)) {
      const clause = raw.trim()
      if (!clause) continue
      const n = (clause.match(/的/g) || []).length
      if (n >= 4) hits.push({ n, clause })
    }
  }
  hits.sort((a, b) => b.n - a.n)
  return {
    hits: hits.length,
    worst: hits[0] ? hits[0].n : 0,
    samples: hits.slice(0, max).map((h) => clip(h.clause, 60)),
  }
}

/** 段长分布。同一套逻辑：cv 太低 = 详略不分（每段差不多厚）。 */
export function paragraphStats(text) {
  const lens = paragraphs(text).map((p) => countWords(p)).filter((n) => n > 0)
  const m = meanOf(lens)
  const d = sdOf(lens)
  return {
    n: lens.length,
    mean: m,
    sd: d,
    cv: m > 0 ? d / m : 0,
    short: lens.filter((l) => l <= 40).length,
    long: lens.filter((l) => l >= 200).length,
    max: lens.length ? Math.max(...lens) : 0,
  }
}

/**
 * 塑料细节：标准化到没有画面的通用描写。
 *
 * 与 AI_TICS 分开维护，因为改法不同——套话是"删掉"，塑料细节是"换成一个真的动作"。
 * 两张表有重叠（空气仿佛凝固），这里按 AI_TICS 去重，避免同一处被报两遍。
 */
export const PLASTIC_RAW = [
  '心脏狂跳',
  '心跳如雷',
  '心如擂鼓',
  '心跳漏了一拍',
  '伸手不见五指',
  '空气凝固',
  '空气仿佛凝固',
  '冷汗直流',
  '冷汗涔涔',
  '一头冷汗',
  '头皮发麻',
  '后背发凉',
  '背脊发凉',
  '脊背发凉',
  '血液凝固',
  '大脑一片空白',
  '脑中一片空白',
  '脑子嗡的一声',
  '心里咯噔',
  '浑身一震',
  '浑身一僵',
  '瞳孔骤缩',
  '瞳孔一缩',
  '倒吸一口凉气',
  '倒吸一口冷气',
  '嘴角抽搐',
  '嘴角抽了抽',
  '额头青筋',
  '青筋暴起',
  '双腿发软',
  '腿一软',
  '手心全是汗',
  '手心冒汗',
  '时间仿佛静止',
  '时间凝固',
  '时间仿佛在这一刻',
  '目光如炬',
  '眼神深邃',
  '深渊般的',
  '不易察觉地',
  '微不可察',
  '几不可察',
  '若有若无',
  '欲言又止',
  '五味杂陈',
  '百感交集',
  '万念俱灰',
  '如遭雷击',
  '如坠冰窟',
  '五雷轰顶',
]

export const PLASTIC = PLASTIC_RAW.filter((w) => !AI_TICS.includes(w))

/**
 * 抽象大词。
 *
 * 这些词本身没错，错在密度：一段里连着出现三个，文字就变成了"高级但空"。
 * 只在叙述里算（人物说"命运"很自然）。
 */
export const ABSTRACT = [
  '坚定',
  '深邃',
  '不容置疑',
  '深不见底',
  '宏大',
  '浩瀚',
  '苍茫',
  '极致',
  '纯粹',
  '永恒',
  '虚无',
  '命运',
  '灵魂',
  '深渊',
  '光芒',
  '气场',
  '底蕴',
  '格局',
  '质感',
  '锋芒',
  '凌厉',
  '漠然',
  '疏离',
  '沉静',
  '悲悯',
  '虔诚',
  '宿命',
  '救赎',
  '荒芜',
  '喧嚣',
]

/** 情绪词。两个方向都用它：太低 = 情绪真空（死人味），太高 + 在台词里 = 直说。 */
export const EMOTION = [
  '害怕',
  '恐惧',
  '恐慌',
  '惊慌',
  '慌张',
  '紧张',
  '焦虑',
  '不安',
  '难过',
  '悲伤',
  '痛苦',
  '绝望',
  '委屈',
  '羞愧',
  '尴尬',
  '厌恶',
  '恶心',
  '厌烦',
  '高兴',
  '开心',
  '喜悦',
  '兴奋',
  '得意',
  '满足',
  '安心',
  '心疼',
  '后悔',
  '懊悔',
  '嫉妒',
  '羡慕',
  '孤独',
  '寂寞',
  '麻木',
  '疲惫',
  '烦躁',
  '愤怒',
  '生气',
  '恼火',
  '愧疚',
  '羞耻',
  '想念',
]

/** 把话说清楚的连接词：出现在叙述里就是"作者在替读者理解"。 */
export const EXPLAIN_LINKS = ['这说明', '也就是说', '换句话说', '这意味着', '之所以', '正是因为', '原因是', '换言之']

/** 心理动词。密度高 = 情绪说明书化（他感到……他意识到……）。 */
export const FELT_WORDS = [
  '感到',
  '感觉到',
  '内心深处',
  '内心',
  '心底',
  '心中',
  '心头',
  '脑海中',
  '思绪',
  '情绪',
  '心情',
  '意识到',
]

/** 比喻引导词。 */
export const SIMILE_WORDS = ['仿佛', '宛如', '好像', '如同', '像是', '恍若', '犹如', '好似']

/**
 * 空洞比喻的**唯一**可判定形态：比喻词后面接的是"一种/某种/说不出的"。
 * 这时候本体根本没落地——它只是让你觉得落地了。
 * 其余的空洞比喻查不出来，靠 guide 的自查清单人工过。
 */
const SIMILE_VAGUE_RE = /(仿佛|宛如|好像|如同|像是|恍若|犹如|好似)[^。！？\n]{0,8}(一种|某种|什么|莫名的|说不出的|难以言喻)/g

/** 因果与顺承连接词：逻辑太顺的代理指标（人物每一步都有原因，读起来假）。 */
export const CAUSAL_WORDS = ['于是', '所以', '因此', '接着', '随后', '然后', '结果', '这说明', '正因为']

const MEASURE_RE = /[一二三四五六七八九十百千万零两0-9]+(只|条|张|块|元|毛|分|文|岁|斤|米|公里|层|楼|间|步|寸|尺|斗|碗|杯|瓶|包|根|支|把|片|颗|粒|滴|天|年|月|日|号|点)/g
const LATIN_TOKEN_RE = /[A-Za-z]{2,}[0-9]*/g
const BODY_RE = /(手指|指甲|手腕|胳膊|肩膀|后背|腰|膝盖|脚踝|喉咙|牙齿|舌头|眼睛|眉毛|鼻子|耳朵|头发|后颈|下巴|手心|掌心|虎口|太阳穴|指节|锁骨)/g

/**
 * 具体性：数字、钱、尺寸、时间、拉丁词、身体部位。
 *
 * 为什么是"具体"而不是"有画面"：能数的只有这些。它们是"作者真的摸过这个世界"
 * 的最小证据——「三十块」「两毛」「三轮」「膝盖」这种东西，编不出来。
 */
export function concreteness(text) {
  const s = String(text || '')
  const words = countWords(s) || 1
  const num = (s.match(/\d+/g) || []).length
  const measure = (s.match(MEASURE_RE) || []).length
  const latin = (s.match(LATIN_TOKEN_RE) || []).length
  const body = (s.match(BODY_RE) || []).length
  const total = num + measure + latin + body
  return { num, measure, latin, body, total, perK: (total / words) * 1000 }
}

/**
 * 对话统计：占比、直说情绪、把自己的动机讲明白。
 *
 * 「潜台词」没法直接测，但它的反面能测：台词里明说"我觉得我很害怕"，
 * 就是没有潜台词。这个比例高到一定程度，人物的嘴就变成了旁白。
 */
export function dialogueStats(text) {
  const s = String(text || '')
  const spans = dialogueSpans(s).filter((x) => !x.citation)
  const lines = spans.map((x) => x.body.replace(/\s+/g, '')).filter(Boolean)
  const words = countWords(s)
  const inside = lines.reduce((n, l) => n + countWords(l), 0)
  let direct = 0
  let explained = 0
  const samples = []
  const explainSamples = []
  for (const line of lines) {
    if (/(我|俺|咱)/.test(line) && /(觉得|感觉|感到|很|好|太|特别|真|非常)/.test(line) && EMOTION.some((e) => line.includes(e))) {
      direct += 1
      if (samples.length < 4) samples.push(line)
    }
    if (/(因为|所以|其实|就是说|你也知道|我的意思是)/.test(line)) {
      explained += 1
      if (explainSamples.length < 4) explainSamples.push(line)
    }
  }
  return {
    lines: lines.length,
    chars: inside,
    ratio: words > 0 ? inside / words : 0,
    words,
    direct,
    directRate: lines.length ? direct / lines.length : 0,
    explained,
    explainedRate: lines.length ? explained / lines.length : 0,
    samples,
    explainSamples,
  }
}

/** 越过度的三个子指标：解释连接词、心理动词、段末补一句解释。 */
export function explainStats(text) {
  const narration = stripDialogue(text)
  const words = countWords(narration) || 1
  const links = countIn(narration, EXPLAIN_LINKS)
  const felt = countIn(narration, FELT_WORDS)
  const causal = countIn(narration, CAUSAL_WORDS)
  // 段末补解释：「。他明白过来了」——读者已经看懂了，作者又总结一遍
  const tails = (narration.match(/[。！？][^。！？\n]{0,10}(明白|懂了|知道|意识到|明白过来|清楚了|这才明白)/g) || []).length
  const sum = (rows) => rows.reduce((n, [, c]) => n + c, 0)
  return {
    words: countWords(narration),
    links: sum(links),
    felt: sum(felt),
    causal: sum(causal),
    tails,
    topLinks: links.sort((a, b) => b[1] - a[1]).slice(0, 5),
    topFelt: felt.sort((a, b) => b[1] - a[1]).slice(0, 5),
    perK: ((sum(links) + sum(felt) + tails) / words) * 1000,
    causalPerK: (sum(causal) / words) * 1000,
  }
}

/** 塑料细节 + 抽象大词 + 空洞比喻，一次扫完（只在叙述里算）。 */
export function scanPlasticity(text) {
  const narration = stripDialogue(text)
  const words = countWords(narration) || 1
  const plastic = countIn(narration, PLASTIC)
  const abstract = countIn(narration, ABSTRACT)
  const simile = countIn(narration, SIMILE_WORDS)
  const vague = narration.match(SIMILE_VAGUE_RE) || []
  const sum = (rows) => rows.reduce((n, [, c]) => n + c, 0)
  const plasticTotal = sum(plastic)
  const abstractTotal = sum(abstract)
  const simileTotal = sum(simile)
  return {
    words: countWords(narration),
    plastic: plasticTotal,
    abstract: abstractTotal,
    simile: simileTotal,
    vague: vague.length,
    perK: (plasticTotal / words) * 1000,
    abstractPerK: (abstractTotal / words) * 1000,
    similePerK: (simileTotal / words) * 1000,
    plasticHits: plastic.sort((a, b) => b[1] - a[1]),
    abstractHits: abstract.sort((a, b) => b[1] - a[1]),
    top: [...plastic, ...abstract]
      .flatMap(([word, n]) => [{ word, n }])
      .sort((a, b) => b.n - a.n)
      .slice(0, 8),
    vagueSamples: vague.slice(0, 3).map((m) => m.trim()),
  }
}

/** 情绪密度：太低 = 死人味，太高 = 情绪说明书。 */
export function emotionStats(text) {
  const s = String(text || '')
  const words = countWords(s) || 1
  const hits = countIn(s, EMOTION)
  const total = hits.reduce((n, [, c]) => n + c, 0)
  return {
    words,
    total,
    distinct: hits.length,
    perK: (total / words) * 1000,
    top: hits.sort((a, b) => b[1] - a[1]).slice(0, 6),
  }
}

/**
 * 闭集词在全书范围内的**章数覆盖**。
 *
 * 为什么不用 n-gram 找"复读"：实测过，4/3 字 n-gram 的榜首永远是人物名和
 * 「自己／时候／出来／知道」，人类小说同样如此（把《某短篇》切成 6 段跑，
 * 榜首是 妈妈×114、自己×58）——它分不开人和 AI，是个误报制造机。
 *
 * 真正的"复读"信号是**可替换的风格词**跨了很多章：坚定、仿佛、深邃。
 * 所以只在闭集（套话 + 抽象大词 + 塑料细节）里数，把这些词的章分布摊开。
 */
export function repeatTics(entries, opts = {}) {
  const minChapters = Math.max(2, Number(opts.minChapters) || 3)
  const wanted = [...new Set(opts.words ? opts.words : [...AI_TICS, ...ABSTRACT, ...PLASTIC])]
  const map = new Map()
  for (const entry of entries) {
    const narration = stripDialogue(entry.text)
    const words = countWords(narration) || 1
    // 同样走去重叠计数：这张表里 `弧度` 被 `勾起弧度` 包着、`不容置疑` 同时在 AI_TICS
    // 和 ABSTRACT 里；各扫一遍会让"跨了几章"和 perK 都偏高。
    const { counts } = countDistinct(narration, wanted)
    for (const [word, n] of counts) {
      const rec = map.get(word) || { word, count: 0, chapters: [], words: 0 }
      rec.count += n
      rec.chapters.push(entry.no)
      rec.words += words
      map.set(word, rec)
    }
  }
  return [...map.values()]
    .filter((r) => r.chapters.length >= minChapters)
    .sort((a, b) => b.chapters.length - a.chapters.length || b.count - a.count)
    .map((r) => ({ ...r, chapters: r.chapters.sort((a, b) => a - b), perK: (r.count / (r.words || 1)) * 1000 }))
}

/** 段落节奏：段均句数 + 单句段占比。
 *
 * 为什么不是段长字数的 cv：那个量的是"一段写多长"，方差被句子长短撑着——
 * 网文一段一句，cv 反而比人类小说高。真正像节拍器的是**每段几句**。
 * 实测人类小说段均 7.7–16.3 句，网文章节中位 2.6 句，两边的区间完全不重叠。
 */
export function paragraphRhythm(text) {
  const counts = paragraphs(text)
    .map((p) => splitSentences(p).length || 1)
    .filter((n) => n > 0)
  if (!counts.length) return { paras: 0, mean: 0, single: 0, long: 0, max: 0 }
  const mean = meanOf(counts)
  return {
    paras: counts.length,
    mean,
    single: counts.filter((n) => n === 1).length / counts.length,
    long: counts.filter((n) => n >= 4).length / counts.length,
    max: Math.max(...counts),
  }
}

/** 单个风格词的最高密度（每千字）。给「微微/淡淡/缓缓 每千字超 3 个」这种逐词阈值用。 */
export function topTicDensity(text, opts = {}) {
  const narration = stripDialogue(text)
  const words = countWords(narration) || 1
  const rows = [...countIn(narration, AI_TICS)].sort((a, b) => b[1] - a[1])
  if (!rows.length) return { word: '', count: 0, perK: 0, rows: [] }
  const minHits = Math.max(1, Number(opts.minHits) || 1)
  // 绝对计数下限：密度制在短样本上必然失真。12 个字里命中 1 次 = 每千字 83 次，
  // 会直接打满阈值。forge 那条注释里的原话：单个词偶然出现（「屏住气息」是正常写法），
  // 绝不算痕迹。所以除了密度，还要有"至少出现过几次"。
  const qualified = rows.find(([, n]) => n >= minHits) || [rows[0][0], rows[0][1]]
  return {
    word: qualified[0],
    count: qualified[1],
    perK: (qualified[1] / words) * 1000,
    rows: rows.slice(0, 5).map(([word, n]) => ({ word, n, perK: (n / words) * 1000 })),
  }
}

/**
 * 子句起点匹配。
 *
 * 两字以内的词只认「出现在子句开头」的命中，其余按整串算。理由很实际：
 * 人物卡的「绝不说」里写「在下」，正文里「他坐在下手」不该算命中；
 * 写「滚」，正文里「滚烫」也不该算。三字以上不太会撞，照常匹配。
 */
export function clauseHits(text, term) {
  const s = String(text || '')
  const t = String(term || '')
  if (!s || !t) return 0
  const short = [...t].length <= 2
  let from = 0
  let n = 0
  for (;;) {
    const i = s.indexOf(t, from)
    if (i < 0) break
    from = i + t.length
    if (!short) {
      n += 1
      continue
    }
    const prev = i === 0 ? '' : s.slice(i - 1, i)
    if (!prev || /[。！？…，、；：「『“"\s]/.test(prev)) n += 1
  }
  return n
}

/**
 * 文风白名单掩码（等长替换）。
 *
 * 解决的问题：有些"AI 套话"在某一本书里是**合法术语**——《某长篇》整本建在"锚点"上，
 * 而「锚点」在我的 AI_JARGON 里；写冷硬文风的作者还常用「仿佛」当明喻。
 * 不给它们一条出路，作者只能二选一：关掉扫描，或者改掉自己的语感。
 *
 * 做法照抄 dsh-novel-forge 的 maskWhitelistSpans：扫描前把登记过的字面串替换成
 * **等长**的占位字。等长很关键——字数、行号、句位全都与原文一致，
 * 所以"分母"不变，只是这些字不再被任何维度计入。
 *
 * 占位字用的是生僻汉字「龥」（U+9FA5）而不是 \u0000：本插件的字数口径是
 * "汉字 + 西文词"，把汉字换成 \u0000 会让分母变小，密度类指标跟着漂。
 * 换成同样算 1 个字的生僻汉字，`countWords` 逐字不变——这正是 forge 用
 * "去空白字符数"做分母才能省掉的那一步，我们的口径不同，所以补在这里。
 */
const MASK_CHAR = '\u9fa5'

export function maskWhitelist(text, list = []) {
  const s = String(text || '')
  const terms = (Array.isArray(list) ? list : [])
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  if (!terms.length || !s) return s
  const units = s.split('')
  const masked = new Array(units.length).fill(false)
  for (const term of terms) {
    let from = 0
    for (;;) {
      const i = s.indexOf(term, from)
      if (i < 0) break
      from = i + term.length
      // 已经掩掉的位置不再重复掩（长词优先，重叠处只算一次）
      let free = true
      for (let k = i; k < i + term.length; k += 1) {
        if (masked[k]) {
          free = false
          break
        }
      }
      if (!free) continue
      for (let k = i; k < i + term.length; k += 1) {
        masked[k] = true
        units[k] = MASK_CHAR
      }
    }
  }
  return units.join('')
}

/**
 * 占位符：模型赶进度时会留 TODO / 待补 / XXX，读者一眼就看见。
 * 这是**零容忍**项，所以宁可把模式写窄：只认那些人写小说时绝不会打出来的写法。
 */
const PLACEHOLDER_PATTERNS = [
  /【(?:待[填补写]|略|此处省略)】/g,
  /\[(?:待填|待补|TODO|TBD|FIXME)\]/gi,
  /（(?:待补|待填|略)）/g,
  /\((?:待补|待填|TODO|TBD)\)/gi,
  /\bTODO\b/g,
  /\bFIXME\b/g,
  /\bTBD\b/g,
  /\bXXX+\b/g,
  /待补(?:一段|下文|此处|说明)?/g,
  /待填(?:一段|此处)?/g,
  /此处(?:待补|省略)/g,
]

export function findPlaceholders(text) {
  const s = String(text || '')
  const out = new Set()
  for (const re of PLACEHOLDER_PATTERNS) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(s))) out.add(m[0])
  }
  return [...out]
}

/**
 * 模型自言自语：正文里出现"作为一个 AI""以下是正文"这类话，说明它没在写小说。
 * 只收不可能出现在小说叙事里的几句——宁可漏，因为这条是**拦**不是报。
 */
const SELF_NARRATION = [
  '作为一个语言模型',
  '作为语言模型',
  '作为一个AI',
  '作为一个 AI',
  '作为AI语言模型',
  '作为 AI 语言模型',
  '我是一个AI',
  '我是一个 AI',
  '以下是正文',
  '以下是续写',
  '以下是小说的',
  '希望这段文字',
  '如果你需要我继续',
  '我可以继续为你',
  '请告诉我你是否',
]

export function findSelfNarration(text) {
  const s = String(text || '')
  return SELF_NARRATION.filter((phrase) => s.includes(phrase))
}

/**
 * 工程术语泄漏：正文里出现代码/工具链的痕迹，说明写作时上下文串了。
 *
 * 只留 8 个**中文小说里不可能自然出现**的写法。这一条默认关着：
 * 科技题材会把「运行时」「报错」「接口文档」当正常词用（《某长篇》实测 5/5 全是合法用例），
 * 所以真正的判据不是"像术语"，而是"这本小说里不可能出现"。
 */
const ENGINEERING_WORDS = [
  'TypeError',
  'ReferenceError',
  'console.log',
  'null pointer',
  'stack trace',
  'segmentation fault',
  'git commit',
  'npm install',
]

export function findEngineeringLeaks(text) {
  const s = String(text || '')
  return ENGINEERING_WORDS.filter((word) => s.includes(word))
}

/**
 * 末尾标记行的形态（整行匹配，行首行尾的空白由调用方 trim）。
 * 与旧正则的七个分支一一对应，一个都没少。
 */
const TAIL_MARKER_RES = [
  /^（本章完）$/,
  /^\(本章完\)$/,
  /^全文完$/,
  /^\*{3,}$/,
  /^-{3,}$/,
  /^—{3,}$/,
  /^={3,}$/,
  /^[#~·。…]{2,}$/,
]

/**
 * 从尾部往前裁掉标记行。
 *
 * ## 为什么不能再用那条正则（本版）
 *
 * 旧实现是 `/(?:\n\s*(?:（本章完）|…)\s*)+$/`。它有两个毛病，第二个是致命的：
 *   1. `\s` 本身包含 `\n`，而分组又是 `+` 重复的 → 一段连续空白可以有指数种分法；
 *   2. 匹配**失败**时（末尾不是标记，比如 `…***\n不是标记的尾巴`），引擎必须把所有分法
 *      都试一遍才敢说"不匹配"。实测：10 行 0.4ms / 18 行 21ms / 22 行 326ms / 24 行 1267ms，
 *      每加两行翻四倍；3000 行跑 300 秒不返回。
 *      而 `novel_audit` 和 `novel_write` 的门禁**每章**都要调它一次。
 *
 * ## 现在的做法
 *
 * 逐行从尾部往前扫，一行只做一次"整行是否标记"的判断，不回溯：
 *   - 末尾是标记行 → 连它前面那个换行一起裁掉，继续看上一行；
 *   - 末尾是空白行 → 空白行属于"标记行之间的间隔"，一起裁（与旧正则的 `\s*` 等价）；
 *   - 末尾既不是标记也不是空白 → 停。
 * 复杂度 O(正文长度)，与标记行有多少行无关。判定结果与旧实现逐例对齐
 * （`tools/verify-text-fix.mjs` 里用旧正则做对照，k=0..24 全部比过）。
 *
 * 一个细节：本函数不负责 `trim()`，返回的串可能带着标记行之前的行尾空白，
 * 调用方 `.trim()`（与旧实现的 `.replace(...).trim()` 完全一致）。
 */
function stripTailMarkers(s) {
  let end = s.length
  for (;;) {
    if (end <= 0) break
    // 只看"最后一行"：从 end-1 往前找到最近的一个换行
    const nl = s.lastIndexOf('\n', end - 1)
    if (nl < 0) break // 剩下的整块没有换行 → 它不是"末尾标记行"，停
    const line = s.slice(nl + 1, end).trim()
    if (!line) {
      // 空白行：旧正则里由标记前后的 `\s*` 吃掉
      end = nl
      continue
    }
    let marker = false
    for (const re of TAIL_MARKER_RES) {
      if (re.test(line)) {
        marker = true
        break
      }
    }
    if (!marker) break
    end = nl // 连这一行前面的换行一起裁掉（旧正则的一次分组正好吃掉这两样）
  }
  return end === s.length ? s : s.slice(0, end)
}

/**
 * 截断判断：草稿停在一句话中间。
 *
 * 旧判据只看"结尾不是终结标点"，误报很重——实测人类文本上：《某长篇》51% 的章、
 * 三国 18% 的章被判"被截断"，而它们全都完整。中招的都是正常收尾方式：
 * 破折号收尾（"——"）、数字收尾（"3200"）、英文收尾、逗号收尾、
 * 以及章回体最常见的冒号引语（"…后人有诗赞玄德曰："）。
 *
 * 现在：先裁掉末尾的标记行（"本章完"、"***"、"---" 这类），再排除几类正常收尾，
 * 并要求"最后 40 字里一个句末标点都没有"才报。它只**报**不**拦**，
 * 漏报的代价远小于把一半的章都标成截断。
 */
export function isTruncated(text) {
  let s = String(text || '').trim()
  if (!s) return false
  if (countWords(s) < 80) return false
  // 平台导出/手写习惯：末尾常跟一行标记，它不是正文
  s = stripTailMarkers(s).trim()
  if (!s) return false
  if (/[。！？…」』”"）)】》]$/.test(s)) return false
  if (/[：:]$/.test(s)) return false // 冒号引语收尾（"她看着我的脸问："）
  if (/[—\-–]$/.test(s)) return false // 破折号收尾
  if (/[A-Za-z0-9]$/.test(s)) return false // 数字/英文收尾
  if (/[，,；;、]$/.test(s)) return false // 逗号收尾是写法，不是被切
  // 最后 40 字里已经出现过句末标点：正文收过尾了，缺的只是最后一句的标点
  if (/[。！？…]/.test(s.slice(-40))) return false
  return true
}

/**
 * 一句一段的占比。
 *
 * 阈值 0.45 来自两侧独立标定：人类短篇 0.00–0.20，模型稿 0.244–0.625。
 * 段数不足 15 时返回 status='insufficient'——6 段的样本算出来的比例没有判据价值。
 */
export function oneSentenceProfile(text) {
  const list = paragraphs(text)
  let hits = 0
  for (const p of list) {
    const n = splitSentences(p).length || 1
    if (n === 1 && countWords(p) <= 40) hits += 1
  }
  return {
    paragraphs: list.length,
    hits,
    ratio: list.length ? hits / list.length : 0,
    status: list.length >= 15 ? 'ok' : 'insufficient',
  }
}

/**
 * 逐字重复：相邻两段完全相同（≥8 字），或者同一句（≥12 字）在章内出现 ≥3 次。
 *
 * 这是"复制粘贴凑字数"的指纹，也是最容易出现在长章里的硬故障。
 *
 * 为什么相邻段用**原文**比、而不用剥掉引号后的文本：
 *   旧版把引号挖空再比，于是「某甲对某乙说：“今年是……”」和
 *   下一段同样以「某甲对某乙说：」开头的台词，剥完都成了「某甲对某乙说：」，
 *   被判"相邻两段一字不差"，`novel_write` 直接拒收——作家丙自己就过不了这道门
 *   （《某长篇》第 74/75 章实测被拦）。复制粘贴的段落原文本来就是一样的，
 *   不需要剥引号；剥引号只对"同一句出现三次"那一条有意义（重复台词可能是刻意的）。
 */
export function verbatimRepeat(text) {
  const raw = String(text || '')
  const list = paragraphs(raw)
  const adjacent = []
  for (let i = 1; i < list.length; i += 1) {
    const a = list[i - 1].replace(/\s/g, '')
    const b = list[i].replace(/\s/g, '')
    if (a.length >= 8 && a === b) adjacent.push(a.slice(0, 40))
  }
  const sents = splitSentences(stripDialogue(raw)).filter((s) => s.length >= 12)
  const counter = new Map()
  for (const s of sents) counter.set(s, (counter.get(s) || 0) + 1)
  const repeated = [...counter.entries()].filter(([, n]) => n >= 3).map(([s, n]) => ({ text: s.slice(0, 40), count: n }))
  return { adjacent: [...new Set(adjacent)], repeated }
}

/** 超长段落：网文排版里一段超过 4 行就很难读，这里按字数近似。 */
export function longParagraphs(text, maxChars = 220) {
  return paragraphs(text)
    .map((p) => ({ p, len: countWords(p) }))
    .filter((x) => x.len > maxChars)
    .sort((a, b) => b.len - a.len)
}

/** 取结尾若干段原文，控制在 maxChars 以内（对齐到段落边界，不把句子切一半）。 */
export function tailParagraphs(text, maxChars = 700) {
  const list = paragraphs(text)
  const out = []
  let used = 0
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const p = list[i]
    if (used + p.length > maxChars && out.length) break
    if (used + p.length > maxChars * 1.6) break
    out.unshift(p)
    used += p.length
    if (used >= maxChars) break
  }
  return out.join('\n\n')
}

/** 按句子边界截断，尽量不留半句话。 */
export function clip(text, maxChars) {
  const s = String(text || '')
  if (s.length <= maxChars) return s
  const hard = s.slice(0, Math.max(0, maxChars - 1))
  const cut = Math.max(
    hard.lastIndexOf('。'),
    hard.lastIndexOf('！'),
    hard.lastIndexOf('？'),
    hard.lastIndexOf('\n'),
    hard.lastIndexOf('，'),
  )
  if (cut > maxChars * 0.55) return `${hard.slice(0, cut + 1)}…`
  return `${hard}…`
}

/** 文件名安全化：Windows 非法字符全去掉，保留中文（用户要在资源管理器里看得懂）。 */
export function safeName(input, maxLen = 48) {
  const raw = String(input == null ? '' : input)
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, maxLen)
}

export function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
