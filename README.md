# GoldensHQ AltSource

AltStore / SideStore source for GoldensHQ iOS projects.

- Source URL: `https://goldenshq.github.io/apps.json`
- AltStore add link: `altstore://add-source?url=https://goldenshq.github.io/apps.json`

## Apps

- **Henge Remastered** (`com.henge.app`) — iOS 17.0+
- **GoldenNugget Mobile** (`com.awesomenull.goldennugget`) — iOS 26.0+
- **WorstGestalt** (`com.awesomenull.worstgestalt`) — iOS 26.0+

## Auto-updates

`.github/workflows/update-source.yml` runs `scripts/update-source.mjs` every six
hours (or on demand from the Actions tab). For each app in that script it finds
the newest GitHub release (pre-releases included) with an `.ipa` asset, reads the
version / build / minimum iOS version from the IPA's `Info.plist`, and commits the
new entry to `apps.json` and `altstore.json` (plus the version labels on
`index.html`). Henge is mirrored: its release build is copied to
`assets/Henge.ipa` with the bundle IDs rewritten to `com.henge.app`, because the
upstream build ships as `com.levzhukov.henge`. To add an app, create its release
and add one entry to `APPS`.

Run it locally with `node scripts/update-source.mjs` (optional `GITHUB_TOKEN`
raises the GitHub API rate limit).

## Files

- `apps.json` — primary AltStore source (also mirrored as `altstore.json`).
- `assets/icons/` — app icons.
- `assets/Henge.ipa` — Henge build mirrored from the HengeRemastered release with `com.henge.app` bundle IDs.
- `scripts/update-source.mjs` — release updater run by the workflow.
- `index.html` — landing page with an "Add to AltStore" button.