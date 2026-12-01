window.__ModuleLoader__.load({
	id: "dsh-novelist",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		/**
		 * dsh-novelist —— 客户端半边：侧栏入口 + 浮层工作面板。
		 *
		 * 为什么是浮层而不是右侧栏：右侧栏一个 tab 只有 ~300px，
		 * 放不下"章表 + 正文阅读 + 设定 + 体检"。所以按 dsh-modeler 的成熟做法：
		 *   - sidebar.footer.action 放入口按钮（设置旁边；侧栏收成窄条时只剩图标）
		 *   - shell.overlay 放真正的工作面板（frame 级浮层，非模态，不挡 DSH 操作）
		 *
		 * 为什么不放 conversation.composer.dock：那一条在实测里并进了底部的状态栏
		 * （tok/s、缓存、字数那一行），一颗插件按钮挤在那儿既不像入口又干扰读数。
		 *
		 * 这个文件是单文件 CommonJS：build.mjs 的零依赖路径只吃这种形式，
		 * 不需要 esbuild、不需要装任何东西，改完 `node build.mjs` 就能用。
		 */

		const React = require('react')
		const h = React.createElement
		const { useState, useEffect, useRef } = React

		const ROUTE_SEGMENT = '/dsh-novelist'

		// ---------------------------------------------------------------------------
		// 语言：DSH 的语言开关只写 <html lang>，从不碰 navigator
		// ---------------------------------------------------------------------------
		// 旧写法是 `const ZH = navigator.language.startsWith('zh')`，模块级 const，
		// bundle 加载那一刻算一次就焊死了。而 DSH 切语言走的是 dsh-client-locale 的
		// syncDocumentLanguage —— 它只把 documentElement.lang 写成 'zh-CN' 或 active
		// （见该插件 lib/client.js），navigator.language 一辈子不变。
		// 结果：zh-CN 浏览器把 DSH 切成 English 之后，DSH 自己的插件卡片跟着变英文
		// （它读 locale/*.json），我们的面板还是整屏中文，同一块界面上两种语言。
		//
		// 也不能简单换成 documentElement.lang：这个 bundle 是 lazy-CJS 按需加载的，
		// 可能早于 locale 运行时把 lang 写进去（那时读到空串，整屏英文）。
		// 所以初始值"lang 有值就用、空着退回 navigator"，之后盯 html[lang] 跟踪。
		let LANG_TAG = readLangTag()
		let ZH = isZhTag(LANG_TAG)

		function readLangTag() {
		  const fromDoc =
		    typeof document !== 'undefined' && document.documentElement
		      ? String(document.documentElement.getAttribute('lang') || '')
		      : ''
		  if (fromDoc) return fromDoc
		  return String((typeof navigator !== 'undefined' && navigator.language) || '')
		}

		function isZhTag(tag) {
		  return String(tag || '')
		    .toLowerCase()
		    .startsWith('zh')
		}

		// 下面这几份文案以前是模块级 const。现在都是"工厂 + let"：切语言时整份重建。
		// 为什么用工厂而不是把中文英文各写一份对象：文案只有一处来源，漏译一处就是一个洞。
		let TEXT = textSet()

		function textSet() {
		  return {
		    title: ZH ? '小说工坊' : 'Novel workshop',
		    tabChapters: ZH ? '章节' : 'Chapters',
		    tabOutline: ZH ? '大纲' : 'Outline',
		    tabBible: ZH ? '设定' : 'Bible',
		    tabThreads: ZH ? '伏笔' : 'Threads',
		    tabLedger: ZH ? '台账' : 'Ledger',
		    tabAudit: ZH ? '体检' : 'Audit',
		    tabNatural: ZH ? '自然度' : 'Natural',
		    tabPath: ZH ? '文件' : 'Files',
		    edit: ZH ? '编辑' : 'Edit',
		    save: ZH ? '保存' : 'Save',
		    saving: ZH ? '保存中…' : 'Saving…',
		    cancel: ZH ? '取消' : 'Cancel',
		    saved: ZH ? '已保存' : 'Saved',
		    empty: ZH ? '书库里还没有书。' : 'No novels in the library yet.',
		    emptyHint: ZH
		      ? '在对话里说「新建一本小说」或直接用 novel_new。'
		      : 'Ask in the chat, or call novel_new.',
		    loading: ZH ? '读取中…' : 'Loading…',
		    auditRun: ZH ? '运行体检' : 'Run audit',
		    auditIdle: ZH ? '还没体检。每 5–10 章跑一次。' : 'No audit yet. Run it every 5–10 chapters.',
		    copyNext: ZH ? '复制续写指令' : 'Copy continue prompt',
		    copyAll: ZH ? '复制全部问题' : 'Copy all',
		    copyOne: ZH ? '复制这一条' : 'Copy this',
		    copyFlaws: ZH ? '复制五层表' : 'Copy 5 layers',
		    flawsTitle: ZH ? '五层偏差' : 'Five layers',
		    copied: ZH ? '已复制到剪贴板' : 'Copied',
		    openDir: ZH ? '打开书目录' : 'Open folder',
		    openRoot: ZH ? '打开书库' : 'Open library',
		    export: ZH ? '导出' : 'Export',
		    close: ZH ? '关闭' : 'Close',
		    minimize: ZH ? '收起' : 'Minimize',
		    noBook: ZH ? '还没有书' : 'No book',
		    words: ZH ? '字' : 'words',
		    prev: ZH ? '上一章' : 'Previous',
		    next: ZH ? '下一章' : 'Next',
		    tabStats: ZH ? '统计' : 'Stats',
		    tabStyle: ZH ? '风格' : 'Style',
		    tabSkills: ZH ? '技能' : 'Skills',
		    skillsHint: ZH ? '勾选中的技能会进下一章的硬约束。技能只描述"怎么写"，不写世界观和情节。' : 'Checked skills join the hard constraints.',
		    skillsEmpty: ZH ? '技能库是空的。用法：技能炼化池里丢几本样书 → 复制提炼口令 → 贴回对话里跑。' : 'No skills yet.',
		    skillsPool: ZH ? '技能炼化池' : 'Skill pool',
		    reqLabel: ZH ? '技能提取要求' : 'Extraction requirements',
		    reqHint: ZH ? '这本书要提炼什么（如：只提对话节奏、别碰世界观）' : 'What to extract from this book',
		    pool: ZH ? '炼化池' : 'Pool',
		    poolTitle: ZH ? '炼化池 · 样本书' : 'Refining pool',
		    poolRaw: ZH ? '未炼化' : 'Raw',
		    poolDone: ZH ? '已炼化' : 'Refined',
		    poolDrop: ZH ? '把 .txt 拖进来，或粘贴完整路径' : 'Drop .txt here, or paste a full path',
		    poolAdd: ZH ? '添加' : 'Add',
		    poolGroupNew: ZH ? '新建分组' : 'New group',
		    poolCopy: ZH ? '复制炼化口令' : 'Copy commands',
		    poolEmptyRaw: ZH ? '池子空了。拖几本样书进来。' : 'Pool is empty.',
		    poolEmptyDone: ZH ? '还没有炼化过的。' : 'Nothing refined yet.',
		    search: ZH ? '搜章名 / 摘要 / 章号' : 'Search title, summary, no.',
		    filterAll: ZH ? '全部' : 'All',
		    groupArc: ZH ? '按卷分组' : 'By arc',
		    cardTitle: ZH ? '章卡' : 'Card',
		    readBtn: ZH ? '读正文' : 'Read',
		    backList: ZH ? '返回章表' : 'Back',
		    ctxBtn: ZH ? '预览上下文包' : 'Preview context',
		    ctxTitle: ZH ? '上下文包预览' : 'Context preview',
		    ctxEmpty: ZH ? '生成一次，看这一章会拿到哪些材料。' : 'Build it to see what this chapter gets.',
		    statWords: ZH ? '每章字数' : 'Words per chapter',
		    statStatus: ZH ? '状态分布' : 'Status mix',
		    statArcs: ZH ? '卷进度' : 'Arc progress',
		    statThreads: ZH ? '伏笔' : 'Threads',
		  }
		}

		let STATUS = statusSet()

		function statusSet() {
		  return {
		    planned: { label: ZH ? '待写' : 'Planned', tone: 'idle' },
		    draft: { label: ZH ? '草稿' : 'Draft', tone: 'warn' },
		    revised: { label: ZH ? '修订' : 'Revised', tone: 'brand' },
		    final: { label: ZH ? '定稿' : 'Final', tone: 'ok' },
		    cut: { label: ZH ? '废弃' : 'Cut', tone: 'idle' },
		  }
		}

		/**
		 * 线性图标（16 格）。
		 * 为什么不用 emoji：DSH 自己的图标都是单色描边，彩色 emoji 混在侧栏和页签里
		 * 会显得像另一个应用的控件，而且不同系统上形状差别很大。
		 */
		const ICON_PATHS = {
		  book: 'M2.8 4.2c1.9-.7 3.7-.5 5.3.6 1.6-1.1 3.4-1.3 5.3-.6v8.2c-1.9-.7-3.7-.5-5.3.6-1.6-1.1-3.4-1.3-5.3-.6V4.2Z M8.1 4.9v8.1',
		  list: 'M3.2 4.2h.8 M6.2 4.2h6.6 M3.2 8h.8 M6.2 8h6.6 M3.2 11.8h.8 M6.2 11.8h6.6',
		  cards: 'M3.6 5.4h8.8v7.2H3.6z M5.2 3.4h7v1.2',
		  check: 'M3 8a5 5 0 1 0 10 0A5 5 0 1 0 3 8Z M5.7 8.1l1.6 1.6 2.9-3.3',
		  pin: 'M8 14s4-4.3 4-7A4 4 0 0 0 4 7c0 2.7 4 7 4 7Z M8 6.4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
		  map: 'M2.6 4.6l3.4-1.4 4 1.4 3.4-1.4v8.6L10 13.2 6 11.8l-3.4 1.4V4.6Z M6 3.2v8.6 M10 4.6v8.6',
		  folder: 'M2.6 4.6h3.4l1.2 1.4h6.2v6.2H2.6V4.6Z',
		  ledger: 'M2.9 3.9h10.2v8.2H2.9z M2.9 6.5h10.2 M6.5 6.5v5.6',
		  copy: 'M6.2 6.2h6.4v6.4H6.2z M9.4 6.2V3.4H3.4v6h2.8',
		  pen: 'M3 13l.9-2.8 6-6 1.9 1.9-6 6L3 13Z M9.2 5.4l1.9 1.9',
		  chart: 'M2.8 12.6V7.4 M6.1 12.6V4.2 M9.4 12.6V8.8 M12.7 12.6V5.8',
		  brush: 'M11.6 2.8l1.6 1.6-6.2 6.2-2.4.8.8-2.4 6.2-6.2Z M3 13.6c.9 0 1.6-.7 1.6-1.6 0 .9-.7 1.6-1.6 1.6Z',
		  skill: 'M8 2.6l1.5 3.2 3.5.4-2.6 2.4.7 3.4L8 10.4 4.9 12l.7-3.4L3 6.2l3.5-.4L8 2.6Z',
		  search: 'M4 7.2a3.4 3.4 0 1 0 6.8 0 3.4 3.4 0 1 0-6.8 0Z M9.8 10.4l2.6 2.6',
		}

		function Icon(props) {
		  const size = props.size || 14
		  return h(
		    'svg',
		    {
		      width: size,
		      height: size,
		      viewBox: '0 0 16 16',
		      fill: 'none',
		      stroke: 'currentColor',
		      strokeWidth: 1.35,
		      strokeLinecap: 'round',
		      strokeLinejoin: 'round',
		      'aria-hidden': 'true',
		      focusable: 'false',
		      style: { display: 'block', flex: 'none' },
		    },
		    h('path', { d: ICON_PATHS[props.name] || ICON_PATHS.book }),
		  )
		}

		// ---------------------------------------------------------------------------
		// 挂载前缀：DSH 可能挂在子路径下
		// ---------------------------------------------------------------------------

		function mountPrefix() {
		  try {
		    const url = new URL(String(document.baseURI || location.href))
		    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
		    return url.pathname.replace(/\/+$/, '')
		  } catch {
		    return ''
		  }
		}

		const ROUTE = mountPrefix() + ROUTE_SEGMENT

		// ---------------------------------------------------------------------------
		// 极小的模块级 store：两个入口 + 面板共享同一份状态
		// ---------------------------------------------------------------------------

		const store = {
		  open: false,
		  // 当前语言标签（就是 html[lang]）。它不改任何文案——文案在模块级常量里——
		  // 唯一的作用是"写一下，让订阅者重渲染一遍"，否则切换语言后界面不会自己刷。
		  locale: '',
		  slug: null,
		  tab: 'chapters',
		  readerNo: null,
		  cardNo: null,
		  q: '',
		  statusFilter: 'all',
		  groupArc: true,
		  ctx: null,
		  ctxBusy: false,
		  styleData: null,
		  styleBusy: false,
		  styleConflict: null,
		  pool: null,
		  poolOpen: false,
		  poolBusy: false,
		  skillPool: null,
		  skillPoolOpen: false,
		  skillsData: null,
		  skillsBusy: false,
		  state: null,
		  detail: null,
		  chapter: null,
		  // detail 对应的"这本书在 /state 里的指纹"。轮询靠它判断要不要再拉一次 383 KB 的
		  // /novel：值对得上就是没变。空串 = 没有可信指纹，下一轮老老实实拉。
		  stamp: '',
		  audit: null,
		  auditBusy: false,
		  // 自然度：和体检分开存。体检的结论是"必须处理"，自然度只是"相对你平时的写法偏了多少"，
		  // 混在一个 state 里会让"没跑过自然度"被画成"没有自然度问题"。
		  natural: null,
		  naturalBusy: false,
		  naturalError: '',
		  // 自动推进：autoSupported 是"这个 profile 有没有 agents 服务"，
		  // 和 auto（这本书的开关状态）分开——否则"不支持"和"关着"在界面上长得一样。
		  auto: null,
		  autoSupported: false,
		  autoBusy: false,
		  // 读不到自动推进状态时记在这里：这时 auto 是 null，但**不能画成"关"**——
		  // 后台可能正在跑，人点一下以为在开、实际在关，白亏一章。
		  autoError: '',
		  // 工具面：按需（平时只露 novel_open / novel_list）还是常驻（24 个一直都在）。
		  // null = 还没读到；这时开关画成禁用，不画成"按需"——猜错方向会把一整套工具关掉。
		  surface: null,
		  surfaceBusy: false,
		  surfaceError: '',
		  // 文风 / 技能这些慢请求失败时，光弹个 toast 是不够的（1.8 秒就没了），
		  // 页面会永久停在"读取中…"或者显示成"库是空的"。错误要留在页面上。
		  styleError: '',
		  skillsError: '',
		  poolError: '',
		  // 开自动之前先问一句"跑几章"。null = 没在问；{max} = 弹着框、当前填的章数。
		  autoDialog: null,
		  // 新建书弹框。null = 没在问。
		  newBook: null,
		  editor: null,
		  busy: false,
		  error: '',
		  toast: '',
		  // 导出回执里「有 N 章没导出来」那一段。
		  //
		  // 为什么不复用 toast：toast 1.8 秒就自己消失（见 toast()），而且 CSS 是
		  // nowrap + text-overflow:ellipsis 的一行——把"缺了 9 章、第 3、7、12 章…"拼进去
		  // 只会被截掉半句，反而像是显示坏了。缺章是用户马上要拿去投稿的成品稿，
		  // 必须在面板上停住、等他读完自己关掉。
		  exportNotice: null,
		  geom: { left: null, top: 72, w: 1000, h: 700, max: false },
		  drag: null,
		}

		const listeners = new Set()

		function emit() {
		  for (const fn of listeners) {
		    try {
		      fn()
		    } catch {
		      /* 单个订阅者出错不该拖垮别的入口 */
		    }
		  }
		}

		function set(patch) {
		  Object.assign(store, patch)
		  emit()
		}

		function useStore() {
		  const [, force] = useState(0)
		  useEffect(() => {
		    const fn = () => force((n) => n + 1)
		    listeners.add(fn)
		    return () => listeners.delete(fn)
		  }, [])
		  return store
		}

		let toastTimer = null
		function toast(message) {
		  set({ toast: message })
		  if (toastTimer) clearTimeout(toastTimer)
		  toastTimer = setTimeout(() => set({ toast: '' }), 1800)
		}

		// ---------------------------------------------------------------------------
		// 面板开合 / 浮层层级 / 视口夹取
		// ---------------------------------------------------------------------------
		// 这三件事写在 store 旁边、而不是写在 Panel 里面，是因为它们全是"面板作为一个整体"
		// 的规矩：谁能关它、关它的时候要顺手收什么、它允许待在哪儿。放进组件里就会变成
		// "每个关它的地方各写一遍"，而 B4 的形状正是**只写了一半**：Esc 只调了
		// `set({open:false})`，浮层状态留在 store 里，于是下次开面板时弹框自己冒出来。

		/**
		 * 关面板的**唯一**出口。
		 *
		 * 为什么必须收口：面板是这些浮层的父容器。父容器一关，弹框既看不见、也没人收，
		 * 它们的 state 还留在 store 里——下次开面板时自己弹在屏幕上。真实症状：
		 * 「自动推进：本次跑几步？」在用户根本没点那个开关的情况下跳出来。
		 *
		 * 收掉哪些：
		 *   autoDialog / newBook —— 「问你一件事」的弹框，里面没有值得保留的用户输入；
		 *   poolOpen            —— 炼化池整块浮层（只有路径输入框里的临时文本）。
		 * 不收哪些：
		 *   editor —— 里面是用户一个字一个字敲的稿子。关个面板就把它丢掉，正是 A11
		 *             那一类"稿子被静默吃掉"的错误；重开面板时它原样回来才是对的。
		 *   busy / error / toast —— 在飞的请求、错误带、提示条不属于界面层，清了会让
		 *             "正在保存"看起来像失败。
		 *   styleConflict —— 它不是浮层，是风格页正文里的一段话（见 StyleTab）。
		 */
		function closePanel() {
		  set({ open: false, autoDialog: null, newBook: null, poolOpen: false })
		}

		/**
		 * 当前最上面那一层浮层（没有就返回空串）。
		 *
		 * 顺序是 Panel 渲染顺序的倒序：后渲染的盖在上面，所以先问后渲染的那个。
		 *
		 * 编辑器**也算一层**，但它和另外三个不一样：它挡着 Esc（不许 Esc 穿过它去关面板），
		 * 却不吃这一下 Esc（不关自己）。理由只有一个——里面是用户一个字一个字敲的稿子，
		 * Esc 误触一下整屏丢掉，比"按了没反应"坏得多。要关它请点「取消」或「保存」。
		 */
		function topLayer() {
		  if (store.poolOpen) return 'pool'
		  if (store.newBook) return 'book'
		  if (store.autoDialog) return 'auto'
		  if (store.editor) return 'editor'
		  return ''
		}

		/** 收掉一层。Esc 的第一顺位：有浮层时只收最上面那一层，绝不连带关掉面板。 */
		function closeLayer(layer) {
		  if (layer === 'pool') return set({ poolOpen: false })
		  if (layer === 'book') return set({ newBook: null })
		  if (layer === 'auto') return set({ autoDialog: null })
		  return undefined
		}

		/**
		 * 焦点是不是落在一个"自己会吃 Esc"的可交互元件上。
		 *
		 * 以前 Esc 只看 defaultPrevented，于是"在右上下拉框里按一下 Esc"直接把整个面板关掉：
		 * 用户想收的是那个下拉，关掉的却是他的工作面板（正读的那一章、刚打开的大纲、敲了一半
		 * 的搜索词），而且没有任何确认。
		 *
		 * 认这几种：
		 *   · INPUT / TEXTAREA / SELECT / OPTION —— 原生表单控件（select 的弹出层由浏览器自己收，
		 *     那一层根本不会把 keydown 送到页面；这里管的是"下拉已经收着、焦点还在 select 上"）；
		 *   · contenteditable —— 富文本 / 自绘输入；
		 *   · role=combobox / listbox / menu / textbox / searchbox —— 自绘下拉、自绘菜单的语义标记；
		 *   · data-esc-own —— 本面板自己的约定：以后任何自绘浮层（级联下拉、日期选择…）
		 *     只要在根节点挂这个属性，Esc 就归它自己处理，不必回来改这个函数。
		 * 一个都不是 → 这一下 Esc 是"对面板说的"，可以关面板。
		 */
		function escOwnedBy(target) {
		  if (!target || typeof target !== 'object') return false
		  const tag = String(target.tagName || '').toUpperCase()
		  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true
		  if (target.isContentEditable === true) return true
		  const attrOf = (name) => {
		    try {
		      return target.getAttribute ? String(target.getAttribute(name) || '') : ''
		    } catch {
		      return ''
		    }
		  }
		  const role = attrOf('role').toLowerCase()
		  if (role === 'combobox' || role === 'listbox' || role === 'menu' || role === 'textbox' || role === 'searchbox') return true
		  if (attrOf('data-esc-own')) return true
		  // 焦点可能在自绘下拉的某个格子里（格子本身是 div/span）：往上找一层。
		  try {
		    if (typeof target.closest === 'function' && target.closest('[data-esc-own]')) return true
		  } catch {
		    /* 某些节点（比如 SVG 里）closest 会抛；抛了就当它不吃 Esc */
		  }
		  return false
		}

		/**
		 * 面板与视口边缘留的缝（px）。
		 * 贴边时圆角和投影会被切掉，看着像面板被裁了一块——留 8px 就够了。
		 */
		const PANEL_GAP = 8

		/** 视口尺寸。量不出来（老宿主 / 非浏览器环境）时给 0，由 clampPanelGeom 决定不夹。 */
		function viewportSize() {
		  const vw = typeof window !== 'undefined' ? Number(window.innerWidth) || 0 : 0
		  const vh = typeof window !== 'undefined' ? Number(window.innerHeight) || 0 : 0
		  return { vw, vh }
		}

		/**
		 * 把面板的几何夹进视口：整块可见、且仍然拖得动。
		 *
		 * 为什么非夹不可：默认 1000×700 是在 1440×900 的屏上定的，可面板只记"上次放在哪"，
		 * 从不问视口有多大。800×700 的窗口里 `left+width=1016`、`top+height=772`——
		 * 右上角那颗 ✕ 和底部那条「共 N 章」整块在屏幕外，面板关不掉、进度看不见，
		 * 而它画得完全正常，只是画到了看不见的地方。
		 *
		 * 三条规矩：
		 *   ① 宽高先夹到"视口减两条缝"。窗口比默认尺寸小时面板跟着缩，绝不低于 1px；
		 *   ② 位置夹进 [缝, 视口-面板-缝]，所以左/上永不越界、右/下也不会；
		 *   ③ 量不出视口（vw/vh 为 0）时**不夹**：宽高兜成正数，位置只把"没记过"的默认值
		 *      落成具体数字（left=16 / top=72）。不再把 left 留成 null——那会让 CSS 走 `left:auto`，
		 *      面板突然贴到 static 位置（左上角）去，"读不到窗口尺寸"就变成了"界面坏了"。
		 */
		function clampPanelGeom(geom, view) {
		  const g = geom || {}
		  const vw = Math.max(0, Math.round(Number(view && view.vw) || 0))
		  const vh = Math.max(0, Math.round(Number(view && view.vh) || 0))
		  const wantW = Number(g.w) || 1000
		  const wantH = Number(g.h) || 700
		  if (!vw || !vh) {
		    return Object.assign({}, g, {
		      w: Math.max(1, wantW),
		      h: Math.max(1, wantH),
		      left: g.left == null ? 16 : Math.round(Number(g.left) || 0),
		      top: g.top == null ? 72 : Math.round(Number(g.top) || 0),
		    })
		  }
		  // 视口小到连两条缝都不够时，Math.max(1, …) 兜住：宽高必须是正数，否则 CSS 直接失效。
		  const w = Math.max(1, Math.min(wantW, vw - PANEL_GAP * 2))
		  const h = Math.max(1, Math.min(wantH, vh - PANEL_GAP * 2))
		  const maxLeft = Math.max(PANEL_GAP, vw - w - PANEL_GAP)
		  const maxTop = Math.max(PANEL_GAP, vh - h - PANEL_GAP)
		  // 默认（left 没记过）是水平居中；top 的默认值是 72（顶栏下方，别压住宿主 header）。
		  const wantLeft = g.left == null ? Math.round((vw - w) / 2) : Number(g.left) || 0
		  const wantTop = g.top == null ? 72 : Number(g.top) || 0
		  return Object.assign({}, g, {
		    w,
		    h,
		    left: Math.min(maxLeft, Math.max(PANEL_GAP, Math.round(wantLeft))),
		    top: Math.min(maxTop, Math.max(PANEL_GAP, Math.round(wantTop))),
		  })
		}

		// ---------------------------------------------------------------------------
		// 语言切换
		// ---------------------------------------------------------------------------

		// —— 侧栏入口的 label：注册快照，宿主没有热更新 API ——
		// 症状：`apply()` 里 `label: TEXT.title` 只在注册那一刻算一次。面板里的文案
		// 跟着 TEXT 重建走，侧栏那一格的 label 却停在旧语言，切回中文再切过去也不变。
		//
		// 查过宿主真身（app.asar → dsh-client-ui-renderer/src/client/registry.ts 的
		// `class SlotRegistry`）：对外只有 inject / register / registerFactory /
		// entries / entriesOfSlot / snapshot / subscribe / getVersion / spec /
		// install·installLocale·installScope / provideRoot / bindStoreScope。
		// **没有 update / patch / setOptions 这一类入口**——register() 是把 options
		// 一次性抄进 SlotCore 的记录，返回值就是那条记录唯一的句柄（disposer）。
		// 也就是说"原地改 label"在宿主层面根本不存在，写出来只会是看着对、实际不生效。
		//
		// 唯一真能生效的路径：把旧注册 dispose 掉，用新的 TEXT.title 再 register 一次。
		// 所以留一个 reloadEntry 把手给 applyLocale 调；apply 里挂载入口时把它填上，
		// 插件卸载时清掉。代价是入口组件重挂一次——按钮自身没有状态、面板状态在
		// 模块级 store 里，所以不会丢东西。
		let reloadEntry = null

		/**
		 * 换语言：把模块级那几份文案整份重建，然后写一个字段逼订阅者重渲染。
		 *
		 * 为什么必须重建而不是在渲染时现算：这些文案被几十处闭包直接引用
		 * （模板字符串里的 TEXT.xxx、STATUS[...].label），渲染时现算就得把每一处都改掉。
		 * 而整份重建只需要保证"重建之后没人还捏着旧的那一份"——所以这里用 let +
		 * 立刻 set，两者在同一个同步块里完成。
		 */
		function applyLocale(tag) {
		  const next = String(tag || '')
		  if (!next || next === LANG_TAG) return false
		  LANG_TAG = next
		  ZH = isZhTag(next)
		  TEXT = textSet()
		  STATUS = statusSet()
		  SPEECH_LENGTH_LABEL = speechLengthSet()
		  SPEECH_ROW_LABEL = speechRowSet()
		  NATURAL_LEVEL = naturalLevelSet()
		  LEVEL_WORD = levelWordSet()
		  // 只写 locale 这一个字段：别的状态（正在飞的请求、编辑器里的草稿、
		  // 阅读位置）都不属于这次重渲染，碰一下就把用户手上正在做的事吹了。
		  set({ locale: next })
		  // 侧栏入口的 label 是注册快照，宿主又没有 update API（见 reloadEntry 上方），
		  // 所以文案真的变了就重开那条注册。放在 set 之后：重挂会顺带触发一次
		  // 侧栏重渲染，界面先拿到新文案再重建入口，不会闪回旧语言。
		  if (reloadEntry) {
		    try {
		      reloadEntry()
		    } catch {
		      // 重挂失败不能让一次语言切换把整个插件带下去：面板文案已经换好了，
		      // 入口最多停在旧 label，比整块界面崩掉强。
		    }
		  }
		  return true
		}

		/**
		 * 盯 html[lang]。返回一个断开函数，交给 apply 的 effect 收。
		 *
		 * 为什么不听 locale 运行时自己的事件：那是 DSH 内部 API，插件不该依赖；
		 * 而 html[lang] 是它对外的既成事实（dsh-client-ui-tool 这类插件就是直接读它）。
		 * MutationObserver 只在属性真的变了才回调，切换语言是一次点击，开销可以忽略。
		 */
		function watchLocale() {
		  if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
		  const root = document.documentElement
		  if (!root) return () => {}
		  const current = () => String(root.getAttribute('lang') || '')
		  // 模块加载和 apply 之间可能已经切过一次语言：先对齐一次，别等到下一次点击。
		  applyLocale(current())
		  const observer = new MutationObserver(() => {
		    // lang 被清空（'')不跟：那时没有任何信息，跟着变只会把界面闪成英文。
		    applyLocale(current())
		  })
		  observer.observe(root, { attributes: true, attributeFilter: ['lang'] })
		  return () => observer.disconnect()
		}

		// ---------------------------------------------------------------------------
		// HTTP
		// ---------------------------------------------------------------------------

		/**
		 * 一次失败的回包该怎么说给人听。
		 *
		 * 以前只认 `body.error`，可服务端的失败回包**不止一个字段名**：
		 *   · 绝大多数路由：`{ ok: false, error: '…' }`
		 *   · `/pool`：`{ ok: false, reason: '池子读坏了：_pool.json 不是合法 JSON' }`
		 * 少认这一个字段，真实原因就被吞掉，界面退回到 `HTTP 404`——而 404 在这件事上是
		 * **错的线索**：路由好端端地挂在 `/pool` 上，是它要读的那份库读不出来。用户拿着
		 * "404"去查路由、去查前缀，越查越远；而真正该做的事（池子的 json 坏了）一个字都没有。
		 *
		 * 所以这里按"有没有说法"取，而不是死认字段名：以后服务端再补一种字段，也不必
		 * 在客户端和文案两处各改一遍。
		 */
		function apiErrorText(body, status) {
		  const said = body && (body.error || body.reason)
		  if (said) return String(said)
		  return status ? `HTTP ${status}` : ZH ? '请求失败（服务端没说原因）' : 'request failed (no reason given)'
		}

		function api(pathname, options) {
		  return fetch(ROUTE + pathname, Object.assign({ cache: 'no-store' }, options || {})).then((res) =>
		    res.json().then(
		      (body) => {
		        if (!body || body.ok !== true) throw new Error(apiErrorText(body, res.status))
		        return body
		      },
		      () => {
		        // 回包根本不是 JSON：网关吐了一段 HTML、连接被中途掐断、路由压根没挂成 JSON。
		        // 以前这里**只报状态码**，于是状态 200 时界面上就是一句「HTTP 200」——
		        // 读起来像"成功了"，实际什么都没拿到；这个数字还把"回包坏了"说成了"请求成功了"，
		        // 是最难自查的一种假象。
		        //
		        // 现在先说清"不是 JSON"，状态码只在它**本身有信息**（4xx/5xx）时才挂在括号里：
		        // 200 那句话里再出现一次 200，等于把要治的病又写回药方上。
		        const tail = res && res.status && res.status !== 200 ? (ZH ? `（HTTP ${res.status}）` : ` (HTTP ${res.status})`) : ''
		        throw new Error(
		          ZH
		            ? `回包不是 JSON（这条路由可能没挂成 JSON）${tail}`
		            : `Response is not JSON (this route is probably not mounted as JSON)${tail}`,
		        )
		      },
		    ),
		  )
		}

		// ---------------------------------------------------------------------------
		// 轮询的闸门：/state 里已经有"这本书变了没有"的答案
		// ---------------------------------------------------------------------------
		//
		// 面板开着时每 6 秒静默同步一次，而一次同步原来是三个请求：/state、/auto、
		// /novel?slug=。前两个加起来两 KB 出头，第三个才是大头——实测（真书库，
		// 200 张章卡那本）一个 /novel 回包 389,955 字节，服务端还要把整本 project
		// 重新读一遍。一轮 383 KB × 600 轮 ≈ 224 MiB/小时，全是重复内容。
		//
		// 前端能做的是：/state 每一轮都由服务端**重新读全书**算出来（scanProjects →
		// projectSummary），所以它本来就是一份实时的指纹；只有指纹变了才值得去拉 detail。
		// 这不是"少拉几次"的近似，而是"没变就不拉"的判定——没变的时候 detail 里不会有新信息。

		/**
		 * 这本书在 /state 里的指纹。
		 *
		 * 只取"服务端会随写入变化"的字段，不追求覆盖一切改动：
		 * 章卡上 goal/conflict 这类纯文本改写不动这里的任何一个数，
		 * 那一类靠 STAMP_CATCHUP 的兜底轮补上（见 loadState）。
		 */
		function summaryStamp(n) {
		  if (!n || !n.slug) return ''
		  const ch = n.chapters || {}
		  return [
		    n.slug,
		    n.updatedAt || '',
		    n.words || 0,
		    n.title || '',
		    n.genre || '',
		    ch.total || 0,
		    ch.written || 0,
		    ch.final || 0,
		    ch.draft || 0,
		    ch.planned || 0,
		    n.threadsOpen || 0,
		  ].join('\u0001')
		}

		/** /state 里这本书那一条。可能是上一轮的快照——只拿来算指纹，不拿来当数据用。 */
		function stateEntry(slug) {
		  const list = (store.state && store.state.novels) || []
		  return list.find((n) => n.slug === slug) || null
		}

		/**
		 * 连续跳过多少次 detail 之后强制完整拉一次。
		 *
		 * 指纹漏掉的那一类改动（章卡纯文本、设定集、台账里手加的一条）不会动 /state
		 * 的任何数，只靠闸门就永远看不见。10 轮 × 6 秒 = 一分钟：
		 * 再短就把省下来的流量还回去了，再长用户会以为"我在别处改了设定，面板怎么不动"。
		 */
		const STAMP_CATCHUP = 10
		let quietTicks = 0

		function loadState(silent) {
		  return api('/state')
		    .then((body) => {
		      const novels = body.novels || []
		      const next =
		        store.slug && novels.some((n) => n.slug === store.slug)
		          ? store.slug
		          : novels.length
		            ? novels[0].slug
		            : null
		      const slug = next
		      // 书被删掉/改名之后 loadState 会自己换到第一本。换书必须把"属于上一本书的
		      // 阅读位置"一起清掉：readerNo 留着的话，会拿旧书的章号在新书里找同号章，
		      // 找得到就打开一章毫不相干的正文，找不到就停在空白。
		      if (slug !== store.slug) {
		        set({
		          readerNo: null,
		          cardNo: null,
		          chapter: null,
		          ctx: null,
		          audit: null,
		          // 自然度的结论属于上一本书，不清掉会画在新书上
		          natural: null,
		          naturalError: '',
		          // 导出回执也是上一本书的事：换书还留着，B 书面板顶上就挂着"A 书缺了 9 章"，
		          // 而那个 exports/ 路径指向的完全是另一本书的目录。
		          exportNotice: null,
		          styleData: null,
		          styleConflict: null,
		          editor: null,
		          q: '',
		          statusFilter: 'all',
		        })
		      }
		      set({ state: body, slug, error: '' })
		      // 工具面是全局开关（不分书），只在"真的打开面板"时刷一次。静默轮询每 6 秒一轮，
		      // 再加一条请求不值当——这个值只会被人在面板上改，而改完的回包是当场拿到的。
		      if (!silent) loadSurface(true)
		      if (!slug) {
		        set({ detail: null, chapter: null, stamp: '' })
		        return null
		      }
		      const stamp = summaryStamp(novels.find((n) => n.slug === slug))
		      // 指纹和面板上正显示的那一份对得上 → 只刷 /auto（41 字节）。
		      // 顶栏那个开关的状态必须每轮新鲜（"开着但卡住"要看得出来），
		      // 而 383 KB 的 detail 里这一轮不会有任何新信息。
		      if (
		        store.detail &&
		        store.detail.slug === slug &&
		        stamp &&
		        store.stamp === stamp &&
		        quietTicks < STAMP_CATCHUP
		      ) {
		        quietTicks += 1
		        loadAuto(silent)
		        return Promise.resolve(store.detail)
		      }
		      quietTicks = 0
		      return loadNovel(slug, silent, stamp)
		    })
		    .catch((error) => {
		      set({ error: error.message || String(error) })
		    })
		}

		function loadNovel(slug, silent, stamp) {
		  if (!silent) set({ busy: true })
		  // 换书立刻清掉上一本的视图。不清的话，A 书的章表会画在 B 书的标题下面，
		  // 而"编辑器保存"读的是实时的 store.slug——刚在 A 里改的东西就提交到 B 了。
		  //
		  // 但**只在真的换书时清**：顶栏每 6 秒静默同步一次，那一次清场会让正文每 6 秒
		  // 闪一下"读取中…"、阅读位置被卸载重挂（滚动条回顶）、自动开关整块消失又出现。
		  const stale = !store.detail || store.detail.slug !== slug
		  if (stale) set({ auto: null, detail: null, chapter: null, stamp: '' })
		  loadAuto(silent)
		  return api('/novel?slug=' + encodeURIComponent(slug))
		    .then((body) => {
		      // 回包可能属于上一本书：用户在这个请求飞行途中又切了。丢掉它。
		      if (store.slug !== slug) return null
		      const detail = body.novel
		      // 记下这一份 detail 对应的是哪个指纹，下一轮 loadState 拿它比。
		      // 只在**成功**这一支记：失败时记了等于把一次失败缓存成"没变化"，之后就再也不重试了。
		      const nextStamp = stamp || summaryStamp(stateEntry(slug))
		      // 静默刷新不许碰 busy：那是"用户操作在飞"的标志，被后台轮询清掉之后，
		      // 建书按钮会在请求还没回来时提前解禁，又能点第二下。
		      set(silent ? { detail, error: '', stamp: nextStamp } : { detail, busy: false, error: '', stamp: nextStamp })
		      // 完整拉过一次，兜底轮从零开始数（别让"刚拉完"紧接着又强制拉一次）
		      quietTicks = 0
		      const readerNo = store.readerNo
		      if (readerNo) {
		        const card = (detail.chapters || []).find((c) => c.no === readerNo)
		        const current = store.chapter
		        if (card && (!current || current.no !== card.no || current.words !== card.words)) {
		          loadChapter(slug, card.no)
		        }
		      }
		      return detail
		    })
		    .catch((error) => {
		      set(silent ? { error: error.message || String(error) } : { busy: false, error: error.message || String(error) })
		      return null
		    })
		}

		function loadChapter(slug, no) {
		  return api('/chapter?slug=' + encodeURIComponent(slug) + '&id=' + encodeURIComponent(String(no)))
		    .then((body) => {
		      // 切书之后旧书的回包才到：不校验就会把旧书正文写进新书的阅读器。
		      if (store.slug !== slug) return null
		      const chapter = Object.assign({}, body.chapter)
		      // textState / textIssue 按契约在 chapter 里（和 no/title/words 同级）。
		      // 顶层也认一次：这条路由是两边同时在改的，位置差一层就会让"正文丢了"
		      // 原样退回成"这一章还没有正文"——而那次改动本来就是为了修这个。
		      if (chapter.textState == null && body.textState != null) {
		        chapter.textState = body.textState
		        chapter.textIssue = body.textIssue
		      }
		      set({ chapter, readerNo: chapter.no })
		      return body
		    })
		    .catch((error) => set({ error: error.message || String(error) }))
		}

		// ---------------------------------------------------------------------------
		// 新建
		// ---------------------------------------------------------------------------

		/**
		 * 打开"新建一本书"。
		 *
		 * 为什么面板里必须有这个入口：建书是纯机械操作（建目录 + 写 novel.json），
		 * 让用户切到对话里说一句"开一本新书叫 X"来完成它，是把工具的门槛当成了产品的门槛。
		 * 工具 novel_new 和这个表单走同一个 createProject，产出完全一样。
		 */
		function openNewBook() {
		  set({
		    newBook: {
		      title: '',
		      genre: '',
		      premise: '',
		      targetWords: '800000',
		      chapterWords: '2100',
		    },
		  })
		}

		function submitNewBook() {
		  const dlg = store.newBook
		  if (!dlg) return Promise.resolve(null)
		  // 连点两下 Enter 会建两本书：第一次的 POST 还没回来时 busy 已经是 true，
		  // 这里必须挡住第二次（AutoDialog 和 saveEditor 都有这个守卫，建书以前漏了）。
		  if (store.busy) return Promise.resolve(null)
		  const title = String(dlg.title || '').trim()
		  if (!title) {
		    toast(ZH ? '书名不能为空' : 'Title is required')
		    return Promise.resolve(null)
		  }
		  set({ busy: true })
		  return api('/new', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({
		      title,
		      genre: String(dlg.genre || '').trim() || undefined,
		      premise: String(dlg.premise || '').trim() || undefined,
		      targetWords: Number(dlg.targetWords) || undefined,
		      chapterWords: Number(dlg.chapterWords) || undefined,
		    }),
		  })
		    .then((body) => {
		      // 先把 slug 切成新的，再刷新书单；否则 loadState 会按"还在不在"保留旧书。
		      set({ newBook: null, busy: false, slug: body.novel.slug, readerNo: null, cardNo: null, chapter: null })
		      toast(ZH ? `已建《${body.novel.title}》` : `Created ${body.novel.title}`)
		      return loadState(false)
		    })
		    .catch((error) => {
		      set({ busy: false })
		      toast(error.message || String(error))
		      return null
		    })
		}

		// ---------------------------------------------------------------------------
		// 自动推进
		// ---------------------------------------------------------------------------
		// 开关只是把"这本书要不要自己往下写"记一个标记；真正跑的是 host 侧的驱动，
		// 它在 agent 空闲时排下一轮。所以这里所有操作都是"写一次意图 + 读回现状"。

		function loadAuto(silent) {
		  if (!store.slug) return Promise.resolve(null)
		  // 冻结请求时的书名：这是 3 秒一次的轮询，切书那一刻在飞的旧回包
		  // 会把 A 书的自动进度和开关状态画到 B 书上。
		  const at = store.slug
		  return api('/auto?slug=' + encodeURIComponent(at))
		    .then((body) => {
		      if (store.slug !== at) return null
		      set({ autoSupported: body.supported === true, auto: body.supported ? body.auto : null, autoError: '' })
		      return body
		    })
		    .catch((error) => {
		      // 一次请求失败不该让顶栏那个开关整个消失（用户会以为插件坏了）。
		      // 但也不能画成"关"——后台可能正在跑，人点一下会把跑着的关掉。
		      if (store.slug !== at) return null
		      set({ auto: null, autoError: (error && error.message) || (ZH ? '读不到自动推进的状态' : 'cannot read auto-write state') })
		      return null
		    })
		}

		function setAuto(patch) {
		  if (!store.slug || store.autoBusy) return Promise.resolve(null)
		  set({ autoBusy: true })
		  return api('/auto', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify(Object.assign({ slug: store.slug }, patch)),
		  })
		    .then((body) => {
		      set({ auto: body.auto, autoBusy: false })
		      return body.auto
		    })
		    .catch((error) => {
		      set({ autoBusy: false })
		      toast(error.message || String(error))
		      return null
		    })
		}

		/**
		 * 开关的点击行为。
		 *
		 * 关 → 开要问一句"跑几章"，因为这是唯一一次该由人做的决定：跑 1 章是试水，
		 * 跑 10 章是放着过夜，代价差一个数量级，而默认值猜不准。默认填上次用过的那个数——
		 * 同一本书的第二次自动，通常是接着上次的节奏。
		 *
		 * 开 → 关不问：停从来没有"停多少"的问题。
		 */
		/**
		 * 工具面：按需 / 常驻。
		 *
		 * 按需（默认）时模型只看得见 novel_open 和 novel_list 两个入口，合计 677 字符；
		 * 调一次 novel_open，同一轮的下一个模型步整套 24 个工具就都可见了。
		 * 常驻就是把 26,538 字符一直挂在上下文里——等于 1.11.6 之前的行为。
		 *
		 * 这个开关**不需要重启**：host 每个模型步现算一次条件（lib/surface.js），
		 * 所以切完下一个模型步就按新值走。
		 */
		function loadSurface(silent) {
		  return api('/surface')
		    .then((body) => {
		      set({ surface: body.surface || null, surfaceError: '' })
		      return body.surface
		    })
		    .catch((error) => {
		      // 静默失败时不把 surface 清成 null：那会让开关从"按需"闪成"读不到"，
		      // 而这个值多半没变过（只是这一轮请求失败）。
		      if (!silent) set({ surfaceError: (error && error.message) || (ZH ? '读不到工具面状态' : 'cannot read tool surface') })
		      return null
		    })
		}

		function setSurfaceMode(mode) {
		  if (store.surfaceBusy) return Promise.resolve(null)
		  set({ surfaceBusy: true })
		  return api('/surface', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ mode }),
		  })
		    .then((body) => {
		      set({ surface: body.surface || null, surfaceBusy: false, surfaceError: '' })
		      toast(
		        mode === 'all'
		          ? ZH
		            ? '工具面：常驻（24 个一直都在）'
		            : 'Tool surface: all tools'
		          : ZH
		            ? '工具面：按需（平时只露 2 个入口，调 novel_open 打开）'
		            : 'Tool surface: on demand',
		      )
		      return body.surface
		    })
		    .catch((error) => {
		      set({ surfaceBusy: false })
		      toast((error && error.message) || String(error))
		      return null
		    })
		}

		function toggleAuto() {
		  const on = Boolean(store.auto && store.auto.enabled)
		  if (on) {
		    return setAuto({ enabled: false }).then((a) => {
		      if (a) toast(ZH ? '自动推进已关' : 'Auto off')
		      return a
		    })
		  }
		  const suggest = Math.max(1, Math.min(50, Number(store.auto && store.auto.maxChapters) || 3))
		  // 顺手刷一次状态：弹框里要列"发到哪个对话"，候选就在 /auto 的回包里。
		  loadAuto(true)
		  set({ autoDialog: { max: String(suggest) } })
		  return Promise.resolve(null)
		}

		/**
		 * 弹框按"开始"。
		 *
		 * sel 是弹框里那个下拉的值：
		 *   '__new'  → 让插件自己开一个对话（推荐：不打扰你正在聊的窗口）
		 *   '__prev' → 接着这本书上次用的那个对话
		 *   具体 id  → 手动指定一个现有对话
		 * 章数在这里夹一次，服务端还会再夹一次。
		 */
		function startAutoWith(n, sel, cwd) {
		  const max = Math.max(1, Math.min(50, Number(n) || 3))
		  if (store.autoBusy) {
		    toast(ZH ? '上一个请求还没回来，等一下再点' : 'Still busy — try again in a moment')
		    return Promise.resolve(null)
		  }
		  const pick =
		    sel === '__new'
		      ? { mode: 'new', agentId: '' }
		      : sel === '__prev'
		        ? { mode: 'reuse', agentId: '' }
		        : { mode: '', agentId: String(sel || '') }
		  set({ autoDialog: null })
		  return setAuto({ enabled: true, maxChapters: max, mode: pick.mode, agentId: pick.agentId || undefined, cwd: cwd || undefined }).then((a) => {
		    if (!a) return null
		    if (!a.bound) toast(ZH ? '已开：但没能拿到能跑的对话（下面写了原因）' : 'On, but no chat can run it')
		    else toast(ZH ? `自动推进已开：本次跑 ${a.maxChapters} 步` : `Auto on: ${a.maxChapters} steps`)
		    return a
		  })
		}

		function loadStyle(silent) {
		  if (!store.slug) return Promise.resolve(null)
		  if (!silent) set({ styleBusy: true })
		  // 这也是个慢请求（要算全卷漂移）。切书后旧回包落进来，就是把 A 的标尺画在 B 上，
		  // 再点一次"绑到本书"就是把 A 的尺子真写进 B 的 novel.json。
		  const at = store.slug
		  return api('/style', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: at }),
		  })
		    .then((body) => {
		      if (store.slug !== at) {
		        set({ styleBusy: false })
		        return null
		      }
		      set({ styleData: body, styleBusy: false, styleError: '' })
		      return body
		    })
		    .catch((error) => {
		      if (store.slug !== at) {
		        set({ styleBusy: false })
		        return null
		      }
		      const message = error.message || String(error)
		      set({ styleBusy: false, styleError: message })
		      toast(message)
		      return null
		    })
		}

		const poolKeyOf = (kind) => (kind === 'skill' ? 'skillPool' : 'pool')

		function loadPool(kind = 'style', silent) {
		  const key = poolKeyOf(kind)
		  set({ poolKind: kind })
		  if (!silent) set({ poolBusy: true })
		  return api('/pool', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ action: 'view', kind }),
		  })
		    .then((body) => {
		      set({ [key]: body, poolBusy: false })
		      return body
		    })
		    .catch((error) => {
		      set({ poolBusy: false, poolError: (error && error.message) || String(error) })
		      toast(error.message || String(error))
		      return null
		    })
		}

		/** 池子的所有写操作都走这里：成功就把返回的 items/groups 盖回对应那一份。 */
		function poolAction(action, payload) {
		  const kind = store.poolKind || 'style'
		  const key = poolKeyOf(kind)
		  set({ poolBusy: true })
		  return api('/pool', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify(Object.assign({ action, kind }, payload || {})),
		  })
		    .then((body) => {
		      set({ [key]: body, poolBusy: false })
		      return body
		    })
		    .catch((error) => {
		      set({ poolBusy: false })
		      toast(error.message || String(error))
		      return null
		    })
		}

		function loadSkills(silent) {
		  if (!silent) set({ skillsBusy: true })
		  return api('/skills', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ action: 'view' }),
		  })
		    .then((body) => {
		      set({ skillsData: body, skillsBusy: false, skillsError: '' })
		      return body
		    })
		    .catch((error) => {
		      set({ skillsBusy: false, skillsError: (error && error.message) || String(error) })
		      toast(error.message || String(error))
		      return null
		    })
		}

		function skillAction(action, payload) {
		  set({ skillsBusy: true })
		  return api('/skills', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify(Object.assign({ action }, payload || {})),
		  })
		    .then((body) => {
		      set({ skillsData: body, skillsBusy: false })
		      return body
		    })
		    .catch((error) => {
		      set({ skillsBusy: false })
		      toast(error.message || String(error))
		      return null
		    })
		}

		function bindStyle(id, force) {
		  if (!store.slug) return
		  api('/style', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: store.slug, action: 'use', style: id, force: Boolean(force) }),
		  })
		    .then((body) => {
		      set({ styleConflict: null, styleData: null })
		      toast(ZH ? `已绑上《${body.bound}》` : `Bound ${body.bound}`)
		      loadNovel(store.slug, true)
		      loadStyle(true)
		    })
		    .catch((error) => {
		      const msg = error.message || String(error)
		      set({ styleConflict: { id, reason: msg } })
		      toast(msg.slice(0, 80))
		    })
		}

		function runAudit() {
		  if (!store.slug) return
		  // 全书体检是个长请求。期间切了书，回包不校验就会把 A 书的结论画在 B 书的体检页上，
		  // 而"复制全部问题"还会用实时的书名拼标题——复制出去的是 B 的名字配 A 的问题。
		  const at = store.slug
		  set({ auditBusy: true })
		  api('/audit', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: at }),
		  })
		    .then((body) => {
		      if (store.slug !== at) {
		        set({ auditBusy: false })
		        return null
		      }
		      set({ audit: body, auditBusy: false })
		      return body
		    })
		    .catch((error) => {
		      set({ auditBusy: false, error: error.message || String(error) })
		    })
		}

		/**
		 * 自然度扫描。
		 *
		 * 比体检还慢一点（要读全书正文算基线），所以和体检一样要防"切了书回包画错地方"。
		 * 单独一个 state：体检是"必须处理"，自然度只是"相对你自己偏了多少"，
		 * 混在一起会让没跑过自然度被画成"没有自然度问题"。
		 */
		function runNatural(opts) {
		  if (!store.slug) return Promise.resolve(null)
		  const at = store.slug
		  const o = opts || {}
		  set({ naturalBusy: true, naturalError: '' })
		  return api('/natural', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify(Object.assign({ slug: at, action: 'status' }, o)),
		  })
		    .then((body) => {
		      if (store.slug !== at) {
		        set({ naturalBusy: false })
		        return null
		      }
		      set({ natural: body, naturalBusy: false })
		      return body
		    })
		    .catch((error) => {
		      if (store.slug !== at) return null
		      set({ naturalBusy: false, naturalError: (error && error.message) || String(error) })
		      return null
		    })
		}

		/** 判一条：保留 / 忽略同类 / 接受建议。 */
		function decideNatural(id, decision, reason) {
		  if (!store.slug || !id) return Promise.resolve(null)
		  return api('/natural', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: store.slug, action: 'decide', id, decision, reason: reason || '' }),
		  })
		    .then((body) => {
		      toast(
		        decision === 'keep'
		          ? ZH
		            ? '已保留这条，以后不再报'
		            : 'kept'
		          : decision === 'mute'
		            ? ZH
		              ? '这一卷同类以后都不报了'
		              : 'muted'
		            : ZH
		              ? '记下了「你认同这条」。正文没动，所以它还会继续显示'
		              : 'agreed (still listed until the text changes)',
		      )
		      // 重扫一次：被标掉的那条要从列表里消失，不能等用户手动刷新
		      return runNatural({ chapter: store.natural && store.natural.scope !== 'all' ? store.natural.scope : undefined })
		    })
		    .catch((error) => {
		      toast((error && error.message) || String(error))
		      return null
		    })
		}

		/** 出改写任务单（不自动改正文）。 */
		function rewriteNatural(id) {
		  if (!store.slug || !id) return Promise.resolve(null)
		  return api('/natural', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: store.slug, action: 'rewrite', id, count: 3 }),
		  })
		    .then((body) => {
		      if (!body || !body.ok) {
		        toast((body && body.why) || (ZH ? '没找到这一条' : 'that item is gone'))
		        return null
		      }
		      copyText(body.brief)
		      toast(ZH ? '改写任务单已复制——交给对话里的模型改，改完用 novel_write 落盘（有备份）' : 'brief copied')
		      return body
		    })
		    .catch((error) => {
		      toast((error && error.message) || String(error))
		      return null
		    })
		}

		// 保留 ok:false 的响应体：世界观/大纲的校验错误要靠它显示在第几行
		function apiRaw(pathname, options) {
		  return fetch(ROUTE + pathname, Object.assign({ cache: 'no-store' }, options || {})).then(
		    (res) => res.json(),
		    () => ({ ok: false, error: ZH ? 'HTTP 请求失败' : 'HTTP request failed' }),
		  )
		}

		// ---------------------------------------------------------------------------
		// 编辑器：每一次打开领一个号，读/存两条回包都得带着它回来对账
		// ---------------------------------------------------------------------------
		//
		// 为什么非要这个号不可：`store.editor` 是一个**可被替换的槽**，而回包里能拿来
		// 对账的只有 kind + slug。这组字段只回答得了"是不是同一本书、同一类编辑器"，
		// 回答不了"是不是同一次打开"。于是这条真实路径会静默吃掉稿子：
		//
		//   编辑 → 保存（请求还在飞）→ 取消 → 再点编辑 → 敲字 → 旧的保存回包落地
		//
		// 旧回包落地时 kind 和 slug 跟"现在开着的那一份"一模一样，于是它理直气壮地
		// `set({ editor: null })`，把**新开的那一份**关掉，还弹一句「已保存」。
		// 用户看到的是：字没了，界面说存过了。刚敲的那一版既没落盘、也没留在屏幕上。
		//
		// 所以每次 openEditor 领一个单调递增的号，读回包和存回包都必须带着它回来对；
		// 对不上就只更新数据，一处 UI 都不许动。
		let editorEpoch = 0

		/** 这个号还是"现在开着的那一份编辑器"吗。对不上 = 回包属于一次已经被替换掉的打开。 */
		function editorLive(epoch) {
		  const live = store.editor
		  return Boolean(live && live.epoch === epoch)
		}

		function openEditor(kind) {
		  if (!store.slug) return
		  // 记下这一份内容属于哪一本书。保存时用它，不用实时的 store.slug——
		  // 编辑器开着的时候用户完全可以切到另一本书，那时 store.slug 已经变了，
		  // 用实时值就会把 A 书的大纲写进 B 书。
		  const slug = store.slug
		  const title = kind === 'world' ? (ZH ? '编辑世界观' : 'Edit world') : ZH ? '编辑大纲' : 'Edit outline'
		  const epoch = (editorEpoch += 1)
		  set({ editor: { kind, slug, title, epoch, text: '', errors: [], busy: true } })
		  apiRaw('/' + kind + '?slug=' + encodeURIComponent(slug))
		    .then((body) => {
		      // 读回来的正文也只能填进**发请求的那一次**：取消→再点编辑，两个读请求可能
		      // 乱序回来，后发的先到就赢——旧的那一份会把用户正看着的这一屏换掉。
		      if (!editorLive(epoch)) return
		      if (!body || body.ok !== true) throw new Error((body && body.error) || (ZH ? '读取失败' : 'read failed'))
		      set({ editor: { kind, slug, title, epoch, text: body.text || '', errors: [], busy: false } })
		    })
		    .catch((error) => {
		      if (!editorLive(epoch)) return
		      set({ editor: null, error: error.message || String(error) })
		    })
		}

		function saveEditor() {
		  const ed = store.editor
		  if (!ed || ed.busy) return
		  // 冻结这一次的号：下面所有分支都要拿它跟"现在开着的那一份"对账（见上面那段说明）。
		  const epoch = ed.epoch
		  set({ editor: Object.assign({}, ed, { busy: true, errors: [] }) })
		  apiRaw('/' + ed.kind + '/save', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: ed.slug || store.slug, text: ed.text }),
		  })
		    .then((body) => {
		      const live = editorLive(epoch)
		      if (!body || body.ok !== true) {
		        const errors = (body && body.errors) || [(body && body.error) || (ZH ? '保存失败' : 'save failed')]
		        if (live) {
		          // 只改 busy 和错误，正文用**现在的**，不用保存那一刻的快照
		          set({ editor: Object.assign({}, store.editor, { busy: false, errors }) })
		        } else {
		          // 编辑器已经被换掉/关掉了：错误没地方挂，就挂到面板顶上那条错误带上。
		          // 保存失败必须留痕——静默失败比"弹一句错"坏得多（用户会以为已经存了，
		          // 而这恰恰是这条 bug 的另一半：界面说什么，用户就信什么）。
		          set({ error: String(errors[0] || (ZH ? '保存失败' : 'save failed')) })
		        }
		        return
		      }
		      if (live) {
		        // 只有"号还对得上"才有资格关编辑器、才有资格说「已保存」。
		        // 反过来（号对不上）说「已保存」是最坏的一句：它让用户以为刚敲的那一版也进去了。
		        //
		        // 注意这里不是 `if (live) { … } return`：下面还要刷新数据——盘上的书确实变了，
		        // 不管这次回包属于哪一次打开。
		        set({ editor: null })
		        toast(
		          ed.kind === 'world'
		            ? ZH
		              ? `已保存 · 世界规则 ${body.count} 条`
		              : `Saved · ${body.count} world rules`
		            : ZH
		              ? `已保存 · 卷 ${body.arcs} · 章卡 ${body.chapters}`
		              : `Saved · ${body.arcs} arcs · ${body.chapters} cards`,
		        )
		      }
		      // 旧回包这一支就是"只更新数据、不动 UI"：关掉的是别人的编辑器、弹的是别人的提示，
		      // 但盘上的正文确实换了，面板上的字数/卷/章卡得跟上。
		      if (store.slug) loadNovel(store.slug, true)
		    })
		    .catch((error) => {
		      const message = error.message || String(error)
		      if (!editorLive(epoch)) {
		        set({ error: message })
		        return
		      }
		      set({ editor: Object.assign({}, store.editor, { busy: false, errors: [message] }) })
		    })
		}

		/**
		 * 导出回执里 skipped 那一项的「原因类别」。
		 *
		 * skipped 的形状是 `{ no, title, words, why }`，其中 why 是服务端把错误 message
		 * 截到第一个句号的那一句（lib/store.js 的 exportChapters）——带着完整路径和一大段
		 * 处理建议，塞进 toast 一定会被截断。可"为什么没导出来"又绝不能丢：三类原因该做的事
		 * 完全不同——
		 *   missing     卡上记着字数、磁盘上找不到 → 稿子丢了，去 chapters/ 和 .history 里找
		 *   unreadable  文件在、内容读不到（占用/权限/其实是个目录）→ 去解除占用
		 *   blank       文件在、里面是空的 → 写盘写坏了或被清空过
		 * 措辞与 lib/index.js 的 renderReadFails 对齐（那一段是同一份判断给人读的版本），
		 * 这里只取"类别"，不复制全文。
		 *
		 * 认两处：服务端哪天给 skipped 补上 kind 就直接用；没补就从 why 的字眼上认。
		 * 顺序即优先级——"找不到"要先判，否则 unreadable 那串里也可能带 code。
		 */
		function skipKind(item) {
		  const explicit = String((item && (item.kind || item.state)) || '')
		  if (explicit === 'missing' || explicit === 'unreadable' || explicit === 'blank') return explicit
		  const why = String((item && item.why) || '')
		  if (/不在了|找不到|missing|not found|ENOENT/i.test(why)) return 'missing'
		  if (/读不出来|读不到|unreadable|EACCES|EPERM|EBUSY|EISDIR|is a directory/i.test(why)) return 'unreadable'
		  if (/是空的|空的|empty|blank|还没写|没写/i.test(why)) return 'blank'
		  return 'other'
		}

		/** 类别 → 人话。渲染时才调用，切语言之后跟着变。 */
		function skipKindLabel(kind) {
		  if (kind === 'missing') return ZH ? '正文文件不在了' : 'text file is gone'
		  if (kind === 'unreadable') return ZH ? '正文读不出来' : 'text unreadable'
		  if (kind === 'blank') return ZH ? '文件在、里面是空的' : 'file is empty'
		  return ZH ? '其他原因' : 'other reason'
		}

		/**
		 * 把 /export 的响应体变成面板上那一块常驻提示的数据。
		 *
		 * 只存"事实"（章号、卡上字数、类别、导出到哪个文件），不存拼好的句子：
		 * 这块提示可能一直挂在面板上，期间用户切一次语言，句子得跟着重建——
		 * 导出那一刻按当前语言拼死，切过去就会是中英混排。
		 *
		 * 空 skipped 返回 null，调用方据此走原来那条"一行 toast"的老路（导出全须全尾时不占地方）。
		 */
		function exportNoticeOf(body, book) {
		  const skipped = Array.isArray(body && body.skipped) ? body.skipped.filter(Boolean) : []
		  if (!skipped.length) return null
		  const rows = skipped
		    .map((item) => ({
		      no: Number(item.no) || 0,
		      title: String(item.title || ''),
		      words: Number(item.words) || 0,
		      why: String(item.why || ''),
		      kind: skipKind(item),
		    }))
		    // 章号从小到大：下面「各章卡上依次记着 … 字」那一行按这个顺序念，
		    // 不排序的话折叠成"第 3、7、12 章等 9 章"之后，字数顺序就再也对不上了。
		    .sort((a, b) => a.no - b.no)
		  return {
		    book: String(book || ''),
		    format: String((body && body.format) || '').toUpperCase(),
		    chapters: Number((body && body.chapters) || 0) || 0,
		    path: String((body && body.path) || ''),
		    rows,
		  }
		}

		function exportBook(format) {
		  if (!store.slug) return
		  const book = (store.detail && store.detail.title) || ''
		  api('/export', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: store.slug, format }),
		  })
		    .then((body) => {
		      const notice = exportNoticeOf(body, book)
		      // 先落这一块再弹 toast：toast 只是一句"点了有反应"，真要读的在这儿。
		      set({ exportNotice: notice })
		      const fm = String((body && body.format) || format || '').toUpperCase()
		      const chs = Number((body && body.chapters) || 0) || 0
		      if (!notice) {
		        toast(`${fm} · ${chs} ${ZH ? '章' : 'ch'} · ${body.path}`)
		        return
		      }
		      // 缺章时 toast 只当引子：把"缺几章 + 去哪儿看"说完，路径和章号留给上面那块。
		      toast(
		        ZH
		          ? `已导出 ${fm} · ${chs} 章 · 缺 ${notice.rows.length} 章（面板顶部有说明）`
		          : `Exported ${fm} · ${chs} ch · ${notice.rows.length} missing (see panel top)`,
		      )
		    })
		    .catch((error) => set({ error: error.message || String(error) }))
		}

		// 「原因」那一行的分组顺序：越靠前越是"该马上去处理"的。
		const SKIP_KIND_ORDER = ['missing', 'unreadable', 'blank', 'other']

		/**
		 * 导出缺章那一段：常驻、可关、按类别给下一步。
		 *
		 * 位置刻意放在面板级（不在任何 tab 里）：导出按钮在「文件」页，而"拿去投稿"这个动作
		 * 往往发生在切走之后——挂在 PathTab 里，人一换页签它就跟着消失，等于没有。
		 * 章号超过 5 个折叠成「第 3、7、12 章等 9 章」：9 个章号铺满一行会把下面的字数挤没，
		 * 但"到底缺了哪些章"必须一眼可见，所以只折叠成前缀 + 总数，不整个吃掉。
		 */
		function ExportNotice() {
		  const s = useStore()
		  const n = s.exportNotice
		  if (!n || !n.rows || !n.rows.length) return null
		  const rows = n.rows
		  const total = rows.length
		  const foldAt = 5
		  const noOf = (row) => (row.no ? String(row.no) : '?')

		  // 章号行：≤5 章时把"卡上记着多少字"直接挂在每一章后面（一行读完，不用对照）；
		  // >5 章时先折叠章号，字数单独一行按章号顺序念。
		  const lines = []
		  if (total <= foldAt) {
		    lines.push(
		      ZH
		        ? rows
		            .map((row) => (row.words ? `第 ${noOf(row)} 章（卡上 ${num(row.words)} 字）` : `第 ${noOf(row)} 章（卡上没记字数）`))
		            .join('、')
		        : rows
		            .map((row) => (row.words ? `Ch ${noOf(row)} (card: ${num(row.words)} words)` : `Ch ${noOf(row)} (no word count on the card)`))
		            .join(', '),
		    )
		  } else {
		    lines.push(
		      ZH
		        ? `第 ${rows.slice(0, foldAt).map(noOf).join('、')} 章等 ${total} 章`
		        : `${rows.slice(0, foldAt).map((row) => `Ch ${noOf(row)}`).join(', ')} … ${total} chapters`,
		    )
		    lines.push(
		      ZH
		        ? `各章卡上依次记着 ${rows.map((row) => (row.words ? num(row.words) : '—')).join(' / ')} 字（按章号从小到大）`
		        : `Card word counts, in chapter order: ${rows.map((row) => (row.words ? num(row.words) : '—')).join(' / ')} words`,
		    )
		  }

		  const counts = {}
		  for (const row of rows) counts[row.kind] = (counts[row.kind] || 0) + 1
		  const kinds = SKIP_KIND_ORDER.filter((kind) => counts[kind])
		  const whyLine = ZH
		    ? `原因：${kinds.map((kind) => `${skipKindLabel(kind)} ${counts[kind]} 章`).join(' · ')}`
		    : `Why: ${kinds.map((kind) => `${skipKindLabel(kind)} ×${counts[kind]}`).join(' · ')}`

		  // 下一步：三类原因指的地方不一样，混成一句就把人指错方向。
		  const hints = []
		  if (counts.missing)
		    hints.push(
		      ZH
		        ? '不在了的那几章：卡上有字数、磁盘上找不到文件——这是稿子丢了，不是没写。先看 chapters/ 和 .history 里有没有被改名或挪走的那一版。'
		        : 'Gone: the card records words but the file is not on disk — the draft was lost, not left unwritten. Look in chapters/ and .history for a renamed or moved copy.',
		    )
		  if (counts.unreadable)
		    hints.push(
		      ZH
		        ? '读不出来的那几章：多半被别的程序占着、权限不对，或者那个"文件"其实是个目录——解除占用后再导一次。'
		        : 'Unreadable: usually locked by another program, wrong permissions, or not a file at all. Free it, then export again.',
		    )
		  if (counts.blank)
		    hints.push(
		      ZH
		        ? '空的那几章：文件在、内容是空的——写盘写坏了或被清空过，.history 里可能还有上一版。'
		        : 'Empty: the file exists but holds nothing — the write may have gone bad. .history may still have the previous version.',
		    )
		  for (const row of rows.filter((item) => item.kind === 'other').slice(0, 3)) {
		    hints.push(ZH ? `第 ${noOf(row)} 章：${row.why || '回执里没写原因'}` : `Ch ${noOf(row)}: ${row.why || 'no reason given'}`)
		  }

		  // 复制出去的是一份能直接贴回对话的清单：拿着它让 agent 去 chapters/ 里找，
		  // 比人手在资源管理器里翻十来个目录快得多。
		  const copyList = () => {
		    const out = []
		    out.push(
		      ZH
		        ? `《${n.book}》导出的稿子缺了 ${total} 章（${n.format} · 已导出 ${n.chapters} 章）`
		        : `"${n.book}" export is missing ${total} chapter(s) (${n.format} · ${n.chapters} exported)`,
		    )
		    for (const row of rows) {
		      out.push(
		        ZH
		          ? `第${noOf(row)}章${row.title ? `「${row.title}」` : ''}：卡上记着 ${row.words ? num(row.words) : '—'} 字 · ${skipKindLabel(row.kind)}`
		          : `Ch ${noOf(row)}${row.title ? ` "${row.title}"` : ''}: card says ${row.words ? num(row.words) : '—'} words · ${skipKindLabel(row.kind)}`,
		      )
		    }
		    out.push(whyLine)
		    if (n.path) out.push(ZH ? `导出文件：${n.path}` : `Export file: ${n.path}`)
		    out.push(ZH ? '请帮我在 chapters/ 和 .history 里找回这几章的正文。' : 'Please recover these chapters from chapters/ or .history.')
		    copyText(out.join('\n'))
		  }

		  return h(
		    'div',
		    { className: 'dsh-nv-miss', 'data-tone': 'warn' },
		    h(
		      'div',
		      { className: 'dsh-nv-miss-head' },
		      h('span', null, ZH ? `《${n.book}》导出的稿子缺了 ${total} 章` : `"${n.book}" export is missing ${total} chapter${total > 1 ? 's' : ''}`),
		      h('span', { className: 'dsh-nv-miss-sub' }, ZH ? `${n.format} · 已导出 ${n.chapters} 章` : `${n.format} · ${n.chapters} exported`),
		    ),
		    lines.map((line, i) => h('div', { key: 'miss-line-' + i, className: 'dsh-nv-miss-line' }, line)),
		    h('div', { className: 'dsh-nv-miss-why' }, whyLine),
		    hints.map((hint, i) => h('div', { key: 'miss-hint-' + i, className: 'dsh-nv-miss-hint' }, hint)),
		    n.path ? h('div', { className: 'dsh-nv-miss-path' }, n.path) : null,
		    h(
		      'div',
		      { className: 'dsh-nv-miss-foot' },
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: copyList }, ZH ? '复制缺失清单' : 'Copy list'),
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => set({ exportNotice: null }) }, ZH ? '知道了' : 'Dismiss'),
		    ),
		  )
		}

		function reveal(target) {
		  if (!store.slug) return
		  api('/reveal', {
		    method: 'POST',
		    headers: { 'content-type': 'application/json' },
		    body: JSON.stringify({ slug: store.slug, root: target === 'root' }),
		  }).catch((error) => set({ error: error.message || String(error) }))
		}

		function copyText(text, message) {
		  const done = () => toast(message || TEXT.copied)
		  try {
		    if (navigator.clipboard && navigator.clipboard.writeText) {
		      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done))
		      return
		    }
		  } catch {
		    /* 落到下面的兜底 */
		  }
		  fallbackCopy(text, done)
		}

		function fallbackCopy(text, done) {
		  try {
		    const area = document.createElement('textarea')
		    area.value = text
		    area.style.position = 'fixed'
		    area.style.opacity = '0'
		    document.body.appendChild(area)
		    area.select()
		    document.execCommand('copy')
		    document.body.removeChild(area)
		    done()
		  } catch {
		    toast(ZH ? '复制失败，请手动选中' : 'Copy failed')
		  }
		}

		// ---------------------------------------------------------------------------
		// 人物卡：说话方式
		// ---------------------------------------------------------------------------

		let SPEECH_LENGTH_LABEL = speechLengthSet()

		function speechLengthSet() {
		  return {
		    short: ZH ? '短' : 'short',
		    medium: ZH ? '中' : 'medium',
		    long: ZH ? '长' : 'long',
		    varies: ZH ? '长短交替' : 'varies',
		  }
		}

		let SPEECH_ROW_LABEL = speechRowSet()

		function speechRowSet() {
		  return {
		    length: ZH ? '台词长度' : 'Length',
		    marks: ZH ? '签名' : 'Marks',
		    address: ZH ? '称呼' : 'Address',
		    evade: ZH ? '不想答时' : 'Evade',
		    pressed: ZH ? '被逼到墙角' : 'Pressed',
		    tell: ZH ? '说谎的破绽' : 'Tell',
		    register: ZH ? '用词' : 'Register',
		  }
		}

		/**
		 * 把人物卡上的说话方式压成几行。面板和"复制人设卡"共用同一份，
		 * 不共用就会出现"面板上看到的"和"复制出去的不一样"。
		 */
		function speechRows(c) {
		  const sp = (c && c.speech) || {}
		  const rows = []
		  if (sp.length && SPEECH_LENGTH_LABEL[sp.length]) rows.push(`${ZH ? '台词长度' : 'Length'}：${SPEECH_LENGTH_LABEL[sp.length]}`)
		  if (sp.marks && sp.marks.length) rows.push(`${ZH ? '签名' : 'Marks'}：${sp.marks.join('、')}`)
		  if (sp.address && sp.address.length) {
		    rows.push(`${ZH ? '称呼' : 'Address'}：${sp.address.map((a) => `${a.to}→「${a.as}」`).join('；')}`)
		  }
		  if (sp.evade) rows.push(`${ZH ? '不想答时' : 'Evade'}：${sp.evade}`)
		  if (sp.pressed) rows.push(`${ZH ? '被逼到墙角' : 'Pressed'}：${sp.pressed}`)
		  if (sp.tell) rows.push(`${ZH ? '说谎的破绽' : 'Tell'}：${sp.tell}`)
		  if (sp.register) rows.push(`${ZH ? '用词' : 'Register'}：${sp.register}`)
		  if (c && c.tics && c.tics.length) rows.push(`${ZH ? '口头禅' : 'Tics'}：${c.tics.join('、')}`)
		  if (c && c.taboo && c.taboo.length) rows.push(`${ZH ? '绝不说' : 'Taboo'}：${c.taboo.join('、')}`)
		  for (const stage of (c && c.voiceStages) || []) {
		    const bits = []
		    const patch = stage.speech || {}
		    for (const key of ['length', 'evade', 'pressed', 'tell', 'register']) {
		      if (patch[key] == null) continue
		      const label = SPEECH_ROW_LABEL[key] || key
		      const value = key === 'length' ? SPEECH_LENGTH_LABEL[patch[key]] || patch[key] : patch[key]
		      bits.push(`${label}→${value}`)
		    }
		    if (patch.marks != null) bits.push(`${SPEECH_ROW_LABEL.marks}→${[].concat(patch.marks).join('、')}`)
		    if (patch.address != null) bits.push(`${SPEECH_ROW_LABEL.address}→…`)
		    // from 非法（"三十"、漏写）的阶段不会生效，但作者写的原文还留在数组里。
		    // 以前这里照印「第0章起」——看着像生效了，是最坏的一种显示。
		    const fromOk = Number(stage.from) > 0
		    const fromLabel = fromOk
		      ? ZH
		        ? `第${stage.from}章起`
		        : `from ch${stage.from}`
		      : ZH
		        ? '⚠ 起点没写有效章号，这一段不生效'
		        : '⚠ no valid from; this stage is inactive'
		    rows.push(
		      `${ZH ? '声音阶段' : 'Stage'}：${fromLabel}${stage.note ? `（${stage.note}）` : ''}${bits.length ? `：${bits.join('；')}` : ''}`,
		    )
		  }
		  return rows
		}

		/** 整张人设卡：可以直接粘给任何模型的纯文本。 */
		function characterCardText(c) {
		  const lines = [ZH ? `${c.name}${c.role ? `（${c.role}）` : ''}` : `${c.name}${c.role ? ` (${c.role})` : ''}`]
		  if (c.voice) lines.push(`${ZH ? '声音' : 'Voice'}：${c.voice}`)
		  for (const row of speechRows(c)) lines.push(row)
		  if (c.tic) lines.push(`${ZH ? '习惯动作' : 'Tic'}：${c.tic}`)
		  if (c.want) lines.push(`${ZH ? '想要' : 'Wants'}：${c.want}`)
		  if (c.fear) lines.push(`${ZH ? '害怕' : 'Fears'}：${c.fear}`)
		  if (c.arc) lines.push(`${ZH ? '弧光' : 'Arc'}：${c.arc}`)
		  if (c.knows && c.knows.length) lines.push(`${ZH ? '知情' : 'Knows'}：${c.knows.join('；')}`)
		  return lines.join('\n')
		}

		// ---------------------------------------------------------------------------
		// 小工具
		// ---------------------------------------------------------------------------

		function num(n) {
		  return (Number(n) || 0).toLocaleString('zh-CN')
		}

		function words(n) {
		  const v = Number(n) || 0
		  if (v >= 10000) {
		    const w = v / 10000
		    // 单位跟着语言走。英文界面里冒出"10.9 万"就是没翻译干净，
		    // 而这个函数被十几处调用，在这里改一次比在每一处加分支靠谱。
		    return ZH ? `${w >= 100 ? Math.round(w) : w.toFixed(1)} 万` : `${w >= 100 ? Math.round(w) : w.toFixed(1)}w`
		  }
		  return num(v)
		}

		function shortDate(iso) {
		  if (!iso) return ''
		  const d = new Date(iso)
		  if (Number.isNaN(d.getTime())) return ''
		  if (!ZH) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
		  return `${d.getMonth() + 1}月${d.getDate()}日`
		}

		/**
		 * 章号前缀：中文是"第 12 章"，英文是"Ch 12"。
		 * 抽一处是因为"第N章"在章表、阅读器、章卡、复制出去的书名里出现了七八次，
		 * 每处各写一遍 ZH ? : 迟早漏一处，读者就会在英文界面里看到半句中文。
		 */
		function chapLabel(no) {
		  return ZH ? `第${no}章` : `Ch ${no}`
		}

		function nextTask(detail) {
		  if (!detail) return ''
		  const cards = (detail.chapters || []).filter((c) => c.status !== 'cut')
		  const planned = cards.filter((c) => c.status === 'planned' && !c.words).sort((a, b) => a.no - b.no)[0]
		  if (planned) return { kind: 'write', no: planned.no, title: planned.title }
		  const draft = cards.filter((c) => c.status === 'draft' || c.status === 'revised').sort((a, b) => a.no - b.no)[0]
		  if (draft) return { kind: 'revise', no: draft.no, title: draft.title }
		  const max = cards.reduce((m, c) => Math.max(m, c.no), 0)
		  return { kind: 'plan', no: max + 1, title: '' }
		}

		function promptFor(detail) {
		  const task = nextTask(detail)
		  const book = detail.title
		  // 这段是要贴回对话里给模型看的：界面是英文就该给英文，否则用户复制出去
		  // 一条中英混排的指令，模型还得猜"是不是要我改语言"。
		  if (ZH) {
		    if (!task) return `继续写《${book}》。`
		    if (task.kind === 'plan') return `继续写《${book}》。第 ${task.no} 章还没有章卡：先 novel_outline 排卡，再 novel_context。`
		    if (task.kind === 'revise')
		      return `继续写《${book}》。第 ${task.no} 章「${task.title}」有草稿待修：先 novel_context（会带上现有草稿），再改。`
		    return `继续写《${book}》。先 novel_context，再写第 ${task.no} 章「${task.title}」。`
		  }
		  if (!task) return `Continue "${book}".`
		  if (task.kind === 'plan')
		    return `Continue "${book}". Chapter ${task.no} has no card yet: run novel_outline to add cards, then novel_context.`
		  if (task.kind === 'revise')
		    return `Continue "${book}". Chapter ${task.no} "${task.title}" has a draft to fix: run novel_context first (it carries the draft), then revise.`
		  return `Continue "${book}". Run novel_context first, then write chapter ${task.no} "${task.title}".`
		}

		// ---------------------------------------------------------------------------
		// 样式
		// ---------------------------------------------------------------------------

		const CSS = `
		.dsh-nv-trigger{display:flex;align-items:center;gap:7px;width:100%;padding:6px 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer;opacity:.85;transition:opacity .15s,background .15s,border-color .15s}
		.dsh-nv-trigger:hover{opacity:1;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));border-color:var(--dsw-alias-border-l1,#e5e7eb)}
		.dsh-nv-trigger[data-open="true"]{opacity:1;border-color:var(--dsw-alias-brand-primary,#3b82f6);background:var(--dsw-alias-bg-layer-2,rgba(59,130,246,.12))}
		.dsh-nv-glyph{font-size:14px;line-height:1;width:18px;text-align:center;flex:none}

		.dsh-nv-layer{position:fixed;inset:0;z-index:232;pointer-events:none;--dsh-nv-fill:linear-gradient(var(--dsw-alias-bg-overlay,#fff),var(--dsw-alias-bg-overlay,#fff))}
		/* 面板底色必须实。
		   以前只有一层 background:var(--dsw-alias-bg-overlay,#fff)：内置主题里这串是实色
		   （neutral-bluish-150/700），所以一直没暴露。一旦换了带壁纸的主题（或宿主把 bg-*
		   改成玻璃色），这一层就跟着半透明——面板后面的壁纸透上来，正文和壁纸的花纹叠在
		   一起，字看不清，看着像"整个界面全透明了"。
		   修法不依赖 token 到底是不是实色：先用 bg-base 铺底，再把 overlay 当颜色叠三层
		   （半透明的会累积：α 0.5 → 0.5/0.75/0.875），最后再加一层背景模糊。
		   实色主题下三层叠加和一层完全一样，不会变样；玻璃主题下也能救回可读性。 */
		.dsh-nv-panel{position:fixed;display:flex;flex-direction:column;pointer-events:auto;--dsh-nv-fill:linear-gradient(var(--dsw-alias-bg-overlay,#fff),var(--dsw-alias-bg-overlay,#fff));background-color:var(--dsw-alias-bg-base,#fff);background-image:var(--dsh-nv-fill),var(--dsh-nv-fill),var(--dsh-nv-fill);backdrop-filter:blur(18px) saturate(130%);-webkit-backdrop-filter:blur(18px) saturate(130%);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:14px;box-shadow:0 20px 56px rgba(0,0,0,.26);overflow:hidden;font-size:13px;line-height:1.55;font-family:inherit}
		.dsh-nv-head{display:flex;align-items:center;gap:10px;padding:9px 10px 9px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);cursor:grab;user-select:none}
		.dsh-nv-head[data-dragging="true"]{cursor:grabbing}
		.dsh-nv-title{display:flex;align-items:center;gap:7px;font-weight:600;font-size:13px;white-space:nowrap}
		.dsh-nv-sel{max-width:290px;min-width:120px;padding:3px 6px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:12.5px}
		.dsh-nv-spacer{flex:1}
		.dsh-nv-iconbtn{width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#666);cursor:pointer;font-size:14px;line-height:1}
		.dsh-nv-iconbtn:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#111)}
		.dsh-nv-body{flex:1;display:flex;min-height:0}
		.dsh-nv-rail{width:112px;flex:none;display:flex;flex-direction:column;gap:2px;padding:8px 6px;border-right:1px solid var(--dsw-alias-border-l1,#e5e7eb)}
		.dsh-nv-railbtn{display:flex;align-items:center;gap:7px;padding:7px 9px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#555);font:inherit;font-size:12.5px;cursor:pointer;text-align:left}
		.dsh-nv-railbtn:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#111)}
		.dsh-nv-railbtn[data-active="true"]{background:var(--dsw-alias-bg-layer-2,rgba(59,130,246,.12));color:var(--dsw-alias-label-primary,#111);font-weight:600}
		.dsh-nv-main{flex:1;min-width:0;display:flex;flex-direction:column}
		.dsh-nv-scroll{flex:1;overflow-y:auto;padding:12px 16px 18px}
		.dsh-nv-meta{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);flex-wrap:wrap}
		.dsh-nv-kv{font-size:12px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
		.dsh-nv-kv b{color:var(--dsw-alias-label-primary,#111);font-weight:600}
		.dsh-nv-bar{flex:1;max-width:260px;min-width:90px;height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.16));overflow:hidden}
		.dsh-nv-bar i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-row{display:flex;align-items:flex-start;gap:10px;padding:9px 10px;border-radius:9px;border:1px solid transparent;cursor:pointer}
		.dsh-nv-row:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}
		.dsh-nv-row[data-active="true"]{background:var(--dsw-alias-bg-layer-2,rgba(59,130,246,.1));border-color:var(--dsw-alias-border-l1,#e5e7eb)}
		.dsh-nv-no{width:44px;flex:none;font-size:12px;color:var(--dsw-alias-label-secondary,#777);padding-top:2px;font-variant-numeric:tabular-nums}
		.dsh-nv-rowbody{flex:1;min-width:0}
		.dsh-nv-rowtitle{font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}
		.dsh-nv-rowsm{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);margin-top:2px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
		.dsh-nv-chip{display:inline-flex;align-items:center;padding:0 6px;height:18px;border-radius:5px;font-size:11px;font-weight:500;border:1px solid transparent;white-space:nowrap}
		.dsh-nv-chip[data-tone="idle"]{color:var(--dsw-alias-state-idle-primary,#6b7280);border-color:var(--dsw-alias-border-l1,#e5e7eb)}
		.dsh-nv-chip[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309);border-color:var(--dsw-alias-state-warn-primary,#b45309)}
		.dsh-nv-chip[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#15803d);border-color:var(--dsw-alias-state-success-primary,#15803d)}
		.dsh-nv-chip[data-tone="brand"]{color:var(--dsw-alias-brand-primary,#2563eb);border-color:var(--dsw-alias-brand-primary,#2563eb)}
		.dsh-nv-btn{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap}
		.dsh-nv-btn:hover{border-color:var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}
		.dsh-nv-btn[data-primary="true"]{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#2563eb)}
		.dsh-nv-auto,.dsh-nv-surface{display:inline-flex;align-items:center;gap:6px;margin-left:auto;padding:3px 10px 3px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:11.5px;line-height:1.7;cursor:pointer;white-space:nowrap;transition:color .15s,border-color .15s,background .15s}
		.dsh-nv-auto:hover,.dsh-nv-surface:hover{border-color:var(--dsw-alias-border-l2,#d1d5db);color:var(--dsw-alias-label-primary,#111)}
		.dsh-nv-auto[data-on="true"],.dsh-nv-surface[data-on="true"]{border-color:var(--dsw-alias-state-success-primary,#15803d);color:var(--dsw-alias-state-success-primary,#15803d);background:rgba(21,128,61,.09);background:color-mix(in srgb, var(--dsw-alias-state-success-primary,#15803d) 10%, transparent)}
		.dsh-nv-auto[data-on="unknown"],.dsh-nv-surface[data-on="unknown"]{border-color:var(--dsw-alias-border-l2,#d1d5db);color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-auto[data-busy="true"],.dsh-nv-surface[data-busy="true"]{opacity:.5;cursor:progress}
		.dsh-nv-auto[data-warn="true"],.dsh-nv-surface[data-warn="true"]{border-color:var(--dsw-alias-state-warn-primary,#b45309);color:var(--dsw-alias-state-warn-primary,#b45309);background:rgba(180,83,9,.09);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary,#b45309) 10%, transparent)}
		.dsh-nv-autodot{width:6px;height:6px;flex:none;border-radius:50%;background:currentColor;opacity:.45}
		.dsh-nv-auto[data-on="true"] .dsh-nv-autodot,.dsh-nv-surface[data-on="true"] .dsh-nv-autodot{opacity:1;animation:dsh-nv-pulse 1.8s ease-in-out infinite}
		@keyframes dsh-nv-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb, var(--dsw-alias-state-success-primary,#15803d) 45%, transparent)}70%{box-shadow:0 0 0 5px color-mix(in srgb, var(--dsw-alias-state-success-primary,#15803d) 0%, transparent)}}
		@media (prefers-reduced-motion:reduce){.dsh-nv-auto[data-on="true"] .dsh-nv-autodot{animation:none;box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary,#15803d) 28%, transparent)}}
		.dsh-nv-autoask{width:min(390px,92%);height:auto;gap:12px}
		.dsh-nv-autorow{display:flex;align-items:center;gap:8px}
		.dsh-nv-num{width:72px;padding:5px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:13.5px;text-align:center;outline:none;box-sizing:border-box}
		.dsh-nv-num:focus{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-autochips{display:flex;gap:5px;margin-left:auto}
		.dsh-nv-stagelist{display:flex;flex-direction:column;gap:3px;max-height:200px;overflow:auto;padding:2px 0}
		.dsh-nv-stage{display:flex;align-items:baseline;gap:7px;font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-stage b{flex:none;width:15px;height:15px;border-radius:50%;border:1px solid currentColor;display:inline-flex;align-items:center;justify-content:center;font-size:9.5px;font-weight:500;line-height:1;transform:translateY(2px)}
		.dsh-nv-stage[data-next="true"]{color:var(--dsw-alias-label-primary,#111)}
		.dsh-nv-stage[data-next="true"] b{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#2563eb)}
		.dsh-nv-stagename{flex:none}
		.dsh-nv-stage em{font-style:normal;opacity:.72;margin-left:auto;text-align:right;max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dsh-nv-autonote{display:flex;align-items:center;gap:8px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-state-warn-primary,#b45309)}
		/* 租约那一行有三种语气，不能只留一种：在别人手上（默认 warn）/ 在自己手上（ok）/
		   已经过期（idle）。只写 warn 的话，"租约就在这个对话手上"也会被画成警告色——
		   正常态长得像故障，比不显示更糟。 */
		.dsh-nv-autonote[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#15803d)}
		.dsh-nv-autonote[data-tone="idle"]{color:var(--dsw-alias-label-secondary,#6b7280)}
		/* 面板顶栏下面那条常驻的租约提示（设置面板要"点开关"才出得来，手机上也没法悬停）。 */
		.dsh-nv-leasestrip{display:flex;flex-direction:column;gap:2px;padding:6px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);font-size:11.5px;line-height:1.6;color:var(--dsw-alias-state-warn-primary,#b45309);background:rgba(180,83,9,.06);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary,#b45309) 7%, transparent)}
		.dsh-nv-leasestrip[data-tone="idle"]{color:var(--dsw-alias-label-secondary,#6b7280);background:transparent}
		.dsh-nv-newbook{width:min(460px,94%);height:auto;gap:13px}
		.dsh-nv-newform{display:flex;flex-direction:column;gap:9px}
		.dsh-nv-fieldrow{display:flex;flex-direction:column;gap:3px}
		.dsh-nv-fieldrow span{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-fieldrow input{width:100%;box-sizing:border-box;padding:6px 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:12.5px;outline:none}
		.dsh-nv-fieldrow input:focus{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-newpair{display:flex;gap:10px}
		.dsh-nv-newpair .dsh-nv-fieldrow{flex:1;min-width:0}
		.dsh-nv-btn:disabled{opacity:.55;cursor:progress}
		.dsh-nv-sect{margin:2px 0 14px}
		.dsh-nv-sect > h4{margin:0 0 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);letter-spacing:.02em}
		.dsh-nv-card{padding:8px 11px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);margin-bottom:7px;background:var(--dsw-alias-bg-layer-1,transparent)}
		.dsh-nv-card h5{margin:0 0 3px;font-size:12.5px;font-weight:600}
		.dsh-nv-card p{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,#5b6472)}
		.dsh-nv-item{padding:7px 2px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f3);font-size:12.5px;line-height:1.6}
		.dsh-nv-item:last-child{border-bottom:none}
		.dsh-nv-item b{font-weight:600}
		.dsh-nv-item .m{color:var(--dsw-alias-label-secondary,#6b7280);font-size:11.5px;margin-top:1px}
		.dsh-nv-reader{padding:6px 26px 28px;max-width:44em;margin:0 auto}
		.dsh-nv-reader h3{margin:10px 0 4px;font-size:17px;font-weight:600}
		.dsh-nv-reader .dsh-nv-rmeta{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);margin-bottom:14px}
		.dsh-nv-reader p{margin:0 0 .95em;text-indent:2em;font-size:14.5px;line-height:1.92;white-space:pre-wrap;word-break:break-word}
		.dsh-nv-empty{padding:28px 18px;text-align:center;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12.5px;line-height:1.8}
		.dsh-nv-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-label-primary,#111);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));padding:7px 9px;border-radius:7px}
		/* toast 的层级必须高于面板里所有浮层。
		   以前这一条没有 z-index：它是面板里的绝对定位元素，靠"后画"排在弹框前面——
		   可 .dsh-nv-modal(6) / .dsh-nv-poolmask(8) 有 z-index，定位元素之间先比 z-index、
		   再比先后，于是弹框一开，所有「已复制 / 已加组 / 已移出」的提示都被压在遮罩底下：
		   点了有反应，屏幕上什么都没有。而在炼化池/风格页里"复制口令"正是最常点的一颗钮，
		   它恰好开在最上面那层遮罩里。
		   12 = 比现有最高的 8 留出四格，下一个加浮层的人不必回来改这一行。
		   注意：这段注释在模板字符串里，别用反引号引类名（会提前结束字符串）。 */
		.dsh-nv-toast{position:absolute;z-index:12;right:14px;bottom:52px;padding:7px 12px;border-radius:8px;background:var(--dsw-alias-label-primary,#111);color:var(--dsw-alias-bg-overlay,#fff);font-size:12px;max-width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 6px 20px rgba(0,0,0,.25)}
		.dsh-nv-err{color:var(--dsw-alias-state-error-primary,#b91c1c);font-size:12px;padding:6px 16px}
		/* 导出缺章：常驻块（不是 toast）。toast 是 1.8 秒 + nowrap + ellipsis 的一行，
		   "缺了 9 章、第 3、7、12 章…"这种句子拼进去只会被截掉半句，看着比不显示更像坏了。 */
		.dsh-nv-miss{display:flex;flex-direction:column;gap:2px;padding:8px 16px 9px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:rgba(180,83,9,.07);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary,#b45309) 8%, transparent);font-size:12px;line-height:1.65;max-height:40vh;overflow:auto}
		.dsh-nv-miss-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;font-size:12.5px;font-weight:600;color:var(--dsw-alias-state-warn-primary,#b45309)}
		.dsh-nv-miss-head span:first-child{min-width:0}
		.dsh-nv-miss-sub{font-weight:400;font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);font-variant-numeric:tabular-nums}
		.dsh-nv-miss-line{color:var(--dsw-alias-label-primary,#111);word-break:break-word}
		.dsh-nv-miss-why{color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-miss-hint{color:var(--dsw-alias-label-secondary,#6b7280);font-size:11.5px}
		.dsh-nv-miss-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;word-break:break-all;color:var(--dsw-alias-label-secondary,#8b93a1)}
		.dsh-nv-miss-foot{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
		/* 阅读器的"正文读不出来"：先把"是哪一种坏"说清，再给一句该去哪儿。 */
		.dsh-nv-textmiss{margin:6px 0 0;padding:11px 14px;border-radius:10px;border:1px solid var(--dsw-alias-state-warn-primary,#b45309);background:rgba(180,83,9,.06);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary,#b45309) 7%, transparent)}
		.dsh-nv-textmiss-h{font-size:13px;font-weight:600;color:var(--dsw-alias-state-warn-primary,#b45309);margin-bottom:4px}
		.dsh-nv-textmiss-b{font-size:12.5px;line-height:1.85;color:var(--dsw-alias-label-primary,#111);word-break:break-word}
		.dsh-nv-textmiss-raw{margin-top:7px;font:11.5px/1.7 ui-monospace,Consolas,"Courier New",monospace;color:var(--dsw-alias-label-secondary,#6b7280);white-space:pre-wrap;word-break:break-word}
		.dsh-nv-textmiss-foot{display:flex;gap:8px;margin-top:8px}
		.dsh-nv-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;opacity:.45}
		.dsh-nv-find{padding:8px 10px;border-radius:9px;border-left:3px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-1,transparent);margin-bottom:8px}
		.dsh-nv-find[data-level="bad"]{border-left-color:var(--dsw-alias-state-error-primary,#b91c1c)}
		.dsh-nv-find[data-level="warn"]{border-left-color:var(--dsw-alias-state-warn-primary,#b45309)}
		.dsh-nv-find[data-level="info"]{border-left-color:var(--dsw-alias-state-idle-primary,#9ca3af)}
		.dsh-nv-find h5{margin:0;font-size:12.5px;font-weight:600;display:flex;gap:8px;align-items:center}
		.dsh-nv-find h5 > span:first-child{flex:1;min-width:0}
		.dsh-nv-find .dsh-nv-iconbtn{width:20px;height:20px;flex:none;opacity:.68}
		.dsh-nv-find:hover .dsh-nv-iconbtn{opacity:1}
		.dsh-nv-find ul{margin:5px 0 0;padding-left:18px;font-size:12px;color:var(--dsw-alias-label-secondary,#5b6472)}
		.dsh-nv-find li{margin:2px 0}
		.dsh-nv-find p{margin:3px 0 0;font-size:11.5px;color:var(--dsw-alias-label-secondary,#78808c)}
		.dsh-nv-flevels{margin:0 0 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);padding:9px 11px}
		.dsh-nv-flevels h5{margin:0 0 7px;font-size:12.5px;font-weight:600;display:flex;gap:8px;align-items:center}
		.dsh-nv-flevels h5 > span:first-child{flex:1;min-width:0}
		.dsh-nv-flevels .dsh-nv-iconbtn{width:20px;height:20px;flex:none;opacity:.68}
		.dsh-nv-flevels:hover .dsh-nv-iconbtn{opacity:1}
		.dsh-nv-flevel{display:flex;align-items:baseline;gap:7px;font-size:12px;line-height:1.7;padding:1px 0}
		.dsh-nv-flevel i{font-style:normal;flex:none;width:14px;text-align:center;color:var(--dsw-alias-label-secondary,#8b93a1);font-size:11px}
		.dsh-nv-flevel b{font-weight:600;flex:none}
		.dsh-nv-flevel s{flex:1;min-width:0;text-decoration:none;color:var(--dsw-alias-label-secondary,#78808c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dsh-nv-flevel em{font-style:normal;flex:none;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#78808c);font-size:11px}
		.dsh-nv-flevel[data-level="bad"] i,.dsh-nv-flevel[data-level="bad"] em{color:var(--dsw-alias-state-error-primary,#b91c1c)}
		.dsh-nv-flevel[data-level="warn"] i,.dsh-nv-flevel[data-level="warn"] em{color:var(--dsw-alias-state-warn-primary,#b45309)}
		.dsh-nv-fquota{margin-top:7px;padding-top:7px;border-top:1px dashed var(--dsw-alias-border-l1,#e5e7eb);font-size:11.5px;line-height:1.7;color:var(--dsw-alias-label-secondary,#78808c)}
		.dsh-nv-modal{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35)}
		.dsh-nv-modalbox{width:min(780px,94%);height:min(580px,90%);display:flex;flex-direction:column;gap:8px;padding:13px 15px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background-color:var(--dsw-alias-bg-base,#fff);background-image:var(--dsh-nv-fill),var(--dsh-nv-fill),var(--dsh-nv-fill);backdrop-filter:blur(18px) saturate(130%);-webkit-backdrop-filter:blur(18px) saturate(130%);box-shadow:0 24px 60px rgba(0,0,0,.35)}
		.dsh-nv-modalhead{display:flex;flex-direction:column;gap:3px}
		.dsh-nv-modalhead b{font-size:13px}
		.dsh-nv-modalhead .dsh-nv-kv{font-size:11.5px;line-height:1.5}
		.dsh-nv-ta{flex:1;width:100%;resize:none;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:12.5px/1.75 ui-monospace,Consolas,"Courier New",monospace;white-space:pre;overflow:auto;outline:none}
		.dsh-nv-ta:focus{border-color:var(--dsw-alias-brand-primary,#3b6ef0)}
		.dsh-nv-errs{max-height:96px;overflow:auto;padding:7px 9px;border-radius:7px;background:rgba(192,57,43,.08);background:color-mix(in srgb, var(--dsw-alias-state-error-primary,#c0392b) 9%, transparent);color:var(--dsw-alias-state-error-primary,#c0392b);font-size:12px;line-height:1.6}
		.dsh-nv-modalfoot{display:flex;justify-content:flex-end;gap:8px}
		.dsh-nv-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px}
		.dsh-nv-search{flex:1;min-width:150px;display:flex;align-items:center;gap:6px;padding:4px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:var(--dsw-alias-label-secondary,#8b93a1)}
		.dsh-nv-search input{flex:1;min-width:0;border:none;outline:none;background:transparent;color:var(--dsw-alias-label-primary,#111);font:inherit;font-size:12.5px}
		.dsh-nv-fchips{display:flex;gap:4px;flex-wrap:wrap}
		.dsh-nv-fchip{padding:3px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:transparent;color:var(--dsw-alias-label-secondary,#666);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
		.dsh-nv-fchip[data-on="true"]{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#2563eb);background:var(--dsw-alias-bg-layer-2,rgba(59,130,246,.1))}
		.dsh-nv-grouph{display:flex;align-items:center;gap:8px;margin:13px 0 3px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);letter-spacing:.02em;position:sticky;top:-12px;background-color:var(--dsw-alias-bg-base,#fff);background-image:var(--dsh-nv-fill),var(--dsh-nv-fill),var(--dsh-nv-fill);padding:3px 0;z-index:1}
		.dsh-nv-grouph:first-child{margin-top:2px}
		.dsh-nv-grouph i{flex:1;height:1px;background:var(--dsw-alias-border-l1,#e5e7eb);font-style:normal}
		.dsh-nv-mini{margin-top:5px;height:3px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.16));overflow:hidden}
		.dsh-nv-mini i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,#3b82f6);opacity:.72}
		.dsh-nv-kpis{display:flex;align-items:center;gap:6px;padding:9px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);flex-wrap:wrap}
		.dsh-nv-kpi{display:inline-flex;align-items:baseline;gap:5px;padding:2px 9px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.09));font-size:11.5px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
		.dsh-nv-kpi b{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#111);font-variant-numeric:tabular-nums}
		.dsh-nv-kpi[data-tone="warn"] b{color:var(--dsw-alias-state-warn-primary,#b45309)}
		.dsh-nv-kpi[data-tone="ok"] b{color:var(--dsw-alias-state-success-primary,#15803d)}
		.dsh-nv-kpi[data-tone="bad"] b{color:var(--dsw-alias-state-error-primary,#b91c1c)}
		.dsh-nv-cardgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;margin:10px 0}
		.dsh-nv-field{padding:7px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);min-width:0}
		.dsh-nv-field b{display:block;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#8b93a1);margin-bottom:2px;letter-spacing:.03em}
		.dsh-nv-field span{font-size:12.5px;line-height:1.62;word-break:break-word}
		.dsh-nv-ctx{margin-top:10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:10px;overflow:hidden}
		.dsh-nv-ctxhead{display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-ctxpre{margin:0;padding:10px 12px;max-height:340px;overflow:auto;font:11.5px/1.7 ui-monospace,Consolas,"Courier New",monospace;white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-base,transparent)}
		.dsh-nv-bars{display:flex;align-items:flex-end;gap:2px;height:120px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:10px;background:var(--dsw-alias-bg-layer-1,transparent);overflow-x:auto;margin-bottom:12px}
		.dsh-nv-bars i{flex:1 0 6px;min-width:6px;border-radius:2px 2px 0 0;background:var(--dsw-alias-brand-primary,#3b82f6);opacity:.7}
		.dsh-nv-bars i[data-tone="ok"]{background:var(--dsw-alias-state-success-primary,#16a34a);opacity:.85}
		.dsh-nv-bars i[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary,#d97706);opacity:.85}
		.dsh-nv-statrow{display:flex;align-items:center;gap:8px;font-size:12px;padding:3px 0}
		.dsh-nv-statrow b{width:26px;flex:none;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);font-variant-numeric:tabular-nums}
		.dsh-nv-statrow s{flex:1;text-decoration:none;height:8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14));overflow:hidden}
		.dsh-nv-statrow s i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-statrow em{font-style:normal;width:110px;text-align:right;color:var(--dsw-alias-label-secondary,#6b7280);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dsh-nv-poolmask{position:absolute;inset:0;z-index:8;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.4)}
		.dsh-nv-poolbox{width:min(920px,96%);height:min(690px,94%);display:flex;flex-direction:column;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background-color:var(--dsw-alias-bg-base,#fff);background-image:var(--dsh-nv-fill),var(--dsh-nv-fill),var(--dsh-nv-fill);backdrop-filter:blur(18px) saturate(130%);-webkit-backdrop-filter:blur(18px) saturate(130%);box-shadow:0 24px 60px rgba(0,0,0,.38);overflow:hidden}
		.dsh-nv-poolhead{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);font-size:12.5px}
		.dsh-nv-poolbody{flex:1;overflow-y:auto;padding:10px 12px 14px}
		.dsh-nv-drop{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px;border:1px dashed var(--dsw-alias-border-l2,#d1d5db);border-radius:10px;margin-bottom:10px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-drop[data-over="true"]{border-color:var(--dsw-alias-brand-primary,#3b82f6);background:var(--dsw-alias-bg-layer-2,rgba(59,130,246,.08))}
		.dsh-nv-drop input{flex:1;min-width:180px;padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:12px;outline:none}
		.dsh-nv-poolgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(198px,1fr));gap:8px;min-height:40px}
		.dsh-nv-poolcard{padding:8px 9px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-1,transparent);cursor:grab}
		.dsh-nv-poolcard[data-drag="true"]{opacity:.45}
		.dsh-nv-poolcard b{font-size:12.5px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dsh-nv-poolcard .p{font-size:10.5px;color:var(--dsw-alias-label-secondary,#98a0ac);margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dsh-nv-poolcard .row{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:5px}
		.dsh-nv-poolcard .tagin{width:64px;border:none;border-bottom:1px dotted var(--dsw-alias-border-l2,#cbd5e1);background:transparent;color:inherit;font:inherit;font-size:10.5px;outline:none}
		.dsh-nv-groups{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
		.dsh-nv-groupbox{min-width:150px;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));margin-bottom:9px;cursor:grab}
		.dsh-nv-groupbox[data-over="true"]{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-groupbox input{display:block;border:none;background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:600;width:calc(100% - 22px);outline:none}
		.dsh-nv-groupbox input.g{font-weight:400;font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-groupbox .cnt{font-size:10.5px;color:var(--dsw-alias-label-secondary,#98a0ac)}
		.dsh-nv-tag{display:inline-flex;align-items:center;gap:3px;padding:0 5px;height:17px;border-radius:5px;font-size:10.5px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-tag i{font-style:normal;cursor:pointer;opacity:.6}
		.dsh-nv-tag i:hover{opacity:1;color:var(--dsw-alias-state-error-primary,#b91c1c)}
		.dsh-nv-poolsect{display:flex;align-items:center;gap:8px;margin:12px 0 6px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280)}
		.dsh-nv-poolsect i{flex:1;height:1px;background:var(--dsw-alias-border-l1,#e5e7eb);font-style:normal}
		.dsh-nv-poolsect[data-drop="true"]{color:var(--dsw-alias-brand-primary,#2563eb)}
		.dsh-nv-req{width:100%;box-sizing:border-box;margin-top:5px;padding:4px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:11px;resize:vertical;outline:none}
		.dsh-nv-req:focus{border-color:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-skill{padding:9px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);margin-bottom:8px;background:var(--dsw-alias-bg-layer-1,transparent);opacity:.72}
		.dsh-nv-skill[data-on="true"]{opacity:1;border-color:var(--dsw-alias-brand-primary,#3b82f6)}
		.dsh-nv-check{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;cursor:pointer}
		.dsh-nv-rules{margin:5px 0 0;padding-left:20px;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary,#5b6472)}
		`

		// ---------------------------------------------------------------------------
		// 入口
		// ---------------------------------------------------------------------------

		function toggle() {
		  const open = !store.open
		  if (!open) {
		    // 从侧栏入口关面板，和按 Esc、点 ✕ 是同一件事：浮层要一起收。
		    // 以前这里只写 open:false，于是"关面板前开着哪个弹框，重开时它还在"。
		    closePanel()
		    return
		  }
		  set({ open: true })
		  loadState(false)
		}

		/** 每个入口自带 <style>：三个入口可能在不同 slot 里各自挂载，样式不能只靠面板注入。 */
		function withCss(node) {
		  return h(React.Fragment, null, h('style', { key: 'nv-css' }, CSS), node)
		}

		function EntryButton(props) {
		  const s = useStore()
		  const wide = !props || props.wide !== false
		  return withCss(
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-trigger',
		        'data-open': s.open ? 'true' : 'false',
		        title: TEXT.title,
		        onClick: toggle,
		        style: wide ? undefined : { padding: '6px', justifyContent: 'center' },
		      },
		      h('span', { className: 'dsh-nv-glyph' }, h(Icon, { name: 'book' })),
		      wide ? h('span', null, TEXT.title) : null,
		    ),
		  )
		}

		// ---------------------------------------------------------------------------
		// 面板
		// ---------------------------------------------------------------------------

		/**
		 * 「这本书现在到底是谁在推」——盘上那份租约要说的话。
		 *
		 * 为什么非把它写出来不可：顶栏那个开关亮着、已跑 0/3，在三种完全不同的处境下长得一模一样——
		 *   · 还没绑对话（bound: false）        → 根本没人执行
		 *   · 该动但没动（phase: 'idle'）        → 排队/唤醒那边出了问题
		 *   · 轮不到（另一个窗口的租约还活着）   → **本进程每一轮都只是静默返回一句理由**
		 * 第三种最没线索：盘上那份租约不在这个进程的任何其他状态里（它连文件都在书目录下）。
		 * 不显示，用户只会以为插件坏了。工具回执里已经有这一行（lib/index.js 的 renderAutoState），
		 * 面板与悬停提示读的是同一份字段、跟着它走——两处各写一遍，早晚有一处会说谎。
		 *
		 * 返回 [] 的意思就是"一个字都别加"：没有 lease，或者连 session 都空着（绝大多数书从来
		 * 没开过自动，关开关时那份文件也放掉了）。这时候任何占位都是噪音。
		 *
		 * ageMs 是**带符号**的（lib/auto.js 的 leaseInfo 不再 Math.max(0, …)）：
		 * 负数 = 心跳时间落在未来，也就是系统时钟被改过。这里绝不能把它抹成 0——
		 * 那会印出「已经 0 秒没有心跳、却超过了 90 秒的期限」这种自相矛盾的话，
		 * 而它恰恰是排查时钟问题时最该看清的一行。
		 *
		 * 每一行都是**渲染时现拼**的，不缓存拼好的句子：面板一直挂在那儿，用户中途切一次语言，
		 * 缓存的那句就会停在旧语言上（中英混排）。这也是下面 leaseBlockedText 为什么不直接用
		 * host 给的 lease.why 的原因之一——那句话是 host 在写盘那一刻用当时的语言拼死的。
		 */
		function leaseNotes(a) {
		  const lease = a && a.lease
		  if (!lease || (!lease.session && !lease.bad)) return []
		  // 90 秒是 host 侧 lib/auto.js 的 LEASE_MS。客户端是零依赖单文件，取不到那个常量，
		  // 这个数只写在这一处——改那边的时候记得一起改。
		  const limit = 90
		  const ageRaw = Number(lease.ageMs) || 0
		  const ago = Math.round(Math.abs(ageRaw) / 1000)
		  const beat =
		    ageRaw < 0
		      ? ZH
		        ? `心跳时间落在未来 ${ago} 秒（系统时钟被改过？）`
		        : `heartbeat is ${ago}s in the future (system clock moved?)`
		      : ZH
		        ? `最后一次心跳 ${ago} 秒前`
		        : `last heartbeat ${ago}s ago`
		  // "a1b2c3，pid 4242" —— 中文用全角逗号、英文用半角，别混着来。
		  const who = `${lease.short || '?'}${ZH ? '，' : ', '}pid ${lease.pid}`
		  const out = []
		  if (lease.bad) {
		    // 文件在、读不出形状。说不清是谁，但也不能假装它不存在——接管时机本身就不可信了。
		    out.push({
		      tone: 'warn',
		      text: ZH
		        ? `⚠ 租约文件读不出来：${lease.bad}（判断不了谁在推这本书，接管时机可能不准）`
		        : `⚠ Lease file unreadable: ${lease.bad} (cannot tell who is pushing this book; takeover timing may be off)`,
		    })
		  } else if (lease.live && lease.mine) {
		    out.push({ tone: 'ok', text: ZH ? `租约在这个对话手上（${beat}）` : `Lease is held by this chat (${beat})` })
		  } else if (lease.live) {
		    // 只有绑上了才敢说"另一个对话"：没绑定时这台机器上连"你"是谁都不知道，
		    // 说"轮不到你"会把人引到一个根本不存在的方向上去。两种说法都要带身份
		    //（short + pid），否则"拿着书的那个人"跟这本书一起，谁也定位不了是谁。
		    const at = ZH ? `另一个对话（${who}）` : `another chat (${who})`
		    const bare = ZH ? `对话 ${lease.short || '?'}（pid ${lease.pid}）` : `chat ${lease.short || '?'} (pid ${lease.pid})`
		    out.push({
		      tone: 'warn',
		      text: ZH
		        ? `${a.bound ? at : bare}正拿着这本书——这一轮轮不到你，那边 ${limit} 秒没心跳才会接管（${beat}）`
		        : `${a.bound ? at : bare} holds this book — not your turn this round; it takes over after ${limit}s without a heartbeat (${beat})`,
		    })
		  } else {
		    out.push({
		      tone: 'idle',
		      text: ZH
		        ? `盘上那条租约已经过期（${who} 留下的，${beat}）——谁都能接管`
		        : `The lease on disk has expired (left by ${who}; ${beat}) — anyone can take over`,
		    })
		  }
		  // blocked 和 phase 里的 idle 不是一回事：idle 是"该动但没动"，这一条说的是
		  // "没动是因为别人在推"。两个都显示，才分得清"卡住了"和"轮不到"。
		  if (lease.blocked) {
		    out.push({ tone: 'warn', text: leaseBlockedText(lease, who) })
		  }
		  return out
		}

		/**
		 * 「上一轮没排上」那一句：优先用自己的话，`lease.why` 只当兜底。
		 *
		 * why 是 host 侧（lib/auto.js 的 claimLease）拼死的一整句中文：
		 * 「租约在另一个窗口手上（会话 n-xyz，pid 4242）」。中文界面里正合适，到了英文界面
		 * 就变成半句中文——而客户端没有任何办法把一整句话拆开去翻译。所以 host 现在额外交一个
		 * **种类**（lease.how，claimLease 的枚举），零件 short / pid 本来就在，这句话就归
		 * 客户端自己拼：中英各一套，切语言时跟着变（这句话每次渲染现算，不缓存）。
		 *
		 * 兜底那一条不能省：how 是跨端契约，老 host 不给它（空串），以后也可能加新值。
		 * 那时宁可退回原文——半句中文也胜过"没排上"后面什么都没有，后者把"为什么"整个吞掉，
		 * 而这恰恰是这条提示存在的唯一理由。
		 *
		 * 种类 → 这一行（claimLease 的 how）：
		 *   held      另一个窗口拿着这本书。必须带 short + pid，否则"拿着书的那个人"无从定位。
		 *   busy      对面正卡在临界区里，这一轮放过、下一次 idle 再来（不是故障，别写成故障）。
		 *   repaired  租约文件坏了，这次已按无主接管并重写。今天它带 ok:true、不会走到这里，
		 *             但"这个目录的租约文件坏过"早晚要给人看，措辞先钉死——
		 *             到那天再临时拼一句，英文界面就会再多一行中文。
		 */
		function leaseBlockedText(lease, who) {
		  const kind = String((lease && lease.how) || '')
		  if (kind === 'held') {
		    return ZH
		      ? `上一轮没排上：另一个对话（${who}）正拿着这本书`
		      : `Skipped last round: another chat (${who}) holds this book`
		  }
		  if (kind === 'busy') {
		    return ZH
		      ? '上一轮没排上：租约文件正在被改写，等一下再试'
		      : 'Skipped last round: the lease file is being rewritten, try again'
		  }
		  if (kind === 'repaired') {
		    return ZH ? '上一轮的租约文件是坏的，已经顺手重写成一份新的' : 'The lease file was corrupt; it has been rewritten'
		  }
		  const why = String((lease && lease.why) || '')
		  if (why) return ZH ? `上一轮没排上：${why}` : `Skipped last round: ${why}`
		  return ZH ? '上一轮没排上（租约在别人手上）' : 'Skipped last round (the lease is held elsewhere)'
		}

		/**
		 * 面板顶上那条常驻的租约提示。
		 *
		 * 为什么不把所有状态都只画在设置面板（AutoDialog）里：那份弹框只有"点开关去开"的时候
		 * 才出现，而最需要看租约的那一刻恰恰是**开关已经亮着、计数不动**——那时候点开关只会
		 * 把它关掉。手机上又根本没有"悬停到顶栏那个开关上"这个动作。
		 * 所以留一条常驻的：只报"有事"的那几种（别人拿着 / 文件读不出来 / 过期），
		 * 租约在自己手上是正常态，不占位置。
		 */
		function LeaseStrip() {
		  const s = useStore()
		  if (!s.detail || !s.auto) return null
		  const rows = leaseNotes(s.auto).filter((r) => r.tone !== 'ok')
		  if (!rows.length) return null
		  // 两条一起出现时（过期 + 上一轮没排上）按更重的那一条上色，别让整条看着像"没事"。
		  const tone = rows.some((r) => r.tone === 'warn') ? 'warn' : rows[0].tone
		  return h(
		    'div',
		    { className: 'dsh-nv-leasestrip', 'data-tone': tone },
		    rows.map((r, i) => h('span', { key: 'lease-' + i }, r.text)),
		  )
		}

		/**
		 * 顶栏那个自动推进开关。
		 *
		 * 为什么它必须摆在顶栏而不是某个 tab 里：它是"这本书要不要自己往下写"的总闸，
		 * 写在哪个页签里都意味着要先切到那一页才能停。总闸应该永远在手边。
		 *
		 * 三种样子：不支持（整个不渲染）、关着、开着。
		 * "开着但没绑上书"是第四种状态——那多半是刚点了开关、对话里还没碰过这本书，
		 * 所以文案要说清"先让它调一次 novel_ 工具"，否则用户会以为坏了。
		 */
		function AutoSwitch() {
		  const s = useStore()
		  const a = s.auto || {}
		  const on = a.enabled === true
		  // 自动推进在后台跑，面板不会自己知道进度。开着的时候每 3 秒问一次——
		  // 否则用户看到的是"自动 2/7"一直不动，会以为它卡住了。
		  useEffect(() => {
		    if (!on) return undefined
		    const timer = setInterval(() => loadAuto(true), 3000)
		    return () => clearInterval(timer)
		  }, [on])
		  if (!s.autoSupported || !s.detail) return null
		  // 读不到状态时不能画成"关"：后台可能正在跑，人点一下以为在开、实际在关。
		  if (!s.auto && s.autoError) {
		    return h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-auto',
		        'data-on': 'unknown',
		        'data-warn': 'true',
		        title: `${ZH ? '读不到自动推进的状态' : 'state unknown'}\n${s.autoError}\n${ZH ? '点一下重读' : 'click to retry'}`,
		        onClick: (event) => {
		          if (event && event.preventDefault) event.preventDefault()
		          loadAuto(false)
		        },
		      },
		      h('span', { className: 'dsh-nv-autodot' }),
		      ZH ? '自动 ?' : 'auto ?',
		    )
		  }
		  const done = Number(a.done) || 0
		  const max = Number(a.maxChapters) || 3
		  const label = on
		    ? `${ZH ? '自动' : 'auto'} ${done}/${max}${a.stageLabel ? ` · ${a.stageLabel}` : ''}${a.bound ? '' : ' !'}`
		    : ZH
		      ? '自动'
		      : 'auto'
		  const base = on
		    ? ZH
		      ? `自动推进中：已跑 ${done}/${max} 步${a.stageLabel ? `，这一步在做「${a.stageLabel}」` : ''}${a.autoChapter ? `（第${a.autoChapter}章）` : ''}。点一下关掉。`
		      : `Auto on: ${done}/${max} steps`
		    : ZH
		      ? '点一下，先问你本次跑几步（构想/人物/人设/大纲/细纲/正文，哪步缺补哪步），然后它一步步往下做。中途你在对话里说一句话就会暂停。'
		      : 'Turn on: asks how many steps, then fills whatever is missing'
		  const note = []
		  if (on && !a.bound) note.push(ZH ? '这个对话还没绑上这本书——先在对话里让它调一次 novel_ 工具' : 'session not bound yet')
		  if (on && a.bound && a.agentId) note.push(`${ZH ? '往' : 'to'} ${String(a.agentId).slice(-6)} ${ZH ? '那个对话发' : 'session'}`)
		  // 悬停就能看到"到底在动没动"：paused / queued / running / idle。
		  // 这四个字是这套流程唯一的自查入口——"0/3 但是开关是绿的"只有它能解释。
		  if (on && a.phase) {
		    const rt = a.runtime || {}
		    // idle 多给一句"该动但没动"：光写"空转"是句空话，而它和 blocked（没动是因为别人在推）
		    // 恰恰是两种不同的处境，必须一眼分得开。
		    const bits = [{ paused: ZH ? '已暂停' : 'paused', queued: ZH ? '排队中' : 'queued', running: ZH ? '执行中' : 'running', idle: ZH ? '空转（该动但没动）' : 'idle (should be moving, is not)' }[a.phase] || a.phase]
		    if (rt.queuedFor > 3000) bits.push(`${Math.round(rt.queuedFor / 1000)}s ${ZH ? '还没被接走' : 'queued long'}`)
		    if (rt.lastEvent) bits.push(`\`${rt.lastEvent}\``)
		    note.push(`${ZH ? '状态' : 'state'}：${bits.join(' · ')}`)
		  }
		  // 租约：这本书现在到底是谁在推。补的是"开关亮着、已跑 0/3"里**最没线索**的那一类——
		  // 同一本书正被另一个窗口拿着租约时，本进程每一轮推进都只是静默返回一句理由，
		  // 而盘上那份租约不在这个进程的任何其他状态里（连文件都在书目录下）。
		  // 不写出来，用户只会以为插件坏了。没有租约文件时 leaseNotes 返回空数组，一个字都不加。
		  for (const row of leaseNotes(a)) note.push(row.text)
		  if (a.lastError) note.push(a.lastError)
		  return h(
		    'button',
		    {
		      type: 'button',
		      className: 'dsh-nv-auto',
		      'data-on': on ? 'true' : 'false',
		      'data-busy': s.autoBusy ? 'true' : 'false',
		      // 开着但没绑上书 = 绿点照样脉冲、却根本没人执行。必须换个颜色，
		      // 否则用户看到的是"在跑"，实际是"挂空档"。
		      'data-warn': on && !a.bound ? 'true' : 'false',
		      title: note.length ? `${base}\n${note.join('\n')}` : base,
		      onClick: (event) => {
		        if (event && event.preventDefault) event.preventDefault()
		        toggleAuto()
		      },
		    },
		    h('span', { className: 'dsh-nv-autodot' }),
		    label,
		  )
		}

		/**
		 * 顶栏那个"工具 按需 / 常驻"的小开关。
		 *
		 * 为什么要有它：按需模式下，模型看不见 novel_write 这些工具，而**只有它能自己开门**。
		 * 如果某次真的调不动（模型没意识到要调 novel_open、或者你换了个新对话想直接干活），
		 * 人得有一个地方能一句话解决——不然就是"明明装了插件，模型说不会写小说"。
		 *
		 * 没有 surface 状态时不画：猜成"按需"会让一整套工具被关掉，而它其实是读不到。
		 */
		function SurfaceSwitch() {
		  const s = useStore()
		  useEffect(() => {
		    loadSurface(true)
		  }, [])
		  if (s.surfaceError && !s.surface) {
		    return h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-surface',
		        'data-on': 'unknown',
		        'data-warn': 'true',
		        title: `${ZH ? '读不到工具面状态' : 'state unknown'}\n${s.surfaceError}\n${ZH ? '点一下重读' : 'click to retry'}`,
		        onClick: (event) => {
		          if (event && event.preventDefault) event.preventDefault()
		          loadSurface(false)
		        },
		      },
		      h('span', { className: 'dsh-nv-autodot' }),
		      ZH ? '工具 ?' : 'tools ?',
		    )
		  }
		  if (!s.surface) return null
		  const all = s.surface.mode === 'all'
		  const opened = Number(s.surface.unlockedCount) || 0
		  const title = all
		    ? ZH
		      ? '工具面：常驻。整套 24 个工具一直挂在上下文里（26,538 字符）。\n点一下切成按需。'
		      : 'Always on: all 24 tools resident'
		    : ZH
		      ? `工具面：按需。模型平时只看得见 novel_open / novel_list 两个入口（677 字符），调一次 novel_open 整套就打开。\n已打开过的会话：${opened} 个。\n点一下切成常驻。`
		      : `On demand: 2 entries until novel_open is called (${opened} opened)`
		  return h(
		    'button',
		    {
		      type: 'button',
		      className: 'dsh-nv-surface',
		      'data-on': all ? 'true' : 'false',
		      'data-busy': s.surfaceBusy ? 'true' : 'false',
		      title,
		      onClick: (event) => {
		        if (event && event.preventDefault) event.preventDefault()
		        setSurfaceMode(all ? 'lazy' : 'all')
		      },
		    },
		    h('span', { className: 'dsh-nv-autodot' }),
		    all ? (ZH ? '工具 常驻' : 'tools always') : ZH ? '工具 按需' : 'tools on demand',
		  )
		}

		/**
		 * "本次跑几章"的弹框。
		 *
		 * 为什么要问：跑 1 章是试水，跑 10 章是放着过夜，代价差一个数量级，而默认值猜不准。
		 * 那一行预估字数是刻意放的——用户在看到"约 2.4 万字"之前不会意识到 10 章意味着什么。
		 * 默认值填上次用过的数：同一本书的第二次自动，通常是接着上次的节奏。
		 */
		function AutoDialog() {
		  const s = useStore()
		  const dlg = s.autoDialog
		  const inputRef = useRef(null)
		  // 只在"刚打开"时聚焦一次。依赖里放 dlg.max 会让每敲一个字符就全选一次，
		  // 结果输入框永远只能留下最后一位数字——"12" 会变成 "2"。
		  const open = Boolean(dlg)
		  useEffect(() => {
		    if (open && inputRef.current) {
		      inputRef.current.focus()
		      try {
		        inputRef.current.select()
		      } catch {
		        /* number 输入框在某些宿主里不给 select，不影响使用 */
		      }
		    }
		  }, [open])
		  if (!dlg) return null
		  const n = Math.max(1, Math.min(50, Number(dlg.max) || 3))
		  const d = s.detail || {}
		  // 平均字数也按"盘上真有正文"那一份算：缺章时用卡上的字数会算出偏高的平均值，
		  // 而这句话是拿来做"要不要多写点"的判断依据。
		  const summary = d.summary || null
		  const avgBase =
		    summary && Number(summary.missingCount) > 0 && Number.isFinite(Number(summary.wordsOnDisk))
		      ? Number(summary.wordsOnDisk)
		      : summary
		        ? Number(summary.words) || 0
		        : 0
		  const avg =
		    summary && summary.chapters && summary.chapters.written
		      ? Math.round(avgBase / summary.chapters.written)
		      : Number(d.chapterWords) || 2200
		  const pending = d.summary ? Math.max(0, Number(d.summary.chapters.planned) || 0) : 0
		  const stages = Array.isArray(s.auto && s.auto.stages) ? s.auto.stages : []
		  // auto 为 null 是"没读到"，不是"没有缺口"。这两种状态在界面上必须分开：
		  // 一个说"书可能刚被删"，另一个说"这本书该有的都有了"——说反了会让人以为可以开写。
		  const known = Boolean(s.auto)
		  // "跑到能写第一章要先补几步"——这是用户最需要知道的那个数，因为前置阶段不写完，
		  // 写出来的正文就是两个没有脸的影子在说话。
		  const firstDraft = stages.findIndex((x) => x.key === 'draft')
		  const toDraft = firstDraft >= 0 ? firstDraft + 1 : 0
		  const shortOfDraft = toDraft > n
		  // 超过前置阶段的那几步才是真的在写正文
		  const writingSteps = toDraft ? Math.max(0, n - (toDraft - 1)) : 0
		  // 选中的对话必须带着走：以前这里只写 { max }，用户先选了对话、再点"3 步"，
		  // 选择就被覆盖掉了，看起来像"我明明选过"。
		  const setN = (v) => set({ autoDialog: Object.assign({}, dlg, { max: String(v) }) })
		  const cands = Array.isArray(s.auto && s.auto.candidates) ? s.auto.candidates : []
		  const canCreate = !s.auto || s.auto.canCreate !== false
		  const prevId = (s.auto && s.auto.sessionId) || ''
		  const prevAlive = prevId ? cands.find((c) => c.id === prevId) : null
		  // 这本书**当前绑在哪个对话上**（用户刚在哪个对话里碰过它，就是哪个）。
		  // 这是"沿用上次手动绑的那个"的落点：一旦绑上，默认就一直用它，不再新建。
		  const boundId = (s.auto && s.auto.agentId) || ''
		  const boundAlive = boundId ? cands.find((c) => c.id === boundId) : null
		  const defaultSel = boundAlive ? boundId : prevAlive ? prevId : canCreate ? '__new' : (cands[0] && cands[0].id) || ''
		  const sel = dlg.sel != null ? dlg.sel : defaultSel
		  // 新开对话时的工作区：默认上次这个工作区；没有就**空着让他选**。
		  // 不取"第一个工作区"当默认——那多半是"另一个工作区"，新对话会落到那一组去，
		  // 而用户想看的是"小说"那一组，表现就是"点了新建，看不见"。
		  const rawWs = Array.isArray(s.auto && s.auto.workspaces) ? s.auto.workspaces : []
		  const wsList = rawWs
		    .map((w) => (typeof w === 'string' ? { path: w, title: '' } : w))
		    .filter((w) => w && w.path)
		  const cwdValue = dlg.cwd != null ? dlg.cwd : (s.auto && s.auto.cwd) || ''
		  const setCwd = (v) => set({ autoDialog: Object.assign({}, dlg, { cwd: v }) })
		  const wsLabel = (w) => (w.title ? `${w.title}  —  ${w.path}` : w.path)
		  // 新建必须选工作区：没选就开，那个对话会落到某个默认分组里，等于"看不见"。
		  const hasTarget = Boolean(sel && (sel !== '__prev' || prevId) && (sel !== '__new' || Boolean(cwdValue)))
		  const agoText = (t) => {
		    if (!t) return ''
		    const d = Math.max(0, Date.now() - Number(t))
		    if (d < 60000) return ZH ? '刚刚' : 'just now'
		    if (d < 3600000) return ZH ? `${Math.round(d / 60000)} 分钟前` : `${Math.round(d / 60000)}m ago`
		    if (d < 86400000) return ZH ? `${Math.round(d / 3600000)} 小时前` : `${Math.round(d / 3600000)}h ago`
		    return ZH ? `${Math.round(d / 86400000)} 天前` : `${Math.round(d / 86400000)}d ago`
		  }
		  // 会话的名字用它最后一句话——id 后六位（6a346b）没人认得出，
		  // 而几个会话的工作区往往还是一模一样的。
		  const candLabel = (c) => {
		    const said = String(c.lastText || '').trim()
		    const name = said ? `「${said.length > 16 ? `${said.slice(0, 16)}…` : said}」` : `#${c.short}`
		    const when = agoText(c.lastHumanAt)
		    const bits = [name, when].filter(Boolean).join(' · ')
		    const tail = [
		      c.boundSlug ? (ZH ? `写《${c.boundSlug}》` : `book ${c.boundSlug}`) : '',
		      c.status === 'running' ? (ZH ? '正在跑' : 'running') : '',
		      c.busyElsewhere ? (ZH ? '在跑别的书' : 'busy elsewhere') : '',
		    ]
		      .filter(Boolean)
		      .join('，')
		    return tail ? `${bits}（${tail}）` : bits
		  }
		  return h(
		    'div',
		    { className: 'dsh-nv-modal', onClick: () => set({ autoDialog: null }) },
		    h(
		      'div',
		      { className: 'dsh-nv-modalbox dsh-nv-autoask', onClick: (e) => e.stopPropagation() },
		      h(
		        'div',
		        { className: 'dsh-nv-modalhead' },
		        h('b', null, ZH ? '自动推进：本次跑几步？' : 'Auto: how many steps?'),
		        h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          ZH
		            ? '一步推进一个阶段：构想 → 人物 → 人设 → 世界规则 → 大纲 → 细纲 → 写正文（含体检与修改）。哪一步有缺口就补哪一步。跑满就停；中途你插一句话也会停——工具调用不算。'
		            : 'One step per stage, filling whatever is missing. Stops at the limit or as soon as you speak.',
		        ),
		      ),
		      !known
		        ? h(
		            'div',
		            { className: 'dsh-nv-kv' },
		            ZH
		              ? '还没读到这本书的自动状态——书可能刚被删，或者面板还没加载完。'
		              : 'State not loaded yet.',
		          )
		        : stages.length
		        ? h(
		            'div',
		            { className: 'dsh-nv-stagelist' },
		            stages.slice(0, 9).map((x, i) =>
		              h(
		                'div',
		                { key: `${x.key}-${i}`, className: 'dsh-nv-stage', 'data-next': i === 0 ? 'true' : 'false' },
		                h('b', null, String(i + 1)),
		                h('span', { className: 'dsh-nv-stagename' }, x.label),
		                h('em', null, x.need),
		              ),
		            ),
		            stages.length > 9
		              ? h('div', { className: 'dsh-nv-kv' }, ZH ? `…… 还有 ${stages.length - 9} 步` : `… ${stages.length - 9} more`)
		              : null,
		          )
		        : h('div', { className: 'dsh-nv-kv' }, ZH ? '这本书已经没有缺口了。' : 'Nothing left to fill.'),
		      h(
		        'div',
		        { className: 'dsh-nv-autorow' },
		        h('input', {
		          ref: inputRef,
		          className: 'dsh-nv-num',
		          type: 'number',
		          min: 1,
		          max: 50,
		          value: dlg.max,
		          spellCheck: false,
		          onChange: (e) => setN(e.target.value),
		          onKeyDown: (e) => {
		            if (e.key === 'Enter') {
		              e.preventDefault()
		              if (hasTarget) startAutoWith(n, sel, cwdValue)
		              else toast(ZH ? '先选一个对话' : 'Pick a chat first')
		            } else if (e.key === 'Escape') {
		              e.preventDefault()
		              set({ autoDialog: null })
		            }
		          },
		        }),
		        h('span', { className: 'dsh-nv-kv' }, ZH ? '步' : 'steps'),
		        h(
		          'div',
		          { className: 'dsh-nv-autochips' },
		          [1, 3, 5, 10].map((k) =>
		            h(
		              'button',
		              { key: k, type: 'button', className: 'dsh-nv-fchip', 'data-on': n === k ? 'true' : 'false', onClick: () => setN(k) },
		              String(k),
		            ),
		          ),
		        ),
		      ),
		      shortOfDraft
		        ? h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h(
		              'span',
		              null,
		              ZH
		                ? `要跑到「写正文」至少 ${toDraft} 步——只跑 ${n} 步会停在补前置上。`
		                : `Needs ${toDraft} steps to reach drafting.`,
		            ),
		            h(
		              'button',
		              { type: 'button', className: 'dsh-nv-fchip', onClick: () => setN(toDraft) },
		              ZH ? `用 ${toDraft} 步` : `Set ${toDraft}`,
		            ),
		          )
		        : null,
		      h(
		        'div',
		        { className: 'dsh-nv-kv' },
		        !toDraft
		          ? ZH
		            ? '这本书已经没有缺口了。'
		            : 'Nothing left to fill.'
		          : writingSteps > 0
		            ? ZH
		              ? `其中 ${writingSteps} 步用来写正文，按章均 ${words(avg)} 字算约 ${words(writingSteps * avg)} 字${pending ? `；这本书还有 ${pending} 章没写` : '；章卡都写完了'}`
		              : `About ${words(writingSteps * avg)} characters in ${writingSteps} drafting steps`
		            : ZH
		              ? '这几步都在补前置，还写不到正文。'
		              : 'All steps go to setup.',
		      ),
		      // 发到哪个对话。默认"接着这本书上次那个"，没有就"新建一个"——
		      // 新建的那个只用来跑这本书，不会占用你正在聊天的窗口。
		      h(
		        'div',
		        { className: 'dsh-nv-autorow' },
		        h('span', { className: 'dsh-nv-kv' }, ZH ? '发到' : 'Send to'),
		        h(
		          'select',
		          {
		            className: 'dsh-nv-sel',
		            value: sel,
		            onChange: (e) => set({ autoDialog: Object.assign({}, dlg, { sel: e.target.value }) }),
		          },
		          canCreate
		            ? h(
		                'option',
		                { value: '__new' },
		                ZH ? '新建一个（建在下面选的工作区里）' : 'New chat (created in the workspace below)',
		              )
		            : null,
		          // 具体对话：当前绑着的那个排最前，其次是上次开自动用的那个。
		          cands
		            .slice()
		            .sort((a, b) => {
		              const rank = (c) => (c.id === boundId ? 0 : c.id === prevId ? 1 : 2)
		              return rank(a) - rank(b)
		            })
		            .map((c) => {
		              const marks = []
		              if (c.id === boundId) marks.push(ZH ? '当前' : 'current')
		              else if (c.id === prevId) marks.push(ZH ? '上次用的' : 'last')
		              const tail = marks.length ? `　[${marks.join(' · ')}]` : ''
		              return h('option', { key: c.id, value: c.id }, `${candLabel(c)}${tail}`)
		            }),
		        ),
		      ),
		      // 上次为什么停——不显示出来，用户只会看到"点了没反应"。
		      s.auto && s.auto.lastError
		        ? h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h('span', null, `${ZH ? '上次停下：' : 'Last stop: '}${s.auto.lastError}`),
		          )
		        : null,
		      // 现在到底在动没动。开关亮着、步数不动时，只有这一行能说清是"排队没被接走"
		      // 还是"模型还在写"还是"其实已经停了"。
		      // idle 后面那半句是刻意的：idle 说的是"该动但没动"，而紧跟着的租约行说的是
		      // "没动是因为别人在推"——两行都在，才分得清"卡住了"和"轮不到"。
		      s.auto && s.auto.enabled && s.auto.phase
		        ? h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h(
		              'span',
		              null,
		              `${ZH ? '现在：' : 'Now: '}${
		                { paused: ZH ? '已暂停' : 'paused', queued: ZH ? '排队中（等它接走）' : 'queued', running: ZH ? '执行中（模型在写）' : 'running', idle: ZH ? '空转（该动但没动，在等下一轮唤醒）' : 'idle (should be moving, waiting for the next wake-up)' }[s.auto.phase] || s.auto.phase
		              }${
		                s.auto.runtime && s.auto.runtime.queuedFor > 3000
		                  ? `　⚠ ${ZH ? '这条指令已排' : 'queued'} ${Math.round(s.auto.runtime.queuedFor / 1000)}s ${ZH ? '还没被接走' : ''}`
		                  : ''
		              }${s.auto.runtime && s.auto.runtime.lastEvent ? `　${ZH ? '最近事件' : 'last event'} \`${s.auto.runtime.lastEvent}\`` : ''}`,
		            ),
		          )
		        : null,
		      // 租约：这本书现在到底是谁在推。这一行必须是**看得见**的，不能只塞进顶栏那个开关的
		      // title——手机上没法悬停。而"开关亮着、字一个不出"里最难自查的那一类
		      // （另一个窗口正拿着这本书），只有这一行能把话说清楚。
		      // 没有租约文件时（绝大多数书）leaseNotes 返回空数组，一个字都不加。
		      leaseNotes(s.auto).map((row, i) =>
		        h(
		          'div',
		          { key: 'lease-' + i, className: 'dsh-nv-autonote', 'data-tone': row.tone },
		          h('span', null, row.text),
		        ),
		      ),
		      // 运行态写不进磁盘 = 重启之后这个开关会当没开过。必须说出来。
		      s.auto && s.auto.writeError
		        ? h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h('span', null, `${ZH ? '⚠ 自动状态写不进磁盘：' : 'Cannot save auto state: '}${s.auto.writeError}`),
		          )
		        : null,
		      // 新对话没挂到工作区 = 侧栏看不见。这个原因必须摆在明面上。
		      s.auto && s.auto.attachError
		        ? h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h('span', null, `${ZH ? '没挂到工作区（侧栏看不见）：' : 'Not attached to workspace: '}${s.auto.attachError}`),
		          )
		        : null,
		      // 只在"新建一个"时问工作区：这是决定它会不会出现在你当前侧栏里的东西。
		      sel === '__new'
		        ? h(
		            'div',
		            { className: 'dsh-nv-autorow' },
		            h('span', { className: 'dsh-nv-kv' }, ZH ? '工作区' : 'Workspace'),
		            h(
		              'select',
		              { className: 'dsh-nv-sel', value: cwdValue, onChange: (e) => setCwd(e.target.value) },
		              cwdValue ? null : h('option', { value: '' }, ZH ? '（选一个工作区）' : '(pick a workspace)'),
		              wsList.length
		                ? wsList.map((w) => h('option', { key: w.path, value: w.path }, wsLabel(w)))
		                : h('option', { value: cwdValue }, cwdValue || (ZH ? '（没有可选的工作区）' : '(none)')),
		              wsList.some((w) => w.path === cwdValue) || !cwdValue ? null : h('option', { value: cwdValue }, cwdValue),
		            ),
		          )
		        : null,
		      sel === '__new'
		        ? h(
		            'div',
		            { className: 'dsh-nv-autorow' },
		            h('span', { className: 'dsh-nv-kv' }, ZH ? '或手填' : 'or type'),
		            h('input', {
		              className: 'dsh-nv-num',
		              style: { width: '100%', flex: 1, minWidth: 0, textAlign: 'left' },
		              list: 'dsh-nv-wslist',
		              value: cwdValue,
		              spellCheck: false,
		              placeholder: 'E:\\小说',
		              onChange: (e) => setCwd(e.target.value),
		            }),
		            h('datalist', { id: 'dsh-nv-wslist' }, wsList.map((w) => h('option', { key: w.path, value: w.path }))),
		          )
		        : null,
		      sel === '__new'
		        ? h(
		            'div',
		            { className: 'dsh-nv-kv' },
		            ZH
		              ? '选你截图里那一栏的工作区（比如「小说」），新对话就建在它下面；选错目录，它会落到另一个分组。'
		              : 'Pick the workspace (e.g. “小说”); the new chat is created under it.',
		          )
		        : null,
		      hasTarget
		        ? null
		        : h(
		            'div',
		            { className: 'dsh-nv-autonote' },
		            h('span', null, ZH ? '先选一个对话——自动推进会一直往那个对话发消息。' : 'Pick a chat first.'),
		          ),
		      h(
		        'div',
		        { className: 'dsh-nv-modalfoot' },
		        h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => set({ autoDialog: null }) }, TEXT.cancel),
		        h(
		          'button',
		          { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', disabled: !hasTarget, onClick: () => startAutoWith(n, sel, cwdValue) },
		          ZH ? '开始' : 'Start',
		        ),
		      ),
		      h(
		        'div',
		        { className: 'dsh-nv-kv', style: { marginTop: 6 } },
		        ZH
		          ? '默认沿用这本书现在绑着的那个对话。想换就选上面另一项；「新建一个」在侧栏里看不到，只用来后台跑——进度和正文都在面板里看。'
		          : 'Defaults to the chat this book is bound to. “New” runs in the background and never shows up in the sidebar.',
		      ),
		    ),
		  )
		}

		/**
		 * "新建一本书"的弹框。
		 *
		 * 只问五件事：书名、题材、一句话前提、全书目标字数、每章字数。
		 * 其余（视角、文风、禁忌、模型分工）留空——那些是写到一半才想明白的东西，
		 * 开书时逼人填只会让人随便填。想补用 novel_bible，或者让自动推进自己定。
		 */
		function NewBookDialog() {
		  const s = useStore()
		  const dlg = s.newBook
		  const titleRef = useRef(null)
		  const open = Boolean(dlg)
		  useEffect(() => {
		    if (open && titleRef.current) titleRef.current.focus()
		  }, [open])
		  if (!dlg) return null
		  const setF = (patch) => set({ newBook: Object.assign({}, dlg, patch) })
		  const field = (label, key, props) =>
		    h(
		      'label',
		      { className: 'dsh-nv-fieldrow' },
		      h('span', null, label),
		      h(
		        'input',
		        Object.assign(
		          { value: dlg[key] || '', spellCheck: false, onChange: (e) => setF({ [key]: e.target.value }) },
		          props || {},
		        ),
		      ),
		    )
		  const chapters = Math.round(
		    (Number(dlg.targetWords) || 800000) / Math.max(2000, Number(dlg.chapterWords) || 2100),
		  )
		  return h(
		    'div',
		    { className: 'dsh-nv-modal', onClick: () => set({ newBook: null }) },
		    h(
		      'div',
		      {
		        className: 'dsh-nv-modalbox dsh-nv-newbook',
		        onClick: (e) => e.stopPropagation(),
		        onKeyDown: (e) => {
		          if (e.key === 'Enter') {
		            e.preventDefault()
		            submitNewBook()
		          } else if (e.key === 'Escape') {
		            e.preventDefault()
		            set({ newBook: null })
		          }
		        },
		      },
		      h(
		        'div',
		        { className: 'dsh-nv-modalhead' },
		        h('b', null, ZH ? '新建一本书' : 'New book'),
		        h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          ZH
		            ? '建完之后点顶栏的「自动」，它会从构想开始一步步补——人物、人设、世界、大纲、细纲、正文都有人管。'
		            : 'Then turn on Auto: it fills in concept, cast, world, outline, cards, then chapters.',
		        ),
		      ),
		      h(
		        'div',
		        { className: 'dsh-nv-newform' },
		        h(
		          'label',
		          { className: 'dsh-nv-fieldrow' },
		          h('span', null, ZH ? '书名' : 'Title'),
		          h('input', {
		            ref: titleRef,
		            value: dlg.title || '',
		            placeholder: ZH ? '必填' : 'required',
		            spellCheck: false,
		            onChange: (e) => setF({ title: e.target.value }),
		          }),
		        ),
		        field(ZH ? '题材' : 'Genre', 'genre', { placeholder: ZH ? '如 都市悬疑 / 仙侠 / 科幻' : 'optional' }),
		        field(ZH ? '一句话前提' : 'Premise', 'premise', {
		          placeholder: ZH ? '谁、想要什么、被什么挡住（可留空）' : 'optional',
		        }),
		        h(
		          'div',
		          { className: 'dsh-nv-newpair' },
		          field(ZH ? '全书目标字数' : 'Target words', 'targetWords', { type: 'number', min: 10000, step: 10000 }),
		          field(ZH ? '每章字数' : 'Per chapter', 'chapterWords', { type: 'number', min: 2000, step: 100 }),
		        ),
		      ),
		      h(
		        'div',
		        { className: 'dsh-nv-kv' },
		        ZH
		          ? `按这个配比大约 ${words(chapters)} 章。每章硬下限 2000 字，填更小会被抬上去。`
		          : `About ${chapters} chapters.`,
		      ),
		      h(
		        'div',
		        { className: 'dsh-nv-modalfoot' },
		        h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => set({ newBook: null }) }, TEXT.cancel),
		        h(
		          'button',
		          { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', disabled: s.busy, onClick: submitNewBook },
		          s.busy ? TEXT.saving : ZH ? '创建' : 'Create',
		        ),
		      ),
		    ),
		  )
		}

		function Progress() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return null
		  const sum = d.summary || {}
		  // 进度条是"这本书写了多少"的唯一一格，它必须说真话。
		  // `sum.words` 只是**卡上记着**多少字——正文被删/被改名之后它照样乐观（实测删掉一章
		  // 正文后，卡上 6,720、盘上 3,360，而进度条画的是 33.6%）。服务端现在同时给
		  // `wordsOnDisk`（盘上真有正文的那些卡）和 `missingCount`（缺了几章），
		  // 有缺口时就用盘上那一份，并把差多少单独标出来。
		  const missing = Number(sum.missingCount) || 0
		  const onDisk = Number(sum.wordsOnDisk)
		  const shown = missing > 0 && Number.isFinite(onDisk) ? onDisk : Number(sum.words) || 0
		  const pct = d.targetWords ? Math.min(100, (shown / d.targetWords) * 100) : 0
		  const cards = (d.chapters || []).filter((c) => c.status !== 'cut')
		  const finalCount = cards.filter((c) => c.status === 'final').length
		  const draftCount = cards.filter((c) => c.status === 'draft').length
		  const written = sum.chapters ? sum.chapters.written || 0 : 0
		  const overdue = (d.threads || []).filter((t) => t.status !== 'paid' && Number(t.dueBy) > 0 && Number(t.dueBy) < written).length
		  const missTitle = missing
		    ? [
		        ZH
		          ? `盘上少了 ${missing} 章的正文：${(sum.missingSample || []).map((n) => `第${n}章`).join('、')}`
		          : `${missing} chapter(s) have no text file: ${(sum.missingSample || []).map((n) => `ch ${n}`).join(', ')}`,
		        ZH
		          ? `卡上记着 ${words(Number(sum.words) || 0)} 字，盘上真有的是 ${words(shown)} 字`
		          : `cards claim ${words(Number(sum.words) || 0)}, the disk has ${words(shown)}`,
		        ZH ? '这是稿子丢了，不是还没写。先看 chapters/ 和 .history。' : 'The draft was lost, not left unwritten. Check chapters/ and .history.',
		      ].join('\n')
		    : undefined
		  return h(
		    'div',
		    { className: 'dsh-nv-kpis' },
		    h('span', { className: 'dsh-nv-kv' }, h('b', null, words(shown)), ` / ${words(d.targetWords)}`),
		    h('div', { className: 'dsh-nv-bar' }, h('i', { style: { width: `${pct.toFixed(1)}%` } })),
		    h('span', { className: 'dsh-nv-kpi' }, ZH ? '章' : 'ch', h('b', null, `${written}/${sum.chapters ? sum.chapters.total : 0}`)),
		    h('span', { className: 'dsh-nv-kpi', 'data-tone': 'ok' }, ZH ? '定稿' : 'final', h('b', null, String(finalCount))),
		    draftCount ? h('span', { className: 'dsh-nv-kpi', 'data-tone': 'warn' }, ZH ? '待修' : 'draft', h('b', null, String(draftCount))) : null,
		    // 缺章要单独占一格，不能只藏在进度条的数字里：数字变小说不出原因，用户会以为
		    // 是自己记错了。
		    missing
		      ? h(
		          'span',
		          { className: 'dsh-nv-kpi', 'data-tone': 'bad', title: missTitle },
		          ZH ? '正文缺失' : 'missing',
		          h('b', null, String(missing)),
		        )
		      : null,
		    overdue
		      ? h('span', { className: 'dsh-nv-kpi', 'data-tone': 'warn' }, ZH ? '伏笔逾期' : 'overdue', h('b', null, String(overdue)))
		      : h('span', { className: 'dsh-nv-kpi' }, ZH ? '伏笔' : 'threads', h('b', null, String(sum.threadsOpen))),
		    d.genre ? h('span', { className: 'dsh-nv-kpi' }, d.genre) : null,
		    // marginLeft:auto 把开关推到整行最右——总闸放在这里，扫一眼就能看到它在不在跑
		    h(AutoSwitch, null),
		  )
		}

		function EmptyState() {
		  return h(
		    'div',
		    { className: 'dsh-nv-empty' },
		    h('div', { style: { display: 'flex', justifyContent: 'center', marginBottom: 8, opacity: 0.5 } }, h(Icon, { name: 'book', size: 30 })),
		    h('div', null, TEXT.empty),
		    h('div', null, TEXT.emptyHint),
		    h(
		      'div',
		      { style: { marginTop: 14 } },
		      h('button', { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', onClick: openNewBook }, ZH ? '新建一本书' : 'New book'),
		    ),
		  )
		}

		const STATUS_FILTERS = ['all', 'planned', 'draft', 'revised', 'final']

		function arcTitleOf(detail, id) {
		  const arc = ((detail && detail.arcs) || []).find((a) => a.id === id)
		  return arc ? arc.title : ZH ? '未分卷' : 'No arc'
		}

		function ChapterRow(props) {
		  const s = useStore()
		  const card = props.card
		  const st = STATUS[card.status] || STATUS.planned
		  const pct = props.max ? Math.max(2, Math.min(100, ((card.words || 0) / props.max) * 100)) : 0
		  return h(
		    'div',
		    {
		      className: 'dsh-nv-row',
		      'data-active': s.cardNo === card.no ? 'true' : 'false',
		      onClick: () => set({ cardNo: card.no }),
		    },
		    h('div', { className: 'dsh-nv-no' }, `#${card.no}`),
		    h(
		      'div',
		      { className: 'dsh-nv-rowbody' },
		      h(
		        'div',
		        { className: 'dsh-nv-rowtitle' },
		        h('span', null, card.title),
		        h('span', { className: 'dsh-nv-chip', 'data-tone': st.tone }, st.label),
		        h('span', { className: 'dsh-nv-kv' }, card.words ? `${num(card.words)} ${TEXT.words}` : '—'),
		        card.knife ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn', title: ZH ? '发刀' : 'knife' }, ZH ? '刀' : 'knife') : null,
		        card.shuang ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'brand', title: ZH ? '爽点' : 'beat' }, ZH ? '爽' : 'beat') : null,
		        card.doc ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'idle', title: ZH ? '公文' : 'doc' }, ZH ? '公文' : 'doc') : null,
		      ),
		      h('div', { className: 'dsh-nv-rowsm' }, card.summary || card.goal || '—'),
		      h('div', { className: 'dsh-nv-mini' }, h('i', { style: { width: `${pct}%` } })),
		    ),
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-iconbtn',
		        title: TEXT.readBtn,
		        disabled: !card.words,
		        onClick: (e) => {
		          e.stopPropagation()
		          if (card.words) loadChapter(s.slug, card.no)
		        },
		      },
		      h(Icon, { name: 'list' }),
		    ),
		  )
		}

		function ChapterList() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const cards = (d.chapters || []).filter((c) => c.status !== 'cut')
		  if (!cards.length) {
		    return h('div', { className: 'dsh-nv-empty' }, ZH ? '还没有章卡。用 novel_outline 排前 8–10 章。' : 'No chapter cards yet.')
		  }
		  const q = String(s.q || '').trim()
		  const filt = s.statusFilter || 'all'
		  // 搜索要能当"翻书"用：一本书写到三百章之后，人找的是"那章里谁去了哪"，
		  // 只搜标题等于没搜。这里把章卡上人眼能读的字段全铺开（正文不进索引，那是 novel_search 的活）。
		  const hit = (c) => {
		    if (!q) return true
		    if (String(c.no) === q) return true
		    const hay = [
		      c.title,
		      c.summary,
		      c.goal,
		      c.conflict,
		      c.turn,
		      c.ending,
		      c.pov,
		      c.place,
		      c.time,
		      Array.isArray(c.characters) ? c.characters.join(' ') : '',
		      Array.isArray(c.threads) ? c.threads.join(' ') : '',
		      Array.isArray(c.scenes) ? c.scenes.join(' ') : '',
		    ]
		    for (const field of hay) {
		      if (field && String(field).includes(q)) return true
		    }
		    return false
		  }
		  const shown = cards.filter((c) => (filt === 'all' || c.status === filt) && hit(c))
		  const max = Math.max(1, ...cards.map((c) => c.words || 0))

		  const toolbar = h(
		    'div',
		    { className: 'dsh-nv-toolbar' },
		    h(
		      'label',
		      { className: 'dsh-nv-search' },
		      h(Icon, { name: 'search' }),
		      h('input', {
		        value: s.q || '',
		        placeholder: TEXT.search,
		        onChange: (e) => set({ q: e.target.value }),
		      }),
		      s.q
		        ? h(
		            'button',
		            { type: 'button', className: 'dsh-nv-iconbtn', title: ZH ? '清除' : 'Clear', onClick: () => set({ q: '' }) },
		            '✕',
		          )
		        : null,
		    ),
		    h(
		      'div',
		      { className: 'dsh-nv-fchips' },
		      STATUS_FILTERS.map((key) =>
		        h(
		          'button',
		          {
		            key,
		            type: 'button',
		            className: 'dsh-nv-fchip',
		            'data-on': filt === key ? 'true' : 'false',
		            onClick: () => set({ statusFilter: key }),
		          },
		          key === 'all' ? TEXT.filterAll : (STATUS[key] || {}).label || key,
		        ),
		      ),
		    ),
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-fchip',
		        'data-on': s.groupArc ? 'true' : 'false',
		        onClick: () => set({ groupArc: !s.groupArc }),
		      },
		      TEXT.groupArc,
		    ),
		  )

		  let body
		  if (!shown.length) {
		    body = h('div', { className: 'dsh-nv-empty' }, ZH ? '没有符合条件的章。' : 'No chapter matches.')
		  } else if (!s.groupArc) {
		    body = shown.map((card) => h(ChapterRow, { key: card.no, card, max }))
		  } else {
		    const groups = []
		    for (const card of shown) {
		      const key = card.arc || ''
		      let group = groups.find((g) => g.key === key)
		      if (!group) {
		        group = { key, items: [] }
		        groups.push(group)
		      }
		      group.items.push(card)
		    }
		    body = groups.map((group) => {
		      const done = group.items.filter((c) => c.status === 'final').length
		      const total = group.items.reduce((a, c) => a + (c.words || 0), 0)
		      return h(
		        'div',
		        { key: group.key || 'none' },
		        h(
		          'div',
		          { className: 'dsh-nv-grouph' },
		          h('span', null, arcTitleOf(d, group.key)),
		          h('span', null, `${done}/${group.items.length} ${ZH ? '定稿' : 'final'} · ${words(total)}`),
		          h('i'),
		        ),
		        group.items.map((card) => h(ChapterRow, { key: card.no, card, max })),
		      )
		    })
		  }

		  return h('div', null, toolbar, body)
		}

		function ContextBox(props) {
		  const s = useStore()
		  const chapter = props.chapter
		  // 认领要同时对上**书**和章：只比章号的话，预览 A 书第 5 章的请求在切到 B 之后才回来，
		  // B 书的第 5 章会显示成 A 的材料——而上下文包正是"这一章该遵守什么"，
		  // 拿错包写出来的东西会带着另一本书的设定。
		  const ctx = s.ctx && s.ctx.chapter === chapter && s.ctx.slug === s.slug ? s.ctx : null
		  const build = () => {
		    if (!s.slug) return
		    const at = s.slug
		    set({ ctxBusy: true })
		    api('/context', {
		      method: 'POST',
		      headers: { 'content-type': 'application/json' },
		      body: JSON.stringify({ slug: at, chapter }),
		    })
		      .then((body) => {
		        if (store.slug !== at) {
		          set({ ctxBusy: false })
		          return null
		        }
		        set({ ctx: Object.assign({}, body, { slug: at }), ctxBusy: false })
		        return body
		      })
		      .catch((error) => {
		        set({ ctxBusy: false })
		        toast(error.message || String(error))
		      })
		  }
		  return h(
		    'div',
		    { className: 'dsh-nv-sect' },
		    h(
		      'div',
		      { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
		      h('h4', { style: { margin: 0 } }, TEXT.ctxTitle),
		      h('div', { className: 'dsh-nv-spacer' }),
		      ctx
		        ? h(
		            'button',
		            { type: 'button', className: 'dsh-nv-iconbtn', title: TEXT.copied, onClick: () => copyText(ctx.text) },
		            h(Icon, { name: 'copy' }),
		          )
		        : null,
		      h('button', { type: 'button', className: 'dsh-nv-btn', disabled: s.ctxBusy, onClick: build }, s.ctxBusy ? TEXT.loading : TEXT.ctxBtn),
		    ),
		    ctx
		      ? h(
		          'div',
		          { className: 'dsh-nv-ctx' },
		          h(
		            'div',
		            { className: 'dsh-nv-ctxhead' },
		            `第${ctx.chapter}章 · ${num(ctx.words)} 字 · ${ZH ? '预算' : 'budget'} ${num(ctx.budget)} / ${ZH ? '用' : 'used'} ${num(ctx.used)}`,
		            h('div', { className: 'dsh-nv-spacer' }),
		            ctx.hasCard
		              ? h('span', null, ZH ? '章卡齐' : 'card ok')
		              : h('span', { style: { color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, ZH ? '章卡不全' : 'card thin'),
		          ),
		          h('pre', { className: 'dsh-nv-ctxpre' }, ctx.text),
		        )
		      : h('div', { className: 'dsh-nv-empty', style: { padding: '14px 10px' } }, TEXT.ctxEmpty),
		  )
		}

		function ChapterCard() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return null
		  const card = (d.chapters || []).find((c) => c.no === s.cardNo)
		  if (!card) return h('div', { className: 'dsh-nv-empty' }, ZH ? '这一章不在书里了。' : 'Card not found.')
		  const st = STATUS[card.status] || STATUS.planned
		  const threadTitle = (id) => {
		    const t = (d.threads || []).find((x) => x.id === id)
		    return t ? t.title : id
		  }
		  const fields = [
		    [ZH ? '目标' : 'Goal', card.goal],
		    [ZH ? '冲突' : 'Conflict', card.conflict],
		    [ZH ? '转折' : 'Turn', card.turn],
		    [ZH ? '章末钩子' : 'Hook', card.ending],
		    [ZH ? '视角' : 'POV', card.pov],
		    [ZH ? '地点' : 'Place', card.place],
		    [ZH ? '时间' : 'Time', card.time],
		  ].filter((row) => row[1])
		  return h(
		    'div',
		    null,
		    h(
		      'div',
		      { className: 'dsh-nv-toolbar' },
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => set({ cardNo: null }) }, `← ${TEXT.backList}`),
		      h('div', { className: 'dsh-nv-spacer' }),
		      card.words
		        ? h('button', { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', onClick: () => loadChapter(d.slug, card.no) }, TEXT.readBtn)
		        : null,
		      h(
		        'button',
		        { type: 'button', className: 'dsh-nv-btn', onClick: () => copyText(`${chapLabel(card.no)} ${card.title}`) },
		        ZH ? '复制章名' : 'Copy title',
		      ),
		    ),
		    h(
		      'div',
		      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 } },
		      h('h3', { style: { margin: '0 0 2px', fontSize: 15 } }, `${chapLabel(card.no)} ${card.title}`),
		      h('span', { className: 'dsh-nv-chip', 'data-tone': st.tone }, st.label),
		      h('span', { className: 'dsh-nv-kv' }, card.words ? `${num(card.words)} ${TEXT.words}` : ZH ? '还没写' : 'not written'),
		      h('span', { className: 'dsh-nv-kv' }, arcTitleOf(d, card.arc)),
		    ),
		    fields.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-cardgrid' },
		          fields.map((row) => h('div', { className: 'dsh-nv-field', key: row[0] }, h('b', null, row[0]), h('span', null, row[1]))),
		        )
		      : null,
		    card.summary
		      ? h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '摘要' : 'Summary'), h('div', { className: 'dsh-nv-field' }, h('span', null, card.summary)))
		      : null,
		    card.scenes && card.scenes.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? `必写场景（${card.scenes.length}）` : `Scenes (${card.scenes.length})`),
		          card.scenes.map((line, i) => h('div', { className: 'dsh-nv-item', key: i }, h('b', null, `${i + 1}. `), line)),
		        )
		      : null,
		    card.banned && card.banned.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '本章禁项' : 'Banned here'),
		          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } }, card.banned.map((b) => h('span', { key: b, className: 'dsh-nv-chip', 'data-tone': 'warn' }, b))),
		        )
		      : null,
		    card.characters && card.characters.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '在场人物' : 'Cast'),
		          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } }, card.characters.map((name) => h('span', { key: name, className: 'dsh-nv-chip' }, name))),
		        )
		      : null,
		    card.threads && card.threads.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '这一章要碰的线' : 'Threads'),
		          h(
		            'div',
		            { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
		            card.threads.map((id) => h('span', { key: id, className: 'dsh-nv-chip', 'data-tone': 'brand' }, threadTitle(id))),
		          ),
		        )
		      : null,
		    card.knife
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '发刀声明' : 'Knife'),
		          h(
		            'div',
		            { className: 'dsh-nv-field' },
		            h('span', null, card.knife.hope ? `${ZH ? '希望最后一手' : 'hope'}：${card.knife.hope}` : ''),
		            card.knife.blow ? `　${ZH ? '落点' : 'blow'}：${card.knife.blow}` : '',
		            card.knife.at != null ? `　${ZH ? '位置' : 'at'}：${card.knife.at}` : '',
		          ),
		        )
		      : null,
		    card.shuang
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '爽点声明' : 'Beat'),
		          h(
		            'div',
		            { className: 'dsh-nv-field' },
		            h('span', null, `${ZH ? '类型' : 'type'}：${card.shuang.type || '—'}　${ZH ? '落地' : 'act'}：${card.shuang.act || '—'}`),
		          ),
		        )
		      : null,
		    card.doc
		      ? h(
		          'div',
		          { className: 'dsh-nv-sect' },
		          h('h4', null, ZH ? '公文声明' : 'Document'),
		          h('div', { className: 'dsh-nv-field' }, h('span', null, `${card.doc.type || ''} · ${card.doc.title || ''}`)),
		        )
		      : null,
		    h(ContextBox, { chapter: card.no }),
		  )
		}

		/**
		 * 一章正文的"读到了没有"，来自 /chapter 的 textState（服务端的字段契约，五个值）：
		 *   ok          有正文
		 *   empty       **还没写**（卡上 planned、字数 0、也没有文件）——正常态，不是故障
		 *   blank       文件在，但里面是空的，而卡上记着字数
		 *   missing     卡上记着字数，磁盘上哪儿都找不到 → **稿子丢了**，不是没写
		 *   unreadable  文件在、内容读不到（被占用 / 权限 / 其实是个目录 / 卡上 file 指到书目录外面）
		 *
		 * 已知的"正常态"返回 ''，三种故障返回各自的值。
		 * **其余一切（字段缺失、五个值之外的新值）也返回 ''**：一律退回原来那句
		 * 「这一章还没有正文」。服务端改口径时最坏的结果是"少说了半句话"，而不是
		 * 阅读器整块崩掉、或者把一章正常的正文画成故障。
		 *
		 * 这条判断不能退化成"看 text 是不是空"：missing / blank / unreadable 三种情况下
		 * text 都是空串，而 words 照旧是卡上的数——"2,100 字 + 空正文"这个组合本身
		 * 就是要靠 textState 解释的。
		 */
		function textStateOf(card) {
		  const state = String((card && card.textState) || '')
		  if (state === 'ok' || state === 'empty') return ''
		  return state === 'missing' || state === 'blank' || state === 'unreadable' ? state : ''
		}

		/**
		 * 正文区什么都读不到时，画哪一句话。
		 *
		 * 以前四种情况都画成「这一章还没有正文」，而标题下面同时写着「2,100 字 · 草稿」——
		 * 一章两千多字却没有正文，最合理的解释是"面板显示坏了"，于是人会去查面板，
		 * 而不是去 chapters/ 和 .history 里找那份丢掉的稿子。这是同一句话盖住三件不同的事。
		 *
		 * 所以：三种故障各给一句自己的话 + 下一步该去哪儿；ok / empty / 字段缺失 /
		 * 认不出来的值都走老路（「这一章还没有正文」）——empty 本来就是"还没写"。
		 */
		function emptyChapterBody(card) {
		  const state = textStateOf(card)
		  if (!state) return h('div', { className: 'dsh-nv-empty' }, ZH ? '这一章还没有正文。' : 'No text yet.')
		  const n = Number(card && card.words) || 0
		  // 卡上记着多少字是这一整句话的重心：0 字时说"卡上记着 0 字"是废话，不如不说。
		  const said = n > 0 ? (ZH ? `卡上记着 ${num(n)} 字` : `the card records ${num(n)} words`) : ''
		  const head =
		    state === 'missing'
		      ? ZH
		        ? '稿子丢了（卡上有字数）'
		        : 'Draft lost (the card has words)'
		      : state === 'blank'
		        ? ZH
		          ? '文件在，里面是空的'
		          : 'File is empty'
		        : ZH
		          ? '文件在，但读不出来'
		          : 'File unreadable'
		  const body =
		    state === 'missing'
		      ? ZH
		        ? `这一章的正文文件不在了。${said ? said + '——' : ''}不是没写，是文件丢了或被改名了。先看 chapters/ 和 .history。`
		        : `This chapter's text file is gone${said ? ` — ${said}` : ''}. It was not left unwritten: the file was deleted or renamed. Check chapters/ and .history.`
		      : state === 'blank'
		        ? ZH
		          ? `这一章的正文文件在，但里面是空的。${said ? said + '——' : ''}多半是写盘写坏了，或者内容被清空过。.history 里可能还有上一版。`
		          : `The text file exists but is empty${said ? ` — ${said}` : ''}. The write probably went bad, or the content was wiped. .history may still hold the previous version.`
		        : ZH
		          ? '这一章的正文文件在，但读不出来（被别的程序占着、权限不对、它其实是个目录，或者卡片上记的路径指到了书目录外面）。下面那行是服务端的原因，按它去找；这一章不是空的。'
		          : "The text file exists but cannot be read (locked by another program, wrong permissions, it is actually a directory, or the card's path points outside the book folder). The line below is the server's reason — work from it; this chapter is not blank."
		  // textIssue 是服务端的原话（store 的 why，中文、带路径和错误码）。
		  // 原样放在下面当证据：上面是人话，下面是"到底是哪个文件、什么错"。
		  const issue = String((card && card.textIssue) || '')
		  return h(
		    'div',
		    { className: 'dsh-nv-textmiss', 'data-state': state },
		    h('div', { className: 'dsh-nv-textmiss-h' }, head),
		    h('div', { className: 'dsh-nv-textmiss-b' }, body),
		    issue ? h('div', { className: 'dsh-nv-textmiss-raw' }, issue) : null,
		    h(
		      'div',
		      { className: 'dsh-nv-textmiss-foot' },
		      // 话说"先看 chapters/ 和 .history"，就得把门打开在手下——
		      // 让用户自己去找书目录，等于把这句话变成一句正确的废话。
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => reveal('book') }, TEXT.openDir),
		    ),
		  )
		}

		function Reader() {
		  const s = useStore()
		  const c = s.chapter
		  if (!c) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const paras = String(c.text || '')
		    .split(/\n{2,}/)
		    .map((p) => p.trim())
		    .filter(Boolean)
		  return h(
		    'div',
		    { className: 'dsh-nv-reader' },
		    h('h3', null, `${chapLabel(c.no)} ${c.title}`),
		    h(
		      'div',
		      { className: 'dsh-nv-rmeta' },
		      `${num(c.words)} ${TEXT.words} · ${(STATUS[c.status] || STATUS.planned).label}`,
		      c.summary ? ` · ${c.summary.slice(0, 60)}${c.summary.length > 60 ? '…' : ''}` : '',
		      // 这一行原样写着「2,100 字 · 草稿」，正下方却是"没有正文"——两句话放在一起就是
		      // "面板坏了"。所以在元信息里也钉一个异常标记，让两处说的是同一件事。
		      textStateOf(c)
		        ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn', style: { marginLeft: 6 } }, ZH ? '正文文件异常' : 'text file problem')
		        : null,
		    ),
		    paras.length ? paras.map((p, i) => h('p', { key: i }, p)) : emptyChapterBody(c),
		    h(
		      'div',
		      { style: { display: 'flex', gap: 8, marginTop: 18 } },
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-btn',
		          disabled: !c.prev,
		          onClick: () => c.prev && loadChapter(s.slug, c.prev),
		        },
		        `← ${TEXT.prev}`,
		      ),
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-btn',
		          disabled: !c.next,
		          onClick: () => c.next && loadChapter(s.slug, c.next),
		        },
		        `${TEXT.next} →`,
		      ),
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-btn',
		          style: { marginLeft: 'auto' },
		          onClick: () => set({ readerNo: null, cardNo: c.no }),
		        },
		        `${TEXT.cardTitle} / ${ZH ? '上下文' : 'context'}`,
		      ),
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-btn',
		          onClick: () => copyText(`《${s.detail ? s.detail.title : ''}》${chapLabel(c.no)} ${c.title}`),
		        },
		        ZH ? '复制章名' : 'Copy title',
		      ),
		    ),
		  )
		}

		function OutlineTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const arcs = d.arcs || []
		  const cards = (d.chapters || []).filter((c) => c.status !== 'cut')
		  const planned = arcs.reduce((n, a) => n + (a.expectedChapters || 0), 0)
		  const plannedWords = arcs.reduce((n, a) => n + (a.targetWords || 0), 0)

		  const head = h(
		    'div',
		    { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 } },
		    h(
		      'span',
		      { className: 'dsh-nv-kv' },
		      ZH
		        ? `${arcs.length} 卷 · 计划 ${planned || '?'} 章${plannedWords ? ` / ${words(plannedWords)}` : ''} · 已写 ${d.summary.chapters.written} 章`
		        : `${arcs.length} arc${arcs.length === 1 ? '' : 's'} · planned ${planned || '?'} ch${plannedWords ? ` / ${words(plannedWords)}` : ''} · written ${d.summary.chapters.written} ch`,
		    ),
		    h('div', { className: 'dsh-nv-spacer' }),
		    h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => openEditor('outline') }, TEXT.edit),
		  )

		  const rd = d.readiness
		  const gate = rd
		    ? h(
		        'div',
		        { className: 'dsh-nv-meta', style: { padding: '0 0 10px', borderBottom: 'none' } },
		        h('span', { className: 'dsh-nv-kv' }, `${ZH ? '开书清单' : 'Start-up checklist'} ${rd.done}/${rd.total}`),
		        h(
		          'div',
		          { className: 'dsh-nv-bar' },
		          h('i', {
		            style: {
		              width: `${Math.min(100, Math.round((rd.outlineWords / Math.max(1, rd.requiredOutlineWords)) * 100))}%`,
		            },
		          }),
		        ),
		        h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          ZH
		            ? `大纲 ${words(rd.outlineWords)} / ${words(rd.requiredOutlineWords)}（要求 ${Math.round(rd.ratio * 100)}%）`
		            : `Outline ${words(rd.outlineWords)} / ${words(rd.requiredOutlineWords)} (needs ${Math.round(rd.ratio * 100)}%)`,
		        ),
		        rd.ready
		          ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'ok' }, ZH ? '齐了' : 'Ready')
		          : h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn' }, ZH ? `还差 ${rd.total - rd.done} 项` : `${rd.total - rd.done} to go`),
		      )
		    : null

		  const cardBlock = (card) => {
		    const st = STATUS[card.status] || STATUS.planned
		    return h(
		      'div',
		      { className: 'dsh-nv-card', key: `c${card.no}` },
		      h(
		        'h5',
		        null,
		        `${chapLabel(card.no)} ${card.title}`,
		        ' ',
		        h('span', { className: 'dsh-nv-chip', 'data-tone': st.tone }, st.label),
		        card.words ? h('span', { className: 'dsh-nv-kv', style: { marginLeft: 6 } }, `${num(card.words)} ${TEXT.words}`) : null,
		      ),
		      card.goal ? h('p', null, `${ZH ? '目标' : 'Goal'}：${card.goal}`) : null,
		      card.conflict ? h('p', null, `${ZH ? '冲突' : 'Conflict'}：${card.conflict}`) : null,
		      card.turn ? h('p', null, `${ZH ? '转折' : 'Turn'}：${card.turn}`) : null,
		      card.ending ? h('p', null, `${ZH ? '钩子' : 'Hook'}：${card.ending}`) : null,
		      (card.characters && card.characters.length) || (card.threads && card.threads.length)
		        ? h(
		            'p',
		            null,
		            [
		              card.characters && card.characters.length ? `${ZH ? '在场' : 'Present'}：${card.characters.join('、')}` : '',
		              card.threads && card.threads.length ? `${ZH ? '线' : 'Threads'}：${card.threads.join('、')}` : '',
		            ]
		              .filter(Boolean)
		              .join(' · '),
		          )
		        : null,
		    )
		  }

		  const sections = []
		  for (const arc of arcs) {
		    const own = cards.filter((c) => c.arc === arc.id).sort((a, b) => a.no - b.no)
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect', key: arc.id },
		        h(
		          'h4',
		          null,
		          arc.title,
		          h(
		            'span',
		            { style: { fontWeight: 400, marginLeft: 8, color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
		            ZH
		              ? `计划 ${arc.expectedChapters || '?'} 章${arc.targetWords ? ` / ${words(arc.targetWords)}` : ''} · ${arc.status === 'done' ? '完结' : arc.status === 'planned' ? '计划' : '进行'}`
		              : `planned ${arc.expectedChapters || '?'} ch${arc.targetWords ? ` / ${words(arc.targetWords)}` : ''} · ${arc.status === 'done' ? 'done' : arc.status === 'planned' ? 'planned' : 'active'}`,
		          ),
		        ),
		        arc.goal ? h('p', { className: 'dsh-nv-kv' }, `${ZH ? '卷目标' : 'Arc goal'}：${arc.goal}`) : null,
		        arc.beats && arc.beats.length ? h('p', { className: 'dsh-nv-kv' }, `${ZH ? '节拍' : 'Beats'}：${arc.beats.join(' / ')}`) : null,
		        arc.summary ? h('p', { className: 'dsh-nv-kv' }, `${ZH ? '卷摘要' : 'Arc summary'}：${arc.summary}`) : null,
		        own.length ? own.map(cardBlock) : h('div', { className: 'dsh-nv-kv', style: { marginTop: 6 } }, ZH ? '还没有章卡' : 'No cards yet'),
		      ),
		    )
		  }
		  const loose = cards.filter((c) => !c.arc || !arcs.some((a) => a.id === c.arc))
		  if (loose.length) {
		    sections.push(
		      h('div', { className: 'dsh-nv-sect', key: 'loose' }, h('h4', null, ZH ? '未分卷' : 'No arc'), loose.map(cardBlock)),
		    )
		  }

		  return h(
		    'div',
		    null,
		    gate,
		    head,
		    sections.length
		      ? sections
		      : h(
		          'div',
		          { className: 'dsh-nv-empty' },
		          ZH ? '还没有卷。点「编辑」直接写，或者用 novel_outline。' : 'No arcs yet. Click Edit to write them, or use novel_outline.',
		        ),
		  )
		}

		function EditorModal() {
		  const s = useStore()
		  const ed = s.editor
		  if (!ed) return null
		  return h(
		    'div',
		    { className: 'dsh-nv-modal' },
		    h(
		      'div',
		      { className: 'dsh-nv-modalbox' },
		      h(
		        'div',
		        { className: 'dsh-nv-modalhead' },
		        h('b', null, ed.title),
		        h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          ed.kind === 'world'
		            ? '[分类][未揭示] 主题：规则 —— 一行一条'
		            : '# 卷标题 / ## 章号 章名 / 键：值（目标 冲突 转折 钩子 视角 地点 时间 在场 线 状态 节拍 摘要 计划章数 计划字数）',
		        ),
		      ),
		      h('textarea', {
		        className: 'dsh-nv-ta',
		        value: ed.text,
		        spellCheck: false,
		        onChange: (e) => set({ editor: Object.assign({}, ed, { text: e.target.value, errors: [] }) }),
		      }),
		      ed.errors && ed.errors.length
		        ? h('div', { className: 'dsh-nv-errs' }, ed.errors.slice(0, 8).map((line, i) => h('div', { key: i }, line)))
		        : null,
		      h(
		        'div',
		        { className: 'dsh-nv-modalfoot' },
		        h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => set({ editor: null }) }, TEXT.cancel),
		        h(
		          'button',
		          { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', disabled: ed.busy, onClick: saveEditor },
		          ed.busy ? TEXT.saving : TEXT.save,
		        ),
		      ),
		    ),
		  )
		}

		function BibleTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const chars = d.characters || []
		  const relations = d.relations || []
		  const concept = d.concept || {}
		  const threads = d.threads || []
		  const world = d.world || []
		  const facts = (d.facts || []).slice(-20).reverse()
		  const sect = (title, children, emptyText, options) => {
		    const action = options && options.action
		    const head = action
		      ? h(
		          'div',
		          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
		          h('h4', { style: { margin: 0 } }, title),
		          h('div', { style: { flex: 1 } }),
		          action,
		        )
		      : h('h4', null, title)
		    return h(
		      'div',
		      { className: 'dsh-nv-sect' },
		      head,
		      children && children.length ? children : h('div', { className: 'dsh-nv-kv' }, emptyText),
		    )
		  }
		  return h(
		    'div',
		    null,
		    sect(
		      ZH ? '构想' : 'Concept',
		      concept.logline || concept.mainArc || (concept.sellingPoints && concept.sellingPoints.length)
		        ? [
		            concept.logline ? h('div', { className: 'dsh-nv-item', key: 'logline' }, h('b', null, ZH ? '一句话' : 'Logline'), '：', concept.logline) : null,
		            concept.sellingPoints && concept.sellingPoints.length
		              ? h('div', { className: 'dsh-nv-item', key: 'sp' }, h('b', null, ZH ? '卖点' : 'Hooks'), '：', concept.sellingPoints.join('；'))
		              : null,
		            concept.mainArc ? h('div', { className: 'dsh-nv-item', key: 'arc' }, h('b', null, ZH ? '主线' : 'Main arc'), '：', concept.mainArc) : null,
		            concept.ending ? h('div', { className: 'dsh-nv-item', key: 'end' }, h('b', null, ZH ? '结局' : 'Ending'), '：', concept.ending) : null,
		          ].filter(Boolean)
		        : null,
		      ZH ? '还没写构想（一句话 + 主线走向）。' : 'No concept yet.',
		    ),
		    sect(
		      `${ZH ? '人物' : 'Characters'} (${chars.length})`,
		      chars.map((c) =>
		        h(
		          'div',
		          { className: 'dsh-nv-card', key: c.id || c.name },
		          h(
		            'div',
		            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
		            h('h5', { style: { margin: 0 } }, `${c.name}${c.role ? ` · ${c.role}` : ''}`),
		            h('div', { style: { flex: 1 } }),
		            h(
		              'button',
		              {
		                type: 'button',
		                className: 'dsh-nv-btn',
		                title: ZH ? '复制整张人设卡' : 'Copy character card',
		                onClick: () => copyText(characterCardText(c)),
		              },
		              ZH ? '复制人设卡' : 'Copy card',
		            ),
		          ),
		          c.voice ? h('p', null, `${ZH ? '声音' : 'Voice'}：${c.voice}`) : null,
		          speechRows(c).map((row, i) => h('p', { key: `sp${i}`, className: 'dsh-nv-kv' }, row)),
		          c.tic ? h('p', null, `${ZH ? '习惯' : 'Tic'}：${c.tic}`) : null,
		          c.want || c.fear
		            ? h('p', null, ZH ? `想要 ${c.want || '—'} ｜ 怕 ${c.fear || '—'}` : `wants ${c.want || '—'} ｜ fears ${c.fear || '—'}`)
		            : null,
		          c.knows && c.knows.length ? h('p', null, `${ZH ? '知情' : 'Knows'}：${c.knows.join('；')}`) : null,
		          c.lastChapter ? h('p', null, ZH ? `上次出场：第${c.lastChapter}章` : `last seen: ${chapLabel(c.lastChapter)}`) : null,
		        ),
		      ),
		      ZH ? '还没有人物。' : 'No characters.',
		    ),
		    sect(
		      `${ZH ? '人物关系' : 'Relations'} (${relations.length})`,
		      relations.map((r) =>
		        h(
		          'div',
		          { className: 'dsh-nv-item', key: r.id || `${r.a}-${r.b}` },
		          h('b', null, `${r.a} — ${r.b}`),
		          '：',
		          r.kind || (ZH ? '关系' : 'relation'),
		          r.note ? h('div', { className: 'm' }, r.note) : null,
		        ),
		      ),
		      ZH ? '还没有关系。每个人物至少连一条——关系是冲突的来源。' : 'No relations yet.',
		    ),
		    sect(
		      `${ZH ? '伏笔 / 线索' : 'Threads'} (${threads.filter((t) => t.status === 'open').length}/${threads.length})`,
		      threads.map((t) =>
		        h(
		          'div',
		          { className: 'dsh-nv-item', key: t.id || t.title },
		          h('b', null, t.title),
		          ' ',
		          h(
		            'span',
		            { className: 'dsh-nv-chip', 'data-tone': t.status === 'open' ? 'warn' : 'ok' },
		            t.status === 'open' ? (ZH ? '待回收' : 'open') : t.status === 'paid' ? (ZH ? '已回收' : 'paid') : ZH ? '已放弃' : 'dropped',
		          ),
		          h(
		            'div',
		            { className: 'm' },
		            [
		              t.id,
		              t.plantedAt ? (ZH ? `第${t.plantedAt}章埋` : `planted ch ${t.plantedAt}`) : '',
		              t.dueBy ? (ZH ? `第${t.dueBy}章前收` : `due ch ${t.dueBy}`) : '',
		              t.note || '',
		            ]
		              .filter(Boolean)
		              .join(' · '),
		          ),
		        ),
		      ),
		      ZH ? '还没有埋线。' : 'No threads.',
		    ),
		    sect(
		      `${ZH ? '世界' : 'World'} (${world.length})`,
		      world.map((w) =>
		        h(
		          'div',
		          { className: 'dsh-nv-item', key: w.id || w.topic },
		          h('b', null, w.topic),
		          h('span', { className: 'dsh-nv-chip', 'data-tone': 'idle', style: { marginLeft: 6 } }, w.category || (ZH ? '体系' : 'system')),
		          w.revealed === false
		            ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn', style: { marginLeft: 4 } }, ZH ? '未揭示' : 'hidden')
		            : null,
		          h('div', { className: 'm' }, w.rule),
		        ),
		      ),
		      ZH ? '还没有世界规则。' : 'No world rules.',
		      { action: h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => openEditor('world') }, TEXT.edit) },
		    ),
		    sect(
		      `${ZH ? '既成事实（最近）' : 'Facts'} (${facts.length})`,
		      facts.map((f) =>
		        h(
		          'div',
		          { className: 'dsh-nv-item', key: f.id || f.text },
		          f.at ? h('span', { className: 'dsh-nv-kv' }, ZH ? `[第${f.at}章] ` : `[ch ${f.at}] `) : null,
		          f.text,
		        ),
		      ),
		      ZH ? '还没有事实记录。' : 'No facts.',
		    ),
		  )
		}

		function ThreadsTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const threads = d.threads || []
		  const open = threads.filter((t) => t.status === 'open')
		  const paid = threads.filter((t) => t.status === 'paid')
		  const written = (d.chapters || []).filter((c) => c.words > 0 && c.status !== 'cut')
		  const current = written.length ? written[written.length - 1].no : 0
		  const overdue = open.filter((t) => t.dueBy && t.dueBy < current)

		  const head = h(
		    'div',
		    { className: 'dsh-nv-meta', style: { padding: '0 0 10px', borderBottom: 'none' } },
		    h('span', { className: 'dsh-nv-kv' }, `${ZH ? '未回收' : 'open'} ${open.length}`),
		    h('span', { className: 'dsh-nv-kv' }, `${ZH ? '已回收' : 'paid'} ${paid.length}`),
		    overdue.length ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn' }, `${ZH ? '逾期' : 'overdue'} ${overdue.length}`) : null,
		    h('div', { className: 'dsh-nv-spacer' }),
		    h('span', { className: 'dsh-nv-kv' }, ZH ? `当前第 ${current} 章` : `at chapter ${current}`),
		  )

		  const row = (t) => {
		    const isOverdue = t.dueBy && t.dueBy < current
		    const meta = (
		      ZH
		        ? [
		            t.plantedAt ? `第${t.plantedAt}章埋` : '埋设章未记',
		            t.status === 'paid'
		              ? `第${t.payoffAt || '?'}章回收`
		              : t.dueBy
		                ? isOverdue
		                  ? `原定第${t.dueBy}章收 · 逾期 ${current - t.dueBy} 章`
		                  : `第${t.dueBy}章前收 · 剩 ${t.dueBy - current} 章`
		                : '无期限',
		            t.lastTouched ? `上次碰到第${t.lastTouched}章` : '',
		          ]
		        : [
		            t.plantedAt ? `planted ch ${t.plantedAt}` : 'planted chapter unrecorded',
		            t.status === 'paid'
		              ? `paid off ch ${t.payoffAt || '?'}`
		              : t.dueBy
		                ? isOverdue
		                  ? `due ch ${t.dueBy} · ${current - t.dueBy} ch overdue`
		                  : `due by ch ${t.dueBy} · ${t.dueBy - current} ch left`
		                : 'no deadline',
		            t.lastTouched ? `last touched ch ${t.lastTouched}` : '',
		          ]
		    ).filter(Boolean)
		    const note = t.note ? `${t.note.length > 90 ? `${t.note.slice(0, 90)}…` : t.note}` : ''
		    return h(
		      'div',
		      { className: 'dsh-nv-item', key: t.id || t.title },
		      h('b', null, t.title),
		      ' ',
		      h(
		        'span',
		        { className: 'dsh-nv-chip', 'data-tone': t.status === 'open' ? (isOverdue ? 'warn' : 'idle') : 'ok' },
		        t.status === 'open' ? (isOverdue ? (ZH ? '逾期' : 'overdue') : ZH ? '待回收' : 'open') : ZH ? '已回收' : 'paid',
		      ),
		      h('div', { className: 'm' }, meta.join(' · ')),
		      note ? h('div', { className: 'm', style: { opacity: 0.9 } }, note) : null,
		      t.payoff ? h('div', { className: 'm' }, `↳ ${t.payoff}`) : null,
		    )
		  }

		  if (!threads.length) {
		    return h(
		      'div',
		      null,
		      head,
		      h('div', { className: 'dsh-nv-empty' }, ZH ? '还没有埋线。写的时候用 novel_bible 加 threads（标题/埋设章/计划回收章）。' : 'No threads yet.'),
		    )
		  }

		  return h(
		    'div',
		    null,
		    head,
		    open.length ? h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '待回收（按到期排序）' : 'Open'), open.slice().sort((a, b) => (a.dueBy || 99999) - (b.dueBy || 99999) || (a.plantedAt || 0) - (b.plantedAt || 0)).map(row)) : null,
		    paid.length ? h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '已回收（填掉的坑）' : 'Paid'), paid.map(row)) : null,
		  )
		}

		/**
		 * 台账页。
		 * 为什么单开一页而不是塞进「设定」：设定是人设（不会变），台账是世界当前状态（每章都变）。
		 * 百万字写作里，前者看一次就够，后者每一章都要看一眼——放同一个页面里，
		 * 找"他这只手还能不能用"会被人物小传淹没。
		 */
		function LedgerTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const L = d.ledger || {}
		  const stats = L.stats || {}
		  const conflicts = L.conflicts || []
		  const states = L.states || []
		  const items = L.items || []
		  const timeline = L.timeline || []
		  const pending = L.pending || []
		  const finalMax = L.finalMax || 0
		  const current = L.current || 0

		  const head = h(
		    'div',
		    { className: 'dsh-nv-meta', style: { padding: '0 0 10px', borderBottom: 'none' } },
		    h('span', { className: 'dsh-nv-kv' }, `${ZH ? '角色状态' : 'states'} ${states.length}`),
		    h('span', { className: 'dsh-nv-kv' }, `${ZH ? '道具' : 'items'} ${items.length}`),
		    h('span', { className: 'dsh-nv-kv' }, `${ZH ? '时间锚' : 'timeline'} ${timeline.length}`),
		    pending.length ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn' }, `${ZH ? '隔离' : 'quarantine'} ${pending.length}`) : null,
		    conflicts.length ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn' }, `${ZH ? '冲突' : 'conflicts'} ${conflicts.length}`) : null,
		    h('div', { className: 'dsh-nv-spacer' }),
		    h('span', { className: 'dsh-nv-kv' }, ZH ? `定稿到第 ${finalMax} 章 · 当前第 ${current} 章` : `final ≤ ${finalMax} · at ${current}`),
		  )

		  const atOf = (e) => (e && e.at ? chapLabel(e.at) : ZH ? '章号未记' : 'chapter unknown')
		  const kindOf = (k) =>
		    ZH
		      ? k === 'knowledge'
		        ? '知情'
		        : k === 'relation'
		          ? '关系'
		          : k === 'item'
		            ? '物件'
		            : '状态'
		      : k === 'knowledge'
		        ? 'knowledge'
		        : k === 'relation'
		          ? 'relation'
		          : k === 'item'
		            ? 'item'
		            : 'state'

		  const sections = []

		  if (conflicts.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h(
		          'h4',
		          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
		          h('span', { style: { flex: 1 } }, ZH ? '冲突（能指到章和原文的）' : 'Conflicts'),
		          h(
		            'button',
		            {
		              type: 'button',
		              className: 'dsh-nv-iconbtn',
		              title: TEXT.copyAll,
		              onClick: () => copyText(conflictsToText(d.title, conflicts)),
		            },
		            h(Icon, { name: 'copy' }),
		          ),
		        ),
		        conflicts.map((c, i) =>
		          h(
		            'div',
		            { className: 'dsh-nv-find', key: `cf-${i}`, 'data-level': c.level },
		            h(
		              'h5',
		              null,
		              h('span', null, c.title),
		              h('span', { className: 'dsh-nv-chip', 'data-tone': c.level === 'bad' ? 'warn' : 'idle' }, String((c.items || []).length)),
		              h(
		                'button',
		                {
		                  type: 'button',
		                  className: 'dsh-nv-iconbtn',
		                  title: TEXT.copyOne,
		                  onClick: () => copyText(findingToText(c, 0)),
		                },
		                h(Icon, { name: 'copy' }),
		              ),
		            ),
		            c.detail ? h('p', null, c.detail) : null,
		            c.items && c.items.length ? h('ul', null, c.items.slice(0, 6).map((x, j) => h('li', { key: j }, x))) : null,
		          ),
		        ),
		      ),
		    )
		  }

		  if (!states.length && !items.length && !timeline.length && !pending.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-empty' },
		        ZH
		          ? '还没有台账条目。第一章就用 novel_write 的 ledger 记三条：谁伤了、东西在谁手上、现在第几天。'
		          : 'No ledger entries yet.',
		      ),
		    )
		  }

		  if (states.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '角色状态（每人最新那条）' : 'States'),
		        states.map((st) => {
		          const latest = st.latest || {}
		          return h(
		            'div',
		            { className: 'dsh-nv-item', key: st.who },
		            h('b', null, st.who),
		            ' ',
		            h(
		              'span',
		              { className: 'dsh-nv-chip', 'data-tone': latest.committed ? 'ok' : 'warn' },
		              latest.committed ? ZH ? '入账' : 'committed' : ZH ? '隔离' : 'pending',
		            ),
		            h('div', { className: 'm' }, `${atOf(latest)} · ${kindOf(latest.kind)}：${latest.text || ''}`),
		            (st.entries || []).length > 1
		              ? h(
		                  'div',
		                  { className: 'm', style: { opacity: 0.82 } },
		                  (st.entries || [])
		                    .slice(1, 4)
		                    .map((e) => `${atOf(e)} ${e.text}`)
		                    .join(' ｜ '),
		                )
		              : null,
		          )
		        }),
		      ),
		    )
		  }

		  if (items.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '道具 / 设定（持有者链）' : 'Items'),
		        items.map((it) => {
		          const cur = it.current || {}
		          const chain = (it.chain || []).filter((x) => x.committed)
		          return h(
		            'div',
		            { className: 'dsh-nv-item', key: it.name },
		            h('b', null, it.name),
		            ' → ',
		            h('span', null, cur.holder || (ZH ? '无主' : 'none')),
		            ' ',
		            h(
		              'span',
		              { className: 'dsh-nv-chip', 'data-tone': cur.committed ? 'ok' : 'warn' },
		              cur.committed ? (ZH ? '入账' : 'ok') : ZH ? '隔离' : 'pending',
		            ),
		            cur.bounds ? h('div', { className: 'm' }, `${ZH ? '边界' : 'bounds'}：${cur.bounds}`) : null,
		            h('div', { className: 'm' }, chain.length ? chain.map((x) => `${atOf(x)}→${x.holder || '?'}`).join('，') : `${ZH ? '还没有已入账的持有记录' : 'no committed holder yet'}`),
		          )
		        }),
		      ),
		    )
		  }

		  if (timeline.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '时间线（连退多章回不到主线才算倒流；回叙不算）' : 'Timeline'),
		        timeline
		          .slice()
		          .reverse()
		          .slice(0, 14)
		          .map((t, i) =>
		            h(
		              'div',
		              { className: 'dsh-nv-item', key: `tl-${i}` },
		              h('b', null, atOf(t)),
		              ' ',
		              h('span', { className: 'dsh-nv-chip', 'data-tone': t.committed ? 'ok' : 'warn' }, t.order ? `order ${t.order}` : '—'),
		              h('div', { className: 'm' }, t.when || ''),
		            ),
		          ),
		      ),
		    )
		  } else {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '时间线' : 'Timeline'),
		        h(
		          'div',
		          { className: 'dsh-nv-kv' },
		          ZH
		            ? '还没有时间锚。每章记一条「第几天 + 什么时辰」，order 用第几天——跨章倒流和期限对不上全靠它。写闪回就把 order 写小、在 note 里标「回叙」，那样不会报倒流。'
		            : 'No timeline anchors yet.',
		        ),
		      ),
		    )
		  }

		  if (pending.length) {
		    sections.push(
		      h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '隔离区（未定稿，还不算既成事实）' : 'Quarantine'),
		        pending
		          .slice()
		          .reverse()
		          .slice(0, 16)
		          .map((p, i) =>
		            h(
		              'div',
		              { className: 'dsh-nv-item', key: `pd-${i}` },
		              h('b', null, atOf(p)),
		              ' ',
		              h('div', { className: 'm' }, p.text || (p.name ? `${p.name} → ${p.holder || '?'}` : p.when || '')),
		            ),
		          ),
		      ),
		    )
		  }

		  return h('div', null, head, sections)
		}

		let LEVEL_WORD = levelWordSet()

		// 三个级别用同一套词：审计页顶部的统计行和"复制全部问题"里的【】标签必须一致，
		// 以前两处各写一遍中文，改了上面忘了下面，导出里就是另一套说法。
		function levelWordSet() {
		  return { bad: ZH ? '必须处理' : 'must fix', warn: ZH ? '该处理' : 'should fix', info: ZH ? '看一眼' : 'glance' }
		}

		/**
		 * 把体检结果变成一段能直接贴出去的纯文本。
		 *
		 * 为什么要有这个按钮：体检发现的问题，最后总要落到"让谁去改"上——
		 * 贴给对话里的 agent、贴给另一个模型、或者自己存成待办。面板只显示不导出，
		 * 用户就得一条条手抄，抄的时候最容易漏掉"说明"那一行。
		 *
		 * 格式按"给模型看"设计：级别用中文字、条目用 - 、末尾一句明确的处理要求。
		 * 界面是英文时整段跟着变——贴给模型的指令中英混排最容易被误解成两个任务。
		 */
		function findingToText(f, index) {
		  const tag = LEVEL_WORD[f.level] || f.level || ''
		  const lines = [`${index ? `${index}. ` : ''}【${tag}】${f.title}`]
		  if (f.detail) lines.push(`${ZH ? '   说明：' : '   Note: '}${f.detail}`)
		  for (const item of f.items || []) lines.push(`   - ${item}`)
		  if (f.more) lines.push(ZH ? `   - …还有 ${f.more} 条` : `   - …and ${f.more} more`)
		  return lines.join('\n')
		}

		function auditToText(title, a) {
		  const lines = [
		    ZH
		      ? `《${title}》体检：${a.counts.bad} 项${LEVEL_WORD.bad} / ${a.counts.warn} 项${LEVEL_WORD.warn} / ${a.counts.info} 项${LEVEL_WORD.info}`
		      : `Audit of "${title}": ${a.counts.bad} ${LEVEL_WORD.bad} / ${a.counts.warn} ${LEVEL_WORD.warn} / ${a.counts.info} ${LEVEL_WORD.info}`,
		    '',
		  ]
		  a.findings.forEach((f, i) => {
		    lines.push(findingToText(f, i + 1))
		    lines.push('')
		  })
		  lines.push(
		    ZH
		      ? '—— 请逐条处理；要改正文的地方直接给出改后的段落，别只回一句"已修改"。'
		      : '—— Fix these one by one. Where the prose has to change, give the rewritten passage; do not just reply "fixed".',
		  )
		  return lines.join('\n')
		}

		function conflictsToText(title, conflicts) {
		  const lines = [
		    ZH ? `《${title}》台账冲突：${conflicts.length} 条` : `Ledger conflicts in "${title}": ${conflicts.length}`,
		    '',
		  ]
		  conflicts.forEach((c, i) => {
		    lines.push(findingToText(c, i + 1))
		    lines.push('')
		  })
		  lines.push(
		    ZH
		      ? '—— 请逐条核对：台账漏记的补台账，正文写错的改正文。不要改台账去迁就写错的正文。'
		      : '—— Check these one by one: add what the ledger missed, fix the prose that is wrong. Never edit the ledger to match bad prose.',
		  )
		  return lines.join('\n')
		}

		/**
		 * 五层偏差的文本版。
		 *
		 * 和"复制全部问题"分开：那份是**能查的**问题清单，这份是**查不了什么**的说明。
		 * 交给模型时两份都该给——只给前者，模型会以为把体检修干净就写好了。
		 */
		const QUOTA_LINES = [
		  '三个具体物：钱数、尺寸、牌子、地名、型号',
		  '一次错误判断：有人凭错的信息做了决定，这一章不纠正',
		  '一处不解释：人物做了个举动，不给原因',
		  '一次答非所问，或者一句没说完的话',
		  '一段八十个字以上、不推进情节的停留',
		]

		/** 五条配额的文案。做成函数是因为它要跟着界面语言走，而模块级数组不会自己变。 */
		function quotaLines() {
		  if (ZH) return QUOTA_LINES
		  return [
		    'three concrete things: an amount, a dimension, a brand, a place name, a model number',
		    'one wrong call: someone decides on bad information and this chapter does not correct it',
		    'one unexplained move: a character does something and the reason is withheld',
		    'one answer that misses the question, or one sentence left unfinished',
		    'one pause of eighty-plus characters that does not advance the plot',
		  ]
		}

		function flawsToText(title, flaws) {
		  const t = flaws.totals
		  const lines = [
		    ZH
		      ? `《${title}》五层偏差：${t.chapters} 章，${t.measured} 项检查命中 ${t.fired} 项；另有 ${t.unmeasurable} 条只能人工、${t.quota} 条已改成配额`
		      : `Five-layer drift in "${title}": ${t.chapters} chapters, ${t.fired} of ${t.measured} checks fired; ${t.unmeasurable} can only be judged by a human, ${t.quota} became quotas`,
		    '',
		  ]
		  for (const layer of flaws.layers) {
		    const stat = layer.score == null ? (ZH ? '无检测器' : 'no detector') : ZH ? `${layer.fired}/${layer.measured.length} 项命中` : `${layer.fired}/${layer.measured.length} fired`
		    lines.push(`${layer.no}${ZH ? '、' : '. '}${layer.label}${ZH ? '（' : ' ('}${stat}${ZH ? '）' : ')'}`)
		    for (const check of layer.measured) {
		      if (!check.rows.length) continue
		      lines.push(`  - ${ZH ? '能查' : 'checkable'}：${check.label} —— ${check.detail}`)
		      for (const item of check.items.slice(0, 4)) lines.push(`    · ${item}`)
		    }
		    for (const flaw of layer.flaws) {
		      if (flaw.how !== 'judgment' && flaw.how !== 'quota') continue
		      const how = flaw.how === 'quota' ? (ZH ? '配额' : 'quota') : ZH ? '人工' : 'human'
		      lines.push(`  - ${ZH ? '查不了' : 'not checkable'}·${how}：${flaw.label} —— ${flaw.fix}`)
		    }
		    lines.push('')
		  }
		  lines.push(
		    ZH
		      ? '每章五条配额（这几条不是建议，是对抗"只会写最可能的那个词"的唯一办法）：'
		      : 'Five quotas per chapter (not suggestions — the only defence against writing the most predictable word every time):',
		  )
		  for (const line of quotaLines()) lines.push(`- ${line}`)
		  lines.push('')
		  lines.push(
		    ZH
		      ? '—— 能查的按清单改；查不了的只能落到具体动作上。别回"我会注意用词"，回改后的段落。'
		      : '—— Fix what is checkable from the list. For the rest, land it as a concrete action. Do not reply "I will be careful with wording" — reply with the rewritten passage.',
		  )
		  return lines.join('\n')
		}

		/** 面板上的五层小表。 */
		function FlawBoard() {
		  const s = useStore()
		  const a = s.audit
		  const flaws = a && a.flaws
		  if (!flaws || !flaws.totals || !flaws.totals.chapters) return null
		  const title = s.detail ? s.detail.title : ZH ? '这本书' : 'this book'
		  return h(
		    'div',
		    { className: 'dsh-nv-flevels' },
		    h(
		      'h5',
		      null,
		      h(
		        'span',
		        null,
		        ZH
		          ? `${TEXT.flawsTitle}（${flaws.totals.measured} 项检查命中 ${flaws.totals.fired} 项）`
		          : `${TEXT.flawsTitle} (${flaws.totals.fired} of ${flaws.totals.measured} checks fired)`,
		      ),
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-iconbtn',
		          title: TEXT.copyFlaws,
		          onClick: () => copyText(flawsToText(title, flaws)),
		        },
		        h(Icon, { name: 'copy' }),
		      ),
		    ),
		    flaws.layers.map((layer) => {
		      const stat = layer.score == null ? (ZH ? '无检测器' : 'no detector') : `${layer.fired}/${layer.measured.length}`
		      const first = layer.measured.filter((c) => c.rows.length).map((c) => c.detail)[0] || layer.note || ''
		      return h(
		        'div',
		        { className: 'dsh-nv-flevel', key: layer.key, 'data-level': layer.level === 'none' ? undefined : layer.level },
		        h('i', null, layer.no),
		        h('b', null, layer.label),
		        h('s', { title: layer.note || '' }, first),
		        h('em', null, stat),
		      )
		    }),
		    h('div', { className: 'dsh-nv-fquota' }, `${ZH ? '每章五条配额' : 'Five quotas per chapter'}：${quotaLines().join('；')}`),
		  )
		}

		function AuditTab() {
		  const s = useStore()
		  const d = s.detail
		  const a = s.audit
		  const canCopy = Boolean(a && a.findings && a.findings.length)
		  const bookTitle = d ? d.title : ZH ? '这本书' : 'this book'
		  const head = h(
		    'div',
		    { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' } },
		    h(
		      'button',
		      { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', disabled: s.auditBusy, onClick: runAudit },
		      s.auditBusy ? TEXT.loading : TEXT.auditRun,
		    ),
		    canCopy
		      ? h(
		          'button',
		          { type: 'button', className: 'dsh-nv-btn', onClick: () => copyText(auditToText(bookTitle, a)), title: TEXT.copyAll },
		          h(Icon, { name: 'copy' }),
		          h('span', null, TEXT.copyAll),
		        )
		      : null,
		    a
		      ? h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          // 三个级别直接从 LEVEL_WORD 拼：复制出去的那份文本用的是同一套词，
		          // 两处各写一遍中文的话，改了一处另一处就是另一个说法。
		          [`${a.counts.bad} ${LEVEL_WORD.bad}`, `${a.counts.warn} ${LEVEL_WORD.warn}`, `${a.counts.info} ${LEVEL_WORD.info}`].join(
		            ' · ',
		          ),
		        )
		      : h('span', { className: 'dsh-nv-kv' }, TEXT.auditIdle),
		  )
		  if (!a) return h('div', null, head, h('div', { className: 'dsh-nv-empty' }, TEXT.auditIdle))
		  const board = h(FlawBoard)
		  if (!a.findings.length)
		    return h(
		      'div',
		      null,
		      head,
		      board,
		      h('div', { className: 'dsh-nv-empty' }, ZH ? '没有发现结构性问题。' : 'Nothing structural found.'),
		    )
		  return h(
		    'div',
		    null,
		    head,
		    board,
		    a.findings.map((f, i) =>
		      h(
		        'div',
		        { className: 'dsh-nv-find', key: `${f.code}-${i}`, 'data-level': f.level },
		        h(
		          'h5',
		          null,
		          h('span', null, f.title),
		          h('span', { className: 'dsh-nv-chip', 'data-tone': f.level === 'bad' ? 'warn' : 'idle' }, String(f.total)),
		          h(
		            'button',
		            {
		              type: 'button',
		              className: 'dsh-nv-iconbtn',
		              title: TEXT.copyOne,
		              onClick: () => copyText(findingToText(f, 0)),
		            },
		            h(Icon, { name: 'copy' }),
		          ),
		        ),
		        f.detail ? h('p', null, f.detail) : null,
		        f.items && f.items.length ? h('ul', null, f.items.map((item, j) => h('li', { key: j }, item))) : null,
		        f.more ? h('p', null, `…还有 ${f.more} 条`) : null,
		      ),
		    ),
		  )
		}

		let NATURAL_LEVEL = naturalLevelSet()

		function naturalLevelSet() {
		  return { warn: ZH ? '留意' : 'watch', info: ZH ? '待判断' : 'maybe' }
		}

		function NaturalTab() {
		  const s = useStore()
		  const n = s.natural
		  const d = s.detail
		  const findings = n && Array.isArray(n.findings) ? n.findings : []
		  const single = n && String(n.scope) !== 'all' ? String(n.scope) : ''
		  const trend = n && single && Array.isArray(n.trends) ? n.trends.find((t) => String(t.no) === single) : null
		  const types = (n && n.types) || {}

		  const head = h(
		    'div',
		    { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' } },
		    h(
		      'button',
		      { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', disabled: s.naturalBusy, onClick: () => runNatural({}) },
		      s.naturalBusy ? TEXT.loading : ZH ? '扫全书' : 'Scan all',
		    ),
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-btn',
		        disabled: s.naturalBusy || !s.chapter,
		        title: s.chapter ? '' : ZH ? '先在章表里选一章' : 'pick a chapter first',
		        // 传**章号**，不是 chapter 这个对象。
		        //
		        // s.chapter 是 /chapter 的回包：{ no, title, words, text, textState, … }。
		        // 整个对象塞进请求体之后，服务端 `Number(opts.chapter)` 得到 NaN，
		        // NaN 一路穿过 `Math.max(0, …) || 0` 变成 0，而 0 的含义是"不限定章"——
		        // 于是「只看这一章」扫了全书，界面上却只写着"剩下这一章"的结论。
		        // 章号是唯一有意义的那个字段，也只发它（Number() 顺手把字符串形式的章号收成数字）。
		        onClick: () => (s.chapter && Number(s.chapter.no) ? runNatural({ chapter: Number(s.chapter.no) }) : null),
		      },
		      ZH ? '只看这一章' : 'This chapter',
		    ),
		    single
		      ? h(
		          'button',
		          { type: 'button', className: 'dsh-nv-btn', onClick: () => runNatural({}) },
		          ZH ? '回到全书' : 'Back to all',
		        )
		      : null,
		    n && n.counts
		      ? h(
		          'span',
		          { className: 'dsh-nv-kv' },
		          `${ZH ? '留意' : 'watch'} ${n.counts.warn} · ${ZH ? '待判断' : 'maybe'} ${n.counts.info}${n.counts.muted ? ` · ${ZH ? '已忽略' : 'muted'} ${n.counts.muted}` : ''}`,
		        )
		      : h('span', { className: 'dsh-nv-kv' }, ZH ? '还没扫过' : 'not scanned'),
		  )

		  if (s.naturalError) {
		    return h('div', null, head, h('div', { className: 'dsh-nv-empty' }, s.naturalError))
		  }
		  if (!n) {
		    return h(
		      'div',
		      null,
		      head,
		      h(
		        'div',
		        { className: 'dsh-nv-empty' },
		        ZH
		          ? '自然度看的不是"有没有错"，是"叙述有没有替读者把该他自己走的那一步走完"。点上面的按钮扫一遍。'
		          : 'Scans narrative habits, not errors.',
		      ),
		    )
		  }

		  const blocks = []
		  if (trend && trend.rows && trend.rows.length) {
		    blocks.push(
		      h('h5', { key: 'th', style: { margin: '4px 0 8px' } }, ZH ? `第 ${trend.no} 章相对基线的偏离` : `Chapter ${trend.no} vs baseline`),
		      h(
		        'table',
		        { key: 'tt', className: 'dsh-nv-table' },
		        h(
		          'thead',
		          null,
		          h(
		            'tr',
		            null,
		            (ZH ? ['指标', '本章', '基线', '偏离'] : ['Metric', 'Chapter', 'Baseline', 'Drift']).map((x) =>
		              h('th', { key: x }, x),
		            ),
		          ),
		        ),
		        h(
		          'tbody',
		          null,
		          trend.rows.slice(0, 12).map((row, i) =>
		            h(
		              'tr',
		              { key: i },
		              h('td', null, row.label),
		              h('td', null, `${row.now}${row.unit || ''}`),
		              h('td', null, `${row.base}${row.unit || ''}`),
		              h('td', { 'data-tone': Math.abs(row.deltaPct) >= 30 ? 'warn' : 'idle' }, `${row.deltaPct > 0 ? '+' : ''}${row.deltaPct}%`),
		            ),
		          ),
		        ),
		      ),
		      h('p', { key: 'tp', className: 'dsh-nv-hint' }, ZH ? '低于 15% 的偏离不列——真稿子里那点差别和噪声分不开。' : 'Below 15% is noise.'),
		    )
		  }

		  if (!findings.length) {
		    blocks.push(
		      h(
		        'div',
		        { key: 'empty', className: 'dsh-nv-empty' },
		        ZH
		          ? '没有可判定的自然度问题。这不代表"没有 AI 味"，只代表这十类结构性行为都没超线。'
		          : 'Nothing structural fired.',
		      ),
		    )
		  }

		  const byType = new Map()
		  for (const f of findings) {
		    if (!byType.has(f.type)) byType.set(f.type, [])
		    byType.get(f.type).push(f)
		  }
		  let idx = 0
		  for (const [type, list] of byType) {
		    blocks.push(
		      h(
		        'h5',
		        { key: `h-${type}`, style: { margin: '12px 0 6px' } },
		        types[type] || type,
		        h('span', { className: 'dsh-nv-chip', 'data-tone': 'idle', style: { marginLeft: 6 } }, String(list.length)),
		      ),
		    )
		    for (const f of list) {
		      blocks.push(
		        h(
		          'div',
		          { className: 'dsh-nv-find', key: `f-${idx++}`, 'data-level': f.level, 'data-muted': f.muted ? 'true' : 'false' },
		          h(
		            'h5',
		            null,
		            h('span', null, `${NATURAL_LEVEL[f.level] || f.level}${f.chapter ? ` · ${chapLabel(f.chapter)}` : ''}`),
		            h('span', { className: 'dsh-nv-chip', 'data-tone': 'idle' }, `${Math.round((f.confidence || 0) * 100)}%`),
		            f.muted ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'idle' }, ZH ? '已忽略同类' : 'muted') : null,
		            f.decision === 'accept'
		              ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'warn' }, ZH ? '你已认同 · 待改' : 'agreed')
		              : null,
		          ),
		          h('p', { className: 'dsh-nv-quote' }, `「${String(f.text || '').replace(/\n/g, ' ').slice(0, 180)}」`),
		          h('p', null, f.reason),
		          h('p', { className: 'dsh-nv-hint' }, f.suggestion),
		          h(
		            'div',
		            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
		            h(
		              'button',
		              { type: 'button', className: 'dsh-nv-btn', onClick: () => decideNatural(f.id, 'keep', ''), title: ZH ? '这是误报，以后不再报' : 'keep (false positive)' },
		              ZH ? '误报，别报' : 'Keep',
		            ),
		            h(
		              'button',
		              {
		                type: 'button',
		                className: 'dsh-nv-btn',
		                'data-primary': f.decision === 'accept' ? 'true' : 'false',
		                onClick: () => decideNatural(f.id, 'accept', ''),
		                title: ZH ? '我认同这个建议，但还没改正文——问题会继续显示' : 'agree; the text is unchanged so it stays listed',
		              },
		              ZH ? '同意（还没改）' : 'Agree',
		            ),
		            h(
		              'button',
		              { type: 'button', className: 'dsh-nv-btn', onClick: () => decideNatural(f.id, 'mute', ''), title: ZH ? '这一卷同类都不报了' : 'mute type in this arc' },
		              ZH ? '这类都别报' : 'Mute type',
		            ),
		            h(
		              'button',
		              { type: 'button', className: 'dsh-nv-btn', onClick: () => rewriteNatural(f.id), title: ZH ? '出改写任务单（复制，不改正文）' : 'rewrite brief' },
		              ZH ? '出改写任务单' : 'Brief',
		            ),
		          ),
		        ),
		      )
		    }
		  }

		  return h(
		    'div',
		    null,
		    head,
		    h('p', { className: 'dsh-nv-hint', style: { marginTop: 0 } }, ZH
		      ? '不出总分：分数会变成优化目标，模型会去迎合它（把段尾全删、把句子全写短，一样难看）。这里只给"相对这本书自己偏了多少"。'
		      : 'No score by design.'),
		    blocks,
		  )
		}

		function dimText(dim, value) {
		  const v = Number(value) || 0
		  if (!dim) return String(v)
		  if (dim.rate) return `${Math.round(v * 100)}%`
		  const n = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10
		  return `${n}${dim.unit || ''}`
		}

		function PoolCard(props) {
		  const item = props.item
		  const groups = props.groups || []
		  const kind = props.kind || 'style'
		  const [tagDraft, setTagDraft] = useState('')
		  const [reqDraft, setReqDraft] = useState(item.requirements || '')
		  const [genreDraft, setGenreDraft] = useState(item.genre || '')
		  const [dragging, setDragging] = useState(false)
		  const group = groups.find((g) => g.id === item.groupId)
		  const addTag = () => {
		    const text = String(tagDraft || '').trim()
		    if (!text) return
		    setTagDraft('')
		    poolAction('update', { id: item.id, patch: { tags: [...item.tags, text] } })
		  }
		  return h(
		    'div',
		    {
		      className: 'dsh-nv-poolcard',
		      draggable: true,
		      'data-drag': dragging ? 'true' : 'false',
		      title: item.path,
		      onDragStart: (e) => {
		        setDragging(true)
		        e.stopPropagation()
		        try {
		          e.dataTransfer.setData('text/plain', `item:${item.id}`)
		          e.dataTransfer.effectAllowed = 'move'
		        } catch {
		          /* 老浏览器 */
		        }
		      },
		      onDragEnd: () => setDragging(false),
		    },
		    h('b', null, item.name),
		    h('div', { className: 'p' }, item.path),
		    h(
		      'div',
		      { className: 'row' },
		      h('span', { className: 'dsh-nv-kv' }, `${item.chapters ? `${item.chapters} 章 · ` : ''}${(item.bytes / 1048576).toFixed(1)} MB`),
		      group ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'brand' }, group.title) : null,
		      // 炼化成果落到哪一份，直接标在卡上：不然"存没存进库"只能去别的页翻
		      item.styleId ? h('span', { className: 'dsh-nv-chip', 'data-tone': 'brand' }, `${ZH ? '已进库' : 'in library'} · ${item.styleId}`) : null,
		    ),
		    h(
		      'div',
		      { className: 'row' },
		      (item.tags || []).map((tag) =>
		        h(
		          'span',
		          { key: tag, className: 'dsh-nv-tag' },
		          tag,
		          h('i', { onClick: () => poolAction('update', { id: item.id, patch: { tags: item.tags.filter((x) => x !== tag) } }) }, '×'),
		        ),
		      ),
		      h('input', {
		        className: 'tagin',
		        placeholder: '+标签',
		        value: tagDraft,
		        onChange: (e) => setTagDraft(e.target.value),
		        onKeyDown: (e) => {
		          if (e.key === 'Enter') addTag()
		        },
		      }),
		    ),
		    kind === 'skill'
		      ? h('textarea', {
		          className: 'dsh-nv-req',
		          rows: 2,
		          placeholder: TEXT.reqHint,
		          value: reqDraft,
		          onChange: (e) => setReqDraft(e.target.value),
		          onBlur: () => {
		            if (String(reqDraft || '') !== String(item.requirements || '')) {
		              poolAction('update', { id: item.id, patch: { requirements: reqDraft } })
		            }
		          },
		        })
		      : // 风格池：单本自己的题材。没进组的书没有它就永远炼不了（标尺必须知道能用在哪）。
		        h('input', {
		          className: 'tagin',
		          style: { width: 96, marginTop: 4 },
		          placeholder: '题材',
		          value: genreDraft,
		          title: '这本书的题材（关于这把尺子能用在哪）。进了组就看组的题材',
		          onChange: (e) => setGenreDraft(e.target.value),
		          onBlur: () => {
		            if (String(genreDraft || '').trim() !== String(item.genre || '')) {
		              poolAction('update', { id: item.id, patch: { genre: genreDraft } })
		            }
		          },
		        }),
		    h(
		      'div',
		      { className: 'row' },
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-iconbtn',
		          title: item.status === 'refined' ? '退回未炼化（会退出所在分组）' : '标记已炼化（会退出所在分组）',
		          onClick: () => poolAction('update', { id: item.id, patch: { status: item.status === 'refined' ? 'raw' : 'refined' } }),
		        },
		        item.status === 'refined' ? '↩' : '✓',
		      ),
		      group
		        ? h(
		            'button',
		            { type: 'button', className: 'dsh-nv-iconbtn', title: '退出分组', onClick: () => poolAction('update', { id: item.id, patch: { groupId: '' } }) },
		            '⤴',
		          )
		        : null,
		      h('button', { type: 'button', className: 'dsh-nv-iconbtn', title: '移出池子', onClick: () => poolAction('remove', { id: item.id }) }, '✕'),
		    ),
		  )
		}

		/**
		 * 一个分组：整块可拖，拖到哪个分区，组员就跟着到哪个分区。
		 * 名字和题材在这里就地改——输入框用本地草稿，失焦或回车才发一次请求，
		 * 不然每敲一个字都要写盘、还要跟一次重渲染抢焦点。
		 */
		function PoolGroup(props) {
		  const group = props.group
		  const items = props.items || []
		  const groups = props.groups || []
		  const kind = props.kind || 'style'
		  const [title, setTitle] = useState(group.title)
		  const [genre, setGenre] = useState(group.genre)
		  const [over, setOver] = useState(false)
		  const commit = (patch) => poolAction('group', { op: 'update', id: group.id, patch })
		  return h(
		    'div',
		    {
		      className: 'dsh-nv-groupbox',
		      draggable: true,
		      'data-over': over ? 'true' : undefined,
		      title: '拖动这一组换分区；点名字可改',
		      onDragStart: (e) => {
		        e.stopPropagation()
		        try {
		          e.dataTransfer.setData('text/plain', `group:${group.id}`)
		          e.dataTransfer.effectAllowed = 'move'
		        } catch {
		          /* 老浏览器 */
		        }
		      },
		      onDragOver: (e) => {
		        e.preventDefault()
		        e.stopPropagation()
		        setOver(true)
		      },
		      onDragLeave: () => setOver(false),
		      onDrop: (e) => {
		        e.preventDefault()
		        e.stopPropagation()
		        setOver(false)
		        const payload = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || ''
		        if (payload.startsWith('item:')) poolAction('update', { id: payload.slice(5), patch: { groupId: group.id } })
		      },
		    },
		    h(
		      'div',
		      { style: { display: 'flex', alignItems: 'center', gap: 4 } },
		      h('input', {
		        value: title,
		        onChange: (e) => setTitle(e.target.value),
		        onBlur: () => commit({ title }),
		        onKeyDown: (e) => {
		          if (e.key === 'Enter') commit({ title })
		        },
		      }),
		      h(
		        'button',
		        {
		          type: 'button',
		          className: 'dsh-nv-iconbtn',
		          title: '复制这一组的炼化口令（只复制这一组）',
		          onClick: () => props.onCopy && props.onCopy(),
		        },
		        '⧉',
		      ),
		      h(
		        'button',
		        { type: 'button', className: 'dsh-nv-iconbtn', title: '删掉这一组（组员回到未分组）', onClick: () => poolAction('group', { op: 'remove', id: group.id }) },
		        '✕',
		      ),
		    ),
		    h('input', {
		      className: 'g',
		      value: genre,
		      placeholder: '题材（玄幻/都市…）',
		      onChange: (e) => setGenre(e.target.value),
		      onBlur: () => commit({ genre }),
		      onKeyDown: (e) => {
		        if (e.key === 'Enter') commit({ genre })
		      },
		    }),
		    h('div', { className: 'cnt' }, `${items.length} 本 · ${group.section === 'refined' ? '已炼化' : '未炼化'}`),
		    h(
		      'div',
		      { className: 'dsh-nv-poolgrid', style: { marginTop: 6 } },
		      items.map((item) => h(PoolCard, { key: item.id, item, groups, kind })),
		    ),
		  )
		}

		function PoolModal(props) {
		  const s = useStore()
		  const kind = (props && props.kind) || 'style'
		  const pool = kind === 'skill' ? s.skillPool : s.pool
		  const [pathText, setPathText] = useState('')
		  const [overKey, setOverKey] = useState('')
		  const items = (pool && pool.items) || []
		  const groups = (pool && pool.groups) || []
		  const groupOf = (item) => groups.find((g) => g.id === item.groupId) || null
		  // 挂在"不存在的组"上的条目算散书，不然它会从两个分区里一起消失
		  const looseOf = (section) => items.filter((x) => x.status === section && !groupOf(x))
		  // 1.4.1 之前的组没有 section 字段：按"未炼化"处理，不然整组凭空不见
		  const sectionOf = (g) => (g.section === 'refined' ? 'refined' : 'raw')
		  const groupsOf = (section) => groups.filter((g) => sectionOf(g) === section)

		  const addPaths = (paths) => {
		    const list = (paths || []).map((p) => String(p || '').trim()).filter(Boolean)
		    if (!list.length) return
		    poolAction('add', { paths: list })
		  }

		  const dropFiles = (event) => {
		    event.preventDefault()
		    setOverKey('')
		    const files = Array.from((event.dataTransfer && event.dataTransfer.files) || [])
		    if (!files.length) return
		    // Electron 里 File.path 才有真路径；纯浏览器只有文件名，拿不到就别假装加进去了
		    const paths = files.map((f) => f.path || '').filter(Boolean)
		    if (!paths.length) {
		      toast(ZH ? '拿不到完整路径：把路径粘到输入框里再点添加' : 'No full path available; paste it instead')
		      return
		    }
		    addPaths(paths)
		  }

		  const payloadOf = (event) => {
		    try {
		      return event.dataTransfer.getData('text/plain') || ''
		    } catch {
		      return ''
		    }
		  }

		  const dropOnSection = (event, section) => {
		    event.preventDefault()
		    setOverKey('')
		    const payload = payloadOf(event)
		    if (payload.startsWith('group:')) {
		      poolAction('group', { op: 'update', id: payload.slice(6), patch: { section } })
		    } else if (payload.startsWith('item:')) {
		      poolAction('update', { id: payload.slice(5), patch: { status: section } })
		    }
		  }

		  // 取口令。**必须带上 kind**：不带的话后端按 style 算，
		  // 在技能池里点复制会拿到一条 novel_style save——agent 照它炼出一份文风塞进文风库，
		  // 技能库里一本没有。这就是"炼化完没进对应的库"的根。
		  const fetchCommands = () =>
		    api('/pool', {
		      method: 'POST',
		      headers: { 'content-type': 'application/json' },
		      body: JSON.stringify({ action: 'commands', kind }),
		    })

		  const copyOne = (cmd) => {
		    if (!cmd) return
		    const miss = cmd.missing || []
		    const msg = miss.length
		      ? ZH
		        ? `已复制，但「${cmd.label}」还没填${miss.includes('genre') ? '题材' : '提炼要求'}——这一条跑不通，先补上`
		        : `Copied, but "${cmd.label}" is missing ${miss.join(', ')}`
		      : ZH
		        ? `已复制「${cmd.label}」的炼化口令`
		        : `Copied "${cmd.label}"`
		    copyText(cmd.text, msg)
		  }

		  const copyGroup = (group) => {
		    fetchCommands()
		      .then((body) => {
		        const list = (body && body.commands) || []
		        const hit = list.find((c) => c.key === group.id) || list.find((c) => c.label === group.title)
		        if (!hit) return toast(ZH ? '这一组还没有待炼化的书' : 'nothing raw in this group')
		        copyOne(hit)
		      })
		      .catch((error) => toast(error.message || String(error)))
		  }

		  const copyCommands = () => {
		    fetchCommands()
		      .then((body) => {
		        const list = (body && body.commands) || []
		        const usable = list.filter((c) => !(c.missing || []).length)
		        const blocked = list.filter((c) => (c.missing || []).length)
		        if (!list.length) return toast(ZH ? '没有待炼化的书' : 'Nothing raw')
		        if (!usable.length) {
		          return toast(
		            ZH
		              ? `这 ${blocked.length} 组都还差东西（${blocked.map((c) => c.label).join('、')}），补上题材/提炼要求再复制`
		              : 'Fill in the missing fields first',
		          )
		        }
		        copyText(
		          usable.map((c) => c.text).join('\n\n'),
		          blocked.length
		            ? ZH
		              ? `已复制 ${usable.length} 条口令；另有 ${blocked.length} 组还差东西（${blocked.map((c) => c.label).join('、')}），没放进去`
		              : `Copied ${usable.length}; ${blocked.length} skipped`
		            : ZH
		              ? `已复制 ${usable.length} 条炼化口令（粘给 agent 即可）`
		              : `Copied ${usable.length} commands`,
		        )
		      })
		      .catch((error) => toast(error.message || String(error)))
		  }

		  const section = (key, label, list) => {
		    const gs = groupsOf(key)
		    const loose = looseOf(key)
		    const total = gs.reduce((a, g) => a + items.filter((x) => x.groupId === g.id).length, 0) + loose.length
		    return h(
		      'div',
		      { key },
		      h(
		        'div',
		        {
		          className: 'dsh-nv-poolsect',
		          'data-drop': overKey === key ? 'true' : undefined,
		          onDragOver: (e) => {
		            e.preventDefault()
		            setOverKey(key)
		          },
		          onDragLeave: () => setOverKey(''),
		          onDrop: (e) => dropOnSection(e, key),
		        },
		        h('span', null, `${label}（${gs.length} 组 / ${total} 本）`),
		        h('i'),
		        h('span', { style: { fontWeight: 400 } }, key === 'refined' ? (ZH ? '拖到这里＝整组/整本炼化' : 'drop = mark refined') : ZH ? '拖到这里＝退回未炼化' : 'drop = back to raw'),
		        h(
		          'button',
		          {
		            type: 'button',
		            className: 'dsh-nv-btn',
		            style: { padding: '2px 8px', fontSize: 11.5 },
		            title: ZH ? '在这一区新建分组' : 'New group here',
		            onClick: () => poolAction('group', { op: 'create', group: { title: `第 ${groups.length + 1} 组`, section: key } }),
		          },
		          TEXT.poolGroupNew,
		        ),
		      ),
		      gs.map((group) =>
		        h(PoolGroup, {
		          key: group.id,
		          group,
		          groups,
		          kind,
		          onCopy: () => copyGroup(group),
		          items: items.filter((x) => x.groupId === group.id),
		        }),
		      ),
		      loose.length
		        ? h(
		            'div',
		            { className: 'dsh-nv-poolgrid' },
		            loose.map((item) => h(PoolCard, { key: item.id, item, groups, kind })),
		          )
		        : null,
		      !gs.length && !loose.length
		        ? h('div', { className: 'dsh-nv-empty', style: { padding: '12px 10px' } }, key === 'refined' ? TEXT.poolEmptyDone : TEXT.poolEmptyRaw)
		        : null,
		    )
		  }

		  return h(
		    'div',
		    {
		      className: 'dsh-nv-poolmask',
		      onClick: (e) => {
		        if (e.target === e.currentTarget) set({ poolOpen: false })
		      },
		    },
		    h(
		      'div',
		      { className: 'dsh-nv-poolbox' },
		      h(
		        'div',
		        { className: 'dsh-nv-poolhead' },
		        h(Icon, { name: 'brush' }),
		        h('b', null, kind === 'skill' ? TEXT.skillsPool : TEXT.poolTitle),
		        h('span', { className: 'dsh-nv-kv' }, `${TEXT.poolRaw} ${items.filter((x) => x.status !== 'refined').length} · ${TEXT.poolDone} ${items.filter((x) => x.status === 'refined').length}`),
		        h('div', { className: 'dsh-nv-spacer' }),
		        h('button', { type: 'button', className: 'dsh-nv-btn', disabled: s.poolBusy, onClick: () => loadPool(props.kind || 'style') }, s.poolBusy ? TEXT.loading : '刷新'),
		        h('button', { type: 'button', className: 'dsh-nv-btn', 'data-primary': 'true', onClick: copyCommands }, TEXT.poolCopy),
		        h('button', { type: 'button', className: 'dsh-nv-iconbtn', title: TEXT.close, onClick: () => set({ poolOpen: false }) }, '✕'),
		      ),
		      // 一句话把流程说清：口令粘给 agent，agent 真的写进库之后，卡自己就挪过去了。
		      h(
		        'div',
		        { className: 'dsh-nv-kv', style: { padding: '0 14px 8px' } },
		        ZH
		          ? `炼化＝把口令粘给 agent，让它真去写库：${kind === 'skill' ? '技能库（_skills.json）' : '文风库（_styles/）'}。存完这几本会自动挪到「已炼化」，卡上会标出落到了哪一份。`
		          : `Paste the commands to the agent; once it writes the library, these cards move to Refined automatically.`,
		      ),
		      h(
		        'div',
		        { className: 'dsh-nv-poolbody' },
		        h(
		          'div',
		          {
		            className: 'dsh-nv-drop',
		            'data-over': overKey === 'files' ? 'true' : undefined,
		            onDragOver: (e) => {
		              e.preventDefault()
		              setOverKey('files')
		            },
		            onDragLeave: () => setOverKey(''),
		            onDrop: dropFiles,
		          },
		          h('span', null, TEXT.poolDrop),
		          h('input', {
		            value: pathText,
		            placeholder: 'E:\\小说\\某某.txt',
		            onChange: (e) => setPathText(e.target.value),
		            onKeyDown: (e) => {
		              if (e.key === 'Enter' && pathText.trim()) {
		                addPaths([pathText])
		                setPathText('')
		              }
		            },
		          }),
		          h(
		            'button',
		            {
		              type: 'button',
		              className: 'dsh-nv-btn',
		              onClick: () => {
		                if (!pathText.trim()) return
		                addPaths([pathText])
		                setPathText('')
		              },
		            },
		            TEXT.poolAdd,
		          ),
		        ),
		        section('raw', TEXT.poolRaw, items),
		        section('refined', TEXT.poolDone, items),
		      ),
		    ),
		  )
		}

		function SkillCard(props) {
		  const skill = props.skill
		  const toggle = () => skillAction('toggle', { id: skill.id, enabled: !skill.enabled })
		  return h(
		    'div',
		    { className: 'dsh-nv-skill', 'data-on': skill.enabled ? 'true' : 'false' },
		    h(
		      'div',
		      { style: { display: 'flex', alignItems: 'center', gap: 8 } },
		      h(
		        'label',
		        { className: 'dsh-nv-check' },
		        h('input', { type: 'checkbox', checked: Boolean(skill.enabled), onChange: toggle }),
		        h('span', null, skill.title),
		      ),
		      skill.genre ? h('span', { className: 'dsh-nv-chip' }, skill.genre) : null,
		      h('div', { className: 'dsh-nv-spacer' }),
		      h('span', { className: 'dsh-nv-kv' }, `${skill.rules.length} 条`),
		      h('button', { type: 'button', className: 'dsh-nv-iconbtn', title: '删掉这条技能', onClick: () => skillAction('remove', { id: skill.id }) }, '✕'),
		    ),
		    skill.tags && skill.tags.length
		      ? h(
		          'div',
		          { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 } },
		          skill.tags.map((tag) => h('span', { key: tag, className: 'dsh-nv-tag' }, tag)),
		        )
		      : null,
		    h(
		      'details',
		      { style: { marginTop: 4 } },
		      h('summary', { className: 'dsh-nv-kv', style: { cursor: 'pointer' } }, '看规则'),
		      h(
		        'ol',
		        { className: 'dsh-nv-rules' },
		        skill.rules.map((rule, i) => h('li', { key: i }, rule)),
		      ),
		    ),
		    skill.requirements ? h('div', { className: 'dsh-nv-kv', style: { marginTop: 4 } }, `提炼要求：${skill.requirements}`) : null,
		  )
		}

		function SkillsTab() {
		  const s = useStore()
		  const d = s.detail
		  const data = s.skillsData
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const skills = (data && data.skills) || []
		  const head = h(
		    'div',
		    { className: 'dsh-nv-toolbar' },
		    h('span', { className: 'dsh-nv-kv' }, TEXT.skillsHint),
		    h('div', { className: 'dsh-nv-spacer' }),
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-btn',
		        title: TEXT.skillsPool,
		        onClick: () => {
		          set({ poolOpen: true, poolKind: 'skill' })
		          loadPool('skill', true)
		        },
		      },
		      `${TEXT.skillsPool}${s.skillPool ? `（${(s.skillPool.items || []).filter((x) => x.status !== 'refined').length}）` : ''}`,
		    ),
		    h(
		      'button',
		      { type: 'button', className: 'dsh-nv-btn', disabled: s.skillsBusy, onClick: () => loadSkills() },
		      s.skillsBusy ? TEXT.loading : '刷新',
		    ),
		  )
		  if (!data) {
		    return h(
		      'div',
		      null,
		      head,
		      h('div', { className: 'dsh-nv-empty' }, s.skillsError ? `${ZH ? '读取失败' : 'Failed'}：${s.skillsError}` : TEXT.loading),
		      s.skillsError
		        ? h('div', { className: 'dsh-nv-toolbar' }, h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => loadSkills() }, ZH ? '重试' : 'Retry'))
		        : null,
		    )
		  }
		  if (!skills.length) return h('div', null, head, h('div', { className: 'dsh-nv-empty' }, TEXT.skillsEmpty))
		  const enabled = skills.filter((x) => x.enabled).length
		  return h(
		    'div',
		    null,
		    head,
		    h('div', { className: 'dsh-nv-kv', style: { marginBottom: 8 } }, `共 ${skills.length} 条 · 勾选 ${enabled} 条（勾选的会进下一章硬约束）`),
		    skills.map((skill) => h(SkillCard, { key: skill.id, skill })),
		  )
		}

		function StyleTab() {
		  const s = useStore()
		  const d = s.detail
		  const sd = s.styleData
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const head = h(
		    'div',
		    { className: 'dsh-nv-toolbar' },
		    h('span', { className: 'dsh-nv-kv' }, sd ? `文风库 ${sd.library.total} 份 · ${sd.library.dir}` : ''),
		    h('div', { className: 'dsh-nv-spacer' }),
		    h(
		      'button',
		      {
		        type: 'button',
		        className: 'dsh-nv-btn',
		        title: TEXT.poolTitle,
		        onClick: () => {
		          set({ poolOpen: true, poolKind: 'style' })
		          loadPool('style', true)
		        },
		      },
		      `${TEXT.pool}${s.pool ? `（${(s.pool.items || []).filter((x) => x.status !== 'refined').length}）` : ''}`,
		    ),
		    h(
		      'button',
		      { type: 'button', className: 'dsh-nv-btn', disabled: s.styleBusy, onClick: () => loadStyle() },
		      s.styleBusy ? TEXT.loading : ZH ? '刷新' : 'Refresh',
		    ),
		  )
		  // 请求失败时不能永远停在"读取中"：把错误留在页面上，并给一个重试按钮。
		  if (!sd) {
		    return h(
		      'div',
		      null,
		      head,
		      h('div', { className: 'dsh-nv-empty' }, s.styleError ? `${ZH ? '读取失败' : 'Failed'}：${s.styleError}` : TEXT.loading),
		      s.styleError
		        ? h('div', { className: 'dsh-nv-toolbar' }, h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => loadStyle() }, ZH ? '重试' : 'Retry'))
		        : null,
		    )
		  }

		  const prof = sd.profile
		  const dims = sd.dims || []
		  const dimOf = (key) => dims.find((x) => x.key === key)
		  const settings = sd.settings || {}

		  const ruler = prof
		    ? h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, `标尺 ·《${prof.label || '未命名'}》${prof.genre ? ` · ${prof.genre}` : ''}`),
		        h(
		          'div',
		          { className: 'dsh-nv-kv', style: { marginBottom: 6 } },
		          `量了 ${prof.measuredChapters || prof.chapters || 0} 章 / ${num(prof.words)} 字 · 进标尺 ${prof.gates.length} 维 · ${shortDate(prof.at || '')}`,
		        ),
		        h(
		          'div',
		          { className: 'dsh-nv-cardgrid' },
		          prof.gates.map((key) => {
		            const band = (prof.band || {})[key]
		            const dim = dimOf(key)
		            if (!band) return null
		            return h(
		              'div',
		              { className: 'dsh-nv-field', key },
		              h('b', null, dim ? dim.label : key),
		              h('span', null, `${dimText(dim, band.p10)} – ${dimText(dim, band.p90)}　中位 ${dimText(dim, band.p50)}`),
		            )
		          }),
		        ),
		        prof.loose && prof.loose.length
		          ? h('div', { className: 'dsh-nv-kv', style: { marginTop: 4 } }, `不稳、只当参考：${prof.loose.join('、')}`)
		          : null,
		        prof.sample
		          ? h(
		              'details',
		              { style: { marginTop: 8 } },
		              h('summary', { className: 'dsh-nv-kv', style: { cursor: 'pointer' } }, '语感样本'),
		              h('pre', { className: 'dsh-nv-ctxpre' }, prof.sample),
		            )
		          : null,
		      )
		    : h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '标尺' : 'Ruler'), h('div', { className: 'dsh-nv-empty' }, ZH ? '这本书还没绑标尺。用 novel_style save 把一本样书量成尺子，再从下面的库里绑。' : 'No ruler bound yet.'))

		  const lib = sd.library && sd.library.items ? sd.library.items : []
		  const library = h(
		    'div',
		    { className: 'dsh-nv-sect' },
		    h('h4', null, `文风库（${(sd.library && sd.library.total) || 0}）`),
		    lib.length
		      ? lib.map((m) =>
		          h(
		            'div',
		            { className: 'dsh-nv-item', key: m.id },
		            h(
		              'div',
		              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
		              h('b', null, m.label),
		              m.genre ? h('span', { className: 'dsh-nv-chip' }, m.genre) : null,
		              h('div', { className: 'dsh-nv-spacer' }),
		              h(
		                'button',
		                {
		                  type: 'button',
		                  className: 'dsh-nv-btn',
		                  onClick: () => bindStyle(m.id, false),
		                },
		                ZH ? '绑到本书' : 'Bind',
		              ),
		            ),
		            h('div', { className: 'm' }, `${num(m.words)} 字 · ${m.chapters} 章 · ${shortDate(m.at)}`),
		            s.styleConflict && s.styleConflict.id === m.id
		              ? h(
		                  'div',
		                  { style: { marginTop: 4 } },
		                  h('div', { className: 'dsh-nv-kv', style: { color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, s.styleConflict.reason),
		                  h(
		                    'button',
		                    { type: 'button', className: 'dsh-nv-btn', style: { marginTop: 4 }, onClick: () => bindStyle(m.id, true) },
		                    ZH ? '还是绑上（题材不同）' : 'Bind anyway',
		                  ),
		                )
		              : null,
		          ),
		        )
		      : h('div', { className: 'dsh-nv-empty' }, ZH ? '库里还没有文风。' : 'Library is empty.'),
		  )

		  const drift = sd.drift
		    ? h(
		        'div',
		        { className: 'dsh-nv-sect' },
		        h('h4', null, ZH ? '卷级漂移' : 'Drift'),
		        h(
		          'div',
		          { className: 'dsh-nv-kv', style: { marginBottom: 4 } },
		          sd.drift.kind === 'pinned'
		            ? `锚点：第${sd.drift.card}章（钉死）· 基线 ${sd.drift.base} 分`
		            : `锚点：卷内中位语感 · 基线 ${sd.drift.base} 分（正常波动 ${sd.drift.baseSpread}）`,
		        ),
		        sd.drift.points.map((p) =>
		          h(
		            'div',
		            { className: 'dsh-nv-statrow', key: p.no },
		            h('b', null, String(p.no)),
		            h('s', null, h('i', { style: { width: `${Math.max(2, Math.min(100, p.score))}%` } })),
		            h('em', null, `${p.title} · ${p.score} 分${p.excess > 0 ? `（+${p.excess}）` : ''}`),
		          ),
		        ),
		      )
		    : h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '卷级漂移' : 'Drift'), h('div', { className: 'dsh-nv-empty' }, ZH ? '正文还太少，比不出漂移。' : 'Not enough text yet.'))

		  const settingRows = [
		    [ZH ? '视角' : 'POV', settings.pov],
		    [ZH ? '时态' : 'Tense', settings.tense],
		    [ZH ? '基调' : 'Tone', settings.tone],
		    [ZH ? '语感' : 'Voice', settings.voice],
		  ].filter((row) => row[1])
		  const writeStyle = h(
		    'div',
		    { className: 'dsh-nv-sect' },
		    h('h4', null, ZH ? '写作设定' : 'Writing settings'),
		    settingRows.length
		      ? h(
		          'div',
		          { className: 'dsh-nv-cardgrid' },
		          settingRows.map((row) => h('div', { className: 'dsh-nv-field', key: row[0] }, h('b', null, row[0]), h('span', null, row[1]))),
		        )
		      : h('div', { className: 'dsh-nv-kv' }, ZH ? '没写视角/基调。' : 'No POV/tone set.'),
		    settings.rules && settings.rules.length
		      ? h(
		          'div',
		          { style: { marginTop: 8 } },
		          h('h4', null, ZH ? `规矩（${settings.rules.length}）` : 'Rules'),
		          settings.rules.map((rule, i) => h('div', { className: 'dsh-nv-item', key: i }, rule)),
		        )
		      : null,
		    settings.taboos && settings.taboos.length
		      ? h(
		          'div',
		          { style: { marginTop: 8 } },
		          h('h4', null, ZH ? '禁忌' : 'Taboos'),
		          h(
		            'div',
		            { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
		            settings.taboos.map((t) => h('span', { key: t, className: 'dsh-nv-chip', 'data-tone': 'warn' }, t)),
		          ),
		        )
		      : null,
		    settings.whitelist && settings.whitelist.length
		      ? h(
		          'div',
		          { style: { marginTop: 8 } },
		          h('h4', null, ZH ? '文风白名单（不算套话）' : 'Whitelist'),
		          h(
		            'div',
		            { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
		            settings.whitelist.map((t) => h('span', { key: t, className: 'dsh-nv-chip', 'data-tone': 'ok' }, t)),
		          ),
		        )
		      : null,
		  )

		  return h('div', null, head, ruler, writeStyle, drift, library)
		}

		function StatsTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const cards = (d.chapters || []).filter((c) => c.status !== 'cut')
		  const written = cards.filter((c) => (c.words || 0) > 0)
		  const maxW = Math.max(1, ...cards.map((c) => c.words || 0))
		  const avg = written.length ? Math.round(written.reduce((a, c) => a + c.words, 0) / written.length) : 0
		  const statuses = ['planned', 'draft', 'revised', 'final']
		  const counts = statuses.map((key) => ({ key, n: cards.filter((c) => c.status === key).length }))
		  const total = cards.length || 1
		  const arcs = (d.arcs || [])
		    .map((arc) => ({ arc, items: cards.filter((c) => c.arc === arc.id) }))
		    .filter((x) => x.items.length)
		  const loose = cards.filter((c) => !c.arc || !(d.arcs || []).some((a) => a.id === c.arc))
		  const threads = d.threads || []
		  const openThreads = threads.filter((t) => t.status !== 'paid')
		  const paidThreads = threads.filter((t) => t.status === 'paid')
		  const overdue = openThreads.filter((t) => Number(t.dueBy) > 0 && Number(t.dueBy) < written.length)

		  return h(
		    'div',
		    null,
		    h(
		      'div',
		      { className: 'dsh-nv-kpis', style: { padding: '0 0 12px', borderBottom: 'none' } },
		      h('span', { className: 'dsh-nv-kpi' }, ZH ? '已写' : 'written', h('b', null, String(written.length))),
		      h('span', { className: 'dsh-nv-kpi' }, ZH ? '平均章字数' : 'avg', h('b', null, num(avg))),
		      h('span', { className: 'dsh-nv-kpi' }, ZH ? '最长' : 'max', h('b', null, num(maxW))),
		      h('span', { className: 'dsh-nv-kpi', 'data-tone': overdue.length ? 'warn' : undefined }, ZH ? '伏笔逾期' : 'overdue', h('b', null, String(overdue.length))),
		    ),
		    h('div', { className: 'dsh-nv-sect' }, h('h4', null, TEXT.statWords)),
		    h(
		      'div',
		      { className: 'dsh-nv-bars' },
		      cards.map((c) =>
		        h('i', {
		          key: c.no,
		          title: `${chapLabel(c.no)} ${c.title} · ${num(c.words)} ${TEXT.words}`,
		          style: { height: `${Math.max(2, ((c.words || 0) / maxW) * 100)}%` },
		          'data-tone': c.status === 'final' ? 'ok' : c.status === 'draft' ? 'warn' : undefined,
		        }),
		      ),
		    ),
		    h('div', { className: 'dsh-nv-sect' }, h('h4', null, TEXT.statStatus)),
		    counts.map((row) =>
		      h(
		        'div',
		        { className: 'dsh-nv-statrow', key: row.key },
		        h('b', null, String(row.n)),
		        h('s', null, h('i', { style: { width: `${(row.n / total) * 100}%` } })),
		        h('em', null, (STATUS[row.key] || {}).label || row.key),
		      ),
		    ),
		    h('div', { className: 'dsh-nv-sect', style: { marginTop: 14 } }, h('h4', null, TEXT.statArcs)),
		    arcs.length
		      ? arcs.map((row) => {
		          const done = row.items.filter((c) => c.status === 'final').length
		          const w = row.items.reduce((a, c) => a + (c.words || 0), 0)
		          return h(
		            'div',
		            { className: 'dsh-nv-statrow', key: row.arc.id },
		            h('b', null, `${done}/${row.items.length}`),
		            h('s', null, h('i', { style: { width: `${(done / row.items.length) * 100}%` } })),
		            h('em', { title: row.arc.title }, `${row.arc.title} · ${words(w)}`),
		          )
		        })
		      : h('div', { className: 'dsh-nv-empty' }, ZH ? '还没分卷。' : 'No arcs.'),
		    loose.length ? h('div', { className: 'dsh-nv-kv', style: { marginTop: 4 } }, `${loose.length} 章没有归属的卷`) : null,
		    h('div', { className: 'dsh-nv-sect', style: { marginTop: 14 } }, h('h4', null, TEXT.statThreads)),
		    h(
		      'div',
		      { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
		      h('span', { className: 'dsh-nv-kpi' }, ZH ? '未回收' : 'open', h('b', null, String(openThreads.length))),
		      h('span', { className: 'dsh-nv-kpi', 'data-tone': 'ok' }, ZH ? '已回收' : 'paid', h('b', null, String(paidThreads.length))),
		      h('span', { className: 'dsh-nv-kpi', 'data-tone': overdue.length ? 'warn' : undefined }, ZH ? '逾期' : 'overdue', h('b', null, String(overdue.length))),
		    ),
		  )
		}

		function PathTab() {
		  const s = useStore()
		  const d = s.detail
		  if (!d) return h('div', { className: 'dsh-nv-empty' }, TEXT.loading)
		  const root = s.state && s.state.root ? s.state.root : ''
		  return h(
		    'div',
		    null,
		    h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '书库' : 'Library'), h('div', { className: 'dsh-nv-path' }, root)),
		    h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '本书目录' : 'This book'), h('div', { className: 'dsh-nv-path' }, d.dir)),
		    h(
		      'div',
		      { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 } },
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => reveal('book') }, TEXT.openDir),
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => reveal('root') }, TEXT.openRoot),
		    ),
		    h('div', { className: 'dsh-nv-sect' }, h('h4', null, ZH ? '导出全书' : 'Export')),
		    h(
		      'div',
		      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => exportBook('md') }, 'Markdown'),
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => exportBook('txt') }, ZH ? '纯文本' : 'Plain text'),
		      h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => exportBook('html') }, 'HTML'),
		    ),
		    h(
		      'div',
		      { className: 'dsh-nv-sect', style: { marginTop: 16 } },
		      h('h4', null, ZH ? '文件结构' : 'Layout'),
		      h('div', { className: 'dsh-nv-kv' }, ZH ? 'novel.json · 设定/章卡/摘要/事实' : 'novel.json · bible / cards / summaries / facts'),
		      h('div', { className: 'dsh-nv-kv' }, ZH ? 'chapters/ · 一章一个 md 文件' : 'chapters/ · one md file per chapter'),
		      h('div', { className: 'dsh-nv-kv' }, ZH ? 'outline.md · bible.md · 人读镜像' : 'outline.md · bible.md · human-readable mirror'),
		      h('div', { className: 'dsh-nv-kv' }, ZH ? 'exports/ · 导出的成品' : 'exports/ · exported files'),
		    ),
		  )
		}

		function Panel() {
		  const s = useStore()

		  // 打开时每 6 秒静默同步一次：agent 在对话里写章，面板要能自己长出来
		  useEffect(() => {
		    if (!s.open) return undefined
		    const timer = setInterval(() => {
		      if (typeof document !== 'undefined' && document.hidden) return
		      loadState(true)
		    }, 6000)
		    return () => clearInterval(timer)
		  }, [s.open])

		  useEffect(() => {
		    if (!s.open) return undefined
		    const onKey = (e) => {
		      if (!e || e.key !== 'Escape') return
		      // 弹框自己的 onKeyDown 也收同一个 Esc、并且已经 preventDefault 过了。
		      // 不看这一位的话，一次 Esc 会关掉弹框**又**关掉整个面板——
		      // 事件从弹框冒到 window，中间没有任何一处停住它。
		      if (e.defaultPrevented) return
		      // ① 有浮层就只收最上面那一层。
		      //    这一条必须排在"焦点是不是输入框"前面：弹框里的 select/input 也是可交互元素，
		      //    可那一下 Esc 该关的是弹框，不是把面板一起带走。
		      const layer = topLayer()
		      if (layer === 'editor') {
		        // 编辑器挡着 Esc，但不吃它（见 topLayer 的说明）：这一下按下去什么都不该发生，
		        // 尤其不许穿过它把面板关了——那等于"Esc 关掉了弹框背后的整块界面"。
		        e.preventDefault()
		        return
		      }
		      if (layer) {
		        e.preventDefault()
		        closeLayer(layer)
		        return
		      }
		      // ② 焦点在输入框 / 下拉框 / 自绘下拉里：这一下 Esc 归它，不许关面板。
		      //    用户在下拉里按 Esc 是想收下拉，不是想丢掉面板里正看的那一章。
		      if (escOwnedBy(e.target)) return
		      // ③ 什么都没挡着：关面板。走 closePanel 而不是 set({open:false})——
		      //    否则浮层的 state 会留在 store 里，下次开面板它自己冒出来（B4 的另一半）。
		      closePanel()
		    }
		    window.addEventListener('keydown', onKey)
		    return () => window.removeEventListener('keydown', onKey)
		  }, [s.open])

		  // 视口变了（拖窗口、接/拔外接屏、缩放）就把面板拉回可见范围里。
		  //
		  // 只在 open 时挂：面板关着的时候没有人看得见它，事件白烧 CPU。
		  // 打开那一刻也当场校准一次——上次关面板时窗口可能是 1400×900，现在只有 800×700，
		  // 而 store.geom 记的是上一次的位置；不校准，✕ 和底部就先在屏幕外等着了。
		  useEffect(() => {
		    if (!s.open) return undefined
		    const fit = () => {
		      const shown = clampPanelGeom(store.geom, viewportSize())
		      const now = store.geom
		      // 只把**位置**收回视口，宽高不写回 store：宽高是"意图"（默认 1000×700，或用户
		      // 手拖的那一次），窗口临时变小（切全屏、插拔屏、DPI 变化）不该把面板永久缩成
		      // 一小块——那样窗口还原之后它再也回不到原样，而用户从没拖过它的边。
		      // 真正画出来的尺寸由渲染时现算（见下面 const geom = clampPanelGeom(...)），
		      // 所以"不写回"不等于"不夹"：任何时候画在屏幕上的那一块都在视口内。
		      if (shown.left !== now.left || shown.top !== now.top) {
		        set({ geom: Object.assign({}, now, { left: shown.left, top: shown.top }) })
		        return
		      }
		      // 位置没变也要重渲染一次：视口换了，宽高是渲染时现算的，不 set 就还是旧尺寸。
		      set({ geom: Object.assign({}, now) })
		    }
		    fit()
		    window.addEventListener('resize', fit)
		    return () => window.removeEventListener('resize', fit)
		  }, [s.open])

		  // 切书 / 切页签时把该页的数据补上。
		  //
		  // 以前这条只挂在 rail 的 onClick 上：停在风格页切书（下拉、新建、或者书被删掉
		  // 后 loadState 自己换到第一本）时 styleData 被清空、又没有人重新拉，
		  // 页面就一直停在"读取中…"，直到用户自己想起来点刷新。
		  useEffect(() => {
		    if (!s.open || !s.slug) return
		    if (s.tab === 'style' && !s.styleData && !s.styleBusy) loadStyle()
		    if (s.tab === 'skills' && !s.skillsData && !s.skillsBusy) loadSkills()
		  }, [s.open, s.slug, s.tab])

		  const startDrag = (event) => {
		    if (event.button !== 0) return
		    // 标题栏整块可拖，但下拉框/按钮/输入框自己要吃 mousedown：
		    // 这里以前无条件 preventDefault，结果「书名下拉」永远打不开——点一下毫无反应。
		    const target = event.target
		    if (target && typeof target.closest === 'function' && target.closest('select,option,button,input,textarea,a,label')) {
		      return
		    }
		    const panel = event.currentTarget.closest('.dsh-nv-panel')
		    if (!panel) return
		    const rect = panel.getBoundingClientRect()
		    const originX = event.clientX
		    const originY = event.clientY
		    const start = { left: rect.left, top: rect.top }
		    event.preventDefault()
		    const onMove = (e) => {
		      // 拖到哪儿都行，但**整块**必须留在视口里。
		      // 以前的边界是 `innerWidth - 240` / `innerHeight - 80`：它只保证"还能抓住标题栏"，
		      // 于是可以把右半边和底部整块推出屏幕——而那两条边上正好是 ✕ 和「共 N 章」。
		      // 现在交给 clampPanelGeom：拖到边缘就贴住，面板不会有一半在屏幕外。
		      //
		      // w/h 原样带回去：拖动只改位置。视口小的时候 clampPanelGeom 会把宽高压小，
		      // 但那是**显示**上的事（渲染时还会再算一次），不该把用户/默认的尺寸意图改掉。
		      const next = clampPanelGeom(
		        { ...store.geom, max: false, left: start.left + e.clientX - originX, top: start.top + e.clientY - originY },
		        viewportSize(),
		      )
		      set({ geom: Object.assign({}, next, { w: store.geom.w, h: store.geom.h }) })
		    }
		    const onUp = () => {
		      window.removeEventListener('mousemove', onMove)
		      window.removeEventListener('mouseup', onUp)
		    }
		    window.addEventListener('mousemove', onMove)
		    window.addEventListener('mouseup', onUp)
		  }

		  const startResize = (event) => {
		    if (event.button !== 0) return
		    event.preventDefault()
		    event.stopPropagation()
		    const originX = event.clientX
		    const originY = event.clientY
		    // 起点用**画出来的**宽高，不是 store 里的"意图"：窗口比面板窄的时候两者不一样
		    // （意图 1000、实际 784），拿意图当起点会让第一次拖动毫无反应——手感像卡住了。
		    const shown = clampPanelGeom(store.geom, viewportSize())
		    const startW = shown.w
		    const startH = shown.h
		    const onMove = (e) => {
		      // 先按可用下限兜一下（再小就没法用了），再夹进视口：
		      // clampPanelGeom 会把宽高收到"视口减两条缝"，并且把 left/top 往回拉——
		      // 于是"往右下角放大"不会把面板的右下角推到屏幕外（以前 `innerWidth - 24`
		      // 只管宽高上限，left/top 不动，放大到一定程度右半边就出界了）。
		      set({
		        geom: clampPanelGeom(
		          {
		            ...store.geom,
		            w: Math.max(560, startW + e.clientX - originX),
		            h: Math.max(380, startH + e.clientY - originY),
		          },
		          viewportSize(),
		        ),
		      })
		    }
		    const onUp = () => {
		      window.removeEventListener('mousemove', onMove)
		      window.removeEventListener('mouseup', onUp)
		    }
		    window.addEventListener('mousemove', onMove)
		    window.addEventListener('mouseup', onUp)
		  }

		  if (!s.open) return h('style', null, CSS)

		  const d = s.detail
		  const novels = (s.state && s.state.novels) || []
		  // 渲染时用的几何一律是**夹过**的那一份：打开那一刻、窗口 resize、拖拽/缩放之后都算。
		  // 这样即使以后某个入口忘了校准（比如新加一颗"恢复默认大小"），画出来的也一定在视口里——
		  // 面板画到看不见的地方是最难自查的故障：它长得完全正常，只是不在屏幕上。
		  const geom = clampPanelGeom(s.geom, viewportSize())
		  const style = geom.max
		    ? { left: 16, top: 16, width: 'calc(100vw - 32px)', height: 'calc(100vh - 32px)' }
		    : { left: geom.left, top: geom.top, width: geom.w, height: geom.h }

		  const tabs = [
		    { id: 'chapters', label: TEXT.tabChapters, icon: 'list' },
		    { id: 'stats', label: TEXT.tabStats, icon: 'chart' },
		    { id: 'outline', label: TEXT.tabOutline, icon: 'map' },
		    { id: 'bible', label: TEXT.tabBible, icon: 'cards' },
		    { id: 'threads', label: TEXT.tabThreads, icon: 'pin' },
		    { id: 'ledger', label: TEXT.tabLedger, icon: 'ledger' },
		    { id: 'style', label: TEXT.tabStyle, icon: 'brush' },
		    { id: 'skills', label: TEXT.tabSkills, icon: 'skill' },
		    { id: 'audit', label: TEXT.tabAudit, icon: 'check' },
		    { id: 'natural', label: TEXT.tabNatural, icon: 'brush' },
		    { id: 'path', label: TEXT.tabPath, icon: 'folder' },
		  ]

		  const content =
		    !d && !s.busy && s.state && !novels.length
		      ? h(EmptyState)
		      : s.tab === 'chapters'
		        ? s.readerNo
		          ? h(Reader)
		          : s.cardNo
		            ? h(ChapterCard)
		            : h(ChapterList)
		        : s.tab === 'stats'
		          ? h(StatsTab)
		          : s.tab === 'outline'
		            ? h(OutlineTab)
		            : s.tab === 'bible'
		              ? h(BibleTab)
		              : s.tab === 'threads'
		                ? h(ThreadsTab)
		                : s.tab === 'ledger'
		                  ? h(LedgerTab)
		                  : s.tab === 'style'
		                    ? h(StyleTab)
		                    : s.tab === 'skills'
		                      ? h(SkillsTab)
		                      : s.tab === 'audit'
		                      ? h(AuditTab)
		                      : s.tab === 'natural'
		                        ? h(NaturalTab)
		                        : h(PathTab)

		  return h(
		    React.Fragment,
		    null,
		    h('style', { key: 'css' }, CSS),
		    h(
		      'div',
		      { className: 'dsh-nv-layer', key: 'layer' },
		      h(
		        'div',
		        { className: 'dsh-nv-panel', style },
		        h(
		          'div',
		          { className: 'dsh-nv-head', onMouseDown: startDrag, title: ZH ? '拖动移动面板' : 'Drag to move' },
		          h('div', { className: 'dsh-nv-title' }, h(Icon, { name: 'book' }), h('span', null, TEXT.title)),
		          novels.length > 1
		            ? h(
		                'select',
		                {
		                  className: 'dsh-nv-sel',
		                  value: s.slug || '',
		                  onChange: (e) => {
		                    const slug = e.target.value
		                    // 换书要把"属于上一本书的视图状态"全部清掉，包括搜索框和状态筛选：
		                    // 在 A 书搜了"张三"再切到 B，章表会显示"没有符合条件的章"——
		                    // 看着像新书是空的。编辑器也要关掉，否则保存会写进新书。
		                    set({
		                      slug,
		                      readerNo: null,
		                      cardNo: null,
		                      chapter: null,
		                      audit: null,
		                      natural: null,
		                      naturalError: '',
		                      ctx: null,
		                      styleData: null,
		                      styleConflict: null,
		                      editor: null,
		                      q: '',
		                      statusFilter: 'all',
		                    })
		                    loadNovel(slug, false)
		                  },
		                },
		                novels.map((n) => h('option', { key: n.slug, value: n.slug, title: n.title }, n.title)),
		              )
		            : d
		              ? h('span', { className: 'dsh-nv-kv' }, `《${d.title}》 · ${shortDate(d.updatedAt)}`)
		              : null,
		          h('div', { className: 'dsh-nv-spacer' }),
		          // 新建入口放在顶栏常驻：书库为空时它是唯一的出路，有书时它是"再开一本"。
		          h(
		            'button',
		            { type: 'button', className: 'dsh-nv-btn', title: ZH ? '新建一本书' : 'New book', onClick: openNewBook },
		            ZH ? '＋ 新书' : '+ New',
		          ),
		          h(SurfaceSwitch, null),
		          s.readerNo
		            ? h(
		                'button',
		                {
		                  type: 'button',
		                  className: 'dsh-nv-btn',
		                  onClick: () => set({ readerNo: null, chapter: null }),
		                },
		                ZH ? '返回章表' : 'Back to list',
		              )
		            : null,
		          h(
		            'button',
		            {
		              type: 'button',
		              className: 'dsh-nv-iconbtn',
		              title: geom.max ? (ZH ? '还原' : 'Restore') : ZH ? '最大化' : 'Maximize',
		              onClick: () => set({ geom: { ...store.geom, max: !geom.max } }),
		            },
		            geom.max ? '❐' : '⛶',
		          ),
		          h(
		            'button',
		            {
		              type: 'button',
		              className: 'dsh-nv-iconbtn',
		              title: TEXT.close,
		              // 关面板走 closePanel：浮层（autoDialog / newBook / pool）要一起收，
		              // 否则下次开面板它们会自己冒出来（见 closePanel 的说明）。
		              onClick: () => closePanel(),
		            },
		            '✕',
		          ),
		        ),
		        h(Progress),
		        // 顶栏下面那条常驻的租约提示：设置面板要"点开关"才出得来，而最需要看它的那一刻
		        // 恰恰是开关已经亮着（那时候点开关只会把它关掉）；手机上也没法悬停。
		        h(LeaseStrip),
		        // 导出缺章那一段挂在这里（面板级，不在任何 tab 里）：导出按钮在「文件」页，
		        // 而"拿着成品去投稿"这件事往往发生在切走之后——挂在 tab 里，一切页签它就没了。
		        h(ExportNotice),
		        s.error ? h('div', { className: 'dsh-nv-err' }, s.error) : null,
		        h(
		          'div',
		          { className: 'dsh-nv-body' },
		          h(
		            'div',
		            { className: 'dsh-nv-rail' },
		            tabs.map((tab) =>
		              h(
		                'button',
		                {
		                  key: tab.id,
		                  type: 'button',
		                  className: 'dsh-nv-railbtn',
		                  'data-active': s.tab === tab.id ? 'true' : 'false',
		                  onClick: () => {
		                    set({ tab: tab.id })
		                    if (tab.id === 'chapters') set({ readerNo: null, cardNo: null })
		                    if (tab.id === 'style' && !store.styleData) loadStyle()
		                    if (tab.id === 'skills' && !store.skillsData) loadSkills()
		                  },
		                },
		                h('span', { 'aria-hidden': 'true' }, h(Icon, { name: tab.icon })),
		                h('span', null, tab.label),
		              ),
		            ),
		            h('div', { style: { flex: 1 } }),
		            d
		              ? h(
		                  'button',
		                  {
		                    type: 'button',
		                    className: 'dsh-nv-railbtn',
		                    title: promptFor(d),
		                    onClick: () => copyText(promptFor(d)),
		                  },
		                  h('span', { 'aria-hidden': 'true' }, h(Icon, { name: 'pen' })),
		                  h('span', null, ZH ? '续写' : 'Continue'),
		                )
		              : null,
		          ),
		          h('div', { className: 'dsh-nv-main' }, h('div', { className: 'dsh-nv-scroll' }, content)),
		        ),
		        h(
		          'div',
		          { className: 'dsh-nv-foot' },
		          d
		            ? h(
		                'span',
		                null,
		                ZH
		                  ? `共 ${d.summary.chapters.total} 章 · 待写 ${d.summary.chapters.planned} · 待修 ${d.summary.chapters.draft}`
		                  : `${d.summary.chapters.total} ch · planned ${d.summary.chapters.planned} · draft ${d.summary.chapters.draft}`,
		              )
		            : h('span', null, ''),
		          h('div', { className: 'dsh-nv-spacer' }),
		          d ? h('button', { type: 'button', className: 'dsh-nv-btn', onClick: () => copyText(promptFor(d)) }, TEXT.copyNext) : null,
		        ),
		        s.toast ? h('div', { className: 'dsh-nv-toast' }, s.toast) : null,
		        h(EditorModal),
		        h(AutoDialog),
		        h(NewBookDialog),
		        s.poolOpen ? h(PoolModal, { kind: store.poolKind || 'style' }) : null,
		        geom.max
		          ? null
		          : h('div', {
		              className: 'dsh-nv-resize',
		              onMouseDown: startResize,
		              title: ZH ? '拖动改大小' : 'Resize',
		              style: {
		                position: 'absolute',
		                right: 2,
		                bottom: 2,
		                width: 14,
		                height: 14,
		                cursor: 'nwse-resize',
		                background:
		                  'linear-gradient(135deg, transparent 45%, var(--dsw-alias-border-l2,#d1d5db) 46%, var(--dsw-alias-border-l2,#d1d5db) 56%, transparent 57%)',
		              },
		            }),
		      ),
		    ),
		  )
		}

		// ---------------------------------------------------------------------------
		// 注册
		// ---------------------------------------------------------------------------

		module.exports = {
		  inject: ['slots'],
		  apply(ctx) {
		    const disposers = []
		    // 语言开关挂在这里而不是模块顶层：模块只加载一次，但 apply 的 effect
		    // 管生命周期——插件被停用时 observer 必须一起断掉，否则它还会去写
		    // 一个已经没人看的状态。
		    disposers.push(watchLocale())
		    if (ctx.slots && typeof ctx.slots.inject === 'function') {
		      // ---- 侧栏入口：label 是注册快照，换语言只能重注册（见 reloadEntry 上方）----
		      // 句柄要能换：每次语言变化都会 dispose 旧的再开一条新的，所以这里存
		      // “当前那条”，卸载时才拿得到真正活着的那个——否则切过几次语言之后，
		      // disposers 里躺着的是已经被 dispose 过的旧句柄，新注册的那条会漏在
		      // fiber 上（插件停用了入口还在）。
		      let entryDispose = null
		      // 当前这条注册上写的 label；null = 还没真正注册（inject 的 callback 尚未运行）。
		      // 用它做“文案没变就不重挂”的判断：zh-CN → zh-TW 这种切换 TEXT.title 是同一个。
		      let mountedLabel = null
		      const mountEntry = () => {
		        entryDispose = ctx.slots.inject('sidebar.footer.action', () => {
		          // 这里读 TEXT.title 而不是外面传进来的常量：callback 可能在声明
		          // 迟到时才运行，那时候的 TEXT 才是当下那份文案。
		          mountedLabel = TEXT.title
		          return ctx.slots.register(
		            { name: 'sidebar.footer.action', id: 'dsh-novelist', order: 24, label: mountedLabel },
		            EntryButton,
		          )
		        })
		      }
		      mountEntry()
		      const reload = () => {
		        if (!entryDispose || mountedLabel === TEXT.title) return
		        try {
		          entryDispose()
		        } catch {
		          /* 已经卸载 */
		        }
		        entryDispose = null
		        mountedLabel = null
		        mountEntry()
		      }
		      reloadEntry = reload
		      disposers.push(() => {
		        // 清之前先认一下是不是自己：apply 被重复调用时，旧闭包不能把新把手清掉。
		        if (reloadEntry === reload) reloadEntry = null
		        const dispose = entryDispose
		        entryDispose = null
		        mountedLabel = null
		        if (dispose) dispose()
		      })
		      disposers.push(
		        ctx.slots.inject('shell.overlay', () =>
		          ctx.slots.register({ name: 'shell.overlay', id: 'dsh-novelist-panel', order: 60 }, Panel),
		        ),
		      )
		    }
		    ctx.effect(
		      () => () => {
		        for (const dispose of disposers) {
		          try {
		            dispose()
		          } catch {
		            /* 已卸载 */
		          }
		        }
		      },
		      'dsh-novelist: client entries',
		    )
		  },
		}

		return module.exports;
	}
});
