const STORAGE_KEY = 'classStyleMappings';
const STYLE_ELEMENT_ID = 'class-style-mapper-managed-styles';
const STYLE_ELEMENT_MARKER = 'data-class-style-mapper';
const UPDATE_MESSAGE_TYPE = 'class-style-mapper:update';

function getWebsiteKeyFromUrl(urlString) {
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

function normalizeClassName(className) {
  return String(className || '').trim().replace(/^\.+/, '');
}

function normalizeSelector(selector) {
  return String(selector || '').trim();
}

function normalizeCss(css) {
  return String(css || '').trim();
}

function normalizeMapping(mapping) {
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

function isValidSelector(selector) {
  const normalized = normalizeSelector(selector);
  return Boolean(normalized) && !/[{}]/.test(normalized);
}

function isValidMapping(mapping) {
  const normalized = normalizeMapping(mapping);
  return isValidSelector(normalized.selector) && Boolean(normalized.css);
}

function normalizeStore(store) {
  if (!store || typeof store !== 'object' || Array.isArray(store)) {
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

function getChromeStorageArea() {
  return globalThis.chrome?.storage?.local || globalThis.chrome?.storage?.sync || null;
}

function getFromChromeStorage(storageArea) {
  return new Promise((resolve) => {
    if (!storageArea?.get) {
      resolve(null);
      return;
    }

    try {
      const maybePromise = storageArea.get({ [STORAGE_KEY]: {} }, (result) => {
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

async function loadMappingStore(storage = globalThis.localStorage) {
  const chromeStoredValue = await getFromChromeStorage(getChromeStorageArea());
  if (chromeStoredValue && typeof chromeStoredValue === 'object' && !Array.isArray(chromeStoredValue)) {
    return normalizeStore(chromeStoredValue);
  }

  try {
    const storedValue = storage?.getItem(STORAGE_KEY);
    if (!storedValue) {
      return {};
    }
    return normalizeStore(JSON.parse(storedValue));
  } catch {
    return {};
  }
}

async function loadMappingsForWebsite(urlOrWebsiteKey, storage = globalThis.localStorage) {
  const websiteKey = getWebsiteKeyFromUrl(urlOrWebsiteKey) || String(urlOrWebsiteKey || '');
  if (!websiteKey) {
    return [];
  }

  const mappings = (await loadMappingStore(storage))[websiteKey];
  return Array.isArray(mappings) ? mappings.filter(isValidMapping).map(normalizeMapping) : [];
}

// User mappings are meant to override the site, so each declaration is forced
// with !important. This lets a low-specificity selector such as `body` beat the
// site's own rules, inline styles, and its !important declarations. Declarations
// that already carry !important are left untouched.
function forceImportant(css) {
  return css
    .split(';')
    .map((declaration) => declaration.trim())
    .filter(Boolean)
    .map((declaration) => (/!important\s*$/i.test(declaration) ? declaration : `${declaration} !important`))
    .map((declaration) => `${declaration};`)
    .join('\n  ');
}

function mappingToCssRule(mapping) {
  const { selector, css } = normalizeMapping(mapping);
  return `${selector} {\n  ${forceImportant(css)}\n}`;
}

function buildCssForMappings(mappings) {
  return mappings.filter(isValidMapping).map(mappingToCssRule).join('\n\n');
}

function getManagedStyleElement(targetDocument) {
  return targetDocument.getElementById?.(STYLE_ELEMENT_ID) || null;
}

function removeManagedStyleElement(targetDocument) {
  const existingStyleElement = getManagedStyleElement(targetDocument);
  if (existingStyleElement) {
    existingStyleElement.remove();
  }
}

async function applyMappingsForCurrentWebsite({
  document: targetDocument = globalThis.document,
  locationHref = globalThis.location?.href,
  storage = globalThis.localStorage,
  websiteKey,
  mappings
} = {}) {
  if (!targetDocument?.head) {
    return null;
  }

  const currentWebsiteKey = getWebsiteKeyFromUrl(locationHref);
  if (websiteKey && currentWebsiteKey && websiteKey !== currentWebsiteKey) {
    return getManagedStyleElement(targetDocument);
  }

  const mappingsToApply = Array.isArray(mappings)
    ? mappings.map(normalizeMapping).filter(isValidMapping)
    : await loadMappingsForWebsite(locationHref, storage);
  const cssText = buildCssForMappings(mappingsToApply);
  if (!cssText) {
    removeManagedStyleElement(targetDocument);
    return null;
  }

  let styleElement = getManagedStyleElement(targetDocument);
  if (!styleElement) {
    styleElement = targetDocument.createElement('style');
    styleElement.id = STYLE_ELEMENT_ID;
    styleElement.setAttribute(STYLE_ELEMENT_MARKER, 'true');
    targetDocument.head.appendChild(styleElement);
  }

  styleElement.textContent = cssText;
  return styleElement;
}

function bootstrap() {
  applyMappingsForCurrentWebsite();

  globalThis.window?.addEventListener?.('storage', (event) => {
    if (!event || event.key === STORAGE_KEY) {
      applyMappingsForCurrentWebsite();
    }
  });

  globalThis.chrome?.runtime?.onMessage?.addListener?.((message, _sender, sendResponse) => {
    if (message?.type === UPDATE_MESSAGE_TYPE) {
      applyMappingsForCurrentWebsite({
        websiteKey: message.websiteKey,
        mappings: message.mappings
      }).then(() => {
        sendResponse?.({ ok: true });
      });
      return true;
    }
    return false;
  });
}

globalThis.ContentStyleInjector = {
  STORAGE_KEY,
  STYLE_ELEMENT_ID,
  applyMappingsForCurrentWebsite,
  buildCssForMappings,
  getWebsiteKeyFromUrl,
  loadMappingsForWebsite
};

bootstrap();
