/**
 * 写法禁令：给模型的负面约束清单。
 *
 * 为什么单独一层而不是散在提示词里：这份东西要同时供三处使用——
 *   1. novel_context 的硬约束（每一章都会带上）
 *   2. novel_guide 的 anti-ai / flaws 主题（人读的完整版）
 *   3. novel_audit 的句式检测（可判定那部分）
 * 三处各写一份必然漂，所以清单只在这里定义一次，别处引用。
 *
 * 每一条都必须是"可判定"或"可执行"的：
 *   - 可判定的（不是…而是…、过渡词、段末升华、塑料细节）→ lib/text.js 里有对应词表/正则，体检会报；
 *   - 可执行的（让人物说废话、写身体动作、把情绪换成动作）→ 写进硬约束，让模型每一章都看得见。
 *
 * 「反平均配额」（每章必须放进去三个具体物、一次错误判断……）不在这里，
 * 在 lib/flaws.js 的 renderQuotas()：那一组是**正向要求**，和这些"不许"分开写，
 * 否则模型只会看到一串"别这样"，然后什么也不敢写。
 */

/** 逐条禁令。concise 版给上下文包（省预算），full 版给 guide（讲清楚为什么）。 */
export const STYLE_BANS = [
  {
    key: 'notAbutB',
    layer: 'language',
    concise: '不许「不是…而是…」「不是A。是B」——一句话劈两半，先否定再立论',
    full: '否定式定义癖：几乎所有 DeepSeek 写的文章都有「这不是 A，而是 B」。它看起来像洞察，其实是把一句判断拆成两句。改法：直接说 B，或者给出 A 和 B 的具体差别（花了多少钱、差了几天）。',
    checkable: true,
  },
  {
    key: 'notOnly',
    layer: 'language',
    concise: '不许「不仅…而且…更」「既是…也是…还是」三段递进',
    full: '三段递进强迫症：三个分句层层加码，读起来像朗诵稿。中文小说里，两件事就是两件事，不用凑第三个"更"。',
    checkable: true,
  },
  {
    key: 'connectors',
    layer: 'language',
    concise: '不许过渡词：首先／其次／与此同时／值得注意的是／不难发现／换句话说',
    full: '过渡词堆砌：这些词是文章的路标，小说的骨架不该露出来。删掉之后段落自然衔接，接不上说明本来就该分段。',
    checkable: true,
  },
  {
    key: 'hedges',
    layer: 'language',
    concise: '不许「其实／本质上／说到底／归根结底」伪造洞察感',
    full: '伪洞察四件套。这四个词不携带任何信息，只负责让人觉得"作者想到了深处"。删掉它们，句子不会变弱，只会变清楚。',
    checkable: true,
  },
  {
    key: 'upgrade',
    layer: 'language',
    concise: '不许段末升华：「这告诉我们…」「仿佛在诉说着什么」「而这一切…」',
    full: '每段都升华：讲完一件小事，必接一句"这告诉我们……"。这是替读者激动。删掉段末最后一句，读一遍——还成立就永久删掉。',
    checkable: true,
  },
  {
    key: 'goldenLine',
    layer: 'language',
    concise: '不许每段都收在金句上；不许首尾同构（开头给结论，结尾换个说法再说一遍）',
    full: '段末金句 + 首尾同构：常见形态是四字对四字（"既要脚踏实地，也要仰望星空"）。小说里金句是稀缺品——一千字里超过两句，就一句都不值钱了。',
    checkable: false,
  },
  {
    key: 'explain',
    layer: 'language',
    concise: '不许解释读者：不写「这说明／也就是说／换句话说」，不在段末补「他明白了／他这才懂」——读者已经懂了',
    full: '解释过度：一个"他不敢进门"的意思，被五六句话反复解释情绪、铺垫原因。人物被当成看不懂的人，读起来累，张力也被消解掉。判断标准是硬的：把每段最后一句删掉，还成立就永久删掉。这一条机器测不出来（人类小说里的"心中/明白"密度一样高），只能靠手感。',
    checkable: false,
  },
  {
    key: 'plastic',
    layer: 'narrative',
    concise: '不许塑料细节：心脏狂跳／空气凝固／伸手不见五指／头皮发麻／瞳孔一缩——换成只有这个人会做的一个动作',
    full: '标准化细节：写害怕就是心脏狂跳，写黑暗就是伸手不见五指，写紧张就是空气凝固。这些词没有画面，也没有个性，是"塑料味"的主要来源。词表在 lib/text.js 的 PLASTIC，体检会报，命中就是命中。',
    checkable: true,
  },
  {
    key: 'abstract',
    layer: 'character',
    concise: '心理不许用抽象词（复杂的情感、五味杂陈），写身体动作和视线落点',
    full: '情绪说明书化：不写"她手抖"，写"她内心充满复杂的情感"。这是最典型的一条 AI 味。改法固定：把情绪换成三个具体的东西——手上的动作、视线落在哪、说错的一个字。',
    checkable: false,
  },
  {
    key: 'waste',
    layer: 'character',
    concise: '人物至少说一句废话、一次错话、半句没说完的话',
    full: '人物一开口就是金句、没有人说废话说错话——这是小说里最刺眼的 AI 味。真人说话会跑题、会重复、会答非所问。让至少一个人物浪费一句话，这章会立刻活过来。',
    checkable: false,
  },
]

/** 上下文包用的那几行（紧凑，每章都带）。 */
export function renderBansCompact() {
  return STYLE_BANS.map((b) => b.concise).join('；')
}

/** guide 用的完整版（带为什么）。 */
export function renderBansFull() {
  return STYLE_BANS.map((b, i) => `${i + 1}. **${b.concise}**\n   ${b.full}`).join('\n\n')
}

/** 可判定的那几条的 key，给体检对账用。 */
export const CHECKABLE_BANS = STYLE_BANS.filter((b) => b.checkable).map((b) => b.key)

/** 按层挑（guide 的 flaws 主题用）。 */
export function bansByLayer(layer) {
  return STYLE_BANS.filter((b) => b.layer === layer)
}
