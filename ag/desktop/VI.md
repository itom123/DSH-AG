# AG Desktop visual identity

`src/strike.css` is the executable source of truth for the approved 2026-12-18 standard. Both shells and the native workspace load it. `src/native/vi-register.json` is the component register and a checked snapshot of the approved declarations, not a second palette to edit or import into the app. Legacy Strike tokens stay live until their consumers migrate.

Use the `--ag-vi-type-*`, spacing, geometry, interaction and motion roles for new work. Apply size and line height separately to preserve user scaling. Code inherits host size and line height. Match interaction surfaces with ink; for nested surfaces use the registered ink share with the actual base surface and recheck contrast. Tints alone do not identify a selected state. Status roles need a distinct icon and explicit text. Use the focus ring with its offset and add isolation on mixed backgrounds. Observe system forced colors and reduced motion; reduced motion removes cosmetic transitions and travel, not immediate action feedback or the tooltip dwell delay.

Components must not hard-code colours, shadows, font sizes, easings or negative margins (§01.2). To register a component, give it a stable ID, list its owning files, reference size and allowed role tokens, and account for every §04 state (with a reason where not applicable). Check combined states, both themes, forced colors, keyboard operation and zoom. Register exceptions explicitly before using them.

For approved token changes, edit CSS first, then refresh the snapshot against it and update the approval assertions. Run `node --test tests/vi-tokens.test.ts`. The stylesheet debt baseline is an upper bound, not permission to add literals; reduce the recorded debt when removing occurrences.
