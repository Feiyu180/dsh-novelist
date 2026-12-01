#!/usr/bin/env node
/**
 * 大纲编辑器的**往返**回归：`formatOutline → parseOutline → applyOutline` 走一趟，
 * 盘上的东西必须一模一样。
 *
 * 为什么值得单独一份：这条往返最容易坏的地方不是"解析不了"，而是"解析回来之后
 * 变成了另一样东西"——而这个在界面上表现为**"我什么都没改，保存一下卷就多了一个"**。
 * 具体是两次实测出来的：
 *
 *   ① `formatOutline` 给"还没挂卷的那批章"写一个 `# 未分卷` 小标题。`parseOutline`
 *      把每个 `# ` 都当成用户起的卷名，`applyOutline` 找不到就**新建**。于是
 *      「打开面板 → 一个字不改 → 点保存」凭空多出一卷「未分卷」，散章全被搬进去，
 *      开书清单那条「每卷都有卷目标与卷内节拍」当场从 ✓ 变 ✗，而回执只写了一句 ok。
 *      同一个坑的另一半是 `# 未登记卷（a9）`（章卡挂着一个不存在的卷 id）。
 *   ② 卷在文本里只有标题这一条线索，于是**在面板里改个卷名**保存 → 按标题匹配失败
 *      → 又新建一卷，旧的那卷连同挂在它下面的章全部悬空。
 *
 * 判据统一用"前后快照逐字节比较"，不是逐条字段对——那样才抓得住"多出来一个东西"。
 *
 * 纯函数，不碰磁盘、不碰真实书库。单独可跑：node tools/verify-editor.mjs（失败 exit 1）。
 */

import { formatOutline, parseOutline } from '../lib/editor.js'
import { applyOutline } from '../lib/index.js'

const problems = []
let passed = 0

function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return
  }
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 320)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

// applyOutline 在 host 半边（它要动 project 里的 arcs / chapters），
// editor.js 只负责那两份文本格式的读与写。

const card = (no, arc, extra = {}) => ({
  no,
  title: `第${no}章`,
  arc,
  status: 'planned',
  goal: '',
  conflict: '',
  turn: '',
  ending: '',
  pov: '',
  place: '',
  time: '',
  characters: [],
  threads: [],
  ...extra,
})

/** 走一趟往返。`mutate` 可以在解析之前改文本（模拟人在面板里编辑）。 */
function roundTrip(project, mutate) {
  const snapshot = () =>
    JSON.stringify({ arcs: project.arcs, chapters: project.chapters.map((c) => [c.no, c.arc]) })
  const before = snapshot()
  let text = formatOutline(project)
  if (mutate) text = mutate(text)
  const parsed = parseOutline(text)
  if (parsed.errors.length) throw new Error(`解析报错：${parsed.errors.join(' / ')}`)
  const counts = applyOutline(project, parsed)
  const after = snapshot()
  return { text, parsed, counts, before, after, same: before === after }
}

const book = (arcs, chapters) => ({ title: '测试书', arcs, chapters })

// ---------------------------------------------------------------------------
console.log('\n[①] 全是散章（这一本书还没有卷）')
{
  const p = book([], [card(1, ''), card(2, '')])
  const r = roundTrip(p)
  check(p.arcs.length === 0, '往返之后 arcs 仍然是 0（以前会多出一个「未分卷」）', JSON.stringify(p.arcs))
  check(r.counts.arcs === 0, 'applyOutline 报的卷数是 0，没把辅助标题算进去', String(r.counts.arcs))
  check(p.chapters.every((c) => c.arc === ''), '章卡的 arc 仍然是空的', JSON.stringify(p.chapters.map((c) => c.arc)))
  check(r.same, '盘上数据一个字节都没变', `\n前：${r.before}\n后：${r.after}`)
}

// ---------------------------------------------------------------------------
console.log('\n[②] 一卷正卷 + 两张散章')
{
  const p = book(
    [{ id: 'a1', title: '卷一 正卷', goal: '入门', beats: ['拜师'], summary: '', status: 'active', expectedChapters: 5, targetWords: 0 }],
    [card(1, 'a1'), card(2, '')],
  )
  const r = roundTrip(p)
  check(p.arcs.length === 1, '仍然只有一卷（以前会变成「卷一 正卷」+「未分卷」两卷）', JSON.stringify(p.arcs.map((a) => a.title)))
  check(p.chapters.find((c) => c.no === 1).arc === 'a1', '卷内的章还挂在 a1', '')
  check(p.chapters.find((c) => c.no === 2).arc === '', '散章仍然是散的（没被搬进任何卷）', '')
  check(r.same, '盘上数据没变', `\n前：${r.before}\n后：${r.after}`)
}

// ---------------------------------------------------------------------------
console.log('\n[③] 章卡挂着一个不存在的卷 id')
{
  const p = book([], [card(3, 'a9')])
  const r = roundTrip(p)
  check(p.arcs.length === 0, '没有凭空建出「未登记卷（a9）」', JSON.stringify(p.arcs))
  check(p.chapters[0].arc === 'a9', '那张卡的 arc 仍然是 a9（这件事该由体检去报，不是在这里偷偷修）', p.chapters[0].arc)
  check(r.same, '盘上数据没变', `\n前：${r.before}\n后：${r.after}`)
}

// ---------------------------------------------------------------------------
console.log('\n[④] 在面板里把卷名改掉（靠 id 认人）')
{
  const p = book(
    [{ id: 'a1', title: '卷一 正卷', goal: '入门', beats: [], summary: '', status: 'active', expectedChapters: 5, targetWords: 0 }],
    [card(1, 'a1')],
  )
  const r = roundTrip(p, (text) => text.replace('# 卷一 正卷', '# 卷一 改过的名字'))
  check(p.arcs.length === 1, '仍然是一卷（以前按标题匹配失败 → 新建第二卷）', JSON.stringify(p.arcs.map((a) => `${a.id}:${a.title}`)))
  check(p.arcs[0].title === '卷一 改过的名字', '名字真的改了', p.arcs[0].title)
  check(p.chapters[0].arc === 'a1', '章卡还挂在这一卷上', p.chapters[0].arc)
  check(!r.counts.arcs || r.counts.arcs === 1, '报的卷数是 1', String(r.counts.arcs))
}

// ---------------------------------------------------------------------------
console.log('\n[⑤] 用户真给一卷起名叫「未分卷」')
{
  const p = book(
    [{ id: 'a3', title: '未分卷', goal: '', beats: [], summary: '', status: 'active', expectedChapters: 0, targetWords: 0 }],
    [card(1, 'a3')],
  )
  const r = roundTrip(p)
  check(p.arcs.length === 1, '仍然是一卷（有 id 行就不按辅助标题处理）', JSON.stringify(p.arcs.map((a) => `${a.id}:${a.title}`)))
  check(p.chapters[0].arc === 'a3', '章卡仍然挂在 a3', p.chapters[0].arc)
  check(r.same, '盘上数据没变', `\n前：${r.before}\n后：${r.after}`)
}

// ---------------------------------------------------------------------------
console.log('\n[⑥] 多卷 + 改名 + 散章 + 悬空 id 混在一起')
{
  const p = book(
    [
      { id: 'a1', title: '卷一 山门', goal: '入门', beats: ['拜师', '见血'], summary: '', status: 'active', expectedChapters: 6, targetWords: 0 },
      { id: 'a2', title: '卷二 血夜', goal: '复仇', beats: [], summary: '他第一次杀人', status: 'planned', expectedChapters: 8, targetWords: 0 },
    ],
    [card(1, 'a1'), card(4, 'a2'), card(5, ''), card(6, 'a7')],
  )
  const r = roundTrip(p, (text) => text.replace('# 卷二 血夜', '# 卷二 血夜（上）'))
  check(p.arcs.length === 2, '仍然是两卷', JSON.stringify(p.arcs.map((a) => `${a.id}:${a.title}`)))
  check(p.arcs[1].title === '卷二 血夜（上）', '第二卷改了名', p.arcs[1].title)
  check(p.chapters.find((c) => c.no === 1).arc === 'a1', '第 1 章还在卷一', '')
  check(p.chapters.find((c) => c.no === 4).arc === 'a2', '第 4 章还挂在改名后的卷二上', '')
  check(p.chapters.find((c) => c.no === 5).arc === '', '第 5 章仍然是散章', '')
  check(p.chapters.find((c) => c.no === 6).arc === 'a7', '第 6 章的悬空 id a7 原样留着', '')
  check(p.arcs[0].goal === '入门' && p.arcs[0].beats.length === 2, '卷目标与节拍没丢', JSON.stringify(p.arcs[0]))
}

// ---------------------------------------------------------------------------
console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
