/**
 * 网文化名库：把现实中的国家／城市／高校／公司／人物换成平台通用的化名。
 *
 * 为什么这个模块默认"保守"：
 *   用户给的那套库是"能换就换"，但真书里换错一次就是灾难——把"北京奥运会"换成
 *   "京华奥运会"，一本 2008 重生文的地基就塌了。所以这里不叫"替换"，叫"点名"：
 *   先扫出所有真实名，逐条标成 安全 / 需人判断 / 必须保留，只有第一条会自动换。
 *
 * 四条判据（都能指回原文）：
 *   ① 同形词：苹果（水果）、小米（粮食）、联想（动词）、南京路（上海的路）
 *   ② 历史事件：北京奥运会、汶川地震、南京大屠杀——换了会毁掉时代锚点
 *   ③ 机构名要比地名先匹配：上海交通大学 不能被拆成 沪城交通大学
 *   ④ 数量与复合词：八百度是温度、小米粥是粮食、迅雷不及掩耳是成语。
 *      这一类错全由"贴着专名的那几个字"决定，隔开两个字就不成立，
 *      所以判据只认紧邻，不吃"前后 16 字里出现过手机"这种大窗口。
 *
 * 数据来源：用户提供的《番茄网文通用化名库》。它只在本机用，不外传。
 */

/** 真实名 → 化名。keep=true 表示"库本身就说这个不用换"。 */
export const PENNAME_MAP = {
  国家: {
    美国: '米国', 英国: '英吉利', 法国: '法兰西', 德国: '德亚', 日本: '东瀛',
    韩国: '高丽', 俄罗斯: '熊国', 印度: '印邦', 东南亚: '南洋诸国',
  },
  城市: {
    北京: '京华', 上海: '沪城', 深圳: '深城', 广州: '穗城', 杭州: '杭城',
    南京: '宁州', 济南: '泉城', 天津: '滨城', 成都: '蓉城', 重庆: '渝州',
    江苏: '苏省', 浙江: '浙省', 山东: '鲁省', 广东: '粤省', 四川: '川省', 广西: '桂省',
  },
  高校: {
    清华大学: '京华大学', 清华: '京华大学',
    北京大学: '燕大', 北大: '燕大',
    北京理工大学: '京理工', 北京航空航天大学: '京航大',
    上海交通大学: '沪交大', 上海交大: '沪交大',
    南京大学: '江海大学', 浙江大学: '浙华大学', 山东大学: '齐鲁大学',
    武汉大学: '汉江大学', 中南大学: '麓山大学', 厦门大学: '闽江大学',
  },
  公司: {
    腾讯: '腾信', 阿里巴巴: '阿里云', 百度: '千度', 微博: '围脖',
    迅雷: '讯游', 优酷: '酷视', 新浪: '星浪',
    华为: '华芯', 小米: '米科', 神舟电脑: '神船',
    恒大: '恒远',
    苹果: '果厂', 微软: '软微', 谷歌: '谷搜', 英特尔: '英特', 亚马逊: '亚达',
    联想: '联想',
  },
  人物: {
    马化腾: '马总', 李彦宏: '李总', 任正非: '任总', 雷军: '雷总',
  },
}

/** 库本身就不换的。扫到了报"无需处理"，别让人以为漏了。 */
const KEEP = new Set(['联想'])

/**
 * 数量词的头一个字：判"专名前面紧贴的是不是数量"时认这些。
 *
 * 为什么把百千万亿排除在"头"之外：八百度 = 八 + 百 + 度，那个"百"是"百度"自己的第一字，
 * 不是量级；把它算成数量，单写一个"百度"都会命中，等于把整个词锁死。
 * 为什么"上"也排除：上百度搜一下——这里的百度是公司（→ 上千度），
 * 进了量词表就变成"漏报一家公司"，比漏一条温度更常见。
 */
const QTY_HEAD = '0-9０-９〇零一二三四五六七八九十半两几数'

/** 任何数量字，含量级。判"词前贴着量词"用（百斤小米里的百是量级，不是词的一部分）。 */
const QTY_ALL = `${QTY_HEAD}百千万亿`

/**
 * 量词。只收真正跟数量连用的那几个。
 *
 * 为什么不敢写成"任意汉字"：第二天小米发布新机——"二"后面隔着"天"，
 * 放宽一格这句子里的公司就被当成粮食放过了。
 */
const MEASURE = '斤两克升吨碗袋把个只箱盒份包筐颗粒片块串堆勺杯瓶罐桶亩'

/**
 * 必须保留：历史事件与史实。换了会毁掉时代锚点，而这类锚点恰恰是年代文的地基。
 * key 是"真实名 + 后接"，用后接定界，避免把 北京 全锁死。
 *
 * only：这条锁只对列出的词成立。数量撞专名是某几个词的巧合（温度里只有一个"百度"），
 * 不限制的话，"杭州一百度的温泉"会连"杭州"一起锁成必须保留——那是静默漏报。
 *
 * **守卫只护"更长的那个词"，不护"化名表里已经有一个独立条目的词"**。
 * `/北京(大学|时间)/` 这条本来是为了拦住**地名规则**（北京→京华）：
 * "北京大学"要走高校那条（→燕大），"北京时间"是惯用语。但它在 `guarded()` 里
 * 对**所有**命中都生效，于是连"北京大学"这个**自己的化名条目**也被它锁死：
 * `北大→燕大` 生效，「北京大学」永远不变，而且报的是"必须保留"（不是"该换没换"），
 * 于是体检里也看不见。判据现在放在 `guarded()` 里统一做（见那里的注释）。
 */
export const MUST_KEEP = [
  { re: /北京(奥运会|奥运|亚运会|残奥会|时间|人)/, why: '历史事件／常用词：08 年代文靠它定年份，换成"京华奥运会"整本书的地基就塌了' },
  { re: /(汶川|唐山)地震/, why: '真实灾害，属于史实锚点，不做化名' },
  { re: /南京(大屠杀|条约|(东|西|中)?路)/, why: '历史事件，或上海的路名（不是南京）：南京路／南京东路／南京西路是同一条街' },
  { re: /上海滩/, why: '固定地名，不是"上海市"' },
  { re: /清华园/, why: '固定地名' },
  { re: /北京(大学|时间)/, why: '机构名／惯用语（北京大学请走"燕大"那条规则，不要走地名规则）' },
  {
    // 温度／电量：外壳烧到八百度、温差一百度、一百度电。
    // 判据必须看左边的字：数字（八）在专名外面，只看命中点右边永远认不出来——
    // 老版本就是这么把 800℃ 改成"八千度"的。
    // 代价：年份紧贴的写法（2008百度沸点）会被当成量放过。漏一条比改坏一句轻。
    re: new RegExp(`[${QTY_HEAD}]百度`),
    only: ['百度'],
    why: '数字后面跟着"度"是量（八百度、一百度电），不是百度公司',
  },
]

/**
 * 同形词：这个词在中文里还有别的意思，只有在"像公司"的上下文里才换。
 *
 * quantity：这个词会按量词出现（一斤小米、两个苹果）。
 * edge：被"数量"那一档拦下时给作者看的话。
 *
 * 为什么不再只靠 company 那个大窗口：±16 字大概是一整个分句，
 * 一句里提过"手机"就足以把半句之外的"小米粥"一起放行——实测原样把
 * "他回家喝了一碗小米粥"改成了"他回家喝了一碗米科粥"。
 * 现在紧邻 4 字先判一次，大窗口只在紧邻什么都没说时才兜底。
 */
export const HOMOGRAPH = [
  {
    word: '苹果',
    company: /(手机|公司|发布会|股价|电脑|平板|产品|系统|应用|商店|中国|美国|乔布斯|市值|生态)/,
    quantity: true,
    why: '「苹果」多半是水果。只有在手机/发布会/股价这类上下文里才指公司',
    edge: '前面贴着量词（一个苹果）：这是水果，不是苹果公司',
  },
  {
    word: '小米',
    company: /(手机|公司|发布会|雷军|科技|生态|手环|电视)/,
    quantity: true,
    why: '「小米」多半是粮食。只有手机/发布会这类上下文里才指公司',
    edge: '前面贴着量词（一斤小米）：这是粮食，不是小米公司',
  },
  {
    word: '亚马逊',
    company: /(公司|电商|网站|物流|会员)/,
    quantity: false,
    why: '亚马逊首先是河；只有电商上下文里才指公司',
  },
  {
    word: '阿里',
    company: /(云|巴巴|集团|系|国际|旺旺)/,
    quantity: false,
    why: '「阿里」是常见人名／地名，只有"阿里云／阿里巴巴"才是那家公司',
  },
  {
    word: '联想',
    company: /(电脑|显示器|集团|公司|笔记本|Think)/,
    quantity: false,
    why: '「联想」多半是动词（联想到）。库本身也把这个词标成不换',
  },
]

/**
 * 复合词否决：专名只是更长一个词的一半时，它不是那个公司。
 *
 * 为什么不塞进 HOMOGRAPH：那张表的写法是"要有公司上下文才换"，一旦挂上去，
 * 华为的常规写法（华为和腾讯、华为那边）就全变成"不换"——拿一批漏报换一批误报。
 * 这里的词默认仍按公司处理，只在紧邻处撞上已知的复合词时否决。
 * 判据一律写成"专名后紧贴什么"，因为这类错全是贴着的字拆出来的。
 *
 * 这张表排在 HOMOGRAPH 之前跑，所以"小米粥"不用管同一句里有没有"手机"——
 * 实测原版就是这么把"他回家喝了一碗小米粥"改成"米科粥"的。
 */
export const COMPOUND_KEEP = [
  { word: '小米', after: /^(粥|饭|辣|椒|面|粉|油|酒|醋|糕|饼|汤|稀|粮|袋|粒|穗|田|糠|渣|煎饼)/, why: '「小米粥／小米饭」是粮食，不是小米公司' },
  { word: '苹果', after: /^(派|醋|汁|酱|树|皮|核|籽|花|园|糖|干|脯|酒|沙拉|罐头)/, why: '「苹果派／苹果醋／苹果树」是吃的／长在地里的，不是苹果公司' },
  { word: '迅雷', after: /^(不及|不掩|烈风)/, why: '「迅雷不及掩耳」是成语，不是迅雷公司' },
  // 浪的几种写法：花／潮／头／涌／叠／扑，外加"打来／打过／打起"。
  // "打"不敢写裸的（新浪打造新平台是真公司），只认这三声；代价是"新浪打来电话"
  // 也会被当成浪放过——按本模块的取舍，漏一条公司轻，把"一阵新浪打来"改成
  // "一阵星浪打来"重。
  { word: '新浪', after: /^(花|潮|头|涌|叠|打(来|过|起)|扑)/, why: '「新浪潮／新浪花」是刚起的浪，不是新浪网' },
  // 不敢收"流水"：华为流水线是正经常用词，收了就漏一家公司。
  { word: '华为', after: /^(乌有|灰烬|泡影|尘土|齑粉|飞灰|青烟|虚无|云烟)/, why: '「华为乌有」是"化为乌有"，化是动词' },
  { word: '微软', after: /^(弱)/, why: '「微软弱」是"略微软弱"，微是副词' },
  // 修真/道教写法里"恒·大道"是名字的一半。只认道门那串字眼，
  // 不敢写裸的"道"——"恒大道歉"在都市文里是正经常用句，锁了就是漏一家公司。
  { word: '恒大', after: /^道(尊|祖|观|人|法|场|统|心|袍|号|友)/, why: '「恒大道尊／恒大道观」是"恒·大道"的起名，不是恒大集团' },
  // 北大荒是黑龙江垦区，年代文里成片出现，拆成"燕大荒"就不是地名了。
  { word: '北大', after: /^荒/, why: '「北大荒」是垦区地名，不是北京大学' },
  // 联想在 KEEP 里先被判成 noop，这条留着是为了哪天库不把"联想→联想"标成不换时，
  // 同形词判据自己还站得住（联想到、联想起来都是动词）。
  { word: '联想', after: /^(到|起)/, why: '「联想到／联想起来」是动词，不是联想公司' },
]

/** 用户那份库里的避坑规则，原样收进工具，写的时候随手能查。 */
export const PEN_RULES = [
  '化名不是免死金牌：影射、捏造负面、造谣，全都化名也照样卡章下架。',
  '不要强行对应现实原型写"影射黑料"，平台重点查影射。',
  '不要在作者有话说、简介里写"本文XX对应现实XX"，绝对不要。',
  '尽量少堆现实大厂化名集中对线；正常商业竞争描写没问题，不写违法内幕。',
  '地名：不要虚构省级行政区，省份用"X省"缩写最稳。',
  '本国直接写"国内"，不用化名。',
  '公众人物能不提就不提，用身份代替（"互联网巨头""芯片领域泰斗"）。',
]

/** 所有真实名，按长度倒序（机构名先于地名匹配）。 */
const KEYS = (() => {
  const list = []
  for (const [cat, m] of Object.entries(PENNAME_MAP)) {
    for (const [real, fake] of Object.entries(m)) list.push({ real, fake, cat })
  }
  return list.sort((a, b) => b.real.length - a.real.length)
})()

export const PENNAME_KEYS = KEYS

/**
 * "必须保留"守卫：这一处命中该不该按史实放过。
 *
 * 两条判据，顺序不能反：
 *
 *   ① only 白名单：这条守卫只对列出的词生效（八百度只锁"百度"，不连坐"杭州"）。
 *
 *   ② **守卫在"词本身"上就命中时，跳过它。**
 *      这是 C25 的修法，也是这一层真正的判据：守卫是写给"短词 + 后接"的形态的
 *      （`/北京(奥运会|时间)/` 管的是「北京」这个地名），而化名表里有比它更长的独立条目
 *      （「北京大学」→燕大）。k.real 本身就能让守卫命中，说明守卫护的是**比这个词更长的另一个东西**，
 *      而那个东西已经由"最长匹配"（KEYS 按长度倒序）单独处理过了——再拿守卫把它锁掉，
 *      就等于让「北大→燕大」生效、而「北京大学」永远不变，还报成"必须保留"（不是"该换没换"），
 *      体检里一片安静。
 *      有化名条目的词，优先级高于"别动的同形词/史实"这一层；史实本身仍然靠守卫保护
 *      （「北京奥运会」是「北京」+「奥运会」，命中词是「北京」，守卫在"北京"上不命中，照旧生效）。
 */
function guarded(hit, real) {
  for (const g of MUST_KEEP) {
    if (g.only && !g.only.includes(real)) continue
    if (g.re.test(real)) continue
    if (g.re.test(hit)) return g.why
  }
  return ''
}

/** 词前贴着数量词：一斤小米、两个苹果、一大堆苹果。见 MEASURE 上头的"为什么不敢放宽"。 */
const QUANT_TAIL = new RegExp(`[${QTY_ALL}](?:大|小)?[${MEASURE}]?$`)

/** 复合词否决（迅雷不及掩耳／新浪潮／华为乌有）。 */
function compoundSkip(word, after) {
  const c = COMPOUND_KEEP.find((x) => x.word === word)
  return c && c.after.test(after) ? c.why : ''
}

/**
 * 同形词的三档判据，顺序不能换：
 *   ① 紧贴着的 4 字里就是公司语境（苹果公司、小米手机、两个苹果手机）—— 换
 *   ② 词前贴着数量（一斤小米、两个苹果）—— 粮食和水果都是按量出现的，拦
 *   ③ 前两档都不沾，才回去看整个分句（苹果今年召开发布会）—— 沿用原来的大窗口
 * 复合词（苹果派、小米粥）不在这里判，它由 COMPOUND_KEEP 先一步拦掉：
 * 那是词本身的形状，跟这一句有没有提手机无关。
 * ① 排在 ② 之前，是因为"两个苹果手机"里的量词修饰的是手机，指的是产品不是水果。
 */
function homographSkip(word, near) {
  const h = HOMOGRAPH.find((x) => x.word === word)
  if (!h) return ''
  if (h.company.test(near.tight)) return ''
  if (h.quantity && QUANT_TAIL.test(near.before)) return h.edge || h.why
  return h.company.test(near.wide) ? '' : h.why
}

/**
 * 扫出所有真实名。不改文字。
 * 返回 [{ real, fake, cat, index, verdict, reason }]
 *   verdict: 'safe' 可直接换 / 'ask' 需人判断 / 'keep' 不该换（史实或同形词）/ 'noop' 库本身不换
 */
export function scanPennames(text) {
  const src = String(text || '')
  const hits = []
  const used = new Set()
  for (const k of KEYS) {
    let idx = -1
    while ((idx = src.indexOf(k.real, idx + 1)) >= 0) {
      // 已被更长的词覆盖（如"上海交通大学"里的"上海"）
      let covered = false
      for (let p = idx; p < idx + k.real.length; p++) if (used.has(p)) { covered = true; break }
      if (covered) continue
      for (let p = idx; p < idx + k.real.length; p++) used.add(p)
      const ctx = src.slice(Math.max(0, idx - 16), idx + k.real.length + 16)
      // 紧邻的两头：判"数量／复合词"只认贴着的那几个字，隔开就不算。
      const before = src.slice(Math.max(0, idx - 4), idx)
      const after = src.slice(idx + k.real.length, idx + k.real.length + 4)
      let verdict = 'safe'
      let reason = ''
      if (KEEP.has(k.real)) { verdict = 'noop'; reason = '库本身把这个词标成不换' }
      else {
        // 复合词先拦：词本身就是更长一个词的一半时，用不着再谈上下文（迅雷不及掩耳、小米粥）
        const edge = compoundSkip(k.real, after)
        // 守卫窗口左端要留出 2 字：数量写在专名外面（八百度里的八），只看右边永远看不见它。
        // 只留 2 字不是抠门——窗口越大，"必须保留"越容易把邻近的另一处名字也锁进去。
        const g = edge || guarded(src.slice(Math.max(0, idx - 2), idx + k.real.length + 4), k.real)
        if (g) { verdict = 'keep'; reason = g }
        else {
          const hg = homographSkip(k.real, { before, after, tight: before + k.real + after, wide: ctx })
          if (hg) { verdict = 'keep'; reason = hg }
        }
      }
      if (verdict === 'safe' && /^[一-龥]{0,3}(大学|学院)/.test(src.slice(idx + k.real.length, idx + k.real.length + 6)) && k.cat === '城市') {
        verdict = 'ask'
        reason = '这个地名后面跟着"大学/学院"，可能是个机构名，人工看一眼'
      }
      hits.push({ real: k.real, fake: k.fake, cat: k.cat, index: idx, verdict, reason })
    }
  }
  return hits.sort((a, b) => a.index - b.index)
}

/**
 * 替换。默认只换 verdict==='safe' 的。
 * 返回 { text, changed, skipped, applied }
 */
export function applyPennames(text, opts = {}) {
  const src = String(text || '')
  const hits = scanPennames(src)
  const applied = []
  const skipped = []
  for (const h of hits) (h.verdict === 'safe' || (opts.force && h.verdict === 'ask') ? applied : skipped).push(h)
  if (!applied.length) return { text: src, changed: false, applied, skipped }
  let out = ''
  let cursor = 0
  for (const h of applied) {
    out += src.slice(cursor, h.index) + h.fake
    cursor = h.index + h.real.length
  }
  out += src.slice(cursor)
  return { text: out, changed: true, applied, skipped }
}

/** 体检用：只有"该换没换"的才算问题。 */
export function pennameIssues(text) {
  const hits = scanPennames(text)
  const bad = hits.filter((h) => h.verdict === 'safe')
  const ask = hits.filter((h) => h.verdict === 'ask')
  return { hits, bad, ask }
}

// ---------------------------------------------------------------------------
// 都市文底层逻辑
// ---------------------------------------------------------------------------

/** 这些题材的书，现实指涉是常态，所以"该换没换"按问题报。别的题材只提示。 */
export const NEEDS_PENNAME = ['都市', '现实', '悬疑', '科幻', '言情', '游戏', '二次元']

/**
 * 都市文的底层逻辑：现实指涉分三层。这三层不是"建议"，是这一支的地基——
 * 判断标准只有一条：读者要相信"这是 2008 年"，但不要求作者点名"那一年的腾讯"。
 * 于是"年份真、名字假"成了结构，不再是取舍。
 */
export const REALITY_LAYERS = [
  {
    layer: '一 · 真实层（不许改）',
    what: '年份、事件、公共记忆、物价、器物年代感：北京奥运会、汶川地震、中考还有 293 天、十七寸显示器、五块钱一版的大头贴。',
    why: '读者判断"这是不是 08 年"，靠的就是这些。改了它们，书就不再是年代文，只是一个用了旧手机的故事。',
  },
  {
    layer: '二 · 化名层（默认换）',
    what: '公司、高校、公众人物、具体城市名：腾讯→腾信、百度→千度、华为→华芯、清华→京华大学、北京→京华（但"北京奥运会"不动）。',
    why: '这一层是平台风控的正面靶子，也是唯一有机器判据的一层。换掉不影响可信度——读者从没要求你点名。',
  },
  {
    layer: '三 · 身份层（最稳）',
    what: '干脆不点名，只给身份：互联网巨头、芯片领域泰斗、院士、投资圈大佬、某个做通信的南方厂商。',
    why: '既没有指涉风险，又比化名更像真人说话。配角、反派、只在背景里出现的大人物，一律走这一层。',
  },
]

/** 都市文细则。底层逻辑之下的六条。 */
export const URBAN_RULES = [
  {
    id: 'three-layers',
    title: '三层现实指涉：真实层不动、化名层默认换、身份层最稳',
    body: '详见下面的三层表。一句话记法：**年份真、名字假。** 读者要的是"这是 2008 年"，不是"这确实是腾讯"。',
  },
  {
    id: 'no-allusion',
    title: '化名不是免死金牌',
    body: '影射、捏造负面、造谣，全都化名也照样卡章下架。不要强行对应现实原型写"影射黑料"，平台重点查影射。不要在作者有话说、简介里写"本文XX对应现实XX"——这一条最容易被抓。',
  },
  {
    id: 'keep-events',
    title: '历史事件不动，哪怕它带着真实地名',
    body: '"北京奥运会""汶川地震""南京大屠杀"必须照写。工具把它们锁成"必须保留"，扫到了也不换——这不是漏，是判断。',
  },
  {
    id: 'homograph',
    title: '同形词看上下文，别机械替换',
    body: '苹果是水果、小米是粮食、联想是动词、南京路在上海。工具只在"像公司"的上下文里换（手机／发布会／股价），其余跳过并注明理由。',
  },
  {
    id: 'business',
    title: '商业描写：竞争可以，内幕不行',
    body: '正常商业竞争（抢渠道、拼成本、抢发布时间）没问题；违法的内幕不要写。写到大厂时少堆一堆化名集中对线——那正是"影射"的典型形态。',
  },
  {
    id: 'geo',
    title: '地名：别虚构省级行政区',
    body: '省份用"X省"缩写最稳（苏省、浙省）。本国直接写"国内"，不用化名。小县城用通用名（青溪县、望江县）比真名安全。',
  },
]

export function renderUrbanGuide() {
  const L = []
  L.push('# 现实指涉（通用底层逻辑）')
  L.push('')
  L.push('不管写哪一支，只要故事落在真实世界里，就会出现现实名字。所以这不是"都市文的一条规则"，是**所有题材共用的底层逻辑：现实分三层，哪一层能动、哪一层不能动，是结构问题，不是取舍问题。**')
  L.push('')
  L.push('仙侠会写少林、历史会写真实年号与人物、军事会写真装备、科幻会写真实公司——每一支都踩同一套边界。')
  L.push('')
  L.push('## 底层逻辑：三层现实指涉')
  L.push('')
  L.push('| 层 | 放什么 | 为什么 |')
  L.push('| --- | --- | --- |')
  for (const r of REALITY_LAYERS) L.push(`| **${r.layer}** | ${r.what} | ${r.why} |`)
  L.push('')
  L.push('**一句话记法：年份真、名字假。** 你要让读者相信"这是 2008 年"，但不必让他相信"这确实是腾讯"。这两件事从来不冲突——前者靠事件，后者靠名字，而名字是唯一可以随便改的那一层。')
  L.push('')
  L.push('**这条逻辑默认开着，不分题材。** 每章写完 `novel_audit` 自动扫真名；`novel_context` 在检出真名时自动带一行提醒——不是"记得用"，是不用就会露。')
  L.push('')
  L.push('## 细则')
  L.push('')
  for (const r of URBAN_RULES) {
    L.push(`### ${r.title}`)
    L.push('')
    L.push(r.body)
    L.push('')
  }
  L.push('## 化名表（`novel_pen action=list` 可查）')
  L.push('')
  for (const [cat, m] of Object.entries(PENNAME_MAP)) {
    L.push(`- **${cat}**：${Object.entries(m).map(([a, b]) => (a === b ? `${a}（不换）` : `${a}→${b}`)).join('、')}`)
  }
  L.push('')
  L.push('## 怎么用')
  L.push('')
  L.push('```js')
  L.push('novel_pen({ action: "scan", novel: "我的书" })      // 扫出所有真名，逐条标"安全／需人判断／必须保留"')
  L.push('novel_pen({ action: "check", novel: "我的书", chapter: 3 })')
  L.push('novel_pen({ action: "apply", novel: "我的书", chapter: 3, write: true })  // 默认 dryRun，只换安全那档')
  L.push('```')
  return L.join('\n')
}

/** 现实指涉的上下文注入。有命中就逐条点名；没有命中时，现代题材补一行提醒。 */
export function realityLines(genre, hits) {
  const g = String(genre || '')
  const modern = NEEDS_PENNAME.some((x) => g.includes(x))
  const real = (hits || []).filter((h) => h.verdict !== 'noop')
  if (!real.length && !modern) return []
  const L = []
  L.push('')
  L.push('## 现实指涉（通用底层逻辑：年份真、名字假）')
  if (real.length) {
    L.push(`- 本章已检出 ${real.length} 处现实名字：${real.slice(0, 6).map((h) => `「${h.real}」${h.verdict === 'safe' ? '→' + h.fake : h.verdict === 'ask' ? '（需人判断）' : '（必须保留）'}`).join('、')}`)
  }
  L.push('- **真实层不许动**：年份、事件、公共记忆（北京奥运会、汶川地震、真实年号、物价、器物年代感）——这是锚点，改了故事就不落在真实世界了。')
  L.push('- **化名层默认换**：公司、高校、公众人物、具体城市名。表在 `novel_pen action=list`，规则见 `novel_guide topic=reality`。')
  L.push('- **身份层最稳**：能不点名就不点名，用"互联网巨头""芯片领域泰斗"代替。')
  L.push('- 不写影射黑料；作者有话说和简介里不写"本文XX对应现实XX"。')
  return L
}

/** 老名字保留，免得已经写下的引用失灵。 */
export const urbanLines = realityLines

/**
 * 表外真名：用户那份库没收、但年代文里高频出现的产品与公司名。
 * **工具不替它们定化名**——只报出来，让作者自己决定改不改、改成什么。
 * 判据：我不发明化名，因为一个不地道的化名比真名更容易被读者当成低级影射。
 */
export const WATCH_LIST = [
  { word: 'QQ', cat: '产品', note: '腾讯的即时通讯，08 年文几乎必出现' },
  { word: '安卓', cat: '产品', note: 'Android，同期硬绑谷歌' },
  { word: 'iPhone', cat: '产品', note: '苹果手机' },
  { word: 'Windows', cat: '产品', note: '系统名，常说"装个系统"就绕开了' },
  { word: 'XP', cat: '产品', note: 'Windows XP，08 年主流' },
  { word: '戴尔', cat: '公司', note: 'Dell' },
  { word: '惠普', cat: '公司', note: 'HP' },
  { word: '诺基亚', cat: '公司', note: 'Nokia，08 年机皇' },
  { word: '摩托罗拉', cat: '公司', note: 'Motorola' },
  { word: '三星', cat: '公司', note: 'Samsung' },
  { word: '当当', cat: '公司', note: '当当网' },
  { word: '京东', cat: '公司', note: '京东商城' },
  { word: '网易', cat: '公司', note: '网易/163' },
  { word: '搜狐', cat: '公司', note: '搜狐' },
  { word: '土豆网', cat: '公司', note: '土豆' },
  { word: '开心网', cat: '公司', note: '08–09 年的现象级' },
  { word: '校内网', cat: '公司', note: '后来的人人网' },
  { word: '中关村', cat: '地名', note: '北京的地名，与"京华"配套时要一起想' },
  { word: '硅谷', cat: '地名', note: '常用，但和"米国"要一致' },
]

/** 扫表外真名。只报数，不给化名。 */
export function scanUnlisted(text) {
  const src = String(text || '')
  const rows = []
  for (const w of WATCH_LIST) {
    let n = 0
    let idx = -1
    while ((idx = src.indexOf(w.word, idx + 1)) >= 0) n += 1
    if (n) rows.push({ ...w, n })
  }
  return rows.sort((a, b) => b.n - a.n)
}

// ---------------------------------------------------------------------------
// 写入时转化：在人设、大纲、章卡落盘之前就把名字换掉
// ---------------------------------------------------------------------------

/** 这些键不碰：标识、状态、题材、路径。 */
const SKIP_KEYS = new Set(['id', 'slug', 'genre', 'status', 'no', 'arc', 'file', 'updatedAt', 'kind', 'category', 'type', 'level', 'key', 'at', 'order'])

/**
 * 递归把对象/数组里所有中文字符串过一遍化名。
 *
 * 为什么要在写之前做，而不是写完再查：
 *   人设和大纲是源头。人设卡上写着"对标李彦宏的搜索引擎老板"，后面三十章都会跟着这个原型走，
 *   等到正文写完再去替换，改的是皮；从大纲就写成"对标千度那位"，长出来的东西本来就是化名体系。
 *
 * 返回 { value, changes:[{ path, real, fake }] }。只换"安全"那一档。
 */
export function convertDeep(value, opts = {}) {
  const changes = []
  let guard = 0
  const walk = (v, path) => {
    if (guard++ > 20000) return v
    if (typeof v === 'string') {
      const r = applyPennames(v, opts)
      if (r.changed) {
        for (const h of r.applied) changes.push({ path, real: h.real, fake: h.fake })
        return r.text
      }
      return v
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}[${i}]`))
    if (v && typeof v === 'object') {
      const out = {}
      for (const [k, x] of Object.entries(v)) {
        out[k] = SKIP_KEYS.has(k) ? x : walk(x, path ? `${path}.${k}` : k)
      }
      return out
    }
    return v
  }
  const out = walk(value, '')
  return { value: out, changes }
}

/** 一行命名规范，塞进上下文用。现代题材每章都带。 */
export function namingLine(genre) {
  const g = String(genre || '')
  if (!NEEDS_PENNAME.some((x) => g.includes(x))) return ''
  return '腾讯→腾信、百度→千度、华为→华芯、苹果→果厂、微软→软微、谷歌→谷搜、联想（动词不换）、清华→京华大学、北大→燕大、北京→京华；**但北京奥运会、汶川地震这类历史事件照写不改**。写新机构新人物时直接照这套起名，别等写完再改；表在 `novel_pen action=list`。'
}

