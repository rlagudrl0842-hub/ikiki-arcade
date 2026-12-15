// pilot/engine/hud.js — 방송형 HUD (DOM). 3D 화면을 가리지 않을 만큼만.
export class Hud {
  constructor(root = document.getElementById('hud')) {
    this.root = root
    root.innerHTML = `
      <div class="ph-top">
        <div class="ph-card ph-left">
          <div class="ph-round">ROUND 02</div>
          <div class="ph-title">장애물 서바이벌</div>
          <div class="ph-sub">OBSTACLE SURVIVAL · IKIKI FUN ROUND</div>
        </div>
        <div class="ph-card ph-right">
          <div class="ph-stat"><b id="ph-time">00:15</b><span>TIME</span></div>
          <div class="ph-divider"></div>
          <div class="ph-stat"><b id="ph-alive">24</b><span>생존</span></div>
          <div class="ph-divider"></div>
          <div class="ph-stat"><b id="ph-fps">--</b><span>FPS</span></div>
        </div>
      </div>
      <div class="ph-feed" id="ph-feed"></div>
      <div class="ph-vignette"></div>
    `
    this.time = root.querySelector('#ph-time')
    this.alive = root.querySelector('#ph-alive')
    this.fps = root.querySelector('#ph-fps')
    this.feed = root.querySelector('#ph-feed')
    this.msgs = []
  }

  set({time = 0, alive = 0, total = 0, fps = null} = {}) {
    const t = Math.max(0, Math.floor(time))
    const mm = String(Math.floor(t / 60)).padStart(2, '0')
    const ss = String(t % 60).padStart(2, '0')
    this.time.textContent = `${mm}:${ss}`
    this.alive.textContent = `${alive}`
    this.alive.classList.toggle('warn', total > 0 && alive / total < 0.5)
    if (fps !== null && this.fps) this.fps.textContent = `${Math.round(fps)}`
  }

  message(text) {
    while (this.feed.children.length >= 3) this.feed.lastChild.remove()
    const el = document.createElement('div')
    el.className = 'ph-msg'
    el.textContent = text
    this.feed.prepend(el)
    setTimeout(() => el.classList.add('out'), 2400)
    setTimeout(() => el.remove(), 3400)
  }
}
