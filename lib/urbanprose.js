/**
 * 都市文笔：从《某长篇》1225 个章头 / 2,200,682 汉字里扒出来的**排版级**笔法。
 *
 * 和 bizwar.js 的分工：
 *   bizwar.js 管"这一章该发生什么"（爽点八拍、商战动作、推进刻度）；
 *   这个文件管"句子怎么落在纸上"（段落怎么切、台词怎么排、钱怎么写、地名怎么起）。
 *   两份可以分开用：不写商战也能用这份；不写爽点也能用这份。
 *
 * 口径：
 *   【量】= 全文跑出来的数字，脚本在 _scratch/uc/；
 *   【原文】= 书里逐字引的，后面跟**书内印刷章号**（第 X 章），可以直接在源文件里搜到；
 *   【判】= 我的判断。
 *
 * 章号说明：书里有 21 个章标题在「第」和数字之间带空格（`第 4章`），另有重号与跳号，所以"印刷章号"不等于顺序位置。
 * 本文件一律用印刷章号 + 章名，保证可查。
 *
 * 手册见 docs/都市文笔.md。
 */

const pct = (v) => `${Math.round(v * 100)}%`

/**
 * 排版级标尺。【量】全 1225 个章头 / 110,925 段。
 * 这一栏之所以能当"笔法"，是因为它是可数的、和内容无关的东西。
 */
export const PROSE_METRICS = [
  { key: 'segPerChapter', label: '段/章', mid: 90.6, note: '按 1225 章头切是 90.6，按 1204 章切是 92.1。' },
  { key: 'paraMedian', label: '段长中位', mid: 15, unit: '字', note: 'p10=3 / p25=7 / p50=15 / p75=29 / p90=43 / p99=75 / 最长 188。' },
  { key: 'paraShort', label: '≤5 字的段', mid: 0.205, note: '每五段就有一段不到六个字。这些段不承载信息，只承载节拍。' },
  { key: 'paraLong', label: '≥60 字的段', mid: 0.029, note: '长段几乎不存在。全书 ≥90 字的段只有 472 个（0.43%）。' },
  { key: 'oneSent', label: '一句一段', mid: 0.77, note: '口径：整段只含一个句末标点（。！？…）。' },
  { key: 'pureQuote', label: '纯台词段', mid: 0.346, note: '整段就是一句台词，没有任何标签。' },
  { key: 'quoteParas', label: '含引号的段', mid: 0.492, note: '一半段落里有台词。' },
  { key: 'noTag', label: '无标签台词占含引号段', mid: 0.702, note: '70% 的台词段不写"他说"。' },
  { key: 'tagged', label: '标签紧贴引号', mid: 0.004, note: '只有 0.4%——"说道：""道："这种写法在本书里几乎不存在。' },
  { key: 'openQuote', label: '段落以引号开头', mid: 0.402, note: '四成段落第一笔就是台词。' },
  { key: 'chOpenQuote', label: '章首是台词段', mid: 0.327, note: '' },
  { key: 'chEndQuote', label: '章末落在台词', mid: 0.509, note: '按 1225 章头切；另一口径（只看末段是否以引号收）是 50.9%。' },
  { key: 'linePerChapter', label: '台词条数/章', mid: 47.9, note: '全文 58,621 条。' },
  { key: 'lineMedian', label: '台词长度中位', mid: 9, unit: '字', note: 'p10=2 / p25=4 / p50=9 / p75=17 / p90=31 / p99=64；≤4 字占 28.1%，≤10 字占 55.7%，≥40 字只 5.6%。' },
  { key: 'lineExclaim', label: '台词以感叹号收尾', mid: 0.472, note: '句号 30.6% / 问号 13.0% / 省略 2.3% / 无标点 7.0%。' },
  { key: 'exclaim', label: '感叹号', mid: 35.8, unit: '‰', note: '普通网文 5–7.4‰，作家丙 0–0.4‰。' },
  { key: 'bangBang', label: '「！！」连用', mid: 63.8, unit: '次/万字', note: '14,036 处。另有「？！」12.7/万字、三连「！！！」604 处。' },
  { key: 'semicolon', label: '分号', mid: 0.1, unit: '‰', note: '全书只有 12 个。都市爽文不分号。' },
  { key: 'arabic', label: '阿拉伯数字', mid: 101.8, unit: '处/万字', note: '汉字数字串只有 6.3/万字——差 16 倍。' },
  { key: 'withUnit', label: '数字＋单位', mid: 52.3, unit: '处/万字', note: '' },
]

/** 笔法。每条给一句可执行的做法 + 一条原文。 */
export const PROSE_MOVES = [
  { id: 'city-two-lines', name: '地名和时间各占一行', do: '开场把"哪儿"和"什么时候"拆成两个独立段落，各不超过 8 字，不加动词', quote: '「江城大学。」「宣讲会。」', ch: '第1章', why: '读者不用读完一句话就知道在哪；视线两次落地，手机一屏能装六七段。' },
  { id: 'quote-first', name: '章首第一句直接甩台词', do: '第一章第一行就是引号里的话，不交代说话人，第二段再补场面', quote: '「“退钱！”」', ch: '第727章', why: '这一半 612 章里 185 章这么开（30.2%）。先给声音再给画面，跳过最容易掉读者的交代段。' },
  { id: 'one-line-beat', name: '情绪最满的那句单独成段', do: '把最满的一句切出来独占一段，前后各留一个不超过 12 字的短段', quote: '「我的第二段人生！开始了！！」', ch: '第832章', why: '段中位 15 字，读者的滑动节奏本来就是两三行一顿；一句一段等于给重音记号。' },
  { id: 'ask-for-number', name: '谈钱先让对方自报', do: '不写"我出多少"，写"对方报数 → 主角皱眉 → 主角抬价"三步', quote: '「你自己报个数。」→「三百块？打发光我呢？！一万够不够？！」', ch: '第1章', why: '省掉"我凭什么给高薪"的说明段，把定薪演成一次羞辱加一次抬价。' },
  { id: 'split-raise', name: '涨薪拆成三条能对上的开支', do: '不写总包，写三条用途，每条给同一个数，让读者自己加', quote: '「加一千：房租、孩子的学费、给老人的药钱。」', ch: '第1章', why: '钱被翻译成学费/养老/爱好，情绪跟着算术走，读者提前接受那个总数。' },
  { id: 'big-number-thrice', name: '过亿的钱写三遍', do: '乘式（看结构）→ 一串零（看体量）→ 中文读法（看标题）', quote: '「3000×600000+2000×1800000×5=」「18000000000。」「180亿。」', ch: '第326章', why: '读者第二天能跟人复述"一天 180 亿"；只写阿拉伯数字记不住，只写中文没有体量。' },
  { id: 'unit-price-first', name: '写钱先给单价再给总数', do: '口语一律"块钱"，书面用"万元"，别写"约""左右"', quote: '「一盒12包，算下来一包10块钱」', ch: '第51章', why: '单价能被读者验，总数只靠信任。全书「块钱」279 次、「万块」32 次、「万元」40 次——口语和书面两套，不混。' },
  { id: 'small-guy-margin', name: '大动作落到小卖部的毛利上', do: '写完战略立刻切一个店主/店员算账，只写进价、售价、每包挣多少', quote: '「进价真只要两块？」…「一包他挣8块钱。」', ch: '第59章', why: '宏观砸盘换成 8 块钱这种可验证的尺度，读者自己得出"便宜到不正常"，不用作者说这是阴谋。' },
  { id: 'insider-short', name: '商战高潮让内行连说短判断句', do: '三到四句、每句 15 字以内、一句一个术语加一个感叹号；主角只负责提问', quote: '「这行的规矩，赢家通吃！」「赢家通吃，那就没人进场了！！」', ch: '第59章', why: '读者不懂做空也能从对偶句里读出"这人要掀自己的桌子"；术语负责可信度，感叹号负责气势。' },
  { id: 'ask-not-explain', name: '说服写成"提问—不可能—再提问"', do: '主角只递问题，用对方的"不可能"当转折，再补一句两字指令', quote: '「怎么让他们自己也退出去？」「不可能！」「想想。」', ch: '第59章', why: '"不可能"三个字替读者说出怀疑，主角不辩；"想想"把压力丢回去。' },
  { id: 'boss-short', name: '老板只说 8 字以内', do: '上级台词压成动词句（要/给/做/弄死），把解释全部塞进下属的长汇报', quote: '「你要多少？」「你自己说。」', ch: '第1章', why: '等级差直接写进字数：这家书的上级台词中位 5.5 字、下级 19.5 字，差 3.5 倍。' },
  { id: 'organ-verb', name: '情绪写器官＋动词', do: '一个部位配一个动作，全书只用五个部位，不加新器官', quote: '「某甲瞳孔一缩。」', ch: '第2章', why: '省掉情绪形容词，只给可拍的镜头。全书瞳孔 268 次、嘴角 655 次、脸色 55 次——读者一套信号读所有人。' },
  { id: 'a-to-b-to-c', name: '崩坏用"由 A 变 B 再变 C"', do: '写疲劳/变脸/失控用三段式，每段一个近义词，不用"很累""崩溃"', quote: '「从开怀的笑，到应付的笑，再到嘴角挂着的假笑。」', ch: '第114章', why: '三段式自带时间流逝，一句话写完一个班次；看到第三个"笑容"读者自己补出"手已经不停了"。' },
  { id: 'heat-by-count', name: '写热度用复读和数量', do: '写火爆就写同一句话被复制多少遍，写抢购就写多少件在几分钟内被拿空', quote: '「一分钟，墙边上百个购物车全空了！」', ch: '第114章', why: '"人山人海"会被跳过，"一分钟、上百个"不会。' },
  { id: 'danmaku', name: '群众用弹幕体，不用叙述', do: '要写"全网炸了"，排六到八条【】留言，一条一句，彼此不解释', quote: '「【某集团奖学金每年10亿！！】」', ch: '第999章', why: '省掉"人们议论纷纷"，同时把互相对立的立场塞进同一屏。' },
  { id: 'third-party-verdict', name: '结论交给第三方的嘴', do: '主角干了什么，让下属、对手或路人用一句口语下判断，主角一句自评都不要', quote: '「天哪，他居然会好好说话。」', ch: '第1275章', why: '第三方的话带偏见，读者才信；主角自夸会让爽点当场塌。' },
  { id: 'number-ladder', name: '竞价/投票/增长写成阶梯', do: '一级一段，只换数字，句式一字不动', quote: '「“18万！”“19万！”“20万！”“21万！！”」', ch: '第1054章', why: '四行就是一个完整攻防回合，读者跳过动词直接读数字，速度自己起来。' },
  { id: 'panel-block', name: '数据用方框一次列完', do: '资金/人数/投诉/群聊一律用【】块，一块写完，不拆进对话', quote: '「【提示：你的排期已到明年11月23号，预计出厂。】」', ch: '第1221章', why: '口头对话说不清"公司多大了"；同时省掉过渡段。全书 2,343 块，68% 的章里有，平均 1.9 块/章。' },
  { id: 'time-stamp', name: '一行时间戳切场', do: '换场先写一行「次日。」「四天后，周五。」，另起一行再给地点或人', quote: '「四天后，周五。」', ch: '第777章', why: '这一半 612 章里 118 章用时间戳开场（19.3%）；"次日"全书 643 次。转场只提供坐标，不提供气氛。' },
  { id: 'calendar-clock', name: '可数物件当时间码', do: '跳过"半个月后"，用撕日历、数天数、货架倒计时把等待演出来', quote: '「墙上的日历一页页被撕掉。」「3号。」「4号。」「5号」', ch: '第553章', why: '等待有了画面，deadline 也压上去了；紧张感是读者自己数出来的。' },
  { id: 'detail-decimal', name: '关键道具精确到小数', do: '给到成分、克数、编号这一级，不停在"很贵"', quote: '「成色999，净重0.3克。」', ch: '第1330章', why: '0.3 克让"现金寄不了就换金箔"这个折中成立，读者替作者算成本，情绪才有落点。' },
  { id: 'call-by-role', name: '同一个人，不同人叫不同名', do: '按说话人和场合换称呼：下属叫"某总"、外国人叫"先生"、贴身助理叫"老板"', quote: '「先生！！这就是我们的老板！！」', ch: '第1275章', why: '称呼换一次，关系换一层，省掉"他在这些人心里是什么位置"的解释。' },
  { id: 'reaction-first', name: '先给反应，后给规则', do: '先写某人看见数字的生理反应（倒抽气、手抖、吞咽），下一句才解释这个数字为什么可怕', quote: '「十单挂满，倒抽一口气——一单超时，全盘超时！」', ch: '第832章', why: '读者跟着反应进场，规则变成"解释我刚看到的东西"，不是设定说明。' },
  { id: 'big-on-small', name: '大场面收在一件小事上', do: '宏大收尾前先放一个极小、可触摸的动作，最后落一句口语', quote: '「也祝你结婚，往后顺顺当当！」', ch: '第1330章', why: '万亿帝国的段落停在数据上会空，停在"快递小哥摆手说吃过了"上才有余味。' },
]

/** 写钱：这家书的三套口径。【量】括号里是全文次数。 */
export const MONEY_WRITING = [
  { scene: '口语报价', how: '阿拉伯数字 + 「万」，不带"元"', quote: '「三百块？打发光我呢？！一万够不够？！」', ch: '第1章' },
  { scene: '合同/工资', how: '用「万元」，带"元"', quote: '「工资一万，加绩效，加提成。」', ch: '第1章' },
  { scene: '日常小钱', how: '一律「块钱」（279 次；「万块」32 次）', quote: '「厂里原先的餐标是10块钱」', ch: '第10章' },
  { scene: '大额赔偿', how: '只带「万」，不带"块"', quote: '「最后赔了68万。」', ch: '第270章' },
  { scene: '集团级', how: '乘式 → 零 → 中文读法，三层', quote: '「3000×600000+2000×1800000×5=」「180亿。」', ch: '第326章' },
  { scene: '跨境', how: '外币只做一次人民币折算，之后整章都用外币原值谈', quote: '「200万美金，折下来到手1,400万。」', ch: '第888章' },
  { scene: '正版价格', how: '零售价带 .9，好记', quote: '「只要59.9万！！」', ch: '第1221章' },
]

/**
 * 起名字的规矩。【判】从四张表归纳；括号里是全文次数，说明这条规矩不是编的。
 */
export const NAME_RULES = [
  { kind: '平台与工具', rule: '用真名', why: '读者要立刻懂"在哪下单"', ex: '微信 77、抖音 63、支付宝 26、淘宝 17' },
  { kind: '对手与竞品', rule: '一律化名', why: '避免对号入座', ex: '某运动品牌 2（代耐克）、某乳业 11、某连锁店 66、某饮料 53、某零售商 107（代沃尔玛）、某酒店 120、某连锁 103' },
  { kind: '技术品牌', rule: '保真品牌、编造型号', why: '读者信品牌，不查型号', ex: '骁龙 94 次（真名）＋「骁龙1390」（编的，1 次）' },
  { kind: '外围巨头', rule: '音译人名当公司名', why: '洋人用洋名，读者不会去核公司', ex: '卡洛斯 349、摩尔根 209、埃德温 121' },
  { kind: '国名', rule: '换字', why: '降低现实指涉，也避开检索', ex: '华国 1908、米国 1517、珐国 208、意呆利 74、鹰国 61、樱花国 60、棒子国 19、兰荷 7（＝荷兰）' },
  { kind: '国内大城市', rule: '用古称/别称', why: '要"像"又不要"实"', ex: '燕京 339（首都）、航城 67、魔都 48、杭城 25、宁海 11、丽城 8、乌市 5' },
  { kind: '国内小城小镇', rule: '直接虚构', why: '没有现实包袱', ex: '白琳镇 114、横州市 40、昌南 15' },
  { kind: '真实州/市/大学/医院', rule: '照真名', why: '爽点需要"真的发生在纽约、真的在耶鲁"', ex: '加州 127、纽约 76、新墨西哥 26、耶鲁 7、霍普金斯 1、华尔街 4' },
  { kind: '外国人名', rule: '音译 3–5 字，中间加「·」', why: '一眼看出是外国人', ex: '全书「·」944 处（卡洛斯·梅森、德里克·怀特）' },
  { kind: '自家产品', rule: '双字中文名 + 数字型号', why: '便于排比和记忆', ex: '某主力产品 31、某子品牌 28、青春系列、某香水系列17' },
]

/** 对白的层级。【量】抽样实测的句长（字）。 */
export const DIALOGUE_TIERS = [
  { tier: '上级 → 下级', mid: 7.1, do: '动词开头、删主语、不给理由；要派活时第一词用对方名字', ex: '「你要多少？」「你负责把对面拿下。」' },
  { tier: '下级 → 上级', mid: 8.3, do: '先叫称谓，再补一句解释；常带停顿（「某总」「你、你好？」）', ex: '「某总什么身份，能亲自给你打电话？」' },
  { tier: '平级 / 初次交手', mid: 14.3, do: '完整主谓宾，必带数字或事实，用来抬价、试探、交换信息', ex: '「某甲！你别太过了，值不值20万，你我都清楚！」' },
]
export const DIALOGUE_NOTE = '上下级之间只差 1.2 字——这家书**不靠"上级话短"分层，靠有没有称谓、有没有解释分层**；真正的断层（6–7 字，近一倍）出现在没有上下关系的人之间。'

/** 场景开法。占比来自后半 612 章的逐章首段分类。 */
export const OPENERS = [
  { name: '动作/物件直入', share: 0.466, do: '先给一个手上正在发生的动作，人物情绪紧接着用一句台词接住，场景信息留到第三段', ex: '「打开盒子，是一沓用丝带捆好的现金。」' },
  { name: '台词直入', share: 0.302, do: '第一句给最尖的那句话，第二句才铺场', ex: '「“退钱！”」' },
  { name: '时间戳', share: 0.193, do: '时间一行、地点一行，第三行直接进人物动作', ex: '「四天后。」「米国，耶鲁大学医学院。」' },
  { name: '独白问句', share: 0.036, do: '把一个没人回答的问题摆在章首，第二句让在场人物愣住', ex: '「我的道理呢？」' },
]
export const OPENER_ANTI = '地名＋机构开头全书只有 2 章。要学就从上面四种里挑，不要从"交代地点"起手。'

/** 转场。【量】全文次数。 */
export const TRANSITIONS = [
  { how: '一行时间戳，另起一行给新地点', ex: '「四天后，周五。」→「挂着两个黑眼圈的某甲…」', n: '次日 643 次' },
  { how: '「与此同时」并列切场', ex: '「与此同时，华国各城，别墅里灯火通明。」', n: '与此同时 845 次' },
  { how: '省略号硬切，再接时间戳', ex: '「……」「次日。」', n: '独立成段的「……」1,051 处' },
  { how: '一句数据当转场', ex: '「短短三天时间。」「某连锁扩增23家店铺。」', n: '此时 733 次' },
]

/** 心理描写。【判】 */
export const INNER_MONOLOGUE = {
  perChapter: '5–10 处',
  marked: 0.05,
  note: '95% 是**单行独立成段、无引号、无"他想"**的裸独白，靠分段和问号/感叹号识别。带标记的（心里 66 / 心中 166 / 内心 33）只占 5%。',
  samples: ['「全都是问题！」（裸独白）', '「中年人心中一沉，内心苦笑。」（带标记）', '「妈的！说的太对了！！」（情绪最重的一句反而不进引号）'],
  function: '心理描写的功能不是抒情，是替读者问出下一句问题：怀疑、算账、犯懒。这家书的独白没有一句在写感受。',
}

/** 反面：这家书自己写坏的地方。学的时候绕开。 */
export const PROSE_TELLS = [
  { id: 'reaction-kit', text: '反应词复用成标点', why: '「呼——」424 次、「嘶——」82、「深吸一口气」260、「面面相觑」168、吞咽 164、嘴角 655、瞳孔 268。第2章一章内两次「瞳孔」写同一个人同一场戏。"呼——"已经从动作退化成"要转折了"的信号，读者第三次就跳过。' },
  { id: 'number-inflation', text: '钱没有中间台阶', why: '第1章的紧张感在「7000」和「1万」之间，到第326章一天营业额「180亿」——十万级的戏几乎没有。数字再大也不产生压力，只剩报数。感叹号同步通胀：平均 54 个/章，最多 170 个。' },
  { id: 'rank-drift', text: '职级与称呼不建表', why: '「董事长」全书只有 4 次，而「总裁」164、「经理」373——最高头衔几乎不出现。同一个人四种叫法（某总 2656 / 老板 1649 / 某哥 44 / 某宝 24）靠场景漂移，读者能接受，但一旦要写"谁有资格叫某哥"就答不上。' },
  { id: 'procedure-fake', text: '把国内办事手感搬到国外程序上', why: '海外店铺并购写成"现金清点＋现场打印机吐合同＋当场签字过户"（德国转让要公证，大额现金受反洗钱限制）；院士评审写成"上千人按绿/红按钮＋当场公布 58% 通过率"。数字给得很足，流程一步没对。写同类场面宁可只写"签字"和"到账"两个动作。' },
  { id: 'panel-as-crutch', text: '方框当叙事拐杖', why: '全书 2,343 块【】，出现在 68% 的章里，平均 1.9 块/章。用得好的时候是省略过渡；用多了就变成"不写场景，改贴公告"。' },
]

const NUM_RE = /[0-9０-９]/
const HAN_NUM_RE = /[零一二三四五六七八九十百千万亿]{2,}/

/**
 * 引号口径。
 *
 * 用哪种引号写台词是排版习惯，和笔法无关；但体检得先认得它，否则「」写对白的书会被判成
 * "一句台词都没有"。实测《某长篇》五章 276 对「」（64/58/37/57/60）：
 * 旧口径只认 “ 和 "，五章的 quoteParas 全是 0，于是"纯台词段 0%""以引号开头 0%"
 * "全章 0 段带台词"三条告警逐章刷满，24 条 prose 里有 15 条是这么来的——而那本书的排版其实完全合规。
 *
 * 不能直接把「」并进字符集：一个用 “” 说话的章里，「」通常是引用词语而不是台词。
 * 实测《某长篇》第 8 章那 8 处「」全是术语引用（写着「显卡不够」「代码自己会说」「移植」），
 * 取并集会把这些段算成台词段、把纯台词率的分母灌大——一种误判换成另一种。
 * 所以先判"这一章用哪个家族说话"，含引号/独引/段首/标签/章末这几条指标全按那一个家族算，
 * 免得同一章里"含引号"认「」而"以引号开头"只认 “，两条数字各数一半。
 *
 * 判据只看"台词位"：段首第一字是该家族的开符且引号里带句读，或整段只由该家族的引号包住且带句读
 * （为什么非要句读，见 speaksHere 上面那段）。
 * 两族都没有台词位证据时落回弯引号（中文网文主流体例，也等于修之前的行为）。
 * 这里不能按"出现次数"投票：上面那章是 8 处「」对 1 处 “”，按次数会把术语引用判成一整章的台词。
 *
 * 『』（套引号）并进角引号家族：正文里它几乎只出现在 「」 内层，单独拿它判定没有意义，
 * 但配对必须认得出来——否则「他问我『你来不来』」里内层没被吃掉，"引号外还有字"就成了误判。
 *
 * ASCII " 不参与选家族：它要么是半角误用（halfQuote 另有一条检查），要么是代码里的字符串
 * （实测《某长篇》第 8 章的 printf("hello") 就贡献了两处），一律按"含引号"计入，开闭按出现顺序配。
 *
 * —— 破折号台词不认。七本书里只有两段以 —— 开头：一段是真台词
 * （《某长篇》第 6 章「——您这是夸我，还是骂我？」），
 * 另一段是叙述里的补语（《某长篇》第 32 章「——其实它连请求都不算…」）。
 * 一条规则分不开这两者，认了就会把叙述算成台词，所以只认引号。
 */
const QUOTE_FAMILIES = [
  { id: 'curly', open: '“', close: '”' },
  { id: 'corner', open: '「『', close: '」』' },
]

/** 开符 → 收符。改上面那张表就得回来改这里，两处必须对得上。 */
const CLOSER_OF = { '“': '”', '「': '」', '『': '』', '"': '"' }

/** 引号外只允许剩下这些字符，才算"整段就是一句台词"。与修之前同一套标点，别放宽。 */
const QUOTE_OUTSIDE_PUNCT = /[，。！？…、；：\s—？！]+/g

/** 把字符放进正则字符类。这几个字不转义会改写字符类的含义（- 和 ] 最常见）。 */
const inClass = (s) => s.replace(/[\\\]^-]/g, '\\$&')

/** 标签紧贴引号：正则按家族预编译。7000 段的书每章现编一个 RegExp 是白烧编译。 */
const TAG_RE = new Map()
for (const fam of QUOTE_FAMILIES) {
  TAG_RE.set(fam.id, new RegExp(`[说道问答喊叫哼骂吼笑叹]\\s*[:：]?\\s*[${inClass(fam.open)}"]`))
}

/**
 * 引号内外各剩下什么。用栈配对，所以套引号能整段吃掉。
 * 早先用的是 /[“"][^”"]*[”"]/ 一把梭，遇到内层引号（「『』」）会把内层当成正文，
 * "整段只有一句台词"就永远判不成立。
 */
function scanQuotes(text, fam) {
  const s = String(text || '')
  let outside = ''
  let inside = ''
  const stack = []
  for (const ch of s) {
    if (ch === '"') {
      // 半角没有开闭之分，按出现顺序配：栈顶是它就关，否则当开符。
      if (stack.length && stack[stack.length - 1] === '"') stack.pop()
      else stack.push('"')
      continue
    }
    if (fam.open.includes(ch)) {
      stack.push(CLOSER_OF[ch])
      continue
    }
    if (fam.close.includes(ch)) {
      // 只砍到配得上的那一层：来的是内层的收符而外层还没关时，整段不弹空。
      const at = stack.lastIndexOf(ch)
      if (at >= 0) stack.length = at
      continue
    }
    if (stack.length) inside += ch
    else outside += ch
  }
  return { outside, inside }
}

/** 这一段有没有这个家族的引号（含 ASCII "）。 */
function hasQuote(p, fam) {
  for (const ch of fam.open + fam.close) if (p.includes(ch)) return true
  return p.includes('"')
}

/** 整段独引判定共用的一步：确实有引号，且引号外只剩标点。顺手把引号里的字带出来。 */
function pureParts(p, fam) {
  const scan = scanQuotes(p, fam)
  return { pure: hasQuote(p, fam) && scan.outside.replace(QUOTE_OUTSIDE_PUNCT, '') === '', inside: scan.inside }
}

/** 这一段是不是"整段只有台词"：引号外一个字都不剩。 */
function isPureQuote(p, fam) {
  return pureParts(p, fam).pure
}

/** 段首第一笔就是台词（半角 " 也算，它的开闭由 scanner 配）。 */
function startsWithQuote(p, fam) {
  const c = p[0] || ''
  return c === '"' || fam.open.includes(c)
}

/** 句末/句中停顿。台词里必然有；单纯引用一个词（「显卡不够」）通常没有。 */
const QUOTE_STOP = /[。！？…？！]/

/** 段首那段引号里装了什么（只取第一层）。段首不是开符就返回 null。 */
function leadingQuoteBody(p, fam) {
  const first = p[0] || ''
  if (!(first === '"' || fam.open.includes(first))) return null
  const want = CLOSER_OF[first]
  const cut = p.indexOf(want, 1)
  // 没闭合的引号：按"后面全是台词"算。正文里这种笔误不少，当没看见反而会漏掉一整句。
  return cut < 0 ? p.slice(1) : p.slice(1, cut)
}

/**
 * 这一段算不算"这个家族在说话"的证据。
 *
 * 光看"段首是不是引号"不够：用 “” 说话的章里，把一个术语单独成段写成「重写」也是段首引号，
 * 那句术语就会把整章判成角引号书，接着"纯台词段 0%"这种误报就回来了。
 * 加一条：引号里得有句读（。！？…）。台词是句子，被引用的名词不是——
 * 实测《某长篇》216 段段首「」里 205 段带句读（94.9%），
 * 而《某长篇》第 8 章那 8 处术语引用（「显卡不够」「重写」…）一处都没有。
 */
function speaksHere(p, fam) {
  const body = leadingQuoteBody(p, fam)
  if (body != null) return QUOTE_STOP.test(body)
  // 段首不是开符、但整段仍是一句台词（比如以省略号起头）的情况
  const r = pureParts(p, fam)
  return r.pure && QUOTE_STOP.test(r.inside)
}

/**
 * 这一章用哪个家族说话：只数"台词位"证据。
 * 平票或都没有证据 → 弯引号，行为与修之前一致。
 *
 * 先判"这章有没有角引号"再逐段扫：没有角引号时打分必然是 0 分对 0 分、落回弯引号，
 * 结果一样却能省掉两遍全文扫描——体检是整本书每章跑一次，这一句把常见情况拉回原来的耗时。
 */
function pickQuoteFamily(paras, text) {
  if (!/[「『」』]/.test(text)) return QUOTE_FAMILIES[0]
  let best = QUOTE_FAMILIES[0]
  let bestScore = 0
  for (const fam of QUOTE_FAMILIES) {
    let n = 0
    for (const p of paras) if (speaksHere(p, fam)) n += 1
    if (n > bestScore) {
      best = fam
      bestScore = n
    }
  }
  return best
}

function stats(text) {
  const t = String(text || '')
  const paras = t.split('\n').map((s) => s.trim()).filter(Boolean)
  const lens = paras.map((p) => (p.match(/[\u4e00-\u9fa5]/g) || []).length)
  const sorted = lens.slice().sort((a, b) => a - b)
  const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0)
  const fam = pickQuoteFamily(paras, t)
  const quoteParas = paras.filter((p) => hasQuote(p, fam))
  const pureQuote = quoteParas.filter((p) => isPureQuote(p, fam))
  const tagged = quoteParas.filter((p) => TAG_RE.get(fam.id).test(p))
  const oneSent = paras.filter((p) => (p.match(/[。！？…]/g) || []).length <= 1).length
  const last = paras[paras.length - 1] || ''
  return {
    paras: paras.length,
    paraMedian: q(0.5),
    paraShort: paras.length ? lens.filter((n) => n <= 5).length / paras.length : 0,
    paraLong: paras.length ? lens.filter((n) => n >= 60).length / paras.length : 0,
    oneSent: paras.length ? oneSent / paras.length : 0,
    quoteParas: quoteParas.length,
    pureQuote: quoteParas.length ? pureQuote.length / quoteParas.length : 0,
    tagged: quoteParas.length ? tagged.length / quoteParas.length : 0,
    openQuote: paras.length ? paras.filter((p) => startsWithQuote(p, fam)).length / paras.length : 0,
    lines: quoteParas.length,
    semicolon: (t.match(/；/g) || []).length,
    arabic: (t.match(/[0-9]+/g) || []).length,
    hanNum: (t.match(/[零一二三四五六七八九十百千万亿]{2,}/g) || []).length,
    halfQuote: (t.match(/"/g) || []).length,
    lastLen: lens.length ? lens[lens.length - 1] : 0,
    // 章末落在台词：按选定家族的收符判。认全部收符会让"用 “” 说话的章"被一句术语引用
    // 蒙过去（《某长篇》末段常以「重写」这类引用收尾）。
    lastIsQuote: Boolean(last) && (last.slice(-1) === '"' || fam.close.includes(last.slice(-1))),
    // 放出判定结果，出问题时能一眼看出"这章被当成角引号书还是弯引号书"，不用回读正文。
    quoteFamily: fam.id,
  }
}

/**
 * 排版级检查。只查能数的，不判"写得好不好"。
 * 阈值全部取这本书的两倍容差，只在明显偏离时报警——宁可漏，不要天天误报。
 */
export function proseCheck(card, text) {
  const s = stats(text)
  const issues = []
  if (!s.paras) return { empty: true, issues, stats: s }
  const add = (level, msg, fix) => issues.push({ level, msg, fix })

  if (s.paraMedian > 26) {
    add('warn', `段长中位 ${s.paraMedian} 字（样书 15）`, '把长段按句切开。一句一段是这本书 77% 的写法，段中位 15 字、每五段有一段不到六个字。')
  }
  if (s.oneSent < 0.6) {
    add('warn', `一句一段只占 ${pct(s.oneSent)}（样书 77%）`, '一个句末标点＝一段。这一条不是为了好看，是为了手机竖屏的滑动节奏。')
  }
  if (s.pureQuote < 0.18) {
    add('warn', `纯台词段只占 ${pct(s.pureQuote)}（样书 34.6%）`, '让台词独立成段，别把"他说"塞回去。')
  }
  if (s.tagged > 0.05) {
    add('warn', `标签紧贴引号的台词占 ${pct(s.tagged)}（样书 0.4%）`, '删掉"XX说道：""XX道："，说话人交给上一段的名字或下一段的动作。样书 70% 的台词段不带标签。')
  }
  if (s.openQuote < 0.2) {
    add('warn', `以引号开头的段落只占 ${pct(s.openQuote)}（样书 40%）`, '四成段落第一笔就是台词。先给声音再给画面。')
  }
  if (s.semicolon > 3) {
    add('warn', `分号 ${s.semicolon} 个（样书全书只有 12 个）`, '分号是书面语的气口。都市爽文用句号断，不用分号串。')
  }
  if (s.arabic + s.hanNum > 0 && s.hanNum / Math.max(1, s.arabic) > 0.35) {
    add('warn', `汉字数字 ${s.hanNum} 处 / 阿拉伯数字 ${s.arabic} 处（样书是 6.3 : 101.8）`, '钱、型号、百分比一律用阿拉伯数字。样书的阿拉伯数字是汉字数字串的 16 倍。')
  }
  if (s.halfQuote > 0) {
    add('warn', `半角引号 " 出现 ${s.halfQuote} 次（样书全书 6 次）`, '统一成全角「“”」。混用会在排版里露馅。')
  }
  if (!s.lastIsQuote && s.lastLen > 40) {
    add('warn', `章末段 ${s.lastLen} 字、不是台词（样书章末段中位 16 字）`, '把收尾交给在场的人说一句短话；51% 的章末落在台词上。')
  }
  if (s.lines < 20) {
    add('info', `全章只有 ${s.lines} 段带台词（样书每章 47.9 条）`, '这一段是不是全在叙述？商战戏靠对白推进，不靠旁白报账。')
  }
  return { issues, stats: s }
}

export function renderProseGuide() {
  const L = []
  L.push('# 都市文笔')
  L.push('')
  L.push('来源：《某长篇》1,225 个章头 / 2,200,682 汉字 / 110,925 段。全文逐段统计 + 前后两半各十二到十四章整章精读。')
  L.push('')
  L.push('这一份只讲**句子怎么落在纸上**：段落怎么切、台词怎么排、钱怎么写、地名怎么起、章怎么收。不讲结构（结构看 `novel_guide topic=商战`），也不要求主角有超常能力。')
  L.push('')
  L.push('> 章号用**书内印刷章号 + 章名**，可以直接在源文件里搜到。书里有 21 个章标题在「第」和数字之间带空格，另有重号与跳号，所以印刷章号不等于顺序位置。')
  L.push('')
  L.push('## 排版级标尺')
  L.push('')
  L.push('这一栏是"笔法"里唯一能数得准的部分。量整本，别拿去判一句。')
  L.push('')
  L.push('| 维度 | 这本书 | 说明 |')
  L.push('| --- | --- | --- |')
  for (const m of PROSE_METRICS) {
    const v = m.unit
      ? `${m.mid}${m.unit}`
      : typeof m.mid === 'number' && m.mid < 0.02
        ? `${(m.mid * 100).toFixed(1)}%`   // 0.4% 这种，别四舍五入成 0%
        : typeof m.mid === 'number' && m.mid < 1
          ? pct(m.mid)
          : String(m.mid)
    L.push(`| ${m.label} | ${v} | ${m.note || ''} |`)
  }
  L.push('')
  L.push('**一句话记住这本书的排版**：90 段一章、每段 15 字、77% 的段只有一句话、一半段落里有台词、七成台词不带标签、台词中位 9 字、一半以感叹号收尾、全书只有 12 个分号。')
  L.push('')
  L.push('## 笔法')
  for (const m of PROSE_MOVES) {
    L.push('')
    L.push(`**${m.name}** — ${m.do}。`)
    L.push(`  原文：${m.quote}（${m.ch}）`)
    L.push(`  ${m.why}`)
  }
  L.push('')
  L.push('## 写钱：三套口径，不混')
  L.push('')
  L.push('| 场景 | 怎么写 | 原文 | 章 |')
  L.push('| --- | --- | --- | --- |')
  for (const m of MONEY_WRITING) L.push(`| ${m.scene} | ${m.how} | ${m.quote} | ${m.ch} |`)
  L.push('')
  L.push('## 起名字的规矩')
  L.push('')
  L.push('| 对象 | 规矩 | 为什么 | 例子 |')
  L.push('| --- | --- | --- | --- |')
  for (const r of NAME_RULES) L.push(`| ${r.kind} | **${r.rule}** | ${r.why} | ${r.ex} |`)
  L.push('')
  L.push('## 对白的层级')
  L.push('')
  L.push('| 关系 | 句长中位 | 怎么写 | 例 |')
  L.push('| --- | --- | --- | --- |')
  for (const t of DIALOGUE_TIERS) L.push(`| ${t.tier} | ${t.mid} 字 | ${t.do} | ${t.ex} |`)
  L.push('')
  L.push(DIALOGUE_NOTE)
  L.push('')
  L.push('## 场景怎么开')
  L.push('')
  for (const o of OPENERS) L.push(`- **${o.name}**（${pct(o.share)}）：${o.do}。例：${o.ex}`)
  L.push('')
  L.push(`反例：${OPENER_ANTI}`)
  L.push('')
  L.push('## 怎么转场')
  L.push('')
  for (const t of TRANSITIONS) L.push(`- ${t.how}。例：${t.ex}（${t.n}）`)
  L.push('')
  L.push('## 心理描写')
  L.push('')
  L.push(`每章 ${INNER_MONOLOGUE.perChapter} 处；带标记的只占 ${pct(INNER_MONOLOGUE.marked)}。${INNER_MONOLOGUE.note}`)
  L.push('')
  for (const s of INNER_MONOLOGUE.samples) L.push(`- ${s}`)
  L.push('')
  L.push(INNER_MONOLOGUE.function)
  L.push('')
  L.push('## 这家书自己写坏的地方（学的时候绕开）')
  L.push('')
  for (const t of PROSE_TELLS) L.push(`- **${t.text}**\n  ${t.why}`)
  L.push('')
  L.push('## 怎么用')
  L.push('')
  L.push('- `novel_guide({ topic: "都市文笔" })` 就是这份。')
  L.push('- `novel_audit({ focus: "prose" })` 按上面的排版标尺查一遍（**只在题材是都市时生效**）。')
  L.push('- 绑尺子：`novel_style({ action: "use", novel: "<你的书>", style: "某长篇" })`，逐章比对句长/段长/对话比。')
  L.push('')
  L.push('体检查的是排版（段长、一句一段、纯台词段、标签率、引号体、分号、数字写法、章末落点），**它不判"写得好不好"**。')
  return L.join('\n')
}

/** 给 novel_audit 用：整本书的排版画像。 */
export function proseMetrics(chapters) {
  const rows = chapters.map((c) => ({ no: c.no, s: stats(c.text) })).filter((r) => r.s.paras > 0)
  if (!rows.length) return null
  const avg = (pick) => rows.reduce((n, r) => n + pick(r.s), 0) / rows.length
  return {
    chapters: rows.length,
    paraMedian: avg((s) => s.paraMedian),
    oneSent: avg((s) => s.oneSent),
    pureQuote: avg((s) => s.pureQuote),
    tagged: avg((s) => s.tagged),
    openQuote: avg((s) => s.openQuote),
    semicolon: rows.reduce((n, r) => n + r.s.semicolon, 0),
  }
}

export { NUM_RE, HAN_NUM_RE }
