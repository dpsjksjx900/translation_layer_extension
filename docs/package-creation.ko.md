# 번역 패키지 제작 가이드

[English creation guide](package-creation.md)

번역 패키지는 UTF-8로 저장한 `translations.json`과 PNG 또는 WebP 번역 레이어로 구성됩니다.

## 1. 번역 레이어 만들기

사용 권한이 있는 원본 이미지를 이미지 편집기에서 위치를 맞추기 위한 참고로 불러옵니다. 원본과 같은 크기의 투명 캔버스에 번역문을 배치하고, 원문을 가려야 할 곳에만 배경을 넣습니다. 내보내기 전에 참고용 원본을 숨겨 나머지 영역이 투명하게 남도록 합니다.

번역 레이어를 PNG 또는 WebP로 원하는 작업 위치에 내보냅니다. 레이어 한 장의 한도는 12 MiB 및 2,400만 픽셀입니다.

## 2. 원본 이미지와 번역 레이어 연결하기

이미지가 표시되는 웹페이지 주소를 복사합니다. Chrome 개발자 도구의 **Elements**에서 해당 이미지의 `<img>` 요소를 선택한 뒤, 이미지가 로드되면 **Console**에서 `$0.currentSrc`를 실행합니다. 반환된 이미지 주소를 `original.url`에 넣습니다.

패키지를 구성할 때 번역 레이어를 `translations.json`과 같은 폴더에 두거나, 원하는 하위 폴더에 정리합니다. 아래 예시는 같은 폴더에 두는 경우입니다.

```text
my-translation/
  translations.json
  page-01.ko.png
```

아래 내용을 `translations.json`으로 저장하고 예시 주소 두 개를 실제 웹페이지와 이미지 주소로 바꿉니다.

```json
{
  "schemaVersion": 1,
  "title": "내 번역",
  "language": "ko",
  "targets": [{"url": "https://example.com/works/123"}],
  "pairs": [
    {
      "original": {"url": "https://cdn.example.com/works/123/page-01.jpg"},
      "layer": "page-01.ko.png"
    }
  ]
}
```

원본 이미지마다 `pairs`에 항목을 하나씩 추가합니다. `layer`에는 `translations.json` 기준 상대 경로를 적습니다. 예를 들어 레이어를 `layers` 하위 폴더에 뒀다면 `layers/page-01.ko.png`로 적습니다.

## 3. 테스트하고 ZIP으로 묶기

1. **Open manager → Sources → Add local folder**에서 `my-translation` 폴더를 선택합니다.
2. 대상 페이지를 열고 **Allow on this site**로 권한을 허용한 뒤 **Show translated view**를 켭니다. 창 크기를 바꿔 가며 번역 위치를 확인합니다.
3. 레이어가 보이지 않으면 **Library**와 **Conflict inspector**를 확인합니다. 위치가 어긋나거나 잘리면 **Alignment tool**에서 미리 보고 내보낸 설정을 해당 항목의 `transform`에 붙여 넣습니다. 수정 후 소스를 새로 고칩니다.
4. 패키지 폴더 또는 그 안의 파일을 ZIP으로 압축합니다. 매니페스트와 레이어의 상대 경로를 유지하세요. 256 MiB 이하의 암호화되지 않은 단일 ZIP으로 만들고, 공유 전에 **Add ZIP file**로 테스트합니다.

번역 레이어를 배포할 권한이 있는지 확인하세요. 설치와 소스 관리 방법은 [한국어 사용자 가이드](user-guide.ko.md)를 참고하세요.
