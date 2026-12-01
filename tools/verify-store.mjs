#!/usr/bin/env node
/**
 * 存储回归：写入立刻可见、坏章不连坐、坏章不许追加。
 *
 * 这三条是同一件事的三个面——**"读到的东西"和"盘上的东西"必须对得上**：
 *
 *   ⑪ novel.json 有了 mtime+ctime+size 缓存之后（面板每 6 秒一轮，原来一次 /state
 *      读盘 1.8 MB），最大风险是"我刚写的那一版自己读不到"。缓存命中判据只看 stat，
 *      而 mtime 粒度粗的地方（FAT32 两秒一跳、网络盘、同步盘）连续两次保存可能落在
 *      同一 tick，updatedAt 是定长 ISO、改一下章状态字节数还不变——那时判据会说"没变"。
 *      所以 saveProject 里**明确**作废自己的缓存，不指望 mtime 动。这里伪造一份
 *      "stat 看不出变化"的文件系统来验这一句（真等 FAT32 是不现实的）。
 *   ⑫ 一章正文读不出来（被别的程序独占、权限、被换成目录）时，只读路径必须容错：
 *      无条件抛错会让 novel_audit / novel_context / export / natural 四个工具**整本**
 *      失败，而作者只是想查一下别的章。
 *   ⑬ 但写路径必须最严：append 拿到 0 字会把"追加"变成"用这次新写的几十个字覆盖整章"，
 *      而且是静默的（实测 801 字的章被 9 个字顶掉，.history 里也没有备份，因为备份只在
 *      replace 且读到了旧正文时才留）。所以 append 在"读不出来"时抛错，一个字节都不动。
 *
 * 写法与 tools/smoke.mjs 一致：假 ctx + 收集 tools.register。
 * 单独可跑：node tools/verify-store.mjs（失败 exit 1）。
 * 书库落在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-store-${Date.now().toString(36)}`)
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
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 300)}` : ''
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

// 宿主半边加载失败时给一句人话，而不是一屏 stack。
let mod = null
try {
  mod = await import('../lib/index.js')
} catch (error) {
  console.error(`lib/index.js 加载不了：${error && error.message}`)
  console.error('（这个文件要用 novel_write / novel_audit / novel_context 三个工具；host 半边的中间态不是本文件的判定对象）')
  console.error('0 通过 / 1 失败')
  process.exit(1)
}
mod.apply(ctx, { root: tmpRoot })

const { readProjectAt, saveProject } = await import('../lib/store.js')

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

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// ---------------------------------------------------------------------------
console.log('\n[0] 造一本 4 章的书')
const BOOK = '存储闸'
const BOOK_DIR = path.join(tmpRoot, BOOK)
const NOVEL_FILE = path.join(BOOK_DIR, 'novel.json')
const CHAPTERS = path.join(BOOK_DIR, 'chapters')

const created = await call('novel_new', {
  title: BOOK,
  genre: '仙侠',
  premise: '一个守夜人记下城里每一盏灯什么时候灭。',
  chapterWords: 2000,
  targetWords: 100000,
})
check(created.includes('已建项目'), '建书', created.slice(0, 160))

const bodies = [
  '他把青瓷灯挑亮，屋里终于有了一点暖色。\n\n门外有人在等，脚步来回走了三趟。',
  '雨水漫过台阶，他把门闩又推紧了一寸。\n\n远处传来打更的声音，两下。',
  '铁门在雾里，锁是新的。\n\n他没有钥匙，只伸手摸了摸锁孔的形状。',
  '天亮之前，他把最后一盏灯吹灭了。\n\n街上安静得像一张没有写字的纸。',
]
const summaries = ['旧摘要：青瓷灯被挑亮。', '雨水漫过台阶。', '铁门在雾里。', '最后一一盏灯吹灭。']
let writeFails = 0
for (let no = 1; no <= 4; no += 1) {
  const w = await call('novel_write', { novel: BOOK, chapter: no, text: bodies[no - 1], summary: summaries[no - 1], status: 'draft' })
  if (!String(w).includes('已落盘')) writeFails += 1
}
check(writeFails === 0, '4 章都落盘了', `失败 ${writeFails} 章`)
check(fs.existsSync(NOVEL_FILE), 'novel.json 在', NOVEL_FILE)

// ---------------------------------------------------------------------------
console.log('\n[11a] 写一章后立刻读：读到的是新内容，旧内容不残留')
// 重写第 1 章：正文和摘要都换掉。紧接着**同一次会话里**读，
// 走的是 project 缓存那条路（上一章摘要来自 novel.json，不是从章文件现读的）。
const rewritten = await call('novel_write', {
  novel: BOOK,
  chapter: 1,
  text: '他把青铜锁扣上，屋里比刚才更暗。\n\n门外的人走了，脚步停了。',
  summary: '新摘要：青铜锁扣上了。',
  status: 'draft',
})
check(rewritten.includes('已落盘'), '重写第 1 章', rewritten.slice(0, 160))
const ctxNow = await call('novel_context', { novel: BOOK, chapter: 2 })
check(ctxNow.includes('新摘要：青铜锁扣上了'), '立刻装配第 2 章：拿到的是新摘要（缓存没挡住自己）', (ctxNow.match(/摘要：[^\n]*/) || [''])[0])
check(!ctxNow.includes('旧摘要：青瓷灯被挑亮'), '旧摘要没有残留（不是"读到上一版"）', (ctxNow.match(/[^\n]*青瓷灯[^\n]*/) || [''])[0])
const searchNew = await call('novel_search', { novel: BOOK, query: '青铜锁' })
// 以前断言 `includes('青铜锁')`——可标题就印着「检索『青铜锁』」，查询词自己回显一遍，
// 于是"一条都没搜到"也算通过。真正的判据是**命中片段来自正文**。
check(searchNew.includes('屋里比刚才更暗'), '立刻搜新正文：命中片段来自正文（不是标题里回显的查询词）', searchNew.slice(0, 200))
check(/命中\s*[1-9]\d*\s*条/.test(searchNew), '立刻搜新正文：命中数是正的', (searchNew.match(/命中[^\n]*/) || [''])[0])
const searchOld = await call('novel_search', { novel: BOOK, query: '青瓷灯' })
check(!searchOld.includes('第1章') && /没找到|没有|0 条/.test(searchOld), '立刻搜旧正文：搜不到了（不是"缓存里那份旧稿"）', searchOld.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[11b] 缓存：第一次读盘、第二次命中；命中返回新对象；写入立刻作废自己的缓存')
{
  // 先做一次**外部改动**（像编辑器/同步盘在背后动了一下 novel.json）。
  // 两个作用：① 让紧随其后的第一次读必然走盘（缓存里的指纹已经不成立了），
  //           "第一次读盘"这条判据才有意义（不然前面几个工具调用早把缓存焐热了）；
  //           ② 顺带钉住"外部改动会被缓存发现"——只认 mtime 的实现在同长度改写时会瞎。
  const external = fs.readFileSync(NOVEL_FILE, 'utf8')
  fs.writeFileSync(NOVEL_FILE, external + '\n', 'utf8')
}
{
  // 计数器：只数 novel.json 的读盘次数，用来证明"第二次真的没读盘"，
  // 而不是"看起来像命中"。读完立刻还原，别把 window 开得比必要的大。
  const realReadFileSync = fs.readFileSync
  let readsToNovel = 0
  fs.readFileSync = function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(NOVEL_FILE)) readsToNovel += 1
    return realReadFileSync.call(fs, p, ...rest)
  }
  try {
    const first = readProjectAt(BOOK_DIR)
    const afterFirst = readsToNovel
    const second = readProjectAt(BOOK_DIR)
    const afterSecond = readsToNovel
    check(afterFirst === 1, '第一次读 novel.json 读了盘（外部改动之后，缓存必须回盘）', `reads=${afterFirst}`)
    check(afterSecond === afterFirst, '第二次读没有再读盘（缓存真的命中了，否则下面的判据是空转）', `reads=${afterFirst}→${afterSecond}`)
    check(first !== second, '两次读拿到的是两个对象（不是同一个引用）', `${typeof first} / ${typeof second}`)
    // 命中时**不能**把缓存里那个对象直接交出去：调用方拿到就改（card.words、project.writes），
    // 改了不落盘的话，下一次任何工具都会读到那份脏状态。
    second.title = '被就地改了'
    const third = readProjectAt(BOOK_DIR)
    check(third.title !== '被就地改了', '命中时返回的是新对象（就地改不会串到下一次调用）', String(third.title))
  } finally {
    fs.readFileSync = realReadFileSync
  }
}
{
  // 把刚才那次外部改动写回标准形态（saveProject 一律 2 空格 + 一个换行）。
  // 目的是让下面"字节数不变"的伪造站得住：否则这次格式化本身就会改字节数。
  saveProject(BOOK_DIR, readProjectAt(BOOK_DIR))
}

{
  // ---- 伪造"stat 看不出变化"的文件系统 ----
  // 真实环境里这发生在 FAT32（两秒一跳的 mtime）、网络盘、同步盘上；再加上
  // "updatedAt 是定长 ISO、改一下状态字节数不变"这个巧合，命中判据就会被骗。
  // 我们不能等一个 FAT32 盘，于是只让这个路径的 stat 返回旧指纹（三个字段就是判据读的全部）。
  const before = fs.statSync(NOVEL_FILE)
  const realStatSync = fs.statSync
  const fake = { file: path.resolve(NOVEL_FILE), mtimeMs: before.mtimeMs, ctimeMs: before.ctimeMs, size: before.size }
  fs.statSync = function (p, ...rest) {
    const st = realStatSync.call(fs, p, ...rest)
    if (path.resolve(String(p)) !== fake.file) return st
    // 用 create(原型) + assign：Stats 的 mtimeMs 是原型上的 getter，
    // 直接 assign 到实例上在严格模式下会抛。
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
      mtimeMs: fake.mtimeMs,
      ctimeMs: fake.ctimeMs,
      size: fake.size,
    })
  }
  try {
    const stale = readProjectAt(BOOK_DIR)
    const oldTitle = stale.title
    // 同长度改写：字节数不变，正是"同 tick 连续保存"的形态。
    stale.title = oldTitle === '存储闸' ? '存储查' : '存储闸'
    saveProject(BOOK_DIR, stale)
    // 前提自检：如果改写后字节数变了，伪造就没意义了（那本来就会 miss）。
    check(fs.statSync(NOVEL_FILE).size === fake.size, '模拟前提：改写后 novel.json 字节数没变（同 tick 保存的典型形态）', `${fake.size} → ${fs.statSync(NOVEL_FILE).size}`)
    // 关键：stat 仍然"看不出变化"，但刚写进去的内容必须立刻读得到。
    const after = readProjectAt(BOOK_DIR)
    check(after.title === stale.title, '写完立刻读，读到的是新标题（saveProject 自己作废缓存，不靠 mtime 变化）', `${oldTitle} → 期望 ${stale.title}，实际 ${after.title}`)
  } finally {
    fs.statSync = realStatSync
  }
}

// ---------------------------------------------------------------------------
console.log('\n[12] 一章正文读不出来（换成目录）：audit / context 仍能出报告')
// 第 3 章的文件被换成同名目录：readFileSync 会抛 EISDIR。
const ch3 = fs.readdirSync(CHAPTERS).find((n) => n.startsWith('003-'))
const ch3Path = path.join(CHAPTERS, ch3)
const ch3Body = fs.readFileSync(ch3Path, 'utf8')
fs.rmSync(ch3Path)
fs.mkdirSync(ch3Path)
check(fs.statSync(ch3Path).isDirectory(), '第 3 章的章文件已换成目录', ch3)
check(ch3Body.length > 0, '（换之前它是有正文的，所以"读不出来"不是"没写")', `${ch3Body.length} 字`)

const auditBroken = await call('novel_audit', { novel: BOOK })
check(!isFail(auditBroken), '坏了一章，novel_audit 仍然出体检报告（不整本失败）', auditBroken.slice(0, 200))
check(/体检/.test(auditBroken), '报告是真的体检（不是一句"没做成"）', auditBroken.split('\n')[0])
check(/已写 \d+ 章/.test(auditBroken), '报告里还带着全书统计', (auditBroken.match(/已写[^\n]*/) || [''])[0])

const ctxBroken = await call('novel_context', { novel: BOOK, chapter: 4 })
check(!isFail(ctxBroken), '坏了一章，novel_context 仍然装配出上下文包', ctxBroken.slice(0, 200))
check(ctxBroken.length > 200, '上下文包有实质内容', `${ctxBroken.length} 字符`)
// 别的章还读得出来：第 2 章的摘要必须还在包里（不能因为一章坏掉就把整本当空的）。
check(ctxBroken.includes('雨水漫过台阶'), '别的章的摘要照旧进包（没有连坐）', (ctxBroken.match(/[^\n]*雨水[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
console.log('\n[13] 同一章坏掉时：novel_write 的 append 必须拒绝，一个字节都不动')
// 先验 append 在健康章上是好用的（否则"拒绝"可能只是 append 全局坏了）。
const appendOk = await call('novel_write', {
  novel: BOOK,
  chapter: 1,
  text: '他数了数门闩上的刻痕，一共七道。',
  mode: 'append',
})
check(appendOk.includes('已落盘'), '对照：健康章的 append 能追加', appendOk.slice(0, 160))
const ch1File = path.join(CHAPTERS, fs.readdirSync(CHAPTERS).find((n) => n.startsWith('001-')))
const ch1Text = fs.readFileSync(ch1File, 'utf8')
check(ch1Text.includes('青铜锁') && ch1Text.includes('七道'), '对照：追加后旧正文和新正文都在（append 语义没变）', '')

// 快照：append 被拒绝之后，这些东西必须一个字节都不变。
const snapshot = () => {
  const files = fs.readdirSync(CHAPTERS).sort()
  const hashes = {}
  for (const f of files) {
    const abs = path.join(CHAPTERS, f)
    hashes[f] = fs.statSync(abs).isDirectory() ? 'DIR' : sha256(abs)
  }
  return { files: files.join(','), hashes, novel: sha256(NOVEL_FILE) }
}
const before = snapshot()

const appendBroken = await call('novel_write', {
  novel: BOOK,
  chapter: 3,
  text: '这一章想追加的最后一段。',
  mode: 'append',
})
check(isFail(appendBroken), '坏章的 append 被拒绝（不是"读了 0 字就当空章"）', appendBroken.slice(0, 200))
// 这一条才是真正能分辨"拦在读之前"还是"写到一半才失败"的判据。
// 这份夹具里正文是个目录：就算把 strict 摘掉，写盘也会因为目标是目录而失败、照样回「没做成」，
// 所以"被拒绝"本身在这份夹具上分辨不出好坏——**数据没被毁是夹具帮的忙，不是代码帮的忙**。
// 能分辨的是理由：必须说"正文读不出来"，而不是"写不进去"/别的什么。
// 换句话说，append 的正确行为是"读完再决定要不要写"，不是"先写，写坏了再说"。
check(/读不出来/.test(appendBroken), '拒绝理由说明白了"正文读不出来"', (appendBroken.match(/[^\n]*读不出来[^\n]*/) || [''])[0])
check(!/已落盘/.test(appendBroken), '没有冒充"已落盘"', appendBroken.slice(0, 120))

const after = snapshot()
check(after.files === before.files, 'chapters/ 的文件清单没变（没有新建/改名/多出 tmp）', `${before.files} → ${after.files}`)
check(after.novel === before.novel, 'novel.json 一个字节都没变', '')
let hashSame = true
const changed = []
for (const f of Object.keys(before.hashes)) {
  if (after.hashes[f] !== before.hashes[f]) {
    hashSame = false
    changed.push(f)
  }
}
check(hashSame, '所有章文件字节不变（尤其第 3 章那个目录还在，没有被写成一个文件）', changed.join(','))
check(fs.statSync(ch3Path).isDirectory(), '第 3 章仍然是那个目录（坏状态没被"修好"，也没被覆盖）', '')
check(fs.readdirSync(ch3Path).length === 0, '那个目录里没有被塞进新文件（append 没有偷偷写进去）', fs.readdirSync(ch3Path).join(','))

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
