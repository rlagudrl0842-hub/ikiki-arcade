// pilot/engine/character.js — Meshy Pro 캐릭터 + 풀 모션 상태머신 (파일럿 v2)
//
// v1 은 Party Bloblings GLB 의 Idle/Run/Celebrate 3클립만 있어서 넘어짐/점프를
// '절차 회전(텀블)'로 흉내냈다. v2 는 Meshy Pro 로 새로 만든 매끄러운 젤리 캐릭터
// (스마트 토폴로지 2,000 사각폴리 + 2K 텍스처, 자동 리깅)에 Meshy 애니메이션
// 라이브러리 9클립을 한 GLB 로 병합해 넣었다:
//   Idle · Run_02 · Regular_Jump · Hit_Reaction · Fall_Down · Stand_Up1 ·
//   victory · Unarmed_Vault · Roll_Dodge
// 즉 '맞음 → 넘어짐 → 일어나기' 가 실제 모션 클립으로 이어지고,
// 장애물 앞에서는 실제 점프/패스 동작이 재생된다. 절차 회전 텀블은 삭제.
//
// 물리: Rapier 캡슐(회전 고정)의 위치를 그대로 따라가고, 이동은 '가속 한계를 둔
// 속도 제어'로 한다. 모션은 전부 뼈대 애니메이션이 담당한다.
import * as THREE from 'three'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'
import {measure} from './assets.js?v=20261216a'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const damp = (k, dt) => 1 - Math.exp(-k * dt)
const TAU = Math.PI * 2
// 각도 차이를 -π..π 로 접는다(슬롯 각도 추적용)
const wrapPi = (a) => a - TAU * Math.floor((a + Math.PI) / TAU)
const FPS = 30

// 루프 클립(Idle/Run) 이음매·루트 이동 보정 ─────────────────────────────────
// Meshy 클립에는 Hips(루트 본) 위치 트랙에 XZ 이동이 구워져 있고, 마지막 프레임이
// 첫 프레임과 정확히 일치하지 않는다. 그래서 루프가 되감길 때몸이 옆으로 튀고
// 제자리걸음처럼 보였다. 루트 본의 XZ 변화량만 지우고(평균 위치는 유지),
// 클립 마지막 구간을 첫 프레임 값으로 수렴시켜 되감기 순간을 끊김 없게 만든다.
function splitTrack(name) {
  const i = name.lastIndexOf('.')
  return i < 0 ? [name, ''] : [name.slice(0, i), name.slice(i + 1)]
}
const ROOT_BONE = /(^|[\/|])(Hips|Root|Armature)$/i

function makeLoopSeamless(clip) {
  // 클립은 36명이 함께 쓰므로(gltf.animations 공유) 한 번만 보정한다
  if (clip._loopFixed) return clip
  clip._loopFixed = true
  for (const track of clip.tracks) {
    const [node, prop] = splitTrack(track.name)
    const size = track.getValueSize()
    const n = track.times.length
    const v = track.values
    if (!n || !size || n < 2) continue

    // (1) 루트 본의 XZ 이동 성분 제거 — 제자리에서 도는 클립이므로 좌우/앞뒤 드리프트는
    //     군중 이동과 겹쳐 '옆으로 흔들리는 떨림'으로 보인다. 평균 위치는 유지해 모델이
    //     콜라이더에서 벗어나지 않게 한다.
    if (prop === 'position' && size === 3 && ROOT_BONE.test(node)) {
      let mx = 0
      let mz = 0
      for (let i = 0; i < n; i++) {
        mx += v[i * 3]
        mz += v[i * 3 + 2]
      }
      mx /= n
      mz /= n
      for (let i = 0; i < n; i++) {
        v[i * 3] = mx
        v[i * 3 + 2] = mz
      }
    }

    // (2) 이음매: Run_02 는 마지막 프레임이 첫 프레임과 다르다(다리 17°, 골반 0.42).
    //     그대로 두면 0.7초마다 되감기는 순간 포즈가 한번에 튄다('뚝뚝').
    //     차이를 클립 전체에 나누어 실으면 클립 구간별 동작·포즈는 그대로 두고 시작과 끝이
    //     정확히 맞아떨어진다(Idle 처럼 이미 맞는 클립은 건드리지 않는다).
    //     회전은 짧은 호(slerp)로, 위치는 성분별 선형으로 나눠 싣는다.
    if (size === 4) {
      const q0 = new THREE.Quaternion().fromArray(v, 0)
      const ql = new THREE.Quaternion().fromArray(v, (n - 1) * 4)
      if (Math.abs(q0.dot(ql)) > 0.999999) continue   // 이미 붙어 있음(Idle)
      // delta = first * last⁻¹ : last 를 first 로 되돌리는 회전
      const delta = ql.clone().invert().premultiply(q0).normalize()
      for (let i = 1; i < n; i++) {
        const qk = new THREE.Quaternion().fromArray(v, i * 4)
        qk.premultiply(new THREE.Quaternion().identity().slerp(delta, i / (n - 1)))
        qk.normalize().toArray(v, i * 4)
      }
      continue
    }

    const first = new Array(size)
    for (let k = 0; k < size; k++) first[k] = v[k]
    let diff = 0
    for (let k = 0; k < size; k++) {
      const dd = Math.abs(first[k] - v[(n - 1) * size + k])
      if (dd > diff) diff = dd
    }
    if (diff < 1e-3) continue
    const delta = new Array(size)   // 마지막 프레임 → 첫 프레임 차이
    for (let k = 0; k < size; k++) delta[k] = first[k] - v[(n - 1) * size + k]
    for (let i = 1; i < n; i++) {
      const w = i / (n - 1)
      for (let k = 0; k < size; k++) v[i * size + k] += delta[k] * w
    }
  }
  clip.resetDuration?.()
  return clip
}

// 클립 이름 → 상태 키 (Meshy GLB 이름 규칙)
const CLIP_KEYS = [
  [/idle/i, 'idle'],
  [/run/i, 'run'],
  [/jump/i, 'jump'],
  [/hit/i, 'hit'],
  [/fall/i, 'fall'],
  [/stand_?up|get_?up/i, 'getup'],
  [/victory|celebrat/i, 'victory'],
  [/vault/i, 'vault'],
  [/roll|dodge/i, 'roll']
]

// 한 번만 재생하는 클립(끝나면 로코모션으로 복귀)
const ONESHOT = new Set(['jump', 'hit', 'fall', 'getup', 'victory', 'vault', 'roll'])

// 원본 클립은 길다(넘어짐 4.7s, 일어나기 8.3s). 실제 동작 구간만 잘라 쓴다.
//  · Fall_Down  : 뒤로 날아가 바닥에 떨어지는 구간(1.2s~4.62s). 끝 프레임이 '누운 자세'.
//  · Stand_Up1  : 누운 자세에서 일어나 서는 구간(3.8s~7.4s).
const WINDOW = {
  fall: [1.2, 4.62],
  getup: [3.8, 7.4]
}
// 연출 길이(초) — 클립 원본 길이에 맞춰 timeScale 을 자동 계산한다
const TARGET = {hit: 0.45, fall: 1.3, hold: 0.5, getup: 1.25, victory: 3.2, jump: 1.1, vault: 0.72, roll: 1.45}

export class BlobCharacter {
  constructor({gltf, agent, radius = 0.42, halfHeight = 0.22, modelYaw = 0}) {
    this.agent = agent
    this.radius = radius
    this.halfHeight = halfHeight
    this.modelYaw = modelYaw
    this.name = agent.name || `참가자 ${agent.id}`

    const tint = agent.tintColor
      ? new THREE.Color(agent.tintColor[0], agent.tintColor[1], agent.tintColor[2])
      : new THREE.Color(agent.tint ?? 1, agent.tint ?? 1, agent.tint ?? 1)
    this.model = cloneWithTint(gltf.scene, tint)
    this.group = new THREE.Group()
    this.group.add(this.model)
    this.group.scale.setScalar(agent.scale ?? 1)

    // 모델 원점을 발밑에 맞춘다
    const m = measure(this.model)
    this.baseY = -m.box.min.y
    this.model.position.y = this.baseY

    this.mixer = new THREE.AnimationMixer(this.model)
    this.actions = {}
    this.clips = {}
    for (const clip of gltf.animations) {
      const hit = CLIP_KEYS.find(([re]) => re.test(clip.name))
      if (!hit) continue
      const key = hit[1]
      let c = clip
      if (WINDOW[key]) {
        const [s, e] = WINDOW[key]
        c = THREE.AnimationUtils.subclip(clip, `${key}_clip`, Math.round(s * FPS), Math.round(e * FPS), FPS)
      }
      const action = this.mixer.clipAction(ONESHOT.has(key) ? c : makeLoopSeamless(c))
      if (ONESHOT.has(key)) {
        action.setLoop(THREE.LoopOnce, 1)
        action.clampWhenFinished = key === 'fall'   // 넘어진 자세 유지
      } else {
        action.setLoop(THREE.LoopRepeat, Infinity)
      }
      action._key = key
      this.actions[key] = action
      this.clips[key] = c
    }

    // 넘어짐/일어나기 길이로 스턴 시간과 재생 속도를 정한다
    const durOf = (k) => (this.clips[k]?.duration ?? 1)
    this.scale = {}
    for (const k of Object.keys(TARGET)) {
      if (this.clips[k]) this.scale[k] = durOf(k) / TARGET[k]
    }
    this.hitTime = TARGET.hit
    this.fallTime = TARGET.fall
    this.getupTime = TARGET.getup

    this.state = null
    this.phase = null          // null | 'hit' | 'fall' | 'getup' | 'jump' | 'vault' | 'roll'
    this.stun = 0
    this.down = false
    this.celebrating = false
    this.squash = 0
    this.squashVel = 0
    this.lean = 0
    this.yaw = agent.yaw0 ?? 0
    this.speedNow = 0
    this.slowT = 0              // 목표 속도가 거의 0 인 시간 — 0.3초 이상일 때만 idle
    this.blockedT = 0           // 장애물에 막혀 제자리걸음한 시간(탈출 판단용)
    this.escapeT = 0            // 탈출 조향 유지 시간(히스테리시스)
    // 차선 슬롯 각도 — 차선 각속도로 계속 흘러간다(내가 설 자리)
    this.slotA = agent.slotA ?? agent.orbitPhase ?? 0
    this.smoothVx = 0           // 부드럽게 감쇠된 이동 속도(조향·자세 계산용)
    this.smoothVz = 0
    this.runRate = 1           // 달리기 클립 재생속도(부드럽게 따라간다)
    this.prevVy = 0
    this.hitCount = 0
    this._vaultCool = 0
    this._rollCool = 0

    // 위치 보간/스무딩 상태
    this.pos = {x: agent.spawn.x, y: 0, z: agent.spawn.z}   // 물리 원본(조향·분리 계산용)
    this.renderPos = new THREE.Vector3()                   // 보간+댐핑된 표시 위치
    this._renderInit = false
    this._physics = null
    this._rec = null

    // 조향 안정화 상태 — 군중 밀집·장애물 앞에서 진동하지 않도록
    this.sepX = 0
    this.sepZ = 0
    this._sides = new Map()    // 장애물별로 돌아갈 쪽(좌/우)을 기억
    this._obstacleGap = Infinity
    this._nearObstacle = null

    this.mixer.addEventListener('finished', (e) => this._finished(e.action))

    this._tmpV = new THREE.Vector3()
    this._body = null

    this.setState('run', 0)
  }

  attachPhysics(physics) {
    const a = this.agent
    const {body, col} = physics.makeCharacter({
      pos: {x: a.spawn.x, y: this.halfHeight + this.radius, z: a.spawn.z},
      radius: this.radius,
      halfHeight: this.halfHeight
    })
    this._body = body
    this.body = body
    this._physics = physics
    this._rec = physics.trackBody(body)   // 렌더 보간용 prev/curr 기록
    physics.register({kind: 'character', character: this}, col)
    const p = body.translation()
    this.pos.x = p.x
    this.pos.y = p.y
    this.pos.z = p.z
    this.renderPos.set(p.x, p.y - (this.halfHeight + this.radius), p.z)
    this._renderInit = true
    return body
  }

  // 경기장 밖으로 밀려나 되돌릴 때처럼 위치를 순간이동시키면
  // 보간 기록도 그 자리로 맞춰 캐릭터가 미끄러져 지나가지 않게 한다.
  teleportSnap() {
    if (this._physics && this._rec) this._physics.snapBody(this._rec)
    const p = this._body?.translation()
    if (p) {
      this.pos.x = p.x
      this.pos.y = p.y
      this.pos.z = p.z
      this.renderPos.set(p.x, p.y - (this.halfHeight + this.radius), p.z)
      this.sepX = 0
      this.sepZ = 0
    }
  }

  // ── 상태 전환 ───────────────────────────────────────────────────────────
  setState(name, fade = 0.22, {timeScale = null, restart = false} = {}) {
    const next = this.actions[name]
    if (!next) return
    if (this.state === name && !restart) {
      if (timeScale != null) next.setEffectiveTimeScale(timeScale)
      return
    }
    const prev = this.actions[this.state]
    next.enabled = true
    next.setEffectiveTimeScale(timeScale ?? 1)
    next.setEffectiveWeight(1)
    if (restart || ONESHOT.has(name)) next.reset()
    next.play()
    if (prev && prev !== next && fade > 0) prev.crossFadeTo(next, fade, false)
    else if (prev && prev !== next) prev.stop()
    this.state = name
  }

  _finished(action) {
    const key = action._key
    if (key === 'hit') {
      // 휘청(짧은 히트)은 넘어지지 않고 바로 달리기로 복귀한다
      if (this.phase === 'stumble') {
        this.phase = null
        this.stun = Math.min(this.stun, 0.08)
        this._locomote(0.16)
        return
      }
      // 맞음 → 넘어짐(바닥에 눕는 자세로 고정)
      this.phase = 'fall'
      this.setState('fall', 0.1, {timeScale: this.scale.fall ?? 2.5, restart: true})
    } else if (key === 'getup') {
      this.phase = null
      this.down = false
      this._locomote(0.18)
    } else if (key === 'jump' || key === 'vault' || key === 'roll') {
      if (this.phase === key) {
        this.phase = null
        this._locomote(0.2)
      }
    } else if (key === 'victory') {
      this.celebrating = false
      this._locomote(0.25)
    }
  }

  _locomote(fade = 0.2) {
    if (this.celebrating) return this.setState('victory', fade, {restart: true})
    // 목표가 있으면 곧바로 run. 정지 판정은 '0.15m/s 미만이 0.3초 이상'일 때만.
    this.setState(this.slowT >= 0.3 ? 'idle' : 'run', fade)
  }

  // 장애물에 맞음 — 물리 임펄스 + 실제 피격/넘어짐 모션
  knock(dir, strength = 1, {up = 0.45, source = null} = {}) {
    if (!this._body) return
    const b = this._body
    const v = b.linvel()
    const k = 2.2 + strength * 2.6
    b.setLinvel({
      x: v.x + dir.x * k,
      y: Math.max(v.y, up * (3.4 + strength * 2.2)),
      z: v.z + dir.z * k
    }, true)
    this.stun = this.hitTime + this.fallTime + TARGET.hold + this.getupTime
    this.down = true
    this.celebrating = false
    this.phase = 'hit'
    this.hitCount++
    this.squashVel -= 1.4
    this.setState('hit', 0.05, {timeScale: this.scale.hit ?? 2.9, restart: true})
  }

  jump(power = 1) {
    if (!this._body) return
    const v = this._body.linvel()
    this._body.setLinvel({x: v.x, y: 4.7 * power, z: v.z}, true)
    this.phase = 'jump'
    this.setState('jump', 0.08, {timeScale: this.scale.jump ?? 1.7, restart: true})
    this.squashVel += 1.2
  }

  // 짧은 휘청 — 넘어지지 않고 속도만 잃는다(허들·장애물 스침).
  // 달리기 경주에서 3.5초 넘어짐은 너무 길어서, 히트 모션만 짧게 쓰고 바로 달린다.
  stumble(dir = {x: 0, z: 0}, strength = 1) {
    if (!this._body || this.stun > 0 || this.down) return
    const b = this._body
    const v = b.linvel()
    const k = 1.2 + strength * 1.1
    b.setLinvel({
      x: v.x + dir.x * k,
      y: Math.max(v.y, 1.1 + strength * 0.5),
      z: v.z + dir.z * k
    }, true)
    this.stun = 0.55
    this.phase = 'stumble'
    this.squashVel -= 1.1
    this.setState('hit', 0.05, {timeScale: this.scale.hit ?? 2.9, restart: true})
  }

  // 장애물 앞 — 실제 뛰어넘기 모션
  vault() {
    if (this.phase || this.stun > 0) return
    this.phase = 'vault'
    this.setState('vault', 0.08, {timeScale: this.scale.vault ?? 1.15, restart: true})
  }

  // 위기 회피 — 구르기
  roll() {
    if (this.phase || this.stun > 0) return
    this.phase = 'roll'
    this.setState('roll', 0.08, {timeScale: this.scale.roll ?? 1.25, restart: true})
  }

  celebrate({loop = true} = {}) {
    this.celebrating = true
    this.phase = null
    const a = this.actions.victory
    if (a) a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
    this.setState('victory', 0.25, {timeScale: this.scale.victory ?? 1, restart: true})
  }

  update(dt, {time, obstacles = [], bounds = 15.4, paused = false, separation = null, desired = null} = {}) {
    if (!this._body) return
    const body = this._body
    const a = this.agent
    const t = body.translation()
    const v = body.linvel()
    this.pos.x = t.x
    this.pos.y = t.y
    this.pos.z = t.z

    this._vaultCool = Math.max(0, this._vaultCool - dt)
    this._rollCool = Math.max(0, this._rollCool - dt)

    // ── 스턴 회복: 넘어져 있는 시간이 끝나면 일어나기 모션 ─────────────────
    // ※ 스턴이 0 이 돼도 'fall' 자세에 머무는 경우가 있었다(경기장 밖 복귀 등으로
    //   stun 이 0.05 로 깎인 뒤 hit 클립이 끝나 fall 로 넘어가면, stun>0 조건에
    //   걸리지 않아 영영 누워 있었다). 회복 판정을 stun 조건 밖으로 꺼낸다.
    if (this.stun > 0) {
      this.slowT = 0
      this.stun = Math.max(0, this.stun - dt)
    }
    if (this.phase === 'fall' && this.stun <= this.getupTime) {
      this.phase = 'getup'
      this.slowT = 0
      this.setState('getup', 0.14, {timeScale: this.scale.getup ?? 2.6, restart: true})
    }

    // ── 조향: 같은 방향으로 흐르는 차선 순환 ───────────────────────────
    // 예전엔 '무작위 위상의 원 위의 점'을 쫓는 방식이라 사람마다 회전 부호가 달랐고,
    // 좁은 반경에서 정면으로 마주쳐 제자리 비빔·방향 전환이 연속 발생했다.
    // 지금은 (1) 모두 같은 방향(반시계) (2) 자기 차선 반경 유지 (3) 자기 슬롯 각도 유지
    // 세 가지를 접선+반경 성분으로 직접 제어한다. 마주 볼 일도, 멈출 일도 없다.
    const canSteer = !paused && this.stun <= 0 && !this.celebrating && this.phase !== 'fall' && this.phase !== 'getup'
    const sBase = a.speed
    let desiredX = 0
    let desiredZ = 0
    if (canSteer && a.course === 'track') {
      // ── 트랙(직선) 모드 — 게임이 준 목표 속도를 그대로 쓴다 ─────────────
      // 원형 차선 조향(아래)은 70종 아레나용이고, 달리기 경주는 게임이 계산한
      // '앞으로 가는 속도 + 내 차선으로 붙는 옆 속도'를 받는다.
      desiredX = desired?.x ?? 0
      desiredZ = desired?.z ?? 0
      // 이웃과 겹치면 부드럽게 비켜난다(캐릭터끼리 Rapier 충돌은 꺼져 있음)
      if (separation) {
        const k = damp(16, dt)
        this.sepX += (separation.x - this.sepX) * k
        this.sepZ += (separation.z - this.sepZ) * k
        desiredX += clamp(this.sepX, -2.4, 2.4)
        desiredZ += clamp(this.sepZ, -1.2, 1.2)
      } else {
        this.sepX = 0
        this.sepZ = 0
      }
    } else if (canSteer) {
      const rad0 = Math.hypot(t.x, t.z) || 0.001
      const theta = Math.atan2(t.z, t.x)
      const outX = t.x / rad0          // 바깥쪽 단위벡터
      const outZ = t.z / rad0
      const flow = a.flow ?? 1
      const tanX = -outZ * flow        // 접선(흐름) 단위벡터
      const tanZ = outX * flow

      // 내 자리(슬롯)는 차선 각속도로 흘러간다. 스턴 중에는 멈춰 있어서
      // 넘어졌다 일어나면 제자리로 돌아간다(군중이 지나가도 슬롯은 그대로).
      this.slotA = wrapPi(this.slotA + (a.laneW ?? a.orbitW ?? 0) * dt)
      const dAng = wrapPi(this.slotA - theta)
      // 접선 속도: 자리에 있으면 기본 속도, 뒤처지면 가속 / 앞서면 감속
      const vT = sBase + clamp(dAng * 2.6, -sBase * 0.55, 2.8)

      // 차선 반경 유지 + 개인 위빙(일부는 안팎 차선 변경)
      const wob = Math.sin(time * a.wobble.w + a.wobble.phase) * a.wobble.amp
      const laneR = clamp((a.laneR ?? a.orbitR ?? 6) + wob, 2.8, bounds - 0.6)
      const vR = clamp((laneR - rad0) * 1.8, -2.8, 2.8)

      let vx = tanX * vT + outX * vR
      let vz = tanZ * vT + outZ * vR

      // ── 장애물 회피 ─────────────────────────────────────────────────
      // 매 프레임 초기화한다 — 예전엔 마지막으로 스친 장애물이 남아,
      // 막힘 탈출이 '멀리 있는 장애물'을 기준으로 방향을 잡아 좌우로 진동했다.
      this._obstacleGap = Infinity
      this._nearObstacle = null
      for (const o of obstacles) {
        const ox = t.x - o.x
        const oz = t.z - o.z
        const d = Math.hypot(ox, oz)
        const range = (o.avoid ?? o.r ?? 1) + 1.0
        if (d < range && d > 0.001) {
          const push = (range - d) / range
          const nx = ox / d
          const nz = oz / d
          // 옆으로 돌아갈 쪽(접선 방향)의 부호를 장애물별로 기억한다.
          // 매 프레임 부호를 다시 계산하면 장애물 정면에서 좌우로 뒤집히며 제자리 진동한다.
          const vl = Math.hypot(vx, vz) || 1
          const dotT = (vx / vl) * nz - (vz / vl) * nx
          let sgn = this._sides.get(o) ?? 1
          if (dotT > 0.15) sgn = 1
          else if (dotT < -0.15) sgn = -1
          this._sides.set(o, sgn)
          // 바깥으로 밀어내는 성분을 줄이고 옆으로 도는(접선) 성분을 키운다 —
          // 차선 위에서 장애물을 만나면 벽 쪽으로 밀려 정지하지 않고 옆으로 비켜서게.
          const k = push * 2.4
          vx += (nx * 0.9 - nz * sgn * 1.5) * k
          vz += (nz * 0.9 + nx * sgn * 1.5) * k
        }
        if (d < (this._obstacleGap ?? Infinity)) {
          this._obstacleGap = d
          this._nearObstacle = o
        }
      }

      // ── 이웃 분리 ───────────────────────────────────────────────────
      // 캐릭터끼리 Rapier 충돌을 껐으므로 간격은 이 조향 힘이 전담한다.
      // 1차 저역통과를 거쳐 부드럽게 더한다(직접 더하면 밀집 구역에서 좌우로 떨린다).
      if (separation) {
        const k = damp(16, dt)
        this.sepX += (separation.x - this.sepX) * k
        this.sepZ += (separation.z - this.sepZ) * k
        vx += clamp(this.sepX, -2.2, 2.2)
        vz += clamp(this.sepZ, -2.2, 2.2)
      } else {
        this.sepX = 0
        this.sepZ = 0
      }

      // 경기장 밖으로 나가려 하면 안쪽으로 민다
      if (rad0 > bounds - 1.2) {
        const k = (rad0 - (bounds - 1.2)) * 2.4
        vx -= outX * k
        vz -= outZ * k
      }

      // ── 막힘 탈출 ───────────────────────────────────────────────────
      // 차선 유지 힘과 장애물이 팽팽해지면(벽에 대고 제자리걸음) 차선을 포기하고
      // 장애물을 돌아 나간다. 판정에 반드시 히스테리시스를 둔다 —
      // 예전엔 거리 경계(3.0m)에서 매 프레임 조건이 켜졌다 꺼져 방향이 반대로
      // 뒤집혔고, 그 진동 때문에 한 발짝도 못 나아갔다(실측으로 확인).
      const wantV = Math.hypot(vx, vz)
      if (wantV > 1.0 && this.speedNow < Math.max(0.9, wantV * 0.45)) {
        this.blockedT = Math.min(1.5, this.blockedT + dt)
      } else {
        this.blockedT = Math.max(0, this.blockedT - dt * 3)
      }
      if (this.blockedT > 0.35 && this.escapeT <= 0 && this._nearObstacle && this._obstacleGap < 2.8) {
        this.escapeT = 0.7
        this._escapeSgn = this._sides.get(this._nearObstacle) ?? 1
      }
      if (this.escapeT > 0) {
        this.escapeT = Math.max(0, this.escapeT - dt)
        const o = this._nearObstacle
        if (o) {
          const ox = t.x - o.x
          const oz = t.z - o.z
          const d = Math.hypot(ox, oz) || 1
          const nx = ox / d
          const nz = oz / d
          const sgn = this._escapeSgn ?? 1
          // 장애물에서 비켜나며(바깥) 옆으로 돌고, 동시에 무대 안쪽으로도 향한다
          // (코너에 갇히지 않게 — 차선 쪽 성분 0.5)
          vx = (nx * 0.8 - nz * sgn * 0.7 - outX * 0.5) * sBase
          vz = (nz * 0.8 + nx * sgn * 0.7 - outZ * 0.5) * sBase
        }
      }

      // 속도 상한 — 따라잡기 가속까지 허용하되 폭주하지 않게
      const vmax = sBase + 3.0
      const vm = Math.hypot(vx, vz)
      if (vm > vmax) {
        vx = (vx / vm) * vmax
        vz = (vz / vm) * vmax
      }
      desiredX = vx
      desiredZ = vz

      // 장애물을 정면으로 마주치면 실제 점프/넘기 모션으로 통과한다
      // (너무 자주 걸리면 멈칫거리므로 거리·속도 조건과 쿨다운을 보수적으로)
      if (this.phase === null && this._vaultCool <= 0 && this._obstacleGap < 2.0 && this.speedNow > 2.7) {
        this._vaultCool = 5.5
        // 결정론적 선택(캡처 재현): id·time 기반
        const r = Math.abs(Math.sin(a.id * 12.9898 + Math.floor(time * 2) * 7.1)) % 1
        if (r < 0.55) this.vault()
        else this.jump(0.85)
      }
    }

    // ── 속도 제어 (가속 한계) ───────────────────────────────────────────
    // vault/roll 중에도 속도 제어를 계속한다 — 예전엔 이 구간에서 조향·가속이 끊겨
    // 장애물 앞에서 제자리로 멈칫거렸다.
    if (this.stun <= 0) {
      const accel = this.phase === 'vault' || this.phase === 'roll' ? 9 : this.celebrating ? 6 : 17
      const nx = v.x + clamp(desiredX - v.x, -accel * dt, accel * dt)
      const nz = v.z + clamp(desiredZ - v.z, -accel * dt, accel * dt)
      body.setLinvel({x: nx, y: v.y, z: nz}, true)
    }

    // 부드러운 이동 속도 — 물리 속도는 36명이 서로 밀고 부딪히며 매 스텝 튄다.
    // 자세(회전·기울기)·모션 속도를 이 값으로 계산해야 몸이 떨지 않는다.
    const kS = damp(8, dt)
    this.smoothVx += (v.x - this.smoothVx) * kS
    this.smoothVz += (v.z - this.smoothVz) * kS
    const svx = this.smoothVx
    const svz = this.smoothVz
    const sv = Math.hypot(svx, svz)

    // ── 위치/회전 반영 ──────────────────────────────────────────────────
    // 물리 스텝 사이를 alpha 로 보간하고, 그 위에 가벼운 1차 저역통과(댐핑)를 걸어
    // 캡슐 미세 충돌 떨림(부들부들)을 화면에서 지운다.
    let rx = t.x
    let ry = t.y
    let rz = t.z
    if (this._physics && this._rec) {
      const al = this._physics.alpha
      const pr = this._rec.prev
      const cu = this._rec.curr
      rx = pr.x + (cu.x - pr.x) * al
      ry = pr.y + (cu.y - pr.y) * al
      rz = pr.z + (cu.z - pr.z) * al
    }
    ry -= this.halfHeight + this.radius
    const rp = this.renderPos
    if (!this._renderInit) {
      rp.set(rx, ry, rz)
      this._renderInit = true
    } else {
      const ddx = rx - rp.x
      const ddy = ry - rp.y
      const ddz = rz - rp.z
      if (ddx * ddx + ddy * ddy + ddz * ddz > 2.25) {
        rp.set(rx, ry, rz)               // 1.5m 이상 점프(순간이동)는 그대로 따라간다
      } else {
        const f = damp(22, dt)           // 고주파 떨림을 걸러내는 부드러운 추종(요청치)
        rp.x += ddx * f
        rp.y += ddy * f
        rp.z += ddz * f
      }
    }
    this.group.position.copy(rp)

    const hv = Math.hypot(v.x, v.z)
    this.speedNow = hv
    // '제자리 판정' — 0.15m/s 미만이 0.3초 이상 이어질 때만 정지로 본다.
    // (예전 0.4/0.9 두 문턱 히스테리시스는 밀집 구역에서 속도가 흔들리면
    //  run↔idle 를 계속 뒤집어 모션이 부들부들 떨렸다)
    if (hv < 0.15) this.slowT += dt
    else this.slowT = 0
    // 방향은 '튀는 물리 속도'가 아니라 감쇠된 속도로 정한다(고개·몸통 좌우 떨림 제거).
    // vault/roll 중에도 회전을 허용해 장애물을 돌아가며 넘는다.
    if (sv > 0.25) {
      const target = Math.atan2(svx, svz)
      let diff = ((target - this.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI
      this.yaw += diff * damp(7, dt)
    }
    this.group.rotation.y = this.yaw + this.modelYaw

    // 선회 리(lean) — 아주 약하게만, 역시 감쇠된 속도 기준
    const leanTarget = clamp((svx * Math.cos(this.yaw) - svz * Math.sin(this.yaw)) * -0.03, -0.12, 0.12)
    this.lean += (leanTarget - this.lean) * damp(5, dt)
    this.model.rotation.z = this.lean

    // ── 젤리 스쿼시(착지 반동만 남긴다) ─────────────────────────────────
    const vy = v.y
    this.squashVel += (-this.squash * 46 - this.squashVel * 9) * dt
    this.squash += this.squashVel * dt
    const sq = clamp(this.squash, -0.16, 0.20)
    this.model.scale.set(1 - sq * 0.45, 1 + sq, 1 - sq * 0.45)
    if (this.prevVy < -4.0 && vy > -0.4) this.squashVel -= Math.min(1.8, -this.prevVy * 0.16)
    this.prevVy = vy

    // ── 애니메이션 ──────────────────────────────────────────────────────
    if (this.phase === null && !this.celebrating && this.stun <= 0) {
      // 목표 이동 중이면 항상 run — 제자리에서 실제로 서 있을 때만(0.3초) idle
      const next = this.slowT >= 0.3 ? 'idle' : 'run'
      if (next !== this.state) this.setState(next, 0.18)
      if (this.state === 'run') {
        // 재생속도도 감쇠된 속도에서 — 물리 속도가 튀면 다리 떨림으로 보인다
        const want = clamp(sv / 3.0, 0.8, 1.9)
        this.runRate += (want - this.runRate) * damp(4, dt)
        this.actions.run.setEffectiveTimeScale(this.runRate)
      }
    }
    this.mixer.update(dt)
  }
}

function cloneWithTint(scene, tint) {
  const copy = SkeletonUtils.clone(scene)
  copy.traverse((o) => {
    if (!o.isMesh) return
    o.castShadow = true
    o.receiveShadow = true
    if (o.isSkinnedMesh) o.frustumCulled = false
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    const out = mats.map((m) => {
      if (!m) return m
      const mat = m.clone()
      if (mat.color) mat.color.multiply(tint)
      mat.envMapIntensity = 1.0
      mat.roughness = Math.max(0.32, (mat.roughness ?? 0.6) * 0.85)
      return mat
    })
    o.material = Array.isArray(o.material) ? out : out[0]
  })
  return copy
}
