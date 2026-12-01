#!/usr/bin/env node
/**
 * 一次跑完全部定向验证：smoke + tools/verify-*.mjs。
 *
 * 为什么要有这个入口：`npm run check` 只带 smoke，而 smoke 是端到端装配测试——
 * 它保证"24 个工具都注册了、路由都通"，但它不知道"这次修的轮询闸门到底拉不拉 /novel"。
 * 那些是一次性的定向验证，写成 tools/verify-*.mjs 各自独立跑，谁修谁加。
 * 麻烦在于没人记得一共写了几个，于是很容易出现"我改完了，验证也写了，但没跑"。
 *
 * 为什么 verify 清单是**动态探测**而不是写死一份：
 * 这些文件由不同的人/agent 陆续产出，写死的清单一定会漏——
 * 新加的没人登记（于是从来没人跑），删掉的那个反而报"文件不存在"（于是整条命令红）。
 * 用 readdir 现扫，谁在谁跑，稳定排序保证输出可比对。
 *
 * 为什么缺文件记"未提供"而不是失败：
 * 这是"还没写"，不是"跑了没过"。把两件事混在一起，红了之后第一件事是去猜
 * 到底是坏了还是没写，报警就失去意义了。
 *
 * 为什么除了退出码还要从输出里抠"跑了几条"：
 * 退出码 0 只说明"没红"，它说明不了"跑过"。一个把断言全 skip 掉的文件、
 * 一个从 if 里退出来一条都没执行的循环、一个 `catch {}` 把 assert 吞掉的分支——
 * 三种都是 exit 0 全绿。实测过的形状：把整个第二层键名校验摘掉之后，
 * verify-tools 少跑 21 条断言，但**一条都没红**（因为它只断言"该来的错误来了"，
 * 没断言"错误之后还有后面的断言"）。所以：
 *   - 每个文件必须自报 `N 通过 / M 失败`（tools/verify-*.mjs 的固定收尾），
 *     或者留下 `  ✓ ` / `  ✗ ` 标记行（smoke 用同一套标记，只是不打合计）；
 *   - 报 `0 通过` 判失败，并在汇总里点名——"一条都没跑"必须比"跑过了"更刺眼；
 *   - 汇总行印**断言总数**，不是"几个文件通过"。五个文件全绿、每个跑 1 条，
 *     和五个文件全绿、一共跑 400 条，是两件事。
 *
 * 为什么输出是"先重定向到临时文件、再原样回显"而不是 stdio:'inherit'：
 * inherit 拿不到子进程写了什么，就没法抠条数——而这道闸的全部意义就在条数上。
 * 为什么不用 stdio:'pipe' 收集：受限沙箱里父子进程之间开不了命名管道，
 * 实测 `spawnSync(..., { encoding: 'utf8' })`（默认 pipe）直接 EPERM，
 * 那时这条命令不是"红了"，是"连跑都跑不起来"，报警同样失去意义。
 * 普通文件在两处都能开，代价只是失败信息晚一步出现（整个子进程跑完才回显），
 * 换来的是**条数这道闸在任何环境里都真的会执行**。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const toolsDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(toolsDir)

// 单步上限。smoke 在真机上几十秒，写章多的时候更久；给 10 分钟是"卡住了"的判据，
// 不是性能预算。超时按失败算——挂在那里不动比红一次更糟。
const STEP_TIMEOUT_MS = 10 * 60 * 1000

// 每步一份日志。落 %TEMP% 而不是仓库里：这是运行产物，不该出现在 git status 里。
const LOG_DIR = path.join(os.tmpdir(), `novelist-verify-runall-${process.pid.toString(36)}`)
const logFiles = []

const steps = []

function pick(fileName, label) {
  const full = path.join(toolsDir, fileName)
  if (!fs.existsSync(full)) {
    steps.push({ kind: 'skip', label, fileName, note: '文件不存在' })
    return
  }
  steps.push({ kind: 'run', label, fileName, full })
}

// 1) 冒烟：24 个工具 + 全部 HTTP 路由的装配契约
pick('smoke.mjs', 'smoke')

// 2) 定向验证：改名/挪位置都不用改这里，扫到就跑
let verifyNames = []
try {
  verifyNames = fs
    .readdirSync(toolsDir, { withFileTypes: true })
    // 只认文件；有人把 verify-xxx 建成目录（放 fixture）时不该被当成脚本跑
    .filter((e) => e.isFile() && /^verify-.*\.mjs$/.test(e.name))
    .map((e) => e.name)
    .sort()
} catch (error) {
  // 目录读不了是环境问题，不是"没提供"，但也不该让整条命令崩在这里
  steps.push({ kind: 'skip', label: 'verify-*', fileName: 'tools/verify-*.mjs', note: (error && error.message) || '目录读不出' })
}

if (!verifyNames.length) {
  steps.push({ kind: 'skip', label: 'verify-*', fileName: 'tools/verify-*.mjs', note: '' })
} else {
  for (const name of verifyNames) pick(name, name.replace(/\.mjs$/, ''))
}

// ---------------------------------------------------------------------------
// 从输出里抠断言条数
// ---------------------------------------------------------------------------

/**
 * 读一个验证脚本的输出，回答"它到底跑了几条"。
 *
 * 两种口径，按可信度排：
 *   ① 收尾那句 `N 通过 / M 失败`——tools/verify-*.mjs 一律这么收尾，数字是脚本自己
 *      数出来的，最准。取**最后一处**匹配：加载失败那条路也会印 `0 通过 / 1 失败`
 *      （走 stderr），正常收尾印在后面，取最后一条正好选对。
 *   ② `  ✓ ` / `  ✗ ` 标记行——smoke 用的是同一套标记，只是不打合计。
 *      这条口径会把"检查项"数成"断言条数"，但两个文件的口径本来就不同，
 *      这里要的是"这个文件有没有真的跑东西"，不是跨文件可比。
 *   ③ 都没有 → source:'none'，条数未知。**不**按失败算：不是每个脚本都必须用这套标记，
 *      拿"没报数"当失败，第一次有人写个临时验证脚本就会被这条闸拦住，然后闸就被删了。
 *      但汇总里必须写清"N 个文件没报数"，别让"未知"混进"全绿"。
 */
function countsOf(text) {
  const body = String(text || '')
  // 标记行两种口径都要数：合计行只在"脚本愿意报合计"时才有，而标记行是每次 check() 的
  // 直接产物。两者不一致本身就是一条故障信号（见下面跨验那一段）。
  const lines = body.split('\n')
  // 行首两个空格 + 标记 + 一个空格：smoke 和 verify-* 的 check() 都长这样。
  // 收尾的 `✓ 全部通过` / `✗ 3 项没通过：` 在行首（没有前导空格），不会被数进来。
  const markPassed = lines.filter((l) => /^ {2}✓ /.test(l)).length
  const markFailed = lines.filter((l) => /^ {2}✗ /.test(l)).length
  const summary = [...body.matchAll(/(\d+)\s*通过\s*\/\s*(\d+)\s*失败/g)]
  if (summary.length) {
    const last = summary[summary.length - 1]
    return { passed: Number(last[1]), failed: Number(last[2]), source: 'summary', markPassed, markFailed }
  }
  if (markPassed || markFailed) return { passed: markPassed, failed: markFailed, source: 'marks', markPassed, markFailed }
  return { passed: 0, failed: 0, source: 'none', markPassed: 0, markFailed: 0 }
}

/**
 * 跑一步，回显它的输出，返回 { code, ms, timedOut, detail, text }。
 *
 * stdio 用 fd 重定向（理由见文件头）：子进程的 stdout/stderr 都写进同一个日志文件，
 * 跑完再整段回显，读起来和 inherit 一样，但内容在手上。日志开不出来时退回 inherit——
 * 那时条数未知，不过"能跑起来"比"能数条数"优先。
 */
function runStep(step, index) {
  const started = Date.now()
  const logFile = path.join(LOG_DIR, `${String(index).padStart(2, '0')}-${step.label}.log`)
  let fd = null
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fd = fs.openSync(logFile, 'w')
    logFiles.push(logFile)
  } catch {
    fd = null
  }

  let out
  try {
    out = spawnSync(process.execPath, [step.full], {
      cwd: root,
      // ['ignore', fd, fd]：stdin 关掉（验证脚本不许等输入），stdout+stderr 同一个文件，
      // 顺序和终端里一致（两个 fd 指向同一个 offset）。
      stdio: fd == null ? 'inherit' : ['ignore', fd, fd],
      timeout: STEP_TIMEOUT_MS,
      env: Object.assign({}, process.env, { NO_COLOR: '1' }),
    })
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 关不掉不影响结论 */
      }
    }
  }

  let text = ''
  if (fd != null) {
    try {
      text = fs.readFileSync(logFile, 'utf8')
    } catch {
      text = ''
    }
    if (text) process.stdout.write(text.endsWith('\n') ? text : text + '\n')
  }

  const ms = Date.now() - started
  const timedOut = Boolean(out && (out.signal || out.error))
  return {
    code: out && out.status,
    ms,
    timedOut,
    detail: timedOut ? `超时/中断（${((out.error && out.error.message) || out.signal || '未知')}）` : '',
    text,
  }
}

// ---------------------------------------------------------------------------

const results = []

steps.forEach((step, index) => {
  if (step.kind === 'skip') {
    console.log(`\n— ${step.fileName} 未提供${step.note ? `（${step.note}）` : ''}，跳过`)
    results.push({ ...step, status: 'skip', ms: 0, passed: 0, failed: 0, countSource: 'none' })
    return
  }
  console.log(`\n▶ ${step.label} · tools/${step.fileName}`)
  const run = runStep(step, index)
  const counts = countsOf(run.text)
  // 合计行和标记行必须互相印证。以前只看合计行：一个脚本自己印了 3 行 `✗`、收尾却写
  // 「3 通过 / 0 失败」并 exit 0，会被判成「✓ 3 条断言」并把 3 记进"通过"总数——
  // 而"自称通过"的脚本正是这道闸最该拦住的东西（格式变了、计数算错了、把失败
  // 打进 stderr 了，全都会长成这样）。所以失败数取两者里大的那个，不一致就点名。
  const failedCount = Math.max(counts.failed, counts.markFailed || 0)
  const exitOk = !run.timedOut && run.code === 0
  // 三种"绿了但没跑"的形状 + 一种"数字自相矛盾"，各自给一句自己的话——
  // 否则红了之后还得去翻日志猜。
  let why = run.detail
  if (!why && counts.passed === 0 && failedCount === 0) {
    // 一行标记都没有 = 真的什么都没跑；有标记却说 0/0 = 合计行在说谎。两句话不能混。
    if (counts.markPassed === 0 && counts.markFailed === 0) why = '报了 0 通过 0 失败：一条断言都没跑'
    else why = `正文里有 ${counts.markPassed} 条 ✓ / ${counts.markFailed} 条 ✗，收尾却说 0 通过 0 失败（合计行不可信）`
  } else if (!why && counts.failed === 0 && (counts.markFailed || 0) > 0) {
    why = `正文里有 ${counts.markFailed} 条 ✗，收尾却说 0 失败（合计行不可信）`
  } else if (!why && counts.passed === 0 && (counts.markPassed || 0) > 0) {
    why = `正文里有 ${counts.markPassed} 条 ✓，收尾却说 0 通过（合计行不可信）`
  } else if (!why && counts.passed === 0) {
    why = `报了 0 通过 / ${failedCount} 失败：一条都没过`
  } else if (!why && failedCount > 0 && exitOk) {
    // 自己报了失败却 exit 0：那种文件会让 CI 假绿，比红更坏。
    why = `报了 ${failedCount} 条失败但退出码是 0`
  }
  const ok = exitOk && counts.passed > 0 && failedCount === 0
  results.push({
    ...step,
    status: ok ? 'pass' : 'fail',
    ms: run.ms,
    code: run.code,
    detail: ok ? '' : why || `exit ${run.code}`,
    passed: counts.passed,
    failed: failedCount,
    countSource: counts.source,
  })
})

const passedFiles = results.filter((r) => r.status === 'pass')
const failedFiles = results.filter((r) => r.status === 'fail')
const skippedFiles = results.filter((r) => r.status === 'skip')
const ran = results.filter((r) => r.status !== 'skip' && r.countSource !== 'none')
const noCount = results.filter((r) => r.status !== 'skip' && r.countSource === 'none')
const totalPassed = ran.reduce((n, r) => n + r.passed, 0)
const totalFailed = ran.reduce((n, r) => n + r.failed, 0)
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`

console.log('\n' + '─'.repeat(64))
for (const r of results) {
  const mark = r.status === 'pass' ? '✓' : r.status === 'fail' ? '✗' : '·'
  let tail
  if (r.status === 'skip') tail = '未提供'
  else if (r.status === 'fail') tail = `${r.detail}${r.countSource === 'none' ? '' : `（${r.passed} 通过 / ${r.failed} 失败）`}`
  else tail = `${r.passed} 条断言 · ${secs(r.ms)}`
  console.log(`${mark} ${r.label.padEnd(22, ' ')} ${tail}`)
}
console.log('─'.repeat(64))
// 两行分开印：一行说"跑了几个文件"，一行说"一共断言了几条"。
// 只有前者时，"5 个文件全绿"和"5 个文件各跑 1 条"看起来一模一样。
console.log(`文件：通过 ${passedFiles.length} / 失败 ${failedFiles.length} / 未提供 ${skippedFiles.length}`)
console.log(
  `断言：通过 ${totalPassed} / 失败 ${totalFailed} / 合计 ${totalPassed + totalFailed} 条` +
    (noCount.length ? `（${noCount.map((r) => r.label).join('、')} 没有报数，未计入）` : ''),
)

// 日志是运行产物，别留在 %TEMP% 里堆着。删不掉也只是留个文件，不影响结论。
try {
  fs.rmSync(LOG_DIR, { recursive: true, force: true })
} catch {
  /* 被占用就留着 */
}

if (failedFiles.length) {
  console.log('\n没通过的：')
  for (const r of failedFiles) console.log(`  - tools/${r.fileName}：${r.detail}`)
  process.exit(1)
}
// 全部"未提供"时也别报绿：一个文件都没跑和一个都没失败，不是同一件事。
if (!passedFiles.length) {
  console.log('\n一个验证文件都没跑成（全部未提供），按失败算。')
  process.exit(1)
}
