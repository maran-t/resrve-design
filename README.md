# Resrve Design Chrome Extension

This workspace contains the Manifest V3 foundation and shared mapping data model for the extension.

## Manifest V3 foundation

`manifest.json` declares:

- `manifest_version: 3` for the current Chrome extension platform.
- `permissions.storage` so popup saves can be mirrored into `chrome.storage.local` for content scripts and reload persistence.
- `permissions.activeTab` so the popup can identify and message the currently opened tab after a user gesture.
- `permissions.scripting` so the popup can inject the content script into an already-open active tab before sending live style updates if needed.
- `host_permissions: ["<all_urls>"]` so mappings can be applied to arbitrary configured websites. If product scope later narrows to a fixed set of sites, replace this with explicit match patterns.
- `action.default_popup` pointing at `popup.html` as the future editor entry point.
- a module MV3 `background.service_worker` at `src/background.js` for lifecycle and future migration hooks.
- a content script at `src/contentScript.js` that runs on all URLs and scopes itself to the current website key before injecting mapped styles.

## Mapping storage model

Mappings are stored in extension-page `localStorage` under the key `classStyleMappings` and mirrored to `chrome.storage.local` when the Chrome extension storage API is available. The localStorage copy keeps the popup helpers simple and testable; the Chrome storage mirror lets content scripts read the same mappings after a page reload, because content scripts do not share the popup page's localStorage origin.

The value is one top-level JSON object keyed by website origin. Each website entry is an array so one site can have multiple selector-to-style mappings, and updating one website does not affect another website.

```json
{
  "https://example.com": [
    {
      "selector": ".btn",
      "css": "background: red; color: white;"
    },
    {
      "selector": ":root",
      "css": "--accent: #2563eb;"
    },
    {
      "selector": "a.fixed.inset-0[data-open] > span:hover",
      "css": "color: white;"
    }
  ],
  "https://app.example.com": [
    {
      "selector": "#primary",
      "css": "border-radius: 8px;"
    }
  ]
}
```

Site keys:

- `src/mappingStore.js#getWebsiteKeyFromUrl()` derives a stable key from the active tab URL.
- HTTP(S) URLs use `URL.origin` (for example, `https://example.com` or `http://localhost:5173`) so protocol, host, and port are consistent across save/load calls.
- Invalid, missing, or malformed stored data is treated as an empty mapping store.

Mapping fields:

- `selector`: any CSS selector, kept verbatim (apart from trimming). This covers tag (`main`), id (`#app`), class (`.btn`), pseudo-class/element (`:root`, `a:hover`, `::before`), attribute (`[data-open]`), and complex/compound selectors (`a.fixed.inset-0[data-open] > span:hover`). A selector is rejected only if it is empty or contains `{`/`}`, which would break the generated rule block; the browser independently ignores any single rule whose selector it cannot parse, so other rules stay unaffected. Selectors that need escaping (for example a Tailwind `z-[2]` class) should be entered escaped: `.z-\[2\]`.
- `css`: CSS declaration block contents only, such as `background: red; color: white;`. Each mapping becomes one generated stylesheet rule `<selector> { <css> }`.

Backward compatibility: older records stored a bare `className` (without a leading dot). On load these are migrated to a `.className` selector, so existing saved data keeps working.

Shared helpers in `src/mappingStore.js` implement normalization, selector/mapping validation, per-website loading, saving, deletion, and active-tab website key lookup. `src/popup.js` exposes these helpers for popup UI code.

## Content-script style injection

`src/contentScript.js` reads `classStyleMappings`, derives the current page's website key from `location.href`, and generates CSS rules only for mappings saved under that exact key. It prefers the `chrome.storage.local` mirror when available and falls back to localStorage in lightweight tests. A mapping such as `{ "selector": ".example", "css": "color: red;" }` becomes a rule targeting `.example` on the matching website, and `{ "selector": ":root", "css": "--accent: tomato;" }` becomes a `:root { … }` rule.

Each declaration is forced with `!important` so user mappings reliably win the cascade — this lets a low-specificity selector such as `body` override the site's own rules, inline `style` attributes, and the site's own `!important` declarations. Declarations you write with `!important` already are left as-is (no doubling). Note that styling `body` only changes the page background when the site actually paints it on `body`; many sites paint on `html` or a full-height wrapper such as `#root`/`#app`, so target that element instead.

The script manages one `<style id="class-style-mapper-managed-styles" data-class-style-mapper="true">` element. Re-applying mappings updates that element's text content, and websites without matching mappings remove the managed style element instead of receiving unrelated styles. Popup saves send a `class-style-mapper:update` message with the saved mappings to the active tab; if the content script is not present yet, the popup attempts to inject `src/contentScript.js` and resend the message so styles update without a full browser restart.

## Verification notes

Run `npm run validate` to execute the manifest check plus lightweight behavior tests. The tests cover:

- add mapping, edit mapping, delete mapping, and invalid CSS input in the popup flow;
- switching between `https://example.com` and `https://other.example` without leaking mappings across sites;
- closing/reopening the popup and reloading persisted mappings;
- applying live popup update messages to the active tab without waiting for a page reload;
- reading persisted mappings from `chrome.storage.local` on reload; and
- replacing/removing the single managed style block without duplicate stale styles.
