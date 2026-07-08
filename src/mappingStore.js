export const STORAGE_KEY = 'classStyleMappings';

/**
 * Storage shape persisted under STORAGE_KEY. The extension writes the mapping
 * store to extension-page localStorage for the popup helpers and mirrors it to
 * chrome.storage.local when that API is available so content scripts can load
 * the same mappings after page reloads.
 *
 * { "https://example.com": [{ "selector": ".btn", "css": "color: red;" }] }
 *
 * @typedef {Object} ClassStyleMapping
 * @property {string} selector - Any CSS selector, e.g. ".btn", "#app", "main",
 *   ":root", "a.fixed.inset-0[data-open]". Legacy records stored a bare
 *   `className` (without a leading dot); those are migrated to `.className`.
 * @property {string} css - CSS declaration block contents, e.g. "background: red; color: white;".
 *
 * @typedef {Object.<string, ClassStyleMapping[]>} ClassStyleMappingStore
 */

/** @type {ClassStyleMappingStore} */
export const EMPTY_MAPPING_STORE = Object.freeze({});

/**
 * Example payload:
 * {
 *   "https://example.com": [
 *     { "className": "btn", "css": "background: red; color: white;" }
 *   ]
 * }
 */
export const EXAMPLE_MAPPING_STORE = Object.freeze({
  'https://example.com': [
    { selector: '.btn', css: 'background: red; color: white;' }
  ]
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getStorage() {
  return globalThis.localStorage;
}

function getChromeStorageArea() {
  return globalThis.chrome?.storage?.local || globalThis.chrome?.storage?.sync || null;
}

function readChromeStorage(area) {
  return new Promise((resolve) => {
    if (!area?.get) {
      resolve(null);
      return;
    }

    try {
      const maybePromise = area.get({ [STORAGE_KEY]: {} }, (result) => {
        resolve(result?.[STORAGE_KEY] || null);
      });
      if (maybePromise?.then) {
        maybePromise
          .then((result) => resolve(result?.[STORAGE_KEY] || null))
          .catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

function writeChromeStorage(area, store) {
  return new Promise((resolve) => {
    if (!area?.set) {
      resolve(false);
      return;
    }

    try {
      const maybePromise = area.set({ [STORAGE_KEY]: store }, () => resolve(true));
      if (maybePromise?.then) {
        maybePromise.then(() => resolve(true)).catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

export function getWebsiteKeyFromUrl(urlString) {
  if (!urlString) {
    return '';
  }

  try {
    const url = new URL(urlString);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin) {
      return url.origin;
    }
    if (url.host) {
      return `${url.protocol}//${url.host}`;
    }
    return url.origin && url.origin !== 'null' ? url.origin : url.href;
  } catch {
    return '';
  }
}

export function getLookupKeys(urlString) {
  const websiteKey = getWebsiteKeyFromUrl(urlString);
  return websiteKey ? [websiteKey] : [];
}

export function normalizeClassName(className) {
  return String(className || '').trim().replace(/^\.+/, '');
}

/**
 * Normalizes a raw selector. Unlike a class name, a selector is kept verbatim
 * (apart from trimming) so tag, id, class, attribute, pseudo, and complex
 * descendant/combinator selectors are all preserved.
 */
export function normalizeSelector(selector) {
  return String(selector || '').trim();
}

export function normalizeCss(css) {
  return String(css || '').trim();
}

/**
 * Produces `{ selector, css }`. Legacy records that only carry a bare
 * `className` (without a leading dot) are migrated to a `.className` selector so
 * older saved data keeps working.
 */
export function normalizeMapping(mapping) {
  let selector = normalizeSelector(mapping?.selector);
  if (!selector && mapping?.className != null) {
    const className = normalizeClassName(mapping.className);
    selector = className ? `.${className}` : '';
  }
  return {
    selector,
    css: normalizeCss(mapping?.css)
  };
}

/**
 * A selector is structurally usable as long as it is non-empty and does not
 * contain rule-block braces, which would break the generated stylesheet. The
 * browser independently ignores any single rule whose selector it cannot parse,
 * so this stays permissive to support the widest range of selectors.
 */
export function isValidSelector(selector) {
  const normalized = normalizeSelector(selector);
  return Boolean(normalized) && !/[{}]/.test(normalized);
}

export function isValidMapping(mapping) {
  const normalized = normalizeMapping(mapping);
  return isValidSelector(normalized.selector) && Boolean(normalized.css);
}

export function normalizeStore(store) {
  if (!isPlainObject(store)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(store).map(([siteKey, mappings]) => [
      siteKey,
      Array.isArray(mappings)
        ? mappings.map(normalizeMapping).filter(isValidMapping)
        : []
    ])
  );
}

/**
 * Reads the mapping store directly from the extension page's localStorage,
 * bypassing the chrome.storage.local mirror. Use this when localStorage must be
 * treated as the source of truth (for example, the popup's Refresh action that
 * re-applies hand-edited localStorage data).
 */
export function loadMappingStoreFromLocalStorage() {
  try {
    const storedValue = getStorage()?.getItem(STORAGE_KEY);
    if (!storedValue) {
      return {};
    }
    return normalizeStore(JSON.parse(storedValue));
  } catch {
    return {};
  }
}

export async function loadMappingStore() {
  const chromeStore = await readChromeStorage(getChromeStorageArea());
  if (isPlainObject(chromeStore) && Object.keys(chromeStore).length > 0) {
    return normalizeStore(chromeStore);
  }

  try {
    const storedValue = getStorage()?.getItem(STORAGE_KEY);
    if (!storedValue) {
      return {};
    }
    return normalizeStore(JSON.parse(storedValue));
  } catch {
    return {};
  }
}

export async function saveMappingStore(store) {
  const normalized = normalizeStore(store);
  getStorage()?.setItem(STORAGE_KEY, JSON.stringify(normalized));
  await writeChromeStorage(getChromeStorageArea(), normalized);
  return normalized;
}

export async function loadMappingsForWebsite(urlOrWebsiteKey) {
  const websiteKey = getWebsiteKeyFromUrl(urlOrWebsiteKey) || String(urlOrWebsiteKey || '');
  if (!websiteKey) {
    return [];
  }

  const store = await loadMappingStore();
  return Array.isArray(store[websiteKey]) ? store[websiteKey] : [];
}

export async function saveMappingsForWebsite(urlOrWebsiteKey, mappings) {
  const websiteKey = getWebsiteKeyFromUrl(urlOrWebsiteKey) || String(urlOrWebsiteKey || '');
  if (!websiteKey) {
    return [];
  }

  const store = await loadMappingStore();
  const normalizedMappings = Array.isArray(mappings)
    ? mappings.map(normalizeMapping).filter(isValidMapping)
    : [];
  store[websiteKey] = normalizedMappings;
  await saveMappingStore(store);
  return normalizedMappings;
}

export async function deleteMappingsForWebsite(urlOrWebsiteKey) {
  const websiteKey = getWebsiteKeyFromUrl(urlOrWebsiteKey) || String(urlOrWebsiteKey || '');
  if (!websiteKey) {
    return false;
  }

  const store = await loadMappingStore();
  const existed = Object.prototype.hasOwnProperty.call(store, websiteKey);
  delete store[websiteKey];
  await saveMappingStore(store);
  return existed;
}

export async function getActiveTabUrl() {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.tabs?.query) {
      resolve('');
      return;
    }

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs = []) => {
      resolve(tabs[0]?.url || '');
    });
  });
}

export async function getCurrentWebsiteKey() {
  return getWebsiteKeyFromUrl(await getActiveTabUrl());
}

export async function getMappingsForUrl(urlString) {
  return loadMappingsForWebsite(urlString);
}
