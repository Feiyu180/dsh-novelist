#!/usr/bin/env node
/**
 * 体检判据回归：三条"判据比标题松"的旧账，加两条"口径"（台词/爽点）。
 *
 * 这五条全部只在**真实书稿**上暴露过（7 本 114 章），所以这里一条都不依赖真实书库：
 * 每本书都在 %TEMP% 里现造，造出来的形状就是当初出事的那种形状。
 *
 *   ⑥ 人物消失：判据原来只信 `card.lastChapter`，而它是**写章时**顺手记的。
 *      重写旧章（直接赋值、没有 max）会把主角打回第 1 章 → 实测《某长篇》
 *      主角被判「49 章没露面」，而 50/50 章都在。修法两侧都有：写入侧 Math.max，
 *      体检侧用已读进内存的正文现算、与卡上值取 max。存量书里的旧值不会自己变，
 *      所以这里**两种都造**：正常重写一次 + 直接把 lastChapter 改回 1（模拟旧数据）。
 *   ⑦ 单字名：写入侧原来 `name.length < 2` 直接跳过，于是《某长篇》的女主「苓」
 *      永远记不上出场，体检判她「从没出场」，实际 39/40 章有她。现在单字名要先过
 *      中文分词（「遥远」「庚子」不算），所以这本书里同时放一个「苓」和一个只在
 *      「庚子年」里出现的「庚」——一个必须记上，一个必须不记。
 *   ⑧ 引号家族：旧口径只认 “ 和 "，一本全用「」的书被判「纯台词段 0%」「0 段带台词」。
 *   ⑨ 钩子第十一类：末段是短台词（<40 字、右引号收）以前落进"平叙/未识别"，
 *      审计于是说"几十章没有一处钩子"——把人指向"没写钩子"，而真相是没认出来。
 *   ⑩ 爽点节律：0 个爽点章时说「前后两次之间最长隔了 40 章」——那不是间隔，
 *      是"一次都没发生"。判据要先有 ≥2 个过线章才谈空档。
 *
 * ⑪–⑭ 是**正向**断言。上面十条全是「这本书没有这种情况 → 不许报」，
 * 而把整条判据删掉同样能让它们全绿——函数还在、注释还在、只是永远不会触发。
 * 判据的价值等于「该报的报了」+「不该报的没报」两半，只验后者等于只验了一半。
 * 所以这几节反过来造：造出确实该报的书，断言报告里**真的出现**那句告警。
 * 每造一本都用两三条断言：一条"报出来了"，一条"报的数和位置对"，
 * 再加一本"这种情况不该报"的对照——否则"报了"也可能只是印了一句写死的文案。
 *
 * 写法与 tools/smoke.mjs 一致：假 ctx + 收集 tools.register，按真实调用顺序打。
 * 单独可跑：node tools/verify-audit.mjs（失败 exit 1）。
 * 书库落在 %TEMP%，跑完删；真实书库（~/.dsh/novelist）全程只读。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = path.join(os.tmpdir(), `novelist-verify-audit-${Date.now().toString(36)}`)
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

// 宿主半边加载失败时给一句人话，而不是一屏 stack：
// 这个文件验的是 audit.js 的判据，但书要用工具造（novel_write 的单字名/最后出场是
// lib/index.js 的活），所以它确实依赖 host。别人正好在改 lib/ 时，这句会指出来。
let mod = null
try {
  mod = await import('../lib/index.js')
} catch (error) {
  console.error(`lib/index.js 加载不了：${error && error.message}`)
  console.error('（这个文件要用 host 半边的工具造书；host 半边的中间态不是本文件的判定对象）')
  console.error('0 通过 / 1 失败')
  process.exit(1)
}
mod.apply(ctx, { root: tmpRoot })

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

/** 直接读 novel.json：有些判据的真相在数据里（lastChapter），不在报告里。 */
function projectOf(title) {
  return JSON.parse(fs.readFileSync(path.join(tmpRoot, title, 'novel.json'), 'utf8'))
}

/** chapters/ 里第 N 章的文件（按 001- 前缀找，不猜标题）。 */
function chapterText(title, no) {
  const dir = path.join(tmpRoot, title, 'chapters')
  const name = fs.readdirSync(dir).find((n) => n.startsWith(String(no).padStart(3, '0') + '-'))
  return name ? fs.readFileSync(path.join(dir, name), 'utf8') : ''
}

// ---------------------------------------------------------------------------
// 书甲：50 张章卡，只写第 1 章和第 50 章 —— 人物消失的靶子
// ---------------------------------------------------------------------------
console.log('\n[0] 造书甲：50 张章卡，只写第 1 章与第 50 章')
const BOOK_A = '消失判据'
const createdA = await call('novel_new', {
  title: BOOK_A,
  genre: '仙侠',
  premise: '一个被灭门的少年带着断剑上山，查凶手，也查自己为什么活着。',
  chapterWords: 2000,
  targetWords: 200000,
})
check(createdA.includes('已建项目'), '书甲建好', createdA.slice(0, 160))
const bibleA = await call('novel_bible', {
  novel: BOOK_A,
  patch: {
    characters: [
      { name: '张三', role: '主角' },
      { name: '阿庚', role: '配角' },
    ],
  },
})
check(bibleA.includes('设定集已更新'), '书甲设定集写好（张三 / 阿庚）', bibleA.slice(0, 160))
const cardsA = await call('novel_outline', {
  novel: BOOK_A,
  chapters: Array.from({ length: 50 }, (_, i) => ({ no: i + 1, title: i === 0 ? '雨夜' : i === 49 ? '山门' : `第${i + 1}章` })),
})
check(cardsA.includes('大纲已更新'), '书甲 50 张章卡建好', cardsA.slice(0, 160))
const w1 = await call('novel_write', {
  novel: BOOK_A,
  chapter: 1,
  text: '张三把断剑按在桌上，雨从屋檐上落下来。\n\n他没有说话，只是看着门外那条路。',
  summary: '张三雨夜到山门，被盘问。',
  status: 'draft',
})
check(w1.includes('已落盘'), '书写第 1 章', w1.slice(0, 160))
const w50 = await call('novel_write', {
  novel: BOOK_A,
  chapter: 50,
  text: '张三走到山门前，把断剑插进石缝里。\n\n风停了，门开着。',
  summary: '张三上山，门开了。',
  status: 'draft',
})
check(w50.includes('已落盘'), '书甲写第 50 章', w50.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[6] 重写第 1 章之后，「人物消失」不能把主角判成 49 章没露面')
// 这一条同时验两侧：
//   写入侧 lastChapter 必须取 max（否则重写第 1 章就把他打回第 1 章）；
//   体检侧必须用正文现算（否则存量书里的旧值永远误报）。
const rewrite = await call('novel_write', {
  novel: BOOK_A,
  chapter: 1,
  text: '改过的第 1 章：张三在雨里站了很久，门环凉得像一块冰。\n\n他终于抬手。',
  summary: '张三在门外等到天亮。',
  status: 'draft',
})
check(rewrite.includes('已落盘'), '重写第 1 章', rewrite.slice(0, 160))
const shen = projectOf(BOOK_A).characters.find((c) => c.name === '张三')
check(Number(shen && shen.lastChapter) === 50, '写入侧：重写旧章没有把 lastChapter 打回去（仍是第 50 章）', JSON.stringify(shen && shen.lastChapter))
const auditA = await call('novel_audit', { novel: BOOK_A })
check(!isFail(auditA), '体检出得来报告', auditA.slice(0, 120))
check(!/没露面/.test(auditA), '重写第 1 章后没有「没露面」告警', (auditA.match(/[^\n]*没露面[^\n]*/) || [''])[0])
check(!/已 49 章/.test(auditA), '没有「已 49 章」这种数（49 是当初那本真实书的误报值）', (auditA.match(/已 \d+ 章/) || [''])[0])

// 模拟存量书：旧版本写进去的 lastChapter 还停在 1，作者没有理由为了修一个告警
// 把 50 章重新落盘一遍。体检必须自己扛住这个旧值。
{
  const file = path.join(tmpRoot, BOOK_A, 'novel.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.characters.find((c) => c.name === '张三').lastChapter = 1
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n', 'utf8')
}
const auditStale = await call('novel_audit', { novel: BOOK_A })
check(!isFail(auditStale), '存量旧值（lastChapter=1）下体检仍然出报告', auditStale.slice(0, 120))
check(!/没露面/.test(auditStale), '存量旧值下也不报「没露面」（体检用正文现算，不信卡上的旧值）', (auditStale.match(/[^\n]*没露面[^\n]*/) || [''])[0])
check(!/张三（上次第1章/.test(auditStale), '没有把张三算成「上次第1章」', (auditStale.match(/张三[^\n]*上次[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
// 书乙：31 章，前 30 章每章都有单字名「苓」；第 31 章末段是一句短台词（第 31 章不出现「苓」）
// ---------------------------------------------------------------------------
console.log('\n[0b] 造书乙：都市，31 章，单字名「苓」+ 「」对白')
const BOOK_B = '单字名'
const createdB = await call('novel_new', {
  title: BOOK_B,
  genre: '都市',
  premise: '她在雨里等了三年，等一个从来不说实话的人。',
  chapterWords: 2000,
  targetWords: 120000,
})
check(createdB.includes('已建项目'), '书乙建好', createdB.slice(0, 160))
const bibleB = await call('novel_bible', {
  novel: BOOK_B,
  patch: {
    characters: [
      { name: '苓', role: '主角' },
      { name: '庚', role: '配角' },
      { name: '阿庚', role: '配角' },
    ],
  },
})
check(bibleB.includes('设定集已更新'), '书乙设定集写好（苓 / 庚 / 阿庚）', bibleB.slice(0, 160))

// 「」是这本书唯一的引号家族。对白故意写成 4 段，其中 2 段是纯台词段。
const DIALOGUE = ['「今天不去了。」', '「那明天呢？」', '他把杯子推回去，说了一句很轻的话。', '「明天我去见他。」']
let writeFails = 0
// 为什么是 31 章而不是 30：⑩ 的判据要一个**空档 > 30 章**才能被触发。
// 如果全书正好 30 章、0 个过线章，"最长一段连续"就是 30，条件 `gapMax > 30` 不成立——
// 那么"删掉 hot>=2 那道闸"这个回归就抓不到（红不起来）。多写一章没有「苓」的，
// 苓仍然只出现在 30 章里（正好是 ⑥⑦ 要的形状），而空档变成 31 章。
for (let no = 1; no <= 31; no += 1) {
  // 「庚子年」只让「庚」出现在复合词里：分词器必须不认它（认了就是把人名数进数量里）。
  const extra = no === 15 ? '\n\n他翻着庚子年的旧账册，纸都脆了。' : ''
  // 第 31 章末段：短台词收尾（<40 字、右引号收）——钩子的第十一类。
  // 这一章故意不出现「苓」，于是苓的 lastChapter 正好是 30。
  const head = no === 31 ? '窗外的雨停了，桌上的茶凉透了。' : '他看着苓，没有说话。'
  const tail = no === 31 ? '\n\n他放下杯子。\n\n「明天我去见他。」' : ''
  const w = await call('novel_write', {
    novel: BOOK_B,
    chapter: no,
    text: `${head}\n\n${DIALOGUE.join('\n\n')}${extra}${tail}`,
    summary: `第${no}章：他没说话，她把茶换了第三遍。`,
    status: 'draft',
  })
  if (!String(w).includes('已落盘')) writeFails += 1
}
check(writeFails === 0, `书乙 31 章都落盘了（失败 ${writeFails} 章）`, '')
check(chapterText(BOOK_B, 31).includes('「明天我去见他。」'), '第 31 章的末段确实是短台词', chapterText(BOOK_B, 31).slice(-40))
check(!chapterText(BOOK_B, 31).includes('苓'), '第 31 章里没有「苓」（让她的出场章停在 30）', '')

// ---------------------------------------------------------------------------
console.log('\n[7] 单字名「苓」出现在 30 章里：体检不能说他「从没出场」')
const projB = projectOf(BOOK_B)
const yao = projB.characters.find((c) => c.name === '苓')
const geng = projB.characters.find((c) => c.name === '庚')
// 写入侧：单字名要先过中文分词。「他看着苓」里的苓是独立成词的。
check(Number(yao && yao.lastChapter) === 30, '写入侧记下了「苓」的出场（lastChapter=30）', JSON.stringify(yao && yao.lastChapter))
// 反向：只在「庚子年」里出现的「庚」不算出场——这就是当初加长度门槛想躲开的那类撞车，
// 现在靠分词躲，而不是靠"名字太短就不记"。
check(Number(geng && geng.lastChapter) === 0, '「庚子年」里的庚不算出场（分词判独立成词）', JSON.stringify(geng && geng.lastChapter))
const auditB = await call('novel_audit', { novel: BOOK_B })
check(!isFail(auditB), '书乙体检出得来', auditB.slice(0, 120))
check(!auditB.includes('苓（主角）'), '没有把「苓」列进「登记了但从没出场」', (auditB.match(/[^\n]*苓[^\n]*/) || [''])[0])
// 负对照：阿庚真的一次都没出现，他必须还在这个名单里。
// 少了这条，上面那句"没报"也可能是因为整条判据被架空了。
check(auditB.includes('阿庚（配角）'), '负对照：真没出场的「阿庚」仍然被报出来（判据没被架空）', (auditB.match(/[^\n]*阿庚[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
console.log('\n[8] 全用「」写对白的章：prose 不能报「纯台词段 0%」')
const auditProse = await call('novel_audit', { novel: BOOK_B, focus: 'prose' })
check(!isFail(auditProse), 'focus=prose 出得来', auditProse.slice(0, 120))
check(/文笔排版核对/.test(auditProse), 'prose 真的跑了（有核对结论）', (auditProse.match(/## [^\n]*文笔[^\n]*/) || [''])[0])
check(!/纯台词段只占 0\.0%/.test(auditProse), '没有「纯台词段只占 0.0%」', (auditProse.match(/[^\n]*纯台词段[^\n]*/) || [''])[0])
check(!/0 段带台词/.test(auditProse), '没有「0 段带台词」', (auditProse.match(/[^\n]*段带台词[^\n]*/) || [''])[0])
{
  // 直接量一次：引号家族要认成「」（corner），纯台词段占比不能是 0。
  const { proseCheck } = await import('../lib/urbanprose.js')
  const s = proseCheck({}, chapterText(BOOK_B, 1)).stats
  check(s.quoteParas >= 3, `第 1 章认出 ${s.quoteParas} 段带台词（不是 0）`, JSON.stringify(s.quoteParas))
  check(s.pureQuote > 0.3, `纯台词段占比 ${(s.pureQuote * 100).toFixed(0)}%（不是 0%）`, JSON.stringify(s.pureQuote))
  check(s.quoteFamily === 'corner', '引号家族判成「」这一族', String(s.quoteFamily))
}

// ---------------------------------------------------------------------------
console.log('\n[9] 末段是短台词（<40 字、右引号收）：hooks 要认出「落在台词」')
const auditHooks = await call('novel_audit', { novel: BOOK_B, focus: 'hooks' })
check(!isFail(auditHooks), 'focus=hooks 出得来', auditHooks.slice(0, 120))
check(/落在台词/.test(auditHooks), '报告里出现「落在台词」这一类', (auditHooks.match(/形态分布：[^\n]*/) || [''])[0])
check(/第31章[^\n]*落在台词/.test(auditHooks), '第 31 章被点名判成「落在台词」', (auditHooks.match(/第31章[^\n]*/) || [''])[0])
{
  const { detectHookKind } = await import('../lib/hook.js')
  const kind = detectHookKind(chapterText(BOOK_B, 31))
  check(kind === 'dialogue', '判定器直接返回 dialogue', String(kind))
  // 取窄：普通叙述收尾不许判成台词（否则"有钩子"的门槛被拉平了）。
  check(detectHookKind('他放下杯子。\n\n门关上了。') !== 'dialogue', '普通叙述收尾不判成 dialogue', String(detectHookKind('他放下杯子。\n\n门关上了。')))
}

// ---------------------------------------------------------------------------
console.log('\n[10] 0 个爽点章的书：不能出现「前后两次」')
const auditShuang = await call('novel_audit', { novel: BOOK_B, focus: 'shuang' })
check(!isFail(auditShuang), 'focus=shuang 出得来', auditShuang.slice(0, 120))
// 这里以前断言 `!/前后两次/.test(auditShuang)`——「前后两次」这个词只存在于 audit.js
// 的**注释**里，任何输出都产不出它，所以那条断言是永真的（删掉实现也仍然 ✓）。
// 换成正面判据：0 个过线章时，这一节必须真的把分布印出来。
check(/爽点节律：\d+ 章里 0 章/.test(auditShuang), '0 个过线章时正面印出「N 章里 0 章」（不是靠"没出现某个词"证明）', (auditShuang.match(/爽点节律[^\n]*/) || [''])[0])
check(/爽点节律/.test(auditShuang), '爽点这一节真的跑了（有节律结论）', (auditShuang.match(/## [^\n]*爽点[^\n]*/) || [''])[0])
check(/命中 0 处/.test(auditShuang), '报告给的是分布（命中 0 处 N 章），不是判词', (auditShuang.match(/分布陈述：[^\n]*/) || [''])[0].slice(0, 120))
// hot<2 时不许谈空档：一个都没有的时候"最长空档"就是全书长度，那不是间隔。
// 这本书正好 31 章、0 个过线章：把 `hot >= 2` 那道闸删掉，`gapMax > 30` 就成立了，
// 报告会印出「最长一段连续 31 章没有出现第三人称反应」——这句才是要抓的回归。
check(!/最长一段连续/.test(auditShuang), 'hot<2 时不编造「最长一段连续 N 章没有反应」的空档', (auditShuang.match(/[^\n]*最长一段连续[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
// 正向断言：真有这种情况时，判据必须报出来（见文件头 ⑪–⑭）
// ---------------------------------------------------------------------------
/**
 * 直接搭一本"只有章卡和正文"的书。
 *
 * 为什么绕过 novel_write：这一节要的是**数据的形状**（谁在第几章出现、反应词够不够），
 * 不是"这本书写得合不合规"。走 novel_write 要过字数下限、内容门禁、摘要锚点三道闸，
 * 40 章逐章写会把这些断言拖成分钟级，而且第一道闸红的理由和本节的判据毫无关系。
 * 落盘仍然走 store.js 的 writeChapterText / saveProject——和工具用的是同一条写盘路径，
 * 所以"体检读到的正文"就是真实产物的正文，不是内存里造出来的假文本。
 */
function buildBook(title, { genre, characters = [], textOf }) {
  const made = store.createProject(config, { title, genre, premise: '夹具：用来触发判据。', chapterWords: 2000, targetWords: 100000 })
  made.project.characters = characters.map((c) => ({ ...c }))
  for (const key of Object.keys(textOf).map(Number).sort((a, b) => a - b)) {
    const card = store.ensureCard(made.project, key)
    store.writeChapterText(made.dir, card, textOf[key])
    card.status = 'draft'
    card.summary = `第${key}章摘要`
  }
  store.saveProject(made.dir, made.project)
  return made
}

/** 一本 40 章的书：只在 hot 那几章写"有人做出反应"，其余章一句反应词都没有。 */
function shuangBook(title, hotNos, total = 40) {
  const textOf = {}
  for (let no = 1; no <= total; no += 1) {
    textOf[no] = hotNos.includes(no)
      ? '会议室里一片哗然。\n\n他愣住了。\n\n有人失声叫出来。'
      : '他把合同收进包里，走进电梯。\n\n楼下在下雨。'
  }
  return buildBook(title, { genre: '都市', textOf })
}

const store = await import('../lib/store.js')
const config = { root: tmpRoot }

console.log('\n[11] 人物消失（正向）：第 3 章之后再没露面 → 报告必须点名"上次第3章，已 12 章"')
// 15 章，张三只在第 1–3 章出现；阿庚一次都没出现。
// 判据是 `currentNo - lastOf > gapChapters(10)`：15 - 3 = 12 > 10，必须报。
// 同时放一个阿庚进去，是因为这两条判据在代码里紧挨着、读的是同一个 lastOf：
// 漏一条的那次改动很可能把另一条一起带走，而它们该显示在**两张不同的单子**上
// （"没露面"是 warn，"从没出场"是 info）——合成一条断言就分不出是哪张坏了。
const BOOK_C = '消失正向'
{
  const textOf = {}
  for (let no = 1; no <= 15; no += 1) {
    textOf[no] = no <= 3 ? '张三把断剑按在桌上，雨从屋檐上落下来。' : '雨下了一整夜，屋檐滴水。街上没有人。'
  }
  buildBook(BOOK_C, {
    genre: '仙侠',
    characters: [
      { name: '张三', role: '主角', important: true, firstChapter: 0, lastChapter: 0 },
      { name: '阿庚', role: '配角', important: true, firstChapter: 0, lastChapter: 0 },
    ],
    textOf,
  })
}
const auditGone = await call('novel_audit', { novel: BOOK_C })
check(!isFail(auditGone), '消失夹具体检出得来报告', auditGone.slice(0, 160))
check(auditGone.includes('连续 10 章以上没露面的人物'), '有「连续 10 章以上没露面的人物」这一条（判据真的触发了）', (auditGone.match(/## [^\n]*没露面[^\n]*/) || [''])[0])
// 数和位置都对才算数：只断言"出现张三"的话，一个把 lastChapter 读成 15 的实现
// （等于永远不会触发）也能满足——那样这条断言就成了摆设。
check(/张三（上次第3章，已 12 章）/.test(auditGone), '点名「张三（上次第3章，已 12 章）」——章号与空档长度都对', (auditGone.match(/[^\n]*张三[^\n]*/) || [''])[0])
check(!/阿庚（上次/.test(auditGone), '从没出场的阿庚没有被算进「没露面」（两条判据没有互相串）', (auditGone.match(/[^\n]*阿庚[^\n]*/) || [''])[0])

console.log('\n[12] 从没出场（正向）：登记在册但一章都没露过 → 报告必须点名')
check(auditGone.includes('登记了但从没出场的人物'), '有「登记了但从没出场的人物」这一条', (auditGone.match(/## [^\n]*从没出场[^\n]*/) || [''])[0])
check(auditGone.includes('阿庚（配角）'), '点名「阿庚（配角）」——名字和定位都带出来', (auditGone.match(/[^\n]*阿庚[^\n]*/) || [''])[0])
// 反向：这本书写了 15 章，出现过的张三不许进这张单子——进了就说明 lastOf 恒为 0。
check(!/张三（主角）/.test(auditGone), '出现过 3 章的张三不在「从没出场」名单里', (auditGone.match(/[^\n]*张三（主角）[^\n]*/) || [''])[0])

console.log('\n[13] 爽点节律（正向·过线率）：40 章里只有 1 章有人反应 → 必须报"2.5%"')
// 判据是 `m.rate < 0.03`，且要先过两道闸：题材是都市（SHUANG_GENRES），
// 已写章数 ≥ 12。1/40 = 2.5% < 3%，必须报——这是"爽点章占比过低"那一半。
const BOOK_D = '爽点过线率'
shuangBook(BOOK_D, [5])
const auditRate = await call('novel_audit', { novel: BOOK_D })
check(!isFail(auditRate), '过线率夹具体检出得来', auditRate.slice(0, 160))
check(/爽点节律：40 章里 1 章/.test(auditRate), '报出「爽点节律：40 章里 1 章」——章数与被点名的过线章数都对', (auditRate.match(/[^\n]*爽点节律[^\n]*/) || [''])[0])
check(/2\.5%/.test(auditRate), '过线率算成 2.5%（1/40），不是"0%"也不是"100%"', (auditRate.match(/[^\n]*爽点节律[^\n]*/) || [''])[0])
// 分布陈述是这条判据的"证据"：39 章零命中、1 章 ≥3 处。数字对不上时，
// 上面那条 2.5% 也可能只是巧合（比如把全书章数当成过线章数）。
check(/命中 0 处 39 章/.test(auditRate), '分布陈述写清 39 章零命中（证据对得上 2.5%）', (auditRate.match(/分布陈述：[^\n]*/) || [''])[0])

console.log('\n[14] 爽点节律（正向·空档）：过线章够 2 个，但中间隔了 38 章 → 必须报空档')
// 另一半判据：`m.hot >= 2 && m.gapAt && m.gapMax > 30`。第 1 章和第 40 章各一章过线，
// hot=2、gapMax=38，必须报；同时 2/40 = 5% > 3%，所以**不许**报过线率——
// 两条判据各自独立，用同一本夹具验"只报该报的那一条"。
const BOOK_E = '爽点空档'
shuangBook(BOOK_E, [1, 40])
const auditGap = await call('novel_audit', { novel: BOOK_E })
check(!isFail(auditGap), '空档夹具体检出得来', auditGap.slice(0, 160))
check(/最长一段连续 38 章没有出现第三人称反应（第 2–39 章）/.test(auditGap), '报出空档「38 章（第 2–39 章）」——长度和起止章都对', (auditGap.match(/[^\n]*最长一段连续[^\n]*/) || [''])[0])
check(!/爽点节律：40 章里 2 章/.test(auditGap), '过线率 5%（>3%）时不许报过线率那条（两条判据没有互相串）', (auditGap.match(/[^\n]*爽点节律[^\n]*/) || [''])[0])

console.log('\n[15] 负对照：过线率 16.7%、空档 10 章的 12 章书，两条都不许报')
// 没有这一本，⑬⑭ 的"报了"也可能来自一个无条件输出的句式。
// 12 章是判据的最低门槛（`m.chapters >= 12`），正好压在闸门上：2/12 = 16.7%、
// 空档 10 章 < 30，两条都不该触发。
const BOOK_F = '爽点负对照'
shuangBook(BOOK_F, [1, 12], 12)
const auditCalm = await call('novel_audit', { novel: BOOK_F })
check(!isFail(auditCalm), '负对照体检出得来', auditCalm.slice(0, 160))
check(!/爽点节律：/.test(auditCalm), '过线率和空档都在线内时，一条爽点节律告警都不报', (auditCalm.match(/[^\n]*爽点节律[^\n]*/) || [''])[0])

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
