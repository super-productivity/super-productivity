---
title: Choose default scheduling for issue imports
type: how-to
domain: super-productivity
---

# Choose default scheduling for issue imports

> **How-to guide**: Choose whether an imported issue without a due date should be planned for Today or left unscheduled.

Each provider can use a different default.

> [!NOTE]
> Not released yet: this setting ships in the first stable release after v20.4.0.

## Set the default

1. Open the **Issues** panel.
2. Select the provider and click its settings icon.
3. Expand the provider's advanced settings section.
4. Under **Default schedule for imported tasks without a due date**, choose **Today** or **Leave unscheduled**.

The choice controls unscheduled imports added outside a project's backlog. A
provider-supplied due date always takes precedence. Imports sent directly to a
project's backlog remain unscheduled unless the provider supplied a due date.

## Related

- [Manage scheduled tasks](https://super-productivity.com/docs/how-to/manage-scheduled-tasks/) — plan tasks for a day or time
