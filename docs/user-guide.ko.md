# Universal Translation Layer 사용자 가이드

[English user guide](user-guide.md)

Universal Translation Layer는 사용자가 허용한 사이트에서 원본 이미지 위에 로컬 번역 이미지를 표시합니다. 읽으려는 페이지에 맞춰 만든 번역 패키지가 필요합니다. 아래 버튼 이름은 확장 프로그램에 표시되는 영어 이름입니다.

## Chrome에 설치하기

1. 프로젝트의 GitHub **Releases**에서 버전이 표시된 ZIP을 다운로드한 뒤 보관할 폴더에 압축을 풉니다.
2. Chrome 120 이상에서 `chrome://extensions`를 열고 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**를 누르고 `manifest.json`이 있는 폴더를 선택합니다. 확장 프로그램을 사용하는 동안 그 폴더를 같은 위치에 두세요.

## 번역 패키지 추가하고 보기

1. Chrome의 확장 프로그램 메뉴에서 이 확장의 팝업을 열고 **Open manager**를 누릅니다.
2. **Sources**에서 **Add ZIP file**을 누르거나 해당 영역에 번역 ZIP을 끌어다 놓습니다. 압축을 푼 패키지는 **Add local folder**를 누르고 `translations.json`과 PNG 또는 WebP 레이어가 들어 있는 폴더를 선택합니다. 여러 패키지가 들어 있는 상위 폴더도 선택할 수 있습니다.
3. 패키지가 지원하는 페이지를 엽니다. 해당 탭에서 팝업을 열고 **Allow on this site**를 누른 뒤 Chrome의 권한 요청을 승인합니다.
4. **Show translated view**를 켜고 번역이 적용되는 이미지까지 스크롤합니다. 원본을 다시 보려면 같은 스위치를 끕니다.

## 소스 관리하기

- **Move up**과 **Move down**으로 우선순위를 바꿉니다. 우선순위가 높은 소스에 사용할 수 있는 레이어가 없으면 낮은 순위의 소스에서 해당 이미지의 레이어를 찾을 수 있습니다.
- 패키지를 수정한 뒤 해당 소스를 새로 고치거나 **Refresh all**을 누릅니다. 기본 자동 동기화 간격은 30분입니다.
- **Settings → Website permissions**에서 사이트 접근 권한을 삭제할 수 있습니다.

## 번역이 표시되지 않을 때

1. 사이트 접근 권한, **Show translated view**, 번역 레이어의 불투명도를 확인합니다.
2. **Library**에서 패키지 오류를 확인합니다. Chrome이 폴더 접근 권한을 다시 요청하면 **Reconnect**를 누릅니다. 폴더를 옮겼다면 **Replace folder**로 새 위치를 선택합니다.
3. 문제가 발생한 탭의 팝업에서 **Open manager**를 누르고 **Conflict inspector**를 확인합니다. 패키지가 현재 페이지와 로드된 이미지에 모두 일치해야 합니다. 캔버스나 iframe으로 이미지를 표시하는 뷰어는 일반 지원 범위에서 벗어납니다.

다른 사람의 작품을 번역한 패키지를 공유하려면 배포 허락을 확인하세요.

직접 만들려면 [번역 패키지 제작 가이드](package-creation.ko.md)를 참고하세요.
