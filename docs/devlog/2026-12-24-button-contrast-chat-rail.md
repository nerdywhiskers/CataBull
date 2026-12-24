# Button contrast and chat rail

Seeded Chromium renders the default light-theme Search Keywords button with navy `#102342` on cobalt `#294BDE` (2.35:1). The `btn-soft` variant also serves Add Company and the pending-job Applied actions. Its hover switches to lavender, and the dark theme uses lavender at rest. Quick Scan and Send already use white on cobalt. Fix the shared `btn-soft` treatment and give its actions descriptive icons. Keep primary action ink light and secondary labels readable in both themes.

The rail header is 73 px tall, largely from a 40 px badge and 16 px padding. The transcript starts with another 18 px of padding. The 225 px composer puts a 54 px labeled picker group above the message and reserves room for New and History in the composer toolbar.

ShotForge’s `src/components/assistant-rail-header.tsx` places New, History and Collapse alongside the rail context in one row. Its `src/components/assistant-rail.tsx` and `assistant-rail-composer.tsx` put the model and skills under the textarea, with the submit action at the trailing edge. Its `app/globals.css` bounds the model control and keeps header actions from shrinking. Adapt that hierarchy with CataBull’s native agent and model selects, current session state and right dock.

## Remaining checklist

- [ ] Add seeded Chromium checks for button contrast at rest and on hover, accessible icons, compact geometry and the real agent, model and custom-ID controls. Run focused checks against the base.
- [ ] Update button styles and the rail layout. Verify keyboard focus, menus, history and draft recovery, resize, mobile and unavailable choices. Keep the existing browser and server payloads.
- [ ] Repeat the focused checks, run the full suite and capture seeded desktop and mobile screenshots outside Git. Record measurements and fixture coverage for independent review.
