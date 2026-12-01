#!/usr/bin/env node
/**
 * 体检 C1–C8 回归：八条"数字骗人"的缺陷，一条一个**能变红**的断言。
 *
 * 为什么单独一个文件而不是塞进 verify-audit.mjs：那边的每一条都对应一次真实书稿事故，
 * 这一边对应的是**判据本身算错了数**——两条线的夹具形状完全不同（这边要精确控制
 * 卡上字数、卷计划、样本量），混在一个文件里会互相盖住。
 *
 * 每一节的结构固定：先造一本**恰好**长得像当初出事那种形状的书，再断言
 *   ① 该报的报了（正向）；
 *   ② 报的数、点的章号对得上（数字对得上才算数，否则一个写死文案的实现也能过）；
 *   ③ 不该报的没报（负对照）。
 * 缺了 ③，"报了"也可能来自一句无条件输出的句式；缺了 ②，判据可能只是印了一句
 * 看起来对的话。
 *
 * 夹具三类字数形状都要有（这是 C1/C2/C6 的共同前提）：
 *   · 卡上**偏高**：正文 1,0xx 字、卡上记 2600 —— 旧版「低于硬下限」永不报；
 *   · 卡上**偏低**：正文 2,2xx 字、卡上记 1000 —— 旧版反而误报不合格；
 *   · 卡上**为 0 但盘上有正文**（导入书）—— 旧版整本书在卷字数、容量两处当它没写。
 *
 * 造书走 store 的 createProject / ensureCard / writeChapterText / saveProject，
 * 和真实工具用的是同一条写盘路径，所以"体检读到的正文"就是真实产物，不是内存假文本。
 * 书库一律造在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 *
 * 单独可跑：node tools/verify-audit-fix.mjs（有失败 exit 1）。
 * 收尾印 `N 通过 / M 失败`，供 tools/run-all.mjs 抠条数。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-audit-fix-${Date.now().toString(36)}`)
// 双保险：config.root 指向临时目录，DSH_HOME 也挪走。
// 真实书库在这份脚本里是**只读**的，靠这一句兜住任何绕过 config 的路径。
process.env.DSH_HOME = tmpRoot
{
  const real = path.resolve(os.homedir(), '.dsh', 'novelist').toLowerCase()
  const mine = path.resolve(tmpRoot).toLowerCase()
  if (mine === real || mine.startsWith(real + path.sep)) {
    console.error(`临时目录落在了真实书库里（${tmpRoot}），拒绝执行`)
    process.exit(1)
  }
}

const problems = []
let passed = 0

function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return
  }
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 320)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

// 依赖加载：这一份验的是 audit.js 的判据，它自己 import 了 text/store/ledger/drift 等。
// 别人正在改那些文件时这里会加载失败——**中间态不是本文件的判定对象**，所以给一句人话，
// 而不是一屏 stack（也不能让它变成"红了所以是 C1–C8 又坏了"的误会）。
let store = null
let auditMod = null
let textMod = null
try {
  store = await import('../lib/store.js')
  textMod = await import('../lib/text.js')
  auditMod = await import('../lib/audit.js')
} catch (error) {
  console.error(`lib/ 加载不了：${error && error.message}`)
  console.error('（audit.js 依赖 store/text/ledger/drift/flaws 等；那些文件的编辑中间态请稍后重跑）')
  console.error('0 通过 / 1 失败')
  process.exit(1)
}

const { auditProject, renderAudit } = auditMod
const { countWords, fmtWords } = textMod
const config = { root: tmpRoot }
const MIN = store.MIN_CHAPTER_WORDS

// ---------------------------------------------------------------------------
// 夹具工具
// ---------------------------------------------------------------------------

// 两种"正常叙述"句子，用来把正文精确地撑到某个字数区间。
// 12 字 + 16 字 = 一句 28 字，prose(n) 会凑到 ≥ n 字（超出不到 28 字）。
const SENT_A = '他把门推开，屋里的灯还亮着。'
const SENT_B = '风从窗缝里进来，桌子上的纸翻了一页。'
const UNIT = SENT_A + SENT_B

function prose(target) {
  const times = Math.max(1, Math.ceil(Number(target) / 28))
  let out = ''
  for (let i = 0; i < times; i += 1) out += i % 2 ? SENT_B + SENT_A : UNIT
  return out
}

/**
 * 造一本书，并把"卡上记了多少字"精确摆成夹具需要的形状。
 *
 * spec.cards：章卡（no 必填；title / arc / status / scenes / summary 照传）
 * spec.texts：正文（key = 章号）：{ text, claim, dropFile }
 *   claim     —— 写完正文之后把 `card.words` 改成这个数（模拟"记录和正文对不上"）
 *   dropFile  —— 把 `card.file` 清空（模拟"把 .md 丢进 chapters/ 导入"的书）
 * spec.arcs / spec.timeline：卷与时间线
 */
function makeBook(title, spec = {}) {
  const made = store.createProject(config, {
    title,
    genre: spec.genre || '仙侠',
    premise: spec.premise || '夹具：用来触发 C1–C8 里的某条判据。',
    chapterWords: spec.chapterWords || 2000,
    targetWords: spec.targetWords || 100000,
  })
  const project = made.project
  project.arcs = (spec.arcs || []).map((a) => ({ ...a }))
  if (spec.timeline) project.timeline = spec.timeline.map((t) => ({ ...t }))
  for (const card of spec.cards || []) {
    const made2 = store.ensureCard(project, card.no)
    Object.assign(made2, card)
  }
  for (const [key, fixture] of Object.entries(spec.texts || {})) {
    const card = project.chapters.find((c) => c.no === Number(key))
    if (!card) throw new Error(`夹具 ${title} 第 ${key} 章没有章卡`)
    store.writeChapterText(made.dir, card, fixture.text)
    // 摘要：没有它，每本夹具都会多一条「有正文但没有摘要」（bad），
    // 断言里就得多滤一层，而且那条 bad 会把真正要看的 findings 挤到后面。
    if (!card.summary) card.summary = `第${key}章：夹具摘要。`
    if (fixture.claim != null) card.words = fixture.claim
    if (fixture.dropFile) card.file = ''
  }
  store.saveProject(made.dir, project)
  // 从盘上读回来跑体检：这样 normalizeProject 这一层也参与，和真实调用一致。
  return { project: store.readProjectAt(made.dir), dir: made.dir }
}

function auditOf(book, opts = {}) {
  const result = auditProject(book.project, book.dir, opts)
  return { result, text: renderAudit(book.project, result) }
}

const findingsOf = (result, code) => result.findings.filter((f) => f.code === code)
const titled = (result, code, needle) => findingsOf(result, code).filter((f) => String(f.title).includes(needle))
const itemText = (finding) => (finding ? finding.items.join('\n') : '')

// 全书所有断言都顺手收一遍报告文本，最后统一查一遍 Infinity/NaN（C7 的兜底）。
const renderedTexts = []
function auditText(book, opts) {
  const out = auditOf(book, opts)
  renderedTexts.push(out.text)
  return out
}

// ---------------------------------------------------------------------------
// [C1] 字数口径：正文读得到就以盘上实测为准
// audit.js 的 wordsOf：旧版"卡上有数就信卡"，只在卡上为 0 时兜底。
// ---------------------------------------------------------------------------
console.log('\n[C1] 字数口径：卡上偏高不许放过硬下限、卡上偏低不许误报')
const T1 = prose(1080)
const T2 = prose(2200)
const T3 = prose(2400)
const T4 = prose(2100)
const R1 = countWords(T1)
const R2 = countWords(T2)
const R3 = countWords(T3)
const R4 = countWords(T4)
const c1 = makeBook('字数口径', {
  arcs: [{ id: 'a1', title: '卷一 口径', targetWords: 3000, expectedChapters: 4, status: 'active' }],
  cards: [
    { no: 1, title: '卡上偏高', arc: 'a1', status: 'draft' },
    { no: 2, title: '卡上偏低', arc: 'a1', status: 'draft' },
    { no: 3, title: '卡上为零', arc: 'a1', status: 'draft' },
    { no: 4, title: '记录一致', arc: 'a1', status: 'draft' },
  ],
  texts: {
    1: { text: T1, claim: 2600 },
    2: { text: T2, claim: 1000 },
    3: { text: T3, claim: 0, dropFile: true },
    4: { text: T4 },
  },
})
check(R1 < MIN && R2 >= MIN && R3 >= MIN, `（夹具前提）偏高章实测 ${R1} 字 < ${MIN}，偏低章 ${R2} 字、零记录章 ${R3} 字都已过线`)
const c1Full = auditText(c1)
const floorFinding = titled(c1Full.result, 'stats', '低于硬下限')[0]
check(Boolean(floorFinding), '卡上记 2600 / 正文只有一千出头的章，仍然报「低于硬下限」（旧版这里一条都没有）', c1Full.text.match(/低于硬下限[^\n]*/)?.[0] || c1Full.text.slice(0, 160))
const floorItems = itemText(floorFinding)
check(floorItems.includes('第1章') && floorItems.includes(`${R1} 字，差 ${MIN - R1} 字`), `点名的章号和差额都对：第1章 ${R1} 字、差 ${MIN - R1} 字`, floorItems)
check(!floorItems.includes('第2章') && !floorItems.includes('第3章'), '正文 2200 / 2400 字的章不在「低于硬下限」名单里（卡上记 1000 不等于真没写够）', floorItems)
check(c1Full.result.stats.words === R1 + R2 + R3 + R4, `全书字数按盘上实测累加（${c1Full.result.stats.words} = ${R1}+${R2}+${R3}+${R4}）`, String(c1Full.result.stats.words))
const syncFinding = titled(c1Full.result, 'wordsync', '字数记录和正文对不上')[0]
const syncItems = itemText(syncFinding)
check(syncItems.includes(`记录 2600 字，正文 ${R1} 字`) && syncItems.includes(`记录 1000 字，正文 ${R2} 字`), '「字数记录和正文对不上」两个方向都点了名（记录偏高 + 记录偏低）', syncItems)
check(!floorItems.includes('0 字') && !/（0 字）/.test(c1Full.text), '导入章（卡上 0、盘上有正文）不会被印成「0 字」', c1Full.text.match(/[^\n]*0 字[^\n]*/)?.[0] || '')
// 单章模式：只读了那一章。这里断言的是"读到的按实测、没读到的不会被当成有字"——
// 后者（没读到的章不许变成 0 字）真正的观察点在卷字数上，见 [C2] 第二本夹具。
{
  const one = auditOf(c1, { chapter: 1 })
  check(one.result.stats.chapters === 1, '单章体检的「已写章数」只数那一章', String(one.result.stats.chapters))
  check(one.result.stats.words === R1, `单章体检里那一章的字数是盘上实测 ${R1}（不是卡上记的 2600）`, String(one.result.stats.words))
}

// ---------------------------------------------------------------------------
// [C2] 卷字数：导入书（卡上 0、正文在盘上）也要算
// 旧版 arcWords 只加 card.words → 整卷 0 → 「卷字数偏离计划」整节消失。
// ---------------------------------------------------------------------------
console.log('\n[C2] 卷字数：卡上 0 字、正文在盘上的卷也要比计划')
const c2Text = prose(2400)
const c2Real = countWords(c2Text)
const c2 = makeBook('导入卷字数', {
  arcs: [{ id: 'a1', title: '卷一 导入', targetWords: 3000, expectedChapters: 4, status: 'active' }],
  cards: [1, 2, 3, 4].map((no) => ({ no, title: `导入${no}`, arc: 'a1', status: 'draft' })),
  texts: Object.fromEntries([1, 2, 3, 4].map((no) => [no, { text: c2Text, claim: 0, dropFile: true }])),
})
const c2Full = auditText(c2)
const arcDrift = titled(c2Full.result, 'plan', '卷字数偏离')[0]
check(Boolean(arcDrift), '导入书里「卷字数偏离计划」这一节还在（旧版整节消失）', c2Full.text.match(/卷字数[^\n]*/)?.[0] || c2Full.text.slice(0, 160))
const arcItems = itemText(arcDrift)
const arcSum = c2Real * 4
check(arcItems.includes(`卷一 导入：已写 ${fmtWords(arcSum)} / 计划 3,000 字`), `卷字数按盘上正文算到 ${fmtWords(arcSum)}（4×${c2Real}），不是 0`, arcItems)
check(/（\+\d+%）/.test(arcItems), '偏离百分比是正数（写超了），不是 -100% 或空', arcItems)

// 第二本：单章体检（opts.chapter）时，**没读到的章不许被当成 0 字**。
// 这是把 C1 修成另一个 bug 的最短路径：`countWords(texts.get(no) || '')` 对没读的章恒为 0，
// 而 texts 在单章模式下只有被查的那一章——于是卷字数会塌成"只有这一章"，
// 卷一多、章一长，这一塌就是"这一卷没写多少"的假结论。
// 观察点只在这里：其余几条（硬下限、平均字数）都只遍历 written，天然碰不到没读的章。
const c2bT1 = prose(2100)
const c2bT2 = prose(2400)
const c2b = makeBook('单章卷算', {
  arcs: [{ id: 'a1', title: '卷一 单章', targetWords: 3000, expectedChapters: 3, status: 'active' }],
  cards: [1, 2, 3].map((no) => ({ no, title: `单章${no}`, arc: 'a1', status: 'draft' })),
  texts: { 1: { text: c2bT1 }, 2: { text: c2bT2 }, 3: { text: c2bT2 } },
})
const c2bSum = countWords(c2bT1) + countWords(c2bT2) * 2
const c2bFull = auditText(c2b)
const c2bArcFull = titled(c2bFull.result, 'plan', '卷字数偏离')[0]
check(Boolean(c2bArcFull) && itemText(c2bArcFull).includes(`已写 ${fmtWords(c2bSum)}`), `全书体检：卷字数 ${fmtWords(c2bSum)}`, itemText(c2bArcFull))
const c2bOne = auditText(c2b, { chapter: 1 })
const c2bArcOne = titled(c2bOne.result, 'plan', '卷字数偏离')[0]
check(
  Boolean(c2bArcOne) && itemText(c2bArcOne).includes(`已写 ${fmtWords(c2bSum)}`),
  `单章体检（chapter:1）时卷字数仍是 ${fmtWords(c2bSum)}：没读到的章按卡上记录算，不是 0`,
  itemText(c2bArcOne) || '这一节整个消失了（卷字数被算成只剩被查那一章）',
)

// ---------------------------------------------------------------------------
// [C3] 引号：出现了半角就该报
// 旧守卫 `fullCount > asciiCount * 3` 方向反了：半角越多越安静，全书半角（fullCount=0）永不报。
// ---------------------------------------------------------------------------
console.log('\n[C3] 引号：全书半角、零星半角都要报；全角为主才不报')
const asciiChapter = (tag) => `他说："门外有人。"\n\n她把灯拧小。\n\n他又说："别开门。"\n\n${prose(700)}\n\n${tag}`
const c3a = makeBook('引号半角', {
  cards: [{ no: 1, title: '半角一' }, { no: 2, title: '半角二' }],
  texts: { 1: { text: asciiChapter('第一夜') }, 2: { text: asciiChapter('第二夜') } },
})
const c3aFull = auditText(c3a)
const quoteFull = titled(c3aFull.result, 'style', '引号风格不统一')[0]
check(Boolean(quoteFull), '整本都用半角引号的书必须报（旧版 fullCount=0，永不报）', c3aFull.text.match(/引号风格[^\n]*/)?.[0] || c3aFull.text.slice(0, 160))
check(quoteFull && quoteFull.level === 'warn', '半角成规模时是 warn（不是"看一眼"）', quoteFull && quoteFull.level)
check(itemText(quoteFull).includes('半角 4 处') && itemText(quoteFull).includes('全章没有全角引号'), '逐章条目把半角几处、有没有全角都写清', itemText(quoteFull))
check(quoteFull && quoteFull.detail.includes('半角占 100%'), '正文说清这本书现在是"半角为主"（全角为主才算正常的意图保留在文案里）', quoteFull && quoteFull.detail)

// 负对照一：全角为主、只有一处半角 → 也要报，但降成"看一眼"（info），文案点明是全角为主。
const c3b = makeBook('引号零星', {
  cards: [{ no: 1, title: '一处半角' }],
  texts: { 1: { text: `「今天不去了。」\n\n「那明天呢？」\n\n他把杯子推回去。\n\n「明天我去见他。」\n\n书上写着一个 3" 的记号。\n\n${prose(700)}` } },
})
const c3bFull = auditText(c3b)
const sparse = titled(c3bFull.result, 'style', '引号风格不统一')[0]
check(Boolean(sparse) && sparse.level === 'info', '只有一处半角时也报，但级别降到 info（旧版是"从不报"）', sparse && sparse.level)
check(Boolean(sparse) && sparse.detail.includes('全角为主'), '文案保留"全角为主才算正常"的读法：说清它是混进来的', sparse && sparse.detail)

// 负对照二：整本全角 → 一条都不该报（不许为了正过来变成"见到引号就报"）。
const c3c = makeBook('引号全角', {
  cards: [{ no: 1, title: '全角' }],
  texts: { 1: { text: `「今天不去了。」\n\n「那明天呢？」\n\n他把杯子推回去。\n\n「明天我去见他。」\n\n${prose(700)}` } },
})
const c3cFull = auditText(c3c)
check(findingsOf(c3cFull.result, 'style').every((f) => !f.title.includes('引号风格')), '全角引号的书不报引号风格（判据没有反过来误报）', c3cFull.text.match(/引号风格[^\n]*/)?.[0] || '')

// ---------------------------------------------------------------------------
// [C4] 样本不足时不许静默通过
// medianOf 在 n=1/2 时返回自身/较大值 → 「中位×2 取大」永远不可能被超过。
// 单章体检（chapter=N）里 n 恒为 1，所以那两个检查在"修订某一章"时一直等于不存在。
// ---------------------------------------------------------------------------
console.log('\n[C4] 1–2 章的书：格式复读 / 重定语不许数学上不可能触发')
const HEAVY_CLAUSE = '他看见了那个在雨夜里把钥匙交给老赵的人的朋友的邻居的哥哥的钱包。'
const leadLine = (n) => `他敲：\n\n「第${n}次敲门。」`
const t4 = [1, 2, 3, 4, 5].map(leadLine).join('\n\n') + `\n\n${HEAVY_CLAUSE}\n\n` + prose(2100)
const c4 = makeBook('单章复读', {
  cards: [{ no: 1, title: '只有一章' }],
  texts: { 1: { text: t4 } },
})
const c4Full = auditText(c4)
const leadFinding = titled(c4Full.result, 'formatlead', '格式复读')[0]
check(Boolean(leadFinding), '1 章的书里，「格式复读」必须能报（旧版阈值 = 自己的 2 倍，永远报不出来）', c4Full.text.match(/格式复读[^\n]*/)?.[0] || c4Full.text.slice(0, 200))
check(Boolean(leadFinding) && leadFinding.detail.includes('中位数要 3 章以上才有意义'), '样本不足时**说明**了这一轮换了口径（不许静默退化）', leadFinding && leadFinding.detail)
check(Boolean(leadFinding) && leadFinding.detail.includes(`绝对地板 20 处/万字`), '退化用的是 DEFAULTS 里那个按语料标定的绝对地板（20 处/万字）', leadFinding && leadFinding.detail)
const heavyFinding = titled(c4Full.result, 'heavyde', '重定语')[0]
check(Boolean(heavyFinding), '1 章的书里，「重定语」必须能报（同一个 medianOf 缺陷）', c4Full.text.match(/重定语[^\n]*/)?.[0] || c4Full.text.slice(0, 200))
check(itemText(heavyFinding).includes('最长 5 个"的"'), '重定语点出了那一条分句里有 5 个"的"（这条分句是真数出来的，不是猜的）', itemText(heavyFinding))

// 负对照：3 章以上样本够时，仍然按"相对这本书自己"判——四章都均匀复读，谁也不该被点名。
// 少了这一条，把相对阈值整个换成绝对地板也能让上面两条变绿。
const uniform = [1, 2, 3, 4].map((n) => [1, 2, 3, 4, 5, 6].map((k) => leadLine(k)).join('\n\n') + `\n\n${prose(2100)}`).join('\n\n')
const c4b = makeBook('四章均匀', {
  cards: [1, 2, 3, 4].map((no) => ({ no, title: `均匀${no}` })),
  texts: Object.fromEntries([1, 2, 3, 4].map((no) => [no, { text: uniform }])),
})
const c4bFull = auditText(c4b)
check(!titled(c4bFull.result, 'formatlead', '格式复读').length, '4 章都同样复读时一条都不报（相对这本书自己的口径还在，没退成绝对地板）', c4bFull.text.match(/格式复读[^\n]*/)?.[0] || '')

// ---------------------------------------------------------------------------
// [C5] opts.arc：按 id 或标题匹配；查不到就明说，不许拿全书凑数
// ---------------------------------------------------------------------------
console.log('\n[C5] arc 参数：id/标题都能命中，查不到说「没有这一卷」而不是「未分卷」')
// 一卷正常句子（短句、无对白）+ 一卷里塞一章**完全不搭**的长句，让漂移有东西可抓。
const normalText = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? '他推开门。' : i % 3 === 1 ? '灯还亮着。' : '桌上有杯子。')).join('')
const outlierText = `${'他在那个下着雨的夜里从很远的地方一步一步走进来看着屋子里所有人的脸然后坐下来把湿透的外套挂在椅背上等着别人先开口'.repeat(40)}。`
const c5 = makeBook('漂移分卷', {
  arcs: [
    { id: 'a1', title: '卷一 甲' },
    { id: 'a2', title: '卷二 乙' },
  ],
  cards: [
    { no: 1, title: '甲一', arc: 'a1' },
    { no: 2, title: '甲二', arc: 'a1' },
    { no: 3, title: '甲三', arc: 'a1' },
    { no: 4, title: '甲四', arc: 'a1' },
    { no: 5, title: '甲怪', arc: 'a1' },
    { no: 6, title: '乙一', arc: 'a2' },
    { no: 7, title: '乙二', arc: 'a2' },
    { no: 8, title: '乙三', arc: 'a2' },
  ],
  texts: {
    1: { text: normalText },
    2: { text: normalText },
    3: { text: normalText },
    4: { text: normalText },
    5: { text: outlierText },
    6: { text: normalText },
    7: { text: normalText },
    8: { text: normalText },
  },
})
const byTitle = auditText(c5, { arc: '卷一 甲' })
check(titled(byTitle.result, 'drift', '卷内风格漂移：卷一 甲').length === 1, '按**标题**传 arc：漂移报告点名「卷一 甲」', byTitle.text.match(/卷内风格漂移[^\n]*/)?.[0] || '')
const byId = auditText(c5, { arc: 'a1' })
check(titled(byId.result, 'drift', '卷内风格漂移：卷一 甲').length === 1, '按**卷 id** 传 arc：同一卷同样查得出来', byId.text.match(/卷内风格漂移[^\n]*/)?.[0] || '')
const byUpper = auditText(c5, { arc: 'A1' })
check(titled(byUpper.result, 'drift', '卷内风格漂移：卷一 甲').length === 1, 'id 大小写手滑（A1）也认（旧版会当成"卷名拼错"→ 拿全书算）', byUpper.text.match(/卷内风格漂移[^\n]*/)?.[0] || '')
const calmArc = auditText(c5, { arc: '卷二 乙' })
check(!titled(calmArc.result, 'drift', '卷内风格漂移').length, '传平静的那一卷时不许把全书算成漂移（不许退化成全书）', calmArc.text.match(/卷内风格漂移[^\n]*/)?.[0] || '')
const typo = auditText(c5, { arc: '卷三 丙' })
const noArc = titled(typo.result, 'drift', '没有这一卷')[0]
check(Boolean(noArc), '卷名拼错时明说「没有这一卷」（旧版会当成"拿全书算"，还印成「未分卷」）', typo.text.match(/没有这一卷[^\n]*/)?.[0] || typo.text.slice(0, 200))
check(Boolean(noArc) && noArc.title.includes('卷三 丙'), '提示里回显了用户传的那个写法（知道是哪一处拼错）', noArc && noArc.title)
check(!typo.text.includes('未分卷'), '拼错时不会印出「未分卷」这种冒充结论的标题', typo.text.match(/[^\n]*未分卷[^\n]*/)?.[0] || '')
check(!titled(typo.result, 'drift', '卷内风格漂移').length, '拼错时这一轮**不**产出任何漂移结论（不拿别的卷凑数）', typo.text.match(/卷内风格漂移[^\n]*/)?.[0] || '')
check(itemText(noArc).includes('卷一 甲') && itemText(noArc).includes('卷二 乙'), '提示里列出真实存在的卷（id + 标题），照着改就行', itemText(noArc))

// ---------------------------------------------------------------------------
// [C6] 容量：导入书不是空卡
// ---------------------------------------------------------------------------
console.log('\n[C6] 容量：盘上有正文的章不再被当成"还没写"')
const thinScenes = ['他在门口等一个人', '雨一直下']
const c6 = makeBook('容量导入', {
  cards: [
    { no: 1, title: '写完了', status: 'draft', scenes: thinScenes },
    { no: 2, title: '还没写', status: 'planned', scenes: thinScenes },
  ],
  texts: { 1: { text: prose(2100), claim: 0, dropFile: true } },
})
const c6Full = auditText(c6)
const cap = titled(c6Full.result, 'capacity', '容量不足')[0]
const capItems = itemText(cap)
check(Boolean(cap), '还有一张真没写的卡 → 「容量不足」照旧要报（判据没被架空）', c6Full.text.match(/容量不足[^\n]*/)?.[0] || c6Full.text.slice(0, 200))
check(capItems.includes('第2章') && !capItems.includes('第1章'), '只点名真没写的第 2 章；盘上有正文的导入章（第 1 章）不再被当成空卡', capItems)
check(cap && cap.total === 1, '容量不足总共 1 张卡（旧版是 2 张：把写完的第 1 章也算进去）', cap && String(cap.total))

// ---------------------------------------------------------------------------
// [C7] realSum = 0 时不许印 Infinity / NaN
// ---------------------------------------------------------------------------
console.log('\n[C7] 正文数不出字时不许出现 +Infinity%')
const c7 = makeBook('空正文', {
  cards: [1, 2, 3, 4, 5].map((no) => ({ no, title: `空${no}`, status: 'draft' })),
  texts: Object.fromEntries([1, 2, 3, 4, 5].map((no) => [no, { text: '……', claim: 2600 }])),
})
const c7Full = auditText(c7)
const zeroBody = titled(c7Full.result, 'wordsync', '一个可数的字都没有')[0]
check(Boolean(zeroBody), '五章正文里一个可数的字都没有时，给的是"正文数不出字"这条（不是"合计多 13050 字"）', c7Full.text.match(/字数记录系统性[^\n]*/)?.[0] || c7Full.text.slice(0, 240))
check(!/Infinity|NaN/.test(c7Full.text), '报告里没有 Infinity / NaN（旧版这一节印的是 +Infinity%）', c7Full.text.match(/[^\n]*(Infinity|NaN)[^\n]*/)?.[0] || '')
check(zeroBody && zeroBody.detail.includes('不给百分比'), '文案说清了为什么这次不给百分比', zeroBody && zeroBody.detail)
check(c7Full.result.stats.words === 0, '全书字数按盘上实测是 0（卡上的 2600 不顶用）', String(c7Full.result.stats.words))

// ---------------------------------------------------------------------------
// [C8] focus 白名单 ↔ 实际 emit 的 code，一一对上
// ---------------------------------------------------------------------------
console.log('\n[C8] focus=ledger 要能看到「回叙段」；白名单与 emit 的 code 一一对上')
const c8 = makeBook('回叙', {
  cards: [1, 2, 3, 4].map((no) => ({ no, title: `第${no}日`, status: 'final' })),
  texts: Object.fromEntries([1, 2, 3, 4].map((no) => [no, { text: prose(2100) }])),
  timeline: [
    { when: '第一天 雨夜', at: 1, order: 10 },
    { when: '第一天 深夜', at: 2, order: 5 },
    { when: '第二天', at: 3, order: 12 },
    { when: '第三天', at: 4, order: 14 },
  ],
})
const ledgerFocus = auditText(c8, { focus: 'ledger' })
const recall = findingsOf(ledgerFocus.result, 'timeline-recall')[0]
check(Boolean(recall), 'focus=ledger 看得到 ledgerConflicts 发出的 timeline-recall（旧版被白名单滤掉）', ledgerFocus.text.slice(0, 240))
check(Boolean(recall) && String(recall.title).includes('回叙段'), '那一条就是「回叙段」，不是别的台账冲突', recall && recall.title)
check(!ledgerFocus.text.includes('没有发现结构性问题'), 'focus=ledger 不再返回"这本书很干净"这种假绿', ledgerFocus.text.match(/没有发现结构性问题[^\n]*/)?.[0] || '')
// 反向：这本书不该有别的东西伪装成台账冲突（否则上面那条也可能只是"别的冲突里带了回叙"）。
check(ledgerFocus.result.findings.length === 1, '这本书在 focus=ledger 下只有这一条台账结论', ledgerFocus.result.findings.map((f) => f.code).join(','))

// 静态交叉核对：不许手抄清单，直接扫源文件里的 code 字面量与白名单对一遍。
// 两个方向都要查：
//   ① 白名单里写了一个没人 emit 的 code → 那个 focus 少看一类，静默；
//   ② 有 code 谁都不收（且它自己不是 focus 名）→ 那条检查只在 focus=all 里出现过。
{
  /**
   * 把源码里每个 `add(...)` 调用的第 2 个参数抠出来（是字面量 code 才算）。
   *
   * 为什么不用正则一把梭：add() 的**级别**那一参有三种写法——
   *   字面量      add('bad', 'memory', …)
   *   变量        add(level, 'drift', …)
   *   三元表达式  add(errors.length ? 'warn' : 'info', 'platform', …)
   * 正则只认前两种，后一种会让 formatlead / knife / shuang / prose / platform 全部
   * 漏出清单——于是"白名单里有没人 emit 的条目"这条断言会**凭空变红**，
   * 而红的原因是我自己的提取器太笨。所以这里按括号配平真的切一次参数。
   */
  function codesFromAdds(src) {
    const codes = new Set()
    for (let from = 0; ; ) {
      const at = src.indexOf('add(', from)
      if (at < 0) break
      let i = at + 4
      let depth = 0
      let quote = ''
      let cur = ''
      const args = []
      for (; i < src.length; i += 1) {
        const ch = src[i]
        if (quote) {
          cur += ch
          if (ch === '\\') {
            cur += src[i + 1] || ''
            i += 1
            continue
          }
          if (ch === quote) quote = ''
          continue
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          quote = ch
          cur += ch
          continue
        }
        if (ch === '(' || ch === '[' || ch === '{') {
          depth += 1
          cur += ch
          continue
        }
        if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0 && ch === ')') break
          depth -= 1
          cur += ch
          continue
        }
        if (ch === ',' && depth === 0) {
          args.push(cur.trim())
          cur = ''
          continue
        }
        cur += ch
      }
      args.push(cur.trim())
      const m = /^'([a-z][a-z0-9-]{1,24})'$/.exec(args[1] || '')
      if (m) codes.add(m[1])
      from = i + 1
    }
    return codes
  }

  const auditSrc = fs.readFileSync(new URL('../lib/audit.js', import.meta.url), 'utf8')
  const ledgerSrc = fs.readFileSync(new URL('../lib/ledger.js', import.meta.url), 'utf8')
  const emitted = new Set([...codesFromAdds(auditSrc), ...codesFromAdds(ledgerSrc)])
  const alias = auditMod.FOCUS_ALIAS || {}
  const aliased = new Set(Object.values(alias).flat())
  // 提取器自检：它必须至少看得见 add() 的三种级别写法各一个样本，否则下面的
  // "死条目"断言会把提取器的缺陷当成代码的缺陷。这三个 code 分别由字面量、
  // 三元、以及 ledger.js 的字面量发出。
  check(
    emitted.has('memory') && emitted.has('formatlead') && emitted.has('item-holder'),
    '（核对前提）code 提取器认得出 add() 的三种级别写法（memory / formatlead / item-holder）',
    [...emitted].sort().join(','),
  )
  check(aliased.has('timeline-recall'), '白名单里确实补了 timeline-recall（不是靠 want() 的精确匹配碰巧）', [...aliased].join(','))
  check(emitted.has('timeline-recall'), '（核对前提）ledger.js 里确实还 emit 着 timeline-recall', [...emitted].sort().join(','))

  // focus 名本身也能命中同名 code（want() 里的精确匹配），所以"可达"= 在某个白名单里 或 本身就是 focus 名。
  let foci = []
  try {
    const indexSrc = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
    const m = indexSrc.match(/focus:\s*\{[\s\S]{0,400}?enum:\s*\[([\s\S]{0,600}?)\]/)
    if (m) foci = [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1])
  } catch {
    /* index.js 读不到就退回下面的快照清单 */
  }
  if (!foci.length) {
    // index.js 是别人正在改的文件：拿不到枚举不至于让本文件红。
    // 退回一份快照（v1.12.1 的 novel_audit.focus），并在下面把这件事说出来。
    foci = ['all', 'gate', 'memory', 'threads', 'characters', 'plan', 'ledger', 'drift', 'style', 'flaws', 'knife', 'shuang', 'prose', 'officialese', 'reality', 'stats', 'hooks', 'content', 'capacity', 'coverage']
    console.log('  · 注：没读到 lib/index.js 的 focus 枚举，退回本文件里的快照清单（不计入断言）')
  }
  const deadWhitelist = [...aliased].filter((c) => !emitted.has(c))
  check(deadWhitelist.length === 0, '白名单里每个 code 都真的有人 emit（没有拼错的死条目）', deadWhitelist.join(','))
  const orphan = [...emitted].filter((c) => !aliased.has(c) && !foci.includes(c))
  check(orphan.length === 0, '每个 emit 的 code 都至少被一个 focus 收着（没有只在 focus=all 里露面的孤儿）', orphan.join(','))

  // 行为侧的第三条：任一 focus 下返回的 findings，code 必须真的属于这个 focus。
  // 抓的是"绕过 want() 直接 push"这一类（旧代码里合成标尺那条就是这么漏出去的）。
  const leak = []
  for (const focus of foci) {
    if (focus === 'all') continue
    const r = auditOf(c1, { focus }).result
    for (const f of r.findings) {
      const ok = focus === f.code || (Array.isArray(alias[focus]) && alias[focus].includes(f.code))
      if (!ok) leak.push(`${focus}→${f.code}`)
    }
  }
  check(leak.length === 0, '每个 focus 返回的 findings 都真的属于这一类（没有绕过白名单混进来的）', leak.join(','))
}

// ---------------------------------------------------------------------------
// 收尾：任何一本夹具的报告里都不许出现 Infinity / NaN
// ---------------------------------------------------------------------------
console.log('\n[总] 所有夹具报告里不许出现 Infinity / NaN')
const dirty = renderedTexts.filter((t) => /Infinity|NaN/.test(t))
check(dirty.length === 0, `${renderedTexts.length} 份体检报告都干净`, dirty.length ? dirty[0].match(/[^\n]*(Infinity|NaN)[^\n]*/)?.[0] : '')

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
} catch {
  /* Windows 上偶尔被占用，留着不影响结论 */
}

console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
