// pilot/engine/core.js — 렌더러 코어 (파일럿 v1, 70종 공통 뼈대 후보)
//
// 이 모듈은 기존 engine/arena3d.js 와 완전히 분리된 새 엔진의 최상단이다.
// 책임:
//   1) WebGLRenderer 생성 + ACES 톤매핑 + 실시간 그림자(PCFSoft)
//   2) HDRI(IBL) 환경광 — scene.environment / scene.background
//   3) 태양 방향광(그림자 캐스터) + 하늘 보조광
//   4) 후처리(EffectComposer + Bloom + OutputPass, MSAA)
//   5) 크기 변경/렌더/해제
//
// 다른 게임(70종)도 이 클래스를 그대로 쓰고, 무대·규칙만 갈아끼우면 된다.
import * as THREE from 'three'
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js'
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js'
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js'
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js'
import {RGBELoader} from 'three/addons/loaders/RGBELoader.js'

// 화질 예산 — 기본도 가볍고 부드럽게(직접 렌더 + 1024 그림자). ?bloom=1 일 때만 후처리 블룸 활성.
export const QUALITY = {
  high: {shadowMapSize: 2048, msaa: 0, bloom: {strength: 0.14, radius: 0.5, threshold: 1.05}, pixelRatio: 1.5},
  low: {shadowMapSize: 1024, msaa: 0, bloom: {strength: 0.12, radius: 0.45, threshold: 1.08}, pixelRatio: 1.0}
}

export class PilotRenderer {
  constructor(canvas, {quality = 'high', background = 0xe8d6bd, preserveDrawingBuffer = false, bloom = false} = {}) {
    this.canvas = canvas
    this.q = QUALITY[quality] || QUALITY.high
    this.qualityName = quality
    this.useBloom = bloom
    this.background = new THREE.Color(background)

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !bloom,
      alpha: false,
      stencil: false,
      preserveDrawingBuffer,
      powerPreference: 'high-performance'
    })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.q.pixelRatio))
    renderer.setSize(window.innerWidth, window.innerHeight, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping   // ← 기존 26차는 NoToneMapping 이었다
    renderer.toneMappingExposure = 0.88
    renderer.shadowMap.enabled = true                    // ← 기존 26차는 false
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.shadowMap.autoUpdate = true
    this.renderer = renderer

    this.scene = new THREE.Scene()
    this.scene.background = this.background.clone()
    // 원경을 공기 원근으로 눌러 깊이를 만든다. 색은 HDRI 지평선과 맞춘다.
    this.scene.fog = new THREE.FogExp2(0xf3d9b4, 0.0031)

    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 900)
    this.camera.position.set(0, 9, 26)

    this._envRT = null
    this._composer = null
    this._bloom = null
    this._clock = new THREE.Clock()
    this._buildLights()
    this._buildPost()
  }

  // ── 조명 ────────────────────────────────────────────────────────────────
  _buildLights() {
    const scene = this.scene

    // 태양: 낮게 뜬 따뜻한 빛 → 길고 부드러운 그림자 (노을 파티 분위기)
    // 달리기 트랙은 100m 직선이라 그림자 범위를 트랙 전체로 넓힌다(±70m).
    const sun = new THREE.DirectionalLight(0xffd9a8, 2.15)
    sun.position.set(-24, 30, 20)
    sun.target.position.set(0, 0, 44)
    sun.castShadow = true
    const s = sun.shadow
    s.mapSize.set(this.q.shadowMapSize, this.q.shadowMapSize)
    s.camera.left = -72
    s.camera.right = 72
    s.camera.top = 72
    s.camera.bottom = -72
    s.camera.near = 1
    s.camera.far = 220
    s.bias = -0.0004
    s.normalBias = 0.028
    s.radius = 2.0
    s.blurSamples = 4
    scene.add(sun)
    scene.add(sun.target)
    this.sun = sun

    // 하늘/지면 반사광 — IBL이 주광을 만들고, 이건 최저한의 채움광
    const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x7a6a52, 0.45)
    scene.add(hemi)
    this.hemi = hemi

    // 무대 쪽을 살짝 밝히는 반사판(그림자 없음)
    const bounce = new THREE.DirectionalLight(0xffc79a, 0.55)
    bounce.position.set(18, 8, 22)
    scene.add(bounce)
    this.bounce = bounce
  }

  // ── 하늘 ────────────────────────────────────────────────────────────────
  // HDRI는 '조명'으로만 쓰고, 배경은 노을 그라데이션 돔을 직접 그린다.
  // (HDRI 지평선과 우리 대지가 어긋나 화면 위쪽에 검은 띠가 생기는 문제를 없앤다)
  _buildSky() {
    const geo = new THREE.SphereGeometry(600, 32, 20)
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: {value: new THREE.Color(0x2f6ab5)},
        mid: {value: new THREE.Color(0xffb877)},
        horizon: {value: new THREE.Color(0xffe9c9)},
        sunDir: {value: this.sun.position.clone().sub(this.sun.target.position).normalize()},
        sunColor: {value: new THREE.Color(0xfff3d0)}
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunColor;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, -0.2, 1.0);
          vec3 col = mix(horizon, mid, smoothstep(0.0, 0.24, h));
          col = mix(col, top, smoothstep(0.18, 0.8, h));
          float sun = pow(max(dot(d, normalize(sunDir)), 0.0), 220.0);
          float glow = pow(max(dot(d, normalize(sunDir)), 0.0), 6.0);
          col += sunColor * sun * 4.0 + sunColor * glow * 0.45;
          gl_FragColor = vec4(col, 1.0);
        }`
    })
    const dome = new THREE.Mesh(geo, mat)
    dome.renderOrder = -1
    dome.frustumCulled = false
    this.scene.add(dome)
    this.sky = dome
    this.scene.background = null
  }

  // ── IBL 환경광 ──────────────────────────────────────────────────────────
  async loadEnvironment(url) {
    const hdr = await new Promise((resolve, reject) => {
      new RGBELoader().load(url, resolve, undefined, reject)
    })
    hdr.mapping = THREE.EquirectangularReflectionMapping
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    pmrem.compileEquirectangularShader()
    const rt = pmrem.fromEquirectangular(hdr)
    this._envRT = rt
    this.scene.environment = rt.texture
    hdr.dispose?.()
    pmrem.dispose()
    if (!this.sky) this._buildSky()
    return this.scene.environment
  }

  // ── 후처리 ──────────────────────────────────────────────────────────────
  _buildPost() {
    if (!this.useBloom) return
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2())
    const rt = new THREE.WebGLRenderTarget(Math.max(2, size.x), Math.max(2, size.y), {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      samples: this.q.msaa
    })
    const composer = new EffectComposer(this.renderer, rt)
    composer.setSize(size.x, size.y)
    composer.addPass(new RenderPass(this.scene, this.camera))
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(Math.max(2, size.x / 2), Math.max(2, size.y / 2)),
      this.q.bloom.strength, this.q.bloom.radius, this.q.bloom.threshold
    )
    composer.addPass(bloom)
    composer.addPass(new OutputPass())
    this._composer = composer
    this._bloom = bloom
  }

  setExposure(v) {
    this.renderer.toneMappingExposure = v
  }

  // ── 자동 화질 방어(저사양·구형 노트북 행사장 대비) ────────────────────
  // main.js 가 '3초 연속 FPS<35'를 보면 한 단계씩 호출한다.
  //   1단계: 픽셀비 1.0 (Retina/4K 화면의 과도한 픽셀 수 제거 — 가장 큰 효과)
  //   2단계: 그림자 맵 1024→512, 블러 축소
  //   3단계: 그림자 완전 끔(재질 재컴파일 1회)
  // 한 단계당 한 번만 적용되며, 화질을 다시 올리지는 않는다(행사 중 깜빡임 방지).
  degrade(level = 1) {
    const lv = Math.max(1, Math.min(3, Math.round(level)))
    const now = this.degraded ?? 0
    if (lv <= now) return now
    this.degraded = lv

    if (lv >= 1) {
      this.renderer.setPixelRatio(1)
      this.resize(window.innerWidth, window.innerHeight)
    }
    if (lv >= 2 && this.sun) {
      const s = this.sun.shadow
      if (s.map) {
        s.map.dispose()
        s.map = null
      }
      s.mapSize.set(512, 512)
      s.radius = 1.0
      s.blurSamples = 2
      this.q.shadowMapSize = 512
    }
    if (lv >= 3) {
      this.renderer.shadowMap.enabled = false
      if (this.sun) this.sun.castShadow = false
      // 그림자를 끄면 재질 셰이더가 다시 컴파일되어야 반영된다
      this.scene.traverse((o) => {
        if (!o.isMesh || !o.material) return
        const mats = Array.isArray(o.material) ? o.material : [o.material]
        for (const m of mats) if (m) m.needsUpdate = true
      })
    }
    return lv
  }

  resize(w = window.innerWidth, h = window.innerHeight) {
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h, false)
    if (this._composer) {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2())
      this._composer.setSize(size.x, size.y)
      this._bloom.setSize(size.x / 2, size.y / 2)
    }
  }

  render() {
    if (this._composer) this._composer.render()
    else this.renderer.render(this.scene, this.camera)
  }

  dispose() {
    this._composer?.dispose?.()
    this._envRT?.dispose?.()
    this.renderer.dispose()
  }
}
