/**
 * 内容门禁：这些不是"写得好不好"，是**这段根本不该落盘**。
 *
 * 判据集移植自 dsh-novel-forge 的 lib/content-gate.js（思路与检查项），
 * 但每一项的数据源都换成这个插件自己的台账——它那边靠 facts/contract/cast，
 * 这边靠 characters / items / timeline / threads 四张账。
 *
 * 为什么值得单独一层：AI 味是"读起来别扭"，内容事故是"读者当场发现你在瞎写"。
 * 前者需要阈值和概率，后者命中就是命中，没有中间地带。所以这一层只做
 * **零容忍**的判定，不做密度、不给分数。
 *
 * 输出契约与 forge 对齐（blocking / warnings 两个数组，每项带 code + message），
 * 这样体检、写章回执、面板三处可以共用同一份结论，不必各写一套。
 */

import { clauseHits, findEngineeringLeaks, findPlaceholders, findSelfNarration, maskWhitelist, verbatimRepeat } from './text.js'

/**
 * @param project 项目
 * @param card    本章章卡
 * @param text    正文
 * @param opts    { writtenNo: 已写到第几章（用于判断"提前出场"） }
 * @returns { ok, blocking:[{code,message}], warnings:[{code,message}] }
 */
export function contentGate(project, card, text, opts = {}) {
  const blocking = []
  const warnings = []
  const body = String(text || '')
  const whitelist = (project.style && project.style.whitelist) || []
  // 白名单掩码只用一处实现（lib/text.js 的 maskWhitelist）。
  // 两条独立实现迟早会分叉：一处改了分隔处理、另一处没改，同一个词在一处生效、
  // 另一处不生效——这种"看起来两处都做了"的分叉最难查。
  const masked = maskWhitelist(body, whitelist)

  // ① 占位符：模型赶进度会留 TODO/待补，读者一眼看见
  const holes = findPlaceholders(masked)
  if (holes.length) {
    blocking.push({ code: 'placeholder', message: `正文里还有占位符没填：${holes.join('、')}` })
  }

  // ② 模型自言自语
  const self = findSelfNarration(masked)
  if (self.length) {
    blocking.push({ code: 'ai-self-narration', message: `正文里出现了模型的自我说明：${self.join('、')}` })
  }

  // ③ 工程术语泄漏（默认关：科技题材会系统性误报，见 text.js 里的说明）
  if (opts.engineeringLeak) {
    const leaks = findEngineeringLeaks(masked)
    if (leaks.length) {
      warnings.push({ code: 'engineering-leak', message: `正文里出现了工程术语：${leaks.join('、')}——除非这本书就是写这个的，否则是手滑` })
    }
  }

  // ④ 逐字重复（复制粘贴凑字数）
  const repeat = verbatimRepeat(body)
  if (repeat.adjacent.length) {
    blocking.push({ code: 'verbatim-repeat', message: `相邻两段一字不差：${repeat.adjacent[0]}…` })
  }
  if (repeat.repeated.length) {
    warnings.push({
      code: 'verbatim-repeat',
      message: `同一句在章内重复 ${repeat.repeated[0].count} 次：${repeat.repeated[0].text}…`,
    })
  }

  // ⑤ 隐藏角色泄底：还没揭面的人，名字不该出现在正文里
  const hidden = (project.characters || []).filter((c) => c && c.hidden)
  const leaked = hidden.filter((c) => c.name && clauseHits(masked, c.name) > 0)
  if (leaked.length) {
    blocking.push({
      code: 'hidden-character-leaked',
      message: `还没揭面的角色出现在正文里：${leaked.map((c) => c.name).join('、')}——要么改掉这个称呼，要么把 hidden 去掉（那意味着这一章就揭了）`,
    })
  }

  // ⑥ 已死角色出场：台账里记了"死"，正文里还让他说话做事
  const dead = (project.facts || []).filter((f) => f && f.kind === 'state' && isDeath(f.text))
  if (dead.length) {
    const names = new Set()
    for (const fact of dead) {
      const who = String(fact.who || '').trim()
      if (who && clauseHits(masked, who) > 0) names.add(who)
    }
    if (names.size) {
      warnings.push({
        code: 'dead-character-present',
        message: `台账里已记为死亡的角色出现在正文里：${[...names].join('、')}——回忆、遗物、同名的人都可以，但别让他真开口`,
      })
    }
  }

  // ⑦ 本章禁项：章卡上写明的"不许出现"
  // 用**未掩码**的正文匹配：白名单说的是"这是我惯用的写法"，禁项说的是"这一章不许出现"，
  // 前者是全书级偏好、后者是本章硬规矩。如果禁项也走掩码，作者只要把词登记进白名单，
  // 禁项就永远不响——那是最坏的一种静默失效。
  const banned = (card && card.banned) || []
  const hitBanned = banned.filter((term) => term && body.includes(term))
  if (hitBanned.length) {
    warnings.push({ code: 'banned-term', message: `命中本章禁项：${hitBanned.join('、')}——细纲里写明了这一章不能出现这些` })
  }

  return { ok: blocking.length === 0, blocking, warnings }
}

/** 一条事实是不是"这个人死了"。台账里的状态是自由文本，只能靠词面判。 */
function isDeath(text) {
  const s = String(text || '')
  return /(死了|已死|死亡|身亡|阵亡|断气|咽气|没了呼吸|尸体|遇害|牺牲)/.test(s) && !/(假死|没死|还活着|未死)/.test(s)
}
