# Universal Translation Layer

Universal Translation Layer is a Chrome Manifest V3 extension that displays transparent PNG and WebP translations over images already rendered by a website. You can combine local folders and ZIP archives in one library and set their priority.

## Install from GitHub Releases

[English user guide](docs/user-guide.md) · [한국어 사용자 가이드](docs/user-guide.ko.md)

[Create a translation package](docs/package-creation.md) · [번역 패키지 제작 가이드](docs/package-creation.ko.md)

1. Download the `universal-translation-layer-v<VERSION>.zip` asset from **Releases** and extract it to a folder you intend to keep.
2. Open `chrome://extensions` in Chrome 120 or later and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.

## Try the local demo from source

1. Open `chrome://extensions` in Chrome 120 or later and turn on **Developer mode**.
2. Choose **Load unpacked** and select this project's `dist` directory. The unpacked build is ready to use. If working from a source-only checkout, run `npm run build` to generate it.
3. Run `npm run demo`, then open [the local demo](http://127.0.0.1:8765/).
4. From the extension popup, choose **Open manager**. Under **Sources**, add `examples/library-primary` followed by `examples/library-fallback`. The primary library deliberately lacks its second layer.
5. Back on the demo tab, open the extension popup and select **Allow on this site**. The first image gets a caption. Choose **Insert second image** to see automatic matching and fallback. Try changing the source order or switching **Show translated view** off and on.

The [example folders](examples/) contain only synthetic artwork and translation assets. To regenerate the images, use `node tools/fixtures.mjs`.

## Manage subscriptions

- **Add a source.** In **Sources**, choose **Add local folder** for a package or its parent folder. Drop a ZIP archive onto **Sources** or select it with **Add ZIP file**. Folder sources discover packages and ZIPs in subfolders automatically. ZIPs can contain a package at the root, a wrapper directory, or several packages.
- **Prepare a ZIP.** Keep each `translations.json` together with its package-relative PNG or WebP files. Use a single, unencrypted ZIP up to 256 MiB with stored or Deflate entries and UTF-8 paths. Split ZIPs, ZIP64, and archives inside archives are unsupported.
- **Set priority.** Drag a source by its handle or use **Move up** and **Move down**. The top source has highest priority. An image may fall back to the next source when the preferred source has no valid layer for that image. Packages with higher `priority` values win ties within a source. Two valid candidates at the same precedence suppress that image's overlay.
- **Sync changes.** The default auto-sync interval is 30 minutes. Set an override per source, refresh an individual source, or use **Refresh all**. Auto-sync uses Chrome alarms and also considers stale relevant sources on page visits. Enabled sources are checked on Chrome startup. Successful rescans update open pages when mappings or assets change.
- **Publish an update.** Add a folder with `translations.json` and its translation layers to an existing registered library. Edit or replace files in place as needed. Subscribers receive changes at the next successful sync. They can also request a refresh from the popup or manager.
- **Inspect a result.** Launch the manager from the page's popup to preselect that tab in **Conflict inspector**. Expand a result to see its selected layer, rejected candidates, and fallback. **Library** lists manifest errors and assets that cannot be located, read, or identified unambiguously.
- **Adjust a layer.** In **Alignment tool**, select local originals and translation layers for the preview. Adjust normalized geometry, rotation, fit, and opacity, then copy or export the transform JSON. Paste it under a pair's `transform` in its manifest.

Website access is opt-in per protocol and hostname. You can grant it in the popup or add and remove sites under **Settings → Website permissions**. A grant applies to that hostname across ports. Manifest targets still match the precise configured origin, including a non-default port.

## Development and verification

Node.js 22.15 or later is required for the fixture generator and test runner. There are no extension runtime dependencies.

```sh
npm ci
npm run build
npm run check
npm run typecheck
npm test
npm run test:chrome
```

- The build copies native extension modules and bundles the page script for Chrome's isolated world. `dist/manifest.json` is the installable entry point.
- `npm run check` performs syntax and build contract checks. `npm run typecheck` statically checks JavaScript with the TypeScript compiler.
- Tests use synthetic images, ZIP archives, and fake source trees.
- The Chrome test uses a disposable profile, loads the production extension, and checks its manager. An isolated localhost-only variant exercises rendering in Headless Chrome, where the optional website permission dialog requires interaction. Browser tests write synthetic fixture directories into origin-private storage to exercise real directory handles and IndexedDB without a native folder dialog. Set `CHROME_BIN` if Chrome is installed at a different path.
- Chrome-specific behavior follows the official [File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), [scripting reference](https://developer.chrome.com/docs/extensions/reference/api/scripting), and [alarms reference](https://developer.chrome.com/docs/extensions/reference/api/alarms).
- For a live smoke test, run the installation steps above using the real folder picker and website access prompt. Add a package, modify an image, then remove the package and refresh. Check that denying folder access removes the source’s layers after the next refresh.

Main modules are in [src](src/). The [authoring guide](docs/authoring.md) documents the manifest, and the [JSON Schema](translations.schema.json) supports editor validation. See [troubleshooting and limitations](docs/troubleshooting.md) for details on access, automatic sync, and site compatibility.

## Package a GitHub release

On Windows, run the development checks above, then package the release:

```sh
npm run package
```

The command builds a fresh extension and writes the ZIP with the English and Korean guides to `release/`. The default name is `universal-translation-layer-v<VERSION>.zip`. To choose the file name, pass it after `--`. The command adds `.zip` if omitted and replaces any existing ZIP with the same name.

```sh
npm run package -- "Universal Translation Layer v1.0.0.zip"
```

Create a GitHub release tagged `v<VERSION>`, using the version from `src/manifest.json`, and attach the ZIP from `release/`. The archive should contain `manifest.json` at its root. Use the synthetic packages under `examples/` for public demos. Include third-party translation packs only when you have permission to distribute them.

## Privacy and rights

The extension neither fetches nor copies original website images. It uses image metadata already visible to the page and draws independent translation layers in non-interactive overlays. Diagnostics stay in the tab. Alignment uses local preview files and exports only transformation JSON. There is no telemetry. Translation packages supply data and raster images and cannot run scripts. Distributing translation layers may still require the original copyright holder's permission.

