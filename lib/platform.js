/**
 * 平台结构体检：同一章在起点合规，在番茄可能太长。
 *
 * 只做**结构项**——字数区间、章末钩子、对话比、段均长度。这些是可判定的，
 * 也不随平台改规则改版。
 *
 * 刻意不做的两块：
 *   · 敏感词自查（涉政/擦边/未成年/赌博毒品…）——那是内容审查，不是写作质量，
 *     而且词库要跟着平台持续维护，维护不动就会变成过期规则；
 *   · "前 300 字要有冲突""每 3 章一个爽点"这类——需要爽点/冲突词表，
 *     我没有语料能标定它们的误报率，硬上就是假精度。
 *
 * 阈值取自 dsh-novel-forge 的 PLATFORM_PROFILES（各家 2026 年的常见口径），
 * 只保留能算的那些。默认不启用：没配 platform 就完全不跑，不占告警预算。
 */

export const PLATFORMS = {
  qidian: { label: '起点', min: 2000, max: 4000, dialogue: [0.15, 0.45], paraMax: 200, hook: 'error' },
  fanqie: { label: '番茄', min: 1500, max: 3000, dialogue: [0.25, 1], paraMax: 150, hook: 'warn' },
  jinjiang: { label: '晋江', min: 3000, max: 6000, dialogue: [0.2, 0.5], paraMax: 200, hook: 'warn' },
  qimao: { label: '七猫', min: 2000, max: 3500, dialogue: [0.15, 0.6], paraMax: 180, hook: 'error' },
  feilu: { label: '飞卢', min: 1500, max: 5050, gap: [2001, 2499], dialogue: [0.2, 0.7], paraMax: 160, hook: 'error' },
}

export const PLATFORM_KEYS = Object.keys(PLATFORMS)

/**
 * @param chapters [{ no, title, words, dialogue, paraAvg, hook, hookKind }]
 * @param key      平台 key
 * @returns { platform, label, issues:[{chapter, level, message}], stats }
 */
export function platformReport(chapters, key) {
  const p = PLATFORMS[key]
  if (!p) return null
  const issues = []
  let hookMissing = 0
  for (const c of chapters) {
    const push = (level, message) => issues.push({ chapter: c.no, title: c.title, level, message })
    if (c.words < p.min) push('error', `${c.words} 字，低于${p.label}下限 ${p.min}`)
    else if (c.words > p.max) push('error', `${c.words} 字，超过${p.label}上限 ${p.max}`)
    else if (p.gap && c.words >= p.gap[0] && c.words <= p.gap[1]) {
      push('warn', `${c.words} 字，落在${p.label}的空档里（${p.gap[0]}–${p.gap[1]} 两头都不讨好）`)
    }
    if (p.dialogue && c.dialogue != null) {
      const [lo, hi] = p.dialogue
      if (c.dialogue < lo) push('warn', `对话比 ${Math.round(c.dialogue * 100)}%，低于${p.label}常见的 ${Math.round(lo * 100)}%`)
      else if (c.dialogue > hi) push('warn', `对话比 ${Math.round(c.dialogue * 100)}%，高于${p.label}常见的 ${Math.round(hi * 100)}%`)
    }
    if (p.paraMax && c.paraAvg > p.paraMax) push('warn', `段均 ${Math.round(c.paraAvg)} 字，超过${p.label}的 ${p.paraMax} 字——手机上一屏放不下`)
    if (p.hook && !c.hook) {
      hookMissing += 1
      push(p.hook, '章末没有可识别的钩子')
    }
  }
  const errors = issues.filter((i) => i.level === 'error').length
  const score = Math.max(0, 100 - errors * 15 - (issues.length - errors) * 6)
  return {
    platform: key,
    label: p.label,
    issues,
    stats: { chapters: chapters.length, errors, warnings: issues.length - errors, hookMissing, score },
    passed: errors === 0 && score >= 70,
  }
}
