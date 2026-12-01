#!/usr/bin/env node
/**
 * 面板那 6 条修复的定向回归：A11 / B4 / B5 / D13 / D14 / D15。
 *
 * 为什么单独一个文件，而不是加进 verify-panel.mjs：
 * verify-panel 管的是"拼出来的那句话对不对"（租约文案、导出缺章、正文丢失），它的宿主
 * 是"没有副作用"的：useEffect 一律不执行、fetch 一律立刻回包、每个用例装一次模块就跑一遍
 * 文本断言。而这 6 条全都长在**时序**和**宿主边界**上：
 *   · A11 要的是"回包比用户动作晚到"——两个请求同时在飞，还要能挑一个先落地；
 *   · B4 要的是真按一下 Esc——window 上得挂着监听（也就是 useEffect 必须真跑）；
 *   · B5 要的是窗口只有 800×700——视口尺寸得能被换掉、还得能再发一次 resize；
 *   · D13 要的是失败回包——{ok:false,reason} 和"根本不是 JSON"两种；
 *   · D14/D15 一个在 CSS 文本里、一个在请求体里。
 * 把这些塞进 verify-panel 会改动它现有的宿主（它的 120 条断言正靠"没有时序"才稳）。
 * 所以这里自建一套宿主，被测对象仍然是**源码** src/client/index.js（产物一致性归 verify-client）。
 *
 * 三条与"真"对齐的取舍：
 *   ① useEffect **真执行**，但由我们自己提交（commit）。真 React 在提交阶段跑 effect，
 *      这里在"需要 window 上挂好东西"的那一刻手动跑一次。全自动跑会让每次渲染都重复
 *      注册监听器，一个 Esc 被处理三遍，断言的就不是产品行为了。
 *   ② 计时器是空实现：toast 的 1.8 秒自动消失必须**不发生**——否则"旧回包不许弹提示"
 *      那条断言会因为提示自己消失而变成永远绿。
 *   ③ 网络是**可挂起**的：每个请求都能选"立刻回 / 先按住 / 回非 JSON"。A11 的整个前提
 *      就是"旧回包的落地时机在你重新打开编辑器之后"，不控制它就没法复现。
 *
 * 每条断言都做过反证（改坏 → 变红 → 改回），对应关系写在报告里。
 * 单独可跑：node tools/verify-panel-fix.mjs（失败 exit 1）。无 ANSI 色码。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const SRC_FILE = path.join(root, 'src', 'client', 'index.js')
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

const oneLine = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').slice(0, 200)

// ---------------------------------------------------------------------------
// 假 React
// ---------------------------------------------------------------------------

/**
 * effect 不立刻执行，而是排队等 commit()。
 *
 * 真 React：渲染 → 提交（跑 effect）→ 再渲染。这里必须保序，否则 Panel 里那条
 * "把 keydown 挂到 window 上"的 effect 会在我们按下 Esc 之后才跑，测的是一场空。
 */
const effectQueue = []

const ReactFake = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  // 组件是普通函数调用的，没有"下一次渲染"，setter 只能是空操作——状态由 store 驱动，
  // 每次渲染都从 store 现读（和 verify-panel 同一个取舍）。
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: (fn) => {
    effectQueue.push(fn)
  },
  useMemo: (fn) => fn(),
  useRef: (init) => ({ current: init === undefined ? null : init }),
}

/** 提交：把这一轮渲染挂上的 effect 跑一次，返回它们的清理函数。 */
function commitEffects() {
  const list = effectQueue.splice(0)
  const cleanups = []
  for (const fn of list) {
    const out = fn()
    if (typeof out === 'function') cleanups.push(out)
  }
  return cleanups
}

// ---------------------------------------------------------------------------
// 树：展开 / 捞节点 / 捞文字（与 verify-panel 同口径）
// ---------------------------------------------------------------------------

const MAX_DEPTH = 80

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

/** 界面上真正"给人看的字"。<style> 要排掉：CSS 里有类名，会让"找不到某句话"的断言永远绿。 */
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

const byClass = (nodes, className) =>
  findAll(nodes, (n) => String(n.props.className || '').split(/\s+/).filter(Boolean).includes(className))
const textIn = (node) => (node ? textOf([node]) : '')

/**
 * 把渲染树里的一个节点变成"DOM 节点的样子"。
 *
 * 为什么需要：真浏览器里 keydown 的 target 是 **DOM 元素**（有 tagName / getAttribute），
 * 而这里拿到的是 createElement 的产物（{type, props}）。按下 Esc 的那条判断读的正是
 * target.tagName / role / data-esc-own，所以必须给一个形状对的替身，否则测的就不是
 * "焦点在 textarea 里"这件事。type 就是标签名，React 的 props 落到 attribute 上。
 */
function asDomNode(node) {
  if (!node || node.type === '#text') return null
  const tag = String(node.type).toUpperCase()
  const attrs = {}
  for (const [key, value] of Object.entries(node.props || {})) {
    if (key === 'role' || key === 'data-esc-own') attrs[key] = value
  }
  return {
    tagName: tag,
    isContentEditable: node.props && node.props.contentEditable === true,
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : null),
    closest: () => null, // 树上的节点没有祖先关系，见 escTarget 的用法
  }
}

// ---------------------------------------------------------------------------
// 假宿主：window / document / navigator / fetch
// ---------------------------------------------------------------------------

const ROUTE_PREFIX = '/dsh-novelist'

function makeWindow(vw, vh) {
  const listeners = new Map()
  const win = {
    innerWidth: vw,
    innerHeight: vh,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type)
      if (set) set.delete(fn)
    },
    dispatch(type, event) {
      for (const fn of Array.from(listeners.get(type) || [])) fn(event)
    },
    listenerCount(type) {
      return (listeners.get(type) || new Set()).size
    },
  }
  return win
}

const makeDocument = (lang) => ({
  documentElement: { getAttribute: (name) => (String(name) === 'lang' ? lang : null) },
  baseURI: 'http://127.0.0.1:62159/',
  hidden: false,
  body: { appendChild() {}, removeChild() {} },
  createElement: () => ({ style: {}, value: '', setAttribute() {}, select() {}, focus() {} }),
  execCommand: () => true,
  addEventListener() {},
  removeEventListener() {},
})

/** 一次回包。json() 是 promise：api() 里那条"回包不是 JSON"的分支靠它 reject。 */
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) })
const badJson = (status) => ({
  ok: true,
  status,
  json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0')),
})

// —— 默认路由：一份最小的"正经书"。断言在乎的字段才写，其余留空。 ——
const EMPTY_LEASE = { session: '', short: '', pid: 0, ageMs: 0, live: false, mine: false, blocked: false, bad: '', why: '', how: '' }

const baseState = () => ({
  ok: true,
  novels: [
    {
      slug: 'book-a',
      title: 'Test Book',
      updatedAt: '2026-11-30T10:00:00.000Z',
      words: 4200,
      genre: '',
      threadsOpen: 0,
      chapters: { total: 3, written: 2, final: 0, draft: 2, planned: 1 },
    },
  ],
})

const baseDetail = () => ({
  ok: true,
  novel: {
    slug: 'book-a',
    title: 'Test Book',
    dir: '/tmp/books/book-a',
    genre: '',
    targetWords: 800000,
    chapterWords: 2100,
    updatedAt: '2026-11-30T10:00:00.000Z',
    summary: {
      words: 4200,
      wordsOnDisk: 4200,
      missingCount: 0,
      chapters: { total: 3, written: 2, planned: 1, final: 0, draft: 2 },
      threadsOpen: 0,
    },
    chapters: [
      { no: 1, title: 'Chapter One', status: 'draft', words: 2100, arc: 'a1', summary: 'first', goal: '', conflict: '', turn: '', ending: '' },
      { no: 2, title: 'Chapter Two', status: 'draft', words: 2100, arc: 'a1', summary: 'second', goal: '', conflict: '', turn: '', ending: '' },
      { no: 3, title: 'Chapter Three', status: 'planned', words: 0, arc: 'a1', summary: '', goal: '', conflict: '', turn: '', ending: '' },
    ],
    arcs: [{ id: 'a1', title: 'Arc One', expectedChapters: 3, targetWords: 6300 }],
    threads: [],
  },
})

const DEFAULTS = {
  '/state': () => baseState(),
  '/novel': () => baseDetail(),
  '/auto': () => ({
    ok: true,
    supported: true,
    // enabled:false → 顶栏那个开关点下去是"问跑几步"，正好用来测弹框的 Esc / 残留。
    auto: {
      slug: 'book-a',
      title: 'Test Book',
      enabled: false,
      done: 1,
      maxChapters: 3,
      bound: true,
      agentId: 'n-abcdef',
      phase: 'idle',
      runtime: { queued: false, queuedFor: 0, lastEvent: '', lastEventAgo: 0, status: 'idle' },
      stages: [{ key: 'draft', label: '写正文', need: '章卡 1 张' }],
      candidates: [],
      workspaces: [],
      lease: EMPTY_LEASE,
    },
  }),
  '/surface': () => ({ ok: true, surface: { mode: 'lazy', alwaysOn: ['novel_open'], unlockedCount: 0 } }),
  '/outline': () => ({ ok: true, text: '# 卷一' }),
  '/outline/save': () => ({ ok: true, arcs: 1, chapters: 1 }),
  '/world': () => ({ ok: true, text: '[题材] 都市' }),
  '/world/save': () => ({ ok: true, count: 1 }),
  '/chapter': () => ({ ok: true, chapter: { no: 1, title: 'Chapter One', words: 2100, status: 'draft', text: '正文', textState: 'ok' } }),
  '/natural': () => ({ ok: true, scope: 'all', findings: [], counts: { warn: 0, info: 0 }, trends: [] }),
  '/skills': () => ({ ok: true, skills: [] }),
  '/pool': () => ({ ok: true, items: [], groups: [] }),
  '/style': () => ({ ok: true, library: { total: 0, dir: '/tmp/styles' }, dims: [], settings: {}, profile: null }),
  '/export': () => ({ ok: true, format: 'md', chapters: 3, path: '/tmp/books/book-a/exports/x.md', skipped: [] }),
  '/audit': () => ({ ok: true }),
}

/** 路径 → 路由键。长的优先：'/outline/save' 不能被 '/outline' 吃掉。 */
function routeKey(pathname) {
  const p = String(pathname).split('?')[0]
  if (DEFAULTS[p]) return p
  const keys = Object.keys(DEFAULTS)
    .filter((k) => p.startsWith(k))
    .sort((a, b) => b.length - a.length)
  return keys[0] || p
}

/**
 * 网络台：既能"立刻回"，也能"先按住"。
 *
 * hold/reply/notJson 是给**下一次**那个键的请求排的行为；land() 让被按住的那个回包落地。
 * A11 全靠它：先是保存回包被按住，等用户取消、又开了一次编辑器、敲完字，才让它掉下来。
 */
function createNet() {
  const script = new Map()
  const held = []
  const calls = []
  const posts = []

  const push = (key, step) => {
    if (!script.has(key)) script.set(key, [])
    script.get(key).push(step)
  }

  const net = {
    calls,
    posts,
    held,
    hold(key) {
      push(key, { kind: 'hold' })
    },
    reply(key, body, status = 200) {
      push(key, { kind: 'reply', body, status })
    },
    notJson(key, status = 200) {
      push(key, { kind: 'notJson', status })
    },
    /** 让某个键上"正在飞"的那个请求拿到回包。 */
    land(key, body, status = 200) {
      const index = held.findIndex((h) => h.key === key)
      if (index < 0) throw new Error(`没有正在飞的请求：${key}（当前在飞：${held.map((h) => h.key).join(', ') || '无'}）`)
      const [rec] = held.splice(index, 1)
      rec.resolve(response(body, status))
      return rec
    },
    countOf(key) {
      return calls.filter((c) => c.key === key).length
    },
    fetch(url, options) {
      const pathname = String(url).startsWith(ROUTE_PREFIX) ? String(url).slice(ROUTE_PREFIX.length) : String(url)
      const key = routeKey(pathname)
      const method = (options && options.method) || 'GET'
      let body = null
      if (options && options.body) {
        try {
          body = JSON.parse(options.body)
        } catch {
          body = options.body
        }
      }
      const rec = { key, pathname, method, body }
      calls.push(rec)
      if (method === 'POST') posts.push(rec)

      const queue = script.get(key)
      const step = queue && queue.length ? queue.shift() : { kind: 'reply', body: DEFAULTS[key] ? DEFAULTS[key]() : { ok: false, error: `夹具里没有这条路由：${pathname}` } }
      if (step.kind === 'hold') {
        return new Promise((resolve) => {
          held.push({ key, pathname, method, body, resolve })
        })
      }
      if (step.kind === 'notJson') return Promise.resolve(badJson(step.status))
      return Promise.resolve(response(step.body, step.status || 200))
    },
  }
  return net
}

// ---------------------------------------------------------------------------
// 装一次模块，拿到面板与入口
// ---------------------------------------------------------------------------

function loadModule(lang, win, net) {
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
    win,
    makeDocument(lang),
    { language: lang, clipboard: null },
    (url, options) => net.fetch(url, options),
    // 见文件头 ②：toast 的 1.8 秒自动消失必须不发生。
    () => 0,
    () => {},
    () => 0,
    () => {},
  )
  return moduleLike.exports
}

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

async function settle(turns = 6) {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 一次会话 = 装一次模块 + 一块假窗口 + 一个网络台。
 *
 * 每个用例都要新装：store 是模块级的，跨用例复用会把上一条的 editor / autoDialog /
 * toast 带进来，于是"旧回包不许弹提示"可能被上一条用例残留的提示满足。
 */
function makeSession(options = {}) {
  const lang = options.lang || 'zh'
  const win = makeWindow(options.vw || 1440, options.vh || 900)
  const net = createNet()
  const module = loadModule(lang, win, net)
  const components = applyAndCollect(module)
  const Entry = components['dsh-novelist']
  const Panel = components['dsh-novelist-panel']
  if (typeof Entry !== 'function' || typeof Panel !== 'function') {
    throw new Error('apply() 没有把入口和面板注册到 slot 上（sidebar.footer.action / shell.overlay）')
  }

  let effectsCommitted = false
  const render = () => expand([Panel()])
  const session = {
    win,
    net,
    lang,
    render,
    find(className) {
      return byClass(render(), className)
    },
    nodes(pred) {
      return findAll(render(), pred)
    },
    text() {
      return textOf(render())
    },
    /** 把这一轮渲染的 effect 真跑一次（挂上 window 上的 keydown / resize）。 */
    commit() {
      if (effectsCommitted) return
      effectsCommitted = true
      // 先渲染一次，让 open:true 那一轮的 effect 进队列。
      render()
      commitEffects()
    },
    isOpen() {
      return session.find('dsh-nv-panel').length > 0
    },
    clickEntry() {
      // 入口和面板是两个组件（sidebar.footer.action / shell.overlay），
      // 入口那颗按钮不在面板树里——得单独展开入口组件去找。
      const trigger = byClass(expand([Entry({})]), 'dsh-nv-trigger')[0]
      if (!trigger) throw new Error('入口组件里找不到 .dsh-nv-trigger 按钮')
      trigger.props.onClick()
    },
    async openPanel() {
      session.clickEntry()
      await settle()
      session.commit()
    },
    clickRail(label) {
      const tab = session.find('dsh-nv-railbtn').find((n) => textIn(n).includes(label))
      if (!tab) throw new Error(`左栏里没有「${label}」这个页签`)
      tab.props.onClick()
    },
    /** 按**完整文字**找一颗按钮。前缀匹配会把「保存」和「保存中…」混起来。 */
    button(label) {
      return session.find('dsh-nv-btn').find((n) => textIn(n).trim() === label) || null
    },
    /** 按包含关系找一颗按钮（用于「技能炼化池（0）」这种带计数的文字）。 */
    buttonHas(fragment) {
      return session.find('dsh-nv-btn').find((n) => textIn(n).includes(fragment)) || null
    },
    clickButton(label) {
      const btn = session.button(label)
      if (!btn) throw new Error(`找不到按钮「${label}」`)
      btn.props.onClick()
    },
    clickChip(className) {
      const chip = session.find(className)[0]
      if (!chip) throw new Error(`找不到 ${className}`)
      chip.props.onClick({ preventDefault() {} })
    },
    clickClose() {
      const btn = session.find('dsh-nv-iconbtn').find((n) => n.props.title === (lang === 'zh' ? '关闭' : 'Close'))
      if (!btn) throw new Error('面板顶栏没有 ✕（title=关闭）')
      btn.props.onClick()
    },
    clickRead() {
      const btn = session.find('dsh-nv-iconbtn').find((n) => n.props.title === (lang === 'zh' ? '读正文' : 'Read'))
      if (!btn) throw new Error('章表里没有「读正文」按钮')
      btn.props.onClick({ stopPropagation() {} })
    },
    panelStyle() {
      const panel = session.find('dsh-nv-panel')[0]
      return panel ? panel.props.style : null
    },
    errorText() {
      const band = session.find('dsh-nv-err')[0]
      return band ? textIn(band).trim() : ''
    },
    toastText() {
      const box = session.find('dsh-nv-toast')[0]
      return box ? textIn(box).trim() : ''
    },
    /**
     * 按一次 Esc。kind 是字符串（标签名）或一个现成的"DOM 替身"。
     * defaultPrevented 由事件自己维护——面板那条判断读的就是它。
     */
    esc(target) {
      const dom =
        typeof target === 'string'
          ? { tagName: target.toUpperCase(), isContentEditable: false, getAttribute: () => null, closest: () => null }
          : target
      const event = {
        key: 'Escape',
        defaultPrevented: false,
        target: dom,
        preventDefault() {
          this.defaultPrevented = true
        },
      }
      win.dispatch('keydown', event)
      return event
    },
    /** 模拟一次拖拽：在标题栏按下 → 移动 (dx,dy) → 松开。 */
    drag(dx, dy) {
      const head = session.find('dsh-nv-head')[0]
      if (!head) throw new Error('面板顶栏不见了')
      const before = session.panelStyle()
      const originX = 500
      const originY = 400
      head.props.onMouseDown({
        button: 0,
        clientX: originX,
        clientY: originY,
        target: { closest: () => null },
        currentTarget: { closest: (selector) => (selector === '.dsh-nv-panel' ? { getBoundingClientRect: () => ({ left: before.left, top: before.top }) } : null) },
        preventDefault() {},
        stopPropagation() {},
      })
      win.dispatch('mousemove', { clientX: originX + dx, clientY: originY + dy })
      win.dispatch('mouseup', {})
      return session.panelStyle()
    },
    /** 模拟一次缩放：在右下角手柄上按下 → 移动 (dx,dy) → 松开。 */
    resizePanel(dx, dy) {
      const handle = session.find('dsh-nv-resize')[0]
      if (!handle) throw new Error('面板右下角没有缩放手柄')
      const originX = 500
      const originY = 400
      handle.props.onMouseDown({
        button: 0,
        clientX: originX,
        clientY: originY,
        preventDefault() {},
        stopPropagation() {},
      })
      win.dispatch('mousemove', { clientX: originX + dx, clientY: originY + dy })
      win.dispatch('mouseup', {})
      return session.panelStyle()
    },
    /** 窗口尺寸变了 + 一次 resize 事件（真浏览器里这两件事是一起来的）。 */
    resizeTo(vw, vh) {
      win.innerWidth = vw
      win.innerHeight = vh
      win.dispatch('resize', {})
      return session.panelStyle()
    },
  }
  return session
}

// ---------------------------------------------------------------------------
// A11 —— 旧保存回包不许关掉新开的编辑器、不许说「已保存」
// ---------------------------------------------------------------------------

async function caseA11() {
  console.log('\n[A11] 保存回包带着"这一次打开"的号回来对账')

  // —— 第一段：旧回包落地时，新开的那一份编辑器必须原样活着 ——
  // 这一段只走到"旧回包落地"为止：不在这里再点保存——一旦修复被改坏，编辑器已经没了，
  // 再去找那颗按钮就会抛，把后面几组的断言一起带走（红色就只剩第一条有意义）。
  {
    const s = makeSession()
    await s.openPanel()
    s.clickRail('大纲')
    await settle()

    // 第一次打开：读请求先按住，逼出"编辑器已经画出来、正文还在路上"的那一刻。
    s.net.hold('/outline')
    s.clickButton('编辑')
    await settle()
    check(s.find('dsh-nv-modalbox').length === 1, 'A11 · 点「编辑」画出了编辑器（读请求还在飞）')
    s.net.land('/outline', { ok: true, text: '# 第一卷\n## 1 旧章' })
    await settle()
    const ta1 = s.find('dsh-nv-ta')[0]
    check(Boolean(ta1) && String(ta1.props.value).includes('旧章'), 'A11 · 读回包填进了正文', ta1 && oneLine(ta1.props.value))

    // 保存按住 → 取消 → 再编辑 → 敲字 → 旧回包这才落地。
    s.net.hold('/outline/save')
    s.clickButton('保存')
    await settle()
    check(s.button('保存中…') !== null, 'A11 · 点保存后按钮进入「保存中…」（请求确实在飞）')

    s.clickButton('取消')
    await settle()
    check(s.find('dsh-nv-modalbox').length === 0, 'A11 · 取消之后编辑器关掉了')

    s.net.reply('/outline', { ok: true, text: '# 第一卷\n## 1 旧章' })
    s.clickButton('编辑')
    await settle()
    const ta2 = s.find('dsh-nv-ta')[0]
    check(Boolean(ta2), 'A11 · 再点一次编辑，新开了一份编辑器')
    if (ta2) ta2.props.onChange({ target: { value: '# 第一卷\n## 2 新敲的这一章' } })
    await settle()

    const novelsBefore = s.net.countOf('/novel')
    s.net.land('/outline/save', { ok: true, arcs: 1, chapters: 2 })
    await settle()

    check(s.find('dsh-nv-modalbox').length === 1, 'A11 · 旧回包落地后，新开的编辑器还在（不许被它关掉）')
    const ta3 = s.find('dsh-nv-ta')[0]
    check(Boolean(ta3) && String(ta3.props.value).includes('新敲的这一章'), 'A11 · 刚敲的那一版还在正文框里', ta3 && oneLine(ta3.props.value))
    check(s.toastText() === '', 'A11 · 旧回包不许弹「已保存」', s.toastText())
    check(s.net.countOf('/novel') > novelsBefore, 'A11 · 旧回包仍然刷新盘上的数据（只更新数据、不动 UI）')
  }

  // —— 第二段：号对得上的正常保存，该关就关、该提示就提示 ——
  // 单独开一个会话：这一段不该因为上一段被改坏而连带失败或崩掉。
  {
    const t = makeSession()
    await t.openPanel()
    t.clickRail('大纲')
    await settle()
    t.clickButton('编辑')
    await settle()
    t.net.reply('/outline/save', { ok: true, arcs: 1, chapters: 2 })
    const save = t.button('保存')
    check(Boolean(save), 'A11 · 号对得上时，保存按钮可点')
    if (save) save.props.onClick()
    await settle()
    check(t.find('dsh-nv-modalbox').length === 0, 'A11 · 号还对得上时，保存成功才关编辑器')
    check(/已保存/.test(t.toastText()), 'A11 · 号对得上时才有「已保存」', t.toastText())
  }
}

// ---------------------------------------------------------------------------
// B4 —— Esc 只收最上面那一层；关面板要同步清浮层
// ---------------------------------------------------------------------------

async function caseB4() {
  console.log('\n[B4] Esc 看焦点、看浮层层级；关面板同步清浮层')

  const s = makeSession()
  await s.openPanel()
  check(s.isOpen(), 'B4 · 点侧栏入口，面板打开了')
  check(s.win.listenerCount('keydown') === 1, 'B4 · 面板开着时 window 上挂着一条 keydown 监听', `实际 ${s.win.listenerCount('keydown')} 条`)

  // ① 焦点在可交互元件里：这一下 Esc 归它，面板不许关。
  for (const [label, target] of [
    ['input', 'INPUT'],
    ['textarea', 'TEXTAREA'],
    ['select（右上下拉框）', 'SELECT'],
  ]) {
    s.esc(target)
    check(s.isOpen(), `B4 · 焦点在 ${label} 里按 Esc，面板不关`)
  }
  s.esc({ tagName: 'DIV', isContentEditable: true, getAttribute: () => null, closest: () => null })
  check(s.isOpen(), 'B4 · 焦点在 contenteditable 里按 Esc，面板不关')
  s.esc({ tagName: 'DIV', isContentEditable: false, getAttribute: (n) => (n === 'role' ? 'combobox' : null), closest: () => null })
  check(s.isOpen(), 'B4 · 焦点在自绘下拉（role=combobox）里按 Esc，面板不关')
  s.esc({ tagName: 'DIV', isContentEditable: false, getAttribute: (n) => (n === 'data-esc-own' ? '1' : null), closest: () => null })
  check(s.isOpen(), 'B4 · 焦点在标了 data-esc-own 的自绘浮层里按 Esc，面板不关')

  // ② 什么都不挡着：这一下 Esc 是"对面板说的"。
  s.esc({ tagName: 'BODY', isContentEditable: false, getAttribute: () => null, closest: () => null })
  check(!s.isOpen(), 'B4 · 焦点不在可交互元件里时，Esc 关掉面板')

  // ③ 弹框开着时，Esc 只收那一层（弹框里的下拉也是"可交互元素"，但不能因此关掉面板）。
  const t = makeSession()
  await t.openPanel()
  t.clickChip('dsh-nv-auto')
  await settle()
  check(t.find('dsh-nv-autoask').length === 1, 'B4 · 点顶栏「自动」，问步数的弹框出来了')
  t.esc('SELECT')
  check(t.find('dsh-nv-autoask').length === 0, 'B4 · 焦点在弹框的下拉里按 Esc，收掉的是弹框')
  check(t.isOpen(), 'B4 · ……面板本身还在')

  // ④ 关面板必须把浮层一起收掉：否则重开面板时弹框自己冒出来（审计里那条）。
  t.clickChip('dsh-nv-auto')
  await settle()
  check(t.find('dsh-nv-autoask').length === 1, 'B4 · 弹框又开起来了（为下一步做准备）')
  t.clickClose()
  check(!t.isOpen(), 'B4 · 点 ✕ 关掉了面板')
  await t.openPanel()
  check(t.find('dsh-nv-autoask').length === 0, 'B4 · 重开面板时「自动跑几步」不再自己冒出来')

  // ⑤ 炼化池（另一块浮层）同样：关面板就得收，重开不许残留。
  t.clickRail('技能')
  await settle()
  const poolBtn = t.buttonHas('技能炼化池')
  check(Boolean(poolBtn), 'B4 · 技能页有「技能炼化池」入口')
  if (poolBtn) poolBtn.props.onClick()
  await settle()
  check(t.find('dsh-nv-poolmask').length === 1, 'B4 · 炼化池浮层打开了')
  t.clickClose()
  check(!t.isOpen(), 'B4 · 在炼化池开着时关掉面板')
  await t.openPanel()
  check(t.find('dsh-nv-poolmask').length === 0, 'B4 · 重开面板时炼化池不再自己冒出来')

  // ⑥ 真 textarea（编辑器正文）里按 Esc：既不关面板，也不关编辑器——里面是稿子。
  const e = makeSession()
  await e.openPanel()
  e.clickRail('大纲')
  await settle()
  e.clickButton('编辑')
  await settle()
  const ta = e.find('dsh-nv-ta')[0]
  check(Boolean(ta), 'B4 · 编辑器里有真的 textarea')
  e.esc(asDomNode(ta) || 'TEXTAREA')
  check(e.isOpen(), 'B4 · 在编辑器正文里按 Esc，面板不关')
  check(e.find('dsh-nv-modalbox').length === 1, 'B4 · ……编辑器也不关（里面是用户敲的稿子）')
  // 焦点不在正文里（比如点在弹框遮罩上）也不能穿过去：弹框开着时 Esc 该被它挡住。
  e.esc('DIV')
  check(e.isOpen(), 'B4 · 编辑器开着时，Esc 不会穿过它把整个面板关掉')
  check(e.find('dsh-nv-modalbox').length === 1, 'B4 · ……而编辑器自己还在（要关它只能点取消/保存）')

  // ⑧ 关面板**不许**顺手把编辑器里的草稿清掉。
  //    closePanel 有意不碰 editor（里面是用户一个字一个字敲的字，见源码注释）；
  //    这一条是给"以后有人为了收拾浮层残留，顺手加个 editor: null"准备的。
  if (ta) ta.props.onChange({ target: { value: '# 第一卷\n## 3 敲了一半的草稿' } })
  await settle()
  e.clickClose()
  check(!e.isOpen(), 'B4 · 关掉面板')
  await e.openPanel()
  const kept = e.find('dsh-nv-ta')[0]
  check(Boolean(kept), 'B4 · 重开面板时编辑器还开着（草稿没被当成"浮层残留"清掉）')
  check(Boolean(kept) && String(kept.props.value).includes('敲了一半的草稿'), 'B4 · ……而且敲了一半的字原样都在', kept && oneLine(kept.props.value))

  // ⑦ 面板关掉之后监听要摘掉：不然一个关了的面板还在吃 Esc。
  check(s.win.listenerCount('keydown') === 1, 'B4 · 关掉面板前只剩一条 keydown 监听（没有重复注册）', `实际 ${s.win.listenerCount('keydown')} 条`)
}

// ---------------------------------------------------------------------------
// B5 —— 面板整块夹在视口里（打开时 / 拖动后 / 缩放后 / 窗口变化后）
// ---------------------------------------------------------------------------

async function caseB5() {
  console.log('\n[B5] 面板按当前视口夹取：整块可见、仍然拖得动')
  const gap = PANEL_GAP()
  check(Number.isFinite(gap) && gap > 0, 'B5 · 源码里有 PANEL_GAP（面板与视口边缘留的缝）', String(gap))

  const inside = (style, vw, vh) =>
    style &&
    Number.isFinite(style.left) &&
    Number.isFinite(style.top) &&
    Number.isFinite(style.width) &&
    Number.isFinite(style.height) &&
    style.width > 0 &&
    style.height > 0 &&
    style.left >= 0 &&
    style.top >= 0 &&
    style.left + style.width <= vw &&
    style.top + style.height <= vh

  // ① 默认 1000×700 的面板塞进 800×700 的窗口：整块必须看得见。
  //    这里测的就是审计里的那组数：以前 left+width=1016、top+height=772。
  const small = makeSession({ vw: 800, vh: 700 })
  await small.openPanel()
  const p1 = small.panelStyle()
  check(Boolean(p1), 'B5 · 面板画出来了')
  // 为什么单独断言这条监听：真浏览器里没有它，"窗口变了"根本不会触发重渲染，
  // 面板就停在旧尺寸上——而渲染时那次夹取恰好会被一次无关的重渲染掩盖过去。
  check(
    small.win.listenerCount('resize') === 1,
    'B5 · 面板开着时 window 上挂着一条 resize 监听',
    `实际 ${small.win.listenerCount('resize')} 条`,
  )
  check(inside(p1, 800, 700), 'B5 · 800×700 窗口里整块面板在视口内（✕ 和底部都在屏上）', JSON.stringify(p1))
  check(p1.width <= 800 - gap * 2 && p1.height <= 700 - gap * 2, 'B5 · 宽高被压到「视口减两条缝」以内', JSON.stringify(p1))

  // ② 缩窗口：resize 之后要自己收回视口。
  const p2 = small.resizeTo(600, 480)
  check(inside(p2, 600, 480), 'B5 · 窗口缩到 600×480 后面板自动收进视口', JSON.stringify(p2))
  // ③ 再放大：宽度跟着放宽，没有被"上一次的小窗口"永久卡死。
  const p3 = small.resizeTo(1400, 900)
  check(inside(p3, 1400, 900), 'B5 · 窗口放大后仍然在视口内', JSON.stringify(p3))
  check(p3.width > p2.width, 'B5 · 窗口放大后宽度跟着放宽（没有把尺寸焊死在最小值）', `${p2.width} → ${p3.width}`)

  // ④ 拖拽：换一个"面板比视口小"的窗口，才拖得动。
  const big = makeSession({ vw: 1200, vh: 800 })
  await big.openPanel()
  const q1 = big.panelStyle()
  check(inside(q1, 1200, 800), 'B5 · 1200×800 窗口里面板在视口内', JSON.stringify(q1))
  const head = big.find('dsh-nv-head')[0]
  check(Boolean(head) && typeof head.props.onMouseDown === 'function', 'B5 · 标题栏还是可拖的（有 onMouseDown）')

  // 往右下拖很远：先证明"真的动了"，再证明"贴住右下角没出去"。
  const q2 = big.drag(400, 300)
  check(q2.left > q1.left && q2.top > q1.top, 'B5 · 往右下拖，面板跟着动了', `${JSON.stringify(q1)} → ${JSON.stringify(q2)}`)
  const q3 = big.drag(4000, 4000)
  check(inside(q3, 1200, 800), 'B5 · 拖到右下角之后整块面板仍在视口内', JSON.stringify(q3))
  check(
    q3.left + q3.width === 1200 - gap && q3.top + q3.height === 800 - gap,
    'B5 · 右下角正好贴住视口的那条缝（不是越界、也不是提前停住）',
    JSON.stringify(q3),
  )

  // 往左上拖很远：贴住左上角，left/top 不许变负数。
  const q4 = big.drag(-4000, -4000)
  check(inside(q4, 1200, 800), 'B5 · 拖到左上角之后整块面板仍在视口内', JSON.stringify(q4))
  check(q4.left === gap && q4.top === gap, 'B5 · 贴边时 left/top 正好落在缝上（不是负数、也不是 0）', JSON.stringify(q4))

  // ⑤ 在很小的窗口里拖拽：宽高本来就被夹过，拖动不许把它推出视口。
  const tiny = makeSession({ vw: 700, vh: 520 })
  await tiny.openPanel()
  tiny.drag(900, 900)
  const t1 = tiny.panelStyle()
  check(inside(t1, 700, 520), 'B5 · 700×520 窗口里怎么拖都不出界', JSON.stringify(t1))

  // ⑥ 窗口缩小时被拉回视口的位置要**写回**（不只是画的时候夹一下）。
  //    用一个**新会话**：面板刚打开时是居中的（1200 宽里 left=100，没贴在缝上）。
  //    这样才能区分两件事——"位置真的写回了 store"（缩完再放大仍停在 8）和
  //    "只有渲染时夹了一下"（放大后又跳回 100）。这一条也是"resize 处理真的跑了"的
  //    唯一外部可见证据：只看"画出来在不在视口里"的话，渲染时的夹取会把缺失的
  //    resize 处理完全掩盖掉（每次读一次树都会重算一遍）。
  const fitS = makeSession({ vw: 1200, vh: 800 })
  await fitS.openPanel()
  const centered = fitS.panelStyle()
  check(centered.left > gap, 'B5 · 1200×800 刚打开时面板是居中的（没贴边，后面才分得清）', JSON.stringify(centered))
  fitS.resizeTo(700, 500)
  const pulled = fitS.panelStyle()
  check(pulled.left === gap && pulled.top === gap, 'B5 · 缩到 700×500 时面板被拉到缝上', JSON.stringify(pulled))
  const back = fitS.resizeTo(1200, 800)
  check(
    back.left === gap && back.top === gap,
    'B5 · 再把窗口放大：位置留在被拉回的地方（证明 resize 处理把位置写了回去）',
    `${JSON.stringify(centered)} → ${JSON.stringify(back)}`,
  )

  // ⑦ 手拖右下角放大：宽高有上限，right/bottom 也不许被推出视口。
  //    以前这里只管宽高（innerWidth-24），left/top 不动，拉大到一定程度右半边就出界了。
  const resized = big.resizePanel(5000, 5000)
  check(inside(resized, 1200, 800), 'B5 · 往右下角拉大之后整块面板仍在视口内', JSON.stringify(resized))
  check(
    resized.width <= 1200 - gap * 2 && resized.height <= 800 - gap * 2,
    'B5 · 宽高被视口夹住（不是只有 right/bottom 越界）',
    JSON.stringify(resized),
  )
}

/** 面板与视口边缘的缝：从源码读，避免断言里再写一个"8"（两处各写一个数早晚会漂）。 */
function PANEL_GAP() {
  const m = SRC.match(/const PANEL_GAP = (\d+)/)
  return m ? Number(m[1]) : NaN
}

// ---------------------------------------------------------------------------
// D13 —— 失败回包要说出真实原因；不是 JSON 时不许报「HTTP 200」
// ---------------------------------------------------------------------------

async function caseD13() {
  console.log('\n[D13] api() 的失败回包：body.reason 要透出，非 JSON 不许说成 HTTP 200')

  // ① /pool 那种 {ok:false, reason}：真实原因必须出现在界面上。
  const s = makeSession()
  s.net.reply('/state', { ok: false, reason: '池子读坏了：_pool.json 不是合法 JSON' }, 404)
  s.clickEntry()
  await settle()
  const err1 = s.errorText()
  check(err1.includes('池子读坏了'), 'D13 · {ok:false,reason} 的真实原因透到了界面上', err1 || '（错误带是空的）')
  check(!/HTTP 404/.test(err1), 'D13 · ……而不是那句毫无线索的「HTTP 404」', err1)

  // ② 回包根本不是 JSON（status 200）：要说清"不是 JSON"，绝不能只印状态码。
  const t = makeSession()
  t.net.notJson('/state', 200)
  t.clickEntry()
  await settle()
  const err2 = t.errorText()
  check(err2.includes('不是 JSON'), 'D13 · 回包不是 JSON 时把这件事说出来', err2 || '（错误带是空的）')
  check(!err2.includes('HTTP 200'), 'D13 · ……不许把「HTTP 200」当成错误显示（那读起来像成功）', err2)

  // ③ status 本身有用时（5xx）仍然要带上：别为了避开 200 把 502 也一起扔掉。
  const u = makeSession()
  u.net.notJson('/state', 502)
  u.clickEntry()
  await settle()
  const err3 = u.errorText()
  check(err3.includes('不是 JSON') && err3.includes('HTTP 502'), 'D13 · 502 这种状态码本身是证据，要带上', err3 || '（错误带是空的）')

  // ④ body.ok===true 时不许误报（防止把"透出 reason"写成"有 reason 就报错"）。
  const v = makeSession()
  v.net.reply('/state', { ok: true, reason: '这只是个备注', novels: baseState().novels })
  v.clickEntry()
  await settle()
  check(v.errorText() === '', 'D13 · ok:true 的回包即使带 reason 也不报错', v.errorText())
}

// ---------------------------------------------------------------------------
// D14 —— toast 的层级必须高于面板里所有浮层
// ---------------------------------------------------------------------------

/** 从源码里切出 CSS 模板字符串。切不出来返回空串（断言会红，而不是静默通过）。 */
function cssTextOf(src) {
  const mark = 'const CSS = `'
  const start = src.indexOf(mark)
  if (start < 0) return ''
  const from = start + mark.length
  const end = src.indexOf('`', from)
  if (end < 0) return ''
  return src.slice(from, end)
}

/** 极简 CSS 规则切分：够读出选择器和声明块，@media/@keyframes 里的内层也是合法结果。 */
function cssRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(clean))) {
    const selectors = m[1]
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    out.push({ selectors, body: m[2] })
  }
  return out
}

function declOf(body, name) {
  const m = String(body).match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`))
  return m ? m[1].trim() : ''
}

function caseD14() {
  console.log('\n[D14] toast 的 z-index 高于面板里所有浮层')
  const css = cssTextOf(SRC)
  check(Boolean(css) && css.length > 2000, 'D14 · 能从源码里切出 CSS 模板（后面几条的前提）', `${css.length} 字符`)
  const rules = cssRules(css)
  check(rules.length > 50, 'D14 · CSS 规则切得出来', `${rules.length} 条`)

  const toastRules = rules.filter((r) => r.selectors.includes('.dsh-nv-toast'))
  check(toastRules.length === 1, 'D14 · .dsh-nv-toast 只有一条规则', `实际 ${toastRules.length} 条`)
  const toastZ = Number(declOf(toastRules[0] ? toastRules[0].body : '', 'z-index'))
  check(Number.isFinite(toastZ), 'D14 · .dsh-nv-toast 写了 z-index', toastRules[0] ? toastRules[0].body : '（没有这条规则）')

  // 外层那个 fixed 容器（z-index:232）不参与"面板内部谁压谁"，要排掉；
  // 否则 toast 永远比不过它，这条断言就只能靠"把 232 也一起抬上去"来骗绿。
  const others = rules
    .filter((r) => !r.selectors.includes('.dsh-nv-toast') && !r.selectors.some((s) => s.includes('.dsh-nv-layer')))
    .map((r) => Number(declOf(r.body, 'z-index')))
    .filter((n) => Number.isFinite(n))
  const maxOther = others.length ? Math.max.apply(null, others) : 0
  check(maxOther >= 8, 'D14 · 面板里的浮层确实带 z-index（断言不是空转）', `最高的浮层 z-index=${maxOther}`)
  check(Number.isFinite(toastZ) && toastZ > maxOther, `D14 · toast 的 z-index 高于最高的浮层`, `toast=${toastZ} / 浮层最高=${maxOther}`)

  // 遮罩色（半透明黑）那两个就是要压住面板内容的层，逐条点名一次，
  // 免得以后有人把 modal/poolmask 的 z-index 抬到 toast 上面还觉得"没人会注意"。
  for (const cls of ['.dsh-nv-modal', '.dsh-nv-poolmask']) {
    const rule = rules.filter((r) => r.selectors.includes(cls))[0]
    const z = rule ? Number(declOf(rule.body, 'z-index')) : NaN
    check(Number.isFinite(z) && toastZ > z, `D14 · toast 高于 ${cls}`, `${cls} z-index=${rule ? declOf(rule.body, 'z-index') : '（没有这条规则）'}`)
  }
}

// ---------------------------------------------------------------------------
// D15 —— 「只看这一章」发的是章号，不是 chapter 对象
// ---------------------------------------------------------------------------

async function caseD15() {
  console.log('\n[D15] 「只看这一章」把章号发上去')
  const s = makeSession()
  await s.openPanel()
  s.clickRead()
  await settle()
  check(s.net.calls.some((c) => c.key === '/chapter'), 'D15 · 点「读正文」拉到了这一章')
  s.clickRail('自然度')
  await settle()
  const btn = s.button('只看这一章')
  check(Boolean(btn), 'D15 · 自然度页有「只看这一章」')
  if (!btn) return
  const before = s.net.countOf('/natural')
  btn.props.onClick()
  await settle()
  const postsToNatural = s.net.posts.filter((p) => p.key === '/natural')
  check(s.net.countOf('/natural') > before, 'D15 · 点它真的发了一次 /natural')
  const last = postsToNatural[postsToNatural.length - 1]
  const body = (last && last.body) || {}
  check(body.chapter === 1, 'D15 · 请求体里带的是章号 1（数字）', JSON.stringify(body.chapter))
  check(typeof body.chapter === 'number', 'D15 · ……类型是 number（不是那个 chapter 对象）', typeof body.chapter)
  check(!JSON.stringify(body).includes('"chapter":{'), 'D15 · ……请求体里没把整个对象塞进去', oneLine(JSON.stringify(body)))
}

// ---------------------------------------------------------------------------
// 跑
// ---------------------------------------------------------------------------

console.log('\n[panel-fix] A11 / B4 / B5 / D13 / D14 / D15')

// 每组各自兜住异常：某一组被测的路径被改坏时（比如编辑器根本没打开，下一句就找不到按钮），
// 它应该只是**这一组**红，而不是把后面几组的断言一起带走——否则一份红报告只说明第一条坏了。
const CASES = [
  ['A11', caseA11],
  ['B4', caseB4],
  ['B5', caseB5],
  ['D13', caseD13],
  ['D14', () => caseD14()],
  ['D15', caseD15],
]
for (const [id, fn] of CASES) {
  try {
    await fn()
  } catch (error) {
    check(false, `${id} · 这一组用例崩了（断言没跑完，上面缺的就是缺了）`, (error && error.message) || String(error))
  }
}

console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
