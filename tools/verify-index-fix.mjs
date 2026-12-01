#!/usr/bin/env node
/**
 * 工具层与渲染层的回归（lead 线）：13 条"看起来在动、其实在骗人"的缺陷。
 *
 * 这份文件盯的全是**回执上的字**，因为它就是模型和用户唯一能看到的东西：
 *   B1  空书上 `novel_outline({from:5})` 崩在 `undefined.no`，回执只剩「## 没做成」
 *   C28 同一章被记了两种"读不出来"（先空文件、后文件没了）→ 报「有 2 章」并把它列两遍
 *   C29 同一屏两个"共几章"：抬头含 cut、章卡表不含
 *   C30 章节分类不互斥：状态改回待写但字数还在 → 「已写 2 · 待写 1 · 总共 2」
 *   C31 章卡标题里的 `|` 没转义 → 整张表列错位
 *   C32 折叠行把**章号差**当张数 → 41 张卡印「中间 899 张没列」
 *   C33 `novel_pen apply write:true` 改完正文不 saveProject → 卡上字数永远是旧的
 *   D3  `novel_outline` 调 summaryText 不传 dir → 「正文丢了」在它这儿一个字都没有
 *   D4  部（parts）写进去，任何只读视图都不渲染
 *   D5  卷摘要/节拍/目标静默截断，断在词里也不留"还有"
 *   F1  工具面开关只在首次读盘：另一个窗口把它改成「常驻」，本窗口看不见
 *   F2  `novel_pen` 回执逐条列，300 处命中 → 305 行
 *   A12/B2 「未分卷」真卷被同名散章标题覆盖；`## 0 序章` 走到 ensureCard(0) 崩
 *
 * 写法与 tools/verify-tools.mjs 一致：假 ctx 收集 tools.register，然后按真实调用顺序打。
 * 书库落在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 * 单独可跑：node tools/verify-index-fix.mjs（失败 exit 1）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-index-${Date.now().toString(36)}`)
// 双保险：config.root 已经指向临时目录，DSH_HOME 也挪走——万一某条路径绕过 config
// 直接读 DSH_HOME（store.js 的 rootDir 有这条退路），它也只写进临时目录。
process.env.DSH_HOME = tmpRoot
{
  const real = path.resolve(os.homedir(), '.dsh', 'novelist').toLowerCase()
  const mine = path.resolve(tmpRoot).toLowerCase()
  if (mine === real || mine.startsWith(real + path.sep)) {
    console.error(`临时目录落在了真实书库里（${tmpRoot}），拒绝执行`)
    process.exit(1)
  }
}

const tools = new Map()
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

const ctx = {
  effect(fn) {
    return fn()
  },
  tools: {
    register(definition) {
      tools.set(definition.name, definition)
      return () => tools.delete(definition.name)
    },
  },
  webServer: {
    register() {
      return () => {}
    },
  },
  logger: { info() {}, warn() {} },
}

let mod = null
try {
  mod = await import('../lib/index.js')
} catch (error) {
  console.error(`lib/index.js 加载不了：${error && error.message}`)
  console.error('0 通过 / 1 失败')
  process.exit(1)
}
mod.apply(ctx, { root: tmpRoot })

async function call(name, args) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`没有工具 ${name}（register 没收集到）`)
  try {
    const out = await tool.execute(args || {})
    return typeof out === 'string' ? out : JSON.stringify(out)
  } catch (error) {
    return `EXC ${error && error.message}`
  }
}

const isFail = (text) => String(text).startsWith('## 没做成')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const jsonFile = (title) => path.join(tmpRoot, title, 'novel.json')
const readNovel = (title) => JSON.parse(fs.readFileSync(jsonFile(title), 'utf8'))

function chapterFile(title, card) {
  return path.join(tmpRoot, title, card.file || `chapters/${String(card.no).padStart(3, '0')}.md`)
}

/** markdown 表格行里未被转义的竖线数量（列数 = 这个数 + 1）。 */
function cellCount(line) {
  let n = 0
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] !== '|') continue
    if (line[i - 1] === '\\') continue
    n += 1
  }
  return n
}

// ---------------------------------------------------------------------------
console.log('\n[1] B1 · 空书上的 from/to 不许崩')
// ---------------------------------------------------------------------------
const EMPTY = '空书'
await call('novel_new', { title: EMPTY, genre: '都市', premise: '还没有大纲。' })
const emptyFrom = await call('novel_outline', { novel: EMPTY, from: 5 })
check(!emptyFrom.includes('没做成'), 'B1 空书 + from:5 不是失败回执', emptyFrom.slice(0, 200))
check(!emptyFrom.includes('Cannot read properties'), 'B1 空书 + from:5 没有 TypeError', emptyFrom.slice(0, 200))
check(emptyFrom.includes('还没有章卡'), 'B1 空书说明"还没有章卡"，不是空白表', emptyFrom.slice(0, 300))
const emptyTo = await call('novel_outline', { novel: EMPTY, to: 9 })
check(!emptyTo.includes('没做成') && !emptyTo.includes('Cannot read'), 'B1 空书 + to:9 也不崩', emptyTo.slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[2] C29 / C30 / C31 · 同一屏的数字要对得上，表格列不能错位')
// ---------------------------------------------------------------------------
const BOOK = '大纲止血'
await call('novel_new', { title: BOOK, genre: '都市', premise: '签字那天才发现合同里没有自己。', targetWords: 200000, chapterWords: 2200 })
const ARC_SUMMARY = `${'锈带上的厂子一家接一家关。'.repeat(20)}`
await call('novel_outline', {
  novel: BOOK,
  arcs: [{ title: '卷一 锈带', goal: '拿到第一张订单', beats: ['进场', '返工'], summary: ARC_SUMMARY }],
  chapters: [
    // 标题里那个竖线是作者常用的"副标题"写法：不转义会把整行列错位
    { no: 1, title: '雪夜|第一', goal: '拿到合同', arcTitle: '卷一 锈带' },
    { no: 2, title: '签字', goal: '签字', arcTitle: '卷一 锈带' },
    { no: 3, title: '废掉的一章', status: 'cut' },
  ],
})
const outline1 = await call('novel_outline', { novel: BOOK })
check(outline1.includes('共 2'), 'C29 章卡表说"共 2"（cut 掉的那张不算）', outline1.slice(0, 400))
check(outline1.includes('总共 2 章有卡'), 'C29 抬头也说 2，不再是"总共 3"', outline1.match(/- 章：.*/)?.[0])
check(outline1.includes('另有 1 章标了 cut'), 'C29 被排除的那张说明白了去哪', outline1.match(/- 章：.*/)?.[0])
const titleRow = outline1.split('\n').find((l) => l.includes('雪夜')) || ''
check(titleRow.includes('雪夜\\|第一'), 'C31 标题里的 | 被转义成 \\|', titleRow)
check(cellCount(titleRow) === 6, 'C31 那一行仍然是 5 列（6 条竖线）', `实际 ${cellCount(titleRow)} 条：${titleRow}`)
check(outline1.includes('卷摘要') && /卷摘要：.{200}…/.test(outline1), 'D5 卷摘要超长时截断并留 `…`', outline1.match(/卷摘要：.{0,40}/)?.[0])

// C30：两张卡都有正文，其中一张状态被改回"待写"。以前"已写"和"待写"各算它一次，
// 于是 1+2>2（「已写 2 · 待写 1 · 总共 2」）；现在"待写"只算真没写的。
await call('novel_write', { novel: BOOK, chapter: 1, text: '他把合同摊在桌上，反复看第三页的签字栏。'.repeat(20), summary: '看合同。', status: 'draft' })
await call('novel_write', { novel: BOOK, chapter: 2, text: '笔尖落在纸上，名字写错了两次。'.repeat(20), summary: '签字。', status: 'draft' })
await call('novel_outline', { novel: BOOK, chapters: [{ no: 1, status: 'planned' }] })
const outline2 = await call('novel_outline', { novel: BOOK })
const chapterLine = outline2.match(/- 章：.*/)?.[0] || ''
check(/已写 2 · 定稿 0 · 待修 1 · 待写 0 · 总共 2/.test(chapterLine), 'C30 有正文的卡算"已写"，不再同时算"待写"', chapterLine)
check((() => {
  const m = chapterLine.match(/已写 (\d+) .*待写 (\d+) .*总共 (\d+)/)
  return Boolean(m) && Number(m[1]) + Number(m[2]) <= Number(m[3])
})(), 'C30 已写 + 待写 ≤ 总共（分类互斥）', chapterLine)

// ---------------------------------------------------------------------------
console.log('\n[3] D4 · 部（parts）要在大纲里看得见')
// ---------------------------------------------------------------------------
await call('novel_outline', { novel: BOOK, parts: [{ title: '第一部 · 锈带', arcs: ['卷一 锈带'], summary: '厂子关完，人散了。' }] })
const outline3 = await call('novel_outline', { novel: BOOK })
check(outline3.includes('## 部'), 'D4 大纲里有一节「部」', outline3.slice(0, 200))
check(outline3.includes('第一部 · 锈带'), 'D4 部的标题渲染出来了', outline3.slice(0, 400))
check(outline3.includes('含 1 卷'), 'D4 部里挂了几个卷也说了', outline3.match(/- \*\*p\d.*/)?.[0])

// ---------------------------------------------------------------------------
console.log('\n[4] C32 · 折叠行数的是"张数"，不是章号差')
// ---------------------------------------------------------------------------
const BIG = '百章'
await call('novel_new', { title: BIG, genre: '仙侠', premise: '一百章用来验折叠行。' })
// 章号**故意留一段空号**：连续章号时"张数"和"章号差"恰好相等，那条断言就分不出
// 孰是孰非（实测把修正改回 b-a+1 仍然全绿）。这里 1–50 之后直接跳到 501，
// 于是"中间 20 张"和"中间 470 章"必须分开印。
const many = [
  ...Array.from({ length: 50 }, (_, i) => ({ no: i + 1, title: `第${i + 1}章` })),
  ...Array.from({ length: 50 }, (_, i) => ({ no: 501 + i, title: `第${501 + i}章` })),
]
await call('novel_outline', { novel: BIG, chapters: many })
const bigOut = await call('novel_outline', { novel: BIG })
check(bigOut.includes('中间 20 张没列'), 'C32 100 张卡只列 80，剩下 20 张（不是章号差 470）', bigOut.match(/\| … \|.*/)?.[0])
check(bigOut.includes('（第 41–510 章）'), 'C32 折叠区间是真实的章号边界', bigOut.match(/\| … \|.*/)?.[0])
check(!/中间 \d{2,} 张/.test(bigOut.replace('中间 20 张', '')), 'C32 没有把章号差当张数', bigOut.match(/\| … \|.*/)?.[0])

// ---------------------------------------------------------------------------
console.log('\n[5] C33 / F2 · 化名替换要记账，回执要有上限')
// ---------------------------------------------------------------------------
const PEN = '化名账'
await call('novel_new', { title: PEN, genre: '都市', premise: '用来验化名替换记账。' })
const penBody = `${'腾讯的人又来了一趟，他在楼下等了半小时。'.repeat(60)}`
await call('novel_write', { novel: PEN, chapter: 1, text: penBody, summary: '等人。', status: 'draft' })
// 故意把卡上字数改成 7：如果 apply 之后没有 saveProject，盘上会一直是这个错数字。
// （不能用"字数变了没"来判——腾讯→腾信 字数一样，那才是最会骗过断言的一种替换。）
{
  const stale = readNovel(PEN)
  stale.chapters.find((c) => c.no === 1).words = 7
  fs.writeFileSync(jsonFile(PEN), `${JSON.stringify(stale, null, 2)}\n`, 'utf8')
}
const penApplied = await call('novel_pen', { novel: PEN, action: 'apply', write: true, chapter: 1 })
const afterPen = readNovel(PEN).chapters.find((c) => c.no === 1)
const penText = fs.readFileSync(chapterFile(PEN, afterPen), 'utf8')
const { countWords } = await import('../lib/text.js')
const realWords = countWords(penText)
check(!isFail(penApplied), 'F2 apply 成功', penApplied.slice(0, 200))
check(penText.trim() !== penBody.trim(), 'C33 盘上的正文真的被换了', `长度 ${penText.trim().length} vs ${penBody.trim().length}`)
check(afterPen.words === realWords && realWords > 0, 'C33 写回之后 novel.json 里的 card.words 就是盘上真实字数', `卡上 ${afterPen.words} / 盘上 ${realWords}`)
check(afterPen.words !== 7, 'C33 apply 之后不是原样留着那个错数字（saveProject 真的跑了）', `卡上 ${afterPen.words}`)
const penLines = penApplied.split('\n').length
check(penLines < 25, 'F2 回执不按"处"逐条列（60 处也不该超过 25 行）', `实际 ${penLines} 行`)
check(/×\d+/.test(penApplied), 'F2 同类合并成「×N」', penApplied.split('\n').slice(0, 6).join(' / '))

// ---------------------------------------------------------------------------
console.log('\n[6] D3 / C28 · 缺章要在大纲里说，同一章不许算两遍')
// ---------------------------------------------------------------------------
const LOST = '缺章'
await call('novel_new', { title: LOST, genre: '悬疑', premise: '用来验缺章与读失败分组。' })
await call('novel_write', { novel: LOST, chapter: 1, text: '他把门反锁，听见楼道里有第二个人的脚步。'.repeat(30), summary: '有人跟着。', status: 'draft' })
const lostCard = readNovel(LOST).chapters.find((c) => c.no === 1)
const lostFile = chapterFile(LOST, lostCard)
// 先变成"文件在、里面是空的"，再让文件彻底消失：两种症状都记在同一章上
fs.writeFileSync(lostFile, '', 'utf8')
await call('novel_search', { novel: LOST, query: '门' })
fs.rmSync(lostFile, { force: true })
await call('novel_search', { novel: LOST, query: '门' })
const outlineLost = await call('novel_outline', { novel: LOST })
check(outlineLost.includes('偏乐观'), 'D3 novel_outline 也说「进度偏乐观」（以前只有 novel_status 说）', outlineLost.slice(0, 400))
const auditLost = await call('novel_audit', { novel: LOST })
const warnAt = auditLost.indexOf('## ⚠')
const warn = warnAt >= 0 ? auditLost.slice(warnAt) : ''
check(warn.includes('有 1 章正文读不出来'), 'C28 同一章的两种症状算 1 章，不是 2 章', warn.slice(0, 200) || auditLost.slice(0, 200))
check((warn.match(/^- 第1章/gm) || []).length === 1, 'C28 第1章只列一次', warn.slice(0, 300))
check(warn.includes('文件后来又不在了') || warn.includes('文件里是空的'), 'C28 第二种症状挂在行尾说出来，不是丢掉', warn.slice(0, 300))

// ---------------------------------------------------------------------------
console.log('\n[7] F1 · 工具面开关：另一个窗口改了，本窗口要能看见')
// ---------------------------------------------------------------------------
const { createSurface } = await import('../lib/surface.js')
const surfRoot = path.join(tmpRoot, 'surface-two-windows')
fs.mkdirSync(surfRoot, { recursive: true })
const winA = createSurface({ root: surfRoot })
const winB = createSurface({ root: surfRoot })
check(winA.visible({ id: 'agent-1' }) === false, 'F1 默认按需：没解锁的会话看不见整套工具')
winB.setMode('all')
await sleep(320) // 越过 250ms 的读盘节流
check(winA.visible({ id: 'agent-1' }) === true, 'F1 另一窗口改成「常驻」后，本窗口能看见（以前要重启）')
winB.setMode('lazy')
winB.unlock('agent-2')
await sleep(320)
check(winA.visible({ id: 'agent-1' }) === false, 'F1 改回「按需」后本窗口跟着收紧')
check(winA.visible({ id: 'agent-2' }) === true, 'F1 另一窗口解锁的会话，本窗口也认')
check(winA.visible(null) === true, 'F1 认不出调用者时放行（宁可少省 token，也不能让工具永远消失）')

// ---------------------------------------------------------------------------
console.log('\n[9] D2 · 章号坏掉的卡：单独说，不许混进"正文读不出来"')
// ---------------------------------------------------------------------------
const BAD = '坏卡号'
await call('novel_new', { title: BAD, genre: '都市', premise: '用来验坏章号的章卡。' })
await call('novel_write', { novel: BAD, chapter: 1, text: '他数了三遍，还是少一张。'.repeat(30), summary: '少一张。', status: 'draft' })
{
  // 手改 novel.json：把一张卡的章号写成「第三章」（真实世界里最常见的三种手误之一）
  const doc = readNovel(BAD)
  doc.chapters.push({ no: '第三章', title: '写错号的那张', status: 'planned', words: 0 })
  fs.writeFileSync(jsonFile(BAD), `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
}
const badAudit = await call('novel_audit', { novel: BAD })
check(badAudit.includes('章号坏掉的章卡'), 'D2 坏章号的卡在体检里单独有一节', (badAudit.match(/章号坏掉的章卡[^\n]*/) || [''])[0])
check(!/有 \d+ 章正文读不出来/.test(badAudit), 'D2 它没有被算成"正文读不出来"（那会让章数虚高）', (badAudit.match(/## ⚠[^\n]*/) || [''])[0])
check(badAudit.includes('第三章'), 'D2 原值「第三章」原样念出来了（作者才知道自己写错什么）', badAudit.slice(-320))

// ---------------------------------------------------------------------------
console.log('\n[10] A12 / B2 · 大纲往返：「未分卷」与 `## 0`')
// ---------------------------------------------------------------------------
const project = {
  chapters: [],
  arcs: [{ id: 'a1', title: '未分卷', goal: '', beats: [], summary: '', status: 'planned', expectedChapters: 0, targetWords: 0 }],
  parts: [],
}
// formatOutline 的输出顺序：真卷（带 id：a1）在前，散章补出来的无 id 同名标题在后
const parsed = {
  arcs: [
    { title: '未分卷', id: 'a1' },
    { title: '未分卷', loose: true },
  ],
  chapters: [
    { no: 0, title: '序章' },
    { no: 4, title: '第四章', arcTitle: '未分卷' },
  ],
}
let applied = null
let applyCrash = ''
try {
  applied = mod.applyOutline(project, parsed)
} catch (error) {
  applyCrash = String((error && error.message) || error)
}
check(!applyCrash, 'B2 `## 0 序章` 不抛异常（以前崩在 undefined 上）', applyCrash)
check(applied && applied.chapters === 1, 'B2 `## 0 序章` 被拦下，不当成第 0 章', `touched=${applied && applied.chapters}`)
check(applied && Array.isArray(applied.skipped) && applied.skipped.length === 1, 'B2 被拦下的章号记下来了（不静默丢）', JSON.stringify(applied && applied.skipped))
check(!project.chapters.some((c) => c.no === 0), 'B2 没有产出 no=0 的章卡', JSON.stringify(project.chapters.map((c) => c.no)))
const four = project.chapters.find((c) => c.no === 4)
check(four && four.arc === 'a1', 'A12 卷名恰好叫「未分卷」时，章卡仍留在这一卷里', `arc=${four && four.arc}`)

// ---------------------------------------------------------------------------
console.log('\n[11] 跨文件收尾：设定集里的三处口径（holder / order / voiceStages）')
// ---------------------------------------------------------------------------
const MISC = '口径'
await call('novel_new', { title: MISC, genre: '武侠', premise: '用来验设定集的三处渲染口径。' })
await call('novel_ledger', {
  novel: MISC,
  chapter: 2,
  patch: {
    items: [
      { name: '断魂刀', holder: '张三', at: 1 },
      { name: '沉海的刀', holder: '', at: 2 },
      { name: '没记主人的匣子', at: 2 },
    ],
    timeline: [
      { when: '第一夜', order: 1 },
      { when: '入夜前', order: '入夜前' },
    ],
  },
})
await call('novel_bible', {
  novel: MISC,
  patch: { characters: [{ name: '李四', voiceStages: [{ from: '三十', note: '写错章号', speech: { length: 'short' } }] }] },
})
// store.js 的 syncMirrors 会把设定集镜像写到 <书>/bible.md；这三处口径都长在那份镜像里。
const bibleMd = fs.readFileSync(path.join(tmpRoot, MISC, 'bible.md'), 'utf8')
// 空串是契约里的"已丢失/已销毁"，不是"忘了记"——`?` 会让模型给沉海的刀补主人
check(/沉海的刀[^\n]*→已丢失/.test(bibleMd), 'holder:"" 渲染成「已丢失」，不是 `?`', (bibleMd.match(/沉海的刀[^\n]*/) || [''])[0])
check(/没记主人的匣子[^\n]*→未记/.test(bibleMd), '没写 holder 的才是「未记」（两种状态分得开）', (bibleMd.match(/没记主人的匣子[^\n]*/) || [''])[0])
check(/入夜前[^\n]*解析不出/.test(bibleMd), 'order 写成「入夜前」时说出来解析不出（不是什么都不印）', (bibleMd.match(/入夜前[^\n]*/) || [''])[0])
const bible = await call('novel_bible', { novel: MISC })
check(/声音阶段：1 段（1 段起点无效/.test(bible), 'voiceStages.from 非法时说"不会生效"，不说「第0章起」', (bible.match(/声音阶段[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
} catch {
  /* 删不掉就留着，不影响结论 */
}

console.log('')
if (problems.length) {
  console.log(`✗ ${problems.length} 项没通过：`)
  for (const p of problems) console.log(`  - ${p}`)
  console.log(`${passed} 通过 / ${problems.length} 失败`)
  process.exit(1)
}
console.log(`${passed} 通过 / 0 失败`)
