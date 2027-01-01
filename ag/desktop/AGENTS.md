# AG Desktop

## Layout rules (hard rules, owner's order of 1 January 2027)

Every AG screen follows [Apple HIG: Layout](https://developer.apple.com/design/human-interface-guidelines/layout) and [Material 3: Canonical layouts](https://m3.material.io/foundations/layout/canonical-examples/overview). They apply to both editions, both themes, and Windows and macOS. A change that breaks one is not finished. The owner does not check screens one by one: measure them yourself before you say a UI change is done.

Apple decides bars, controls and alignment. Material decides panes and window widths. AG keeps its own colours, type, icons and square corners. DSH's files stay unchanged: fix layout with DSH's slots, theme tokens and AG's own styles.

### Bars and icons

1. Controls in one bar share one centre line. The window row is 50px high with its centre at 25px, level with the system window buttons, across the sidebar, the page and the side pane.
2. An icon button is 28 by 28px with a 16px glyph. Disclosure chevrons are 12px. Never place two sizes side by side.
3. Resting icons in a bar share the secondary ink. Only the primary, selected, warning or disabled state looks different. Show importance with style, never with size.
4. Every glyph comes from the one icon suite, `ag/desktop/assets/icons.json`, by name. Do not draw one in a component or use a text character as an icon. `assets/README.md` explains how to replace the suite.
5. Leading edge: sidebar button, back button, title. Trailing edge: the page's actions, then the side-pane button. At most three groups. Nothing sits under, or touches, the system window buttons: leave 8px.
6. A bar holds actions for the current page. Preferences go in Settings.
7. Controls never overlap, and floating text never covers content.

### Alignment and spacing

8. Spacing is 4, 8, 12, 16, 24 or 32px. Related items sit closer together than unrelated ones.
9. Rows in a list share one glyph edge and one text edge. Indent only to show that an item belongs to the one above it.
10. Trailing controls in a pane share one right edge.
11. Every Settings page starts with its title, in one size and at one position, and its content starts at the title's left edge.
12. Short labels and table headings stay on one line at every supported width. Help text wraps at 60 characters or fewer.

### Panes and window widths

13. Choose the layout from the window's width, not the device: medium 600 to 839px, expanded 840 to 1199px, large 1200 to 1599px, extra-large from 1600px. The window cannot be narrower than 670px.
14. Settings and Plugins are list-detail. Settings shows both panes at every width. Plugins shows one pane at medium width and two from expanded.
15. A conversation with its side pane is a supporting-pane layout: the conversation keeps the larger share. At medium width the side pane covers the page instead of squeezing it.
16. Collections of cards are a feed: an even grid that adds columns as the window widens.
17. A back button appears only when one pane is showing. A selected row appears only when two are.
18. Every function stays reachable at every width. Put less-used items in a menu or behind a disclosure; do not drop them.
19. Nothing important sits only at the bottom edge of a window. Nothing scrolls sideways.

### Check

Run `node tests/lab/vi-dev.mjs --out <new folder>` from `ag/desktop`. It opens every screen at medium, expanded and large width in both themes, and prints a `LAYOUT` line for each broken rule it can measure (1 to 3, 5, 7, 9 to 11 and sideways scrolling). Finish with none, then look at the captures for the rest. When you add a screen, add it to `tests/lab/vi-screens.mjs`.
