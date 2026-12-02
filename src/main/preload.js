const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deeplBridge', {
  isElectron: true,
  platform: process.platform,

  // Config & Persistence
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),

  // DeepL API Operations & Word Alternatives
  translate: (payload) => ipcRenderer.invoke('deepl:translate', payload),
  getUsage: (payload) => ipcRenderer.invoke('deepl:usage', payload),
  getLanguages: (payload) => ipcRenderer.invoke('deepl:languages', payload),
  getAlternatives: (payload) => ipcRenderer.invoke('deepl:alternatives', payload),
  alignWord: (payload) => ipcRenderer.invoke('deepl:alignWord', payload),
  getCapabilities: () => ipcRenderer.invoke('system:capabilities'),

  // History Operations
  toggleStarHistory: (id) => ipcRenderer.invoke('history:star', id),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),
  clearHistory: (keepStarred) => ipcRenderer.invoke('history:clear', keepStarred),

  // Clipboard & Window Controls
  readClipboard: () => ipcRenderer.invoke('system:readClipboard'),
  writeClipboard: (text) => ipcRenderer.invoke('system:writeClipboard', text),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),
  openExternal: (url) => ipcRenderer.invoke('system:openExternal', url),

  // Events pushed from Main process (shortcuts, tray actions, window state)
  onShortcutTranslate: (callback) => {
    const handler = (_event, text) => callback(text);
    ipcRenderer.on('shortcut:translate-text', handler);
    return () => ipcRenderer.removeListener('shortcut:translate-text', handler);
  },
  onOpenSettings: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('ui:open-settings', handler);
    return () => ipcRenderer.removeListener('ui:open-settings', handler);
  },
  onWindowStateChange: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('window:state', handler);
    return () => ipcRenderer.removeListener('window:state', handler);
  }
});
