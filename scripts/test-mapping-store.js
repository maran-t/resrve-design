import assert from 'node:assert/strict';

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
    },
    clear() {
      values.clear();
    }
  };
}

globalThis.localStorage = createLocalStorage();

const mappingStore = await import('../src/mappingStore.js');
const popupModule = await import('../src/popup.js');
const {
  STORAGE_KEY,
  getWebsiteKeyFromUrl,
  getActiveTabUrl,
  getCurrentWebsiteKey,
  loadMappingStore,
  saveMappingStore,
  loadMappingsForWebsite,
  saveMappingsForWebsite,
  deleteMappingsForWebsite,
  getMappingsForUrl
} = mappingStore;

async function test(name, fn) {
  try {
    globalThis.localStorage = createLocalStorage();
    delete globalThis.chrome;
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

await test('derives a stable origin website key from tab URLs', () => {
  assert.equal(getWebsiteKeyFromUrl('https://example.com/path?x=1#top'), 'https://example.com');
  assert.equal(getWebsiteKeyFromUrl('http://localhost:5173/settings'), 'http://localhost:5173');
});

await test('loads an empty object when localStorage data is missing or malformed', async () => {
  assert.deepEqual(await loadMappingStore(), {});

  localStorage.setItem(STORAGE_KEY, '{not valid json');
  assert.deepEqual(await loadMappingStore(), {});

  localStorage.setItem(STORAGE_KEY, JSON.stringify(['not', 'an', 'object']));
  assert.deepEqual(await loadMappingStore(), {});
});

await test('saves and loads the full normalized website mapping object in one localStorage key', async () => {
  const saved = await saveMappingStore({
    'https://example.com': [
      { selector: '  .hero  ', css: ' color: red; ' },
      { selector: '', css: 'ignored: true;' },
      { selector: '.ignored', css: '' },
      { selector: 'bad { color: red; }', css: 'color: red;' }
    ],
    'https://other.test': 'not an array'
  });

  assert.deepEqual(saved, {
    'https://example.com': [{ selector: '.hero', css: 'color: red;' }],
    'https://other.test': []
  });
  assert.equal(localStorage.getItem(STORAGE_KEY), JSON.stringify(saved));
  assert.deepEqual(await loadMappingStore(), saved);
});

await test('supports tag, id, :root, and complex selectors verbatim', async () => {
  const saved = await saveMappingStore({
    'https://example.com': [
      { selector: 'body', css: 'margin: 0;' },
      { selector: '#app', css: 'display: grid;' },
      { selector: ':root', css: '--accent: tomato;' },
      { selector: 'a.fixed.inset-0[data-open] > span:hover', css: 'color: white;' }
    ]
  });

  assert.deepEqual(saved['https://example.com'], [
    { selector: 'body', css: 'margin: 0;' },
    { selector: '#app', css: 'display: grid;' },
    { selector: ':root', css: '--accent: tomato;' },
    { selector: 'a.fixed.inset-0[data-open] > span:hover', css: 'color: white;' }
  ]);
});

await test('migrates legacy className records to a dotted class selector', async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    'https://example.com': [{ className: '.btn', css: 'color: red;' }]
  }));

  assert.deepEqual(await loadMappingsForWebsite('https://example.com/anything'), [
    { selector: '.btn', css: 'color: red;' }
  ]);
});

await test('updates mappings for one website without affecting another website', async () => {
  await saveMappingStore({
    'https://example.com': [{ selector: '.old', css: 'color: black;' }],
    'https://other.test': [{ selector: '.keep', css: 'color: blue;' }]
  });

  const updated = await saveMappingsForWebsite('https://example.com/page', [
    { selector: '.new', css: 'background: yellow;' }
  ]);

  assert.deepEqual(updated, [{ selector: '.new', css: 'background: yellow;' }]);
  assert.deepEqual(await loadMappingStore(), {
    'https://example.com': [{ selector: '.new', css: 'background: yellow;' }],
    'https://other.test': [{ selector: '.keep', css: 'color: blue;' }]
  });
});

await test('loads and deletes mappings for only the requested website', async () => {
  await saveMappingStore({
    'https://example.com': [{ selector: '.remove', css: 'display: none;' }],
    'https://other.test': [{ selector: '.keep', css: 'display: block;' }]
  });

  assert.deepEqual(await loadMappingsForWebsite('https://example.com/anything'), [
    { selector: '.remove', css: 'display: none;' }
  ]);
  assert.deepEqual(await getMappingsForUrl('https://example.com/anything'), [
    { selector: '.remove', css: 'display: none;' }
  ]);

  const deleted = await deleteMappingsForWebsite('https://example.com/some/path');
  assert.equal(deleted, true);
  assert.deepEqual(await loadMappingsForWebsite('https://example.com/anything'), []);
  assert.deepEqual(await loadMappingStore(), {
    'https://other.test': [{ selector: '.keep', css: 'display: block;' }]
  });
});

await test('popup helpers can read the active tab URL and current website key', async () => {
  globalThis.chrome = {
    tabs: {
      query(queryInfo, callback) {
        assert.deepEqual(queryInfo, { active: true, currentWindow: true });
        callback([{ url: 'https://popup.example/app' }]);
      }
    }
  };

  assert.equal(await getActiveTabUrl(), 'https://popup.example/app');
  assert.equal(await getCurrentWebsiteKey(), 'https://popup.example');
});

await test('popup module exposes the storage helpers for follow-up UI code', () => {
  assert.equal(popupModule.popupStorageHelpers.getCurrentWebsiteKey, getCurrentWebsiteKey);
  assert.equal(popupModule.popupStorageHelpers.loadMappingsForWebsite, loadMappingsForWebsite);
  assert.equal(popupModule.popupStorageHelpers.saveMappingsForWebsite, saveMappingsForWebsite);
  assert.equal(popupModule.popupStorageHelpers.deleteMappingsForWebsite, deleteMappingsForWebsite);
  assert.equal(globalThis.popupStorageHelpers, popupModule.popupStorageHelpers);
});

console.log('Mapping store tests passed.');
