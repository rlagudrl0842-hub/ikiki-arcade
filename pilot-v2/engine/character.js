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
import {measure} from './assets.js'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const damp = (k, dt) => 1 - Math.exp(-k * dt)
const FPS = 30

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
      const action = this.mixer.clipAction(c)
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
    this.prevVy = 0
    this.hitCount = 0
    this._vaultCool = 0
    this._rollCool = 0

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
    physics.register({kind: 'character', character: this}, col)
    return body
  }

  // ── 상태 전환 ───────────────────────────────────────────────────────────
  setState(name, fade = 0.22, {timeScale = 1, restart = false} = {}) {
    const next = this.actions[name]
    if (!next) return
    if (this.state === name && !restart) {
      next.setEffectiveTimeScale(timeScale)
      return
    }
    const prev = this.actions[this.state]
    next.enabled = true
    next.setEffectiveTimeScale(timeScale)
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
    this.setState(this.speedNow > 0.7 ? 'run' : 'idle', fade)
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
    this._body.setLinvel({x: v.x, y: 4.2 * power, z: v.z}, true)
    this.phase = 'jump'
    this.setState('jump', 0.08, {timeScale: this.scale.jump ?? 1.7, restart: true})
    this.squashVel += 1.2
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

  celebrate() {
    this.celebrating = true
    this.phase = null
    this.setState('victory', 0.25, {timeScale: this.scale.victory ?? 1, restart: true})
  }

  update(dt, {time, obstacles = [], bounds = 15.4, paused = false, separation = null} = {}) {
    if (!this._body) return
    const body = this._body
    const a = this.agent
    const t = body.translation()
    const v = body.linvel()

    this._vaultCool = Math.max(0, this._vaultCool - dt)
    this._rollCool = Math.max(0, this._rollCool - dt)

    // ── 스턴 회복: 넘어져 있는 시간이 끝나면 일어나기 모션 ─────────────────
    if (this.stun > 0) {
      this.stun -= dt
      if (this.phase === 'fall' && this.stun <= this.getupTime) {
        this.phase = 'getup'
        this.setState('getup', 0.14, {timeScale: this.scale.getup ?? 2.6, restart: true})
      }
      if (this.stun <= 0) this.stun = 0
    }

    // ── 조향 ────────────────────────────────────────────────────────────
    const canSteer = !paused && this.stun <= 0 && !this.celebrating && this.phase !== 'fall' && this.phase !== 'getup'
    let desiredX = 0
    let desiredZ = 0
    if (canSteer) {
      const ang = a.orbitPhase + time * a.orbitW
      const wob = Math.sin(time * a.wobble.w + a.wobble.phase) * a.wobble.amp
      const r = clamp(a.orbitR + wob, 2.6, bounds - 0.8)
      const tx = Math.cos(ang) * r
      const tz = Math.sin(ang) * r
      let dx = tx - t.x
      let dz = tz - t.z
      const len = Math.hypot(dx, dz) || 1
      dx /= len
      dz /= len

      this._obstacleGap = Infinity
      for (const o of obstacles) {
        const ox = t.x - o.x
        const oz = t.z - o.z
        const d = Math.hypot(ox, oz)
        const range = (o.avoid ?? o.r ?? 1) + 1.5
        if (d < range && d > 0.001) {
          const push = (range - d) / range
          const nx = ox / d
          const nz = oz / d
          const side = nx * -dz + nz * dx >= 0 ? 1 : -1
          dx += (nx * 1.6 + -dz * side * 1.15) * push
          dz += (nz * 1.6 + dx * side * 1.15) * push
        }
        if (d < (this._obstacleGap ?? Infinity)) {
          this._obstacleGap = d
          this._nearObstacle = o
        }
      }

      if (separation) {
        dx += separation.x
        dz += separation.z
      }

      const rad = Math.hypot(t.x, t.z)
      if (rad > bounds - 1.2) {
        const k = (rad - (bounds - 1.2)) * 1.6
        dx -= (t.x / rad) * k
        dz -= (t.z / rad) * k
      }
      const l2 = Math.hypot(dx, dz) || 1
      desiredX = (dx / l2) * a.speed
      desiredZ = (dz / l2) * a.speed

      // 장애물을 정면으로 마주치면 실제 점프/넘기 모션으로 통과한다
      if (this.phase === null && this._vaultCool <= 0 && this._obstacleGap < 2.5 && this.speedNow > 2.2) {
        this._vaultCool = 3.4
        // 결정론적 선택(캡처 재현): id·time 기반
        const r = Math.abs(Math.sin(a.id * 12.9898 + Math.floor(time * 2) * 7.1)) % 1
        if (r < 0.55) this.vault()
        else this.jump(0.85)
      }
    }

    // ── 속도 제어 (가속 한계) ───────────────────────────────────────────
    if (this.stun <= 0 && this.phase !== 'vault' && this.phase !== 'roll') {
      const accel = this.celebrating ? 6 : 17
      const nx = v.x + clamp(desiredX - v.x, -accel * dt, accel * dt)
      const nz = v.z + clamp(desiredZ - v.z, -accel * dt, accel * dt)
      body.setLinvel({x: nx, y: v.y, z: nz}, true)
    }

    // ── 위치/회전 반영 ──────────────────────────────────────────────────
    this.group.position.set(t.x, t.y - (this.halfHeight + this.radius), t.z)

    const hv = Math.hypot(v.x, v.z)
    this.speedNow = hv
    if (hv > 0.25 && this.phase !== 'vault' && this.phase !== 'roll') {
      const target = Math.atan2(v.x, v.z)
      let diff = ((target - this.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI
      this.yaw += diff * damp(9, dt)
    }
    this.group.rotation.y = this.yaw + this.modelYaw

    // 선회 리(lean) — 아주 약하게만
    const leanTarget = clamp((v.x * Math.cos(this.yaw) - v.z * Math.sin(this.yaw)) * -0.03, -0.12, 0.12)
    this.lean += (leanTarget - this.lean) * damp(6, dt)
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
      this.setState(hv > 0.7 ? 'run' : 'idle', 0.25)
      if (this.state === 'run') this.actions.run.setEffectiveTimeScale(clamp(hv / 3.0, 0.8, 1.9))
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
