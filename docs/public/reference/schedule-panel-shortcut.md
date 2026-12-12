---
title: Schedule panel shortcut
type: reference
domain: super-productivity
---

# Schedule panel shortcut

The schedule panel shortcut opens or closes the day's schedule in the current view.
It keeps the current project or list open.[^handler]

> [!NOTE]
> Not released yet: this shortcut ships in the first stable release after v20.3.2.

## Binding

The action appears under **Settings → Keyboard Shortcuts → Global Shortcuts (application-wide)**.[^form]

| Action                   | Default | Value                |
| ------------------------ | ------- | -------------------- |
| Show/hide schedule panel | Unbound | A key or combination |

An empty binding disables the shortcut.
Existing configurations that lack the binding also leave it disabled.[^config]
The assigned combination appears in the desktop schedule button's tooltip and in the keyboard shortcut help.[^tooltip][^help]

## Availability

The shortcut requires **Schedule** to be enabled in **Settings → App Features**.[^handler]
It uses the app's existing shortcut handling and task-shortcut precedence.[^handler]
The [keyboard shortcuts reference](../../wiki/3.03-Keyboard-Shortcuts.md#context-dependent-behavior) describes input and dialog handling.

The action toggles the existing panel; **Go to Schedule** remains a separate navigation shortcut.[^handler]

[^handler]: `src/app/core-ui/shortcut/shortcut.service.ts` — matching, feature checks and the panel action.

[^form]: `src/app/features/config/form-cfgs/keyboard-form.const.ts` — action label and settings group.

[^config]: `src/app/features/config/default-global-config.const.ts` and `src/app/util/check-key-combo.ts` — default and empty bindings.

[^tooltip]: `src/app/core-ui/main-header/desktop-panel-buttons/desktop-panel-buttons.component.ts` — assigned shortcut in the tooltip.

[^help]: `src/app/core-ui/shortcut/dialog-keyboard-shortcuts/dialog-keyboard-shortcuts.component.ts` — help rows from current bindings.

## Related

- [Keyboard shortcuts](../../wiki/3.03-Keyboard-Shortcuts.md) — binding controls and other actions.
- [Time-block your day](../how-to/time-block-your-day.md) — planning tasks in the schedule.
