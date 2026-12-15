// pilot-race/games/track-stage.js — 직선 100m 트랙 무대
//
// pilot-v2 의 원형 아레나(stage.js)를 그대로 쓰지 않고, 같은 보유 키트
// (Kart Racing Kit 트랙 타일 · 소품 · 장애물)로 '진짜 트랙 레이스' 맵을 세운다.
//
//   · 트랙: 8m 아스팔트 타일 2열 × 길이 방향 14행 = 폭 16m · 길이 120m
//           (출발 체커 구역 -16~0m → 직선 0~80m → 결승 체커 80~88m → 감속로 88~104m)
//   · 스피드 부스터: 빛나는 화살표 발판 4곳 (2×2 타일 = 4m × 4m)
//   · 낮은 허들: JerseyBarrier 0.31m 를 줄지어 세운 3곳 (왼쪽 절반 / 오른쪽 절반 / 전폭)
//   · 좌우 회전 장애물: 트랙 양옆에 붙은 회전 팔 2기 (왼쪽 42m · 오른쪽 64m)
//   · 관중석·조명탑·깃발·게이트·포디움·나무 — 카트 레이싱 키트 소품 그대로
import * as THREE from 'three'

const PROP = './assets/models/props/'
const TRACK = './assets/models/track/'
const OBS = './assets/models/obstacle/'

// 트랙 규격(미터) — 게임 규칙과 무대가 같은 값을 본다
// 카트 레이싱 킷의 아스팔트 타일은 8m 폭 안에 [잔디 어깨 · 빨강/흰 커브 · 노면] 이
// 다 들어 있다. 두 장을 나란히 놓으면 가운데에 잔디+커브 이음매가 생기므로,
// 타일 한 장을 X축으로 2.1배 늘려 16.8m 폭 트랙을 만든다(노면 ≈14m).
export const COURSE = {
  halfWidth: 8.4,        // 트랙(타일) 반폭 — 노면은 그 안쪽 약 7.0m
  laneLimit: 6.6,        // 참가자가 쓸 수 있는 좌우 한계
  trackScaleX: 2.1,
  startZoneZ: -16,       // 출발 체커 구역 시작
  startLineZ: 0,         // 출발선
  finishZ: 84,           // 결승선
  endZ: 104,             // 감속로 끝
  grid: {cols: 6, rows: 5, colGap: 2.3, rowGap: 2.0, frontZ: -4.4},
  // 전폭 허들 — 30명이 파도처럼 함께 뛰어넘는다(17%는 걸려서 휘청)
  hurdles: [
    {z: 34, x0: -7.4, x1: 7.4},
    {z: 62, x0: -7.4, x1: 7.4},
    {z: 78, x0: -7.4, x1: 7.4}
  ],
  pads: [
    {z: 18, x: -4.4},
    {z: 26, x: 3.9},
    {z: 50, x: 3.9},
    {z: 72, x: -3.9}
  ],
  // 좌우 회전 장애물 — 기지가 노면 안쪽에 서서 팔이 트랙 절반을 쓸어버린다.
  // 안전한 곳은 반대쪽 가장자리뿐이라 무리가 한쪽으로 몰리며 실제로 부딪힌다.
  spinners: [
    {x: -3.6, z: 42, speed: 1.05, phase: 0.4, scale: 1.3},
    {x: 3.6, z: 66, speed: -1.15, phase: 2.1, scale: 1.3}
  ]
}

const deg = (d) => (d * Math.PI) / 180
const UP = new THREE.Vector3(0, 1, 0)

export class TrackStage {
  constructor({lib, scene, physics, rand = Math.random}) {
    this.lib = lib
    this.scene = scene
    this.physics = physics
    this.rand = rand
    this.group = new THREE.Group()
    this.group.name = 'track-stage'
    scene.add(this.group)
    this.moving = []
    this.animated = []
  }

  async build() {
    await Promise.all([
      this._ground(),
      this._track(),
      this._walls(),
      this._rails(),
      this._stands(),
      this._lights(),
      this._props(),
      this._scenery(),
      this._boostPads(),
      this._hurdles()
    ])
    await this._obstacles()
    return this
  }

  _add(obj, {x = 0, y = 0, z = 0, ry = 0, s = 1, rx = 0, rz = 0, shadow = true, receive = true} = {}) {
    const o = this.lib.clone(obj, {shadow, receive})
    o.position.set(x, y, z)
    o.rotation.set(rx, ry, rz)
    o.scale.setScalar(s)
    this.group.add(o)
    return o
  }

  // ── 대지(잔디) ──────────────────────────────────────────────────────────
  async _ground() {
    const [diff, nor, rough] = await Promise.all([
      this.lib.texture('./env/aerial_grass_rock_diff_1k.jpg', {repeat: [140, 140]}),
      this.lib.texture('./env/aerial_grass_rock_nor_gl_1k.jpg', {srgb: false, repeat: [140, 140]}),
      this.lib.texture('./env/aerial_grass_rock_rough_1k.jpg', {srgb: false, repeat: [140, 140]})
    ])
    const mat = new THREE.MeshStandardMaterial({
      map: diff, normalMap: nor, roughnessMap: rough,
      roughness: 1.0, metalness: 0.0, color: 0x93a26c, envMapIntensity: 0.5
    })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(760, 760, 1, 1), mat)
    mesh.rotation.x = -Math.PI / 2
    mesh.receiveShadow = true
    mesh.position.set(0, -0.16, 44)
    this.group.add(mesh)
  }

  // ── 트랙 타일 ───────────────────────────────────────────────────────────
  // Start_Finish 타일은 8×8m 체커 판 — 출발 구역(2행)과 결승 구역(1행)에 깐다.
  // Straight_Long 은 8×16m — 직선 5행(80m) + 감속로 1행.
  // 타일 두께 0.158m 이므로 y=-0.158 로 내려 '도로 윗면 = 물리 바닥(0)'에 맞춘다.
  async _track() {
    const [startTile, longTile] = await Promise.all([
      this.lib.scene(TRACK + 'Start_Finish_Asphalt.glb'),
      this.lib.scene(TRACK + 'Straight_Long_Asphalt.glb')
    ])
    const put = (obj, z) => {
      const t = this.lib.clone(obj, {shadow: false, receive: true, envIntensity: 0.7})
      t.position.set(0, -0.158, z)
      t.scale.set(COURSE.trackScaleX, 1, 1)
      this.group.add(t)
    }
    // 출발 체커 구역 (−16 ~ 0) · 직선 (0 ~ 80) · 결승 체커 (80 ~ 88) · 감속로 (88 ~ 104)
    for (const z of [-12, -4]) put(startTile, z)
    for (let i = 0; i < 5; i++) put(longTile, 8 + i * 16)
    put(startTile, 84)
    put(longTile, 96)
  }

  // ── 물리 벽(트랙 밖으로 못 나가게) ──────────────────────────────────────
  _walls() {
    const zc = 44
    const halfLen = 61
    for (const sx of [-1, 1]) {
      this.physics.addStaticBox({
        pos: {x: sx * 9.25, y: 1.0, z: zc},
        half: {x: 0.16, y: 1.0, z: halfLen},
        entity: {kind: 'static'}
      })
    }
    for (const z of [COURSE.startZoneZ - 1.2, COURSE.endZ + 1.2]) {
      this.physics.addStaticBox({
        pos: {x: 0, y: 1.0, z},
        half: {x: 9.4, y: 1.0, z: 0.2},
        entity: {kind: 'static'}
      })
    }
  }

  // ── 가드레일 ────────────────────────────────────────────────────────────
  async _rails() {
    const rail = await this.lib.scene(PROP + 'Guardrail.glb')
    for (const sx of [-1, 1]) {
      for (let z = -14; z <= 102; z += 4) {
        this._add(rail, {x: sx * 8.95, z, ry: Math.PI / 2})
      }
    }
    // 외곽 타이어 월 — 시작·결승 근처에만
    const tire = await this.lib.scene(PROP + 'Tire_Wall.glb')
    for (const [x, z] of [[-9.2, -6], [9.2, -6], [-9.2, 88], [9.2, 88], [-9.2, 34], [9.2, 58]]) {
      this._add(tire, {x, z, ry: Math.PI / 2})
    }
  }

  // ── 관중석 ──────────────────────────────────────────────────────────────
  async _stands() {
    const covered = await this.lib.scene(PROP + 'Grandstand_Covered.glb')
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const z = -4 + i * 23
        this._add(covered, {x: sx * 15.6, z, ry: sx > 0 ? -Math.PI / 2 : Math.PI / 2})
      }
    }
    const fence = await this.lib.scene(PROP + 'Catch_Fence.glb')
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        this._add(fence, {x: sx * 10.3, z: -10 + i * 20, ry: Math.PI / 2})
      }
    }
  }

  // ── 조명탑 ──────────────────────────────────────────────────────────────
  async _lights() {
    const tower = await this.lib.scene(PROP + 'Light_Tower.glb')
    for (const [x, z] of [[-11.8, -14], [11.8, -14], [-11.8, 30], [11.8, 30], [-11.8, 74], [11.8, 74], [-11.8, 100], [11.8, 100]]) {
      this._add(tower, {x, z, ry: Math.atan2(-x, -(z - 44))})
    }
  }

  // ── 소품(게이트·깃발·전광판·포디움) ────────────────────────────────────
  async _props() {
    const names = ['Start_Gantry', 'Flag_Pole_Checkered', 'Banner_Race', 'Banner_Turbo',
      'Scoreboard', 'CommentatorTower', 'Podium', 'Trophy', 'Billboard', 'StartLights', 'Traffic_Cone',
      'Distance_Board_100', 'Track_FinishLine', 'Pit_Tent']
    const loaded = await Promise.all(names.map((n) => this.lib.scene(PROP + n + '.glb')))
    const M = Object.fromEntries(names.map((n, i) => [n, loaded[i]]))

    // 출발·결승 게이트 (16.8m 폭 트랙에 맞춰 확대) — 출발 아치는 카메라 뒤로 뺀다
    this._add(M.Start_Gantry, {x: 0, z: 1.0, s: 1.35})
    this._add(M.Start_Gantry, {x: 0, z: COURSE.finishZ, s: 1.35})
    this._add(M.StartLights, {x: -8.4, z: -1.5, s: 1.7, ry: deg(-20)})

    // 결승 지점 체커 마커 2개(양옆)
    for (const sx of [-1, 1]) this._add(M.Track_FinishLine, {x: sx * 7.4, z: COURSE.finishZ, ry: sx > 0 ? Math.PI : 0, s: 1.1})

    // 배너는 노면을 가리지 않도록 가드레일 밖에 세운다
    for (const [x, z, ry] of [[-10.4, -2.4, Math.PI / 2], [10.4, -2.4, -Math.PI / 2], [-10.4, 86.6, Math.PI / 2], [10.4, 86.6, -Math.PI / 2]]) {
      this._add(M.Banner_Race, {x, z, y: 0.95, ry, s: 1.1})
    }
    for (const [x, z, ry] of [[-10.4, 40, Math.PI / 2], [10.4, 62, -Math.PI / 2]]) {
      this._add(M.Banner_Turbo, {x, z, y: 0.95, ry, s: 1.1})
    }

    // 깃발 — 트랙 양옆 12m 간격
    for (const sx of [-1, 1]) {
      for (let z = -12; z <= 96; z += 12) {
        this._add(M.Flag_Pole_Checkered, {x: sx * 10.0, z, s: 1.5, ry: sx > 0 ? -Math.PI / 2 : Math.PI / 2})
      }
    }

    // 결승 주변 방송·시상
    this._add(M.CommentatorTower, {x: -12.6, z: 88, s: 2.2, ry: deg(60)})
    this._add(M.Scoreboard, {x: 12.4, z: 80, y: 0.9, s: 2.4, ry: deg(-70)})
    this._add(M.Billboard, {x: 12.9, z: 20, y: 0.4, s: 1.6, ry: deg(-90)})
    this._add(M.Billboard, {x: -12.9, z: 48, y: 0.4, s: 1.6, ry: deg(90)})
    this._add(M.Podium, {x: 12.2, z: 94, s: 1.5, ry: deg(-60)})
    this._add(M.Trophy, {x: 12.2, z: 94, y: 1.35, s: 1.3, ry: deg(20)})
    this._add(M.Distance_Board_100, {x: 11.6, z: 6, y: 0.5, s: 1.4, ry: deg(-60)})
    this._add(M.Pit_Tent, {x: -16, z: 6, s: 1.6, ry: deg(14)})
    this._add(M.Pit_Tent, {x: 16.5, z: 66, s: 1.6, ry: deg(-166)})

    // 출발 그리드 옆 콘 (노면 밖 커브 위)
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 5; i++) this._add(M.Traffic_Cone, {x: sx * 7.5, z: -13.8 + i * 2.35, s: 1.1})
    }
  }

  // ── 원경(나무·열기구·드론) ──────────────────────────────────────────────
  async _scenery() {
    const [tree, bush, balloon, drone] = await Promise.all([
      'Tree', 'Bush', 'HotAirBalloon_Animated', 'CameraDrone_Animated'
    ].map((n) => this.lib.scene(PROP + n + '.glb')))

    for (let i = 0; i < 64; i++) {
      const sx = this.rand() < 0.5 ? -1 : 1
      const x = sx * (20 + this.rand() * 46)
      const z = -30 + this.rand() * 160
      const s = 2.2 + this.rand() * 3.0
      this._add(tree, {x, z, s, ry: this.rand() * Math.PI * 2})
      if (this.rand() < 0.45) this._add(bush, {x: x + (this.rand() - 0.5) * 4, z: z + (this.rand() - 0.5) * 4, s: s * 0.7})
    }

    for (const [x, y, z, s] of [[-60, 26, -30, 3.4], [66, 30, 36, 2.9], [40, 20, 96, 2.6]]) {
      const b = this._add(balloon, {x, y, z, s, shadow: false, receive: false})
      const mixer = new THREE.AnimationMixer(b)
      if (balloon.animations?.length) mixer.clipAction(balloon.animations[0]).play()
      this.animated.push((dt) => mixer.update(dt))
    }

    for (const [x, y, z] of [[-5, 7.2, 16], [6, 6.6, 54]]) {
      const d = this._add(drone, {x, y, z, s: 1.8, shadow: true, receive: false})
      const mixer = new THREE.AnimationMixer(d)
      if (drone.animations?.length) mixer.clipAction(drone.animations[0]).play()
      const phase = this.rand() * Math.PI * 2
      this.animated.push((dt, t) => {
        mixer.update(dt)
        d.position.y = y + Math.sin(t * 0.7 + phase) * 0.6
        d.position.z = z + Math.sin(t * 0.33 + phase) * 3
        d.rotation.y = t * 0.35 + phase
      })
    }
  }

  // ── 스피드 부스터 발판 ─────────────────────────────────────────────────
  async _boostPads() {
    const [strip, pad] = await Promise.all([
      this.lib.scene(PROP + 'Track_BoostStrip.glb'),
      this.lib.scene(PROP + 'Item_BoostPad_Animated.glb')
    ])
    for (const p of COURSE.pads) {
      for (const dx of [-1.015, 1.015]) {
        for (const dz of [-1.015, 1.015]) {
          const s = this.lib.clone(strip, {shadow: false, receive: true, envIntensity: 1.4})
          s.position.set(p.x + dx, -0.02, p.z + dz)
          s.scale.set(1, 0.42, 1)
          this.group.add(s)
        }
      }
      // 발판 위를 덮는 옅은 청록 발광판 — '빛나는 부스터'로 읽히게
      const glow = new THREE.Mesh(
        new THREE.PlaneGeometry(4.3, 4.3),
        new THREE.MeshBasicMaterial({
          color: 0x74e6ff, transparent: true, opacity: 0.13,
          blending: THREE.AdditiveBlending, depthWrite: false
        })
      )
      glow.rotation.x = -Math.PI / 2
      glow.position.set(p.x, 0.11, p.z)
      this.group.add(glow)
      const phase = this.rand() * Math.PI * 2
      this.animated.push((dt, t) => {
        glow.material.opacity = 0.1 + Math.sin(t * 2.4 + phase) * 0.05
      })
      // 가운데서 빛나는 부스터 아이템(애니메이션)
      const m = this.lib.clone(pad, {shadow: false, receive: false, envIntensity: 1.6})
      m.position.set(p.x, 0.06, p.z)
      m.scale.setScalar(2.6)
      this.group.add(m)
      const mixer = new THREE.AnimationMixer(m)
      if (pad.animations?.length) mixer.clipAction(pad.animations[0]).play()
      this.animated.push((dt) => mixer.update(dt))
    }
  }

  // ── 낮은 허들 ───────────────────────────────────────────────────────────
  async _hurdles() {
    const bale = await this.lib.scene(PROP + 'Hay_Bale.glb')
    const cone = await this.lib.scene(PROP + 'Traffic_Cone.glb')
    for (const h of COURSE.hurdles) {
      const len = h.x1 - h.x0
      const n = Math.max(2, Math.round(len / 1.0))
      const step = len / n
      for (let i = 0; i < n; i++) {
        // 건초더미 0.47m — 뛰어넘으면 발이 스치는 높이
        this._add(bale, {x: h.x0 + step * (i + 0.5), z: h.z, s: 1.0, ry: (i % 2) * 0.1})
      }
      this._add(cone, {x: h.x0 - 0.5, z: h.z, s: 1.3})
      this._add(cone, {x: h.x1 + 0.5, z: h.z, s: 1.3})
    }
  }

  // ── 좌우 회전 장애물 ───────────────────────────────────────────────────
  async _obstacles() {
    const [baseObj, armObj] = await Promise.all([
      this.lib.scene(OBS + 'Spinner_Base.glb'),
      this.lib.scene(OBS + 'Spinner_Arm.glb')
    ])
    for (const sp of COURSE.spinners) {
      const base = this.lib.clone(baseObj, {shadow: true, receive: true})
      base.position.set(sp.x, 0, sp.z)
      base.scale.setScalar(1.15)
      this.group.add(base)
      this.physics.addStaticBox({
        pos: {x: sp.x, y: 0.6, z: sp.z},
        half: {x: 0.9, y: 0.6, z: 0.9},
        entity: {kind: 'static'}
      })

      const pivot = new THREE.Group()
      pivot.position.set(sp.x, 0.95, sp.z)
      pivot.rotation.y = sp.phase
      const arm = this.lib.clone(armObj, {shadow: true, receive: true})
      arm.scale.set(sp.scale ?? 1.15, (sp.scale ?? 1.15) * 0.55, sp.scale ?? 1.15)
      pivot.add(arm)
      this.group.add(pivot)

      const ent = {kind: 'obstacle', name: 'spinner-arm', push: 0.9, x: sp.x, z: sp.z, sign: Math.sign(sp.speed)}
      const kin = this.physics.makeKinematic({
        pos: {x: sp.x, y: 0.95, z: sp.z},
        half: {x: 4.35 * (sp.scale ?? 1.15), y: 0.22, z: 0.33},
        entity: ent
      })
      const angle = (t) => sp.phase + t * sp.speed
      this.moving.push({
        visual: (dt, t) => { pivot.rotation.y = angle(t) },
        physics: (t) => { kin.setPose({x: sp.x, y: 0.95, z: sp.z}, new THREE.Quaternion().setFromAxisAngle(UP, angle(t))) }
      })
    }
  }

  update(dt, t) {
    for (const m of this.moving) m.visual?.(dt, t)
    for (const fn of this.animated) fn(dt, t)
  }

  syncPhysics(t) {
    for (const m of this.moving) m.physics?.(t)
  }
}
