/**
 * 容量：这一章**写得出** 2000 字吗？
 *
 * 这是这个插件一直缺的一块。硬下限 2000 字只能事后检查——写完发现不够，
 * 只能回头注水或者重写。而"够不够"在动笔前就能估：**卡上写了几件事，
 * 正文就只能摊出几件事。**
 *
 * 公式与标定数据来自 dsh-novel-forge 的 outlineCapacityEstimate：
 *
 *   估算字数 = 场景数 × 300 + 拍数 × 160      （每场景的拍数封顶 5）
 *
 * 它的标定过程值得记下来：旧口径「场景数 × 480」在 151 章上 R²=0.033、
 * 拦了 35 章、误驳 22 章（精确率 63%）；换成 300+160 之后拦 15 章、误驳 2 章
 * （精确率 87%、召回 41%）。同一个作者、同一批书，公式换一次，误报掉了一个数量级。
 *
 * 上一轮我拒绝移植它的原因是我没有"场景"字段，用"卡上文字量"当代理 —— 结果
 * 259/380 张卡触发。这一轮先把 `scenes` 字段加进章卡，公式才真正可用。
 *
 * 拍数怎么数：一个场景字符串里的「、；;→/」分隔符数量 + 1，封顶 5。
 * 这是 forge 的口径，我照搬——写卡的人用顿号分隔多个动作，本来就是最常见的写法。
 */

const SCENE_BASE_CHARS = 300
const BEAT_BASE_CHARS = 160
const BEAT_CAP = 5

/** 一个场景描述里有几拍。 */
export function beatsOf(scene) {
  const s = String(scene || '')
  const seps = (s.match(/[、；;→/]/g) || []).length
  return Math.min(BEAT_CAP, 1 + seps)
}

/**
 * 估算一章能写多少字。
 * @param card 章卡（要 scenes 字段；没有就退化成"只有一拍的一场"）
 * @param opts { minChars }
 */
export function estimateCapacity(card, opts = {}) {
  const minChars = Math.max(1, Number(opts.minChars) || 2000)
  const scenes = Array.isArray(card && card.scenes) ? card.scenes.filter(Boolean) : []
  // 没写 scenes 时不假装能估：一张卡至少是一场戏，所以按 1 场 + goal/conflict 的拍数算下限。
  const fallback = scenes.length === 0
  const list = fallback ? [String((card && (card.goal || card.turn || '')) || '')] : scenes
  let beats = 0
  const thinScenes = []
  for (const scene of list) {
    const b = beatsOf(scene)
    beats += b
    if (b <= 1 && (card && card.scenes && card.scenes.length)) thinScenes.push(String(scene).slice(0, 30))
  }
  const estimated = list.length * SCENE_BASE_CHARS + beats * BEAT_BASE_CHARS
  const neededBeats = Math.max(0, Math.ceil((minChars - estimated) / BEAT_BASE_CHARS))
  return {
    scenes: list.length,
    beats,
    estimated,
    neededBeats,
    thinScenes,
    fallback,
    minChars,
    // 估算够不够只是提示：写作时人会临时加戏，估低不等于写不出来。
    short: estimated < minChars,
  }
}

/**
 * 场景覆盖率：卡上写明的每一场，正文里有没有兑现。
 *
 * 判据分三档（思路取自 forge 的 fuzzyHitCount）：
 *   ① 场景描述整串逐字出现 → 命中；
 *   ② 否则取场景里所有 **4 字滑窗**，只要有一个出现在正文里 → 命中；
 *   ③ 场景本身不足 4 字时才退回"整串包含"。
 *
 * 为什么是 4 字滑窗而不是关键词切分：中文没有分词，"老赵交出钥匙"切出来的
 * 关键词是整串六个字，正文写"老赵把钥匙放在桌上"就一个都对不上——第一版就是这么
 * 漏的（实测两个场景全判未覆盖）。4 字滑窗能对上"交出钥匙"，而且足够长，
 * 不会因为"老赵"两个字反复出现就误判命中。
 *
 * 误判方向是安全的：多认一个"写到了"只会漏报，不会凭空造出一条假问题。
 */
export function sceneCoverage(card, text) {
  const scenes = Array.isArray(card && card.scenes) ? card.scenes.filter(Boolean) : []
  if (!scenes.length) return { total: 0, covered: 0, missed: [], percent: null }
  const body = String(text || '').replace(/\s/g, '')
  const missed = []
  let covered = 0
  for (const scene of scenes) {
    const raw = String(scene).replace(/\s/g, '')
    if (!raw) continue
    if (body.includes(raw)) {
      covered += 1
      continue
    }
    const windows = new Set()
    for (let i = 0; i + 4 <= raw.length; i += 1) windows.add(raw.slice(i, i + 4))
    const hit = [...windows].some((w) => body.includes(w))
    if (hit) covered += 1
    else missed.push(String(scene).slice(0, 40))
  }
  return { total: scenes.length, covered, missed, percent: Math.round((covered / scenes.length) * 1000) / 10 }
}
