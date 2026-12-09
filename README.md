# weight-mvp — 폰 카메라로 사무실 물건의 크기·부피·무게 추정

휴대폰 브라우저에서 여는 웹 페이지입니다. 앱을 설치할 필요가 없습니다. 측정 방식은 두 가지입니다.

| 모드 | 기기 | 방식 |
| --- | --- | --- |
| **AR 모드** | ARCore Depth를 지원하는 Android + Chrome | 물체 주위를 5초 돌며 깊이로 자동 측정 |
| **사진 모드** | 아이폰 등 WebXR이 없는 기기 (Android에서도 사용 가능) | 물체 옆에 A4 용지나 신용카드를 두고 한 장 찍은 뒤, 기준물 꼭짓점 4개와 물체 모서리 4점을 직접 맞춤 |

- **크기·부피**: ARCore(WebXR)의 평면 인식과 깊이로 미터 단위 값을 잽니다.
- **무게**: 로컬 VLM(Qwen3-VL-8B, vLLM)이 품목과 재질을 고르면, 코드가 `부피 × 채움 비율 × 밀도`로 무게 범위를 계산합니다.

로컬 VLM을 보완하는 레이어 1~5가 들어 있습니다.

| 레이어 | 내용 | 파일 |
| --- | --- | --- |
| L1 시각 프롬프트 | 측정한 3D 상자를 사진에 그리고, 대상만 잘라 치수를 적어 보냄 | `web/infer/visualPrompt.js` |
| L2 닫힌 선택지 + 구조화 출력 | 품목·재질을 목록에서만 고르게 하고 JSON 스키마를 강제(vLLM `response_format`) | `server/prompt.py` |
| L3 계산 분리 | 무게 계산은 VLM이 아니라 코드가 함 | `web/infer/weight.js` |
| L4 물리 상식 검사 | 품목의 일반 크기·무게와 비교해 경고, 겹치면 무게 범위를 좁힘 | `web/infer/sanity.js` |
| L5 사용자 확인 | 후보 3개 중 탭으로 확정, 없으면 목록에서 직접 선택 | `web/ui/confirm.js` |

## 구성

```
weight-mvp/
├── docker-compose.yml    역할별 컨테이너: vllm(GPU) · app · tunnel(선택)
├── Dockerfile            app 이미지
├── .env.example          배포 설정 (cp .env.example .env)
├── server/
│   ├── app.py            웹 페이지 서빙, /api/identify·log·result, 로그 기록
│   ├── prompt.py         [L2] 프롬프트, JSON 스키마, 응답 검증
│   ├── run_vllm.sh       Qwen3-VL-8B를 vLLM으로 실행
│   └── requirements.txt
├── data/
│   ├── categories.json   [L2·L4] 사무실 품목 36개: 일반 치수, 채움 비율, 상식 무게
│   └── materials.json    [L2·L3] 재질 16개: 밀도 범위
├── web/
│   ├── index.html, style.css
│   ├── main.js           전체 흐름(평면 → 조준 → 스캔 → 계산 → VLM → 확인 → 저장)
│   ├── log/logger.js     화면 로그 패널 + 서버로 로그 전송
│   ├── xr/               WebXR 세션, 깊이 → 점군, 카메라 이미지
│   ├── measure/          평면 기준 높이맵, 바닥 윤곽 최소 사각형
│   ├── infer/            [L1·L3·L4] 시각 프롬프트, 무게, 상식 검사, API 호출
│   ├── photo/            사진 모드: 점 편집기(확대경), 호모그래피, 카메라 자세·치수 계산, EXIF 초점거리
│   └── ui/confirm.js     [L5] 후보 선택, 결과·실측값 저장
└── tests/
    ├── geometry.test.js  합성 점군으로 치수·부피·무게·상식 검사 테스트
    ├── photo.test.js     가상 카메라로 사진 모드 계산 테스트 (각도·초점거리·점 찍기 오차)
    ├── e2e/              사진 모드 E2E: 가상 사진 생성 + 헤드리스 Chrome으로 아이폰 화면 조작
    └── mock_vllm.py      GPU 없이 서버를 시험할 때 쓰는 가짜 vLLM
```

## 필요한 것

- **폰**: ARCore Depth API를 지원하는 Android 기기 + Chrome + Google Play AR 서비스(Google Play Services for AR). iPhone은 WebXR이 없어 동작하지 않습니다.
- **서버**: GPU 1장 + Qwen3-VL을 지원하는 vLLM, Python 3.10 이상.
- **HTTPS 주소**: WebXR은 HTTPS에서만 동작합니다. 테스트에는 Cloudflare Tunnel이나 ngrok이 가장 간단합니다.

## Docker로 배포 (권장)

| 컨테이너 | 역할 | 이미지 | 필요 자원 |
| --- | --- | --- | --- |
| `vllm` | Qwen3-VL-8B 추론 (OpenAI 호환 API, 8000) | `vllm/vllm-openai` | NVIDIA GPU, 첫 실행 시 모델 다운로드 |
| `app` | 웹 페이지 + `/api/*` + 로그 기록 (8080) | 이 저장소의 `Dockerfile`로 빌드 | CPU만 |
| `tunnel` | 임시 HTTPS 주소 (`*.trycloudflare.com`) | `cloudflare/cloudflared` | 선택 (`--profile tunnel`) |
| `tunnel-named` | 고정 도메인 HTTPS (Cloudflare 터널 토큰) | `cloudflare/cloudflared` | 선택 (`--profile tunnel-named`) |

GPU 서버에는 NVIDIA 드라이버와 NVIDIA Container Toolkit이 있어야 합니다(`docker run --gpus all` 가능 상태).

### 한 대에 모두 배포

```bash
cp .env.example .env          # APP_UID/APP_GID를 `id -u`, `id -g` 값으로
mkdir -p logs                 # 로그 폴더는 먼저 만들어 두기 (도커가 만들면 root 소유가 됨)

docker compose --profile tunnel up -d --build
docker compose logs -f vllm   # "Application startup complete"가 나오면 준비 완료 (첫 실행은 모델 다운로드로 오래 걸림)
docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com'   # 폰에서 열 주소
```

자체 HTTPS(사내 리버스 프록시 등)가 있으면 `--profile tunnel` 없이 `docker compose up -d --build` 후 `8080` 포트를 연결하면 됩니다.
고정 주소가 필요하면 Cloudflare 대시보드에서 터널을 만들어 `.env`의 `CF_TUNNEL_TOKEN`에 넣고 `--profile tunnel-named`로 띄웁니다(공개 호스트명은 `http://app:8080`으로 연결).

### 역할별로 다른 서버에 배포

```bash
# GPU 서버: vLLM만 (외부 접속 허용)
VLLM_BIND=0.0.0.0 docker compose up -d vllm

# 앱 서버: app(+tunnel)만, vLLM 주소를 GPU 서버로
VLLM_BASE_URL=http://<GPU서버 주소>:8000/v1 docker compose --profile tunnel up -d --build --no-deps app tunnel
```

vLLM 포트를 외부에 열 때는 방화벽으로 앱 서버만 접근하게 하거나, vLLM에 `--api-key`를 추가하고 같은 값을 `.env`의 `VLLM_API_KEY`에 넣으세요.

### 운영 명령

```bash
docker compose ps                               # 상태 (vllm은 healthy가 되어야 함)
curl -s localhost:8080/api/health               # "vllm_ok": true 확인
docker compose logs -f app                      # 앱 콘솔 로그 (상세 기록은 ./logs)
docker compose up -d --build app                # 코드 수정 후 앱만 다시 배포
docker compose down                             # 중지 (모델 캐시 볼륨은 유지)
```

컨테이너 콘솔 로그는 컨테이너마다 50 MB × 5개로 순환됩니다. 앱의 상세 로그는 호스트의 `./logs`에 남습니다(아래 "로그" 참고).

## Docker 없이 실행

```bash
# 1) VLM 서버 (GPU 머신, 포트 8000)
pip install vllm
bash server/run_vllm.sh

# 2) 앱 서버 (포트 8080)
pip install -r server/requirements.txt
cd server && python app.py

# 3) HTTPS 주소 만들기 (둘 중 하나)
cloudflared tunnel --url http://localhost:8080
# ngrok http 8080
```

출력된 `https://…` 주소를 폰 Chrome에서 엽니다. 먼저 `https://…/api/health`에서 `"vllm_ok": true`인지 확인하세요.

### 환경 변수 (app.py)

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `VLLM_BASE_URL` | `http://localhost:8000/v1` | vLLM OpenAI 호환 API 주소 |
| `VLLM_MODEL` | `Qwen/Qwen3-VL-8B-Instruct` | 모델 이름 (vLLM에 띄운 이름과 같아야 함) |
| `VLLM_API_KEY` | `EMPTY` | vLLM에 `--api-key`를 줬다면 같은 값 |
| `VLLM_TIMEOUT` | `60` | VLM 응답 대기 시간(초) |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | 앱 서버 주소 |
| `LOG_DIR` | `./logs` | 로그 위치 |
| `DEBUG` | (없음) | 설정하면 정적 파일 요청까지 기록 |

## 사용법

1. 물체를 책상이나 바닥에 두고 [측정 시작]을 누릅니다. 카메라·AR 권한을 허용합니다.
2. 물체 옆 바닥면을 가운데 원으로 비춥니다. 원이 초록색이 되면 화면을 탭합니다.
3. 물체를 점선 사각형 안에 넣고 [스캔 시작]을 누릅니다. 5초 동안 물체 주위를 천천히 반 바퀴 돕니다.
4. 측정값과 VLM 후보가 나오면 맞는 품목을 누릅니다.
5. 결과 화면에서 실제 무게·치수를 적고 [결과 저장]을 누르면 정확도 평가용 데이터가 쌓입니다(선택).

### 사진 모드 (아이폰 등)

1. [사진으로 측정]을 누르고 기준물(A4 용지 또는 신용카드)을 고릅니다.
2. 기준물을 물체 옆 **같은 바닥면에 평평하게** 놓고, 둘 다 나오게 **비스듬히 위에서(약 30~50도)** 찍습니다.
3. 노란 점 4개를 기준물의 네 모서리에 맞춥니다. 어느 변이 긴 변인지는 자동으로 판별합니다.
4. 물체에 점 4개를 맞춥니다. A는 바닥에 닿은 앞쪽 모서리, B·C는 A 양옆의 바닥 모서리, D는 A 바로 위 꼭대기입니다. 화면 아래에 치수가 실시간으로 나옵니다.
5. [측정 완료]를 누르면 이후 과정(VLM 후보 → 선택 → 저장)은 AR 모드와 같습니다.

계산 방식은 이렇습니다. 기준물의 실제 크기로 사진 속 바닥면의 원근을 풀고, 초점거리는 사진 EXIF(35mm 환산)를 쓰거나 없으면 기준물 모양에서 추정합니다. 그 다음 바닥 점은 바닥면 위의 위치로, 꼭대기 점은 A를 지나는 수직선 위의 높이로 바꿉니다.
부피는 외곽 상자 부피이며, 원통형 품목(`categories.json`의 `"shape": "cylinder"`)은 π/4를 곱합니다.

## 로그

실행 중 기록은 모두 `logs/`에 남습니다.

| 파일 | 내용 |
| --- | --- |
| `server.jsonl` | 서버 이벤트. 요청마다 `rid`, 상태 코드, 처리 시간. VLM 호출 시간·토큰 수·최상위 후보·문제점, 오류 |
| `client.jsonl` | 폰 브라우저 로그. 세션 시작(기기 정보), WebXR 기능, 평면 지정, 1초마다 프레임 통계(fps, 깊이 유효 비율, 점 수), 측정 결과·통계, VLM 결과, 사용자 선택, 자바스크립트 오류 |
| `measurements/YYYYMMDD/<측정ID>/` | `image.jpg`(VLM에 보낸 이미지), `request.json`(측정값·프롬프트 전문), `vlm_raw.json`, `vlm_parsed.json`, `result.json` |
| `results.jsonl` | 저장한 최종 결과와 실측값을 한 줄씩 기록 (평가용) |
| `vllm.log` | `run_vllm.sh`의 출력 (Docker 배포에서는 `docker compose logs vllm`) |

디버깅 요령:
- 폰 화면 오른쪽 아래 [로그] 버튼으로 같은 로그를 바로 볼 수 있습니다.
- 한 번의 측정은 `measurement` 값으로 묶입니다. 예: `grep '"measurement": "<ID>"' logs/client.jsonl`
- `image.jpg`에 그려진 초록 상자가 물체와 어긋나 있으면, 카메라 이미지와 화면 투영이 맞지 않는 기기입니다. 해당 기기 정보와 함께 확인하세요.
- 깊이가 안 잡히면 `frame_stats`의 `depthValidRatio`와 `depthError`를 보세요.

평가 예시 (실측 무게를 입력한 결과만):

```bash
python3 - <<'EOF'
import json
rows = [json.loads(l) for l in open('logs/results.jsonl') if '"weight_g"' in l]
for r in rows:
    lo, hi = r['chosen']['weight_kg']; true = r['ground_truth']['weight_g'] / 1000
    print(f"{r['chosen']['category']:22s} 실측 {true:.3f} kg  추정 {lo:.3f}~{hi:.3f}  {'포함' if lo <= true <= hi else '벗어남'}")
EOF
```

## 테스트 (GPU·폰 없이)

```bash
node tests/geometry.test.js                       # AR 모드: 치수·부피·무게·상식 검사
node tests/photo.test.js                          # 사진 모드: 카메라 각도·초점거리·점 찍기 오차
python tests/mock_vllm.py &                       # 가짜 vLLM (포트 8001)
cd server && VLLM_BASE_URL=http://127.0.0.1:8001/v1 python app.py
```

## 조정 포인트

- `web/main.js`의 `CONFIG`: 스캔 시간, 깊이 샘플 격자, 최대 깊이
- `web/measure/heightmap.js`의 `DEFAULTS`: 평면 노이즈 기준 높이, 격자 크기(5 mm → 1 cm → 2 cm 자동), 가장자리 처리
- `data/categories.json`, `data/materials.json`: 값은 모두 상식 수준의 초기 추정치입니다. 실측 결과(`results.jsonl`)를 보고 채움 비율·밀도를 보정하세요.

## 알려진 한계

- WebXR 부분(깊이 읽기, 카메라 이미지, 화면 투영)은 실제 Android 기기에서 아직 검증하지 않았습니다. 첫 테스트에서 로그를 꼭 확인해 주세요.
- 높이맵 방식이라 아래가 빈 물체(의자, 손잡이 있는 컵)는 부피를 크게 잡습니다. 이는 품목별 채움 비율로 보정합니다.
- 3 cm보다 작은 물체, 투명·반사 물체, 다른 물체와 붙어 있는 물체는 측정이 부정확합니다.
- 사진 모드의 정확도는 점을 얼마나 정확히 찍느냐에 달려 있습니다. 가상 사진 시험에서 점마다 3픽셀(1600px 사진 기준) 오차를 주면, 세 치수 중 가장 큰 오차가 중앙값 기준 약 5%(30~45도 촬영)에서 12%(약 70도, 위에서 내려다봄)였습니다. 그래서 너무 위에서 찍으면 경고합니다.
- 사진 모드는 물체를 상자로 근사합니다. 원통형 외의 비정형 물체는 부피가 크게 잡힙니다. 기준물이 물체와 다른 높이(예: 바닥과 책상)에 있으면 치수가 틀립니다.
- HEIC 등 JPEG가 아닌 사진은 EXIF 초점거리를 읽지 못해 기준물 모양으로 추정합니다(신뢰도가 낮아질 수 있음).
