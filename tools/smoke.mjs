#!/usr/bin/env node
/**
 * 端到端自检：不启动 DSH，直接用一个假 ctx 把 host 半边挂起来，
 * 然后按"写一本书"的真实顺序把全部工具（24 个）和全部 HTTP 路由跑一遍。
 *
 * 为什么值得写这么长：插件最容易坏的不是算法，是**装配**——
 * register 的返回值、路由前缀剥不剥、字段名对不对。这些在 DSH 里出错时
 * 界面只会静默无反应，必须先在这里跑通。
 *
 * 说明：这份是 2026-11-26 重建版（原文件被误写空）。它覆盖同一批契约，
 * 但不是逐字复原；原来那些更细的标定断言（五层偏差的边界值、商战节律的具体阈值）
 * 目前由各模块自己的常量 + novel_audit 的输出覆盖。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'

const tmpRoot = path.join(os.tmpdir(), `novelist-smoke-${Date.now().toString(36)}`)
const tools = new Map()
// 第二个参数是工具面的 `when`：宿主要在**每个模型步**现算一次，假 ctx 也得收下，
// 否则"平时只露两个入口"这件事在这里根本没被验过（注册了 ≠ 模型看得见）。
const whens = new Map()
const routes = new Map()
const problems = []

function check(condition, label, extra) {
  if (condition) {
    console.log(`  ✓ ${label}`)
  } else {
    problems.push(label + (extra ? `：${String(extra).slice(0, 300)}` : ''))
    console.log(`  ✗ ${label}${extra ? `：${String(extra).slice(0, 300)}` : ''}`)
  }
}

// 假 agents 服务：只提供 currentInitiator()，用来验"解锁要落到调用它的那个会话上"。
let CURRENT_AGENT = null

const ctx = {
  effect(fn) {
    return fn()
  },
  get(name) {
    if (name !== 'agents') return undefined
    return { currentInitiator: () => CURRENT_AGENT }
  },
  tools: {
    register(definition, options = {}) {
      tools.set(definition.name, definition)
      if (options && typeof options.when === 'function') whens.set(definition.name, options.when)
      return () => {
        tools.delete(definition.name)
        whens.delete(definition.name)
      }
    },
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
  logger: { info() {}, warn() {} },
}

/** 模拟 agent-loop：这一步这个 agent 能看见哪些工具（tools.resolve 的可见集合）。 */
function visibleTo(agent) {
  const out = []
  for (const name of tools.keys()) {
    const when = whens.get(name)
    if (typeof when !== 'function') {
      out.push(name)
      continue
    }
    try {
      if (when({ agent, modelSelection: null, signal: { throwIfAborted() {} } })) out.push(name)
    } catch (error) {
      out.push(`THREW:${name}:${error && error.message}`)
    }
  }
  return out
}

const mod = await import('../lib/index.js')
check(mod.name === 'novelist', 'host name 与 patch id 一致（novelist）')
check(Array.isArray(mod.inject) && mod.inject.includes('tools') && mod.inject.includes('webServer'), 'inject 是数组且含 tools/webServer')

mod.apply(ctx, { root: tmpRoot })

const expectTools = [
  'novel_open', 'novel_new', 'novel_list', 'novel_status', 'novel_bible', 'novel_outline', 'novel_plan',
  'novel_context', 'novel_write', 'novel_ledger', 'novel_audit', 'novel_voice', 'novel_style',
  'novel_skill', 'novel_anchor', 'novel_freeze', 'novel_handoff', 'novel_reconcile', 'novel_search',
  'novel_export', 'novel_guide', 'novel_doc', 'novel_pen', 'novel_natural', 'novel_auto',
]
check(
  expectTools.every((n) => tools.has(n)) && tools.size === expectTools.length,
  `${expectTools.length} 个工具都注册了（实际 ${tools.size}）`,
  [...tools.keys()].join(','),
)
check(routes.has('/dsh-novelist'), 'HTTP 路由已注册')

async function call(name, args) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`没有工具 ${name}`)
  try {
    const out = await tool.execute(args || {})
    return typeof out === 'string' ? out : JSON.stringify(out)
  } catch (error) {
    return `EXC ${error && error.message}`
  }
}

function fakeReq(method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = {}
  process.nextTick(() => {
    if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'))
    req.emit('end')
  })
  return req
}

function fakeRes() {
  return {
    statusCode: 0,
    body: '',
    writeHead(status) {
      this.statusCode = status
    },
    end(text) {
      this.body = text
    },
  }
}

async function http(method, url, body) {
  const route = routes.get('/dsh-novelist')
  const req = fakeReq(method, `/dsh-novelist${url}`, body)
  const res = fakeRes()
  await route.handler(req, res)
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {
    json = null
  }
  return { status: res.statusCode, json, raw: res.body }
}

// ---------------------------------------------------------------------------
console.log('\n[1] 建项目')
const created = await call('novel_new', {
  title: '试稿',
  genre: '仙侠',
  premise: '一个被灭门的少年带着一柄断剑混进仇人的山门，查凶手，也查自己为什么活着。',
  targetWords: 1200000,
  chapterWords: 3000,
  pov: '第三人称限知（张三）',
  tone: '冷硬，少煽情',
  voice: '短句为主，少形容词',
  taboos: '不出现现代词汇,不解释灵气体系',
})
check(created.includes('已建项目'), 'novel_new 返回成功', created.slice(0, 200))
check(created.includes('试稿'), '返回里带书名')
check(fs.existsSync(path.join(tmpRoot, '试稿', 'novel.json')), 'novel.json 落盘')
check(fs.existsSync(path.join(tmpRoot, '试稿', 'chapters')), 'chapters/ 目录建好')

// ---------------------------------------------------------------------------
console.log('\n[2] 设定集')
const bible = await call('novel_bible', {
  novel: '试稿',
  patch: {
    characters: [
      { name: '张三', role: '主角', want: '查清灭门的那一夜', speech: { length: 'short', marks: ['省略'], evade: '反问' }, tics: ['我不知道'] },
      { name: '李四', role: '对手', want: '守住山门的秘密' },
      { name: '陈婆婆', role: '配角', want: '把孙子送出山门' },
    ],
    relations: [{ a: '张三', b: '李四', kind: '师徒', note: '一个在查，一个在瞒' }],
    threads: [{ title: '断剑的来历', kind: '伏笔', plantedAt: 1, dueBy: 8 }],
    facts: [{ text: '张三左手小指缺了一节', kind: 'state', who: '张三' }],
    world: [{ topic: '灵气分级', rule: '灵气分九品，三品以上才能御剑', category: '体系' }],
  },
})
check(bible.includes('设定集已更新'), 'bible 写入后回显设定集', bible.slice(0, 160))
check(bible.includes('张三') && bible.includes('李四') && bible.includes('陈婆婆'), '人物都在')
check(bible.includes('断剑的来历'), '伏笔读得出来')

// ---------------------------------------------------------------------------
console.log('\n[3] 卷与章卡 / 字数规划')
const outline = await call('novel_outline', {
  novel: '试稿',
  arcs: [{ title: '卷一 山门', goal: '混进去', beats: ['雨夜入门', '拜师', '第一次试探'] }],
  chapters: [
    { no: 1, title: '雨夜', goal: '混进山门', conflict: '守门人盘问', turn: '张三亮出断剑', ending: '门开了', pov: '张三', arcTitle: '卷一 山门' },
    { no: 2, title: '拜师', goal: '见到李四', arcTitle: '卷一 山门' },
    { no: 3, title: '第一次试探', goal: '查后山', arcTitle: '卷一 山门' },
  ],
})
check(outline.includes('大纲已更新'), '卷与章卡建好', outline.slice(0, 160))
const status0 = await call('novel_status', { novel: '试稿' })
check(status0.includes('第 1 章'), 'status 有章表')
check(status0.includes('下一步') || status0.includes('建议'), 'status 有下一步')

const plan = await call('novel_plan', { novel: '试稿', targetWords: 1000000, chapterWords: 3000, arcs: [{ title: '卷一 山门', chapters: 10 }], commit: true })
check(plan.includes('字数规划'), 'novel_plan 出规划', plan.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[4] 上下文包')
const ctx1 = await call('novel_context', { novel: '试稿', chapter: 1 })
check(ctx1.includes('第 1 章') && ctx1.includes('写作上下文包'), 'novel_context 定位到第 1 章', ctx1.slice(0, 160))
check(ctx1.includes('硬约束'), '带硬约束')
check(ctx1.includes('2000'), '硬约束里写死 2000 字下限')
check(ctx1.includes('雨夜'), '本章卡带进来了')
check(ctx1.includes('张三'), '设定带进来了')
check(ctx1.includes('断剑的来历'), '到期/相关伏笔带进来了')
// 书在盘上哪儿必须写在包头上：真会话里模型调完这个包就开始 glob **/chapters/*.md、
// 列工作区根目录、搜 DSH_HOME，花了七八步才摸到正文——因为它当前的工作区不是书库。
check(ctx1.includes('书目录') && ctx1.includes(tmpRoot), '包头上带书目录的绝对路径', ctx1.split('\n').slice(0, 8).join(' ⏎ '))

// ---------------------------------------------------------------------------
console.log('\n[5] 落盘')
const body1 = Array.from({ length: 26 }, (_, i) => `第${i + 1}次，他数着石阶往上走。雨把台阶泡得发软，鞋底踩上去没有声音。\n\n`).join('') +
  '他停在门前，把手按在门环上。门环是铜的，凉得像一块冰。\n\n' + '门开了。'.repeat(20)
const write1 = await call('novel_write', { novel: '试稿', chapter: 1, text: body1, summary: '张三雨夜到山门，被盘问后亮出断剑。', facts: ['张三进了山门'], status: 'final' })
check(write1.includes('已落盘'), 'novel_write 成功', write1.slice(0, 200))
check(/\d+ 字/.test(write1), '回执带字数')
check(fs.existsSync(path.join(tmpRoot, '试稿', 'chapters', '001-雨夜.md')), '章文件按 001-标题.md 命名')
const ch1File = fs.readFileSync(path.join(tmpRoot, '试稿', 'chapters', '001-雨夜.md'), 'utf8')
check(ch1File.includes('石阶'), '正文落盘')
check(!ch1File.startsWith('# '), '正文文件不带标题行')

// 第二、三章：制造"缺摘要"与"人物消失"
await call('novel_write', { novel: '试稿', chapter: 2, text: body1 + '\n\n' + '李四站在廊下，看雨。他手里有一盏灯。'.repeat(30), status: 'draft' })
await call('novel_write', { novel: '试稿', chapter: 3, text: body1 + '\n\n' + '后山有一条路，路尽头是一道铁门。'.repeat(30), summary: '第三场：后山试探', status: 'draft' })

const ctx2 = await call('novel_context', { novel: '试稿', chapter: 2 })
check(ctx2.includes('上一章') || ctx2.includes('第 1 章'), '第 2 章包带上一章结尾')
check(ctx2.includes('雨夜') || ctx2.includes('断剑'), '上一章摘要进包')
// 上一章的**绝对路径**：模型要贴语气时最先想读的就是它的全文，而包里只给结尾几段。
check(/上一章原文 `.+001-雨夜\.md`/.test(ctx2), '包头上点出上一章正文的绝对路径', (ctx2.match(/上一章原文[^\n]*/) || [''])[0])

// ---------------------------------------------------------------------------
console.log('\n[6] 体检')
const audit = await call('novel_audit', { novel: '试稿' })
check(audit.includes('体检'), 'audit 有输出', audit.slice(0, 200))
check(audit.includes('没有摘要') || audit.includes('缺摘要'), '抓到缺摘要的章')
check(audit.includes('第2章') || audit.includes('第 2 章'), '指出是第 2 章')
check(/必须处理|该处理|看一眼/.test(audit), '结论分级')

// 低字数：第 3 章写短一点
await call('novel_write', { novel: '试稿', chapter: 3, text: '他往后山走。\n\n' + '铁门在雾里。'.repeat(20), summary: '第三场', status: 'draft' })
const audit2 = await call('novel_audit', { novel: '试稿' })
// 以前这里写的是 `includes('低于硬下限') || includes('2000')`——而「2000」在体检的
// **说明文**里到处都是（"单章硬下限是 2000 字"），于是把 belowFloor 整条删掉仍然 ✓。
// 现在只认那条发现的标题，并且要求它跟第 3 章对得上。
check(audit2.includes('低于硬下限'), '体检报出低于硬下限', audit2.slice(0, 200))
// 窗口给到 900 字：标题之后先是一段解释（"单章硬下限是 2000 字…"），逐条清单还要再往后。
check(/低于硬下限[\s\S]{0,900}第\s*3\s*章|第\s*3\s*章[\s\S]{0,900}低于硬下限/.test(audit2), '并且点名是第 3 章（不是只在说明文里提了一句 2000）', (audit2.match(/低于硬下限[\s\S]{0,320}/) || [''])[0].replace(/\n/g, ' / '))

// ---------------------------------------------------------------------------
console.log('\n[7] 台账')
const ledger = await call('novel_ledger', {
  novel: '试稿',
  chapter: 1,
  patch: {
    states: [{ who: '张三', text: '左腕有旧伤，雨天会疼' }],
    items: [{ name: '断剑', holder: '张三', at: 1, bounds: '能斩三品以下的护体灵气' }],
    timeline: [{ when: '第一天 雨夜', order: 1 }],
  },
})
check(ledger.includes('台账'), '台账写入回执', ledger.slice(0, 160))
const ledgerView = await call('novel_ledger', { novel: '试稿' })
check(ledgerView.includes('断剑'), '道具读得出来')
check(ledgerView.includes('旧伤'), '角色状态读得出来')
await call('novel_ledger', { novel: '试稿', chapter: 1, patch: { items: [{ name: '断剑', holder: '李四', at: 1 }] } })
const auditLedger = await call('novel_audit', { novel: '试稿', focus: 'ledger' })
check(auditLedger.includes('双持有者') || auditLedger.includes('持有'), '台账冲突能被体检抓到', auditLedger.slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[8] 卷摘要冻结')
const frozen = await call('novel_freeze', { novel: '试稿', arcs: [{ arc: '卷一 山门', summary: '卷一：张三以断剑入门，李四收他为徒，后山的铁门第一次出现。' }] })
check(frozen.includes('摘要冻结'), '冻结成功', frozen.slice(0, 160))
const again = await call('novel_freeze', { novel: '试稿', arcs: [{ arc: '卷一 山门', summary: '改写' }] })
// 以前断言的是 `includes('已冻结')`——那是**成功回执本身**的用词（回执表格里就印着
// 「已冻结」），所以把守卫改成 `if (false)` 真去覆盖冻结摘要，这条仍然 ✓。
// 真正的判据只有一个：盘上那份摘要有没有被改。
check(again.includes('拒绝覆盖') || again.includes('force'), '再写被拒绝（要 force）', again.slice(0, 200))
{
  const onDisk = JSON.parse(fs.readFileSync(path.join(tmpRoot, '试稿', 'novel.json'), 'utf8'))
  const arcOnDisk = (onDisk.arcs || []).find((a) => a.title === '卷一 山门') || {}
  check(
    String(arcOnDisk.summary || '').includes('后山的铁门第一次出现') && !String(arcOnDisk.summary || '').includes('改写'),
    '冻结之后盘上的卷摘要一个字没变（守卫生效，不是"回执里出现了已冻结三个字"）',
    String(arcOnDisk.summary || '').slice(0, 80),
  )
}
const forced = await call('novel_freeze', { novel: '试稿', arcs: [{ arc: '卷一 山门', summary: '卷一（改）：加了铁门。', force: true }] })
check(forced.includes('摘要冻结'), 'force 才能改写')

// ---------------------------------------------------------------------------
console.log('\n[9] 风格漂移：中位语感 / 钉死 / 拔钉子')
const anchor = await call('novel_anchor', { novel: '试稿' })
check(anchor.includes('风格漂移'), 'novel_anchor 出报告', anchor.slice(0, 160))
check(anchor.includes('中位语感') || anchor.includes('锚点'), '默认不取单章（中位语感）', anchor.slice(0, 200))
const pinned = await call('novel_anchor', { novel: '试稿', setAnchor: 1 })
check(pinned.includes('第1章') || pinned.includes('第 1 章'), 'setAnchor 能钉死', pinned.slice(0, 200))
const cleared = await call('novel_anchor', { novel: '试稿', setAnchor: 0 })
// 「中位语感」在**钉死态**的提示里也写着（"传 0 拔掉钉子、回到卷内中位语感"），
// 所以 `includes('中位语感')` 对"拔钉子改成空操作"这个坏法毫无感知。只认拔钉子那句话。
check(cleared.includes('锚点已拔掉'), 'setAnchor=0 能拔钉子', cleared.slice(0, 200))
check(!cleared.includes('锚点已钉在第'), '拔完之后不再说"已钉在第 N 章"', cleared.slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[10] 交接单 / 对账包')
const handoff = await call('novel_handoff', { novel: '试稿', stage: 'cards', count: 3 })
check(handoff.includes('交接单'), '章卡交接单出得来', handoff.slice(0, 160))
check(handoff.includes('novel_outline') || handoff.includes('回写'), '交接单带回写命令')
const draftHandoff = await call('novel_handoff', { novel: '试稿', stage: 'draft', chapter: 2 })
check(draftHandoff.includes('交接单'), '执笔交接单出得来', draftHandoff.slice(0, 160))
const reconcile = await call('novel_reconcile', { novel: '试稿', scope: 'full', recent: 5 })
check(reconcile.includes('对账包'), '对账包生成', reconcile.slice(0, 160))
check(fs.existsSync(path.join(tmpRoot, '试稿', 'reconcile')), '对账包落盘')

// ---------------------------------------------------------------------------
console.log('\n[11] 文风库')
const styleSrc = path.join(tmpRoot, '_style_src.txt')
// 标尺要"这本书自己稳"：必须有多个章节做对照，所以样文要带「第N章」标记，
// 单段重复 200 遍只会得到一个 band 为空的剖面（0 个标尺维度）。
const styleLines = []
for (let ch = 1; ch <= 8; ch++) {
  styleLines.push(`第${ch}章 第${ch}夜`)
  for (let i = 0; i < 25; i++) {
    const n = (ch + i) % 5
    styleLines.push(
      '他把窗推开，外面在下雨。' +
        '桌上有一只杯子。'.repeat(n + 1) +
        (ch % 2 ? '雨停了他才走。' : '她没说话，只是把灯芯剪短了一截。'),
    )
  }
}
fs.writeFileSync(styleSrc, styleLines.join('\n\n'), 'utf8')
const measured = await call('novel_style', { action: 'measure', file: styleSrc, label: '样书甲' })
check(measured.includes('文风') || measured.includes('标尺'), 'measure 出剖面', measured.slice(0, 160))
const saved = await call('novel_style', { action: 'save', file: styleSrc, genre: '仙侠', label: '样书甲' })
check(saved.includes('已存进文风库'), 'save 存库', saved.slice(0, 200))
const listed = await call('novel_style', { action: 'list' })
check(listed.includes('样书甲'), 'list 列得出来', listed.slice(0, 200))
const used = await call('novel_style', { action: 'use', novel: '试稿', style: '样书甲' })
check(used.includes('已绑'), 'use 绑到书上', used.slice(0, 200))
const shown = await call('novel_style', { action: 'show', novel: '试稿' })
check(shown.includes('标尺') || shown.includes('文风'), 'show 看得到当前绑定')
const fit = await call('novel_style', { action: 'fit', novel: '试稿', chapter: 1 })
check(fit.includes('贴合') || fit.includes('标尺'), 'fit 量单章', fit.slice(0, 160))
const ctxStyled = await call('novel_context', { novel: '试稿', chapter: 1 })
check(ctxStyled.includes('文风标尺'), '上下文里带出标尺')

// ---------------------------------------------------------------------------
console.log('\n[12] 炼化池（文风池 / 技能池两套）')
const poolFile = path.join(tmpRoot, '_pool_src.txt')
fs.writeFileSync(poolFile, ('第一章 起\n\n' + '他把窗推开，外面在下雨。\n\n').repeat(80), 'utf8')
const addPool = await http('POST', '/pool', { action: 'add', paths: [poolFile, poolFile, '不存在文件.txt'] })
check(addPool.status === 200 && addPool.json.items.length === 1, '加进池子（重复的和不存在的被拒）')
check(addPool.json.skipped.length === 2, '拒绝原因有两条')
const g1 = await http('POST', '/pool', { action: 'group', op: 'create', group: { title: '仙侠组', genre: '仙侠' } })
check(g1.json.groups.length === 1, '建组')
const gid = g1.json.groups[0].id
const item = addPool.json.items[0]
await http('POST', '/pool', { action: 'update', id: item.id, patch: { groupId: gid } })
const moved = await http('POST', '/pool', { action: 'group', op: 'update', id: gid, patch: { section: 'refined' } })
check(moved.json.groups[0].section === 'refined', '组能移到已炼化')
check(moved.json.items[0].status === 'refined', '组员跟着走')
await http('POST', '/pool', { action: 'group', op: 'update', id: gid, patch: { section: 'raw' } })
const cmds = await http('POST', '/pool', { action: 'commands' })
check(cmds.json.commands.length === 1 && /novel_style/.test(cmds.json.commands[0].text), '文风口令是 novel_style')
const savedByCmd = await call('novel_style', { action: 'save', file: poolFile, genre: '仙侠', label: '仙侠组' })
check(savedByCmd.includes('炼化池'), '存库后回执里提到池子')
const afterSave = await http('POST', '/pool', { action: 'view' })
check(afterSave.json.items.every((x) => x.status === 'refined'), '池子自动标成已炼化')

// ---------------------------------------------------------------------------
console.log('\n[13] 底层写作技能')
const skillSrc = path.join(tmpRoot, '_skill_src.txt')
fs.writeFileSync(skillSrc, '第一章\n\n' + '他抬头看了一眼，没说话。\n\n'.repeat(60), 'utf8')
const addSkillPool = await http('POST', '/pool', { action: 'add', kind: 'skill', paths: [skillSrc] })
check(addSkillPool.status === 200 && addSkillPool.json.items.length === 1, '技能池能加书')
const sid = addSkillPool.json.items[0].id
await http('POST', '/pool', { action: 'update', kind: 'skill', id: sid, patch: { requirements: '只提对话节奏' } })
const skillCmd = await http('POST', '/pool', { action: 'commands', kind: 'skill' })
check(/novel_skill/.test(skillCmd.json.commands[0].text), '技能口令是 novel_skill brief')
check(skillCmd.json.commands[0].text.includes('只提对话节奏'), '口令带上备注里的提取要求')
const brief = await call('novel_skill', { action: 'brief', files: [skillSrc], requirements: '只提对话节奏' })
check(brief.includes('提炼 brief'), 'brief 出得来', brief.slice(0, 160))
const added = await call('novel_skill', {
  action: 'add',
  title: '对话节奏',
  rules: ['每场戏至少一次没人回答的问题', '不替读者总结这一章讲了什么'],
  sourceFiles: [skillSrc],
  requirements: '只提对话节奏',
})
check(added.includes('技能已入库'), '技能入库', added.slice(0, 160))
const skillList = await call('novel_skill', { action: 'list' })
check(skillList.includes('对话节奏') && skillList.includes('[x]'), '列表里默认勾选')
const ctxOn = await call('novel_context', { novel: '试稿', chapter: 1 })
check(ctxOn.includes('对话节奏'), '勾选中进硬约束')
await call('novel_skill', { action: 'toggle', id: 's1', enabled: false })
const ctxOff = await call('novel_context', { novel: '试稿', chapter: 1 })
check(!ctxOff.includes('对话节奏'), '取消勾选后不进硬约束')
const skillPool = await http('POST', '/pool', { action: 'view', kind: 'skill' })
check(skillPool.json.items.every((x) => x.status === 'refined'), '技能池自动标记')

// ---------------------------------------------------------------------------
console.log('\n[14] 公文 / 现实指涉 / 人物声音')
const docTypes = await call('novel_doc', { action: 'types' })
check(docTypes.includes('通告') && docTypes.includes('公告'), 'doc 列出文种')
const docCheck = await call('novel_doc', {
  action: 'check',
  text: '关于禁止在厂区内吸烟的通告\n\n为保障安全生产，现就有关事项通告如下：\n一、厂区内禁止吸烟。\n二、违者按有关规定处理。\n\n特此通告。\n\n天枢市安全生产委员会\n二〇〇八年三月十六日',
})
check(docCheck.includes('通告'), 'doc check 认得出通告', docCheck.slice(0, 160))
const penScan = await call('novel_pen', { action: 'scan', text: '他在上海交通大学门口等了很久，桌上放着小米粥。' })
check(penScan.includes('指涉') || penScan.includes('扫描'), 'pen scan 有结果', penScan.slice(0, 160))
const voice = await call('novel_voice', { novel: '试稿' })
check(voice.includes('人物声音') || voice.includes('台词'), 'voice 出体检', voice.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[15] 检索 / 导出 / 列表 / 指南')
// 检索：以前是 `includes('断剑') || includes('没找到')`——而标题里就印着「检索『断剑』」，
// 于是把检索改成永远返回 0 条仍然 ✓。这里查一个**只在第 3 章正文里**的短语，
// 并要求回执给出命中数和章节出处。
const search = await call('novel_search', { novel: '试稿', query: '铁门在雾里' })
check(search.includes('第3章') || search.includes('第 3 章'), 'search 命中第 3 章正文（不是只在标题里回显查询词）', search.slice(0, 160))
check(/命中\s*[1-9]\d*\s*条/.test(search), 'search 给出非零命中数', search.slice(0, 160))
const expMd = await call('novel_export', { novel: '试稿', format: 'md' })
check(expMd.includes('导出完成'), 'export md 成功', expMd.slice(0, 120))
const expTxt = await call('novel_export', { novel: '试稿', format: 'txt', from: 1, to: 2 })
check(expTxt.includes('导出完成'), 'export txt 带范围')
const list = await call('novel_list', {})
check(list.includes('试稿'), 'list 有书')
const guide = await call('novel_guide', { topic: 'overview' })
check(guide.length > 500, 'guide 有实质内容')
const guideBad = await call('novel_guide', { topic: '根本不存在的主题' })
check(guideBad.includes('总纲') || guideBad.length > 300, 'guide 非法 topic 回落')

// ---------------------------------------------------------------------------
console.log('\n[16] HTTP 路由')
const state = await http('GET', '/state')
check(state.status === 200 && state.json.ok, 'GET /state 200')
check(state.json.novels.length >= 1 && state.json.novels[0].title === '试稿', '/state 有这本书')
const detail = await http('GET', '/novel?slug=' + encodeURIComponent('试稿'))
check(detail.status === 200 && detail.json.novel.chapters.length >= 3, 'GET /novel 带章卡')
check(detail.json.novel.chapters[0].scenes !== undefined, '/novel 章卡带 scenes 字段（面板要用）')
const chapterHttp = await http('GET', '/chapter?slug=' + encodeURIComponent('试稿') + '&id=1')
check(chapterHttp.status === 200 && chapterHttp.json.chapter.text.includes('石阶'), 'GET /chapter 返回正文')
check(chapterHttp.json.chapter.next === 2, '/chapter 带 next')
const auditHttp = await http('POST', '/audit', { slug: '试稿' })
check(auditHttp.status === 200 && Array.isArray(auditHttp.json.findings), 'POST /audit 返回 findings')
const ctxHttp = await http('POST', '/context', { slug: '试稿', chapter: 2 })
check(ctxHttp.status === 200 && String(ctxHttp.json.text).length > 100, 'POST /context 返回上下文包')
const styleHttp = await http('POST', '/style', { slug: '试稿' })
check(styleHttp.status === 200 && Array.isArray(styleHttp.json.dims), 'POST /style 返回维度表')
check(Boolean(styleHttp.json.library) && Boolean(styleHttp.json.settings), '/style 返回文风库与设定')
const skillHttp = await http('POST', '/skills', { action: 'view' })
check(skillHttp.status === 200 && Array.isArray(skillHttp.json.skills), 'POST /skills 返回技能列表')
const worldHttp = await http('GET', '/world?slug=' + encodeURIComponent('试稿'))
check(worldHttp.status === 200 && worldHttp.json.text.includes('灵气'), 'GET /world 返回可编辑文本')
const outlineHttp = await http('GET', '/outline?slug=' + encodeURIComponent('试稿'))
check(outlineHttp.status === 200 && outlineHttp.json.text.includes('卷一'), 'GET /outline 返回可编辑文本')
const exportHttp = await http('POST', '/export', { slug: '试稿', format: 'md' })
check(exportHttp.status === 200 && fs.existsSync(exportHttp.json.path), 'POST /export 真的写了文件')
const notFound = await http('GET', '/nope')
check(notFound.status === 404, '未知路径 404')
const noBook = await http('GET', '/novel?slug=' + encodeURIComponent('根本没有这本书'))
check(noBook.status === 400 && noBook.json.ok === false, '找不到书 400 + ok:false')

// ---------------------------------------------------------------------------
console.log('\n[17] 错误路径与内容门禁')
const badBook = await call('novel_status', { novel: '根本没有这本书' })
check(badBook.includes('没做成'), '找不到书给可读错误', badBook.slice(0, 120))
const emptyWrite = await call('novel_write', { novel: '试稿', chapter: 4, text: '   ' })
check(emptyWrite.includes('没做成'), '空正文被拒绝')
const dupParagraph = '他站在门口看了很久，雨水顺着屋檐往下淌，落在青石板上溅起一层薄雾，远处有人咳嗽了一声。'
const dup = await call('novel_write', {
  novel: '试稿',
  chapter: 4,
  text: `${dupParagraph}\n\n${dupParagraph}\n\n${dupParagraph}\n\n不同的结尾。`,
})
check(dup.includes('没做成') || dup.includes('一字不差'), '重复段落被内容门禁拦下', dup.slice(0, 160))

// ---------------------------------------------------------------------------
console.log('\n[18] 字数对账（wordsync / fix）')
const chFile = path.join(tmpRoot, '试稿', 'chapters', '002-拜师.md')
const before = fs.readFileSync(chFile, 'utf8')
fs.writeFileSync(chFile, before + '\n\n' + '他站在廊下，看了很久的雨。'.repeat(20), 'utf8')
const driftAudit = await call('novel_audit', { novel: '试稿' })
check(driftAudit.includes('字数记录和正文对不上'), '体检报出字数不一致', driftAudit.slice(0, 200))
const fixed = await call('novel_audit', { novel: '试稿', fix: true })
check(fixed.startsWith('已按磁盘正文重算'), 'fix:true 先重算再体检', fixed.slice(0, 120))
const afterFix = await call('novel_audit', { novel: '试稿' })
check(!afterFix.includes('字数记录和正文对不上'), '重算之后这条消失')

// ---------------------------------------------------------------------------
console.log('\n[19] 面板要用的数据形状')
const d = (await http('GET', '/novel?slug=' + encodeURIComponent('试稿'))).json.novel
check(typeof d.summary === 'object' && typeof d.summary.chapters.total === 'number', 'payload 带 summary')
check(Array.isArray(d.arcs) && d.arcs.length >= 1, 'payload 带卷')
check(Array.isArray(d.threads) && d.threads.length >= 1, 'payload 带伏笔')
check(Boolean(d.style) && typeof d.style === 'object', 'payload 带 style')
check(Boolean(d.ledger) && typeof d.ledger === 'object', 'payload 带 ledger')
for (const key of ['goal', 'conflict', 'turn', 'ending', 'pov', 'scenes', 'knife', 'shuang', 'doc']) {
  check(key in d.chapters[0], `章卡字段 ${key} 在 payload 里`)
}

// ---------------------------------------------------------------------------
console.log('\n[20] 静默失效的几处（都用"该报就得报"来锁住）')

// 书名模糊到多本：不许静默挑一本（写错书 = 把稿子写进别人的正文里）
await call('novel_new', { title: '试稿外传', slug: '试稿外传-2008' })
const amb = await call('novel_status', { novel: '试' })
check(/能对上|给全名|完整书名/.test(amb), '书名能对上多本时要人挑，不静默选一本', amb.slice(0, 200))
const exactOne = await call('novel_status', { novel: '试稿外传-2008' })
check(!/能对上/.test(exactOne), '给全名照常工作')

// 卷名当 arc 写：要解析成卷 id，对不上的要报出来
const arcByName = await call('novel_outline', {
  novel: '试稿',
  arcs: [{ title: '卷二 下山' }],
  chapters: [{ no: 3, arc: '卷二 下山' }],
})
check(!/对不上登记的卷|对不上已登记的卷/.test(arcByName), 'outline 收下卷名并解析成 id', arcByName.slice(0, 200))
const arcIdNow = (await http('GET', '/novel?slug=' + encodeURIComponent('试稿'))).json.novel.chapters.find((c) => c.no === 3).arc
check(/^a\d+$/.test(String(arcIdNow)), '章卡上的 arc 是卷 id 而不是卷名', String(arcIdNow))
const dangling = await call('novel_outline', { novel: '试稿', chapters: [{ no: 3, arc: '根本没这个卷' }] })
check(/对不上已登记的卷/.test(dangling), '卷名对不上时回执点出来', dangling.slice(0, 300))
const danglingAudit = await call('novel_audit', { novel: '试稿', focus: 'plan' })
check(/挂在没定义的卷上/.test(danglingAudit), '体检报"章卡挂在没定义的卷上"', danglingAudit.slice(0, 400))
// 修回去
await call('novel_outline', { novel: '试稿', chapters: [{ no: 3, arc: '卷二 下山' }] })
const fixedAudit = await call('novel_audit', { novel: '试稿', focus: 'plan' })
check(!/挂在没定义的卷上/.test(fixedAudit), '改回真卷名后这条消失')

// schema 折叠之后，写错键名不许静默吞掉（原来靠 JSON Schema 的 additionalProperties 拦，
// 现在字段说明挪进了 description，就得在运行时补回来）
const strayBible = await call('novel_bible', { novel: '试稿', patch: { character: [{ name: '张三' }] } })
check(/不认识的字段/.test(strayBible) && /characters/.test(strayBible), '设定集写错顶层键要报错并列出合法键', strayBible.slice(0, 240))
const strayLedger = await call('novel_ledger', { novel: '试稿', patch: { state: [{ who: '张三', text: '手断了' }] } })
check(/不认识的字段/.test(strayLedger) && /states/.test(strayLedger), '台账写错顶层键要报错并列出合法键', strayLedger.slice(0, 240))
const okBible = await call('novel_bible', {
  novel: '试稿',
  patch: { characters: [{ name: '张三', role: '配角', speech: { length: 'short', marks: ['省略'] }, tics: ['我不知道'] }] },
})
check(/设定集已更新/.test(okBible), '写对键名照常写入', okBible.slice(0, 200))

// 有正文的章卡不许静默删
const keepCard = await call('novel_outline', { novel: '试稿', remove: { chapters: [1] } })
check(/有正文/.test(keepCard) && /没删/.test(keepCard), '删有正文的章卡时明说没删', keepCard.slice(0, 240))

// 覆盖已有正文要留旧版
const overwrite = await call('novel_write', {
  novel: '试稿',
  chapter: 1,
  text: '雨落在铁门上，他没有回头。' + '守门人换了三次姿势，灯芯爆了一次。'.repeat(90),
  summary: '重写第一章',
})
check(/覆盖了原/.test(overwrite), '覆盖已有正文时明说了', overwrite.slice(0, 300))
const histDir = path.join(tmpRoot, '试稿', 'chapters', '.history')
check(fs.existsSync(histDir) && fs.readdirSync(histDir).length >= 1, '旧版留在 chapters/.history')

// 空的 /world/save 不许清空世界观
await call('novel_bible', { novel: '试稿', patch: { world: [{ topic: '门规', rule: '不许下山' }] } })
const wipe = (await http('POST', '/world/save', { slug: '试稿', text: '' })).json
check(Boolean(wipe && wipe.ok === false), '空文本保存世界观被拦住', JSON.stringify(wipe).slice(0, 200))
const worldAfter = (await http('GET', '/world?slug=' + encodeURIComponent('试稿'))).json
check(String(worldAfter.text).includes('不许下山'), '世界观没被清空')

// 未知 action 不许悄悄变成"看一遍"
const badPool = (await http('POST', '/pool', { kind: 'style', action: '乱写一个' })).json
check(Boolean(badPool && badPool.ok === false), '/pool 未知 action 报错')
const badSkills = (await http('POST', '/skills', { action: '乱写一个' })).json
check(Boolean(badSkills && badSkills.ok === false), '/skills 未知 action 报错')
const badStyle = (await http('POST', '/style', { slug: '试稿', action: '乱写一个' })).json
check(Boolean(badStyle && badStyle.ok === false), '/style 未知 action 报错')

// /export 要接住面板传的区间和路径
const expRange = (await http('POST', '/export', { slug: '试稿', format: 'md', from: 1, to: 1, out: 'exports/只要一章.md' })).json
check(Boolean(expRange && expRange.ok), '/export 接住了 from/to/out', JSON.stringify(expRange).slice(0, 200))
check(fs.existsSync(path.join(tmpRoot, '试稿', 'exports', '只要一章.md')), '/export 的自定路径真的写了文件')
const expOnly = (await http('POST', '/export', { slug: '试稿', format: 'md', onlyFinal: true })).json
check(Boolean(expOnly && expOnly.ok), '/export onlyFinal 生效', JSON.stringify(expOnly).slice(0, 200))

// ---------------------------------------------------------------------------
console.log('\n[21] 炼化口令：存进哪个库、差什么、单本也能炼')
{
  // 单本自带题材（不进组）也要能炼：题材是标尺唯一的归档依据
  const solo = path.join(tmpRoot, '_solo_src.txt')
  fs.writeFileSync(solo, Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 章 夜\n\n他推开门，外面在下雨。她把伞收在门口，水顺着伞骨滴下来。\n\n`).join(''), 'utf8')
  const added = await http('POST', '/pool', { action: 'add', paths: [solo] })
  const soloId = added.json.items.find((x) => x.name === '_solo_src').id
  await http('POST', '/pool', { action: 'update', id: soloId, patch: { genre: '玄幻' } })
  let cmds = await http('POST', '/pool', { action: 'commands' })
  const soloCmd = cmds.json.commands.find((c) => c.label === '_solo_src')
  check(Boolean(soloCmd), '单本没进组也生成口令')
  check(soloCmd && soloCmd.missing.length === 0, '单本填了题材就不用再补', JSON.stringify(soloCmd && soloCmd.missing))
  check(soloCmd && soloCmd.text.includes('"genre":"玄幻"'), '单本的题材进了命令', soloCmd && soloCmd.text.slice(0, 160))
  check(soloCmd && soloCmd.text.includes('存进文风库'), '口令自己说明存进哪个库')

  // 口令要能原样跑：把 text 里那行 JSON 抽出来直接执行，看库和池子有没有真的动
  const cmdLine = soloCmd.text.split('\n').find((l) => l.startsWith('novel_style '))
  check(Boolean(cmdLine), '口令里有一行可执行的 novel_style')
  if (cmdLine) {
    const cmdArgs = JSON.parse(cmdLine.slice('novel_style '.length))
    const ran = await call('novel_style', cmdArgs)
    check(ran.includes('已存进文风库'), '照口令原样跑，真的进了文风库', ran.slice(0, 200))
    const lib = await call('novel_style', { action: 'list' })
    check(lib.includes('_solo_src'), '文风库里出现了这一份', lib.slice(0, 200))
    const poolAfter = await http('POST', '/pool', { action: 'view' })
    const soloAfter = poolAfter.json.items.find((x) => x.id === soloId)
    check(soloAfter && soloAfter.status === 'refined' && soloAfter.styleId, '跑完池子自动挪到已炼化并记下 styleId', JSON.stringify(soloAfter))
  }

  // 没题材的组：要标出"差题材"，而不是给一条跑不通的命令让人试
  const g2 = await http('POST', '/pool', { action: 'group', op: 'create', group: { title: '没题材组' } })
  const gid2 = g2.json.group.id
  await http('POST', '/pool', { action: 'update', id: soloId, patch: { groupId: gid2 } })
  await http('POST', '/pool', { action: 'update', id: soloId, patch: { genre: '' } })
  cmds = await http('POST', '/pool', { action: 'commands' })
  const blocked = cmds.json.commands.find((c) => c.label === '没题材组')
  check(Boolean(blocked) && blocked.missing.includes('genre'), '没题材的组被标成缺 genre', JSON.stringify(blocked && blocked.missing))
  check(blocked && blocked.text.includes('先补题材'), '口令里说清了缺什么', blocked && blocked.text.slice(0, 120))

  // 技能口令必须和文风口令分开（面板漏传 kind 时以前会复制出一条 novel_style）
  fs.writeFileSync(path.join(tmpRoot, '_skill2.txt'), '第一章\n\n他抬头看了一眼，没说话。\n\n'.repeat(40), 'utf8')
  await http('POST', '/pool', { action: 'add', kind: 'skill', paths: [path.join(tmpRoot, '_skill2.txt')] })
  const sview = await http('POST', '/pool', { action: 'view', kind: 'skill' })
  const sk2 = sview.json.items.find((x) => x.name === '_skill2')
  await http('POST', '/pool', { action: 'update', kind: 'skill', id: sk2.id, patch: { requirements: '只提对话节奏' } })
  const skillCmds = await http('POST', '/pool', { action: 'commands', kind: 'skill' })
  const s1 = skillCmds.json.commands.find((c) => c.label === '_skill2')
  check(Boolean(s1) && /novel_skill/.test(s1.text) && !/novel_style/.test(s1.text), '技能池的口令是 novel_skill，不是 novel_style')
  check(Boolean(s1) && s1.text.includes('写进技能库'), '技能口令说清了"提炼完要写进技能库"', s1 && s1.text.slice(0, 160))
  const styleCmds = await http('POST', '/pool', { action: 'commands', kind: 'style' })
  check(styleCmds.json.commands.every((c) => !/novel_skill/.test(c.text)), '文风池的口令不会混进 novel_skill')

  // 组跟着归位：一组炼完了，这个组要从「未炼化」挪到「已炼化」；
  // 不然界面上是一个"0 本的组"还挂在未炼化里，看着像炼化没发生
  const moveSrc = path.join(tmpRoot, '_move_src.txt')
  fs.writeFileSync(
    moveSrc,
    Array.from({ length: 26 }, (_, i) => `第 ${i + 1} 章 灯\n\n他推开门，外面在下雨。她把伞收在门口，水顺着伞骨滴下来，在门槛上积成一小片。\n\n「你回来了。」她说，声音很轻，像是怕吵醒谁；手里还捏着那只没洗完的碗。\n\n他没有回答，走到桌边坐下，看着碗里那点剩汤，汤面上浮着一层薄油。\n\n`).join(''),
    'utf8',
  )
  const mvAdd = await http('POST', '/pool', { action: 'add', paths: [moveSrc] })
  const mvItem = mvAdd.json.items.find((x) => x.name === '_move_src')
  const mvGroup = await http('POST', '/pool', { action: 'group', op: 'create', group: { title: '归位组', genre: '玄幻' } })
  await http('POST', '/pool', { action: 'update', id: mvItem.id, patch: { groupId: mvGroup.json.group.id } })
  const mvCmds = await http('POST', '/pool', { action: 'commands' })
  const mvCmd = mvCmds.json.commands.find((c) => c.label === '归位组')
  check(Boolean(mvCmd), '归位组的组口令在')
  if (mvCmd) {
    const mvArgs = JSON.parse(mvCmd.text.split('\n').find((l) => l.startsWith('novel_style ')).slice('novel_style '.length))
    await call('novel_style', mvArgs)
    const mvView = await http('POST', '/pool', { action: 'view' })
    const g = mvView.json.groups.find((x) => x.title === '归位组')
    check(g && g.section === 'refined', '炼完之后整组挪到「已炼化」', JSON.stringify(g))
  }

  // 技能口令也要能原样跑：brief → add，池子自动归位
  const sLine = s1.text.split('\n').find((l) => l.startsWith('novel_skill '))
  check(Boolean(sLine), '技能口令里有一行可执行的 novel_skill')
  if (sLine) {
    const sArgs = JSON.parse(sLine.slice('novel_skill '.length))
    const briefText = await call('novel_skill', sArgs)
    check(/brief|步骤|规矩/.test(briefText), '照口令原样跑，出得来提炼说明', briefText.slice(0, 160))
    const addBack = await call('novel_skill', {
      action: 'add',
      title: '夜雨的对话',
      rules: ['一场对话里至少留一个没人回答的问题'],
      sourceFiles: sArgs.files,
      requirements: sArgs.requirements || '',
    })
    check(addBack.includes('技能已入库'), '提炼结果能写进技能库', addBack.slice(0, 160))
    const sv = await http('POST', '/pool', { action: 'view', kind: 'skill' })
    const skAfter = sv.json.items.find((x) => x.name === '_skill2')
    check(skAfter && skAfter.status === 'refined', '技能池里那本自动挪到已炼化', JSON.stringify(skAfter))
  }

  // 「第 1 章」这种带空格的写法也要认（只认「第1章」的话，样书会被判成 0 章）
  const spaced = path.join(tmpRoot, '_spaced.txt')
  fs.writeFileSync(
    spaced,
    Array.from(
      { length: 24 },
      (_, i) =>
        `第 ${i + 1} 章 雨\n\n` +
        '他推开门，外面在下雨。她把伞收在门口，水顺着伞骨滴下来，在门槛上积成一小片，映着屋里那盏灯。\n\n' +
        '「你回来了。」她说，声音很轻，像是怕吵醒谁；手里还捏着那只没洗完的碗，指尖沾着一点泡沫。\n\n' +
        '他没有回答，走到桌边坐下，看着碗里那点剩汤，汤面上浮着一层薄油，冷了以后结成一圈。\n\n',
    ).join(''),
    'utf8',
  )
  const measured = await call('novel_style', { action: 'measure', file: spaced })
  check(/切出 \d+ 章/.test(measured), '「第 1 章」能切出章（不再当成没有章节标记）', measured.split('\n').slice(0, 2).join(' / '))
}

// ---------------------------------------------------------------------------
// 熔炉：五家笔法合成的那一套（规则、标尺、可绑定、不重复注入）
{
  const { guide: guideOf, GUIDE_TOPICS } = await import('../lib/guide.js')
  const { FURNACE_RULES, furnaceProfile } = await import('../lib/furnace.js')
  const text = guideOf('furnace')
  check(/熔炉/.test(text) && text.length > 3000, 'novel_guide topic=furnace 出得来', `${text.length} 字符`)
  check(text.includes('古典的骨') && text.includes('配额'), '熔炉有分工表与配额表', text.slice(0, 40))
  check(GUIDE_TOPICS.includes('furnace') && GUIDE_TOPICS.includes('熔炉'), 'topic 清单里有 furnace 与中文别名', GUIDE_TOPICS.length + ' 个')
  check(guideOf('熔炉').includes('作家丙') && guideOf('五家笔法').includes('作家丁'), '中文别名能归到熔炉')
  check(FURNACE_RULES.length === 16, '熔炉技能 16 条', String(FURNACE_RULES.length))
  check(FURNACE_RULES.every((r) => r.length <= 60), '每条规则不超过 60 字（能进上下文）', String(Math.max(...FURNACE_RULES.map((r) => r.length))))
  const prof = furnaceProfile()
  check(prof.gates.length === 8 && prof.band['句均'], '标尺 8 项且带区间', prof.gates.join(','))
  // 把熔炉装进这个临时书库（真库里的那一份在用户机器上，smoke 不碰）
  const styleDir = path.join(tmpRoot, '_styles')
  fs.mkdirSync(styleDir, { recursive: true })
  const furnaceRec = { ...prof, id: '熔炉', label: '熔炉', genre: '', at: new Date().toISOString(), rules: FURNACE_RULES }
  fs.writeFileSync(path.join(styleDir, '熔炉.json'), JSON.stringify(furnaceRec, null, 1), 'utf8')
  fs.writeFileSync(
    path.join(styleDir, 'index.json'),
    JSON.stringify([{ id: '熔炉', label: '熔炉', genre: '', words: prof.words, chapters: 0, gates: 8, rules: 16, at: furnaceRec.at }], null, 1),
    'utf8',
  )
  // 绑上去之后，硬约束里要出现标尺那一行；同一批规则不许在「技能」里再重复一遍
  const use = await call('novel_style', { action: 'use', novel: '试稿', style: '熔炉' })
  check(use.includes('已绑') || use.includes('并入'), '熔炉能绑到书上', use.split('\n')[0])
  const ctxF = await call('novel_context', { novel: '试稿', chapter: 2, budget: 9000 })
  check(/文风标尺/.test(ctxF), '绑定后上下文里出现「文风标尺」', '')
  check(/句子长度 2\d–\d+ 字/.test(ctxF), '标尺那一行带具体区间', (ctxF.match(/句子长度[^；]*/) || [''])[0])
}

// 自然度：独立于体检（不产生 bad）、不出总分、给原文与区间、决定能落盘
{
  const nat = await call('novel_natural', { novel: '试稿' })
  check(/自然度/.test(nat), 'novel_natural 出得来报告', nat.slice(0, 80))
  check(/不出总分/.test(nat), '报告里说明了为什么不出总分', '')
  check(!/(总分|得分|评分)[：: ]?\d/.test(nat), '自然度报告里没有分数', (nat.match(/(总分|得分|评分)[：: ]?\d/g) || [''])[0])
  check(/扫了 \d+ 章/.test(nat) || /没有可分析的正文/.test(nat), '报告里有扫描范围', (nat.match(/扫了[^\n]*/) || [''])[0])
  check(!/\[问题\]/.test(nat), '自然度不出 bad（不混进"必须处理"）', '')

  // 拿一条真实 id 走完整回路：保留 → 落盘 → 撤销
  const idHit = nat.match(/natural-[a-z_]+-[0-9a-f]{8}/)
  if (idHit) {
    const id = idHit[0]
    const dec = await call('novel_natural', { novel: '试稿', action: 'decide', id, decision: 'keep', reason: 'smoke 测试' })
    check(/记下了/.test(dec), 'decide 记下决定', dec.slice(0, 80))
    const natFile = path.join(tmpRoot, '试稿', '_natural.json')
    check(fs.existsSync(natFile), '决定落盘到 _natural.json', natFile)
    const saved = JSON.parse(fs.readFileSync(natFile, 'utf8'))
    check(Boolean(saved.decisions && saved.decisions[id]), '_natural.json 里有这一条', JSON.stringify(Object.keys(saved.decisions || {})))
    const again = await call('novel_natural', { novel: '试稿' })
    check(!again.includes(id), '标了保留之后不再出现在报告里', '')
    await call('novel_natural', { novel: '试稿', action: 'decide', id, decision: 'clear' })
    check(Object.keys(JSON.parse(fs.readFileSync(natFile, 'utf8')).decisions || {}).length === 0, 'clear 能撤销', '')
  } else {
    check(true, '（这章没有自然度提示，跳过决定回路）', '')
  }

  // 不存在的 id：要给出"原句不在了"的说明，不能是一句看不懂的参数错
  const ghost = await call('novel_natural', { novel: '试稿', action: 'decide', id: 'natural-emotion_explained-deadbeef', decision: 'keep' })
  check(/不在当前的扫描结果里/.test(ghost), 'decide 一个不存在的 id 时说明白了', ghost.split('\n').slice(0, 3).join(' | '))
}

// ---------------------------------------------------------------------------
// 入口形状闸：错的东西必须当场报，不能"看起来成功"
// ---------------------------------------------------------------------------
//
// 这一组钉的是四类**静默失效**，共同点是回执和成功时长得一模一样：
//   ① `characters: ['张三']` 是文档里写着的快写形态，但写盘循环只认对象——
//      字符串会被 `raw.name` 取成 undefined 然后 continue，回执「人物 0 条」；
//   ② `characters: { name: '张三' }`（忘了方括号）**顶层键是对的**，键名闸一句
//      话都不会说，而写盘循环是 `Array.isArray ? … : []`，整个 section 被跳过；
//   ③ `remove: ['张三']` 看着像"删掉张三"，但 remove 底下分四栏，结果一个人都不删；
//   ④ 380 张卡整批贴错时逐行报一遍是 72,495 字符的报错，把整条回执淹掉。
// 前三条是"什么都没发生"，第四条是"什么都说了一万遍"——同一个入口的两个反面。
{
  const created = await call('novel_new', { title: '闸门测试' })
  check(/已建项目/.test(created), '建一本专门测闸门的书', created.split('\n')[0])

  // ① 快写形态
  const chars = await call('novel_bible', { novel: '闸门测试', patch: { characters: ['张三'] } })
  check(/人物 1 条/.test(chars), "characters: ['张三'] 真的写进去一个人物", chars.split('\n').slice(0, 3).join(' | '))
  const threads = await call('novel_bible', { novel: '闸门测试', patch: { threads: ['左腕的旧伤'] } })
  check(/伏笔 1 条/.test(threads), "threads: ['左腕的旧伤'] 真的写进去一条线", threads.split('\n').slice(0, 3).join(' | '))
  const bibleRead = await call('novel_bible', { novel: '闸门测试' })
  check(bibleRead.includes('张三'), '快写形态登记的人物出现在设定集里', bibleRead.slice(0, 120))
  // 字符串有 `.length`，而人物那一层要合并说话方式，`directSpeech` 的键里正好有
  // `length`（句长档位）。不先归一的话，一个只有名字的人物会被写成"说话很短：两个字"。
  check(
    !/句长[^\n]{0,10}[：:]\s*2\b/.test(bibleRead),
    '字符串的 .length 没有被当成句长档位',
    (bibleRead.match(/句长[^\n]*/) || [''])[0],
  )

  // ② 形状错：该给数组、给了对象
  const asObj = await call('novel_bible', { novel: '闸门测试', patch: { characters: { name: '李四' } } })
  check(/characters 要写成数组/.test(asObj), 'characters: {…} 被拒（不然整个 section 静默跳过）', asObj)
  const removeArr = await call('novel_bible', { novel: '闸门测试', patch: { remove: ['张三'] } })
  check(/remove 要写成对象/.test(removeArr), "remove: ['张三'] 被拒并说清该写成什么", removeArr)
  const cardObj = await call('novel_outline', { novel: '闸门测试', chapters: { 1: { title: 'x' } } })
  check(/chapters 要写成数组/.test(cardObj), 'chapters: {1:{…}} 被拒', cardObj)

  // ③ 字符串行写在不支持的 section
  const worldStr = await call('novel_bible', { novel: '闸门测试', patch: { world: ['灵气分级'] } })
  check(/world 里的第 0 条写成了字符串/.test(worldStr), 'world: [字符串] 被拒', worldStr)
  check(/topic: '灵气分级'/.test(worldStr), '报错里给了能直接抄的对象例子', worldStr)

  // ④ 嵌套键报错：一条说全，一片说清
  const oneCard = await call('novel_outline', { novel: '闸门测试', chapters: [{ no: 1, titel: '拼错了' }] })
  check(/chapters\[0\] 里有不认识的字段：titel/.test(oneCard), '单条坏行点名到条', oneCard)
  check(/chapters\[\] 这一层能写的键/.test(oneCard), '白名单说了一次，读的人知道该改成什么', oneCard)
  const manyCards = Array.from({ length: 380 }, (_, i) => ({ no: i + 1, titel: `第${i + 1}章` }))
  const flood = await call('novel_outline', { novel: '闸门测试', chapters: manyCards })
  check(/还有 377 条同样的错/.test(flood), '380 条坏行只说三条，并交代还剩多少', flood.slice(0, 200))
  check(String(flood).length < 2500, `380 条坏行的报错不再有 7 万字符（实际 ${String(flood).length}）`, '')

  // ⑤ 台账的形状错：`typeof [] === 'object'` 是这一整类坑的入口
  const lPatchArr = await call('novel_ledger', { novel: '闸门测试', patch: [{ who: '张三', text: 'x' }] })
  check(/patch 要写成对象/.test(lPatchArr), '台账 patch: [数组] 被拒（数组也会被 typeof 认成 object）', lPatchArr)
  const lStatesObj = await call('novel_ledger', { novel: '闸门测试', patch: { states: { who: '张三', text: 'x' } } })
  check(/states 要写成数组/.test(lStatesObj), '台账 states: {…} 被拒', lStatesObj)
  const lStatesStr = await call('novel_ledger', { novel: '闸门测试', patch: { states: ['张三'] } })
  check(/states 里的第 0 条写成了字符串/.test(lStatesStr), '台账 states: [字符串] 被拒', lStatesStr)
  const lRemoveArr = await call('novel_ledger', { novel: '闸门测试', patch: { remove: ['张三'] } })
  check(/remove 要写成对象/.test(lRemoveArr), '台账 remove: [数组] 被拒', lRemoveArr)
  const lOk = await call('novel_ledger', { novel: '闸门测试', patch: { states: [{ who: '张三', text: '左腕的旧伤在雨天会疼' }] } })
  check(/台账已写入/.test(lOk) && /角色状态 1/.test(lOk), '合法台账照常写入（闸不能把对的也挡住）', lOk.split('\n').slice(0, 4).join(' | '))

  // ⑥ remove 底下每一栏必须是数组
  const rStr = await call('novel_bible', { novel: '闸门测试', patch: { remove: { characters: '张三' } } })
  check(/patch\.remove\.characters 要写成数组/.test(rStr), 'remove.characters 写字符串被拒（不然崩在 .map 上）', rStr)
  const rNum = await call('novel_outline', { novel: '闸门测试', remove: { chapters: 3 } })
  check(/remove\.chapters 要写成数组/.test(rNum), 'remove.chapters 写数字被拒（不然一张卡都不删）', rNum)

  // ⑦ 部里挂的卷：写错形状、或者卷名对不上
  const partArcStr = await call('novel_outline', { novel: '闸门测试', parts: [{ title: '第一部', arcs: 'a1' }] })
  check(/parts\[0\]\.arcs 要写成数组/.test(partArcStr), 'parts[0].arcs 写字符串被拒（不然这个部挂不上任何卷）', partArcStr)
  await call('novel_outline', { novel: '闸门测试', arcs: [{ title: '卷一 山门', goal: '入门' }] })
  const partMiss = await call('novel_outline', {
    novel: '闸门测试',
    parts: [{ title: '第一部', arcs: ['卷一 山门', '卷二 血夜'] }],
  })
  check(/部里有 1 个卷名对不上/.test(partMiss), '部里对不上的卷名被报出来（以前被 .filter(Boolean) 静默滤掉）', partMiss)
  check(/卷二 血夜/.test(partMiss), '报的是那个对不上的具体名字', partMiss)
}

// ---------------------------------------------------------------------------
// 租约回执：`stateOf().lease` 以前一个消费者都没有
// ---------------------------------------------------------------------------
// 于是"另一个窗口正拿着这本书"这件事在任何回执里都不存在——用户能看到的只有
//「开关亮着、已跑 0/3」，而它在三种完全不同的处境下长得一模一样：没绑、卡住、轮不到。
{
  const base = {
    enabled: true,
    done: 0,
    maxChapters: 3,
    slug: '闸门测试',
    bound: true,
    agentId: 'abcdef123456',
    phase: 'idle',
  }
  const held = mod.renderAutoState({
    ...base,
    lease: {
      session: 'other-xyz',
      short: 'n-xyz',
      pid: 4242,
      ageMs: 12000,
      live: true,
      mine: false,
      blocked: true,
      bad: '',
      why: '租约在另一个窗口手上（会话 n-xyz，pid 4242）',
    },
  })
  check(/租约：另一个对话/.test(held), '别人的活租约摆到回执上', held)
  check(/轮不到你/.test(held), '说清了"这一轮轮不到你"', '')
  check(/上一轮没排上/.test(held), 'blocked 的原因也露出来（和"空转"分开）', '')
  // `why` 是 host 侧的一整句中文，英文界面下没法治；`how` 是种类，能自己拼。
  const byHow = mod.renderAutoState({
    ...base,
    lease: { session: 'other-xyz', short: 'n-xyz', pid: 4242, ageMs: 1, live: true, mine: false, blocked: true, bad: '', how: 'held', why: '租约在另一个窗口手上（会话 n-xyz，pid 4242）' },
  })
  check(/上一轮没排上：另一个对话（`n-xyz`，pid 4242）正拿着这本书/.test(byHow), 'lease.how=held 时自己拼句子，不直接贴 why', byHow.split('\n').find((l) => l.includes('没排上')) || byHow)
  const byWhy = mod.renderAutoState({
    ...base,
    lease: { session: 'other-xyz', short: 'n-xyz', pid: 4242, ageMs: 1, live: true, mine: false, blocked: true, bad: '', why: '租约在另一个窗口手上（会话 n-xyz，pid 4242）' },
  })
  check(/上一轮没排上：租约在另一个窗口手上/.test(byWhy), '没有 how（老 host）时退回整句原文，不吞信息', byWhy.split('\n').find((l) => l.includes('没排上')) || byWhy)
  const expired = mod.renderAutoState({
    ...base,
    lease: { session: 'gone', short: 'e-gone', pid: 1, ageMs: 240000, live: false, mine: false, blocked: false, bad: '', why: '' },
  })
  check(/最后一次心跳 240 秒前/.test(expired) && /超出 90 秒的持有期限/.test(expired), '过期租约说清多久之后能接管', expired)
  // 心跳落在未来 = 系统时钟被改过。leaseInfo 现在把带符号的 ageMs 原样交出来，
  // 回执不能拿绝对值说"N 秒前"，也不能抹成 0——那会印出「已经 0 秒没有心跳、
  // 超过 90 秒的期限」这种自相矛盾的话，而它恰恰是排查时钟问题时最该看清的一行。
  const skewed = mod.renderAutoState({
    ...base,
    lease: { session: 'skew', short: 'e-skew', pid: 7, ageMs: -600000, live: false, mine: false, blocked: false, bad: '', why: '' },
  })
  check(/心跳时间落在未来 600 秒/.test(skewed), '心跳落在未来时说清是时钟问题', skewed)
  check(!/已经 0 秒没有心跳/.test(skewed), '负数 ageMs 不被抹成 0 印出自相矛盾的话', skewed)
  const mineLease = mod.renderAutoState({
    ...base,
    lease: { session: 'me', short: 'e-me', pid: 9, ageMs: 3000, live: true, mine: true, blocked: false, bad: '', why: '' },
  })
  check(/租约：这个对话正拿着/.test(mineLease), '自己的租约不会被说成"另一个对话"', mineLease)
  check(!mod.renderAutoState({ ...base }).includes('租约'), '没有租约文件时一个字都不提（configure 的返回里没有 lease）', '')
  const badLease = mod.renderAutoState({
    ...base,
    lease: { session: '', short: '', pid: 0, ageMs: 0, live: false, mine: false, blocked: false, bad: '租约文件不是合法 JSON', why: '' },
  })
  check(/租约文件读不出来/.test(badLease), '坏租约文件要报，不能假装没有', badLease)
}

// ---------------------------------------------------------------------------
// 读失败清单必须**按书分开取**
// ---------------------------------------------------------------------------
// 以前 `drainChapterReadWarnings()` 是无参全取，调用方拿到之后才 `.filter(w => w.dir === …)`。
// 于是"先体检 A 书、再体检 B 书"这条路上，A 那一次把 B 的记录连带取走了——
// 记录没丢过，只是被别人的一次体检吃掉，而 B 那边看起来就是"一章都没问题"。
{
  const store = await import('../lib/store.js')
  const brokenCard = { no: 1, title: '测试', words: 12, file: 'chapters/001-测试.md' }
  const mk = (name) => {
    const dir = path.join(tmpRoot, name)
    // 把"正文文件"本身建成目录：readFileSync 会 EISDIR，正好走进容错分支。
    fs.mkdirSync(path.join(dir, 'chapters', '001-测试.md'), { recursive: true })
    return dir
  }
  const a = mk('drain-a')
  const b = mk('drain-b')
  store.readChapterText(a, brokenCard)
  store.readChapterText(b, brokenCard)
  const onlyA = store.drainChapterReadWarnings(a)
  check(onlyA.length === 1 && onlyA[0].dir === a, '按书取只拿到这一本的记录', JSON.stringify(onlyA))
  const rest = store.drainChapterReadWarnings()
  check(rest.length === 1 && rest[0].dir === b, '另一本的记录没被 A 那次取走（不传 dir 仍然全取全清）', JSON.stringify(rest))
  check(store.drainChapterReadWarnings(a).length === 0, '取过就清掉，不会重复念', '')

  // ---- 找文件有两条线索，读不到有三种原因 ----
  // 只认 card.file 会把"卡上没记 file、文件却好好躺在 chapters/ 里"的章读成空
  // （《某长篇》380 张卡只有一张带 file）。而三条都找不到时，"稿子丢了"和
  // "还没写"在统计里长得一样——这两件事该做的事完全不同。
  const cardWith = (extra) => ({ no: 3, title: '雪夜', status: 'planned', words: 0, file: '', ...extra })

  const d1 = path.join(tmpRoot, 'read-fallback')
  fs.mkdirSync(path.join(d1, 'chapters'), { recursive: true })
  fs.writeFileSync(path.join(d1, store.chapterFileRel(cardWith({}))), '他是被雨声吵醒的。\n', 'utf8')
  const gotBack = store.readChapterText(d1, cardWith({}))
  check(gotBack.includes('雨声'), '卡上没记 file 时按约定路径兜底读到了（以前读成空）', JSON.stringify(gotBack))
  check(store.drainChapterReadWarnings(d1).length === 0, '兜底读到的时候不记任何警告', '')

  const d2 = path.join(tmpRoot, 'read-missing')
  fs.mkdirSync(d2, { recursive: true })
  store.readChapterText(d2, cardWith({ words: 2180 }))
  const miss = store.drainChapterReadWarnings(d2)
  check(miss.length === 1 && miss[0].kind === 'missing', '卡上有字数、磁盘上没文件 → 记成 missing', JSON.stringify(miss))
  check(/2,180/.test(String(miss[0] && miss[0].why)), 'missing 的 why 里带着卡上记的字数', miss[0] && miss[0].why)

  const d3 = path.join(tmpRoot, 'read-planned')
  fs.mkdirSync(d3, { recursive: true })
  store.readChapterText(d3, cardWith({}))
  check(store.drainChapterReadWarnings(d3).length === 0, 'planned + 0 字不刷警告（《某长篇》379 张卡就是这个形状）', '')

  const d4 = path.join(tmpRoot, 'read-blank')
  fs.mkdirSync(path.join(d4, 'chapters'), { recursive: true })
  fs.writeFileSync(path.join(d4, store.chapterFileRel(cardWith({}))), '   \n\n  ', 'utf8')
  store.readChapterText(d4, cardWith({ words: 900 }))
  const blank = store.drainChapterReadWarnings(d4)
  check(blank.length === 1 && blank[0].kind === 'blank', '文件在但里面是空白 → 记成 blank', JSON.stringify(blank))

  // 写路径要拦住：这一章在卡上有字数，文件却没了。此时 append 会把整章变成新的几十字。
  let refused = ''
  try {
    store.readChapterText(d2, cardWith({ words: 2180 }), { strict: true })
  } catch (e) {
    refused = String((e && e.message) || e)
  }
  check(/正文文件不在了/.test(refused), 'strict 读：有字数却没文件时直接拦住', refused)
  check(/这不是"还没写"/.test(refused), '拦住时说清了这不是"还没写"', refused)

  // 同一章读两次只记一条：体检 / 上下文 / 导出 / 检索会各读一遍同一章
  store.readChapterText(d2, cardWith({ words: 2180 }))
  store.readChapterText(d2, cardWith({ words: 2180 }))
  check(store.drainChapterReadWarnings(d2).length === 1, '同一章读多次只记一条（不然一次体检会挂一串重复）', '')
}

// ---------------------------------------------------------------------------
// 三种读失败原因在体检报告里要分成三段，措辞各不相同
// ---------------------------------------------------------------------------
{
  const store = await import('../lib/store.js')
  await call('novel_new', { title: '读失败分组' })
  const body = '他把袖子拉到手腕上，指头在桌沿敲了三下。窗外的雨点子打在铁皮棚上，一下一下，像有人在数。'
  const seed = async (no, title) => {
    await call('novel_write', { novel: '读失败分组', chapter: no, title, force: true, text: body.repeat(40) })
    return path.join(tmpRoot, '读失败分组', store.chapterFileRel({ no, title }))
  }
  const f1 = await seed(1, '雪夜')
  const f2 = await seed(2, '空文件')
  const f3 = await seed(3, '被占住')
  fs.rmSync(f1, { force: true })
  fs.writeFileSync(f2, '   \n\n  ', 'utf8')
  fs.rmSync(f3, { force: true })
  fs.mkdirSync(f3, { recursive: true })

  const report = await call('novel_audit', { novel: '读失败分组' })
  check(/## ⚠ 有 3 章正文读不出来/.test(report), '体检报告末尾点了名（3 章）', report.slice(-600))
  check(/卡上记着有正文，磁盘上找不到文件（1 章）/.test(report), '「稿子丢了」单独一段', report.slice(-600))
  check(/文件在，但里面是空的（1 章）/.test(report), '「文件是空的」单独一段', report.slice(-600))
  check(/文件在、但内容读不到（1 章）/.test(report), '「内容读不到」单独一段', report.slice(-600))
  check(/这不是稿子丢了/.test(report) || /这是稿子丢了，不是还没写/.test(report), '三段各自给了下一步该怎么办', '')
  check(!/把它们当成空章算了（文件在、内容读不到）/.test(report), '不再用一句笼统的话盖住三种原因', '')

  // 面板阅读器：正文为空时必须说清是"还没写"还是"丢了"。
  // 以前它只拿到 `text: ''`，于是把"稿子丢了"画成「这一章还没有正文」——
  // 同一屏上面还写着「2,100 字」，两句话自相矛盾。
  const getChapter = async (no) => {
    const r = await http('GET', `/chapter?slug=${encodeURIComponent('读失败分组')}&id=${no}`)
    return (r.json && r.json.chapter) || {}
  }
  const ch1 = await getChapter(1)
  check(ch1.textState === 'missing', '第 1 章（文件丢了）→ textState=missing', JSON.stringify(ch1.textState))
  check(/找不到|不在了/.test(String(ch1.textIssue)), '并且给了一句人能看懂的话', ch1.textIssue)
  const ch2 = await getChapter(2)
  check(ch2.textState === 'blank', '第 2 章（文件在但空）→ textState=blank', JSON.stringify(ch2.textState))
  const ch3 = await getChapter(3)
  check(ch3.textState === 'unreadable', '第 3 章（正文位置是个目录）→ textState=unreadable', JSON.stringify(ch3.textState))

  // 还没写的章仍然是 empty，不能被说成"丢了"
  await call('novel_outline', { novel: '读失败分组', chapters: [{ no: 9, title: '还没写' }] })
  const ch9 = await getChapter(9)
  check(ch9.textState === 'empty' && ch9.textIssue === '', '还没写的章 → textState=empty（不说成丢了）', JSON.stringify([ch9.textState, ch9.textIssue]))

  // 面板顶部那个进度条读的是 /state 的 summary —— 它必须带上"盘上真有"的那一份，
  // 否则正文没了的时候它照样画一个好看的百分比（实测 33.6% vs 真实 16.8%）。
  const st = await http('GET', '/state')
  const rows = (st.json && st.json.novels) || []
  const row = rows.find((n) => n.slug === '读失败分组')
  check(Boolean(row), '/state 里有这本书', JSON.stringify(rows.map((n) => n.slug)))
  check(row && Number(row.missingCount) >= 1, '/state 带上了 missingCount（进度条才能自证）', row && String(row.missingCount))
  check(row && Number.isFinite(Number(row.wordsOnDisk)), '/state 带上了 wordsOnDisk', row && String(row.wordsOnDisk))
  check(row && Array.isArray(row.missingSample), '/state 带上了 missingSample', row && JSON.stringify(row.missingSample))
  check(
    row && Number(row.wordsOnDisk) < Number(row.words),
    '/state 的 wordsOnDisk 比卡上的 words 小（有一章正文没了）',
    row && `${row.wordsOnDisk} vs ${row.words}`,
  )
}

// ---------------------------------------------------------------------------
// 兜底路径对下游的影响：导出不再漏章
// ---------------------------------------------------------------------------
// 这条是"两条线索"最直接的收益。以前只认 card.file，卡上那个字段一旦被手改空
// （或者从别处导入的书根本没记），这一章在导出/上下文包/检索里就整个消失，
// 而每个工具单独看都正常——正是"静默缺章"的经典形状。
{
  const store = await import('../lib/store.js')
  await call('novel_new', { title: '兜底导出' })
  const body = '他把袖子拉到手腕上，指头在桌沿敲了三下。窗外的雨点子打在铁皮棚上，一下一下，像有人在数。'
  await call('novel_write', { novel: '兜底导出', chapter: 1, title: '第一章', force: true, text: body })
  await call('novel_write', { novel: '兜底导出', chapter: 2, title: '第二章', force: true, text: body })
  const pj = path.join(tmpRoot, '兜底导出', 'novel.json')
  const raw = JSON.parse(fs.readFileSync(pj, 'utf8'))
  const first = raw.chapters.find((c) => c.no === 1)
  check(Boolean(first && first.file), '夹具自检：第 1 章本来记着 file', first && first.file)
  first.file = ''
  fs.writeFileSync(pj, JSON.stringify(raw), 'utf8')

  const out = await call('novel_export', { novel: '兜底导出', format: 'md', out: 'exports/check.md' })
  check(/导出|exports/.test(out), '导出的回执正常', out.split('\n').slice(0, 2).join(' | '))
  const mdPath = path.join(tmpRoot, '兜底导出', 'exports', 'check.md')
  check(fs.existsSync(mdPath), '导出文件落盘了', mdPath)
  const md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : ''
  check(md.includes('第一章'), '卡上 file 被清空之后，第 1 章仍然导了出来', md.slice(0, 200))
  check(md.includes('第二章'), '第 2 章也在', '')
  check(md.split('铁皮棚').length - 1 >= 2, '两章的正文都在（不是只导了标题）', `出现 ${md.split('铁皮棚').length - 1} 次`)

  // 空白章也必须进 skipped。以前 exportChapters 里是一个裸 `continue`：
  // 文件在、里面是空的、卡上记着字数，这一章从成品稿里消失，回执一个字不提。
  const blankPath = path.join(tmpRoot, '兜底导出', store.chapterFileRel({ no: 2, title: '第二章' }))
  fs.writeFileSync(blankPath, '   \n\n  ', 'utf8')
  const out2 = await call('novel_export', { novel: '兜底导出', format: 'md', out: 'exports/check2.md' })
  check(/缺|没导出来/.test(out2), '有空白章时导出回执要点名', out2.slice(0, 300))
  check(/第 2 章|第2章/.test(out2), '并且点出是哪一章', out2.slice(0, 300))
  check(/空/.test(out2), '说清原因是"文件是空的"', out2.slice(0, 300))

  // 一章都导不出来时，原因要分清"还没写"和"写了但读不出来"
  await call('novel_new', { title: '全坏书' })
  await call('novel_write', { novel: '全坏书', chapter: 1, title: '第一章', force: true, text: body.repeat(30) })
  fs.rmSync(path.join(tmpRoot, '全坏书', store.chapterFileRel({ no: 1, title: '第一章' })), { force: true })
  const outAll = await call('novel_export', { novel: '全坏书', format: 'md' })
  check(/一章都读不出来/.test(outAll), '一章都导不出来时说清是"读不出来"而不是"还没写"', outAll.slice(0, 300))
  check(/文件没了/.test(outAll), '并且点出是文件没了', outAll.slice(0, 300))
}

// ---------------------------------------------------------------------------
// 工具面：平时只露两个入口，调一次 novel_open 之后整套可见
// ---------------------------------------------------------------------------
// 这一节是"注册了 ≠ 模型看得见"的唯一证据。没有它，那个 `when` 是死是活全靠
// 读代码的人相信；而它一旦失效，表现是"每轮都在为 26k 字符付钱"，界面上毫无痕迹。
console.log('\n[⑩] 工具面：按需模式下只露两个入口')
{
  CURRENT_AGENT = { id: 'surface-smoke-agent' }
  const before = visibleTo(CURRENT_AGENT)
  check(before.length === 2, `未解锁的会话只看得见 2 个工具（实际 ${before.length}）`, before.join(','))
  check(before.includes('novel_open') && before.includes('novel_list'), '露出来的是 novel_open 和 novel_list', before.join(','))
  check(!before.includes('novel_write'), 'novel_write 此刻不可见', '')

  // 认不出调用者时必须放行：宁可少省几个 token，也不能让工具凭空消失。
  // 因为工具不在时用户看不出错，只会以为插件坏了。
  const anon = visibleTo(null)
  check(anon.length === expectTools.length, `认不出 agent 时全部可见（${anon.length} 个）`, anon.join(','))
  const weird = visibleTo({ id: {}, toString() { throw new Error('boom') } })
  check(!weird.some((n) => n.startsWith('THREW')), 'agent 长得再怪，when 也不抛错（抛了会让整个 step 准备失败）', weird.filter((n) => n.startsWith('THREW')).join(','))

  // novel_list 的回执要带那句提示：模型看到"还有一整套没打开"才知道要调 novel_open。
  const listed = await call('novel_list', {})
  check(/工具面：按需/.test(listed) && /novel_open/.test(listed), 'novel_list 的末尾带"按需"提示并点名 novel_open', listed.slice(-240))

  const opened = await call('novel_open', {})
  check(/小说工具已打开/.test(opened), 'novel_open 的回执开头就说打开了', opened.slice(0, 120))
  check(/novel_write/.test(opened) && /novel_context/.test(opened), '回执列出了打开之后能用的工具名', opened.split('\n').slice(0, 6).join(' | '))
  check(/书库|书库是空的/.test(opened), '顺手把书库列出来了（第一次调用不白走一步）', '')

  const after = visibleTo(CURRENT_AGENT)
  check(after.length === expectTools.length, `解锁之后整套可见（${after.length} / ${expectTools.length}）`, after.join(','))
  check(fs.existsSync(path.join(tmpRoot, '_surface.json')), '解锁落盘到 _surface.json（重启后不会被重新关起来）', '')

  // 别的会话不受影响：这是"每个会话自己那次调用"换来的
  const other = visibleTo({ id: 'someone-else' })
  check(other.length === 2, '同一个进程里别的会话仍然只有 2 个', other.join(','))

  // 常驻模式：面板/配置一开，所有会话都看见（等于 1.11.6 的行为）
  const on = await http('POST', '/surface', { mode: 'all' })
  check(on.status === 200 && on.json && on.json.ok, 'POST /surface 能切模式', JSON.stringify(on.json).slice(0, 200))
  const all = visibleTo({ id: 'never-opened' })
  check(all.length === expectTools.length, `mode=all 之后谁都能看见（${all.length} 个）`, all.join(','))
  const listed2 = await call('novel_list', {})
  check(!/工具面：按需/.test(listed2), 'mode=all 时那句提示不再出现', listed2.slice(-160))
  const off = await http('POST', '/surface', { mode: 'lazy' })
  check(off.status === 200, '切回 lazy', JSON.stringify(off.json).slice(0, 160))
  const state = await http('GET', '/surface')
  check(state.json && state.json.surface && state.json.surface.mode === 'lazy', 'GET /surface 回当前模式', JSON.stringify(state.json).slice(0, 200))
}

// ---------------------------------------------------------------------------
try {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
} catch {
  /* Windows 上偶尔被占用，留着也不影响结论 */
}

console.log('')
if (problems.length) {
  console.log(`✗ ${problems.length} 项没通过：`)
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
console.log('✓ 全部通过')
