// pilot-race/main.js — 달리기 트랙 레이스 부트스트랩
//
// pilot-v2 엔진(core/assets/physics/character/camera/fx/audio)을 그대로 쓰고
// 무대(track-stage)와 규칙(track-race), HUD 만 이 종목 것으로 갈아끼웠다.
//
//   · 사람이 열 때:   /pilot-race/
//   · 캡처/검수 모드: /pilot-race/?deterministic=1&capture=1&n=30&seed=20261224
//     → rAF 대신 window.PILOT.tick(1/30) 로 한 프레임씩 정확히 진행한다.
import * as THREE from 'three'
import {PilotRenderer} from './engine/core.js?v=20261216a'
import {AssetLibrary} from './engine/assets.js?v=20261216a'
import {PhysicsWorld, initRapier} from './engine/physics.js?v=20261216a'
import {FX} from './engine/fx.js?v=20261216a'
import {Sfx} from './engine/audio.js?v=20261216a'
import {CameraRig} from './engine/camera.js?v=20261216a'
import {Hud} from './engine/hud.js?v=20261216a'
import {TrackStage} from './games/track-stage.js?v=20261216a'
import {TrackRace} from './games/track-race.js?v=20261216a'
import {mulberry32} from './engine/crowd.js?v=20261216a'

const params = new URLSearchParams(location.search)
const DETERMINISTIC = params.has('deterministic')
const COUNT = Number(params.get('n') || 30)
const SEED = Number(params.get('seed') || 20261224)
// 폰(작은 화면)은 기본 저사양 — 픽셀비 1 · 그림자 1024 로 시작해 프레임을 지킨다
const QUALITY = params.get('q') || (window.innerWidth < 820 ? 'low' : 'high')
const FPS_FLOOR = Number(params.get('fpsFloor') || 35)
if (params.has('debug')) window.__THREE = THREE

const loading = document.getElementById('loading')
const bar = loading?.querySelector('.bar i')
const status = loading?.querySelector('.t')
const errBox = loading?.querySelector('.e')

function progress(p, text) {
  if (bar) bar.style.width = `${Math.round(p * 100)}%`
  if (text && status) status.textContent = text
}

async function boot() {
  const canvas = document.getElementById('view')
  const renderer = new PilotRenderer(canvas, {
    quality: QUALITY,
    preserveDrawingBuffer: params.has('capture') || DETERMINISTIC,
    bloom: params.has('bloom')
  })
  const scene = renderer.scene
  const lib = new AssetLibrary()
  const rand = mulberry32(SEED)

  progress(0.06, 'HDRI 환경광 불러오는 중')
  await renderer.loadEnvironment('./env/spruit_sunrise_1k.hdr')

  progress(0.16, '물리 엔진(Rapier) 준비')
  await initRapier()
  const physics = new PhysicsWorld({gravity: -17.5})
  physics.addGround(0)

  progress(0.26, '100m 트랙 짓는 중 (아스팔트 타일·관중석·부스터·허들)')
  const stage = new TrackStage({lib, scene, physics, rand})
  await stage.build()

  progress(0.6, `참가자 ${COUNT}명 그리드 정렬 (6명 × ${Math.ceil(COUNT / 6)}줄)`)
  const fx = new FX(scene, {seedRandom: mulberry32(SEED + 7)})
  const sfx = new Sfx('./audio/')
  const rig = new CameraRig(renderer.camera)
  const hud = new Hud(document.getElementById('hud'))
  const game = new TrackRace({lib, scene, physics, fx, sfx, rig, hud, seed: SEED})
  game.setStage(stage)
  await game.init({count: COUNT})

  progress(0.86, '모션·애니메이션 연결')
  sfx.load(['hit_01', 'hit_02', 'hit_03', 'hit_04', 'boing_01', 'boing_02', 'boing_03',
    'drop_thud_01', 'whistle_up_01', 'whistle_down_01', 'swipe_01', 'swipe_02', 'swipe_03']).catch(() => {})

  // 워밍업: 셰이더 미리 컴파일 + 첫 프레임
  renderer.renderer.compile(scene, renderer.camera)
  for (let i = 0; i < 8; i++) game.update(1 / 60, 1 / 60)
  renderer.render()

  progress(1, '준비 완료')
  if (DETERMINISTIC) {
    loading?.remove()
  } else {
    loading?.classList.add('hide')
    setTimeout(() => loading?.remove(), 900)
  }

  // ── 프레임 루프 ─────────────────────────────────────────────────────────
  let last = performance.now()
  let paused = false
  let fpsAcc = 0
  let fpsFrames = 0
  const guardStart = performance.now() + 3000
  let guardAcc = 0
  let guardFrames = 0
  let lowSeconds = 0

  function frame(now) {
    if (DETERMINISTIC) return
    const raw = Math.max(0, (now - last) / 1000)
    last = now
    const real = Math.min(0.05, raw)
    fpsAcc += raw
    fpsFrames++
    if (fpsAcc >= 0.5) {
      hud.setFps(fpsAcc > 0 ? fpsFrames / fpsAcc : null)
      fpsAcc = 0
      fpsFrames = 0
    }

    if (now > guardStart && raw > 0 && (renderer.degraded ?? 0) < 3) {
      guardAcc += raw
      guardFrames++
      if (guardAcc >= 1) {
        const fps = guardFrames / guardAcc
        guardAcc = 0
        guardFrames = 0
        lowSeconds = fps < FPS_FLOOR ? lowSeconds + 1 : 0
        if (lowSeconds >= 3) {
          lowSeconds = 0
          const lv = renderer.degrade((renderer.degraded ?? 0) + 1)
          console.warn(`[pilot-race] FPS ${fps.toFixed(0)} < ${FPS_FLOOR} 3초 지속 → 화질 ${lv}단계로 자동 하향`)
          hud.message(`저사양 모드 ${lv}단계 (FPS ${fps.toFixed(0)})`)
        }
      }
    }

    step(real)
    requestAnimationFrame(frame)
  }

  function step(real) {
    if (paused) return
    game.update(real, real)
    renderer.render()
  }

  const api = {
    ready: true,
    version: 'pilot-race-20261216a',
    tick(dt = 1 / 30) {
      step(dt)
      return {time: game.time, ...game.stats()}
    },
    fastForward(seconds = 1, dt = 1 / 30) {
      let n = 0
      while (game.time < seconds - dt * 0.5 && n < 6000) {
        game.update(dt, dt)
        n++
      }
      return {frames: n, time: game.time}
    },
    advance(seconds = 1 / 30) {
      step(seconds)
      return game.time
    },
    run(seconds = 1, dt = 1 / 138) {
      const frames = []
      const n = Math.max(1, Math.round(seconds / dt))
      for (let i = 0; i < n; i++) {
        step(dt)
        frames.push({t: +game.time.toFixed(4), s: game.snapshot(), steps: physics.stepsLast, a: +physics.alpha.toFixed(3)})
      }
      return frames
    },
    pause(v = true) {
      paused = v
    },
    resize(w, h) {
      renderer.resize(w, h)
    },
    snapshot: () => game.snapshot(),
    stats: () => ({
      ...game.stats(),
      fps: hud.el.fps.textContent,
      chars: game.characters.length,
      calls: renderer.renderer.info.render.calls,
      triangles: renderer.renderer.info.render.triangles,
      particles: fx.parts.length,
      degraded: renderer.degraded ?? 0,
      pixelRatio: renderer.renderer.getPixelRatio(),
      shadows: renderer.renderer.shadowMap.enabled
    }),
    canvasDataURL(type = 'image/png') {
      return renderer.renderer.domElement.toDataURL(type, 0.95)
    },
    degrade(level) {
      return renderer.degrade(level)
    },
    minPairDistance() {
      const pts = game.snapshot()
      let min = Infinity
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const d = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z)
          if (d < min) min = d
        }
      }
      return +min.toFixed(3)
    },
    restart: () => game.restart(),
    scene,
    renderer,
    game,
    hud
  }
  window.PILOT = api
  window.dispatchEvent(new Event('pilot-ready'))

  if (!DETERMINISTIC) requestAnimationFrame(frame)
  return api
}

boot().catch((e) => {
  console.error(e)
  if (errBox) errBox.textContent = '오류: ' + (e?.message || e)
  if (status) status.textContent = '시작 실패'
  window.PILOT_ERROR = String(e?.stack || e)
})
