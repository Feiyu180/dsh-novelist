#!/usr/bin/env node
/**
 * 中小模块线的定向回归：A6 + C21–C27 + D12 +「## 0 序章」。
 *
 * 为什么单独一份：这 10 条分布在 6 个文件里，每一条都属于"改坏了不会报错、只会静默
 * 说谎"的那一类——
 *   · 技能库文件坏一次 + 再加一条 = 整库清空，回执还说"已入库"；
 *   · 公文套语写对了判"缺"、照骨架写的公告判"不是公文"、议案里下指令不报；
 *   · 「北京大学」永远不变，还报成"必须保留"（于是体检里看不见）；
 *   · 没标落点的刀卡恒报"落在前段 0%"，这句话还会写进写作上下文；
 *   · 没设计划字数时"大纲 ≥ 15%"打勾（0/0 在数学上永远是 100%）；
 *   · 大纲编辑器把「张 三」拆成两个人、「收购/A线」劈成两条线；
 *   · `## 0 序章` 被当成合法章卡，把 `ensureCard(0)` 喂进 store。
 * 共享的 smoke.mjs 只保证"24 个工具都装配上了"，它不知道其中任何一条。
 *
 * 口径说明（为什么每条都是**成对**断言，而不是只断言"修好了"）：
 *   只断言"不再误报"的测试，把判据整个删掉也会绿。所以每条修法都要再钉一条
 *   "该报的时候仍然报"——套语真缺了要报、刀真放在 0% 要报、`at` 写成"一半"要报、
 *   议案里真下指令要报。这两头都在，删掉判据才会红。
 *
 * 只碰 os.tmpdir()。真实书库（DSH_HOME/novelist）里那份 `_skills.json` 是用户数据，
 * 一次都不读、不写：技能库那几条全部在 mkdtemp 出来的临时书库里跑。
 *
 * 单独可跑：node tools/verify-modules-fix.mjs（有失败 exit 1）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const problems = []

function check(ok, label, extra) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}`)
    return
  }
  const tail = extra == null || extra === '' ? '' : `：${String(extra).replace(/\s+/g, ' ').slice(0, 320)}`
  problems.push(label + tail)
  console.log(`  ✗ ${label}${tail}`)
}

// 载入失败要说人话，并且照样报 `0 通过 / 1 失败`：
// run-all.mjs 靠这句抠条数，缺了它就会把"根本没跑起来"记成"没有报数"。
let M = null
try {
  M = {
    officialese: await import('../lib/officialese.js'),
    penname: await import('../lib/penname.js'),
    knife: await import('../lib/knife.js'),
    readiness: await import('../lib/readiness.js'),
    editor: await import('../lib/editor.js'),
    skills: await import('../lib/skills.js'),
  }
} catch (error) {
  console.error(`模块加载不了：${(error && error.message) || error}`)
  console.error('（libs 里正在被别的 agent 编辑时会出现瞬间态；等一分钟重跑）')
  console.error('0 通过 / 1 失败')
  process.exit(1)
}

const { DOC_TYPES, detectOfficialese, docLines, findDocBlocks, findDocType, officialeseCheck, normalizeDoc } = M.officialese
const { applyPennames, pennameIssues, scanPennames } = M.penname
const { knifeCheck, knifeLines, normalizeKnife } = M.knife
const { checkReadiness, renderChecklist, readinessLine } = M.readiness
const { formatOutline, parseOutline } = M.editor
const { addSkill, enabledSkills, loadSkills, removeSkill, skillPath, skillsHealth, toggleSkill } = M.skills

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-modules-fix-'))

// ===========================================================================
// [1] A6：技能库文件坏了 + 再加一条，不许把整库清空
// ===========================================================================
console.log('\n[1] A6 技能库：坏文件 + 再加一条 = 整库清空')
{
  const cfg = { root: path.join(tmpRoot, 'skills-a') }
  const file = skillPath(cfg)

  // 文件不存在 = 空库（第一次用），不报错
  check(loadSkills(cfg).skills.length === 0, '技能库文件不存在时按空库返回（不是报错）', JSON.stringify(loadSkills(cfg)))

  const a = addSkill(cfg, { title: '动作一', rules: ['每场戏里至少有一次没人回答的问题'] })
  const b = addSkill(cfg, { title: '动作二', rules: ['打脸不许由主角自己宣布'] })
  check(a.ok && b.ok, '先正常加两条', `${a.ok} / ${b.ok}`)
  check(loadSkills(cfg).skills.length === 2, '盘上是 2 条', JSON.stringify(loadSkills(cfg).skills.map((s) => s.title)))
  const good = fs.readFileSync(file, 'utf8')
  check(!fs.readdirSync(cfg.root).some((n) => n.endsWith('.tmp')), '原子写没留下 .tmp 垃圾', JSON.stringify(fs.readdirSync(cfg.root)))

  // 真·截断：切在第二条技能的 title 字符串中间，保证一定不是合法 JSON
  const secondTitle = good.indexOf('"title"', good.indexOf('"title"') + 1)
  const cut = secondTitle + 4
  const truncated = good.slice(0, cut)
  let parses = true
  try {
    JSON.parse(truncated)
  } catch {
    parses = false
  }
  check(!parses, '夹具确实是"截断"的（JSON.parse 会炸）', truncated.slice(-40))
  fs.writeFileSync(file, truncated, 'utf8')

  let threw = null
  try {
    addSkill(cfg, { title: '动作三', rules: ['不要写"要写得好看"这类无法判定的要求'] })
  } catch (error) {
    threw = error
  }
  check(Boolean(threw), '文件截断之后"再加一条"明确报错（不是回执照旧说成功）', threw ? '' : 'addSkill 没有抛异常——回执会是一条假成功')
  check(
    Boolean(threw) && /损坏/.test(String(threw.message)) && String(threw.message).includes(file),
    '报错里点明"文件损坏"并给出文件路径',
    threw && threw.message,
  )
  check(fs.readFileSync(file, 'utf8') === truncated, '盘上原样留着那份坏文件（没被"空库 + 新加的 1 条"覆盖）', fs.readFileSync(file, 'utf8').slice(-60))

  // 只读路径必须**兜住**：技能库坏了可以少一节规则，不能把正在写的对话卡死。
  let enabledThrew = null
  let enabled = null
  try {
    enabled = enabledSkills(cfg, '')
  } catch (error) {
    enabledThrew = error
  }
  check(!enabledThrew, '技能库坏了时 enabledSkills 不抛（上下文装配不拦路）', enabledThrew && enabledThrew.message)
  check(Array.isArray(enabled) && enabled.length === 0, '技能库坏了时 enabledSkills 返回空数组', JSON.stringify(enabled))
  check(Boolean(enabled) && enabled.health && enabled.health.ok === false, '空数组上带着 health 状态（ok=false），不是无声失败', enabled && JSON.stringify(enabled.health))
  check(Boolean(enabled) && enabled.health && String(enabled.health.reason).includes(file), 'health.reason 里带文件路径（author 知道去删哪一份）', enabled && enabled.health && enabled.health.reason)
  check(Boolean(enabled) && Object.keys(enabled).length === 0, 'health 是非枚举的（length/map/JSON.stringify 都还是空数组的样子）', enabled && JSON.stringify(enabled))
  const healthBad = skillsHealth(cfg)
  check(healthBad.ok === false && healthBad.count === 0 && String(healthBad.reason).includes(file), 'skillsHealth() 单独也能拿到"读不出来 + 原因"（给包头印那一句用）', JSON.stringify(healthBad))

  let loadThrew = null
  try {
    loadSkills(cfg)
  } catch (error) {
    loadThrew = error
  }
  check(Boolean(loadThrew), '坏文件时 loadSkills 也抛（不再返回空库去喂写操作）', loadThrew ? '' : 'loadSkills 返回了一个库')
  const baks = fs.readdirSync(cfg.root).filter((n) => n.startsWith('_skills.json.corrupt-'))
  check(baks.length === 1, '同一份坏文件只留一份 .corrupt- 证据（只读路径每章都读，不能堆出几百份）', JSON.stringify(baks))
  check(baks.length > 0 && fs.readFileSync(path.join(cfg.root, baks[0]), 'utf8') === truncated, '那份证据就是坏文件原文', JSON.stringify(baks))

  // 修好之后照旧能用：原来的两条还在
  fs.writeFileSync(file, good, 'utf8')
  const c = addSkill(cfg, { title: '动作三', rules: ['每段不超过三句'] })
  check(c.ok && c.skills.length === 3, '文件恢复后再加一条：原来的 2 条还在，一共 3 条', JSON.stringify(c.skills.map((s) => s.title)))
  check(c.ok && c.skills.map((s) => s.title).join(',') === '动作一,动作二,动作三', '标题与顺序没串', JSON.stringify(c.skills.map((s) => s.title)))
  check(c.ok && c.skills.map((s) => s.id).join(',') === 's1,s2,s3', 'id 接着原有的排（s1/s2/s3，不是从 1 重来）', JSON.stringify(c.skills.map((s) => s.id)))
  check(
    c.ok && c.skills[0].rules.join('|') === '每场戏里至少有一次没人回答的问题' && c.skills[1].rules.join('|') === '打脸不许由主角自己宣布',
    '原来那两条的规则一条没丢（不是只把标题救回来）',
    JSON.stringify(c.skills.map((s) => s.rules)),
  )
  const toggled = toggleSkill(cfg, c.skill.id, false)
  check(toggled.ok && loadSkills(cfg).skills.length === 3, 'toggle 也走同一条读改写（3 条不丢）', JSON.stringify(loadSkills(cfg).skills.map((s) => s.enabled)))
  const removed = removeSkill(cfg, 's1')
  check(removed.ok && loadSkills(cfg).skills.length === 2, 'remove 之后还剩 2 条', JSON.stringify(loadSkills(cfg).skills.map((s) => s.id)))

  // 修好之后只读路径也要恢复正常口径（不是一直返回空数组）
  // 此时库里剩两条：动作二（勾着）、动作三（上一步 toggle 掉了）→ 只读路径给 1 条。
  const enabledOk = enabledSkills(cfg, '')
  check(enabledOk.length === 1 && enabledOk[0].title === '动作二', '文件恢复后 enabledSkills 按勾选正常返回（1 条：动作二）', JSON.stringify(enabledOk.map((s) => `${s.title}:${s.enabled}`)))
  check(enabledOk.health && enabledOk.health.ok === true && enabledOk.health.count === 2, 'health.ok=true 且 count 是库里一共几条（2，不是过滤后的 1）', JSON.stringify(enabledOk.health))
  const healthOk = skillsHealth(cfg)
  check(healthOk.ok === true && healthOk.count === 2 && healthOk.reason === '', 'skillsHealth() 在正常时也是 ok=true', JSON.stringify(healthOk))
  check(enabledSkills({ root: path.join(tmpRoot, 'no-such-root') }, '').length === 0, '文件不存在时 enabledSkills 也是空数组（不是报错）', '')
}

// ===========================================================================
// [2] C21：结尾套语两边都归一化
// ===========================================================================
console.log('\n[2] C21 套语：写对了不许判"缺"')
{
  const qingshi = [
    '临江县公安局关于增设城中村警务站的请示',
    '',
    '县人民政府：',
    '',
    '为加强城中村治安防控，拟在城中村增设警务站一处，编制三人。',
    '妥否，请批示。',
    '',
    '临江县公安局',
    '2025年11月20日',
  ].join('\n')
  const r = officialeseCheck(qingshi, '请示')
  const msgs = r.issues.map((i) => i.msg).join(' | ')
  check(!/缺「请示」的结尾套语/.test(msgs), '「妥否，请批示。」写在正文里 → 不判缺套语（C21 本体）', msgs)
  // 变体：顿号／无句号／全角空格
  for (const [label, alt] of [
    ['顿号', '妥否、请批示'],
    ['无句号', '妥否，请批示'],
    ['中间全角空格', '妥否，\u3000请批示。'],
  ]) {
    const variant = qingshi.replace('妥否，请批示。', alt)
    check(
      !/缺「请示」的结尾套语/.test(officialeseCheck(variant, '请示').issues.map((i) => i.msg).join(' | ')),
      `套语变体（${label}）同样认得出`,
      alt,
    )
  }
  // 该报的时候仍然要报
  const missing = qingshi.replace('妥否，请批示。', '特此上报。')
  check(
    /缺「请示」的结尾套语/.test(officialeseCheck(missing, '请示').issues.map((i) => i.msg).join(' | ')),
    '真的没写结尾套语时照样报（护栏没被削掉）',
    officialeseCheck(missing, '请示').issues.map((i) => i.msg).join(' | '),
  )
  // 带占位符的套语：命令「现予公布，自X年X月X日起施行」
  const mingling = [
    '中华人民共和国国务院令',
    '第788号',
    '',
    '《临江县城中村治安管理条例》已经2025年10月11日国务院第50次常务会议通过，现予公布，自2025年11月1日起施行。',
    '',
    '总理　李四',
    '2025年11月20日',
  ].join('\n')
  check(
    !/缺「命令」的结尾套语/.test(officialeseCheck(mingling, '命令').issues.map((i) => i.msg).join(' | ')),
    '「现予公布，自2025年11月1日起施行」这种带日期的套语也认得出',
    officialeseCheck(mingling, '命令').issues.map((i) => i.msg).join(' | '),
  )
  // 一个可选写法命中就够了（批复：请认真组织实施。／意义句＋号召句）
  const pifu = [
    '临江县公安局关于同意增设城中村警务站的批复',
    '',
    '城关派出所：',
    '',
    '你单位《关于增设城中村警务站的请示》收悉。现批复如下：',
    '一、同意在城中村增设警务站一处。',
    '二、由城关派出所具体负责。',
    '请认真组织实施。',
    '',
    '临江县公安局',
    '2025年11月20日',
  ].join('\n')
  check(
    !/缺「批复」的结尾套语/.test(officialeseCheck(pifu, '批复').issues.map((i) => i.msg).join(' | ')),
    '批复的「请认真组织实施。」认得出',
    officialeseCheck(pifu, '批复').issues.map((i) => i.msg).join(' | '),
  )
}

// ===========================================================================
// [3] C22：照自带骨架写的文件必须认得出；正文里的日期不许终止块
// ===========================================================================
console.log('\n[3] C22 公文块：骨架样例 / 正文日期 / 叙述负例')
{
  /** 用插件自带的骨架造样例：只替换占位符，字序一行不动。 */
  const fromSkeleton = (name, fill) => {
    const type = DOC_TYPES.find((t) => t.name === name)
    if (!type || !type.skeletons || !type.skeletons[0]) throw new Error(`没有 ${name} 的骨架`)
    let out = type.skeletons[0]
    for (const [key, value] of Object.entries(fill)) out = out.split(key).join(value)
    const rest = out.match(/\[[^\]]{1,40}\]/g)
    if (rest) throw new Error(`${name} 的骨架里还有没填的占位符：${rest.join(' ')}`)
    return out
  }

  const gonggao = fromSkeleton('公告', {
    '[机关]': '临江市公安局',
    '[编号]': '〔2025〕第3号',
    '[事项陈述，一段或分条]': '经查，2025年11月1日23时许，犯罪嫌疑人张三在县城中村持刀伤人后潜逃',
    'X年X月X日': '2025年11月20日',
  })
  const gonggaoBlocks = findDocBlocks(gonggao)
  check(gonggaoBlocks.length === 1, '照「公告」骨架写出来的公告认得出一个块（原来一个都没有）', JSON.stringify(gonggaoBlocks))
  check(gonggaoBlocks[0] && gonggaoBlocks[0].type === '公告', '块被判成公告', gonggaoBlocks[0] && gonggaoBlocks[0].type)
  check(detectOfficialese(gonggao).hit, 'detectOfficialese 命中了这份公告', JSON.stringify(detectOfficialese(gonggao).spans))
  check(
    Boolean(gonggaoBlocks[0]) && gonggao.slice(gonggaoBlocks[0].startChar, gonggaoBlocks[0].endChar).includes('2025年11月20日'),
    '块覆盖到落款日期（不是只认到正文第一句）',
    gonggaoBlocks[0] && gonggao.slice(gonggaoBlocks[0].startChar, gonggaoBlocks[0].endChar),
  )
  check(
    Boolean(gonggaoBlocks[0]) && gonggao.slice(gonggaoBlocks[0].startChar, gonggaoBlocks[0].endChar).includes('特此公告'),
    '块覆盖到结尾套语',
    '',
  )

  const gonggaoCheck = officialeseCheck(gonggao, '公告')
  check(!gonggaoCheck.issues.some((i) => /看不到标题/.test(i.msg)), '照骨架写的公告在自检里不再报"看不到标题"（首行是「机关＋文种」）', JSON.stringify(gonggaoCheck.issues.map((i) => i.msg)))
  check(gonggaoCheck.ok === true, '照骨架写的公告自检通过', JSON.stringify(gonggaoCheck.issues.map((i) => `${i.level}:${i.msg}`)))

  const tonggao = fromSkeleton('通告', {
    '[目的]': '维护县城治安秩序',
    '[依据]': '《中华人民共和国治安管理处罚法》',
    '[程序]': '局党委研究',
    '[决定内容]': '决定对城中村实施临时管控',
    '[禁止/要求一]': '严禁无关车辆进入管控区',
    '[禁止/要求二]': '夜市、烧烤摊一律停业',
    '[机关]': '临江县公安局',
    'X年X月X日': '2025年11月20日',
  })
  const tonggaoDetect = detectOfficialese(tonggao)
  check(tonggaoDetect.hit, '照「通告」骨架写出来的通告认得出（收束句「特此通告。」本身就是证据）', JSON.stringify(tonggaoDetect.spans))
  check(
    tonggaoDetect.spans.some((s) => s.type === '通告'),
    '认出的类型是通告',
    JSON.stringify(tonggaoDetect.spans.map((s) => s.type)),
  )

  const tongzhi = fromSkeleton('通知', {
    '[主送机关]': '各县区人民政府',
    '[目的]': '加强城中村联防联控',
    '[依据]': '《中华人民共和国治安管理处罚法》',
    '[事项]': '城中村联防联控',
    '[任务一]': '各派出所每日巡查不少于两次',
    '[任务二]': '村口设卡登记外来车辆',
    '[要求/保障]': '落实情况每日上报',
    '[机关]': '临江县公安局',
    'X年X月X日': '2025年11月20日',
  })
  check(detectOfficialese(tongzhi).hit, '照「通知」骨架写出来的通知认得出', JSON.stringify(detectOfficialese(tongzhi).spans))

  const mingling = fromSkeleton('命令', {
    '[法规名称]': '临江县城中村治安管理条例',
    '[署名]': '李四',
    'X年X月X日': '2025年11月20日',
    'X次': '50次',
    '第XXX号': '第788号',
  })
  const mlBlocks = findDocBlocks(mingling)
  check(mlBlocks.length === 1, '照「命令」骨架（国务院令）写出来的命令认得出一个块', JSON.stringify(mlBlocks))
  check(mlBlocks[0] && mlBlocks[0].type === '命令', '块被判成命令', mlBlocks[0] && mlBlocks[0].type)
  check(
    Boolean(mlBlocks[0]) && mingling.slice(mlBlocks[0].startChar, mlBlocks[0].endChar).includes('2025年11月20日'),
    '正文里那句「已经2025年10月11日……通过」没有把块提前关掉（收尾仍到落款）',
    (mlBlocks[0] && mingling.slice(mlBlocks[0].startChar, mlBlocks[0].endChar)) || '',
  )

  // 正文里带日期的句子不许终止块（旧实现：一关就不再开，块被截成"标题 + 第一句"）
  const midDate = [
    '关于城中村实行临时管控的通告',
    '',
    '为维护治安秩序，现就有关事项通告如下：',
    '本通告自2025年11月1日起施行。',
    '一、村口设卡，凭证通行。',
    '二、夜市一律停业。',
    '特此通告。',
    '',
    '临江县公安局',
    '2025年11月20日',
  ].join('\n')
  const mdBlocks = findDocBlocks(midDate)
  check(mdBlocks.length === 1, '正文日期行不会把块切成两个', JSON.stringify(mdBlocks))
  const mdSlice = mdBlocks[0] ? midDate.slice(mdBlocks[0].startChar, mdBlocks[0].endChar) : ''
  check(mdSlice.includes('特此通告'), '块一直认到结尾套语（旧实现停在第 4 行）', mdSlice)
  check(mdSlice.includes('临江县公安局') && mdSlice.includes('2025年11月20日'), '块连落款机关和日期一起包住', mdSlice)

  // 负例：叙述里出现"文种词 + 日期 + 一、二、"也不该被当成公文
  const narrative = [
    '墙上贴着一张通告',
    '',
    '2025年11月1日那天，城中村的雪下得很早。',
    '',
    '一、他记得很清楚。',
    '',
    '二、他不想再提。',
  ].join('\n')
  check(!detectOfficialese(narrative).hit, '叙述句「墙上贴着一张通告」不开块（机关名是开块的闸）', JSON.stringify(detectOfficialese(narrative).spans))
  check(findDocBlocks(narrative).length === 0, '叙述里没有公文块', JSON.stringify(findDocBlocks(narrative)))
}

// ===========================================================================
// [4] C23：方向铁律按文种补全
// ===========================================================================
console.log('\n[4] C23 方向铁律：上行文不能下指令、平行文没有执行义务')
{
  const body = (title, to, middle, ending, sign) => [title, '', to, '', middle, ending, '', sign, '2025年11月20日'].join('\n')

  const yian = body(
    '临江县人民政府关于提请审议《城中村改造方案》的议案',
    '县人大常委会：',
    '经县政府常务会议研究，方案已征求各方意见。各单位必须于月底前完成签约，严禁拖延。',
    '现提请审议。',
    '临江县人民政府',
  )
  const yianIssues = officialeseCheck(yian, '议案').issues
  check(yianIssues.some((i) => i.level === 'bad' && /指令词/.test(i.msg)), '议案里写「必须／严禁」报 bad（DIRECTIONS 里写着、原来一条都不报）', JSON.stringify(yianIssues.map((i) => `${i.level}:${i.msg}`)))
  check(yianIssues.some((i) => i.level === 'bad' && /必须/.test(i.msg)), '报的那条点到了具体词', JSON.stringify(yianIssues.map((i) => i.msg)))

  // 该报的报了，不该报的不能报：议案用商洽语气是正常的
  const cleanYian = body(
    '临江县人民政府关于提请审议《城中村改造方案》的议案',
    '县人大常委会：',
    '经县政府常务会议研究，方案已征求各方意见，拟提请审议。',
    '现提请审议。',
    '临江县人民政府',
  )
  check(
    !officialeseCheck(cleanYian, '议案').issues.some((i) => /指令词/.test(i.msg)),
    '干净的议案不误报（"拟提请"是上行文的正常语气）',
    JSON.stringify(officialeseCheck(cleanYian, '议案').issues.map((i) => i.msg)),
  )

  const tongzhi = body(
    '临江县公安局关于加强城中村治安管理的通知',
    '各县区人民政府：',
    '为加强治安管理，现将有关事项通知如下：一、加强巡查。二、完善台账。',
    '妥否，请批示。',
    '临江县公安局',
  )
  check(
    officialeseCheck(tongzhi, '通知').issues.some((i) => i.level === 'bad' && /请示语气/.test(i.msg)),
    '通知里夹请示（妥否，请批示）报 bad（通知不得夹带请示事项）',
    JSON.stringify(officialeseCheck(tongzhi, '通知').issues.map((i) => `${i.level}:${i.msg}`)),
  )

  const han = body(
    '临江县公安局关于商请协助查控的函',
    '临江市交通运输局：',
    '现有在逃人员一名，可能经贵局辖区出城。请遵照执行，务必设卡。',
    '特此函复。',
    '临江县公安局',
  )
  check(
    officialeseCheck(han, '函').issues.some((i) => i.level === 'bad' && /请遵照执行/.test(i.msg)),
    '函里出现「请遵照执行」报 bad（平行文没有执行义务）',
    JSON.stringify(officialeseCheck(han, '函').issues.map((i) => `${i.level}:${i.msg}`)),
  )

  const qingshi = body(
    '临江县公安局关于增设警务站的请示',
    '县人民政府：',
    '为加强防控，拟增设警务站一处。各单位必须于月底前腾出用房。',
    '妥否，请批示。',
    '临江县公安局',
  )
  check(
    officialeseCheck(qingshi, '请示').issues.some((i) => i.level === 'bad' && /指令词/.test(i.msg)),
    '请示里出现指令词照旧报 bad（原行为没丢）',
    JSON.stringify(officialeseCheck(qingshi, '请示').issues.map((i) => `${i.level}:${i.msg}`)),
  )

  const baogao = body(
    '临江县公安局关于城中村整治情况的报告',
    '县人民政府：',
    '今年以来共破案120起。现将有关情况报告如下。',
    '妥否，请批示。',
    '临江县公安局',
  )
  const bgIssues = officialeseCheck(baogao, '报告').issues
  check(bgIssues.some((i) => i.level === 'bad' && /夹了请示/.test(i.msg)), '报告里夹请示照旧报 bad', JSON.stringify(bgIssues.map((i) => `${i.level}:${i.msg}`)))
  check(bgIssues.some((i) => /报告/.test(i.msg) && /请示/.test(i.msg)), '报的标题里点明是报告', '')
}

// ===========================================================================
// [5] C24：「国务院令」「主席令」归命令
// ===========================================================================
console.log('\n[5] C24 文种别名：××令 → 命令')
{
  for (const name of ['国务院令', '主席令', '中华人民共和国国务院令', '中华人民共和国主席令', '临江县人民政府令', '嘉奖令']) {
    const t = findDocType(name)
    check(t && t.name === '命令', `「${name}」归到命令`, t ? t.name : 'null')
  }
  const card = docLines(normalizeDoc({ type: '国务院令', title: '中华人民共和国国务院令' }), 7).join('\n')
  check(!/按通告体写/.test(card), '写作卡不再降级成「按通告体写」', card.slice(0, 120))
  check(/命令/.test(card), '写作卡按命令渲染', (card.match(/文种[^\n]*/) || [''])[0])
  check(/现予公布/.test(card), '命令的收束句进了写作卡', (card.match(/结尾套语[^\n]*/) || [''])[0])

  // 别为了补别名把不相干的词也吞进来
  check(findDocType('口令') === null, '「口令」不会被当成命令', findDocType('口令') && findDocType('口令').name)
  check(findDocType('酒令') === null, '「酒令」不会被当成命令', findDocType('酒令') && findDocType('酒令').name)
}

// ===========================================================================
// [6] C25：「北京大学」该换就要换，也要报得出来
// ===========================================================================
console.log('\n[6] C25 化名：该换的词优先于别动的同形词')
{
  const hits = scanPennames('他考上了北京大学，北大就在隔壁。')
  const bd = hits.find((h) => h.real === '北京大学')
  check(Boolean(bd), '扫得出「北京大学」这一处命中', JSON.stringify(hits.map((h) => h.real)))
  check(Boolean(bd) && bd.verdict === 'safe', '「北京大学」判"该换"（不再被自身的 /北京(大学|时间)/ 锁成必须保留）', JSON.stringify(bd))
  const nb = hits.find((h) => h.real === '北大')
  check(Boolean(nb) && nb.verdict === 'safe', '「北大」照旧判"该换"', JSON.stringify(nb))
  const applied = applyPennames('他考上了北京大学，北大就在隔壁。')
  check(applied.text === '他考上了燕大，燕大就在隔壁。', '「北京大学」「北大」都真的换成「燕大」', applied.text)
  const issues = pennameIssues('他考上了北京大学。')
  check(issues.bad.some((h) => h.real === '北京大学'), '没换的「北京大学」在体检里报得出来（该换没换）', JSON.stringify(issues.bad.map((h) => `${h.real}:${h.verdict}`)))
  check(issues.hits.every((h) => h.real !== '北京大学' || h.verdict !== 'keep'), '不再把「北京大学」报成"必须保留"', JSON.stringify(issues.hits.map((h) => `${h.real}:${h.verdict}`)))

  // 守卫本身不能被削掉：史实与惯用语照旧锁着
  const kept = scanPennames('北京奥运会那年他刚上高一，北京时间二十三点，南京路上没人。')
  for (const word of ['北京', '南京']) {
    const rows = kept.filter((h) => h.real === word)
    check(rows.length > 0 && rows.every((h) => h.verdict === 'keep'), `「${word}」在史实／路名处仍然锁住不动`, JSON.stringify(rows))
  }
  check(applyPennames('北京奥运会那年他刚上高一。').text === '北京奥运会那年他刚上高一。', '「北京奥运会」一个字都没换', applyPennames('北京奥运会那年他刚上高一。').text)
}

// ===========================================================================
// [7] C26：刀卡的 at 只有真写了一个数才判落点
// ===========================================================================
console.log('\n[7] C26 刀卡：没标落点就说没标')
{
  const noAt = { no: 42, title: '第42章', knife: { hope: '鞋买到了，她说等春天穿', blow: '她把鞋放进棺材里' } }
  const r1 = knifeCheck(noAt, '')
  check(!r1.issues.some((i) => /落在章内|前段/.test(i.msg)), '没标 at 不再判"落在前段 0%"', JSON.stringify(r1.issues.map((i) => i.msg)))
  check(r1.issues.length === 0, '没标 at 的刀卡不凭空多出问题', JSON.stringify(r1.issues.map((i) => i.msg)))
  // 真正踩坑的形态是**落盘之后**的卡：store 存下来的 knife 里 at 就是 null。
  // 旧实现 Number(null) === 0，于是每次体检、每张刀卡都报一条"落在前段 0%"。
  const persisted = { no: 43, title: '第43章', knife: { setup: '', hope: '文件递到手上', blow: '门关上了', carrier: '', silence: '', exit: '', at: null, echo: null } }
  const r2 = knifeCheck(persisted, '')
  check(!r2.issues.some((i) => /落在章内|前段/.test(i.msg)), '落盘后的刀卡（at:null）不再报"落在前段 0%"', JSON.stringify(r2.issues.map((i) => i.msg)))
  check(r2.issues.length === 0, '落盘后的刀卡不凭空多出问题', JSON.stringify(r2.issues.map((i) => i.msg)))
  const persistedEmpty = { no: 44, knife: { hope: 'x', blow: 'y', at: '' } }
  check(!knifeCheck(persistedEmpty, '').issues.some((i) => /前段/.test(i.msg)), 'at:"" 也不判落点', JSON.stringify(knifeCheck(persistedEmpty, '').issues.map((i) => i.msg)))
  const persistedLines = knifeLines(normalizeKnife(persisted.knife), 43).join('\n')
  check(!/约 0%|0% 处/.test(persistedLines), '落盘后的刀卡进写作上下文时也不写"章内约 0%"', (persistedLines.match(/落点[^\n]*/) || [''])[0])
  check(/没标章内位置/.test(persistedLines), '落盘后的刀卡在上下文里明说"没标章内位置"', (persistedLines.match(/落点[^\n]*/) || [''])[0])

  check(normalizeKnife({ at: null, hope: 'x' }).at === null, 'at:null 归一成"没标"', String(normalizeKnife({ at: null, hope: 'x' }).at))
  check(normalizeKnife({ at: '', hope: 'x' }).at === null, 'at:"" 归一成"没标"', String(normalizeKnife({ at: '', hope: 'x' }).at))
  check(normalizeKnife({ at: false, hope: 'x' }).at === null, 'at:false 归一成"没标"', String(normalizeKnife({ at: false, hope: 'x' }).at))
  check(normalizeKnife({ at: '0.88', hope: 'x' }).at === 0.88, '字符串 "0.88" 仍然认', String(normalizeKnife({ at: '0.88', hope: 'x' }).at))
  check(normalizeKnife({ at: 0, hope: 'x' }).at === 0, '真写 0 仍然是 0（不是"没填"）', String(normalizeKnife({ at: 0, hope: 'x' }).at))

  const lines = knifeLines(normalizeKnife(noAt.knife), 42).join('\n')
  check(!/约 0%|0% 处/.test(lines), '写作上下文里不再出现"章内约 0%"', (lines.match(/落点[^\n]*/) || [''])[0])
  check(/没标章内位置/.test(lines), '没标就直说没标', (lines.match(/落点[^\n]*/) || [''])[0])

  const atZero = { no: 5, knife: { hope: 'x', blow: 'y', at: 0 } }
  check(knifeCheck(atZero, '').issues.some((i) => /前段/.test(i.msg)), '真把刀放在章内 0% 仍然要报（护栏没被削掉）', JSON.stringify(knifeCheck(atZero, '').issues.map((i) => i.msg)))
  const atLate = { no: 5, knife: { hope: 'x', blow: 'y', at: 0.88 } }
  check(!knifeCheck(atLate, '').issues.some((i) => /前段/.test(i.msg)), '落在 88% 不报', '')
  const atGarbage = { no: 5, knife: { hope: 'x', blow: 'y', at: '后段' } }
  check(knifeCheck(atGarbage, '').issues.some((i) => /看不懂/.test(i.msg)), 'at 写成"后段"这种读不懂的东西要报出来（别悄悄当成没填）', JSON.stringify(knifeCheck(atGarbage, '').issues.map((i) => i.msg)))
  const ctxGarbage = knifeLines(normalizeKnife(atGarbage.knife), 5).join('\n')
  check(/没标章内位置/.test(ctxGarbage), '读不懂的 at 在上下文里按"没标"说明', (ctxGarbage.match(/落点[^\n]*/) || [''])[0])
}

// ===========================================================================
// [8] C27：targetWords 没设时不许打勾
// ===========================================================================
console.log('\n[8] C27 开书清单：0/0 不许打勾')
{
  const bare = (extra = {}) => ({ genre: '', arcs: [], chapters: [], characters: [], relations: [], concept: null, ...extra })
  const itemOf = (result) => result.items.find((i) => i.key === 'outline')

  const zero = checkReadiness(bare({ targetWords: 0 }))
  const zeroItem = itemOf(zero)
  check(zeroItem.ok === false, 'targetWords=0 时「大纲 ≥ 15%」不打勾', JSON.stringify(zeroItem))
  check(!/≥ 0(?!\d)/.test(zeroItem.label), 'label 不再写「≥ 0」', zeroItem.label)
  check(/未设|没设|没有/.test(zeroItem.detail), 'detail 说清是"计划字数还没设"', zeroItem.detail)
  check(zeroItem.progress === 0, '进度是 0（不是 100%）', String(zeroItem.progress))
  check(!/≥ 0(?!\d)/.test(renderChecklist(zero)), '清单正文里也没有「≥ 0」这一条', '')

  const missing = checkReadiness(bare())
  check(itemOf(missing).ok === false, 'targetWords 缺失时同样不打勾', JSON.stringify(itemOf(missing)))
  check(/计划字数未设/.test(readinessLine(missing)), '摘要不再印「大纲 X / 0」，改成"计划字数未设"', readinessLine(missing))

  // 设了目标、大纲也够 → 照常打勾（不是一律不勾）
  const enough = checkReadiness(
    bare({ targetWords: 100000, chapters: [{ no: 1, title: '第1章', goal: '他把青瓷灯挑亮，屋里终于有了一点暖色，门外有人在等，脚步来回走了三趟。' }] }),
    { outlineRatio: 0.0001 },
  )
  const enoughItem = itemOf(enough)
  check(enoughItem.ok === true, '设了计划字数且大纲够 → 照常打勾', JSON.stringify(enoughItem))
  check(enoughItem.progress === 1, '进度封顶在 1', String(enoughItem.progress))
  check(!/未设/.test(readinessLine(enough)), '摘要回到正常口径', readinessLine(enough))
}

// ===========================================================================
// [9] D12：列表切分只认明确的列表分隔符
// ===========================================================================
console.log('\n[9] D12 大纲编辑器：人名里的空格、词里的斜杠不许切')
{
  const text = [
    '# 卷一 山门',
    '',
    '## 1 收废铁的',
    '状态：待写',
    '在场：张 三、李 四',
    '线：收购/A线、t3',
    '',
  ].join('\n')
  const parsed = parseOutline(text)
  check(parsed.errors.length === 0, '解析不报错', parsed.errors.join(' / '))
  const chars = (parsed.chapters[0] || {}).characters || []
  check(chars.length === 2, '「在场：张 三、李 四」切出 2 个人（不是 4 个）', JSON.stringify(chars))
  check(chars[0] === '张 三' && chars[1] === '李 四', '人名里的空格原样保留', JSON.stringify(chars))
  const threads = (parsed.chapters[0] || {}).threads || []
  check(threads.length === 2, '「线：收购/A线、t3」切出 2 条（不是 3 条）', JSON.stringify(threads))
  check(threads[0] === '收购/A线', '「收购/A线」里的斜杠没被劈开', JSON.stringify(threads))

  // 往返：写出去再读回来，一个字节都不变
  const project = {
    arcs: [{ id: 'a1', title: '卷一 山门', goal: '', beats: [], summary: '', status: 'active', expectedChapters: 0, targetWords: 0 }],
    chapters: [
      {
        no: 1,
        title: '收废铁的',
        arc: 'a1',
        status: 'planned',
        goal: '',
        conflict: '',
        turn: '',
        ending: '',
        pov: '',
        place: '',
        time: '',
        characters: ['张 三', '李 四'],
        threads: ['收购/A线', 't3'],
      },
    ],
  }
  const back = parseOutline(formatOutline(project))
  check(back.errors.length === 0, '往返解析不报错', back.errors.join(' / '))
  check(JSON.stringify(back.chapters[0].characters) === JSON.stringify(['张 三', '李 四']), '往返之后在场人物还是那两个人', JSON.stringify(back.chapters[0].characters))
  check(JSON.stringify(back.chapters[0].threads) === JSON.stringify(['收购/A线', 't3']), '往返之后线号还是那两条', JSON.stringify(back.chapters[0].threads))

  // 半角逗号／分号／顿号仍然是分隔符（别为了不切空格把列表弄成一根筋）
  const mixed = parseOutline('## 1 甲\n在场：张三,李四；王五、赵六\n')
  check(JSON.stringify(mixed.chapters[0].characters) === JSON.stringify(['张三', '李四', '王五', '赵六']), '半角逗号／分号／顿号仍然都当分隔符', JSON.stringify(mixed.chapters[0].characters))
}

// ===========================================================================
// [10] 另加：`## 0 序章` 不是合法章卡
// ===========================================================================
console.log('\n[10] 章号必须是正整数（`## 0 序章`）')
{
  const zero = parseOutline('## 0 序章\n目标：开篇\n')
  check(zero.errors.length > 0, '「## 0 序章」报错（不再产出 no=0 的卡）', JSON.stringify(zero))
  check(zero.chapters.length === 0, '没有产出任何章卡（下游 ensureCard(0) 不会被喂到）', JSON.stringify(zero.chapters))
  check(zero.errors.some((e) => /第 1 行/.test(e)), '报错带行号', zero.errors.join(' / '))
  check(zero.errors.some((e) => /1 开始|正整数/.test(e)), '报错说清"章号从 1 开始"', zero.errors.join(' / '))

  const mixed = parseOutline('# 卷一\n\n## 1 第一\n目标：甲\n\n## 0 序章\n目标：乙\n\n## 2 第二\n目标：丙\n')
  check(mixed.chapters.length === 2, '同一份里 0 只报错、不影响其它卡（2 张有效卡）', JSON.stringify(mixed.chapters.map((c) => c.no)))
  check(mixed.chapters.every((c) => Number.isSafeInteger(c.no) && c.no > 0), '产出的章号全是正整数', JSON.stringify(mixed.chapters.map((c) => c.no)))
  check(mixed.chapters[1] && mixed.chapters[1].goal === '丙', '「## 0」下面那些键没有串到上一张卡上', JSON.stringify(mixed.chapters))
  check(mixed.errors.length === 1, '只报一条错（不重复刷屏）', JSON.stringify(mixed.errors))

  const ok = parseOutline('## 1 序章\n目标：开篇\n')
  check(ok.errors.length === 0 && ok.chapters[0] && ok.chapters[0].no === 1, '把序章写成 ## 1 序章 就没事', JSON.stringify(ok.errors))
  const big = parseOutline('## 3. 收废铁的\n')
  check(big.chapters[0] && big.chapters[0].no === 3, '「## 3. 标题」这种写法照旧认', JSON.stringify(big.chapters))
}

// ---------------------------------------------------------------------------

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
} catch {
  /* 临时目录删不掉不影响结论 */
}

console.log('')
console.log(`${passed} 通过 / ${problems.length} 失败`)
if (problems.length) {
  for (const p of problems) console.log(`  - ${p}`)
  process.exit(1)
}
