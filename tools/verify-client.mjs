#!/usr/bin/env node
/**
 * 前端产物回归：bundle 头、语言来源、跨文件口径。
 *
 * 这三条的共同点是"坏了不报错，只静默失效"：
 *   ① lib/client.js 是**产物**。手改它会在下次 build 时被无声抹掉；更常见的是反过来的坑——
 *      改完 src/client/index.js 忘了 build，宿主加载的还是旧 bundle，于是"我明明改了怎么没效果"。
 *      所以这里不只查头，还要证明盘上那份就是**这份源码**的产物。
 *
 *      怎么证明：跑 `node build.mjs --check`。
 *      以前这一条是**在测试里把 build.mjs 的包装算法抄了一遍**再逐字节比——那是错的：
 *      抄的那份和 build.mjs 一定会漂。改 build.mjs 的包装格式（比如换缩进、加一行头注释），
 *      产物的确是新的、是对的，而测试还拿着旧算法算，于是它测的是"我抄的那份对不对"，
 *      不是"产物对不对"；反过来更糟——两边一起被同一个手误改错时，它照样绿。
 *      现在只认一个口径来源：build.mjs 自己。它有 `--check` 模式（`npm run check` 也用它），
 *      逐字节比对盘上的 lib/client.js 与源码重算的结果。
 *      调用它的时候还要盯住一件事：`--check` 必须**只比对、不写盘**。
 *      哪天有人把它改成"比对完顺手写回去"，这条测试就会变成"自己把产物修好再说一致"，
 *      从此永远绿——所以前后各量一次 lib/client.js 的 size+mtime+sha256，一变就红。
 *   ② 面板语言原来读 `navigator.language` 且是模块级 const，DSH 切语言改不动：
 *      zh-CN 浏览器把 DSH 切成 English 之后，宿主插件卡片变英文，我们的面板还是整屏中文。
 *      现在读 <html lang> 并跟踪它。判据不能只是"文件里有 lang 两个字"——
 *      要能证明**语言来源已经不是 navigator**（它是退路，不是唯一来源）。
 *   ③ HOOK_KINDS / NATURAL_TYPES 是跨文件口径（audit 的文案、面板的筛选项、文档里的数字
 *      都跟着它们走）。12 路并行时谁都动不了这两张表，于是就有人把某一类删掉、别处忘了改。
 *
 * 这份脚本不 import lib/index.js：它只读文本 + 两个纯函数模块 + 起一次 build.mjs 的自己检查，
 * 所以别人在改宿主半边时它照样能跑（这也是它为什么被单独拆出来）。
 *
 * 单独可跑：node tools/verify-client.mjs（失败 exit 1）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)

const problems = []
let passed = 0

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

function readText(rel) {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) return null
  return fs.readFileSync(file, 'utf8')
}

/**
 * 跑一次 `node build.mjs --check`，把它的输出原样拿回来。
 *
 * 为什么用临时文件接输出而不是 stdio:'pipe'：受限沙箱里父子进程之间开不了命名管道，
 * 实测 `spawnSync(..., {encoding:'utf8'})`（默认就是 pipe）直接 EPERM。那时这条断言
 * 不是"红了"，是"根本跑不起来"——而它恰好是 ① 的全部判据。普通文件两处都能开。
 */
function runBuildCheck(buildFile) {
  const logFile = path.join(os.tmpdir(), `novelist-build-check-${process.pid}.log`)
  let fd = null
  try {
    fd = fs.openSync(logFile, 'w')
  } catch {
    fd = null
  }
  if (fd == null) {
    // 临时文件都开不出来时退回 inherit：断言照样执行，只是失败时没有细节可打。
    const res = spawnSync(process.execPath, [buildFile, '--check'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
    return { code: res.status, text: '' }
  }
  let res
  try {
    res = spawnSync(process.execPath, [buildFile, '--check'], {
      cwd: root,
      stdio: ['ignore', fd, fd],
      timeout: 120000,
    })
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      /* 关不掉不影响结论 */
    }
  }
  let text = ''
  try {
    text = fs.readFileSync(logFile, 'utf8')
  } catch {
    text = ''
  }
  try {
    fs.rmSync(logFile, { force: true })
  } catch {
    /* 被占用就留着 */
  }
  return { code: res.status, text }
}

/** 产物的指纹：size + mtime + sha256。任一变化都说明 --check 动了盘。 */
function fingerprint(file) {
  try {
    const st = fs.statSync(file)
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12)
    return `${st.size}B/${Math.round(st.mtimeMs)}/${hash}`
  } catch {
    return '（读不到）'
  }
}

/**
 * 把"整行注释"换成空行，其余原样留下（行首是 //、/* 或 * 的算注释行）。
 *
 * 为什么要去注释：源码里到处是"旧写法是 `const ZH = navigator.language…`"这种
 * 说明性注释（它们**必须**留着，否则下一个人又会改回去）。拿原文做字符串匹配，
 * 注释里的旧写法会把判据骗过去。所以判"语言来源"时只看代码。
 *
 * 为什么是"整行的、按行判断"，而不是正则一把梭：
 * 第一版用块注释正则（斜杠星号到星号斜杠那一段）去注释，结果**把真代码吃掉了**——
 * 这个文件里有 CSS 模板字符串，字符串里会出现斜杠星号这种组合，配上几十行之后才出现的
 * 星号斜杠，中间整段 readLangTag 都被当成注释删掉，
 * 于是"navigator.language 不见了"和"找不到 let ZH"两条检查一起误报。
 * 按行判断不会跨行吃代码，唯一代价是行内的尾注释留在原处——那只会让检查更宽松，不会误报。
 *
 * 空行留着，是为了让下面"谁在前面"的比较仍然对应文件里的真实顺序。
 */
function stripComments(text) {
  const out = []
  let inBlock = false
  for (const line of String(text || '').split('\n')) {
    const t = line.trim()
    if (inBlock) {
      if (t.includes('*/')) inBlock = false
      out.push('')
      continue
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true
      out.push('')
      continue
    }
    if (t.startsWith('//') || t.startsWith('*')) {
      out.push('')
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------
console.log('\n[14] lib/client.js：__ModuleLoader__ 头 + 包名 id')
const pkg = JSON.parse(readText('package.json') || '{}')
const bundle = readText('lib/client.js')
const src = readText('src/client/index.js')

check(Boolean(bundle), 'lib/client.js 存在', 'lib/client.js')
check(Boolean(src), 'src/client/index.js 存在', 'src/client/index.js')
check(typeof pkg.name === 'string' && pkg.name.length > 0, 'package.json 里有包名', JSON.stringify(pkg.name))

if (bundle) {
  // BOM 会让 __ModuleLoader__ 的第一个字符变成不可见字符，宿主那边是"模块没加载"，
  // 而不是"加载失败"——最难查的一种。所以单独断言一次。
  check(!bundle.startsWith('\uFEFF'), 'bundle 没有 BOM（BOM 会让首个 token 失效）', JSON.stringify(bundle.slice(0, 6)))
  check(
    bundle.startsWith('window.__ModuleLoader__.load({'),
    'bundle 以 window.__ModuleLoader__.load({ 开头（lazy-CJS 协议头）',
    bundle.slice(0, 80),
  )
  check(bundle.includes(`id: ${JSON.stringify(pkg.name)}`), `bundle 的 id 是包名 ${pkg.name}`, (bundle.match(/\bid:[^\n]*/) || [''])[0])
  check(bundle.includes('factory: (require) => {'), 'bundle 里有 factory: (require) => {', '')
  check(bundle.includes('return module.exports'), 'factory 返回 module.exports（不是空壳）', '')
  check(bundle.trimEnd().endsWith('});'), 'bundle 正常收尾（});）', bundle.slice(-40))
  // 真实装载：源码里第一处常量必须出现在 factory 体内。少了它，说明这份 bundle
  // 是别的分支/别的时间点打的（或者被手工清空过），宿主会得到半个模块。
  check(
    bundle.includes("const ROUTE_SEGMENT = '/dsh-novelist'"),
    'bundle 里真的有源码正文（ROUTE_SEGMENT 常量在）',
    '',
  )

  // 逐字节比对**不在这里重算**：口径来源只有 build.mjs 自己（见文件头 ①）。
  // 这里只做三件事——找到它、让它比、证明它没顺手写盘。
  const buildFile = path.join(root, 'build.mjs')
  check(fs.existsSync(buildFile), 'build.mjs 在（产物比对的口径来源）', buildFile)
  if (fs.existsSync(buildFile)) {
    const before = fingerprint(path.join(root, 'lib', 'client.js'))
    const run = runBuildCheck(buildFile)
    const after = fingerprint(path.join(root, 'lib', 'client.js'))
    check(
      run.code === 0,
      'node build.mjs --check 通过：盘上的 lib/client.js 就是这份源码的产物（改完前端要跑 npm run build）',
      run.text.trim().slice(0, 300) || `exit ${run.code}`,
    )
    check(
      run.code !== 0 || /一致/.test(run.text),
      '--check 的结论是「一致」，不是"退出码 0 但什么都没比"',
      run.text.trim().slice(0, 200),
    )
    // 这条是防止"比对顺手把产物修好"：那一刻 --check 永远绿，而产物可能来自任何一次半途的改动。
    check(
      before === after,
      '--check 只比对、没写盘（lib/client.js 的 size/mtime/sha256 前后一致）',
      `${before} → ${after}`,
    )
  }
  // npm run check 与这里必须是同一条命令，否则"CI 绿了、本地这条红"会互相打架。
  check(
    /build\.mjs\s+--check/.test(String((pkg.scripts && pkg.scripts.check) || '')),
    'package.json 的 check 脚本里带着 build.mjs --check（和这里同一条口径）',
    String((pkg.scripts && pkg.scripts.check) || '（没有 check 脚本）'),
  )
}

// ---------------------------------------------------------------------------
console.log('\n[15] src/client/index.js：语言来源是 html[lang]，不是裸的 navigator.language')
const code = stripComments(src || '')
const langCalls = [...code.matchAll(/getAttribute\(\s*['"]lang['"]\s*\)/g)].map((m) => m.index)
const navCalls = [...code.matchAll(/navigator\.language/g)].map((m) => m.index)

check(langCalls.length > 0, '代码里有 <html lang> 的读取（getAttribute("lang")）', `命中 ${langCalls.length} 处`)
check(
  /document\.documentElement[\s\S]{0,120}getAttribute\(\s*['"]lang['"]\s*\)/.test(code),
  '读的是 document.documentElement 的 lang（真正被 DSH 写的那一处）',
  '',
)
// 模块级 const 是"焊死"的根源：bundle 加载那一刻算一次，之后再也不变。
check(
  !/(?:^|\n)\s*const\s+ZH\s*=/.test(code),
  '没有 `const ZH = …`（模块级常量会把语言焊死在加载那一刻）',
  (code.match(/(?:^|\n)\s*const\s+ZH[^\n]*/) || [''])[0],
)
check(/(?:^|\n)\s*let\s+ZH\s*=/.test(code), 'ZH 是 let（切语言时能重建）', (code.match(/(?:^|\n)\s*let\s+ZH[^\n]*/) || [''])[0])
check(
  !/(?:^|\n)\s*(?:const|let|var)\s+ZH\s*=\s*(?:String\()?\s*navigator\b/.test(code),
  'ZH 的初始值不是直接取自 navigator.language',
  '',
)
// 顺序即优先级：html[lang] 先读，navigator 只是它空着时的退路。
// 反过来说明 navigator 抢在了前面——那正是 1.10.0 修掉的那个 bug 的形状。
check(
  langCalls.length > 0 && navCalls.length > 0 && langCalls[0] < navCalls[0],
  '代码里先读 html[lang]，navigator.language 排在后面（只当退路）',
  `lang@${langCalls[0]} / navigator@${navCalls[0]}`,
)
// 上面那两条是全书范围的。真正决定**初始值**的是 readLangTag 这一个函数：
// watchLocale 也读 html[lang]，所以"文件里有 getAttribute('lang')"可能只证明了跟踪那半边。
// 于是单独把函数体抠出来看一次——这里退回"只认 navigator"，界面会在冷加载那一刻判错语言。
{
  const fn = code.match(/function\s+readLangTag\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/)
  const body = fn ? fn[1] : ''
  const docIdx = body.search(/getAttribute\(\s*['"]lang['"]\s*\)/)
  const navIdx = body.indexOf('navigator.language')
  check(Boolean(fn), '源码里能找到 readLangTag 函数（语言初始值的唯一出口）', body.slice(0, 120))
  check(docIdx >= 0, 'readLangTag 里读的是 html[lang]', body.slice(0, 160))
  check(docIdx >= 0 && navIdx > docIdx, 'readLangTag 内 html[lang] 在前，navigator.language 只作退路', `lang@${docIdx} / navigator@${navIdx}`)
}
check(
  /MutationObserver/.test(code) && /attributeFilter:\s*\[\s*['"]lang['"]\s*\]/.test(code),
  '有 MutationObserver 盯 html[lang]（DSH 切语言时能跟上，不用刷新）',
  '',
)
check(/function\s+applyLocale\s*\(/.test(code), '切换语言走 applyLocale（重建文案表）', '')
check(/TEXT\s*=\s*textSet\(\)/.test(code), 'applyLocale 里重建了 TEXT 文案表（不是只改一个标记位）', '')

// ---------------------------------------------------------------------------
console.log('\n[16] 跨文件口径：HOOK_KINDS 11 类 / NATURAL_TYPES 10 类')
const { HOOK_KINDS, detectHookKind } = await import('../lib/hook.js')
const { NATURAL_TYPES } = await import('../lib/natural.js')

const hookKeys = Object.keys(HOOK_KINDS)
check(hookKeys.length === 11, `HOOK_KINDS 是 11 类（实际 ${hookKeys.length}）`, hookKeys.join(','))
check(hookKeys.includes('dialogue'), 'HOOK_KINDS 含第十一类 dialogue（章末落在台词）', hookKeys.join(','))
check(HOOK_KINDS.dialogue === '落在台词', 'dialogue 的中文名是「落在台词」', String(HOOK_KINDS.dialogue))
// 光有键名不算：判定器得真能返回它。短台词 + 右引号收 = 断章位。
check(detectHookKind('他放下杯子。\n\n「明天我去见他。」') === 'dialogue', 'detectHookKind 把短台词收尾判成 dialogue', String(detectHookKind('他放下杯子。\n\n「明天我去见他。」')))
// 取窄的三处防误判：长台词、感叹收尾、引字被人引用——都不许判成 dialogue。
check(detectHookKind('「' + '这是一句长到不可能当断章位的台词，'.repeat(4) + '。」') !== 'dialogue', '长台词（≥40 字）不判成 dialogue', '')
check(detectHookKind('「滚出去！」') !== 'dialogue', '纯感叹收尾不判成 dialogue（说「有钩子」等于放行一次假断章）', '')
check(detectHookKind('牌子上写着「禁止入内」') !== 'dialogue', '被引用的字（没有人开口）不判成 dialogue', '')

const naturalKeys = Object.keys(NATURAL_TYPES)
check(naturalKeys.length === 10, `NATURAL_TYPES 是 10 类（实际 ${naturalKeys.length}）`, naturalKeys.join(','))
check(naturalKeys.includes('mind_explained'), 'NATURAL_TYPES 含 mind_explained（从情绪里拆出来的那一类）', naturalKeys.join(','))
check(
  naturalKeys.every((k) => typeof NATURAL_TYPES[k] === 'string' && NATURAL_TYPES[k].length > 0),
  '每一类都有中文名（面板与报告直接用）',
  '',
)

// ---------------------------------------------------------------------------
console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
