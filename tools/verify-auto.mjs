#!/usr/bin/env node
/**
 * 自动推进回归：重启误关开关、租约的未来偏移、抢锁预算、坏租约语义。
 *
 * 这四条都是"用户什么都没做错、开关自己不对了"的形状，而且一个错都不报：
 *
 *   ① 重启后误关开关（最贵的一条）。`bookOf`（会话 → 书名）是进程内的 Map，DSH 一重启
 *      就空了；而 `dirFor` 的第③级退化是拿 `_auto.json` 里的 sessionId 反查目录——
 *      会话 id 是持久的，`_auto.json` 里还写着它，于是重启后**任何一次 idle** 都能
 *      "定位"到一本完好的书：dir 查得出来、enabled 亮着，当场关掉，理由写的是
 *      "这本书现在读不出来了"。书一点问题都没有，用户只会看到绿点自己灭了。
 *      判据：idle 之后 enabled 必须还是 true、lastError 必须还是空、`_auto.json`
 *      必须一个字节都没变、租约文件也不该被创建（那一轮在绑定那一关就退出了）。
 *
 *   ② `beat` 落在未来 = 永久有效。`now - beat < LEASE_MS` 在 beat 未来时差值是负数，
 *      恒真。实测把 beat 写成未来一小时，另一个窗口被挡了 3690 秒（设计上最多 90 秒）。
 *      判据两头都要：未来一小时必须能被接管；未来 10 秒必须**仍然**算活着——
 *      后者是原来那条注释的本意（小幅回拨不该让两个窗口同时动手），别一起改死。
 *
 *   ③ `claimLease` 忘了传抢锁预算，锁被占着时用的是 `writeAuto` 那个默认值 1500 毫秒，
 *      而它跑在宿主主线程的 idle 回调里，同步 sleep，实打实卡 1.5 秒。
 *      判据：耗时明显小于 1500，但**仍然等满一个预算**（不是 0——预算 0 会把"对面
 *      正在写"变成更多 busy，而 busy 会让这一轮不排）。
 *
 *   ④ 坏租约文件的语义。注释原来写"按过期规则等一等，过期了才接管"，代码一直是立刻接管。
 *      现在两边统一到"立刻接管 + 顺手重写"，这条盯住它，并要求 `leaseInfo` 的 bad
 *      能把这件事说出来（面板上得有人能看见，而不是悄悄好了）。
 *
 * 写法与 tools/verify-store.mjs 一致：自己起临时目录、直接 import lib 里的函数、
 * 最后打印"通过 N / 失败 0"。但**不经过 lib/index.js**——这里验的是 auto.js 自己，
 * 直接 import 它就不会因为别人正在改工具层而红。
 *
 * 全程同步：`installAutoDriver` 会 `setImmediate` 一次 resumePending（重启恢复），
 * 而那件事是异步的、一次只接一本、中间还有 15 秒冷却。测试必须在它跑起来之前就把
 * idle 事件打出去——**那正是①真实发生的时机**（agent/created 触发恢复之后、
 * promise 结算之前，宿主已经把 agent 置成 idle 了）。
 *
 * 单独可跑：node tools/verify-auto.mjs（失败 exit 1）。
 * 书库落在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProject, scanIndex } from '../lib/store.js'
import { autoFile, installAutoDriver, LEASE_BEAT_MS, ownerFile, readAuto, writeAuto } from '../lib/auto.js'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-auto-${Date.now().toString(36)}`)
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

const config = { root: tmpRoot }

// ---------------------------------------------------------------------------
// 假宿主。只需要驱动用到的那三样：事件、agents 句柄、日志。
//
// `get` 有、`list` 空，是**故意**的——两个时机各自只要一样东西：
//   · `get` 决定"绑着的那个 agent 还活着吗"（agentForSlug 用它摘掉死绑定）。②要它活着，
//     否则一次恢复扫描就会把 noteBook 刚写下的绑定当成死人的清掉，②就测不到；
//   · `list` 空 = 开机那一刻侧栏里还没有会话列出来，这正是①的时机；顺带让恢复流程
//     捡不到人，整份脚本因此没有后台动作（resumePending 是异步的，这里全同步跑完）。
// 真实 DSH 里两者当然是一致的，分开只是为了让两个时机能钉在同一份夹具上。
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

function fire(name, payload) {
  for (const fn of handlers.get(name) || []) fn(payload)
}

/**
 * 复刻 `dirFor` 的第③级退化：拿会话 id 去 `_auto.json` 里反查目录。
 *
 * 存在的唯一理由是**夹具自检**——旧代码就是靠这一级"定位"到一本好书的。如果这里
 * 查不到东西，下面那条"开关必须还是开的"就证明不了任何事（旧代码也不会关它）。
 */
function sessionIdLookup(sessionId) {
  let index = []
  try {
    index = scanIndex(config) || []
  } catch {
    return null
  }
  for (const e of index) {
    if (e.broken) continue
    let auto = null
    try {
      auto = readAuto(e.dir)
    } catch {
      continue
    }
    if (auto && auto.sessionId === sessionId) return { dir: e.dir, enabled: auto.enabled }
  }
  return null
}

// ---------------------------------------------------------------------------
// ① 重启之后：bookOf 是空的（新进程），任何一次 idle 都不许关开关
//
// 夹具照着重启后的真实状态造：书好好的、开关开着、`_auto.json` 里 sessionId 写着
// 这个会话（会话 id 跨重启不变，这正是陷阱的来源），而驱动的 bookOf 是空的。
// ---------------------------------------------------------------------------
console.log('\n[①] 重启后误关：bookOf 空 + `_auto.json` 里有 sessionId')

const bookRestart = createProject(config, { title: '重启误关' })
const agentRestart = {
  id: 'session-restart-00a1',
  status: 'idle',
  followup() {
    throw new Error('①这一轮不该排任何消息（开关该保持不动）')
  },
}
writeAuto(bookRestart.dir, {
  enabled: true,
  done: 1,
  maxChapters: 3,
  sessionId: agentRestart.id,
  lastAt: '2026-01-01T00:00:00.000Z',
})

// 夹具自检：陷阱是张开的（旧代码走 dirFor 第③级就能拿到目录 + enabled:true）。
const trap = sessionIdLookup(agentRestart.id)
check(
  Boolean(trap && trap.dir === bookRestart.dir && trap.enabled === true),
  '夹具自检：拿 sessionId 反查能找到这本书，且 enabled 亮着（旧代码就是这么中招的）',
  JSON.stringify(trap),
)

const auto = installAutoDriver(ctx, config)
const autoTextBefore = fs.readFileSync(autoFile(bookRestart.dir), 'utf8')

// 装驱动之后**同步**打一个 idle：resumePending 还在 setImmediate 里排着队，
// bookOf 是空的——这正是①的时机。
fire('agent/status', { agent: agentRestart, status: 'idle' })

const afterRestart = readAuto(bookRestart.dir)
check(afterRestart.enabled === true, '① 开关还是开的（没有被这一次 idle 关掉）', `enabled=${afterRestart.enabled}`)
check(afterRestart.lastError === '', '① lastError 没被写成"读不出来"', afterRestart.lastError)
check(
  fs.readFileSync(autoFile(bookRestart.dir), 'utf8') === autoTextBefore,
  '① `_auto.json` 一个字节都没变（那一轮什么都没写）',
  '',
)
check(!fs.existsSync(ownerFile(bookRestart.dir)), '① 也没有写租约（在"还没绑定"那一关就退出了）', '')

const rtRestart = (auto._debug().runtime.find(([id]) => id === agentRestart.id) || [])[1]
check(Boolean(rtRestart), '① 这一下真的进了 drive()（运行时状态里有它）', JSON.stringify(auto._debug().runtime))
check(Boolean(rtRestart) && rtRestart.queued === '' && !rtRestart.queuedAt, '① 也没有排任何消息（queued / queuedAt 都是初始值）', rtRestart && `${rtRestart.queued} / ${rtRestart.queuedAt}`)

// ---------------------------------------------------------------------------
// ② 真坏了：bookOf 里有 slug、novel.json 读不出来 → 开关要关掉，理由要提"读不出来"
//
// 绑定用的是工具那条真路（noteBook），因为"用户刚在这个对话里碰过这本书"就是这个形状。
// 然后再把 novel.json 改坏：目录被改名/被手改坏之后 resolveProject 会抛，而 `_auto.json`
// 里的 enabled 还亮着，于是每次 idle 都只是静默返回一句理由——这是①之外另一种静默卡死，
// 区别是这一次书是真的坏了，开关**应该**关掉。
// ---------------------------------------------------------------------------
console.log('\n[②] 真坏：slug 有、novel.json 坏了 → 开关关掉 + lastError 说清理由')

const bookBroken = createProject(config, { title: '真坏了的书' })
const agentBroken = {
  id: 'session-broken-00b2',
  status: 'idle',
  followup() {
    throw new Error('②这一轮不该排任何消息（书读不出来）')
  },
}
// 开关必须是**真开着**的：`readAuto` 在文件缺省时给的就是 enabled:false，不先写这一份的话，
// 下面那条"开关被关掉了"会白白通过，而 shutdown 一次都没跑过。
writeAuto(bookBroken.dir, { enabled: true, done: 0, maxChapters: 3 })
live.set(agentBroken.id, agentBroken)
auto.noteBook(agentBroken.id, '真坏了的书')
check(readAuto(bookBroken.dir).enabled === true, '② 夹具自检：开关一开始是开着的', '')
const brokenBound = (auto._debug().books.find(([id]) => id === agentBroken.id) || [])[1]
check(Boolean(brokenBound), '② 夹具自检：这个会话已经绑到书上了（bookOf 里有 slug）', JSON.stringify(auto._debug().books))

fs.writeFileSync(path.join(bookBroken.dir, 'novel.json'), '{ 这一份被手改坏了，少了括号', 'utf8')
fire('agent/status', { agent: agentBroken, status: 'idle' })

const afterBroken = readAuto(bookBroken.dir)
check(afterBroken.enabled === false, '② 开关被关掉了（书真的解析不出来）', `enabled=${afterBroken.enabled}`)
check(/读不出来/.test(afterBroken.lastError), '② lastError 提了"读不出来"（面板上看得见为什么停）', afterBroken.lastError)
check(Boolean(afterBroken.lastAt), '② 顺手记了停下来的时间', afterBroken.lastAt)

// ---------------------------------------------------------------------------
// ③ 租约：beat 落在未来一小时 → 必须能被接管
//
// pid 写 0（= 判不了死活的旧记录）是为了把判据**隔离到时间那一项**上：
// pid 活着的时候 claimLease 本来就会回 held，那样就分不清是时间判对了还是运气。
// ---------------------------------------------------------------------------
console.log('\n[③] 租约 beat 在未来一小时 → 不是永久有效，另一个会话要能接管')

const dirFuture = createProject(config, { title: '租约未来' }).dir
const hourAhead = Date.now() + 60 * 60 * 1000
fs.writeFileSync(
  ownerFile(dirFuture),
  `${JSON.stringify({ session: 'another-window-aa11', pid: 0, at: Date.now(), beat: hourAhead })}\n`,
  'utf8',
)

const infoFuture = auto._lease.info(dirFuture)
check(infoFuture.session === 'another-window-aa11', '③ 面板读得出这条租约是谁的', infoFuture.session)
check(infoFuture.live === false, '③ 未来一小时的 beat 不算活着（不会再挡一个完整的过期周期）', `live=${infoFuture.live}`)
check(infoFuture.ageMs < 0, '③ leaseInfo 不隐瞒：ageMs 是负的（真实偏移，不是被抹成 0）', `ageMs=${infoFuture.ageMs}`)

const t3 = Date.now()
const took = auto._lease.claim(dirFuture, 'verify-session-mine')
const ms3 = Date.now() - t3
check(took.ok === true, '③ 另一个会话抢到了（旧代码这里会回 held，实测被挡 3690 秒）', JSON.stringify(took))
check(took.how === 'took-over', '③ 是"接管别人的"，不是"从来没人写过"', String(took.how))
check(ms3 < 1000, '③ 接管只用一下，不是等满一个过期周期', `${ms3}ms`)
check(auto._lease.info(dirFuture).session === 'verify-session-mine', '③ 盘上已经换成了我的记录', auto._lease.info(dirFuture).session)

// ---------------------------------------------------------------------------
// ④ 小幅回拨：beat 在未来 10 秒 → 仍然算活着（保住原意图）
//
// 这条和③是一对。只把③修成"未来一律判死"会毁掉原注释的意图：系统时间被往回调
// 十几秒时，两个窗口会同时判对方过期、一起动手，正好是这层租约要防的事。
// ---------------------------------------------------------------------------
console.log('\n[④] 小幅回拨：beat 在未来 10 秒 → 仍然算活着，抢不走')

const dirTiny = createProject(config, { title: '租约小回拨' }).dir
fs.writeFileSync(
  ownerFile(dirTiny),
  `${JSON.stringify({ session: 'another-window-bb33', pid: 0, at: Date.now(), beat: Date.now() + 10 * 1000 })}\n`,
  'utf8',
)
const infoTiny = auto._lease.info(dirTiny)
check(infoTiny.live === true, '④ 未来 10 秒的 beat 仍然算活着（小幅回拨不算异常）', `live=${infoTiny.live}`)
check(infoTiny.ageMs < 0, '④ 但 ageMs 照样是负的（看得出来它超前了 10 秒）', `ageMs=${infoTiny.ageMs}`)

const heldTiny = auto._lease.claim(dirTiny, 'verify-session-mine')
check(heldTiny.ok === false && heldTiny.how === 'held', '④ 另一个窗口抢不走（两个窗口不会同时动手）', JSON.stringify(heldTiny))
check(/另一个窗口/.test(String(heldTiny.why)), '④ 理由说的是"在另一个窗口手上"', heldTiny.why)
check(auto._lease.info(dirTiny).session === 'another-window-bb33', '④ 盘上那条记录没被改写', auto._lease.info(dirTiny).session)

// ---------------------------------------------------------------------------
// ④b 容忍上限**正好是一拍心跳**：超出一拍判死，一拍之内算活着
//
// ③ 和 ④ 只钉住了两端（未来一小时 / 未来 10 秒），中间那条线钉不住：把
// LEASE_FUTURE_MS 从 30 秒改成 90 秒，这两条都还是绿的（实测过）。而 30 → 90
// 意味着一条被手改坏/时钟跳过的租约能多挡一个完整的过期周期。
// 所以按模块自己导出的拍长取两个点，钉住"上限 = 一拍"这条关系本身，而不是写死数字。
// ---------------------------------------------------------------------------
console.log(`\n[④b] 容忍上限是一拍心跳（${LEASE_BEAT_MS / 1000} 秒）：超出一拍判死，一拍之内算活着`)

const dirPastBeat = createProject(config, { title: '超出一拍' }).dir
fs.writeFileSync(
  ownerFile(dirPastBeat),
  `${JSON.stringify({ session: 'another-window-cc44', pid: 0, at: Date.now(), beat: Date.now() + LEASE_BEAT_MS + 10 * 1000 })}\n`,
  'utf8',
)
const infoPastBeat = auto._lease.info(dirPastBeat)
check(
  infoPastBeat.live === false,
  '④b 超出整整一拍心跳的未来偏移 → 判死（上限从 30 改成 90 秒会让这条红）',
  `live=${infoPastBeat.live} ageMs=${infoPastBeat.ageMs} 拍长=${LEASE_BEAT_MS}ms`,
)

const dirWithinBeat = createProject(config, { title: '一拍之内' }).dir
fs.writeFileSync(
  ownerFile(dirWithinBeat),
  `${JSON.stringify({ session: 'another-window-ee55', pid: 0, at: Date.now(), beat: Date.now() + Math.round(LEASE_BEAT_MS * 0.6) })}\n`,
  'utf8',
)
const infoWithinBeat = auto._lease.info(dirWithinBeat)
check(
  infoWithinBeat.live === true,
  '④b 一拍之内的未来偏移（0.6 拍）→ 仍然算活着（上限压到 10 秒会让这条红）',
  `live=${infoWithinBeat.live} ageMs=${infoWithinBeat.ageMs} 拍长=${LEASE_BEAT_MS}ms`,
)

// ---------------------------------------------------------------------------
// ⑤ claimLease 的抢锁预算：锁被占着时不许在主线程上同步卡 1.5 秒
//
// 手上只有一把别人刚建的锁（mtime 是现在，所以不会被判僵死），没有租约记录：
// claimLease 必然进临界区、必然抢不到。这就是 drive 挂在 idle 上时最坏的那一下。
// ---------------------------------------------------------------------------
console.log('\n[⑤] 抢锁预算：锁被占着时，claimLease 明显快于 1500 毫秒')

const dirLock = createProject(config, { title: '抢锁预算' }).dir
const lockFile = `${ownerFile(dirLock)}.lock`
fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')

const t5 = Date.now()
const busy = auto._lease.claim(dirLock, 'verify-session-mine')
const ms5 = Date.now() - t5
check(busy.ok === false && busy.how === 'busy', '⑤ 抢不到锁 → busy（这一轮不排，交给下一次 idle）', JSON.stringify(busy))
check(ms5 < 900, '⑤ 耗时明显小于 1500 毫秒（这就是宿主主线程被卡的量）', `${ms5}ms`)
check(ms5 >= 200, '⑤ 但仍然等满了一个预算（不是 0：预算 0 会把"对面正在写"变成更多 busy）', `${ms5}ms`)
check(/等一下再试/.test(String(busy.why)), '⑤ busy 的理由文案还成立', busy.why)
check(!fs.existsSync(ownerFile(dirLock)), '⑤ busy 时没有写租约（也没留下半个文件）', '')
fs.rmSync(lockFile, { force: true })

// ---------------------------------------------------------------------------
// ⑥ 坏租约文件：按无主**立刻**接管，并顺手重写
//
// 这是任务里那一处"二选一"选中的 (b)（见 readOwner 的注释：我们的写入是 tmp+rename，
// 读的人看不到半截 JSON，所以坏文件不可能是"有人正在写"，只能是手改/损坏/外来写的）。
// 三处说法必须一致：readOwner 的注释、claimLease 的行为、leaseInfo 的 bad 字段。
// ---------------------------------------------------------------------------
console.log('\n[⑥] 坏租约文件：leaseInfo 说得出，claimLease 立刻接管并重写')

const dirBad = createProject(config, { title: '坏租约' }).dir
fs.writeFileSync(ownerFile(dirBad), '{ 这不是 JSON，只写了一半', 'utf8')
const badInfo = auto._lease.info(dirBad)
check(badInfo.bad !== '', '⑥ leaseInfo 把"文件坏了"报出来了（不是悄悄当没有）', badInfo.bad)
check(badInfo.session === '' && badInfo.live === false, '⑥ 坏文件当无主：没有主人、也不活着', JSON.stringify(badInfo))

const t6 = Date.now()
const repaired = auto._lease.claim(dirBad, 'verify-session-mine')
const ms6 = Date.now() - t6
check(repaired.ok === true, '⑥ 立刻接管（不是按 mtime 白等 90 秒）', JSON.stringify(repaired))
check(repaired.how === 'repaired', '⑥ how 是 repaired（和 new / took-over 分得开，回执才说得出是哪种接管）', String(repaired.how))
check(/租约文件/.test(String(repaired.why)), '⑥ 理由里说清了是租约文件坏了', repaired.why)
check(ms6 < 1000, '⑥ 接管只用一下', `${ms6}ms`)
const afterBad = auto._lease.info(dirBad)
check(afterBad.bad === '' && afterBad.session === 'verify-session-mine', '⑥ 重写之后文件合法了，bad 清空', JSON.stringify(afterBad))
// 盘上那份真的能解析了才算"修好"。JSON.parse 放在 try 里：这一步要是抛，
// 那是判据没通过，不该让整份验证崩在中间（后面的⑦还没跑）。
let diskOk = false
try {
  diskOk = Boolean(JSON.parse(fs.readFileSync(ownerFile(dirBad), 'utf8')).session)
} catch {
  diskOk = false
}
check(diskOk, '⑥ 盘上那份是真 JSON 了（顺手修好）', '')

// ---------------------------------------------------------------------------
// ⑦ leaseInfo 的年龄带符号：同一个字段，未来是负的、正常是正的
//
// 以前 `Math.max(0, ...)` 把未来偏移抹成 0，面板上看就是"刚刚动过"——一条永远不会
// 过期的租约在界面上是最健康的那一种。这条钉住符号本身。
// ---------------------------------------------------------------------------
console.log('\n[⑦] leaseInfo 的 ageMs：未来是负的、正常是正的，不抹平')

// 自己一本，不借 ③ 那本：③ 一旦失败（leaseLive 改坏、接管没成），dirFuture 上留着的
// 就是那条"beat 在未来一小时"的记录，⑦ 会跟着红——红了，但红的不是它守的东西。
const dirMine = createProject(config, { title: '租约正常' }).dir
auto._lease.claim(dirMine, 'verify-session-mine')
const infoMine = auto._lease.info(dirMine)
check(infoMine.ageMs >= 0 && infoMine.ageMs < 5000, '⑦ 正常记录：ageMs 是一个小小的正数', `ageMs=${infoMine.ageMs}`)
check(infoMine.live === true, '⑦ 正常记录：live 是 true', `live=${infoMine.live}`)
// 同样自己一本：④ 一旦判错（把"未来 10 秒"当过期），它会去抢 dirTiny，那条记录就被
// 换成我的了，⑦ 跟着红——红的是 ④ 的账。这里只需要盘上有一条"beat 在未来"的记录。
const dirAhead = createProject(config, { title: '租约超前' }).dir
fs.writeFileSync(
  ownerFile(dirAhead),
  `${JSON.stringify({ session: 'another-window-ff66', pid: 0, at: Date.now(), beat: Date.now() + 10 * 1000 })}\n`,
  'utf8',
)
const infoAhead = auto._lease.info(dirAhead)
check(infoAhead.ageMs < 0, '⑦ 未来记录：ageMs 是负的（不再被 Math.max 抹成 0）', `ageMs=${infoAhead.ageMs}`)

// ---------------------------------------------------------------------------
// ⑧ 会话没了，它手上的租约必须跟着放手
//
// 这是修 ① 时**顺手会踩到**的一个坑，值得单独钉住：租约靠心跳续命，而心跳只看
// `_auto.json` 的开关，**不看人还在不在**。于是一个已经关掉的会话，只要开关还亮着，
// 本进程的定时器就会替它一直续租——别的窗口把开关重新打开时，会被一个谁也放不掉的
// 活租约挡到本进程退出为止。这不是"等 90 秒"，是"永远"。
//
// 以前这件事是靠 ① 那次误判的 shutdown 顺手完成的（它把 enabled 写成 false，
// 心跳于是走"开关关了"那条分支放手）。所以修 ① 的时候，如果不显式补上放手这一步，
// 等于把一个隐藏的副作用连着 bug 一起删掉，而症状要从"误关开关"变成"永远抢不到"。
// ---------------------------------------------------------------------------
console.log('\n[⑧] 会话关掉之后，它手上的租约要跟着放手（否则本进程替死人续租到天荒地老）')

const bookOrphan = createProject(config, { title: '孤儿租约' })
const agentOrphan = {
  id: 'session-orphan-dd55',
  status: 'idle',
  followup() {
    // 排上了就行，这一轮要的是"我拿到了租约"，不是正文
  },
}
writeAuto(bookOrphan.dir, { enabled: true, done: 0, maxChapters: 9 })
live.set(agentOrphan.id, agentOrphan)
auto.noteBook(agentOrphan.id, '孤儿租约')
fire('agent/status', { agent: agentOrphan, status: 'idle' })

check(
  auto._lease.info(bookOrphan.dir).session === agentOrphan.id,
  '⑧ 夹具自检：这个会话真的把租约拿到手了（不然下面那条什么也证明不了）',
  JSON.stringify(auto._lease.info(bookOrphan.dir)),
)
check(
  auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(bookOrphan.dir)),
  '⑧ 夹具自检：租约记在心跳名单里（会被一直续着）',
  JSON.stringify(auto._debug().leases),
)

// 会话没了：这才是"用户关掉那个对话"的样子。开关还亮着、`_auto.json` 一个字节不动。
live.delete(agentOrphan.id)
check(readAuto(bookOrphan.dir).enabled === true, '⑧ 夹具自检：开关仍然亮着（心跳会继续续租，如果没人放手）', '')

// 面板每 3 秒轮询一次 stateOf，它内部会调 agentForSlug —— 死绑定就是在那里被清掉的。
auto.stateOf('孤儿租约')

check(
  auto._lease.info(bookOrphan.dir).session === '',
  '⑧ 租约已经放掉了（盘上那份也没了）——别的窗口现在抢得进来',
  JSON.stringify(auto._lease.info(bookOrphan.dir)),
)
check(
  !auto._debug().leases.some(([dir]) => path.resolve(dir) === path.resolve(bookOrphan.dir)),
  '⑧ 也没留在心跳名单里（不会再替一个不存在的会话续租）',
  JSON.stringify(auto._debug().leases),
)
check(
  !auto._debug().books.some(([id]) => id === agentOrphan.id),
  '⑧ 死绑定也从 bookOf 里摘掉了',
  JSON.stringify(auto._debug().books),
)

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
