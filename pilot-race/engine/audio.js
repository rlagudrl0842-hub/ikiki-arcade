// pilot/engine/audio.js — 충돌/점프/환호 SFX (보유 CartoonGameKit 253종 중 발췌)
// 브라우저 자동재생 정책 때문에 첫 사용자 입력(또는 캡처 모드의 unlock) 후에만 소리가 난다.
export class Sfx {
  constructor(base = './audio/') {
    this.base = base
    this.ctx = null
    this.buffers = new Map()
    this.enabled = true
    this.master = null
  }

  async init() {
    if (this.ctx) return
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    this.ctx = new Ctx({latencyHint: 'interactive'})
    this.master = this.ctx.createGain()
    this.master.gain.value = 0.55
    this.master.connect(this.ctx.destination)
  }

  async load(names) {
    await this.init()
    if (!this.ctx) return
    await Promise.all(names.map(async (n) => {
      if (this.buffers.has(n)) return
      try {
        const res = await fetch(this.base + n + '.ogg')
        const buf = await res.arrayBuffer()
        const audio = await this.ctx.decodeAudioData(buf)
        this.buffers.set(n, audio)
      } catch (e) {
        // 파일이 없어도 게임은 계속 돈다
      }
    }))
  }

  play(name, {rate = 1, volume = 0.8, pan = 0, detune = 0} = {}) {
    if (!this.enabled || !this.ctx) return
    const buf = this.buffers.get(name)
    if (!buf) return
    if (this.ctx.state === 'suspended') this.ctx.resume()
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    src.detune.value = detune
    const gain = this.ctx.createGain()
    gain.gain.value = volume
    let node = src
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner()
      p.pan.value = Math.max(-1, Math.min(1, pan))
      src.connect(p)
      node = p
    }
    node.connect(gain)
    gain.connect(this.master)
    src.start()
  }

  impact(power = 1, pan = 0) {
    const r = 0.9 + Math.random() * 0.25
    this.play(power > 1.1 ? 'explosion_02' : 'hit_0' + (1 + Math.floor(Math.random() * 4)), {
      rate: r, volume: Math.min(1, 0.45 + power * 0.35), pan
    })
  }

  boing() {
    this.play('boing_0' + (1 + Math.floor(Math.random() * 3)), {rate: 0.9 + Math.random() * 0.3, volume: 0.7})
  }

  whoosh(pan = 0) {
    this.play('swipe_0' + (1 + Math.floor(Math.random() * 3)), {rate: 0.95 + Math.random() * 0.2, volume: 0.5, pan})
  }

  whistle(up = true) {
    this.play(up ? 'whistle_up_01' : 'whistle_down_01', {volume: 0.7})
  }

  thud() {
    this.play('drop_thud_0' + (1 + Math.floor(Math.random() * 2)), {rate: 0.95, volume: 0.65})
  }
}
