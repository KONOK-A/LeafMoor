// Execute the actual background writes behind the browser mocks used by DOM tests.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../../collection-storage.js'), 'utf8');
const writing = fs.readFileSync(path.join(__dirname, '../../ai-writing.js'), 'utf8');

module.exports = function install(window) {
  if (!window.chrome?.runtime || window.__itemMutationMock) return;
  window.__itemMutationMock = true;
  const context = vm.createContext({
    chrome: window.chrome, crypto: webcrypto, usesEnglish: async () => false,
    STORAGE_KEY: 'leafMoorItems', COVERS_KEY: 'leafMoorCovers', ORDER_KEY: 'leafMoorOrder',
    CURRENT_ITEM_KEY: 'leafMoorCurrentItem', PROJECTS_KEY: 'leafMoorProjects', SETTINGS_KEY: 'leafMoorSettings',
    COLLECTION_GENERATION_KEY: 'leafMoorCollectionGeneration', DIAG_KEY: 'leafMoorDiag',
    invalidatePendingSaves: async () => {}
  });
  vm.runInContext(writing, context);
  vm.runInContext(source, context);
  const handlers = {
    MUTATE_ITEMS: message => context.mutateItems(message),
    MIGRATE_COLLECTION: message => context.migrateCollectionItems(message.withDates === true),
    DELETE_PROJECT: message => context.deleteProject(message.id),
    CREATE_PROJECT: message => context.createProject(message.name, message.groupId),
    UPDATE_PROJECT: message => context.updateProject(message.id, message.patch),
    TOGGLE_PROJECT_PIN: message => context.toggleProjectPin(message.id),
    REORDER_PROJECTS: message => context.reorderProjects(message.ids),
    PROJECT_GROUP: message => context.mutateProjectGroup(message),
    ORDER_ITEMS: message => context.updateItemOrder(message.scope, message.ids),
    CLEAR_COLLECTION: () => context.clearCollection(),
    UPDATE_SETTINGS: message => context.updateCollectionSettings(message.patch)
  };
  const original = window.chrome.runtime.sendMessage;
  window.chrome.runtime.sendMessage = async function(message, ...args) {
    if (!Object.hasOwn(handlers, message?.type)) return original?.call(this, message, ...args);
    try { return await handlers[message.type](message); }
    catch (error) { return { ok: false, error: error.message }; }
  };
};
