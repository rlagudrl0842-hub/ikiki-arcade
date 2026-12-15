// pilot/engine/fx.js — 충돌 파티클·충격 링·먼지 (파일럿 v1)
import * as THREE from 'three'

const MAX_PARTICLES = 420

function dustTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31)
  grad.addColorStop(0, 'rgba(255,255,255,0.95)')
  grad.addColorStop(0.45, 'rgba(255,255,255,0.35)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

export class FX {
  constructor(scene, {seedRandom = Math.random} = {}) {
    this.scene = scene
    this.rand = seedRandom
    this.parts = []

    const geo = new THREE.IcosahedronGeometry(1, 0)
    const mat = new THREE.MeshStandardMaterial({
      roughness: 0.45, metalness: 0.0, flatShading: true, envMapIntensity: 1.2
    })
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.castShadow = true
    this.mesh.frustumCulled = false
    this.mesh.count = MAX_PARTICLES
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3)
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage)
    scene.add(this.mesh)

    const dummy = new THREE.Object3D()
    dummy.scale.setScalar(0)
    dummy.updateMatrix()
    for (let i = 0; i < MAX_PARTICLES; i++) this.mesh.setMatrixAt(i, dummy.matrix)
    this.mesh.instanceMatrix.needsUpdate = true
    this._dummy = dummy

    // 충격 링
    this.rings = []
    const ringGeo = new THREE.RingGeometry(0.75, 1.0, 40)
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: 0xffe6bd, transparent: true, opacity: 0, side: THREE.DoubleSide,
          depthWrite: false, blending: THREE.AdditiveBlending
        })
      )
      m.rotation.x = -Math.PI / 2
      m.visible = false
      scene.add(m)
      this.rings.push({mesh: m, life: 0, max: 1, scale: 1})
    }

    // 먼지(빌보드)
    this.dustTex = dustTexture()
    this.dusts = []
    for (let i = 0; i < 16; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.dustTex, transparent: true, opacity: 0, depthWrite: false,
        color: 0xd9c4a4
      }))
      s.visible = false
      scene.add(s)
      this.dusts.push({sprite: s, life: 0, max: 1, vy: 0, grow: 1})
    }

    this._c = new THREE.Color()
  }

  burst(pos, {
    count = 12, color = 0xffd27a, speed = 4.2, up = 3.4, size = 0.10,
    spread = 1, life = 0.7, gravity = -18
  } = {}) {
    for (let i = 0; i < count; i++) {
      if (this.parts.length >= MAX_PARTICLES) this.parts.shift()
      const a = this.rand() * Math.PI * 2
      const r = this.rand() * spread
      const sp = speed * (0.45 + this.rand() * 0.9)
      this.parts.push({
        p: new THREE.Vector3(pos.x, pos.y, pos.z),
        v: new THREE.Vector3(Math.cos(a) * sp * r, up * (0.5 + this.rand()), Math.sin(a) * sp * r),
        life: life * (0.65 + this.rand() * 0.6),
        max: life,
        size: size * (0.6 + this.rand() * 0.9),
        g: gravity,
        color
      })
    }
  }

  ring(pos, {color = 0xffdca8, scale = 3.2, life = 0.42} = {}) {
    const slot = this.rings.find((r) => r.life <= 0) || this.rings[0]
    slot.life = life
    slot.max = life
    slot.scale = scale
    slot.mesh.position.set(pos.x, pos.y + 0.06, pos.z)
    slot.mesh.material.color.setHex(color)
    slot.mesh.visible = true
  }

  dust(pos, {scale = 2.4, life = 0.85, color = 0xd9c4a4} = {}) {
    const slot = this.dusts.find((d) => d.life <= 0) || this.dusts[0]
    slot.life = life
    slot.max = life
    slot.grow = scale
    slot.sprite.position.set(pos.x, pos.y + 0.25, pos.z)
    slot.sprite.material.color.setHex(color)
    slot.sprite.scale.setScalar(scale * 0.4)
    slot.sprite.visible = true
  }

  update(dt, camera) {
    let n = 0
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]
      p.life -= dt
      if (p.life <= 0) {
        this.parts.splice(i, 1)
        continue
      }
      p.v.y += p.g * dt
      p.v.multiplyScalar(1 - 0.9 * dt)
      p.p.addScaledVector(p.v, dt)
      if (p.p.y < 0.04) {
        p.p.y = 0.04
        p.v.y *= -0.32
        p.v.x *= 0.7
        p.v.z *= 0.7
      }
    }
    for (const p of this.parts) {
      const k = Math.max(0, p.life / p.max)
      const s = p.size * (0.35 + k * 0.85)
      this._dummy.position.copy(p.p)
      this._dummy.rotation.set(p.p.x * 2.1, p.p.y * 1.7, p.p.z * 1.3)
      this._dummy.scale.setScalar(s)
      this._dummy.updateMatrix()
      this.mesh.setMatrixAt(n, this._dummy.matrix)
      this._c.setHex(p.color)
      this.mesh.setColorAt(n, this._c)
      n++
    }
    this.mesh.count = n || 1
    if (n === 0) {
      this._dummy.scale.setScalar(0)
      this._dummy.updateMatrix()
      this.mesh.setMatrixAt(0, this._dummy.matrix)
    }
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true

    for (const r of this.rings) {
      if (r.life <= 0) {
        if (r.mesh.visible) r.mesh.visible = false
        continue
      }
      r.life -= dt
      const k = Math.max(0, r.life / r.max)
      const grow = 1 + (1 - k) * 1.6
      r.mesh.scale.setScalar(r.scale * grow)
      r.mesh.material.opacity = k * 0.85
      if (r.life <= 0) r.mesh.visible = false
    }

    for (const d of this.dusts) {
      if (d.life <= 0) {
        if (d.sprite.visible) d.sprite.visible = false
        continue
      }
      d.life -= dt
      const k = Math.max(0, d.life / d.max)
      d.sprite.scale.setScalar(d.grow * (1.5 - k * 0.55))
      d.sprite.material.opacity = k * 0.55
      d.sprite.position.y += dt * 0.5
      if (d.life <= 0) d.sprite.visible = false
    }
  }
}
