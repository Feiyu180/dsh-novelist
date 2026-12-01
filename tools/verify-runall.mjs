#!/usr/bin/env node
/**
 * `tools/run-all.mjs` 自己的回归：合计行不许压过标记行。
 *
 * 这道闸是**所有**验证的唯一入口（`npm run verify`）。它坏掉的方式很具体：只看脚本
 * 收尾那句「N 通过 / M 失败」，不与正文里的 `  ✓ ` / `  ✗ ` 交叉核对。于是
 *   - 脚本自己印了 3 行 `✗`、收尾却写「3 通过 / 0 失败」并 exit 0
 *     → 判「✓ 3 条断言」，还把 3 记进"通过"总数；
 *   - 或者格式变了（合计行打成别的样子），正文里那 20 行 `✗` 被整段丢掉。
 * 两种都会让 `npm run verify` 在真红的情况下印出全绿，而"自称通过"正是它最该拦住的。
 *
 * 做法：把 run-all.mjs 拷进 %TEMP% 的一个假 tools/ 目录，旁边放几个**故意说谎**的
 * 验证脚本，然后跑真的 run-all.mjs，看它判什么。
 * 单独可跑：node tools/verify-runall.mjs（失败 exit 1）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const base = path.join(os.tmpdir(), `novelist-verify-runall-${Date.now().toString(36)}`)
const fakeTools = path.join(base, 'tools')
fs.mkdirSync(fakeTools, { recursive: true })
fs.copyFileSync(path.join(here, 'run-all.mjs'), path.join(fakeTools, 'run-all.mjs'))

let passed = 0
const problems = []
function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return
  }
  const tail = extra ? `：${String(extra).replace(/\s+/g, ' ').slice(0, 400)}` : ''
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

/** 跑一遍假书库里的 run-all，回 { code, text }。 */
function runAll() {
  const logFile = path.join(base, `log-${Date.now().toString(36)}.txt`)
  const fd = fs.openSync(logFile, 'w')
  let out
  try {
    out = spawnSync(process.execPath, [path.join(fakeTools, 'run-all.mjs')], {
      cwd: base,
      // ['ignore', fd, fd]：受限沙箱里父子进程之间开不了命名管道，pipe 会直接 EPERM
      stdio: ['ignore', fd, fd],
      timeout: 120000,
    })
  } finally {
    fs.closeSync(fd)
  }
  return { code: out && out.status, text: fs.readFileSync(logFile, 'utf8') }
}

function writeScript(name, body) {
  fs.writeFileSync(path.join(fakeTools, name), body, 'utf8')
}

// ---------------------------------------------------------------------------
console.log('\n[1] 说谎的脚本：正文 3 条 ✗ + 收尾「3 通过 / 0 失败」+ exit 0')
// ---------------------------------------------------------------------------
writeScript(
  'verify-liar.mjs',
  [
    "console.log('  ✗ 断言甲')",
    "console.log('  ✗ 断言乙')",
    "console.log('  ✗ 断言丙')",
    "console.log('3 通过 / 0 失败')",
    'process.exit(0)',
    '',
  ].join('\n'),
)
writeScript(
  'verify-good.mjs',
  ["console.log('  ✓ 断言一')", "console.log('  ✓ 断言二')", "console.log('2 通过 / 0 失败')", 'process.exit(0)', ''].join('\n'),
)
const lie = runAll()
check(lie.code !== 0, 'E11 说谎的脚本让 run-all 退出码非 0', `exit=${lie.code}`)
check(lie.text.includes('合计行不可信'), 'E11 点名"合计行不可信"', (lie.text.match(/✗ verify-liar.*/g) || []).join(' | '))
check(/✗ verify-liar/.test(lie.text), 'E11 汇总里 verify-liar 标 ✗', (lie.text.match(/✗ verify-liar.*/g) || []).join(' | '))
check(!/断言：通过 3/.test(lie.text), 'E11 那 3 条没有被记进"通过"总数', (lie.text.match(/断言：.*/g) || []).join(' | '))
check(/✓ verify-good/.test(lie.text), 'E11 同目录里合格的脚本照常判 ✓', (lie.text.match(/✓ verify-good.*/g) || []).join(' | '))
check(lie.text.includes('没通过的'), 'E11 末尾列出没通过的文件', lie.text.slice(-300))

// ---------------------------------------------------------------------------
console.log('\n[2] 全合格时 run-all 必须真的报绿（别把闸改成了永远红）')
// ---------------------------------------------------------------------------
fs.rmSync(path.join(fakeTools, 'verify-liar.mjs'), { force: true })
const good = runAll()
check(good.code === 0, 'E11 全部合格时退出码 0', `exit=${good.code}`)
check(/断言：通过 2 \/ 失败 0 \/ 合计 2 条/.test(good.text), 'E11 合计是 2 条断言（不是"2 个文件通过"）', (good.text.match(/断言：.*/g) || []).join(' | '))

// ---------------------------------------------------------------------------
console.log('\n[3] 一条都不跑的文件也要红（0 通过 0 失败）')
// ---------------------------------------------------------------------------
writeScript('verify-empty.mjs', ["console.log('什么都没做')", 'process.exit(0)', ''].join('\n'))
const empty = runAll()
check(empty.code !== 0, 'E11 "一条断言都没跑"的文件让 run-all 红', `exit=${empty.code}`)
check(/✗ verify-empty/.test(empty.text), 'E11 汇总里点名 verify-empty', (empty.text.match(/✗ verify-empty.*/g) || []).join(' | '))

// ---------------------------------------------------------------------------
console.log('\n[4] 收尾说「0 通过」但正文里有 ✓：合计行同样不可信')
// ---------------------------------------------------------------------------
fs.rmSync(path.join(fakeTools, 'verify-empty.mjs'), { force: true })
writeScript(
  'verify-shy.mjs',
  ["console.log('  ✓ 断言明')", "console.log('0 通过 / 0 失败')", 'process.exit(0)', ''].join('\n'),
)
const shy = runAll()
check(shy.code !== 0, 'E11 报 0 通过而正文有 ✓ 的文件被判红', `exit=${shy.code}`)
check(/✗ verify-shy/.test(shy.text) && shy.text.includes('合计行不可信'), 'E11 也说清了是合计行的问题', (shy.text.match(/✗ verify-shy.*/g) || []).join(' | '))

// ---------------------------------------------------------------------------

try {
  fs.rmSync(base, { recursive: true, force: true })
} catch {
  /* 删不掉就留着，不影响结论 */
}

console.log('')
if (problems.length) {
  console.log(`✗ ${problems.length} 项没通过：`)
  for (const p of problems) console.log(`  - ${p}`)
  console.log(`${passed} 通过 / ${problems.length} 失败`)
  process.exit(1)
}
console.log(`${passed} 通过 / 0 失败`)
