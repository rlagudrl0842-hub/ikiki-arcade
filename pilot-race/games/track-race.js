// pilot-race/games/track-race.js — 달리기 트랙 레이스 (30명 · 6×5 그리드)
//
// pilot-v2 의 엔진(부드러운 138Hz 캐릭터 · 물리 · 모션 상태머신 · 저사양 방어)을
// 그대로 쓰고 '규칙'만 갈아끼운 종목이다.
//
//   1) 6명 × 5줄 그리드에서 여유 있게 출발 (한 줄로 다닥다닥 서지 않는다)
//   2) 제자리 간격 유지가 아니라 실제 추월 레이스 — 개인 속도 편차 · 부스터 발판 ·
//      허들 점프 · 회전 장애물 충돌에 따라 앞뒤가 벌어지고 순위가 바뀐다
//   3) 머리 위 팀·이름표(겹치면 자동으로 숨김, 선두 강조) + 우측 실시간 1~5등
//   4) 선두 그룹을 따라가는 방송 카메라(급회전 없음) → 결승선 옆 고정 뷰
//   5) 결승 통과 시 3D 컨페티 · 승리 포즈 · 1·2·3등 결과 → 자동 재시작 루프
import * as THREE from 'three'
import {BlobCharacter} from '../engine/character.js?v=20261216a'
import {mulberry32} from '../engine/crowd.js?v=20261216a'
import {COURSE} from './track-stage.js?v=20261216a'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const CHAR_DIR = './models/v2/'
const MODELS = ['a', 'b', 'c', 'd'].map((k) => CHAR_DIR + k + '-anim.glb')

// 팀 4색 — 모델 a(민트) b(라벤더) c(노랑) d(파랑)
const TEAMS = [
  {key: 'mint', name: '민트', model: 0, color: '#3fe0b0', tint: [1.0, 1.0, 1.0]},
  {key: 'lav', name: '라벤더', model: 1, color: '#b79cff', tint: [1.0, 0.98, 1.02]},
  {key: 'sun', name: '노랑', model: 2, color: '#ffcf3d', tint: [1.02, 1.0, 0.97]},
  {key: 'sky', name: '파랑', model: 3, color: '#57b8ff', tint: [0.97, 1.0, 1.03]}
]

export class TrackRace {
  constructor({lib, scene, physics, fx, sfx, rig, hud, seed = 20261224}) {
    this.lib = lib
    this.scene = scene
    this.physics = physics
    this.fx = fx
    this.sfx = sfx
    this.rig = rig
    this.hud = hud
    this.rand = mulberry32(seed)
    this.time = 0            // 부팅 후 흐른 시간
    this.simTime = 0         // 물리 고정 스텝 시간(회전 장애물 자세용)
    this.startT = 3.0        // 카운트다운 3초 후 출발
    this.raceTime = -3.0
    this.phase = 'countdown' // countdown | running | finish
    this.characters = []
    this.order = []
    this.finishedCount = 0
    this.results = []
    this.finishT = 0
    this.restartAt = 0
    this._snapCam = true
    this._lastBoard = -1
    this._resultsSig = ''
    this._hitCool = new Map()
    this._camPos = new THREE.Vector3()
    this._camLook = new THREE.Vector3()
    this._sep = {x: 0, z: 0}
    this._finishConfetti = false
  }

  setStage(stage) {
    this.stage = stage
  }

  // ── 참가자 구성 ─────────────────────────────────────────────────────────
  async init({count = 30} = {}) {
    const models = await Promise.all(MODELS.map((n) => this.lib.gltf(n)))
    const g = COURSE.grid
    const teamCount = TEAMS.map(() => 0)
    let id = 0

    for (let row = 0; row < g.rows && id < count; row++) {
      for (let col = 0; col < g.cols && id < count; col++) {
        const teamIdx = (col + row * 2) % TEAMS.length
        const team = TEAMS[teamIdx]
        teamCount[teamIdx]++
        const laneHome = (col - (g.cols - 1) / 2) * g.colGap
        const z0 = g.frontZ - row * g.rowGap
        // 뒤 줄일수록 아주 조금 빠르게(출발선 이점 보정) + 개인 기량 편차
        // 기량 편차를 크게(±8%) — 뒤 줄에서 출발해도 중반에 실제로 추월해 온다
        const skill = 0.92 + this.rand() * 0.17
        const rowBonus = 1 + row * 0.012
        const agent = {
          id: ++id,
          name: `${team.name} ${teamCount[teamIdx]}`,
          team: team.key,
          color: team.color,
          course: 'track',
          speed: 5.85 * skill * rowBonus,
          spawn: {x: laneHome, z: z0},
          scale: 0.96 + this.rand() * 0.16,
          tintColor: team.tint,
          yaw0: 0
        }
        const c = new BlobCharacter({
          gltf: models[team.model],
          agent,
          modelYaw: 0,
          radius: 0.40,
          halfHeight: 0.24
        })
        c.attachPhysics(this.physics)
        this.scene.add(c.group)
        c.setState('idle', 0, {restart: true})

        c.runner = {
          row,
          col,
          baseLane: laneHome,
          laneHome,
          laneThink: 0,
          baseSpeed: agent.speed,
          wobbleW: 0.55 + this.rand() * 0.7,
          wobbleP: this.rand() * Math.PI * 2,
          wobbleAmp: 0.02 + this.rand() * 0.03,
          reaction: this.rand() * 0.45,
          pushStart: 4.5 + this.rand() * 9,
          pushDur: 1.4 + this.rand() * 1.2,
          boostT: 0,
          padCool: 0,
          jumped: new Set(),
          clumsyHurdle: 0,
          finished: false,
          finishTime: 0,
          place: 0,
          celebrateAt: 0,
          celebrated: false
        }
        this.characters.push(c)
      }
    }
    this.order = this.characters.slice()
    this.hud?.addRunners(this.characters.map((c) => ({id: c.agent.id, name: c.agent.name, color: c.agent.color, team: c.agent.team})))
    this._updateOrder()
    return this
  }

  // ── 정렬(순위) ──────────────────────────────────────────────────────────
  _updateOrder() {
    this.order = this.characters.slice().sort((a, b) => {
      const ra = a.runner
      const rb = b.runner
      if (ra.finished && rb.finished) return ra.place - rb.place
      if (ra.finished) return -1
      if (rb.finished) return 1
      return b.pos.z - a.pos.z
    })
    for (let i = 0; i < this.order.length; i++) this.order[i].rank = i + 1
  }

  // ── 충돌(회전 장애물) ───────────────────────────────────────────────────
  onCollision(a, b) {
    if (!a || !b) return
    const char = a.kind === 'character' ? a.character : b.kind === 'character' ? b.character : null
    const other = a.kind === 'obstacle' ? a : b.kind === 'obstacle' ? b : null
    if (!char || !other) return
    if (char.runner.finished) return

    const key = char.agent.id + ':' + other.name
    const last = this._hitCool.get(key) ?? -99
    if (this.time - last < 1.6) return
    this._hitCool.set(key, this.time)

    const p = char.group.position
    let dx = p.x - other.x
    let dz = p.z - other.z
    const len = Math.hypot(dx, dz) || 1
    dx /= len
    dz /= len
    if (other.name === 'spinner-arm') {
      // 회전 팔은 접선 방향으로 후려친다
      const tx = -dz * other.sign
      const tz = dx * other.sign
      dx = tx * 0.85 + dx * 0.3
      dz = tz * 0.85 + dz * 0.3
    }
    char.knock({x: dx, z: dz}, 0.8, {up: 0.5})
    this.fx.burst({x: p.x, y: p.y + 0.8, z: p.z}, {
      count: 16, color: 0xffc247, speed: 5.2, up: 4.2, size: 0.11, life: 0.6
    })
    this.fx.ring({x: p.x, y: 0.06, z: p.z}, {color: 0xffcf7a, scale: 3.0, life: 0.4})
    this.sfx.impact(1.15, clamp(p.x / 8, -1, 1))
    this.hud?.message(`${char.agent.name} 회전 팔 강타!`)
  }

  // ── 겹침 완화(위치만, 진동 없음) ────────────────────────────────────────
  _resolveOverlap(maxPush = 0.18) {
    const MIN = 0.9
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
        const push = Math.min(maxPush, (MIN - d) * 0.55)
        const nx = dx / d
        const nz = dz / d
        const ux = nx * push
        const uz = nz * push
        ci.body.setTranslation({x: a.x + ux, y: a.y, z: a.z + uz}, true)
        cj.body.setTranslation({x: b.x - ux, y: b.y, z: b.z - uz}, true)
        // 서로 파고드는 속도만 없앤다(옆으로 스치는 속도는 그대로)
        const vi = ci.body.linvel()
        const vj = cj.body.linvel()
        const closing = (vi.x - vj.x) * nx + (vi.z - vj.z) * nz
        if (closing < 0) {
          const k = closing * 0.5
          ci.body.setLinvel({x: vi.x - nx * k, y: vi.y, z: vi.z - nz * k}, true)
          cj.body.setLinvel({x: vj.x + nx * k, y: vj.y, z: vj.z + nz * k}, true)
        }
        for (const [c, sx, sz] of [[ci, ux, uz], [cj, -ux, -uz]]) {
          const rec = c._rec
          if (!rec) continue
          rec.curr.x += sx
          rec.curr.z += sz
          rec.prev.x += sx
          rec.prev.z += sz
        }
      }
    }
  }

  // ── 한 참가자의 목표 속도 ───────────────────────────────────────────────
  _desired(c) {
    const r = c.runner
    const p = c.pos
    const z = p.z
    const zero = {x: 0, z: 0}
    if (c.celebrating) return zero

    if (r.finished) {
      // 결승 후 — 제자리에 쌓이지 않고 자기 '주차 자리'로 걸어가 멈춘다
      const parkZ = COURSE.finishZ + 1.8 + ((r.place - 1) % 5) * 1.05
      return {
        x: clamp((r.laneHome - p.x) * 1.2, -2.2, 2.2),
        z: clamp((parkZ - p.z) * 1.1, -1.6, 3.2)
      }
    }
    if (this.phase === 'countdown') return zero
    if (this.raceTime < r.reaction) return zero
    if (c.stun > 0 || c.down) return zero

    // ── 속도 ─────────────────────────────────────────────────────────────
    let v = r.baseSpeed
    v *= 1 + Math.sin(this.time * r.wobbleW + r.wobbleP) * r.wobbleAmp
    if (this.time > r.pushStart && this.time < r.pushStart + r.pushDur) v *= 1.16
    if (r.boostT > 0) v *= 1.55
    // 뒤처진 사람이 너무 멀어지지 않게 약한 따라잡기(방송 화면에 무리째 보이도록)
    const leaderZ = this.order[0] ? this.order[0].pos.z : z
    const gap = leaderZ - z
    if (gap > 14) v *= 1 + Math.min(0.06, (gap - 14) * 0.004)

    // ── 차선 ─────────────────────────────────────────────────────────────
    let lane = r.laneHome
    lane += Math.sin(this.time * 0.9 + r.wobbleP) * 0.3
    // 회전 장애물 앞에서는 안전한 쪽으로 붙는다
    for (const sp of COURSE.spinners) {
      const dz = sp.z - z
      if (dz > -3 && dz < 22) {
        const safe = sp.x < 0 ? 3.2 : -3.2
        const k = clamp((22 - dz) / 9, 0, 1)
        lane = lane * (1 - k) + safe * k
      }
    }
    lane = clamp(lane, -COURSE.laneLimit, COURSE.laneLimit)

    // ── 추월: 앞에 사람이 막고 있으면 옆 차선으로 ─────────────────────────
    if (this.time > r.laneThink) {
      r.laneThink = this.time + 0.45 + this.rand() * 0.5
      let blocked = null
      for (const o of this.characters) {
        if (o === c) continue
        const oz = o.pos.z - z
        if (oz > -0.2 && oz < 3.6 && Math.abs(o.pos.x - p.x) < 1.05) {
          blocked = o
          break
        }
      }
      if (blocked) {
        // 트랙 가운데 쪽으로 비켜서거나, 이미 가운데면 바깥으로.
        // 옮겨 갈 자리에 이미 누가 있으면 피해서 반대쪽으로 간다.
        const dir = p.x > 0 ? -1 : 1
        const shift = 1.6 + this.rand() * 0.8
        const tryLane = (d) => {
          const target = r.laneHome + d * shift
          if (Math.abs(target) > COURSE.laneLimit - 0.4) return false
          return !this.characters.some((o) => o !== c && Math.abs(o.pos.z - z) < 2.6 && Math.abs(o.pos.x - target) < 1.15)
        }
        if (tryLane(dir)) r.laneHome += dir * shift
        else if (tryLane(-dir)) r.laneHome -= dir * shift
      } else if (this.rand() < 0.5) {
        r.laneHome += (r.baseLane - r.laneHome) * 0.5
      }
    }

    // ── 허들: 앞이면 뛰어넘는다 ──────────────────────────────────────────
    if (c.phase === null && c.stun <= 0 && p.y < 0.8) {
      for (const h of COURSE.hurdles) {
        const dz = h.z - z
        if (dz > 0.2 && dz < 2.6 && !r.jumped.has(h.z)) {
          if (p.x > h.x0 - 0.35 && p.x < h.x1 + 0.35) {
            r.jumped.add(h.z)
            const clumsy = this.rand() < 0.17
            r.clumsyHurdle = clumsy ? h.z : 0
            c.jump(clumsy ? 0.62 : 1.05)
            this.sfx.boing()
          }
        }
      }
    }
    if (r.clumsyHurdle && z > r.clumsyHurdle + 0.15) {
      r.clumsyHurdle = 0
      c.stumble({x: (this.rand() - 0.5) * 0.5, z: 0.5}, 0.9)
      this.fx.dust({x: p.x, y: 0, z: p.z}, {scale: 2.6})
      this.sfx.thud()
    }

    // ── 부스터 발판 ──────────────────────────────────────────────────────
    if (r.padCool <= 0) {
      for (const pad of COURSE.pads) {
        if (Math.abs(z - pad.z) < 2.1 && Math.abs(p.x - pad.x) < 2.1) {
          r.padCool = 2.5
          r.boostT = 1.3
          this.fx.burst({x: p.x, y: 0.5, z: p.z}, {
            count: 10, color: 0x9ef0ff, speed: 5.0, up: 4.2, size: 0.1, life: 0.55
          })
          // 링은 선두권만 — 30명이 동시에 밟으면 화면이 뿌옇게 덮인다
          if (c.rank <= 3) this.fx.ring({x: p.x, y: 0.05, z: p.z}, {color: 0x8fe8ff, scale: 2.6, life: 0.45})
          this.sfx.whoosh(clamp(p.x / 8, -1, 1))
          if (c.rank <= 5) this.hud?.message(`${c.agent.name} 부스터!`)
          break
        }
      }
    }

    return {
      x: clamp((lane - p.x) * 2.2, -4.6, 4.6),
      z: v
    }
  }

  // ── 카메라 ──────────────────────────────────────────────────────────────
  _directCamera() {
    const pos = this._camPos
    const look = this._camLook
    // 세로 화면(폰)에서는 뒤로 물러나 트랙 폭이 화면에 들어오게 한다
    const aspect = window.innerWidth / Math.max(1, window.innerHeight)
    const portrait = aspect < 1.05
    const zf = portrait ? 1.75 : 1
    const hf = portrait ? 1.4 : 1
    let fov = 45
    let posLag = 4.5
    if (this.phase === 'countdown') {
      const k = clamp(this.time / this.startT, 0, 1)
      pos.set(0, (10.2 - k * 1.2) * hf, (-30.0 + k * 3.6) * zf)
      look.set(0, 1.1, -3.0 + k * 1.2)
      fov = portrait ? 50 : 42
    } else if (this.phase === 'running') {
      const lead = this.order[0]
      const lz = lead ? lead.pos.z : 0
      const top = this.order.slice(0, 8)
      const avg = top.reduce((s, c) => s + c.pos.z, 0) / Math.max(1, top.length)
      const focusZ = lz * 0.62 + avg * 0.38
      const tailZ = this.order[this.order.length - 1]?.pos.z ?? lz
      const spread = Math.max(0, lz - tailZ)
      const sway = Math.sin(this.time * 0.27) * 1.2
      // 무리 전체가 한눈에 — 뒤로 갈수록 조금씩 물러서며 높아진다
      const dist = (19 + Math.min(6, spread * 0.35)) * zf
      const hgt = (8.6 + Math.min(3.0, spread * 0.16)) * hf
      const camZ = Math.max(-26.5 * zf, focusZ - dist)
      let tx = 3.2 + sway
      let ty = hgt
      let tz = camZ
      let ly = 1.2
      let lookZ = focusZ + 7.0
      // 출발 직후 2.5초는 그리드 와이드 뷰에서 부드럽게 이어 붙인다
      const k = clamp(this.raceTime / 2.5, 0, 1)
      if (k < 1) {
        const e = k * k * (3 - 2 * k)
        tx *= e
        ty = 10.2 * hf + (ty - 10.2 * hf) * e
        tz = -30.0 * zf + (tz + 30.0 * zf) * e
        ly = 1.35 + (ly - 1.35) * e
        lookZ = -3.0 + (lookZ + 3.0) * e
      }
      pos.set(tx, ty, tz)
      look.set(0, ly, lookZ)
      fov = portrait ? 52 : 44
    } else {
      // 결승선 정면 — 컷으로 전환해 180° 회전(어지러움) 없이 결과를 보여준다
      pos.set(0, 3.4 * hf, 100.5 * (portrait ? 1.06 : 1))
      look.set(0, 1.9, 86.5)
      fov = portrait ? 52 : 46
    }
    this.rig.setPose({pos, look, fov, posLag, lookLag: 5.0, snap: this._snapCam})
    this._snapCam = false
  }

  // ── 결승 ────────────────────────────────────────────────────────────────
  _onFinish(c) {
    const r = c.runner
    r.finished = true
    r.place = ++this.finishedCount
    r.finishTime = this.raceTime
    this.results.push({place: r.place, name: c.agent.name, color: c.agent.color, time: this.raceTime})
    if (r.place <= 3) r.celebrateAt = this.time + 0.3

    if (r.place === 1) {
      this.phase = 'finish'
      this._snapCam = true      // 결승선 정면으로 하드 컷
      this.finishT = this.time
      this.restartAt = this.time + 8.5
      this.sfx.whistle(true)
      this.hud?.message(`${c.agent.name} 결승! 1등`)
      // 3D 컨페티 — 결승선 위로 색종이
      // 3D 종이 컨페티 — 결승선 위에서 흩날린다
      for (let i = 0; i < 6; i++) {
        this.fx.paper({x: -5.5 + i * 2.2, y: 3.0, z: COURSE.finishZ + 1.2}, {count: 44, spread: 2.6, up: 3.2})
      }
      this.fx.ring({x: 0, y: 0.05, z: COURSE.finishZ}, {color: 0xffe9a8, scale: 9, life: 0.8})
    }
  }

  // ── 프레임 ──────────────────────────────────────────────────────────────
  update(dt, realDt) {
    this.time += dt
    this.raceTime = this.time - this.startT
    if (this.phase === 'countdown' && this.time >= this.startT) {
      this.phase = 'running'
      this.sfx.whistle(true)
      this.hud?.message('출발!')
    }

    // 회전 장애물과 물리
    this.physics.step(
      dt,
      (a, b) => this.onCollision(a, b),
      (stepDt) => {
        this.simTime += stepDt
        this.stage?.syncPhysics(this.simTime)
      }
    )
    this.stage?.update(dt, this.time)
    this._resolveOverlap()

    // 타이머
    for (const c of this.characters) {
      const r = c.runner
      r.boostT = Math.max(0, r.boostT - dt)
      r.padCool = Math.max(0, r.padCool - dt)
      if (r.celebrateAt && !r.celebrated && this.time >= r.celebrateAt) {
        r.celebrated = true
        c.celebrate({loop: true})
        this.fx.burst({x: c.pos.x, y: 1.2, z: c.pos.z}, {
          count: 8, color: 0xffd27a, speed: 2.6, up: 3.8, size: 0.07, life: 0.8
        })
      }
    }

    // 이웃 분리 힘
    const SEP_R = 1.9
    const SEP_K = 3.8
    const n = this.characters.length
    const px = new Float32Array(n)
    const pz = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      px[i] = this.characters[i].pos.x
      pz[i] = this.characters[i].pos.z
    }

    for (let i = 0; i < n; i++) {
      const c = this.characters[i]
      let sx = 0
      let sz = 0
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        const dx = px[i] - px[j]
        const dz = pz[i] - pz[j]
        const d2 = dx * dx + dz * dz
        // 넘어져 있는 사람에게는 더 넓게 비켜 간다(밟고 지나가지 않게)
        const down = this.characters[j].down
        const R = down ? 2.6 : SEP_R
        const K = down ? 5.2 : SEP_K
        if (d2 > R * R || d2 < 1e-5) continue
        const d = Math.sqrt(d2)
        const w = (R - d) / R
        sx += (dx / d) * w * K
        sz += (dz / d) * w * K
      }
      this._sep.x = sx
      this._sep.z = sz
      c.update(dt, {
        time: this.time,
        separation: this._sep,
        desired: this._desired(c)
      })
      // 결승 판정
      if (!c.runner.finished && c.pos.z >= COURSE.finishZ) this._onFinish(c)
    }

    // 트랙 밖으로 밀려나면 안쪽으로(안전장치 — 벽이 있어 거의 발생하지 않는다)
    for (const c of this.characters) {
      const t = c.body?.translation()
      if (!t) continue
      if (Math.abs(t.x) > 9.8 || t.z < COURSE.startZoneZ - 2 || t.z > COURSE.endZ + 4) {
        c.body.setTranslation({x: clamp(t.x, -7.6, 7.6), y: t.y, z: clamp(t.z, -14, 92)}, true)
        c.teleportSnap()
      }
    }

    this._updateOrder()
    this._updateHud()
    this._directCamera()
    this.rig.update(realDt ?? dt)
    this.hud?.updateTags(this.characters, this.rig.camera, window.innerWidth, window.innerHeight)
    this.fx.update(realDt ?? dt, this.rig.camera)

    // 자동 재시작
    if (this.phase === 'finish' && this.time >= this.restartAt) this.restart()
  }

  // ── HUD ─────────────────────────────────────────────────────────────────
  _updateHud() {
    const hud = this.hud
    if (!hud) return
    const lead = this.order[0]
    const leaderProgress = lead ? clamp(lead.pos.z - COURSE.grid.frontZ, 0, COURSE.finishZ - COURSE.grid.frontZ) : 0
    hud.set({
      time: Math.max(0, this.raceTime),
      finishers: this.finishedCount,
      total: this.characters.length,
      leader: leaderProgress
    })

    // 순위표(5Hz)
    if (this.time - this._lastBoard >= 0.2) {
      this._lastBoard = this.time
      const rows = this.order.slice(0, 5).map((c) => {
        const gap = lead ? Math.max(0, lead.pos.z - c.pos.z) : 0
        return {
          rank: c.rank,
          name: c.agent.name,
          color: c.agent.color,
          gap: c.runner.finished ? 'FIN' : '-' + gap.toFixed(1) + 'm'
        }
      })
      hud.setBoard(rows)
    }

    // 카운트다운 / GO
    if (this.phase === 'countdown') {
      const n = Math.ceil(this.startT - this.time)
      const frac = (this.startT - this.time) % 1
      hud.setCenter(String(Math.max(1, n)), 1 + (1 - frac) * 0.22, 0.92 + frac * 0.08)
      hud.fade(clamp(1 - this.time / 0.5, 0, 1))
    } else if (this.phase === 'running' && this.raceTime < 1.0) {
      hud.setCenter('GO!', 1.35, 1)
      hud.fade(0)
    } else {
      hud.setCenter(null)
      hud.fade(0)
    }

    // 결과 패널
    if (this.phase === 'finish' && this.time > this.finishT + 0.9) {
      const top3 = this.results.slice(0, 3)
      const sig = top3.map((r) => r.place + r.name + r.time.toFixed(2)).join('|')
      if (sig !== this._resultsSig) {
        this._resultsSig = sig
        hud.showResults(top3)
      }
      hud.setNextIn(Math.max(0, Math.ceil(this.restartAt - this.time)))
    }
  }

  // ── 검수용 스냅샷 ───────────────────────────────────────────────────────
  snapshot() {
    return this.order.map((c) => ({
      id: c.agent.id,
      name: c.agent.name,
      rank: c.rank,
      x: +c.pos.x.toFixed(3),
      z: +c.pos.z.toFixed(3),
      progress: +(c.pos.z - COURSE.grid.frontZ).toFixed(2),
      speed: +Math.hypot(c.smoothVx, c.smoothVz).toFixed(2),
      finished: c.runner.finished,
      place: c.runner.place,
      down: c.down,
      stun: +c.stun.toFixed(2)
    }))
  }

  stats() {
    const lead = this.order[0]
    const last = this.order[this.order.length - 1]
    return {
      phase: this.phase,
      time: +this.time.toFixed(2),
      raceTime: +this.raceTime.toFixed(2),
      leader: lead ? {name: lead.agent.name, z: +lead.pos.z.toFixed(2)} : null,
      last: last ? {name: last.agent.name, z: +last.pos.z.toFixed(2)} : null,
      spread: lead && last ? +(lead.pos.z - last.pos.z).toFixed(2) : 0,
      finished: this.finishedCount,
      results: this.results.slice(0, 3),
      down: this.characters.filter((c) => c.down).length
    }
  }

  // ── 자동 재시작 ─────────────────────────────────────────────────────────
  restart() {
    const g = COURSE.grid
    this.time = 0
    this.raceTime = -this.startT
    this.phase = 'countdown'
    this.finishedCount = 0
    this.results = []
    this._resultsSig = ''
    this._hitCool.clear()
    this._lastBoard = -1
    this._snapCam = false // 시작 뷰로 부드럽게 돌아간다
    this.hud?.hideResults()
    this.hud?.message('다음 라운드 준비')

    let i = 0
    for (const c of this.characters) {
      const r = c.runner
      const row = Math.floor(i / g.cols)
      const col = i % g.cols
      i++
      const x = (col - (g.cols - 1) / 2) * g.colGap
      const z = g.frontZ - row * g.rowGap
      c.body.setTranslation({x, y: c.halfHeight + c.radius, z}, true)
      c.body.setLinvel({x: 0, y: 0, z: 0}, true)
      c.stun = 0
      c.down = false
      c.phase = null
      c.celebrating = false
      c.slowT = 0
      c.squash = 0
      c.squashVel = 0
      c.yaw = 0
      c.group.rotation.y = 0
      c.teleportSnap()
      c.setState('idle', 0, {restart: true})
      c.actions.victory?.setLoop(THREE.LoopOnce, 1)
      Object.assign(r, {
        laneHome: r.baseLane,
        laneThink: 0,
        boostT: 0,
        padCool: 0,
        clumsyHurdle: 0,
        finished: false,
        finishTime: 0,
        place: 0,
        celebrateAt: 0,
        celebrated: false,
        pushStart: 4.5 + this.rand() * 9,
        pushDur: 1.4 + this.rand() * 1.2
      })
      r.jumped.clear()
    }
    this._updateOrder()
    this._updateHud()
  }
}
