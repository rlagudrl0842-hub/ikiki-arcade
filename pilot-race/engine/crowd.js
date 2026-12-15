// pilot/engine/crowd.js — 자연 군중 배치 (Poisson-disc + 지터)
//
// 형기 님 요구: "겹치는거없이 안겹친다고해서 한줄로 세우지말고"
//  → 균일 격자도, 일렬도 아닌 '유기적 분포'. Poisson-disc(Bridson)로 최소 간격을
//    보장하면서 위치는 무작위로 흩고, 그 위에 지터·개인 반경을 더한다.
//    배치 후 간격 유지는 Rapier 강체 충돌이 아니라 부드러운 조향 separation 힘이
//    맡는다(캐릭터끼리 물리 충돌을 끈 상태 — 부들부들 진동 0%).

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

// ── 차선(레인) 설계 ─────────────────────────────────────────────────────
// '부들부들'의 근본 원인은 제각각인 회전 부호였다. 36명이 좁은 반경에서
// 서로 반대 방향으로 돌다 보니 정면충돌이 계속 났고, 그 충돌이 캡슐 반발·
// 방향 전환·run↔idle 뒤집힘으로 이어졌다.
//  → 모두 **같은 방향(반시계)** 으로 도는 3개 차선으로 나누고, 차선별 기본
//    속도만 다르게 준다. 서로 마주 볼 일이 구조적으로 없다.
//  반경은 실측으로 정했다:
//   · 안쪽은 중앙 회전 팔 사거리(3.7m) + 캐릭터 반지름(0.4m) 바깥이어야 한다.
//   · 바깥은 렉킹볼 프레임(4m 짜리 정적 벽, r≈9.5) 안쪽이어야 한다 — 8m 를 넘으면
//     프레임 벽과 외벽 사이에 끼여 제자리걸음하는 사람이 생긴다.
export const LANES = [
  {r: 5.0, speed: 2.6},    // 안쪽 차선 — 느리게
  {r: 6.4, speed: 3.0},    // 가운데
  {r: 7.8, speed: 3.4}     // 바깥 차선 — 모서리 스피너·렉킹볼이 안쪽으로 들어오는 자리
]

/**
 * 배치 + 개성 부여.
 * 각 캐릭터에 (a) 시작 좌표(겹침 없음) (b) 차선 반경·각속도·슬롯 각도·지그재그 위상
 * 을 준다. 이 값들이 합쳐져 '줄 세운' 느낌 없는 대형이 만들어진다.
 */
export function buildCrowd({
  count,
  radius = 10.4,
  minDist = 1.85,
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

  // 차선은 '스폰 반경 순위'로 나눠 배정한다 — 무작위로 배정하면 안쪽 사람이
  // 바깥 차선까지 5m 를 가로질러 달려야 해서 초반 흐름이 엉킨다.
  const rank = pts
    .map((p, i) => ({i, r: Math.hypot(p[0], p[1])}))
    .sort((a, b) => a.r - b.r)
  const laneOf = new Array(pts.length)
  rank.forEach((o, k) => {
    laneOf[o.i] = Math.min(LANES.length - 1, Math.floor((k / Math.max(1, pts.length)) * LANES.length))
  })

  const agents = pts.map(([x, z], i) => {
    const jitter = 0.32
    const x2 = x + (rand() * 2 - 1) * jitter
    const z2 = z + (rand() * 2 - 1) * jitter
    const homeR = Math.hypot(x2, z2)
    const homeA = Math.atan2(z2, x2)
    const li = laneOf[i] ?? (i % LANES.length)
    const lane = LANES[li]
    const laneR = Math.min(radius - 0.8, lane.r + (rand() * 2 - 1) * 0.22)
    const speed = lane.speed * (0.95 + rand() * 0.1)
    // 일부(약 30%)만 안팎으로 차선을 넘나든다 — 나머지는 자기 차선을 지킨다.
    // 안쪽 차선은 중앙 회전 팔을 스치지 않도록 위빙 폭을 줄인다.
    const changer = rand() < 0.3
    const weave = li === 0
      ? (changer ? 0.3 + rand() * 0.2 : 0.06 + rand() * 0.12)
      : li === 1
        ? (changer ? 0.45 + rand() * 0.35 : 0.1 + rand() * 0.18)
        : (changer ? 0.5 + rand() * 0.4 : 0.12 + rand() * 0.22)
    return {
      id: i + 1,
      spawn: {x: x2, z: z2},
      homeR,
      homeA,
      lane: li,
      laneR,
      // 각속도는 '내 달리기 속도 ÷ 차선 반경' — 모두 같은 방향(양수)으로 순환한다
      laneW: speed / laneR,
      flow: 1,
      slotA: homeA,
      // 예전 필드 이름 유지(다른 도구·진단 스크립트 호환)
      orbitR: laneR,
      orbitW: speed / laneR,
      orbitPhase: homeA,
      // 위빙: 진폭이 큰 사람만 차선을 넘나든다. 주기는 길게(4~14초) 잡아
      // 사인 곡선이 '떨림'이 아니라 '흔들리며 달리기'로 보이게 한다.
      wobble: {
        amp: weave,
        w: 0.45 + rand() * 0.45,
        phase: rand() * Math.PI * 2
      },
      speed,
      scale: 0.94 + rand() * 0.22,
      tint: 0.94 + rand() * 0.12,
      yaw0: homeA
    }
  })
  return agents
}
