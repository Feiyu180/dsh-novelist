#!/usr/bin/env node
/**
 * 面板回归：用"假 React + 假宿主"把组件真跑一遍，断言它吐出来的**字**。
 *
 * 为什么要有这个文件：verify-client.mjs 管的是产物一致性（bundle 头、build --check、
 * 语言来源），它只读文本、不渲染任何组件。于是面板里所有"拼一句话"的逻辑——租约提示、
 * 导出缺章、正文丢失——一直没有任何东西守着：改错了不报错，只是界面上少一句、多一句
 * 中文、或者英文界面里混进半句中文。上一轮定位 lease.why 时这套断言是临时写在 _scratch
 * 里的，跑完就没了，下一个改面板的人拿不到任何红灯。
 *
 * 被测对象是**源码** src/client/index.js，不是 lib/client.js：产物和源码是否一致归
 * verify-client.mjs 管，这里再比一遍等于给同一件事两把尺子。
 *
 * 被测文件是零依赖 CommonJS（`module.exports = { inject, apply }`），所以自建最小宿主
 * 即可：假 React（createElement 返回 {type, props, children}）、假 document/navigator/
 * fetch、假 ctx.slots.register 拿到面板与入口两个组件；然后把组件当普通函数调用，
 * 从返回的树里捞字符串。不碰 DOM，也不需要 jsdom。
 *
 * 三条与"真"对齐的取舍（不是省事，是不这么做断言就不成立）：
 *   ① hooks 不存状态：useState 返回初值 + 空 setter。组件树是全量的，一次调用就拿到
 *      完整子树；"状态变了"由我们自己在两次渲染之间点按钮来驱动，和用户做的一样。
 *   ② effect 一律不执行：这个面板的 effect 只有轮询（setInterval）和输入框聚焦，都不产生
 *      任何文案，但会让每次渲染都发一次 /state，把一条文本断言变成一场竞态。
 *      数据加载全部走用户动作（点入口 → loadState、点导出 → /export、点读正文 → /chapter），
 *      这恰好也是真实路径。
 *   ③ 每条用例都重新装一次模块：store 是模块级的，跨用例复用会把上一轮的 exportNotice /
 *      readerNo / chapter 带进来，于是"上一条用例的残留"能悄悄满足下一条的断言。
 *
 * 单独可跑：node tools/verify-panel.mjs（失败 exit 1）。无 ANSI 色码。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const SRC_FILE = path.join(root, 'src', 'client', 'index.js')

// 读一次全文，后面每条用例都从这一份里装模块（重装 = 重新执行一遍这段源码）。
const SRC = fs.existsSync(SRC_FILE) ? fs.readFileSync(SRC_FILE, 'utf8') : ''
if (!SRC) {
  console.error(`src/client/index.js 读不到：${SRC_FILE}`)
  console.log('0 通过 / 1 失败')
  process.exit(1)
}

let passed = 0
const problems = []

/** 一条断言 = 一句人话 + 一个布尔；extra 只在失败时打印。 */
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

// ---------------------------------------------------------------------------
// 假 React：只够让这个单文件跑起来
// ---------------------------------------------------------------------------

const ReactFake = {
  // h(React.Fragment, …) 会用到；任意符号都行，expand 只区分"函数组件"和"宿主节点"。
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  // 组件是普通函数调用的，没有"下一次渲染"，所以 setter 只能是空操作。
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect() {}, // 见文件头 ②
  useMemo: (fn) => fn(),
  useRef: (init) => ({ current: init === undefined ? null : init }),
}

// ---------------------------------------------------------------------------
// 树：展开成扁平节点，再从里面捞字
// ---------------------------------------------------------------------------

const MAX_DEPTH = 80

/**
 * 把 createElement 的返回展开成宿主节点：函数组件就地调用（这就是"真跑一遍"），
 * 数组摊平，字符串变成 #text 叶子。
 * 深度上限不是防呆：组件互相引用成环时要立刻报错，而不是把 Node 的栈打爆——
 * 栈溢出信息里看不出是哪个组件在引用谁。
 */
function expand(node, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error(`组件树超过 ${MAX_DEPTH} 层（有组件在引用自己？）`)
  if (node == null || node === false || node === true) return []
  if (typeof node === 'string' || typeof node === 'number') {
    return node === '' ? [] : [{ type: '#text', props: {}, children: [], text: String(node) }]
  }
  if (Array.isArray(node)) return node.flatMap((child) => expand(child, depth + 1))
  if (typeof node.type === 'function') return expand(node.type(node.props || {}), depth + 1)
  return [{ type: node.type, props: node.props || {}, children: (node.children || []).flatMap((c) => expand(c, depth + 1)) }]
}

/**
 * 界面上真正"给人看的字"。跳过 <style>：CSS 是塞在树里的一个大字符串
 * （`h('style', null, CSS)`），里面有 dsh-nv-leasestrip 这种类名，不排掉的话 "lease"
 * 永远能被匹配到，"租约缺失时一个字都不能加"那条断言会永远绿。
 */
function textOf(nodes, skipStyle = true) {
  const out = []
  const walk = (list) => {
    for (const n of list) {
      if (n.type === '#text') out.push(n.text)
      else if (!(skipStyle && n.type === 'style')) walk(n.children)
    }
  }
  walk(nodes)
  return out.join('\n')
}

const findAll = (nodes, pred, out = []) => {
  for (const n of nodes) {
    if (n.type !== '#text' && pred(n)) out.push(n)
    if (n.children.length) findAll(n.children, pred, out)
  }
  return out
}

const byClass = (nodes, className) => findAll(nodes, (n) => n.props.className === className)
const textIn = (node) => (node ? textOf([node]) : '')

// ---------------------------------------------------------------------------
// 假宿主：document / navigator / fetch / ctx
// ---------------------------------------------------------------------------

const ROUTE_PREFIX = '/dsh-novelist'

const makeDocument = (lang) => ({
  documentElement: { getAttribute: (name) => (String(name) === 'lang' ? lang : null) },
  // mountPrefix() 读它算接口前缀（真浏览器里 DSH 可能挂在子路径下）。
  baseURI: 'http://127.0.0.1:62159/',
  hidden: false,
  body: { appendChild() {}, removeChild() {} },
  createElement: () => ({ style: {}, value: '', setAttribute() {}, select() {}, focus() {} }),
  execCommand: () => true,
  addEventListener() {},
  removeEventListener() {},
})

/** 按路径发回包。所有回包都已定稿，没有任何"活着"的服务端。 */
function makeFetch(routes) {
  return (url, options) => {
    const pathname = String(url).startsWith(ROUTE_PREFIX) ? String(url).slice(ROUTE_PREFIX.length) : String(url)
    // 工具面：GET 读、POST 写。POST 要把 body 记下来——那个 body 就是"用户点了开关"
    // 到底发了什么，也正是 host 侧 setMode 的入参。
    if (pathname.startsWith('/surface')) {
      if (options && options.method === 'POST') {
        const body = JSON.parse(options.body || '{}')
        routes.surfacePosts.push(body)
        const mode = body.mode === 'all' ? 'all' : 'lazy'
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ok: true, surface: Object.assign({}, routes.surface.surface, { mode }) }),
        })
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(routes.surface) })
    }
    const body = pathname.startsWith('/state')
      ? routes.state
      : pathname.startsWith('/novel')
        ? routes.novel
        : pathname.startsWith('/auto')
          ? routes.auto
          : pathname.startsWith('/chapter')
            ? routes.chapter
            : pathname.startsWith('/export')
              ? routes.export
              : { ok: false, error: `夹具里没有这条路由：${pathname}` }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
  }
}

/**
 * 装一次模块，拿到 { apply, inject }。
 *
 * 用 new Function 而不是 import：源文件是 CommonJS，直接 import 会把 require('react')
 * 丢给 Node 的真实解析器（装不上就是 "Cannot find module 'react'"）。把 window/document/
 * navigator/fetch/计时器都当参数注入，模块里那些 `typeof document !== 'undefined'`
 * 才会走到我们希望的分支。计时器给的是**不会触发**的空实现：toast 的 1.8 秒自动消失、
 * AutoSwitch 的 3 秒轮询都在里面，让它们真跑起来，断言就得看运气了。
 */
function loadModule(lang, routes) {
  const moduleLike = { exports: {} }
  const fn = new Function(
    'require', 'module', 'exports', 'window', 'document', 'navigator', 'fetch',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    SRC + '\n//# sourceURL=src/client/index.js',
  )
  fn(
    (name) => {
      if (name === 'react') return ReactFake
      throw new Error(`客户端只该 require('react')，实际要了 ${name}`)
    },
    moduleLike,
    moduleLike.exports,
    { addEventListener() {}, removeEventListener() {}, innerWidth: 1440, innerHeight: 900 },
    makeDocument(lang),
    { language: lang, clipboard: null },
    makeFetch(routes),
    () => 0, () => {}, () => 0, () => {},
  )
  return moduleLike.exports
}

/**
 * apply() 里把两个组件注册进 slot。这里把 register 收到的组件收下来，键用 spec.id：
 * 面板是 shell.overlay 那条（dsh-novelist-panel），入口是侧栏那条（dsh-novelist）。
 */
function applyAndCollect(module) {
  const components = {}
  module.apply({
    effect(fn) {
      fn()
      return () => {}
    },
    slots: {
      inject(name, factory) {
        factory()
        return () => {}
      },
      register(spec, component) {
        components[spec.id] = component
        return () => {}
      },
    },
    logger: { info() {}, warn() {} },
  })
  return components
}

async function settle(turns = 4) {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const TAB_PATH = { zh: '文件', en: 'Files' }
const READ_LABEL = { zh: '读正文', en: 'Read' }

/** 起一次面板：装模块 → 点侧栏入口（open + loadState）→ 等回包落地。 */
async function open(spec) {
  const routes = {
    state: baseState(),
    novel: detailOf(spec.detail),
    auto: { ok: true, supported: true, auto: Object.assign(baseAuto(spec.lease), spec.auto || {}) },
    chapter: spec.chapter || { ok: true, chapter: null },
    export: spec.export || exportBody([]),
    // 工具面：默认按需、已打开过 2 个会话。这个回包被点开后 loadState 顺手拉一次。
    surface: { ok: true, surface: { mode: 'lazy', alwaysOn: ['novel_open', 'novel_list'], unlockedCount: 2 } },
    surfacePosts: [],
  }
  const components = applyAndCollect(loadModule(spec.lang, routes))
  const Entry = components['dsh-novelist']
  const Panel = components['dsh-novelist-panel']
  if (typeof Entry !== 'function' || typeof Panel !== 'function') {
    throw new Error('apply() 没有把入口和面板注册到 slot 上（sidebar.footer.action / shell.overlay）')
  }
  // 真点一下侧栏入口：toggle() 会 set({open:true}) 并 loadState()。
  const trigger = findAll(expand([Entry({})]), (n) => n.props.className === 'dsh-nv-trigger')[0]
  if (!trigger) throw new Error('入口组件里找不到 .dsh-nv-trigger 按钮')
  trigger.props.onClick()
  await settle()

  const render = () => expand([Panel()])
  // 夹具自检：面板拿到 detail 才会画 KPI 那一行。夹具坏了（回包不是 api() 要的
  // { ok: true, … } 形状、slug 对不上）时所有断言都在错误的前提上跑，
  // 那时红一片的意思不是"产品坏了"。直接抛，比让人去猜快。
  if (!byClass(render(), 'dsh-nv-kpis').length) {
    throw new Error('夹具没加载起来：面板还停在「读取中…」（回包要带 ok:true，slug 要对得上）')
  }
  return {
    render,
    routes,
    clickRail(label) {
      const tab = findAll(render(), (n) => n.props.className === 'dsh-nv-railbtn').find((n) => textIn(n).includes(label))
      if (!tab) throw new Error(`左栏里没有「${label}」这个页签`)
      tab.props.onClick()
    },
    clickExport() {
      const btn = findAll(render(), (n) => n.props.className === 'dsh-nv-btn').find((n) => textIn(n).trim() === 'Markdown')
      if (!btn) throw new Error('文件页里没有 Markdown 导出按钮')
      btn.props.onClick()
    },
    clickRead() {
      const btn = findAll(render(), (n) => n.props.className === 'dsh-nv-iconbtn' && n.props.title === READ_LABEL[spec.lang])[0]
      if (!btn) throw new Error('章表里没有「读正文」按钮')
      btn.props.onClick({ stopPropagation() {} })
    },
  }
}

// ---------------------------------------------------------------------------
// 夹具：一份最小的"正经书"
// ---------------------------------------------------------------------------
// 书里所有字段都用 ASCII（Test Book / Chapter One）：有些断言是"英文界面里不许出现汉字"，
// 夹具自己带中文就等于把那条断言废掉。

const baseState = () => ({
  ok: true,
  novels: [
    { slug: 'book-a', title: 'Test Book', updatedAt: '2026-11-30T10:00:00.000Z', words: 4200, genre: '', threadsOpen: 1,
      chapters: { total: 3, written: 2, final: 0, draft: 2, planned: 1 } },
  ],
})

const baseDetail = () => ({
  ok: true,
  novel: {
    slug: 'book-a', title: 'Test Book', dir: '/tmp/books/book-a', genre: '', targetWords: 800000, chapterWords: 2100,
    updatedAt: '2026-11-30T10:00:00.000Z',
    summary: { words: 4200, chapters: { total: 3, written: 2, planned: 1, final: 0, draft: 2 }, threadsOpen: 1 },
    chapters: [{ no: 1, title: 'Chapter One', status: 'draft', words: 2100, arc: 'a1', summary: 'first', goal: '', conflict: '', turn: '', ending: '' }],
    arcs: [{ id: 'a1', title: 'Arc One', expectedChapters: 3, targetWords: 6300 }],
    threads: [],
  },
})

const EMPTY_LEASE = { session: '', short: '', pid: 0, ageMs: 0, live: false, mine: false, blocked: false, bad: '', why: '', how: '' }
/** 盘上那份租约：只写这一条用例在乎的位。 */
const lease = (patch) => Object.assign({}, EMPTY_LEASE, patch)

/**
 * 详情回包，`patch` 覆盖 `novel` 的字段（`summary` 是浅合并，其余整键覆盖）。
 *
 * 为什么要有它：进度条那个数字现在有两个口径——`summary.words`（卡上记的）和
 * `summary.wordsOnDisk`（盘上真有正文的）。只用手写一份夹具测不到"缺章时该用哪个"。
 */
function detailOf(patch) {
  const d = baseDetail()
  if (!patch) return d
  const summary = Object.assign({}, d.novel.summary, patch.summary || {})
  Object.assign(d.novel, patch, { summary })
  return d
}

/** 另一个窗口拿着书 + 上一轮没排上。how 是 claimLease 的种类（held/busy/repaired/空）。 */
const held = (how, why) => lease({ session: 'n-xyz', short: 'n-xyz', pid: 4242, ageMs: 3000, live: true, blocked: true, why, how })

const baseAuto = (leaseInfo) => ({
  slug: 'book-a',
  title: 'Test Book',
  enabled: true,
  done: 1,
  maxChapters: 3,
  bound: true,
  agentId: 'n-abcdef',
  phase: 'idle',
  runtime: { queued: false, queuedFor: 0, lastEvent: '', lastEventAgo: 0, status: 'idle' },
  stages: [],
  candidates: [],
  workspaces: [],
  lease: leaseInfo === undefined ? EMPTY_LEASE : leaseInfo,
})

/** /chapter 的回包。textState 是服务端契约里的五种值之一（undefined = 老服务端不给这一格）。 */
function chapterBody(textState, issue) {
  const chapter = { no: 1, title: 'Chapter One', words: 2100, status: 'draft', text: '', textIssue: issue || '' }
  if (textState !== undefined) chapter.textState = textState
  return { ok: true, chapter }
}

/** /export 的回包。skipped 的形状就是服务端 exportChapters 那一份。 */
const exportBody = (skipped) => ({ ok: true, format: 'md', chapters: 3, path: '/tmp/books/book-a/exports/book-a-2026.md', skipped })

const skippedRuns = (count) =>
  Array.from({ length: count }, (_, i) => ({ no: i + 1, title: `Chapter ${i + 1}`, words: 2100, why: '正文文件不在了：chapters/0001.md（ENOENT）' }))

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------
// `lease` 省略/null = 回包里没有租约；`read` 真 → 点一次「读正文」；
// `export` 真 → 点「文件」页再点 Markdown。has/none 断言整页可见文字，
// leaseHas/leaseNone 只断言**租约那两处**（顶部常驻条 + 顶栏开关的悬停提示）——
// 两处都走 leaseNotes，一处坏了另一处也该红。noHan = 英文界面下这一块不许有汉字。

const CASES = [
  // 绝大多数书写到死都没开过自动，盘上根本没有租约文件。这条守的是"不许拿占位填坑"：
  // 一旦有人给空租约加一行"暂无租约"，这里立刻红，而不是靠肉眼在某张截图里发现。
  { id: 'lease-missing', lease: null,
    zh: { leaseNone: ['租约', '心跳', '没排上'] },
    en: { leaseNone: ['Lease', 'lease', 'heartbeat', 'Skipped'] } },
  // 租约文件被放掉（session 空）也属于"没话说"。和上一条分开：它们走的是 leaseNotes
  // 同一个早退条件的两个半句（!lease 与 !session && !bad），只测一个，另一个半句被删掉不会有人知道。
  { id: 'lease-empty-session', lease: EMPTY_LEASE,
    zh: { leaseNone: ['租约', '心跳', '没排上'] },
    en: { leaseNone: ['Lease', 'lease', 'heartbeat', 'Skipped'] } },
  // 租约在自己手上是正常态：说"这个对话"，绝不能滑到"另一个对话"——那会让用户
  // 以为有另一个窗口在抢，而盘上就他自己。注意它 tone 是 ok、不进常驻条，只有悬停提示里有。
  { id: 'lease-mine', lease: lease({ session: 'n-abc', short: 'n-abc', pid: 777, ageMs: 2500, live: true, mine: true, how: 'kept' }),
    zh: { leaseHas: ['租约在这个对话手上'], leaseNone: ['另一个对话'] },
    en: { leaseHas: ['Lease is held by this chat'], leaseNone: ['another chat'] } },
  // 最没线索的处境：开关亮着、已跑 0/3，其实是另一个窗口拿着书。这句必须同时带 short 和 pid
  // （否则"拿着书的那个人"无从定位），也必须说清"轮不到你"（否则读起来像一句无关的播报）。
  { id: 'lease-other-live', lease: lease({ session: 'n-xyz', short: 'n-xyz', pid: 4242, ageMs: 3000, live: true }),
    zh: { leaseHas: ['另一个对话（n-xyz，pid 4242）正拿着这本书', '这一轮轮不到你'] },
    en: { leaseHas: ['another chat (n-xyz, pid 4242) holds this book', 'not your turn this round'], noHan: true } },
  // 过期租约要同时说清"谁留下的"和"谁都能接管"：只说"过期"让人以为要手动清理，
  // 只说"能接管"又看不出上一个人是谁。
  { id: 'lease-expired', lease: lease({ session: 'n-xyz', short: 'n-xyz', pid: 4242, ageMs: 95000, how: 'new' }),
    zh: { leaseHas: ['已经过期', '留下的', '谁都能接管'] },
    en: { leaseHas: ['has expired', 'left by', 'anyone can take over'] } },
  // 系统时钟被改过时 ageMs 是负数（host 不再 Math.max(0, …)）。抹成 0 就会印出
  // 「最后一次心跳 0 秒前、却没接管」这种自相矛盾的话——而它正是排查时钟问题的第一行线索。
  { id: 'lease-age-negative', lease: lease({ session: 'n-xyz', short: 'n-xyz', pid: 4242, ageMs: -45000, how: 'new' }),
    zh: { leaseHas: ['心跳时间落在未来 45 秒'], leaseNone: ['最后一次心跳'] },
    en: { leaseHas: ['heartbeat is 45s in the future'], leaseNone: ['last heartbeat'] } },
  // 文件在、形状读不出来：判断不了谁在推这本书，接管时机本身就不可信。bad 是服务端原文
  // （证据），中英两版都允许它带中文——这条守的是那句话**在**。
  { id: 'lease-bad', lease: lease({ bad: '租约文件不是合法 JSON' }),
    zh: { leaseHas: ['租约文件读不出来'] },
    en: { leaseHas: ['Lease file unreadable'] } },
  // 上一轮没排上：held。主目标是英文界面零汉字——host 的 why 是拼死的中文，客户端只能靠
  // how + short + pid 自己拼。删掉这条，"英文界面全英文"就没有守卫了。
  { id: 'lease-how-held', lease: held('held', '租约在另一个窗口手上（会话 n-xyz，pid 4242）'),
    zh: { leaseHas: ['上一轮没排上：另一个对话（n-xyz，pid 4242）正拿着这本书'], leaseNone: ['租约在另一个窗口手上（会话'] },
    en: { leaseHas: ['Skipped last round: another chat (n-xyz, pid 4242) holds this book'], noHan: true } },
  // busy 不是故障（对面正卡在临界区里，下一轮再来），措辞不能说成"被占用/出错了"；
  // 同时钉住"不照抄 why 原文"，否则英文界面会退回中文。
  { id: 'lease-how-busy', lease: held('busy', '租约正在被别人改写，等一下再试'),
    zh: { leaseHas: ['租约文件正在被改写，等一下再试'], leaseNone: ['租约正在被别人改写'] },
    en: { leaseHas: ['the lease file is being rewritten, try again'], noHan: true } },
  // 今天 repaired 带 ok:true、走不到这一行；但"这个目录的租约文件坏过"早晚要给人看。
  // 措辞先钉死，免得那天有人临时拼一句中文，英文界面再多一行汉字。
  { id: 'lease-how-repaired', lease: held('repaired', '租约文件坏了（租约文件不是合法 JSON），按无主接管并重写'),
    zh: { leaseHas: ['上一轮的租约文件是坏的，已经顺手重写成一份新的'] },
    en: { leaseHas: ['The lease file was corrupt; it has been rewritten'], noHan: true } },
  // 老 host（或降级路径）不给 how：必须退回 why 原文。译文可以以后补，"为什么没排上"
  // 不能整个丢掉——这是这条提示存在的唯一理由。中文 why 在这一支是有意保留的，故无 noHan。
  { id: 'lease-how-missing', lease: held('', '租约在另一个窗口手上（会话 n-xyz，pid 4242）'),
    zh: { leaseHas: ['上一轮没排上：租约在另一个窗口手上'] },
    en: { leaseHas: ['Skipped last round: 租约在另一个窗口手上'] } },
  // 未来新增的 how：不许崩、不许吞信息。未知值按"没有种类"处理，否则新 host + 旧面板
  // 会直接少一行。
  { id: 'lease-how-unknown', lease: held('quarantined', '租约在另一个窗口手上（会话 n-xyz，pid 4242）'),
    zh: { leaseHas: ['上一轮没排上：租约在另一个窗口手上'] },
    en: { leaseHas: ['Skipped last round: 租约在另一个窗口手上'] } },
  // 导出全须全尾时，常驻块必须不出现，只剩那一行 1.8 秒的 toast。这条守的是
  // "别为了一次成功的导出在面板顶上挂一块永远不消失的提示"。
  { id: 'export-clean', export: true,
    zh: { has: ['MD · 3 章'], none: ['复制缺失清单', '缺了'] },
    en: { has: ['MD · 3 ch'], none: ['Copy list', 'is missing'] } },
  // 缺 1 章：常驻块要出现、点名章号、说清原因类别（missing/unreadable/blank 该做的事完全不同）。
  // 只留 toast 的话，用户手里就是一份"少了三章却看不出来"的投稿稿。
  { id: 'export-one', export: true, exportPayload: exportBody(skippedRuns(1)),
    zh: { has: ['缺了 1 章', '第 1 章（卡上 2,100 字）', '原因：正文文件不在了 1 章', '复制缺失清单'] },
    en: { has: ['is missing 1 chapter', 'Ch 1 (card: 2,100 words)', 'Why: text file is gone ×1', 'Copy list'] } },
  // 9 章：章号必须折叠（前 5 个 + 总数），否则一行铺满、下面的字数行被挤没；但"到底缺了
  // 哪几章"仍要一眼可见，所以只折叠成前缀 + 总数，不整个吃掉。
  { id: 'export-nine', export: true, exportPayload: exportBody(skippedRuns(9)),
    zh: { has: ['第 1、2、3、4、5 章等 9 章', '各章卡上依次记着'], none: ['第 6 章'] },
    en: { has: ['Ch 5 … 9 chapters', 'Card word counts'], none: ['Ch 6'] } },
  // 卡上记着 2,100 字、磁盘上找不到文件 = 稿子丢了，不是没写。旧代码统一画成
  // 「这一章还没有正文」，于是人只会去查面板，不会去 .history 里找那份丢掉的稿子。
  { id: 'text-missing', read: true, chapter: chapterBody('missing', 'ENOENT: chapters/0001.md'),
    zh: { has: ['稿子丢了（卡上有字数）', '正文文件不在了', '不是没写'], none: ['这一章还没有正文'] },
    en: { has: ['Draft lost (the card has words)', 'text file is gone'], none: ['No text yet'] } },
  // 文件在、里面是空的：多半是写盘写坏了。它和"没写"是两件事——一个是故障、一个是正常态，
  // 混在一句里就没人会去找 .history 里的上一版。
  { id: 'text-blank', read: true, chapter: chapterBody('blank'),
    zh: { has: ['文件在，里面是空的'] },
    en: { has: ['File is empty'] } },
  // 读不出来（被占用/权限/其实是个目录）：人话在上面，服务端原文**原样**留在下面当证据。
  // 这条同时钉住"证据那一行在"——把它翻译成人话，排查时就少了文件名和错误码。
  { id: 'text-unreadable', read: true, chapter: chapterBody('unreadable', 'EISDIR: chapters is a directory'),
    zh: { has: ['文件在，但读不出来', 'EISDIR: chapters is a directory'] },
    en: { has: ['File unreadable', 'EISDIR: chapters is a directory'] } },
  // empty 是正常态（还没写），所以退回那句老话。它和下面"字段缺失"必须长得一模一样：
  // 服务端哪天不给这个字段，界面不许因此变成一种新的状态。
  { id: 'text-empty', read: true, chapter: chapterBody('empty'),
    zh: { has: ['这一章还没有正文。'] },
    en: { has: ['No text yet.'] } },
  // 契约字段整个缺席（老服务端）：退回「这一章还没有正文」，不许崩、也不许编造一种故障。
  { id: 'text-absent', read: true, chapter: chapterBody(undefined),
    zh: { has: ['这一章还没有正文。'] },
    en: { has: ['No text yet.'] } },

  // ---- 进度条那一格：卡上记的字数 vs 盘上真有 ----
  // 正文没了的时候，`summary.words`（卡上记的）仍然好看，而它画的进度条是用户
  // "看投入感"的唯一一格。宿主现在同时给 wordsOnDisk / missingCount，这两条钉住
  // "缺口存在时用盘上那一份、并且单独占一格说明"，以及"没缺口时一个字都不多加"。
  { id: 'progress-clean', detail: null,
    zh: { has: ['4,200'], none: ['正文缺失'], badChip: false },
    en: { has: ['4,200'], none: ['missing'], badChip: false } },
  { id: 'progress-missing',
    detail: { summary: { words: 6600, wordsOnDisk: 2100, missingCount: 3, missingWords: 4500, missingSample: [2, 3, 5] } },
    zh: { has: ['2,100'], none: ['6,600'], badChip: true, badTitle: ['盘上少了 3 章的正文', '第2章'] },
    en: { has: ['2,100'], none: ['6,600'], badChip: true, badTitle: ['3 chapter(s) have no text file', 'ch 2'], badNoHan: true } },
]

// ---------------------------------------------------------------------------
// 跑
// ---------------------------------------------------------------------------

async function runCase(c, lang) {
  const session = await open({ lang, lease: c.lease, chapter: c.chapter, export: c.exportPayload, detail: c.detail })
  if (c.read) {
    session.clickRead()
    await settle()
  }
  if (c.export) {
    session.clickRail(TAB_PATH[lang])
    await settle()
    session.clickExport()
    await settle()
  }
  const tree = session.render()
  const page = textOf(tree)
  // 租约那两处：常驻条（只画"有事"的行）+ 顶栏开关的悬停提示（画全部行）。
  const strip = byClass(tree, 'dsh-nv-leasestrip')[0]
  const auto = byClass(tree, 'dsh-nv-auto')[0]
  const leaseText = `${textIn(strip)}\n${(auto && auto.props.title) || ''}`
  // 进度条那一行里"缺章"那一格：它必须自己占一格，不能只把数字悄悄改小。
  const badChip = findAll(tree, (n) => n.props.className === 'dsh-nv-kpi' && n.props['data-tone'] === 'bad')[0]
  const want = c[lang] || {}

  for (const needle of want.has || []) check(page.includes(needle), `[${lang}] ${c.id} · 出现「${needle}」`, page.slice(0, 400))
  for (const needle of want.none || []) check(!page.includes(needle), `[${lang}] ${c.id} · 不出现「${needle}」`, page.slice(0, 400))
  for (const needle of want.leaseHas || []) check(leaseText.includes(needle), `[${lang}] ${c.id} · 租约那两处出现「${needle}」`, leaseText)
  for (const needle of want.leaseNone || []) check(!leaseText.includes(needle), `[${lang}] ${c.id} · 租约那两处不出现「${needle}」`, leaseText)
  if (want.noHan) {
    // 整张表的重心：英文界面上出现汉字，说明又有一句 host 拼死的文案漏到了界面上。
    const han = leaseText.match(/[\u4e00-\u9fff]+/g)
    check(!han, `[${lang}] ${c.id} · 英文界面的租约文案里没有汉字`, han ? han.join(' / ') : '')
  }
  if (want.badChip !== undefined) {
    check(Boolean(badChip) === want.badChip, `[${lang}] ${c.id} · 进度条那一行${want.badChip ? '有' : '没有'}「正文缺失」那一格`, page.slice(0, 300))
  }
  for (const needle of want.badTitle || []) {
    check(Boolean(badChip) && String(badChip.props.title || '').includes(needle), `[${lang}] ${c.id} · 缺章那一格的悬停说明里有「${needle}」`, badChip && badChip.props.title)
  }
  if (want.badNoHan) {
    const han = String((badChip && badChip.props.title) || '').match(/[\u4e00-\u9fff]+/g)
    check(!han, `[${lang}] ${c.id} · 缺章那一格的悬停说明是英文`, han ? han.join(' / ') : '')
  }
}

console.log('\n[panel] src/client/index.js：租约文案 / 导出缺章 / 正文丢失（中英各一遍）')
for (const c of CASES) {
  for (const lang of ['zh', 'en']) await runCase(c, lang)
}

// ---------------------------------------------------------------------------
// 顶栏的工具面开关：按需 ⇄ 常驻
// ---------------------------------------------------------------------------
// 这个开关是"模型看不见那 22 个工具"时人唯一能自救的地方：模型没意识到要调
// novel_open 的时候，用户得能一句话把整套工具放出来。所以它必须真画出来、
// 真带说明、真能点、点完真发对 body —— 四件事各一条断言。
console.log('\n[panel] 顶栏的工具面开关：按需 → 常驻 → 按需')
{
  const want = {
    zh: { lazy: '工具 按需', all: '工具 常驻', hint: 'novel_open' },
    en: { lazy: 'tools on demand', all: 'tools always', hint: 'novel_open' },
  }
  for (const lang of ['zh', 'en']) {
    const session = await open({ lang, lease: {}, detail: null })
    const chip = () => findAll(session.render(), (n) => n.props.className === 'dsh-nv-surface')[0]
    const w = want[lang]

    const c1 = chip()
    check(Boolean(c1), `[${lang}] 顶栏画出了工具面开关`, '')
    check(Boolean(c1) && textIn(c1).includes(w.lazy), `[${lang}] 默认显示「${w.lazy}」`, c1 && textIn(c1))
    check(Boolean(c1) && String(c1.props.title || '').includes(w.hint), `[${lang}] 悬停说明点名 novel_open（说明模型要怎么开门）`, c1 && c1.props.title)
    check(Boolean(c1) && String(c1.props.title || '').includes('2'), `[${lang}] 悬停里带上"已打开过几个会话"`, c1 && c1.props.title)

    if (c1) c1.props.onClick({ preventDefault() {} })
    await settle()
    const posted = session.routes.surfacePosts[session.routes.surfacePosts.length - 1]
    check(posted && posted.mode === 'all', `[${lang}] 点一下发出的 body 是 {mode:'all'}`, JSON.stringify(session.routes.surfacePosts))
    const c2 = chip()
    check(Boolean(c2) && textIn(c2).includes(w.all), `[${lang}] 切换之后显示「${w.all}」`, c2 && textIn(c2))

    if (c2) c2.props.onClick({ preventDefault() {} })
    await settle()
    const posted2 = session.routes.surfacePosts[session.routes.surfacePosts.length - 1]
    check(posted2 && posted2.mode === 'lazy', `[${lang}] 再点一下切回按需`, JSON.stringify(session.routes.surfacePosts))
    const c3 = chip()
    check(Boolean(c3) && textIn(c3).includes(w.lazy), `[${lang}] 又回到「${w.lazy}」`, c3 && textIn(c3))
  }
}

console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
