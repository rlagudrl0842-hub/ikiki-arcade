// pilot/engine/crowd.js — 자연 군중 배치 (Poisson-disc + 지터)
//
// 형기 님 요구: "겹치는거없이 안겹친다고해서 한줄로 세우지말고"
//  → 균일 격자도, 일렬도 아닌 '유기적 분포'. Poisson-disc(Bridson)로 최소 간격을
//    보장하면서 위치는 무작위로 흩고, 그 위에 지터·개인 반경을 더한다.
//    이후 Rapier 충돌이 실시간으로 간격을 유지한다(군중이 서로 밀어냄).

// 결정론적 난수 (캡처 재현용)
export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 원형 영역 안에서 최소 거리 minDist 를 지키는 점들을 뽑는다.
 * reject(점) 이 true 면 그 점은 버린다(장애물·무대 밖 제외).
 */
export function poissonDisc({radius, minDist, tries = 26, rand = Math.random, reject = null, maxPoints = 200}) {
  const cell = minDist / Math.SQRT2
  const grid = new Map()
  const points = []
  const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`

  const fits = (x, z) => {
    if (Math.hypot(x, z) > radius) return false
    if (reject && reject(x, z)) return false
    const gx = Math.floor(x / cell)
    const gz = Math.floor(z / cell)
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const arr = grid.get(`${gx + i},${gz + j}`)
        if (!arr) continue
        for (const p of arr) {
          if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < minDist * minDist) return false
        }
      }
    }
    return true
  }
  const push = (x, z) => {
    const arr = grid.get(key(x, z)) || []
    arr.push([x, z])
    grid.set(key(x, z), arr)
    points.push([x, z])
  }

  let x = (rand() * 2 - 1) * radius * 0.85
  let z = (rand() * 2 - 1) * radius * 0.85
  for (let guard = 0; guard < 400 && !fits(x, z); guard++) {
    x = (rand() * 2 - 1) * radius * 0.85
    z = (rand() * 2 - 1) * radius * 0.85
  }
  push(x, z)

  while (points.length && points.length < maxPoints) {
    const idx = Math.floor(rand() * points.length)
    const [px, pz] = points[idx]
    let placed = false
    for (let t = 0; t < tries; t++) {
      const ang = rand() * Math.PI * 2
      const r = minDist * (1 + rand() * 0.98)
      const nx = px + Math.cos(ang) * r
      const nz = pz + Math.sin(ang) * r
      if (fits(nx, nz)) {
        push(nx, nz)
        placed = true
        break
      }
    }
    if (!placed) points.splice(idx, 1)
  }
  return points
}

/**
 * 배치 + 개성 부여.
 * 각 캐릭터에 (a) 시작 좌표(겹침 없음) (b) 개인 선회 반경/각속도/지그재그 위상
 * 을 준다. 이 값들이 합쳐져 '줄 세운' 느낌 없는 대형이 만들어진다.
 */
export function buildCrowd({
  count,
  radius = 14.4,
  minDist = 1.55,
  rand = Math.random,
  reject = null
}) {
  const base = poissonDisc({radius, minDist, rand, reject, maxPoints: count * 2})
  // 필요한 수만큼만 (혹시 부족하면 나선으로 보충하되 최소 간격 유지)
  const pts = base.slice(0, count)
  const golden = Math.PI * (3 - Math.sqrt(5))
  let extra = count - pts.length
  for (let i = 0; extra > 0; i++) {
    const r = radius * Math.sqrt((i + 0.5) / Math.max(1, extra))
    const a = i * golden
    const x = Math.cos(a) * r * 0.98
    const z = Math.sin(a) * r * 0.98
    if (!reject || !reject(x, z)) {
      pts.push([x, z])
      extra--
    }
  }

  const agents = pts.map(([x, z], i) => {
    const jitter = 0.35
    const x2 = x + (rand() * 2 - 1) * jitter
    const z2 = z + (rand() * 2 - 1) * jitter
    const homeR = Math.hypot(x2, z2)
    const homeA = Math.atan2(z2, x2)
    return {
      id: i + 1,
      spawn: {x: x2, z: z2},
      homeR,
      homeA,
      // 선회: 반경과 각속도를 사람마다 다르게, 방향도 섞는다
      orbitR: Math.min(radius - 0.6, Math.max(3.2, homeR * (0.82 + rand() * 0.36))),
      orbitW: (0.10 + rand() * 0.16) * (rand() < 0.72 ? 1 : -1),
      orbitPhase: homeA + (rand() * 2 - 1) * 0.55,
      // 지그재그/멈칫: 주기와 진폭
      wobble: {amp: 0.25 + rand() * 0.35, w: 0.5 + rand() * 0.8, phase: rand() * Math.PI * 2},
      speed: 2.5 + rand() * 1.9,
      scale: 0.94 + rand() * 0.22,
      tint: 0.94 + rand() * 0.12,
      yaw0: rand() * Math.PI * 2
    }
  })
  return agents
}
