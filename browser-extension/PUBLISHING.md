# Publishing Governor Tabs

Three ways to get the add-on to people, from least to most effort.

## 1. GitHub Releases (automatic)

Push a version tag and the **Release** workflow attaches the add-on to a GitHub Release:

```sh
# bump "version" in browser-extension/manifest.chrome.json and manifest.firefox.json, then
browser-extension/build.sh && git commit -am "Governor Tabs 0.3.0"
git tag v0.3.0 && git push origin main v0.3.0
```

Assets: `governor-tabs-chrome.zip`, `governor-tabs-firefox.zip`, the DeskBridge `.deb`, and — if the repository has the
secrets **`AMO_API_KEY`** and **`AMO_API_SECRET`** (Settings › Secrets and variables › Actions) —
**`governor-tabs-firefox-signed.xpi`**, which installs permanently in regular Firefox.

## 2. Firefox Add-ons (addons.mozilla.org)

- *Unlisted* (what the release workflow does): Mozilla signs it, you host it. No review queue for most updates.
- *Listed* (searchable on AMO): upload `governor-tabs-firefox.zip` at addons.mozilla.org › Developer Hub › *Submit a New
  Add-on* › *On this site*. Fill in the listing: summary, the privacy note from README.md ("no data leaves your
  Mac"), screenshots, and the logo `browser-extension/src/icons/icon-128.png`. Free; human review can take days.
- The add-on id `governor-tabs@resource-governor.local` is fixed in the manifest — keep it, or existing installs won't update.

## 3. Chrome Web Store

1. Register at the Chrome Web Store Developer Dashboard (one-time US$5 fee) with the Google account that will own the listing.
2. *New item* → upload `governor-tabs-chrome.zip`.
3. Listing: description, at least one 1280×800 screenshot, the 128 px icon, category *Developer Tools*.
4. Privacy tab: single purpose "show and manage browser tabs in the local Resource Governor app"; permissions `tabs`
   (titles and favicons for the app), `alarms` (periodic sync), `storage` (the pairing key), host
   `http://127.0.0.1:47800/*` (the local app only); data usage: **does not collect or transmit user data off the device**.
5. Submit for review (usually a few days). Edge Add-ons and Opera accept the same zip.

## Checklist before any public listing

- [ ] Versions bumped in both manifests and `browser-extension/build.sh` run
- [ ] `npx web-ext lint --source-dir browser-extension/firefox` passes
- [ ] Screenshots don't show private tabs, hosts or names
- [ ] `homepage_url` in both manifests points at the repository
