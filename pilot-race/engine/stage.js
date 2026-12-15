// pilot/engine/stage.js — 무대 (저작 GLB 조립, 코드 박스 금지)
//
// 보유 키트(GL B)만으로 경기장을 세운다.
//   · 바닥: LowPoly Racing Kit 의 실제 아스팔트 타일 8×8 (3×3 = 24m)
//   · 잔디: Poly Haven CC0 텍스처(디퓨즈/노멀/러프)를 깐 대지
//   · 관중석·아치·조명탑·깃발·타이어·트로피 등 47종 소품
//   · 장애물: LowPoly Obstacle Course Kit (회전 팔·해머·진자구)
// 배치표는 아래 LAYOUT 하나만 고치면 70종 어디서나 재사용된다.
import * as THREE from 'three'

const PROP = './assets/models/props/'
const TRACK = './assets/models/track/'
const OBS = './assets/models/obstacle/'

// 경기장 규격(미터) — 8m 타일 3×3
export const ARENA = {
  half: 12,        // 바닥 반폭 (24×24m)
  rail: 12.25,     // 가드레일
  wall: 12.45,     // 물리 외벽
  play: 11.1       // 군중 활동 반경
}

const deg = (d) => (d * Math.PI) / 180
const UP = new THREE.Vector3(0, 1, 0)

export class Stage {
  constructor({lib, scene, physics, rand = Math.random}) {
    this.lib = lib
    this.scene = scene
    this.physics = physics
    this.rand = rand
    this.group = new THREE.Group()
    this.group.name = 'stage'
    scene.add(this.group)
    this.avoid = []          // 군중 조향 회피 영역
    this.animated = []       // 매 프레임 갱신할 소품
    this.moving = []         // kinematic 물리 갱신
    this.lands = []          // 그림자·조명 참고용 랜드마크
  }

  async build() {
    await Promise.all([
      this._ground(),
      this._arenaFloor(),
      this._perimeter(),
      this._stands(),
      this._lights(),
      this._props(),
      this._scenery()
    ])
    await this._obstacles()
    return this
  }

  // ── 대지(잔디) ──────────────────────────────────────────────────────────
  async _ground() {
    const [diff, nor, rough] = await Promise.all([
      this.lib.texture('./env/aerial_grass_rock_diff_1k.jpg', {repeat: [120, 120]}),
      this.lib.texture('./env/aerial_grass_rock_nor_gl_1k.jpg', {srgb: false, repeat: [120, 120]}),
      this.lib.texture('./env/aerial_grass_rock_rough_1k.jpg', {srgb: false, repeat: [120, 120]})
    ])
    const mat = new THREE.MeshStandardMaterial({
      map: diff, normalMap: nor, roughnessMap: rough,
      roughness: 1.0, metalness: 0.0, color: 0x8fa06a, envMapIntensity: 0.5
    })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(700, 700, 1, 1), mat)
    mesh.rotation.x = -Math.PI / 2
    mesh.receiveShadow = true
    mesh.position.y = -0.02
    this.group.add(mesh)
  }

  // ── 경기장 바닥 ────────────────────────────────────────────────────────
  // 실제 아스팔트 텍스처(Poly Haven CC0)를 깐 24×24 판 + 트랙 페인트 표식
  async _arenaFloor() {
    const [diff, nor, rough] = await Promise.all([
      this.lib.texture('./env/asphalt_02_diff_1k.jpg', {repeat: [3, 3]}),
      this.lib.texture('./env/asphalt_02_nor_gl_1k.jpg', {srgb: false, repeat: [3, 3]}),
      this.lib.texture('./env/asphalt_02_rough_1k.jpg', {srgb: false, repeat: [3, 3]})
    ])
    const mat = new THREE.MeshStandardMaterial({
      map: diff, normalMap: nor, roughnessMap: rough,
      color: 0x8d8d92, roughness: 0.95, metalness: 0.0, envMapIntensity: 0.7
    })
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24, 1, 1), mat)
    floor.rotation.x = -Math.PI / 2
    floor.position.y = 0.001
    floor.receiveShadow = true
    this.group.add(floor)
    this.floor = floor

    // 트랙 페인트(실제 Start_Finish 타일을 얇게 깔아 표식처럼)
    const finish = await this.lib.scene(TRACK + 'Start_Finish_Asphalt.glb')
    for (const z of [-9.7, 9.7]) {
      const f = this.lib.clone(finish, {shadow: false, receive: true, envIntensity: 0.6})
      f.position.set(0, 0.008, z)
      f.scale.set(0.6, 1, 0.14)
      this.group.add(f)
    }

    // 외곽 페인트 라인(얇은 흰 띠 — 바닥 판 위에 붙는다)
    const paint = new THREE.MeshStandardMaterial({color: 0xf2efe6, roughness: 0.9, metalness: 0})
    for (const [w, d, x, z] of [[23.2, 0.28, 0, -11.5], [23.2, 0.28, 0, 11.5], [0.28, 23.2, -11.5, 0], [0.28, 23.2, 11.5, 0]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), paint)
      m.rotation.x = -Math.PI / 2
      m.position.set(x, 0.012, z)
      m.receiveShadow = true
      this.group.add(m)
    }
  }

  // ── 외곽 가드레일 ───────────────────────────────────────────────────────
  async _perimeter() {
    const rail = await this.lib.scene(PROP + 'Guardrail.glb')
    const barrier = await this.lib.scene(PROP + 'JerseyBarrier.glb')
    const H = ARENA.rail
    for (const [axis, sign] of [['x', -1], ['x', 1], ['z', -1], ['z', 1]]) {
      for (let i = 0; i < 6; i++) {
        const u = -9.5 + i * 3.8
        const r = this.lib.clone(rail, {shadow: true, receive: true})
        const b = this.lib.clone(barrier, {shadow: true, receive: true})
        if (axis === 'z') {
          r.position.set(u, 0, H * sign)
          r.rotation.y = sign > 0 ? Math.PI : 0
          b.position.set(u, 0, (H - 0.42) * sign)
          b.rotation.y = sign > 0 ? Math.PI : 0
        } else {
          r.position.set(H * sign, 0, u)
          r.rotation.y = (Math.PI / 2) * sign
          b.position.set((H - 0.42) * sign, 0, u)
          b.rotation.y = (Math.PI / 2) * sign
        }
        this.group.add(r, b)
      }
    }
    // 물리 외벽
    const w = ARENA.wall
    const half = {x: w, y: 1.4, z: 0.22}
    this.physics.addStaticBox({pos: {x: 0, y: 0.9, z: -w}, half})
    this.physics.addStaticBox({pos: {x: 0, y: 0.9, z: w}, half})
    this.physics.addStaticBox({pos: {x: -w, y: 0.9, z: 0}, half: {x: 0.22, y: 1.4, z: w}})
    this.physics.addStaticBox({pos: {x: w, y: 0.9, z: 0}, half: {x: 0.22, y: 1.4, z: w}})
  }

  // ── 관중석 ──────────────────────────────────────────────────────────────
  async _stands() {
    const covered = await this.lib.scene(PROP + 'Grandstand_Covered.glb')
    const small = await this.lib.scene(PROP + 'Grandstand.glb')
    const fence = await this.lib.scene(PROP + 'Catch_Fence.glb')

    for (const [x, z, ry] of [[-6.5, -20.5, 0], [6.5, -20.5, 0], [-7, 20.5, Math.PI], [7, 20.5, Math.PI]]) {
      const g = this.lib.clone(covered, {shadow: true, receive: true})
      g.position.set(x, 0, z)
      g.rotation.y = ry
      this.group.add(g)
    }
    for (const [x, z, ry] of [[-20.5, 2, Math.PI / 2], [20.5, -2, -Math.PI / 2]]) {
      for (let i = 0; i < 3; i++) {
        const g = this.lib.clone(small, {shadow: true, receive: true})
        g.scale.setScalar(2.4)
        g.position.set(x, 0, z + (i - 1) * 4.8)
        g.rotation.y = ry
        this.group.add(g)
      }
    }
    for (const [x, z, ry] of [[-6.5, -25.2, 0], [6.5, -25.2, 0], [-7, 25.2, Math.PI], [7, 25.2, Math.PI]]) {
      const f = this.lib.clone(fence, {shadow: true, receive: true})
      f.position.set(x, 0, z)
      f.rotation.y = ry
      this.group.add(f)
    }
  }

  // ── 조명탑 ──────────────────────────────────────────────────────────────
  async _lights() {
    const tower = await this.lib.scene(PROP + 'Light_Tower.glb')
    for (const [x, z] of [[-16, -16], [16, -16], [-16, 16], [16, 16]]) {
      const t = this.lib.clone(tower, {shadow: true, receive: true})
      t.position.set(x, 0, z)
      t.rotation.y = Math.atan2(-x, -z)
      this.group.add(t)
    }
    const flood = await this.lib.scene(PROP + 'Floodlight.glb')
    for (const [x, z] of [[-12.5, 7], [12.5, -7], [-5, 12.4], [5, -12.4]]) {
      const f = this.lib.clone(flood, {shadow: true, receive: true})
      f.scale.setScalar(1.5)
      f.position.set(x, 0, z)
      f.rotation.y = Math.atan2(-x, -z)
      this.group.add(f)
    }
  }

  // ── 소품 ────────────────────────────────────────────────────────────────
  async _props() {
    const names = ['Inflatable_Arch', 'Start_Gantry', 'Banner_Race', 'Flag_Pole_Checkered',
      'BalloonArch', 'Billboard', 'Scoreboard', 'Podium', 'Trophy', 'Tire_Wall', 'Tire_Stack',
      'Hay_Bale', 'Traffic_Cone', 'Pit_Tent', 'CommentatorTower', 'StartLights', 'Distance_Board_100']
    const loaded = await Promise.all(names.map((n) => this.lib.scene(PROP + n + '.glb')))
    const M = Object.fromEntries(names.map((n, i) => [n, loaded[i]]))

    const add = (obj, {x = 0, y = 0, z = 0, ry = 0, s = 1, rx = 0} = {}) => {
      const o = this.lib.clone(obj, {shadow: true, receive: true})
      o.position.set(x, y, z)
      o.rotation.set(rx, ry, 0)
      o.scale.setScalar(s)
      this.group.add(o)
      return o
    }

    add(M.Start_Gantry, {x: 0, z: -13.65, s: 0.92})
    add(M.Inflatable_Arch, {x: 0, z: 13.9, ry: Math.PI, s: 0.8})
    add(M.BalloonArch, {x: -9.6, z: 13.2, ry: deg(-20), s: 2.2})
    add(M.BalloonArch, {x: 9.6, z: 13.2, ry: deg(20), s: 2.2})
    add(M.StartLights, {x: 0, z: -10.2, s: 1.6})

    for (const [x, z, ry] of [[-8.4, -12.1, 0], [8.4, -12.1, 0], [-8.4, 12.1, Math.PI], [8.4, 12.1, Math.PI]]) {
      add(M.Banner_Race, {x, z, y: 0.95, ry, s: 1.1})
    }
    for (let i = 0; i < 7; i++) {
      const t = i / 6
      add(M['Flag_Pole_Checkered'], {x: -13.6 + t * 27.2, z: -15.2, s: 1.4})
      add(M['Flag_Pole_Checkered'], {x: -13.6 + t * 27.2, z: 15.2, s: 1.4, ry: Math.PI})
    }
    add(M.Billboard, {x: -17.4, z: -10.5, y: 0.5, ry: deg(24), s: 1.9})
    add(M.Billboard, {x: 17.4, z: 10.5, y: 0.5, ry: deg(204), s: 1.9})
    add(M.Scoreboard, {x: -17.2, z: -1.5, y: 0.7, ry: deg(78), s: 2.0})
    add(M.CommentatorTower, {x: 14.8, z: -10.5, ry: deg(-72), s: 1.7})
    add(M.Pit_Tent, {x: -19, z: -8, ry: deg(12), s: 1.5})
    add(M.Pit_Tent, {x: 19, z: 9, ry: deg(-160), s: 1.5})

    add(M.Podium, {x: -9.9, z: 9.7, ry: deg(-34), s: 1.25})
    add(M.Trophy, {x: -9.9, z: 9.7, y: 1.05, ry: deg(20), s: 1.0})

    for (const [x, z, ry] of [[-11.7, 5.0, 0], [11.7, -5.0, Math.PI]]) add(M.Tire_Wall, {x, z, ry, y: 0.02})
    for (const [x, z] of [[-11.85, -3.2], [11.85, 3.2], [-3.4, 11.85], [3.4, -11.85]]) add(M.Tire_Stack, {x, z, s: 1.2})
    for (const [x, z, ry] of [[-11.9, 8.0, 0.3], [11.9, -8.0, -0.2]]) add(M.Hay_Bale, {x, z, ry})
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2 + 0.2
      add(M.Traffic_Cone, {x: Math.cos(a) * 11.95, z: Math.sin(a) * 11.95, ry: a, s: 1.15})
    }
    add(M.Distance_Board_100, {x: 12.0, z: 6.5, y: 0.5, ry: deg(-40), s: 1.2})
  }

  // ── 원경(숲·열기구·드론) ────────────────────────────────────────────────
  async _scenery() {
    const [tree, bush, balloon, drone] = await Promise.all([
      'Tree', 'Bush', 'HotAirBalloon_Animated', 'CameraDrone_Animated'
    ].map((n) => this.lib.scene(PROP + n + '.glb')))

    for (let i = 0; i < 120; i++) {
      const a = this.rand() * Math.PI * 2
      const r = 26 + this.rand() * 60
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      if (Math.abs(x) < 21 && Math.abs(z) < 24) continue
      const t = this.lib.clone(tree, {shadow: true, receive: true})
      const s = 2.0 + this.rand() * 2.8
      t.scale.setScalar(s)
      t.position.set(x, 0, z)
      t.rotation.y = this.rand() * Math.PI * 2
      this.group.add(t)
      if (this.rand() < 0.5) {
        const b = this.lib.clone(bush, {shadow: true, receive: true})
        b.scale.setScalar(s * 0.75)
        b.position.set(x + (this.rand() - 0.5) * 3.5, 0, z + (this.rand() - 0.5) * 3.5)
        this.group.add(b)
      }
    }

    for (const [x, y, z, s] of [[-46, 22, -62, 3.6], [58, 28, -50, 3.0], [34, 18, 70, 2.6]]) {
      const b = this.lib.clone(balloon, {shadow: false, receive: false})
      b.scale.setScalar(s)
      b.position.set(x, y, z)
      this.group.add(b)
      const mixer = new THREE.AnimationMixer(b)
      if (balloon.animations?.length) mixer.clipAction(balloon.animations[0]).play()
      this.animated.push((dt) => mixer.update(dt))
    }

    for (const [x, y, z] of [[-7, 6.2, 5], [8, 5.6, -6]]) {
      const d = this.lib.clone(drone, {shadow: true, receive: false})
      d.scale.setScalar(1.7)
      d.position.set(x, y, z)
      this.group.add(d)
      const mixer = new THREE.AnimationMixer(d)
      if (drone.animations?.length) mixer.clipAction(drone.animations[0]).play()
      const phase = this.rand() * Math.PI * 2
      this.animated.push((dt, t) => {
        mixer.update(dt)
        d.position.y = y + Math.sin(t * 0.7 + phase) * 0.5
        d.rotation.y = t * 0.35 + phase
      })
    }
  }

  // ── 장애물(물리 장애물) ─────────────────────────────────────────────────
  async _obstacles() {
    const names = ['Spinner_Arm', 'Spinner_Base', 'Hammer_Frame', 'Hammer_Swing', 'Pendulum_Ball', 'Laser_Gate', 'Rotating_Disc', 'Rotating_Log', 'Pillar_Cyan']
    const loaded = await Promise.all(names.map((n) => this.lib.scene(OBS + n + '.glb')))
    const M = Object.fromEntries(names.map((n, i) => [n, loaded[i]]))

    // 스피너 하나를 세우는 헬퍼 — 베이스 고정, 팔은 kinematic 회전
    const spinner = ({x, z, speed, phase = 0, scale = 1, arms = [{y: 0.95, s: 0.9, collide: true}]}) => {
      const base = this.lib.clone(M.Spinner_Base, {shadow: true, receive: true})
      base.position.set(x, 0, z)
      base.scale.setScalar(scale)
      this.group.add(base)

      this.physics.addStaticBox({
        pos: {x, y: 0.6 * scale, z},
        half: {x: 0.8 * scale, y: 0.6 * scale, z: 0.8 * scale},
        entity: {kind: 'static'}
      })

      for (const arm of arms) {
        const pivot = new THREE.Group()
        pivot.position.set(x, arm.y, z)
        pivot.rotation.y = phase
        const a = this.lib.clone(M.Spinner_Arm, {shadow: true, receive: true})
        a.scale.setScalar(arm.s * scale)
        pivot.add(a)
        this.group.add(pivot)
        if (arm.collide) {
          const ent = {kind: 'obstacle', name: 'spinner-arm', push: 1.0, x, z, sign: Math.sign(speed)}
          const kin = this.physics.makeKinematic({
            pos: {x, y: arm.y, z},
            half: {x: 3.9 * arm.s * scale, y: 0.22, z: 0.3 * arm.s * scale},
            entity: ent
          })
          const armAngle = (t) => phase + t * speed
          this.moving.push({
            // 화면은 렌더 프레임마다, 물리 기구는 고정 스텝마다 갱신한다
            // (물리 스텝은 1/60 고정이라 렌더 주기로 자세를 주면 스텝당 이동량이 튄다)
            visual: (dt, t) => {
              pivot.rotation.y = armAngle(t)
            },
            physics: (t) => {
              kin.setPose({x, y: arm.y, z}, new THREE.Quaternion().setFromAxisAngle(UP, armAngle(t)))
            }
          })
        } else {
          // 머리 위로 지나가는 높은 팔(시각 전용) — 속도만 다르게
          this.moving.push({visual: (dt, t) => { pivot.rotation.y = phase - t * speed * 1.35 }})
        }
      }
      this.avoid.push({x, z, r: 1.35 * scale, avoid: 2.7})
    }

    // 1) 중앙 — 낮은 팔 + 머리 위 높은 팔(2단)
    spinner({x: 0, z: 0, speed: 1.05, arms: [{y: 0.95, s: 0.95, collide: true}, {y: 1.95, s: 0.72, collide: false}]})
    // 2) 대각 모서리 스피너(반대 방향)
    spinner({x: -8.4, z: -7.6, speed: -1.2, phase: 1.1, scale: 0.72})
    spinner({x: 8.4, z: 7.6, speed: 1.15, phase: 2.4, scale: 0.72})

    // 3) 렉킹볼 — 프레임에 매달린 큰 쇠공이 군중 흐름 안쪽을 쓸고 지나간다(군중 반경 10.5 안쪽)
    for (const [x, z, ry, amp, speed, phase] of [[-7.0, 6.5, Math.PI / 2, 0.72, 1.35, 0], [7.0, -6.5, -Math.PI / 2, 0.74, 1.25, 1.2]]) {
      const f = this.lib.clone(M.Hammer_Frame, {shadow: true, receive: true})
      f.position.set(x, 0, z)
      f.rotation.y = ry
      f.scale.setScalar(1.12)
      this.group.add(f)

      const hinge = 5.2 * 1.12
      const pivot = new THREE.Group()
      pivot.position.set(x, hinge, z)
      pivot.rotation.y = ry
      const ball = this.lib.clone(M.Pendulum_Ball, {shadow: true, receive: true})
      ball.scale.setScalar(1.25)
      // 쇠공이 바닥에 박히지 않고 캐릭터(1.2m) 높이를 쓸고 지나가도록 매달린 길이를 줄인다
      ball.position.y = -0.75
      pivot.add(ball)
      this.group.add(pivot)

      this.physics.addStaticBox({pos: {x, y: 2.6, z}, half: {x: 0.3, y: 2.9, z: 2.0}, entity: {kind: 'static'}, quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry)})
      const ent = {kind: 'obstacle', name: 'hammer', push: 1.8, x, z, ry}
      const kin = this.physics.makeKinematic({
        pos: {x, y: hinge, z},
        half: {x: 0.85, y: 1.15, z: 0.85},
        offset: {x: 0, y: -4.45, z: 0},
        entity: ent
      })
      const hammerAngle = (t) => Math.sin(t * speed + phase) * amp
      this.moving.push({
        visual: (dt, t) => {
          pivot.rotation.z = hammerAngle(t)
        },
        physics: (t) => {
          const qy = new THREE.Quaternion().setFromAxisAngle(UP, ry)
          const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), hammerAngle(t))
          kin.setPose({x, y: hinge, z}, qy.multiply(qz))
        }
      })
      this.avoid.push({x, z, r: 1.7, avoid: 2.6})
    }

    // 4) 레이저 게이트 — 관문형 장식
    for (const [x, z, ry] of [[-11.2, 0.2, Math.PI / 2], [11.2, -0.2, -Math.PI / 2]]) {
      const g = this.lib.clone(M.Laser_Gate, {shadow: true, receive: true})
      g.position.set(x, 0, z)
      g.rotation.y = ry
      g.scale.setScalar(0.9)
      this.group.add(g)
    }

    // 6) 외곽 통나무 세트 — 장식
    const log = this.lib.clone(M.Rotating_Log, {shadow: true, receive: true})
    log.position.set(-15.4, 0, 11.8)
    log.rotation.y = deg(28)
    this.group.add(log)
  }

  // 렌더 프레임마다: 시각 연출(회전·애니메이션)만
  update(dt, t) {
    for (const m of this.moving) m.visual?.(dt, t)
    for (const fn of this.animated) fn(dt, t)
  }

  // 물리 고정 스텝마다: kinematic 장애물의 실제 충돌 자세
  syncPhysics(t) {
    for (const m of this.moving) m.physics?.(t)
  }
}
