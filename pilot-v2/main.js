// pilot/main.js — 파일럿 v1 부트스트랩
//
// 기존 70종 앱(host/big/phone)과 완전히 분리된 독립 엔트리다.
//   · 사람이 열 때:     /pilot/index.html
//   · 캡처/검수 모드:   /pilot/index.html?deterministic=1&n=36&seed=20261224
//     → rAF 대신 window.PILOT.tick(1/30) 로 한 프레임씩 정확히 진행시킨다.
import * as THREE from 'three'
import {PilotRenderer} from './engine/core.js?v=20261216g'
import {AssetLibrary} from './engine/assets.js?v=20261216g'
import {PhysicsWorld, initRapier} from './engine/physics.js?v=20261216g'
import {Stage} from './engine/stage.js?v=20261216g'
import {FX} from './engine/fx.js?v=20261216g'
import {Sfx} from './engine/audio.js?v=20261216g'
import {CameraRig} from './engine/camera.js?v=20261216g'
import {Hud} from './engine/hud.js?v=20261216g'
import {ObstacleSurvival} from './games/obstacle-survival.js?v=20261216g'
import {mulberry32} from './engine/crowd.js?v=20261216g'

const params = new URLSearchParams(location.search)
const DETERMINISTIC = params.has('deterministic')
const COUNT = Number(params.get('n') || 24)
const SEED = Number(params.get('seed') || 20261224)
const QUALITY = params.get('q') || 'high'
// 저사양 자동 방어 — 3초 연속 FPS 가 35 미만이면 화질을 한 단계 낮춘다
const FPS_FLOOR = Number(params.get('fpsFloor') || 35)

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
  const renderer = new PilotRenderer(canvas, {quality: QUALITY, preserveDrawingBuffer: params.has('capture') || DETERMINISTIC, bloom: params.has('bloom')})
  const scene = renderer.scene
  const lib = new AssetLibrary()
  const rand = mulberry32(SEED)

  progress(0.08, 'HDRI 환경광 불러오는 중')
  await renderer.loadEnvironment('./env/spruit_sunrise_1k.hdr')

  progress(0.22, '물리 엔진(Rapier) 준비')
  await initRapier()
  const physics = new PhysicsWorld({gravity: -17.5})
  physics.addGround(0)

  progress(0.34, '경기장 짓는 중 (보유 GLB 114종)')
  const stage = new Stage({lib, scene, physics, rand})
  await stage.build()

  progress(0.62, `참가자 ${COUNT}명 배치 (같은 방향 차선 순환)` )
  const fx = new FX(scene, {seedRandom: rand})
  const sfx = new Sfx('./audio/')
  const rig = new CameraRig(renderer.camera)
  const hud = new Hud(document.getElementById('hud'))
  const game = new ObstacleSurvival({lib, scene, physics, fx, sfx, rig, hud, seed: SEED})
  game.setStage(stage)
  await game.init({count: COUNT})

  progress(0.86, '모션·애니메이션 연결')
  sfx.load(['hit_01', 'hit_02', 'hit_03', 'hit_04', 'boing_01', 'boing_02', 'boing_03', 'drop_thud_01', 'whistle_up_01']).catch(() => {})

  // 워밍업: 그림자/재질 셰이더를 미리 컴파일하고, 군중이 자연스럽게 흩어지도록 몇 프레임
  renderer.renderer.compile(scene, renderer.camera)
  for (let i = 0; i < 10; i++) game.update(1 / 60, 1 / 60)
  renderer.render()

  progress(1, '준비 완료')
  if (DETERMINISTIC) {
    // 캡처 모드에서는 로딩 화면을 즉시 제거(페이드가 프레임에 남지 않게)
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
  // ── 자동 FPS 방어 상태 ──────────────────────────────────────────────
  // 워밍업(세이더 컴파일·첫 프레임)은 느릴 수밖에 없으니 3초는 관찰만 한다.
  const guardStart = performance.now() + 3000
  let guardAcc = 0
  let guardFrames = 0
  let lowSeconds = 0
  function frame(now) {
    if (DETERMINISTIC) return
    // rAF 타임스탬프가 직전 기록보다 되감기는 경우가 있어(느린 렌더에서 발생) 음수를 0으로 막는다.
    const raw = Math.max(0, (now - last) / 1000)
    last = now
    // 시뮬레이션은 한 프레임에 최대 50ms까지만 전진(탭 복귀·끊김 시 폭주 방지)
    const real = Math.min(0.05, raw)
    // FPS는 상한을 씌우지 않은 실제 경과 시간으로 계산해야 20 미만도 정확히 나온다
    fpsAcc += raw
    fpsFrames++
    if (fpsAcc >= 0.5) {
      hud.set({time: game.time, alive: game.survivors, total: game.characters.length, fps: fpsAcc > 0 ? fpsFrames / fpsAcc : null})
      fpsAcc = 0
      fpsFrames = 0
    }

    // 1초마다 실제 FPS 를 재고, 3초 연속 35 미만이면 화질을 한 단계 내린다(최대 3단계)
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
          console.warn(`[pilot] FPS ${fps.toFixed(0)} < ${FPS_FLOOR} 3초 지속 → 화질 ${lv}단계로 자동 하향`)
          hud.message(`저사양 모드 ${lv}단계 (FPS ${fps.toFixed(0)})`)
        }
      }
    }

    step(real)
    requestAnimationFrame(frame)
  }

  function stepSim(real) {
    game.update(real, real)
  }

  function step(real) {
    if (paused) return
    stepSim(real)
    renderer.render()
  }

  const api = {
    ready: true,
    version: 'pilot-v2-20261216g',
    tick(dt = 1 / 30) {
      step(dt)
      return {time: game.time, hits: game.hits, survivors: game.survivors}
    },
    // 시뮬레이션만 빠르게 전진(렌더 생략). 캡처를 청크로 나눠 찍을 때 쓴다.
    // 렌더는 상태를 바꾸지 않으므로 tick() 으로 전진한 것과 결과가 같다.
    fastForward(seconds = 1, dt = 1 / 30) {
      let n = 0
      const target = seconds
      while (game.time < target - dt * 0.5 && n < 5000) {
        stepSim(dt)
        n++
      }
      return {frames: n, time: game.time}
    },
    advance(seconds = 1 / 30) {
      step(seconds)
      return game.time
    },
    // 검수용: 여러 프레임을 원하는 dt 로 돌리고 프레임별 위치를 돌려준다
    // (138Hz 모니터 재현 — 보간/끊김 측정)
    run(seconds = 1, dt = 1 / 138) {
      const frames = []
      const n = Math.max(1, Math.round(seconds / dt))
      for (let i = 0; i < n; i++) {
        step(dt)
        frames.push({t: +game.time.toFixed(4), s: game.snapshot(), steps: physics.stepsLast, a: +physics.alpha.toFixed(3)})
      }
      return frames
    },
    setShot(name) {
      if (name === 'free') paused = true
    },
    pause(v = true) {
      paused = v
    },
    resize(w, h) {
      renderer.resize(w, h)
    },
    snapshot: () => game.snapshot(),
    // 캡처용: 방금 그린 프레임을 PNG dataURL 로 바로 꺼낸다(컴포지터 대기 없음)
    canvasDataURL(type = 'image/png') {
      return renderer.renderer.domElement.toDataURL(type, 0.95)
    },
    stats: () => ({
      time: +game.time.toFixed(3),
      simTime: +game.simTime.toFixed(3),
      hits: game.hits,
      survivors: game.survivors,
      shot: game.shotIndex,
      characters: game.characters.length,
      steps: physics.stepsLast,
      alpha: +physics.alpha.toFixed(3),
      calls: renderer.renderer.info.render.calls,
      triangles: renderer.renderer.info.render.triangles,
      particles: fx.parts.length,
      degraded: renderer.degraded ?? 0,
      pixelRatio: renderer.renderer.getPixelRatio(),
      shadows: renderer.renderer.shadowMap.enabled
    }),
    // 검수용: 자동 화질 방어를 직접 한 단계 내려 본다
    degrade(level) {
      return renderer.degrade(level)
    },
    // 겹침 검증용: 가장 가까운 두 캐릭터의 수평 거리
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
    // 화면에 보이는 캐릭터 수(컬링 결과) — 검수 참고용
    scene,
    renderer,
    game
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
