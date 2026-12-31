# EchoPaper

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | **한국어**

EchoPaper는 논문을 읽고, 실험을 기록하고, LaTeX 원고를 작성하는 로컬 연구 작업 환경입니다. 브라우저에서 실행되며 내 컴퓨터에 있는 파일을 그대로 사용합니다. 평소에 쓰던 편집기나 코딩 도우미로 같은 파일을 수정할 수도 있습니다.

논문을 읽다가 필요한 문장을 만나면 번역하고, 발췌한 내용과 원문 페이지를 읽기 노트에 남겨 둘 수 있습니다. 나중에 관련 연구를 정리하거나 실험 결과를 검토할 때 당시의 자료와 기록을 다시 찾아보기 편합니다.

## 주요 기능

- 로컬 자료실의 PDF를 읽고, 원문 제목과 중국어 번역 제목을 검색합니다. 학회, 학술지, 연도, 키워드로 논문을 찾고 원문과 번역을 나란히 볼 수 있습니다. 읽으면서 발췌한 내용과 Markdown 노트를 저장할 수 있습니다.
- 연구 주제별로 문헌과 실험 기록, 진행 상황을 정리합니다. 문헌 관계도로 논문 사이의 관계를 살펴보고, 실험 근거를 원고의 해당 부분에 연결할 수 있습니다.
- LaTeX 원고를 편집하고 Tectonic으로 컴파일합니다. 원고와 PDF 사이를 오가며 위치를 찾고, PDF 주석을 달거나 버전을 비교할 수 있습니다. 심사 의견에 대한 답변을 항목별로 정리하고 제출용 압축 파일을 검사한 뒤 내보낼 수 있습니다.
- 직접 설정한 AI 모델로 논문에 관해 질문하거나 원고를 다듬을 수 있습니다. 수정 제안의 차이를 비교하고 적용할 부분을 선택합니다. 논문이나 노트를 바탕으로 편집 가능한 `.pptx` 발표 자료도 만들 수 있습니다.
- “我的修改”는 직접 수정한 문단을 연두색으로 표시합니다. 한 글자만 입력하거나 붙여넣거나 삭제해도 문단 전체가 표시됩니다. 초안과 AI만 수정한 문단은 원래 색을 유지합니다. 화살표로 수정한 문단을 찾아보거나 표시를 숨길 수 있습니다. 표시가 원고나 PDF에 남지 않습니다.
- CLI와 MCP 플러그인을 통해 외부 도우미에서도 같은 연구 작업 환경을 사용할 수 있습니다.

## 설치 및 실행

### Windows 설치 버전(v1.0.0)

[v1.0.0 릴리스](https://github.com/Blueeeecho/EchoPaper/releases/tag/v1.0.0)에서 [EchoPaper-1.0.0-win-x64.exe](https://github.com/Blueeeecho/EchoPaper/releases/download/v1.0.0/EchoPaper-1.0.0-win-x64.exe)를 다운로드합니다. 설치 프로그램을 실행한 다음 논문과 노트를 보관할 로컬 작업 폴더를 선택하세요. Node.js, Python, Git, Tectonic이 포함되어 있습니다.

이 미리 보기 설치 프로그램은 코드 서명이 되어 있지 않아 Windows에서 SmartScreen 경고가 표시될 수 있습니다. 설치 버전은 현재 소스보다 이전에 배포된 버전입니다. 최신 기능을 사용하려면 아래 방법으로 실행하세요.

### macOS 또는 Windows에서 소스로 실행

**Node.js 22.13 이상의 22.x 또는 Node.js 24.x**, **Git 2.28+**, **Python 3**를 먼저 설치합니다. ZIP으로 소스를 내려받아도 Git이 필요합니다. `_system`만 복사하지 말고 저장소 전체를 같은 폴더에 보관해 주세요.

```sh
git clone https://github.com/Blueeeecho/EchoPaper.git
cd EchoPaper
```

macOS에서는 `启动工作台.command`, Windows에서는 `启动工作台.bat`를 더블 클릭합니다. EchoPaper를 종료할 때는 운영체제에 맞는 `停止工作台` 스크립트를 사용하세요. 처음 실행하거나 macOS와 Windows 사이에서 작업 환경을 옮긴 후 처음 실행할 때는 `registry.npmmirror.com`에서 잠금 파일에 지정된 npm 의존성과 각 플랫폼용 바이너리를 설치하기 위해 인터넷 연결이 필요합니다.

브라우저가 자동으로 열리지 않으면 실행 스크립트가 표시한 주소를 사용하세요. 기본 주소는 `http://127.0.0.1:4173`이며, 해당 포트가 사용 중이면 다른 포트가 선택됩니다.

터미널에서 직접 실행할 수도 있습니다.

```sh
npm --prefix _system ci --no-audit --no-fund
npm --prefix _system run build
node _system/scripts/control.mjs start
```

외부 도우미와 함께 소스 빌드를 플러그인 모드로 실행하려면 실행 중인 EchoPaper를 먼저 종료한 뒤 `node _system/scripts/control.mjs start --plugin`을 실행하세요. 호스트 설정은 [플러그인 안내](_system/docs/PLUGIN.md)를 참고하세요.

저장소에는 테스트용 합성 예제 프로젝트 `papers/DEMO/`가 있습니다. LaTeX 원고를 수정할 때마다 컴파일하지는 않습니다. 새 PDF가 필요할 때 컴파일 대상 파일을 저장하거나 컴파일 버튼을 누르세요.

### 필요한 기능 설정하기

- **LaTeX 컴파일:** Tectonic과 템플릿에 필요한 글꼴을 설치합니다. 컴파일러를 찾지 못하면 `TECTONIC_PATH`를 지정하세요. 첫 컴파일 시 TeX 번들을 다운로드할 수 있습니다. 오프라인에서 컴파일하려면 기존 캐시를 사용하거나, EchoPaper를 시작하기 전에 `TECTONIC_BUNDLE_PATH`에 신뢰할 수 있는 호환 로컬 디렉터리, ZIP 또는 TTB 파일의 절대 경로를 지정합니다. 이 설정을 사용하면 기본 온라인 번들로 다시 시도하지 않습니다.
- **AI, 번역 및 OCR:** 논문 읽기, 노트 작성, 로컬 검색, LaTeX 편집에는 API 키가 필요하지 않습니다. AI 대화, 문서 번역 또는 OCR을 사용하려면 설정에서 사용할 엔드포인트와 인증 정보를 입력하세요. 외부 서비스를 사용하면 처리를 요청한 텍스트나 문서가 해당 서비스로 전송될 수 있습니다. 인증 정보는 저장소가 아닌 macOS 키체인 또는 Windows 자격 증명 관리자에 보관됩니다.
- **발표 자료:** 기본 제공 HZAU 슬라이드 템플릿에는 LiSu(隶书)와 Times New Roman 글꼴이 필요합니다. 필요한 글꼴이 없으면 임의로 다른 글꼴로 대체하지 않습니다.

npm 의존성을 설치했는데도 실행되지 않으면 `npm --prefix _system run doctor`로 점검할 수 있습니다.

macOS 키체인이 잠겨 있으면 자동 OCR과 번역이 일시 중지되며, 이미 처리한 내용은 보존됩니다. 설정에서 해당 서비스를 테스트한 뒤 자료실에서 자동 처리를 다시 활성화하세요. 인증 정보를 테스트하거나 저장할 때 시스템 권한 요청 창이 나타날 수 있습니다. 자세한 내용은 [번역 및 OCR 설정 안내](_system/docs/TRANSLATION_SERVICES.md)를 참고하세요.

## 문서

- [CLI와 MCP 플러그인](_system/plugin/README.md)
- [로컬 API](_system/docs/LOCAL_API.md) 및 [연구 작업 환경 API](_system/docs/ACADEMIC_API.md)
- [번역 및 OCR 설정](_system/docs/TRANSLATION_SERVICES.md)
- [macOS 런처](_system/native/README.md)

## 공유 및 라이선스

이 공개 소스에는 개인 논문과 문헌 자료실, 인증 정보가 포함되어 있지 않습니다. EchoPaper를 사용한 뒤에는 로컬 작업 환경 전체를 ZIP 파일로 공유하지 마세요. 제외해야 할 항목은 [SHARING_NOTES.md](SHARING_NOTES.md)에 정리되어 있습니다.

EchoPaper의 자체 코드와 문서는 [MIT 라이선스](LICENSE)를 따릅니다. 서드파티 패키지는 각각의 라이선스를 따릅니다. HZAU 슬라이드 템플릿, 대학 로고, 사진 및 기타 제3자 자료는 MIT 라이선스의 적용 대상이 아니며, 권리는 기존 권리자에게 귀속됩니다. 자세한 내용은 [ACADEMIC_REUSE.md](_system/docs/ACADEMIC_REUSE.md)를 참고하세요.
