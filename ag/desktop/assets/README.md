# AG icons

`icons.json` is the whole icon suite: one file, one 16-unit grid, one line weight. DSH's icons, AG's React parts, the Vue screens and the approval window all draw from it. Nothing else in AG draws an icon.

## Replace the suite

1. Replace the drawings in `icons.json` and keep the names. `suite`, `grid`, `stroke` and `miter` describe the new set.
   - `d` is the outline and `f` the solid layer. Both are absolute path commands (`M L H V Z A Q`) inside the grid. Colour comes from the page, so a drawing has none.
   - `stroke` on one icon overrides the suite's line weight.
   - `id` is the supplier's reference and is optional. An icon without one was drawn by AG to fill a gap in the supplied set.
2. Look at every icon at 12, 16 and 24px in both themes: `node tests/lab/icon-page.mjs <file.html>`.
3. Run `node --test tests/icons.test.ts`, then the layout check in [AGENTS.md](../AGENTS.md).

Sizes live in `src/strike.css`: `--ag-vi-icon` (16px glyph) and `--ag-vi-icon-seat` (28px button). Change them there, not in a component.

## Add or match an icon

`icon-map.ts` says which drawing each DSH icon uses. When a DSH upgrade adds, renames or redraws one, `tests/icons.test.ts` names it and says what to do.

Brand marks, plugin artwork, provider and site logos, file previews and illustrations belong to their owners and stay as they are. The seven `connector-*` drawings are the only service signs AG draws.
