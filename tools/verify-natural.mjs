#!/usr/bin/env node
/**
 * 自然度审计的读正文路径回归。
 *
 * 为什么这份要单独存在：`lib/natural.js` 曾经有一处**裸的 readFileSync + 空 catch**，
 * 读失败一点痕迹都不留，章直接从报告里消失，而报告上只说「扫了 1 章」。
 * 那条路径今天换成了 `readChapterForScan`（越界 / 文件不在 / 读不出来 / 全空白 四类分开），
 * 但"改回去也没人发现"正是这类修改最容易复发的地方——所以每一条都在这里钉住。
 *
 * 特别注意 ⑥：`planned` 且 0 字的章**不许**刷警告。实测《某长篇》380 张卡里 379 张
 * 是这类"还没写"的卡，照字面实现会刷 379 条假警告，让 novel_audit 印出
 * 「⚠ 有 379 章正文读不出来，不是还没写」这种自相矛盾的话。
 *
 * 全部跑在系统临时目录下的临时书上，不碰真实书库。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanNatural, renderNaturalReport } from '../lib/natural.js'
import { chapterFileRel, drainChapterReadWarnings, pathWarnings, readChapterText } from '../lib/store.js'

const root = path.join(os.tmpdir(), `novelist-verify-natural-${Date.now().toString(36)}`)
// 真实书库（~/.dsh/novelist）在这份脚本里必须是只读的。书都建在系统临时目录下，
// 这一句兜的是"有人把 os.tmpdir() 指到书库里"那种事——那样 rmSync 会把真书删掉。
{
  const real = path.resolve(os.homedir(), '.dsh', 'novelist').toLowerCase()
  const mine = path.resolve(root).toLowerCase()
  if (mine === real || mine.startsWith(real + path.sep)) {
    console.error(`临时目录落在了真实书库里（${root}），拒绝执行`)
    process.exit(1)
  }
}
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })

const PROSE =
  '他把袖子拉到手腕上，指头在桌沿敲了三下。窗外的雨点子打在铁皮棚上，一下一下，像有人在数。\n\n' +
  '桌上摊着一张纸，边角被水汽卷起来。他看了很久，没有伸手去压，只是让那点卷边自己撑在那里。\n\n' +
  '后来他起身，把灯关了。屋里黑下来的时候，那个数字还在他眼睛里亮着，比灯亮得更久。\n\n' +
  '"两兆。"他说。就这两个字，说完自己也笑了一下，笑得没什么道理。\n\n' +
  '铁皮棚上的雨停了。他听见楼道里有人上楼，脚步很慢，一级一级，走到三楼就没了声音。'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${name}`)
  } else {
    fail += 1
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}

function scratchBook(name, cards) {
  const dir = path.join(root, name)
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'novel.json'), JSON.stringify({ title: name, chapters: cards }, null, 2), 'utf8')
  return dir
}
function put(dir, rel, text) {
  const abs = path.join(dir, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text, 'utf8')
}

// ---------------------------------------------------------------------------
console.log('【A】八种读法各一张卡，一次扫描全走一遍')
// ---------------------------------------------------------------------------
const cards = [
  { id: 'c001', no: 1, title: '带文件', arc: 'a1', status: 'final', words: 500, file: '' },
  { id: 'c002', no: 2, title: '没文件但约定路径有', arc: 'a1', status: 'final', words: 500, file: '' },
  { id: 'c003', no: 3, title: '约定路径也没有', arc: 'a1', status: 'draft', words: 2100, file: '' },
  { id: 'c004', no: 4, title: '越界', arc: 'a1', status: 'draft', words: 1000, file: '../逃逸.md' },
  { id: 'c005', no: 5, title: '空文件', arc: 'a1', status: 'final', words: 2000, file: '' },
  { id: 'c006', no: 6, title: '还没写的计划章', arc: 'a1', status: 'planned', words: 0, file: '' },
  { id: 'c007', no: 7, title: '拿目录当正文', arc: 'a1', status: 'final', words: 1800, file: '' },
  { id: 'c008', no: 8, title: '卡上路径就是约定路径', arc: 'a1', status: 'final', words: 1200, file: '' },
  { id: 'c009', no: 9, title: '兜底路上读失败', arc: 'a1', status: 'final', words: 1900, file: '' },
  { id: 'c010', no: 10, title: '斜杠写法', arc: 'a1', status: 'final', words: 1700, file: '' },
]
for (const c of cards) c.file = c.file || ''

const dirA = scratchBook('测试书', cards)
// 1：卡上记的路径（故意和约定路径不同名，模拟改过标题的老书）
put(dirA, 'chapters/001-旧标题.md', PROSE)
cards[0].file = 'chapters/001-旧标题.md'
// 2：没有 file，但约定路径上有东西。卡上**记着** 500 字（status 也是 final）：
// 这样"读到了就不许记警告"才是一条真的判据——卡上什么都没写的话（planned + 0 字），
// store 里那道 claimsText 门会替它挡住记录，断言就算在真坏了的时候也照样绿。
put(dirA, chapterFileRel(cards[1]), PROSE)
// 3：什么都没有（draft + 2100 字 = 稿子应该在）
// 4：file 越界
// 5：文件在，全是空白
put(dirA, chapterFileRel(cards[4]), '  \n\n\t \n   \n')
// 6：planned + 0 字，什么都没有
// 7：约定路径上是个目录，卡上 file 也指着它
fs.mkdirSync(path.join(dirA, chapterFileRel(cards[6])), { recursive: true })
cards[6].file = chapterFileRel(cards[6])
// 8：卡上的 file 恰好就是约定路径，文件不在
cards[7].file = chapterFileRel(cards[7])
// 9：没有 file，兜底路径上是个目录（这一条只有兜底路会碰它）
fs.mkdirSync(path.join(dirA, chapterFileRel(cards[8])), { recursive: true })
// 10：卡上 file 用 / 写，约定路径用 \，其实是同一个文件；文件存在但读不出来。
// 不认成同一条的话会读两遍、记两条警告。
fs.mkdirSync(path.join(dirA, chapterFileRel(cards[9])), { recursive: true })
cards[9].file = chapterFileRel(cards[9]).replace(/\\/g, '/')

// 重写 novel.json，把上面回填的 file 存进去
fs.writeFileSync(path.join(dirA, 'novel.json'), JSON.stringify({ title: '测试书', chapters: cards }, null, 2), 'utf8')

drainChapterReadWarnings() // 清掉之前跑别的东西留下的
const beforeA = pathWarnings(dirA).length
const resA = scanNatural({ title: '测试书', chapters: cards, arcs: [{ id: 'a1', title: '卷一' }] }, dirA, { decisions: false })
const warnA = drainChapterReadWarnings().filter((w) => w.dir === dirA)
const issue = (no) => resA.readIssues.find((i) => i.no === no) || null

console.log(`  扫到 ${resA.totals.chapters} 章 / 卡 ${resA.totals.cards} 张 / 有正文 ${resA.totals.withText} 章 / 读不到 ${resA.totals.unread} 章 / drain ${warnA.length} 条`)
console.log('  readIssues:', JSON.stringify(resA.readIssues.map((i) => ({ no: i.no, kind: i.kind }))))

// 1
check('① 卡上带 file 且文件在 → 读到，无 issue', resA.chapters.some((c) => c.no === 1) && !issue(1))
// 2
check('② 卡上没 file，约定路径能找到 → 读到，无 issue', resA.chapters.some((c) => c.no === 2) && !issue(2))
check('② 这一章不产生 drain 警告', !warnA.some((w) => w.no === 2), JSON.stringify(warnA))
// 3
check('③ 没 file 也没文件 → 不进报告', !resA.chapters.some((c) => c.no === 3))
check('③ 记一条 missing', issue(3) && issue(3).kind === 'missing', JSON.stringify(issue(3)))
check('③ 章号/路径带得住', issue(3) && issue(3).no === 3 && String(issue(3).why).includes('chapters'), JSON.stringify(issue(3)))
// 4
check('④ 越界 → 记 escape 而不是 missing/unreadable', issue(4) && issue(4).kind === 'escape', JSON.stringify(issue(4)))
check('④ why 里说的是越界', issue(4) && /越界/.test(issue(4).why), issue(4) && issue(4).why)
check('④ 越界不进 drain（两条通道分开）', !warnA.some((w) => w.no === 4), JSON.stringify(warnA))
check('④ store 的 pathWarnings 也记下了（novel_status 会念）', pathWarnings(dirA).length > beforeA)
// 5
check('⑤ 全空白 → 不进报告', !resA.chapters.some((c) => c.no === 5))
check("⑤ 记一条 blank（不是 unreadable）", issue(5) && issue(5).kind === 'blank', JSON.stringify(issue(5)))
// 6
check('⑥ 还没写的计划章不刷警告', !issue(6), JSON.stringify(issue(6)))
// 7
check('⑦ 目录当正文 → 记 unreadable', issue(7) && issue(7).kind === 'unreadable', JSON.stringify(issue(7)))
check('⑦ 同时进 drain（novel_audit 盖得到）', warnA.some((w) => w.no === 7), JSON.stringify(warnA))
// 8
check('⑧ 卡上路径=约定路径时，why 里说明没有第二条线索', issue(8) && /没有第二条线索/.test(issue(8).why), issue(8) && issue(8).why)
// ⑧ 的卡上记着 1200 字、磁盘上却没有文件 → 这是"稿子丢了"，**必须**进 drain，
// novel_audit 的「⚠ 有 N 章正文读不出来」才盖得住。以前这里断的是"不产生警告"，
// 那是一条过时的期望：它把"稿子丢了"和"还没写"又合并回同一件事了。
const miss8 = warnA.filter((w) => w.no === 8)
check('⑧ 记一条 missing 进 drain（稿子丢了，不是还没写）', miss8.length === 1 && miss8[0].kind === 'missing', JSON.stringify(miss8))
check('⑧ 那条 missing 把卡上记的字数念出来（1,200）', miss8.length === 1 && /1,200/.test(String(miss8[0].why)), miss8.length === 1 ? miss8[0].why : '')
// 9
check('⑨ 兜底路上读失败 → 进 drain（这条是改动前完全静默的路）', warnA.some((w) => w.no === 9), JSON.stringify(warnA))
check('⑨ 同一章不重复记两次', warnA.filter((w) => w.no === 9).length === 1, JSON.stringify(warnA))
// 1 也不该有警告
check('① 也不产生警告', !warnA.some((w) => w.no === 1))
check('⑩ 卡上用 /、约定路径用 \\ 的同一条路 → 只记一条警告', warnA.filter((w) => w.no === 10).length === 1, JSON.stringify(warnA))
// drain 是按 kind 分档的清单（novel_audit 拿它说"有 N 章正文读不出来"），所以断言
// **按 kind 分组**，不判总数：判总数的话，以后新加一种 kind（比如"文件比卡上旧"）会
// 悄悄通过，而被它顶掉的那一条也一起消失。
const drainKind = (k) => warnA.filter((w) => w.kind === k).map((w) => w.no).sort((a, b) => a - b)
check('drain：blank 只有第 5 章（空文件）', JSON.stringify(drainKind('blank')) === '[5]', JSON.stringify(warnA.map((w) => `${w.no}:${w.kind}`)))
check('drain：unreadable 是 7/9/10（卡上路径、兜底路径、斜杠写法各一次）', JSON.stringify(drainKind('unreadable')) === '[7,9,10]', JSON.stringify(warnA.map((w) => `${w.no}:${w.kind}`)))
check('drain：missing 只有第 8 章（卡上有字数、文件不在）', JSON.stringify(drainKind('missing')) === '[8]', JSON.stringify(warnA.map((w) => `${w.no}:${w.kind}`)))
// 这条是**有意**的绊索：`lib/index.js` 的 renderReadFails 把三种 kind 分三段写死了说明
// （"去关掉占用它的程序" / "稿子丢了，去 .history 找" / "写坏了，.history 里有上一版"），
// 另外留了一个只印 why 的兜底。新增第四种 kind 时兜底会让它**照样印出来**，但没有那句
// "该去哪儿找"——所以这里宁可红一次，提醒去把新 kind 接进分组。
check(
  'drain：没有第四种 kind 混进来',
  warnA.every((w) => ['blank', 'missing', 'unreadable'].includes(w.kind)),
  JSON.stringify(warnA.map((w) => `${w.no}:${w.kind}`)),
)

// 报告排版：⚠ 那一段前面必须空一行，否则 Markdown 标题会粘到上一句引用里。
const repA = renderNaturalReport(resA, { limit: 8 })
const linesA = repA.split('\n')
const headIdx = linesA.findIndex((l) => l.startsWith('## ⚠'))
console.log('\n  ---- A 报告里的 ⚠ 段 ----')
console.log(linesA.slice(Math.max(0, headIdx - 2), headIdx + 9).map((l) => `  | ${l}`).join('\n'))
console.log('  -------------------------')
check('A 报告：⚠ 段前面空一行', headIdx > 0 && linesA[headIdx - 1] === '', headIdx > 0 ? `上一行=${JSON.stringify(linesA[headIdx - 1])}` : ' 没有 ⚠ 段')
// `- 第N章` 这一行在报告里有**两处**来源：⚠ 段里的逐条点名，和「偏离最明显的章」
// 那一节（同一章可能两个地方都出现）。所以先切出 ⚠ 段本身来数，再对着 readIssues
// 逐条核对：每一条都点到名、且没有多出来的。按全报告数前缀会连带把趋势那一节数进来，
// 一改排版就误报。
const warnBlock = []
if (headIdx >= 0) {
  for (let i = headIdx + 1; i < linesA.length; i += 1) {
    if (linesA[i].startsWith('#') || linesA[i].startsWith('>')) break
    warnBlock.push(linesA[i])
  }
}
const pointLines = warnBlock.filter((l) => /^- 第\d+章/.test(l))
check(
  'A 报告：每一个没读到的章都逐条点名（一条不少、一条不多）',
  pointLines.length === resA.readIssues.length && resA.readIssues.every((i) => pointLines.some((l) => l.startsWith(`- 第${i.no}章`))),
  `${pointLines.length} 行 / ${resA.readIssues.length} 条 issue：${pointLines.map((l) => l.slice(0, 12)).join(' | ')}`,
)
check('A 报告：⚠ 段后面也空一行', headIdx > 0 && linesA[headIdx + 3] === '', headIdx > 0 ? `第四行=${JSON.stringify(linesA[headIdx + 3])}` : ' 没有 ⚠ 段')

// ---------------------------------------------------------------------------
console.log('\n【A2】同一章读三遍只记一条：novel_audit 不能说"坏了 3 章"')
// ---------------------------------------------------------------------------
// 同一章在一个进程里会被读很多次（体检、上下文包、导出、检索各一次）。没有去重的话，
// 一次体检后面会挂四五条一模一样的记录，读的人第一反应是"怎么坏了这么多章"。
// 用单独一本书跑：混进 A 的话，"⑦ 同时进 drain"那条会被这一次显式读取顺手满足，
// 于是卡上路径那条路真坏了也照样绿。
const cardsD = [{ id: 'c001', no: 1, title: '读三遍', arc: 'a1', status: 'final', words: 900, file: '' }]
const dirD = scratchBook('读三遍的书', cardsD)
fs.mkdirSync(path.join(dirD, chapterFileRel(cardsD[0])), { recursive: true })
drainChapterReadWarnings()
readChapterText(dirD, cardsD[0])
readChapterText(dirD, cardsD[0])
readChapterText(dirD, cardsD[0])
const warnD = drainChapterReadWarnings().filter((w) => w.dir === dirD)
check(
  'A2 同一章读三遍 → 只记一条（noteReadIssue 去重）',
  warnD.length === 1 && warnD[0].kind === 'unreadable',
  JSON.stringify(warnD.map((w) => `${w.no}:${w.kind}`)),
)

// ---------------------------------------------------------------------------
console.log('\n【B】一张正文都读不到：report 不能是一条死胡同')
// ---------------------------------------------------------------------------
const cardsB = [{ id: 'c001', no: 1, title: '丢了', arc: 'a1', status: 'final', words: 2085, file: '' }]
const dirB = scratchBook('读不到的书', cardsB)
drainChapterReadWarnings()
const resB = scanNatural({ title: '读不到的书', chapters: cardsB, arcs: [] }, dirB, { decisions: false })
const repB = renderNaturalReport(resB, { limit: 8 })
console.log('  ---- 报告 ----')
console.log(
  repB
    .split('\n')
    .map((l) => `  | ${l}`)
    .join('\n'),
)
console.log('  -------------')
check('B 报告里有"没有可分析的正文"', repB.includes('没有可分析的正文'))
check('B 报告里点出了那一章为什么没读到', repB.includes('⚠ 有 1 章正文没读到') && repB.includes('第1章'), repB)

// ---------------------------------------------------------------------------
console.log('\n【C】正常的书：不该冒出任何警告')
// ---------------------------------------------------------------------------
const cardsC = [
  { id: 'c001', no: 1, title: '一', arc: 'a1', status: 'final', words: 400, file: '' },
  { id: 'c002', no: 2, title: '二', arc: 'a1', status: 'final', words: 400, file: '' },
  { id: 'c003', no: 3, title: '三', arc: 'a1', status: 'planned', words: 0, file: '' },
]
const dirC = scratchBook('正常的书', cardsC)
put(dirC, chapterFileRel(cardsC[0]), PROSE)
put(dirC, chapterFileRel(cardsC[1]), PROSE)
cardsC[0].file = chapterFileRel(cardsC[0])
cardsC[1].file = chapterFileRel(cardsC[1])
drainChapterReadWarnings()
const resC = scanNatural({ title: '正常的书', chapters: cardsC, arcs: [] }, dirC, { decisions: false })
const warnC = drainChapterReadWarnings().filter((w) => w.dir === dirC)
const repC = renderNaturalReport(resC, { limit: 8 })
check('C 扫到 2 章、0 条警告、0 个 issue', resC.totals.chapters === 2 && warnC.length === 0 && resC.readIssues.length === 0, `${resC.totals.chapters}/${warnC.length}/${resC.readIssues.length}`)
check('C 报告里没有 ⚠ 段', !repC.includes('⚠'), repC)
check('C 报告照旧说出"有 3 张卡、2 章有正文"', repC.includes('3 张章卡') && repC.includes('2 章'), repC)

// 临时书收掉。以前这里没有这一句：每跑一次就在 %TEMP% 里留一本假书，
// 跑几十次之后很难分辨"哪个目录是正在跑的那一次"。
try {
  fs.rmSync(root, { recursive: true, force: true })
} catch {
  /* Windows 上偶尔被占用，留着不影响结论 */
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
