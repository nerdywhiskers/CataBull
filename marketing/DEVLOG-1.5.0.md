# Marketing refresh for 1.5.0

The dashboard reference is `556efd8d428204f9357af867b64c6cb292305108` (PR #100). All five shared CSS copies match that commit after the two font URLs in `theme.css` are made relative. The Fraunces and Inter font files and their licenses match the reference byte for byte. The demo uses its existing sample roles and profile. Chat controls preview the interface locally.

## PR checklist

- [x] Captured the old Discover page at 1440 and 390 px before changing the demo. The compact header was absent at both widths, and the regression failed on its header assertion. The old rail had the Chat and Terminal tabs, neither picker below Message, and a left edge of 390 px after tapping Chat on mobile.
- [x] Passed the static Playwright checks under `/preview/CataBull/` in Chromium 159.0.8154.58. All six demo pages were reachable at both widths. The compact rail opened at x=1120 on desktop and x=0 on mobile. The checks covered keyboard focus, chat previews, theme persistence, page width, and local asset loads. Chromium reported rendered Fraunces and Inter glyphs on each demo page. The lowest measured text contrast for the checked actions was 6.66:1 across both themes.
- [x] Regenerated the 2880 × 1800 landing hero from the Discover fixture over `file://`. The snapshot script waits for the rail, cards, images, and both local fonts.

Run from the repository root. Set `CATABULL_CHROMIUM` to an installed browser if the Playwright Chromium build is unavailable.

```sh
CATABULL_CHROMIUM=/usr/bin/google-chrome node marketing/snapshot.mjs
CATABULL_CHROMIUM=/usr/bin/google-chrome CATABULL_QA_SCREENSHOTS=/tmp/catabull-150-after node marketing/demo-qa.mjs
git diff --check
```
