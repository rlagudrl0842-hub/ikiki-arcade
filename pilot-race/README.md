# 달리기 트랙 레이스 — 맛보기 (`/pilot-race`)

`pilot-v2`(장애물 서바이벌)의 3D 엔진을 **한 줄도 새로 만들지 않고 그대로** 재사용해
규칙·무대·HUD만 갈아끼운 두 번째 맛보기입니다.

```
pilot-race/
├─ index.html            진입점 (importmap: three r160, .?v=20261216a 캐시 우회)
├─ main.js               부트스트랩 + 결정론 tick API(window.PILOT)
├─ race.css              방송형 HUD (이름표·순위표·카운트다운·결과)
├─ engine/
│  ├─ core.js            렌더러(ACES·PCFSoft 그림자·HDRI·하늘) — 그림자 범위만 100m 트랙용으로 확대
│  ├─ assets.js          GLB 적재/복제(원본 그대로)
│  ├─ physics.js         Rapier 3D (원본 그대로)
│  ├─ crowd.js           결정론 난수(mulberry32) — 원본 그대로
│  ├─ character.js       ★ track 모드 추가: 원형 차선 조향 대신 게임이 준 목표 속도로 달린다,
│  │                        celebrate({loop}) 승리 포즈 반복, stumble() 짧은 휘청 추가
│  ├─ camera.js          추적 카메라(원본 그대로)
│  ├─ fx.js              ★ 종이 컨페티 추가(paper) — 얇은 사각 판 인스턴스 + 플러터
│  ├─ audio.js           보유 SFX(원본 그대로)
│  └─ hud.js             ★ 트랙 레이스용으로 새로 작성(머리 위 이름표·1~5등·결과)
├─ games/
│  ├─ track-stage.js     직선 100m 트랙 무대(타일·부스터·허들·회전 장애물·관중석)
│  └─ track-race.js      경주 규칙(30명 6×5 그리드·추월·부스터·허들 점프·결승·자동 재시작)
├─ models/v2/            Meshy Pro 젤리 캐릭터 4종 + 9모션 병합 GLB
├─ assets/models/        Kart Racing Kit 트랙 타일 · 소품 · 장애물
├─ env/ audio/ vendor/   pilot-v2 와 동일
```

## 열기

```
https://rlagudrl84…github.io/ikiki-arcade/pilot-race/
```

로컬에서: 이 폴더를 정적 서버 루트로 열면 됩니다(모듈 import 때문에 file:// 은 안 됩니다).

- 인원/시드: `?n=30&seed=20261224`
- 화질: `?q=low` (저사양) · `?bloom=1` (후처리 블룸)
- 캡처/검수: `?deterministic=1&capture=1` → rAF 대신 `window.PILOT.tick(1/30)` 로 한 프레임씩

## 규칙

| 항목 | 값 |
|---|---|
| 트랙 | 아스팔트 타일 1장을 X 2.1배로 늘린 폭 16.8m · 길이 120m(출발 체커 −16~0 · 직선 0~80 · 결승 80~88 · 감속로 88~104) |
| 참가자 | 30명 = 6명 × 5줄 그리드 (열 간격 2.3m · 줄 간격 2.0m) |
| 출발 | 3·2·1 카운트다운 → 출발 (개인 반응 0~0.45초) |
| 주행 | 개인 기량 ±8% · 주기적 기복 · 중반 1회 가속(1.16배) · 부스터 발판(1.55배/1.3초) · 뒤처지면 약한 따라잡기 |
| 장애물 | 전폭 건초더미 허들 3곳(자동 점프, 17%는 걸려 휘청) · 좌우 회전 팔 2기(맞으면 실제로 넘어짐) |
| 결승 | 84m · 통과 즉시 3D 컨페티 + 1~3등 승리 포즈 + 결과 패널 → 8.5초 뒤 자동 재시작 |
| 카메라 | 출발 와이드 → 무리 추적(뒤로 갈수록 물러나며 상위 10명 유지) → 결승선 정면 하드 컷 |

## 검수 (2026-12-16, 1600×900 · swiftshader)

```
python3 projects/ikiki-live/tools/pilot-race-verify.py
→ pageErrors 0 · 최근접 캐릭터 간격 0.857m(캡슐 지름 0.8m) · 순위 역전 1,193회
   결승 13.5초 · 최대 4명 동시 넘어짐 · 자동 재시작 확인 · 제자리걸음 0건
```
