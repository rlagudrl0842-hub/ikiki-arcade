// pilot/engine/assets.js — GLB 적재·복제 유틸
//
// 같은 GLB를 40번 복제해도 GPU 메시/재질은 공유하고, 스킨만 개별로 복제한다
// (SkeletonUtils.clone). 캐릭터 색조는 재질만 clone 해서 개별 tint 를 준다.
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'

const loader = new GLTFLoader()

export class AssetLibrary {
  constructor() {
    this.gltfCache = new Map()
    this.texCache = new Map()
  }

  async gltf(url) {
    if (!this.gltfCache.has(url)) {
      this.gltfCache.set(url, loader.loadAsync(url))
    }
    return this.gltfCache.get(url)
  }

  async scene(url) {
    const g = await this.gltf(url)
    return g.scene
  }

  async texture(url, {srgb = true, repeat = null, anisotropy = 8} = {}) {
    const key = url + '|' + srgb + '|' + (repeat ? repeat.join('x') : '')
    if (this.texCache.has(key)) return this.texCache.get(key)
    const tex = await new THREE.TextureLoader().loadAsync(url)
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace
    if (repeat) {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      tex.repeat.set(repeat[0], repeat[1])
    }
    tex.anisotropy = anisotropy
    this.texCache.set(key, tex)
    return tex
  }

  // 정적 소품: 스킨 없는 모델도 SkeletonUtils 로 안전하게 복제된다.
  clone(object, {shadow = true, receive = true, tint = null, envIntensity = 1.0} = {}) {
    const copy = SkeletonUtils.clone(object)
    copy.traverse((o) => {
      if (!o.isMesh) return
      o.castShadow = shadow
      o.receiveShadow = receive
      if (o.isSkinnedMesh) o.frustumCulled = false
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      const out = mats.map((m) => {
        if (!m) return m
        let mat = m
        if (tint) {
          mat = m.clone()
          mat.color = m.color ? m.color.clone().multiply(tint) : new THREE.Color(tint)
        }
        mat.envMapIntensity = envIntensity
        return mat
      })
      o.material = Array.isArray(o.material) ? out : out[0]
    })
    return copy
  }
}

// 모델의 월드 바운딩 박스 크기(배치 스케일 계산용)
export function measure(object) {
  const box = new THREE.Box3().setFromObject(object)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  return {box, size, center}
}

// 목표 높이에 맞춰 스케일 값을 돌려준다.
export function scaleToHeight(object, height) {
  const {size} = measure(object)
  return height / Math.max(0.0001, size.y)
}
