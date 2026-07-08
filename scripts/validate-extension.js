import { readFileSync, existsSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

assert(manifest.manifest_version === 3, 'manifest_version must be 3');
assert(typeof manifest.name === 'string' && manifest.name.length > 0, 'manifest.name is required');
assert(/^\d+\.\d+\.\d+$/.test(manifest.version), 'manifest.version must be semver-like');
assert(Array.isArray(manifest.permissions), 'manifest.permissions must be an array');
for (const permission of ['storage', 'activeTab', 'scripting']) {
  assert(manifest.permissions.includes(permission), `missing permission: ${permission}`);
}
assert(Array.isArray(manifest.host_permissions), 'manifest.host_permissions must be an array');
assert(manifest.host_permissions.includes('<all_urls>'), 'host_permissions must include <all_urls>');
assert(manifest.action?.default_popup, 'action.default_popup is required');
assert(existsSync(manifest.action.default_popup), `popup file missing: ${manifest.action.default_popup}`);
assert(manifest.background?.service_worker, 'background.service_worker is required');
assert(existsSync(manifest.background.service_worker), `service worker missing: ${manifest.background.service_worker}`);
assert(Array.isArray(manifest.content_scripts), 'content_scripts must be an array');
const contentScript = manifest.content_scripts[0];
assert(contentScript?.matches?.includes('<all_urls>'), 'content script must run on all URLs and scope itself by website key');
assert(contentScript?.js?.includes('src/contentScript.js'), 'content script must include src/contentScript.js');
assert(existsSync('src/contentScript.js'), 'content script file missing: src/contentScript.js');

console.log('Extension manifest validation passed.');
