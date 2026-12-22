# Ink & Iris / application journeys

Preserve the dashboard layout, use local display and UI fonts, and default to light without overriding a saved preference. Navigation and chat retain a dark palette. Pipeline → Interview now has All, Active and Past with outcome filtering and dated event details. The parser ignores ambiguous event matches rather than attributing a transition to multiple roles.

Analytics counts applications, not rounds. Offer alone is not proof of interview. Current status and ordered events determine milestones; date range uses applied date with tracker date fallback. A later outcome remains visible in its original cohort. Undated rows are excluded only for bounded queries. Follow-up and pattern panels remain all-time. The chart uses fixed labels and counts, with a table fallback. No tracker migration.

Chat changes guard against late responses after session changes and socket replacement. Drafts remain in memory only. Scroll back without being pulled down; use Jump to latest to resume following output.

## Packaged assets
- `mermaid@11.17.2` dist/mermaid.min.js (MIT), served locally on demand. SHA256 581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8.
- `@fontsource-variable/fraunces` and `@fontsource-variable/inter` 5.3.2, Latin normal variable weight WOFF2 (OFL); licenses alongside files.

## Review revision

Replace chart, brand, and navigation lime with iris/lavender. Refresh the Playwright baseline for hosted Chromium and override the static plugin’s glob dependency to resolve the outstanding audit findings. Recheck both browser startup and static file serving on CI.

## QA
- PASS: metrics, pipeline actions/writers, chat session and analytics routing tests.
- PASS: isolated Chromium with sample applications: custom date range, past → rejected, timeline on a row without enrichment, New chat clears draft and switching back restores it.
- PARTIAL: no real agent generation or backend cancellation exercised. Existing provider-specific resume semantics remain.
- N/A: Gmail credentials, live deployment, production data writes.

## Remaining checklist
- [ ] Review and run hosted checks before merging into dev.
- [ ] Verify live agent replies, provider-specific resume and cancellation before adding Stop.
- [ ] Diagnose unattended gog in the scheduler environment separately; no credentials changed.
