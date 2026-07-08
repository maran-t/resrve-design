import {
  deleteMappingsForWebsite,
  getCurrentWebsiteKey,
  getLookupKeys,
  isValidMapping,
  isValidSelector,
  loadMappingStore,
  loadMappingStoreFromLocalStorage,
  loadMappingsForWebsite,
  normalizeMapping,
  saveMappingStore,
  saveMappingsForWebsite
} from './mappingStore.js';

export const popupStorageHelpers = {
  getCurrentWebsiteKey,
  loadMappingsForWebsite,
  saveMappingsForWebsite,
  deleteMappingsForWebsite
};

globalThis.popupStorageHelpers = popupStorageHelpers;

const UPDATE_MESSAGE_TYPE = 'class-style-mapper:update';

const elements = globalThis.document ? {
  siteLabel: document.querySelector('#siteLabel'),
  statusMessage: document.querySelector('#statusMessage'),
  form: document.querySelector('#mappingForm'),
  editingIndex: document.querySelector('#editingIndex'),
  selectorInput: document.querySelector('#selectorInput'),
  cssInput: document.querySelector('#cssInput'),
  addUpdateButton: document.querySelector('#addUpdateButton'),
  cancelEditButton: document.querySelector('#cancelEditButton'),
  mappingList: document.querySelector('#mappingList'),
  emptyState: document.querySelector('#emptyState'),
  dirtyBadge: document.querySelector('#dirtyBadge'),
  refreshButton: document.querySelector('#refreshButton'),
  saveButton: document.querySelector('#saveButton'),
  discardButton: document.querySelector('#discardButton')
} : {};

let activeTabId = null;
let activeTabUrl = '';
let siteKey = '';
let mappingStore = {};
let savedMappings = [];
let draftMappings = [];
let isDirty = false;
let isBusy = false;
let isEditorDisabled = false;

async function init() {
  setBusy(true);
  try {
    const activeTab = await getActiveTab();
    activeTabId = activeTab?.id ?? null;
    activeTabUrl = activeTab?.url || '';

    if (!activeTabUrl || !isEditableUrl(activeTabUrl)) {
      throw new Error('Open a regular website tab before editing class styles.');
    }

    mappingStore = await loadMappingStore();
    siteKey = resolveSiteKey(activeTabUrl, mappingStore);
    savedMappings = cloneMappings(mappingStore[siteKey] || []);
    draftMappings = cloneMappings(savedMappings);
    elements.siteLabel.value = siteKey;
    showStatus(`Editing mappings for ${siteKey}.`);
    render();
  } catch (error) {
    showStatus(error.message || 'Could not load mappings for this tab.', 'error');
    elements.siteLabel.value = 'No editable website';
    disableEditor(true);
  } finally {
    setBusy(false);
  }
}

function getActiveTab() {
  return new Promise((resolve, reject) => {
    const chromeApi = globalThis.chrome;
    if (!chromeApi?.tabs?.query) {
      reject(new Error('Chrome tab access is unavailable in this context.'));
      return;
    }

    chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const lastError = chromeApi.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve(tabs?.[0]);
    });
  });
}

function isEditableUrl(urlString) {
  try {
    const { protocol } = new URL(urlString);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveSiteKey(urlString, store) {
  for (const key of getLookupKeys(urlString)) {
    if (Array.isArray(store[key])) {
      return key;
    }
  }
  return new URL(urlString).origin;
}

function cloneMappings(mappings) {
  return mappings.map((mapping) => ({ ...normalizeMapping(mapping) })).filter(isValidMapping);
}

function isValidCssDeclarationBlock(css) {
  const normalizedCss = String(css || '').trim();
  if (!normalizedCss || /[{}]/.test(normalizedCss)) {
    return false;
  }

  return normalizedCss
    .split(';')
    .map((declaration) => declaration.trim())
    .filter(Boolean)
    .every((declaration) => {
      const colonIndex = declaration.indexOf(':');
      return colonIndex > 0 && colonIndex < declaration.length - 1;
    });
}

function render() {
  renderList();
  elements.emptyState.hidden = draftMappings.length > 0;
  elements.dirtyBadge.hidden = !isDirty;
  updateControls();
}

function renderList() {
  elements.mappingList.replaceChildren();

  draftMappings.forEach((mapping, index) => {
    const item = document.createElement('li');
    item.className = 'mapping-item';

    const selector = document.createElement('div');
    selector.className = 'mapping-class';
    selector.textContent = mapping.selector;

    const css = document.createElement('pre');
    css.className = 'mapping-css';
    css.textContent = mapping.css;

    const actions = document.createElement('div');
    actions.className = 'mapping-actions';

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'button button-ghost';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', () => startEditing(index));

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'button button-ghost button-danger';
    deleteButton.textContent = 'Delete';
    deleteButton.addEventListener('click', () => deleteMapping(index));

    actions.append(editButton, deleteButton);
    item.append(selector, css, actions);
    elements.mappingList.append(item);
  });
}

function startEditing(index) {
  const mapping = draftMappings[index];
  if (!mapping) return;

  elements.editingIndex.value = String(index);
  elements.selectorInput.value = mapping.selector;
  elements.cssInput.value = mapping.css;
  elements.addUpdateButton.textContent = 'Update mapping';
  elements.cancelEditButton.hidden = false;
  elements.selectorInput.focus();
}

function deleteMapping(index) {
  draftMappings.splice(index, 1);
  clearForm();
  markDirty();
  showStatus('Mapping removed. Save changes to keep this update.');
}

function clearForm() {
  elements.form.reset();
  elements.editingIndex.value = '';
  elements.addUpdateButton.textContent = 'Add mapping';
  elements.cancelEditButton.hidden = true;
}

function upsertMapping(event) {
  event.preventDefault();

  const mapping = normalizeMapping({
    selector: elements.selectorInput.value,
    css: elements.cssInput.value
  });

  if (!isValidMapping(mapping)) {
    showStatus('Enter both a CSS selector and CSS declarations.', 'error');
    return;
  }

  if (!isValidSelector(mapping.selector)) {
    showStatus('Enter a valid CSS selector, for example: .button-primary, #app, or :root', 'error');
    return;
  }

  if (!isValidCssDeclarationBlock(mapping.css)) {
    showStatus('Enter valid CSS declarations, for example: color: red; font-weight: bold;', 'error');
    return;
  }

  const editIndex = Number.parseInt(elements.editingIndex.value, 10);
  if (Number.isInteger(editIndex) && draftMappings[editIndex]) {
    draftMappings[editIndex] = mapping;
    showStatus('Mapping updated. Save changes to keep this update.');
  } else {
    draftMappings.push(mapping);
    showStatus('Mapping added. Save changes to keep this update.');
  }

  clearForm();
  markDirty();
}

function markDirty() {
  isDirty = true;
  render();
}

async function saveChanges() {
  setBusy(true);
  try {
    const latestStore = await loadMappingStore();
    const nextStore = { ...latestStore };
    if (draftMappings.length > 0) {
      nextStore[siteKey] = cloneMappings(draftMappings);
    } else {
      delete nextStore[siteKey];
    }

    mappingStore = await saveMappingStore(nextStore);
    savedMappings = cloneMappings(mappingStore[siteKey] || []);
    draftMappings = cloneMappings(savedMappings);
    await notifyActiveTab(savedMappings);
    isDirty = false;
    clearForm();
    render();
    showStatus('Saved changes and updated the active tab.');
  } catch (error) {
    showStatus(error.message || 'Could not save changes.', 'error');
  } finally {
    setBusy(false);
  }
}

function sendUpdateMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    const chromeApi = globalThis.chrome;
    if (!chromeApi?.tabs?.sendMessage || tabId == null) {
      resolve(false);
      return;
    }

    chromeApi.tabs.sendMessage(tabId, message, (response) => {
      const lastError = chromeApi.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve(response ?? true);
    });
  });
}

function injectContentScript(tabId) {
  return new Promise((resolve, reject) => {
    const chromeApi = globalThis.chrome;
    if (!chromeApi?.scripting?.executeScript || tabId == null) {
      resolve(false);
      return;
    }

    chromeApi.scripting.executeScript({ target: { tabId }, files: ['src/contentScript.js'] }, () => {
      const lastError = chromeApi.runtime?.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve(true);
    });
  });
}

async function notifyActiveTab(mappings) {
  if (activeTabId == null) {
    return;
  }

  const message = {
    type: UPDATE_MESSAGE_TYPE,
    websiteKey: siteKey,
    mappings: cloneMappings(mappings)
  };

  try {
    await sendUpdateMessage(activeTabId, message);
  } catch {
    await injectContentScript(activeTabId);
    await sendUpdateMessage(activeTabId, message);
  }
}

function discardChanges() {
  draftMappings = cloneMappings(savedMappings);
  isDirty = false;
  clearForm();
  render();
  showStatus('Cancelled unsaved changes.');
}

async function refreshFromStorage() {
  setBusy(true);
  try {
    // Treat localStorage as the source of truth, then mirror it into
    // chrome.storage.local (via saveMappingStore) so the content script reads
    // the same data on the next reload.
    mappingStore = await saveMappingStore(loadMappingStoreFromLocalStorage());
    siteKey = resolveSiteKey(activeTabUrl, mappingStore);
    savedMappings = cloneMappings(mappingStore[siteKey] || []);
    draftMappings = cloneMappings(savedMappings);
    isDirty = false;
    elements.siteLabel.value = siteKey;
    clearForm();
    await notifyActiveTab(savedMappings);
    render();
    showStatus('Reloaded mappings from localStorage and applied them to the active tab.');
  } catch (error) {
    showStatus(error.message || 'Could not refresh mappings from localStorage.', 'error');
  } finally {
    setBusy(false);
  }
}

function showStatus(message, tone = 'info') {
  elements.statusMessage.textContent = message;
  elements.statusMessage.dataset.tone = tone;
  elements.statusMessage.hidden = false;
}

function setBusy(busy) {
  isBusy = busy;
  updateControls();
}

function disableEditor(disabled) {
  isEditorDisabled = disabled;
  updateControls();
}

function updateControls() {
  if (!elements.selectorInput) return;
  const controlsDisabled = isBusy || isEditorDisabled;
  elements.selectorInput.disabled = controlsDisabled;
  elements.cssInput.disabled = controlsDisabled;
  elements.addUpdateButton.disabled = controlsDisabled;
  elements.cancelEditButton.disabled = controlsDisabled;
  if (elements.refreshButton) {
    elements.refreshButton.disabled = controlsDisabled;
  }
  elements.saveButton.disabled = controlsDisabled || !isDirty;
  elements.discardButton.disabled = controlsDisabled || !isDirty;
}

if (globalThis.document && elements.form) {
  elements.form.addEventListener('submit', upsertMapping);
  elements.cancelEditButton.addEventListener('click', clearForm);
  elements.saveButton.addEventListener('click', saveChanges);
  elements.discardButton.addEventListener('click', discardChanges);
  elements.refreshButton?.addEventListener('click', refreshFromStorage);
  document.addEventListener('DOMContentLoaded', init);
}
