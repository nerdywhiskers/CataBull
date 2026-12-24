# Button contrast and chat rail

Seeded Chromium renders the default light-theme Search Keywords button with navy `#102342` on cobalt `#294BDE` (2.35:1). The `btn-soft` variant also serves Add Company and the pending-job Applied actions. Its hover switches to lavender, and the dark theme uses lavender at rest. Quick Scan and Send already use white on cobalt. Fix the shared `btn-soft` treatment and give its actions descriptive icons. Keep primary action ink light and secondary labels readable in both themes.

The rail header is 73 px tall, largely from a 40 px badge and 16 px padding. The transcript starts with another 18 px of padding. The 225 px composer puts a 54 px labeled picker group above the message and reserves room for New and History in the composer toolbar.

ShotForge’s `src/components/assistant-rail-header.tsx` places New, History and Collapse alongside the rail context in one row. Its `src/components/assistant-rail.tsx` and `assistant-rail-composer.tsx` put the model and skills under the textarea, with the submit action at the trailing edge. Its `app/globals.css` bounds the model control and keeps header actions from shrinking. Adapt that hierarchy with CataBull’s native agent and model selects, current session state and right dock.

## Implementation

Search Keywords, Add Company and Applied use neutral surfaces and currentColor icons. Primary actions use opaque cobalt with white ink and darken on hover. The rail uses a 41 px header with New, History and Close. History opens below the header and Escape returns focus to its trigger.

Agent and Model are still native selects. They share the footer below the textarea and leave a second row for Skills and Send at narrow rail widths. The Model tooltip carries the full selected ID. The custom field only enters the layout when selected. The mobile overlay fills the space below the dashboard nav, and assistant replies inherit the rail's light ink in both themes.

## QA

- The first focused Chromium run passed 36 checks and failed 13 on the base styles and behavior. Light-theme Applied, Mark Applied, Search Keywords and Add Company each rendered at 2.35:1 at rest. The rail measured 73 px for the header, 91 px from the top of the rail to the first message, and 225 px for the composer. History stayed open on Escape.
- Final Chromium run passed 54 checks. The four secondary actions measured 15.66:1 at rest and 13.50:1 on hover in light mode, and 12.69:1 and 10.84:1 in dark mode. The lowest result across the tested buttons was 6.66:1. Header, first message inset and composer measured 41, 51 and 158 px. The pickers sat 4 px below the textarea with no horizontal spill at 320 px mobile and after resizing the desktop rail to 280 px.
- Chromium used the isolated server for HTML, assets and onboarding. The seeded dashboard intercepted the agent list, catalogs, jobs and terminal request. Tests verified the exact browser request with a long custom ID, invalid input blocking, keyboard focus, menu bounds, the mobile preference and restoration of the saved agent, model and draft. They exercised no provider CLI or account.
- The Chromium harness now waits for its own server to bind before opening a browser. An occupied-port probe verified that it aborts instead of accepting an unrelated listener as the test server.
- Local `npm run test:all` passed on rerun: syntax, repository, unit, security and frontend. The repo suite reported 11 warnings for the fixture's missing CV and existing placeholders. One earlier run reproduced an intermittent CV fixture ordering assertion; the same assertion also failed on unchanged `dev`. No CV code changed in this PR.

## Remaining checklist

- [ ] Review the layout visually in the PR and confirm desired density. No live dashboard rollout or provider-account verification is part of this change.
