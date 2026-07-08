import assert from 'node:assert/strict';

const STORAGE_KEY = 'classStyleMappings';
const CONTENT_SCRIPT_URL = '../src/contentScript.js';

function createLocalStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    }
  };
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.attributes = new Map();
    this.textContent = '';
    this.parentNode = null;
  }

  set id(value) {
    this.setAttribute('id', value);
  }

  get id() {
    return this.getAttribute('id') || '';
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) || null;
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
      this.parentNode = null;
    }
  }
}

class FakeHead {
  constructor() {
    this.children = [];
  }

  appendChild(element) {
    element.parentNode = this;
    this.children.push(element);
    return element;
  }
}

class FakeDocument {
  constructor() {
    this.head = new FakeHead();
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  getElementById(id) {
    return this.head.children.find((element) => element.id === id) || null;
  }

  querySelectorAll(selector) {
    if (selector === 'style[data-class-style-mapper="true"]') {
      return this.head.children.filter(
        (element) => element.tagName === 'STYLE' && element.getAttribute('data-class-style-mapper') === 'true'
      );
    }
    return [];
  }
}

async function loadContentScript() {
  delete globalThis.ContentStyleInjector;
  await import(`${CONTENT_SCRIPT_URL}?cacheBust=${Date.now()}-${Math.random()}`);
  return globalThis.ContentStyleInjector;
}

async function test(name, fn) {
  try {
    delete globalThis.document;
    delete globalThis.localStorage;
    delete globalThis.location;
    delete globalThis.window;
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

await test('injects CSS declarations for mapped class names on the current website', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ className: 'example', css: 'color: red; font-weight: bold;' }]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });

  assert.equal(styleElement, document.head.children[0]);
  assert.equal(document.querySelectorAll('style[data-class-style-mapper="true"]').length, 1);
  assert.match(styleElement.textContent, /\.example\s*\{/);
  // Declarations are forced with !important so user mappings win the cascade.
  assert.match(styleElement.textContent, /color: red !important;/);
  assert.match(styleElement.textContent, /font-weight: bold !important;/);
});

await test('forces !important and preserves existing !important declarations', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ selector: 'body', css: 'background: red; color: blue !important;' }]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });

  assert.match(styleElement.textContent, /background: red !important;/);
  assert.match(styleElement.textContent, /color: blue !important;/);
  // No doubled !important on the already-important declaration.
  assert.doesNotMatch(styleElement.textContent, /!important !important/);
});

await test('injects rules for tag, id, :root, and complex selectors verbatim', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [
        { selector: 'body', css: 'margin: 0;' },
        { selector: '#app', css: 'display: grid;' },
        { selector: ':root', css: '--accent: tomato;' },
        { selector: 'a.fixed.inset-0[data-open] > span:hover', css: 'color: white;' }
      ]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });

  assert.match(styleElement.textContent, /body\s*\{/);
  assert.match(styleElement.textContent, /#app\s*\{/);
  assert.match(styleElement.textContent, /:root\s*\{/);
  assert.match(styleElement.textContent, /a\.fixed\.inset-0\[data-open\] > span:hover\s*\{/);
  // Selectors are emitted exactly as authored, without a forced `.` prefix.
  assert.doesNotMatch(styleElement.textContent, /\.body\s*\{/);
});

await test('migrates legacy className mappings to a dotted class selector rule', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ className: 'legacy', css: 'color: red;' }]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });

  assert.match(styleElement.textContent, /\.legacy\s*\{/);
  assert.match(styleElement.textContent, /color: red !important;/);
});

await test('does not inject styles when the current website has no matching mapping', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ className: 'example', css: 'color: red;' }]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://other.test/page'
  });

  assert.equal(styleElement, null);
  assert.equal(document.querySelectorAll('style[data-class-style-mapper="true"]').length, 0);
});

await test('replaces the managed style block on repeated updates without stale duplicates', async () => {
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ className: 'example', css: 'color: red;' }]
    })
  });
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const first = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    'https://example.com': [{ className: 'example', css: 'color: blue;' }]
  }));
  const second = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/page'
  });

  assert.equal(first, second);
  assert.equal(document.querySelectorAll('style[data-class-style-mapper="true"]').length, 1);
  assert.match(second.textContent, /color: blue !important;/);
  assert.doesNotMatch(second.textContent, /color: red/);
});

await test('loads persisted mappings from chrome.storage when a page is reloaded', async () => {
  globalThis.localStorage = createLocalStorage();
  globalThis.chrome = {
    storage: {
      local: {
        get(defaults, callback) {
          callback({
            ...defaults,
            [STORAGE_KEY]: {
              'https://example.com': [{ className: 'persisted', css: 'outline: 3px solid purple;' }]
            }
          });
        }
      }
    }
  };
  const document = new FakeDocument();
  const injector = await loadContentScript();

  const styleElement = await injector.applyMappingsForCurrentWebsite({
    document,
    locationHref: 'https://example.com/reloaded'
  });

  assert.equal(document.querySelectorAll('style[data-class-style-mapper="true"]').length, 1);
  assert.match(styleElement.textContent, /\.persisted\s*\{/);
  assert.match(styleElement.textContent, /outline: 3px solid purple !important;/);
});

await test('applies live popup update messages without waiting for page reload', async () => {
  let messageListener;
  globalThis.localStorage = createLocalStorage({
    [STORAGE_KEY]: JSON.stringify({
      'https://example.com': [{ className: 'old', css: 'color: red;' }]
    })
  });
  globalThis.location = { href: 'https://example.com/page' };
  globalThis.document = new FakeDocument();
  globalThis.chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        }
      }
    }
  };

  await loadContentScript();
  await Promise.resolve();
  assert.equal(globalThis.document.querySelectorAll('style[data-class-style-mapper="true"]').length, 1);

  messageListener({
    type: 'class-style-mapper:update',
    websiteKey: 'https://example.com',
    mappings: [{ className: 'live', css: 'color: lime;' }]
  });
  await Promise.resolve();

  const styleElement = globalThis.document.querySelectorAll('style[data-class-style-mapper="true"]')[0];
  assert.match(styleElement.textContent, /\.live\s*\{/);
  assert.match(styleElement.textContent, /color: lime !important;/);
  assert.doesNotMatch(styleElement.textContent, /color: red/);

  messageListener({
    type: 'class-style-mapper:update',
    websiteKey: 'https://example.com',
    mappings: []
  });
  await Promise.resolve();
  assert.equal(globalThis.document.querySelectorAll('style[data-class-style-mapper="true"]').length, 0);
});

console.log('Content script tests passed.');
