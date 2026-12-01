/**
 * AI 写小说的系统性偏差 —— 五层。
 *
 * 这份东西的来历：一份把"AI 写小说为什么难读"拆成五层的分析（语言 / 叙事 /
 * 人物 / 长篇 / 底层成因）。这里做的事不是把那五层抄进提示词，而是给每一条
 * 标一个**能落地到什么程度**：
 *
 *   measured  有可判定的特征，体检直接报（能指出章、句、次数）
 *   proxy     只能用间接指标近似，措辞里必须说清它只是个代理
 *   quota     查不了，改成上下文里的一条**可数配额**（每章都必须做到）
 *   judgment  查不了，也数不了，只能进 guide 的自查清单让人过一遍
 *
 * 为什么非要这样分：这套税则最容易被做成"十几个正则"，然后每条都在误报。
 * 实测（见 _scratch/probe-flaws*.mjs）把作家甲《某短篇甲》和作家乙《某短篇乙》
 * 跟书库里的 48 章放一起量，结论很难看但很有用：
 *
 *   - 句长 cv / 段长 cv：AI 反而更"不均匀"（0.84 / 0.85）而人类是 0.69 / 0.63。
 *     因为网文本来就一段一句。按 cv 报警会把人类小说判得比 AI 更重 —— 砍掉。
 *   - 抽象大词密度：人类 0.32‰、AI 0.10‰。人类更高 —— 砍掉。
 *   - 空洞比喻（"仿佛一种…"）：人类 0.73‰、AI 0.02‰。作家乙比 AI 爱用比喻 —— 砍掉。
 *   - 解释连接词、因果词、对话直说率、具体物密度：全部不分离或反向 —— 砍掉。
 *   - n-gram 复读：人类对照组榜首是「妈妈×114、自己×58」，AI 是「钱七×1495」。
 *     它数的是名字和常用词，不是复读 —— 换成闭集词的章覆盖。
 *
 * 留下来的只有两条真分离的，加一条窄口径的：
 *   - 情绪真空：人类 0.91–2.22‰，AI 中位 0.36‰、48 章里 31 章低于 0.8‰（其中 17 章整章为 0）—— 强分离。
 *   - 全章没有一段撑开：人类最长段 370 / 673 字，AI 有 16/48 章最长段不到 80 字。
 *     这条**只对了一半**，坑记在这里：人类那头的 370 / 673 是**整本**最长段，
 *     拿来当"每章最长段"的尺子，中间少了一次平移。80 字正好落在都市网文的常态带上——
 *     插件自己的都市标尺（urbanprose.js：段中位 15 字、一句一段 77%、段长 p99 75）说明，
 *     照那个标尺写，一章最长段 70 上下是必然结果，不是缺陷。实测《某长篇》
 *     被这条挂了 10 章，其中 9 章一句一段只有 11%–36%、最长段 63–78 字——挂在"超过 45%"
 *     这个标题下一条都不成立，是彻底的误报；剩下 1 章（最长段 63 字）换成"相对本书"的判据
 *     之后仍然成立，因为它确实是那本书里最长段最短的一章。
 *     现在它拆成两条判据、两条 finding：一句一段占比管"碎成鼓点"，最长段管"没有一处展开"，
 *     后者改成"绝对地板 + 相对这本书自己"（见 FLAW_RULES.longestPara 的注释）。
 *   - 塑料细节：人类 0，AI 48 章里命中 2 处 —— 窄，但命中就是命中。
 *
 * 所以这份文件的重点一半是"能查什么"，另一半是**明确写出查不了什么**，
 * 并且给查不了的那些一条可执行的替代动作。假装能查，比不查更糟。
 */

import {
  countWords,
  dialogueStats,
  emotionStats,
  maskWhitelist,
  oneSentenceProfile,
  paragraphRhythm,
  paragraphStats,
  scanAiFlavor,
  scanPlasticity,
  sentenceStats,
  topTicDensity,
} from './text.js'

export const LAYERS = [
  { no: '一', key: 'language', label: '语言与文风', note: '过度解释 / 套话大词 / 空洞比喻' },
  { no: '二', key: 'narrative', label: '叙事逻辑', note: '太顺 / 塑料细节 / 详略不分' },
  { no: '三', key: 'character', label: '人物塑造', note: '刻板 / 情绪真空 / 无潜台词' },
  { no: '四', key: 'longform', label: '长篇写作', note: '善忘 / 复读 / 风格漂移' },
  { no: '五', key: 'root', label: '底层成因', note: '概率收敛 / 不确定性缺失 / 风格坍缩' },
]

function median(list) {
  const v = (list || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return 0
  return v[Math.floor(v.length / 2)]
}

/**
 * 五层税则。每一条都带 how —— 这是这份清单最重要的字段。
 *
 * quota 里的配额会进 novel_context 的硬约束（每章都看得见）；
 * judgment 里的条目只进 guide，因为机器替不了人的判断。
 */
export const FLAWS = [
  // ---- 一、语言与文风 ----
  {
    key: 'verbose',
    layer: 'language',
    label: '解释过度',
    symptom: '一个"他不敢进门"的意思，用五六句话反复解释情绪、铺垫原因。人物被当成看不懂的人。',
    fix: '删掉解释句，只留动作。判断标准：把每段最后一句删掉，还成立就永久删掉。',
    how: 'quota',
    quota: '一处**不解释**：人物做了一件事，这一章不告诉读者为什么。',
  },
  {
    key: 'ticWords',
    layer: 'language',
    label: '套话与大词',
    symptom: '坚定、深邃、不容置疑，微微、缓缓、仿佛——中性安全的词，缺少方言、俚语和个人痕迹。长篇里它们会反复出现，形成"复读机"。',
    fix: '两个口径：全书套话密度（每千字），以及**单个词的密度**——微微/淡淡/缓缓这类弱化副词每千字超过 3 个就已经是 AI 特征了。删一半，剩下的换成具体动作或物件。',
    how: 'measured',
  },
  {
    key: 'vagueSimile',
    layer: 'language',
    label: '比喻空洞',
    symptom: '"像一个不出门、只有 Wi-Fi 和同义词词典的人写的"——词汇丰富，体验缺席。',
    fix: '比喻必须落在能被摸到的东西上（三十万、两毛、三轮、膝盖）。写不出具体物，就说明这个比喻本来不该写。',
    how: 'judgment',
  },
  {
    key: 'flatSentence',
    layer: 'language',
    label: '句长均衡',
    symptom: '每句差不多长，缺少短句的节奏冲击力。',
    fix: '这一条**实测不成立**：AI 的句长变异系数反而比人类更高（见本主题的实测表）。真正该管的是章内的相对漂移，用 novel_anchor 看。',
    how: 'judgment',
  },

  // ---- 二、叙事逻辑 ----
  {
    key: 'tooClean',
    layer: 'narrative',
    label: '逻辑太顺，人物太清醒',
    symptom: '每一个反应都有原因，每一个转折都在情理之中。真实的人在压力下会懵、会乱、会判断错。',
    fix: '每章让一个人做出**一次基于错误信息的决定**，而且不要在这一章纠正它。',
    how: 'quota',
    quota: '一次**错误判断**：有人凭错的信息做了决定，这一章不给他纠正的机会。',
  },
  {
    key: 'plastic',
    layer: 'narrative',
    label: '塑料细节',
    symptom: '写害怕就是心脏狂跳，写黑暗就是伸手不见五指，写紧张就是空气凝固。没有画面，也没有个性。',
    fix: '换成一个只有这个人在这个场合才会做的动作。体检能查（词表），命中就是命中。',
    how: 'measured',
  },
  {
    key: 'flatPace',
    layer: 'narrative',
    label: '详略不分 / 均匀感',
    symptom: '段落同样厚，节奏像列车时刻表。真人写作是 1 句段 + 5 句段 + 2 句段交替，而且总有一两处肯为一件小事停下来。',
    fix: '这一条是两个可测的形态，各有各的判据：**一句一段占比过高**（整段只含一个句末标点，比例超过 45%——段落碎成鼓点），以及**全章没有一处展开**（最长的一段不到 40 字，或者不到这本书每章最长段中位的 70%——说明这一章连一处"慢下来"都没有）。注意这两个判据经常分开成立：一句一段只占 20% 的章，照样可能整章最长段只有 70 字，那不是碎，是平。',
    how: 'proxy',
    proxy: '「一句一段占比 ≥ 45%」＋「最长段 < max(40 字, 本书每章最长段中位 × 0.7)」',
  },

  // ---- 三、人物塑造 ----
  {
    key: 'stereotype',
    layer: 'character',
    label: '刻板印象',
    symptom: '依赖安全、熟悉的角色模板：人物"套路化""不够饱满"，回避道德模糊和令人不安的特质。',
    fix: '给每个重要人物一条**让人不舒服**的特质：他会在什么情况下做一件读者不认同的事。写进人物卡的 note。',
    how: 'judgment',
  },
  {
    key: 'emotionless',
    layer: 'character',
    label: '情绪真空（死人味）',
    symptom: '发生什么事都没有明显的情感波动。强行加情感提示，又走向夸张失真。',
    fix: '这一条能查，而且是五层里分离最干净的一条：人类样本 0.91–2.22‰，书库里 48 章有 31 章低于 0.8‰、其中 17 章整章为零——一个情绪词都没被写出来。改法不是加"他很难过"，是写他做错的一件事。',
    how: 'proxy',
    proxy: '「每千字情绪词低于 0.8」→ 情绪一次都没有被命名过',
  },
  {
    key: 'onTheNose',
    layer: 'character',
    label: '对话没有潜台词',
    symptom: '逻辑清晰、信息完整，所有人都把话说清楚。真实的人会回避、会跑题、会言不由衷。',
    fix: '这一条**实测不成立**：人类样本的"台词里直说情绪"比例（0.02–0.04）比书库（0.00）还高——作家乙笔下的人物也在直说。所以不进体检。替代动作：配额。',
    how: 'quota',
    quota: '一次**答非所问**：有人被问了，回的是另一件事，或者干脆没说完。',
  },

  // ---- 四、长篇写作 ----
  {
    key: 'forget',
    layer: 'longform',
    label: '善忘',
    symptom: '设定"父亲已死"，六十章后父亲出场；伏笔埋了没收；人物名字前后不一致。',
    fix: '这一条是这个插件的主业：四张台账 + 单向写回 + 卷级对账。novel_audit focus=ledger 直接报冲突。',
    how: 'measured',
  },
  {
    key: 'repeat',
    layer: 'longform',
    label: '复读',
    symptom: '"坚定"在二十章内出现数十次，句式高度相似，读起来像复读机。',
    fix: '只在**可替换的风格词**里数（套话 + 抽象大词 + 塑料细节），并且看的是**章数覆盖**而不是次数。人物名和"自己／时候"不算——人类小说同样高频。',
    how: 'measured',
  },
  {
    key: 'drift',
    layer: 'longform',
    label: '风格漂移',
    symptom: '前 10 章冷硬悬疑，第 30 章滑向甜宠。模型没有稳定的风格锚点。',
    fix: '卷级校准：novel_anchor，拿卷首章当锚点算指纹差，只看超出本书自身波动的部分。',
    how: 'measured',
  },

  // ---- 五、底层成因 ----
  {
    key: 'modeCollapse',
    layer: 'root',
    label: '概率收敛',
    symptom: '输出的是统计上最可能的下一个词，不是认知上最有洞见的表达。复杂动机、暧昧情绪、无解冲突在统计上是"噪声"。',
    fix: '不能靠提示词解决，只能靠**强制注入噪声**：每章的可数配额（见本节末尾的反平均配额）。',
    how: 'quota',
    quota: '三个具体物（钱数 / 尺寸 / 牌子 / 地名 / 型号），一个只有这个人会用的词。',
  },
  {
    key: 'noAmbiguity',
    layer: 'root',
    label: '不确定性缺失',
    symptom: '对齐策略把模型训练得远离不确定，文本"正确、流畅、安全"，缺文学赖以成立的模糊性。',
    fix: '留白不是写不出来，是决定不写。配额里那两条（一处不解释、一句没说完）治的就是它。',
    how: 'quota',
    quota: '一处不解释（见 verbose）、一次没说完的话（见 onTheNose）。',
  },
  {
    key: 'styleAveraging',
    layer: 'root',
    label: '风格坍缩',
    symptom: '不断向平均值靠拢：统一的语气、统一的节奏、统一的句式长度。工程上是稳定性，文学上是个性消失。',
    fix: '唯一的解法是给这本书一个**具体到不可能被平均出来的语感**：文风样本 + 方言/行话/口头禅词表 + 风格锚点。三样都在项目里，novel_context 每章都带。',
    how: 'judgment',
  },
]

export const FLAW_KEYS = FLAWS.map((f) => f.key)

export function flawsByLayer(layerKey) {
  return FLAWS.filter((f) => f.layer === layerKey)
}

/** how 的中文说法，面板和 guide 共用。 */
export const HOW_LABEL = {
  measured: '能查',
  proxy: '代理指标',
  quota: '配额',
  judgment: '只能人工',
}

/**
 * 阈值。
 *
 * 每个数字后面都有实测依据（本文件开头那张对照表）。改之前先想清楚：
 * 你是在为"这本书"调，还是在为"所有书"调——后者要重新量一遍人样本。
 */
export const FLAW_RULES = {
  emotionWarn: 0.8, // 每千字情绪词低于它：情绪一次都没被命名
  emotionBad: 0.15, // 几乎为零：整章没有情绪
  // 「没有一处展开」的绝对地板。**旧值是 80，那是错的**，坑记清楚：
  //   80 的来历是"人类最长段 370 / 673 字、AI 有 16/48 章不到 80"——但人类那头量的是
  //   **整本**最长段，"每章最长段"是另一个量，中间那次平移没人做。结果 80 字卡在都市网文
  //   的常态带上：插件自己的标尺是段中位 15 字、一句一段 77%、p99 段长 75、整本最长 188，
  //   照那条标尺写，一章最长段 70 上下是必然结果。实测《某长篇》10 章被它
  //   挂掉（ch3 一句一段 20%、最长段 72 字），《某长篇》48 章里 11 章也只有它。
  //   40 才是"真的没有一处展开"：不到三行，任何文体都算碎。常规判断交给下面那条相对判据。
  longestPara: 40,
  // 相对判据：本章最长段不到**这本书自己**每章最长段中位的这个倍数，就算这一章没有展开。
  // 为什么非得相对：同一句"最长段 70 字"，在段长中位 15 的都市爽文里正常，在能撑到 300 字的
  // 正剧里就是事故。绝对阈值只能在两个极端里选一个去误报。
  // 0.7 是在书库 6 本有正文的书上量的（口径：逐章 para.max，共 103 章）：旧判据 <80 命中 60 章，
  // 0.7 命中 5 章（某长篇 4/50、某长篇 1/40），5 章都是各自书里最长段最短的
  // 那几章。再往低（0.6）就一章都报不出来，往高（0.8）开始回到"把常态当缺陷"的老路。
  longestParaVsBook: 0.7,
  // 少于这么多章，就不谈"本书每章最长段中位"——5 章的中位数就是中间那一章，
  // 拿它当尺子会把后面每一章都判成异常（和 ticThreshold 的 5 章门槛同一个理由）。
  longestParaBookMin: 5,
  rhythmBook: 4, // 全书段均句数低于它 → 书级报一次"节奏偏碎"（不逐章骂）
  // 一句一段占比：阈值照抄 dsh-novel-forge 的两组标定（正常本 49 章 max 0.405、
  // 碎句本 40 章 p90 0.448），取 0.45。他们试过 0.35：碎句本 20/40 触发，
  // 隔章就报，会挤掉同预算里的其他告警。我这边实测人类 0.00–0.20、书库 0.24–0.63。
  // 它现在只管"占比"这一件事，不再和段长合在同一条 finding 里——合在一起的时候，
  // 标题写的是 45%，实际命中的多半是段长（见 FLAW_RULES.longestPara）。
  oneSentenceRatio: 0.45,
  plasticHits: 1, // 塑料细节命中几处才报
  repeatChapters: 3, // 同一个风格词跨了几章算复读
  ticPerK: 12, // 每千字套话上限（和 novel_audit 的 flavorDensity 同一个口径）
  singleTicPerK: 3, // 单个词每千字上限（微微/淡淡/缓缓 超过 3 个就是 AI 特征）
  singleTicMinHits: 2, // 同时要求绝对出现次数——密度制在短样本上会失真
}

/**
 * 套话阈值：绝对地板 + 相对这本书自己。
 *
 * 为什么必须只算一次：这个数有两条读法——`novel_audit` 的 findings 和
 * `focus=flaws` 的五层表。各算各的，就会出现同一本书一处说"0 章有问题"、
 * 另一处说"15 章有问题"。作者的第一反应不是查稿子，是不再信任任何一条。
 *
 * 为什么不能用绝对数：实测量过两头——模型自己写的书套话密度常年 0–1‰，
 * 绝对阈值 12 一次都不触发（这道检查等于不存在）；人类网文常态到 8‰，
 * 绝对阈值 12 又会误报一成。所以只在"同时超过绝对地板和本书常态的 2 倍"时才算异常章。
 * 少于 5 章不谈"本书常态"：中位数在 3 章上就是中间那一章，没有统计意义。
 */
export function ticThreshold(densities, base = FLAW_RULES.ticPerK) {
  const ds = (Array.isArray(densities) ? densities : []).filter((d) => Number.isFinite(d)).sort((a, b) => a - b)
  const median = ds.length ? ds[Math.floor(ds.length / 2)] : 0
  const dynamic = ds.length >= 5
  const maxD = ds.length ? ds[ds.length - 1] : 0
  // 「本书常态」只有当常态本身还算正常、而且这个尺子量得出来时才有意义。两种情况退化：
  //   1) 常态本身已经高过两倍地板（整本都是问题，"超过常态 2 倍"永远为假）；
  //   2) 全书最大值都没到「常态 2 倍」——尺子举得比所有章都高，检查静默失效。
  // 第二种以前漏了：一本均匀落在 13–24‰ 的书，floor=2×median 谁都够不着，
  // 检查明明开着却一次不响，文案还写着"超过常态 2 倍"。
  const degenerate = dynamic && (median > base * 2 || maxD <= median * 2)
  const floor = dynamic && !degenerate ? Math.max(base, median * 2) : base
  return { median, dynamic, degenerate, floor, base, hit: (d) => d > floor }
}

/**
 * 一章的五层度量。纯数字，不做判断——判断在 flawProfile 里。
 *
 * whitelist 是本书的文风白名单：扫描前等长掩掉，字数与行号不变。
 */
export function chapterFlaws(text, opts = {}) {
  const rules = { ...FLAW_RULES, ...(opts.rules || {}) }
  const raw = String(text || '')
  const masked = Array.isArray(opts.whitelist) && opts.whitelist.length ? maskWhitelist(raw, opts.whitelist) : raw
  const words = countWords(raw)
  const emotion = emotionStats(masked)
  const para = paragraphStats(masked)
  const rhythm = paragraphRhythm(masked)
  const oneSentence = oneSentenceProfile(masked)
  const tic = topTicDensity(masked, { minHits: rules.singleTicMinHits })
  const plastic = scanPlasticity(masked)
  const dialog = dialogueStats(masked)
  const flavor = scanAiFlavor(masked)
  const sents = sentenceStats(masked)
  return {
    words,
    masked: masked !== raw,
    emotion,
    para,
    rhythm,
    oneSentence,
    tic,
    plastic,
    dialog,
    flavor,
    sents,
    rules,
    hits: {
      emotion: emotion.perK < rules.emotionWarn,
      emotionBare: emotion.perK < rules.emotionBad,
      // 这里只放**绝对地板**：一章最长段不到 40 字，任何文体都算碎。
      // 相对本书那一半要看书级分布，逐章算不出来，在 flawProfile 里由 flatPaceThreshold 叠上去。
      // 之所以不在这里就算完：chapterFlaws 是逐章纯函数（novel_write 的门禁也调它），
      // 塞进书级状态就没法单独判一章了。
      flatPace: para.n >= 5 && para.max < rules.longestPara,
      // 节拍器：一句一段的占比超过阈值。判据用的是 forge 标定过的口径，
      // 比我原来那个「段均句<3 且单句段≥40%」更不容易被长短段抵消。
      metronome: oneSentence.status === 'ok' && oneSentence.ratio >= rules.oneSentenceRatio,
      plastic: plastic.plastic >= rules.plasticHits,
      wording: tic.count >= rules.singleTicMinHits && tic.perK > rules.singleTicPerK,
    },
  }
}

/**
 * 「没有一处展开」的尺子：绝对地板 + 相对这本书自己。
 *
 * 为什么要两条腿：绝对阈值是在两个极端里选一个去误报。80 字卡在都市网文的常态带上
 * （段中位 15、一句一段 77% 的书，一章最长段 70 上下是必然），40 字又只抓得到极端情形。
 * 所以常规判断交给相对判据：这一章最长的一段，连这本书**典型章**的 70% 都不到，
 * 才叫"这一章没有一处慢下来"。绝对地板只兜底——不足 5 章的书比不出常态，就只用它。
 *
 * 和 ticThreshold 同一个口径（绝对地板 + 相对本书），也同一个门槛（5 章）：
 * 两处各用一套门槛，同一本书会在两张表里报出不同章数，作者第一反应是不再信任任何一条。
 *
 * 返回的 threshold 只会 ≥ base：相对判据可以把尺子举高，不会把地板降低——
 * 一本通篇 30 字封顶的书不该因为"本书常态就是这样"就整本免检。
 */
export function flatPaceThreshold(chapters, opts = {}) {
  const R = { ...FLAW_RULES, ...(opts.rules || {}) }
  const maxes = (Array.isArray(chapters) ? chapters : [])
    .map((c) => (c && c.f && c.f.para ? c.f.para.max : NaN))
    .filter((x) => Number.isFinite(x) && x > 0)
  const bookMax = median(maxes)
  const dynamic = maxes.length >= R.longestParaBookMin
  const threshold = dynamic ? Math.max(R.longestPara, bookMax * R.longestParaVsBook) : R.longestPara
  // 段数太少的章（< 5 段）算不出"最长段"有没有代表性，和 chapterFlaws 里的门槛对齐
  const hit = (f) => Boolean(f && f.para && f.para.n >= 5 && f.para.max < threshold)
  return {
    n: maxes.length,
    bookMax, // 本书每章最长段的中位：文案里要把它亮出来，否则读者不知道尺子在哪
    dynamic,
    threshold,
    base: R.longestPara,
    factor: R.longestParaVsBook,
    hit,
  }
}

/**
 * 全书汇总：五层各自命中多少。
 *
 * 入参：
 *   chapters  [{ no, title, f: chapterFlaws(...) }]
 *   extra     { repeat: repeatTics(...), driftScore, ledgerConflicts }
 */
export function flawProfile(chapters, extra = {}) {
  const R = { ...FLAW_RULES, ...(extra.rules || {}) }
  const usable = chapters.filter((c) => c.f && c.f.words >= 200)
  const n = usable.length

  const pick = (test) => usable.filter((c) => test(c.f)).map((c) => c)
  const emotion = pick((f) => f.hits.emotion)
  // 情绪真空的 bad 判据用**整本平均**，不用逐章。
  // 逐章卡 0.15‰ 在人类小说上误报 23%（作家丙《某长篇》）到 97%（三国演义）——
  // 而且和插件自己「把心理压成身体动作」的硬约束互相矛盾：照那条写，每章必然 0‰。
  // 逐章清单仍然列在 items 里给人看，只是不把整条检查打成 bad。audit.js 读的是同一个数。
  const emotionAvg = n ? usable.reduce((s, c) => s + c.f.emotion.perK, 0) / n : 0
  const emotionBare = pick((f) => f.hits.emotionBare)
  // 节奏是两件事，判据不同，分开算。
  // 旧版把它们并成 `metronome || flatPace` 一条，标题写"一句一段超过 45%"，
  // 实际命中的大多数是"最长段 < 80 字"——读者看到一句一段 20% 的章被挂在 45% 的标题下，
  // 只会得出一个结论：这个体检坏了。（《某长篇》10 章全是这么来的。）
  const metroRows = pick((f) => f.hits.metronome)
  const bookRatio = median(usable.map((c) => c.f.oneSentence.ratio))
  const flatCut = flatPaceThreshold(usable, { rules: R })
  const flatRows = usable.filter((c) => flatCut.hit(c.f))
  const plastic = pick((f) => f.hits.plastic)
  const wording = pick((f) => f.hits.wording)
  // 套话阈值走共享函数：这里和 novel_audit 的 findings 必须是同一个数，
  // 否则同一本书在两张表里报出不同的章数（见 ticThreshold 的注释）。
  const ticCut = ticThreshold(usable.map((c) => c.f.flavor.density), R.ticPerK)
  const dense = usable.filter((c) => ticCut.hit(c.f.flavor.density))
  const repeat = (extra.repeat || []).slice(0, 8)

  const checks = {
    tic: {
      key: 'tic',
      flaw: 'ticWords',
      label: '套话与大词',
      // 和 novel_audit 的 severe 判据一致：有章超过两倍地板就是 bad，不是 warn。
      level: dense.some((c) => c.f.flavor.density > R.ticPerK * 2) ? 'bad' : 'warn',
      rows: dense,
      bad: [],
      detail:
        n > 0
          ? ticCut.degenerate
            ? `${dense.length}/${n} 章每千字套话超过 ${R.ticPerK}——这本书的套话常态本身就有 ${ticCut.median.toFixed(1)}‰，高过两倍地板，"超过常态"这把尺子在这里失效，退回绝对线；全书最高 ${Math.max(...usable.map((c) => c.f.flavor.density), 0).toFixed(1)}‰`
            : ticCut.dynamic
              ? `${dense.length}/${n} 章的套话密度超过本书常态的 2 倍（中位 ${ticCut.median.toFixed(1)}‰ → 阈值 ${ticCut.floor.toFixed(1)}‰）；全书最高 ${Math.max(...usable.map((c) => c.f.flavor.density), 0).toFixed(1)}‰`
              : `${dense.length}/${n} 章每千字套话超过 ${R.ticPerK}（不足 5 章，还算不出本书常态）；全书最高 ${Math.max(...usable.map((c) => c.f.flavor.density), 0).toFixed(1)}‰`
          : '还没有正文',
      items: dense
        .sort((a, b) => b.f.flavor.density - a.f.flavor.density)
        .slice(0, 8)
        .map((c) => `第${c.no}章 ${c.title}：${c.f.flavor.density.toFixed(1)}‰｜${c.f.flavor.top.slice(0, 3).map((x) => `${x.word}×${x.n}`).join('、')}`),
    },
    wording: {
      key: 'wording',
      flaw: 'ticWords',
      label: '单词超载',
      level: 'warn',
      rows: wording,
      bad: [],
      detail: n > 0 ? `${wording.length}/${n} 章有单个风格词超过 ${R.singleTicPerK}‰（每千字 ${R.singleTicPerK} 个）` : '还没有正文',
      items: wording
        .sort((a, b) => b.f.tic.perK - a.f.tic.perK)
        .slice(0, 8)
        .map((c) => `第${c.no}章 ${c.title}：${c.f.tic.word}×${c.f.tic.count}（${c.f.tic.perK.toFixed(1)}‰）`),
    },
    emotion: {
      key: 'emotion',
      flaw: 'emotionless',
      label: '情绪真空',
      // 同上：proxy 不出 bad。整本平均低于门槛也只记 warn。
      level: emotionAvg < R.emotionBad ? 'warn' : 'info',
      rows: emotion,
      bad: emotionBare,
      detail:
        n > 0
          ? `${emotion.length}/${n} 章每千字情绪词低于 ${R.emotionWarn}，全书平均 ${emotionAvg.toFixed(2)}‰${emotionAvg < R.emotionBad ? `（低于 ${R.emotionBad}‰：整本几乎不给情绪命名）` : ''}${emotionBare.length ? `；${emotionBare.length} 章几乎为零` : ''}。这是代理指标，最高只到 warn——人类下限 0.91‰、AI 中位 0.36‰、《三国演义》0.12‰，量的是文体不是好坏。`
          : '还没有正文',
      items: emotion
        .slice(0, 8)
        .map((c) => `第${c.no}章 ${c.title}：${c.f.emotion.perK.toFixed(2)}‰（${c.f.emotion.total} 处 / ${c.f.emotion.distinct} 种）`),
    },
    metronome: {
      key: 'metronome',
      flaw: 'flatPace',
      // 标题只说占比：这一条判的就是占比，别的什么都不判。
      label: '一句一段偏多',
      level: 'info',
      rows: metroRows,
      bad: [],
      detail:
        n > 0
          ? `${metroRows.length}/${n} 章一句一段占比超过 ${Math.round(R.oneSentenceRatio * 100)}%（整段只含一个句末标点才算）；全书中位 ${Math.round(bookRatio * 100)}%（人类小说 0–20%）${
              bookRatio >= R.oneSentenceRatio
                ? '。**本书中位就已经在线以上**：这是整本的排版选择，不是某一章的问题——都市题材的标尺本来就是一句一段 77%（novel_guide topic=都市文笔），照那条写这本书永远在线上。这时候别逐章合并段落，要查的是叙述段是不是也被切成了鼓点。'
                : ''
            }`
          : '还没有正文',
      items: metroRows
        .slice(0, 8)
        .map(
          (c) =>
            `第${c.no}章 ${c.title}：一句一段 ${Math.round(c.f.oneSentence.ratio * 100)}%（${c.f.oneSentence.hits}/${c.f.oneSentence.paragraphs} 段），段均 ${c.f.rhythm.mean.toFixed(2)} 句`,
        ),
    },
    flatPace: {
      key: 'flatPace',
      flaw: 'flatPace',
      // 和上面那条是**两条判据**，不是同一条的两个说法：
      // 一句一段只占 20% 的章照样可能整章最长段只有 70 字——那不是碎，是平。
      label: '没有一处展开',
      level: 'info',
      rows: flatRows,
      bad: [],
      detail:
        n > 0
          ? flatCut.dynamic
            ? `${flatRows.length}/${n} 章全章最长的一段不到 ${Math.round(flatCut.threshold)} 字（本书每章最长段中位 ${Math.round(flatCut.bookMax)} 字 × ${flatCut.factor}，地板 ${flatCut.base} 字）。这一条量的是"有没有一处肯停下来"，和一句一段占比互不替代。`
            : `${flatRows.length}/${n} 章全章最长的一段不到 ${flatCut.base} 字（只有 ${n} 章，比不出本书常态，只用绝对地板）。这一条量的是"有没有一处肯停下来"，和一句一段占比互不替代。`
          : '还没有正文',
      items: flatRows
        .slice(0, 8)
        .map(
          (c) =>
            `第${c.no}章 ${c.title}：最长段 ${c.f.para.max} 字（段均 ${c.f.para.mean.toFixed(1)} 字 / ${c.f.para.n} 段），一句一段 ${Math.round(c.f.oneSentence.ratio * 100)}%`,
        ),
    },
    plastic: {
      key: 'plastic',
      flaw: 'plastic',
      label: '塑料细节',
      level: 'info',
      rows: plastic,
      bad: [],
      detail: n > 0 ? `${plastic.length}/${n} 章出现标准化描写` : '还没有正文',
      items: plastic
        .slice(0, 8)
        .map((c) => `第${c.no}章 ${c.title}：${c.f.plastic.plasticHits.map(([w, k]) => `${w}×${k}`).join('、')}`),
    },
    repeat: {
      key: 'repeat',
      flaw: 'repeat',
      label: '复读',
      level: 'info',
      rows: repeat,
      bad: [],
      detail: repeat.length ? `${repeat.length} 个风格词跨了 ${R.repeatChapters} 章以上` : '没有跨章复读的风格词',
      items: repeat.map((r) => `${r.word} × ${r.count}，覆盖 ${r.chapters.length} 章（${r.chapters.slice(0, 8).join('/')}${r.chapters.length > 8 ? '…' : ''}）`),
    },
  }

  const drift = extra.driftScore
  checks.drift = {
    key: 'drift',
    flaw: 'drift',
    label: '风格漂移',
    level: drift && drift.level && drift.level.level !== 'ok' ? 'warn' : 'info',
    rows: drift && drift.level && drift.level.level !== 'ok' ? [drift] : [],
    bad: [],
    detail: drift
      ? `${drift.level ? drift.level.label : '—'}（超出基线 ${Math.round(drift.excess || 0)} 分）`
      : '这一卷还没绑定章卡，或者只有一章有正文——比不出漂移',
    items: drift && drift.level && drift.level.level !== 'ok' ? [`第${drift.card.no}章 ${drift.card.title}：${drift.score} 分`] : [],
  }

  // 善忘这一项永远列出来：没冲突也要让读者看到"查过了"，否则看起来像没查。
  const ledger = extra.ledgerConflicts || []
  // info 级的台账记录（比如"这几章是回叙"）不算冲突，别把整条检查顶成 warn。
  const ledgerReal = ledger.filter((c) => c.level !== 'info')
  checks.forget = {
    key: 'forget',
    flaw: 'forget',
    label: '善忘（台账冲突）',
    level: ledger.some((c) => c.level === 'bad') ? 'bad' : ledger.some((c) => c.level === 'warn') ? 'warn' : 'info',
    rows: ledgerReal,
    bad: ledger.filter((c) => c.level === 'bad'),
    detail: ledgerReal.length
      ? `${ledgerReal.length} 条可判定冲突${ledger.length > ledgerReal.length ? `（另有 ${ledger.length - ledgerReal.length} 条回叙等提示，不算冲突）` : ''}`
      : '四张台账之间没有可判定冲突',
    items: ledger.slice(0, 8).map((c) => `${c.title}：${c.items.length} 条`),
  }

  const layerOf = {
    language: ['tic', 'wording'],
    // 叙事层现在有三项：一句一段、没有一处展开、塑料细节。拆开算之后 measured 从 2 变 3，
    // 层的百分比跟着变——这是对的，两项合并时那个分母本来就算少了。
    narrative: ['metronome', 'flatPace', 'plastic'],
    character: ['emotion'],
    longform: ['repeat', 'forget', 'drift'],
    root: [],
  }

  const layers = LAYERS.map((layer) => {
    const keys = layerOf[layer.key] || []
    const measured = keys.map((k) => checks[k]).filter(Boolean)
    const fired = measured.filter((c) => c.rows.length)
    // 层的 bad 只看每个检查自己的 level，不看 bad 数组有几条。
    // 两套判据会当场打架：情绪真空的 level 已经按"整本平均"降到 warn，
    // 层却因为"9 章几乎为零"的清单非空而报 bad——同一张表里两个结论。
    const bad = measured.filter((c) => c.level === 'bad')
    const listed = flawsByLayer(layer.key)
    const measurable = listed.filter((f) => f.how === 'measured' || f.how === 'proxy')
    return {
      ...layer,
      measured,
      flaws: listed,
      measurable: measurable.length,
      fired: fired.length,
      bad: bad.length,
      score: measured.length ? Math.round((fired.length / measured.length) * 100) : null,
      level: !measured.length ? 'none' : bad.length ? 'bad' : fired.length ? 'warn' : 'ok',
      note:
        layer.key === 'language'
          ? '这一层能查的只有词（套话密度、单词超载），句式那三条实测都不分离（句长 cv 反而是 AI 更高）——所以其余靠禁令和人工。'
          : layer.key === 'root'
            ? '成因层没有检测器——它只能靠配额对抗，不能靠检查消除。'
            : '',
    }
  })

  const totals = {
    chapters: n,
    measured: layers.reduce((s, l) => s + l.measured.length, 0),
    fired: layers.reduce((s, l) => s + l.fired, 0),
    unmeasurable: FLAWS.filter((f) => f.how === 'judgment').length,
    quota: FLAWS.filter((f) => f.how === 'quota').length,
  }
  return { layers, checks, totals }
}

/** 反平均配额：层五唯一能落地的东西，进上下文硬约束。 */
export function renderQuotas() {
  return [
    '三个具体物：钱数、尺寸、牌子、地名、型号——编不出来的那种',
    '一次错误判断：有人凭错的信息做了决定，这一章不纠正',
    '一处不解释：人物做了个举动，不给原因',
    '一次答非所问，或者一句没说完的话',
    '一段八十个字以上、不推进情节的停留',
  ]
}

/** 上下文包里的紧凑一行（每章都带）。 */
export function renderQuotasCompact() {
  return renderQuotas().join('；')
}

/** 面板/guide 用的五层表。 */
export function renderFlawTable() {
  const rows = ['| 层 | 条目 | 怎么处理 |', '| --- | --- | --- |']
  for (const layer of LAYERS) {
    const list = flawsByLayer(layer.key)
    if (!list.length) continue
    for (const f of list) {
      const how = HOW_LABEL[f.how] || f.how
      const tag = f.how === 'measured' ? `**${how}**` : how
      rows.push(`| ${layer.no} | ${f.label} | ${tag} |`)
    }
  }
  return rows.join('\n')
}

/** novel_audit 的渲染。 */
export function renderFlaws(project, profile) {
  const icon = { bad: '✗', warn: '!', info: '·' }
  const out = [`# 《${project.title}》五层偏差`, '']
  const t = profile.totals
  out.push(
    `- 有正文 ${t.chapters} 章；${t.measured} 项检查里 ${t.fired} 项命中；另有 ${t.unmeasurable} 条只能人工、${t.quota} 条改成配额`,
  )
  out.push('')
  for (const layer of profile.layers) {
    const head =
      layer.score == null
        ? `## ${layer.no}、${layer.label}（无检测器）`
        : `## ${layer.no}、${layer.label}（${layer.fired}/${layer.measured.length} 项命中）`
    out.push(head)
    out.push('')
    if (layer.note) out.push(`> ${layer.note}`, '')
    for (const check of layer.measured) {
      const mark = check.rows.length ? icon[check.level] || '!' : '·'
      out.push(`${mark} **${check.label}**：${check.detail}`)
      for (const item of check.items.slice(0, 6)) out.push(`  - ${item}`)
    }
    if (layer.measured.length) out.push('')
    const listed = layer.flaws.filter((f) => f.how === 'judgment' || f.how === 'quota')
    if (listed.length) {
      out.push('查不了的（别指望体检，只能照做）：')
      for (const f of listed) out.push(`- **${f.label}**（${HOW_LABEL[f.how]}）：${f.fix}`)
      out.push('')
    }
  }
  out.push('## 反平均配额（每章五条）')
  out.push('')
  for (const line of renderQuotas()) out.push(`- ${line}`)
  out.push('')
  out.push('> 这五条不是建议，是对抗"概率收敛"的唯一办法：模型会输出统计上最可能的那个词，')
  out.push('> 你只能靠"每章必须放进三个编不出来的具体物"把平均值顶开。')
  return out.join('\n')
}
