# MindPulse

회의에서 오가는 말이 실시간으로 마인드맵이 되는 회의록 앱입니다. Rust 코어,
Tauri 2 셸, React + Canvas UI로 되어 있습니다.

[English README](README.md) · [디자인 시스템](DESIGN.md) · [엔진 휴리스틱](docs/ENGINE.md)

![Linux에서 실행한 Tauri 앱, 내장 회의 43초 시점](docs/screenshots/tauri-linux.png)

MVP입니다. 실제 범위는 아래 [되는 것과 안 되는 것](#되는-것과-안-되는-것)에 적었습니다.

## 하는 일

- STT 소스가 트랜스크립트 청크(`{ id, t_ms, speaker, text, confidence }`)를 내보냅니다.
- 규칙 기반 그래프 엔진이 청크마다 이벤트를 만듭니다: `NodeSpawn`, `NodeUpdate`,
  `EdgeLink`, `ClusterForm`, `NodeSplit`, `NodeMerge`, `Decay`, `Prune`.
- UI가 이 이벤트를 포스 기반 캔버스에 그리고, 옆에 트랜스크립트를 보여 줍니다.
  노드를 누르면 그 말이 나온 발화로 이동합니다.

기본 소스는 내장된 한국어 제품 회의 시뮬레이터입니다(화자 4명, 발화 58개,
청크 507개, 3분 23초). 네트워크, 모델, 마이크 없이 바로 동작합니다.

## 실행

필요한 것: Rust stable, Node 20 이상, 운영체제별
[Tauri 2 시스템 의존성](https://tauri.app/start/prerequisites/).

```bash
npm install
```

데스크톱 앱:

```bash
npm run tauri dev
```

엔진만 터미널에서 보기(`-- --fast`는 실시간 대기 생략, `-- --json`은 이벤트 원본 출력):

```bash
cargo run -p mindpulse-core --example demo
```

Tauri 없이 브라우저에서 미리보기. Rust 엔진이 내보낸 이벤트 기록
(`src/fixtures/demo-session.json`)을 재생합니다. `?speed=8`을 붙이면 빨리 재생합니다.

```bash
npm run dev
```

## 테스트

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
npm run lint
npm run test
npm run build
```

## 구조

| 경로 | 내용 |
| --- | --- |
| `crates/mindpulse-core` | 모든 로직. Tauri 의존 없음. STT 소스, 한국어 키워드 휴리스틱, 그래프 엔진, 세션 스레드, 테스트. |
| `src-tauri` | Tauri 2 셸. 커맨드 6개와 이벤트 2개를 코어에 연결하는 얇은 어댑터. |
| `src` | React + TypeScript UI. 포스 시뮬레이션, Canvas 2D 렌더러, 세션 리듀서, 트랜스포트. |
| `docs` | 엔진 휴리스틱 문서와 스크린샷. |

코어에는 선택 기능 `audio` 밖에 플랫폼 코드가 없고, 셸은 `run()`을
`tauri::mobile_entry_point`로 내보냅니다. 같은 크레이트로 Windows, macOS, iOS,
Android를 빌드하도록 짠 구조이며, 실제로 확인한 범위는 아래와 같습니다.

## 되는 것과 안 되는 것

직접 실행해 확인한 것:

- Linux에서 코어 엔진, 시뮬레이터, 테스트.
- Linux에서 Tauri 데스크톱 앱(Xvfb 위 WebKitGTK, 위 스크린샷).
- Chromium에서 브라우저 미리보기(라이트·다크 테마, 휴대폰 크기 화면 포함. 상단 버튼으로 자동·라이트·다크를 바꾼다).
- CI에서 macOS, Windows `cargo check`.

인터페이스만 있고 기본 비활성인 것:

- **마이크** (`MicSource`, cargo 기능 `audio`, cpal 사용). 캡처 코드는 컴파일과
  린트를 통과하지만 실제 장치로 돌려 보지 않았고, 글자로 바꾸려면 인식기가 필요합니다.
- **로컬 Whisper** (`WhisperRsAdapter`, 기능 `whisper`). whisper-rs에 대해
  컴파일만 확인했습니다. 모델 파일로 실행한 적은 없습니다.
- **클라우드 STT** (`CloudSttAdapter`). 요청 구성과 전송 트레이트만 있습니다.
  HTTP 클라이언트를 넣지 않아 키가 있어도 비활성입니다.

앱은 이 세 소스를 비활성 사유와 함께 목록으로 보여 줍니다. 소스를 바꾸는 UI는
없고, 항상 시뮬레이터로 동작합니다.

안 한 것:

- iOS, Android 프로젝트(`tauri ios init` / `tauri android init`)는 생성도 빌드도
  하지 않았습니다. macOS와 Windows는 타입 검사만 했고 실행해 보지 않았습니다.
- 렌더러는 Canvas 2D입니다. WebGL 백엔드를 위한 `GraphRenderer` 인터페이스는
  있지만, WebGL을 요청하면 지금은 Canvas 2D로 대체됩니다.
- 네이티브 메뉴 막대, 회의 저장과 내보내기, 화자 분리, 요약은 없습니다.
- 언어 처리는 휴리스틱입니다(`docs/ENGINE.md`). 내장 대본에 맞춰 조정했으므로
  실제 발화에서는 틀리는 경우가 있습니다.
- 휴대폰 크기 화면에서는 노드가 몰린 곳의 라벨이 겹칠 수 있습니다.
- 프레임: 헤드리스 Chromium에서 노드 약 40개일 때 시뮬레이션과 그리기에 프레임당
  약 1.5~1.7ms가 걸렸습니다. 휴대폰이나 노드 수백 개 규모에서는 측정하지 않았습니다.

## 스크린샷

모두 이 코드를 실제로 실행해 찍었습니다.

| 다크, 노드 선택 | 라이트 | 휴대폰 너비 |
| --- | --- | --- |
| ![다크 테마와 노드 상세 패널](docs/screenshots/web-dark-node-detail.png) | ![라이트 테마](docs/screenshots/web-light.png) | ![휴대폰 크기 화면](docs/screenshots/web-mobile.png) |

## 라이선스

MIT
