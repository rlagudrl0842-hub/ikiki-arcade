# 파일럿 v2 — 새 3D 엔진 (`/pilot`)

26차까지의 `engine/arena3d.js`(코드 박스 조립 + 그림자·환경광·톤매핑 OFF)와 **완전히 분리된**
새 엔진입니다. 기존 파일은 한 줄도 고치지 않았고, 별도 진입점 `/pilot` 으로만 뜹니다.

```
app/public/pilot/
├─ index.html            진입점 (importmap: three r160, 애드온은 ./vendor)
├─ main.js               부트스트랩 + 결정론적 tick API(window.PILOT)
├─ pilot.css             방송형 HUD
├─ engine/
│  ├─ core.js            렌더러: ACES 톤매핑 · PCFSoft 실시간 그림자 · HDRI(IBL) · 하늘 돔 · Bloom
│  ├─ assets.js          GLB 적재/복제(SkeletonUtils) · 재질 tint · 텍스처
│  ├─ physics.js         Rapier 3D (캐릭터 캡슐 · kinematic 장애물 · 접촉 이벤트)
│  ├─ crowd.js           Poisson-disc 배치 + 개인 궤도/지터 (자연 군중)
│  ├─ character.js       AnimationMixer 상태머신(9클립) + 피격→넘어짐→일어나기 + 가속 한계 조향
│  ├─ camera.js          추적 카메라 + 트라우마 셰이크(Vlambeer)
│  ├─ fx.js              충돌 파티클(Instanced) · 충격 링 · 먼지
│  ├─ audio.js           보유 SFX 재생(WebAudio)
│  ├─ stage.js           저작 GLB 무대(트랙·소품·장애물) + 물리 배치표
│  └─ hud.js             HUD
├─ games/
│  └─ obstacle-survival.js  대표 1종: 36명 장애물 서바이벌 + 5샷 카메라 연출
├─ models/v2/             Meshy Pro 캐릭터 4종 + 모션 9클립 병합 GLB (a~d-anim.glb)
│  └─ source/            컨셉아트(이미지→3D 입력)
├─ models/blobs/          (v1) Party Bloblings 16종 — 더 이상 쓰지 않음
├─ env/                   Poly Haven CC0 HDRI 1장 + 잔디/아스팔트 텍스처
├─ audio/                 CartoonGameKit SFX 15종
└─ vendor/                rapier3d-compat(wasm 내장) · three 애드온(후처리/RGBEL/GLTF/SkeletonUtils)
```

## 열기

```
PORT=4830 node app/server/main.js
open http://localhost:4830/pilot                  # 사람이 볼 때
open http://localhost:4830/pilot?n=48&seed=7      # 인원/시드 바꾸기
```

캡처(검수)는 결정론 모드로 돌립니다.

```
python3 tools/pilot-record.py --stills --w 2560 --h 1440 --hud-zoom 1.75   # 고해상도 스틸
python3 tools/pilot-record.py --frames 450 --chunk 20                       # 15초 MP4
python3 tools/pilot-record.py --fix --frames 450                            # 깨진 프레임만 재촬영
```

## 70종에 재사용하는 법

1. **무대만 갈아끼우기** — `stage.js` 의 `_obstacles()`/`_props()` 배치표(LAYOUT)를 종목별로 바꾸고
   `avoid`(군중 회피 영역)만 같이 넘기면 된다. 바닥·조명·그림자·IBL·후처리는 공통.
2. **규칙만 갈아끼우기** — `games/obstacle-survival.js` 처럼 `update(dt, realDt)` 하나를 구현한다.
   캐릭터 이동/물리/애니메이션/HUD/카메라 뼈대는 엔진이 제공.
3. **군중 배치** — `buildCrowd({count, radius, minDist, reject})` 하나로 Poisson-disc + 개인 궤도.
   `reject` 로 장애물 자리를 비운다.
4. **폰 예산** — `PilotRenderer(canvas, {quality:'low'})` 는 그림자 1024 / MSAA 0 / Bloom 약하게.
   데스크톱(행사장 큰 화면)만 `high`(2048 / MSAA 4).

## 설계 원칙 (26차와 다른 점)

| 항목 | 26차 | 파일럿 v1 |
|---|---|---|
| 톤매핑 | `NoToneMapping` | `ACESFilmicToneMapping` + 노출 0.88 |
| 그림자 | `shadowMap.enabled=false` | PCFSoft 2048, 모든 캐릭터/소품 castShadow |
| 환경광 | 없음 | Poly Haven CC0 HDRI → PMREM `scene.environment` |
| 하늘 | 그라데이션 캔버스 | 셰이더 하늘 돔(노을 그라데이션 + 태양 글로우) |
| 후처리 | 없음 | EffectComposer(MSAA 4) + UnrealBloom + OutputPass |
| 무대 | `BoxGeometry` 조립 | 보유 GLB(트랙·소품 47·장애물 30) + CC0 텍스처 |
| 캐릭터 이동 | 좌표 수학식(칸 이동) | Rapier 캡슐 + 가속 한계 속도 제어 + 이웃 분리 조향 |
| 배치 | 격자 | Poisson-disc + 지터 + 개인 궤도(반경/각속도/위상) |
| 모션 | Idle/Run/Celebrate 3개 고정 | 상태머신 crossFade + 절차 텀블·스쿼시·착지 반동 |
| 연출 | 고정 카메라 | 5샷 디렉터 + 트라우마 셰이크 + 히트스톱 + 파티클 + SFX |


## v2 — Meshy Pro 캐릭터·풀모션 (2026-12-15)

형기 님 지적("캐릭터가 딱딱하고 표정이 무섭다")에 따라 v1 의 각진 로우폴리 블롭을
**Meshy Pro 로 새로 만든 매끄러운 젤리 캐릭터**로 교체했다.

- 제작 파이프라인: 컨셉아트(`models/v2/source/concept-*.png`, 파스텔·큰 순한 눈·웃는 입)
  → Meshy 이미지→3D **스마트 토폴로지 2,000 사각폴리 + 2K 텍스처** → 자동 리깅(이족, 1.2m)
  → Meshy 애니메이션 라이브러리 **9클립을 한 GLB 로 병합**.
- 클립: `Idle`, `Run_02`, `Regular_Jump`, `Hit_Reaction`, `Fall_Down`, `Stand_Up1`,
  `victory`, `Unarmed_Vault`, `Roll_Dodge` (action_id 0·14·466·178·490·344·412·428·158).
- 캐릭터 4종(`a`민트 `b`라벤더 `c`노랑 `d`파랑) × 파스텔 색조 6가지로 36명을 구성.
- 캐릭터당 3,736 삼각형 · 24 조인트 → 36명 합쳐도 가볍다.
- 모션: 맞으면 실제 `Hit_Reaction` → `Fall_Down`(뒤로 날아가 넘어짐) → 눕기 → `Stand_Up1`,
  장애물 앞에서는 `Unarmed_Vault`/`Regular_Jump` 로 실제로 뛰어넘는다. v1 의 절차 회전 텀블 삭제.
- 렉킹볼: 군중 반경 안쪽(±7.0, ∓6.5)으로 당기고, 쇠공이 바닥에 박히지 않게 매단 길이를 줄여
  캐릭터 높이를 실제로 쓸며 강타가 발생하도록 물리 콜라이더를 정렬했다.
- 재생성: `MESHY_API_KEY=... python3 tools/meshy-characters.py --only a,b,c,d`
