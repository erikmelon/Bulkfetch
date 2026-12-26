# Accessibility

Everyone should be able to choose, name and save images and videos with Bulkfetch, also without a mouse, with a screen reader, or with large text.

We aim for [WCAG 2.2](https://www.w3.org/TR/WCAG22/) level AA. We check this ourselves, and nobody outside the project has reviewed it. What we know is missing is under [Known limits](#known-limits).

This page is about the extension: its side panel, and what it draws on a web page while the panel is open.

## Keyboard

| To do this | Press |
|---|---|
| Move between controls | Tab and Shift+Tab |
| Tick or untick an item | Space on its tick box |
| Move an item in the save order | Alt + arrow keys on its tick box or **Retry** button (Option on a Mac) |
| Scroll the grid | Page Up, Page Down, Home, End, or the up and down arrow keys, with the focus outside the grid |
| Close a menu | Escape |

**Collect from a page without a mouse:** Alt+click needs a mouse, so the panel also has **Pick from page**.

1. Open the page, and move to **Pick from page** in the panel. Press Enter to list the page's images and videos.
2. Press Tab to go through the list. The page scrolls to each item and draws a ring around it.
3. Press Space or Enter to add the item to the collection, or to remove it.
4. Choose **Refresh list** if the page has loaded more since.

## Screen readers

- Every control has a name. A tile's tick box tells you the item's title, planned file name, size and type.
- The panel announces how many items there are, file name warnings, an item's new place when you move it, download progress, and what **Pick from page** finds, adds or removes.
- Messages that collect mode shows on the page, such as "No image here.", are announced as well. The page itself can't read them.
- The focus stays on the same tile when it finishes loading, fails or is tried again.
- **Pick from page** names an item by its text alternative on the page. If it has none, it uses the item's label, title, file name or place in the list.

## Display

- **Contrast:** text and controls are made to meet level AA in the light and the dark theme.
- **High-contrast themes:** icons, chosen values and focus rings stay visible.
- **Text size:** the panel follows Chrome's text size up to 200%, and works down to 320 pixels wide.
- **Motion:** nothing in the panel moves by itself when your system asks for reduced motion.

## Known limits

- **Not tested with a screen reader.** We check the names, roles and messages that Chrome passes on, not how NVDA, JAWS, VoiceOver or Narrator read them. Reports are very welcome.
- **Changing the order with a mouse needs dragging.** There are no buttons to move an item yet. The keyboard way is Alt + arrow keys.
- **Reset order** disappears when you use it, and the focus isn't moved to another control. The next Tab goes to the button after it.
- **Pick from page** shows at most 60 items at a time, those in view first. It leaves out images smaller than 16 × 16 pixels, and on very long pages it can miss background images.
- **Tab by tab:** going past a long list in **Pick from page** takes one press for each item.
- The panel is only in English.
- The folder picker and permission prompts belong to Chrome and your system, so we can't change them.

## Report a problem

Open an [issue on GitHub](https://github.com/erikmelon/Bulkfetch/issues/new/choose). Please say what you tried to do, what happened, and which versions of Bulkfetch, Chrome, your system and your screen reader or other tool you use. Leave out private links and account names.

A problem that stops someone from using a feature counts as a bug, not as a request for something new.

## For contributors

When you change what the user sees or does:

- Make it work with the keyboard alone, with a focus ring that shows. Give anything that needs a mouse another way in.
- Use native controls (`button`, `input`, `dialog`) before ARIA roles.
- Keep the focus where it was. If the control goes away, move the focus to a sensible one nearby.
- Announce a result that shows without the focus moving. Use `createAnnouncer()` in `extension/lib/announce.js`, and let each message come from one place only, so that it isn't read twice.
- Check both themes, a high-contrast theme, reduced motion, 200% text and a 320 pixel wide panel.
- Follow [`GLOSSARY.md`](GLOSSARY.md) in names that only screen readers read, too.

Two browser tests in `tests/e2e/` cover most of this. `panel-offline.mjs` checks the keyboard, focus, announcements, high-contrast themes, reduced motion and text size in the panel. `collect-keyboard-offline.mjs` checks **Pick from page**. [`README.md`](README.md) says how to run them. Update **Known limits** when your change removes one or adds one.
