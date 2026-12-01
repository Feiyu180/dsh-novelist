#!/usr/bin/env node
/**
 * 工具入口闸门回归：拼错的参数必须当场报错，不许"看起来成功"。
 *
 * 这份文件管三件事，共同点是"坏了不报错，只静默失效"：
 *
 * 一、工具入口的枚举与顶层键（[1]-[5]）
 *   ① novel_pen 拼错 action 曾经**直接改正文**——list/scan/check 各自 if 掉，
 *      剩下的无条件落进 apply，于是 `action:'scna'` + `write:true` 把第 4 章 20 处
 *      「腾讯」换成「腾信」，文件真的变了，回执却写着「化名替换」。
 *   ② novel_audit 拼错 focus 是一次**假绿**——audit.js 的 want() 只认白名单，
 *      拼错的 focus 谁都不匹配，findings 被过滤光，回执是 143 字符的「没有发现结构性问题」。
 *   ③④ 嵌套键（characters[0].speach / chapters[0].titel）少一个字母，以前是
 *      回执照样说「已更新」，那个字段一个字没落地。这类静默丢失比报错难查一个数量级。
 *   ⑤ 章卡声明 doc 之后，`ENDINGS['通告']` 被整对象插值，`[object Object]` 直接进了
 *      novel_context 的硬约束——模型照着它写公文，自然没有收束句。
 *
 * 二、第二层键名闸的**全覆盖**（[6]-[8]）
 *   这是本文件最要紧的一节。第二层指的是"条目里的键"——`characters[0].speach`
 *   少个 h、`chapters[0].titel` 拼错、`knife.hop` 拼 hope。而改动前这一层只有 1 条有断言
 *   （characters），其余全是"写了守卫、没人看着"。
 *
 *   落地路径一共 38 条：21 条条目层（7 个数组 section + 3 个对象 section + patch.remove +
 *   4 条台账及其 remove + 2 条 novel_write 的 ledger + 4 条大纲）+ 7 条章卡声明 + 10 条形状闸。
 *   后果很具体：**把这些校验整段摘掉，全套测试仍然是绿的**——实测把 lib/ 拷到 %TEMP% 里
 *   逐条摘（仓库里的 lib/ 一个字节没动）：25 次变异里旧版有 23 次全绿，新版 25 次全部变红。
 *   因为旧断言只问"该来的错误来没来"，而"错误该来"的那几行恰好都在同一个函数里，
 *   摘掉之后回执照旧说「设定集已更新」——没有任何一条断言在看那个回执。
 *   所以这里一条路径一条断言，并且断言里必须同时出现三种东西：
 *     1) 这是失败回执（`## 没做成`），不是成功回执；
 *     2) 报错点名了**具体那一节**（`characters[0]` / `ledger.states[0]` / `chapters[0].knife`）——
 *        少一个 section，人照着报错改的时候会改错层；
 *     3) 报错列出了**那一层的合法键**（`characters[] 这一层能写的键：…`），
 *        少这个，人只知道"错了"不知道"该写什么"。
 *   三者合成一条而不是拆三条：它们对应的是**同一条守卫路径**，拆开只会让一次回归
 *   在汇总里红三次，反而看不出是哪一层出的问题。
 *
 *   文案口径（跟 lib/index.js 逐字对齐，改格式这里会红，这是有意的）：
 *     - 条目层：`<label>[i] 里有不认识的字段：X` + 末尾一次 `<label>[] 这一层能写的键：A、B…`
 *     - 对象层：`<label> 里有不认识的字段：X。这一层能写的键：A、B…`
 *     - 顶层：  `patch 里有不认识的字段：X。能写的是：A、B…`（只有这一层还是「能写的是」）
 *   两处"能写"的措辞不同，不是笔误：条目层说"能写的**键**"（这一层是键名白名单），
 *   顶层说"能写的是"（这一层是 section 白名单）。断言跟着各自的措辞走。
 *
 * 三、HTTP 路由（[9]）
 *   `apply()` 用 ctx.webServer.register 注册了一条 prefix 路由，里面按 method+pathname
 *   分了 19 支（面板读项目/读章/自动推进/导出/看板…）。此前**零覆盖**：面板点坏了、
 *   某个 handler 把异常抛到宿主、路径穿越读到了别处的文件，全都不会有人知道——
 *   smoke 只验"注册了一次"，不验"点下去返回什么"。
 *
 *   这一节的判据只有三样：状态码、body 是 JSON 字符串、坏参数时 `ok:false` 且**不抛**。
 *   不判具体业务字段的值（那是各模块自己的事，而且别的 agent 正在改）。
 *
 * 写法与 tools/smoke.mjs 一致：假 ctx + 收集 tools.register / webServer.register，
 * 然后按真实调用顺序打。
 * 单独可跑：node tools/verify-tools.mjs（失败 exit 1）。
 *
 * 书库落在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-tools-${Date.now().toString(36)}`)
// 双保险：config.root 已经指向临时目录，这里把 DSH_HOME 也挪走。
// 万一某个模块绕过 config 直接读 DSH_HOME（lib/store.js 的 rootDir 就有这条退路），
// 它也只会写进临时目录。真实书库在这份脚本里是**只读**的，靠这一句兜住。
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
// 路由只收集不执行：注册时拿到 { kind, path, handler }，[12] 里手动喂 req/res 调它。
const routes = []
const problems = []
let passed = 0

/**
 * 一条断言 = 一句人话 + 一个布尔。
 * extra 只在失败时打印（截断 300 字）——失败信息里最要紧的是"实际拿到了什么"，
 * 所以调用处一律把响应片段传进来，而不是只写"期望包含 X"。
 */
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
    register(definition) {
      routes.push(definition)
      return () => routes.splice(routes.indexOf(definition) >>> 0, 1)
    },
  },
  logger: { info() {}, warn() {} },
}

// 宿主半边加载失败时给一句人话，而不是一屏 stack：这几个文件验的是入口闸门，
// 但入口本身在 lib/index.js 里。别人正好在改 lib/ 时，这句会指出来是哪一步坏了。
let mod = null
try {
  mod = await import('../lib/index.js')
} catch (error) {
  console.error(`lib/index.js 加载不了：${error && error.message}`)
  console.error('（闸门都在 host 半边的 execute 里；host 半边的中间态不是本文件的判定对象）')
  console.error('0 通过 / 1 失败')
  process.exit(1)
}
// 传 root + webServer：工具入口和 HTTP 路由都在同一个 apply 里挂上。
mod.apply(ctx, { root: tmpRoot })

/** 调一个工具，异常也变成字符串——和模型看到的东西同一个形状。 */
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

/** 工具的失败回执统一长这样（lib/index.js 的 fail()）。 */
const isFail = (text) => String(text).startsWith('## 没做成')

/**
 * 一条"必须被拒"的断言（见文件头第二节）。
 * must 里的每一段都得在回执里出现，少一段就把缺的那段打出来——
 * "错误来了但没点名是哪一节"和"错误没来"是两种不同的坏法，失败信息要能分开。
 */
function checkStray(label, text, must) {
  const body = String(text)
  const miss = []
  if (!isFail(body)) miss.push('没有失败回执')
  for (const piece of must) if (!body.includes(piece)) miss.push(`缺少「${piece}」`)
  check(miss.length === 0, label, miss.length ? `${miss.join('；')}｜${body.slice(0, 260)}` : '')
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function bookDir(title) {
  return path.join(tmpRoot, title)
}

/** chapters/ 里的 .md 按名字排；用来找"第 N 章的落盘文件"而不猜文件名。 */
function chapterFiles(title) {
  const dir = path.join(bookDir(title), 'chapters')
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((n) => n.endsWith('.md'))
        .sort()
    : []
}

const BOOK = '笔误闸'

console.log('\n[0] 建书与第一章（后面几条闸都拿它当靶子）')
const created = await call('novel_new', {
  title: BOOK,
  genre: '都市',
  premise: '一家小公司替大厂做外包，签字的当天才发现合同里没有自己的名字。',
  targetWords: 120000,
  chapterWords: 2000,
})
check(created.includes('已建项目'), 'novel_new 建好书', created.slice(0, 160))

// 正文里放两个真名：它们是 novel_pen 的猎物。第一条断言要证明"拼错的动作一个字都没改"，
// 所以这段必须真的有可替换的名字，否则"文件没变"是空转。
const PEN_BODY = [
  '腾讯的会议室在三楼，走廊尽头那扇门一直关着。',
  '他把合同摊在桌上，等腾讯的人来签字。',
  '窗外的雨下了一整夜，楼下的保安换了三次班。',
].join('\n\n')
const wrote = await call('novel_write', { novel: BOOK, chapter: 1, text: PEN_BODY, summary: '等签字，腾讯的人没来。', status: 'draft' })
check(wrote.includes('已落盘'), '第 1 章落盘', wrote.slice(0, 160))
const files = chapterFiles(BOOK)
check(files.length === 1, 'chapters/ 里只有一个章文件', files.join(','))
const chFile = path.join(bookDir(BOOK), 'chapters', files[0])
const chBefore = sha256(chFile)
const projectFile = path.join(bookDir(BOOK), 'novel.json')
const projectBefore = sha256(projectFile)

// ---------------------------------------------------------------------------
console.log('\n[1] novel_pen 传 action:"scna" → 必须报错，且正文一个字节都不动')
// 1.10.0 之前这里是无条件 fallthrough：拼错的动作等于 apply + write。
// 所以这一条同时验两件事：报错（可见）+ 文件不变（不可见的那一半才是真事故）。
const penTypo = await call('novel_pen', { novel: BOOK, action: 'scna', write: true })
check(isFail(penTypo), '拼错 action 返回失败回执', penTypo.slice(0, 200))
check(penTypo.includes('不认识的 action'), '报错点名"不认识的 action"', penTypo)
check(penTypo.includes('scna'), '报错里带回了拼错的那个词', penTypo)
check(penTypo.includes('scan') && penTypo.includes('apply'), '报错列出合法值（scan / apply）', penTypo)
check(!penTypo.includes('化名替换'), '没有冒充"化名替换"成功回执', penTypo)
check(sha256(chFile) === chBefore, '第 1 章文件 sha256 未变（没被 apply 改掉）', chFile)
check(sha256(projectFile) === projectBefore, 'novel.json sha256 未变', projectFile)
// 反向对照：合法的 scan 要能跑通。没有这一条，上面"全部报错"也可能是把闸焊死了。
const penScan = await call('novel_pen', { action: 'scan', text: '他在上海交通大学门口等了很久，桌上放着小米粥。' })
check(penScan.includes('指涉') || penScan.includes('扫描'), '合法的 action:"scan" 仍然能跑', penScan.slice(0, 160))
check(!isFail(penScan), 'scan 没有被闸误伤', penScan.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[2] novel_audit 传 focus:"stlye" → 必须报错（不许假绿）')
// 假绿的可怕之处：它的回执是一份"很干净"的体检，人不会去怀疑它。
const auditTypo = await call('novel_audit', { novel: BOOK, focus: 'stlye' })
check(isFail(auditTypo), '拼错 focus 返回失败回执', auditTypo.slice(0, 200))
check(auditTypo.includes('不认识的 focus'), '报错点名"不认识的 focus"', auditTypo)
check(auditTypo.includes('style'), '报错列出合法值（含 style）', auditTypo)
check(!auditTypo.includes('没有发现结构性问题'), '没有把拼错当成"这本书很干净"', auditTypo)
check(!auditTypo.includes('体检'), '失败回执不是体检报告', auditTypo.slice(0, 120))
// 反向对照：合法的 focus 照旧出行，说明闸只拦拼错的。
const auditOk = await call('novel_audit', { novel: BOOK, focus: 'style' })
check(auditOk.includes('体检') && !isFail(auditOk), '合法的 focus:"style" 仍然出报告', auditOk.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[3] novel_bible 传 characters[0].speach → 必须报错并列出合法键')
// 少一个 h，以前回执照样「设定集已更新」，speech 一个字没写进去——
// 这不是"报错难看不难看"，是设定集里悄悄少了一条声音。
const bibleTypo = await call('novel_bible', {
  novel: BOOK,
  patch: { characters: [{ name: '测谎人', role: '配角', speach: { length: 'short' } }] },
})
check(isFail(bibleTypo), '拼错嵌套键返回失败回执', bibleTypo.slice(0, 200))
check(bibleTypo.includes('speach'), '报错点名 speach', bibleTypo)
check(bibleTypo.includes('characters[0]'), '报错指出是第几个条目（characters[0]）', bibleTypo)
check(bibleTypo.includes('speech'), '合法键清单里列出 speech（能照着改）', bibleTypo)
check(!bibleTypo.includes('设定集已更新'), '没有冒充"设定集已更新"', bibleTypo.slice(0, 120))
const bibleAfter = await call('novel_bible', { novel: BOOK })
check(!bibleAfter.includes('测谎人'), '被拒的人物没有落进设定集（半截写入也拦住了）', bibleAfter.slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[4] novel_outline 传 chapters[0].titel → 必须报错')
// 拼错章名以前是"标题被吞、默认名「第N章」顶上"，大纲看起来一切正常。
const outlineTypo = await call('novel_outline', {
  novel: BOOK,
  chapters: [{ no: 42, titel: '被吞掉的章名' }],
})
check(isFail(outlineTypo), '拼错章卡键返回失败回执', outlineTypo.slice(0, 200))
check(outlineTypo.includes('titel'), '报错点名 titel', outlineTypo)
check(outlineTypo.includes('chapters[0]'), '报错指出是 chapters[0]', outlineTypo)
check(outlineTypo.includes('title'), '合法键清单里列出 title', outlineTypo)
const outlineAfter = await call('novel_outline', { novel: BOOK })
check(!outlineAfter.includes('第42章'), '被拒的第 42 章卡没有建出来', outlineAfter.slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[5] 章卡声明 doc:{type:"通告"} → 上下文里没有 [object Object]，有「特此通告。」')
// 这一行会被一路喂给模型，所以它必须在**硬约束**里读得通，
// 而不是"[object Object]"或者"undefined"。
const docCard = await call('novel_outline', {
  novel: BOOK,
  chapters: [{ no: 1, doc: { type: '通告', title: '关于全城宵禁的通告' } }],
})
check(docCard.includes('大纲已更新'), '章卡上挂了 doc 声明', docCard.slice(0, 160))
const ctxPack = await call('novel_context', { novel: BOOK, chapter: 1 })
check(ctxPack.includes('本章要出现公文'), '上下文里有「本章要出现公文」一节', ctxPack.slice(0, 200))
check(ctxPack.includes('特此通告。'), '结尾套语渲染成「特此通告。」', (ctxPack.match(/结尾套语[^\n]*/) || [''])[0])
check(!ctxPack.includes('[object Object]'), '上下文里没有 [object Object]', (ctxPack.match(/[^\n]*object Object[^\n]*/) || [''])[0])
check(!/结尾套语[^\n]*undefined/.test(ctxPack), '结尾套语不是 undefined', (ctxPack.match(/结尾套语[^\n]*/) || [''])[0])
// required 不能在这一步丢掉：它是 officialeseCheck 判"缺套语"的依据，
// 展示时翻成一句话，作者才知道"必须收在这儿"还是"不写也不算错"。
check(ctxPack.includes('这一文种必写'), 'required 翻成了「这一文种必写」', (ctxPack.match(/结尾套语[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
// 第二层键名闸：一条路径一条断言
// ---------------------------------------------------------------------------
// 每条路径的 must 都是三件事：坏键点名、section 标签、合法键清单。写法见 checkStray。
// 「合法键」特意挑**不会和坏键互相包含**的那个，否则 includes 会被自己的拼写骗过
// （比如坏键 wh、合法键 who —— 断言 who 时 wh 也在里面，等于什么都没证明）。
const NESTED_PATHS = [
  // --- novel_bible 的 7 个数组 section（白名单 = BIBLE_PATCH_SCHEMA 那一节 properties）---
  ['novel_bible · characters[0].speach', 'novel_bible',
    { patch: { characters: [{ name: '甲', speach: { length: 'short' } }] } },
    ['characters[0] 里有不认识的字段：speach', 'characters[] 这一层能写的键：', 'voiceStages']],
  ['novel_bible · threads[0] 拼错 title', 'novel_bible',
    { patch: { threads: [{ title: '门后的灯', tiltle: 'x' }] } },
    ['threads[0] 里有不认识的字段：tiltle', 'threads[] 这一层能写的键：', 'dueBy']],
  ['novel_bible · world[0].ruel', 'novel_bible',
    { patch: { world: [{ topic: '灵气分级', ruel: 'x' }] } },
    ['world[0] 里有不认识的字段：ruel', 'world[] 这一层能写的键：', 'category']],
  // facts 的字符串形态是设计的（facts: ['…']），但对象形态下拼错 wh，who 就记不到人头上，
  // 角色状态台账从此按人筛不出来——这条要盯的是"对象形态里的键名"。
  ['novel_bible · facts[0].wh（少个 o）', 'novel_bible',
    { patch: { facts: [{ text: '他左腕有旧伤', wh: '张三' }] } },
    ['facts[0] 里有不认识的字段：wh', 'facts[] 这一层能写的键：', 'until']],
  ['novel_bible · items[0].holdr', 'novel_bible',
    { patch: { items: [{ name: '断剑', holdr: '张三' }] } },
    ['items[0] 里有不认识的字段：holdr', 'items[] 这一层能写的键：', 'bounds']],
  ['novel_bible · timeline[0].ordr', 'novel_bible',
    { patch: { timeline: [{ when: '第 3 天 清晨', ordr: 3 }] } },
    ['timeline[0] 里有不认识的字段：ordr', 'timeline[] 这一层能写的键：', 'note']],
  ['novel_bible · relations[0].knd', 'novel_bible',
    { patch: { relations: [{ a: '张三', b: '李四', knd: '互相利用' }] } },
    ['relations[0] 里有不认识的字段：knd', 'relations[] 这一层能写的键：', 'note']],

  // --- novel_bible 的 3 个对象 section：键写在对象本身上，没有条目数组 ---
  ['novel_bible · style.tnoe', 'novel_bible',
    { patch: { style: { tnoe: '冷硬' } } },
    ['style 里有不认识的字段：tnoe', '这一层能写的键：', 'tense']],
  ['novel_bible · concept.loglinez', 'novel_bible',
    { patch: { concept: { loglinez: '谁+处境' } } },
    ['concept 里有不认识的字段：loglinez', '这一层能写的键：', 'sellingPoints']],
  ['novel_bible · crew.skeletons', 'novel_bible',
    { patch: { crew: { skeletons: 'gpt' } } },
    ['crew 里有不认识的字段：skeletons', '这一层能写的键：', 'calibrate']],

  // --- novel_bible 的 patch.remove：少一个 s 就一个人都不删，回执照样说成功 ---
  ['novel_bible · patch.remove.charcter', 'novel_bible',
    { patch: { remove: { charcter: ['张三'] } } },
    ['patch.remove 里有不认识的字段：charcter', '能写的是：', 'relations']],

  // --- novel_ledger 的三块台账（白名单 = LEDGER_SECTION_SCHEMA）---
  ['novel_ledger · states[0].wh', 'novel_ledger',
    { patch: { states: [{ wh: '张三', text: '左腕旧伤' }] } },
    ['states[0] 里有不认识的字段：wh', 'states[] 这一层能写的键：', 'until']],
  ['novel_ledger · items[0].holdr', 'novel_ledger',
    { patch: { items: [{ name: '断剑', holdr: '张三' }] } },
    ['items[0] 里有不认识的字段：holdr', 'items[] 这一层能写的键：', 'bounds']],
  ['novel_ledger · timeline[0].whn', 'novel_ledger',
    { patch: { timeline: [{ whn: '第 3 天' }] } },
    ['timeline[0] 里有不认识的字段：whn', 'timeline[] 这一层能写的键：', 'order']],
  ['novel_ledger · patch.remove.state', 'novel_ledger',
    { patch: { remove: { state: ['x'] } } },
    ['remove 里有不认识的字段：state', 'items、states、timeline']],

  // --- novel_write 的 ledger：同三块，但 label 前面挂着 ledger. ---
  // 这条路径单独一层：它和 novel_ledger 的工具参数不是同一处调用，摘掉哪边都要各自红。
  ['novel_write · ledger.states[0].wh', 'novel_write',
    { chapter: 2, text: '他想把这段补上。', ledger: { states: [{ wh: '张三', text: '左腕旧伤' }] } },
    ['ledger.states[0] 里有不认识的字段：wh', 'ledger.states[] 这一层能写的键：', 'until']],
  ['novel_write · ledger.facts（顶层快写才收）', 'novel_write',
    { chapter: 2, text: '他想把这段补上。', ledger: { facts: ['他左腕有旧伤'] } },
    ['ledger 里有不认识的字段：facts', '这一层能写的键：', 'states']],

  // --- novel_outline 的章卡 / 卷 / 部 ---
  ['novel_outline · chapters[0].titel', 'novel_outline',
    { chapters: [{ no: 41, titel: '被吞掉的章名' }] },
    ['chapters[0] 里有不认识的字段：titel', 'chapters[] 这一层能写的键：', 'conflict']],
  ['novel_outline · arcs[0].titl', 'novel_outline',
    { arcs: [{ title: '卷一 山门', titl: 'x' }] },
    ['arcs[0] 里有不认识的字段：titl', 'arcs[] 这一层能写的键：', 'beats']],
  ['novel_outline · parts[0].arc2', 'novel_outline',
    { parts: [{ title: '第一部', arc2: ['a1'] }] },
    ['parts[0] 里有不认识的字段：arc2', 'parts[] 这一层能写的键：', 'summary']],
  ['novel_outline · remove.chapter', 'novel_outline',
    { remove: { chapter: [1] } },
    ['remove 里有不认识的字段：chapter', '这一层能写的键：']],
]

console.log('\n[6] 第二层键名闸：21 条"条目里的键"路径，一条路径一条断言')
for (const [label, tool, args, must] of NESTED_PATHS) {
  checkStray(label, await call(tool, { novel: BOOK, ...args }), must)
}

// ---------------------------------------------------------------------------
// 章卡上的三个声明对象：knife / doc / shuang
// 它们不是"条目里的键"，而是**第四层**（章卡里的对象），所以单独一组。
// 三类静默失效各查一次：键名拼错、给了个空对象、必填项空着。
// ---------------------------------------------------------------------------
console.log('\n[7] 章卡声明 knife / doc / shuang：拼错、给空、必填没写')
const CARD_DECLARATIONS = [
  ['chapters[0].knife.hop（拼错 hope）', { chapters: [{ no: 43, knife: { hop: '最后一手' } }] },
    ['chapters[0].knife 里有不认识的字段：hop', '这一层能写的键：', 'carrier']],
  ['chapters[0].knife 缺 hope（必填）', { chapters: [{ no: 43, knife: { setup: '从第 1 章起攒', blow: '门关上了' } }] },
    ['chapters[0].knife 缺 hope', '必填']],
  ['chapters[0].knife 是个空对象', { chapters: [{ no: 43, knife: {} }] },
    ['chapters[0].knife 是空对象（{}）']],
  ['chapters[0].doc.typ（拼错 type）', { chapters: [{ no: 43, doc: { typ: '通告', title: '关于宵禁的通告' } }] },
    ['chapters[0].doc 里有不认识的字段：typ', '这一层能写的键：', 'note']],
  ['chapters[0].doc 里 type 和 title 都没写', { chapters: [{ no: 43, doc: { note: '只有一句说明' } }] },
    ['chapters[0].doc 里 type 和 title 都没写']],
  ['chapters[0].doc 是个空对象', { chapters: [{ no: 43, doc: {} }] },
    ['chapters[0].doc 是空对象（{}）']],
  ['chapters[0].shuang.wnt（拼错 want）', { chapters: [{ no: 43, shuang: { wnt: '派一单三十万的活' } }] },
    ['chapters[0].shuang 里有不认识的字段：wnt', '这一层能写的键：', 'crowd']],
]
for (const [label, args, must] of CARD_DECLARATIONS) {
  checkStray(label, await call('novel_outline', { novel: BOOK, ...args }), must)
}
// 被拒之后那几张卡一张都不该建出来：只断言"报错了"而不断言"没落盘"，
// 半截写入这条最贵的路径就没人看着了。
const cardState = await call('novel_outline', { novel: BOOK, from: 43, to: 43 })
check(!cardState.includes('第43章'), '被拒的 7 次声明没有留下半张章卡（第 43 章不存在）', cardState.slice(0, 200))

// ---------------------------------------------------------------------------
// 形状闸：本该是数组的给了对象 / 本该是对象的给了数组 / 字符串行
// 这一类比键名错更难发现：**顶层键是对的**，键名闸一个字都不会说，
// 而下面的写盘循环 `Array.isArray(x) ? x : []` 一次都不进——回执照样说成功。
// ---------------------------------------------------------------------------
console.log('\n[8] 形状闸：该给数组给了对象、该给对象给了数组、字符串行')
const SHAPE_CASES = [
  ['novel_bible · characters 写成对象（忘了方括号）', 'novel_bible', { patch: { characters: { name: '张三' } } },
    ['characters 要写成数组（[ ... ]）', '一条都进不去']],
  ['novel_bible · patch.remove 写成数组', 'novel_bible', { patch: { remove: ['张三'] } },
    ['patch.remove 要写成对象', 'characters、threads、world、relations']],
  ['novel_bible · patch.remove.characters 写成字符串', 'novel_bible', { patch: { remove: { characters: '张三' } } },
    ['patch.remove.characters 要写成数组', '一条都删不掉']],
  ['novel_bible · world 里的字符串行', 'novel_bible', { patch: { world: ['灵气分级'] } },
    ['world 里的第 0 条写成了字符串', "{ topic: '灵气分级'"]],
  ['novel_outline · chapters 写成对象（按章号写是很自然的手误）', 'novel_outline', { chapters: { 1: { title: 'x' } } },
    ['chapters 要写成数组（[ ... ]）', '一条都进不去']],
  ['novel_outline · remove.chapters 写成数字', 'novel_outline', { remove: { chapters: 3 } },
    ['remove.chapters 要写成数组', '一条都删不掉']],
  ['novel_ledger · patch 写成数组', 'novel_ledger', { patch: [{ states: [] }] },
    ['patch 要写成对象', 'states']],
  ['novel_ledger · states 写成对象', 'novel_ledger', { patch: { states: { who: '张三' } } },
    ['states 要写成数组（[ ... ]）', '一条都进不去']],
  ['novel_ledger · states 里的字符串行', 'novel_ledger', { patch: { states: ['左腕旧伤'] } },
    ['states 里的第 0 条写成了字符串', "{ who: '张三'"]],
  ['novel_ledger · remove 写成数组', 'novel_ledger', { patch: { remove: ['断刀'] } },
    ['remove 要写成对象', 'items、states、timeline']],
]
for (const [label, tool, args, must] of SHAPE_CASES) {
  checkStray(label, await call(tool, { novel: BOOK, ...args }), must)
}

// 反向对照：形状闸不能把**合法**的快写形态一起焊死。
// 没有这一组，"characters 必须是数组"那条断言也可能是因为整个 section 被封了。
const fastChars = await call('novel_bible', { novel: BOOK, patch: { characters: ['照写人'] } })
check(!isFail(fastChars) && fastChars.includes('设定集已更新'), 'characters: ["名字"] 快写形态仍然收（只登记名字）', fastChars.slice(0, 160))
const fastThreads = await call('novel_bible', { novel: BOOK, patch: { threads: ['左腕的旧伤'] } })
check(!isFail(fastThreads) && fastThreads.includes('伏笔 1 条'), 'threads: ["一句话"] 快写形态仍然收', fastThreads.slice(0, 160))
const fastFacts = await call('novel_bible', { novel: BOOK, patch: { facts: ['他左腕有旧伤'] } })
check(!isFail(fastFacts) && fastFacts.includes('事实 1 条'), 'facts: ["一句话"] 快写形态仍然收', fastFacts.slice(0, 160))
const ledgerOk = await call('novel_ledger', { novel: BOOK, patch: { states: [{ who: '张三', text: '左腕旧伤' }] } })
check(!isFail(ledgerOk) && ledgerOk.includes('台账已写入'), '台账对象形态仍然收（闸只拦拼错和形状错）', ledgerOk.slice(0, 160))

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------
// 假 req / res。readBody() 是 Promise + 事件监听，所以：
//   - req 用 EventEmitter，data/end 在 nextTick 里发（那时监听器一定已经挂上了）；
//   - res 只实现 sendJson 用到的三样：writeHead / end / writableEnded。
// 不用真 socket：这一节判的是"拦得住/回得对"，不是"TCP 通不通"。
function makeReq(method, url, body, headers) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers || {}
  process.nextTick(() => {
    if (body !== undefined) req.emit('data', Buffer.from(body, 'utf8'))
    req.emit('end')
  })
  return req
}

function makeRes() {
  const res = { status: 0, headers: null, body: '', writableEnded: false, destroyed: false }
  res.writeHead = (status, headers) => {
    res.status = status
    res.headers = headers || null
  }
  res.end = (chunk) => {
    res.body = chunk === undefined ? '' : String(chunk)
    res.writableEnded = true
  }
  return res
}

const routeHandler = routes.length ? routes[0].handler : null
// 每一次路由调用都记在这里：[12] 末尾有一条总断言查"有没有一次把异常抛到宿主"。
// 单条断言只看自己那一次，漏得掉"某条没人单独测的路径抛了"。
const routeCalls = []

/**
 * 打一次路由，永远不抛：handler 抛错也化成 { threw }，由调用处判定。
 * 这条"不许抛"是整节的底线——宿主那边一个未捕获的 rejection 会让整块 /dsh-novelist
 * 回 500 而且没有任何中文说明，面板上就是一句"加载失败"。
 */
async function hit(method, url, body, headers) {
  const label = `${method} ${url}`
  if (!routeHandler) {
    const out = { label, status: 0, json: null, raw: '', threw: '没有注册任何路由' }
    routeCalls.push(out)
    return out
  }
  const res = makeRes()
  let threw = null
  try {
    await routeHandler(makeReq(method, url, body, headers), res)
  } catch (error) {
    threw = (error && error.message) || String(error)
  }
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {
    json = null
  }
  const out = { label, status: res.status, json, raw: res.body, ct: (res.headers && res.headers['content-type']) || '', threw }
  routeCalls.push(out)
  return out
}

/** 成功回执的判据：状态码 + body 是 JSON 字符串 + ok:true（+ 指定的字段片段）。 */
function checkRouteOk(r, label, must = [], status = 200) {
  const miss = []
  if (r.threw) miss.push(`异常抛到了宿主：${r.threw}`)
  if (r.status !== status) miss.push(`状态码 ${r.status}（期望 ${status}）`)
  if (typeof r.raw !== 'string' || !r.raw) miss.push('body 不是 JSON 字符串')
  else if (!/application\/json/.test(r.ct)) miss.push(`content-type 不是 JSON：${r.ct || '（空）'}`)
  if (!r.json) miss.push(`body 解不成 JSON：${String(r.raw).slice(0, 80)}`)
  else {
    if (r.json.ok !== true) miss.push(`ok 不是 true：${JSON.stringify(r.json).slice(0, 140)}`)
    for (const piece of must) if (!JSON.stringify(r.json).includes(piece)) miss.push(`回执里没有「${piece}」`)
  }
  check(miss.length === 0, label, miss.join('；'))
}

/** 失败回执的判据：状态码 + ok:false + 错误文案里点名了什么。 */
function checkRouteErr(r, label, status, must = []) {
  const miss = []
  if (r.threw) miss.push(`异常抛到了宿主：${r.threw}`)
  if (r.status !== status) miss.push(`状态码 ${r.status}（期望 ${status}）`)
  if (!r.json) miss.push(`body 解不成 JSON：${String(r.raw).slice(0, 80)}`)
  else {
    if (r.json.ok !== false) miss.push(`ok 不是 false：${JSON.stringify(r.json).slice(0, 140)}`)
    // 两条错误通道都认：error 是字符串（大多数），errors 是数组（编辑框那几支）。
    const text = [r.json.error, ...(Array.isArray(r.json.errors) ? r.json.errors : [])].filter(Boolean).join(' / ')
    for (const piece of must) if (!text.includes(piece)) miss.push(`错误里没有「${piece}」`)
  }
  check(miss.length === 0, label, miss.join('；'))
}

const slugQ = encodeURIComponent(BOOK)

console.log('\n[9] 路由：注册了几条、面板读的那些口返回什么形状')
check(routes.length === 1, 'webServer 上挂了恰好 1 条路由（prefix，内部再分 19 支）', `实际 ${routes.length}`)
check(routes.length > 0 && routes[0].kind === 'prefix' && routes[0].path === '/dsh-novelist', '路由是 /dsh-novelist 的 prefix', JSON.stringify(routes.map((r) => [r.kind, r.path])))

checkRouteOk(await hit('GET', '/dsh-novelist/state'), 'GET /state：列表里有这本书', ['"novels":[', `"title":"${BOOK}"`])
checkRouteOk(await hit('GET', `/dsh-novelist/novel?slug=${slugQ}`), 'GET /novel：返回项目详情', [BOOK, '"chapters":['])
checkRouteOk(await hit('GET', `/dsh-novelist/chapter?slug=${slugQ}&id=1`), 'GET /chapter：拿到第 1 章正文', ['他把合同摊在桌上', '"prev":null'])
checkRouteOk(await hit('GET', `/dsh-novelist/world?slug=${slugQ}`), 'GET /world：返回世界观文本', ['"text":', '"count":'])

// /world/save 的三态：写进去、空文本挡住、wipe 放行。
// 空文本那一支是防止"面板没加载出来就按保存"把整份世界观抹掉——静默清空是最贵的一种。
checkRouteOk(await hit('POST', '/dsh-novelist/world/save', JSON.stringify({ slug: BOOK, text: '[体系] 灵气：引气、凝脉' })), 'POST /world/save：一条规则写进去', ['"count":1'])
checkRouteErr(await hit('POST', '/dsh-novelist/world/save', JSON.stringify({ slug: BOOK, text: '   ' })), 'POST /world/save 空文本：拒绝并说明会清掉几条（200 + ok:false，不是静默清空）', 200, ['会把它们全清掉', 'wipe'])
checkRouteOk(await hit('POST', '/dsh-novelist/world/save', JSON.stringify({ slug: BOOK, text: '', wipe: true })), 'POST /world/save wipe:true：显式要求才真的清空', ['"count":0'])

checkRouteOk(await hit('GET', `/dsh-novelist/outline?slug=${slugQ}`), 'GET /outline：返回大纲全表', ['"text":', '"chapters":'])
checkRouteErr(await hit('POST', '/dsh-novelist/outline/save', JSON.stringify({ slug: BOOK, text: '这不是大纲' })), 'POST /outline/save 文本认不出：errors 说第几行错了（不是 200 带空结果）', 200, ['第 1 行'])
checkRouteOk(await hit('POST', '/dsh-novelist/outline/save', JSON.stringify({ slug: BOOK, text: '## 2 第二章\n状态：待写\n目标：签字\n' })), 'POST /outline/save 正常文本：touched 1', ['"touched":1'])

checkRouteOk(await hit('POST', '/dsh-novelist/audit', JSON.stringify({ slug: BOOK })), 'POST /audit：返回计数与 findings', ['"counts":', '"findings":['])
checkRouteOk(await hit('POST', '/dsh-novelist/natural', JSON.stringify({ slug: BOOK })), 'POST /natural：返回自然度报告', ['"findings":['])
checkRouteErr(await hit('POST', '/dsh-novelist/natural', JSON.stringify({ slug: BOOK, action: 'stauts' })), 'POST /natural 拼错 action：400 点名合法值（前端拼错一字母不许当 status 跑）', 400, ['不认识的 action', 'rewrite'])
checkRouteErr(await hit('POST', '/dsh-novelist/natural', JSON.stringify({ slug: BOOK, action: 'decide' })), 'POST /natural decide 不给 id：400', 400, ['decide 需要 id'])

checkRouteOk(await hit('POST', '/dsh-novelist/pool', JSON.stringify({ action: 'view' })), 'POST /pool：返回炼化池', ['"items":', '"groups":'])
checkRouteErr(await hit('POST', '/dsh-novelist/pool', JSON.stringify({ action: 'vies' })), 'POST /pool 拼错 action：400 而不是静默当 view', 400, ['不认识的 action', 'mark'])
checkRouteOk(await hit('POST', '/dsh-novelist/skills', JSON.stringify({ action: 'view' })), 'POST /skills：返回技能库与路径', ['"skills":', '"path":'])
checkRouteOk(await hit('POST', '/dsh-novelist/style', JSON.stringify({ slug: BOOK })), 'POST /style：返回看板（标尺/文风库/漂移）', ['"dims":', '"library":'])
checkRouteErr(await hit('POST', '/dsh-novelist/style', JSON.stringify({ slug: BOOK, action: 'user' })), 'POST /style 拼错 action：400', 400, ['不认识的 action', 'use'])
checkRouteErr(await hit('POST', '/dsh-novelist/style', JSON.stringify({ slug: BOOK, action: 'use', style: '没这份标尺' })), 'POST /style use 不存在的标尺：404（不是绑了个空的还回 ok）', 404, ['文风库里没有这份'])

checkRouteOk(await hit('POST', '/dsh-novelist/context', JSON.stringify({ slug: BOOK, chapter: 1 })), 'POST /context：返回上下文包', ['"chapter":1', '"text":'])

// 导出：正常、以及两个**会毁书**的目标（chapters/ 是正文、novel.json 是唯一索引）。
// 这三条一起看才成立：只有"能导出"没有"挡住写进 chapters/"，一次手滑就够。
const exported = await hit('POST', '/dsh-novelist/export', JSON.stringify({ slug: BOOK, format: 'md' }))
checkRouteOk(exported, 'POST /export：导出成功并给出落盘路径', ['"path":', '"chapters":1'])
check(Boolean(exported.json && exported.json.path && fs.existsSync(exported.json.path)), 'POST /export 给的那个 path 真的存在（不是只回了个字符串）', exported.json && exported.json.path)
checkRouteErr(await hit('POST', '/dsh-novelist/export', JSON.stringify({ slug: BOOK, out: 'chapters/evil.md' })), 'POST /export out=chapters/…：400 拒绝写进正文目录', 400, ['不能写进 chapters/'])
checkRouteErr(await hit('POST', '/dsh-novelist/export', JSON.stringify({ slug: BOOK, out: 'novel.json' })), 'POST /export out=novel.json：400 拒绝覆盖唯一索引', 400, ['不能覆盖 novel.json'])

// 自动推进：这个 profile 里没有 agents 服务，三个口都必须**降级**而不是抛。
// 这是插件能在没有 agents 的 profile 里正常打开的根据，也是"点了开关没反应"时
// 唯一能解释原因的一句话——它不能变成 500。
checkRouteOk(await hit('GET', `/dsh-novelist/auto?slug=${slugQ}`), 'GET /auto：没有 agents 服务时 supported:false（不是报错）', ['"supported":false'])
checkRouteErr(await hit('POST', '/dsh-novelist/auto', JSON.stringify({ slug: BOOK, enabled: true })), 'POST /auto：没有 agents 服务时 ok:false + 中文原因', 200, ['没有 agents 服务'])
checkRouteErr(await hit('POST', '/dsh-novelist/auto/run', JSON.stringify({ slug: BOOK })), 'POST /auto/run：同上（驱动不在时不许把异常摔到宿主）', 200, ['没有 agents 服务'])

// 新建：工具与路由必须殊途同归（都走 createProject）。
const createdByRoute = await hit('POST', '/dsh-novelist/new', JSON.stringify({ title: '路由建的书', genre: '都市' }))
checkRouteOk(createdByRoute, 'POST /new：建出项目并回 slug/dir', ['路由建的书'])
check(Boolean(createdByRoute.json && createdByRoute.json.novel && fs.existsSync(createdByRoute.json.novel.dir)), 'POST /new 回的 dir 真的在盘上（不是只回了个名字）', createdByRoute.json && createdByRoute.json.novel && createdByRoute.json.novel.dir)
checkRouteErr(await hit('POST', '/dsh-novelist/new', JSON.stringify({ title: '   ' })), 'POST /new 空书名：ok:false + 说明（不是 500）', 200, ['书名不能为空'])

// /reveal：成功路径**不可测**——它会真的 spawn explorer 弹出资源管理器窗口。
// 这条测试跑在开发者的机器上，弹一个窗口出去比"少覆盖一条路由"贵得多。
// 能测的是它前面那道守卫：slug 认不出时必须在 reveal 之前就返回 400。
checkRouteErr(await hit('POST', '/dsh-novelist/reveal', JSON.stringify({ slug: '这本书不存在' })), 'POST /reveal 坏 slug：在弹窗之前就 400（成功路径会真的开资源管理器，不测）', 400, ['没找到'])

// ---- 错误通道：这三条各自对应一类"面板上只会看到加载失败"的事故 ----
checkRouteErr(await hit('GET', '/dsh-novelist/nope'), 'GET /nope：兜底 404，回执说清是 unknown METHOD path', 404, ['unknown GET /nope'])
checkRouteErr(await hit('GET', '/dsh-novelist/../../etc/passwd'), '路径穿越 /dsh-novelist/../../etc/passwd：URL 归一化之后落到兜底 404（没有 readFile 走这条路）', 404, ['unknown GET'])
checkRouteErr(await hit('GET', '/dsh-novelist/novel?slug=..%2F..%2Fetc%2Fpasswd'), 'slug 里塞穿越：按"没找到"拒绝（400），不回任何文件内容', 400, ['没找到'])
checkRouteErr(await hit('POST', '/dsh-novelist/new', JSON.stringify({ title: '偷' }), { origin: 'http://evil.example', host: '127.0.0.1:1234' }), '跨站写（Origin 与 Host 不一致）：403，连建书都不许', 403, ['别的站点'])
checkRouteErr(await hit('POST', '/dsh-novelist/new', 'x'.repeat(2 * 1024 * 1024 + 1024)), '请求体超 2 MB：413（不是"书名不能为空"这种业务错）', 413, ['超过 2 MB'])
// 总闸：上面每一条都不许把异常抛到宿主。单条断言各自只看自己那一次，
// 这一条盯的是"某条没人单独测的分支抛了"——那种在面板上就是一句没有任何信息的加载失败。
{
  const threw = routeCalls.filter((c) => c.threw)
  check(threw.length === 0, `全部 ${routeCalls.length} 次路由调用都没有把异常抛到宿主`, threw.map((c) => `${c.label} → ${c.threw}`).join('；'))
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
