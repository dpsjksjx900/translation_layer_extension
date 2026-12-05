# Create a translation package

[한국어 제작 가이드](package-creation.ko.md)

A package contains a UTF-8 `translations.json` manifest and one or more PNG or WebP translation layers.

## 1. Draw the translated layer

Use an original image you are authorized to use as an alignment reference in your image editor. Start with a transparent canvas with the original image's dimensions. Draw the translated text and any backing needed to cover the original text. Hide the reference before exporting so the rest of the layer stays transparent.

Export the translation layer as PNG or WebP to your preferred working location. Each layer must be at most 12 MiB and 24 million pixels.

## 2. Map the layer to the original

Copy the URL of the page where the image is displayed. In Chrome DevTools, inspect the image, select its `<img>` element in **Elements**, and evaluate `$0.currentSrc` in **Console** after the image loads. Use the returned image URL in `original.url`.

When assembling the package, put the translation layers alongside `translations.json` or organize them in subfolders of your choice. This example puts both files in the same folder.

```text
my-translation/
  translations.json
  page-01.en.png
```

Save the following as `translations.json`, replacing the two example URLs with your page and image URLs:

```json
{
  "schemaVersion": 1,
  "title": "My translation",
  "language": "en",
  "targets": [{"url": "https://example.com/works/123"}],
  "pairs": [
    {
      "original": {"url": "https://cdn.example.com/works/123/page-01.jpg"},
      "layer": "page-01.en.png"
    }
  ]
}
```

Add one entry to `pairs` for each original image. Set `layer` to the path relative to `translations.json`. For example, if the layer is in a `layers` subfolder, use `layers/page-01.en.png`.

## 3. Test and package it

1. In **Open manager → Sources → Add local folder**, select `my-translation`.
2. Open the target page, grant **Allow on this site**, and turn on **Show translated view**. Check alignment at different window sizes.
3. If the layer is missing, check **Library** and **Conflict inspector**. If it is offset or cropped, preview it in **Alignment tool** and paste the exported settings into the affected entry's `transform`. Refresh the source after changes.
4. When ready, zip the package folder or its contents. Keep the manifest and image paths together. Use a single unencrypted ZIP up to 256 MiB and test it with **Add ZIP file** before sharing.

Check that you have permission to distribute the translation layers. See the [user guide](user-guide.md) for installation and source management.
