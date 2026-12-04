# Troubleshooting and limitations

## No overlay

1. Check **Allow on this site** in the popup. Open the manager's **Website permissions** to verify access.
2. Confirm that translations and translated view are enabled and global opacity is above zero.
3. Check **Library** for the right target URL, source and package. Rescan the source after editing the manifest or layers.
4. Ensure the original image has loaded and is near the viewport. Open **Conflict inspector** from the page popup to inspect the selected tab.
5. Compare the current original URL with its rule. A different query or view URL may require a target entry, explicit ignored query keys, or selector scope. Check for duplicates or equal-priority candidates.

## Local source needs attention

Use **Reconnect** to grant read access again. Chrome can ask to reauthorize a directory after restart or after permission removal. If a directory was moved or deleted, use **Replace folder** to select its new location. Chrome can prevent selection of sensitive operating system directories. Local change detection uses file modification time and size. For tools that preserve both when replacing a file, update its timestamp before syncing. Renaming a local package directory changes its indexed identity.

## Alignment and website coverage

The generic integration supports images in a webpage's main document. It accounts for scrolling, viewport resizing, responsive image sources, `object-fit`, `object-position`, and ordinary axis-aligned scaling. Modal and fullscreen containers can display overlays when their contents include supported image elements. Native fullscreen directly on an image, iframe documents, canvas-rendered readers, CSS background images, inaccessible shadow DOM, and rotated, reflected, or perspective-transformed originals fall outside the generic integration. Custom clipping, advanced masking, moving animations, and unusual stacking contexts may affect overlay placement. Use the alignment tool for composition differences requiring manual offsets or cropping.

FANBOX, Fantia, Patreon, and pixiv are intended targets for declarative manifests. They have not been verified in live accounts. The tested target is the synthetic localhost gallery. Native permission prompts require an interactive Chrome session.

