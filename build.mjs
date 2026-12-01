#!/usr/bin/env node
/**
 * 打 DSH 客户端 bundle。
 *
 * 产物必须长这样（DSH 客户端模块系统的 lazy-CJS 协议）：
 *   window.__ModuleLoader__.load({
 *     id: "<包名>",
 *     factory: (require) => { var module = { exports: {} }; ... ; return module.exports }
 *   })
 *
 * 本插件只用零依赖路径（源码是单文件 CommonJS）：改完 src/client/index.js
 * 直接 `node build.mjs`，不需要装 esbuild，也不会出现两份 React。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'))
const entry = path.join(here, 'src', 'client', 'index.js')
const outFile = path.join(here, 'lib', 'client.js')

if (!fs.existsSync(entry)) {
  console.error('[build] 找不到 ' + entry)
  process.exit(1)
}

const src = fs.readFileSync(entry, 'utf8')
const looksCjs = /module\.exports/.test(src)
const hasEsm = /^\s*(import|export)\s/m.test(src)

if (!looksCjs || hasEsm) {
  console.error('[build] src/client/index.js 必须是单文件 CommonJS（module.exports = {...}，不含 import/export）。')
  console.error('        这是零依赖构建路径的前提；要写 ESM/JSX 就先在本目录 npm i -D esbuild 并改用 esbuild 路径。')
  process.exit(1)
}

const body = src
  .split('\n')
  .map((line) => (line ? `\t\t${line}` : line))
  .join('\n')

const out =
  'window.__ModuleLoader__.load({\n' +
  `\tid: ${JSON.stringify(pkg.name)},\n` +
  '\tfactory: (require) => {\n' +
  '\t\tvar module = { exports: {} };\n' +
  '\t\tvar exports = module.exports;\n' +
  `${body}\n` +
  '\t\treturn module.exports;\n' +
  '\t}\n' +
  '});\n'

fs.mkdirSync(path.dirname(outFile), { recursive: true })

/**
 * `--check`：只比对，不写盘。
 *
 * 存在的理由：lib/client.js 是产物，手改它会在下次 build 时被无声抹掉；反过来的坑更常见——
 * 改完 src/client/index.js 忘了 build，宿主加载的还是旧 bundle，于是"我明明改了怎么没效果"，
 * 而且没有任何报错。把这件事变成一个能跑的命令（npm run check 会带上它）。
 */
if (process.argv.includes('--check')) {
  const prev = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : ''
  if (prev === out) {
    console.log('[build] lib/client.js 与 src/client/index.js 一致')
    process.exit(0)
  }
  console.error('[build] lib/client.js 和源码不一致 —— 改完前端要跑 npm run build')
  if (prev) {
    const a = prev.split('\n')
    const b = out.split('\n')
    const n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i += 1) {
      if (a[i] !== b[i]) {
        console.error(`        第一处差异在第 ${i + 1} 行：`)
        console.error(`        盘上：${String(a[i] ?? '').slice(0, 120)}`)
        console.error(`        该是：${String(b[i] ?? '').slice(0, 120)}`)
        break
      }
    }
  }
  process.exit(1)
}

fs.writeFileSync(outFile, out, 'utf8')
const kb = (fs.statSync(outFile).size / 1024).toFixed(1)
console.log(`[build] lib/client.js  ${kb} KB  (零依赖包装)  id=${pkg.name}`)
