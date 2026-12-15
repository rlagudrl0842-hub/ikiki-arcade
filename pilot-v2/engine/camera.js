// pilot/engine/camera.js — 추적 카메라 + 트라우마 셰이크 (Vlambeer 방식)
//
// 게임 쪽에서 setPose 로 '원하는 위치/시선'을 주면, 여기서 지수 감쇠로 따라가며
// 충격에 대한 화면 흔들림(trauma^2)을 더한다. 히트스톱은 게임 루프에서 처리.
import * as THREE from 'three'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const damp = (k, dt) => 1 - Math.exp(-k * dt)

export class CameraRig {
  constructor(camera, {traumaDecay = 1.5} = {}) {
    this.camera = camera
    this.pos = camera.position.clone()
    this.look = new THREE.Vector3(0, 1, 0)
    this.trauma = 0
    this.traumaDecay = traumaDecay
    this.fov = camera.fov
    this.fovTarget = camera.fov
    this.t = 0
    this.shot = ''
    this._shakeV = new THREE.Vector3()
    this._tmp = new THREE.Vector3()
  }

  setShot(name) {
    this.shot = name
  }

  addTrauma(v) {
    this.trauma = clamp(this.trauma + v, 0, 1)
  }

  // desired: {pos, look, fov, posLag, lookLag, snap}
  setPose({pos, look, fov = null, posLag = 4.5, lookLag = 7, snap = false}) {
    if (snap) {
      this.pos.copy(pos)
      this.look.copy(look)
    } else {
      const kp = damp(posLag, this._lastDt || 1 / 60)
      const kl = damp(lookLag, this._lastDt || 1 / 60)
      this.pos.lerp(pos, kp)
      this.look.lerp(look, kl)
    }
    if (fov != null) this.fovTarget = fov
  }

  update(dt) {
    this._lastDt = dt
    this.t += dt
    // 감쇠 경로에도 상한을 둔다 — dt 가 음수로 들어오면 trauma 가 1을 넘겨
    // 흔들림(0.42 × trauma²)이 카메라를 경기장 밖으로 날려 화면이 검게 되는 것을 막는다.
    this.trauma = clamp(this.trauma - this.traumaDecay * dt, 0, 1)

    // 트라우마 셰이크 — 축마다 다른 주기의 사인 합(노이즈 대용, 결정론적)
    const s = this.trauma * this.trauma
    const t = this.t * 26
    this._shakeV.set(
      (Math.sin(t * 1.13) + Math.sin(t * 2.71) * 0.6) * 0.42 * s,
      (Math.sin(t * 1.71 + 1.7) + Math.sin(t * 3.11) * 0.5) * 0.32 * s,
      (Math.sin(t * 0.97 + 3.1) + Math.sin(t * 2.33) * 0.4) * 0.24 * s
    )

    this.camera.position.copy(this.pos).add(this._shakeV)
    this._tmp.copy(this.look)
    this._tmp.x += this._shakeV.x * 1.6
    this._tmp.y += this._shakeV.y * 1.6
    this.camera.lookAt(this._tmp)

    // 흔들림 회전(살짝 롤)
    this.camera.rotateZ(Math.sin(this.t * 21.0) * 0.012 * s)

    this.fov += (this.fovTarget - this.fov) * damp(3.5, dt)
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov
      this.camera.updateProjectionMatrix()
    }
  }
}
