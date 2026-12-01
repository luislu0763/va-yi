const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_CONFIG = {
  apiKey: '',
  customEndpoint: '',
  sourceLang: 'AUTO',
  targetLang: 'ZH-HANS',
  secondaryTargetLang: 'EN-US',
  smartAutoFlip: true,
  autoTranslate: true,
  debounceMs: 550,
  autoCopyResult: false,
  cleanPdfNewlinesOnPaste: false,
  preserveFormatting: true,
  formality: 'default',
  theme: 'light',
  layoutMode: 'horizontal',
  alwaysOnTop: false,
  closeToTray: true,
  enableCtrlCC: true,
  ctrlCCIntervalMs: 450,
  shortcutTranslateClipboard: 'Alt+D',
  shortcutToggleWindow: 'Alt+Shift+D',
  history: []
};

class ConfigStore {
  constructor(storageDir) {
    this.storageDir = storageDir || path.join(os.homedir(), '.deedle-lite');
    this.filePath = path.join(this.storageDir, 'config.json');
    this.data = { ...DEFAULT_CONFIG };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        this.data = {
          ...DEFAULT_CONFIG,
          ...parsed,
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, 80) : []
        };
      }
    } catch (_) {
      this.data = { ...DEFAULT_CONFIG };
    }
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to save config:', err.message);
    }
  }

  getAll() {
    return { ...this.data };
  }

  getPublicConfig() {
    const copy = { ...this.data };
    return copy;
  }

  update(patch = {}) {
    const allowedKeys = Object.keys(DEFAULT_CONFIG);
    for (const key of allowedKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        this.data[key] = patch[key];
      }
    }
    if (typeof this.data.apiKey === 'string') {
      this.data.apiKey = this.data.apiKey.trim();
    }
    if (typeof this.data.customEndpoint === 'string') {
      this.data.customEndpoint = this.data.customEndpoint.trim();
    }
    this.data.enableCtrlCC = Boolean(this.data.enableCtrlCC);
    const interval = Math.round(Number(this.data.ctrlCCIntervalMs) || 450);
    this.data.ctrlCCIntervalMs = Math.max(200, Math.min(1000, interval));
    this.save();
    return this.getAll();
  }

  addHistoryItem(item) {
    if (!item || !item.sourceText || !item.translatedText) return this.data.history;
    const trimmedSource = String(item.sourceText).trim();
    const trimmedTarget = String(item.translatedText).trim();
    if (!trimmedSource || !trimmedTarget) return this.data.history;

    const existingIdx = this.data.history.findIndex(
      (h) => h.sourceText === trimmedSource && h.targetLang === item.targetLang
    );
    const starred = existingIdx >= 0 ? Boolean(this.data.history[existingIdx].starred) : false;
    if (existingIdx >= 0) {
      this.data.history.splice(existingIdx, 1);
    }

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sourceText: trimmedSource.slice(0, 2000),
      translatedText: trimmedTarget.slice(0, 2000),
      sourceLang: item.sourceLang || 'AUTO',
      detectedSourceLang: item.detectedSourceLang || '',
      targetLang: item.targetLang || 'ZH-HANS',
      starred,
      timestamp: Date.now()
    };

    this.data.history.unshift(entry);
    // Keep starred items + up to 60 recent items
    if (this.data.history.length > 60) {
      this.data.history = this.data.history.filter((h, i) => h.starred || i < 60);
    }
    this.save();
    return this.data.history;
  }

  toggleStarHistory(id) {
    const target = this.data.history.find((h) => h.id === id);
    if (target) {
      target.starred = !target.starred;
      this.save();
    }
    return this.data.history;
  }

  deleteHistoryItem(id) {
    this.data.history = this.data.history.filter((h) => h.id !== id);
    this.save();
    return this.data.history;
  }

  clearHistory(keepStarred = true) {
    this.data.history = keepStarred ? this.data.history.filter((h) => h.starred) : [];
    this.save();
    return this.data.history;
  }
}

module.exports = {
  ConfigStore,
  DEFAULT_CONFIG
};
