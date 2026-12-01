#!/usr/bin/env node
/**
 * 记忆层（台账 / 上下文包 / 人物声音）的回归夹具：C9–C12、D6–D11。
 *
 * 为什么单独一份文件：这十条全部属于"**输出看着正常、其实少了一块**"这一类：
 *   · 上下文包里这个人一条状态都没有（C9）；
 *   · 一把已经沉海的道具被写成「持有者 未记」，于是模型给它补了个新主人（C10）；
 *   · 前置对账报「没有已入账的状态记录」，而那句话的正上方就写着那条状态（C11）；
 *   · 同一章的两条时间锚互相比，报出一段"第 4 章退到第 4 章"的回叙（C12）；
 *   · 上一章原文那行凭空消失（D6）；章卡点 8 个人只给 6 个、还一声不吭（D7）；
 *   · 包自称「预算 2000 · 实际 2108」（D8）；
 *   · 说了两句台词的人被列进「一句台词都没有」（D9）；
 *   · voiceStages.from 写成「三十」→ 静默从第一章生效（D10）；
 *   · order 写成「第41天」→ 那条锚从倒流检查里消失，两头都不吭声（D11）。
 *
 * 每一条都对应一个**能变红**的断言（把实现改回去就红，见各节注释里写的"改坏它"）。
 * 夹具全部落在 os.tmpdir()，不碰真实书库；跑完删干净。
 *
 * 单独可跑：node tools/verify-memory-fix.mjs（有失败 exit 1）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildForwardPack,
  ledgerConflicts,
  normalizeItem,
  normalizeTimeline,
  renderLedger,
  renderSlice,
  viewLedger,
} from '../lib/ledger.js'
import { buildContext } from '../lib/context.js'
import { normalizeStages, renderVoice, resolveVoice, speechLines, stageLines, voiceReport } from '../lib/speech.js'
import { chapterFileRel, normalizeProject } from '../lib/store.js'

const problems = []
let passed = 0

function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return
  }
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 400)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

// ---------------------------------------------------------------------------
// 夹具根目录：全部落在 %TEMP%，跑完删掉。真实书库（DSH_HOME/novelist）一个字节都不碰。
// ---------------------------------------------------------------------------
const ROOT = path.join(os.tmpdir(), `novelist-memory-verify-${process.pid.toString(36)}-${Date.now().toString(36)}`)
fs.mkdirSync(ROOT, { recursive: true })
const makeDir = (name) => {
  const dir = path.join(ROOT, name)
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
  return dir
}
const writeChapter = (dir, card, text) => {
  const abs = path.join(dir, chapterFileRel(card))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text, 'utf8')
  return abs
}
const hasOwn = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key)
const sectionOf = (text, from, to) => {
  const i = text.indexOf(from)
  if (i < 0) return ''
  const j = to ? text.indexOf(to, i + from.length) : -1
  return j < 0 ? text.slice(i) : text.slice(i, j)
}

try {
  // ===========================================================================
  // C9 · perWho 不许把"已入账"挤掉
  //
  // 改坏它：把 viewLedger 里 "给最近一条已入账钉一个必留席位" 那三行删掉，
  // 下面 [1][2][3] 全红（latestCommitted 变 null，包里那行状态消失）。
  // ===========================================================================
  console.log('\n[C9] statePerWho=2 不许把已入账的状态挤掉')
  {
    const dir = makeDir('c9')
    const project = normalizeProject({
      title: 'C9 夹具',
      slug: 'c9',
      chapterWords: 2000,
      chapters: [
        { no: 20, title: '第20章', status: 'final', words: 2100, summary: '骨裂' },
        { no: 25, title: '第25章', status: 'draft', words: 2100, summary: '草稿' },
        { no: 26, title: '第26章', status: 'draft', words: 2100, summary: '草稿' },
        { no: 27, title: '第27章', status: 'planned', words: 0, goal: '出城', conflict: '守门人', turn: '身份暴露', characters: ['王五'] },
      ],
      characters: [{ name: '王五', important: true }, { name: '赵六', important: true }],
      facts: [
        { text: '左腕骨裂，握不住刀', who: '王五', at: 20, kind: 'state' },
        { text: '左手缠了布条', who: '王五', at: 25, kind: 'state' },
        { text: '夜里咳血', who: '王五', at: 26, kind: 'state' },
        // 只有草稿章记录的人：不该被"补一条已入账"这件事带出来
        { text: '右肩脱臼', who: '赵六', at: 26, kind: 'state' },
      ],
    })
    const view = viewLedger(project, { chapter: 27, mode: 'snapshot', who: ['王五'], keys: ['王五'], perWho: 2 })
    const chen = view.states.find((s) => s.who === '王五')
    check(Boolean(chen && chen.latestCommitted), '① 最新两条都是草稿时，latestCommitted 仍然拿得到', JSON.stringify(chen && chen.entries.map((e) => `${e.at}:${e.committed}`)))
    check(chen && chen.latestCommitted && chen.latestCommitted.at === 20, '② latestCommitted 是第 20 章那条定稿（不是 null）', chen && chen.latestCommitted && chen.latestCommitted.at)
    const slice = renderSlice(view, { maxState: 4, maxItems: 6 })
    check(slice.includes('王五｜第20章｜状态：左腕骨裂'), '③ 切片里有「王五｜第20章｜状态：左腕骨裂」', slice.slice(0, 200))
    check(!slice.includes('赵六｜'), '④ 只有草稿记录的人不该出现在「角色状态」里（没有已入账可给）', slice.slice(0, 200))

    const pack = buildContext(project, dir, { chapter: 27, budget: 12000 })
    check(pack.text.includes('- 王五｜第20章｜状态：左腕骨裂'), '⑤ 装配出来的包里真有这条状态（端到端）', '')
    check(pack.text.includes('夜里咳血') && pack.text.includes('左手缠了布条'), '⑥ 两条草稿仍然在隔离区里列着（没被"补一条"顶掉）', '')
    check(pack.ledger.states === 1, '⑦ 台账统计：只有王五一个人有已入账状态', JSON.stringify(pack.ledger))

    // 没有草稿插队时，perWho 的上限照旧生效（别把"必留一条"写成"全给"）
    const five = normalizeProject({
      title: 'C9b',
      chapters: [10, 11, 12, 13, 14].map((no) => ({ no, title: `第${no}章`, status: 'final', words: 2100 })),
      characters: [{ name: '王五' }],
      facts: [10, 11, 12, 13, 14].map((at) => ({ text: `第${at}章的状态`, who: '王五', at })),
    })
    const v5 = viewLedger(five, { chapter: 15, mode: 'snapshot', perWho: 2 })
    check(v5.states[0].entries.length === 2, '⑧ 没有草稿插队时 perWho 照样只留 2 条', String(v5.states[0].entries.length))
  }

  // ===========================================================================
  // C10 · holder:'' = 丢了/销毁，不是"没记"
  //
  // 改坏它：normalizeItem 里改回 `holder: str(source.holder || ...)` 无条件写字，
  // 再把这几个渲染点的 holderState() 改回 `x.holder || '未记'`，[1]–[9] 全红。
  // ===========================================================================
  console.log('\n[C10] 空 holder（丢失/销毁）不许读成"没记"')
  {
    const bare = normalizeItem({ name: '裂纹扳手' })
    const lost = normalizeItem({ name: '裂纹扳手', holder: '' })
    const held = normalizeItem({ name: '裂纹扳手', who: '小满' })
    check(bare && !hasOwn(bare, 'holder'), '① 没写 holder → 条上没有 holder 键（undefined，不是空串）', JSON.stringify(bare))
    check(lost && hasOwn(lost, 'holder') && lost.holder === '', '② 写了 holder:"" → 条上有 holder 键、值为空串（=丢了）', JSON.stringify(lost))
    check(held && held.holder === '小满', '③ holder 的别名（who/owner）照旧认', JSON.stringify(held))

    const project = normalizeProject({
      title: 'C10 夹具',
      chapters: [
        { no: 3, title: '第3章', status: 'final', words: 2100, arc: 'a1' },
        { no: 40, title: '第40章', status: 'final', words: 2100, arc: 'a1' },
        { no: 41, title: '第41章', status: 'planned', words: 0, arc: 'a1', characters: ['小满'], goal: '去取裂纹扳手，顺便带上铜钥匙' },
      ],
      arcs: [{ id: 'a1', title: '卷一', status: 'active' }],
      characters: [{ name: '小满' }],
      items: [
        { name: '裂纹扳手', holder: '小满', at: 3 },
        { name: '裂纹扳手', holder: '', at: 40 },
        { name: '铜钥匙', at: 5 },
      ],
    })
    const byAt = (at) => project.items.find((i) => i.at === at)
    check(hasOwn(byAt(3), 'holder') && byAt(3).holder === '小满', '④ 经过 normalizeProject 之后，有主人的那手还在', JSON.stringify(byAt(3)))
    check(hasOwn(byAt(40), 'holder') && byAt(40).holder === '', '⑤ 经过 normalizeProject 之后，空串仍然是空串（没被洗成 undefined）', JSON.stringify(byAt(40)))
    check(!hasOwn(byAt(5), 'holder'), '⑥ 经过 normalizeProject 之后，"没记"仍然没有 holder 键', JSON.stringify(byAt(5)))

    const slice = renderSlice(viewLedger(project, { chapter: 41, mode: 'snapshot' }), { maxItems: 6 })
    check(slice.includes('裂纹扳手') && slice.includes('已丢失'), '⑦ 切片里丢失的那一手写成"已丢失/已销毁"', sectionOf(slice, '道具'))
    check(!/裂纹扳手：持有者 未记/.test(slice), '⑧ 切片里不再把丢失写成「持有者 未记」', sectionOf(slice, '道具'))
    check(/铜钥匙：持有者 未记/.test(slice), '⑨ 真正没记的那件仍然写「持有者 未记」（没有一刀切成"已丢失"）', sectionOf(slice, '道具'))

    const ledgerText = renderLedger(project)
    const itemBlock = sectionOf(ledgerText, '## 道具', '## 时间线')
    check(itemBlock.includes('已丢失/已销毁'), '⑩ 台账页的持有者链里写着"已丢失/已销毁"', itemBlock)
    check(/第5章：持有者 未记/.test(itemBlock), '⑪ 台账页里"没记"仍然是"未记"', itemBlock)

    const fwd = buildForwardPack(project)
    const fwdItems = sectionOf(fwd.text, '### 道具', '### 时间锚')
    check(fwdItems.includes('已丢失/已销毁'), '⑫ 前置对账不说"没有持有者记录"（那是催人补主人）', fwdItems)
    check(!/裂纹扳手：\*\*没有持有者记录\*\*/.test(fwdItems), '⑬ 丢失的扳手不再被标成"没有持有者记录"', fwdItems)
    check(/铜钥匙：\*\*没有持有者记录\*\*/.test(fwdItems) && fwdItems.includes('⚠ 无主'), '⑭ 真没记的铜钥匙仍然报"没有持有者记录 ⚠ 无主"', fwdItems)
  }

  // ===========================================================================
  // C11 · 前置对账用 latestCommitted（和"什么算已入账"同一个口径）
  //
  // 改坏它：buildForwardPack 里 stateOf 改回 `s.latest`、castGaps 改回 `!latest.committed`，
  // [1][2] 红（王五被报"没有已入账的状态记录"）。
  // ===========================================================================
  console.log('\n[C11] 前置对账只认已入账，不认"最新一条"')
  {
    const project = normalizeProject({
      title: 'C11 夹具',
      chapters: [
        { no: 30, title: '第30章', status: 'final', words: 2100, arc: 'a1' },
        { no: 31, title: '第31章', status: 'draft', words: 2100, arc: 'a1' },
        { no: 32, title: '第32章', status: 'planned', words: 0, arc: 'a1', characters: ['王五', '赵六'], goal: '出发' },
      ],
      arcs: [{ id: 'a1', title: '卷一', status: 'active' }],
      characters: [{ name: '王五' }, { name: '赵六' }],
      facts: [
        { text: '左腕骨裂', who: '王五', at: 30 },
        { text: '左腕已经能活动', who: '王五', at: 31 },
      ],
    })
    const fwd = buildForwardPack(project)
    check(fwd.castGaps === 1, '① 只有真的没记录的赵六算缺（王五有第 30 章那条定稿）', String(fwd.castGaps))
    check(fwd.text.includes('王五：最后一次状态在第30章'), '② 王五后面写的是「最后一次状态在第30章 —— 左腕骨裂」', sectionOf(fwd.text, '### 出场人物', '### 伏笔'))
    check(/赵六\*\*：没有已入账的状态记录/.test(fwd.text), '③ 赵六仍然被点名"没有已入账的状态记录"', sectionOf(fwd.text, '### 出场人物', '### 伏笔'))
    check(!/王五\*\*：没有已入账/.test(fwd.text), '④ 王五不再被误报', sectionOf(fwd.text, '### 出场人物', '### 伏笔'))
  }

  // ===========================================================================
  // C12 · 同章锚不互相比较；回叙标记按整段认
  //
  // 改坏它：把 `if (cur.at === prev.at) continue` 删掉 → [1] 红；
  // 把 marked 改回只看 `cur.note` → [2][3] 红。
  // ===========================================================================
  console.log('\n[C12] 时间线：同章锚不互相比，回叙标记按整段认')
  {
    const mk = (title, timeline) =>
      normalizeProject({
        title,
        chapters: [3, 4, 5, 6].map((no) => ({ no, title: `第${no}章`, status: 'final', words: 2100 })),
        timeline,
      })
    const codes = (project) => ledgerConflicts(project).map((c) => `${c.level}/${c.code}`)
    const items = (project) => ledgerConflicts(project).map((c) => c.items.join(' ')).join('\n')

    const same = mk('C12a', [
      { when: '第3章 清晨', at: 3, order: 10 },
      { when: '第4章 清晨', at: 4, order: 11 },
      { when: '第4章 夜', at: 4, order: 9 },
      { when: '第5章 清晨', at: 5, order: 12 },
    ])
    check(codes(same).length === 0, '① 同章两条锚（11 → 9）不报任何东西（以前报"第4章插了一段回叙"）', codes(same) + ' ' + items(same))

    const deep = mk('C12b', [
      { when: '第3章', at: 3, order: 100 },
      { when: '第4章', at: 4, order: 60 },
      { when: '第5章', at: 5, order: 50, note: '回叙' },
      { when: '第6章', at: 6, order: 40 },
    ])
    check(codes(deep).includes('info/timeline-recall') && !codes(deep).includes('bad/timeline'), '② 回叙标在倒退段第 2 条也认（按段认，不是只看第一条）', codes(deep) + ' ' + items(deep))
    check(items(deep).includes('按倒叙处理'), '③ 那条信息里写清了"按倒叙处理"', items(deep))

    const silent = mk('C12c', [
      { when: '第3章', at: 3, order: 100 },
      { when: '第4章', at: 4, order: 60 },
      { when: '第5章', at: 5, order: 50 },
      { when: '第6章', at: 6, order: 40 },
    ])
    check(codes(silent).includes('bad/timeline'), '④ 一路退下去回不来的仍然报倒流（没有一并放过）', codes(silent) + ' ' + items(silent))

    const back = mk('C12d', [
      { when: '第3章', at: 3, order: 100 },
      { when: '第4章', at: 4, order: 60 },
      { when: '第5章', at: 5, order: 100 },
    ])
    check(codes(back).includes('info/timeline-recall') && !codes(back).includes('bad/timeline'), '⑤ 退回去又回到主线的，仍然只报回叙（不误判成倒流）', codes(back) + ' ' + items(back))
  }

  // ===========================================================================
  // D6 · 上一章卡上 file 为空、文件在约定路径上时，包头要给路径
  //
  // 改坏它：localHint 那行改回 `prev && prev.file ? … : ''` → [1][2] 红。
  // ===========================================================================
  console.log('\n[D6] 上一章 file 为空但文件在盘上：包头照样给路径')
  {
    const dir = makeDir('d6')
    const project = normalizeProject({
      title: 'D6 夹具',
      chapters: [
        { no: 26, title: '第26章', status: 'draft', words: 26, summary: '雪夜' }, // 注意：没有 file
        { no: 27, title: '第27章', status: 'planned', words: 0, goal: '进城', conflict: '守门人', turn: '被认出来' },
      ],
    })
    const card26 = project.chapters.find((c) => c.no === 26)
    const abs = writeChapter(dir, card26, '他推开门。\n\n雪落进来，落在刀上。')
    const pack = buildContext(project, dir, { chapter: 27, budget: 12000 })
    check(pack.text.includes('上一章原文'), '① 包头有「上一章原文」这一行', pack.text.split('\n').filter((l) => l.startsWith('> ')).join(' | '))
    check(pack.text.includes(abs), '② 那一行给的是 readChapterText 真正读到的绝对路径', abs)
    check(pack.text.includes('雪落进来'), '③ 上一章结尾原文也在包里（这一条本来就对，一起钉住）', '')

    // 卡上记了 file 的老书：行为不变（smoke 里那条断言靠它）
    const withFile = normalizeProject({
      title: 'D6b',
      chapters: [
        { no: 26, title: '第26章', status: 'draft', words: 26, summary: '雪夜', file: 'chapters/026-第26章.md' },
        { no: 27, title: '第27章', status: 'planned', words: 0, goal: 'g', conflict: 'c', turn: 't' },
      ],
    })
    const pack2 = buildContext(withFile, dir, { chapter: 27, budget: 12000 })
    check(pack2.text.includes('上一章原文') && pack2.text.includes(abs), '④ 卡上记了 file 时路径照旧写出来', '')

    // 一个字都没有的书：不许凭空写一行路径
    const empty = makeDir('d6-empty')
    const pack3 = buildContext(
      normalizeProject({
        title: 'D6c',
        chapters: [
          { no: 26, title: '第26章', status: 'planned', words: 0 },
          { no: 27, title: '第27章', status: 'planned', words: 0, goal: 'g', conflict: 'c', turn: 't' },
        ],
      }),
      empty,
      { chapter: 27, budget: 12000 },
    )
    check(!pack3.text.includes('上一章原文'), '⑤ 上一章根本没正文时不写这一行（不编路径）', '')
  }

  // ===========================================================================
  // D7 · 在场人物截断要记账并说出来
  //
  // 改坏它：把 `if (dropped.length)` 那一段删掉（或 extraOmitted 不并进 omitted）
  // → [2][3][4] 红。
  // ===========================================================================
  console.log('\n[D7] 章卡点 8 个人只给 6 个：要说出还有谁')
  {
    const dir = makeDir('d7')
    const names = ['王五', '赵六', '小满', '李四', '张三', '阿罗', '孙姑娘', '老吴']
    const project = normalizeProject({
      title: 'D7 夹具',
      chapters: [{ no: 5, title: '第5章', status: 'planned', words: 0, characters: names, goal: 'g', conflict: 'c', turn: 't' }],
      characters: names.map((name) => ({ name, voice: `低声-${name}` })),
    })
    const pack = buildContext(project, dir, { chapter: 5, budget: 40000 })
    const shown = names.filter((n) => pack.text.includes(`### ${n}`))
    check(shown.length === 6, '① 这一节仍然最多列 6 个人（上限没动）', shown.join('、'))
    check(/另外 2 人没列/.test(pack.text), '② 包里有一句「另外 2 人没列」', sectionOf(pack.text, '6 · 章层', '7 · 待回收'))
    // 只看那一句本身：孙姑娘/老吴在章卡行里也出现过，拿整包 includes 判断会漏掉"没说"这一种
    const noteLine = sectionOf(pack.text, '这一节最多列', '）')
    check(noteLine.includes('孙姑娘') && noteLine.includes('老吴'), '③ 那一句里点出了没列的那 2 个人', noteLine)
    check(
      pack.omitted.some((x) => String(x).includes('在场人物')),
      '④ pack.omitted 里记了一笔（面板/回执能看到这一包少了什么）',
      JSON.stringify(pack.omitted),
    )

    const small = normalizeProject({
      title: 'D7b',
      chapters: [{ no: 5, title: '第5章', status: 'planned', words: 0, characters: names.slice(0, 4), goal: 'g', conflict: 'c', turn: 't' }],
      characters: names.slice(0, 4).map((name) => ({ name })),
    })
    const pack2 = buildContext(small, dir, { chapter: 5, budget: 40000 })
    check(!/另外 \d+ 人没列/.test(pack2.text) && !pack2.omitted.some((x) => String(x).includes('在场人物')), '⑤ 人够的时候不多嘴', JSON.stringify(pack2.omitted))
  }

  // ===========================================================================
  // D8 · head 的真实长度进预算；自称的数字 == 真实长度
  //
  // 夹具必须是长路径（书目录的绝对路径在 head 里）。改坏它：packBudget 改回
  // `budget - 380 - 220` 的写法 → [3][4] 红（2000 预算印出 2062/2064）。
  // ===========================================================================
  console.log('\n[D8] 长路径书：自称「预算 N」时实际不许超 N，且数字要真')
  {
    const deep = path.join(
      ROOT,
      'novelist-fixture-with-a-deliberately-long-directory-name-for-the-budget-check-2026-12',
      'another-rather-long-segment-so-the-head-line-gets-long',
      'book',
    )
    fs.mkdirSync(path.join(deep, 'chapters'), { recursive: true })
    const chapters = []
    for (let no = 11; no <= 40; no += 1) {
      chapters.push({ no, title: `第${no}章·${'长夜将尽'.repeat(3)}`, status: 'final', words: 2100, summary: '他往前走了一步，雪更大了。'.repeat(6), arc: 'a1' })
    }
    chapters.push({ no: 41, title: '第41章·长夜将尽再长一些', status: 'planned', words: 0, arc: 'a1', characters: ['王五', '赵六'], goal: '进城', conflict: '守门人', turn: '身份暴露', ending: '枪响' })
    const project = normalizeProject({
      title: '一个名字很长很长的夹具书用于把包头撑起来',
      slug: 'd8',
      chapterWords: 2000,
      chapters,
      arcs: [{ id: 'a1', title: '卷一 漫长的夜', status: 'active', goal: '进城', beats: ['出山', '遇袭', '过河', '进城', '见血', '收尾'], summary: '他一路往南。'.repeat(40), expectedChapters: 40 }],
      characters: ['王五', '赵六', '小满', '李四', '张三', '阿罗'].map((name) => ({
        name,
        role: '配角',
        voice: '低声',
        tics: ['别急'],
        taboo: ['放心'],
        speech: { length: 'short', marks: ['省略'] },
      })),
      threads: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ id: `t${i}`, title: `线${i}：什么什么`, plantedAt: i, dueBy: 41 + i, status: 'open' })),
      world: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ topic: `规则${i}`, rule: '这一条规则的正文写得长一点，用来占字符。'.repeat(3), revealed: i < 7 })),
      style: { tone: '冷硬', voice: '短句', sample: '雪落在刀上。'.repeat(40) },
      facts: [{ text: '左腕骨裂', who: '王五', at: 11 }],
      items: [{ name: '裂纹扳手', holder: '小满', at: 12 }],
      timeline: [{ when: '第 40 天 夜', at: 40, order: 40 }],
    })
    check(deep.length >= 120, '① 夹具路径够长（这条 bug 只在长路径下露头）', `dir 只有 ${deep.length} 字符`)
    for (const budget of [2000, 2400]) {
      const pack = buildContext(project, deep, { chapter: 41, budget })
      const headLine = pack.text.split('\n')[2] || ''
      check(pack.used <= pack.budget, `② 预算 ${budget}：实际不超过预算（旧写法在 2000 时印出 2062）`, headLine)
      check(pack.used === pack.text.length, `③ 预算 ${budget}：报出去的 used 就是 text.length`, `${pack.used} vs ${pack.text.length}`)
      check(headLine.includes(`实际 ${pack.text.length} 字符`), `④ 预算 ${budget}：包头印的数字 == 真实长度（旧写法印 2064，实际 2062）`, headLine)
    }
    const shortDir = makeDir('d8-short')
    const packShort = buildContext(project, shortDir, { chapter: 41, budget: 2000 })
    check(packShort.used <= packShort.budget && packShort.used === packShort.text.length, '⑤ 短路径的书同样自洽（没为了长路径把短路径写坏）', packShort.text.split('\n')[2])
  }

  // ===========================================================================
  // D9 · 有台词但样本少 ≠ 一句台词都没有
  //
  // 改坏它：voiceReport 里删掉"全书再归属一次"那一段（改回只用按章 rows）
  // → [1][2][3][4] 红（赵六 0 句且被列进"一句台词都没有"）。
  // ===========================================================================
  console.log('\n[D9] 「有台词但样本少」与「一句台词都没有」分开说')
  {
    const t1 = [
      '王五说：“走吧，雪要大了。”',
      '赵六说：“再等等。”',
      '王五说：“等什么？”',
      '王五说：“他们不会来了。”',
      '赵六说：“会来的。”',
      '王五说：“你总是这么说。”',
      '王五说：“上一次也是。”',
      '王五说：“走吧。”',
      '小满站在门口，看着他们两个人，没有开口。',
      '王五说：“听见没有。”',
      '李四说：“我也去。”',
    ].join('\n\n')
    const t2 = [
      '王五说：“天亮了。”',
      '赵六说：“嗯。”',
      '王五说：“走。”',
      '王五说：“别回头。”',
      '赵六说：“知道了。”',
      '王五说：“到了叫我。”',
      '王五说：“闭眼。”',
      '王五说：“到了。”',
    ].join('\n\n')
    const project = normalizeProject({
      title: 'D9 夹具',
      characters: [
        { name: '王五', speech: { length: 'short' } },
        { name: '赵六', speech: { length: 'long' } },
        { name: '小满', speech: { length: 'short' } },
        { name: '李四', speech: { length: 'short', marks: ['反问'] } },
      ],
    })
    const rep = voiceReport(project, [{ no: 1, text: t1 }, { no: 2, text: t2 }])
    const chen = rep.rows.find((r) => r.name === '王五')
    const crow = rep.rows.find((r) => r.name === '赵六')
    check(chen && chen.print && chen.print.n === 13, '① 王五 13 句（全书一口径）', chen && chen.print && chen.print.n)
    check(crow && crow.print && crow.print.n === 4, '② 赵六的 4 句（每章 2 句）不再被"每章 3 句"的阈值吞掉（以前 0）', crow && crow.print && crow.print.n)
    check(rep.silent.length === 1 && rep.silent[0].name === '小满', '③ 「一句台词都没有」只剩真的没开口的小满', rep.silent.map((r) => r.name).join('、'))
    check(rep.thin.length === 1 && rep.thin[0].name === '李四', '④ 只说了一句的李四进「有台词但样本少」', rep.thin.map((r) => r.name).join('、'))
    check(rep.thinLines === 1, '⑤ 被 3 句阈值滤掉的台词条数算得出来（1 条）', String(rep.thinLines))
    const view = renderVoice(rep)
    const silentBlock = sectionOf(view, '### 登记了却一句台词都没有')
    check(silentBlock.includes('小满') && !silentBlock.includes('赵六'), '⑥ 报告里「一句台词都没有」那节不再点赵六', silentBlock)
    check(view.includes('其中 1 条属于台词不足 3 句的人'), '⑦ 报告头把差额说清楚（表头和表身同一个口径）', view.split('\n').slice(0, 6).join(' | '))
    check(sectionOf(view, '### 有台词、但少到判不了').includes('李四'), '⑧ 报告里有一节专门列"少到判不了"的人', sectionOf(view, '### 有台词、但少到判不了', '###'))
    check(!/\|\s*李四\s*\|/.test(sectionOf(view, '| 人物 |', '###')), '⑨ 指标表里不再给"少到判不了"的人印一行 0', sectionOf(view, '| 人物 |', '###').slice(0, 300))

    // 旁证看不出来的那种（"李四笑了一下，说：“…”" —— 归属认得，但"名字紧跟言说动词"这条
    // 旁证不成立）。这时仍然要把条数交代出来，不许让那 1 条台词凭空消失。
    const vague = normalizeProject({ title: 'D9c', characters: [{ name: '王五' }, { name: '李四' }] })
    const t3 = ['王五说：“走。”', '王五说：“别停。”', '王五说：“到了。”', '李四笑了一下，说：“我也去。”'].join('\n\n')
    const rep3 = voiceReport(vague, [{ no: 1, text: t3 }])
    const view3 = renderVoice(rep3)
    check(rep3.thinLines === 1 && rep3.thin.length === 0, '⑩ 认不出具体是谁的那种"太少台词"也算得出来（1 条）', `${rep3.thinLines}/${rep3.thin.length}`)
    check(/另有 1 条台词属于台词不足 3 句的人/.test(view3), '⑪ 报告里交代了这一条（既不在表里，也不算"一句都没有"）', view3.split('\n').filter((l) => l.includes('另有')).join(' | '))
  }

  // ===========================================================================
  // D10 · voiceStages.from 非法 = 不生效（不是"第 1 章起"）
  //
  // 改坏它：normalizeStages 里改回 `Math.max(1, Number(raw.from) || 0)` 那一行
  // → [1][3][4][5][6] 红（from 变 1、第 5 章就套用了 long）。
  // ===========================================================================
  console.log('\n[D10] voiceStages.from 非法：不生效 + 说出来')
  {
    const bad = normalizeStages([{ from: '三十', note: '他残了', speech: { length: 'long' } }])
    check(bad.length === 1 && bad[0].invalid === true && bad[0].from === 0, '① from:"三十" 标成 invalid、from 0（不是悄悄变成 1）', JSON.stringify(bad))
    check(bad[0] && bad[0].fromRaw === '三十', '② 原文「三十」留住了（不然报不出"写的是什么"）', JSON.stringify(bad[0] && bad[0].fromRaw))
    check(normalizeStages([{ from: '第30章', speech: { length: 'long' } }])[0].from === 30, '③ from:"第30章" 能解析成 30（模型常这么写）', JSON.stringify(normalizeStages([{ from: '第30章' }])[0]))
    const again = normalizeStages(normalizeStages([{ from: '三十', speech: { length: 'long' } }]))
    check(again[0] && again[0].invalid === true && again[0].fromRaw === '三十', '④ 归一化是幂等的：读盘再存一轮不会把「三十」洗成「0」', JSON.stringify(again[0]))

    const person = normalizeProject({
      title: 'D10 夹具',
      characters: [{ name: '赵六', speech: { length: 'short' }, voiceStages: [{ from: '三十', note: '他残了', speech: { length: 'long' } }] }],
    }).characters[0]
    check(resolveVoice(person, 5).speech.length === 'short', '⑤ 第 5 章用的是基础值 short（以前从第 1 章起就套了 long）', resolveVoice(person, 5).speech.length)
    check(resolveVoice(person, 5).applied.length === 0, '⑥ 非法阶段不进 applied', JSON.stringify(resolveVoice(person, 5).applied))
    check(resolveVoice(person, 40).speech.length === 'short', '⑦ 第 40 章也一样，它永远不会生效', resolveVoice(person, 40).speech.length)
    const stages = stageLines(person)
    check(stages.some((l) => l.includes('没有生效') && l.includes('三十')), '⑧ 设定集（stageLines）里点名说它没生效', stages.join(' | '))
    check(speechLines(person, 40).some((l) => l.includes('没有生效')), '⑨ 上下文包的人物小节也提一句（写的时候能看见）', speechLines(person, 40).join(' | '))
    const rep = voiceReport(person ? { characters: [person] } : { characters: [] }, [])
    check(rep.rows[0].issues.some((i) => i.code === 'stage-invalid'), '⑩ 声音体检把它当成一条 issue 报出来', JSON.stringify(rep.rows[0].issues))

    const good = normalizeProject({
      title: 'D10b',
      characters: [{ name: '赵六', speech: { length: 'short' }, voiceStages: [{ from: 30, note: '他残了', speech: { length: 'long' } }] }],
    }).characters[0]
    check(resolveVoice(good, 5).speech.length === 'short' && resolveVoice(good, 40).speech.length === 'long', '⑪ 合法的 from 照旧生效（第 5 章 short → 第 40 章 long）', `${resolveVoice(good, 5).speech.length}/${resolveVoice(good, 40).speech.length}`)
    check(stageLines(good).some((l) => l.includes('第30章起') && l.includes('台词长度→长')), '⑫ 合法阶段的渲染用中文档位（不是 "long"）', stageLines(good).join(' | '))
  }

  // ===========================================================================
  // D11 · order 写成「第41天」要能解析（解析不了的要报）
  //
  // 改坏它：normalizeTimeline 里 order 改回 `num(source.order)`、orderRaw 不设
  // → [1][2][3][4] 红（倒流查不出来、渲染里 order 也不显示）。
  // ===========================================================================
  console.log('\n[D11] 时间锚的 order：「第41天」要认，「入夜前」要报')
  {
    check(normalizeTimeline({ when: 'x', at: 40, order: '第41天' }).order === 41, '①「第41天」→ 41', JSON.stringify(normalizeTimeline({ when: 'x', at: 40, order: '第41天' })))
    check(normalizeTimeline({ when: 'x', at: 40, order: '41天' }).order === 41, '②「41天」→ 41', '')
    check(normalizeTimeline({ when: 'x', at: 40, order: '第 41 天' }).order === 41, '③「第 41 天」→ 41（中间的空格）', '')
    check(normalizeTimeline({ when: 'x', at: 40, order: 41 }).order === 41, '④ 数字 41 照旧', '')

    const project = normalizeProject({
      title: 'D11 夹具',
      chapters: [38, 39, 40, 41].map((no) => ({ no, title: `第${no}章`, status: 'final', words: 2100 })),
      timeline: [
        { when: '第38章 清晨', at: 38, order: 41 },
        { when: '第39章 夜', at: 39, order: '第42天' },
        { when: '第40章 夜', at: 40, order: '第41天' },
        { when: '第41章 夜', at: 41, order: '第40天' },
      ],
    })
    const conflicts = ledgerConflicts(project)
    check(conflicts.some((c) => c.code === 'timeline' && c.level === 'bad'), '⑤ 「第N天」写法的 order 真的进了倒流检查（42→40 报出来了）', JSON.stringify(conflicts.map((c) => `${c.level}/${c.code}`)))
    const ledgerText = renderLedger(project)
    check(ledgerText.includes('（order 42）') && ledgerText.includes('（order 40）'), '⑥ 台账页把解析出来的 order 显示出来（以前整条不显示）', sectionOf(ledgerText, '## 时间线', '## 伏笔'))

    const bad = normalizeProject({
      title: 'D11b',
      chapters: [8, 9, 10].map((no) => ({ no, title: `第${no}章`, status: 'final', words: 2100 })),
      timeline: [
        { when: '第8章 清晨', at: 8, order: 20 },
        { when: '第9章 入夜前', at: 9, order: '入夜前' },
        { when: '第10章 夜', at: 10, order: '第22天' },
      ],
    })
    const badConflicts = ledgerConflicts(bad)
    const orderReport = badConflicts.find((c) => c.code === 'timeline-order')
    check(Boolean(orderReport), '⑦ 解析不出的 order 有一条专门的告警（不许静默丢弃）', JSON.stringify(badConflicts.map((c) => `${c.level}/${c.code}`)))
    check(orderReport && orderReport.items.join(' ').includes('入夜前') && orderReport.items.join(' ').includes('第9章'), '⑧ 告警里点出章号和原文', orderReport ? orderReport.items.join(' | ') : '')
    check(sectionOf(renderLedger(bad), '## 时间线', '##').includes('order「入夜前」解析不出'), '⑨ 台账页里也标着"解析不出"，不是干脆不显示', sectionOf(renderLedger(bad), '## 时间线', '##'))

    const clean = normalizeProject({
      title: 'D11c',
      chapters: [1, 2, 3].map((no) => ({ no, title: `第${no}章`, status: 'final', words: 2100 })),
      timeline: [
        { when: '第1章 清晨', at: 1, order: 1 },
        { when: '第2章 入夜', at: 2, order: 2 },
        { when: '第3章 清晨', at: 3, order: 3 },
      ],
    })
    check(!ledgerConflicts(clean).some((c) => c.code === 'timeline-order'), '⑩ 全用数字 order 的书不多这条告警（不制造噪音）', JSON.stringify(ledgerConflicts(clean).map((c) => c.code)))
  }

  // ===========================================================================
  // K1 · 技能库坏了：包照常装出来，包头必须说一句
  //
  // skills.js 的口径是"读路径不拦路"（坏文件返回空数组 + 非枚举 health），
  // 因为一份附加文件坏掉不该让正在写的这一章卡死。但也不能静默——用户会以为
  // 提炼的技能都在起作用。改坏它：把 skillsNote 从 hard 里去掉 → [2][3] 红；
  // 让 buildContext 在 skills 读失败时抛错 → [1] 红。
  // ===========================================================================
  console.log('\n[K1] 技能库文件坏了：这一章照常出包，包头点名')
  {
    const root = path.join(ROOT, 'skills-root')
    fs.mkdirSync(root, { recursive: true })
    const skillsFile = path.join(root, '_skills.json')
    // 截断的 JSON：正是"读→改→写回"会整库清空的那种现场
    fs.writeFileSync(skillsFile, '{"version":1,"skills":[{"id":"s1","title":"半条', 'utf8')
    const dir = path.join(root, 'book')
    fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
    const project = normalizeProject({
      title: '技能库坏了的书',
      chapters: [
        { no: 1, title: '第1章', status: 'final', words: 2100, summary: '开场' },
        { no: 2, title: '第2章', status: 'planned', words: 0, goal: 'g', conflict: 'c', turn: 't' },
      ],
    })
    let pack = null
    let threw = ''
    try {
      pack = buildContext(project, dir, { chapter: 2, budget: 8000 })
    } catch (error) {
      threw = String((error && error.message) || error)
    }
    check(!threw && Boolean(pack) && pack.text.includes('写作上下文包'), '① 技能库坏了也照常装配出上下文包（不是「没做成」）', threw)
    check(Boolean(pack) && /技能库读不出来/.test(pack.text), '② 包头有一句「技能库读不出来」', pack ? pack.text.split('\n').slice(0, 12).join(' | ') : '')
    check(Boolean(pack) && pack.text.includes(skillsFile), '③ 那一句里带着坏文件的路径', skillsFile)
    check(Boolean(pack) && !/底层写作技能/.test(pack.text), '④ 这一包确实没注入任何技能规则（空数组，不是拿旧数据凑）', '')

    // 修好之后：那句消失，技能正常注入（别把它写成"永远都报警"）
    fs.writeFileSync(
      skillsFile,
      JSON.stringify({ version: 1, skills: [{ id: 's1', title: '克制', rules: ['每场戏至少有一次没人回答的问题'], enabled: true }] }),
      'utf8',
    )
    const pack2 = buildContext(project, dir, { chapter: 2, budget: 8000 })
    check(!/技能库读不出来/.test(pack2.text) && /底层写作技能/.test(pack2.text), '⑤ 文件修好之后这句消失、技能照常注入', '')
  }
} finally {
  // 夹具是运行产物：删掉。删不掉也不影响结论（留在 %TEMP% 里）。
  try {
    fs.rmSync(ROOT, { recursive: true, force: true })
  } catch {
    /* 被别的进程占用就留着 */
  }
}

console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
