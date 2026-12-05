# Universal Translation Layer user guide

[한국어 사용자 가이드](user-guide.ko.md)

Universal Translation Layer displays local translation images over matching images on websites you allow. You need a translation package made for the page you want to read.

## Install in Chrome

1. Download the versioned ZIP from the project's GitHub **Releases** page and extract it to a folder you can keep.
2. In Chrome 120 or later, open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`. Keep the folder in place while using the extension.

## Add a package and read

1. Open the extension popup from Chrome's extensions menu and choose **Open manager**.
2. Under **Sources**, use **Add ZIP file** or drop a translation ZIP onto the section. For an extracted package, use **Add local folder** and select the folder containing `translations.json` and its PNG or WebP layers. You can also select a parent folder containing several packages.
3. Visit the page the package supports. Open the extension popup on that tab, click **Allow on this site**, and approve Chrome's permission prompt.
4. Turn on **Show translated view** and scroll to a matching image. Turn it off to return to the original view.

## Manage sources

- Use **Move up** and **Move down** to change priority. If the preferred source lacks a usable layer for an image, the extension can use a lower-priority source.
- After editing a package, refresh its source or click **Refresh all**. Automatic sync runs every 30 minutes by default.
- Remove site access under **Settings → Website permissions**.

## If a translation is missing

1. Check site access, **Show translated view**, and translation opacity.
2. Check **Library** for package errors. Use **Reconnect** if Chrome requests folder access again, or **Replace folder** if the folder moved.
3. From the affected tab's popup, choose **Open manager** and check **Conflict inspector**. The package must match both the page and the loaded image. Canvas-based and iframe readers are outside generic coverage.

Check distribution rights before sharing a third-party translation package.

To make your own package, follow the [translation package creation guide](package-creation.md).
