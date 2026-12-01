/**
 * 章末钩子检测（纯函数）。
 *
 * 移植自 dsh-novel-forge v1.10.0 的 lib/hook.js（Apache-2.0，见 NOTICE），
 * 规则原样保留——那些正则的每一处"取窄"都是他们在真实书稿上漏检/误报
 * 迭代出来的，比我临场想的规矩靠谱得多。改动只有三处：
 *   ① 去掉对 forge 内部模块的依赖（它是自包含的，本来就没有）；
 *   ② 导出名与注释按本项目的口吻重写，上游那十种的判定逻辑一字未动；
 *   ③ 新增第十一种 `dialogue`（章末落在台词），插在问句之后、省略之前。
 *      上游那十种判的都是**叙述层**形态，而中文长篇最常用的断章动作是"把最后一句
 *      交给人物"——样书实测 50.9% 的章末段以右引号收（见 lib/urbanprose.js 的
 *      chEndQuote）。缺这一类，那种"末句交给人物"的揭底钩子
 *      「“其实，”他说，“那个人是我放走的。”」会被判成平叙，
 *      审计于是报"几十章没有一处钩子"——把人指向"没写钩子"，而真相是没认出来。
 *
 * 为什么值得要这一块：在此之前，"章末有没有钩子"在我的插件里是**纯人工自查**——
 * novel_audit 只是把最近三章的结尾贴出来让人看。这是可判定的，不该靠眼睛。
 *
 * 两条贯穿全文件的设计纪律，也是我要照搬的：
 *   ① **假阳性比漏检贵**。把"无钩"报成"有钩"，等于放行一次真正的断章；
 *      而漏检最多驱动一次人工确认。所以每个模式都取窄，且有排除清单。
 *   ② **纯感叹收尾不算钩子**。100+ 章连续「一句宣言＋叹号」同构率近乎 100%，
 *      那是生成痕迹，不是断章手法。
 */

const SUSPENSE_WORDS = /(突然|忽然|竟然|却不知|就在这时|下一瞬|还没等|紧接着|可就在|来不及|转眼间)/

// 倒计时式宣告与打断式收尾——导入书样本两处教科书级 cliffhanger，旧四模式全检不出。
const CLOCK_RE = /(最多(还)?能?(再)?活|最多(还)?剩|只剩(下)?最后|大限(将至|只剩)|数到第[一二三四五六七八九十百两0-9]{1,5}(下|声|次|个))/
const INTERRUPT_RE = /(话音未落|话没说完|门被敲响|敲门声(突然)?响(了|起)?|骤然(响起|炸响|传来)|戛然而止)/

// 预告式收尾：陈述句把一个具体事件明确指向未来（倒计时宣告/等待中/未落定），
// 是账簿流、规则流网文的标准断章形态。必须有「明日/明早/天亮前」的时间锚，
// 或「在等/还没落笔/还没到…日子」的未落定措辞收尾——否则普通陈述句会被误判成钩子。
const FORESHADOW_RE = /(^|[。\n”])\s*(明日|明早|天亮(之前|以前|前))|(也|正|还)在等[。””"]{0,2}\s*$|(还没(落笔|揭晓|到来|开始)[。””"]{0,2}\s*$)|(还没到.{0,8}(日子|时候)[。””"]{0,2}\s*$)|((先|就|快)到了[。””"]{0,2}\s*$)/

// 拟声收尾：同一拟声字连响 ≥2 次收尾（「笃。笃。」）——叩门/更鼓/马蹄 cliffhanger。
// 单字不认（「当」的一声太常见）。
const ONOMATOPOEIA_RE = /([笃咚砰嗒哒当铛吱呀])\s*[。！.]\s*\1(?:\s*[。！.]\s*\1)?[。！]?\s*$/
// 省略型：指代主语 +「没+言说动词」收尾（「他没说。」「谁也没提昨夜的事。」）——话到嘴边。
const ELISION_RE = /(他|她|它|谁|两人|二人|他们|她们|爷儿俩)([^。！？]{0,8})?没(说|提|问|答|吭声|开口|接话|再说话)[^。！？]{0,6}[。！]?\s*$/
// 宣告型：独立短句「来了。」「找上门了。」收尾。排除食物/天气等日常宾语。
const ANNOUNCE_RE = /(?:^|[。\n！？”，])\s*(?!(?:菜|饭|汤|水|茶|酒|信|货|钱|风|雨|雪|天|灯)[来了到])[^。，\n]{0,4}?(来了|到了|找上门了)[。！]?\s*$/
// 在场型：「他就在。」「它还在。」——悬置的在场宣告。
// 比喻收尾（「像一扇门轻轻落下了闩」）不在检测范围：正则分不出比喻与平叙，硬抓会误伤。
const PRESENCE_RE = /(他|她|它|谁)([^。，]{0,4})?(就在|还在)[。！]?\s*$/

// 落在台词：末段本身就是一句台词（以右引号收），且短到能当断章。
//
// 为什么单列一类而不并进上面任何一条：其余十种判的都是"叙述层"的形态，
// 而中文长篇最常用的断章动作是**把最后一句交给人物**。判定器不认这一种，
// 于是这类章全落进"平叙/未识别"——审计的分布和人实际的写法对不上。
//
// 四处取窄，每一处都对着一种真实误判：
//   ① 末段必须**以右引号收**。`“六点。”孙弈把这两个字记在本子上。` 落在"记在本子上"，
//      是叙述收尾；只看"段里有引号"，这种章就会被当成揭底钩子。
//   ② 右引号前面得是一句说完的话（句末标点紧贴引号）。`牌子上写着“禁止入内”` 是被引用的
//      字，没人开口也没有句读——引字是引字，台词是台词。
//   ③ 纯感叹不收，与文件头纪律②同一条：`“滚出去！”` 的信息量全在音量上，它由
//      isExclaimFormula 单独报。收进来等于告诉作者"章末加个感叹号就算有钩子了"。
//   ④ 只认短的（<40 字）。长台词是章内的一场戏，不是断章位；样书章末段中位 16 字。
//
// 字数口径是**末段本身**（去掉空白，含两端引号）——和审计里"末段多少字"同一个分母，
// 换成"只数引号里的字"会让同一段在面板上出现两个字数。
const QUOTE_CLOSE_RE = /[」』”"]$/
const SPEECH_END_RE = /[。？…—]$/
const DIALOGUE_MAX = 40

function endsOnDialogue(text) {
  const paras = String(text ?? '')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const last = paras[paras.length - 1] || ''
  if (!QUOTE_CLOSE_RE.test(last)) return false
  if (last.replace(/\s/g, '').length >= DIALOGUE_MAX) return false
  const inner = last.slice(0, -1)
  if (/！$/.test(inner)) return false
  return SPEECH_END_RE.test(inner)
}

// 预约时点：必须是一个可指认的时刻/时长（十点 / 三分钟 / 五日 / 明晚）。
// 单字「时」「点」不算——「他走到门口时停下了」里也有「时」。
const APPOINT_NUM = '(?:[0-9]{1,2}|[一二三四五六七八九十]{1,3}|半|两)'
const APPOINT_TIME_RE = new RegExp(
  `${APPOINT_NUM}\\s*(?:点|时|刻|分|分钟|小时|秒钟|天|日|号|周|月|年)` +
    '|零点|午夜|正午|凌晨|傍晚|深夜|中午|明晚|今晚|明早|明天|后天|次日|月底|周末|下周|下月',
)

/**
 * 剥掉 markdown 强调标记。
 *
 * 两个消费者必须共用这一个口径，否则数字和判定会互相矛盾：
 *   · detectHookKind ——「**三个！**」里的 `**` 会挡住结尾正则；
 *   · 字数 —— `**` 是排版不是正文，一章 188 个 `*` 被算成 188 字。
 */
export function stripEmphasis(text) {
  return String(text ?? '').replace(/[*_]+/g, '')
}

/** 钩子类型的中文名（审计和面板共用）。 */
export const HOOK_KINDS = {
  question: '问句',
  dialogue: '落在台词',
  ellipsis: '省略',
  suspense: '悬念词',
  countdown: '倒计时',
  interrupt: '打断',
  foreshadow: '预告',
  announce: '宣告',
  onomatopoeia: '拟声',
  elision: '欲言又止',
  presence: '在场',
}

/**
 * 章末钩子检测（看最后 160 字）。
 * @returns null | 'question' | 'dialogue' | 'ellipsis' | 'suspense' | 'countdown' | 'interrupt'
 *        | 'foreshadow' | 'announce' | 'onomatopoeia' | 'elision' | 'presence'
 */
export function detectHookKind(text) {
  const tail = stripEmphasis(text).trim().slice(-160)
  if (tail === '') return null
  if (/[「"][^」”]*[？?][」”]?\s*$/.test(tail) || /[？?]\s*[」”]?\s*$/.test(tail)) return 'question'
  // 修辞性问句（句号收尾）：选择问「应，还是不应。」+ 特指问「谁动过我哥的账。」
  // 特指问要求句中「谁」只出现一次（双「谁」是「谁先来谁先拿」这类规则陈述句）。
  if (/，(?:还是(?:不|要|能|会|行|去|来)|(?:该|应|又)?由?谁|什么|怎么|哪)[\u4e00-\u9fff]{0,6}。\s*$/.test(tail)) {
    const whoCount = (tail.match(/谁/g) ?? []).length
    if (whoCount < 2) return 'question'
  }
  // 落在台词排在问句之后：问号在右引号里时，"问句"是更尖的那个描述。
  // 排在省略/悬念词/倒计时……之前是**有意的**——那几条写的是叙述层的收尾，
  // 章末既然交给人物开口，读者看到的形态就是台词，再按叙述层的词去命名反而失真。
  //
  // 半角引号书要留个心（整本用 " 的那种）：上一行问句分支的收尾类只写了「」”，
  // `"……？"` 到不了那里，于是会在这里判成 dialogue——它确实落在台词上，
  // 只是少了"问句"那一层精度。见《某长篇》第 2 章 `"我刚才说了什么？"`：
  // 改前落在"悬念词"，改后是"落在台词"，两种都不如"问句"准。
  if (endsOnDialogue(tail)) return 'dialogue'
  if (/(……|—{2,})\s*$/.test(tail)) return 'ellipsis'
  if (SUSPENSE_WORDS.test(tail)) return 'suspense'
  if (CLOCK_RE.test(tail)) return 'countdown'
  if (INTERRUPT_RE.test(tail)) return 'interrupt'
  if (FORESHADOW_RE.test(tail)) return 'foreshadow'
  // 预约/推送式收尾：「【配送完成】明晚十点整。」
  // 取窄：标签/冒号开场后必须真的钉了一个约定时点，否则「【系统】他点了点头」会被误判。
  const appt =
    tail.match(/【[^】]{2,20}】([^。\n]{0,24})\s*[。！]?\s*$/) ??
    tail.match(/(?:配送|送达|取餐|出发)[^\s：:]{0,4}[:：]\s*([^。\n]{0,24})\s*[。！]?\s*$/)
  if (appt && APPOINT_TIME_RE.test(appt[1])) return 'announce'
  if (ONOMATOPOEIA_RE.test(tail)) return 'onomatopoeia'
  if (ELISION_RE.test(tail)) return 'elision'
  if (ANNOUNCE_RE.test(tail)) return 'announce'
  if (PRESENCE_RE.test(tail)) return 'presence'
  // 纯感叹收尾不返回任何 kind——它是断章公式，不是钩子。
  return null
}

/**
 * 章末最后一句——**保留句末标点**。
 *
 * 保留标点是为了让"短宣言＋叹号"这种判断有东西可判：如果把 ！ 切掉，
 * `isExclaimFormula` 就永远为 false（这个坑第一版就踩了）。
 */
export function lastSentence(text) {
  const tail = stripEmphasis(text).trim().replace(/[」”"]+$/, '')
  if (!tail) return ''
  const marks = [...tail.matchAll(/[。！？!?…]+/g)]
  if (!marks.length) return tail
  const last = marks[marks.length - 1]
  const end = last.index + last[0].length
  const start = marks.length > 1 ? marks[marks.length - 2].index + marks[marks.length - 2][0].length : 0
  return tail.slice(start, end).trim()
}

/**
 * 断章公式：章末是一句 ≤24 字的短宣言 + 叹号。
 *
 * 这是 forge 的 noai.formula 维里最硬的一条（他们在一本 105 章的书上量到
 * 141 个章节文件里 78 个叹号收尾）。在我的语料上它 0/48 命中——所以只作为
 * "有就报"的窄警报，绝不进任何阈值体系。
 */
export function isExclaimFormula(text) {
  const last = lastSentence(text)
  if (!last) return false
  return /[！!]\s*$/.test(last) && last.replace(/[！!]/g, '').replace(/\s/g, '').length <= 24
}

/** 预告式收尾：章末三句里出现"越过本次揭露边界"的空泛预告。 */
const TRAILER_RE =
  /他(?:们)?不知道的是|她(?:们)?不知道的是|殊不知|才刚刚(?:开始|拉开帷幕)|更大的(?:风暴|危机|风雨|变故)(?:正在|即将|眼看|就要)|多年以后/g

export function trailerEnding(text) {
  const narration = String(text || '')
    .split('\n')
    .filter((l) => !/[「『“"]/.test(l))
    .join('\n')
  const sents = narration.split(/[。！？!?]+/).map((s) => s.trim()).filter(Boolean)
  const window = sents.slice(-3).join(' ')
  return (window.match(TRAILER_RE) || []).length
}

/**
 * 格言式收尾。
 *
 * 移植自 forge 的 noai-cross `isAphorismEnding`：章末最后一句不是对白、
 * 长度 5–30 字、且落在「原来/所谓/这才是/这就是/从今以后/人生/命运/道理/答案…」
 * 这类词上。这种收尾读起来像结论，不像断章——它替读者把这一章想完了。
 *
 * 为什么做成独立判据而不是并进钩子类型：它和"平叙收尾"不一样。
 * 平叙收尾可能只是没钩子；格言收尾是**有意识地给了一个句号**，而长篇要的是逗号。
 */
const APHORISM_RE = /(原来|所谓|这才(是|叫)|这就是|不过是|只不过|从今以后|往后余生|人生|命运|道理|答案|生来|注定)/

export function isAphorismEnding(text) {
  const list = String(text || '')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const tail = list[list.length - 1] || ''
  const parts = tail.split(/[。！？…]+/).map((s) => s.trim()).filter(Boolean)
  const last = (parts[parts.length - 1] || '').trim()
  if (!last || /[「『“"]/.test(last)) return false
  const len = last.replace(/\s/g, '').length
  return len >= 5 && len <= 30 && APHORISM_RE.test(last)
}
