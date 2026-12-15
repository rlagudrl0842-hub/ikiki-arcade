// pilot/games/obstacle-survival.js — 대표 1종: 장애물 서바이벌
//
// 이동·충돌·회피가 가장 잘 드러나는 종목을 골랐다(조사 문서 0단계 권고).
//   · 24명 군중이 Poisson-disc 로 흩어져 같은 방향으로 도는 3개 차선을 달린다
//     (정면충돌 0 — 차선별 각속도만 다르고 회전 방향은 모두 같다)
//     캐릭터끼리는 Rapier 충돌하지 않는다(충돌 그룹 분리). 간격은 조향 separation 이
//     유지하고, 장애물·바닥과는 예전처럼 실제로 부딪힌다.
//   · 회전 통나무 · 진자 해머 · 푸셔가 실제로 캐릭터를 후려친다(Rapier kinematic)
//   · 맞으면 Rapier 임펄스로 날아가 구르고, 1초 뒤 벌떡 일어나 다시 달린다
//   · 카메라는 5개 샷(원경·군중 추적·통나무·해머·피날레)을 15초 주기로 오간다
import * as THREE from 'three'
import {buildCrowd, mulberry32} from '../engine/crowd.js?v=20261216g'
import {BlobCharacter} from '../engine/character.js?v=20261216g'

// v2 — Meshy Pro 로 새로 만든 매끄러운 젤리 캐릭터 4종(각 9개 모션 클립 병합 GLB).
// 색조(tint)만 바꿔 24명을 6가지 파스텔 베리에이션으로 나눈다.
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
    this.time = 0          // 화면 기준 시간(렌더 프레임마다 증가)
    this.simTime = 0       // 물리 고정 스텝 기준 시간(kinematic 장애물 자세용)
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

  async init({count = 24, radius = 10.4, minDist = 1.85} = {}) {
    this.count = count
    this.stage = this.stageRef
    const obstacles = this.stageRef?.avoid || []
    const agents = buildCrowd({
      count,
      radius,
      minDist,
      rand: this.rand,
      // 스폰 자리에서도 위험 반경을 넓게 잡는다 — 중앙 회전 팔은 사거리 3.7m 라
      // r+0.9 만 비켜 두면 시작하자마자 팔에 맞아 나가떨어진다.
      reject: (x, z) => obstacles.some((o) => Math.hypot(x - o.x, z - o.z) < (o.r ?? 1.5) + 2.9)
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
    // 캐릭터끼리는 충돌 그룹이 분리돼 있어 이 이벤트가 오지 않는다(의도).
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
    this.sfx.impact(strength, pan)
    this.hits++
    this.lastHit = {t: this.time, source, strength}
    if (this.hud && this.rand() < 0.28) {
      const label = source === 'hammer' ? '렉킹볼 강타' : '회전 팔 강타'
      const verbs = ['나가떨어짐', '데굴데굴', '공중제비', '벌러덩']
      this.hud.message(`${label}! ${char.name} ${verbs[Math.floor(this.rand() * verbs.length)]}`)
    }
  }

  // ── 겹침 완화(위치만) ───────────────────────────────────────────────
  // 캐릭터끼리 Rapier 충돌을 껐기 때문에, 빠르게 교차하는 두 사람은 조향 힘만으로는
  // 순간적으로 서로 파고들 수 있다. 강체 반발(튕김) 대신 '겹친 만큼 절반씩 밀어내는'
  // 위치 보정만 한다 — 속도·각도를 건드리지 않는 단조 보정이라 진동이 생길 수 없다.
  // 한 프레임 최대 2cm(138Hz 기준 2.8m/s) 이므로 화면에는 부드럽게 비켜서는 것으로 보인다.
  _resolveOverlap(maxPush = 0.02) {
    const MIN = 0.78   // 캐릭터 캡슐 지름 0.8m
    const n = this.characters.length
    for (let i = 0; i < n; i++) {
      const ci = this.characters[i]
      if (!ci.body) continue
      for (let j = i + 1; j < n; j++) {
        const cj = this.characters[j]
        if (!cj.body) continue
        const a = ci.body.translation()
        const b = cj.body.translation()
        let dx = a.x - b.x
        let dz = a.z - b.z
        const d2 = dx * dx + dz * dz
        if (d2 > MIN * MIN) continue
        let d = Math.sqrt(d2)
        if (d < 1e-4) {
          dx = 1
          dz = 0
          d = 1
        }
        const push = Math.min(maxPush, (MIN - d) * 0.5)
        const ux = (dx / d) * push
        const uz = (dz / d) * push
        ci.body.setTranslation({x: a.x + ux, y: a.y, z: a.z + uz}, true)
        cj.body.setTranslation({x: b.x - ux, y: b.y, z: b.z - uz}, true)
        const ri = ci._rec
        const rj = cj._rec
        if (ri) {
          ri.curr.x += ux
          ri.curr.z += uz
          ri.prev.x += ux
          ri.prev.z += uz
        }
        if (rj) {
          rj.curr.x -= ux
          rj.curr.z -= uz
          rj.prev.x -= ux
          rj.prev.z -= uz
        }
      }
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

  // ── 카메라 연출 (고정 방송 뷰 — 흔들림·회전 없음) ──────────────────────
  _directCamera() {
    const snap = this.shotIndex === -1
    this.shotIndex = 0
    this._camPos.set(0, 11.5, 20.5)
    this._look.set(0, 1.0, 0)
    this.rig.setPose({pos: this._camPos, look: this._look, fov: 42, posLag: 6, lookLag: 8, snap})
  }

  // ── 프레임 ──────────────────────────────────────────────────────────────
  update(dt, realDt) {
    this.time += dt
    // 물리는 고정 1/60 스텝으로 돌리고, 스텝마다 kinematic 장짜물을 같이 갱신한다.
    // (렌더 주기로 자세를 덮어쓰면 스텝당 이동량이 렌더 fps 에 따라 튤어 충돌이 튄다)
    this.physics.step(
      dt,
      (a, b) => this.onCollision(a, b),
      (stepDt) => {
        this.simTime += stepDt
        this.stageRef?.syncPhysics(this.simTime)
      }
    )
    this.stageRef?.update(dt, this.time)

    // 물리 스텝 직후: 캐릭터끼리 파고든 만큼만 위치로 살짝 밀어낸다(진동 없는 보정)
    this._resolveOverlap()

    const obstacles = this.stageRef?.avoid || []
    // 이웃 분리 — 겹치지도, 한 줄로 서지도 않게 미는 힘을 조향에 더한다
    // (화면 보간 위치가 아닌 물리 원본 위치로 계산한다 — 밀집 구역 피드백 진동 방지)
    // 캐릭터끼리 Rapier 충돌을 껐으므로 이 힘이 간격을 전담한다. 차선 간 2.6m,
    // 같은 차선끼리도 충분한 간격이라 평상시엔 거의 작동하지 않고,
    // 피격으로 날아가 엉길 때만 부드럽게 밀어낸다.
    // 넘어진 사람에게는 더 넓게(2.8m) 비켜 간다 — 서 있는 사람은 조향으로 피할 수 있지만
    // 누운 사람은 움직이지 못해 그대로 밟히기 때문이다.
    const SEP_R = 1.9
    const SEP_K = 3.2
    const SEP_R_DOWN = 2.8
    const SEP_K_DOWN = 4.6
    const n = this.characters.length
    const px = new Float32Array(n)
    const pz = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      px[i] = this.characters[i].pos.x
      pz[i] = this.characters[i].pos.z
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
        const down = this.characters[j].stun > 0
        const R = down ? SEP_R_DOWN : SEP_R
        if (d2 > R * R || d2 < 1e-5) continue
        const d = Math.sqrt(d2)
        const w = (R - d) / R
        const k = down ? SEP_K_DOWN : SEP_K
        sx += (dx / d) * w * k
        sz += (dz / d) * w * k
      }
      sep.x = sx
      sep.z = sz
      c.update(dt, {time: this.time, obstacles, bounds: 10.9, separation: sep})
    }

    // 경기장 밖으로 밀려나간 참가자는 안쪽으로 되돌린다.
    // (킨ematic 회전 팔에 세게 맞아 외벽까지 날아가면 벽에 끼어 영영 서 있게 된다)
    // 기준을 11.4 → 11.75 로 넓혔다 : 외벽 내면이 12.23m 이므로 그 안쪽은 정상 공간이다.
    // 예전엔 바깥 차선 사람이 렉킹볼에 맞아 11.5 까지 날아가기만 해도 순간이동으로 되돌려져
    // 화면이 튀었다.
    for (const c of this.characters) {
      if (!c.body) continue
      const t = c.body.translation()
      const rad = Math.hypot(t.x, t.z)
      if (rad > 11.75) {
        this.resets = (this.resets ?? 0) + 1
        const k = 9.8 / rad
        c.body.setTranslation({x: t.x * k, y: t.y, z: t.z * k}, true)
        const v = c.body.linvel()
        c.body.setLinvel({x: v.x * 0.2, y: Math.max(0, v.y), z: v.z * 0.2}, true)
        c.stun = Math.min(c.stun, 0.05)
        c.teleportSnap()   // 보간 기록·화면 위치도 그 자리로 맞춤(미끄러짐 방지)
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
