// pilot/engine/physics.js — Rapier 3D 물리 세계 (파일럿 v1)
//
// 기존 26차 무대는 좌표 수학식으로 캐릭터를 '칸'에 옮겨 놓았다.
// 여기서는 Rapier 강체가 실제로 밀고·부딪히고·튕긴다.
// 캐릭터: 회전 고정 캡슐(dynamic) — 캐릭터끼리는 충돌하지 않고, 장애물에 맞으면 날아간다
//  - 장애물: kinematic (회전 통나무·해머·푸셔) — 닿은 캐릭터에 운동량을 넘긴다
//  - 바닥/외벽/프레임: static
import * as RAPIER from '../vendor/rapier.mjs?v=20261216g'

export {RAPIER}

let readyPromise = null
export function initRapier() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const mod = RAPIER.default && typeof RAPIER.default.init === 'function' ? RAPIER.default : RAPIER
      await mod.init()
      return mod
    })()
  }
  return readyPromise
}

const V = (x = 0, y = 0, z = 0) => ({x, y, z})

// ── 충돌 그룹 ───────────────────────────────────────────────────────────
// Rapier collision groups: 상위 16비트 = 소속(membership), 하위 16비트 = 충돌 대상(filter).
// 두 콜라이더는 양쪽 필터가 서로를 통과시킬 때만 충돌한다.
//
// 캐릭터 캐릭터끼리 Rapier 강체 충동을 끄면, 24~36개 캡슐이 좁은 공간에서 서로
// 튕기고 밀며 생기던 '부들부들' 진동이 물리적으로 0%가 된다. 간격 유지는
// 조향 separation 힘이 맡는다. 장애물·바닥·외벽과는 그대로 충돌하므로 회전 팔/
// 렉킹볼에 맞으면 예전처럼 날아가서 구른다.
export const GROUP_CHARACTER = 0x0002
const CHAR_GROUPS = ((GROUP_CHARACTER << 16) | 0xfffd) >>> 0   // 캐릭터 비트만 제외

export class PhysicsWorld {
  constructor({gravity = -17.5, timestep = 1 / 60} = {}) {
    this.R = RAPIER
    this.world = new RAPIER.World({x: 0, y: gravity, z: 0})
    // ★ 고정 타임스텝 — 매 프레임 timestep 을 바꾸면 Rapier 솔버가 흔들려
    //   캐릭터 캡슐이 부들부들 떤다. 항상 1/60 로 고정하고 누적으로 스텝 수를 정한다.
    this.world.timestep = timestep
    this.world.integrationParameters.numSolverIterations = 8
    this.timestep = timestep
    this.acc = 0                 // 다음 스텝까지 쌓인 시간
    this.alpha = 0               // prevPos → currPos 보간 계수 (0..1)
    this.stepsLast = 0           // 이번 프레임에 돈 물리 스텝 수
    this.maxSteps = 5            // 프레임 폭주 방지(최대 5스텝 = 83ms)
    this.events = new RAPIER.EventQueue(true)
    this.colliders = new Map()   // handle → entity
    this.bodies = []
    this.interp = []             // 렌더 보간용 위치 기록 [{body, prev, curr}]
    this.contacts = []           // 이번 step 접촉(시작) 목록
  }

  // ── 렌더 보간 ───────────────────────────────────────────────────────────
  // 스텝 직전 위치(prev)와 직후 위치(curr)를 보관해, 화면은 두 위치 사이를
  // alpha 로 이어 그린다. 138Hz/165Hz 처럼 스텝이 0번 도는 프레임에서도
  // 캐릭터가 멈췄다 튀지 않고 연속으로 움직인다.
  trackBody(body) {
    const p = body.translation()
    const rec = {body, prev: {x: p.x, y: p.y, z: p.z}, curr: {x: p.x, y: p.y, z: p.z}}
    this.interp.push(rec)
    return rec
  }

  // 순간이동(경기장 복귀 등) 뒤에는 보간 기록을 현재 위치로 맞춘다(긴 미끄러짐 방지)
  snapBody(rec) {
    if (!rec) return
    const p = rec.body.translation()
    rec.prev.x = rec.curr.x = p.x
    rec.prev.y = rec.curr.y = p.y
    rec.prev.z = rec.curr.z = p.z
  }

  // prev → curr 보간 위치를 out 에 담는다
  sample(rec, out) {
    const a = this.alpha
    out.x = rec.prev.x + (rec.curr.x - rec.prev.x) * a
    out.y = rec.prev.y + (rec.curr.y - rec.prev.y) * a
    out.z = rec.prev.z + (rec.curr.z - rec.prev.z) * a
    return out
  }

  // ── 지형/구조물 ─────────────────────────────────────────────────────────
  addGround(y = 0) {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, y - 1, 0))
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(160, 1, 160).setFriction(0.95).setRestitution(0.02),
      body
    )
    return {body, col}
  }

  addStaticBox({pos, half, quat = null, friction = 0.8, entity = null}) {
    const desc = RAPIER.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z)
    if (quat) desc.setRotation(quat)
    const body = this.world.createRigidBody(desc)
    const cdesc = RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setFriction(friction)
      .setRestitution(0.15)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
    const col = this.world.createCollider(cdesc, body)
    if (entity) this.colliders.set(col.handle, entity)
    return {body, col}
  }

  // kinematic 장애물 — setPose 로 다음 위치/회전을 주면 Rapier 가 속도를 계산해
  // 닿은 캐릭터에 실제로 운동량을 전달한다.
  makeKinematic({pos, half, quat = null, offset = V(), entity = null}) {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, pos.y, pos.z)
    )
    if (quat) body.setRotation(quat, false)
    const cdesc = RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setTranslation(offset.x, offset.y, offset.z)
      .setFriction(0.6)
      .setRestitution(0.35)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
    const col = this.world.createCollider(cdesc, body)
    if (entity) this.colliders.set(col.handle, entity)
    return {
      body,
      col,
      setPose(p, q) {
        if (p) body.setNextKinematicTranslation(V(p.x, p.y, p.z))
        if (q) body.setNextKinematicRotation(q)
      }
    }
  }

  // ── 캐릭터 ──────────────────────────────────────────────────────────────
  makeCharacter({pos, radius = 0.30, halfHeight = 0.24, mass = 1}) {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .lockRotations()
        .setLinearDamping(0.35)
        .setCcdEnabled(true)
    )
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(halfHeight, radius)
        .setFriction(0.35)
        .setRestitution(0.05)
        .setMass(mass)
        // ★ 캐릭터 ↔ 캐릭터 충돌 제거(충돌 마스크 분리) — 물리 진동 원천 차단
        .setCollisionGroups(CHAR_GROUPS)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      body
    )
    const self = {kind: 'character'}
    this.colliders.set(col.handle, self)
    return {body, col, entity: self}
  }

  entityFor(handle) {
    return this.colliders.get(handle) || null
  }

  register(handleEntity, collider) {
    this.colliders.set(collider.handle, handleEntity)
  }

  // ── 진행 ────────────────────────────────────────────────────────────────
  // dt 를 누적해 고정 1/60 스텝을 필요한 만큼만 돌린다.
  // onPreStep(stepDt) 은 매 스텝 직전에 불린다(kinematic 장애물 자세 갱신용).
  step(dt, onCollision, onPreStep) {
    if (!(dt > 0)) return 0
    this.acc += Math.min(dt, 0.05)
    this.contacts.length = 0
    let steps = 0
    while (this.acc >= this.timestep && steps < this.maxSteps) {
      // 스텝 직전 위치 보관 → 보간 시작점
      for (const r of this.interp) {
        r.prev.x = r.curr.x
        r.prev.y = r.curr.y
        r.prev.z = r.curr.z
      }
      if (onPreStep) onPreStep(this.timestep)
      this.world.step(this.events)
      this.events.drainCollisionEvents((h1, h2, started) => {
        if (!started) return
        const a = this.colliders.get(h1)
        const b = this.colliders.get(h2)
        this.contacts.push([a, b])
        if (onCollision) onCollision(a, b, h1, h2)
      })
      // 스텝 직후 위치 → 보간 끝점
      for (const r of this.interp) {
        const p = r.body.translation()
        r.curr.x = p.x
        r.curr.y = p.y
        r.curr.z = p.z
      }
      this.acc -= this.timestep
      steps++
    }
    // 한 프레임에 너무 오래 막혔으면 남은 시간은 버린다(스파이럴 방지)
    if (this.acc > this.timestep) this.acc = this.timestep
    this.stepsLast = steps
    this.alpha = Math.min(1, Math.max(0, this.acc / this.timestep))
    return steps
  }
}
