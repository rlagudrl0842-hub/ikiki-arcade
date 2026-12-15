// pilot/engine/physics.js — Rapier 3D 물리 세계 (파일럿 v1)
//
// 기존 26차 무대는 좌표 수학식으로 캐릭터를 '칸'에 옮겨 놓았다.
// 여기서는 Rapier 강체가 실제로 밀고·부딪히고·튕긴다.
//  - 캐릭터: 회전 고정 캡슐(dynamic) — 서로 겹치지 않고 밀려난다
//  - 장애물: kinematic (회전 통나무·해머·푸셔) — 닿은 캐릭터에 운동량을 넘긴다
//  - 바닥/외벽/프레임: static
import * as RAPIER from '../vendor/rapier.mjs'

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

export class PhysicsWorld {
  constructor({gravity = -17.5, timestep = 1 / 60} = {}) {
    this.R = RAPIER
    this.world = new RAPIER.World({x: 0, y: gravity, z: 0})
    this.world.timestep = timestep
    this.world.integrationParameters.numSolverIterations = 6
    this.timestep = timestep
    this.acc = 0
    this.events = new RAPIER.EventQueue(true)
    this.colliders = new Map()   // handle → entity
    this.bodies = []
    this.contacts = []           // 이번 step 접촉(시작) 목록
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
        .setRestitution(0.2)
        .setMass(mass)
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
  step(dt, onCollision) {
    if (dt <= 0) return 0
    // 60Hz/120Hz/144Hz 어떤 주사율에서도 0스텝/2스텝 끊김 없이 매 프레임 부드럽게 진행
    const clamped = Math.min(dt, 1 / 24)
    const substeps = clamped > 1 / 45 ? 2 : 1
    const subDt = clamped / substeps
    this.world.timestep = subDt
    this.contacts.length = 0
    for (let s = 0; s < substeps; s++) {
      this.world.step(this.events)
      this.events.drainCollisionEvents((h1, h2, started) => {
        if (!started) return
        const a = this.colliders.get(h1)
        const b = this.colliders.get(h2)
        this.contacts.push([a, b])
        if (onCollision) onCollision(a, b, h1, h2)
      })
    }
    return substeps
  }
}
