import assert from 'node:assert/strict';

const STORAGE_KEY = 'classStyleMappings';
const elements = new Map();
let createdElements = [];
const sentMessages = [];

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
  constructor(id = '', tagName = 'div') {
    this.id = id;
    this.tagName = tagName;
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.className = '';
    this.dataset = {};
    this.children = [];
    this.listeners = {};
  }

  addEventListener(type, listener) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(listener);
  }

  dispatchEvent(type, event = {}) {
    for (const listener of this.listeners[type] || []) {
      listener({ preventDefault() {}, ...event });
    }
  }

  click() {
    this.dispatchEvent('click');
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  focus() {
    this.focused = true;
  }

  reset() {
    this.value = '';
    for (const id of ['selectorInput', 'cssInput', 'editingIndex']) {
      elements.get(id).value = '';
    }
  }
}

const ids = [
  'siteLabel',
  'statusMessage',
  'mappingForm',
  'editingIndex',
  'selectorInput',
  'cssInput',
  'addUpdateButton',
  'cancelEditButton',
  'mappingList',
  'emptyState',
  'dirtyBadge',
  'refreshButton',
  'saveButton',
  'discardButton'
];

function resetElements() {
  elements.clear();
  createdElements = [];
  for (const id of ids) elements.set(id, new FakeElement(id));
}

const documentListeners = {};
function resetDocument() {
  for (const key of Object.keys(documentListeners)) delete documentListeners[key];
  resetElements();
  globalThis.document = {
    querySelector(selector) {
      if (!selector.startsWith('#')) return null;
      return elements.get(selector.slice(1));
    },
    createElement(tagName) {
      const element = new FakeElement('', tagName);
      createdElements.push(element);
      return element;
    },
    addEventListener(type, listener) {
      documentListeners[type] = documentListeners[type] || [];
      documentListeners[type].push(listener);
    }
  };
}

async function fireDOMContentLoaded() {
  for (const listener of documentListeners.DOMContentLoaded || []) listener();
  await Promise.resolve();
  await Promise.resolve();
}

resetDocument();
globalThis.localStorage = createLocalStorage({
  [STORAGE_KEY]: JSON.stringify({
    'https://example.com': [
      { selector: '.hero', css: 'color: blue;' }
    ],
    'https://other.example': [
      { selector: '.card', css: 'padding: 1rem;' }
    ]
  })
});
globalThis.chrome = {
  runtime: {},
  tabs: {
    query(_query, callback) {
      callback([{ id: 7, url: 'https://example.com/path' }]);
    },
    sendMessage(tabId, message, callback) {
      sentMessages.push({ tabId, message });
      callback?.({ ok: true });
    }
  }
};

await import('../src/popup.js');
await fireDOMContentLoaded();

assert.equal(elements.get('siteLabel').value, 'https://example.com', 'shows current website key');
assert.equal(elements.get('mappingList').children.length, 1, 'shows only current website mappings');
assert.equal(elements.get('saveButton').disabled, true, 'save disabled before edits');

// Invalid CSS input should be rejected and should not dirty the draft.
elements.get('selectorInput').value = '.bad';
elements.get('cssInput').value = 'color red';
elements.get('mappingForm').dispatchEvent('submit');
assert.equal(elements.get('mappingList').children.length, 1, 'invalid CSS does not add a mapping');
assert.equal(elements.get('dirtyBadge').hidden, true, 'invalid CSS does not mark draft dirty');
assert.equal(elements.get('statusMessage').dataset.tone, 'error', 'invalid CSS reports an error');

// Add, edit, delete, then save and live-update the active tab.
elements.get('selectorInput').value = '#cta:hover';
elements.get('cssInput').value = 'background: tomato; color: white;';
elements.get('mappingForm').dispatchEvent('submit');
assert.equal(elements.get('mappingList').children.length, 2, 'adds a draft mapping');
assert.equal(elements.get('dirtyBadge').hidden, false, 'marks draft dirty');

const editButton = elements.get('mappingList').children[1].children[2].children[0];
editButton.click();
elements.get('cssInput').value = 'background: green; color: white;';
elements.get('mappingForm').dispatchEvent('submit');
assert.ok(elements.get('mappingList').children[1].children[1].textContent.includes('green'), 'edits a draft mapping');

const deleteButton = elements.get('mappingList').children[0].children[2].children[1];
deleteButton.click();
assert.equal(elements.get('mappingList').children.length, 1, 'deletes a draft mapping');

elements.get('saveButton').click();
for (let i = 0; i < 10; i += 1) await Promise.resolve();
const savedStore = JSON.parse(localStorage.getItem(STORAGE_KEY));
assert.equal(savedStore['https://example.com'].length, 1, 'saves current website mappings');
assert.equal(savedStore['https://example.com'][0].selector, '#cta:hover', 'saved edited selector');
assert.ok(savedStore['https://example.com'][0].css.includes('green'), 'saved edited css');
assert.equal(savedStore['https://other.example'].length, 1, 'preserves mappings for other sites');
assert.equal(sentMessages.length, 1, 'sends one live-update message to the active tab');
assert.equal(sentMessages[0].tabId, 7, 'sends the live-update message to the active tab id');
assert.equal(sentMessages[0].message.type, 'class-style-mapper:update', 'uses the content-script update message type');
assert.equal(sentMessages[0].message.websiteKey, 'https://example.com', 'includes the current website key');
assert.deepEqual(
  JSON.parse(JSON.stringify(sentMessages[0].message.mappings)),
  [{ selector: '#cta:hover', css: 'background: green; color: white;' }],
  'sends the saved mappings to the active tab for live style updates'
);

// Refresh applies hand-edited localStorage even when chrome.storage.local is stale.
sentMessages.length = 0;
const savedSnapshot = localStorage.getItem(STORAGE_KEY);
// Stale chrome.storage.local copy that must NOT win over fresh localStorage.
let chromeStorageData = {
  [STORAGE_KEY]: { 'https://example.com': [{ selector: '.stale', css: 'color: black;' }] }
};
globalThis.chrome.storage = {
  local: {
    get(defaults, callback) {
      callback({ ...defaults, ...chromeStorageData });
    },
    set(items, callback) {
      chromeStorageData = { ...chromeStorageData, ...items };
      callback?.();
    }
  }
};
const externalStore = JSON.parse(savedSnapshot);
externalStore['https://example.com'] = [
  { selector: '#cta:hover', css: 'background: green; color: white;' },
  { selector: ':root', css: '--accent: tomato;' }
];
localStorage.setItem(STORAGE_KEY, JSON.stringify(externalStore));
elements.get('refreshButton').click();
for (let i = 0; i < 10; i += 1) await Promise.resolve();
assert.equal(elements.get('mappingList').children.length, 2, 'refresh reloads hand-edited localStorage, not stale chrome.storage');
assert.ok(
  elements.get('mappingList').children[1].children[0].textContent.includes(':root'),
  'refresh shows the externally-added selector'
);
assert.ok(
  !elements.get('mappingList').children.some((item) => item.children[0].textContent.includes('stale')),
  'refresh ignores the stale chrome.storage copy'
);
assert.equal(sentMessages.length, 1, 'refresh re-applies the reloaded mappings to the active tab');
assert.deepEqual(
  JSON.parse(JSON.stringify(sentMessages[0].message.mappings)),
  [
    { selector: '#cta:hover', css: 'background: green; color: white;' },
    { selector: ':root', css: '--accent: tomato;' }
  ],
  'refresh sends the freshly-loaded mappings to the active tab'
);
assert.deepEqual(
  chromeStorageData[STORAGE_KEY]['https://example.com'],
  externalStore['https://example.com'],
  'refresh mirrors the localStorage data into chrome.storage.local'
);
// Restore single-mapping localStorage and remove the chrome.storage stub for later tests.
localStorage.setItem(STORAGE_KEY, savedSnapshot);
delete globalThis.chrome.storage;

// Closing/reopening the popup reloads persisted mappings for the same website.
resetDocument();
sentMessages.length = 0;
await import('../src/popup.js?reopen');
await fireDOMContentLoaded();
assert.equal(elements.get('mappingList').children.length, 1, 'reopened popup reloads persisted mappings');
assert.ok(elements.get('mappingList').children[0].children[1].textContent.includes('green'), 'reopened popup shows saved CSS');

// Switching websites scopes the visible mapping list.
globalThis.chrome.tabs.query = (_query, callback) => {
  callback([{ id: 8, url: 'https://other.example/path' }]);
};
resetDocument();
await import('../src/popup.js?other-site');
await fireDOMContentLoaded();
assert.equal(elements.get('siteLabel').value, 'https://other.example', 'switching websites updates the site key');
assert.equal(elements.get('mappingList').children.length, 1, 'switching websites shows that site mappings only');
assert.ok(elements.get('mappingList').children[0].children[1].textContent.includes('padding'), 'other site mapping remains isolated');

// Invalid browser pages should disable editing.
globalThis.chrome.tabs.query = (_query, callback) => {
  callback([{ id: 9, url: 'chrome://extensions' }]);
};
resetDocument();
await import('../src/popup.js?invalid-tab');
await fireDOMContentLoaded();
assert.equal(elements.get('siteLabel').value, 'No editable website', 'shows invalid-tab website state');
assert.equal(elements.get('selectorInput').disabled, true, 'disables selector input for invalid tabs');
assert.equal(elements.get('cssInput').disabled, true, 'disables css input for invalid tabs');
assert.equal(elements.get('addUpdateButton').disabled, true, 'disables add button for invalid tabs');

console.log('Popup behavior verification passed.');
