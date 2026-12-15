// pilot-race/engine/hud.js — 트랙 레이스 방송형 HUD
//
//   · 좌상단: 라운드 · 종목명
//   · 우상단: 경과 시간 / 선두 거리 / 결승 인원 / FPS
//   · 우측: 실시간 1~5등 순위표
//   · 캐릭터 머리 위: 팀·이름표(화면 좌표로 투영, 겹치면 자동 숨김 · 선두 강조)
//   · 중앙: 3·2·1 카운트다운 / GO! / 1·2·3등 결과
import * as THREE from 'three'

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

export class Hud {
  constructor(root = document.getElementById('hud')) {
    this.root = root
    root.innerHTML = `
      <div class="ph-top">
        <div class="ph-card ph-left">
          <div class="ph-round">ROUND 03</div>
          <div class="ph-title">달리기 트랙 레이스</div>
          <div class="ph-sub">TRACK RACE 100M · IKIKI FUN ROUND</div>
        </div>
        <div class="ph-card ph-right">
          <div class="ph-stat"><b id="ph-time">00:00</b><span>TIME</span></div>
          <div class="ph-divider"></div>
          <div class="ph-stat"><b id="ph-dist">0m</b><span>선두</span></div>
          <div class="ph-divider"></div>
          <div class="ph-stat"><b id="ph-fin">0/30</b><span>결승</span></div>
          <div class="ph-divider"></div>
          <div class="ph-stat"><b id="ph-fps">--</b><span>FPS</span></div>
        </div>
      </div>
      <div class="ph-board" id="ph-board">
        <div class="bd-h">LIVE RANKING</div>
        ${[1, 2, 3, 4, 5].map(() => `
          <div class="bd-row">
            <span class="bd-rk"></span>
            <span class="bd-nm"></span>
            <span class="bd-gap"></span>
          </div>`).join('')}
      </div>
      <div class="ph-tags" id="ph-tags"></div>
      <div class="ph-center" id="ph-center"></div>
      <div class="ph-results" id="ph-results"></div>
      <div class="ph-feed" id="ph-feed"></div>
      <div class="ph-vignette"></div>
      <div class="ph-fade" id="ph-fade"></div>
    `
    this.el = {
      time: root.querySelector('#ph-time'),
      dist: root.querySelector('#ph-dist'),
      fin: root.querySelector('#ph-fin'),
      fps: root.querySelector('#ph-fps'),
      board: root.querySelector('#ph-board'),
      tags: root.querySelector('#ph-tags'),
      center: root.querySelector('#ph-center'),
      results: root.querySelector('#ph-results'),
      feed: root.querySelector('#ph-feed'),
      fade: root.querySelector('#ph-fade')
    }
    this.boardRows = [...this.el.board.querySelectorAll('.bd-row')].map((row) => ({
      row,
      rk: row.querySelector('.bd-rk'),
      nm: row.querySelector('.bd-nm'),
      gap: row.querySelector('.bd-gap')
    }))
    this.tags = new Map()
    this._v = new THREE.Vector3()
    this._v2 = new THREE.Vector3()
    this._fwd = new THREE.Vector3()
    this._lastCenter = null
    this._lastResults = ''
    this._nextEl = null
  }

  // ── 머리 위 이름표 요소 만들기 ─────────────────────────────────────────
  addRunners(list) {
    this.el.tags.innerHTML = ''
    this.tags.clear()
    for (const r of list) {
      const el = document.createElement('div')
      el.className = 'tag'
      el.style.setProperty('--c', r.color)
      el.innerHTML = `<span class="rk"></span><span class="nm"></span>`
      el.querySelector('.nm').textContent = r.name
      el.style.display = 'none'
      this.el.tags.appendChild(el)
      const rect = el.getBoundingClientRect()
      this.tags.set(r.id, {
        el,
        rk: el.querySelector('.rk'),
        nm: el.querySelector('.nm'),
        w: rect.width || 64,
        h: rect.height || 18,
        lastRank: -1,
        lastLead: false
      })
    }
  }

  // ── 상태 지표 ──────────────────────────────────────────────────────────
  set({time = 0, finishers = 0, total = 0, leader = 0} = {}) {
    const t = Math.max(0, time)
    const mm = String(Math.floor(t / 60)).padStart(2, '0')
    const ss = String(Math.floor(t % 60)).padStart(2, '0')
    const cs = String(Math.floor((t % 1) * 100)).padStart(2, '0')
    this.el.time.textContent = `${mm}:${ss}.${cs}`
    this.el.dist.textContent = `${Math.round(leader)}m`
    this.el.fin.textContent = `${finishers}/${total}`
  }

  setFps(fps) {
    if (fps !== null && fps !== undefined) this.el.fps.textContent = `${Math.round(fps)}`
  }

  setBoard(rows) {
    for (let i = 0; i < this.boardRows.length; i++) {
      const rowEl = this.boardRows[i]
      const r = rows[i]
      if (!r) {
        rowEl.row.style.display = 'none'
        continue
      }
      rowEl.row.style.display = 'flex'
      rowEl.rk.textContent = r.rank
      rowEl.nm.textContent = r.name
      rowEl.nm.style.setProperty('--c', r.color)
      rowEl.gap.textContent = r.gap
      rowEl.row.classList.toggle('lead', r.rank === 1)
    }
  }

  // ── 중앙 카운트다운/GO ─────────────────────────────────────────────────
  setCenter(text, scale = 1, opacity = 1) {
    const el = this.el.center
    if (text === null) {
      if (this._lastCenter !== null) {
        el.style.display = 'none'
        this._lastCenter = null
      }
      return
    }
    if (el.style.display !== 'block') el.style.display = 'block'
    if (this._lastCenter !== text) {
      el.textContent = text
      this._lastCenter = text
    }
    el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`
    el.style.opacity = opacity.toFixed(3)
  }

  // ── 결과 패널 ──────────────────────────────────────────────────────────
  showResults(rows) {
    const medals = ['🥇', '🥈', '🥉']
    const sig = rows.map((r) => r.place + r.name).join('|')
    if (sig !== this._lastResults) {
      this._lastResults = sig
      this.el.results.innerHTML = `
        <div class="rs-head">FINISH · 결과</div>
        ${rows.map((r) => `
          <div class="rs-row p${r.place}">
            <span class="rs-medal">${medals[r.place - 1] || r.place}</span>
            <span class="rs-nm" style="--c:${r.color}">${r.name}</span>
            <span class="rs-time">${r.time.toFixed(2)}s</span>
          </div>`).join('')}
        <div class="rs-next">다음 라운드까지 <b id="rs-next">5</b>초</div>
      `
      this._nextEl = this.el.results.querySelector('#rs-next')
    }
    this.el.results.style.display = 'block'
  }

  hideResults() {
    this.el.results.style.display = 'none'
    this._lastResults = ''
  }

  setNextIn(sec) {
    if (this._nextEl) this._nextEl.textContent = String(sec)
  }

  fade(v) {
    this.el.fade.style.opacity = clamp(v, 0, 1).toFixed(3)
  }

  // ── 머리 위 이름표 배치 ────────────────────────────────────────────────
  updateTags(chars, camera, w, h) {
    if (!camera || !chars?.length) return
    const placed = []
    const limit = w < 560 ? 6 : 10
    const sorted = chars.slice().sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)).slice(0, limit)
    camera.getWorldDirection(this._fwd)
    for (const c of sorted) {
      const t = this.tags.get(c.agent.id)
      if (!t) continue
      const head = this._v.set(
        c.group.position.x,
        c.group.position.y + 1.5 * c.group.scale.x,
        c.group.position.z
      )
      const dist = camera.position.distanceTo(head)
      // 카메라 뒤(또는 옆)에 있는 사람의 이름표는 띄우지 않는다
      this._v2.set(head.x - camera.position.x, 0, head.z - camera.position.z)
      if (this._v2.x * this._fwd.x + this._v2.z * this._fwd.z < 0.5) {
        if (t.el.style.display !== 'none') t.el.style.display = 'none'
        continue
      }
      head.project(camera)
      const reach = w < 560 ? 24 : 34
      if (head.z > 1 || head.z < -1 || dist > reach || Math.abs(head.x) > 1.02 || Math.abs(head.y) > 1.02) {
        if (t.el.style.display !== 'none') t.el.style.display = 'none'
        continue
      }
      const x = (head.x * 0.5 + 0.5) * w
      const y = (-head.y * 0.5 + 0.5) * h - 8
      const box = {x: x - t.w / 2 - 3, y: y - t.h - 3, w: t.w + 6, h: t.h + 6}
      let overlap = false
      for (const p of placed) {
        if (box.x < p.x + p.w && box.x + box.w > p.x && box.y < p.y + p.h && box.y + box.h > p.y) {
          overlap = true
          break
        }
      }
      if (overlap) {
        if (t.el.style.display !== 'none') t.el.style.display = 'none'
        continue
      }
      placed.push(box)
      if (t.el.style.display !== 'block') t.el.style.display = 'block'
      t.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -100%)`
      if (t.lastRank !== c.rank) {
        t.rk.textContent = c.rank ?? ''
        t.lastRank = c.rank
      }
      const lead = c.rank === 1
      if (t.lastLead !== lead) {
        t.el.classList.toggle('lead', lead)
        t.el.classList.toggle('top', !lead && c.rank <= 3)
        t.lastLead = lead
      }
    }
  }

  message(text) {
    while (this.el.feed.children.length >= 3) this.el.feed.lastChild.remove()
    const el = document.createElement('div')
    el.className = 'ph-msg'
    el.textContent = text
    this.el.feed.prepend(el)
    setTimeout(() => el.classList.add('out'), 2200)
    setTimeout(() => el.remove(), 3200)
  }
}
