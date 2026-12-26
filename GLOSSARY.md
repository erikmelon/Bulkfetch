# Bulkfetch

The words used for what the side panel shows and saves.

## Language

**Item**:
One image or video in the panel, whatever source it came from.
_Avoid_: Entry, media, asset

**Source**:
Where the panel's items come from: the selected tabs, the collection or a VSCO gallery. There is one source at a time, and it follows from what the user does; it is not chosen from a menu.
_Avoid_: Mode (in text the user sees)

**Selected tabs**:
The source made up of the tabs highlighted in the panel's window, or of all its tabs when the user asks for that.

**Collection**:
The source made up of items the user has Alt+clicked on pages or picked from the **Pick from page** list. It lasts until it is cleared.
_Avoid_: Picks (in text the user sees)

**VSCO gallery**:
The source made up of every photo in one VSCO account's gallery.

**Ticked**:
Marked to be saved. An unticked item stays in the panel but gets no number.
_Avoid_: Selected (that is for tabs), included

**Save order**:
The order of the items in the grid, which decides their numbers.

**Badge**:
The mark on a web page that shows a collected item's number or state.

## Relationships

- The panel has exactly one **Source** at a time, and a **Source** has any number of **Items**
- Only **Ticked** **Items** get a number, counted in **Save order**
- Only **Items** in the **Collection** have a **Badge**
