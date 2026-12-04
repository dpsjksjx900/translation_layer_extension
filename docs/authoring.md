# Write a translation package

Put a UTF-8 `translations.json` in each package directory with its PNG or WebP layers. A subscribed library can be a single package, a parent library, or a nested folder tree. Folder names are arbitrary. The manifest filename is case-sensitive. A package may use the same `id` as a package in another source.

```json
{
  "schemaVersion": 1,
  "targets": [{"url": "https://example.com/works/123"}],
  "pairs": [{
    "original": {"url": "https://cdn.example.com/works/123/cover.jpg"},
    "layer": "layers/cover.en.png"
  }]
}
```

The exact image URL is usually the best rule. Start by inspecting the image and checking its `currentSrc` in Chrome's element inspector. Save the manifest and refresh the source. For additional examples, see the [sample manifests](../examples/).

## Webpage targets

Each item in `targets` requires exactly one `url` or `urlPattern`. Use absolute HTTP or HTTPS URLs. `urlPattern` allows `*` to match zero or more characters after the fixed origin. Match paths and query strings in URL order. Fragments are ignored unless specified in the target. Declare each origin separately. When the same package works across several hosts, add one target per host. Give targets distinct `id` strings to restrict a pair to a subset through its `targets` list.

```json
{
  "targets": [
    {"id": "desktop", "url": "https://example.com/works/123"},
    {"id": "viewer", "urlPattern": "https://viewer.example.net/works/123/*"}
  ],
  "pairs": [{
    "targets": ["viewer"],
    "original": {"collection": "article .gallery img", "index": 2},
    "layer": "chapter/third.webp"
  }]
}
```

## Original image conditions

Conditions are combined with AND. All URL and filename conditions must match the same candidate URL. The extension considers the rendered source, the source declaration, picture and image srcset candidates, and common lazy-image attributes.

| Field | Meaning |
| --- | --- |
| `url` | Exact absolute URL, with the fragment ignored. |
| `ignoreQuery` | Names of query parameters to remove from both URLs before comparing. Requires a URL rule. Other query names, value encodings, and their order are retained. |
| `urlPattern` | Absolute URL with a fixed host and optional `*` wildcards after the host. |
| `filename` | Exact case-sensitive decoded basename. Combine with a gallery selector where possible. |
| `selector` | CSS selector that selects the image element itself. |
| `collection` and `index` | CSS selector yielding a collection of image elements in DOM order and a zero-based index within it. |

A rule that identifies distinct originals on the same webpage is reported as ambiguous. Multiple copies of the same active URL can each receive the same translation. Use explicit scoping to exclude thumbnails, ads, and avatars, especially with filename and URL-pattern rules. Package priorities apply only inside a source. If multiple valid pairs of equal source and package priority match one image, tighten the rules or set an explicit priority.

## Layers and transforms

Layer paths are relative to the package folder. Subfolders are supported. Use ordinary filenames with forward slashes between components. Absolute paths, empty components, encoded paths, and traversal components are invalid. Raster files are limited to 12 MiB and 24 million pixels. The manifest is limited to 512 KiB. Only PNG and WebP images are recognized as layers. Translation layers can use any supported aspect ratio.

The layer starts at normalized `x` and `y` relative to the original image content. Its designated area is `width` by `height` in normalized units. With no overrides, the rectangle is `0, 0, 1, 1`. Negative offsets and sizes greater than one are allowed. Visible content is clipped to the displayed original.

- `stretch` fills the designated rectangle, stretching width and height independently.
- `contain` centers the preserved image aspect ratio inside the rectangle.
- `cover` centers the preserved image aspect ratio and crops to fill the rectangle.
- `rotation` is in clockwise degrees around the layer rectangle's center.
- `opacity` ranges from 0 to 1. It is multiplied by the user's global opacity.

Set package-wide values in `defaults`. Fields in a pair's `transform` override package defaults. If neither document specifies a fit, the extension's **Default rendering mode** applies. Other unspecified values use the full rectangle, zero rotation and full opacity.

```json
{
  "defaults": {"fit": "stretch"},
  "pairs": [{
    "original": {
      "urlPattern": "https://cdn.example.com/images/*/page-03.jpg",
      "selector": "article img"
    },
    "layer": "caption.webp",
    "transform": {"x": 0.05, "y": 0.72, "width": 0.9, "height": 0.22, "fit": "contain", "rotation": -2}
  }]
}
```

Optional fields include `id`, `title`, `creator`, `translator`, `version`, `sourceLanguage`, `language`, and integer `priority` (default 0). Language tags such as `ja`, `en` or `ko` are useful for filtering. Higher package priority wins within a source. Consult the [manifest JSON Schema](../translations.schema.json) for field shapes. Runtime validation also checks URL parsing, duplicate target IDs, and pair references.

## Publish changes

Add a finished package folder to the library that subscribers have registered. Use a new subfolder when publishing a new work. Updating requires replacing the relevant manifest or assets in the existing folder. Next sync reads changes and refreshes applicable pages. Keep original website artwork on its distribution platform. Obtain permission from rights holders where required to distribute the translation layers.

