const path = require('path');
const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  globalShortcut,
  clipboard,
  nativeImage,
  shell
} = require('electron');

const { ConfigStore } = require('../shared/config-store');
const { translateText, getUsage, getLanguages } = require('../shared/deepl-api');
const { getWordAlternatives, alignWord } = require('../shared/alternatives-api');
const { WinCtrlCCHelper } = require('./win-hotkey-helper');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let configStore = null;
let ctrlCCHelper = null;

// Ensure single instance on Windows
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocusWindow();
  });
}

function showAndFocusWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();

  // On Windows, a brief topmost pulse reliably brings the window above Chrome/Word/PDF readers
  if (process.platform === 'win32' && !mainWindow.isAlwaysOnTop()) {
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && configStore) {
        mainWindow.setAlwaysOnTop(Boolean(configStore.getAll().alwaysOnTop));
      }
    }, 150);
  } else {
    mainWindow.focus();
  }
}

function triggerClipboardTranslate(overrideText = null) {
  const clipText =
    typeof overrideText === 'string' && overrideText.trim()
      ? overrideText
      : clipboard.readText() || '';
  showAndFocusWindow();
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send('shortcut:translate-text', clipText);
  }
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  if (!configStore) return;
  const cfg = configStore.getAll();

  if (cfg.shortcutTranslateClipboard) {
    try {
      globalShortcut.register(cfg.shortcutTranslateClipboard, () => {
        triggerClipboardTranslate();
      });
    } catch (err) {
      console.warn('Failed to register translate shortcut:', err.message);
    }
  }

  if (cfg.shortcutToggleWindow) {
    try {
      globalShortcut.register(cfg.shortcutToggleWindow, () => {
        if (!mainWindow) return;
        if (mainWindow.isVisible() && mainWindow.isFocused()) {
          mainWindow.hide();
        } else {
          showAndFocusWindow();
        }
      });
    } catch (err) {
      console.warn('Failed to register toggle window shortcut:', err.message);
    }
  }
}

function rebuildTrayMenu() {
  if (!tray || !configStore) return;
  const cfg = configStore.getAll();
  const clipShortcutLabel = cfg.shortcutTranslateClipboard
    ? ` (${cfg.shortcutTranslateClipboard})`
    : '';

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示 Va译 主窗口',
      click: () => showAndFocusWindow()
    },
    {
      label: `翻译剪贴板内容${clipShortcutLabel}`,
      click: () => triggerClipboardTranslate()
    },
    ...(process.platform === 'win32'
      ? [
          {
            label: '启用 Ctrl+C+C 快速取词翻译',
            type: 'checkbox',
            checked: Boolean(cfg.enableCtrlCC),
            click: (menuItem) => {
              const nextVal = Boolean(menuItem.checked);
              const updated = configStore.update({ enableCtrlCC: nextVal });
              if (ctrlCCHelper) {
                ctrlCCHelper.updateConfig({
                  enabled: updated.enableCtrlCC,
                  thresholdMs: updated.ctrlCCIntervalMs
                });
              }
            }
          }
        ]
      : []),
    { type: 'separator' },
    {
      label: '窗口始终置顶',
      type: 'checkbox',
      checked: Boolean(cfg.alwaysOnTop),
      click: (menuItem) => {
        const nextVal = Boolean(menuItem.checked);
        configStore.update({ alwaysOnTop: nextVal });
        if (mainWindow) {
          mainWindow.setAlwaysOnTop(nextVal);
          mainWindow.webContents.send('window:state', {
            alwaysOnTop: nextVal,
            isMaximized: mainWindow.isMaximized()
          });
        }
      }
    },
    {
      label: 'API 密钥与偏好设置…',
      click: () => {
        showAndFocusWindow();
        if (mainWindow) {
          mainWindow.webContents.send('ui:open-settings');
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出程序',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  const trayIconPath = path.join(__dirname, '..', '..', 'assets', 'tray.png');
  let icon = nativeImage.createFromPath(trayIconPath);
  if (icon.isEmpty()) {
    const fallbackIconPath = path.join(__dirname, '..', '..', 'assets', 'icon.png');
    icon = nativeImage.createFromPath(fallbackIconPath).resize({ width: 16, height: 16 });
  }

  tray = new Tray(icon);
  tray.setToolTip('Va译 - 本地翻译客户端');
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
      mainWindow.focus();
    } else {
      showAndFocusWindow();
    }
  });
  tray.on('double-click', () => showAndFocusWindow());
  rebuildTrayMenu();
}

function createMainWindow() {
  const cfg = configStore.getAll();
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1000,
    height: 640,
    minWidth: 460,
    minHeight: 460,
    frame: false,
    show: false,
    alwaysOnTop: Boolean(cfg.alwaysOnTop),
    backgroundColor: cfg.theme === 'dark' ? '#16191e' : '#f2f4f7',
    icon: iconPath,
    title: 'Va译',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window:state', {
      isMaximized: true,
      alwaysOnTop: mainWindow.isAlwaysOnTop()
    });
  });

  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window:state', {
      isMaximized: false,
      alwaysOnTop: mainWindow.isAlwaysOnTop()
    });
  });

  mainWindow.on('close', (event) => {
    const latestCfg = configStore.getAll();
    if (!isQuitting && latestCfg.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle('config:get', async () => {
    return { ok: true, data: configStore.getPublicConfig() };
  });

  ipcMain.handle('config:save', async (_event, patch) => {
    const updated = configStore.update(patch || {});
    if (mainWindow && Object.prototype.hasOwnProperty.call(patch || {}, 'alwaysOnTop')) {
      mainWindow.setAlwaysOnTop(Boolean(updated.alwaysOnTop));
    }
    if (ctrlCCHelper) {
      ctrlCCHelper.updateConfig({
        enabled: updated.enableCtrlCC,
        thresholdMs: updated.ctrlCCIntervalMs
      });
    }
    registerShortcuts();
    rebuildTrayMenu();
    return { ok: true, data: updated };
  });

  ipcMain.handle('deepl:translate', async (_event, payload = {}) => {
    try {
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;

      const result = await translateText({
        apiKey,
        customEndpoint,
        text: payload.text,
        sourceLang: payload.sourceLang || cfg.sourceLang,
        targetLang: payload.targetLang || cfg.targetLang,
        formality: payload.formality || cfg.formality,
        preserveFormatting:
          payload.preserveFormatting !== undefined
            ? payload.preserveFormatting
            : cfg.preserveFormatting,
        context: payload.context || ''
      });

      let history = cfg.history;
      if (payload.recordHistory !== false && result.text) {
        history = configStore.addHistoryItem({
          sourceText: payload.text,
          translatedText: result.text,
          sourceLang: payload.sourceLang || 'AUTO',
          detectedSourceLang: result.detectedSourceLang,
          targetLang: payload.targetLang || cfg.targetLang
        });
      }

      return { ok: true, data: { ...result, history } };
    } catch (err) {
      return {
        ok: false,
        error: err.message || '翻译请求失败',
        code: err.code || 'UNKNOWN',
        statusCode: err.statusCode || 0
      };
    }
  });

  ipcMain.handle('deepl:usage', async (_event, payload = {}) => {
    try {
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;
      const usage = await getUsage({ apiKey, customEndpoint });
      return { ok: true, data: usage };
    } catch (err) {
      return {
        ok: false,
        error: err.message || '无法获取 API 额度',
        code: err.code || 'UNKNOWN',
        statusCode: err.statusCode || 0
      };
    }
  });

  ipcMain.handle('deepl:languages', async (_event, payload = {}) => {
    try {
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;
      const langs = await getLanguages({ apiKey, customEndpoint });
      return { ok: true, data: langs };
    } catch (err) {
      return {
        ok: false,
        error: err.message || '无法获取支持语言列表',
        code: err.code || 'UNKNOWN',
        statusCode: err.statusCode || 0
      };
    }
  });

  ipcMain.handle('deepl:alternatives', async (_event, payload = {}) => {
    try {
      const data = await getWordAlternatives(payload);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err.message || '获取备选表达失败'
      };
    }
  });

  ipcMain.handle('deepl:alignWord', async (_event, payload = {}) => {
    try {
      const data = await alignWord(payload);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err.message || '词对齐查询失败'
      };
    }
  });

  ipcMain.handle('system:capabilities', async () => {
    return {
      ok: true,
      data: {
        isElectron: true,
        isWindows: process.platform === 'win32',
        globalHotkeys: true,
        ctrlCC: process.platform === 'win32'
      }
    };
  });

  ipcMain.handle('history:star', async (_event, id) => {
    return { ok: true, data: configStore.toggleStarHistory(id) };
  });

  ipcMain.handle('history:delete', async (_event, id) => {
    return { ok: true, data: configStore.deleteHistoryItem(id) };
  });

  ipcMain.handle('history:clear', async (_event, keepStarred = true) => {
    return { ok: true, data: configStore.clearHistory(keepStarred) };
  });

  ipcMain.handle('system:readClipboard', async () => {
    return clipboard.readText() || '';
  });

  ipcMain.handle('system:writeClipboard', async (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  ipcMain.handle('system:openExternal', async (_event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle('window:minimize', async () => {
    if (mainWindow) mainWindow.minimize();
  });

  ipcMain.handle('window:toggleMaximize', async () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('window:close', async () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle('window:setAlwaysOnTop', async (_event, flag) => {
    const nextVal = Boolean(flag);
    configStore.update({ alwaysOnTop: nextVal });
    if (mainWindow) {
      mainWindow.setAlwaysOnTop(nextVal);
    }
    rebuildTrayMenu();
    return nextVal;
  });
}

app.whenReady().then(() => {
  configStore = new ConfigStore(app.getPath('userData'));
  registerIpcHandlers();
  createMainWindow();
  createTray();
  registerShortcuts();

  if (process.platform === 'win32') {
    const cfg = configStore.getAll();
    ctrlCCHelper = new WinCtrlCCHelper({
      enabled: cfg.enableCtrlCC !== false,
      thresholdMs: cfg.ctrlCCIntervalMs || 450
    });
    ctrlCCHelper.on('ctrl-cc', ({ text }) => {
      // Do not hijack Ctrl+C+C when user is copying inside Deedle Lite itself
      if (mainWindow && mainWindow.isFocused()) return;
      triggerClipboardTranslate(text);
    });
    ctrlCCHelper.on('error', (err) => {
      console.warn('Ctrl+C+C helper warning:', err.message);
    });
    ctrlCCHelper.start();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    } else {
      showAndFocusWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (ctrlCCHelper) {
    ctrlCCHelper.stop();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
