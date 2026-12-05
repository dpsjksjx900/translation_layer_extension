# Universal Translation Layer

A Chrome extension that displays translated text and artwork over website images using transparent PNG or WebP layers from local folders and ZIP archives.

## Install

1. Download `universal-translation-layer-v<VERSION>.zip` from the project's [GitHub Releases](https://github.com/dpsjksjx900/translation_layer_extension/releases) and extract it to a folder you can keep.
2. In Chrome 120 or later, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.

## Use a translation package

1. Open the extension popup and choose **Open manager**.
2. Under **Sources**, add a local folder containing a package or drop in a ZIP archive. A package contains `translations.json` and the PNG or WebP layers it references.
3. Visit a website covered by the package. Open the extension popup and choose **Allow on this site**.

Put your preferred source at the top of **Sources**. If it lacks a usable layer for an image, the extension can fall back to a lower-priority source. Sources sync every 30 minutes by default, and you can refresh them manually after editing a package.

Use **Conflict inspector** to see which layer was selected and why other candidates were rejected. Use **Alignment tool** to preview a layer over a local image and export its positioning settings.

## Documentation

| Topic | English | 한국어 |
| --- | --- | --- |
| Install and use the extension | [User guide](docs/user-guide.md) | [사용자 가이드](docs/user-guide.ko.md) |
| Create a translation package | [Package creation guide](docs/package-creation.md) | [번역 패키지 제작 가이드](docs/package-creation.ko.md) |

See the [manifest reference](docs/authoring.md), [JSON Schema](translations.schema.json), and [troubleshooting guide](docs/troubleshooting.md) for package format, validation, and site compatibility.

## Try the local demo

With Node.js 22.15 or later installed, run these commands from the repository root.

```sh
npm ci
npm run build
npm run demo
```

1. Load `dist/` as an unpacked extension using the installation steps above.
2. Open the [local demo](http://127.0.0.1:8765/).
3. In the extension manager, add `examples/library-primary` and `examples/library-fallback` in that order.
4. Return to the demo tab and choose **Allow on this site** in the extension popup. The first image shows a caption from the primary source. Click **Insert second image** to see a caption from the fallback source.

The [example packages](examples/) use synthetic artwork. Run `node tools/fixtures.mjs` to regenerate the images.

## Development

The extension has no runtime dependencies. The build writes the unpacked extension to `dist/`.

```sh
npm ci
npm run build
npm run check
npm run typecheck
npm test
npm run test:chrome
```

The Chrome tests use a disposable profile and synthetic fixtures. Set `CHROME_BIN` if Chrome is installed at a custom path. To verify the native folder picker and website permission prompt, run the local demo in Chrome and grant access through the extension popup.

### Package a release

On Windows, run `npm run package` after the development checks. It builds the extension and writes `release/universal-translation-layer-v<VERSION>.zip` with the English and Korean guides and `manifest.json` at the archive root. To override the filename, pass it after `--`. Packaging replaces an existing ZIP with the same name.

Create a GitHub release tagged `v<VERSION>`, using the version in [src/manifest.json](src/manifest.json), and attach the generated ZIP.

## Privacy and rights

Website access is opt-in by protocol and hostname. The extension uses image metadata available on the page and draws a separate overlay. Original images stay on the page, diagnostics stay in the tab, and the extension collects no telemetry. Translation packages contain data and raster images. Distribute translation layers only if you have the necessary rights.
