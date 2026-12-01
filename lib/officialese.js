/**
 * 公文／官方通告：小说里只要出现"发布出去的文件"，就按这一套写。
 *
 * 为什么插件要带这个东西：
 *   小说里最常见的"官方声音"是通告、通缉、公告、判决、批复、檄文。写得不伦不类，
 *   整段戏就假了——因为读者对公文的语体极其熟悉（谁都见过社区通告和新闻联播）。
 *   这里是《党政机关公文处理工作条例》+ GB/T 9704—2012 的体例，加上 12 份公开
 *   公文的实测语言基线，压缩成"写之前查一张卡、写完对一张表"。
 *
 * 数据来源：E:\小说\公文写法蒸馏_v1.zip（已合并进 docs/gongwen/）。
 *   · 文种体例（15 种）来自 lib/officialese.data.js，那个文件是从 03_文种模板 解析生成的
 *   · 量化基线（中位句长 34 字等）是蒸馏方的实测值，我用同一批语料复算过，见 METRICS 里的 note
 *
 * 边界（必须说清）：
 *   这套东西解决"怎么说"，不解决"说什么"。政策内容、法律效力由发文机关负责；
 *   小说里就是作者负责——工具只保证体例、语气刻度、格式要素不缺项。
 */

import { DOC_TYPES } from './officialese.data.js'

export { DOC_TYPES }

/** 小说里最常出现的那些，排前面。 */
export const HOT_TYPES = ['通告', '公告', '通知', '通缉', '判决', '批复', '命令', '决定', '报告', '函', '意见', '通报']

/**
 * 不在 15 种法定文种里、但小说里一定会写到的两种。
 * 体例参照公安／法院实务，不是《条例》条文——所以单独标出来，不和法定的混。
 */
export const EXTRA_TYPES = [
  {
    name: '通缉',
    order: 16,
    star: false,
    extra: true,
    def: '通告在逃人员信息、请求协助抓捕（小说里最常见的"官方声音"之一；非法定文种，按公告体写）。',
    direction: '面向社会（发布主体：公安、法院、衙门、军府）',
    title: '`[机关]通缉令` / `[机关]关于通缉[姓名]的通告`',
    toWhom: '无主送（面向社会）',
    ending: '无套语；可写「请广大群众积极提供线索」。',
    taboo: '不写「凶恶」「人渣」这类评价；相貌与特征要写成可核对项（身高、疤痕、口音、携带物）；悬赏金额与联系方式写清。',
    skeletons: ['[机关]通缉令\n[编号]\n\n[姓名]，[性别]，[年龄]，[籍贯／住址]。\n体貌特征：[身高]、[体型]、[面部特征]、[口音]、[携带物]。\n案情简述：[何时何地何事]，涉嫌[罪名]。\n请广大群众积极提供线索，对提供线索者予以奖励，并为其保密。\n举报电话：[号码]。\n\n[机关]\nX年X月X日'],
  },
  {
    name: '判决',
    order: 17,
    star: false,
    extra: true,
    def: '人民法院对案件作出的裁判文书（小说里通常只引用"判决如下"那一段；非法定公文，按裁判文书体例写）。',
    direction: '面向当事人与社会',
    title: '`[法院]刑事判决书` / `[法院]民事判决书`',
    toWhom: '当事人',
    ending: '上诉权告知：如不服本判决，可在接到判决书的第二日起十日内提出上诉。',
    taboo: '不写抒情与道德评价；罪名与法条必须对得上；「本院认为」只讲证据与法理，不作人格辱骂。',
    skeletons: ['[法院]刑事判决书\n[案号]\n\n公诉机关：[检察院]。\n被告人：[姓名]，[性别]，[出生日期]，[住址]。\n经审理查明：[事实]。\n本院认为：[证据与法理]，其行为已构成[罪名]。\n判决如下：\n一、被告人[姓名]犯[罪名]，判处[刑罚]。\n二、[附加刑／涉案财物处理]。\n如不服本判决，可在接到判决书的第二日起十日内，通过本院或者直接向[上级法院]提出上诉。\n\n审判长　[姓名]\n审判员　[姓名]\nX年X月X日'],
  },
]

/** 法定 15 种 + 小说常用的 2 种。查文种一律走这张表。 */
export const ALL_TYPES = [...DOC_TYPES, ...EXTRA_TYPES]

/** 同义词归一。小说里什么词都可能出现。 */
const ALIASES = {
  告示: '通告',
  布告: '通告',
  公告书: '公告',
  公示: '公告',
  声明: '公告',
  通缉令: '通缉',
  通缉: '通缉',
  判决书: '判决',
  判词: '判决',
  裁决: '判决',
  令: '命令',
  政令: '命令',
  敕令: '命令',
  议决: '决议',
  审查报告: '报告',
  述职: '报告',
  请示报告: '请示',
  复函: '函',
  函件: '函',
  通告书: '通告',
}

/**
 * 「××令」归命令：这一类名字里根本没有"命令"两个字。
 *
 * 为什么单开一张表：上一版只有 `令: '命令'` 这一个键，精确匹配，于是
 * **「国务院令」「主席令」都归不到"命令"**——`findDocType` 返回 null，
 * 章卡上写 `doc:{type:'国务院令'}` 之后，`docLines` 走进失败分支，
 * 写作卡降级成「不是 15 种法定文种之一，按通告体写」，命令那一套（不得用"请""拟""建议"、
 * 现予公布而非特此通告）一条都不进上下文。
 *
 * 只认带机关／军用／公文味的前缀，不写裸的 `/令$/`：
 * 「口令」「酒令」「号码令」这类词不该被当成文种。
 */
const ORDER_PATTERNS = [
  // 允许前面再挂最多 10 个字的机关名（临江县人民政府令、北京市公安局令）：
  // 锚在 ^ 上会把"临江县"这类前缀挡在外面，那正是现实里最常见的写法。
  /^[\u4e00-\u9fa5]{0,10}(国务院|中央人民政府|政务院|主席|总统|总理|部|委|署|厅|局|省|市|县|区|盟|旗|军|司令部|大军区|衙门|府|法院|检察院)(政府|人民政府|委员会)?令$/,
  /^(通令|法令|禁令|赦令|特赦令|嘉奖令|动员令|戒严令)$/,
]

/**「××判决书」里的案件性质：名字本身不是"判决"，但文种就是判决。 */
const JUDGMENT_PATTERNS = [/^(刑事|民事|行政|一审|二审|再审|终审)?判决书$/, /^(刑事|民事|行政)?裁定书$/]

/** 行文方向的铁律：方向错了，文种全错。 */
export const DIRECTIONS = [
  {
    key: '下行',
    types: ['命令', '决定', '通知', '通报', '批复', '意见'],
    tone: '指令性：要 / 必须 / 应当 / 不得 / 严禁',
    ban: '',
  },
  {
    key: '上行',
    types: ['报告', '请示', '议案'],
    tone: '陈述性：请予审议 / 妥否，请批示',
    ban: '禁用「必须」「严禁」「要求各单位」——上行文不能对上级下指令',
  },
  {
    key: '平行',
    types: ['函'],
    tone: '商洽性：商请 / 请予支持 / 妥否，请函复',
    ban: '禁用「请遵照执行」——不相隶属的机关没有执行义务',
  },
]

/** 硬约束。违反即不合格，写完逐条过。 */
export const HARD_RULES = [
  '先定文种再动笔：文种必须与行文方向匹配（见 DIRECTIONS）。',
  '请示一文一事、一个主送；报告不夹带请示。',
  '标题＝发文机关＋关于＋动宾事由＋的＋文种。',
  '必须出现的要素：标题、主送机关（顶格＋全角冒号）、缘由句、分条事项、结尾套语、发文机关署名、成文日期（阿拉伯数字、不编虚位）。',
  '层次序数只有四级：一、→（一）→ 1. →（1）。不得跳级、不得混用。',
  '时间写具体时点（2025年6月底前），不写「尽快」「近期」「适时」。',
  '每项要求写责任主体（具体部门／岗位），不写「有关部门」「相关单位」。',
]

/** 语言量化基线。目标值是 12 份公开公文的实测中位数。 */
export const METRICS = [
  { key: '句长中位', target: 34, unit: '字', bad: '>45 就切句，<25 就合并', note: '我用同一批语料复算：文档级中位 φ35；按句汇总会掉到 28，因为名单类文件几乎没有句号。' },
  { key: '分句长', target: 13, unit: '字', bad: '>18 删修饰', note: '以逗号／顿号切分。' },
  { key: '句号密度', target: 21, unit: '‰', bad: '偏低＝句子太长', note: '我复算 18.5‰（含名单类文件）。' },
  { key: '顿号密度', target: 18, unit: '‰', bad: '偏低＝缺并列，行文散', note: '我复算 17.5‰。' },
  { key: '四字格', target: 2, unit: '个/段', bad: '超标＝口号化', note: '上限，不是目标。' },
  { key: '程度词', target: 1, unit: '个/动词', bad: '连用即病', note: '' },
  { key: '要:必须', target: 25, unit: ':1', bad: '「必须」全文≤3 次', note: '' },
]

/** 情态词就是责任刻度。用错一个，责任就模糊了。 */
export const MODALITY = [
  { level: '钢', words: ['必须', '应当', '不得', '严禁'], use: '法定职责、底线红线' },
  { level: '木', words: ['要', '支持', '鼓励', '引导'], use: '工作导向（默认用这个）' },
  { level: '水', words: ['可以', '原则上', '逐步', '稳妥'], use: '留余地、授权' },
]

export const VERBS = ['推动', '促进', '加强', '完善', '健全', '优化', '提升', '深化', '强化', '落实', '抓好', '统筹', '构建', '规范', '引导', '支持', '鼓励', '保障', '维护', '巩固', '拓展', '培育', '壮大', '激发', '释放', '严格', '依法', '加快', '压实', '细化', '明确']

export const DEGREE = ['切实', '着力', '大力', '有力', '有效', '全面', '深入', '持续', '进一步', '更加', '坚决', '扎实', '稳步', '有序', '精准', '分类']

/** 黑名单：出现就是不合格。分两类，小说腔和口号腔。 */
export const BLACKLIST = [
  { words: ['我们认为', '我觉得', '我看'], why: '公文没有第一人称单数' },
  { words: ['大概', '差不多', '大概是', '可能吧'], why: '公文不做模糊判断' },
  { words: ['非常', '极其', '特别地'], why: '程度词夸张化。公文用「十分」「切实」，且一个动词最多带一个程度词（注意：「特别是」是连接词，不算）' },
  { words: ['搞定', '弄一下', '抓一抓', '差不多就行'], why: '口语' },
  { words: ['一定能', '彻底解决', '根本杜绝', '完全根除'], why: '不可兑现的承诺' },
  { words: ['加大力度推进', '严格落实好', '认真抓好落实工作'], why: '空转套话' },
]

/** 按功能查的句式骨架。卡壳时先判断"这句要干什么"，再换宾语。 */
export const SENTENCE_BANK = [
  { fn: '开头·缘由＋目的', patterns: ['为[目的动词][目标内容]，根据[依据]，现就[事项]提出如下意见：', '为贯彻落实……，现就……通知如下：'] },
  { fn: '开头·依据＋决定', patterns: ['根据《……》，为[目的]，[主体]对[对象]进行了[动作]。经[程序]，[主体]决定[事项]：'] },
  { fn: '开头·收文＋答复', patterns: ['《[来文标题]》（[发文字号]）收悉。现批复如下：', '你们关于……的请示收悉。现函复如下：'] },
  { fn: '部署·要字句（正文主力）', patterns: ['要＋[动词][宾语]，[动词][宾语]，[确保／切实][结果]。'] },
  { fn: '部署·法定义务', patterns: ['[主体]应当＋[动词][宾语]。', '[主体]必须＋[动词][宾语]。'] },
  { fn: '部署·动宾连缀', patterns: ['[动词][宾语]、[动词][宾语]、[动词][宾语]，[确保][结果]。'] },
  { fn: '责任·分工', patterns: ['[部门]要按照职能分工，加强[动作]，在[方面]给予积极支持。', '压实[主体]责任，[动词]责任落实，对[情形]严肃追责问责。'] },
  { fn: '时限·程序', patterns: ['于X年X月底前完成。', '自X年X月X日起施行。', '重大事项及时请示报告。'] },
  { fn: '红线·禁令', patterns: ['严禁＋[行为]。', '不得＋[行为]。', '坚决防止＋[结果]。', '对[情形]严肃查处、严肃追责问责。'] },
  { fn: '收束·按文种', patterns: ['特此通告。', '特此公告。', '特此通知。', '妥否，请批示。', '特此报告。', '请认真组织实施。', '现予公布，自X年X月X日起施行。'] },
]

/**
 * 各文种的结尾套语。
 * required=true 的必须出现在正文里；false 的只是常见写法，缺了不算错。
 * （这条是拿 12 份真实公文反测出来的：决定、意见、报告、决议都不吃固定套语，
 *   拿"套语必须在"去卡它们会全部误报。）
 */
export const ENDINGS = {
  决议: { text: '无套语，以「会议号召／会议要求」段收束。', required: false },
  决定: { text: '本决定自X年X月X日起施行。（奖惩类用「希望……」「党中央号召……」收）', required: false },
  命令: { text: '现予公布，自X年X月X日起施行。', required: true },
  公报: { text: '无。', required: false },
  公告: { text: '特此公告。', required: true },
  通告: { text: '特此通告。', required: true },
  意见: { text: '末条写组织实施（分工／试点／请示报告），不用「特此通知」。', required: false },
  通知: { text: '请认真贯彻执行。／请遵照执行。／特此通知。', required: false },
  通报: { text: '特此通报。（常省略）', required: false },
  报告: { text: '特此报告。／请予审议。', required: false },
  请示: { text: '妥否，请批示。', required: true },
  批复: { text: '请认真组织实施。', required: true },
  议案: { text: '现提请审议。', required: true },
  函: { text: '特此函复。', required: true },
  纪要: { text: '无套语；必要时写「本纪要印发至[范围]」。', required: false },
}

/**
 * 结尾套语给人看的那一句。
 *
 * 为什么要有这个函数：ENDINGS 的值是 { text, required }，不是字符串。直接插值
 * 会把整个对象写成 "[object Object]" 塞进硬约束里喂给模型——章卡声明
 * doc:{type:'通告'} 之后，novel_context 的「结尾套语」那一行就变成了
 * "- **结尾套语**：[object Object]"，模型照着写的公文自然没有收束句。
 *
 * required 不能在这一步丢掉：它是 officialeseCheck 判"缺套语"的依据，
 * 而写作者需要知道的是"这一文种必须收在那儿"还是"不写也不算错"。
 * 所以展示时把它翻成一句话，两处渲染（写作卡 / 章卡注入）共用这一个出口。
 */
export function endingLine(name) {
  // hasOwn：ENDINGS['constructor'] 会顺着原型链拿到一个函数，那就渲染出「undefined」了
  const e = Object.hasOwn(ENDINGS, name) ? ENDINGS[name] : null
  if (!e) return ''
  return `${e.text}${e.required ? '（这一文种必写）' : '（缺了不算错）'}`
}

// ---------------------------------------------------------------------------
// 检测：一段文字里有没有"公文"
// ---------------------------------------------------------------------------

const STRONG = /特此(通知|通告|公告|报告|函复|通报)|现予(公布|发布)|请认真贯彻执行|请遵照执行|妥善?否，?请批示|现提请审议|请予审议|本决定自|自(公布|发布)之日起施行|请认真组织实施|(提出|通知|报告|批复|函复|公告|通告|决定)如下[:：]|现批复如下|现函复如下/
// 标题的字眼范围要包含书名号：议案／批复／通知的真实标题几乎必然带《》——
// 「关于提请审议《城中村改造方案》的议案」。原来的字符类里没有《》，这一类标题
// 一律命中不了，`officialeseCheck` 会对着合格议案报"看不到标题"（误报比漏报更烦人：
// 它教用户忽略这条提示）。
const TITLE_LINE = /关于[\u4e00-\u9fa5、，…“”（）《》〔〕【】0-9]{2,40}的(通知|通告|公告|决定|批复|意见|报告|函|通报|决议|议案|命令)/
// 发文字号：〔2025〕第3号 / 临公发〔2025〕3号。
// 中间的「第」必须可选——自带骨架里的编号就是 `〔2025〕第3号`，原来这一条匹配不了，
// 于是照骨架写出来的公告既不算"有标题"也不算"有发文字号"，一路被判要素缺失。
const DOC_NO = /[〔\[［【]\s*(19|20)\d{2}\s*[〕\]］】]\s*第?\s*\d+\s*号/
const DATE_LINE = /(19|20)\d{2}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/
const ARTICLE = /第[一二三四五六七八九十百零〇]+条/
const DIRECTIVE = /(严禁|不得|应当|必须|特此|现予|遵照|贯彻|落实)/
const ORDER_LINE = /(中华人民共和国国务院令|主席令|国务院令|第[一二三四五六七八九十百零〇\d]+号)/
const ORG_LINE = /^[\u4e00-\u9fa5（）()·]{2,24}(局|厅|部|委|办|院|署|会|府|公司|集团|司令部|衙门|府衙|中书省|尚书省|兵部|刑部|礼部|户部|工部|吏部)[：:]$/

/**
 * 给单段打分。detect 和 mask 共用一套，免得两处判据走偏。
 * 分数来源：套语 3、标题 2、发文字号 2、日期 1、条款 1、机关主送 1、令号 1、指令词 1，
 * 邻段加成：上一段是标题 +2、下一段是日期 +1。
 */
function scorePara(paras, i) {
  const p = paras[i]
  const han = (p.match(/[\u4e00-\u9fa5]/g) || []).length
  // 短行的例外：套语本身就是证据。
  // 「特此通告。」只有 4 个汉字，以前一律按"汉字太少"记 0 分，于是自带骨架里
  // 那一行收束句被整段跳过——照骨架写出来的通告/公告一条判据都不命中。
  // 只对 STRONG（套语／"现批复如下"这类）放行，别的短行仍然 0 分：
  // "他走了。"这种短句不该算公文。
  if (han < 8) return STRONG.test(p) ? DOC_THRESHOLD : 0
  let score = 0
  if (STRONG.test(p)) score += 3
  if (TITLE_LINE.test(p)) score += 2
  if (DOC_NO.test(p)) score += 2
  if (DATE_LINE.test(p)) score += 1
  if (ARTICLE.test(p)) score += 1
  if (ORG_LINE.test(p)) score += 1
  if (ORDER_LINE.test(p)) score += 1
  if (DIRECTIVE.test(p)) score += 1
  if (i > 0 && TITLE_LINE.test(paras[i - 1])) score += 2
  if (i + 1 < paras.length && DATE_LINE.test(paras[i + 1])) score += 1
  return score
}

/** 判为公文段的最低分。 */
export const DOC_THRESHOLD = 4

/** 按行切段并保留字符偏移——掩码要保长度，不能靠 split/join 重建。 */
function paraIndex(src) {
  const out = []
  const re = /[^\n]+/g
  let m
  while ((m = re.exec(src))) out.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  return out
}

/**
 * 机关名的"尾巴"。判「机关＋文种」这种标题时，只认最后那个语素。
 *
 * 为什么不敢放宽成"任意汉字+文种"：`他看了一眼公告` 也以「公告」结尾，
 * 拿它开块会把后面的叙述整段吞进公文里（掩码会把它当公文糊掉）。
 * 机关名的形态是收敛的（局／厅／部／委／办／院／署／会／府／公司……），
 * 用它当判据，叙述句基本进不来。
 */
const ORG_TAIL = /(局|厅|部|司|委|办|署|院|会|府|所|站|队|校|团|社|行|公司|集团|政府|委员会|司令部|指挥部|衙门|府衙|中书省|尚书省|兵部|刑部|礼部|户部|工部|吏部)$/

/**
 * 文种写在行尾时的识别词。
 * 「命令」必须列在这里：光有「令」，标题「命令」两个字会被切成"命 + 令"，
 * 前缀「命」既不是机关词也不是案件性质，整行就不算标题了。
 */
const DOC_NAME_TAIL = /(悬赏通告|公告|通告|通知|通报|决定|决议|批复|报告|请示|意见|命令|令|纪要|公报|通缉令|布告|告示|判决书|裁定书|檄文)$/

/** 判决书这类文种前面还会挂一个案件性质（刑事／民事／行政）。 */
const CASE_KIND_TAIL = /(刑事|民事|行政|一审|二审|终审)$/

/**
 * 这一行像不像公文标题。
 *
 * 三条判据（任一成立）：
 *   ① 规范式「关于……的X」——`关于全城宵禁的通告`；
 *   ② 机关＋文种——`临江市公安局公告`、`中华人民共和国国务院令`、`临江县人民法院刑事判决书`；
 *   ③ 光秃秃一个文种——`公告`、`通缉令`（小说里贴墙上的那种，标题常常只剩文种）。
 *
 * ② 是本条修的东西：原来只认"以文种**开头**"，而公文标题的实际写法是"机关在前、
 * 文种在尾"，于是**照插件自带骨架（`[机关]公告` 那一行）写出来的公告一行都开不了块**，
 * 整份文件被判成"这一章没有公文"。
 */
function isTitleLine(p) {
  if (TITLE_LINE.test(p)) return true
  const t = String(p || '').trim()
  if (!t || t.length > 30) return false
  // 标题行里不会有句读：有的话它是句子，不是标题。
  if (/[，。；：！？、,;:!?]/.test(t)) return false
  const tail = DOC_NAME_TAIL.exec(t)
  if (!tail) return false
  const name = tail[1]
  const rest = t.slice(0, t.length - name.length)
  if (!rest) return true
  return ORG_TAIL.test(rest) || CASE_KIND_TAIL.test(rest)
}

/**
 * 落款日期行：整行只说日期（前面最多挂一个短署名）。
 *
 * 这条判据是块的**收尾**条件，所以必须比 DATE_LINE 窄得多。原来的写法是
 * `DATE_LINE.test(p)`——只要这一行里出现年月日就关块，于是
 *   · 「本通告自2025年11月1日起施行。」（正文句子里带日期）→ 块当场关掉；
 *   · 而关掉之后 `start = -1`，同一份文件剩下的部分**再也不会重新开块**
 *     （后面只有落款机关和日期，没有第二个标题行）。
 * 结果是块被截成"标题 + 第一句"，剩下的分条事项、结尾套语全部失明。
 *
 * 现在要求：整行（去掉前面的短署名）就是 `YYYY年M月D日`，可选一个括号注（如（此件公开发布））；
 * 带标签的（`时间：2025年…`，纪要抬头）不算——那是元信息，不是落款。
 */
const FOOTER_DATE = /^[\u4e00-\u9fa5（）()·・]{0,24}(19|20)\d{2}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日(?:（[^）]{0,12}）|\([^)]{0,12}\))?[。.]?$/
const DATE_LABEL = /(时间|日期|落款|印发|发布|施行|起至|截至)[：:]/

function isFooterDateLine(p) {
  const t = String(p || '').trim()
  if (!t || !DATE_LINE.test(t)) return false
  if (DATE_LABEL.test(t)) return false
  // 一行里汉字太多 = 这是个句子（"本通告自2025年11月1日起施行"），不是落款。
  const han = (t.match(/[\u4e00-\u9fa5]/g) || []).length
  if (han > 16) return false
  return FOOTER_DATE.test(t)
}

/** 块成立的条件：有套语、有条款、或者两条以上分条。 */
function blockQualifies(seg) {
  const items = (seg.match(/[一二三四五六七八九十]、/g) || []).length
  return STRONG.test(seg) || ARTICLE.test(seg) || items >= 2
}

/**
 * 整块识别：公文的真实形态是"标题 → 分条事项 → 落款日期"，
 * 逐段打分对这种短公文会全段落空（每段都不到 8 个字）。所以两个通道一起用：
 *   ① 块通道：找到"标题行"，一路认到"落款日期行"，中间有套语或两条以上分条 → 整块成立
 *   ② 段通道：单段自带套语／发文字号／条款的碎片（引用半句、只贴落款的情况）
 *
 * 块通道的两处修（C22）：
 *   · 标题行认「机关＋文种」（见 isTitleLine），不再只认"以文种开头"；
 *   · 收尾只认**落款日期行**（见 isFooterDateLine），正文里出现日期不再关块、更不会
 *     "关了就不再开"——块不成立就继续往下认，直到真的落款或全文结束。
 */
export function findDocBlocks(text) {
  const src = String(text || '')
  const paras = paraIndex(src)
  const blocks = []
  let start = -1
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i].text.trim()
    if (!p) continue
    if (start < 0) {
      if (isTitleLine(p)) start = i
      continue
    }
    if (!isFooterDateLine(p)) continue
    const seg = paras.slice(start, i + 1).map((x) => x.text).join('\n')
    if (blockQualifies(seg)) {
      blocks.push({ from: start, to: i, type: guessType(seg) })
      start = -1
    }
    // 不成立就把这行当普通正文继续往下认。
    // 正文里出现日期是常态（"自2025年11月1日起施行""2025年11月1日23时许"），
    // 因为一行日期就关块，后面那段分条事项和结尾套语会整段丢掉——而且不会重开。
  }
  if (start >= 0) {
    const seg = paras.slice(start).map((x) => x.text).join('\n')
    if (blockQualifies(seg)) blocks.push({ from: start, to: paras.length - 1, type: guessType(seg) })
  }
  return blocks.map((b) => ({ ...b, startChar: paras[b.from].start, endChar: paras[b.to].end }))
}

/**
 * 找出正文里的公文段。返回 { hit, score, blocks, spans }。
 * spans 是逐段的（带类型），blocks 是整块的（带字符偏移）——掩码用 blocks，报错用 spans。
 */
export function detectOfficialese(text) {
  const src = String(text || '')
  const paras = paraIndex(src)
  const blocks = findDocBlocks(src)
  const inBlock = new Map()
  for (const b of blocks) for (let i = b.from; i <= b.to; i++) inBlock.set(i, b.type)
  const texts = paras.map((p) => p.text.trim())
  const spans = []
  for (let i = 0; i < paras.length; i++) {
    if (inBlock.has(i)) {
      if (texts[i]) spans.push({ para: i, type: inBlock.get(i), score: 4, block: true })
      continue
    }
    if (!texts[i]) continue
    const score = scorePara(texts, i)
    if (score >= DOC_THRESHOLD) spans.push({ para: i, type: guessType(texts[i]), score, block: false })
  }
  return { hit: spans.length > 0, score: spans.reduce((a, s) => a + s.score, 0), spans, blocks }
}

/** 掩码字符。和 text.js 的白名单掩码同一个字，保持全书口径一致。 */
const MASK = '龥'

/**
 * 把公文块掩掉，**长度与换行完全不变**（按字符偏移替换，不重建字符串）。
 *
 * 为什么需要：公文本身就"人机"——套话、四字格、顿号三连、段末升华，
 * 全是 AI 味扫描的靶子。但那是公文的正确写法，不是模型手滑。所以体检时
 * 先把公文段掩掉再扫叙述，别让一份合格的通告把整章判成 AI 味。
 *
 * 只掩汉字，保留标点与数字：套话词、四字格、句式指纹全被拆掉，
 * 但句长、段长、标点密度这些"结构量"还在，不会因为掩码把指标搅乱。
 */
export function maskOfficialese(text) {
  const src = String(text || '')
  const paras = paraIndex(src)
  const texts = paras.map((p) => p.text.trim())
  const drop = new Set()
  for (const b of findDocBlocks(src)) for (let i = b.from; i <= b.to; i++) drop.add(i)
  for (let i = 0; i < paras.length; i++) {
    if (!texts[i] || drop.has(i)) continue
    if (scorePara(texts, i) >= DOC_THRESHOLD) drop.add(i)
  }
  if (!drop.size) return src
  let out = ''
  let cursor = 0
  for (const i of [...drop].sort((a, b) => a - b)) {
    const p = paras[i]
    out += src.slice(cursor, p.start) + p.text.replace(/[\u4e00-\u9fa5]/g, MASK)
    cursor = p.end
  }
  return out + src.slice(cursor)
}

function guessType(p) {
  if (/(中华人民共和国国务院令|主席令|国务院令|令第)/.test(p)) return '命令'
  if (/批复如下/.test(p)) return '批复'
  if (/函复如下|特此函复/.test(p)) return '函'
  const pairs = [
    ['通告', /通告/], ['公告', /公告/], ['通知', /通知/], ['通报', /通报/],
    ['批复', /批复/], ['请示', /请示/], ['报告', /报告/], ['决议', /决议/],
    ['决定', /决定/], ['函', /函/], ['意见', /意见/],
  ]
  for (const [k, re] of pairs) if (re.test(p)) return k
  if (/严禁|不得|应当|必须/.test(p)) return '通告'
  return '通告'
}

/**
 * 公文声明这一层能写哪些键 —— 和 normalizeDoc 同一份契约，所以放在同一个文件里。
 *
 * 和刀卡一样：schema 里只剩一句字段说明，写错键名（typ / titel）不会有人拦，
 * 回执照样说"大纲已更新"，而卡上什么也没声明。这张表既生成 schema 的 properties，
 * 也当写入前的键名闸；加字段时改这里 + normalizeDoc。
 *
 * name 是 type 的别名，现在就在 normalizeDoc 里收着（`raw.type || raw.name`），
 * 不列进来的话这条已经在用的写法会被判非法。
 */
export const DOC_FIELDS = [
  { key: 'type', required: true, hint: '文种（同义词也认：告示→通告、通缉令→通缉、判决书→判决，全表见 novel_doc action=types）' },
  { key: 'title', hint: '标题（机关+关于+事由+的+文种）' },
  { key: 'note', hint: '这份文件要交代什么' },
  { key: 'name', alias: true },
]

/**
 * 把文种名归一（含别名）。找不到返回 null。
 *
 * 三步，顺序有意义：
 *   ① 精确名／别名表命中；
 *   ② 名字里**包含**某个文种（"临江市公安局公告" → 公告）——这一步是给小说里
 *      "只引标题当文种"的写法用的；
 *   ③ 形态兜底：「国务院令／主席令／××政府令」→ 命令，「刑事判决书／民事裁定书」→ 判决。
 *      这两类名字里不含法定文种名，① ② 都归不到，以前直接返回 null，
 *      下游就把卡降级成"按通告体写"（见 ORDER_PATTERNS 上的注释）。
 */
export function findDocType(name) {
  const raw = String(name || '').trim().replace(/[《》「」"']/g, '')
  if (!raw) return null
  const key = ALIASES[raw] || raw
  const direct = ALL_TYPES.find((t) => t.name === key) || ALL_TYPES.find((t) => raw.includes(t.name))
  if (direct) return direct
  if (ORDER_PATTERNS.some((re) => re.test(raw))) return ALL_TYPES.find((t) => t.name === '命令') || null
  if (JUDGMENT_PATTERNS.some((re) => re.test(raw))) return ALL_TYPES.find((t) => t.name === '判决') || null
  return null
}

/** 归一化章卡上的 doc 声明。没填就是 null——不逼人写卡。 */
export function normalizeDoc(raw) {
  if (!raw) return null
  if (typeof raw === 'string') {
    const t = raw.trim()
    return t ? { type: t, title: '' } : null
  }
  if (typeof raw !== 'object') return null
  const type = String(raw.type || raw.name || '').trim()
  const title = String(raw.title || '').trim()
  const note = String(raw.note || '').trim()
  if (!type && !title) return null
  return { type: type || '通告', title, note }
}

// ---------------------------------------------------------------------------
// 检查：按体例逐项对
// ---------------------------------------------------------------------------

/**
 * 比较用的归一化：去空白、去标点、全角转半角，只留"看得懂的字"。
 *
 * 为什么要专门写这么一把梳子：公文套语的可读形态有几十种写法——
 * `妥否，请批示。`／`妥否、请批示`／`妥否　请批示`／`现予公布，自X年X月X日起施行。`
 * 它们在"字"的层面是同一句，在"字节"层面各是各的。检查只要有一边没洗，
 * 写对了也会判缺（C21 就是这么来的）。
 */
function normalizeForMatch(input) {
  return String(input || '')
    // 全角 ASCII（，：；（）！？ 等）整体压回半角，后面一把梭掉
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000\s]/g, '')
    .replace(/[。，、；：！？…—～·,.;:!?'"`~\-_/\\|()[\]{}<>《》〈〉「」『』“”‘’【】〔〕]/g, '')
}

/** 该文种的结尾套语是不是"必写"。用 hasOwn 挡原型链（ENDINGS['constructor']）。 */
function endingRequired(name) {
  return Object.hasOwn(ENDINGS, name) && Boolean(ENDINGS[name] && ENDINGS[name].required)
}

/**
 * 这个文种**所有**被认可的收束写法。
 *
 * 两个来源：ENDINGS 里那句（用 ／ 分隔多个）、文种卡上 `ending` 那一栏（也是 ／ 分隔）。
 * 括号里的说明（"（句号，非感叹号）"这种注）不参与比较——它不是套语的一部分。
 * 只取第一个写法是上一版的第二个坑：`请认真贯彻执行。／请遵照执行。`
 * 里明明有第二种合法写法，检查却只认第一种。
 */
function endingOptions(name) {
  const raw = []
  if (Object.hasOwn(ENDINGS, name) && ENDINGS[name] && ENDINGS[name].text) raw.push(String(ENDINGS[name].text))
  const card = ALL_TYPES.find((t) => t.name === name)
  if (card && card.ending) raw.push(String(card.ending))
  const out = []
  for (const chunk of raw) {
    for (const piece of chunk.split(/[／/]/)) {
      const clean = piece.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').replace(/[`。；;、,，\s]/g, '').trim()
      if (clean) out.push(clean)
    }
  }
  return out
}

/**
 * 方向铁律的机器判据——`DIRECTIONS` 那张表是给人读的，这张表是给检查用的。
 *
 * 两张表不能合成一张：DIRECTIONS 的 ban 是整句中文说明（"上行文不能对上级下指令"），
 * 没法直接执行；而检查要的是"哪些字不许出现在哪些文种里"。以前因为没这张表，
 * 检查里只有 3 条硬编码，表里写着的议案、通知全漏了。加文种只加一行。
 *
 * level 的取舍：
 *   · 请示／议案 出现「必须／严禁／要求各单位」→ bad：上行文对上级下指令，是退文级别；
 *   · 报告出现「必须」→ warn 而不是 bad：报告正文常整段引述上级要求（"按照……必须……的部署"），
 *     一律判 bad 会把合格报告打成不合格；但「要求各单位」这种**自己下指令**的写法仍是 bad；
 *   · 函 出现「请遵照执行」→ bad：平行文（不相隶属）没有执行义务，这是 DIRECTIONS 明写的一条；
 *   · 通知／批复等下行文出现「妥否，请批示」→ bad：通知不得夹带请示事项，也是数据里的 taboo。
 */
const DIRECTION_CHECKS = [
  {
    types: ['请示', '议案'],
    re: /(必须|严禁|要求各单位|要求各部门|各有关单位要)/,
    level: 'bad',
    msg: (name, hit) => `${name}里出现指令词「${hit}」`,
    fix: '上行文不能对上级下指令。改成「拟请」「恳请」「建议」，或者把要求写成"建议由……负责"。',
  },
  {
    types: ['报告'],
    re: /(要求各单位|要求各部门|各有关单位要)/,
    level: 'bad',
    msg: (name, hit) => `${name}里出现指令词「${hit}」`,
    fix: '上行文不能对上级下指令，也不能代替上级向别的单位派活。改成"建议""拟请"。',
  },
  {
    types: ['报告'],
    re: /(必须|严禁)/,
    level: 'warn',
    msg: (name, hit) => `${name}里出现「${hit}」`,
    fix: '报告是上行文：引述上级要求时请写"按照……要求"，别写成自己在下指令。',
  },
  {
    types: ['报告'],
    re: /(妥否|请批示|请批准)/,
    level: 'bad',
    msg: () => '报告里夹了请示',
    fix: '报告不夹带请示事项——这是最常见的退文原因。要么改成请示，要么删掉请求句。',
  },
  {
    types: ['请示'],
    re: /(请遵照执行|请认真贯彻执行)/,
    level: 'bad',
    msg: (name, hit) => `${name}里出现「${hit}」`,
    fix: '请示是上行文，请求的是批示，不是让上级执行。改成「妥否，请批示」。',
  },
  {
    types: ['函'],
    re: /(请遵照执行|请认真贯彻执行)/,
    level: 'bad',
    msg: (name, hit) => `${name}里出现「${hit}」`,
    fix: '函是平行文，对不相隶属机关没有执行义务。改成「妥否，请函复」或「请予支持」。',
  },
  {
    types: ['函'],
    re: /(必须|严禁|要求各单位)/,
    level: 'warn',
    msg: (name, hit) => `${name}里出现指令词「${hit}」`,
    fix: '平行文没有指挥权。要对方配合，写"商请""请予支持"。',
  },
  {
    // 注意这里**没有「意见」**：DIRECTIONS 里写着意见"可上行、下行、平行（最灵活）"，
    // 上行意见用「请予批示」是合规写法，按下行文去卡它就是误报。
    types: ['通知', '通报', '批复', '决定', '命令', '通告', '公告', '公报', '纪要'],
    re: /(妥否，?请批示|请予批示|请批准)/,
    level: 'bad',
    msg: (name, hit) => `${name}里出现请示语气「${hit}」`,
    fix: '这一文种是下行／面向社会的，请示语气错位了：通知不得夹带请示事项，要请示就另发一份请示。',
  },
]

/**
 * 查一段公文。只看能判的：要素有没有、文种对不对、语气刻度用错没有、句长离不离谱。
 * 不判"政策对不对"，也不判"像不像真的"。
 */
export function officialeseCheck(text, typeName) {
  const body = String(text || '')
  const issues = []
  const add = (level, msg, fix) => issues.push({ level, msg, fix })
  if (!body.trim()) return { ok: false, type: null, issues: [{ level: 'bad', msg: '没有正文', fix: '把要查的公文段贴进来' }] }

  const type = findDocType(typeName) || (() => {
    const d = detectOfficialese(body)
    return d.spans.length ? findDocType(d.spans[0].type) : null
  })()
  const name = type ? type.name : ''

  // 要素
  //
  // 标题这一项除了"规范式（关于……的X）"和"以第/中华/关于 开头"，还要认
  // **首行就是「机关＋文种」** 这一种——自带骨架写的公告第一行正是 `临江市公安局公告`，
  // 以前它既不匹配 TITLE_LINE、也不以"关于/第/中华"起头、编号又落在第二行，
  // 于是合格公告被报"看不到标题"（和检测那边"照骨架写的公告检测不到"是同一个根）。
  const firstLine = (body.split(/\r?\n/).find((l) => l.trim()) || '').trim()
  if (!TITLE_LINE.test(body) && !/^(第|中华|关于)/.test(body.trim()) && !DOC_NO.test(body) && !isTitleLine(firstLine)) {
    add('warn', '看不到标题', '标题＝发文机关＋关于＋动宾事由＋的＋文种。小说里可以只引标题，但要像个标题。')
  }
  if (!DATE_LINE.test(body)) {
    add('warn', '没有成文日期', '公文必须有落款日期，阿拉伯数字，不编虚位（2025年6月1日，不是2025年06月01日）。')
  }
  // 结尾套语：**两边都归一化**之后比。
  //
  // 上一版是把这个文种的套语剥掉 `。，` 再取前 6 个字，然后拿这 6 个字去 `body.includes`——
  // 只归一化了"预期"那一半，正文那一半没动。于是 `妥否，请批示。` 变成 `妥否请批示`，
  // 而正文里写的还是 `妥否，请批示。`，includes 为假 → **写对了判"缺"**。
  // 顿号、全角括号、"现予公布，自X年X月X日起施行"这类带占位符的套语全都踩同一个坑。
  //
  // 现在的口径：预期与正文都过同一把梳子（去空白、去标点、全角转半角、去掉占位符），
  // 再判包含；并且**所有可选写法都算**（ENDINGS 一句里用 ／ 分开的、文种卡上的 ending 备选）。
  if (name && endingRequired(name)) {
    const opts = endingOptions(name)
    const hay = normalizeForMatch(body).replace(/[xX年月日（）〔〕+\-\d]/g, '')
    const hit = opts.some((opt) => {
      const core = normalizeForMatch(opt).replace(/[xX年月日（）〔〕+\-\d]/g, '')
      return core.length >= 2 && hay.includes(core)
    })
    if (!hit) {
      add('warn', `缺「${name}」的结尾套语`, `该文种的收束是：${ENDINGS[name].text}。小说里可以省略，但省了就不像真文件。`)
    }
  }
  // 方向 / 语气：按文种查"这个方向不许出现的语气"。
  // 上一版只硬编码了 3 条（函/请示/报告），DIRECTIONS 里写的上行文（报告/请示/**议案**）
  // 只接了 2 个，议案整条漏接——议案是政府向同级人大提请审议的上行文，
  // 正文里写"必须""严禁""要求各单位"同样是对上级下指令，一条都不报。
  // 现在改成表驱动（DIRECTION_CHECKS），加文种只加一行，不会再"表里写了、检查没接"。
  for (const rule of DIRECTION_CHECKS) {
    if (!name || !rule.types.includes(name)) continue
    const m = rule.re.exec(body)
    if (!m) continue
    add(rule.level, rule.msg(name, m[0]), rule.fix)
  }
  // 感叹号：条文与部署里没有，但"号召段"和"各位代表！"这类呼语确实有。
  // 实测：决议/报告的感叹号全在长号召段末尾（"会议号召，……！"），正文条款里一个都没有。
  // 所以只报"短句里的感叹号"——这正是小说里写成"严禁入内！"的样子。
  const bangParas = body.split(/\n+/).filter((p) => /[！!]/.test(p))
  const slogan = /万岁|团结在|奋勇前进|努力奋斗|致敬|祝贺|光荣|伟大|会议号召|会议要求|各位代表|同志们/
  const strayBang = bangParas.filter((p) => {
    const han = (p.match(/[\u4e00-\u9fa5]/g) || []).length
    return han <= 60 && !slogan.test(p)
  })
  if (strayBang.length) {
    add('bad', `${strayBang.length} 处短句用了感叹号`, '公文正文不用感叹号：要加重语气靠情态词（必须／严禁），不靠标点。只有结尾的号召段和"各位代表！"这类呼语可以。')
  }
  if (/…|\.\.\./.test(body)) add('warn', '出现省略号', '公文不用省略号。')
  for (const b of BLACKLIST) {
    const hit = b.words.filter((w) => body.includes(w))
    if (hit.length) add('warn', `黑名单词：${hit.join('、')}`, b.why)
  }
  // 层次序数
  const hasOne = /一、/.test(body)
  const hasParen = /（一）/.test(body)
  const hasArab = /^\s*1[.、]/m.test(body)
  if (hasOne && hasArab && !hasParen) {
    add('warn', '层次序数跳级：一、之后直接 1.', '顺序是 一、→（一）→ 1. →（1），不能跳级。')
  }
  // 句长
  const sents = body.split(/[。！？；]/).map((s) => (s.match(/[\u4e00-\u9fa5]/g) || []).length).filter((n) => n >= 4).sort((a, b) => a - b)
  if (sents.length >= 8) {
    const med = sents[Math.floor(sents.length / 2)]
    if (med > 45) add('warn', `中位句长 ${med} 字，偏长（基线 34）`, '公文的呼吸是"一半句子短于 34 字"。切句，别靠逗号堆。')
    if (med < 22) add('info', `中位句长 ${med} 字，偏短（基线 34）`, '短句太多会像清单。把同类要求合并成一句，用顿号连排。')
  }
  // 要把"必须"用量守住。基线（要:必须≈25:1）是量通知/意见这类短文件得出的，
  // 拿去卡条例、命令这种全篇皆"必须"的法规会误报，所以长文件只作参考。
  const yao = (body.match(/要/g) || []).length
  const bixu = (body.match(/必须/g) || []).length
  const bodyHan = (body.match(/[\u4e00-\u9fa5]/g) || []).length
  if (bixu > 3) {
    add(bodyHan > 2500 ? 'info' : 'warn', `「必须」用了 ${bixu} 次（全文 ${bodyHan} 字）`, '实测比例是「要 : 必须 ≈ 25 : 1」。「必须」一多，红线就不红了。短文件里把它压到 3 次以内；法规类全篇皆"必须"属正常。')
  }
  void yao

  return { ok: issues.every((i) => i.level !== 'bad'), type: name || null, issues }
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

export function renderDocCard(name) {
  const t = findDocType(name)
  if (!t) {
    return [
      `没有这个文种：${name}`,
      '',
      `法定 15 种：${DOC_TYPES.map((x) => x.name).join(' / ')}；小说常用另有：${EXTRA_TYPES.map((x) => x.name).join(' / ')}`,
      '',
      '小说里常见的同义词也认：告示→通告、通缉令→通缉、判决书→判决、敕令→命令、公示→公告。',
    ].join('\n')
  }
  const L = []
  L.push(`# ${t.name} · 写作卡`)
  L.push('')
  L.push(`**定义**：${t.def}`)
  if (t.direction) L.push(`**行文方向**：${t.direction}`)
  if (t.title) L.push(`**标题式**：${t.title}`)
  if (t.toWhom) L.push(`**主送**：${t.toWhom}`)
  const ending = endingLine(t.name)
  if (ending) L.push(`**结尾**：${ending}`)
  if (t.taboo) L.push(`**禁忌**：${t.taboo}`)
  if (t.skeletons && t.skeletons.length) {
    L.push('')
    L.push('## 骨架')
    for (const s of t.skeletons) {
      L.push('```')
      L.push(s)
      L.push('```')
    }
  }
  L.push('')
  L.push('## 写这一种时，最容易错的三处')
  for (const line of commonTraps(t.name)) L.push(`- ${line}`)
  L.push('')
  L.push('## 句式骨架（换掉宾语就能用）')
  for (const b of SENTENCE_BANK) L.push(`- **${b.fn}**：${b.patterns.map((p) => `\`${p}\``).join('　')}`)
  L.push('')
  L.push('## 情态刻度（用错一个，责任就模糊了）')
  for (const m of MODALITY) L.push(`- **${m.level}**（${m.words.join(' / ')}）→ ${m.use}`)
  return L.join('\n')
}

function commonTraps(name) {
  const base = [
    '时间写具体时点，不写「尽快」「近期」。',
    '每项要求写责任主体，不写「有关部门」。',
    '不用感叹号、不用省略号、不抒怀。',
  ]
  const extra = {
    通告: ['必须写清适用范围和起止时间。', '结尾是「特此通告。」——句号，不是感叹号。'],
    公告: ['发布主体层级要高（全国人大、国务院、部委、省级政府）。基层日常事务用通告。', '公告≠广告。'],
    通缉: ['按公告体写：标题＋编号＋事项＋落款。', '相貌特征要写成可核对项（身高、疤痕、口音），不写"凶恶"。'],
    通知: ['通知不得夹带请示事项。', '印发型通知的附件要与正文分开编排。'],
    批复: ['必须针对请示事项逐条答复；不同意的要说明理由。', '「原则同意」后面必须跟限定范围。'],
    请示: ['只能一个主送，不能多头请示。', '一文一事。'],
    报告: ['不要求上级批复。', '不夹带请示。'],
    函: ['只用于不相隶属机关。', '不用「请遵照执行」。'],
    命令: ['不得用「请」「拟」「建议」等商洽词。', '命令没有「请贯彻执行」式结尾。'],
    决定: ['不写「请批示」。', '奖惩决定必须写清事由和依据。'],
    决议: ['必须经会议表决通过；没过会就写「决定」。'],
    通报: ['批评型必须事实清楚、定性准确，不用侮辱性表述。', '表彰型要写清"学什么"。'],
    纪要: ['记议定事项，不记争论过程。', '未议定的不写入。'],
    意见: ['必须有可执行措施；纯表态不叫意见。'],
  }
  return [...(extra[name] || []), ...base]
}

export function renderOfficialeseGuide() {
  const L = []
  L.push('# 公文／官方通告')
  L.push('')
  L.push('小说里只要出现"发布出去的文件"——通告、通缉、公告、判决、批复、檄文——就按这一套写。读者对公文的语体极其熟悉，写不伦不类，整段戏就假了。')
  L.push('')
  L.push('## 先定文种：方向错了，文种全错')
  for (const d of DIRECTIONS) {
    L.push(`- **${d.key}**：${d.types.join(' / ')}。语气：${d.tone}${d.ban ? `。**${d.ban}**` : ''}`)
  }
  L.push('')
  L.push('## 七条硬约束')
  for (const r of HARD_RULES) L.push(`- ${r}`)
  L.push('')
  L.push('## 语言基线（写完照这张表校准）')
  L.push('')
  L.push('| 指标 | 目标 | 偏离怎么处理 |')
  L.push('| --- | ---: | --- |')
  for (const m of METRICS) L.push(`| ${m.key} | ${m.target}${m.unit} | ${m.bad} |`)
  L.push('')
  L.push('## 情态刻度＝责任刻度')
  for (const m of MODALITY) L.push(`- **${m.level}**（${m.words.join(' / ')}）→ ${m.use}`)
  L.push('')
  L.push('## 段落配方（三选一）')
  L.push('- **A 部署段**：`[动宾小标题]。[动词][宾语]，[动词][宾语]，[动词][宾语]，[确保/切实][结果]。`')
  L.push('- **B 三句段（默认）**：引导句（≤12 字）→ 展开句（30–70 字，5–6 分句）→ 落点句（≤12 字，约束或结果）')
  L.push('- **C 条款段**：`第X条 [假定情形]的，[处理方式]。（一）……；（二）……。`')
  L.push('')
  L.push('## 十五种法定文种（＋小说里必用的两种）')
  for (const t of ALL_TYPES) L.push(`- **${t.name}**${t.star ? ' ⭐' : ''}${t.extra ? '（小说常用，非法定）' : ''}：${t.def}`)
  L.push('')
  L.push('## 怎么用')
  L.push('章卡上加 `doc`，`novel_context` 会把这一文种的骨架注入进去；写完 `novel_doc({ action: "check" })` 逐项对。')
  L.push('')
  L.push('```js')
  L.push('novel_outline({ chapters: [{ no: 7, doc: { type: "通告", title: "关于全城宵禁的通告" } }] })')
  L.push('novel_doc({ action: "check", novel: "我的书", chapter: 7 })')
  L.push('```')
  L.push('')
  L.push('## 一条边界')
  L.push('这套东西解决"怎么说"，不解决"说什么"。政策内容由发文机关负责；小说里就是作者负责。工具只保证体例、语气刻度、格式要素不缺项。')
  return L.join('\n')
}

/** 章卡声明了 doc 时，注入写作期要求。 */
export function docLines(doc, chapterNo) {
  if (!doc) return []
  const type = findDocType(doc.type)
  const L = []
  L.push('')
  L.push('## 这一章要出现公文（体例已声明，写的时候按这个来）')
  if (type) {
    L.push(`- **文种**：${type.name}（${type.def}）`)
    if (type.direction) L.push(`- **行文方向**：${type.direction}`)
    if (doc.title) L.push(`- **标题**：${doc.title}`)
    const ending = endingLine(type.name)
    if (ending) L.push(`- **结尾套语**：${ending}`)
    if (type.taboo) L.push(`- **禁忌**：${type.taboo}`)
    if (type.skeletons && type.skeletons[0]) {
      L.push('- **骨架**：')
      for (const line of type.skeletons[0].split('\n')) L.push(`  ${line}`)
    }
  } else {
    L.push(`- **文种**：${doc.type || '（未填）'}——不是 15 种法定文种之一，按通告体写。`)
  }
  L.push('- **硬要求**：')
  L.push('  1. 标题＝机关＋关于＋动宾事由＋的＋文种；主送顶格＋全角冒号；结尾套语；落款机关＋阿拉伯数字日期。')
  L.push('  2. 层次序数只有四级：一、→（一）→ 1. →（1），不跳级。')
  L.push('  3. 时间写具体时点；每项要求写责任主体。')
  L.push('  4. 不许有感叹号、省略号、抒怀；不许出现「我们认为」「大概」「非常」。')
  L.push('  5. 情态词按刻度用：必须／严禁是钢，要／支持是木（默认），可以／原则上是水。')
  L.push('  6. 内容由作者负责，工具只管体例。写完用 `novel_doc({ action: "check" })` 逐项对。')
  void chapterNo
  return L
}
