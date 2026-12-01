#!/usr/bin/env node
/**
 * 参数与回执口径的回归：八条"用户什么都没做错，程序静默做错了事"。
 *
 * 这一份全部来自一次独立审计的实测复现，八条都同一个形状——**回执看起来正常**：
 *
 *   ① `novel_write` 的章号解析不出来时会**落到"待写的那一章"**。实测 chapter =
 *      `0` / `-2` / `1.7` / `"abc"` / `"第1章~第2章"` 五种写法全部写进第 2 章，
 *      把原来 2100 字的正文顶成新写的几十个字，回执只说「已落盘：第 2 章」。
 *      根子有两层：`singleNumber('-2')` 会把负号忽略掉得到 2；而兜底那行
 *      `Math.round(Number(x)) || nextChapterNo()` 的右半边正是最常被写的那一章。
 *
 *   ② `novel_outline remove.chapters: ["5"]`（字符串章号）一张卡都删不掉
 *      （`includes` 比的是数字 5），而回执照样写「删除 1 章卡」——那个数是照
 *      **请求**算的，不是照**真的删掉的**算的。
 *
 *   ③ `novel_new` 的 `mainArc` / `ending` / `sellingPoints` 填了不落盘：schema 上
 *      它们是三个独立顶层参数，而 store 只在给了 `concept` 或 `logline` 时才建
 *      concept 那一块。用户填了、回执只字未提、开书清单还写着「构想 还没写」。
 *
 *   ④ `novel_audit focus=content/capacity/coverage` 被统一枚举闸拦死，而这三项检查
 *      一直在 audit.js 里；`focus=STYLE` / `pen action=Scan` 也被拦——那两处工具内部
 *      本来就写了 `toLowerCase()`，属于"随手写也能用"。
 *
 *   ⑤ `novel_bible` 删一个对不上的名字（多一个空格），回执一句不吭；`novel_ledger`
 *      删不到时说「没有写入任何条目」——那是写入口径的话，而用户做的是删。
 *
 *   ⑥ `novel_export from:"第三段"` 静默当"没给"，**导出一整本**；`from>to` 导出 0 章
 *      并报「可能还没写」。用户拿着一份以为"只有第 3 章之后"的稿子去投。
 *
 * 写法与 tools/verify-store.mjs 一致：假 ctx + 收集 tools.register，书库落在 %TEMP%。
 * 单独可跑：node tools/verify-args.mjs（失败 exit 1）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chapterFileRel, chapterHasFile, chapterTextAudit, projectSummary } from '../lib/store.js'
import { ALWAYS_ON, createSurface } from '../lib/surface.js'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-args-${Date.now().toString(36)}`)
// 双保险：config.root 指向临时目录，DSH_HOME 也挪走；真实书库全程只读。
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

const tools = new Map()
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
  logger: { info() {}, warn() {} },
}

const mod = await import('../lib/index.js')
mod.apply(ctx, { root: tmpRoot })

async function call(name, args) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`没有工具 ${name}`)
  try {
    const out = await tool.execute(args || {})
    return typeof out === 'string' ? out : JSON.stringify(out)
  } catch (error) {
    return `EXC ${error && error.message}`
  }
}

const readProject = (book) => JSON.parse(fs.readFileSync(path.join(tmpRoot, book, 'novel.json'), 'utf8'))
const chapterOf = (book, no) => readProject(book).chapters.find((c) => c.no === no)
const PARA = '他把袖子拉到手腕上，指头在桌沿敲了三下。窗外的雨点子打在铁皮棚上，一下一下，像有人在数。'

// ---------------------------------------------------------------------------
// ① 章号写错不许落到"待写的那一章"
// ---------------------------------------------------------------------------
console.log('\n[①] novel_write：章号解析不出来时要拦住，不能覆盖待写的那一章')
{
  await call('novel_new', { title: '章号书' })
  for (const no of [1, 2, 3]) {
    await call('novel_write', { novel: '章号书', chapter: no, title: `第${no}章`, force: true, text: `甲${no}`.repeat(60) })
  }
  const fileBefore = chapterOf('章号书', 2).file

  for (const bad of [0, -2, 1.7, 'abc', '第1章~第2章']) {
    const out = await call('novel_write', { novel: '章号书', chapter: bad, force: true, text: '测试测试测试'.repeat(20) })
    check(/解析不出一个正文章号/.test(out), `chapter=${JSON.stringify(bad)} 被拦住`, out)
  }

  // 最要紧的不是"报了错"，而是第 2 章的正文**一个字节都没动**
  const after = chapterOf('章号书', 2)
  const text = fs.readFileSync(path.join(tmpRoot, '章号书', after.file), 'utf8')
  check(text.startsWith('甲2'), '第 2 章的正文没被顶掉', text.slice(0, 40))
  check(after.file === fileBefore, '第 2 章的 file 也没变', `${fileBefore} → ${after.file}`)

  // 反过来：合法写法仍然要收，否则这道闸就成了"什么都写不进去"
  const ok = await call('novel_write', { novel: '章号书', chapter: '第2章', force: true, text: '乙乙乙乙乙乙乙乙乙乙'.repeat(20) })
  check(/已落盘/.test(ok), 'chapter:"第2章" 仍然收', ok.split('\n')[0])
  const text2 = fs.readFileSync(path.join(tmpRoot, '章号书', chapterOf('章号书', 2).file), 'utf8')
  check(text2.startsWith('乙'), '这次确实写进了第 2 章（证明上一条不是"全拦住"）', text2.slice(0, 20))

  // 不给章号仍然是"落到待写的那一章"（`pendingChapter` 取的是**最早还没定稿**的那一章，
  // 不是"下一章"——所以这里只断言它落了盘，不钉死章号）。
  const autoCard = await call('novel_write', { novel: '章号书', force: true, text: PARA.repeat(30) })
  check(/已落盘：第 \d+ 章/.test(autoCard), '不给 chapter 时仍然自动挑一章（原有行为没被带坏）', autoCard.split('\n')[0])

  // 大小写宽容**不能**推广到写盘枚举：mode:'APPEND' 一旦被放过，就会落进 replace 分支
  const upper = await call('novel_write', { novel: '章号书', chapter: 1, mode: 'APPEND', force: true, text: 'x'.repeat(40) })
  check(/不认识的 mode/.test(upper), 'mode:"APPEND" 仍然被拒（大小写宽容只给"实现里会小写化"的参数）', upper)
}

// ---------------------------------------------------------------------------
// ② 删卡的计数要照"真的删掉几张"算，字符串章号也要认
// ---------------------------------------------------------------------------
console.log('\n[②] novel_outline remove：字符串章号 + 计数照实')
{
  await call('novel_new', { title: '删卡书' })
  // 注意：卡上有正文的章**按设计不许删**（删了磁盘上的正文就成孤儿），
  // 所以这里只建卡、不写正文。
  await call('novel_outline', { novel: '删卡书', chapters: [{ no: 1, title: '第1章' }, { no: 5, title: '第5章' }] })
  const before = readProject('删卡书').chapters.map((c) => c.no)
  const del = await call('novel_outline', { novel: '删卡书', remove: { chapters: ['5'] } })
  const after = readProject('删卡书').chapters.map((c) => c.no)
  check(!after.includes(5), 'remove.chapters:["5"] 真的删掉了（以前一张不删）', JSON.stringify(after))
  check(/删除 1 章卡/.test(del), '回执说删了 1 张', del.split('\n').slice(0, 3).join(' | '))
  check(before.includes(5) && after.length === before.length - 1, '盘上确实少了一张', '')

  // 有正文的卡仍然不许删，而且要单列一行说明
  await call('novel_write', { novel: '删卡书', chapter: 1, title: '第1章', force: true, text: PARA.repeat(30) })
  const withBody = await call('novel_outline', { novel: '删卡书', remove: { chapters: [1] } })
  check(/删除 0 章卡/.test(withBody), '有正文的卡没被删（删除 0）', withBody.split('\n').slice(0, 3).join(' | '))
  check(/有正文，卡没删/.test(withBody), '并且说清了为什么没删', withBody)

  // 删一个不存在的号：以前回执也写「删除 1 章卡」
  const ghost = await call('novel_outline', { novel: '删卡书', remove: { chapters: [99] } })
  check(/删除 0 章卡/.test(ghost), '删不存在的号 → 回执说 0 张（以前说 1 张）', ghost.split('\n').slice(0, 3).join(' | '))
  check(/第 99 章本来就没有卡/.test(ghost), '并且点名那一号本来就没有卡', ghost)

  const bad = await call('novel_outline', { novel: '删卡书', remove: { chapters: [-2] } })
  check(/解析不出章号/.test(bad), 'remove.chapters:[-2] 被拦住', bad)
}

// ---------------------------------------------------------------------------
// ③ novel_new 的 mainArc / ending / sellingPoints 要真的落盘
// ---------------------------------------------------------------------------
console.log('\n[③] novel_new：构想三件套（schema 上的独立顶层参数）')
{
  const created = await call('novel_new', {
    title: '构想书',
    mainArc: '从山门被灭写到重建山门',
    ending: '他成了那个自己最不想成为的人',
    sellingPoints: ['冷硬', '复仇'],
  })
  const concept = readProject('构想书').concept
  check(String(concept.mainArc).includes('山门'), 'mainArc 落盘了', JSON.stringify(concept))
  check(String(concept.ending).includes('不想成为'), 'ending 落盘了', '')
  check(Array.isArray(concept.sellingPoints) && concept.sellingPoints.length === 2, 'sellingPoints 落盘了', JSON.stringify(concept.sellingPoints))
  check(!/构想 还没写|构想\s*还没写/.test(created), '开书清单不再说"构想 还没写"', created.slice(0, 200))
}

// ---------------------------------------------------------------------------
// ④ focus / action：补上漏掉的枚举值，并让"实现里本来就会小写化"的参数收住大小写
// ---------------------------------------------------------------------------
console.log('\n[④] novel_audit focus / novel_pen action')
{
  for (const focus of ['STYLE', 'capacity', 'coverage', 'content']) {
    const out = await call('novel_audit', { novel: '章号书', focus })
    // 只断言"没报某个错"是不够的：`call()` 在抛异常时返回的是 `EXC …`，它也不含
    // 「不认识的 focus」——于是"直接 throw"和"收进去了"在这条断言下长得一模一样。
    // 必须同时要求它是一份**真的报告**。
    check(!/不认识的 focus/.test(out) && /体检/.test(out), `focus=${JSON.stringify(focus)} 收进去了（出的是一份体检报告，不是异常）`, out.slice(0, 140))
  }
  // 但拼错仍然要拦——`want()` 谁都不匹配，会变成一份 143 字符的假绿报告
  const typo = await call('novel_audit', { novel: '章号书', focus: 'capcity' })
  check(/不认识的 focus/.test(typo), 'focus 拼错仍然被拒（没被放宽成"什么都收"）', typo.slice(0, 140))

  const pen = await call('novel_pen', { novel: '章号书', action: 'Scan' })
  // 同上：必须是一份化名扫描回执，而不是 `EXC`（异常也不含「不认识的 action」）
  check(!/不认识的 action/.test(pen) && /化名|指涉/.test(pen), 'pen action="Scan" 收进去了（出的是一份扫描回执，不是异常）', pen.slice(0, 140))
  const penTypo = await call('novel_pen', { novel: '章号书', action: 'scna' })
  check(/不认识的 action/.test(penTypo), 'pen action 拼错仍然被拒（拼错 apply 会改正文）', penTypo.slice(0, 140))
}

// ---------------------------------------------------------------------------
// ⑤ 删不到要点名
// ---------------------------------------------------------------------------
console.log('\n[⑤] 删不到的时候不能一声不吭')
{
  await call('novel_bible', { novel: '章号书', patch: { characters: [{ name: '张三' }] } })
  const miss = await call('novel_bible', { novel: '章号书', patch: { remove: { characters: ['张三 '] } } })
  check(/没删到/.test(miss), 'bible 删一个对不上的名字（带尾空格）要说出来', miss.split('\n').slice(0, 5).join(' | '))
  check(/张三 /.test(miss), '并且点名是哪一个', miss)

  await call('novel_ledger', { novel: '章号书', patch: { items: [{ name: '断刀', holder: '张三' }] } })
  const lmiss = await call('novel_ledger', { novel: '章号书', patch: { remove: { items: ['断刀（缺刃）'] } } })
  check(/没有删到任何条目/.test(lmiss), 'ledger 删不到时不再说"没有写入任何条目"（那是写入口径）', lmiss.split('\n').slice(0, 4).join(' | '))
  check(/道具「断刀（缺刃）」/.test(lmiss), '并且点了道具名', lmiss)
}

// ---------------------------------------------------------------------------
// ⑥ 导出区间
// ---------------------------------------------------------------------------
console.log('\n[⑥] novel_export 的 from / to')
{
  await call('novel_new', { title: '区间书' })
  for (const no of [1, 2, 3]) {
    await call('novel_write', { novel: '区间书', chapter: no, title: `第${no}章`, force: true, text: PARA.repeat(30) })
  }
  const bad = await call('novel_export', { novel: '区间书', format: 'md', from: '第三段' })
  check(/解析不出章号/.test(bad), 'from:"第三段" 被拦住（以前静默当没给 → 导出一整本）', bad.slice(0, 160))

  const cn = await call('novel_export', { novel: '区间书', format: 'md', from: '第3章', out: 'exports/cn.md' })
  check(/章数：1/.test(cn), 'from:"第3章" 按 3 解析', cn.split('\n').slice(0, 4).join(' | '))

  const inverted = await call('novel_export', { novel: '区间书', format: 'md', from: 3, to: 1 })
  check(/比 to/.test(inverted), 'from>to 被拦住（以前报"可能还没写"）', inverted.slice(0, 160))

  const good = await call('novel_export', { novel: '区间书', format: 'md', from: 2, to: 3, out: 'exports/r.md' })
  check(/章数：2/.test(good), '合法区间照常导出', good.split('\n').slice(0, 4).join(' | '))
}

// ---------------------------------------------------------------------------
// ⑦ 字数口径：`novel_status` 的进度不能对着一份丢了的正文继续乐观；
//    "卡上什么都没记、但 chapters/ 里真有文件"的导入书要能被体检看见
// ---------------------------------------------------------------------------
// 两件事同一个根源：**"这本书多少字"有三份算法**。`projectSummary` 累加 `card.words`，
// `novel_audit` 按磁盘正文数，而导入进来的书写盘时没记过 `card.words`。
// 实测删掉一章正文之后：status 6,720 / audit 3,360，面板进度条画的是 33.6%。
console.log('\n[⑦] 字数口径自证 + 导入书')
{
  await call('novel_new', { title: '字数书', targetWords: 20000 })
  for (const no of [1, 2]) {
    await call('novel_write', { novel: '字数书', chapter: no, title: `第${no}章`, force: true, text: PARA.repeat(40) })
  }
  const before = await call('novel_status', { novel: '字数书' })
  check(!/偏乐观/.test(before), '正文都在的时候不啰嗦', before.split('\n').slice(0, 4).join(' | '))
  const optimistic = Number((before.match(/进度：([\d,]+) 字/) || [])[1]?.replace(/,/g, '')) || 0

  const ch2 = readProject('字数书').chapters.find((c) => c.no === 2)
  fs.rmSync(path.join(tmpRoot, '字数书', ch2.file), { force: true })
  const after = await call('novel_status', { novel: '字数书' })
  check(/偏乐观/.test(after), '删掉正文之后点出来了（以前那个进度照样好看）', after.split('\n').slice(0, 5).join(' | '))
  check(/第 ?2 ?章/.test(after), '点名是哪一章', after)
  check(/稿子丢了，不是还没写/.test(after), '说清这不是没写', '')
  const real = Number((after.match(/算，是 ([\d,]+) 字/) || [])[1]?.replace(/,/g, '')) || 0
  check(real > 0 && real < optimistic, `两个数都在，且"真实"更小（${optimistic} → ${real}）`, '')

  const audit = await call('novel_audit', { novel: '字数书' })
  const auditWords = Number((audit.match(/([\d,]+) 字 · 平均/) || [])[1]?.replace(/,/g, '')) || 0
  check(auditWords === real, `audit 那个数和 status 的"真实"一致（${auditWords} vs ${real}）`, audit.slice(0, 200))

  // 导入：卡上 words 0、file 空，但约定路径上有正文
  await call('novel_new', { title: '导入书' })
  const pj = readProject('导入书')
  pj.chapters = [{ no: 1, title: '第一章', arc: '', status: 'planned', words: 0, file: '' }]
  fs.writeFileSync(path.join(tmpRoot, '导入书', 'novel.json'), JSON.stringify(pj), 'utf8')
  const rel = chapterFileRel({ no: 1, title: '第一章' })
  fs.mkdirSync(path.join(tmpRoot, '导入书', 'chapters'), { recursive: true })
  fs.writeFileSync(path.join(tmpRoot, '导入书', rel), PARA.repeat(40), 'utf8')

  check(chapterHasFile(path.join(tmpRoot, '导入书'), { no: 1, title: '第一章', file: '' }) === true, 'chapterHasFile 看得到约定路径上的正文', '')
  const imported = await call('novel_audit', { novel: '导入书' })
  check(/已写 1 章/.test(imported), '体检把它算成"已写 1 章"（以前连读都不读）', imported.slice(0, 300))
  const importedWords = Number((imported.match(/([\d,]+) 字 · 平均/) || [])[1]?.replace(/,/g, '')) || 0
  check(importedWords > 1000, '并且数到了正文的字数（不是"已写 1 章 · 0 字"）', String(importedWords))

  // 快扫只 stat 不读：真实书库 380 张卡上必须在毫秒级
  const sample = chapterTextAudit(readProject('字数书'), path.join(tmpRoot, '字数书'))
  check(sample.missing.length === 1 && sample.missing[0].no === 2, 'chapterTextAudit 只报真缺的那一章', JSON.stringify(sample.missing))
  check(sample.missingWords > 0, '并且带上了缺掉的字数', String(sample.missingWords))
}

// ---------------------------------------------------------------------------
// ⑧ 缺章口径的缓存：删掉正文之后必须**立刻**反映出来
// ---------------------------------------------------------------------------
// 这一条是这一整套里最容易做错的地方。`chapterTextAudit` 带缓存（它挂在 `/state`
// 每 6 秒一次的轮询上），而它量的就是"正文文件还在不在"——删掉一个 .md **不会动
// novel.json**。所以缓存键里必须有 `chapters/` 目录自己的 mtime；只盯 novel.json
// 的指纹会把这个函数要抓的那类情况整个漏掉，而且漏得毫无痕迹（永远返回上一次的 0）。
console.log('\n[⑧] 缺章口径的缓存：删掉正文必须立刻反映')
{
  await call('novel_new', { title: '缓存书' })
  for (const no of [1, 2]) {
    await call('novel_write', { novel: '缓存书', chapter: no, title: `第${no}章`, force: true, text: PARA.repeat(30) })
  }
  const dir = path.join(tmpRoot, '缓存书')

  const before = chapterTextAudit(readProject('缓存书'), dir)
  check(before.missing.length === 0, '一开始没有缺章', JSON.stringify(before.missing))

  const ch2 = readProject('缓存书').chapters.find((c) => c.no === 2)
  fs.rmSync(path.join(dir, ch2.file), { force: true })
  const after = chapterTextAudit(readProject('缓存书'), dir)
  check(
    after.missing.length === 1 && after.missing[0].no === 2,
    '删掉正文之后立刻报缺（缓存键必须含 chapters/ 的 mtime，只看 novel.json 会永远返回 0）',
    JSON.stringify(after.missing),
  )

  const s = projectSummary(readProject('缓存书'), dir)
  check(s.missingCount === 1, 'projectSummary(project, dir) 带上了 missingCount', String(s.missingCount))
  check(s.wordsOnDisk === s.words - s.missingWords, `wordsOnDisk = 卡上字数 − 缺掉的字数（${s.wordsOnDisk} vs ${s.words} − ${s.missingWords}）`, '')
  check(Array.isArray(s.missingSample) && s.missingSample[0] === 2, 'missingSample 点了章号', JSON.stringify(s.missingSample))

  // 不传 dir 时保持老行为：书单页 / 导出那些只要"卡上记了多少"的调用方不受影响。
  const plain = projectSummary(readProject('缓存书'))
  check(plain.missingCount === undefined && plain.wordsOnDisk === undefined, '不传 dir 时不带这些字段（老调用方行为不变）', JSON.stringify(plain).slice(0, 140))
}

// ---------------------------------------------------------------------------
// ⑨ 常驻体积预算：整套工具的定义每一轮都在上下文里，跟这一轮写不写小说无关
// ---------------------------------------------------------------------------
// 这一条不是"再压一点"，是**让这件事不再无声地长回去**。1.9.0 把 24 个工具压到
// 25,870 字符（≈17.2k token），之后 1.10 / 1.11 一路涨回 29,886——没有哪一版是错的，
// 每一版都在给 schema 补一段"这个字段什么意思"。三个月后回头看，就是白付 3k token。
//
// 所以：总量有上限，涨过就红，并且当次就点出是哪几个工具占的。四个大工具另有单独的帽子，
// 因为它们占了全部的 1/3，而摊到 24 个工具的平均数会把它们藏起来。
// 帽子是"加字段要有人负责"的意思，不是不许加——真要加就改这里，改的时候看得见。
//
// 1.12.0 起这个数是**上限**（mode=all 时就是真的这么多），而平时按需模式只露两个入口，
// 所以另有一条更重要的帽子：入口那两个 ≤ 760 字符。那才是绝大多数会话实际付的钱。
const WIRE_BUDGET = 27_100
const WIRE_TOOL_CAPS = { novel_bible: 3_050, novel_outline: 3_220, novel_write: 1_790, novel_ledger: 1_330, novel_open: 520 }
const ENTRY_BUDGET = 760
console.log('\n[⑨] 常驻体积：整套工具多少字符 / 按需模式下露出来的那两个多少字符')
{
  const sizeOf = (t) => JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length
  const rows = [...tools.values()].map((t) => ({ name: t.name, size: sizeOf(t) })).sort((a, b) => b.size - a.size)
  const total = rows.reduce((s, r) => s + r.size, 0)
  const entry = rows.filter((r) => ALWAYS_ON.has(r.name))
  const entrySum = entry.reduce((s, r) => s + r.size, 0)
  console.log(`  · 合计 ${total} 字符（≈ ${(total / 1.5 / 1000).toFixed(1)}k token，按 1.5 字符/token）`)
  console.log(`  · 按需模式下模型实际看见的：${entry.map((r) => `${r.name} ${r.size}`).join(' + ')} = ${entrySum}`)
  console.log(`  · 前五：${rows.slice(0, 5).map((r) => `${r.name} ${r.size}`).join('、')}`)

  check(
    total <= WIRE_BUDGET,
    `合计 ${total} ≤ ${WIRE_BUDGET}`,
    `超了 ${total - WIRE_BUDGET} 字符；前五：${rows.slice(0, 5).map((r) => `${r.name} ${r.size}`).join('、')}`,
  )
  for (const [name, cap] of Object.entries(WIRE_TOOL_CAPS)) {
    const row = rows.find((r) => r.name === name)
    check(row && row.size <= cap, `${name} ${row ? row.size : '缺失'} ≤ ${cap}`, row ? `超 ${row.size - cap} 字符` : '')
  }
  check(
    entry.length === ALWAYS_ON.size && entrySum <= ENTRY_BUDGET,
    `入口 ${entry.length} 个合计 ${entrySum} ≤ ${ENTRY_BUDGET}（按需模式下每轮只付这个）`,
    entry.map((r) => `${r.name} ${r.size}`).join('、'),
  )

  // 折过的结构不许长回去：patch.characters 那一层现在只剩"字段表 + 必填键"这一句话。
  // 折的依据写在 lib/index.js 的 wireSchema 上面：宿主不校验结构，键名由运行时闸兜。
  const patch = tools.get('novel_bible').parameters.properties.patch
  check(
    !patch.properties.characters.items && /必填键：name/.test(patch.properties.characters.description || ''),
    'novel_bible.patch.characters 折成了「字段表 + 必填键」（不是一串 "name":{} 的空壳）',
    JSON.stringify(patch.properties.characters).slice(0, 180),
  )
  // 章卡里最贵的不是那 20 个空壳（"no":{} 一共两百来字符，折成一句话反而更长，
  // wireShape 会自己放弃），是 knife/doc/shuang 三张字段表的外壳。这里盯的就是这三节。
  const cardItem = tools.get('novel_outline').parameters.properties.chapters.items
  check(
    cardItem.properties.knife && !cardItem.properties.knife.properties && /hope/.test(cardItem.properties.knife.description || ''),
    'novel_outline.chapters[].knife 的字段表留在描述里、外壳折掉了',
    JSON.stringify(cardItem.properties.knife).slice(0, 170),
  )
  const ledger = tools.get('novel_write').parameters.properties.ledger
  check(
    ledger.properties.states && !ledger.properties.states.items,
    'novel_write.ledger 借 LEDGER_SECTION_SCHEMA 的那份也折了（深度要传 2，不是 1）',
    JSON.stringify(ledger.properties.states).slice(0, 160),
  )
  // 折掉结构最容易出的事故：**键名从模型眼前消失**。这不是"少了一句解释"，
  // 是这个字段再也写不出来——而工具照样能被调用，回执照样说成功。
  // 实测抓到过一条：novel_bible.patch.crew 的子键是 {type:'string'} 且没有描述，
  // 光靠「模型分工：骨架 / 章卡 / 小传…」那张表说不出 skeleton/cards 这些英文键名。
  const crew = tools.get('novel_bible').parameters.properties.patch.properties.crew
  check(
    /skeleton/.test(JSON.stringify(crew)) && /calibrate/.test(JSON.stringify(crew)),
    '折过之后 crew 的英文键名还在（skeleton / calibrate 不能被折没）',
    JSON.stringify(crew).slice(0, 200),
  )
  // 折了结构，键名闸必须还在——它读的是**没折过**的那份 schema。
  const stray = await call('novel_bible', { novel: '缓存书', patch: { characters: [{ name: '甲', speach: { length: 'short' } }] } })
  check(
    /这一层能写的键/.test(stray) && /speach/.test(stray),
    '折过之后键名闸照样报「这一层能写的键」（白名单读的是没折的那份）',
    stray.split('\n')[0],
  )
}

// ---------------------------------------------------------------------------
// ⑩ 工具面：坏文件、歪 mode、认不出 agent
// ---------------------------------------------------------------------------
// 这个开关有一半的失败方式是"静默"的：文件坏了照旧返回某个默认值、mode 写歪了当成
// 另一个值、认不出 agent 时把工具全藏起来。前两种走错了没人看得出来，第三种是
// "插件看起来坏了"——所以四种输入各一条断言，连同"重启后还在"。
console.log('\n[⑩] 工具面：坏文件 / 歪 mode / 认不出 agent')
{
  const dir = path.join(tmpRoot, 'surface-case')
  const file = path.join(dir, '_surface.json')
  const make = (cfg = {}) => createSurface(Object.assign({ root: dir }, cfg))

  const a = make()
  check(a.mode() === 'lazy', '没有文件时默认按需', a.mode())
  check(a.visible({ id: 'a1' }) === false, '没解锁的会话看不见工具', '')
  check(a.visible(null) === true, '认不出 agent 时放行（不是隐藏）', '')
  check(a.unlock('a1', { slug: '某书' }) === true, '解锁第一次返回 true', '')
  check(a.visible({ id: 'a1' }) === true, '解锁之后看得见', '')
  check(fs.existsSync(file), '状态落盘到 _surface.json', file)
  check(a.unlock('a1', { slug: '某书' }) === false, '再解锁一次返回 false（幂等，不重复写盘）', '')

  const b = make()
  check(b.visible({ id: 'a1' }) === true, '另一个实例（= 重启后的进程）读得到"已解锁"', '')

  fs.writeFileSync(file, '{ 这不是 json', 'utf8')
  const c = make()
  let threw = false
  let vis = null
  try {
    vis = c.visible({ id: 'a2' })
  } catch {
    threw = true
  }
  check(!threw && vis === false, '文件坏了不抛错，回落到默认（按需）', String(vis))

  fs.writeFileSync(file, JSON.stringify({ mode: ' ALL ', agents: null }), 'utf8')
  const d = make()
  check(d.mode() === 'all', 'mode 写成 " ALL " 也认（大小写/空格不算错）', d.mode())
  check(d.visible({ id: 'zz' }) === true, '常驻模式下谁都看得见', '')

  const e = make({ surface: 'all' })
  check(e.mode() === 'all', '配置里写 surface: all 就是常驻（没文件时按它走）', e.mode())
}

// ---------------------------------------------------------------------------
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
