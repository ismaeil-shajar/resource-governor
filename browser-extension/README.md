# Governor Tabs

Browser add-on for Resource Governor: shows your tabs per site in the app (title and favicon), puts idle tabs to sleep,
and lets the app or ⌃⌥G focus, reload, sleep or close tabs. Firefox and Chromium browsers (Brave, Chrome, Edge, Arc).

**Privacy:** it talks only to `http://127.0.0.1:47800` and sends tab titles, host names (never full URLs), container
names and favicons. Its key can do nothing except report tabs and fetch tab commands. No data leaves your Mac.

## Install

**From the repository folder (no build needed)**

- **Brave / Chrome / Edge / Arc:** open `brave://extensions` (or `chrome://extensions`), turn on *Developer mode*,
  click *Load unpacked* and pick **`browser-extension/chrome`**.
- **Firefox:** open `about:debugging` → *This Firefox* → *Load Temporary Add-on…* → pick
  **`browser-extension/firefox/manifest.json`**. Temporary add-ons are removed when Firefox restarts — for a permanent
  install use the signed `.xpi` from the [Releases](../../releases) page, or sign your own (below).

**From a release:** download `governor-tabs-chrome.zip` (unzip, then *Load unpacked*) or
`governor-tabs-firefox-signed.xpi` (open it in Firefox) from the [Releases](../../releases) page.

**Pair it:** open the add-on's options and paste the key from **Governor › Apps › Browsers › Copy browser key**.
The dot in Governor turns green within a few seconds.

## Develop

Edit files in `src/` and the two manifests, then run `browser-extension/build.sh` — it refreshes the ready-to-load
`chrome/` and `firefox/` folders (commit them; CI checks they match `src/`) and writes release zips to `dist/`.
Click *Reload* on the add-on in your browser to pick up changes.

## Firefox: sign your own build

1. Get API keys at addons.mozilla.org → Developer Hub → *Manage API Keys*.
2. Put them in a git-ignored `.env` at the repo root: `WEB_EXT_API_KEY=user:…` and `WEB_EXT_API_SECRET=…`
3. Bump `"version"` in **both** manifests (AMO rejects a version it has already signed), then run
   `browser-extension/sign-firefox.sh`.
4. Open the `.xpi` from `browser-extension/web-ext-artifacts/` in Firefox. Same add-on id, so it updates in place.

Publishing to the public stores: see [PUBLISHING.md](PUBLISHING.md).
