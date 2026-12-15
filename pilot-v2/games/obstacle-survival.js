// pilot/games/obstacle-survival.js — 대표 1종: 장애물 서바이벌
//
// 이동·충돌·회피가 가장 잘 드러나는 종목을 골랐다(조사 문서 0단계 권고).
//   · 36명 군중이 Poisson-disc 로 흩어져 각자 다른 궤도로 달린다
//   · 회전 통나무 · 진자 해머 · 푸셔가 실제로 캐릭터를 후려친다(Rapier kinematic)
//   · 맞으면 Rapier 임펄스로 날아가 구르고, 1초 뒤 벌떡 일어나 다시 달린다
//   · 카메라는 5개 샷(원경·군중 추적·통나무·해머·피날레)을 15초 주기로 오간다
import * as THREE from 'three'
import {buildCrowd, mulberry32} from '../engine/crowd.js'
import {BlobCharacter} from '../engine/character.js'

// v2 — Meshy Pro 로 새로 만든 매끄러운 젤리 캐릭터 4종(각 9개 모션 클립 병합 GLB).
// 색조(tint)만 바꿔 36명을 6가지 파스텔 베리에이션으로 나눈다.
const CHAR_DIR = './models/v2/'
const MODELS = ['a', 'b', 'c', 'd'].map((k) => CHAR_DIR + k + '-anim.glb')
const TINTS = [
  [1.0, 1.0, 1.0],
  [1.0, 0.93, 0.95],
  [0.92, 0.97, 1.05],
  [1.04, 1.0, 0.9],
  [0.95, 0.92, 1.04],
  [0.9, 1.03, 0.97]
]

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

export class ObstacleSurvival {
  constructor({lib, scene, physics, fx, sfx, rig, hud, seed = 20261224}) {
    this.lib = lib
    this.scene = scene
    this.physics = physics
    this.fx = fx
    this.sfx = sfx
    this.rig = rig
    this.hud = hud
    this.rand = mulberry32(seed)
    this.time = 0
    this.characters = []
    this.hitstop = 0
    this.hits = 0
    this.celebrateAt = 0
    this.shotIndex = -1
    this.focus = new THREE.Vector3(0, 1.0, 0)
    this._v = new THREE.Vector3()
    this._camPos = new THREE.Vector3()
    this._look = new THREE.Vector3()
    this._hitCool = new Map()
    this.roundLength = 60
  }

  async init({count = 36, radius = 10.5, minDist = 1.6} = {}) {
    this.count = count
    this.stage = this.stageRef
    const obstacles = this.stageRef?.avoid || []
    const agents = buildCrowd({
      count,
      radius,
      minDist,
      rand: this.rand,
      reject: (x, z) => obstacles.some((o) => Math.hypot(x - o.x, z - o.z) < (o.r ?? 1.5) + 0.9)
    })

    const models = await Promise.all(MODELS.map((n) => this.lib.gltf(n)))
    for (let i = 0; i < agents.length; i++) {
      const g = models[i % models.length]
      const agent = {...agents[i], name: `참가자 ${i + 1}`, tintColor: TINTS[(i * 5 + Math.floor(i / 4)) % TINTS.length]}
      const c = new BlobCharacter({gltf: g, agent, modelYaw: 0, radius: 0.40, halfHeight: 0.24})
      c.attachPhysics(this.physics)
      this.scene.add(c.group)
      this.characters.push(c)
    }
    // 시작 직후 살짝 흩어지도록 첫 0.4초는 물리에 맡긴다
    this.ready = true
    return this
  }

  setStage(stage) {
    this.stageRef = stage
  }

  // ── 충돌 ────────────────────────────────────────────────────────────────
  onCollision(a, b) {
    if (!a || !b) return
    const pair = a.character ? [a.character, b] : b.character ? [b.character, a] : null
    if (!pair) return
    const [char, other] = pair
    if (other.kind === 'character') {
      const otherC = other.character
      if (otherC && this.rand() < 0.08 && char.speedNow > 2.4) {
        this.sfx.play('boing_0' + (1 + Math.floor(this.rand() * 3)), {rate: 1.1 + this.rand() * 0.3, volume: 0.18, pan: clamp(char.group.position.x / 18, -1, 1)})
      }
      return
    }
    if (other.kind !== 'obstacle') return

    // 같은 장애물에 연속으로 맞지 않게 쿨다운
    const key = char.agent.id + ':' + other.name + ':' + Math.round(other.x * 2) + ':' + Math.round(other.z * 2)
    const now = this.time
    const last = this._hitCool.get(key) ?? -99
    if (now - last < 0.55) return
    this._hitCool.set(key, now)

    const p = char.group.position
    let dx = p.x - other.x
    let dz = p.z - other.z
    const len = Math.hypot(dx, dz) || 1
    dx /= len
    dz /= len
    if (other.name === 'spinner-arm') {
      // 회전 팔: 접선 방향으로 후려친다
      const tx = -dz * other.sign
      const tz = dx * other.sign
      dx = tx * 0.85 + dx * 0.35
      dz = tz * 0.85 + dz * 0.35
    } else if (other.name === 'pusher') {
      dx = other.vx
      dz = 0
    } else if (other.name === 'hammer') {
      dx = dx * 0.9
      dz = dz * 0.9
    }
    this._impact(char, {x: dx, z: dz}, other.push ?? 1, other.name)
  }

  _impact(char, dir, strength, source) {
    if (char.stun > 0.2) return
    char.knock(dir, strength, {source})
    const p = char.group.position
    const pan = clamp(p.x / 16, -1, 1)
    this.fx.burst({x: p.x, y: 0.9, z: p.z}, {
      count: 10 + Math.round(strength * 6),
      color: source === 'hammer' ? 0xfff0c0 : 0xffcf7a,
      speed: 4.5 + strength * 2,
      up: 3.2 + strength,
      size: 0.09,
      life: 0.75
    })
    this.fx.ring({x: p.x, y: 0.05, z: p.z}, {scale: 2.2 + strength * 1.2, life: 0.45})
    this.fx.dust({x: p.x, y: 0.1, z: p.z}, {scale: 2.0 + strength})
    this.sfx.impact(strength, pan)
    this.rig.addTrauma(0.20 + strength * 0.14)
    this.hitstop = Math.max(this.hitstop, 0.055 + strength * 0.02)
    this.hits++
    this.lastHit = {t: this.time, source, strength}
    if (this.hud && this.rand() < 0.28) {
      const label = source === 'hammer' ? '렉킹볼 강타' : '회전 팔 강타'
      const verbs = ['나가떨어짐', '데굴데굴', '공중제비', '벌러덩']
      this.hud.message(`${label}! ${char.name} ${verbs[Math.floor(this.rand() * verbs.length)]}`)
    }
  }

  faceCamera() {
    const c = this.rig.camera
    const dir = c.getWorldDirection(new THREE.Vector3())
    for (const ch of this.characters) {
      // 정면에서 보이도록 모델 yaw 보정(모델이 -Z 를 바라보는 경우 Math.PI)
      void dir
    }
  }

  // ── 카메라 연출 (15초 주기 5샷) ─────────────────────────────────────────
  _directCamera() {
    const t = this.time % 15
    const idx = Math.min(4, Math.floor(t / 3))
    const local = t - idx * 3
    if (idx !== this.shotIndex) {
      this.shotIndex = idx
      this._snap = true
    }
    const delta = this._snap ? true : false
    this._snap = false

    const pos = this._camPos
    const look = this._look
    let fov = 42
    let posLag = 5
    let lookLag = 7

    if (idx === 0) {
      // 원경 — 군중이 겹치지 않고 흩어진 모습
      const a = 0.62 + local * 0.075
      const r = 20.5 - local * 1.1
      pos.set(Math.sin(a) * r, 5.0 + local * 0.35, Math.cos(a) * r)
      look.set(0, 2.3, 0)
      fov = 42
    } else if (idx === 1) {
      // 군중 속 낮은 추적 — 캐릭터가 실제로 달리고 부딪히는 높이
      const hero = this.characters[6]
      const hp = hero.group.position
      const yaw = hero.yaw
      const fx = Math.sin(yaw)
      const fz = Math.cos(yaw)
      // 카메라가 펜스 밖으로 나가지 않게 안쪽으로 당긴다
      const cx = hp.x - fx * 4.6 - fz * 1.6
      const cz = hp.z - fz * 4.6 + fx * 1.6
      const rad = Math.hypot(cx, cz)
      const k = rad > 10.6 ? 10.6 / rad : 1
      pos.set(cx * k, 2.35, cz * k)
      look.set(hp.x + fx * 3.4, 0.95, hp.z + fz * 3.4)
      fov = 47
      posLag = 3.2
      lookLag = 5
    } else if (idx === 2) {
      // 중앙 회전 팔 클로즈업
      const a = 2.25 + local * 0.14
      pos.set(Math.sin(a) * 9.6, 2.45 + local * 0.12, Math.cos(a) * 9.6)
      look.set(0, 1.15, 0)
      fov = 44
      posLag = 2.6
    } else if (idx === 3) {
      // 렉킹볼 — 군중 사이를 쓸고 지나가는 큰 쇠공을 낮게 따라가는 앵글
      pos.set(-2.0 + local * 0.4, 2.8 + local * 0.15, -6.5 + local * 0.2)
      look.set(-7.0, 1.4, 6.5)
      fov = 38
      posLag = 3.0
    } else {
      // 피날레 — 크레인 아웃
      const a = 2.85 + local * 0.26
      const r = 13.6 + local * 1.6
      pos.set(Math.sin(a) * r, 6.0 + local * 1.6, Math.cos(a) * r)
      look.set(0, 1.5, 0)
      fov = 45
      posLag = 2.4
    }
    this.rig.setPose({pos, look, fov, posLag, lookLag, snap: delta})
  }

  // ── 프레임 ──────────────────────────────────────────────────────────────
  update(dt, realDt) {
    this.time += dt
    this.stageRef?.update(dt, this.time)
    this.physics.step(dt, (a, b) => this.onCollision(a, b))

    const obstacles = this.stageRef?.avoid || []
    // 이웃 분리 — 겹치지도, 한 줄로 서지도 않게 미는 힘을 조향에 더한다
    const n = this.characters.length
    const px = new Float32Array(n)
    const pz = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      px[i] = this.characters[i].group.position.x
      pz[i] = this.characters[i].group.position.z
    }
    const sep = {x: 0, z: 0}
    for (let i = 0; i < n; i++) {
      const c = this.characters[i]
      let sx = 0
      let sz = 0
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        const dx = px[i] - px[j]
        const dz = pz[i] - pz[j]
        const d2 = dx * dx + dz * dz
        if (d2 > 2.56 || d2 < 1e-5) continue   // 1.6m 안쪽만
        const d = Math.sqrt(d2)
        const w = (1.6 - d) / 1.6
        sx += (dx / d) * w * 2.7
        sz += (dz / d) * w * 2.7
      }
      sep.x = sx
      sep.z = sz
      c.update(dt, {time: this.time, obstacles, bounds: 10.9, separation: sep})
    }

    // 경기장 밖으로 밀려나간 참가자는 안쪽으로 되돌린다.
    // (킨ematic 회전 팔에 세게 맞아 외벽까지 날아가면 벽에 끼어 영영 서 있게 된다)
    for (const c of this.characters) {
      if (!c.body) continue
      const t = c.body.translation()
      const rad = Math.hypot(t.x, t.z)
      if (rad > 11.4) {
        const k = 9.8 / rad
        c.body.setTranslation({x: t.x * k, y: t.y, z: t.z * k}, true)
        const v = c.body.linvel()
        c.body.setLinvel({x: v.x * 0.2, y: Math.max(0, v.y), z: v.z * 0.2}, true)
        c.stun = Math.min(c.stun, 0.05)
      }
    }

    // 생존자(현재 넘어진 사람 제외)
    let down = 0
    for (const c of this.characters) if (c.down) down++
    this.survivors = this.characters.length - down
    this.hud?.set({time: this.time, alive: this.survivors, total: this.characters.length})

    this._directCamera()
    this.rig.update(realDt ?? dt)
    this.fx.update(realDt ?? dt, this.rig.camera)
  }

  snapshot() {
    return this.characters.map((c) => ({
      id: c.agent.id,
      x: +c.group.position.x.toFixed(3),
      y: +c.group.position.y.toFixed(3),
      z: +c.group.position.z.toFixed(3),
      down: c.down,
      speed: +c.speedNow.toFixed(2)
    }))
  }
}
