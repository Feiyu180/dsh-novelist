#!/usr/bin/env node
/**
 * 租约四条的定向验证（A7 / A8 / A9 / A10）——"两个会话同时写同一本书"这一族。
 *
 * 这四条的共同形状是：**一次"不知道"被当成了"知道"**。读 `_auto.json` 失败 → 当成"开关关了"；
 * 手上记着别人的租约 → 当成"我的"；旧会话正在写 → 当成"已经结束了"。每一条的后果都一样：
 * 两个会话各推一步，同一章被写两遍，后落盘的覆盖先落盘的，而它们一个错都不报。
 *
 * 所以这份验证的写法有一条硬要求：**必须真的把"坏"造出来**，
 * 而不是断言"代码里有个 if"。具体到两条读失败的（A7 / A10）：
 *   monkey-patch `fs.readFileSync`，让它对 `_auto.json` 这个**具体路径**抛 EBUSY
 *   （Windows 上杀毒、同步盘、另一个进程正 rename 时的真实错误码），其余路径照常。
 *   `lib/auto.js` 里是 `import fs from 'node:fs'`——ESM 名字空间的属性是只读的，
 *   但它暴露出来的那个 default 对象就是 CJS 的 `module.exports`，可写，
 *   而且两边是**同一个对象**，所以从测试里换掉 `readFileSync` 能真的换掉模块里那次调用。
 *   （这一点不是"据说"：夹具自检那几条会在故障开着的时候先证明"读确实抛了"。）
 *
 * 每一节都配一条**夹具自检**：证明"如果实现还是坏的，这一节真的会中招"。
 * 没有自检的断言只能证明"现在是好的"，证明不了"以后坏了会红"。
 *
 * 覆盖范围：
 *   §1 A10 读失败时最小 patch 不许把 done/maxChapters/sessionId/cwd 抹成默认。
 *          顺带钉住两个反向边界：ENOENT（新书）**必须**能写、坏 JSON **必须**能修好——
 *          "一律拒写"这种过度修复会把新书第一次开关卡死。
 *   §2 A9  releaseMine 必须核对 sid：B 的 shutdown 不许删掉 A 正在跑的那份租约。
 *          顺带钉住反向：自己那一份仍然要放得掉（否则租约变成永久挡板）。
 *   §3 A8  bind() 在旧会话那一轮还在写时不许收走租约、不许给新会话排**同一步**；
 *          等旧的一轮落盘收尾之后，新会话拿到的必须是下一步（第 2 章），不是第 1 章。
 *   §4 A7  心跳读 `_auto.json` 失败不许放掉活租约：租约留着、心跳照打、盘上不写、
 *          只记一次失败；连着 LEASE_READ_FAIL_LIMIT 拍才判定放手（否则永不放手是另一种死法）。
 *
 * 单独可跑：node tools/verify-auto-fix.mjs（有失败 exit 1）。
 * 夹具全在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读、且开头会拒绝落到它里面。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProject } from '../lib/store.js'
import {
  autoFile,
  autoWriteError,
  installAutoDriver,
  LEASE_READ_FAIL_LIMIT,
  ownerFile,
  readAuto,
  writeAuto,
} from '../lib/auto.js'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-auto-fix-${Date.now().toString(36)}`)
process.env.DSH_HOME = tmpRoot
{
  const real = path.resolve(os.homedir(), '.dsh', 'novelist').toLowerCase()
  const mine = path.resolve(tmpRoot).toLowerCase()
  if (mine === real || mine.startsWith(real + path.sep)) {
    console.error(`临时目录落在了真实书库里（${tmpRoot}），拒绝执行`)
    process.exit(1)
  }
}

// ---------------------------------------------------------------------------
// 判据工具 + 同步等待
// ---------------------------------------------------------------------------
const problems = []
let passed = 0

function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return true
  }
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 300)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
  return false
}

function section(title) {
  console.log(`\n${title}`)
}

/** 同步睡一会儿。用于证明"心跳真的打了新的一拍"（beat 是毫秒时间戳，同毫秒里读不出先后）。 */
function waitMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * 把排着队的 setImmediate 全部跑掉。
 *
 * 为什么必须跑：`configure` 在"换人已经接管"的那条路上是 `setImmediate(() => drive(agent))`，
 * 所以"新会话有没有被排上同一步"这件事在 `await configure()` 返回的那一刻**还看不出来**。
 * 不排空它们，那条断言就是空跑（实测：把 A8 的推迟逻辑整个删掉，它照样绿）。
 */
async function drainImmediates() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** 读盘上的真值。一律走**未被替换**的那个原函数：故障开着的时候用它，免得把自己也骗了。 */
const realReadFileSync = fs.readFileSync.bind(fs)
const realWriteFileSync = fs.writeFileSync.bind(fs)
const realExistsSync = fs.existsSync.bind(fs)

/** 把盘上那份 `_auto.json` 原样读成对象（绕过 readAuto，避免"归一化"把差异抹平）。 */
function autoOnDisk(dir) {
  return JSON.parse(realReadFileSync(autoFile(dir), 'utf8'))
}
function ownerOnDisk(dir) {
  return JSON.parse(realReadFileSync(ownerFile(dir), 'utf8'))
}

// ---------------------------------------------------------------------------
// 故障注入：让某个**具体路径**的 readFileSync 抛 EBUSY
//
// 只替换一次，之后靠 readFault 开关控；这样"故障开着"这件事在整份脚本里是可组合的
// （A7 需要连续三拍都失败，A10 只需要一次）。
// ---------------------------------------------------------------------------
let readFault = null

fs.readFileSync = function readFileSyncWithFault(p, ...rest) {
  const target = String(p)
  if (readFault && readFault.times > 0 && path.resolve(target) === readFault.file) {
    readFault.times -= 1
    const error = new Error(`${readFault.code}: resource busy or locked, open '${target}'`)
    error.code = readFault.code
    error.errno = -4082
    throw error
  }
  return realReadFileSync(p, ...rest)
}

function faultOn(file, opts) {
  const o = opts || {}
  readFault = {
    file: path.resolve(String(file)),
    code: String(o.code || 'EBUSY'),
    times: o.times == null ? Number.POSITIVE_INFINITY : Number(o.times),
  }
}
function faultOff() {
  readFault = null
}

// ---------------------------------------------------------------------------
// 假宿主。`agents.list` 永远是空的——故意的：驱动装好时会 setImmediate 一次 resumePending
// （重启恢复），而它是异步的、会挑一本书去绑会话。让它永远挑不到人，整份脚本就没有后台动作，
// 每一条断言都只反映自己造的那一步。
// `agents.get` 照常工作：agentForSlug / bookFor / 事件处理全靠它认活人。
// ---------------------------------------------------------------------------
const live = new Map()
const handlers = new Map()
const ctx = {
  effect(fn) {
    return fn()
  },
  on(name, fn) {
    const list = handlers.get(name) || []
    list.push(fn)
    handlers.set(name, list)
    return () => {}
  },
  logger: { info() {}, warn() {} },
  agents: {
    list: () => [],
    get: (id) => live.get(String(id)) || null,
  },
}

function fire(name, ...payload) {
  for (const fn of handlers.get(name) || []) fn(...payload)
}

const config = { root: tmpRoot }

/** 造一个够用的假 agent。`followup` 只记下排了什么（我们关心的是"排了几条、排的是哪一章"）。 */
function makeAgent(id) {
  const session = { id }
  return {
    id,
    session,
    status: 'idle',
    msgs: [],
    followup(msg) {
      const text = msg && msg.content && msg.content[0] ? String(msg.content[0].text || '') : ''
      this.msgs.push({ id: msg && msg.id, head: text.split('\n')[0], text })
    },
  }
}

/** 模拟"宿主把排上的那条接走了"：turn 正式开始。 */
function startTurn(agent, msgId) {
  fire('session/event', agent.session, {
    type: 'user/message',
    data: { id: msgId, source: { kind: 'novelist-auto' }, content: [{ type: 'text', text: 'x' }] },
  })
}

/** 模拟"真人在这个会话里说了一句话"（这会触发 shutdown：用户插话 = 暂停）。 */
function humanSays(agent, text) {
  fire('session/event', agent.session, {
    type: 'user/message',
    data: { id: `human-${Math.random().toString(36).slice(2)}`, source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })
}

const auto = installAutoDriver(ctx, config)

// ===========================================================================
// §1  A10：读失败时，最小 patch 不许拿默认值当基线整体写回
//
// 复现路径（修之前）：锁内的基线来自 readAuto，读失败即默认值，于是
// `patch {enabled:false}` 会把盘上的 done=7 / maxChapters=12 / sessionId / cwd 一起抹掉，
// 而 autoWriteError 是空的——用户看到的只是"跑了几章又回到 1/3"，没有任何线索。
// ===========================================================================
section('[§1] A10 读失败时不许用默认值当基线：done / maxChapters / sessionId / cwd 一个都不许丢')

const book10 = createProject(config, { title: '合并基线' })
const KEEP = {
  enabled: true,
  done: 7,
  maxChapters: 12,
  sessionId: 'session-keep-me',
  sessionKind: 'auto',
  cwd: 'D:\\小说工作区',
  attachError: '上次挂载失败',
  lastAt: '2026-11-01T00:00:00.000Z',
}
writeAuto(book10.dir, KEEP)
const before10 = realReadFileSync(autoFile(book10.dir), 'utf8')
const disk10 = JSON.parse(before10)
check(
  disk10.done === 7 && disk10.maxChapters === 12 && disk10.sessionId === 'session-keep-me' && disk10.cwd === 'D:\\小说工作区',
  '§1 夹具自检：写前盘上就是 done=7 / maxChapters=12 / sessionId=session-keep-me / cwd=D:\\小说工作区',
  JSON.stringify({ done: disk10.done, max: disk10.maxChapters, sid: disk10.sessionId, cwd: disk10.cwd }),
)

// 一次瞬时读失败：EBUSY。**只**针对这本书的 `_auto.json`，别的路径照常。
faultOn(autoFile(book10.dir))
let faultHit10 = false
try {
  // 这里必须走**被替换过的** `fs.readFileSync`（auto.js 里调的也是它）。
  // 用 realReadFileSync 检查等于"用没坏的那条路验证坏的那条路有没有坏"——永远通过。
  fs.readFileSync(autoFile(book10.dir), 'utf8')
} catch (error) {
  faultHit10 = String(error && error.code) === 'EBUSY'
}
check(faultHit10, '§1 夹具自检：故障真的抛了 EBUSY（不是"以为抛了"）', '')

const patched10 = writeAuto(book10.dir, { enabled: false })
faultOff()

const after10Bytes = realReadFileSync(autoFile(book10.dir), 'utf8')
const after10 = JSON.parse(after10Bytes)
check(after10.done === 7, '§1 done 还是 7（没被抹成 0）', `done=${after10.done}`)
check(after10.maxChapters === 12, '§1 maxChapters 还是 12（没被抹成默认的 3）', `maxChapters=${after10.maxChapters}`)
check(after10.sessionId === 'session-keep-me', '§1 sessionId 还是 session-keep-me（"下次接着那个对话"没断）', `sessionId=${after10.sessionId}`)
check(after10.cwd === 'D:\\小说工作区', '§1 cwd 还是 D:\\小说工作区（面板下次默认填的值没丢）', `cwd=${after10.cwd}`)
check(after10.attachError === '上次挂载失败', '§1 连 attachError 这种"边角"字段也原样留着', `attachError=${after10.attachError}`)
check(after10Bytes === before10, '§1 盘上一个字节都没变（这次是**拒写**，不是"写了个看起来对的"）', '')
check(String(autoWriteError(book10.dir)).length > 0, '§1 autoWriteError 有内容（面板上终于能说出"这次没写进去"）', JSON.stringify(autoWriteError(book10.dir)))
check(/读不出来/.test(String(autoWriteError(book10.dir))), '§1 而且说清了是"读不出来"，不是含含糊糊的一句失败', autoWriteError(book10.dir))
check(
  patched10 && patched10.enabled === false,
  '§1 返回的那份仍然按老约定说"本该是关着的"（调用方不必猜）',
  JSON.stringify({ enabled: patched10 && patched10.enabled }),
)

// 反向边界 ①：读得好好的时候，最小 patch **必须**照常落地并保住其余字段。
// 没有这一条，"一律拒写"也能让上面全部变绿。
writeAuto(book10.dir, { enabled: false })
const ok10 = autoOnDisk(book10.dir)
check(ok10.enabled === false, '§1 读得正常时 enabled:false 正常落地（拒写不能变成一律不写）', `enabled=${ok10.enabled}`)
check(
  ok10.done === 7 && ok10.maxChapters === 12 && ok10.sessionId === 'session-keep-me' && ok10.cwd === 'D:\\小说工作区',
  '§1 而且其余四个字段照样一个不丢（合并基线是盘上那份，不是默认值）',
  JSON.stringify({ done: ok10.done, max: ok10.maxChapters, sid: ok10.sessionId, cwd: ok10.cwd }),
)
check(autoWriteError(book10.dir) === '', '§1 这次成功之后，writeError 清空', JSON.stringify(autoWriteError(book10.dir)))

// 反向边界 ②：新书（`_auto.json` 根本不存在 = ENOENT）必须能写。
// 把 ENOENT 也当成"读失败"就再也开不了开关，而那正是最容易顺手踩的过度修复。
const bookNew = createProject(config, { title: '新书第一笔' })
check(!realExistsSync(autoFile(bookNew.dir)), '§1 夹具自检：新书上确实还没有 `_auto.json`', '')
const freshWritten = writeAuto(bookNew.dir, { enabled: true, done: 2 })
check(realExistsSync(autoFile(bookNew.dir)), '§1 ENOENT（新书）照常写：文件建出来了（空基线是事实，不是猜测）', '')
check(
  realExistsSync(autoFile(bookNew.dir)) && autoOnDisk(bookNew.dir).done === 2 && autoOnDisk(bookNew.dir).enabled === true,
  '§1 而且 enabled / done 都写对了',
  JSON.stringify(freshWritten),
)

// 反向边界 ③：坏 JSON（读到了字节、解析不出来）必须能修好。
// 这份盘上已经没有可信字段可保，按"空基线 + 顺手修好"处理；拒写会让坏文件永远关不掉。
const bookCorrupt = createProject(config, { title: '坏自动状态' })
realWriteFileSync(autoFile(bookCorrupt.dir), '{ 这一份被手改坏了，少个括号', 'utf8')
const repaired = writeAuto(bookCorrupt.dir, { enabled: true, done: 1 })
let repairedParses = false
try {
  repairedParses = JSON.parse(realReadFileSync(autoFile(bookCorrupt.dir), 'utf8')).enabled === true
} catch {
  repairedParses = false
}
check(repairedParses, '§1 坏 JSON 能被修好（否则这本书的开关永远关不掉/开不了）', JSON.stringify(repaired))
check(autoWriteError(bookCorrupt.dir) === '', '§1 修复算成功，不该留一条 writeError', JSON.stringify(autoWriteError(bookCorrupt.dir)))

// ===========================================================================
// §2  A9：releaseMine 必须核对 sid —— B 的 shutdown 不许删掉 A 正在跑的租约
//
// 复现路径（修之前）：`const sid = heldLeases.get(key) || session`，手上记着 A 就用 A，
// 完全不管调用方点的是 B。于是两个会话都绑着同一本书时（父 agent 把某章派给子 agent
// 写过一次就够），B 的一次 shutdown 就能把 A 正在写的那一轮租约删掉。
// ===========================================================================
section('[§2] A9 releaseMine 认人：会话 B 的 shutdown 不许把会话 A 正在跑的租约删掉')

const book9 = createProject(config, { title: '双绑认人' })
writeAuto(book9.dir, { enabled: true, done: 1, maxChapters: 9 })
const a9 = makeAgent('session-keep-a')
const b9 = makeAgent('session-keep-b')
live.set(a9.id, a9)
live.set(b9.id, b9)
auto.noteBook(a9.id, '双绑认人')
auto.noteBook(b9.id, '双绑认人') // 任何一次写工具调用都会这样（noteBook 不清理别人的绑定）

fire('agent/status', { agent: a9, status: 'idle' }) // 谁先 idle 谁拿租约
check(
  realExistsSync(ownerFile(book9.dir)) && ownerOnDisk(book9.dir).session === a9.id,
  '§2 夹具自检：租约在会话 A 名下',
  realExistsSync(ownerFile(book9.dir)) ? ownerOnDisk(book9.dir).session : '(没有租约文件)',
)
check(
  auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(book9.dir)),
  '§2 夹具自检：租约也记在心跳名单里（会被一直续着）',
  JSON.stringify(auto._debug().leases),
)

// A 那一轮真的跑起来了：写一整章三五分钟，这期间它必须一直持有租约。
a9.status = 'running'
startTurn(a9, a9.msgs[0] && a9.msgs[0].id)

// 用户在**另一个**会话里说了一句话 → 那边走 shutdown（"检测到你在对话里说话了"）。
humanSays(b9, '这本书先停一下')

check(a9.status === 'running', '§2 夹具自检：会话 A 那一轮还在跑（没有被别的东西弄停）', String(a9.status))
check(
  realExistsSync(ownerFile(book9.dir)) && ownerOnDisk(book9.dir).session === a9.id,
  '§2 租约还在 A 名下（B 的 shutdown 没有把它删掉）',
  realExistsSync(ownerFile(book9.dir)) ? ownerOnDisk(book9.dir).session : '(没有租约文件)',
)
check(
  auto._debug().leases.some(([dir, sid]) => path.resolve(dir) === path.resolve(book9.dir) && sid === a9.id),
  '§2 心跳名单里也还是 A（没被 drop，否则 90 秒后照样过期）',
  JSON.stringify(auto._debug().leases),
)

// 反向：自己那一份**必须**放得掉。只拒绝、从不放手 = 租约变成永久挡板。
//
// 触发方式要绕一个弯：B 上一次 shutdown 已经把开关关掉了，而 `session/event` 那条
// "人说话了 → 暂停" 只在 `autoOn(slug)` 为真时才走 shutdown。所以先把开关重新打开
// （这也是真实次序：用户关了又开，然后再停一次），否则这条断言测的是"开关关着所以没动"。
writeAuto(book9.dir, { enabled: true, done: 1, maxChapters: 9 })
check(readAuto(book9.dir).enabled === true, '§2 夹具自检：开关重新打开（不然 shutdown 那条路根本不会跑）', '')
humanSays(a9, '这一章先停')
check(!realExistsSync(ownerFile(book9.dir)), '§2 会话 A 自己的 shutdown 照常放掉租约（拒绝逻辑没有变成"谁都不放"）', '')
check(
  !auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(book9.dir)),
  '§2 也没留在心跳名单里',
  JSON.stringify(auto._debug().leases),
)

// ===========================================================================
// §3  A8：bind() 在旧会话那一轮还在写时，不许收走租约、不许给新会话排**同一步**
//
// 复现路径（修之前）：改「发到」哪个对话（configure → bind）时，旧会话正 running 写第 1 章；
// bind 立刻收走旧租约、删掉旧绑定，然后 configure 给新会话排一条——而阶段是按 novel.json
// 算的，第 1 章还没落盘、仍是 planned，于是新会话排到**同一步**：两轮同时写第 1 章。
// ===========================================================================
section('[§3] A8 换人不许在旧会话写作时重排同一步：等它收尾，然后新会话从第 2 章开始')

const book8 = createProject(config, { title: '换人抢章' })
{
  // 一本"只差正文"的书：构想/人物/世界/卷/细纲都齐了，第 1、2 章都是 planned。
  // 两张卡是必需的——只有一张的话，第 1 章落盘之后阶段表就空了（shutdown），
  // 那样"新会话拿到的是第 2 章"就测不出来，只能测到"它什么都没拿到"。
  const novelFile = path.join(book8.dir, 'novel.json')
  const raw = JSON.parse(realReadFileSync(novelFile, 'utf8'))
  Object.assign(raw, {
    concept: { logline: '一句话', mainArc: '主线', sellingPoints: ['看点'], ending: '结局' },
    characters: [
      { name: '甲', role: '主角', want: 'x', fear: 'y', look: 'z', speech: { length: 'short', marks: ['省略'] } },
      { name: '乙', role: '对手', want: 'x', fear: 'y', look: 'z', speech: { length: 'long', marks: ['反问'] } },
      { name: '丙', role: '盟友', want: 'x', fear: 'y', look: 'z', speech: { length: 'medium', marks: ['感叹'] } },
    ],
    world: [{ topic: '灵气', rule: '三品以上才能进内城' }],
    arcs: [{ id: 'a1', title: '第一卷', goal: 'g', beats: ['b1'], expectedChapters: 2 }],
    chapters: [
      { no: 1, title: '第一章', arc: 'a1', status: 'planned', goal: 'g', conflict: 'c', turn: 't', ending: 'e' },
      { no: 2, title: '第二章', arc: 'a1', status: 'planned', goal: 'g', conflict: 'c', turn: 't', ending: 'e' },
    ],
  })
  realWriteFileSync(novelFile, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
}
writeAuto(book8.dir, { enabled: true, done: 1, maxChapters: 9 })
const a8 = makeAgent('session-conv-one')
const b8 = makeAgent('session-conv-two')
live.set(a8.id, a8)
live.set(b8.id, b8)
auto.noteBook(a8.id, '换人抢章')

fire('agent/status', { agent: a8, status: 'idle' })
check(a8.msgs.length === 1, '§3 夹具自检：会话 A 排上了正好一步', JSON.stringify(a8.msgs.map((m) => m.head)))
check(/写正文/.test(String(a8.msgs[0] && a8.msgs[0].head)) && /第 1 章/.test(String(a8.msgs[0] && a8.msgs[0].head)), '§3 夹具自检：那一步是"写正文 第 1 章"', a8.msgs[0] && a8.msgs[0].head)
check(
  realExistsSync(ownerFile(book8.dir)) && ownerOnDisk(book8.dir).session === a8.id,
  '§3 夹具自检：租约在会话 A 手上',
  realExistsSync(ownerFile(book8.dir)) ? ownerOnDisk(book8.dir).session : '(没有)',
)

// 这一轮真的跑起来了（写一整章）——此时用户在面板里把「发到」换成会话 B。
a8.status = 'running'
startTurn(a8, a8.msgs[0].id)
const st8 = await auto.configure('换人抢章', { enabled: true, agentId: b8.id })
// 排空 setImmediate：configure 那条"已经接管"的路会把 drive 排在那一层里。
// 不排空的话，下面"B 一条都没排上"在看到任何东西之前就通过了——那是空断言。
await drainImmediates()

check(
  realExistsSync(ownerFile(book8.dir)) && ownerOnDisk(book8.dir).session === a8.id,
  '§3 租约没有被收走（还在正在写的那一轮手上）',
  realExistsSync(ownerFile(book8.dir)) ? ownerOnDisk(book8.dir).session : '(没有租约文件)',
)
check(
  auto._debug().leases.some(([dir, sid]) => path.resolve(dir) === path.resolve(book8.dir) && sid === a8.id),
  '§3 心跳名单里也还是 A（A 那一轮不会被"自己人"抽掉地板）',
  JSON.stringify(auto._debug().leases),
)
check(b8.msgs.length === 0, '§3 会话 B 一条消息都没排上（同一步没有被重排给第二个人）', JSON.stringify(b8.msgs.map((m) => m.head)))
check(
  auto._debug().takeovers.some(([slug, v]) => String(slug) === '换人抢章' && v.agentId === b8.id && v.from === a8.id),
  '§3 这次换人被**记住了**（不是丢了，也不是当场硬来）',
  JSON.stringify(auto._debug().takeovers),
)
check(autoOnDisk(book8.dir).sessionId !== b8.id, '§3 sessionId 没有提前改成 B（"这本书归谁"要等真的接手才写）', `sessionId=${autoOnDisk(book8.dir).sessionId}`)
check(st8 && st8.agentId === a8.id, '§3 面板照实说：现在推这本书的还是 A（不是假装已经换人了）', JSON.stringify(st8 && { bound: st8.bound, agentId: st8.agentId, phase: st8.phase }))

// 老的那一轮写完了：第 1 章落盘（final + 字数），然后 agent 回到 idle。
// 这两件事在真实宿主里的顺序是 write 在前面、idle 在后面——顺序很重要，
// 因为"下一步是第 2 章"这个判断靠的是磁盘上的章卡状态。
{
  const novelFile = path.join(book8.dir, 'novel.json')
  const raw = JSON.parse(realReadFileSync(novelFile, 'utf8'))
  const c1 = raw.chapters.find((c) => Number(c.no) === 1)
  c1.status = 'final'
  c1.words = 2100
  realWriteFileSync(novelFile, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
}
a8.status = 'idle'
fire('agent/status', { agent: a8, status: 'idle' })

check(b8.msgs.length === 1, '§3 A 收尾之后，换人才落地：B 排上了正好一步', JSON.stringify(b8.msgs.map((m) => m.head)))
check(
  b8.msgs.length === 1 && /写正文/.test(String(b8.msgs[0].head)) && /第 2 章/.test(String(b8.msgs[0].head)),
  '§3 而且那一步是**下一步**（第 2 章），不是刚写完的第 1 章',
  b8.msgs.length ? b8.msgs[0].head : '(一条都没排)',
)
check(
  b8.msgs.length === 1 && !/第 1 章/.test(String(b8.msgs[0].head)),
  '§3 里面根本没有"第 1 章"三个字（同一步没有被排两次）',
  b8.msgs.length ? b8.msgs[0].head : '',
)
check(a8.msgs.length === 1, '§3 旧会话没有被再排一步（它那一轮已经算跑过了）', JSON.stringify(a8.msgs.map((m) => m.head)))
check(
  !auto._debug().books.some(([id, slug]) => slug === '换人抢章' && id === a8.id),
  '§3 绑定换成了 B（A 的绑定被摘掉，agentForSlug 不会再返回它）',
  JSON.stringify(auto._debug().books),
)
check(autoOnDisk(book8.dir).sessionId === b8.id, '§3 接手之后才把 sessionId 写成 B（推迟的事补上了）', `sessionId=${autoOnDisk(book8.dir).sessionId}`)
check(
  !auto._debug().takeovers.some(([slug]) => String(slug) === '换人抢章'),
  '§3 排队的那一条已经落定（不会在每一次 idle 上重复接管）',
  JSON.stringify(auto._debug().takeovers),
)
check(
  realExistsSync(ownerFile(book8.dir)) && ownerOnDisk(book8.dir).session === b8.id,
  '§3 租约交到了 B 手上（接管之后互斥没有空窗）',
  realExistsSync(ownerFile(book8.dir)) ? ownerOnDisk(book8.dir).session : '(没有)',
)

// ===========================================================================
// §4  A7：心跳读 `_auto.json` 失败不许放掉活租约
//
// 复现路径（修之前）：`readAuto` 自己吞异常返回 `enabled:false`，心跳看到"关了"就放手，
// 一次瞬时 EBUSY 就让另一个会话 claim 立刻成功——两个会话各推一步。
// 修法有三件事要同时成立，所以这一节逐条钉：租约留着、心跳照打、盘上一个字节不改；
// 再加一条反向的：连着 N 拍都读不出来必须判定放手（否则就是"永不放手"那种死法）。
// ===========================================================================
section('[§4] A7 心跳读失败 = "不知道"，不是"开关关了"：租约留着、心跳照打、盘上不写')

const book7 = createProject(config, { title: '心跳读失败' })
writeAuto(book7.dir, { enabled: true, done: 0, maxChapters: 9 })
const a7 = makeAgent('session-beating')
live.set(a7.id, a7)
auto.noteBook(a7.id, '心跳读失败')
fire('agent/status', { agent: a7, status: 'idle' })
check(
  realExistsSync(ownerFile(book7.dir)) && ownerOnDisk(book7.dir).session === a7.id,
  '§4 夹具自检：租约在会话 A 名下',
  realExistsSync(ownerFile(book7.dir)) ? ownerOnDisk(book7.dir).session : '(没有租约文件)',
)
const autoBytesBefore7 = realReadFileSync(autoFile(book7.dir), 'utf8')
const beatBefore7 = ownerOnDisk(book7.dir).beat
waitMs(20) // beat 是毫秒时间戳：同毫秒里读不出"有没有打新的一拍"

// —— 第一拍：读失败（EBUSY），其余一切照常 ——
faultOn(autoFile(book7.dir))
let faultHit7 = false
try {
  // 同上：必须是**被替换过**的那个函数，否则这条自检什么也没验证。
  // （auto.js 里 `import fs from 'node:fs'` 拿到的 default 就是同一个 exports 对象，
  //  所以这里换掉的正是模块里那次调用。）
  fs.readFileSync(autoFile(book7.dir), 'utf8')
} catch (error) {
  faultHit7 = String(error && error.code) === 'EBUSY'
}
check(faultHit7, '§4 夹具自检：故障真的抛了 EBUSY', '')

auto._tick()
const beatAfter7 = realExistsSync(ownerFile(book7.dir)) ? ownerOnDisk(book7.dir).beat : 0
check(realExistsSync(ownerFile(book7.dir)), '§4 一次读失败之后租约文件还在（这就是 A7 的核心）', '')
check(
  realExistsSync(ownerFile(book7.dir)) && ownerOnDisk(book7.dir).session === a7.id,
  '§4 而且里面写的还是 A（不是被改写成了别人）',
  realExistsSync(ownerFile(book7.dir)) ? ownerOnDisk(book7.dir).session : '(没有)',
)
check(
  auto._debug().leases.some(([dir, sid]) => path.resolve(dir) === path.resolve(book7.dir) && sid === a7.id),
  '§4 心跳名单里也还留着（下一拍还会续租）',
  JSON.stringify(auto._debug().leases),
)
check(beatAfter7 > beatBefore7, '§4 这一拍心跳真的打出去了（租约照续，不是"留着但不续"）', `beat ${beatBefore7} → ${beatAfter7}`)
check(
  realReadFileSync(autoFile(book7.dir), 'utf8') === autoBytesBefore7,
  '§4 `_auto.json` 一个字节都没变（一次读失败没有资格改写任何文件）',
  '',
)
check(autoWriteError(book7.dir) === '', '§4 也没留下 writeError（这条路径不该写盘）', JSON.stringify(autoWriteError(book7.dir)))
check(
  auto._debug().readFails.some(([dir, n]) => path.resolve(dir) === path.resolve(book7.dir) && n === 1),
  '§4 记了一次失败（连续几拍要有地方数）',
  JSON.stringify(auto._debug().readFails),
)
const steal7 = auto._lease.claim(book7.dir, 'session-another-window')
check(
  steal7.ok === false && steal7.how === 'held',
  '§4 另一个窗口此刻抢不到（修之前这里会 ok:true，于是两边各推一步）',
  JSON.stringify(steal7),
)

// —— 读得回来一次：计数必须归零（"连续"才有意义） ——
faultOff()
auto._tick()
check(
  !auto._debug().readFails.some(([dir]) => path.resolve(dir) === path.resolve(book7.dir)),
  '§4 中间成功读到一拍，失败计数归零',
  JSON.stringify(auto._debug().readFails),
)
check(realExistsSync(ownerFile(book7.dir)), '§4 开关还开着的时候，租约当然还在', '')

// —— 连续 N-1 拍失败：仍然不许放手（这是"连续"两个字的判据） ——
faultOn(autoFile(book7.dir))
let keptAll = true
for (let i = 1; i < LEASE_READ_FAIL_LIMIT; i++) {
  auto._tick()
  if (!realExistsSync(ownerFile(book7.dir))) keptAll = false
}
check(
  keptAll,
  `§4 连续 ${LEASE_READ_FAIL_LIMIT - 1} 拍读不出来，租约一拍照样留着（一次抖动不能让出地板）`,
  JSON.stringify(auto._debug().readFails),
)
check(
  auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(book7.dir)),
  `§4 心跳名单也一直在（上限是 ${LEASE_READ_FAIL_LIMIT} 拍，不是 1 拍）`,
  JSON.stringify(auto._debug().leases),
)

// —— 第 N 拍：判定放手。留着不放是另一种死法（谁也抢不到，直到进程退出） ——
auto._tick()
faultOff()
check(
  !realExistsSync(ownerFile(book7.dir)),
  `§4 连着 ${LEASE_READ_FAIL_LIMIT} 拍都读不出来 → 判定放手（租约不能变成永久挡板）`,
  JSON.stringify(auto._debug().readFails),
)
check(
  !auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(book7.dir)),
  '§4 也从心跳名单里摘掉了（不会再续一条没人认的租约）',
  JSON.stringify(auto._debug().leases),
)
const retake7 = auto._lease.claim(book7.dir, 'session-another-window')
check(retake7.ok === true, '§4 放手之后别人抢得进来（这一条防的是"永远抢不到"）', JSON.stringify(retake7))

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
process.exit(0)
