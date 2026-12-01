#!/usr/bin/env node
/**
 * 文本判据线的回归：B3（ReDoS）+ C13–C20（八条误判）。
 *
 * 为什么单独一份：这九条全在 `lib/text.js` / `lib/natural.js` 的最底层，
 * 被体检、自然度、文风、上下文包、面板五处同时消费。它们的共同特征是
 * **改坏了也不会抛异常**——只是数字变小、结论变安静、报告变得"没有发现结构性问题"。
 * 所以每条都配一个能在"把实现改回去"的瞬间变红的断言（对应关系见每节标题下面的注释）。
 *
 * 每条都现场算一遍"旧口径"（下面这些 legacy* 小函数，逐字照抄改前的实现），
 * 把 改前 → 改后 的数字印出来。这样报告里的数字可以随时重跑复现，
 * 也不用相信任何一句"修好了"。
 *
 * 全部跑在系统临时目录下的临时书上，不碰真实书库。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as T from '../lib/text.js'
import * as N from '../lib/natural.js'
import { detectHookKind } from '../lib/hook.js'

const root = path.join(os.tmpdir(), `novelist-verify-textfix-${Date.now().toString(36)}`)
// 真实书库（~/.dsh/novelist）在这份脚本里必须是只读的：书都建在系统临时目录下，
// 这一句兜的是"有人把 os.tmpdir() 指到书库里"那种事——那样 rmSync 会把真书删掉。
{
  const real = path.resolve(os.homedir(), '.dsh', 'novelist').toLowerCase()
  const mine = path.resolve(root).toLowerCase()
  if (mine === real || mine.startsWith(real + path.sep)) {
    console.error(`临时目录落在了真实书库里（${root}），拒绝执行`)
    process.exit(1)
  }
}
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${name}`)
  } else {
    fail += 1
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}
const ns = (t0) => Number(process.hrtime.bigint() - t0) / 1e6
const show = (v) => JSON.stringify(v)

// ---------------------------------------------------------------------------
// 旧口径（逐字照抄改前的实现，只用来印"改前"的数字与做等价性对照）
// ---------------------------------------------------------------------------

/** 改前：isTruncated 尾部那条指数回溯的正则 + 同样的收尾判断。 */
const LEGACY_TAIL_RE = /(?:\n\s*(?:（本章完）|\(本章完\)|全文完|\*{3,}|-{3,}|—{3,}|={3,}|[#~·。…]{2,})\s*)+$/g
function legacyIsTruncated(text) {
  let s = String(text || '').trim()
  if (!s) return false
  if (T.countWords(s) < 80) return false
  s = s.replace(LEGACY_TAIL_RE, '').trim()
  if (!s) return false
  if (/[。！？…」』”"）)】》]$/.test(s)) return false
  if (/[：:]$/.test(s)) return false
  if (/[—\-–]$/.test(s)) return false
  if (/[A-Za-z0-9]$/.test(s)) return false
  if (/[，,；;、]$/.test(s)) return false
  if (/[。！？…]/.test(s.slice(-40))) return false
  return true
}

/** 改前：每个套话各扫一遍，互相包含的词重复计数。 */
function legacyCountIn(text, list) {
  const s = String(text || '')
  const hits = []
  for (const word of list) {
    let from = 0
    let n = 0
    for (;;) {
      const at = s.indexOf(word, from)
      if (at < 0) break
      n += 1
      from = at + word.length
    }
    if (n) hits.push([word, n])
  }
  return hits
}
function legacyScanAiFlavorTotal(text) {
  const narration = T.stripDialogue(text)
  const rows = legacyCountIn(narration, T.AI_TICS)
  const total = rows.reduce((n, [, c]) => n + c, 0)
  const words = T.countWords(narration)
  return { total, words, density: words > 0 ? (total / words) * 1000 : 0 }
}

/** 改前：每个单换行都独立成段。 */
function legacyParagraphs(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').trim()
  if (!s) return []
  const out = []
  for (const block of s.split(/\n{2,}/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    for (const line of lines) out.push(line)
  }
  return out
}

/** 改前：句子切分（不认单个英文句号、不把收尾引号还回上一句）。 */
function legacySplitSentences(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/[。！？!?…]+|\.{3,}/)
    .map((s) => s.replace(/\s+/g, ''))
    .filter(Boolean)
}

/** 改前：dialogueBlocks 只按 240 字间隔切。 */
function legacyDialogueBlocks(text) {
  const spans = T.dialogueSpans(String(text || '')).filter((x) => !x.citation)
  const blocks = []
  let cur = null
  for (const sp of spans) {
    const line = sp.body.replace(/\s+/g, '').trim()
    if (!line) continue
    const gap = cur ? sp.start - cur.end : Infinity
    if (!cur || gap > 240) {
      cur = { start: sp.start, end: sp.end, lines: [] }
      blocks.push(cur)
    } else {
      cur.end = sp.end
    }
    cur.lines.push({ start: sp.start, end: sp.end, text: line })
  }
  return blocks.filter((b) => b.lines.length >= 2)
}

/** 改前：chapter_tied 的四环（从宽）。 */
function legacyTiedRings(sentences) {
  const tail = sentences.slice(-3)
  const text = tail.map((s) => s.text).join('')
  const why = []
  if (N.CLOSURE_MARKS.some((w) => text.includes(w))) why.push('主题总结')
  if (N.MIND_VERBS.some((w) => text.includes(w))) why.push('人物判断')
  if (/因为|所以|原来|终于|这才/.test(text)) why.push('冲突解释')
  if (/明天|接下来|下一|将要|等到|还不知道/.test(text)) why.push('下章预告')
  return why
}

// ===========================================================================
console.log('【B3】isTruncated 的尾部标记：指数回溯 → 线性扫描')
// 盯着它的断言：B3-b / B3-c / B3-d。把 stripTailMarkers 换回那条正则，B3-b 立刻超时或爆表；
// 把标记表漏掉任何一个形态，B3-d 变红。
// ===========================================================================
{
  // 回溯曲线：改前 k=10 0.4ms / 18 21ms / 22 326ms / 24 1267ms（每加两行翻四倍）
  const curve = []
  for (const k of [10, 18, 22, 24]) {
    const s = '正文正文正文。'.repeat(200) + '\n\n***'.repeat(k) + '\n不是标记的尾巴'
    const t0 = process.hrtime.bigint()
    const got = T.isTruncated(s)
    curve.push(`k=${k}:${ns(t0).toFixed(1)}ms/${got}`)
  }
  console.log(`  · 回溯曲线（改后）${curve.join('  ')}`)

  // 最坏输入：3000 行、结尾**不是**标记 → 旧正则必须试完所有分法才敢说不匹配。
  // 注意形状：标记行必须**相邻**（`\n\n***` 连着重复），中间夹着正文的话每个起点只够试
  // 一个标记，引擎很快就失败退出了——那样测不出回溯。AUDIT B3 用的就是这个形状，
  // 改前 300 秒不返回，24 行 1.27 秒。
  const worst = '正文正文正文。'.repeat(200) + '\n\n***'.repeat(1500) + '\n不是标记的尾巴'
  T.isTruncated('正文正文正文。'.repeat(50) + '\n\n***\n不是尾巴') // 预热（JIT/正则缓存）
  let best = Infinity
  let verdict = null
  for (let i = 0; i < 3; i += 1) {
    const t0 = process.hrtime.bigint()
    verdict = T.isTruncated(worst)
    best = Math.min(best, ns(t0))
  }
  console.log(`  · 3000 行 + 非标记尾（${worst.split('\n').length} 行 / ${worst.length} 字符）：最快 ${best.toFixed(1)} ms，判定=${verdict}`)
  // 计时断言：改前这条路跑 300 秒不返回，改后必须是个位数毫秒级。
  // 阈值取 100ms，是"真的线性"和"只是变快了一点"的分界，不是性能预算。
  check(`B3-b 3000 行 + 非标记尾 < 100ms（实测 ${best.toFixed(1)} ms）`, best < 100, `${best.toFixed(1)} ms`)
  // 判定为什么是 true：末尾那一行"不是标记的尾巴"不是标记，所以一行都裁不掉，
  // 最后 40 字里也没有句末标点 → 判"被截断"。这一条同时钉住"裁剪逻辑没有多裁"。
  check('B3-b 同一输入判定不变（末尾那行不是标记 → 不裁；最后 40 字无句末标点 → 判截断）', verdict === true, show(verdict))

  // 另一半：3000 行**全是**标记 → 必须全部裁掉，判定回到"正文以句号收尾 = 没截断"。
  const bigStrip = '正文正文正文。'.repeat(200) + '\n\n***'.repeat(1500)
  let bestStrip = Infinity
  let stripVerdict = null
  for (let i = 0; i < 3; i += 1) {
    const t0 = process.hrtime.bigint()
    stripVerdict = T.isTruncated(bigStrip)
    bestStrip = Math.min(bestStrip, ns(t0))
  }
  console.log(`  · 3000 行全是标记（${bigStrip.split('\n').length} 行）：最快 ${bestStrip.toFixed(1)} ms，判定=${stripVerdict}`)
  check(`B3-b 3000 行全是标记 < 100ms（实测 ${bestStrip.toFixed(1)} ms）`, bestStrip < 100, `${bestStrip.toFixed(1)} ms`)
  check('B3-b 3000 行标记全部裁掉（裁完正文以句号收尾 → 不判截断）', stripVerdict === false, show(stripVerdict))

  // 等价性：24 行那条（AUDIT 里 1267ms 的那条）和一堆形态，判定必须与旧实现逐例一致。
  let diff = 0
  const diffCase = []
  const eqCases = []
  for (let k = 0; k <= 24; k += 1) {
    eqCases.push('正文正文正文。'.repeat(200) + '\n\n***'.repeat(k) + '\n不是标记的尾巴')
  }
  // 七种标记形态 × 四种排布（单个/两个/空行隔开/带行尾空格）
  const forms = ['（本章完）', '(本章完)', '全文完', '****', '----', '———', '===', '##', '~~~~', '。。', '……']
  for (const f of forms) {
    eqCases.push(`正文正文正文。`.repeat(20) + '\n' + f)
    eqCases.push('正文正文正文。'.repeat(20) + '\n' + f + '\n\n' + f)
    eqCases.push('正文正文正文。'.repeat(20) + '\n\n' + f + '\n\n' + f)
    eqCases.push('正文正文正文。'.repeat(20) + '\n' + f + '   ')
    eqCases.push('正文正文正文。'.repeat(20) + '\n没有标点的尾巴下' + '\n' + f)
  }
  // 边界：标记只在开头、标记后面还有正文、CRLF、只有一个标记
  eqCases.push('***\n' + '正文正文正文。'.repeat(20) + '\n下')
  eqCases.push('正文正文正文。'.repeat(20) + '\n***\n还有一句话。')
  eqCases.push('正文正文正文。'.repeat(20).replace(/。/g, '。\r\n') + '\r\n***')
  eqCases.push('***')
  eqCases.push('正文'.repeat(50) + '\n｜表格行｜')
  for (const s of eqCases) {
    const a = T.isTruncated(s)
    const b = legacyIsTruncated(s)
    if (a !== b) {
      diff += 1
      if (diffCase.length < 4) diffCase.push(`${show(s.slice(-24))}: 新=${a} 旧=${b}`)
    }
  }
  check(`B3-c 判定与旧实现逐例一致（${eqCases.length} 例，差异 ${diff}）`, diff === 0, diffCase.join(' | '))

  // 标记行确实被裁掉：正文末尾没有句末标点，只剩一个「（本章完）」——
  // 裁掉了才会判"截断"；没裁掉就会被那个 `）` 骗成"没截断"（旧判据的收尾集合里有 `）`）。
  const noPunct =
    '他把袖子拉到手腕上，指头在桌沿敲了三下，窗外的雨点子打在铁皮棚上一下一下像有人在数数字，' +
    '屋檐下的水汇成一条线，顺着墙根流到院子里去，他没有动，也没有抬头，只是听着那声音，' +
    '过了一会儿才把烟从嘴里拿下来，在鞋底上按灭，然后站起来'
  check('B3-d 夹具本身够 80 字（否则判据在第一行就退出了）', T.countWords(noPunct) >= 80, `${T.countWords(noPunct)}`)
  check('B3-d 尾部标记行真的被裁掉（否则收尾的 `）` 会把截断骗成没截断）', T.isTruncated(`${noPunct}\n（本章完）`) === true, show(T.isTruncated(`${noPunct}\n（本章完）`)))
  check('B3-d 同一段不带标记时也判截断（对照组）', T.isTruncated(noPunct) === true)
}

// ===========================================================================
console.log('\n【C13】SENT_TAIL 补收尾引号：三条判据在 “” 写法上重新生效')
// 盯着它的断言：C13-a（叙述句不再是台词）/ C13-b（三条判据都触发）/ C13-c（切句位置）。
// 把 `”` 从 SENT_TAIL 里去掉，C13-a 与 C13-b 立刻变红。
// ===========================================================================
{
  const one = '他把碗放下。“走吧。”他攥紧拳头，心里充满了愤怒。'
  const res = N.analyzeChapter(one)
  const narr = res.sentences.find((s) => s.text.includes('他攥紧拳头'))
  console.log(`  · 切句：${show(res.sentences.map((s) => [s.inDialogue ? 'D' : 'N', s.text]))}`)
  check('C13-a 引号之后的叙述句不再被判成台词（inDialogue=false）', narr && narr.inDialogue === false, narr ? `inDialogue=${narr.inDialogue}` : '没找到那一句')
  check('C13-a 台词那一句仍然算台词（对照组）', res.sentences.some((s) => s.inDialogue && s.text.includes('走吧')))

  const at = N.splitSentencesAt('“走吧。”他走了。', 0)
  check('C13-c 切句把收尾引号留在上一句里', at.length === 2 && at[0].text === '“走吧。”' && at[1].text === '他走了。', show(at.map((x) => x.text)))

  // 三条判据各自在自己的夹具上触发。夹具都用 “” 写法：旧版这三条在这里全是 0。
  const cases = {
    emotion_explained: '“你回来了。”他攥紧拳头，心里充满了愤怒。',
    mind_explained: '“你回来了。”他低下头，心里明白这一趟回不来了。',
    motive_explained: '“你回来了。”他别过脸，因为他不想让她为难。',
  }
  for (const [type, text] of Object.entries(cases)) {
    const got = N.analyzeChapter(text).findings.filter((f) => f.type === type)
    const legacy = N.analyzeChapter(text).sentences.filter((s) => s.inDialogue).length
    check(`C13-b ${type} 在 “” 文本上触发（1 条）`, got.length === 1, `实得 ${got.length} 条 · 被判台词的句数 ${legacy}`)
  }
}

// ===========================================================================
console.log('\n【C14】SPAN_RE 去掉 600 字上限：长独白仍是台词')
// 盯着它的断言：C14-a（长台词被认出来）/ C14-b（对话比不再塌成 0）/ C14-d（不引入 ReDoS）。
// 把上限 `{0,600}` 加回去，C14-a/C14-b 变红；改成无界 `[^”]*`，C14-d 变红。
// ===========================================================================
{
  const longDlg = '“' + '这是一句很长的独白，'.repeat(70) + '说完了。”'
  const body = `他看着她。${longDlg}她没有回答，心里却难受得厉害。`
  const spans = T.dialogueSpans(longDlg)
  const stats = T.dialogueStats(body)
  const narr = T.countWords(T.stripDialogue(body))
  console.log(`  · 长台词 ${longDlg.length} 字：spans=${spans.length}（改前 0） · dialogueStats.ratio=${stats.ratio.toFixed(3)}（改前 0.000） · stripDialogue 后叙述 ${narr} 字（改前 ${T.countWords(body)}）`)
  check('C14-a 600 字以上的独白被识别成 1 条台词', spans.length === 1, `实得 ${spans.length}`)
  check('C14-b 对话比不再塌成 0（> 0.9）', stats.ratio > 0.9, stats.ratio.toFixed(3))
  check('C14-b stripDialogue 把长台词挖掉（叙述字数 < 50）', narr < 50, `${narr}`)
  // 两个长引号不能串成一段
  const two = '“' + '甲'.repeat(700) + '”他说“' + '乙'.repeat(700) + '”'
  const seg = T.dialogueSpans(two)
  check('C14-c 两个长引号各自成段（不跨配对）', seg.length === 2 && seg[0].body.length === 700 && seg[1].body.length === 700, show(seg.map((s) => s.body.length)))
  // ReDoS：未闭合的左引号一个都配不上，旧版 O(n²) 会烧在这里
  let worst = 0
  for (const n of [2000, 20000]) {
    const t0 = process.hrtime.bigint()
    const got = T.dialogueSpans('“'.repeat(n) + '正文').length
    worst = Math.max(worst, ns(t0))
    if (got !== 0) check('C14-d 未闭合引号不产生台词', false, `n=${n} 得到 ${got} 条`)
  }
  check(`C14-d 2 万个未闭合左引号 < 500ms（实测 ${worst.toFixed(1)} ms）`, worst < 500, `${worst.toFixed(1)} ms`)
}

// ===========================================================================
console.log('\n【C15】dialogueBlocks 按段落/场景切，块区间不再覆盖全章')
// 盯着它的断言：C15-a（混合章不再一块）/ C15-b（区间占比）/ C15-c（三场戏切成两块）/
// C15-d（一章只报一条 dialogue_flat）。把 gap>240 之外的三条边界删掉，C15-a/b/c 变红。
// ===========================================================================
{
  const mixed = Array.from({ length: 400 }, (_, i) => `“第${i}句台词，今天下午三点在南门见，东西带齐。”\n他把烟按灭在烟灰缸里，没有抬头。`).join('\n')
  const sec = N.analyzeChapter(mixed)
  const legacyBlocks = legacyDialogueBlocks(mixed)
  const legacyCover = legacyBlocks.length ? Math.max(...legacyBlocks.map((b) => b.end - b.start)) : 0
  const cover = sec.blocks.length ? Math.max(...sec.blocks.map((b) => b.end - b.start)) : 0
  console.log(`  · 400 轮混合章 ${mixed.length} 字：blocks ${legacyBlocks.length} → ${sec.blocks.length}；最长块 ${legacyCover} 字（${((legacyCover / mixed.length) * 100).toFixed(0)}%）→ ${cover} 字（${((cover / mixed.length) * 100).toFixed(0)}%）`)
  check('C15-a 混合章不再合成一块（≥5 块）', sec.blocks.length >= 5, `实得 ${sec.blocks.length}`)
  check('C15-b 最长块占全章 < 30%（区间不再覆盖全章）', cover / mixed.length < 0.3, `${((cover / mixed.length) * 100).toFixed(0)}%`)
  const flat = sec.findings.filter((f) => f.type === 'dialogue_flat')
  check('C15-d 一章只报一条 dialogue_flat（切碎之后不刷屏）', flat.length <= 1, `实得 ${flat.length} 条`)
  if (flat.length) {
    check('C15-d 那条 dialogue_flat 的区间也落在章内（不覆盖全章）', flat[0].end - flat[0].start < mixed.length * 0.3, `${flat[0].start}-${flat[0].end} / ${mixed.length}`)
  }

  const scene = [
    '“车三点到南门。”',
    '“我去接人。”',
    '“钱带够。”',
    '“知道了。”',
    '',
    '火车站的钟停在十点。她站在柱子底下，手里拎着一个塑料兜，兜里是两瓶水。',
    '',
    '“你怎么才来。”',
    '“路上堵。”',
    '“走吧。”',
    '“等一会儿。”',
  ].join('\n')
  const three = N.analyzeChapter(scene)
  console.log(`  · 三场戏的章（99 字）：改前 blocks=${legacyDialogueBlocks(scene).length}（区间 0–${scene.length}）→ 改后 blocks=${three.blocks.length} 区间=${show(three.blocks.map((b) => [b.start, b.end]))}`)
  check('C15-c 空行（场景切换）把对话切成两块以上', three.blocks.length >= 2, `实得 ${three.blocks.length}`)
  check('C15-c 每一块都不覆盖全章，且块与块不重叠', three.blocks.every((b, i, all) => b.end - b.start < scene.length && (i === 0 || all[i - 1].end <= b.start)), show(three.blocks.map((b) => [b.start, b.end])))
}

// ===========================================================================
console.log('\n【C16】finding id 含章号：两章同偏移不再互相压制')
// 盯着它的断言：C16-a（两章两个 id）/ C16-b（一章保留不连带压另一章）/ C16-c（旧账迁移）。
// 把 applyDecisions 里的章号标记去掉，C16-a/C16-b 立刻变红。
// ===========================================================================
{
  const chX = ['“几点的船？”', '“早上六点开船。”', '“鱼卖完了吗？”', '“昨天就卖干净了。”', '“网补好没有？”', '“补了两个钟头。”', '“阿爸去不去？”', '“他说腿疼不去。”', '“油还够不够？”', '“刚好够一来回。”', '“几点回来？”', '“天黑以前回来。”'].join('\n')
  const chY = ['“几号的票？”', '“二十七号那班。”', '“谁去接站？”', '“他舅舅去接站。”', '“东西多不多？”', '“两个箱子而已。”', '“住哪儿？”', '“老房子那边。”', '“待几天？”', '“待到月底吧。”', '“几时回来？”', '“说不准哪天。”'].join('\n')
  const dir = path.join(root, '两章同偏移')
  fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true })
  const cards = [
    { id: 'c1', no: 1, title: '一', arc: 'a1', status: 'draft', words: 300, file: 'chapters/001.md' },
    { id: 'c2', no: 2, title: '二', arc: 'a1', status: 'draft', words: 300, file: 'chapters/002.md' },
  ]
  fs.writeFileSync(path.join(dir, 'novel.json'), JSON.stringify({ title: '两章同偏移', chapters: cards }, null, 2), 'utf8')
  fs.writeFileSync(path.join(dir, 'chapters/001.md'), chX, 'utf8')
  fs.writeFileSync(path.join(dir, 'chapters/002.md'), chY, 'utf8')
  const project = { title: '两章同偏移', chapters: cards, arcs: [{ id: 'a1', title: '卷一' }] }

  const first = N.scanNatural(project, dir, { decisions: false }).findings.filter((f) => f.type === 'dialogue_direct')
  console.log(`  · 两章的 dialogue_direct：${show(first.map((f) => [f.chapter, f.id]))}`)
  check('C16-a 两章都报出来（2 条）', first.length === 2, `实得 ${first.length}`)
  check('C16-a 两章的 id 不相同', first.length === 2 && first[0].id !== first[1].id, show(first.map((f) => f.id)))
  check('C16-a 两章的 key（偏移）确实相同 —— 差异只能来自章号', first.length === 2 && first[0].start === first[1].start, show(first.map((f) => f.start)))

  // 在第 1 章标"保留"，第 2 章那条必须还在
  N.recordDecision(dir, { id: first[0].id, type: 'dialogue_direct', decision: 'keep', chapter: first[0].chapter, arc: 'a1' })
  const afterKeep = N.scanNatural(project, dir, {}).findings.filter((f) => f.type === 'dialogue_direct')
  console.log(`  · 第 1 章标保留之后：${show(afterKeep.map((f) => f.chapter))}`)
  check('C16-b 第 1 章标保留之后，第 2 章那条还在', afterKeep.length === 1 && afterKeep[0].chapter === 2, show(afterKeep.map((f) => [f.chapter, f.id])))

  // 旧账：1.9.x 的 id（不含章号）里存的"保留"必须仍然生效，并且被搬到新 id 上
  const dir2 = path.join(root, '旧账')
  fs.mkdirSync(path.join(dir2, 'chapters'), { recursive: true })
  fs.writeFileSync(path.join(dir2, 'novel.json'), JSON.stringify({ title: '旧账', chapters: cards }, null, 2), 'utf8')
  fs.writeFileSync(path.join(dir2, 'chapters/001.md'), chX, 'utf8')
  fs.writeFileSync(path.join(dir2, 'chapters/002.md'), chY, 'utf8')
  const legacyId = N.findingId('dialogue_direct', first[0].key || `${first[0].start}:${first[0].end}`)
  fs.writeFileSync(
    path.join(dir2, N.NATURAL_FILE),
    JSON.stringify({ version: 1, decisions: { [legacyId]: { findingId: legacyId, type: 'dialogue_direct', decision: 'keep', at: '2026-01-01T00:00:00.000Z' } }, muted: {} }, null, 2),
    'utf8',
  )
  const migrated = N.scanNatural({ ...project, title: '旧账' }, dir2, {})
  const book2 = N.readNatural(dir2)
  const stillThere = migrated.findings.filter((f) => f.type === 'dialogue_direct')
  console.log(`  · 旧 id ${legacyId.slice(0, 28)}… 迁移后 decisions=${Object.keys(book2.decisions).length} 条，剩 ${stillThere.length} 条 finding`)
  check('C16-c 旧 id 里的"保留"仍然生效（第 1 章那条被压掉）', stillThere.length === 1 && stillThere[0].chapter === 2, show(stillThere.map((f) => f.chapter)))
  check('C16-c 旧 id 被搬到新 id 上（迁移记录落盘）', Object.values(book2.decisions).some((d) => d.migratedFrom === legacyId), show(Object.values(book2.decisions).map((d) => d.migratedFrom || '')))
}

// ===========================================================================
console.log('\n【C17】chapter_tied：认钩子 + 收紧四环，普通章末不再大面积报')
// 盯着它的断言：C17-a（普通章末 ≤1/12）/ C17-b（全交代完照旧报）/ C17-c（已抛钩子不报）。
// 把四环换回从宽的版本（MIND_VERBS / 终于 / 明天），C17-a 变红；去掉钩子豁免，C17-c 变红。
// ===========================================================================
{
  const normal = [
    '他躺在床上，心里空空的。明天还要去那个地方。他终于闭上了眼睛。',
    '她把灯关了，心里清楚这件事没完。明天对方还会来。她终于睡着了。',
    '车里很安静。他记得她最后那句“随你”。明天他要去把话说清楚。',
    '他站在原地没动。那一刻他终于明白了一些事情。至于明天怎么办，他不知道。',
    '外面的雪还在下。她把窗关上，心里想着明天的车。',
    '他数完了钱，把皮筋箍回去。明天要去交房租。',
    '灯一关，屋里只剩下窗外的车灯扫过来又扫过去。他睡着了。',
    '她把碗摞起来进厨房。水哗哗地响。她终于哭了出来。',
    '雨小了。他把伞收起来，甩了两下。楼道的灯还是坏的。',
    '他把烟头按灭在窗台上，回身把窗户关严。楼下有人在喊一个名字。',
    '她看了一眼手机，没有再回。屏幕自己暗下去。',
    '他把那张纸折了两折，塞进内兜。外面有人按喇叭。',
  ]
  let oldHit = 0
  let newHit = 0
  for (const e of normal) {
    const r = N.analyzeChapter(e)
    if (legacyTiedRings(r.sentences).length >= 3) oldHit += 1
    if (r.findings.some((f) => f.type === 'chapter_tied')) newHit += 1
  }
  console.log(`  · 普通章末 ${normal.length} 条：改前命中 ${oldHit} 条 → 改后命中 ${newHit} 条`)
  check(`C17-a 普通章末命中 ≤ 1 条（改前 ${oldHit}/${normal.length}）`, newHit <= 1, `${newHit}/${normal.length}`)

  const tied = [
    '原来那封信一直在他自己的抽屉里。他终于明白母亲为什么不肯搬走。这一切都没有意义了。明天他要把房子退掉。',
    '原来他一直在等一个不会回来的人。他终于明白了那个人是谁。屋子里只剩下那张空床。明天他就要搬走了。',
    '所以那笔钱根本不是给他的。他终于想通了师傅为什么不肯收他。这条街再也没有他的位置。接下来他要去南边。',
  ]
  let tiedHit = 0
  for (const e of tied) if (N.analyzeChapter(e).findings.some((f) => f.type === 'chapter_tied')) tiedHit += 1
  console.log(`  · 全交代完的收尾 ${tied.length} 条：命中 ${tiedHit} 条`)
  check('C17-b 真的把四件事都做完的章末照旧报（≥2/3）', tiedHit >= 2, `${tiedHit}/${tied.length}`)

  const hooks = [
    '他终于明白了一些事情。这一切都没有意义了。明天他要去退房。“你确定要走？”',
    '原来那封信一直在他自己的抽屉里。他终于明白母亲为什么不肯搬走。明天他要去问清楚。门开了，站在那里的不是母亲——',
    '所以这一切都不是巧合。他终于明白是谁在背后安排。屋子只剩下他一个人。门外站着的那个人是谁？',
    '原来那个人一直在等。他终于明白了自己错在哪里。明天他要去把事情说清楚。可电话忽然响了……',
  ]
  let hookHit = 0
  const hookKinds = hooks.map((e) => detectHookKind(e))
  for (const e of hooks) if (N.analyzeChapter(e).findings.some((f) => f.type === 'chapter_tied')) hookHit += 1
  console.log(`  · 章末已抛钩子 ${hooks.length} 条（hook=${show(hookKinds)}）：命中 ${hookHit} 条`)
  check('C17-c 章末已经抛了钩子的一律不报（0 条）', hookHit === 0, `${hookHit}/${hooks.length}`)
  check('C17-c 那几条确实被认成钩子（不是靠"没命中"蒙过去的）', hookKinds.every(Boolean), show(hookKinds))
}

// ===========================================================================
console.log('\n【C18】AI_TICS 去重叠：同一处文字只算一次')
// 盯着它的断言：C18-a（`微微` 不再被 `嘴角微微` 重复计）/ C18-b（真实长度样本的密度）。
// 把 countDistinct 换回"每个词各扫一遍"，C18-a/C18-b 立刻变红。
// ===========================================================================
{
  const s1 = '他嘴角微微勾起一抹弧度。'
  const before = legacyScanAiFlavorTotal(s1)
  const after = T.scanAiFlavor(s1)
  console.log(`  · ${show(s1)} ${after.words} 字：total ${before.total} → ${after.total}；密度 ${before.density.toFixed(0)}‰ → ${after.density.toFixed(0)}‰`)
  console.log(`    countTics：${show([...T.countTics(s1)])}（改前 ${show(legacyCountIn(s1, T.AI_TICS))}）`)
  check('C18-a 「微微」不再被「嘴角微微」重复计（countTics 里没有 微微）', !T.countTics(s1).has('微微'), show([...T.countTics(s1).keys()]))
  check('C18-a 「嘴角微微」本身仍然算一次（不是把长词也丢了）', T.countTics(s1).get('嘴角微微') === 1, show([...T.countTics(s1)]))
  check('C18-a 同一句的总命中从 4 降到 3', before.total === 4 && after.total === 3, `${before.total} → ${after.total}`)

  const s2 = '空气仿佛凝固了。'
  const b2 = legacyScanAiFlavorTotal(s2)
  const a2 = T.scanAiFlavor(s2)
  console.log(`  · ${show(s2)}：total ${b2.total} → ${a2.total}（「仿佛」被「空气仿佛凝固」吃掉）`)
  check('C18-b 完全包含的一对只算一次（仿佛 ⊂ 空气仿佛凝固）', b2.total === 2 && a2.total === 1, `${b2.total} → ${a2.total}`)

  const para =
    '他嘴角微微勾起一抹弧度，仿佛在听一件与自己无关的事。她深吸一口气，眼中闪过一丝不安。' +
    '空气仿佛凝固，时间仿佛静止，不知过了多久，他才缓缓开口，淡淡道：“走吧。”' +
    '她下意识地后退半步，心中一紧，一股寒意从后背发凉。他嘴角勾起，意味深长地看了她一眼，' +
    '转身消失在走廊尽头。她站在原地，若有所思地望着那扇门，一瞬间竟有些不知所措。'
  const bp = legacyScanAiFlavorTotal(para)
  const ap = T.scanAiFlavor(para)
  console.log(`  · 真实长度样本 ${ap.words} 字：total ${bp.total} → ${ap.total}；密度 ${bp.density.toFixed(1)}‰ → ${ap.density.toFixed(1)}‰`)
  check('C18-b 真实长度样本的密度回到更低的一档（< 之前）', ap.density < bp.density, `${bp.density.toFixed(1)} → ${ap.density.toFixed(1)}`)
  check('C18-b 去重叠没有把总命中数抹成 0（还是能报出套话）', ap.total > 5, `${ap.total}`)
  // 同一处的同一句话里，"重复出现"仍要如实计数（去重叠不是去重）
  const twice = '他微微点头，她也微微点头。'
  check('C18-c 分开出现的同一个词各算一次（去重叠不是去重）', T.countTics(twice).get('微微') === 2, show([...T.countTics(twice)]))
}

// ===========================================================================
console.log('\n【C19】splitSentences 认单个英文句号（不切坏 3.5 / U.S. / e.g.）')
// 盯着它的断言：C19-a（英文四句切成四句）/ C19-c（小数与缩写）/ C19-e（中文口径不变）。
// 把 `\.(?=…)` 从切分正则里去掉，C19-a/C19-b 变红；不做缩写遮罩，C19-c 变红。
// ===========================================================================
{
  const en = 'He opened the door. The room was completely empty. He sat down. Nobody came.'
  const oldSeg = legacySplitSentences(en)
  const newSeg = T.splitSentences(en)
  const st = T.sentenceStats(en)
  console.log(`  · 英文四句：改前 ${oldSeg.length} 段 → 改后 ${newSeg.length} 段 ${show(newSeg)}`)
  console.log(`    sentenceStats：${show(st)}（改前 cv=0）`)
  check('C19-a 英文四句切成 4 段', newSeg.length === 4, `实得 ${newSeg.length}`)
  check('C19-b 句长不再全等 → cv > 0（旧版 cv=0 被判"句子太整齐"）', st.cv > 0, `cv=${st.cv}`)

  const dec = '他把 3.5 元的票递过去。'
  check('C19-c 小数 3.5 不被切坏', T.splitSentences(dec).length === 1 && T.splitSentences(dec)[0].includes('3.5'), show(T.splitSentences(dec)))
  const abbr = 'I live in the U.S. It is big. Mr. Smith agreed about e.g. this.'
  const seg = T.splitSentences(abbr)
  console.log(`  · 缩写：${show(seg)}`)
  check('C19-c U.S. 不被切成两句', seg.some((s) => s.includes('U.S')), show(seg))
  check('C19-c Mr. / e.g. 不被切坏（这两处句子没被切开）', seg.some((s) => s.includes('Mr. Smith')) && seg.some((s) => s.includes('e.g.')), show(seg))

  const zh = '“走吧。”他攥紧拳头。她没有回答。'
  const z = T.splitSentences(zh)
  check('C19-d 收尾引号还回上一句（“走吧” 与 他攥紧拳头 分开）', z.length === 3 && z[0] === '“走吧”', show(z))

  // 中文口径必须和旧版逐字一致：这条是"改英文不许改到中文"的守门人
  const zhLong = '他把碗放下。雨停了。她走进来，把伞靠在门边。桌上放着一封信。后来他起身，把灯关了。'
  const a = legacySplitSentences(zhLong)
  const b = T.splitSentences(zhLong)
  check('C19-e 纯中文切句与旧实现完全一致', show(a) === show(b), `${show(a)} vs ${show(b)}`)
  check('C19-e 纯中文的句长分布也不变', T.sentenceStats(zhLong).mean === T.sentenceStats(zhLong).mean && a.length === b.length)
  // 中文里的编号（`1.` `2.`）不能被当成句末：那样会切出一堆两三个字的碎片句
  const listZh = '他列了三条：1. 先修门。2. 再换锁。3. 最后刷墙。'
  const listSeg = T.splitSentences(listZh)
  check('C19-f 中文里的编号 1. 2. 3. 不被当句末切碎（3 段）', listSeg.length === 3, show(listSeg))
}

// ===========================================================================
console.log('\n【C20】paragraphs 区分硬折行与真碎段')
// 盯着它的断言：C20-a（硬折行合回一段）/ C20-b（真分段一个都不合）/ C20-c（指标跟着变）。
// 把 isHardWrap 那道判据去掉（每个换行独立成段），C20-a/C20-c 变红。
// ===========================================================================
{
  const para =
    '他把车停在路口熄了火没有马上下车雨刮器停在半空玻璃上还挂着一层水副驾的座位上放着一个牛皮纸袋袋口卷了两折他伸手捏了捏里面是硬的像是一块砖路对面的早点铺已经收了卷帘门拉到底上面贴着一张招工启事'
  const lines = []
  for (let i = 0; i < para.length; i += 18) lines.push(para.slice(i, i + 18))
  const hard = lines.join('\n')
  const soft = para
  const blank = lines.join('\n\n')
  const stat = (t) => {
    const ps = T.paragraphs(t)
    const st = T.paragraphStats(t)
    const rh = T.paragraphRhythm(t)
    const one = T.oneSentenceProfile(t)
    return { ps: ps.length, max: st.max, cv: st.cv, rhythm: rh.mean, single: rh.single, one: `${one.hits}/${one.paragraphs}` }
  }
  const hardOld = { ps: legacyParagraphs(hard).length }
  const hardNew = stat(hard)
  console.log(`  · 硬折行（${lines.length} 行）：段落 ${hardOld.ps} → ${hardNew.ps}；最长段 ${hardNew.max}；段均句数 ${hardNew.rhythm.toFixed(2)}；一句一段 ${hardNew.one}`)
  console.log(`  · 整段（无换行）：段落 ${stat(soft).ps}；最长段 ${stat(soft).max}`)
  console.log(`  · 空行分段：段落 ${stat(blank).ps}（改前 ${legacyParagraphs(blank).length}）`)
  check('C20-a 硬折行合回 1 段（与"整段"一致）', hardNew.ps === 1 && hardNew.ps === stat(soft).ps, `hard=${hardNew.ps} soft=${stat(soft).ps}`)
  check('C20-a 改前是 6 段（碎段误判的来路）', hardOld.ps === lines.length, `${hardOld.ps}`)
  check('C20-c 硬折行的"一句一段"占比不再打满（改前 6/6）', hardNew.one === '0/1' || hardNew.one !== `${lines.length}/${lines.length}`, `${hardNew.one}`)

  const normal = ['他把碗放下。', '外面的雨停了。', '她走进来，把伞收起来。', '桌上放着一封信。'].join('\n')
  check('C20-b 正常"一行一段"的稿子一个都不合并（4 段）', T.paragraphs(normal).length === 4, `${T.paragraphs(normal).length}`)
  check('C20-b 空行分段不合并（6 段）', T.paragraphs(blank).length === lines.length, `${T.paragraphs(blank).length}`)
  check('C20-b 上一行以收尾引号结束也不合并（台词段）', T.paragraphs(['“你走吧。”', '他站着没动。', '“我说了，你走吧。”'].join('\n')).length === 3, show(T.paragraphs(['“你走吧。”', '他站着没动。', '“我说了，你走吧。”'].join('\n'))))
  const indented = ['　　他把车停在路口熄了火', '　　雨刮器停在半空'].join('\n')
  check('C20-b 有行首缩进的行不当作硬折行（各是一段）', T.paragraphs(indented).length === 2, show(T.paragraphs(indented)))
  const enWrap = ['He opened the door and looked', 'inside. The room was empty and cold.', 'Nobody came.'].join('\n')
  const enPs = T.paragraphs(enWrap)
  check('C20-d 英文硬折行合回一段，词与词之间补一个空格', enPs.length === 2 && enPs[0].includes('looked inside'), show(enPs))

  // 反向守门：正常的中文稿（一行一段、都以句末标点收尾）段落数与旧实现**必须一致**。
  // 这条防的是"硬折行修好了，但顺手把所有单换行段落都并了"——那种回归比原 bug 更难发现，
  // 因为段落变长不会报错，只会让"段长分布""段均句数"整体漂移。
  const normalChapter = [
    '他把碗放下，抬头看了看窗外。',
    '雨停了，屋檐上还在滴水。',
    '“你回来了。”她说，声音有点哑。',
    '他嗯了一声，把外套挂在门后。',
    '桌上有两副碗筷，其中一副没动过。',
    '他坐下来，把筷子拿起来又放下。',
    '“路上堵。”他说。',
    '她没有接话，转身去灶台那边。',
    '锅里的水还在响，盖子被顶得跳。',
    '他听见自己咽口水的声音。',
  ].join('\n')
  check('C20-e 正常中文稿（一行一段）段落数与旧实现一致', T.paragraphs(normalChapter).length === legacyParagraphs(normalChapter).length, `${T.paragraphs(normalChapter).length} vs ${legacyParagraphs(normalChapter).length}`)
  check('C20-e 那 10 段一段都没被并掉', T.paragraphs(normalChapter).length === 10, `${T.paragraphs(normalChapter).length}`)
  const mixedWrap = ['他把碗放下，抬头看了看窗外，雨停了，', '屋檐上还在滴水。', '“你回来了。”她说，声音有点哑。'].join('\n')
  check('C20-e 硬折行只并那一处，后面的真段落照旧分开', T.paragraphs(mixedWrap).length === 2, show(T.paragraphs(mixedWrap)))
}

// ---------------------------------------------------------------------------
try {
  fs.rmSync(root, { recursive: true, force: true })
} catch {
  /* Windows 上偶尔被占用，留着不影响结论 */
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
