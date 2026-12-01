/**
 * 分工流水线：把「谁做哪一段」变成可执行的交接单。
 *
 * 为什么需要交接单而不是一句"分工写在项目里"：
 * 每个环节要的输入、要的产出格式、能碰什么不能碰什么，全都不一样。
 * 换模型的时候，人不会记得"校准那一步只许改三类句子"——但交接单会写在里面。
 *
 * 一条原则贯穿全流程：**每个环节的产出都必须落到项目字段上**，
 * 不能停在聊天记录里。落不下去的产出，下一环节用不到，等于没做。
 */

import { clip, countWords, dialogueBySpeaker, fmtWords } from './text.js'
import { MARKS, speechLines, speechPrint } from './speech.js'
import { fingerprint } from './drift.js'
import { clampChapterWords, readChapterText } from './store.js'

export const CREW_STAGES = [
  {
    key: 'skeleton',
    label: '卷级骨架',
    brief: '出结构：卷级冲突、升级路径、伏笔节点',
    writes: ['novel_plan', 'novel_outline(arcs)', 'novel_bible(threads)'],
    why: '高约束、低灵气：这一环要的是不抖、不漏、能对账，不是文采。裸写一致性最强的模型最合适。',
  },
  {
    key: 'cards',
    label: '章卡',
    brief: '把一卷拆成每章 300–500 字的卡（目标/冲突/转折/钩子）',
    writes: ['novel_outline(chapters)'],
    why: '要写"这一章谁想要什么"，必须知道人物怎么说话——所以放在小传之后、执笔之前。',
  },
  {
    key: 'bio',
    label: '人物小传',
    brief: '单人物、短文本、强约束：声音 / 习惯 / 想要 / 害怕 / 弧光 / 知情',
    writes: ['novel_bible(characters)'],
    why: '一次一个人物，注意力全在他身上。一次写五个人必然写成五份简历。',
  },
  {
    key: 'calibrate',
    label: '人味校准',
    brief: '只改三类句子，输出 diff，不改情节与设定',
    writes: ['novel_bible / novel_freeze（拍板后）'],
    why: '这一环最容易出错：它默认会重写，而重写之后就没人拍得动板了——两份都通顺。',
  },
  {
    key: 'draft',
    label: '执笔',
    brief: '按台账切片 + 章卡写正文',
    writes: ['novel_write'],
    why: '上下文注入受益最大、且最容易吃切片约束的那个。',
  },
  {
    key: 'audit',
    label: '对账',
    brief: '台账 vs 正文交叉核验，不执笔',
    writes: ['novel_reconcile'],
    why: '百万字正文加台账超出单次对话能稳处理的范围，它只做核验。',
  },
]

export const STAGE_KEYS = [...CREW_STAGES.map((s) => s.key), 'dialogue']

/**
 * 不在「六环」里的一个额外环节：对话分层。
 *
 * 为什么单独拎出来：对话混在正文里交给模型"顺手处理"，结果一定是全员同一个声音——
 * 因为它会选"在最多情况下都说得过去"的表达。单独发指令、只改对话、给出每个角色
 * 现在的句长基线，才有东西可对比。它不是另一条分工路线（不需要换模型），
 * 所以不进 crew 表，也不参与分工路由。
 */
export const EXTRA_STAGES = [
  {
    key: 'dialogue',
    label: '对话分层',
    brief: '只改对话：拉开句长、加口头禅、给每个角色一种回避方式',
    writes: ['novel_write（mode=append/replace）', 'novel_bible(characters[].voice)'],
    why: '对话混在正文里让模型顺手改，它会选"在最多情况下都说得过去"的表达——结果是全员同一个声音。单独拎出来改，才拉得开。',
  },
]

export function stageInfo(key) {
  return CREW_STAGES.find((s) => s.key === key) || EXTRA_STAGES.find((s) => s.key === key) || null
}

/** 分工一行话：只显示填了的环节。 */
export function crewLine(crew) {
  if (!crew) return ''
  const bits = []
  for (const stage of CREW_STAGES) {
    const who = String(crew[stage.key] || '').trim()
    if (who) bits.push(`${stage.label} ${who}`)
  }
  if (crew.backup && !crew.draft) bits.push(`备选 ${crew.backup}`)
  else if (crew.backup) bits.push(`备选 ${crew.backup}`)
  return bits.join(' · ')
}

// ---------------------------------------------------------------------------
// 各环节的任务书
// ---------------------------------------------------------------------------

function characterOneLiner(c) {
  const bits = [c.role, c.voice ? `说话：${clip(c.voice, 40)}` : '', c.want ? `想要：${clip(c.want, 30)}` : '']
  return `- ${c.name}${bits.filter(Boolean).length ? `（${bits.filter(Boolean).join('；')}）` : ''}`
}

function plannedVolumes(project) {
  const per = clampChapterWords(project.chapterWords)
  const perArc = 40
  return Math.max(1, Math.round((Number(project.targetWords) || 800000) / per / perArc))
}

function skeletonBrief(project, opts) {
  const volumes = plannedVolumes(project)
  const per = clampChapterWords(project.chapterWords)
  const arcsDone = project.arcs.filter((a) => a.summary)
  const names = project.characters.slice(0, 12)
  const openThreads = project.threads.filter((t) => t.status === 'open')
  const lines = []
  lines.push('你是这本书的结构作者。只出结构，**不要写正文、不要写对白、不要写人物外貌**。')
  lines.push('')
  lines.push('【这本书】')
  lines.push(`- 书名：《${project.title}》${project.genre ? ` · ${project.genre}` : ''}`)
  if (project.concept && project.concept.logline) lines.push(`- 一句话：${project.concept.logline}`)
  if (project.concept && project.concept.mainArc) lines.push(`- 主线：${project.concept.mainArc}`)
  if (project.concept && project.concept.ending) lines.push(`- 结局方向：${project.concept.ending}`)
  if (project.premise) lines.push(`- 前提：${clip(project.premise, 200)}`)
  lines.push(`- 规模：${fmtWords(project.targetWords)}，每章约 ${per} 字 → 约 ${volumes} 卷、每卷 35–45 章`)
  lines.push('')
  if (names.length) {
    lines.push('【已有的人物（只给名字和一句话，**不要扩写小传**）】')
    for (const c of names) lines.push(characterOneLiner(c))
    lines.push('')
  }
  if (openThreads.length) {
    lines.push('【已经欠读者的线（不要重复埋，也不要在这一版里收掉）】')
    for (const t of openThreads.slice(0, 10)) lines.push(`- ${t.title}${t.dueBy ? `（原定第${t.dueBy}章）` : ''}`)
    lines.push('')
  }
  if (arcsDone.length) {
    lines.push('【已经定过的卷（保持一致，别改写已写的部分）】')
    for (const a of arcsDone.slice(0, 10)) lines.push(`- ${a.title}：${clip(a.summary, 80)}`)
    lines.push('')
  }
  lines.push('【你要产出】按下面的格式，逐卷写：')
  lines.push('')
  lines.push('```')
  lines.push(`卷N <卷名>`)
  lines.push(`- 卷目标：这一卷主角要什么（具体、可失败、有时限）`)
  lines.push(`- 卷级冲突：谁挡着 / 他为什么不能让（不是"更强的敌人又来了"）`)
  lines.push(`- 升级路径：3–5 级台阶，每级写「拿到了什么 / 付出了什么」`)
  lines.push(`- 伏笔节点：本卷埋 3 条，每条写「欠读者什么问题 / 计划第几卷收」`)
  lines.push(`- 卷末不可逆改变：谁死了 / 什么废了 / 什么身份变了`)
  lines.push('```')
  lines.push('')
  lines.push('【硬约束】')
  lines.push(`1. 卷数必须正好 ${volumes} 卷；每卷 35–45 章。`)
  lines.push('2. 每条伏笔的「计划收束卷」必须晚于埋设卷，而且**至少三分之一在中段收**——全部堆在最后一卷，等于没写。')
  lines.push('3. 升级路径每一级都必须有代价。只涨不付代价的台阶，重写。')
  lines.push('4. 相邻两卷的推进力不能是同一件事的放大版。')
  lines.push('5. 不写章卡、不写对白、不写外貌、不写世界观说明。')
  lines.push('6. 输出只给上面的结构，不要解释你为什么这么设计。')
  return lines.join('\n')
}

function cardsBrief(project, arc, opts) {
  const chapters = project.chapters.filter((c) => c.arc === arc.id && c.status !== 'cut').sort((a, b) => a.no - b.no)
  const from = opts.from || (chapters.length ? chapters[chapters.length - 1].no + 1 : 1)
  const count = Math.max(1, Math.min(20, Number(opts.count) || 8))
  const voices = project.characters.filter((c) => c.voice).slice(0, 8)
  const due = project.threads.filter((t) => t.status === 'open')
  const lines = []
  lines.push(`你是这本书的分章作者。任务：把「${arc.title}」拆成第 ${from}–${from + count - 1} 章的章卡。**只出卡，不要写正文。**`)
  lines.push('')
  lines.push('【这一卷】')
  if (arc.goal) lines.push(`- 卷目标：${arc.goal}`)
  if (arc.beats && arc.beats.length) lines.push(`- 卷内节拍：${arc.beats.join('；')}`)
  if (arc.expectedChapters) lines.push(`- 计划章数：${arc.expectedChapters}`)
  if (arc.summary) lines.push(`- 前情（这一卷已经写了的）：${clip(arc.summary, 400)}`)
  lines.push('')
  if (voices.length) {
    lines.push('【在场重点人物的说话方式（写卡时只用来判断"谁会说什么"，不要扩写）】')
    for (const c of voices) lines.push(`- ${c.name}：${clip(c.voice, 60)}`)
    lines.push('')
  }
  if (due.length) {
    lines.push('【台账里还没收的线（哪些该在这一卷开始铺回收动作）】')
    for (const t of due.slice(0, 10)) lines.push(`- ${t.title}${t.dueBy ? `｜计划第${t.dueBy}章收` : ''}${t.note ? `｜${clip(t.note, 40)}` : ''}`)
    lines.push('')
  }
  lines.push('【每张卡的格式】')
  lines.push('```')
  lines.push(`## ${from} <章名>（四到六个字，具体物件或动作，不要"危机""觉醒"这类空词）`)
  lines.push(`目标：谁想要什么（具体、当下、有阻力）`)
  lines.push(`冲突：谁/什么挡着`)
  lines.push(`转折：计划怎么失效`)
  lines.push(`钩子：章末留下的那个问题（一句话，最好是动作或对白，不要"他不知道……"）`)
  lines.push(`场景：这一章必须发生的几场戏，一场一行，用「、」分隔同场里的多个动作（例：老赵交出钥匙、翻账本对不上）`)
  lines.push(`在场：人名、人名`)
  lines.push(`线：t1、t4（这一章要碰的线 id，没有就不写这行）`)
  lines.push('```')
  lines.push('')
  lines.push('【为什么必须写「场景」】')
  lines.push('正文能不能写到字数下限，在写卡的时候就已经定了：卡上写了几件事，正文就只能摊出几件事。')
  lines.push('每场约 300 字，每多一拍（用「、；→」分隔）多 160 字——三场各两拍才够 2000 字。')
  lines.push('只写"目标/冲突"不写场景的卡，落笔时一定会发现没东西可写，然后靠形容词注水。')
  lines.push('')
  lines.push('【硬约束】')
  lines.push('1. 一章只推进一件事。想同时干三件事，拆成三章。')
  lines.push(`2. 第 ${from}–${from + count - 1} 章里，至少每三章有一次状态改变（信息/关系/处境，至少一样）。`)
  lines.push('3. 章卡里不许引入新设定。要引入就先单独列在最后，标「需新增设定」，由人决定要不要进世界观。')
  lines.push('4. 不许两章写同一件事的两个侧面；不许有"过渡章"连着出现。')
  lines.push('5. 钩子必须是读者读完之后会问出的那个问题，不是总结句。')
  return lines.join('\n')
}

function bioBrief(project, character, opts) {
  const rels = project.relations.filter((r) => r.a === character.name || r.b === character.name)
  const others = project.characters.filter((c) => c.name !== character.name)
  const lines = []
  lines.push(`你是这本书的人物作者。这一次只写**一个人**：${character.name}。短文本、强约束。`)
  lines.push('')
  lines.push('【这本书】')
  lines.push(`- 《${project.title}》${project.genre ? ` · ${project.genre}` : ''}`)
  if (project.concept && project.concept.logline) lines.push(`- 一句话：${project.concept.logline}`)
  if (project.style.tone) lines.push(`- 基调：${project.style.tone}`)
  if (project.style.voice) lines.push(`- 语感要求：${clip(project.style.voice, 120)}`)
  lines.push('')
  lines.push(`【这个人已知的部分】`)
  lines.push(`- 定位：${character.role || '未定'}`)
  if (character.age) lines.push(`- 年龄：${character.age}`)
  if (character.look) lines.push(`- 外貌：${clip(character.look, 120)}`)
  if (character.voice) lines.push(`- 现有说话方式：${clip(character.voice, 120)}`)
  if (character.want) lines.push(`- 想要：${clip(character.want, 80)}`)
  if (character.fear) lines.push(`- 害怕：${clip(character.fear, 80)}`)
  if (character.arc) lines.push(`- 现有弧光：${clip(character.arc, 120)}`)
  if (character.knows.length) lines.push(`- 他知道：${character.knows.join('；')}`)
  if (character.note) lines.push(`- 备注：${clip(character.note, 120)}`)
  lines.push('')
  if (rels.length) {
    lines.push('【他和别人的关系（只写这些关系里的张力，不要写别人的小传）】')
    for (const r of rels) lines.push(`- 和 ${r.a === character.name ? r.b : r.a}：${r.kind}${r.note ? `（${clip(r.note, 50)}）` : ''}`)
    lines.push('')
  }
  if (others.length) {
    lines.push(`【其他在场的人（只列名字，**不要写他们的内容**）】${others.map((c) => c.name).join('、')}`)
    lines.push('')
  }
  lines.push('【产出格式】只给这几行，每行一句话：')
  lines.push('```')
  lines.push('声音：句长、用词层级、口头禅、被追问时怎么答（要能让读者不看人名就认出是谁在说）')
  lines.push('台词长度：short / medium / long / varies 之一（短=句均 ≤9 字，中=8–15，长=≥12，varies=长短交替）')
  lines.push(`签名标记：从 ${Object.keys(MARKS).join(' / ')} 里挑 1–3 个——这是可数的东西，正文里会被核对`)
  lines.push('不想答时：反问 / 沉默 / 装傻 / 讽刺 / 换话题 / 说一句废话（挑一种，不要写"看情况"）')
  lines.push('被逼到墙角：急了骂人 / 冷下来 / 笑 / 重复同一句 / 压低声')
  lines.push('说谎的破绽：一个手上的小动作，或者一句口头禅忽然变调')
  lines.push('称呼：他把在场那几个人各叫什么（如 李四→「师兄」、秦管家→「您」）')
  lines.push('口头禅：1–3 条专属用词，每条 ≤12 字（写了就会核对：有台词却一次不用会被报）')
  lines.push('绝不说：2–3 个词或句式，是他不会说的（写了就会核对：说了会被报）')
  lines.push('习惯：一个紧张时的动作 + 一个说谎时的动作（两个必须不同）')
  lines.push('想要：外在目标，能推动情节的那种')
  lines.push('害怕：内在恐惧，决定他关键时刻怎么选')
  lines.push('弧光：从什么变成什么（一句，不要四段式）')
  lines.push('知情：他知道而别人不知道的三件事（不是背景故事，是信息差）')
  lines.push('外貌：一句，具体到一个能被记住的细节')
  lines.push('```')
  lines.push('')
  lines.push('【硬约束】')
  lines.push('1. 背景故事最多三句。超过三句就是在写小说，不是在写卡。')
  lines.push('2. 「声音」这一行必须可辨识：把它单独拿给一个没看过这本书的人，他能说出这是个什么人。')
  lines.push('3. 「签名标记」必须可数：写成"没说完""反问"这种，不写"忧郁""内敛"这种。判据是别人能不能一眼数出来。')
  lines.push('4. 「习惯」两行动作不能是同一个（紧张时敲桌子、说谎时也敲桌子 = 没写）。')
  lines.push('5. 「知情」写信息差，不写履历。')
  lines.push('6. 「口头禅」和「绝不说」是这本卡上唯二会被机器核对的东西，别写没法核对的形容词。')
  lines.push('7. 不许出现其他人物的小传内容；不许写对白；不许写章节情节。')
  return lines.join('\n')
}

/**
 * 对话分层。
 *
 * 这一环的指令必须带**这张嘴唇现在的数据**，否则"拉开句长"是一句空话——
 * 模型不知道自己上次给的三个角色都是 9 个字。
 */
const SOAP_LINES = ['你怎么能这样', '你知道吗', '我也没办法', '我不管', '随你便', '这不是你的错', '我早就知道', '你想怎样']

function dialogueBrief(project, target, opts) {
  const d = target.dialogue
  const lines = []
  lines.push('你是这本书的**对话作者**。这次只改对话，叙述一个字都不要动。')
  lines.push('')
  lines.push('【这本书】')
  lines.push(`- 《${project.title}》${project.genre ? ` · ${project.genre}` : ''}`)
  if (project.style.tone) lines.push(`- 基调：${project.style.tone}`)
  if (project.style.voice) lines.push(`- 语感：${clip(project.style.voice, 120)}`)
  lines.push('')
  lines.push(`【这一章现在每个角色说多长】第${target.card.no}章 ${target.card.title}（${target.words} 字，${d.lines} 条台词，能认出说话人的 ${d.attributed} 条）`)
  if (d.rows.length) {
    for (const row of d.rows) {
      const person = project.characters.find((c) => c.name === row.name)
      const print = speechPrint(row.lines)
      lines.push(
        `- **${row.name}**：${row.n} 句，句均 ${row.mean.toFixed(1)} 字，最长 ${row.max} 字` +
          (print
            ? `｜短句 ${Math.round(print.shortRate * 100)}%，没说完 ${Math.round(print.stubRate * 100)}%，省略 ${Math.round(print.ellipRate * 100)}%，问句 ${Math.round(print.qRate * 100)}%`
            : ''),
      )
      if (row.samples.length) lines.push(`  说过：${row.samples.map((s) => `「${clip(s, 40)}」`).join('')}`)
      const card = person ? speechLines(person, target.card.no) : []
      if (card.length) lines.push(`  卡上写的：${card.map((l) => l.replace(/^- /, '')).join('；')}`)
      const marks = person && person.speech ? person.speech.marks : []
      if (marks.length) lines.push(`  卡上声明的签名：${marks.join('、')}`)
    }
    if (d.spread != null) {
      lines.push('')
      lines.push(`句均跨度 ${d.spread.toFixed(1)} 字。**注意：跨度小不是病**——实测人类写的两个人句均只差 1.6 字。`)
      lines.push('要拉开的是**签名**（谁总没说完、谁总在反问、谁开口先叫人），不是长度。长度是被签名带着走的副产品。')
    } else if (d.rows.length) {
      lines.push('')
      lines.push('（只有一个角色的台词够多，比不出"同声"。换一章台词更多的，或者先把其他人物名字补进 novel_bible。）')
    }
  } else {
    lines.push('（这一章没有能归属到人的台词，或者台词太少比不出来。检查两点：人物名字要在 novel_bible 里登记；台词要有「X说」这样的标签，否则认不出是谁。）')
  }
  lines.push('')
  lines.push('【你要产出】重写这一章的台词。四条硬规矩：')
  lines.push('1. **每人一个可数的签名**：从「没说完 / 省略号 / 反问 / 感叹 / 语气词 / 敬语 / 夹西文 / 数字 / 文言 / 叠词」里，给每个角色分一样，不许重复。签名的意思是它在他身上高频、在别人身上近乎为零。')
  lines.push('2. **每人一种回避方式**：一个人只给结论、从不反问；一个人表面商量、实则定论；一个人开口前先笑，每段藏一句威胁。按你的人物卡分配，不要人人都用同一种。')
  lines.push('3. **每人一个只属于他的词或称呼**：口头禅最多一个，不要人人都"哼"。称呼要固定——他叫你什么，全书不变，除非关系变了（那是 voiceStages 的事）。')
  lines.push('4. **至少一次答非所问**：有人被问了，回的是另一件事，或者干脆没说完。')
  lines.push('')
  lines.push('长度不要硬拗：写完再测。硬把一个人砍到 5 字、另一个撑到 25 字，读起来是"作者在分配长度"，不是人物在说话。')
  lines.push('')
  lines.push(`【禁止出现的台词】（肥皂剧套话，出现即重写）${SOAP_LINES.join('、')}`)
  lines.push('')
  lines.push('【绝对不许做】')
  lines.push('- 不许改叙述、不许改情节、不许改设定、不许增删出场人物。')
  lines.push('- 不许给所有人加停顿或省略号来假装性格差异——那是同一个手法用三次。')
  lines.push('- 不许把台词写长以凑字数。拉开的是差距，不是总量。')
  lines.push('')
  lines.push('【产出格式】只给这张表，不要解释：')
  lines.push('```')
  lines.push('| # | 谁 | 原句 | 改后 | 改了什么（≤10 字） |')
  lines.push('| --- | --- | --- | --- | --- |')
  lines.push('| 1 | 钱七 | 「你也知道，这件事很麻烦。」 | 「麻烦。」 | 砍成结论 |')
  lines.push('```')
  return lines.join('\n')
}

function calibrateBrief(project, target, opts) {
  const fp = target.fp
  const lines = []
  lines.push(`你是文字校准，不是作者。任务是**在不动情节和设定的前提下**，把下面这段文字里"模型手滑"的地方标出来并给替换句。`)
  lines.push('')
  lines.push('【只许改这三类】')
  lines.push('1. 抽象情绪 → 具体动作。（"他很愤怒" → "他把碗放回桌上，放得很轻"）')
  lines.push('2. 万能副词/万能比喻 → 删掉，或换成具体物件。（微微、缓缓、淡淡、仿佛、不由得、下意识）')
  lines.push('3. 段末总结句 → 删。（"这一刻，他明白了……" "从今往后……"）')
  lines.push('')
  lines.push('【先判，再改：这段文字有没有这几个毛病】')
  lines.push('- **情绪真空**：这段里有没有一处情绪被命名过？一处都没有就是真空。改法是给一个动作，**不要**加"他很难过"。')
  lines.push('- **塑料细节**：心脏狂跳、空气凝固、伸手不见五指、头皮发麻、瞳孔一缩——命中就换成一个只有这个人才会做的动作。')
  lines.push('- **没有一处撑开**：这段最长的一段多少字？如果全都不满八十，说明没有任何一处慢下来——挑一个瞬间写足。')
  lines.push('- **解释过度**：每段最后一句删掉还成立吗？成立就删。')
  lines.push('- **对话直说**：台词里有"我觉得我很害怕"这种，改成答非所问，或者没说完。')
  lines.push('')
  lines.push('【这四条不许在这里动手】（改不动，只会改坏）')
  lines.push('- 逻辑太顺 / 人物太清醒 → 是情节层的决定，交回执笔，不要在校准环节改剧情。')
  lines.push('- 刻板印象 / 人物不够立体 → 去改人物卡（novel_bible characters），不要在校准环节给人物加戏。')
  lines.push('- 风格坍缩（整本往平均值滑） → 改文风样本和风格锚点，不是这一段文字的事。')
  lines.push('- 善忘 / 台账冲突 → 走 novel_reconcile，不要用改文笔的方式藏矛盾。')
  lines.push('')
  lines.push('【绝对不许做的事】')
  lines.push('1. 不许加情节、不许加设定、不许加人物。')
  lines.push('2. **不许加嗅觉/触觉/气味铺陈**——这一条最容易犯，尤其爱在情绪句后面补一个"空气里有铁锈味"。')
  lines.push('3. 不许改人名、称呼、专有名词。')
  if (target.prose) {
    lines.push(
      `4. 不许改句子基线：这段现在的平均句长是 **${fp.avgSentence.toFixed(1)} 字**、短句率 **${Math.round(fp.shortRate * 100)}%**、对话比 **${Math.round(fp.dialogue * 100)}%**。改完不能偏离这些数字 ±15% 以上。`,
    )
  } else {
    lines.push('4. **这段是字段卡，不是散文**：保持"一行一条"的结构，不要把几条合并成段落，也不要把字段名去掉。句长基线在这里不适用。')
  }
  lines.push('5. 不许重写整段。改不了的地方就空着，**没问题的句子不要列进来**。')
  lines.push('')
  lines.push('【产出格式】只给表格，不要解释：')
  lines.push('```')
  lines.push('| # | 原句 | 改后 | 理由（≤10 字） |')
  lines.push('| --- | --- | --- | --- |')
  lines.push('| 1 | 他很愤怒 | 他把碗放回桌上，放得很轻 | 删情绪直说 |')
  lines.push('```')
  lines.push('')
  lines.push(`【要校准的原文】`)
  lines.push('```')
  lines.push(target.text)
  lines.push('```')
  return lines.join('\n')
}

/**
 * 交接单。
 * 一份交接单 = 交给谁 + 贴什么 + 收回来的东西怎么落盘 + 怎么验收。
 * 四个部分缺一个，这一环就会变成"聊完了，但项目里什么也没多"。
 */
export function buildHandoff(project, opts = {}) {
  const stage = String(opts.stage || 'skeleton').trim()
  const info = stageInfo(stage)
  if (!info) throw new Error(`不认识的环节：${stage}。可选：${STAGE_KEYS.join(' / ')}`)

  const crew = project.crew || {}
  const who = String(crew[stage] || '').trim()

  // ---- 选定这一环的处理对象 ----
  let arcPick = null
  if (stage === 'cards') {
    const key = String(opts.arc || '').trim()
    arcPick =
      (key && project.arcs.find((a) => a.id === key || a.title === key || a.title.includes(key))) ||
      project.arcs.find((a) => !project.chapters.some((c) => c.arc === a.id && c.status !== 'cut' && c.goal)) ||
      project.arcs.find((a) => a.status === 'active') ||
      project.arcs[0] ||
      null
    if (!arcPick) throw new Error('还没有卷。先跑 skeleton 那一环，把卷写进 novel_outline，再来拆章卡。')
  }

  let characterPick = null
  if (stage === 'bio') {
    const name = String(opts.character || '').trim()
    if (name) {
      characterPick = project.characters.find((c) => c.name === name || c.name.includes(name)) || null
      // 点名叫一个不存在的人，以前会静静换成"第一个还没写 voice 的人"，
      // 交回来的小传是别人的——而你以为写的就是他。宁可报错。
      if (!characterPick) {
        const names = project.characters.map((c) => c.name).filter(Boolean)
        throw new Error(
          `没有这个人物：${name}。现有：${names.length ? names.join('、') : '（一个人物都没登记）'}`,
        )
      }
    } else {
      characterPick = project.characters.find((c) => !c.voice) || project.characters[0] || null
    }
    if (!characterPick) throw new Error('还没有人物。先用 novel_bible 把 3–5 个核心人物的名字登记上，再来写小传。')
  }

  let calibrateTarget = null
  if (stage === 'calibrate') {
    const ref = String(opts.target || '').trim()
    if (!ref || ref === 'sample') {
      const text = project.style.sample || ''
      if (!text.trim()) throw new Error('style.sample 是空的。要么先写一段文风样本，要么用 target 指定 bio:某人 / card:章号。')
      calibrateTarget = { label: '文风样本', text, kind: 'sample' }
    } else if (ref.startsWith('bio:')) {
      const name = ref.slice(4).trim()
      const c = project.characters.find((x) => x.name === name || x.name.includes(name))
      if (!c) throw new Error(`没有这个人物：${name}`)
      const rows = [
        `声音：${c.voice}`,
        `习惯：${c.tic}`,
        `想要：${c.want}`,
        `害怕：${c.fear}`,
        `弧光：${c.arc}`,
        `知情：${c.knows.join('；')}`,
      ].filter((r) => r.replace(/^[^：]*：/, '').trim())
      calibrateTarget = { label: `${c.name} 的小传`, text: rows.join('\n'), kind: 'bio' }
    } else if (ref.startsWith('card:')) {
      const no = Number(ref.slice(5).replace(/[^0-9]/g, ''))
      const card = project.chapters.find((c) => c.no === no)
      if (!card) throw new Error(`没有第 ${no} 章`)
      const rows = [
        `目标：${card.goal}`,
        `冲突：${card.conflict}`,
        `转折：${card.turn}`,
        `钩子：${card.ending}`,
      ].filter((r) => r.replace(/^[^：]*：/, '').trim())
      calibrateTarget = { label: `第${card.no}章 ${card.title} 的章卡`, text: rows.join('\n'), kind: 'card' }
    } else {
      calibrateTarget = { label: '指定原文', text: ref, kind: 'raw' }
    }
  }

  // ---- 对话分层：需要正文本身，所以这一环必须有 dir ----
  let dialogueTarget = null
  if (stage === 'dialogue') {
    const dir = String(opts.dir || '')
    if (!dir) throw new Error('dialogue 环节要读正文，请通过 novel_handoff 调用（它会带目录）。')
    const wanted = Number(opts.chapter) || 0
    const ready = project.chapters.filter((c) => c.status !== 'cut' && c.words > 0).sort((a, b) => a.no - b.no)
    const card = wanted ? ready.find((c) => c.no === wanted) : ready[ready.length - 1]
    if (!card) throw new Error('还没有写过的章。dialogue 改的是已有对话，先写完一章再来。')
    const text = readChapterText(dir, card)
    if (!text.trim()) throw new Error(`第${card.no}章没有正文。`)
    dialogueTarget = {
      card,
      text,
      words: countWords(text),
      dialogue: dialogueBySpeaker(text, project.characters.map((c) => c.name)),
    }
  }

  // ---- 任务书 ----
  let brief = ''
  if (stage === 'skeleton') brief = skeletonBrief(project, opts)
  else if (stage === 'cards') brief = cardsBrief(project, arcPick, opts)
  else if (stage === 'bio') brief = bioBrief(project, characterPick, opts)
  else if (stage === 'dialogue') brief = dialogueBrief(project, dialogueTarget, opts)
  else if (stage === 'calibrate') {
    const fp = fingerprint(calibrateTarget.text)
    const sentences = (calibrateTarget.text.match(/[。！？!?…]+/g) || []).length
    // 字段卡不是散文：「平均句长 194 字」这种数字只会误导校准方，宁可不给
    const prose =
      calibrateTarget.kind === 'sample' ||
      (calibrateTarget.kind === 'raw' && sentences >= 6 && countWords(calibrateTarget.text) >= 300)
    calibrateTarget = { ...calibrateTarget, fp, prose }
    brief = calibrateBrief(project, calibrateTarget, opts)
  } else if (stage === 'draft') {
    brief = [
      `这一环不需要换模型：直接 \`novel_context\` 装配，然后写。`,
      '',
      `执笔模型：${who || '（还没填）'}`,
      '',
      '为什么不用交接单：执笔要的全部输入（硬约束、章卡、上一章尾段、近章摘要、台账切片、到期的线）都在上下文包里，',
      '把它复制给任何模型都是在削弱约束——包是按优先级装箱的，摘出去就要重新权衡。',
    ].join('\n')
  } else if (stage === 'audit') {
    brief = [
      `这一环也不需要换模型去写：跑 \`novel_reconcile\` 生成对账包，把包和最近 N 章正文交给对账模型。`,
      '',
      `对账模型：${who || '（还没填）'}`,
      '',
      '开卷前先用 `novel_reconcile({ scope: "forward" })` 做一次前置对账：查"这一卷要用的东西是否都已经在台账里"。',
      '事后查错比事前查缺贵一个量级——写到第 40 章才发现那把刀没有持有者记录，前面 39 章都要回头核。',
    ].join('\n')
  }

  const out = []
  out.push(`# 交接单 · ${info.label}${who ? `（${who}）` : '（还没指定模型）'}`)
  out.push('')
  out.push(`- 这一环做什么：${info.brief}`)
  out.push(`- 为什么是它：${info.why}`)
  out.push(`- 产出落到：${info.writes.map((w) => `\`${w}\``).join(' / ')}`)
  if (arcPick) out.push(`- 处理对象：${arcPick.title}`)
  if (characterPick) out.push(`- 处理对象：${characterPick.name}`)
  if (calibrateTarget) out.push(`- 处理对象：${calibrateTarget.label}（${countWords(calibrateTarget.text)} 字）`)
  if (dialogueTarget) {
    out.push(
      `- 处理对象：第${dialogueTarget.card.no}章 ${dialogueTarget.card.title}（${dialogueTarget.words} 字，${dialogueTarget.dialogue.lines} 条台词，认出说话人 ${dialogueTarget.dialogue.attributed} 条，句均跨度 ${dialogueTarget.dialogue.spread == null ? '—' : `${dialogueTarget.dialogue.spread.toFixed(1)} 字`}）`,
    )
  }
  out.push('')
  out.push('## 贴这段给它')
  out.push('')
  out.push('````text')
  out.push(brief)
  out.push('````')
  out.push('')
  out.push('## 收回来的东西怎么落盘')
  out.push('')
  for (const line of writeBack(project, stage, { arc: arcPick, character: characterPick, target: calibrateTarget, dialogue: dialogueTarget, opts })) {
    out.push(line)
  }
  out.push('')
  out.push('## 验收（落盘之后立刻跑）')
  out.push('')
  for (const line of acceptance(project, stage, { arc: arcPick, character: characterPick, target: calibrateTarget, dialogue: dialogueTarget })) out.push(line)
  out.push('')
  out.push('> 落不下去的产出等于没做。每一环都必须写进项目字段，下一环才用得到。')
  return out.join('\n')
}

function writeBack(project, stage, ctx) {
  const lines = []
  if (stage === 'skeleton') {
    const volumes = plannedVolumes(project)
    lines.push('1. 卷与字数：')
    lines.push('```js')
    lines.push(`novel_plan({ arcs: [{ title: '卷一 …', chapters: 40 }, { title: '卷二 …', chapters: 40 }] })  // 共 ${volumes} 卷`)
    lines.push('```')
    lines.push('2. 卷目标与节拍：')
    lines.push('```js')
    lines.push(`novel_outline({ arcs: [{ title: '卷一 …', goal: '…', beats: ['拿到…但付出…', '…'], expectedChapters: 40 }] })`)
    lines.push('```')
    lines.push('3. 伏笔节点（每条都要有 plantedAt 和 dueBy）：')
    lines.push('```js')
    lines.push(`novel_bible({ patch: { threads: [{ title: '…', plantedAt: 12, dueBy: 88, kind: '伏笔', note: '欠读者什么' }] } })`)
    lines.push('```')
    lines.push('')
    lines.push('什么时候算做完：`novel_audit focus=plan` 里卷字数不再为 0，`novel_status` 的卷表每行都有计划章数，`novel_audit focus=gate` 的大纲字数开始往 15% 走。')
  } else if (stage === 'cards') {
    lines.push('```js')
    lines.push(`novel_outline({ arcs: [{ title: '${ctx.arc ? ctx.arc.title : '卷一'}' }], chapters: [`)
    lines.push(`  { no: ${ctx.opts.from || 1}, title: '…', arc: '${ctx.arc ? ctx.arc.id : 'a1'}', goal: '…', conflict: '…', turn: '…', ending: '…', scenes: ['交出钥匙、翻账本对不上', '…'], characters: ['…'], threads: ['t1'] },`)
    lines.push('] })')
    lines.push('```')
    lines.push('')
    lines.push('什么时候算做完：每张卡四个字段都不是空的；卡里挂的线 id 在 `novel_bible` 里查得到。')
  } else if (stage === 'bio') {
    lines.push('```js')
    lines.push(`novel_bible({ patch: { characters: [{`)
    lines.push(`  name: '${ctx.character ? ctx.character.name : '…'}',`)
    lines.push(`  voice: '句长、用词、被追问时怎么答（给写的人看的总述）',`)
    lines.push(`  speech: {`)
    lines.push(`    length: 'short',                    // short / medium / long / varies`)
    lines.push(`    marks: ['没说完', '反问'],           // 从 ${Object.keys(MARKS).slice(0, 4).join('/')}… 里挑 1–3 个`)
    lines.push(`    address: [{ to: '…', as: '…' }],    // 他叫谁什么`)
    lines.push(`    evade: '沉默，或者只回半句',`)
    lines.push(`    pressed: '冷下来，句子更短',`)
    lines.push(`    tell: '摸左腕',`)
    lines.push(`    register: '半文半白，不说「咱们」',`)
    lines.push(`  },`)
    lines.push(`  tics: ['若是'], taboo: ['在下'],`)
    lines.push(`  tic: '…', want: '…', fear: '…', arc: '…', knows: ['…'], look: '…',`)
    lines.push(`}] } })`)
    lines.push('```')
    lines.push('')
    lines.push('如果这个人的说话方式会在剧情里变（被逐出师门、拿到刀、算力恢复），把变化写成阶段——只写变了的那几项：')
    lines.push('```js')
    lines.push(
      `novel_bible({ patch: { characters: [{ name: '${ctx.character ? ctx.character.name : '…'}', voiceStages: [{ from: 41, note: '拿到刀之后', speech: { length: 'medium', evade: '反问', marks: ['反问'] } }] }] } })`,
    )
    lines.push('```')
    lines.push('')
    lines.push('三个人物写完之后补关系（每个人至少连一条，否则开书清单过不了）：')
    lines.push('```js')
    lines.push(`novel_bible({ patch: { relations: [{ a: '甲', b: '乙', kind: '…', note: '这条关系里的张力或秘密' }] } })`)
    lines.push('```')
  } else if (stage === 'calibrate') {
    const kind = ctx.target ? ctx.target.kind : 'sample'
    lines.push('1. **先比，再拍板。**校准稿不要直接覆盖原稿——两份并排看，只收你真的认可的改动。')
    lines.push('2. 认可之后写回：')
    lines.push('```js')
    if (kind === 'bio') lines.push('novel_bible({ patch: { characters: [{ name: "…", voice: "…", tic: "…" }] } })')
    else if (kind === 'card') lines.push('novel_outline({ chapters: [{ no: 1, goal: "…", conflict: "…" }] })')
    else lines.push('novel_bible({ patch: { style: { sample: "…" } } })')
    lines.push('novel_freeze({ arcs: [{ arc: "卷一 …", summary: "…" }] })   // 这一卷如果已经写完，顺便把摘要冻结')
    lines.push('```')
    lines.push('3. **拍板就是冻结。**`novel_freeze` 冻结之后，后面任何一次"再顺手改一下"都要显式 `force: true`——')
    lines.push('   这一步是整条流水线里唯一由人负责的环节，工具能做的是让"改回去"变成一个需要解释的动作。')
  } else if (stage === 'draft') {
    lines.push('```js')
    lines.push(`novel_context({ chapter: 1 })   // 装配 → 写 → 落盘`)
    lines.push(`novel_write({ chapter: 1, text, summary, ledger: { states: [...], items: [...], timeline: [...] }, status: 'draft' })`)
    lines.push('```')
    lines.push('')
    lines.push('正文核完再标定稿（那一刻台账才生效）：`novel_outline({ chapters: [{ no: 1, status: "final" }] })`')
  } else if (stage === 'dialogue') {
    const no = ctx.dialogue ? ctx.dialogue.card.no : 1
    lines.push('1. 把表里的「改后」逐条贴回正文——**只替换引号里的台词**，引号外的叙述一个字都不动。')
    lines.push('2. 整章替换落盘（摘要不用改，这类改动不改变发生过什么）：')
    lines.push('```js')
    lines.push(`novel_write({ chapter: ${no}, mode: 'replace', text: 改后的全文, summary: 原摘要, status: 'draft' })`)
    lines.push('```')
    lines.push('3. 改出来的新口头禅要写回人物卡，否则下一章又飘回同一条舌头：')
    lines.push('```js')
    lines.push(`novel_bible({ patch: { characters: [{ name: '…', voice: '总述', speech: { length: 'short', marks: ['没说完'], evade: '反问' }, tics: ['若是'], taboo: ['在下'] }] } })`)
    lines.push('```')
  } else if (stage === 'audit') {
    lines.push('```js')
    lines.push(`novel_reconcile({ scope: 'forward', arc: '卷一 …' })   // 开卷前：查缺`)
    lines.push(`novel_reconcile({ recent: 30 })                          // 卷末：查错`)
    lines.push('```')
    lines.push('')
    lines.push('只收"能指到章号和原文"的结论。核出来的问题分两类：台账漏记 → `novel_ledger` 补；正文写错 → 改正文。')
  }
  return lines
}

function acceptance(project, stage, ctx) {
  if (stage === 'skeleton') {
    return [
      '- `novel_status`：卷表每行都有「计划章数 / 计划字数」，下一步不再显示"还没有第 N 章的章卡"之前先看它。',
      '- `novel_audit focus=plan`：卷字数偏离不该是"计划为 0"。',
      '- 伏笔条的 `dueBy` 分布：中段收的线占三分之一以上，否则回骨架重排。',
    ]
  }
  if (stage === 'cards') {
    return [
      '- `novel_outline`：每张卡都有 goal/conflict/turn/ending，没有空字段。',
      '- `novel_audit focus=gate`：大纲字数朝 15% 走。',
      '- 连着两张卡的 goal 是同一件事 → 回去拆。',
    ]
  }
  if (stage === 'bio') {
    return [
      '- `novel_status` 的开书清单：主要人物那一项要动。',
      '- 把 voice 单独拿出来读一遍：去掉人名还认得出是谁吗？认不出就是没写。',
      '- `novel_bible` 里每个人至少一条关系。',
    ]
  }
  if (stage === 'calibrate') {
    const prose = ctx.target ? ctx.target.prose : true
    return [
      prose
        ? '- 句长/短句率/对话比的偏离都在 ±15% 以内（`novel_anchor` 能算出这几个数）。'
        : '- 字段结构没被合并成段落：还是"一行一条"，字段名都在。',
      '- 校准稿里没有新增的气味/触觉描写（搜一下"味""腥""凉"）。',
      '- 没有新增情节或设定；那四条"不许在这里动手"的，动了就退回。',
      '- 五层自查过一遍：情绪真空、塑料细节、有没有一处撑开、解释过度、对话直说——逐条回答"有/无"，再给 diff。',
    ]
  }
  if (stage === 'draft') {
    return ['- `novel_write` 回执里有摘要、有台账条目，状态按需标 final。', '- `novel_audit` 不再报"有正文但没有摘要"。']
  }
  if (stage === 'dialogue') {
    const d = ctx.dialogue ? ctx.dialogue.dialogue : null
    const now = d && d.spread != null ? `${d.spread.toFixed(1)} 字` : '—'
    const no = ctx.dialogue ? ctx.dialogue.card.no : 1
    return [
      `- 再跑一次 \`novel_handoff({ stage: 'dialogue', chapter: ${no} })\`：句均跨度要从 ${now} 拉到 **8 字以上**。同一个命令就是验收工具。`,
      '- 引号外的叙述没有动过（比对改前改后的总字数，应该几乎不变）。',
      `- 搜一遍禁词：${SOAP_LINES.join(' / ')} —— 一个都不该剩。`,
      '- `novel_bible` 里每个改过的角色，voice 都补上了句长上限和口头禅。',
    ]
  }
  return ['- 对账包落成文件，结论都能指到章号。', '- 前置对账里"这一卷要用的东西不在台账里"的那几条，逐条补掉或改章卡。']
}
