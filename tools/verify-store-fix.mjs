#!/usr/bin/env node
/**
 * store.js 八条毁数据/静默丢卡缺陷的定向回归（AUDIT-2026-12-01 的 A1–A5、B2、D1、D2）。
 *
 *   ① A1 已知数组字段类型不对（`"chapters": {}` / 字符串 / null）时，以前读成 []，
 *        下一次 saveProject 把盘上那份写没——正文 .md 还在，工具再也看不见。现在读时抛
 *        可读错误（说清哪个字段、去改哪个文件），保存路径再挡一道。
 *   ② A2 GBK 正文被 readFileSync(…, 'utf8') 解成 U+FFFD、state 仍是 ok、回写毁原字节。
 *        现在严格 UTF-8 → GBK → 报错，解出来的文本能无损写成 UTF-8，并记一条 GBK 警告。
 *   ③ A3 writeChapterText 把**别的章**的文件 rename 过来再覆盖（写第 3 章，第 2 章消失）。
 *        现在只搬"本章自己的旧文件"，指到别处时不动别人、并记告警。
 *   ④ A4 card.file 指着存在但**空**的文件时不再尝试约定路径，随后 append 无备份覆盖真稿。
 *        现在每条线索都读，非空优先；两条都非空且不同要警告。
 *   ⑤ A5 冲突判据是"本进程最后读到的那版"，/state 每 6 秒一刷就作废冲突拦截。
 *        现在判据是"调用方手里这份快照的版本"，只读扫描不再能把它刷掉。
 *   ⑥ B2 ensureCard(0)/ensureCard(NaN) 崩在 undefined 上（markdown 大纲通道可达）。
 *   ⑦ D1 chapterTextAudit 不用 withFileTypes：同名**目录**、别的章的正文都算"有正文"，
 *        进度条继续说谎。
 *   ⑧ D2 章号不是正整数的卡被直接丢掉：`"第三章"` 一声不吭消失、`null` 被记成"第 0 章"。
 *
 * 每一条都**先复现症状的判据**（能分辨好坏的差异），不是"跑一遍没报错"。
 * 夹具全在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程不碰。
 *
 * 只 import lib/store.js：这一份验的是存储层自身的行为，不依赖 lib/index.js 的装配
 *（那个文件此刻可能正被别人改）。单独可跑：node tools/verify-store-fix.mjs
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-storefix-${Date.now().toString(36)}`)
// 双保险：DSH_HOME 也挪到临时目录。这份脚本一个字节都不该写进真实书库。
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
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 300)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

/** 错误 → 一句人话（顺带把 stack 第一行带上，TypeError 之类才分辨得出）。 */
function msgOf(error) {
  if (!error) return ''
  return String((error && error.message) || error)
}

/** 跑一段可能抛错的代码，返回 {ok, value} / {ok:false, error}。 */
function tryCall(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error }
  }
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
/** 文件哈希；文件不在时返回 null——"它应该还在"这件事本身要能报红，不能靠抛异常。 */
const sha256OrNull = (file) => {
  try {
    return sha256(file)
  } catch {
    return null
  }
}

const novelFileOf = (dir) => path.join(dir, 'novel.json')
const chapterFileOf = (dir, rel) => path.join(dir, rel)

/** 写一本书的 novel.json（+ chapters/ 目录）。extra 覆盖同名字段。 */
function seedBook(name, chapters, extra = {}) {
  const dir = path.join(tmpRoot, name)
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
  const raw = Object.assign({ schema: 1, slug: name, title: name, genre: '仙侠', arcs: [], chapters }, extra)
  fs.writeFileSync(novelFileOf(dir), `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
  return dir
}

function readRawNovel(dir) {
  return JSON.parse(fs.readFileSync(novelFileOf(dir), 'utf8'))
}

// 宿主半边加载不了时给一句人话，而不是一屏 stack。
let store = null
try {
  store = await import('../lib/store.js')
} catch (error) {
  console.error(`lib/store.js 加载不了：${msgOf(error)}`)
  console.error('0 通过 / 1 失败')
  process.exit(1)
}
const { readProjectAt, saveProject, normalizeProject, writeChapterText, readChapterText, ensureCard, chapterTextAudit, chapterFileRel, drainChapterReadWarnings, pathWarnings, scanProjects, createProject } = store

// ---------------------------------------------------------------------------
// 对照：正常书照旧读得出来（否则下面所有"读不了"的判据都可能是全局坏了）
// ---------------------------------------------------------------------------
console.log('\n[0] 对照：健康书照旧读写')
{
  const dir = seedBook('对照书', [
    { no: 1, title: '一', status: 'draft', words: 2100, file: '' },
    { no: 2, title: '二', status: 'planned', words: 0, file: '' },
  ])
  fs.writeFileSync(chapterFileOf(dir, chapterFileRel({ no: 1, title: '一' })), '他把灯挑亮了。\n', 'utf8')
  const got = tryCall(() => readProjectAt(dir))
  check(got.ok, '健康书 readProjectAt 不抛错', got.ok ? '' : msgOf(got.error))
  const project = got.value
  check(project && project.chapters.length === 2, '两张卡都在', project && project.chapters.length)
  check(Array.isArray(project && project.chaptersBroken) && project.chaptersBroken.length === 0, 'chaptersBroken 是空数组（形状稳定，老书也一样）', project && JSON.stringify(project.chaptersBroken))
  // 缺字段仍然补空——"没有这个字段"和"这个字段坏了"必须区别对待。
  const bare = tryCall(() => normalizeProject({ title: '只有标题' }))
  check(bare.ok && Array.isArray(bare.value.chapters) && bare.value.chapters.length === 0, '缺 chapters 字段的老书仍然补成 []（没有被 A1 的严格化误伤）', bare.ok ? JSON.stringify(bare.value.chapters) : msgOf(bare.error))
  const saved = tryCall(() => saveProject(dir, project))
  check(saved.ok, '健康书 saveProject 正常', saved.ok ? '' : msgOf(saved.error))
  const re = tryCall(() => readProjectAt(dir))
  check(re.ok && re.value.chapters.length === 2, '保存后再读还是两张卡', re.ok ? re.value.chapters.length : msgOf(re.error))
}

// ---------------------------------------------------------------------------
// A1：已知数组字段类型不对时，读不许静默降级成 []，保存不许覆盖
// ---------------------------------------------------------------------------
console.log('\n[A1] 数组字段类型不对：读抛可读错误，保存拒绝覆盖')
{
  const cards = [
    { no: 1, title: '一', status: 'draft', words: 2100 },
    { no: 2, title: '二', status: 'draft', words: 2000 },
  ]
  const dir = seedBook('A1书', cards)
  const file = novelFileOf(dir)
  const before = sha256(file)
  // 盘上把 chapters 从数组改成对象：这是手改 novel.json 最常见的一种手误。
  const raw = readRawNovel(dir)
  raw.chapters = { 1: cards[0], 2: cards[1] }
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
  const brokenHash = sha256(file)

  const read = tryCall(() => readProjectAt(dir))
  check(!read.ok, 'A1 · chapters 是对象：readProjectAt 抛错（不再读成 0 章）', read.ok ? `读到 ${read.value.chapters.length} 章` : '')
  check(/chapters/.test(msgOf(read.error)) && /章卡列表/.test(msgOf(read.error)), 'A1 · 错误点名了 chapters 和它的中文含义', msgOf(read.error).slice(0, 120))
  check(/不是数组/.test(msgOf(read.error)), 'A1 · 错误说清"类型不对"', msgOf(read.error).slice(0, 120))
  check(/object|对象/.test(msgOf(read.error)), 'A1 · 错误里带着实际值长什么样', msgOf(read.error).slice(0, 160))
  check(msgOf(read.error).includes(file), 'A1 · 错误里带着 novel.json 的完整路径（手修要知道改哪个文件）', msgOf(read.error).slice(0, 200))
  check(/手修/.test(msgOf(read.error)), 'A1 · 给出可操作的手修步骤', msgOf(read.error).slice(0, 200))
  check(sha256(file) === brokenHash, 'A1 · 读失败之后盘上一个字节都没动（原数据还在）', '')

  // 保存路径：调用方自己拼一个形状不对的对象进来，也不许写。
  const fake = { schema: 1, slug: 'A1书', title: 'A1书', chapters: { 1: cards[0] }, arcs: [], threads: [], world: [], facts: [], items: [], timeline: [] }
  const save = tryCall(() => saveProject(dir, fake))
  check(!save.ok, 'A1 · saveProject 拒绝写形状不对的对象', save.ok ? '写成功了' : '')
  check(/chapters/.test(msgOf(save.error)) && /没有写下去/.test(msgOf(save.error)), 'A1 · 保存的错也点名了字段并说明没写', msgOf(save.error).slice(0, 140))
  check(sha256(file) === brokenHash, 'A1 · 保存被拒之后盘上一个字节都没动', '')

  // 八个已知字段逐个来一遍。写成 null / 字符串 / 数字，三种都不许变 []。
  const fields = ['chapters', 'chaptersBroken', 'arcs', 'parts', 'characters', 'relations', 'threads', 'world', 'facts', 'items', 'timeline', 'writes', 'log']
  const bads = [{ 1: 'x' }, '第二章', null, 42]
  const leaks = []
  const silent = []
  for (const field of fields) {
    for (const bad of bads) {
      const one = seedBook(`A1-${field}-${typeof bad}`, cards)
      const rawOne = readRawNovel(one)
      rawOne[field] = bad
      fs.writeFileSync(novelFileOf(one), `${JSON.stringify(rawOne, null, 2)}\n`, 'utf8')
      const r = tryCall(() => readProjectAt(one))
      if (r.ok) silent.push(`${field}=${JSON.stringify(bad)}（读出 chapters ${r.value.chapters.length} 张）`)
      else if (!new RegExp(`「${field}」`).test(msgOf(r.error))) leaks.push(`${field}=${JSON.stringify(bad)}（报错没点名：${msgOf(r.error).slice(0, 40)}）`)
    }
  }
  check(silent.length === 0, 'A1 · 13 个已知数组字段 × 4 种坏值（52 组）全都不再"读成空"', silent.slice(0, 4).join('；'))
  check(leaks.length === 0, 'A1 · 每一组的错误都点名了坏掉的那个字段', leaks.slice(0, 4).join('；'))

  // 整份不是书（[]、null、字符串）仍然按老规矩报"不像是书"
  const arr = seedBook('A1-整份数组', cards)
  fs.writeFileSync(novelFileOf(arr), '[]\n', 'utf8')
  const arrRead = tryCall(() => readProjectAt(arr))
  check(!arrRead.ok && /不是一本书的数据/.test(msgOf(arrRead.error)), 'A1 · 整份是 [] 时仍然报"不是一本书的数据"（老判据没丢）', arrRead.ok ? '读成功了' : msgOf(arrRead.error).slice(0, 100))
}

// ---------------------------------------------------------------------------
// A2：GBK 正文
// ---------------------------------------------------------------------------
console.log('\n[A2] GBK 正文：按 GBK 解码、字数正常、回写成 UTF-8')
{
  // GBK 字节（cp936）：'他把灯挑亮了，院子里一个人都没有。'
  // 手工钉死字节而不是在脚本里转码：Node 没有内置 GBK 编码器，
  // 而这串字节正是"Word/记事本另存为 GBK"最典型的产物（34 字节 = 17 个汉字/标点）。
  const GBK_HEX = 'cbfbb0d1b5c6ccf4c1c1c1cba3acd4bad7d3c0efd2bbb8f6c8cbb6bcc3bbd3d0a1a3'
  const EXPECT = '他把灯挑亮了，院子里一个人都没有。'
  const gbkBytes = Buffer.from(GBK_HEX, 'hex')

  const dir = seedBook('A2书', [{ no: 1, title: '一', status: 'draft', words: 0, file: '' }])
  const rel = chapterFileRel({ no: 1, title: '一' })
  const abs = chapterFileOf(dir, rel)
  fs.writeFileSync(abs, gbkBytes)
  check(fs.statSync(abs).size === gbkBytes.length, '夹具备好：正文是 GBK 字节（同一份内容 UTF-8 要 51 字节）', `${fs.statSync(abs).size} 字节`)

  const card = { no: 1, title: '一', status: 'draft', words: 0, file: '' }
  const report = { state: '', why: '' }
  const text = readChapterText(dir, card, { report })
  check(text === EXPECT, 'A2 · 读出来就是原文（不再是一串 U+FFFD）', JSON.stringify(text).slice(0, 120))
  check(!text.includes('\uFFFD'), 'A2 · 文本里没有替换字符 U+FFFD', '')
  check(report.state === 'ok', 'A2 · state 是 ok（这一章真的读到了）', report.state)
  // 字数正常：交给 store 自己的 countWords 算（writeChapterText 会把它写进 card.words）。
  const measured = writeChapterText(dir, { no: 9, title: '量字数', file: '' }, EXPECT)
  check(measured.words >= 15, 'A2 · 字数正常（不是 0 字）', `${measured.words} 字`)

  const warns = drainChapterReadWarnings(dir)
  const gbkWarn = warns.find((w) => w.kind === 'gbk')
  check(Boolean(gbkWarn), 'A2 · 走 drainChapterReadWarnings 记了一条 GBK 警告', JSON.stringify(warns.map((w) => w.kind)))
  check(Boolean(gbkWarn) && /GBK/i.test(gbkWarn.why), 'A2 · 那条警告说清了"按 GBK 解码"', gbkWarn && gbkWarn.why)
  check(Boolean(gbkWarn) && /读到了/.test(gbkWarn.why), 'A2 · 那条警告说清了"不是空章、不是丢稿"（否则会被当成读失败）', gbkWarn && gbkWarn.why)

  // 写路径（append / replace 都会先 strict 读）——读到的是正确文本，所以 .history 备份也是它
  const strictRead = tryCall(() => readChapterText(dir, card, { strict: true }))
  check(strictRead.ok && strictRead.value === EXPECT, 'A2 · strict 读（写路径/备份走这条）拿到的也是原文，不是乱码', strictRead.ok ? JSON.stringify(strictRead.value).slice(0, 80) : msgOf(strictRead.error))

  // 无损回写：解出来的文本写成 UTF-8，读回来一字不差
  const wcard = { no: 1, title: '一', status: 'draft', words: 0, file: '' }
  writeChapterText(dir, wcard, text)
  const back = fs.readFileSync(abs)
  let utf8 = null
  const dec = tryCall(() => new TextDecoder('utf-8', { fatal: true }).decode(back))
  utf8 = dec.ok ? dec.value : null
  check(dec.ok, 'A2 · 回写之后盘上是合法 UTF-8（没有把原字节写成半截）', dec.ok ? '' : msgOf(dec.error))
  check(utf8 === `${EXPECT}\n`, 'A2 · 回写内容与解出来的文本一致（无损）', JSON.stringify(utf8).slice(0, 120))
  check(!String(utf8).includes('\uFFFD'), 'A2 · 回写之后没有 U+FFFD', '')
  check(wcard.words >= 15, 'A2 · 回写后卡上的字数是正常的', `${wcard.words} 字`)

  // 既不是 UTF-8 也不是 GBK：必须报错（不许返回一串替换字符冒充正文）
  const dir2 = seedBook('A2坏字节', [{ no: 1, title: '一', status: 'draft', words: 100, file: '' }])
  const abs2 = chapterFileOf(dir2, chapterFileRel({ no: 1, title: '一' }))
  fs.writeFileSync(abs2, Buffer.from([0xff, 0xff, 0xff]))
  const hash2 = sha256(abs2)
  const bad = tryCall(() => readChapterText(dir2, { no: 1, title: '一', status: 'draft', words: 100, file: '' }, { strict: true }))
  check(!bad.ok, 'A2 · 两种解码都失败时 strict 读抛错（不返回乱码）', bad.ok ? JSON.stringify(bad.value) : '')
  check(/GBK/.test(msgOf(bad.error)) && /UTF-8/.test(msgOf(bad.error)), 'A2 · 报错说清了两种编码都试过', msgOf(bad.error).slice(0, 160))
  check(sha256(abs2) === hash2, 'A2 · 报错时文件一个字节都没动', '')
  const lenient = readChapterText(dir2, { no: 1, title: '一', status: 'draft', words: 100, file: '' })
  check(lenient === '', 'A2 · 只读路径仍然容错（返回空串，不炸整本书）', JSON.stringify(lenient))
  check(drainChapterReadWarnings(dir2).some((w) => w.kind === 'unreadable'), 'A2 · 只读路径把这条记成 unreadable（体检会念出来）', '')
}

// ---------------------------------------------------------------------------
// A3：writeChapterText 不许搬别的章的文件
// ---------------------------------------------------------------------------
console.log('\n[A3] writeChapterText：card.file 指到另一章时，不搬别人的文件')
{
  const dir = seedBook('A3书', [
    { no: 2, title: '二', status: 'draft', words: 400, file: 'chapters/002-二.md' },
    // 第 3 章的卡指到第 2 章的文件上——手改过 novel.json、或者老版本的 bug 都会这样
    { no: 3, title: '三', status: 'planned', words: 0, file: 'chapters/002-二.md' },
  ])
  const ch2Rel = chapterFileRel({ no: 2, title: '二' })
  const ch3Rel = chapterFileRel({ no: 3, title: '三' })
  const ch2Abs = chapterFileOf(dir, ch2Rel)
  const ch2Body = '第二章的正文，只有这一份，别动它。\n'
  fs.writeFileSync(ch2Abs, ch2Body, 'utf8')
  const ch2Hash = sha256(ch2Abs)

  const project = readProjectAt(dir)
  const card3 = project.chapters.find((c) => c.no === 3)
  const written = tryCall(() => writeChapterText(dir, card3, '第三章的正文。'))
  check(written.ok, 'A3 · 写第 3 章本身成功', written.ok ? '' : msgOf(written.error))
  check(fs.existsSync(ch2Abs), 'A3 · 第 2 章的 002-二.md 还在（没有被 rename 走）', ch2Rel)
  check(sha256OrNull(ch2Abs) === ch2Hash, 'A3 · 第 2 章的文件内容一个字节都没变', '')
  check(fs.existsSync(ch2Abs) && fs.readFileSync(ch2Abs, 'utf8') === ch2Body, 'A3 · 第 2 章读回来还是它自己的正文', fs.existsSync(ch2Abs) ? JSON.stringify(fs.readFileSync(ch2Abs, 'utf8')).slice(0, 80) : '文件不在了')
  const ch3Abs = chapterFileOf(dir, ch3Rel)
  check(fs.existsSync(ch3Abs) && fs.readFileSync(ch3Abs, 'utf8').includes('第三章的正文'), 'A3 · 第 3 章写在自己的约定路径上', ch3Rel)
  check(card3.file === ch3Rel, 'A3 · 卡上的 file 指向本章约定路径', String(card3.file))
  const warns = pathWarnings(dir)
  check(warns.some((w) => w.includes('002-二.md')), 'A3 · 记了一条"卡上 file 指向别处"的告警', JSON.stringify(warns).slice(0, 200))
  // 第 2 章必须还能读：以前它会被写成空章
  const ch2Read = readChapterText(dir, project.chapters.find((c) => c.no === 2))
  check(ch2Read.includes('第二章的正文'), 'A3 · 第 2 章照旧读得出正文（以前它会被读成空）', JSON.stringify(ch2Read).slice(0, 80))

  // 老功能不许丢：标题改过、文件名还是旧名字（同章号前缀）→ 仍然搬过去
  const dir2 = seedBook('A3改名', [{ no: 3, title: '三', status: 'draft', words: 100, file: 'chapters/003-旧标题.md' }])
  const oldRel = 'chapters/003-旧标题.md'
  const oldAbs = chapterFileOf(dir2, oldRel)
  fs.writeFileSync(oldAbs, '改标题之前写的正文。\n', 'utf8')
  const p2 = readProjectAt(dir2)
  const c2 = p2.chapters.find((c) => c.no === 3)
  writeChapterText(dir2, c2, '改标题之后的正文。')
  const newAbs = chapterFileOf(dir2, chapterFileRel({ no: 3, title: '三' }))
  check(!fs.existsSync(oldAbs), 'A3 · 同一章改名（003-旧标题.md → 003-三.md）仍然会搬旧文件', fs.existsSync(oldAbs) ? '旧文件还在' : '')
  check(fs.existsSync(newAbs), 'A3 · 改名之后新文件在约定路径上', newAbs)
  check(pathWarnings(dir2).length === 0, 'A3 · 这种"本来就是本章的旧文件"不记告警（不制造噪音）', JSON.stringify(pathWarnings(dir2)))

  // 备份文件即使同号也不许当"本章旧文件"搬（搬它等于把上一版藏起来）
  const dir3 = seedBook('A3备份', [{ no: 3, title: '三', status: 'draft', words: 100, file: 'chapters/003-三.20261201T101010000.bak.md' }])
  const bakAbs = chapterFileOf(dir3, 'chapters/003-三.20261201T101010000.bak.md')
  fs.writeFileSync(bakAbs, '上一版正文。\n', 'utf8')
  const p3 = readProjectAt(dir3)
  writeChapterText(dir3, p3.chapters.find((c) => c.no === 3), '这一版正文。')
  check(fs.existsSync(bakAbs) && fs.readFileSync(bakAbs, 'utf8') === '上一版正文。\n', 'A3 · .bak 备份不当作本章旧文件搬走（旧版还留着）', '')
}

// ---------------------------------------------------------------------------
// A4：空文件不许把真稿挡在外面
// ---------------------------------------------------------------------------
console.log('\n[A4] 两条线索都读：空文件继续尝试下一条，非空优先')
{
  const real = '他把灯挑亮了，院子里一个人都没有。\n\n'.repeat(120)
  const dir = seedBook('A4书', [{ no: 3, title: '三', status: 'draft', words: 6300, file: 'chapters/003-旧.md' }])
  const emptyRel = 'chapters/003-旧.md'
  const realRel = chapterFileRel({ no: 3, title: '三' })
  fs.writeFileSync(chapterFileOf(dir, emptyRel), '', 'utf8')
  fs.writeFileSync(chapterFileOf(dir, realRel), real, 'utf8')
  check(fs.statSync(chapterFileOf(dir, realRel)).size > 6000, '夹具备好：约定路径上那份 > 6000 字节，card.file 那份是空的', `${fs.statSync(chapterFileOf(dir, realRel)).size} 字节`)

  const card = { no: 3, title: '三', status: 'draft', words: 6300, file: emptyRel }
  const text = readChapterText(dir, card)
  check(text === real, 'A4 · 读到的是约定路径上那份 6300 字节的真稿（不是空串）', `${text.length} 字符 / 期望 ${real.length}`)
  check(text.trim().length > 0, 'A4 · 返回非空 → index.js 的 old.trim() 成立 → append 会留 .bak', '')
  const strict = tryCall(() => readChapterText(dir, card, { strict: true }))
  check(strict.ok && strict.value.trim().length > 0, 'A4 · strict 读（写路径）也拿到真稿，不会被拦成"空章"', strict.ok ? '' : msgOf(strict.error))
  check(drainChapterReadWarnings(dir).length === 0, 'A4 · 这种情况不该刷"文件是空的/missing"的警告（它读到了）', JSON.stringify(drainChapterReadWarnings(dir)))

  // 两条都非空、内容不同 → 选 card.file 那份，但要警告
  const dir2 = seedBook('A4冲突', [{ no: 3, title: '三', status: 'draft', words: 100, file: 'chapters/003-甲.md' }])
  const aRel = 'chapters/003-甲.md'
  const bRel = chapterFileRel({ no: 3, title: '三' })
  fs.writeFileSync(chapterFileOf(dir2, aRel), '这是甲那份正文，比较长一点。\n', 'utf8')
  fs.writeFileSync(chapterFileOf(dir2, bRel), '这是乙那份正文，内容完全不一样，也长一些。\n', 'utf8')
  const got2 = readChapterText(dir2, { no: 3, title: '三', status: 'draft', words: 100, file: aRel })
  check(got2.includes('甲那份'), 'A4 · 两条都非空时按 card.file 优先', JSON.stringify(got2).slice(0, 60))
  const w2 = drainChapterReadWarnings(dir2)
  check(w2.some((w) => w.kind === 'conflict'), 'A4 · 两条非空且内容不同 → 记一条 conflict 警告', JSON.stringify(w2.map((w) => [w.kind, String(w.why).slice(0, 40)])))
  check(w2.some((w) => w.kind === 'conflict' && /甲\.md/.test(w.why) && /三\.md/.test(w.why)), 'A4 · 那条警告点出了两份文件是哪两个', (w2.find((w) => w.kind === 'conflict') || {}).why)

  // 一条线索读不出来（EISDIR）也不该盖住另一条上的好稿
  const dir3 = seedBook('A4坏线索', [{ no: 3, title: '三', status: 'draft', words: 100, file: 'chapters/003-坏.md' }])
  fs.mkdirSync(chapterFileOf(dir3, 'chapters/003-坏.md'), { recursive: true })
  const goodRel = chapterFileRel({ no: 3, title: '三' })
  fs.writeFileSync(chapterFileOf(dir3, goodRel), '好在另一条线索上。\n', 'utf8')
  const got3 = tryCall(() => readChapterText(dir3, { no: 3, title: '三', status: 'draft', words: 100, file: 'chapters/003-坏.md' }))
  check(got3.ok && String(got3.value).includes('好在另一条线索上'), 'A4 · 一条线索是目录（EISDIR）时仍然去读另一条（不整章读成空）', got3.ok ? JSON.stringify(got3.value) : msgOf(got3.error))
}

// ---------------------------------------------------------------------------
// A5：冲突判据挂在"手里这份快照的版本"上
// ---------------------------------------------------------------------------
console.log('\n[A5] 冲突检测：只读扫描不许把基线刷掉')
{
  const lib = path.join(tmpRoot, 'a5-lib')
  fs.mkdirSync(lib, { recursive: true })
  const dir = path.join(lib, 'A5书')
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
  const file = novelFileOf(dir)
  const stamp = (title) => `${JSON.stringify({ schema: 1, slug: 'A5书', title, genre: '仙侠', arcs: [], chapters: [{ no: 1, title: '一', status: 'draft', words: 100, file: '' }] }, null, 2)}\n`
  fs.writeFileSync(file, stamp('原版'), 'utf8')

  // ① 读到 v1
  const snapshot = readProjectAt(dir)
  check(snapshot.title === '原版', 'A5 · 快照读到的是 v1', snapshot.title)
  // ② 别人（另一个窗口 / 编辑器）把它改成 v2
  fs.writeFileSync(file, stamp('别人改成的新版'), 'utf8')
  // ③ 中间夹一次只读扫描 + 一次普通读取（面板 /state 每 6 秒就来一次这个）
  scanProjects({ root: lib })
  readProjectAt(dir)
  // ④ 用手里那份 v1 保存：必须被拦
  snapshot.title = '我这份是旧的'
  const blocked = tryCall(() => saveProject(dir, snapshot))
  check(!blocked.ok, 'A5 · 读到 v1 → 别人改成 v2 → 中间夹 scanProjects/readProjectAt → 保存仍被拦', blocked.ok ? '竟然写成功了' : '')
  check(/被别的东西改过/.test(msgOf(blocked.error)), 'A5 · 拒绝理由说清了"被别的东西改过"', msgOf(blocked.error).slice(0, 120))
  check(/novel_status/.test(msgOf(blocked.error)), 'A5 · 拒绝理由给了下一步（重新读）', msgOf(blocked.error).slice(0, 160))
  check(readRawNovel(dir).title === '别人改成的新版', 'A5 · 盘上还是别人那版 v2（没有被写回旧版）', readRawNovel(dir).title)

  // ⑤ 反面对照：只读扫描本身**不该**把正常保存拦死
  const fresh = readProjectAt(dir)
  scanProjects({ root: lib })
  readProjectAt(dir)
  fresh.title = '读完就改，没别人动过'
  const okSave = tryCall(() => saveProject(dir, fresh))
  check(okSave.ok, 'A5 · 中间有 scanProjects/readProjectAt、但盘上没人改：保存照旧成功（没有把正常保存拦死）', okSave.ok ? '' : msgOf(okSave.error))
  check(readRawNovel(dir).title === '读完就改，没别人动过', 'A5 · 这一版真的落盘了', readRawNovel(dir).title)

  // ⑥ 同一个对象连续保存两次（工具里很常见：先落正文、再补摘要）不许自己跟自己冲突
  const again = tryCall(() => {
    fresh.summaryNote = '第二次保存'
    saveProject(dir, fresh)
    return true
  })
  check(again.ok, 'A5 · 同一个快照对象连续保存两次不自相冲突（写完会重新盖版本戳）', again.ok ? '' : msgOf(again.error))

  // ⑦ 拦下之后重新读、再保存要能走通（不能卡死）
  const redo = readProjectAt(dir)
  redo.title = '重新读过之后的版本'
  const redoSave = tryCall(() => saveProject(dir, redo))
  check(redoSave.ok, 'A5 · 被拦之后重新读一遍就能保存（有恢复路径）', redoSave.ok ? '' : msgOf(redoSave.error))

  // ⑧ 跨目录：快照上那个版本号属于**另一本书**，拿它去卡这一本会误拦。
  //    这里要证的是"版本戳带目录"，不是"跨目录保存没问题"——后者由调用方负责。
  const other = path.join(lib, 'A5另一本')
  fs.mkdirSync(path.join(other, 'chapters'), { recursive: true })
  fs.writeFileSync(novelFileOf(other), stamp('另一本'), 'utf8')
  readProjectAt(other) // 让这本也有自己的 SRC_STAMP 基线（和盘上一致）
  const foreign = readProjectAt(dir) // 这本书的快照，版本戳钉在 dir 上
  foreign.title = '从这本书复制过来的一份'
  const cross = tryCall(() => saveProject(other, foreign))
  check(cross.ok, 'A5 · 快照的版本戳属于另一本书时，不拿它去卡这一本的保存（不误拦）', cross.ok ? '' : msgOf(cross.error))
  check(readRawNovel(other).title === '从这本书复制过来的一份', 'A5 · 跨目录那次写真的落盘了', readRawNovel(other).title)
}

// ---------------------------------------------------------------------------
// B2：ensureCard 不再是 TypeError
// ---------------------------------------------------------------------------
console.log('\n[B2] ensureCard：章号不是正整数时给可读错误，不崩')
{
  const dir = seedBook('B2书', [
    { no: 1, title: '一', status: 'draft', words: 100, file: '' },
    { no: 2, title: '二', status: 'planned', words: 0, file: '' },
  ])
  const project = readProjectAt(dir)
  const before = project.chapters.length
  for (const bad of [0, NaN, 1.5, -3, undefined, null, 'abc', '第三章']) {
    const r = tryCall(() => ensureCard(project, bad))
    const msg = msgOf(r.error)
    check(
      !r.ok && /正整数/.test(msg) && !(r.error instanceof TypeError) && !/Cannot (set|read) propert/.test(msg),
      `B2 · ensureCard(${String(bad)}) 抛可读错误，不是 TypeError`,
      r.ok ? '没抛错' : `${r.error && r.error.name}：${msg.slice(0, 100)}`,
    )
  }
  check(project.chapters.length === before, 'B2 · 上面那些调用一张卡都没往项目里塞', `${before} → ${project.chapters.length}`)

  const made = tryCall(() => ensureCard(project, 3))
  check(made.ok && made.value && made.value.no === 3, 'B2 · ensureCard(3) 正常建卡', made.ok ? JSON.stringify({ no: made.value.no, id: made.value.id }) : msgOf(made.error))
  check(made.ok && made.value.id === 'c003', 'B2 · 新卡 id 还是 c003 的格式', made.ok ? made.value.id : '')
  check(project.chapters.some((c) => c.no === 3), 'B2 · 新卡进了 project.chapters', project.chapters.map((c) => c.no).join(','))
  const same = ensureCard(project, 2)
  check(same && same.no === 2 && project.chapters.filter((c) => c.no === 2).length === 1, 'B2 · 已有的章返回原卡，不新建重复卡', `${project.chapters.filter((c) => c.no === 2).length} 张 no=2`)
  const dup = tryCall(() => ensureCard(project, '3'))
  check(dup.ok && project.chapters.filter((c) => c.no === 3).length === 1, 'B2 · 章号写成字符串 3 也不会造出第二张 no=3', `${project.chapters.filter((c) => c.no === 3).length} 张 no=3`)
  // 0 章这个老崩点：markdown 大纲通道（`## 0 序章`）会走到这里
  const zero = tryCall(() => ensureCard(project, 0))
  check(!zero.ok && /第 0 章|正整数/.test(msgOf(zero.error)), 'B2 · ensureCard(0)（`## 0 序章` 那条路）给的是人话', msgOf(zero.error).slice(0, 120))
}

// ---------------------------------------------------------------------------
// D1：chapterTextAudit 只认"本章约定的那个文件"
// ---------------------------------------------------------------------------
console.log('\n[D1] chapterTextAudit：同名目录、别的章的文件都不算"有正文"')
{
  const cards = [
    { no: 1, title: '一', status: 'draft', words: 2100, file: '' }, // 约定路径是个**目录**
    { no: 2, title: '二', status: 'draft', words: 2000, file: 'chapters/002-二.md' }, // 真文件
    { no: 3, title: '三', status: 'draft', words: 1800, file: 'chapters/002-二.md' }, // 指到第 2 章的文件
    { no: 4, title: '四', status: 'draft', words: 1000, file: '' }, // 约定路径是真文件
    { no: 5, title: '五', status: 'planned', words: 0, file: '' }, // 还没写，不参与统计
    { no: 7, title: '七', status: 'draft', words: 500, file: '' }, // 约定路径暂时没有
  ]
  const dir = seedBook('D1书', cards)
  fs.mkdirSync(chapterFileOf(dir, chapterFileRel({ no: 1, title: '一' })), { recursive: true })
  fs.writeFileSync(chapterFileOf(dir, chapterFileRel({ no: 2, title: '二' })), '第二章正文。\n', 'utf8')
  fs.writeFileSync(chapterFileOf(dir, chapterFileRel({ no: 4, title: '四' })), '第四章正文。\n', 'utf8')
  check(fs.statSync(chapterFileOf(dir, chapterFileRel({ no: 1, title: '一' }))).isDirectory(), '夹具备好：001-一.md 是个同名目录', '')

  const project = readProjectAt(dir)
  const audit = chapterTextAudit(project, dir)
  const missingNos = audit.missing.map((m) => m.no).sort((a, b) => a - b)
  check(missingNos.includes(1), 'D1 · 同名**目录**不算有正文（第 1 章进 missing）', JSON.stringify(missingNos))
  check(missingNos.includes(3), 'D1 · 指到别的章的文件不算有正文（第 3 章进 missing）', JSON.stringify(missingNos))
  check(missingNos.includes(7), 'D1 · 约定路径没有文件 → missing（第 7 章）', JSON.stringify(missingNos))
  check(!missingNos.includes(2) && !missingNos.includes(4), 'D1 · 真有文件的章照旧算 present', JSON.stringify(missingNos))
  check(!missingNos.includes(5), 'D1 · 还没写的 planned 章不参与统计（不误报）', JSON.stringify(missingNos))
  check(audit.present === 2, 'D1 · present 只数真正有正文的那两章', `present=${audit.present}`)
  check(audit.missingWords === 2100 + 1800 + 500, 'D1 · missingWords 只统计真的缺的章', `missingWords=${audit.missingWords}`)

  // 缓存必须还在（这个函数挂在 /state 每 6 秒一次的轮询上）
  const again = chapterTextAudit(project, dir)
  check(again === audit, 'D1 · 盘上没变时命中缓存（返回同一个结果对象，不重新 readdir）', again === audit ? '' : '拿到了新对象')
  fs.writeFileSync(chapterFileOf(dir, chapterFileRel({ no: 7, title: '七' })), '第七章正文。\n', 'utf8')
  const after = chapterTextAudit(project, dir)
  check(after !== audit, 'D1 · chapters/ 里新建了文件 → 缓存失效重算', after === audit ? '还是旧结果' : '')
  check(!after.missing.some((m) => m.no === 7), 'D1 · 新写好的第 7 章不再算 missing（缓存键含 chapters/ 的 mtime）', JSON.stringify(after.missing.map((m) => m.no)))
  check(after.present === 3, 'D1 · present 变成 3', `present=${after.present}`)
}

// ---------------------------------------------------------------------------
// D2：章号坏的卡原样 round-trip
// ---------------------------------------------------------------------------
console.log('\n[D2] 章号不是正整数的卡：不丢、不改写、有可读提示')
{
  const dir = seedBook('D2书', [
    { no: 1, title: '一', status: 'draft', words: 100, file: '' },
    { no: '第三章', title: '坏一' },
    { no: null, title: '坏二' },
    { no: 0, title: '坏三' },
    { no: 2, title: '二', status: 'draft', words: 100, file: '' },
  ])
  const project = readProjectAt(dir)
  check(project.chapters.length === 2, 'D2 · 好卡仍然在 chapters 里（2 张）', project.chapters.length)
  check(project.chaptersBroken.length === 3, 'D2 · 三张坏卡都留下来了（原样 round-trip）', project.chaptersBroken.length)
  const byTitle = (t) => project.chaptersBroken.find((c) => c && c.title === t)
  check(byTitle('坏一') && byTitle('坏一').no === '第三章', 'D2 · "第三章" 原样保留（没有被当成 3，也没有消失）', JSON.stringify(byTitle('坏一') && byTitle('坏一').no))
  check(byTitle('坏二') && byTitle('坏二').no === null, 'D2 · null 仍然是 null（没有洗成"第 0 章"）', JSON.stringify(byTitle('坏二') && byTitle('坏二').no))
  check(byTitle('坏三') && byTitle('坏三').no === 0, 'D2 · 0 原样保留（0 不是"没写"，是写错了）', JSON.stringify(byTitle('坏三') && byTitle('坏三').no))
  check(project.chapters.every((c) => Number.isInteger(c.no) && c.no > 0), 'D2 · chapters 里没有非正整数章号混进去', project.chapters.map((c) => c.no).join(','))

  const notes = (project.log || []).map((e) => String((e && e.note) || '')).join('\n')
  check(/第三章/.test(notes), 'D2 · log 里有可读提示，点出那张卡（"第三章"）', notes.slice(0, 160))
  check(/正整数/.test(notes) && /chaptersBroken/.test(notes), 'D2 · 提示说清了原因和"卡留在哪"', notes.slice(0, 200))

  const warns = drainChapterReadWarnings(dir)
  const badWarn = warns.find((w) => w.kind === 'badcard')
  check(Boolean(badWarn), 'D2 · 走 drainChapterReadWarnings 报了一条（体检会念出来）', JSON.stringify(warns.map((w) => w.kind)))
  check(Boolean(badWarn) && /3 张/.test(badWarn.why), 'D2 · 那条警告点了数量', badWarn && badWarn.why.slice(0, 120))
  check(Boolean(badWarn) && /一章都没丢/.test(badWarn.why), 'D2 · 那条警告说清了"没丢"（否则用户会去重写一章）', badWarn && badWarn.why.slice(0, 160))

  // 保存 → 坏卡必须还在盘上
  const saved = tryCall(() => saveProject(dir, project))
  check(saved.ok, 'D2 · 保存成功', saved.ok ? '' : msgOf(saved.error))
  const onDisk = readRawNovel(dir)
  check(onDisk.chapters.length === 2, 'D2 · 盘上 chapters 仍然是 2 张（好卡）', onDisk.chapters.length)
  check(Array.isArray(onDisk.chaptersBroken) && onDisk.chaptersBroken.length === 3, 'D2 · 盘上 chaptersBroken 是 3 张（一张都没写没）', JSON.stringify(onDisk.chaptersBroken && onDisk.chaptersBroken.map((c) => c && c.no)))
  check((onDisk.chaptersBroken || []).some((c) => c && c.no === null), 'D2 · 盘上那张 null 章号仍然是 null', JSON.stringify(onDisk.chaptersBroken && onDisk.chaptersBroken.map((c) => c && c.no)))
  const reRead = readProjectAt(dir)
  check(reRead.chaptersBroken.length === 3, 'D2 · 再读一遍还是 3 张（幂等，不会越读越少）', reRead.chaptersBroken.length)
  check(reRead.chapters.length === 2, 'D2 · 也不会越读越多（不会被重复搬进 chapters）', reRead.chapters.length)
  // log 不许因为"每读一次就检测到一次"而无界增长
  const notes2 = (reRead.log || []).filter((e) => /chaptersBroken/.test(String((e && e.note) || ''))).length
  check(notes2 === 3, 'D2 · log 里同一条提示不重复累积（每张卡一条，不会每次读都加一遍）', `${notes2} 条`)

  // 作者把章号改对之后，卡要自己回到 chapters
  const fixedRaw = readRawNovel(dir)
  const brokenOnDisk = Array.isArray(fixedRaw.chaptersBroken) ? fixedRaw.chaptersBroken.filter(Boolean) : []
  const target = brokenOnDisk.find((c) => c.no === null) || brokenOnDisk[0] || null
  check(Boolean(target), 'D2 · 盘上找得到那张坏卡（改章号要改在它身上）', JSON.stringify(brokenOnDisk.map((c) => c && c.no)))
  if (target) {
    target.no = 3
    target.title = '改好了'
    target.status = 'planned'
    fs.writeFileSync(novelFileOf(dir), `${JSON.stringify(fixedRaw, null, 2)}\n`, 'utf8')
    const promoted = readProjectAt(dir)
    check(promoted.chapters.some((c) => c.no === 3), 'D2 · 把 chaptersBroken 里的章号改对之后，那张卡自动回到 chapters', promoted.chapters.map((c) => c.no).join(','))
    check(promoted.chaptersBroken.length === 2, 'D2 · 剩下两张坏卡还在', promoted.chaptersBroken.length)
  } else {
    // 这里会走到，说明"坏卡留在盘上"那条已经坏了。补两条红的理由，
    // 让人一眼看出是"没卡可改"而不是"改了对不上"。
    check(false, 'D2 · 把 chaptersBroken 里的章号改对之后，那张卡自动回到 chapters', '盘上没有 chaptersBroken，没有卡可改')
    check(false, 'D2 · 剩下两张坏卡还在', '盘上没有 chaptersBroken')
  }
}

// ---------------------------------------------------------------------------
// 一起跑：createProject / saveProject / readProjectAt 的常规往返没被上面任何一条带坏
// ---------------------------------------------------------------------------
console.log('\n[E] 收尾：常规建书 → 写章 → 保存 → 重读')
{
  const root = path.join(tmpRoot, 'lib')
  fs.mkdirSync(root, { recursive: true })
  const made = tryCall(() => createProject({ root }, { title: '收尾书', genre: '仙侠' }))
  check(made.ok, 'E · createProject 正常', made.ok ? '' : msgOf(made.error))
  if (made.ok) {
    const { dir, project } = made.value
    const card = ensureCard(project, 1)
    writeChapterText(dir, card, '第一段正文。\n\n第二段正文。')
    card.summary = '一段摘要'
    const saved = tryCall(() => saveProject(dir, project))
    check(saved.ok, 'E · 写章 + 保存正常', saved.ok ? '' : msgOf(saved.error))
    const re = tryCall(() => readProjectAt(dir))
    check(re.ok && re.value.chapters.length === 1 && re.value.chapters[0].words > 0, 'E · 重读拿到一章、字数正常', re.ok ? `${re.value.chapters[0].words} 字` : msgOf(re.error))
    check(re.ok && Array.isArray(re.value.chaptersBroken) && re.value.chaptersBroken.length === 0, 'E · chaptersBroken 是空数组（正常书不产生垃圾）', '')
    const text = readChapterText(dir, re.value.chapters[0])
    check(text.includes('第一段正文') && text.includes('第二段正文'), 'E · 正文读得回来', JSON.stringify(text).slice(0, 60))
    // 面板阅读器要知道"这一章为什么是空的"——正常章必须是 ok + 空 why，
    // 不然它会把健康章画成有问题（这条守的是 readChapterText 的 say() 契约）。
    const rep = { state: '', why: '' }
    readChapterText(dir, re.value.chapters[0], { report: rep })
    check(rep.state === 'ok' && rep.why === '', 'E · 正常章回执是 ok + 空 why（面板据此画"有正文"）', JSON.stringify(rep))
    const strict = tryCall(() => readChapterText(dir, re.value.chapters[0], { strict: true }))
    check(strict.ok && strict.value.includes('第一段正文'), 'E · 正常章 strict 读也不抛错', strict.ok ? '' : msgOf(strict.error))
    const audit = chapterTextAudit(re.value, dir)
    check(audit.present === 1 && audit.missing.length === 0, 'E · chapterTextAudit 认这一章', JSON.stringify({ present: audit.present, missing: audit.missing.length }))
  }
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
