/**
 * 自动推进：顶栏那个开关打开之后，它自己一章一章往下写。
 *
 * 为什么这个东西要放在插件里，而不是让用户每章喊一次"继续"：
 * 写一部长篇的动作序列是固定的——拿上下文包、写、落盘、记台账、体检、修 bad。
 * 固定序列就该由代码驱动，人不该在中间当传声筒。人只在两件事上真正需要出现：
 * 决定要不要继续（那个开关），和读成品。
 *
 * ## 它怎么驱动模型
 *
 * 插件不能直接调模型，但宿主给了 `Agent.followup(message)`：排一条普通的下一轮
 * 用户消息并唤醒驱动。所以这里的做法是——每一轮排一条"照做就行"的指令，
 * 模型跑完这一轮、agent 回到 idle，我们再排下一条。链条靠 `agent/status` 事件接起来。
 *
 * ## 为什么到处是刹车
 *
 * 自动跑起来最贵的错误是"没人在看，它跑了八十章"。所以：
 *   - 有硬上限（maxChapters，默认 3），到顶自动关；
 *   - 人只要在对话里插一句话，立刻暂停（工具调用不算——那是自动流程自己的动作）；
 *   - turn 因为 max-tokens 或中断结束，立刻停；
 *   - 书里没有待写章了，停；
 *   - 插件卸载、agent 销毁，停。
 * 这些刹车都是"宁可多停一次"，因为多停的成本是点一下开关，少停的成本是钱和一夜。
 *
 * ## 状态存在哪
 *
 * 书目录下的 `_auto.json`。不进 novel.json——那是创作数据（章卡/台账/伏笔），
 * 而这是运行态：谁在看这本书、跑到第几轮。混在一起以后导出、备份、复制书都会带上
 * 一份别人的自动计数。
 *
 * ## 两个进程同时开同一本书
 *
 * `_auto.json` 是**跨进程**可写的：两个 DSH 窗口、或者重启时旧进程还没退干净，都会真的
 * 同时写它。所以它不是"读完改一改写回去"，而是独占锁 + 原子替换（见 writeAuto 上面那段）。
 * 同一个理由还带来两条规矩：清开关不能依赖"这本书还能被解析出来"（dirFor），
 * 而查状态不该为了拿三个字段把整本 novel.json 解析一遍（locate）。
 *
 * 但"不丢计数"和"不重复写正文"是两件事。锁只保证 `_auto.json` 里那一份计数是串行的，
 * 它管不了"谁该排下一轮"——那件事以前只记在进程里的 `bookOf` 上（会话 → 书名的 Map），
 * 而两个窗口各有一份自己的 Map。于是两个窗口同时推同一本书时，两边都觉得自己是主人：
 * 各排一步、`done` 各加一次，**同一章被写两遍**。
 * 现在多一层跨进程租约（`_auto.owner.json`，见下面「跨进程租约」那一段）：只有拿着租约的
 * 那个会话能排下一轮，租约靠心跳续命，主人死了 90 秒后别人可以接管。
 */

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readProjectAt, resolveProject, scanIndex } from './store.js'
import { loadWorkspaces } from './workspaces.js'

/** 自动状态文件名。以 `_` 开头，和 syncMirrors 写的那些镜像区分开。 */
export const AUTO_FILE = '_auto.json'

/** 默认值。故意保守：默认 3 章，用户想跑更多自己调。 */
export const AUTO_DEFAULTS = Object.freeze({
  enabled: false,
  maxChapters: 3,
  done: 0,
  autoChapter: 0,
  stage: '',
  stageLabel: '',
  lastAt: '',
  lastError: '',
  // 这本书自己的对话。自动推进**自己开的那个会话**记在这里，下次就接回它；
  // 没有它的时候可以新开一个，而不是从用户的所有对话里挑一个（那个挑法迟早
  // 会把小说刷进他正在聊天的窗口）。
  sessionId: '',
  // 两个可选值：'auto' = 这个会话是插件自己建的；'' = 借用的是用户已有的对话。
  sessionKind: '',
  // 上次给新对话用的工作区。面板下次默认填它。
  cwd: '',
  // 上次新建时"挂到工作区"失败的原因。挂不上 = 侧栏看不见，得让人看到为什么。
  attachError: '',
})

const MAX_LIMIT = 50

export function autoFile(dir) {
  return path.join(dir, AUTO_FILE)
}

/**
 * 把一份 `_auto.json` 归一成白名单形状。读和写共用这一个函数。
 *
 * 为什么非要合并：以前 readAuto 里手写一份字段表、writeAuto 里再夹两条 clamp，
 * 两处各自演进的结果是——新加一个字段忘了搬，下一次"读完再写"就把它静默抹掉，
 * 而且抹掉的恰好是"下次接着上次那个对话"要用的 sessionId。写和读是同一份形状，
 * 就不存在两边对不上这回事。
 */
function normalizeAuto(src) {
  const s = src && typeof src === 'object' ? src : {}
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
  return {
    enabled: s.enabled === true,
    maxChapters: Math.max(1, Math.min(MAX_LIMIT, n(s.maxChapters, AUTO_DEFAULTS.maxChapters))),
    done: Math.max(0, n(s.done, 0)),
    autoChapter: Math.max(0, n(s.autoChapter, 0)),
    // 上一步做的是哪个阶段。UI 上要能说"它刚在拆细纲"，否则用户看到进度条在动却不知道动的是什么。
    stage: String(s.stage || ''),
    stageLabel: String(s.stageLabel || ''),
    lastAt: String(s.lastAt || ''),
    lastError: String(s.lastError || ''),
    // 这本书自己的对话（插件开的那个）。白名单里漏掉一个字段，
    // 下一次"读完再写"就会把它抹掉——"下次接着上次那个"永远接不上。
    sessionId: String(s.sessionId || ''),
    sessionKind: String(s.sessionKind || ''),
    cwd: String(s.cwd || ''),
    attachError: String(s.attachError || ''),
  }
}

/** 读自动状态。文件坏了就当没开——开关不能因为一个坏 JSON 把整本书卡住。 */
export function readAuto(dir) {
  return readAutoProbe(dir).auto
}

/**
 * 读 `_auto.json`，并把"这次到底读成了没有"一起交出去。
 *
 * 和 readAuto 的差别只有一条，但它是 A7 与 A10 两条缺陷的共同根源：**读失败不再等于默认值**。
 * 以前 readAuto 自己 catch 掉一切异常、返回 `enabled:false` 那份默认值，于是下游两处
 * 都把它当成了事实：
 *
 *   · 心跳（tickLeases）看到"关了"就放手 → 一次瞬时 EBUSY 就把**活租约**放掉，
 *     另一个会话 claim 立刻成功，两个会话各推一步，同一章被写两遍；
 *   · 最小 patch 的合并基线（writeAuto）拿它当基线 → 只 patch `{enabled:false}` 就把盘上的
 *     done / maxChapters / sessionId / cwd 一起抹成默认，而且 autoWriteError 还是空的。
 *
 * 两条事故的共同点是"不知道"被当成了"知道，而且知道的是默认值"。所以这里把四种情况分开，
 * 因为它们的正确处置完全不同：
 *
 *   ok:true,  missing:false, corrupt:false  —— 读到了，基线可信，照常合并。
 *   ok:true,  missing:true                  —— 文件根本不在（新书第一笔写就是这样）。
 *                                              **空基线是事实**，必须照常写：不写的话
 *                                              第一次点开关永远落不了盘。
 *   ok:true,  corrupt:true                  —— 字节拿到了、解析不出来。基线同样是空，
 *                                              但这不是"没读到"，而是"盘上那份已经废了"，
 *                                              写回去等于修复。（我们写它走的是 tmp+rename，
 *                                              半截 JSON 那种瞬间状态不存在，所以坏文件
 *                                              只可能是外力损坏/手改，没有可信字段可保。）
 *   ok:false                                —— 这一次**没读到**（EBUSY / EPERM / EACCES / EIO…）。
 *                                              盘上那份字节还在、内容未知，而它才是唯一可信的
 *                                              来源：既不能当"没开"处置，也不能拿默认值当基线写回。
 *
 * @returns {{auto: object, ok: boolean, missing: boolean, corrupt: boolean, code: string, error: string}}
 */
function readAutoProbe(dir) {
  const plain = { ok: true, missing: false, corrupt: false, code: '', error: '' }
  let text = ''
  try {
    text = fs.readFileSync(autoFile(dir), 'utf8')
  } catch (error) {
    const code = String((error && error.code) || '')
    const errorText = String((error && error.message) || error || '读不出来')
    // ENOENT：文件不在 = 这本书还没有自动状态。"空"在这里是**事实**，不是猜测。
    if (code === 'ENOENT') return { auto: normalizeAuto(null), ...plain, missing: true, code, error: errorText }
    // 其余：字节还在，只是这一次没拿到。这是"不知道"，不许当成"没开"。
    return { auto: normalizeAuto(null), ...plain, ok: false, code, error: errorText }
  }
  let raw = null
  try {
    raw = JSON.parse(text)
  } catch {
    // 废掉的那一份：没有可信字段可保，按"空基线 + 顺手修好"处理（见上面的分类）。
    return { auto: normalizeAuto(null), ...plain, corrupt: true, code: 'EBADJSON', error: '不是合法 JSON' }
  }
  return { auto: normalizeAuto(raw), ...plain }
}

/**
 * `_auto.json` 写失败的记录。
 *
 * 运行态写不进去不能挡住写作（这是刻意的），但也不能装没事——"开关亮着、重启之后
 * 它却当没开过"就是从这儿来的，用户完全没有任何线索。攒在这里由面板和 novel_auto
 * 的 status 带出去，至少能看到一句话：盘满了、目录只读、还是被杀毒锁住。
 */
const WRITE_FAIL = new Map()

export function autoWriteError(dir) {
  return WRITE_FAIL.get(path.resolve(String(dir || ''))) || ''
}

/**
 * 整本项目 + 按 novel.json 的 (mtime, size) 缓存。
 *
 * 面板状态里除了 slug/书名/目录，还有一份「接下来还要做哪些步」——那是 planStages(project)，
 * 它真的要完整项目（卷、章卡、人物、设定全在里面），省不掉。可 /auto 是 3 秒一次的轮询，
 * 自动推进一步才写一次 novel.json，中间那些轮次读到的都是同一份内容。
 * 所以按"文件没变过就不重新解析"来缓存：口径和 store 的索引缓存一致（mtime + size），
 * 书真被写过就一定重读。
 *
 * 上限存在的理由：书可以被复制出很多份，每份都是一份 596 KB 的解析结果，
 * 一个长会话里来回试十几本书就能把内存吃出一条曲线。
 */
const PROJECT_CACHE = new Map()
const PROJECT_CACHE_MAX = 16

function projectOf(dir) {
  const file = path.join(dir, 'novel.json')
  let st = { mtimeMs: 0, ctimeMs: 0, size: 0 }
  try {
    const s = fs.statSync(file)
    // ctime 也要比：saveProject 是"写 tmp 再 rename"，rename 只改 ctime、不改 mtime。
    // 只比 mtime + size 的话，"改了一个长度不变的状态字段"（draft → final 正好同字节数）
    // 有可能被当成没变化，于是面板继续显示上一版阶段清单。
    st = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, size: s.size }
  } catch {
    /* 文件不在了：下面 readProjectAt 会抛，调用方按"读不出这本书"处理 */
  }
  const hit = PROJECT_CACHE.get(dir)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs && hit.size === st.size) return hit.project
  const project = readProjectAt(dir)
  PROJECT_CACHE.set(dir, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, project })
  if (PROJECT_CACHE.size > PROJECT_CACHE_MAX) PROJECT_CACHE.delete(PROJECT_CACHE.keys().next().value)
  return project
}

/**
 * 定位一本书，只要目录。
 *
 * 为什么不直接用 resolveProject：它为了"选对书"必须把整本 novel.json 解析出来
 * （readProjectAt），而 buildState 是 /auto 轮询的出口——自动推进开着的时候面板 3 秒问一次，
 * 一本 596 KB 的书一小时要读掉 700 MiB，而其中真正被用到的只有 slug / 书名 / 目录
 * 这三个字段和一份 340 字节的 _auto.json。
 *
 * store 的 scanIndex 正好是"只要这三个字段"的那一层：它按 novel.json 的 (mtime, size)
 * 缓存，没变过的书连文件都不打开。而且坏掉的 novel.json 也会作为 broken 条目出现——
 * 那一条恰好是"书还在、文件坏了，但开关得能关掉"唯一能落地的路径。
 *
 * 匹配口径照抄 resolveProject 的前三步（slug 精确 > 目录名精确 > 书名精确），
 * 但**有意不做模糊匹配**：3 秒一次的轮询里挑错书的代价比多解析一遍大得多。
 * 三步都不中就退回 resolveProject —— 「书名少写后半截」那种调用仍然照旧。
 */
function locate(config, ref) {
  const want = String(ref || '').trim()
  let index = []
  try {
    index = scanIndex(config) || []
  } catch {
    return null
  }
  if (!want) {
    const live = index.filter((e) => !e.broken)
    // 只有一本书时允许不点名，和 resolveProject 同一口径（多本就必须说清是哪本）
    return live.length === 1 ? { dir: live[0].dir, slug: live[0].slug, title: live[0].title, broken: false } : null
  }
  const hit =
    index.find((e) => e.slug === want) || index.find((e) => e.dirSlug === want) || index.find((e) => e.title === want)
  if (hit) return { dir: hit.dir, slug: hit.slug, title: hit.title, broken: Boolean(hit.broken) }
  try {
    const item = resolveProject(config, want)
    return { dir: item.dir, slug: item.slug, title: item.project.title, broken: false }
  } catch {
    return null
  }
}

/**
 * 抢锁的几个数。
 *
 * LOCK_STALE_MS 是"拿锁的人死了"的判据：进程被 kill 时锁文件不会被删，
 * 下一个写的人就会看到一把永远不释放的锁，表现是"开关点了没反应"——
 * 比丢一次计数糟得多。340 字节的文件正常写一次是几十微秒，5 秒足够判死。
 * LOCK_WAIT_MS 是等待上限。这个等待是**同步**的（见 sleepSync），所以它同时也是
 * "万一对方卡住了，主线程最多被堵多久"：正常抢锁是 1–2 毫秒，1500 毫秒只会在
 * 对方真的挂住时才用满。真等不到就退化成无锁写——宁可丢一次计数，也不能让
 * 用户点开关时界面停住几秒。
 */
const LOCK_STALE_MS = 5000
const LOCK_WAIT_MS = 1500
/** 抢锁失败后隔多久再问一次。半毫秒：对方一次写只占 1–2 毫秒，1 毫秒的间隔会让等的人一直排在队尾。 */
const LOCK_POLL_MS = 0.5

/**
 * 同步睡 1 毫秒。
 *
 * writeAuto 必须是同步的：它的调用点全在同步的事件线里（agent/status 回调、configure 的
 * 前半段）。改成 async 会把"排队 → 写计数"的顺序整个打散，而那个顺序正是防重入的依据。
 * 主线程上唯一"不烧 CPU 的同步等待"就是 Atomics.wait——忙等会让一次 340 字节的写
 * 把一整个核占满。
 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    /* 没有 SharedArrayBuffer 的环境（某些裁剪过的宿主）：不等，靠下一轮重试兜住 */
  }
}

/**
 * 拿某个状态文件的独占锁。抢不到就返回空串（这次写没有互斥保护，但仍然原子替换）。
 *
 * 调用它的人现在有两个：writeAuto（`_auto.json`）和租约（`_auto.owner.json`）。
 * 后者是同一件事的另一个文件——都要"读-判-写"三步，都需要同一把 O_EXCL 锁。
 *
 * 为什么需要一把锁：读-改-写中间隔着一次写盘和一次 rename，"另一个进程"恰好落在这段
 * 间隙里就能把刚写进去的计数整份盖掉。两个真进程各写 2000 次实测 18% 的写入被吞，
 * 而它们一个错都不报——用户看到的只是"3/5 变成 3/4"。
 *
 * 为什么不用"rename 之前再比一次 mtime"（saveProject 的做法）：那只是把窗口从几十毫秒
 * 缩到几十微秒。对这个文件来说窗口仍占循环的相当一段，抢起来照样丢。O_EXCL 建锁文件
 * 才是真正的互斥：建得出来的那一个进临界区，其余的一律 EEXIST。
 *
 * @param waitMs 最多等多久。默认 LOCK_WAIT_MS；租约心跳传一个更小的值（见 LEASE_LOCK_WAIT_MS）：
 *   它跑在定时器里，卡住的是主线程，而租约本来就有几拍余量，跳过一拍比堵 1.5 秒划算。
 */
function lockAuto(file, waitMs) {
  const lock = `${file}.lock`
  const budget = Number.isFinite(Number(waitMs)) && Number(waitMs) >= 0 ? Number(waitMs) : LOCK_WAIT_MS
  const until = Date.now() + budget
  for (;;) {
    try {
      // 'wx' = O_CREAT|O_EXCL：建不出来就说明有人在里面。没有"先 exists 再建"那种竞态。
      const fd = fs.openSync(lock, 'wx')
      try {
        // 写进 pid 和时间：排查"谁把锁留在这儿"时这两个数是唯一线索
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      } finally {
        fs.closeSync(fd)
      }
      return lock
    } catch (error) {
      // 目录不存在、盘只读之类：不是"锁在别人手上"，直接把异常抛出去，由调用方决定怎么记。
      // 报错要指向被保护的那个文件本身——writeAuto 的这条消息会原样出现在面板的
      // "自动状态写不进磁盘"里，而里面冒出一个 `.lock` 文件名只会让人以为插件在书目录里乱建东西。
      // （租约那条路不把它写进 WRITE_FAIL：租约失败只该静默降级，见 claimLease。）
      if (!error || error.code !== 'EEXIST') {
        const wrapped = new Error(`${file} 写不进去：${error && error.message ? error.message : String(error)}`)
        wrapped.code = error && error.code
        throw wrapped
      }
      let stale = false
      try {
        stale = Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS
      } catch {
        // 锁刚被别人放掉：立刻重抢，不用白等一个毫秒
        continue
      }
      if (stale) {
        try {
          fs.rmSync(lock, { force: true })
        } catch {
          /* 两个人同时判死、同时删，输的那个下一轮再来 */
        }
        continue
      }
      if (Date.now() >= until) return ''
      sleepSync(LOCK_POLL_MS)
    }
  }
}

/**
 * 一次尝试失败后还能不能再试。
 *
 * Windows 上 rename 覆盖一个正被别人打开的文件会拿到 EPERM/EBUSY/EACCES，而
 * "另一个进程正在读 `_auto.json`"是最常见的瞬间——读的人不该把写的人坑掉一次计数。
 * 实测两个进程各写 2000 次，不做这一层会真的丢 1 次：那一次写失败被记进 WRITE_FAIL
 * 之后就再没人重试，而用户看到的是"3/5 停在 4/5"。
 * ENOENT / ENOSPC 这类不在表里：目录没了、盘满了，重试只是把同一件事再做八遍。
 */
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EEXIST', 'ENOTEMPTY', 'EUNKNOWN'])
const WRITE_ATTEMPTS = 8

function retryable(error) {
  return Boolean(error && RETRY_CODES.has(String(error.code || '')))
}

/**
 * 写自动状态（合并）。写失败不抛——它只是运行态，不能挡住写作。
 *
 * patch 既可以是对象，也可以是 `(当前值) => 补丁`。函数形式存在的理由只有一个：`done + 1`。
 * 传字面量 `{ done: 读到 + 1 }` 时"读"发生在调用方（drive 开头，可能已经过去一整个回合），
 * 而锁在这里面——中间这段时间足够另一个进程把 done 也加一，于是两次推进只涨一次，
 * 面板上永远到不了上限。函数形式让"读"落进临界区里，和写是同一个版本。
 *
 * 失败重试连**读**一起重来：这一轮的 next 是基于旧版本算出来的，拿它再写一遍等于把
 * 别人的改动盖掉——那正是这条链一开始要解决的问题。
 *
 * @returns 合并之后本该是什么样子。判断它有没有真的落盘要看 writeAutoEx 的 ok，
 *   或者看 autoWriteError——`writeAuto` 只交出这个值（老调用方的约定）。
 */
export function writeAuto(dir, patch) {
  return writeAutoEx(dir, patch).value
}

/**
 * writeAuto 的完整回执：`{ ok, value, error }`。
 *
 * 存在的理由：A10。开关/计数写不进去这件事以前只有一条出路——"返回一个猜出来的对象，
 * 谁也别问真假"。于是面板照常显示、drive 照常往下算，而盘上一个字节都没变。
 * 现在把 ok 交出去，让**需要区分"写了"和"没写"**的那几处（drive 的日志、测试）能说真话。
 *
 * 读失败时**一个字节都不写**（这是 A10 的修法）。为什么不是"只写 patch 里那几个字段"：
 * 合并要基线，而基线正是这次没读到的东西；把 `{enabled:false}` 单独写下去，文件里就只剩
 * 这一个字段，下一次读回来时 done / maxChapters / sessionId / cwd 照样是默认值——
 * 数据丢得晚一点而已，而且这一次连"写失败"都看不出来（写是成功的）。所以宁可拒写。
 */
function writeAutoEx(dir, patch) {
  const key = path.resolve(String(dir || ''))
  const file = autoFile(dir)
  let next = null
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    let lock = ''
    try {
      // 锁要在 try 里面拿：目录不存在时 openSync 抛 ENOENT，那和写失败是同一件事，
      // 都得落进 WRITE_FAIL，否则用户只会看到"开关亮着但重启就没了"而没有任何线索。
      lock = lockAuto(file)
      // 基线必须**在锁里**读，而且必须知道这次读成了没有（见 readAutoProbe 的分类）。
      const probe = readAutoProbe(dir)
      if (!probe.ok) {
        // A10：读失败 ≠ 盘上是默认值。这里拒写，并把原因记进 WRITE_FAIL——
        // 用户至少能在面板上看到"自动状态这次写不进去"，而不是开关点了没反应还说一切正常。
        const why =
          `${AUTO_FILE} 这次读不出来（${probe.error}），为了不把里面的计数和会话一起覆盖掉，这次没有改写它；` +
          '过一下再点一次'
        WRITE_FAIL.set(key, why)
        const raw = patch && typeof patch === 'function' ? null : patch
        // 交出去的仍按老约定："本该是什么"。没真写进去这件事由 ok / autoWriteError 表达。
        return {
          ok: false,
          error: why,
          value: normalizeAuto({ ...(raw && typeof raw === 'object' ? raw : {}) }),
        }
      }
      const cur = probe.auto
      const raw = typeof patch === 'function' ? patch(cur) : patch
      next = normalizeAuto({ ...cur, ...(raw && typeof raw === 'object' ? raw : {}) })
      // tmp 名必须带 uuid：两个进程同时写时，`tmp-${pid}` 在进程号回收等极端情况下仍可能撞上，
      // 而撞上的后果是 rename 互相踩掉对方的自动状态。
      const tmp = `${file}.${randomUUID()}.tmp`
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
        fs.renameSync(tmp, file)
      } catch (error) {
        // 失败时把 tmp 清掉：留在书目录里没有人会去删，而下次导出/复制书会把它带上。
        try {
          fs.rmSync(tmp, { force: true })
        } catch {
          /* 清不掉就算了 */
        }
        throw error
      }
      WRITE_FAIL.delete(key)
      return { ok: true, value: next, error: '' }
    } catch (error) {
      next = null
      if (attempt + 1 >= WRITE_ATTEMPTS || !retryable(error)) {
        WRITE_FAIL.set(key, String((error && error.message) || error || '写入失败'))
        break
      }
      // 递增退避：撞上了多半是对方正在 rename / 正在读，隔一两毫秒就过去了
      sleepSync(1 + attempt * 2)
    } finally {
      if (lock) {
        try {
          fs.rmSync(lock, { force: true })
        } catch {
          /* 删不掉就等它过期（LOCK_STALE_MS） */
        }
      }
    }
  }
  // 写失败也返回"本该是什么"：调用方要用 after.done 打日志、面板要用 after.enabled 决定
  // 是不是继续排下一轮。返回空对象会让那些地方读到 0，比"写失败"更难查。
  // 这里重新读一遍而不是复用上面那份 next：next 是这一轮算出来的旧版本，盘上可能已经被
  // 别人写过了，读盘才是当下最接近真相的那个数（读不出来时它退回默认值，并且 ok:false）。
  const fresh = readAutoProbe(dir)
  return { ok: false, value: fresh.auto, error: autoWriteError(key) }
}

// ---------------------------------------------------------------------------
// 跨进程租约：谁在推这本书
// ---------------------------------------------------------------------------

/**
 * 租约文件。为什么不塞进 `_auto.json` 的 owner 字段里——三条理由，都是会咬人的那种：
 *
 * ① **写放大**。心跳 30 秒一拍。塞进 `_auto.json` 就是每 30 秒重写一遍计数 / 开关 /
 *    sessionId 那一整份文件，而它是承载"用户点了开关"的唯一凭据；租约只是运行态。
 *    为一个会过期的锁，去反复重写那个丢了就要用户重点的文件，很不划算。
 * ② **失败语义不同，混在一起迟早被同一个 catch 吞掉**。`_auto.json` 写失败 =
 *    "你的设置会丢"，要一路报到面板上（WRITE_FAIL）；租约写失败 = "这次少一层互斥"，
 *    必须静默降级照旧跑。两条严重性差三个量级，放一个文件里就一定有人分不清。
 * ③ **它不是书的内容**。租约每秒都在变，属于"进程没了就该扔"的运行时垃圾，
 *    和 syncMirrors 那些镜像一样用 `_` 开头。整目录复制一本书时它会跟着被复制走，
 *    副本因此会白等一个过期周期（最多 90 秒）才接管——这可以接受，而且打开
 *    `_auto.owner.json` 一眼就能看出里面写的是**别的会话**，不是"书坏了"。
 *    （`_auto.json` 跟着复制是有意的，见 shutdown 里那段：副本上的开关要能一起关掉。）
 *
 * 代价是多一个文件、多一次 open。可以接受：抢租约一轮只做一次，快路径是一次几百字节的读。
 */
export const OWNER_FILE = '_auto.owner.json'

/**
 * 多久没心跳算过期。
 *
 * 90 秒要同时满足两头：大于"心跳间隔 + 抖动"（否则活着的主人被误判成死的），
 * 小于"用户觉得不对劲"（窗口崩了之后 90 秒能接管，人还在喝口水）。
 * 心跳是 30 秒一拍，所以正常情况有 3 倍余量——漏掉一拍也不会丢租约。
 *
 * 为什么不能只靠"每轮 drive 刷一次"：drive 挂在 agent 回到 idle 的那一刻，
 * 而一轮 turn 写一整章 2000 字，跑三五分钟是常事。只在 idle 刷心跳的话，对面窗口
 * 会在这三五分钟里判我们过期、接管、然后两边同时写第 N 章——正好是这层租约要防的事。
 * 所以除了 drive 每轮续一拍，还有一个不依赖 turn 的定时心跳（见 tickLeases）。
 */
export const LEASE_MS = 90 * 1000
/** 心跳间隔。取过期时间的 1/3：漏一拍还有两拍垫着，不会因为一次卡顿丢租约。 */
export const LEASE_BEAT_MS = 30 * 1000
/**
 * 连续多少拍"读不出开关"才判定这本书真的不能推了（A7）。
 *
 * 心跳要回答的问题是"开关还开着吗"，而这个答案来自读 `_auto.json`。读失败（Windows 上
 * 杀毒/同步盘/另一个进程正 rename 时的 EBUSY、EPERM、EACCES）**不回答这个问题**——
 * 它只说这一拍没读到。可以前的实现把它当成了"关了"，于是：
 *   租约在跑着 → 一次 EBUSY → 心跳放手 → 另一个会话 claim 立刻成功 → 两边各推一步。
 * 那正是这层租约唯一存在的理由，被一次瞬时抖动拆掉了。
 *
 * 所以读失败时**保守**：租约留着、心跳照打、盘上一个字节不改，只记一次失败。
 * 但也不能无限期占着——目录被删掉、文件被永久锁死时，这条租约就再也不放手，
 * 别的窗口会被一条谁也放不掉的活租约永远挡在外面（同 releaseMine 注释里那种死法）。
 *
 * 3 拍的来由：一拍 30 秒，3 拍 = 90 秒 = 一个完整的过期周期。瞬时抖动通常在毫秒级，
 * 连着三拍（90 秒）都读不出来的，已经不是"抖动"而是"这本书不能推了"。
 * 这个数**必须大于 1**：等于 1 就等于没修。
 */
export const LEASE_READ_FAIL_LIMIT = 3
/**
 * 租约能容忍的"beat 落在未来"的上限，取一拍心跳（30 秒）。
 *
 * 时钟被回拨一小下时 beat 会跑到未来，那段时间必须继续算有效——否则系统时间被往回
 * 调十几秒，两个窗口就会同时判对方过期、一起动手，正好是这层租约要防的事。
 * 但"未来"必须有天花板，否则是另一个死法：`now - beat < LEASE_MS` 在 beat 落在未来时
 * 差值是负数，永远小于 90 秒，于是这条租约**永不过期**。实测把 beat 写成未来一小时，
 * 另一个窗口被挡了 3690 秒（设计上最多只该挡 90 秒），而盘上那条记录看起来"一直很新鲜"，
 * 谁都不会去接管；用户看到的是"另一个窗口在推"，可那个窗口早就不在了。
 *
 * 30 秒这个数两头都堵得住，而且和 LEASE_MS 有确定的倍数关系（LEASE_MS / 3）：
 *   · 够宽：NTP 校时、虚拟机挂起再唤醒、两台机器的时钟差，量级都在秒到十几秒——
 *     都在一拍心跳之内，往后写 10 秒那种偏移必须仍然算活着；
 *   · 够紧：最坏情况下它只让一条租约多挡一个心跳周期（90 + 30 = 120 秒），
 *     和"永不过期"是两回事；
 *   · 有含义：偏移超过一整拍，说明这条 beat **不是**"刚才那一拍"写出来的——
 *     要么系统时间被大改过，要么文件被手改/伪造。那时候它已经不是"谁在推"的凭据了，
 *     接管比信任安全（接管只是重排一步，`_auto.json` 的计数在锁后面，丢不了）。
 */
const LEASE_FUTURE_MS = LEASE_BEAT_MS
/**
 * 心跳/释放抢锁的预算。它们跑在定时器和收尾路径里，卡住的是主线程，
 * 所以只给 250 毫秒（写状态那次给的是 1500）。抢不到就跳过这一拍——
 * 租约还有两拍余量，而锁被占满只可能是对面正卡在临界区里，等下去没意义。
 */
const LEASE_LOCK_WAIT_MS = 250
/**
 * 抢租约（claimLease）的抢锁预算。它和心跳不是一回事，所以**不能**照抄 250。
 *
 * 心跳抢不到锁只是跳过一拍（后面还有两拍），claimLease 抢不到锁却会返回
 * `{ ok:false, how:'busy' }`——那一轮就不排了，而 drive 只挂在"agent 回到 idle"上，
 * 一个 idle 过去之后没有"下一拍"会自己来。预算太短，"对面正在写"就会变成一串 busy，
 * 书看起来卡住了。
 *
 * 但也不能是 writeAuto 那个 1500：那 1500 是给"用户点了开关"这条同步路径的，卡住的是
 * 他自己在等的那一下；claimLease 卡的是宿主主线程上的 idle 回调，实测锁被占着时整整
 * 同步停 1500 毫秒——那一下是实打实卡在交互上的。
 *
 * 400 毫秒的来由：临界区本身只有"读几百字节 + 写 tmp + rename"，实测 2 毫秒
 * （冷启动第一次 4.8 毫秒，含 fs 预热），400 是两百倍余量，足够覆盖杀毒扫描、
 * 网络盘、同步盘那种几十毫秒的抖动。再等不到就说明对面不是"正在写一下"，而是卡住了：
 * 僵死锁要到 5 秒后才判死，所以在 400 到 1500 之间多等的那 1.1 秒里，结果一样是 busy。
 *
 * 三个数从紧到松正好对应三件事：250（心跳，可以跳过）< 400（这一轮不能白丢）
 * < 1500（用户正看着的一次点击）。
 */
const CLAIM_LOCK_WAIT_MS = 400

export function ownerFile(dir) {
  return path.join(dir, OWNER_FILE)
}

/** 会话 id 太长，日志和面板里只留后六位（和面板上认对话的方式一致）。 */
function shortId(id) {
  return String(id || '').slice(-6) || '?'
}

/**
 * 读租约。**永不抛**：读不出来只是"不知道谁拿着"，由调用方按降级处理。
 *
 * `bad` 非空 = 文件在、但读不成形状。这个字段保留下来是为了**让人看得见**（面板的
 * 租约里就带着它），而语义上和"没有文件"是同一档：**都当无主，谁都能立刻接管**。
 *
 * 为什么敢这么判——这里以前写着"先按过期规则走一遍，过期了才接管，坏文件于是被下一次
 * 写入顺手修好"，但代码从来没这么做过（拿着 `rec: null` 就去抢了）。二选一的时候选
 * 这个"立刻接管"，理由是那条注释本身的前提不成立：
 *
 * 我们自己写租约是 tmp + rename（见 writeOwner），读的人只会看到旧的一整份或新的一整份，
 * **不存在半截 JSON 这种状态**。所以一个读不成形状的 `_auto.owner.json` 不可能是
 * "有人正在写"的瞬间，它只能是手改、磁盘损坏、或者别的程序/旧版本写的——这三种里
 * 没有一个活着、值得尊重的持有者。
 *
 * 代价也量过：若真按文件 mtime 等满一个 LEASE_MS（90 秒），中途**没有人**会来修好它。
 * 真正的持有者一旦读不出记录，它的心跳（beatLease）会返回 false 并当场放手，不会重写；
 * 于是那 90 秒纯粹是白等，用户看到的是"开关亮着、字一个不出、面板说租约还在别人手上"。
 * 而接管顺手就把文件改回一份合法记录——"被下一次写入修好"这句话，是靠立刻接管兑现的，
 * 不是靠等。
 *
 * @returns {{rec: null|{session: string, pid: number, at: number, beat: number}, bad: string}}
 */
function readOwner(dir) {
  let text = ''
  try {
    text = fs.readFileSync(ownerFile(dir), 'utf8')
  } catch (error) {
    const code = String((error && error.code) || '')
    return { rec: null, bad: code === 'ENOENT' ? '' : String((error && error.message) || error) }
  }
  let raw = null
  try {
    raw = JSON.parse(text)
  } catch {
    return { rec: null, bad: '租约文件不是合法 JSON' }
  }
  if (!raw || typeof raw !== 'object') return { rec: null, bad: '租约文件形状不对' }
  const session = String(raw.session || '')
  // 没有 session 的记录等于没有主人。写成这样只可能是被手改坏了（我们的写入永远带 session）。
  if (!session) return { rec: null, bad: '租约里没有会话 id' }
  return {
    rec: {
      session,
      pid: Number(raw.pid) || 0,
      // at = 拿到租约的时刻，beat = 最近一次心跳。两个都留着：
      // 排查时要能分开回答"它占多久了"和"它最后一次动是什么时候"。
      at: Number(raw.at) || 0,
      beat: Number(raw.beat) || Number(raw.at) || 0,
    },
    bad: '',
  }
}

/**
 * 原子写租约：tmp + rename。
 *
 * 和 writeAuto 同一个理由，但这里更硬：读租约的人**不是**在锁里（快路径故意无锁，
 * 否则每轮 drive 都要抢一次锁）。原地覆写会让读的人看到半截 JSON，于是它拿着一个
 * "坏文件"去走接管分支——两条路最后都写对了，但那一步白跑一趟。
 * rename 让读的人要么看到旧的一整份、要么看到新的一整份，不存在第三种。
 * tmp 名带 uuid 同样是为了两个进程同时写时不相撞。
 */
function writeOwner(dir, rec) {
  const file = ownerFile(dir)
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(rec)}\n`, 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* 清不掉就算，反正它不是 `_auto.owner.json`，不会被人读成租约 */
    }
    throw error
  }
}

/**
 * 这个 pid 还活着吗。
 *
 * 用来把"崩溃后的接管"从 90 秒缩到下一次 drive：主人进程被 kill 掉时心跳会停在半路，
 * 盘上那条记录看起来还有效，可它已经不会再动了。判不了的一律当**活着**——
 * 判死会让我们去抢一个真在跑的人的租约，那比多等 90 秒糟得多。
 */
function pidAlive(pid) {
  const n = Number(pid) || 0
  // pid 缺失（旧版本写的 / 被手改过）：没有证据说明它死了，当活着等过期。
  if (n <= 0) return true
  if (n === process.pid) return true
  try {
    process.kill(n, 0)
    return true
  } catch (error) {
    // EPERM = 进程还在，只是不归我们管（另一个用户、更高权限）。这必须算活着。
    return Boolean(error && error.code === 'EPERM')
  }
}

/**
 * 租约还在有效期里吗。
 *
 * 两头都要判，缺一头就是一种死法：
 *   · age < LEASE_MS：正常过期。时钟跳快最多让租约提前过期——代价是重排一步，
 *     而 `_auto.json` 的计数仍然在锁后面，丢不了。
 *   · age > -LEASE_FUTURE_MS：beat 落在未来时 age 是负数，只写前半句的话它**永远**
 *     小于 90 秒，这条租约就永不过期了（实测被挡 3690 秒）。小幅度回拨仍然算有效，
 *     理由是"宁可多等一会儿，也不要因为系统时间被改过就两个窗口一起动手"；
 *     但超出容忍上限就当它可疑，直接判过期让别人接管——上限取值的来由见 LEASE_FUTURE_MS。
 */
function leaseLive(rec) {
  if (!rec) return false
  const age = Date.now() - (Number(rec.beat) || Number(rec.at) || 0)
  if (age < -LEASE_FUTURE_MS) return false
  return age < LEASE_MS
}

/**
 * 抢租约。**永不抛**，只有三种结果：
 *   { ok: true,  degraded: false }  拿到了，或者本来就是我的
 *   { ok: false, why }              明确拿不到，why 是给人看的一句话
 *   { ok: true,  degraded: true }   租约文件根本动不了 → 当没有租约，照旧跑
 *
 * 第三种是刻意留的降级口。自动推进是用户亲手点开的开关，"盘满了 / 目录只读 /
 * 被杀毒锁着"这些事和"谁在推这本书"没关系，绝不能因为它们让写作停住。
 * 宁可两个窗口偶尔各写一章，也不能让一个窗口先卡死——这正是这个文件里其他几处
 * "写不进去就当写过了"的同一条原则。
 *
 * 快路径无锁（已经是我的 → 直接回），因为它每轮 drive 都要走；只有"空闲（坏文件也是
 * 空闲，见 readOwner）/ 过期 / beat 落在太远的未来 / 主人进程已死"这几种才进临界区，
 * 而它们都要"读 → 判 → 写"三步，不拿锁的话两个进程会同时判"没人"、同时写自己，双主。
 */
export function claimLease(dir, session) {
  const me = String(session || '')
  if (!dir) return { ok: true, degraded: true, how: '', why: '没有书目录，这一轮不参与租约' }
  if (!me) return { ok: true, degraded: true, how: '', why: '没有会话 id，这一轮不参与租约' }

  const cur = readOwner(dir)
  // 已经是我的：不写盘。每轮 drive 都走这条路，写一次就是一次没必要的 rename。
  // 心跳交给 tickLeases（30 秒一拍）；这里只在快路径上顺手看一眼要不要补一拍，
  // 补的处理和"抢"完全一样，所以故意落到下面的慢路径去，免得写两份逻辑。
  if (cur.rec && cur.rec.session === me && Date.now() - Number(cur.rec.beat) < LEASE_BEAT_MS) {
    return { ok: true, degraded: false, how: 'kept', why: '' }
  }
  if (cur.rec && cur.rec.session !== me && leaseLive(cur.rec) && pidAlive(cur.rec.pid)) {
    return {
      ok: false,
      degraded: false,
      how: 'held',
      why: `租约在另一个窗口手上（会话 ${shortId(cur.rec.session)}，pid ${cur.rec.pid}）`,
    }
  }

  const file = ownerFile(dir)
  let lock = ''
  try {
    // 预算 400 毫秒而不是默认的 1500：这行同步 sleep 卡的是宿主主线程上的 idle 回调，
    // 而临界区实测只有 2 毫秒。取舍的来由见 CLAIM_LOCK_WAIT_MS。
    lock = lockAuto(file, CLAIM_LOCK_WAIT_MS)
    if (!lock) {
      // 锁等满都没抢到：对面正卡在临界区里，或者有一把僵死的锁（5 秒后会被判死）。
      // 不降级、也不报错，放过这一轮——下一次 idle 会再试。
      // 这里**不能**当成"没租约"放行：那等于把双写这件事重新打开。
      return { ok: false, degraded: false, how: 'busy', why: '租约正在被别人改写，等一下再试' }
    }
    // 拿到锁之后必须重读：上面的判断到这一刻之间，可能已经有别人把它写掉了。
    const now = readOwner(dir)
    if (now.rec && now.rec.session === me) {
      writeOwner(dir, { ...now.rec, beat: Date.now() })
      return { ok: true, degraded: false, how: 'kept', why: '' }
    }
    if (now.rec && leaseLive(now.rec) && pidAlive(now.rec.pid)) {
      return {
        ok: false,
        degraded: false,
        how: 'held',
        why: `租约刚被另一个窗口抢走（会话 ${shortId(now.rec.session)}）`,
      }
    }
    const at = Date.now()
    writeOwner(dir, { session: me, pid: process.pid, at, beat: at })
    // 坏文件单独回一个 how：它和"从来没有过主人"（new）、"抢了别人的"（took-over）都不是
    // 一回事，回执里分得开才有人能说清"这个目录的租约文件坏过、刚被这次接管重写好了"。
    // 上面那次 writeOwner 就是修复本身，所以 why 说"已重写"是事实。
    if (!now.rec && now.bad) {
      return { ok: true, degraded: false, how: 'repaired', why: `租约文件坏了（${now.bad}），按无主接管并重写` }
    }
    return { ok: true, degraded: false, how: now.rec ? 'took-over' : 'new', why: '' }
  } catch (error) {
    const why = String((error && error.message) || error || '未知错误')
    return { ok: true, degraded: true, how: '', why: `租约文件动不了（${why}），这一轮按没有租约跑` }
  } finally {
    if (lock) {
      try {
        fs.rmSync(lock, { force: true })
      } catch {
        /* 删不掉就等它过期（LOCK_STALE_MS） */
      }
    }
  }
}

/**
 * 打一拍心跳。返回 false = 租约已经不是我的了，调用方该把自己手上那份摘掉。
 *
 * 为什么要拿锁：读"还是我的吗"和写"心跳"之间，如果有别的进程正好按过期规则接管了，
 * 我这一拍就会把**它**的记录盖成我的——两个窗口又同时持有了。锁把这两步合成一个动作。
 * （快路径先无锁读一次，不是我的立刻回 false，省掉绝大多数抢锁。）
 *
 * 写失败时返回 true（继续持有）：写不进去只说明这一拍没打上，不等于租约被抢了；
 * 报 false 会让调用方把租约从内存里丢掉，虽然下一秒还能抢回来，但白丢一次白抢一次。
 */
export function beatLease(dir, session) {
  const me = String(session || '')
  if (!dir || !me) return false
  const cur = readOwner(dir)
  if (!cur.rec || cur.rec.session !== me) return false
  let lock = ''
  try {
    lock = lockAuto(ownerFile(dir), LEASE_LOCK_WAIT_MS)
    if (!lock) return true
    const now = readOwner(dir)
    if (!now.rec || now.rec.session !== me) return false
    writeOwner(dir, { ...now.rec, beat: Date.now() })
    return true
  } catch {
    return true
  } finally {
    if (lock) {
      try {
        fs.rmSync(lock, { force: true })
      } catch {
        /* 删不掉就等它过期 */
      }
    }
  }
}

/**
 * 放掉租约。只有"盘上写的就是我"才删。
 *
 * 不核对就删的后果很具体：用户在 A 窗口关掉这本书的自动推进，而 B 窗口正拿着租约
 * 写第 7 章——A 这一删，B 脚下的地板就没了，之后任何一个窗口都能立刻抢进来，
 * 于是同一章又可能被写两遍。租约是"谁在推"的凭据，删它必须验证身份。
 */
export function releaseLease(dir, session) {
  const me = String(session || '')
  if (!dir || !me) return false
  const file = ownerFile(dir)
  // 绝大多数调用点是"这本书根本没跑过"：连文件都不在，别为它去建一把锁。
  if (!fs.existsSync(file)) return false
  let lock = ''
  try {
    lock = lockAuto(file, LEASE_LOCK_WAIT_MS)
    // 抢不到锁就不删：等它自己过期（90 秒后谁都能接管），比删错安全。
    if (!lock) return false
    const cur = readOwner(dir)
    if (!cur.rec || cur.rec.session !== me) return false
    fs.rmSync(file, { force: true })
    return true
  } catch {
    return false
  } finally {
    if (lock) {
      try {
        fs.rmSync(lock, { force: true })
      } catch {
        /* 删不掉就等它过期 */
      }
    }
  }
}

/**
 * 面板看的那一眼：现在谁拿着这本书、还有多久过期。
 *
 * 只读——不建文件、不抢锁，因为它挂在 3 秒一次的轮询上。
 * 有它才能回答"开关亮着、字一个不出，是不是另一个窗口正拿着这本书"。
 */
export function leaseInfo(dir) {
  if (!dir) return { session: '', pid: 0, ageMs: 0, live: false, bad: '' }
  const cur = readOwner(dir)
  if (!cur.rec) return { session: '', pid: 0, ageMs: 0, live: false, bad: cur.bad }
  return {
    session: cur.rec.session,
    pid: cur.rec.pid,
    // 真实偏移，**带符号**：beat 落在未来时这里是负数。
    //
    // 以前这里是 `Math.max(0, ...)`，理由是"负数没有意义"。结果是它把唯一能暴露
    // "这条租约的时钟不对劲"的线索抹平了：一条 beat 写成未来一小时的租约，在面板上
    // 显示成"0 毫秒前刚动过"，看起来是最健康的那一种，而它其实永远不会过期。
    // 现在负数原样交出去：看这个字段的人一眼就知道它的 beat 在未来，而不是"刚刚动过"；
    // 配合 live = false 一起看——负得越多，越该怀疑系统时间被改过或文件被手改。
    ageMs: Date.now() - (Number(cur.rec.beat) || 0),
    live: leaseLive(cur.rec),
    bad: '',
  }
}

// ---------------------------------------------------------------------------
// 消息
// ---------------------------------------------------------------------------

/**
 * 造一条 UserMessage。
 *
 * 宿主自己的 `createUserMessage` 就是 `{ ...input, role: 'user', id: randomUUID() }`
 * 再深冻结（见 dsh-llm/src/message.ts）。插件是零依赖的，不能 import 那个包——
 * 手写同一个形状即可，字段少一个 `followup()` 会在队列里报一个看不懂的错。
 */
function autoMessage(text) {
  const content = [{ type: 'text', text }]
  for (const block of content) Object.freeze(block)
  Object.freeze(content)
  const source = Object.freeze({ kind: 'novelist-auto' })
  return Object.freeze({ id: randomUUID(), role: 'user', content, source })
}

// ---------------------------------------------------------------------------
// 阶段机：这本书离成品还差什么
// ---------------------------------------------------------------------------

/**
 * 自动推进不是"一直写下一章"——那只是流水线的最后一段。
 *
 * 一本还没立人物的书，硬写正文只会写出两个没有脸的影子在说话；没有大纲的书，写到第三十章
 * 开始重复自己；没有细纲的书，每一章都在重新决定这一章要干什么。所以驱动必须先看清楚
 * "现在缺哪一步"，再决定这一轮做什么。
 *
 * 返回的是**有序队列**：前面的步骤是后面的前提，不能跳。第一项就是下一轮该做的事。
 * 队列里每一项都带一句 `need`，说清"凭什么判定这一步没做完"——这句会直接进指令，
 * 让模型知道自己为什么被叫来。
 */
export function planStages(project) {
  const out = []
  const concept = project.concept || {}
  const selling = Array.isArray(concept.sellingPoints) ? concept.sellingPoints.filter(Boolean) : []
  const logline = String(concept.logline || '').trim()
  const mainArc = String(concept.mainArc || '').trim()
  if (!logline || !mainArc || !selling.length) {
    out.push({
      key: 'concept',
      label: '构想',
      // 卖点只要求"有"，不要求 3–5 条：`novel_bible` 每次是**整段覆盖**，
      // 卡在 "≥2 条" 上的话，模型每轮只肯写一条就会永远停在这一步原地打转。
      need: !logline ? '还没有一句话构想' : !mainArc ? '还没有主线走向' : '还没有卖点',
    })
  }

  const cast = (project.characters || []).filter((x) => x && x.name)
  if (cast.length < 3) {
    out.push({
      key: 'cast',
      label: '人物',
      need: cast.length ? `只有 ${cast.length} 个角色，撑不起长篇` : '还没有人物',
    })
  } else {
    // 有人物但没人设，和没人物一样写不出对话：两个都是 medium + 反问，
    // 读者分不清谁在说话。
    const voiceless = cast.filter((x) => {
      const sp = x.speech || {}
      const marks = Array.isArray(sp.marks) ? sp.marks.filter(Boolean) : []
      return !sp.length && !marks.length
    })
    if (voiceless.length) {
      out.push({
        key: 'bios',
        label: '人设',
        need: `${voiceless.length} 个人还没有说话方式`,
        names: voiceless.slice(0, 8).map((x) => x.name),
      })
    }
  }

  if (!(project.world || []).length) {
    out.push({ key: 'world', label: '世界规则', need: '还没有可判定的规则' })
  }

  const arcs = (project.arcs || []).filter(Boolean)
  if (!arcs.length) {
    out.push({ key: 'outline', label: '大纲', need: '还没有卷' })
  }

  // 正文优先于细纲：卷一有卡就先写卷一，写完再拆卷二。
  // 反过来的话（先补齐全书所有卷的章卡），一本 5 卷 × 100 章的书会在"拆卡"上
  // 耗掉十几步，而已经能写的第一章一直排在后面——用户点开开关想看的是正文。
  const live = (project.chapters || []).filter((c) => c.status !== 'cut')
  const unwritten =
    live.find((c) => c.status === 'planned' && !c.words) || live.find((c) => c.status === 'planned')
  if (unwritten) {
    out.push({ key: 'draft', label: '写正文', need: `下一章是第 ${unwritten.no} 章`, card: unwritten })
  } else {
    // 只认 draft：改完模型会标 revised，于是这一章不会再来一次。
    const toRevise = live.find((c) => c.status === 'draft' && Number(c.words) > 0)
    if (toRevise) {
      out.push({
        key: 'revise',
        label: '修订正文',
        need: `第 ${toRevise.no} 章 ${toRevise.words} 字，待修`,
        card: toRevise,
      })
    }
  }

  // 多卷书里"章卡没标卷"是一个独立的缺口，而且是最容易把流水线跑空的那个：
  // 每卷的卡数都会因为孤儿卡而算少 → 细纲阶段永远觉得缺卡 → 一直拆新卡，
  // 拆出来的新卡也可能继续不带卷。先把已有卡归位，比继续生卡便宜得多。
  if (arcs.length > 1) {
    const orphans = live.filter((c) => !c.arc)
    if (orphans.length) {
      const head = orphans
        .slice(0, 3)
        .map((c) => `第${c.no}章`)
        .join('、')
      out.push({
        key: 'assign',
        label: '归卷',
        need: `${orphans.length} 张章卡没有标卷（${head}${orphans.length > 3 ? '…' : ''}）`,
        cards: orphans.slice(0, 20),
      })
    }
  }

  // 细纲排在正文之后：只在"没有可写的章"时才去补下一卷的卡。
  if (arcs.length) {
    const perArc = new Map()
    for (const card of project.chapters || []) {
      if (card.status === 'cut') continue
      const k = String(card.arc || '')
      perArc.set(k, (perArc.get(k) || 0) + 1)
    }
    // 章卡的 `arc` 可能写的是卷标题而不是 id（手改 novel.json 时很常见，
    // normalizeProject 不强制规范化）。只按 id 数的话，"有卡但 arc 写了标题"
    // 的卷永远算 0 张卡 → 永远推细纲、那一卷的正文永远排不上。
    //
    // 第三种情况：模型拆卡时漏了 `arc` 字段（schema 里它不是必填），那些卡
    // 不属于任何卷。只有一个卷的时候它们必然属于那一个，算进去；
    // 多卷时无从判断，只能靠模型下一轮自己补。
    const orphan = (project.chapters || []).filter((c) => c.status !== 'cut' && !c.arc).length
    const cardsInArc = (arc) =>
      (perArc.get(arc.id) || 0) || (perArc.get(arc.title) || 0) || (arcs.length === 1 ? orphan : 0)
    const short = arcs.find((a) => {
      const have = cardsInArc(a)
      const want = Number(a.expectedChapters) || 0
      // 填了计划章数就按计划比；没填的卷只要求"至少有一张卡"。
      // 少了后半句，"有卷、没填计划章数、也还没拆卡"会被判成"没有缺口"——
      // 而这种书其实一章都还没开始写。
      return want > 0 ? have < want : have === 0
    })
    if (short) {
      const have = cardsInArc(short)
      const want = Number(short.expectedChapters) || 0
      out.push({
        key: 'cards',
        label: '细纲',
        need: want > 0 ? `《${short.title}》计划 ${want} 章，现有 ${have} 张卡` : `《${short.title}》还没有章卡`,
        arc: short,
      })
    }
  }
  return out
}

/** JSON 引号包一层：书名里有引号时不能把指令写坏。 */
const q = (s) => JSON.stringify(String(s == null ? '' : s))

/**
 * 每一轮的指令。
 *
 * 写这么细是因为它是模型在自动推进时唯一能看到的东西：没有人在旁边补一句"记得写摘要"
 * 或者"两个人物要分得出来"。所以每个阶段都把「做什么、做到什么程度、凭什么算做完」写死。
 */
export function renderStagePrompt(stage, project, auto) {
  const title = project.title
  const slug = project.slug || title
  const per = Math.max(2000, Number(project.chapterWords) || 2100)
  const head = `【自动推进 · ${stage.label} · 第 ${auto.done + 1}/${auto.maxChapters} 步】《${title}》`
  const tail = [
    '',
    '做完直接结束这一轮，不要总结、不要问我、不要等我确认——下一轮我会自己发。',
    '如果这一步做不下去（缺信息、和已有设定冲突），用一行说明卡在哪，然后停。',
  ]

  if (stage.key === 'concept') {
    return [
      `${head}还没有能支撑长篇的构想。`,
      '',
      `调一次 \`novel_bible\`，novel 填 ${q(slug)}，把四项写进 **\`patch.concept\`** 里：`,
      '```',
      'novel_bible({',
      `  novel: ${q(slug)},`,
      '  patch: { concept: {',
      '    logline: "谁 + 处境 + 要做什么 + 最大的阻碍",',
      '    sellingPoints: ["看什么", "看什么", "看什么"],',
      '    mainArc: "从哪开始 → 经过什么 → 到哪结束",',
      '    ending: "结局方向，可以先粗",',
      '  } },',
      '})',
      '```',
      '- `logline`：一句话，读者看完就知道这本书要干什么',
      '- `sellingPoints`：3–5 条，读者为什么要看这本（不是剧情简介，是"看什么"）',
      '- `mainArc`：主线走向',
      '- `ending`：结局方向，可以先粗',
      '',
      '⚠️ 这四项**必须在 `patch.concept` 里面**。写在 `patch` 顶层（`patch: { logline: ... }`）不会报错，但一个字段都存不进去，' +
        '于是下一轮还是这个阶段——白白吃掉一步。',
      '',
      `已知：题材 ${q(project.genre || '未定')}，前提 ${q(project.premise || '未定')}，目标 ${project.targetWords} 字。` +
        '就凭这些定一个能撑到结尾的走向。定不下来就选最俗的那条——俗的能写完，巧的写不完。',
      ...tail,
    ].join('\n')
  }

  if (stage.key === 'cast') {
    return [
      `${head}还没有人物。`,
      '',
      `用 \`novel_bible\` 建 6–8 个人（novel 填 ${q(slug)}），覆盖这些功能位：`,
      '主角 / 对手 / 盟友 / 工具人 / 情感线 / 看客（只出现一两次但让人记住）',
      '',
      '每人至少给：`name`、`role`、`want`（想要什么）、`fear`（怕什么）、`look`（一句外貌）。',
      '不要写"性格内向"这种话——写他做什么：反复擦一个已经干净的杯子、说话前先看一眼门。',
      ...tail,
    ].join('\n')
  }

  if (stage.key === 'bios') {
    return [
      `${head}人设有缺口：${(stage.names || []).join('、')} 还没有说话方式。`,
      '',
      `用 \`novel_bible\` 补 \`speech\`（novel 填 ${q(slug)}），一人这几项：`,
      '- `length`：short（惜字如金）/ medium（正常）/ long（话多）/ varies（长短交替）',
      '- `marks`：签名标记 1–3 个（省略 / 没说完 / 反问 / 感叹 / 语气词 / 敬语 / 夹西文 / 数字 / 文言 / 叠词）',
      '- `evade`：不想答时怎么办（反问 / 沉默 / 装傻 / 讽刺 / 换话题）',
      '- `tics`：口头禅 1–3 条，每条 ≤12 字',
      '- `taboo`：绝不会说的词',
      '',
      '写完自查一句：把两个人的台词去掉名字混在一起，还分得出来是谁在说吗？分不出来就重写一个人。',
      ...tail,
    ].join('\n')
  }

  if (stage.key === 'world') {
    return [
      `${head}还没有世界规则。`,
      '',
      `用 \`novel_bible\` 的 \`world\` 写 4–8 条（novel 填 ${q(slug)}），题材是 ${q(project.genre || '未定')}：`,
      '至少覆盖——力量或技术体系、钱和等级、地理或势力边界，外加一条"读者会好奇"的规矩。',
      '',
      '每条 `rule` 要写成**可判定**的句子：「三品以上才能进内城」而不是「等级森严」。' +
        '判不了就没法在正文里兑现，也没法在体检时发现你违反了它。',
      ...tail,
    ].join('\n')
  }

  if (stage.key === 'outline') {
    const chapters = Math.max(1, Math.round((Number(project.targetWords) || 800000) / per))
    return [
      `${head}还没有卷。`,
      '',
      `用 \`novel_outline\` 排 3–5 卷（novel 填 ${q(slug)}）：`,
      '- 每卷 `title`、`goal`（主角这一卷要什么、被什么挡住）、`beats`（3–6 条）、`expectedChapters`',
      '- 卷与卷之间必须是「上一个目标的代价引出下一个目标」，不是「又来了一个新敌人」',
      '',
      `全书 ${project.targetWords} 字、每章约 ${per} 字，加起来约 ${chapters} 章——` +
        '把章数分掉，别让某一卷单独扛一半。',
      ...tail,
    ].join('\n')
  }

  if (stage.key === 'cards') {
    const arc = stage.arc || {}
    return [
      `${head}细纲不够：${stage.need}。`,
      '',
      `用 \`novel_outline\` 给《${arc.title || '这一卷'}》拆 8 张章卡（novel 填 ${q(slug)}，arc 填 ${q(arc.id || arc.title || '')}）：`,
      '- 每张至少 `goal` / `conflict` / `turn` / `ending`',
      '- `goal` 是这一章谁想要什么（具体到能失败的东西）',
      '- `conflict` 是谁挡着；`turn` 是计划怎么失效',
      '- 要发刀的章加 `knife`，要爽的章加 `shuang`——体检会按结构查这两样',
      '',
      `单章目标 ${per} 字。章号从这一卷现有的最后一张往后接，不要重号。`,
      '拆完这一卷还没排满的话，下一轮会接着拆。',
      ...tail,
    ].join('\n')
  }

  // draft
  const card = stage.card || {}

  if (stage.key === 'revise') {
    const words = Number(card.words) || 0
    const floor = Math.max(2000, Math.round(words * 0.95))
    return [
      `【自动推进 · 修订正文 · 第 ${auto.done + 1}/${auto.maxChapters} 步】《${title}》第 ${card.no} 章「${card.title || ''}」已有 ${words} 字正文，这一步是**改**它，不是重写。`,
      '',
      '按顺序做完就结束这一轮：',
      '',
      `1. \`novel_audit({ novel: ${q(slug)}, chapter: ${card.no} })\` —— 先看这一章具体被报了哪些问题。`,
      `2. \`novel_natural({ novel: ${q(slug)}, chapter: ${card.no}, limit: 5 })\` —— 再看自然度。` +
        '这一项是**软提示**：它只说明"这里可能替读者把结论写完了"，不代表要动整段。'
        + '**只处理 level=warn 的，最多挑一条改**；全是「待判断」就当没看见——'
        + '为了消掉自然度提示去重写段落，改出来的东西往往比原文更假。',
      '3. 只改有问题的地方：截断的补完、复读的换说法、套话删掉、段落该合就合该拆就拆、章末换个落点。',
      '4. **原有情节、人物动机、章末钩子一律不动**——那些是作者定的，改它们等于替他重写。',
      `5. 改完字数不得低于 ${floor} 字（原文的 95%）。低于这个数说明你在删内容而不是修毛病。`,
      `6. \`novel_write\` 覆盖落盘，**必须带 \`status: "revised"\`**——不带的话这一章仍然是 draft，` +
        '下一轮会把你刚改的这一章再翻出来改一遍，永远轮不到后面的章。',
      '7. summary 顺手更新到新内容，然后直接结束。',
      '',
      '体检说这一章没问题也一样：**原样**用 `novel_write` 带 `status: "revised"` 再落一次盘（内容一字不改），' +
        '然后结束。那一次落盘不是多余的——它是"这一章审过了"的记录，不落的话下一轮还会把它翻出来。',
    ].join('\n')
  }

  if (stage.key === 'assign') {
    const arcs = (project.arcs || []).filter(Boolean)
    const cards = stage.cards || []
    const list = cards.map((c) => `第${c.no}章 ${c.title || ''}`.trim()).join('、')
    const body = [
      `${head}有 ${cards.length} 张章卡没标卷。`,
      '',
      '没标卷的章会从「卷字数 / 卷进度 / 卷风格漂移 / 卷摘要」所有按卷的检查里掉出去——' +
        '体检看着干净，其实少看了一整卷。这一步只做一件事：把它们归位。',
      '',
      `用 \`novel_outline\` 只补 \`arc\`（novel 填 ${q(slug)}），一次可以补一批：`,
      '```',
      `novel_outline({ novel: ${q(slug)}, chapters: [ { no: 12, arc: "a1" }, { no: 13, arc: "a1" } ] })`,
      '```',
      '',
      `现有的卷：${arcs.map((a) => `${a.id}=${a.title}`).join('、') || '（没有卷）'}`,
    ]
    if (list) body.push(`这批卡：${list}`)
    body.push(
      '',
      '按剧情顺序归到该去的那一卷。判断不了的，归到"它前一章所在的那一卷"——' +
        '相邻两章几乎总在同一卷里，这个默认比留空强。',
    )
    body.push(...tail)
    return body.join('\n')
  }

  return [
    `【自动推进 · 写正文 · 第 ${auto.done + 1}/${auto.maxChapters} 步】写《${title}》第 ${card.no} 章「${card.title || ''}」。`,
    '',
    '按顺序做完就结束这一轮：',
    '',
    `1. \`novel_context({ novel: ${q(slug)}, chapter: ${card.no} })\` —— 拿这一章的上下文包。` +
      '里面的硬约束、本章卡、台账切片、到期伏笔都是这一章必须遵守的。',
    `2. 写正文，目标 ${per} 字，最低 ${Math.max(2000, per - 200)} 字。不要写成梗概。`,
    `3. \`novel_write\` 落盘：novel 填 ${q(slug)}，chapter 填 ${card.no}，**\`status: "final"\`**，` +
      'summary 必填（120–200 字：谁做了什么、结果与代价、留下什么线索），这一章产生的伤/物/知情/关系用 ledger 一起写。',
    '   `status` 必须是 final：台账只认已入账的章，留着 draft 的话这一章的事实进不了上下文包，' +
      '下一章就看不到他受了什么伤、手里有什么东西、刚答应了谁——写到第十章开始断片。',
    `4. \`novel_audit({ novel: ${q(slug)}, focus: "all" })\` —— 有 bad 级问题就地改了重写，warn 级挑最要紧的一条改。`,
    '5. 做完直接结束，不要总结、不要问"下一章写什么"、不要等我确认。下一轮我会自己发。',
    '',
    '如果这一章没法写（章卡缺目标/冲突/转折），用一行说明卡在哪然后停——不要跳过它去写下一章。',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// 驱动
// ---------------------------------------------------------------------------

/**
 * 装上自动推进。
 * @param ctx 已经注入了 agents 的 context
 * @param config 插件配置（书库根等）
 * @returns 给 HTTP 路由用的读写口
 */
/**
 * @param ctx      agents 服务挂上来的子上下文
 * @param config   插件配置
 * @param surface  工具面（lib/surface.js）。驱动自己在跑的那一轮也必须有工具：
 *                 按需模式下除入口外的工具都挂着 `when`，不给这个会话解锁的话，
 *                 `drive()` 排的那一步里模型一个写作工具都调不到——"开关亮着不动"。
 */
export function installAutoDriver(ctx, config, surface = null) {
  /** agentId → 这本书的 slug。由工具调用时记下来（见 index.js 里的包装）。 */
  const bookOf = new Map()
  /**
   * 本进程手上的租约：书目录 → 会话 id。
   *
   * 为什么进程里还要另记一份：心跳是定时打的，而定时器不能靠"每一拍都去盘上问一圈
   * 我该给谁打"——那会在每 30 秒里把整个书库读一遍。这份表只回答"我手上有什么"，
   * 真正的所有权**永远以盘上那份 `_auto.owner.json` 为准**（表只是它的缓存）。
   *
   * key 用目录而不是 slug：同一本书被整目录复制出来的副本是两本"书"、两个租约，
   * 而它们的 slug 是一样的——用 slug 当 key 会让副本和原件共用一个租约，
   * 于是副本永远抢不到，表现是"复制出来的那本开了开关不动"。
   */
  const heldLeases = new Map()
  /**
   * 书目录 → 连续几拍"读不出开关"。
   *
   * 只给心跳用（A7）：一次瞬时读失败不许被当成"开关关了"，所以要把"连续"记下来——
   * 连着 LEASE_READ_FAIL_LIMIT 拍都读不出来才判定这本书真的不能推了。
   * key 和 heldLeases 一样用 resolve 过的目录：两边必须能对上，否则计数永远归零/永远涨。
   */
  const leaseReadFails = new Map()
  /**
   * 被推迟的换人：slug → `{ agentId, dir, from, patch }`（A8）。
   *
   * 为什么需要它：面板里改"发到"哪个对话（configure → bind）时，旧会话那一轮可能正**在写**
   * 第 N 章。原实现一进 bind 就把旧会话的租约收走，紧接着给新会话排一条——而阶段是按
   * novel.json 算的，那一刻第 N 章还没落盘、仍是 planned，于是新会话排到的是**同一步**：
   * 两轮同时写同一章，后落盘的覆盖先落盘的（`done` 还会双涨）。
   *
   * 现在：旧会话还在 running 时不动手（租约不收、绑定不改），把这次换人记在这里；
   * 等它那一轮收尾（agent 回到 idle / 被销毁）再把租约与绑定交出去，然后**重新算阶段**——
   * 那时第 N 章要么已经落盘（下一步自然变成第 N+1 章），要么根本没写成（这一步该重来）。
   * 两种都比"把同一步重排给两个人"对。
   */
  const pendingTakeover = new Map()
  /** 心跳定时器。手上没有租约时它是 null——没跑自动推进的 profile 里一个定时器都不该有。 */
  let leaseTicker = null
  /**
   * agentId → 这本书的**目录**。
   *
   * 为什么绑定要顺手记目录：关开关不能依赖"这本书现在还能被解析出来"。目录被改名、
   * 被复制成两份（slug 撞车，resolveProject 直接报错）、novel.json 被手改坏，
   * 这三种情况下 `_auto.json` 都还在原处，而"把开关关掉"恰恰是最需要还能写进去的动作。
   * 只记 slug 的话，这些书上的 enabled 永远亮着，而驱动每一步都静默返回。
   */
  const dirKnown = new Map()
  /** agentId → 运行时状态。只活在内存里。 */
  const runtimeOf = new Map()
  /** 一条排好的消息多久没被接走就当它丢了（宿主丢弃消息的兜底，见 drive()）。 */
  const STALE_QUEUE_MS = 5 * 60 * 1000

  /**
   * 同一句话别重复写日志。
   *
   * drive 挂在每一次 idle 上：对面窗口一直拿着租约时，这里一秒钟能写十几条一模一样的
   * warn，把真正有用的日志淹掉，而用户打开日志只会看到满屏重复。
   * 只在"这句话变了"的时候写一次——够用，因为要看的本来就是"从哪个原因变成了哪个原因"。
   */
  const noted = new Map()
  function note(key, text, level) {
    if (noted.get(key) === text) return
    noted.set(key, text)
    try {
      const log = ctx.logger && typeof ctx.logger[level] === 'function' ? ctx.logger[level] : null
      if (log) log.call(ctx.logger, text)
    } catch {
      /* 日志写不出去不该影响推进 */
    }
  }

  function stopTicker() {
    if (!leaseTicker) return
    try {
      clearInterval(leaseTicker)
    } catch {
      /* 定时器已经没了 */
    }
    leaseTicker = null
  }

  /**
   * 定时心跳。存在的唯一理由：一轮 turn 能跑好几分钟（写一整章 2000 字），
   * 而 drive 只在 agent 回到 idle 时才被叫。没有它，租约会在模型正写着的时候过期，
   * 另一个窗口接管，两边同时写第 N 章——正是这层租约要防的事。
   *
   * unref：这个定时器不该成为"DSH 退不掉"的原因。进程没了正是租约该被接管的时候，
   * 盘上那份记录 90 秒后自然失效，不需要谁在退出前清干净。
   *
   * 读开关失败时**保守**（A7）：租约留着、心跳照打、盘上不写，只累计一次失败；
   * 连着 LEASE_READ_FAIL_LIMIT 拍都读不出来才判定这本书真的不能推了、放手。
   * 判据的来由见 LEASE_READ_FAIL_LIMIT 那段注释。
   */
  function tickLeases() {
    for (const [dir, sid] of [...heldLeases]) {
      const probe = readAutoProbe(dir)
      if (!probe.ok) {
        const fails = (leaseReadFails.get(dir) || 0) + 1
        leaseReadFails.set(dir, fails)
        if (fails < LEASE_READ_FAIL_LIMIT) {
          // 保守路径：**什么都不改**。不放手（放掉的代价是另一个会话立刻抢进来推同一步），
          // 也不写盘（一次读失败没有资格改写任何文件，见 writeAutoEx）。
          // 心跳照打：租约的所有权在 `_auto.owner.json` 里，和这次读失败无关。
          note(
            `lease-read-fail:${dir}`,
            `[novelist] 《${path.basename(dir)}》的开关这次读不出来（${probe.error}，` +
              `第 ${fails}/${LEASE_READ_FAIL_LIMIT} 拍），先保住租约继续心跳，别把这一轮让给别人`,
            'warn',
          )
          beatAndHold(dir, sid)
          continue
        }
        // 连着 3 拍（90 秒）都读不出来：不是瞬时抖动了（目录被删 / 文件被永久锁死）。
        // 再占着租约就变成"谁也抢不到"的死法，所以放手——releaseMine 会核对身份。
        leaseReadFails.delete(dir)
        releaseMine(dir)
        note(
          `lease-off:${dir}`,
          `[novelist] 《${path.basename(dir)}》的开关连着 ${LEASE_READ_FAIL_LIMIT} 拍都读不出来` +
            `（${probe.error}），租约已放掉，让别的窗口去试`,
          'info',
        )
        continue
      }
      // 读到了：失败计数归零（"连续"才有意义，中间成功一次就说明盘是活的）
      leaseReadFails.delete(dir)
      // 开关已经不是开着的了 → 放手，别再替它心跳。
      //
      // 这道检查必须在这里，不能只放在 drive 里：drive 挂在 agent 回到 idle 上，
      // 而"另一个窗口在面板里把开关关掉"这件事发生时，这边可能已经空闲很久、再也不会被叫醒。
      // 心跳是唯一一直在跑的东西，所以由它来看这一眼。
      // 不放手的后果不是"对面等 90 秒"——心跳会一直续租，对面重新打开开关时会被一个
      // 谁也放不掉的活租约永远挡在外面，直到这个进程退出。这是加租约才会出现的死法。
      if (!probe.auto.enabled) {
        releaseMine(dir)
        note(`lease-off:${dir}`, `[novelist] 《${path.basename(dir)}》的开关已经关了，租约已放掉`, 'info')
        continue
      }
      beatAndHold(dir, sid)
    }
    if (!heldLeases.size) stopTicker()
  }

  /**
   * 打一拍心跳；打不成就把租约从手上摘掉（下一次推进时重新抢）。
   *
   * 抽出来只为一件事：A7 的保守路径（读不出开关）和正常路径要打**完全一样**的这一拍。
   * 复制一份的话，以后改心跳语义时一定会漏掉其中一处。
   */
  function beatAndHold(dir, sid) {
    let alive = true
    try {
      alive = beatLease(dir, sid)
    } catch {
      // 心跳自己出异常不等于"被人抢走了"，继续持有，下一拍再试。
      alive = true
    }
    if (alive) return
    heldLeases.delete(dir)
    note(
      `lease-lost:${dir}`,
      `[novelist] 这本书的租约已经不在这边了（${dir}），下一次推进时会重新抢`,
      'warn',
    )
  }

  /** 记下"我手上有这个租约"，并按需把心跳定时器拉起来。 */
  function holdLease(dir, sid) {
    const me = String(sid || '')
    if (!dir || !me) return
    // key 一律 resolve 一遍：同一个目录可能在三个地方是三种写法（scanIndex 拼的、
    // dirFor 退化的、resolveProject 返回的——大小写和分隔符都可能不同）。
    // 不归一的话，shutdown 用 A 的写法 drop、drive 用 B 的写法 hold，
    // 手上就会留一个永远摘不掉的租约，心跳定时器再也不停。
    const key = path.resolve(String(dir))
    heldLeases.set(key, me)
    if (leaseTicker) return
    try {
      leaseTicker = setInterval(tickLeases, LEASE_BEAT_MS)
      if (leaseTicker && typeof leaseTicker.unref === 'function') leaseTicker.unref()
    } catch {
      // 没有定时器的环境（裁剪过的宿主）：退化成"只在 drive 每轮刷心跳"。
      // 少一层保险，比开不了自动推进强。
      leaseTicker = null
    }
  }

  /** 从手上摘掉（不删盘上那份——删不删由 releaseLease 判身份）。 */
  function dropLease(dir) {
    heldLeases.delete(path.resolve(String(dir || '')))
    if (!heldLeases.size) stopTicker()
  }

  /**
   * 放掉本进程为这本书攥着的租约。幂等，永不抛。
   *
   * @param session 手上没记着这个目录时，退而用这个会话 id 去试（比如 shutdown 拿到的是
   *   agent.id，而租约可能是本进程里**上一个**推这本书的会话写的）。
   *
   * 为什么到处都要调它：租约靠心跳续命，而心跳不看 `_auto.json` 的开关。
   * 谁忘了放手，"开关已经关了"这件事就只停在这一边——对面把开关重新打开时，
   * 会被一个谁也放不掉的活租约永远挡在外面（不是等 90 秒，是等到那个进程退出）。
   *
   * 身份核对（A9）：`heldLeases` 优先于调用方传进来的 session，这条**必须**带核对。
   * 原来的写法是 `const sid = heldLeases.get(key) || session` —— 手上记着 A 就不管调用方
   * 点的是谁，直接拿 A 去 releaseLease。于是两个会话都绑着同一本书时（父 agent 把某章派给
   * 子 agent 写过一次就够），会话 B 的一次 shutdown 能把会话 A **正在写**的那一轮租约删掉：
   * A 脚下的地板没了，任何一个窗口都能立刻抢进来，同一章又可能被写两遍。
   * 注释一直声称"只放本进程攥着的那一份"，代码却是在放"手上那一份"——两回事。
   *
   * 现在：调用方点名的会话和手上的不一致时**拒绝**（返回 false），并且连 dropLease 都不做
   * （把心跳摘掉等于让 A 的租约 90 秒后自然过期，同样是拆地板，只是慢一点）。
   * 不点名时才退回手上那一份——那正是 shutdown 之外那些调用点的用法。
   */
  function releaseMine(dir, session) {
    const key = path.resolve(String(dir || ''))
    const held = heldLeases.get(key) || ''
    const want = String(session || '')
    if (held && want && held !== want) {
      // 不是自己那一份：一个字节都不动，连心跳也不摘（摘了 A 的租约照样会过期）。
      note(
        `lease-not-mine:${key}`,
        `[novelist] 不放手：《${path.basename(key)}》的租约在会话 ${shortId(held)} 名下，` +
          `这次来放的是 ${shortId(want)}——放掉会让那边正在写的一轮失去互斥`,
        'warn',
      )
      return false
    }
    const sid = held || want
    if (!sid) return false
    try {
      releaseLease(key, sid)
    } catch {
      /* 放不掉就等它过期，别让收尾流程因为一个锁文件失败 */
    }
    dropLease(key)
    return true
  }

  /**
   * 把这个会话**手上所有**租约放掉。
   *
   * 和 releaseMine 的分工：releaseMine 要一个目录（"放掉这本书"），这个只要一个会话
   * （"这个人没了"）。会话消失时手上捏着哪几本书是记在 heldLeases 里的，而调用点
   * （agentForSlug 发现 agent 已经不存在）只有会话 id。
   *
   * 为什么必须放：心跳只看 `_auto.json` 的开关决定续不续租，**不看人还在不在**。
   * 会话没了、开关还亮着，本进程的定时器就会替一个不存在的会话一直续租——
   * 别的窗口把开关重新打开时，会被一个谁也放不掉的活租约挡到本进程退出为止。
   * 这不是"等 90 秒"的问题，是"永远"。
   *
   * （顺带记一笔：以前这件事是靠 drive 里那次误判的 shutdown 顺手完成的——它会把
   * `enabled` 写成 false，于是心跳走"开关关了"那条分支放手。修掉那个误判之后，
   * 这条清理就必须显式做，否则相当于把一个隐藏的副作用连同 bug 一起删掉了。）
   */
  function releaseSession(session) {
    const me = String(session || '')
    if (!me) return
    for (const [dir, sid] of [...heldLeases]) {
      if (sid !== me) continue
      releaseMine(dir, me)
    }
  }

  // 插件卸载 / 上下文销毁时把定时器收掉。不 unref 的环境里（见上），
  // 一个不清的 interval 会一直攥着事件循环。
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => stopTicker(), 'novelist: auto lease heartbeat')
    }
  } catch {
    /* 拿不到 effect 就算了：unref 过的定时器不拦进程退出 */
  }

  function runtime(agent) {
    const id = String((agent && agent.id) || '')
    if (!runtimeOf.has(id)) {
      runtimeOf.set(id, {
        queued: '',
        queuedAt: 0,
        // 最近一次会话事件是什么、什么时候。面板靠它回答"它到底动没动"。
        // "开关亮着但不动"最常见的两种原因——根本没排上队、或者排上了但 turn 卡住——
        // 只有看这两个字段才分得开，否则用户只能看到"已跑 0/3"然后一直等。
        lastEvent: '',
        lastEventAt: 0,
        // 最近一次抢租约的结果。跨进程的"另一个窗口在推"也属于"为什么不动"，
        // 而它完全不在这个进程的任何其他状态里——不留这一格，面板就只能显示"空转"。
        leaseOk: true,
        leaseWhy: '',
        // leaseWhy 是一整句中文人话，客户端**拆不开**它（想翻译就得做分词）。
        // 但"为什么没轮到我"的种类是枚举的（claimLease 的 how），把它单独交出去，
        // 英文界面才拼得出自己的那句话；why 留给兜底和未知的新种类。
        leaseHow: '',
      })
    }
    return runtimeOf.get(id)
  }

  /** 解析出 agent 正在写的书。书被删了、名字对不上，一律当没有。 */
  function bookFor(agent) {
    const id = String((agent && agent.id) || '')
    const slug = bookOf.get(id)
    if (!slug) return null
    try {
      const item = resolveProject(config, slug)
      dirKnown.set(id, item.dir)
      return { item, auto: readAuto(item.dir) }
    } catch {
      return null
    }
  }

  function liveAgent(id) {
    try {
      return ctx.agents.get(id) || null
    } catch {
      return null
    }
  }

  /**
   * 这本书的开关现在是不是开着。定位走轻量索引，解析不出来就当关着。
   *
   * 这个函数只是为了替换掉遍地的 `readAuto(resolveProject(config, x).dir).enabled`：
   * 那些调用点（pickAgent 的候选过滤、candidatesFor 每次轮询的每个会话、用户插话判定）
   * 都在热路径上，而它们要的只是"一个布尔"。
   */
  function autoOn(slug) {
    const hit = locate(config, slug)
    return Boolean(hit && readAuto(hit.dir).enabled)
  }

  /**
   * 这本书可能落在哪几个目录——被复制出来的副本会各占一个。
   *
   * 只给"关开关 / 清零 / 调上限"这类**落到几本上都安全**的动作用：它们的共同点是
   * 只会让更多东西停下来，不会让谁开始写。**开**的时候必须唯一，那是 configure 里
   * 另一条分支的事（开错书 = 正文写进另一本，而回执一切正常）。
   */
  function dirsFor(hit) {
    const out = [hit.dir]
    let index = []
    try {
      index = scanIndex(config) || []
    } catch {
      return out
    }
    for (const e of index) {
      if (out.includes(e.dir)) continue
      // 副本的特征是"novel.json 里的 slug 没跟着目录名改"（整目录复制过来，内容还是原来那份）。
      // 坏掉的 novel.json 没有 slug 可言，只能按目录名认——那时 dirSlug 就是它在书库里的名字。
      if (e.broken ? e.dirSlug === hit.slug : e.slug === hit.slug) out.push(e.dir)
    }
    return out
  }

  /**
   * 这个会话绑着的那本书**在哪**。
   *
   * 和 bookFor 的区别是它允许"书已经解析不出来了"——那正是最需要它的时候。
   * 四级依次退化，每一级都比上一级更贵，但都比"什么都不做"便宜：
   *   ① 上次记下的目录还在（复制/改坏都还在这条路上）；
   *   ② 按 slug / 目录名在索引里找（**包含 broken 条目**：novel.json 坏了但书还在）；
   *   ③ 按 `_auto.json` 里的 sessionId 反查（目录被改名**并且**内容也坏了时才用得上，
   *      因为那时 slug 和目录名两条线索都断了，只剩"这本书上次是我在跑"这一条）；
   *   ④ 最后才走完整解析。
   */
  function dirFor(agent) {
    const id = String((agent && agent.id) || '')
    const slug = bookOf.get(id) || ''
    const known = dirKnown.get(id) || ''
    const alive = (dir) => Boolean(dir) && (fs.existsSync(autoFile(dir)) || fs.existsSync(path.join(dir, 'novel.json')))
    if (alive(known)) return known
    let index = []
    try {
      index = scanIndex(config) || []
    } catch {
      index = []
    }
    if (slug) {
      const hit = index.find((e) => e.slug === slug || e.dirSlug === slug)
      if (hit) {
        dirKnown.set(id, hit.dir)
        return hit.dir
      }
    }
    if (id) {
      // 同一个会话可能在历史上跑过好几本书（用户换过书），`_auto.json` 里的 sessionId
      // 会同时留着好几条。取**最近动过的**那一条：那是它最后在推的书，
      // 拿错的话关掉的就是一本已经不跑了的书的开关，而真正要停的那本还亮着。
      let best = null
      for (const e of index) {
        if (e.broken) continue
        let auto = null
        try {
          auto = readAuto(e.dir)
        } catch {
          continue
        }
        if (!auto || auto.sessionId !== id) continue
        if (!best || String(auto.lastAt || '').localeCompare(String(best.lastAt || '')) > 0) {
          best = { dir: e.dir, lastAt: auto.lastAt }
        }
      }
      if (best) {
        dirKnown.set(id, best.dir)
        return best.dir
      }
    }
    try {
      const item = resolveProject(config, slug)
      dirKnown.set(id, item.dir)
      return item.dir
    } catch {
      return ''
    }
  }

  /** 把开关关掉（不动计数）。理由写进 lastError，好在面板上看出来为什么停了。 */
  function shutdown(agent, reason) {
    const rt = runtime(agent)
    rt.queued = ''
    rt.queuedAt = 0
    // 这里以前是 `const book = bookFor(agent); if (!book || !book.auto.enabled) return`：
    // 书一旦解析不出来，"关开关"这件事就跟它一起消失了，于是 enabled:true 一直亮着，
    // 而每次 drive 都只是默默返回一句理由——面板上看不到任何东西。
    // 关一个开关不需要读懂那本书，只需要知道它在哪个目录。
    const dir = dirFor(agent)
    if (!dir) return
    // 停下来的会话要把手上的租约放掉：不放的话，另一个窗口要白等 90 秒才敢接管，
    // 而用户看到的正是"我关了个窗口，小说就卡住了"。
    // releaseMine 只放本进程攥着的那一份（并且会让 releaseLease 核对盘上写的 session），
    // 因为 `dirsFor` 连副本一起列，而副本可能正被另一个窗口推着。
    const me = String((agent && agent.id) || '')
    const dropLeaseFor = (target) => releaseMine(target, me)
    // 连副本一起关：整目录复制出来的书会连 `_auto.json` 一起带走（enabled 和 sessionId
    // 都在里面），只关原件的话，副本会在下一次重启时被当成"开着没人推"的书恢复起来，
    // 于是一本停掉的书自己又写起来了。关这个动作落到几本上都安全，所以宁可多关。
    for (const target of dirsFor({ dir, slug: bookOf.get(me) || '' })) {
      // 顺序是**先写开关、后放租约**，不能反。反过来的话：租约一空，另一个窗口立刻抢进来
      // 排一轮，而它读到的 `enabled` 还是 true——那一步要么白排，要么它已经开始写了，
      // 而这本书其实已经被关掉。先关开关，对面这一整段时间都在"租约在别人手上"的状态里，
      // 只会回一句"稍后再试"，什么都不会做。
      if (readAuto(target).enabled) {
        writeAuto(target, { enabled: false, lastError: reason, lastAt: new Date().toISOString() })
      }
      dropLeaseFor(target)
    }
  }

  /**
   * 跑一轮：检查所有前提，然后排一条消息。
   *
   * 这里的顺序是有讲究的——先看"能不能跑"，再看"要不要跑"，最后才写状态。
   * 任何一步提前把 done 加一，都会在一次失败后留下一个凭空的计数。
   */
  function drive(agent) {
    const rt = runtime(agent)
    if (!agent || agent.status !== 'idle') return { started: false, why: 'agent 不是 idle' }
    // 每一轮真正要写东西之前，先把工具面给它打开：按需模式下除入口外的工具都挂着
    // `when`，没解锁的话这一步里模型看不见 novel_context / novel_write，跑完只会回一句
    // "没有可用的写作工具"。这里是 drive 的唯一入口，所以放这一处就够。
    try {
      surface?.unlock?.(String(agent.id), { slug: bookOf.get(String(agent.id)) || '' })
    } catch {
      /* 解锁失败不该挡住推进 */
    }
    if (rt.queued) {
      // 兜底：万一宿主把已 claim 的消息丢了、却以 stop 收尾（不产生 user/message），
      // 这个标记会一直留着，开关就永远不动了。超过 5 分钟当它丢了，清掉继续推。
      // 正常路径根本用不到：消息被接走时 user/message 会当场清掉标记。
      const waited = Date.now() - (Number(rt.queuedAt) || 0)
      if (waited < STALE_QUEUE_MS) return { started: false, why: '上一轮还没被接走' }
      rt.queued = ''
      rt.queuedAt = 0
    }

    // 先分清"这个会话还没绑定过任何一本书"和"绑着了但解析不出来"。这两件事必须分开，
    // 否则重启之后会**误关一本完好的书**。
    //
    // 以前这里直接 `if (!book) shutdown(agent, '这本书现在读不出来了…')`——把"这个会话
    // 还没绑定过"和"绑定坏了"当成同一件事。而 bookOf（会话 → 书名）只是内存状态，DSH 一
    // 重启就空了；dirFor 的第③级退化又是拿 `_auto.json` 里的 sessionId 反查目录——会话 id
    // 是持久的，`_auto.json` 里还写着它，于是重启后**任何一次 idle** 都能"定位"到一本
    // 完好的书：dir 查得出来、enabled 亮着，当场关掉，理由还写着"这本书现在读不出来了"。
    // 书一点问题都没有，用户看到的是绿点自己灭了，只会以为稿子坏了。
    //
    // 恢复流程（resumePending）确实会把它补回来——装上驱动时、agent/created、工具调用、
    // 开关操作都会叫它一次。但它是**异步**的（resolveSession 里要 await），一次只接一本，
    // 每次之间还有 15 秒冷却。于是这三种真实时机都会漏：
    //   ① agent/created 触发恢复之后、promise 结算之前，宿主已经把 agent 置成 idle 了，
    //      这个 idle 回调比 bind() 先跑（新建对话后最常见）；
    //   ② 开着两本书时一次只接得回一本，另一本的 sessionId 还指着某个会话，
    //      那个会话一 idle 就中招；
    //   ③ 开机那一刻 agents.list() 还是空的（会话还没恢复出来），恢复直接放弃等下一次触发。
    // 这三种情况下书都是健康的，所以：bookOf 里没有条目 = 正常状态，一个字节都不写。
    const boundSlug = String(bookOf.get(String((agent && agent.id) || '')) || '')
    if (!boundSlug) {
      return {
        started: false,
        why: '这个对话还没跟哪本书绑定过（绑定只是内存状态，重启后要等恢复流程把它接回来；在这里调一次 novel_ 工具也会绑上）',
      }
    }

    const book = bookFor(agent)
    if (!book) {
      // 绑着 slug 却解析不出来——**这才是真坏了**：目录被改名、被复制成两份（slug 撞车）、
      // novel.json 被手改坏，这三种情况下 resolveProject 都会抛，而 `_auto.json` 里的
      // enabled 还亮着。以前这里只 return 一句理由——面板上没有这一行，于是"开关亮着、
      // 字一个不出"一直没人能解释。现在把开关关掉（不依赖解析，见 dirFor），并把原因
      // 写进 lastError，面板上才看得出为什么停了。
      const dir = dirFor(agent)
      if (dir && readAuto(dir).enabled) {
        shutdown(
          agent,
          '这本书现在读不出来了（目录被改名/复制，或 novel.json 被改坏），自动推进停下了；修好之后重新打开开关',
        )
      }
      // 理由不能再说"不知道在写哪本书"——slug 有，是它解析不出来。两句话混成一句，
      // 下次查这个问题的人会先去翻绑定，而绑定是好的。
      return { started: false, why: `《${boundSlug}》现在解析不出来（目录被改名/复制，或 novel.json 被改坏）` }
    }
    const { item, auto } = book
    if (!auto.enabled) {
      // 开关关着。但我手上可能还攥着这本书的租约——那多半是**另一个窗口**刚在面板里
      // 关的（同一个 `_auto.json`）。这一行是"关一个窗口的开关，另一个窗口的租约跟着放"
      // 的即时版本；慢的那个版本在 tickLeases 里（每 30 秒看一次开关）。
      // 不放的后果见 releaseMine 的注释：对面重新打开时会被一个活租约永远挡着。
      releaseMine(item.dir, String(agent.id || ''))
      return { started: false, why: '开关是关的' }
    }
    // 换人还没落定的：如果"我"就是登记要接手的那一个、而旧会话这一轮已经收尾了，
    // 就在这里把它落定，接着往下推（A8）。必须放在 holder 检查**之前**——
    // 那道检查用的是 bind 之前的旧绑定，会把接手的人挡回去，而这里已经没什么好等的了。
    const took = flushTakeover(item.slug)
    if (took && String(took.id) !== String(agent.id || '')) {
      return { started: false, why: `这本书刚换到会话 ${String(took.id).slice(-6)} 上了` }
    }
    // 一本书同一时刻只允许一个会话在推。两个会话都调过这本书的 novel_ 工具时
    // （比如父 agent 把某一章派给子 agent 写过一次），两边都会在 idle 时排消息，
    // 同时写第 N 章，后落的覆盖先落的，`done` 还会双倍涨、`_auto.json` 互相盖。
    const holder = agentForSlug(item.slug)
    if (holder && String(holder.id) !== String(agent.id)) {
      // 只拒绝自己，**不写文件**：这本书的开关是共享的，
      // 这边的 shutdown 会把正在跑的那个会话一起关掉，变成"两边都不动"。
      return { started: false, why: `这本书已经绑在另一个会话上（${holder.id}）` }
    }
    if (auto.done >= auto.maxChapters) {
      shutdown(agent, `已经跑满 ${auto.maxChapters} 轮上限`)
      return { started: false, why: '到上限了' }
    }

    // ---- 跨进程租约：谁在推这本书 ----
    // 上面那条 in-process 检查管的是"同一个进程里两个会话抢一本书"。两个 DSH 窗口各有
    // 自己的 bookOf，谁也看不见谁，于是两边都会排一步、都写第 N 章——那才是这层租约要解决的。
    // 放在这个位置而不是更早：前面那些 return 都是"这一轮本来就不该排"，
    // 走一遍租约只是白写盘；能走到这里的一定是"有活要干"。
    const sid = String(agent.id || '')
    const lease = claimLease(item.dir, sid)
    rt.leaseOk = lease.ok
    rt.leaseWhy = String(lease.why || '')
    // 种类也要记：stateOf 只读这一份运行时状态，不记就只剩那句中文 why 可给。
    rt.leaseHow = String(lease.how || '')
    if (!lease.ok) {
      // **绝不 shutdown**：这本书的开关是共享的（`_auto.json` 里那一个 enabled），
      // 这边关掉会把对面正在跑的那个窗口一起停掉，变成"两边都不动"——
      // 和上面 holder 那条"只拒绝、不写文件"是同一个理由。
      // 也不动 queued：我们压根没排过东西。
      note(`lease-hold:${item.dir}`, `[novelist] 这本书暂时推不了：${lease.why}`, 'info')
      return { started: false, why: lease.why, lease: 'held' }
    }
    if (lease.degraded) {
      // 降级：租约文件根本动不了（只读盘、杀毒锁着、目录没了）。照旧跑，但要留一句
      // 人能看懂的话——这种状态下两个窗口有可能同时动手，查问题的人得知道是哪一层塌了。
      note(`lease-degraded:${item.dir}`, `[novelist] ${lease.why}`, 'warn')
    }
    holdLease(item.dir, sid)

    const stages = planStages(item.project)
    if (!stages.length) {
      shutdown(agent, '这本书该有的都有了——构想、人物、人设、世界、大纲、细纲、正文都没缺口')
      return { started: false, why: '没有可推进的步骤' }
    }
    const stage = stages[0]

    const message = autoMessage(renderStagePrompt(stage, item.project, auto))
    // 先占位、再排队。顺序反过来的话会漏一个洞：followup 的同步段里可能触发
    // agent/error（比如 turn/start 落盘被拒），那时 shutdown 会把 queued 清掉，
    // 而我们在它之后又把 id 写回去 —— 留下一个永远不会被接走的标记，
    // 之后每一次 drive 都只会回"上一轮还没被接走"。
    rt.queued = message.id
    rt.queuedAt = Date.now()
    try {
      agent.followup(message)
    } catch (error) {
      rt.queued = ''
      rt.queuedAt = 0
      shutdown(agent, `排队失败：${error && error.message ? error.message : String(error)}`)
      return { started: false, why: '排队失败' }
    }
    // 同步段出过错的话，shutdown 已经把 queued 清干净了。
    // 这时候不能再往下写 `lastError: ''`，否则把它的原因盖成空。
    if (!rt.queued) return { started: false, why: '排队后立刻出错' }

    // 计数在这一刻写死：之后哪怕模型写崩了，也不能重跑同一步而把步数算丢——
    // 用户看到的"2/3"必须和真实发生的轮次一致。
    //
    // 这里传的是**函数**而不是 `auto.done + 1`：`auto` 是 drive 开头读到的那一份，
    // 而真正的读-改-写在 writeAuto 的锁里面。两个进程同时推这本书时，字面量写法会让
    // 两边都读到 1、都写 2——两次推进只涨一次，上限永远到不了。函数写法把"读"落进
    // 临界区，谁先谁后就由锁来排。
    //
    // 用 writeAutoEx 而不是 writeAuto，只为了这一件事：写失败时**别装成功**。
    // 读不出来 / 盘满的时候 `done` 根本没涨，而下面那句日志和返回的 done 会照实说"没写进去"，
    // 否则面板上看到的是一串自洽的假数字（A10 同一类问题的另一面）。
    const wrote = writeAutoEx(item.dir, (cur) => ({
      done: cur.done + 1,
      stage: stage.key,
      stageLabel: stage.label,
      autoChapter: stage.card ? Number(stage.card.no) || 0 : cur.autoChapter,
      lastAt: new Date().toISOString(),
      lastError: '',
    }))
    const after = wrote.value
    if (!wrote.ok) {
      note(
        `write-fail:${item.dir}`,
        `[novelist] 自动推进的计数没写进磁盘（${wrote.error}）：这一步照常跑了，` +
          '但"已经跑满几轮"的上限这次没涨，面板上会看到 writeError',
        'warn',
      )
    }
    ctx.logger?.info?.(
      `[novelist] 自动推进：《${item.project.title}》${stage.label}（${after.done}/${after.maxChapters}）`,
    )
    return {
      started: true,
      stage: stage.key,
      label: stage.label,
      chapter: stage.card ? Number(stage.card.no) || 0 : 0,
      done: after.done,
      max: after.maxChapters,
      left: Math.max(0, stages.length - 1),
    }
  }

  // ---- 事件接线 ----
  // 「哪个会话最近有真人说话」——这是判断"用户此刻在哪个对话里"最可靠的信号。
  // 用它的原因：面板是浏览器里的浮层，HTTP 请求不带会话身份；而用户点开关之前，
  // 几乎一定在那个对话里说过话。绑错会话的后果是"开关亮着、字一个不出"，
  // 而用户完全看不出发生了什么，所以宁可多记一个时间戳。
  // 「哪个会话最近有真人说话」——判断"用户此刻在哪个对话里"的信号之一。
  // 同时记下**他说了什么**：面板的「发到」下拉里只写 id 后六位（6a346b）根本认不出
  // 是哪个对话——所有会话的工作区还都一样。拿最后那句话当名字，人一眼就认出来。
  const lastHumanAt = new Map()
  const lastHumanText = new Map()
  const lastEventAt = new Map()

  ctx.on('agent/created', ({ agent }) => {
    runtime(agent)
    // 新对话建出来的这一刻，正是"重启时没人、现在有人了"那个窗口。
    // 恢复只能试一次的话，这个窗口一过就永远补不上了（见 resumePending）。
    resumePending({ allowCreate: false })
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const id = String((agent && agent.id) || '')
    // 会话没了 = 它手上那些租约该放掉。不放的话，用户关掉一个对话之后要等 90 秒
    // 才能让另一个窗口接上这本书——而那 90 秒里没人推，表现就是"关了个窗口，
    // 小说自己卡住了"，而用户根本不会把这两件事联系起来。
    for (const [dir, sid] of [...heldLeases]) {
      if (sid !== id) continue
      try {
        releaseLease(dir, sid)
      } catch {
        /* 放不掉就等它过期（LEASE_MS） */
      }
      dropLease(dir)
    }
    bookOf.delete(id)
    dirKnown.delete(id)
    runtimeOf.delete(id)
    // 等着接手、而"接手的那个"正是这个会话的：作废——人没了，接不了。
    for (const [slug, pend] of [...pendingTakeover]) {
      if (String(pend.agentId) === id) pendingTakeover.delete(slug)
    }
    // 反过来：这个会话可能正是"旧主"，而它这一轮再也不会走到 idle 了（窗口被用户关掉）。
    // 那就把等着的换人在这里落定，并且真的去推一轮——不推的话，新会话会一直等一个
    // 永远不会到来的 idle，表现是"换了个对话，小说从此不动"（A8）。
    for (const took of flushPendingFor(id)) {
      try {
        drive(took)
      } catch {
        /* 推不动就等下一次 idle */
      }
    }
  })

  ctx.on('agent/error', ({ agent }) => {
    shutdown(agent, '这一轮出错了，自动推进已暂停')
  })

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    // idle 是唯一的推进点：turn 结束、工具跑完、agent 回到静止。
    // 在 running 时排消息只会排在当前 turn 后面，看起来"没反应"。
    //
    // 先落定"推迟的换人"（A8）：这个 idle 很可能正是旧会话那一轮写完之后的那一下。
    // 接手的人可能是**另一个**会话，而它一直闲着、不会再有 idle 事件——所以必须在这里
    // 替它推一轮，否则换人就等于把书停了。顺序也必须是"先落定、后推自己"：
    // 落定之后 bookOf 已经换人，下面那次 drive(旧会话) 会被 holder 检查挡回去，
    // 不会再排出第二步。
    let took = []
    try {
      took = flushPendingFor(String((agent && agent.id) || ''))
    } catch {
      took = []
    }
    for (const owner of took) {
      try {
        drive(owner)
      } catch (error) {
        shutdown(owner, `推进时出错：${error && error.message ? error.message : String(error)}`)
      }
    }
    try {
      drive(agent)
    } catch (error) {
      shutdown(agent, `推进时出错：${error && error.message ? error.message : String(error)}`)
    }
  })

  ctx.on('session/event', (session, event) => {
    const agent = (() => {
      try {
        return ctx.agents.get(session.id) || null
      } catch {
        return null
      }
    })()
    if (!agent || agent.session !== session) return
    const rt = runtime(agent)
    rt.lastEvent = String((event && event.type) || '')
    rt.lastEventAt = Date.now()
    lastEventAt.set(String(session.id), Date.now())

    if (event.type === 'user/message') {
      const source = event.data && event.data.source ? event.data.source : {}
      const id = event.data && event.data.id ? String(event.data.id) : ''
      const kind = String(source.kind || '')
      if (kind === 'novelist-auto') {
        // 自己排的那条被接走了：一轮正式开始，队列空了但 turn 在跑
        if (id && id === rt.queued) {
          rt.queued = ''
          rt.queuedAt = 0
        }
        return
      }
      // 只有**真正的用户输入**才算"人插话了"。
      //
      // 这条判据必须用白名单。宿主自己会往会话里追加 user/message：
      //   runtime-context（运行上下文一变就追加）、time-context（默认每 10 分钟一次）、
      //   model-selection（换模型时的提示条）
      // 用 `!== 'novelist-auto'` 当判据的话，跑到第 10 分钟那条时间上下文就会让驱动
      // 判定"检测到你在对话里说话了"然后自己关掉——用户什么都没做，理由还是假的。
      if (kind !== 'user') return
      // 真人说话了：这个会话就是"用户此刻在用的那个"，点开关时优先往它发。
      // 顺带记下这句话本身——面板要靠它来认对话（只显示 id 后六位没人认得出）。
      const sid = String(session.id)
      lastHumanAt.set(sid, Date.now())
      const blocks = (event.data && Array.isArray(event.data.content) ? event.data.content : [])
      const said = blocks
        .filter((b) => b && (b.type === 'text' || typeof b.text === 'string'))
        .map((b) => String(b.text || ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (said) lastHumanText.set(sid, said.slice(0, 30))
      // 用 autoOn(slug) 而不是 bookFor(agent)：这里只问"开着吗"，
      // 而 bookFor 会为了回答这一个布尔把整本 novel.json 解析一遍——
      // 用户每说一句话都付一次这个成本，596 KB 的书是 1.5 ms。
      const boundSlug = bookOf.get(String(agent.id)) || ''
      if (boundSlug && autoOn(boundSlug)) {
        rt.queued = ''
        rt.queuedAt = 0
        shutdown(agent, '检测到你在对话里说话了，自动推进已暂停（要接着跑就再点一下开关）')
      }
      return
    }

    if (event.type === 'turn/end') {
      const reason = event.data && event.data.reason ? event.data.reason : {}
      const kind = String(reason.kind || '')
      // 宿主的 TurnEndReason 只有这几个：completed / aborted / blocked / error /
      // max-tokens / interrupted / forked（**没有 stop**——按 'stop' 判断等于恒真，
      // 那正是上一版写错的地方）。
      //
      // 什么时候必须清排队标记：只有"这一轮没真正跑起来"的几种。那时候我们排的消息
      // 可能已经被 claim、却还没来得及 append 成 user/message，于是 user/message 那条
      // 清理路径永远不会触发，标记留在这里，之后每次 drive 都只会回"上一轮还没被接走"，
      // 而面板上开关还亮着——只有重启能救。
      //
      // completed / max-tokens 不能清：这两种说明这一轮正常跑完了，而真跑的是**别的**
      // 消息（比如宿主每 10 分钟注入的 time-context）。我们自己排的那条还在队列里等，
      // 这时候清掉标记，下一次 idle 会再排一条同样的指令——同一章写两遍、done 涨两次。
      const NOT_STARTED = new Set(['blocked', 'error', 'aborted', 'interrupted', 'forked'])
      if (NOT_STARTED.has(kind)) {
        rt.queued = ''
        rt.queuedAt = 0
      }
      if (kind === 'max-tokens') {
        shutdown(agent, '这一轮撞到输出上限被截断了，自动推进已暂停')
        return
      }
      if (kind === 'aborted' || kind === 'interrupted') {
        shutdown(agent, '这一轮被中断了，自动推进已暂停')
        return
      }
    }
  })

  // ---- 对外的读写口（按 slug，因为面板只知道书名，拿不到 agentId）----

  /**
   * 挑一个 agent。
   *
   * 顺序：
   *   1. 调用方点名的那个（面板「发到」下拉里选的）
   *   2. **上次绑着这本书、还活着的那个**——同一本书的自动推进应该一直在同一个对话里跑，
   *      每开一次就换一个对话，等于把正文撒得满处都是
   *   3. 只有一个会话
   *   4. 还没绑书的
   *   5. 最后才用"最近有真人说话"兜底
   *
   * 第 5 条以前排第一，是个错：**用户最近说话的那个对话，通常就是他正在聊天的那个**。
   * 把小说流水线塞进他正在聊天的对话里，指令和正文会当成对话的一部分刷出来——
   * 他要的是"我的小说在那个对话里跑"，不是"我的聊天被小说占满"。
   * 每一级都跳过"已经绑着另一本书、而那本书的自动还开着"的会话。
   *
   * `accept` 是给恢复流程用的额外门槛（别抢正在跑一轮的会话、别抢已经绑在别的书上的）。
   * 它只作用在 2/3/4 三级上：第 1 级是用户自己在面板里点名的，点名就该照办。
   */
  function pickAgent(preferId, forSlug, accept) {
    let list = []
    try {
      list = ctx.agents.list() || []
    } catch {
      return null
    }
    const want = String(preferId || '')
    if (want) {
      const picked = list.find((a) => String(a.id) === want)
      if (picked) return picked
    }
    const mine = String(forSlug || '')
    const busyElsewhere = (a) => {
      const slug = bookOf.get(String(a.id))
      // 绑的就是这本书不算"在别处忙"——开关刚写盘就已经是 enabled 了，
      // 不排掉它的话，每一次 configure 都会把自己的候选全部判成忙，然后把开关退回去。
      if (!slug || slug === mine) return false
      return autoOn(slug)
    }
    const ok = (a) => !busyElsewhere(a) && (typeof accept !== 'function' || accept(a))
    // 2. 上一次绑着这本书的那个会话
    if (mine) {
      const prev = list.find((a) => bookOf.get(String(a.id)) === mine && ok(a))
      if (prev) return prev
    }
    // 3. 只有一个会话
    if (list.length === 1 && ok(list[0])) return list[0]
    // 4. 空闲的里面挑"最久没说过话"的。
    // 这一条是这次事故的关键：用户正在聊天的那个对话刚刚说过话，把它排在后面，
    // 小说就不会刷进他的聊天里。以前这里挑的是"从没绑过书的"，看起来更"干净"，
    // 但和"别打扰正在聊的那个"没关系。
    const idle = list.filter(ok)
    if (idle.length) {
      idle.sort((a, b) => (lastHumanAt.get(String(a.id)) || 0) - (lastHumanAt.get(String(b.id)) || 0))
      return idle[0]
    }
    // 5. 兜底：全都忙着。返回 null，由 configure 把开关退回去并说明。
    return null
  }

  /**
   * 能执行这本书的会话清单（面板用它让用户直接点选）。
   *
   * 面板浮在浏览器里，HTTP 请求本身不带会话身份，所以"往哪个对话发"要么靠
   * "最近有真人说话"推断，要么由用户点名。这个是后者要用的数据。
   */
  function candidatesFor(slug) {
    const want = String(slug || '')
    try {
      return (ctx.agents.list() || []).map((a) => {
        const id = String(a.id)
        const bound = bookOf.get(id) || ''
        // 这个列表是**每次轮询**都要重新算的，所以"这本书开着吗"也必须走轻量定位：
        // 以前每个会话每 3 秒都把各自那本书的 novel.json 解析一遍，会话越多越贵。
        const busyElsewhere = Boolean(bound && bound !== want && autoOn(bound))
        return {
          id,
          short: id.slice(-6),
          cwd: String((a.session && a.session.meta && a.session.meta.cwd) || ''),
          status: String(a.status || ''),
          lastHumanAt: lastHumanAt.get(id) || 0,
          lastText: lastHumanText.get(id) || '',
          boundSlug: bound,
          busyElsewhere,
        }
      })
    } catch {
      return []
    }
  }

  /** 找绑在这本书上的 agent。 */
  function agentForSlug(slug) {
    const want = String(slug || '').trim()
    if (!want) return null
    for (const [id, bound] of [...bookOf]) {
      if (bound !== want) continue
      const agent = liveAgent(id)
      if (agent) continue
      // 这个会话已经没了（被关掉/被删），但它可能还攥着这本书的租约。不放的话
      // 本进程的心跳会替一个不存在的会话一直续租——见 releaseSession 的注释。
      releaseSession(id)
      bookOf.delete(id)
      dirKnown.delete(id)
    }
    // 第二遍找活着的那个：上面一遍顺手清理，不在这里 return，是因为遍历中删 Map
    // 的键虽然允许，但"边删边返回第一个活人"会让清理只做到一半。
    for (const [id, bound] of bookOf) {
      if (bound !== want) continue
      const agent = liveAgent(id)
      if (agent) {
        // 这一刻起每一轮都由它来写，所以工具面必须对它打开（见 installAutoDriver 的注释）。
        // unlock 本身是幂等的：已经在册就一次盘都不碰。
        try {
          surface?.unlock?.(String(agent.id), { slug: want })
        } catch {
          /* 解锁失败不该挡住推进 */
        }
        return agent
      }
    }
    return null
  }

  /**
   * 这本书眼下有没有"正在写这一轮"的会话（A8 的判据）。
   *
   * 两路都要看，缺一路就会漏：
   *   · `heldLeases`：真正拿着租约的那个——正常情况下就是它；
   *   · `bookOf`：绑在这本书上的会话——它可能刚抢到租约、心跳还没写、或者租约恰好被
   *     判过期了（心跳丢一拍），可它的 turn 明明在跑。只看租约的话，bind 会把地板从一个
   *     正在写的人脚下抽走。
   * "running" 用 agent.status 判，和 drive 第一道闸门同一个口径（drive 只在 idle 时推进）。
   */
  function runningHolderFor(leaseKey, slug, me) {
    const ids = new Set()
    if (leaseKey) {
      const held = heldLeases.get(leaseKey)
      if (held) ids.add(String(held))
    }
    const want = String(slug || '')
    if (want) {
      for (const [id, bound] of bookOf) if (bound === want) ids.add(String(id))
    }
    for (const id of ids) {
      if (id === String(me || '')) continue
      const a = liveAgent(id)
      if (a && String(a.status) === 'running') return a
    }
    return null
  }

  /**
   * 把 agent 绑到一本书上。一本书同时只该有一个会话在推它。
   * dir 顺手记下：关开关的时候要用它，而那时候这本书可能已经解析不出来了（见 dirFor）。
   *
   * 两个出口（A8）：
   *   · 旧会话**没在跑** → 立刻接管（bindNow），行为和以前一样，不白等 90 秒；
   *   · 旧会话**正在 running** → 推迟到它这一轮收尾（登记进 pendingTakeover），
   *     这一轮既不动租约也不动绑定，所以新会话不会被排上"同一步"。
   *
   * @param patch 接管落定之后要顺手写进 `_auto.json` 的那几个字段（sessionId / cwd / …）。
   *   推迟时先存着，等真的接手再写——提前写等于对外宣布"这本书归新会话了"，而租约和
   *   正在写的那一轮都还在旧会话手上。
   * @returns true = 已经接管；false = 推迟了（调用方不该再自己去 drive 或写 sessionId）
   */
  function bind(agent, slug, dir, patch) {
    if (!agent || !slug) return false
    const want = String(slug)
    const me = String(agent.id)
    const leaseKey = dir ? path.resolve(String(dir)) : ''
    const running = runningHolderFor(leaseKey, want, me)
    if (running) {
      // 旧会话这一轮还在写：**什么都不动**。租约留着（它是那一轮的互斥凭据），
      // 绑定也不改（agentForSlug 继续返回旧的人，于是 drive 里那道 in-process 检查会把
      // 新会话挡回去，不会有人被排上第二步）。
      pendingTakeover.set(want, {
        agentId: me,
        dir: String(dir || ''),
        from: String(running.id),
        patch: patch && typeof patch === 'object' ? { ...patch } : null,
        at: Date.now(),
      })
      note(
        `takeover:${want}`,
        `[novelist] 《${want}》正由会话 ${shortId(running.id)} 写这一轮，换人推迟到它收尾之后` +
          '（不重排同一步）',
        'info',
      )
      return false
    }
    pendingTakeover.delete(want)
    bindNow(agent, want, dir)
    return true
  }

  /** 真正的接管：摘旧绑定、收回本进程的旧租约、登记新绑定。调用前必须确认旧会话不在跑。 */
  function bindNow(agent, slug, dir) {
    const want = String(slug)
    const me = String(agent.id)
    // 同一本书被两个会话碰过时，旧绑定要摘掉：留着的话 agentForSlug 只看得到先绑的那个，
    // 后绑的会话每轮都被判"已经绑在另一个会话上"，而面板上的 bound 指向的又是前一个。
    for (const [id, bound] of [...bookOf]) {
      if (id !== me && bound === want) {
        bookOf.delete(id)
        dirKnown.delete(id)
      }
    }
    // 这本书在本进程里**换了推的人**（面板里改了"发到"哪个对话、或者恢复流程选了另一个会话）：
    // 旧那个人手上的租约已经永远轮不到它用了——drive 第一道 in-process 检查就会把它挡回去
    // （那时 agentForSlug 返回的已经是新的人）。留着它，新的人就要白等一个完整的过期周期
    // （90 秒），而用户看到的正是"换了个对话，小说就卡住了"——这是加租约之前不存在的新坑，
    // 所以必须在这里收回来。只收回本进程的：别人的租约由 releaseLease 判身份，碰不到。
    const leaseKey = dir ? path.resolve(String(dir)) : ''
    if (leaseKey) {
      const prev = heldLeases.get(leaseKey)
      if (prev && prev !== me) {
        try {
          releaseLease(leaseKey, prev)
        } catch {
          /* 收不回来就等它过期（LEASE_MS） */
        }
        dropLease(leaseKey)
      }
    }
    bookOf.set(me, want)
    if (dir) dirKnown.set(me, String(dir))
    runtime(agent)
  }

  /**
   * 把一条"推迟的换人"落定（A8）。返回真正接手过去的 agent，没落定就返回 null。
   *
   * 只做绑定/租约这一半，**不**在这里 drive：调用方决定要不要接着推——
   *   · drive() 里调它，是因为"我"就是接手的人，接着推当前这一轮就行；
   *   · idle 回调里调它，是因为来的是**另一个**人，它得被单独叫一次。
   */
  function flushTakeover(slug) {
    const key = String(slug || '')
    if (!key) return null
    const pend = pendingTakeover.get(key)
    if (!pend) return null
    // 旧会话还在跑：继续等。这一等不是白等——等的是那一轮的落盘，
    // 等不到就换人等于把"同一步"重排给两个人，而那正是要修的东西。
    const oldAgent = pend.from ? liveAgent(String(pend.from)) : null
    if (oldAgent && String(oldAgent.status) === 'running') return null
    const agent = liveAgent(pend.agentId)
    if (!agent) {
      // 要接手的那个会话没了：这条排队作废（旧绑定原样留着，下一次配置会重新挑人）。
      pendingTakeover.delete(key)
      return null
    }
    pendingTakeover.delete(key)
    bindNow(agent, key, pend.dir)
    // 这一刻才把"这本书归这个对话"写进盘。推迟期间写它的话，dirFor 的第③级反查和
    // resumePending 的"上次那个对话"都会指向一个还没真正接手的人。
    if (pend.dir && pend.patch) writeAuto(pend.dir, pend.patch)
    note(
      `takeover-done:${key}`,
      `[novelist] 《${key}》换人接手：会话 ${shortId(pend.from)} 这一轮已经收尾`,
      'info',
    )
    return agent
  }

  /** 把"以某个会话为旧主"的推迟换人都试一遍（它空闲了/被销毁了）。返回接手名单。 */
  function flushPendingFor(oldAgentId) {
    const out = []
    const old = String(oldAgentId || '')
    if (!old) return out
    for (const [slug, pend] of [...pendingTakeover]) {
      if (String(pend.from) !== old) continue
      const took = flushTakeover(slug)
      if (took) out.push(took)
    }
    return out
  }

  /** 这本书接下来还要做哪些步——面板拿它显示清单，也让用户知道"3 步够不够"。 */
  function stageView(project) {
    try {
      return planStages(project).map((s) => ({ key: s.key, label: s.label, need: s.need }))
    } catch {
      return []
    }
  }

  /**
   * 新对话的工作区用哪个。
   *
   * 坑在这里：DSH 的会话是按 **cwd** 分目录存的（`~/.dsh/sessions/<cwd编码>/<sessionId>/`），
   * 侧栏列的也是"当前工作区"的会话。以前把新对话的 cwd 设成**书的目录**，
   * 于是它落在另一个工作区分组里——会话确实建出来、也在跑，但侧栏里永远看不见。
   * 现在沿用"这本书绑着的那个对话 / 任意一个活着的对话"的 cwd，跟用户自己的对话同组。
   * 书在别的盘也没关系：工具走的都是绝对路径。
   */
  function pickSessionCwd(item) {
    try {
      const list = ctx.agents.list() || []
      const bound = list.find((a) => bookOf.get(String(a.id)) === item.slug)
      for (const a of [bound, list[0]]) {
        const cwd = a && a.session && a.session.meta && a.session.meta.cwd
        if (cwd) return String(cwd)
      }
    } catch {
      /* 读不到就退回书目录 */
    }
    return item.dir
  }

  /**
   * 给一个 profile 里新开一个会话。
   *
   * 为什么要自己开：只要"从用户现有的对话里挑一个"，就一定会挑到某个正在用的窗口——
   * 昨晚那本书就是这么把两章正文刷进用户聊天框的。自己开的会话只有一个用途：跑这本书。
   *
   * 能力探测放在运行时：`agents.create` 取决于宿主有没有注册 agent factory，
   * 没有就直接回落（调用方会退到"借用现有会话"），不让开关点不动。
   */
  /**
   * 从现有对话抄一份模型路由。
   *
   * 为什么必须抄：`agents.create()` 建出来的 agent 如果没有 provider/model，
   * 第一次请求就会失败，宿主发 `agent/error`，驱动按设计立刻暂停——表现是
   * "新建了、跑了一下、报一句'这一轮出错了'"。用户看到的就是"新建不出来"。
   */
  function inheritAgentOptions() {
    try {
      for (const a of ctx.agents.list() || []) {
        const o = a && a.options
        if (o && o.provider && o.model) {
          const out = { provider: o.provider, model: o.model }
          if (o.reasoningEffort) out.reasoningEffort = o.reasoningEffort
          if (o.maxTokens) out.maxTokens = o.maxTokens
          return out
        }
      }
    } catch {
      /* 抄不到就不传，让宿主用自己的默认 */
    }
    return undefined
  }

  /**
   * 把新对话挂到工作区上。
   *
   * 这一步决定"侧栏里看不看得见"：DSH 的侧栏列的是 **workspace.sessionIds**，
   * 而工作区只认自己登记过的会话。`agents.create()` 只建 session，不登记。
   *
   * 失败原因必须带出来——挂不上只是侧栏不显示，不该静默：
   * 用户看到的是"新建了但看不见"，而上一版把异常吞了，等于什么都没说。
   */
  async function attachToWorkspace(sessionId, cwd) {
    if (!cwd) return { ok: false, why: '这次没有工作区（cwd 为空）' }
    let ws = null
    try {
      // 服务名是 **workspaceRegistry**（`ctx.workspaceRegistry`），不是 'workspace'。
      // 上一版按 'workspace' 取，拿到 undefined，于是每一次都"挂载失败"——
      // 而且被 catch 吞了，看起来像宿主不让挂。
      ws = ctx.get('workspaceRegistry') || ctx.get('workspace')
    } catch (error) {
      return { ok: false, why: `取 workspaceRegistry 服务失败：${error && error.message ? error.message : error}` }
    }
    if (!ws) return { ok: false, why: '这个 profile 没有 workspaceRegistry 服务' }
    let list = []
    try {
      list = typeof ws.list === 'function' ? ws.list() || [] : []
    } catch (error) {
      return { ok: false, why: `列工作区失败：${error && error.message ? error.message : error}` }
    }
    if (!list.length) return { ok: false, why: 'workspace 服务存在，但一个工作区都没列出来' }
    // 路径比较要归一：分隔符、尾斜杠、盘符大小写都可能不同，而宿主那边比的是 realpath。
    const norm = (p) => String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase()
    const want = norm(cwd)
    const target = list.find((w) => norm(w && w.path) === want)
    if (!target) {
      const have = list.map((w) => String((w && w.path) || '')).slice(0, 6).join('、')
      return { ok: false, why: `没有 path 等于 ${cwd} 的工作区（现有：${have}）` }
    }
    try {
      await target.attachSession(String(sessionId))
      return { ok: true, why: '' }
    } catch (error) {
      return { ok: false, why: error && error.message ? error.message : String(error) }
    }
  }

  async function createSession(item, cwd) {
    const svc = ctx.agents
    if (!svc || typeof svc.create !== 'function') {
      return { agent: null, why: '这个 profile 不支持新建对话' }
    }
    // SessionId 是 `session-<uuid>`：宿主的分组、归档、工作区名单都按这个形状认。
    // 只写裸 uuid 也能建出 agent，但它不会被登记进任何工作区，于是"建了但看不见"。
    const sessionId = `session-${randomUUID()}`
    const useCwd = cwd ? String(cwd) : pickSessionCwd(item)
    try {
      const agentOptions = inheritAgentOptions()
      const handle = await svc.create({
        sessionId,
        meta: { cwd: useCwd },
        ...(agentOptions ? { agentOptions } : {}),
      })
      const agent = (handle && handle.agent) || liveAgent(sessionId)
      if (!agent) return { agent: null, why: '新对话建出来了但拿不到 agent' }
      runtime(agent)
      const attached = await attachToWorkspace(sessionId, useCwd)
      if (!attached.ok) {
        ctx.logger?.warn?.(`[novelist] 新对话挂不到工作区：${attached.why}`)
      }
      return { agent, why: '', attached: attached.ok, attachWhy: attached.why }
    } catch (error) {
      return { agent: null, why: error && error.message ? error.message : String(error) }
    }
  }

  /** 可选的工作区：宿主登记过的全都在里面，再加上现有对话用过的和书自己的目录。 */
  function knownWorkspaces(item) {
    const byPath = new Map()
    // 1. 宿主登记的工作区（这就是侧栏里那些"几个工作区"）
    for (const w of loadWorkspaces()) byPath.set(w.path, { path: w.path, title: w.title })
    // 2. 活着的对话用过的 cwd（可能有还没登记成工作区的）
    try {
      for (const a of ctx.agents.list() || []) {
        const cwd = a && a.session && a.session.meta && a.session.meta.cwd
        if (cwd && !byPath.has(String(cwd))) byPath.set(String(cwd), { path: String(cwd), title: '' })
      }
    } catch {
      /* 读不到就只给登记过的那批 */
    }
    // 3. 书自己的目录（最后兜底，一般不该选它——它不属于任何侧栏分组）
    if (item && item.dir && !byPath.has(String(item.dir))) {
      byPath.set(String(item.dir), { path: String(item.dir), title: '书的目录' })
    }
    return [...byPath.values()]
  }

  /** 这个 agent 是不是正绑着**别的**书在跑。 */
  function busyOnOther(agent, slug) {
    const bound = bookOf.get(String(agent.id))
    if (!bound || bound === String(slug || '')) return false
    return autoOn(bound)
  }

  /**
   * 给这本书弄一个能跑的会话。
   *
   *   1. 点名的那个（面板里手动挑了现有对话）
   *   2. **这本书上次用的那个**——"下一轮还回到和它上一轮的那个对话里"
   *   3. 新开一个（宿主支持的话）
   *   4. 都不行才从现有会话里挑一个最久没说话的
   * @returns {{agent, how, why}}
   */
  async function resolveSession(item, opts) {
    const o = opts || {}
    const mode = String(o.mode || '')
    const wantId = String(o.agentId || '')
    let why = ''
    if (wantId) {
      const picked = liveAgent(wantId)
      if (picked) return { agent: picked, how: 'picked', why: '' }
      why = '点名的对话已经不在了'
    }
    if (mode !== 'new') {
      // 这本书已经绑着某个活着的对话（= 用户刚在那个对话里碰过这本书：
      // 让模型调了一次 novel_status / novel_write 就算）。这是最强的信号——
      // 比"上次插件自己开的那个"更准，因为那是他刚刚亲手做过的。
      const bound = agentForSlug(item.slug)
      if (bound && !busyOnOther(bound, item.slug) && String(bound.id) !== String(wantId || '')) {
        return { agent: bound, how: 'bound', why: '' }
      }
    }
    if (mode !== 'new' && o.sessionId) {
      const prev = liveAgent(String(o.sessionId))
      if (prev && !busyOnOther(prev, item.slug)) return { agent: prev, how: 'reuse', why: '' }
    }
    if (mode !== 'reuse') {
      const made = await createSession(item, o.cwd)
      if (made.agent) {
        // 挂不上工作区 = 侧栏看不见。这个原因必须留下来给人看。
        if (!made.attached) writeAuto(item.dir, { attachError: made.attachWhy || '挂载失败' })
        return { agent: made.agent, how: 'new', why: '', attachWhy: made.attachWhy || '' }
      }
      why = made.why || why
    }
    const fallback = pickAgent(undefined, item.slug, o.accept)
    return { agent: fallback, how: fallback ? 'fallback' : '', why: why || (fallback ? '' : '没有可用的对话') }
  }

  /**
   * "这本书开着、但眼下没有任何会话在推它"——恢复流程要的那张单子。
   *
   * 为什么用 scanIndex 而不是 scanProjects：恢复只需要目录、slug、书名和 340 字节的
   * `_auto.json`，而 scanProjects 会把书库里每一本 novel.json 完整解析一遍（7 本里有一本
   * 596 KB）。开机时付这个成本换来的只是"这四本都没开"。
   */
  function pendingBooks() {
    let index = []
    try {
      index = scanIndex(config) || []
    } catch {
      return []
    }
    const out = []
    for (const it of index) {
      // novel.json 坏掉的书恢复不了（没有项目就没有阶段可推），跳过；
      // 它的开关会由面板/工具那两条路关掉（那两条不依赖解析，见 dirFor / configure）。
      if (it.broken) continue
      let auto = null
      try {
        auto = readAuto(it.dir)
      } catch {
        continue
      }
      if (!auto || !auto.enabled) continue
      // 已经有人绑着它了：那就是"有人在跑"，不用恢复。
      if (agentForSlug(it.slug)) continue
      out.push({ it, auto })
    }
    // 最近动过的那本优先（lastAt 是 ISO，字符串比较就是时间顺序）
    out.sort((a, b) => String(b.auto.lastAt || '').localeCompare(String(a.auto.lastAt || '')))
    return out
  }

  /**
   * 重启之后把"开着却没人推"的书接回来。
   *
   * 绑定（bookOf）只是进程内状态。DSH 一重启，书上的 `_auto.json` 还写着 enabled，
   * 但没有任何会话绑着它——面板上绿点在跳，字一个不出，而用户什么都没做错。
   *
   * 为什么它必须**可以被反复叫**：原来这里是 `setImmediate(resumeOnBoot)` 只跑一次，
   * 而且开头一句 `if (!list.length) return`。重启那一刻恰好没有活会话（开机后先干别的、
   * DSH 起来时还没有对话被打开）就成了永久放弃——之后用户打开再多对话也不会再试第二次，
   * 开关一路亮到下次重启。现在它在四个地方被叫：装驱动时、每建出一个对话、
   * 每次绑定一本书（工具调用）、每次开关操作。
   *
   * 只接一本（每次）：一次启动同时推好几本书会把会话挤爆，而用户多半只想接着上次那本。
   * 剩下的会在下一次触发时轮到（已经绑上的会被 pendingBooks 排掉）。
   *
   * @param opts.allowCreate 允不允许为此新建会话。只有开机那一次允许——那是"用户本来就
   *   期望它接着跑"的时刻；后续的重试一律只借用现有对话，绝不替用户开新窗口。
   */
  const RESUME_COOLDOWN_MS = 15 * 1000
  let lastResumeAt = 0
  let resuming = false

  function resumePending(opts) {
    const o = opts || {}
    if (resuming) return false
    const now = Date.now()
    if (now - lastResumeAt < RESUME_COOLDOWN_MS) return false
    const pending = pendingBooks()
    // 没东西可恢复就不占冷却：等真的出现一本"开着没人推"的书时立刻能接。
    if (!pending.length) return false
    lastResumeAt = now
    let agents = []
    try {
      agents = ctx.agents.list() || []
    } catch {
      agents = []
    }
    const pick = pending[0]
    const target = { slug: pick.it.slug, dir: pick.it.dir, title: pick.it.title }
    // 一个对话都没有的时候**不新建**：新会话的 cwd 只能退回书的目录，而那个目录不在任何
    // 工作区分组里——会话确实跑起来了，但侧栏永远看不见（这正是 pickSessionCwd 那段注释里
    // 的坑）。这种时候什么都不做，等真的有对话了再被叫一次。
    const allowCreate = o.allowCreate !== false && agents.length > 0
    resuming = true
    resolveSession(target, {
      sessionId: String(pick.auto.sessionId || ''),
      cwd: String(pick.auto.cwd || ''),
      mode: allowCreate ? '' : 'reuse',
      accept: (a) => {
        // 正在跑一轮的会话不抢：那一刻用户或别的书正在用它。
        if (String(a && a.status) === 'running') return false
        // 已经绑在别的书上的也完全不碰——哪怕那本书的开关现在是关的。
        // 抢过来等于把别人正在写的那本从它自己的对话里挪走。
        return !bookOf.get(String(a.id))
      },
    })
      .then((r) => {
        resuming = false
        if (!r.agent) {
          // 这次没接上（没有可用对话）。把冷却清掉：下一次触发（新开一个对话、
          // 点一次开关）应该立刻再试，而不是被这 15 秒挡住。
          lastResumeAt = 0
          ctx.logger?.warn?.(`[novelist] 自动推进没接上：《${target.title || target.slug}》（${r.why || '没有可用对话'}）`)
          return
        }
        bind(r.agent, target.slug, target.dir)
        writeAuto(target.dir, { sessionId: String(r.agent.id), sessionKind: r.how === 'new' ? 'auto' : '' })
        ctx.logger?.info?.(
          `[novelist] 恢复自动推进：《${target.title || target.slug}》→ 对话 ${String(r.agent.id).slice(0, 8)}（${r.how}）`,
        )
        setImmediate(() => {
          try {
            drive(r.agent)
          } catch {
            /* 推不动就等下一次 idle */
          }
        })
      })
      .catch((error) => {
        resuming = false
        lastResumeAt = 0
        ctx.logger?.warn?.(`[novelist] 恢复自动推进出错：${error && error.message ? error.message : String(error)}`)
      })
    return true
  }

  setImmediate(() => resumePending({ allowCreate: true }))

  /**
   * 面板/工具看到的那份状态。
   *
   * 必须是**唯一**的构造点：以前 configure 和 stateOf 各自手写一份返回对象，
   * 结果 configure 返回的那份缺字段（phase、writeError），于是"点开开关之后"
   * 面板上少那一行状态，要等十秒轮询才补上——看着像没生效。
   *
   * 这是全插件调用最频繁的出口：自动推进开着的时候面板每 3 秒问一次，而它以前
   * 每次都用 resolveProject 把整本 novel.json 解析一遍，只为拿 slug/书名/目录。
   * 现在定位走 locate（scanIndex 的轻量项，没变过的书连文件都不开），
   * 只有真正要用到章卡/卷/人物的「接下来还要做哪些步」才读项目，而且那份读结果带缓存。
   */
  function buildState(slug) {
    const hit = locate(config, slug)
    if (!hit) return null
    const auto = readAuto(hit.dir)
    // novel.json 坏掉（或刚被删）时项目读不出来。**照样**把开关和运行态报出去：
    // "书坏了"和"书没了"是两件事，而前者最该做的动作恰恰是把开关关掉——
    // 返回 null 会让面板只剩一句"读不到状态"，用户连那个开关都摸不到。
    let project = null
    if (!hit.broken) {
      try {
        project = projectOf(hit.dir)
      } catch {
        project = null
      }
    }
    const agent = agentForSlug(hit.slug)
    const rt = agent ? runtime(agent) : null
    // phase 是**算**出来的，不是维护出来的字段：三处状态（开关、队列、turn）任一处
    // 漏写就会显示成错的，而算出来永远不会和数据对不上。
    const phase = !auto.enabled
      ? 'paused'
      : rt && rt.queued
        ? 'queued'
        : agent && agent.status === 'running'
          ? 'running'
          : 'idle'
    return {
      ...auto,
      slug: hit.slug,
      title: (project && project.title) || hit.title || hit.slug,
      // 没绑定 = 开关点了也没人跑。面板据此提示"先在对话里提一句这本书"。
      bound: Boolean(agent),
      agentId: agent ? String(agent.id) : '',
      // 现在到底在哪一步。paused / queued / running / idle。
      phase,
      runtime: {
        queued: Boolean(rt && rt.queued),
        queuedFor: rt && rt.queuedAt ? Date.now() - Number(rt.queuedAt) : 0,
        lastEvent: rt ? String(rt.lastEvent || '') : '',
        lastEventAgo: rt && rt.lastEventAt ? Date.now() - Number(rt.lastEventAt) : 0,
        status: agent ? String(agent.status || '') : '',
      },
      // 谁在推这本书——盘上那份租约，不是这个进程的记忆。只读，不建文件、不抢锁
      // （它挂在 3 秒一次的轮询上）。
      // 为什么要露出来："开关亮着、字一个不出"里有一整类原因是**另一个窗口正拿着这本书**，
      // 而那件事在这个进程的任何其他状态里都不存在——不显示，用户只会以为插件坏了。
      lease: (() => {
        const info = leaseInfo(hit.dir)
        return {
          session: info.session,
          short: info.session ? shortId(info.session) : '',
          pid: info.pid,
          ageMs: info.ageMs,
          // live = 还在有效期里；别人的、还活着的租约 = "这一轮轮不到我"。
          live: info.live,
          mine: Boolean(agent && info.session === String(agent.id)),
          // 上一轮 drive 是不是**因为租约被别人拿着**才没动。和 phase 里的 idle 不一样：
          // idle 是"该动但没动"，这一格说的是"没动是因为别人在推"。
          blocked: rt ? rt.leaseOk === false : false,
          // 上次抢的时候读不出/写不进（降级跑）。空串 = 正常。
          bad: info.bad,
          // 最近一次抢租约的结论，来自本进程的运行时状态（leaseInfo 只有"盘上是什么"，
          // 说不出"为什么没轮到我"这句人话）。
          why: rt ? String(rt.leaseWhy || '') : '',
          // 同一件事的**种类**（claimLease 的 how：held / busy / repaired / kept /
          // new / took-over）。给它是为了让面板能用自己的话讲一遍——why 是 host 侧拼死的
          // 一整句中文，客户端切到英文界面时只能原样贴出来。空串见 why 的兜底。
          how: rt ? String(rt.leaseHow || '') : '',
        }
      })(),
      // 还差哪些步，按顺序。第一项就是下一轮会做的。
      stages: project ? stageView(project) : [],
      // 这个 profile 能不能自己新开对话（宿主有没有注册 agent factory）。
      // 不能的话面板就别给"新建一个"这个选项。
      canCreate: Boolean(ctx.agents && typeof ctx.agents.create === 'function'),
      // 能执行它的会话（面板可让用户改派）。
      candidates: candidatesFor(hit.slug),
      // 新建对话时可选的工作区。面板拿它填下拉，也允许手填。
      workspaces: knownWorkspaces(hit),
      // 上次写 `_auto.json` 有没有失败。空串 = 正常。
      writeError: autoWriteError(hit.dir),
      // 读不出项目的原因。空串 = 正常。这一行补的是"状态有、清单却是空的"那种困惑：
      // 面板会照常显示开关，但「接下来还要做哪些步」是空的，不说清就像这本书没缺口。
      readError: project ? '' : hit.broken || '读不出 novel.json',
    }
  }

  return {
    /** 工具调用时记下"这个 agent 在写哪本书"。 */
    noteBook(agentId, slug) {
      const id = String(agentId || '')
      const raw = String(slug || '').trim()
      if (!id || !raw) return
      // 归一成 slug：模型给的通常是书名（"山门血夜"），而这上面所有比对
      // （stateOf 的 bound、agentForSlug、独占检查）用的都是 item.slug。
      // 存原始字符串会让"已绑定"永远判成 false——面板一直提示"还没绑"，
      // 而且每次 configure 都会重新 pickAgent，可能绑到另一个会话上。
      //
      // 走 locate 而不是 resolveProject：这里要的只是 slug 和目录，而 locate 精确命中时
      // 不解析 novel.json（每个写工具调用都要跑一次，596 KB 的书省一条就是 1.5 ms）。
      // 它也允许"这本书的 novel.json 已经坏了"——坏书更需要被绑上，否则开关关不掉。
      let key = raw
      const hit = locate(config, raw)
      if (hit) {
        key = hit.slug
        dirKnown.set(id, hit.dir)
      }
      bookOf.set(id, key)
      // 顺手再试一次恢复：用户在这本书的对话里调了工具 = "有会话了"，
      // 而重启那一次不一定接得上（见 resumePending）。
      resumePending({ allowCreate: false })
    },

    /** 读一本书的自动状态；顺便说清有没有会话真的绑着它。 */
    stateOf(slug) {
      return buildState(slug)
    },

    /** 开关/调上限/清零。异步：可能要新开一个对话。 */
    async configure(slug, patch) {
      const p = patch && typeof patch === 'object' ? patch : {}
      const next = {}
      if (p.maxChapters != null) next.maxChapters = Number(p.maxChapters)
      const wantOn = p.enabled === true
      if (wantOn) {
        next.enabled = true
        // 重新开就把计数清零：点开关是"从现在开始再跑几轮"，
        // 不是接着上次那个已经跑满的计数继续。
        next.done = 0
        next.lastError = ''
      } else if (p.enabled === false) {
        next.enabled = false
      } else if (p.reset === true) {
        next.done = 0
        next.lastError = ''
      }

      // 「关」不许失败，「开」必须唯一。
      //
      // 关开关、清零、调上限：落到几本上都不会让谁开始写东西，所以目录撞车的书
      // （被复制出来的副本、novel.json 被改坏的书）也要照样写进去——不然那些书上的
      // enabled 就永远亮着，而它们恰恰是"点关没反应"的来源。
      // 反过来说，**开**一定要唯一确定是哪一本：开错 = 正文写进另一本，
      // 而且回执一切正常。所以只有这一支坚持走 resolveProject（它会带着目录清单报错）。
      if (!wantOn) {
        const hit = locate(config, slug)
        if (!hit) {
          // 一本都没找着：交给 resolveProject 抛它那句原文（"书库里还没有书" / "没找到 xxx"），
          // 比这里现编一句准确。
          resolveProject(config, slug)
          return null
        }
        // 先把开关写掉，再把本进程攥着的租约放掉（同样的顺序理由见 shutdown：
        // 反向的话中间那一下足够另一个窗口抢进来排一轮，而书其实已经关了）。
        // 这一步以前漏了，后果不小：开关关了、心跳还在续，对面重新打开时会被一个
        // 谁也放不掉的活租约永远挡在外面。副本目录一起写（dirsFor），它们共享同一份开关。
        //
        // 但**只有真的把开关关掉才放租约**：清零（p.reset）和改上限都还是"开着"的，
        // 这时候放手会在原地留一个空窗，让另一个窗口有机会抢进来排一步——
        // 而用户只是把 2/3 清成 0/3 而已。
        const turnedOff = p.enabled === false
        for (const dir of dirsFor(hit)) {
          writeAuto(dir, next)
          if (turnedOff) releaseMine(dir)
        }
        resumePending({ allowCreate: false })
        return buildState(hit.slug)
      }

      const item = resolveProject(config, slug)
      const after = writeAuto(item.dir, next)

      if (after.enabled) {
        // 谁去跑：点名 > 这本书上次那个 > 新开一个 > 从现有会话里挑最久没说话的。
        const got = await resolveSession(item, {
          mode: String(p.mode || ''),
          agentId: String(p.agentId || ''),
          sessionId: String(after.sessionId || ''),
          cwd: String(p.cwd || after.cwd || ''),
        })
        const agent = got.agent
        if (agent) {
          // 记住这个对话和它的工作区。cwd 优先用**这次传进来的**——读回来的
          // path 不一定是这个名字，读不到时会写出空串，把用户选过的值抹掉
          //（表现就是"我明明选过小说，下次又变回空"）。
          const fromAgent = String((agent.session && agent.session.meta && agent.session.meta.cwd) || '')
          const cwd = String(p.cwd || after.cwd || fromAgent || '')
          const attachWhy = got.attachWhy === undefined ? '' : String(got.attachWhy)
          const remember = {
            sessionId: String(agent.id),
            sessionKind: got.how === 'new' ? 'auto' : '',
            cwd,
            // 这次挂上了就把上次的失败原因清掉
            ...(attachWhy ? {} : { attachError: '' }),
          }
          // A8：旧会话那一轮还在写时，bind 会**推迟**这次换人。推迟期间这两件事都不能做：
          //   · 不写 sessionId —— 写它等于对外宣布"这本书归新会话"，而租约和正在写的那一轮
          //     都还在旧会话手上（dirFor 的第③级反查、resumePending 的"上次那个对话"都会被骗）；
          //   · 不 drive —— 那一刻阶段还没变，排下去就是"同一步"给第二个人。
          // 这两件事改在 flushTakeover 里做：旧会话收尾那一刻才算数。
          const tookOver = bind(agent, item.slug, item.dir, remember)
          if (tookOver) {
            writeAuto(item.dir, remember)
            setImmediate(() => {
              try {
                drive(agent)
              } catch {
                /* 推不动就等下一次 idle */
              }
            })
          }
        } else {
          // 没有可以执行它的会话。把开关退回去，别留一个"开着但没人跑"的状态——
          // 那比没这个功能更让人费解：绿点在跳，字一个不出。
          // 两种情况要分开说：宿主根本没有 agents 服务（这个 profile 就不支持）
          // 和"有服务但眼下没有能用的对话"（用户自己能救）。混成一句，前者会让人
          // 一直照着后者的提示去做，而做什么都不会有结果。
          writeAuto(item.dir, {
            enabled: false,
            lastError: ctx.agents
              ? `找不到可以执行它的对话（${got.why || '原因不明'}）。` +
                '在这个 profile 里新建一个普通对话、在里面让它碰一下这本书（novel_status），然后在面板里把它选上。'
              : '这个 profile 里没有 agents 服务，自动推进用不了。手动写不受影响——novel_context / novel_write 照旧。',
          })
        }
      }
      // 别的书可能还开着却没人推（重启时没接上的那些）：一次开关操作是最自然的
      // "再试一次"的时机，用户本来就在关心自动推进。
      resumePending({ allowCreate: false })
      // 不管走了哪条路，返回的都是同一份状态对象——面板拿到的东西和轮询拿到的一样。
      return buildState(item.slug)
    },

    /** 立刻推一轮（面板上的"现在就跑一章"）。 */
    driveNow(slug) {
      const item = resolveProject(config, slug)
      let agent = agentForSlug(item.slug)
      if (!agent) {
        agent = pickAgent(undefined, item.slug)
        if (agent) bind(agent, item.slug, item.dir)
      }
      if (!agent) return { started: false, why: '这个 profile 里没有活着的会话' }
      return drive(agent)
    },

    /** 测试用：把内部状态抖出来。 */
    _debug() {
      return {
        books: [...bookOf.entries()],
        dirs: [...dirKnown.entries()],
        runtime: [...runtimeOf.entries()],
        // 本进程手上那些租约（盘上的真凭据在 `_auto.owner.json`，这里是它的缓存）。
        leases: [...heldLeases.entries()],
        // A7：连续读不出开关的计数（有它才看得出"这次是保住租约还是判定放手"）。
        readFails: [...leaseReadFails.entries()],
        // A8：被推迟的换人名单（旧会话还在跑时，换人排在这里等它收尾）。
        takeovers: [...pendingTakeover.entries()].map(([slug, v]) => [
          slug,
          { agentId: v.agentId, from: v.from, dir: v.dir },
        ]),
        ticker: Boolean(leaseTicker),
      }
    },
    /** 测试用：让租约在"同一进程里验证接管"这种场景也能被显式放掉。 */
    _lease: { claim: claimLease, beat: beatLease, release: releaseLease, info: leaseInfo },
    /**
     * 测试用：手动跑一拍心跳。
     *
     * 定时器是 30 秒一拍，而"开关被关掉之后心跳该放手"这条只有在下一拍才看得到。
     * 真等 30 秒能测，但那会让整套验证多花半分钟去等一个常量——这里只是把同一段
     * 逻辑提前叫一次，测的还是 `tickLeases` 本身。
     */
    _tick: () => tickLeases(),
  }
}
