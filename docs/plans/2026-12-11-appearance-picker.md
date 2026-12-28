# Appearance picker for projects and tags

Status: shipped on `master` in #12447 (`b1494d214b`; style follow-up #12450; verified 2026-12-15 against `63f778da81`). Related: #7822, #6396, #9475, #6438.

## Problem

A project's or tag's color and background photo sit in the middle of a long
Settings dialog, between hue selects and contrast checkboxes. Changing the
color takes four steps; adding a photo needs two separate image fields (dark
and light). On web and phones there is no upload at all: the hidden file input
has no button, and a data URL would land in synced state on every theme edit.

## Does it earn its place?

- Demand is thin but steady: #7822 (better color management), #6396 (easier
  customization), #12306 (closed; color picking on phones was awkward). The
  maintainer asked for this redesign directly.
- It extends existing building blocks (theme fields, Unsplash picker, Electron
  image cache, `idb`) and adds no persisted or synced field.
- It removes surface from Settings: color and background move out, the rarely
  used colors fold into "Advanced colors".
- Leaner alternative considered: only reorder the Settings dialog. Rejected:
  it keeps color four steps away and still has no upload on web or phones.

## Prior art (vendor docs, checked 2026-12)

| App             | Where                          | Colors  | Photos                          | Light/dark images |
| --------------- | ------------------------------ | ------- | ------------------------------- | ----------------- |
| Trello          | board menu → Change background | presets | Unsplash, upload                | one image         |
| Microsoft To Do | list "…" menu                  | presets | built-in photos                 | one image         |
| Todoist         | project icon                   | presets | none                            | —                 |
| Notion          | page → Add cover               | —       | gallery, upload, link, Unsplash | one image         |
| TickTick        | list "…" → Background (phone)  | —       | built-in, upload                | one image         |

Take: one entry in the item's own menu; changes apply live; presets first;
one image for both modes by default. Deliberately don't: built-in photo
galleries (bundle size), separate theme presets per item.

## Design

1. **Menu** (`work-context-menu`): items grouped with dividers — edit
   (Add section, Rename, Appearance, Settings) / views (History, Metrics,
   Unplan all) / share (copy/share, Plainspace) / lifecycle (Duplicate,
   Complete or Reopen, Delete). The lifecycle group and its divider render
   only when it has items, so no divider is orphaned.
2. **Picker** (`WorkContextAppearanceComponent`): 19 preset swatches + custom
   color; background preview with remove; Unsplash / Upload / Link; Dim and
   Blur sliders; "Use a different photo in dark mode"; Reset to the state at
   open. Each intent is one store update (one op); sliders commit on release.
   Desktop: dialog with a transparent backdrop. Phone: bottom sheet with Done.
3. **Device-only upload on web and phones**: the image is downscaled
   (longest side 2560 px, JPEG) and stored in IndexedDB under `image:<id>`,
   the same reference shape Electron uses. Only the reference syncs. A device
   without the file shows no photo; the picker says "Photo is on another
   device" when opened. Electron keeps its file cache.
4. **Settings**: color and background fields replaced by an Appearance row
   that opens the picker; accent, warn, contrast, hues and tint fold into a
   collapsed "Advanced colors". After the picker closes, the dialog takes the
   current theme from the store so it never writes a stale theme back.

## Steps

| Step                                        | Verify                                  |
| ------------------------------------------- | --------------------------------------- |
| Group the menu                              | unit spec renders dividers; screenshot  |
| Device image store + downscale util         | unit specs (fake IndexedDB, canvas)     |
| Resolver reads the device store on web      | unit spec                               |
| Image input: Upload button on web           | spec; screenshot                        |
| Picker component + open helper              | unit spec for one-op writes; screenshot |
| Settings dialog slimmed, merges store theme | updated specs                           |
| Docs: Theming and Settings pages            | `npm run docs:public:check`             |

## Risks

- Orphaned images in IndexedDB are never deleted (same as Electron's cache).
  Shortcut, noted in code; a sweep on start-up can come later if needed.
- A photo uploaded on one device shows no background on the others. Accepted
  by the user (2026-12-11) to keep images out of sync traffic.
