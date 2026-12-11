# Search Everywhere (PhpStorm-style)

PhpStorm's **double-Shift Search Everywhere** for VS Code–based editors (VS Code, Antigravity, Cursor, …).

## Install

- **Antigravity, Cursor, VSCodium and other Open VSX editors:** search for **"Search Everywhere (PhpStorm-style)"** in the Extensions view, or open [open-vsx.org/extension/olorunda/search-everywhere](https://open-vsx.org/extension/olorunda/search-everywhere).
- **VS Code, or any editor, by hand:** download the `.vsix` from the [latest release](https://github.com/olorunda/search-everywhere/releases/latest), then go to **Extensions → … → Install from VSIX…**.
- Optional but recommended: follow [Exact PhpStorm ordering](#exact-phpstorm-ordering-recommended) below.

## Features

| PhpStorm | Here |
| --- | --- |
| Double **Shift** opens Search Everywhere | ✅ `shift shift` |
| Tabs: All · Classes · Files · Symbols · Actions · Text | ✅ shown in the title bar; **Tab / Shift+Tab** switches |
| Recent files on empty query | ✅ per-workspace MRU list |
| CamelHumps (`FAS` → `FacilityAuthorizeService`), `fac serv` wildcards | ✅ fzy-based scorer with hump/word-start bonuses |
| Path queries (`traits/admin`) and `Admin.php:42:7` | ✅ |
| "Include non-project items" checkbox | ✅ button, **Alt+N**, or **Shift Shift** again |
| Open In Right Split | ✅ **Shift+Enter** or the row's split button |
| All tab groups with "… more" | ✅ |
| Selected text pre-fills the query | ✅ |
| Go to Class / File / Symbol / Find Action shortcuts | ✅ `Cmd+O`, `Cmd+Shift+O`, `Cmd+Alt+O`, `Cmd+Shift+A` (macOS) |

**Scope:** "project" files honour `files.exclude` + `search.exclude` (so `vendor/` and `node_modules/` are left out by default), and Text search also honours `.gitignore`. Turning on non-project items includes everything.

**Sources:**
- **Files** come from an in-memory index that a file watcher keeps up to date.
- **Classes and Symbols** come from your language server's workspace symbols, so for PHP install **Intelephense** or **PHP Tools**.
- **Actions** are every extension's titled commands plus ~70 common built-ins, with a fallback row that opens the Command Palette.
- **Text** uses the `ripgrep` bundled with the editor.

## Exact PhpStorm ordering (recommended)

Stable VS Code re-sorts QuickPick results by its own fuzzy score and hides the group separators once you type. This extension turns that off through the proposed `quickPickSortByLabel` API. To allow it, add the extension id to the editor's `argv.json` (**Command Palette → "Preferences: Configure Runtime Arguments"**):

```jsonc
"enable-proposed-api": ["olorunda.search-everywhere"]
```

Restart the editor. Without this, everything still works, but results are ordered by the editor's matcher.

## Build & install

```sh
npm install
npm test          # matcher unit tests
npm run package   # -> search-everywhere-0.1.0.vsix
```

Then go to **Extensions → … → Install from VSIX…**, or press F5 in this folder for an Extension Development Host.

## Keybinding conflicts

`Cmd+O` and `Cmd+Shift+O` replace VS Code's "Open File" and "Go to Symbol in Editor". Remove them in Keyboard Shortcuts if you want the defaults back. The `Tab`, `Shift+Tab`, `Shift+Enter` and `Alt+N` bindings only apply while the popup is open.
