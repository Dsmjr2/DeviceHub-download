# Windows settings card on the PC page (26 Nov 2026)

Request: what DeviceHub is missing for settings people otherwise go through several Windows screens to find.

Not tried on a real Windows PC yet: the registry writes were tested with a stand-in `reg.exe` (tests/windows-quick.mjs)
and the card in demo mode in headless Chrome (tests/windows-card.mjs). The first real use should be checked by hand:
flip each switch once and confirm Windows shows the change (taskbar colour, File Explorer's View > Show).

## What it is

One card, **Windows settings**, at the bottom of the PC page (`public/ui/windows-card.js`, `helpers/windows-quick.js`).

- **Switches** (HKCU only, no administrator, nothing else written):

  | Switch | Value | On | Off |
  |---|---|---|---|
  | Dark mode for apps | `Themes\Personalize\AppsUseLightTheme` | 0 | 1 |
  | Dark mode for Windows | `Themes\Personalize\SystemUsesLightTheme` | 0 | 1 |
  | Transparency effects | `Themes\Personalize\EnableTransparency` | 1 | 0 |
  | Show file name extensions | `Explorer\Advanced\HideFileExt` | 0 | 1 |
  | Show hidden files | `Explorer\Advanced\Hidden` | 1 | 2 |

  Each click: read all five, back them up to `backups\windows-settings-<time>.json`, `reg add` that one value, read it
  back (a different value is reported as failed), then tell Windows (WM_SETTINGCHANGE `ImmersiveColorSet` and
  `ShellState`, and SHChangeNotify) so the taskbar and File Explorer update at once. One change at a time. Protected
  operating-system files (`ShowSuperHidden`) are never shown. A value Windows does not have reads as Windows' default,
  except Dark mode for Windows, whose default depends on the version: it says "Not set on this PC yet".
- **Open in Windows**: 27 Windows Settings pages, control panels, Device Manager and Task Manager, grouped (Sound,
  Display, Devices, System, Apps, Network & privacy), with a search that also matches what a page holds ("wallpaper"
  finds Background). Only pages from the fixed `PAGES` list are started; the window never sends a command.

The PC page redraws every second (its live readings); the search keeps its focus and caret across that.

## Routes

- `GET /api/windows-quick`: `{ ok, switches: [{ id, title, desc, on }], pages: [{ id, group, title, hint }] }`
- `POST /api/windows-quick/set { id, on }`: one switch; `{ ...state, text, backup }`, or 400 `{ ok: false, why }`
- `POST /api/windows-quick/open { id }`: one page from the list; a program Windows would not start is a 400 with why.
  Device Manager opens as `hdwwiz.cpl` and Task Manager through `cmd /c start`, so an admin account gets Windows' prompt
  (started directly, both fail with 740 for an administrator). A `reg query` failure other than "unable to find" stops
  the read, and with it any backup or write.

The isolated test copy answers all three "isolated" (they are not in `ISOLATED_PASS`).

## Ideas not done

Do not disturb, Night light on/off and display scale have no plain per-user value (Night light and Do not disturb are
binary blobs in CloudStore; scale is per monitor and needs a sign-out for some apps). They are pages in the list instead.
