(() => {
  'use strict';

  /* ========================================================================
     1. Dual-Runtime Bridge (Electron IPC + Web Preview HTTP Fallback)
     ======================================================================== */
  const isElectron = Boolean(window.deeplBridge && window.deeplBridge.isElectron);

  async function postJson(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.json();
  }

  const bridge = isElectron
    ? window.deeplBridge
    : {
        isElectron: false,
        platform: 'web',
        getConfig: async () => {
          const res = await fetch('/api/config');
          return res.json();
        },
        saveConfig: (patch) => postJson('/api/config', patch),
        translate: (payload) => postJson('/api/translate', payload),
        getUsage: (payload) => postJson('/api/usage', payload),
        getLanguages: (payload) => postJson('/api/languages', payload),
        getAlternatives: (payload) => postJson('/api/alternatives', payload),
        alignWord: (payload) => postJson('/api/align-word', payload),
        getCapabilities: async () => {
          try {
            const res = await fetch('/api/capabilities');
            return res.json();
          } catch (_) {
            return {
              ok: true,
              data: { isElectron: false, isWindows: false, globalHotkeys: false, ctrlCC: false }
            };
          }
        },
        toggleStarHistory: (id) => postJson('/api/history/star', { id }),
        deleteHistoryItem: (id) => postJson('/api/history/delete', { id }),
        clearHistory: (keepStarred) => postJson('/api/history/clear', { keepStarred }),
        readClipboard: async () => {
          if (navigator.clipboard && navigator.clipboard.readText) {
            return navigator.clipboard.readText();
          }
          return '';
        },
        writeClipboard: async (text) => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
          }
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          return true;
        },
        minimizeWindow: async () => {},
        toggleMaximizeWindow: async () => false,
        closeWindow: async () => {},
        setAlwaysOnTop: async () => false,
        onShortcutTranslate: (callback) => {
          if (typeof EventSource === 'undefined') return () => {};
          try {
            const es = new EventSource('/api/events');
            es.addEventListener('translate', (ev) => {
              try {
                const parsed = JSON.parse(ev.data);
                if (parsed && typeof parsed.text === 'string') {
                  callback(parsed.text);
                }
              } catch (_) {}
            });
            es.onerror = () => {
              // Close cleanly if endpoint is not present
              if (es.readyState === EventSource.CLOSED) es.close();
            };
            return () => es.close();
          } catch (_) {
            return () => {};
          }
        },
        onOpenSettings: () => () => {},
        onWindowStateChange: () => () => {}
      };

  /* ========================================================================
     2. Language Catalog & Localization
     ======================================================================== */
  const LANG_NAMES_ZH = {
    AUTO: '自动检测',
    ZH: '中文',
    'ZH-HANS': '中文 (简体)',
    'ZH-HANT': '中文 (繁体)',
    EN: '英语',
    'EN-US': '英语 (美式)',
    'EN-GB': '英语 (英式)',
    JA: '日语',
    KO: '韩语',
    DE: '德语',
    FR: '法语',
    ES: '西班牙语',
    RU: '俄语',
    IT: '意大利语',
    'PT-BR': '葡萄牙语 (巴西)',
    'PT-PT': '葡萄牙语 (欧洲)',
    PT: '葡萄牙语',
    NL: '荷兰语',
    PL: '波兰语',
    AR: '阿拉伯语',
    TR: '土耳其语',
    VI: '越南语',
    TH: '泰语',
    ID: '印尼语',
    MS: '马来语',
    HI: '印地语',
    UK: '乌克兰语',
    CS: '捷克语',
    SV: '瑞典语',
    DA: '丹麦语',
    FI: '芬兰语',
    NB: '挪威语',
    EL: '希腊语',
    HU: '匈牙利语',
    RO: '罗马尼亚语',
    BG: '保加利亚语',
    SK: '斯洛伐克语',
    HE: '希伯来语',
    FA: '波斯语',
    LA: '拉丁语'
  };

  const DEFAULT_SOURCE_LANGS = [
    { language: 'AUTO', name: 'Auto Detect' },
    { language: 'EN', name: 'English' },
    { language: 'ZH', name: 'Chinese' },
    { language: 'JA', name: 'Japanese' },
    { language: 'KO', name: 'Korean' },
    { language: 'DE', name: 'German' },
    { language: 'FR', name: 'French' },
    { language: 'ES', name: 'Spanish' },
    { language: 'RU', name: 'Russian' },
    { language: 'IT', name: 'Italian' },
    { language: 'PT', name: 'Portuguese' },
    { language: 'NL', name: 'Dutch' },
    { language: 'PL', name: 'Polish' },
    { language: 'AR', name: 'Arabic' },
    { language: 'TR', name: 'Turkish' },
    { language: 'VI', name: 'Vietnamese' },
    { language: 'TH', name: 'Thai' },
    { language: 'ID', name: 'Indonesian' },
    { language: 'UK', name: 'Ukrainian' },
    { language: 'SV', name: 'Swedish' }
  ];

  const DEFAULT_TARGET_LANGS = [
    { language: 'ZH-HANS', name: 'Chinese (simplified)', supports_formality: false },
    { language: 'ZH-HANT', name: 'Chinese (traditional)', supports_formality: false },
    { language: 'EN-US', name: 'English (American)', supports_formality: false },
    { language: 'EN-GB', name: 'English (British)', supports_formality: false },
    { language: 'JA', name: 'Japanese', supports_formality: true },
    { language: 'KO', name: 'Korean', supports_formality: false },
    { language: 'DE', name: 'German', supports_formality: true },
    { language: 'FR', name: 'French', supports_formality: true },
    { language: 'ES', name: 'Spanish', supports_formality: true },
    { language: 'RU', name: 'Russian', supports_formality: true },
    { language: 'IT', name: 'Italian', supports_formality: true },
    { language: 'PT-BR', name: 'Portuguese (Brazilian)', supports_formality: true },
    { language: 'PT-PT', name: 'Portuguese (European)', supports_formality: true },
    { language: 'NL', name: 'Dutch', supports_formality: true },
    { language: 'PL', name: 'Polish', supports_formality: true },
    { language: 'AR', name: 'Arabic', supports_formality: false },
    { language: 'TR', name: 'Turkish', supports_formality: false },
    { language: 'VI', name: 'Vietnamese', supports_formality: false },
    { language: 'TH', name: 'Thai', supports_formality: false },
    { language: 'ID', name: 'Indonesian', supports_formality: false },
    { language: 'UK', name: 'Ukrainian', supports_formality: false },
    { language: 'SV', name: 'Swedish', supports_formality: false }
  ];

  const PINNED_SOURCE_CODES = ['AUTO', 'EN', 'ZH', 'JA'];
  const PINNED_TARGET_CODES = ['ZH-HANS', 'EN-US', 'JA'];

  function getLangLabel(code, fallbackName = '') {
    const upper = String(code || '').toUpperCase();
    return LANG_NAMES_ZH[upper] || fallbackName || upper;
  }

  /* ========================================================================
     3. Application State & DOM Elements
     ======================================================================== */
  const state = {
    config: {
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
    },
    capabilities: {
      isElectron,
      isWindows: false,
      globalHotkeys: isElectron,
      ctrlCC: false
    },
    sourceLangs: [...DEFAULT_SOURCE_LANGS],
    targetLangs: [...DEFAULT_TARGET_LANGS],
    detectedSourceLang: '',
    effectiveSourceLang: 'AUTO',
    effectiveTargetLang: 'ZH-HANS',
    translatedText: '',
    targetModel: [],
    activeTokenRef: null,
    wordAltSeq: 0,
    wordAltFocusIdx: -1,
    lastQuotaRefreshAt: 0,
    lastTranslatedKey: '',
    scrollSyncOwner: null,
    scrollSyncTimer: null,
    alignSeq: 0,
    alignDebounceTimer: null,
    sourceHighlight: null,
    isHoverHighlight: false,
    isEditingTarget: false,
    langPopoverMode: null, // 'source' | 'target' | null
    historyStarredOnly: false,
    usage: null,
    debounceTimer: null,
    requestSeq: 0,
    toastTimer: null
  };

  const el = {
    appShell: document.getElementById('appShell'),
    apiStatusPill: document.getElementById('apiStatusPill'),
    apiStatusText: document.getElementById('apiStatusText'),
    btnToggleHistory: document.getElementById('btnToggleHistory'),
    historyCountBadge: document.getElementById('historyCountBadge'),
    btnToggleLayout: document.getElementById('btnToggleLayout'),
    iconLayoutHorizontal: document.getElementById('iconLayoutHorizontal'),
    iconLayoutVertical: document.getElementById('iconLayoutVertical'),
    labelLayoutMode: document.getElementById('labelLayoutMode'),
    btnToggleTheme: document.getElementById('btnToggleTheme'),
    iconThemeSun: document.getElementById('iconThemeSun'),
    iconThemeMoon: document.getElementById('iconThemeMoon'),
    btnPinWindow: document.getElementById('btnPinWindow'),
    btnWinMinimize: document.getElementById('btnWinMinimize'),
    btnWinMaximize: document.getElementById('btnWinMaximize'),
    btnWinClose: document.getElementById('btnWinClose'),

    missingKeyBanner: document.getElementById('missingKeyBanner'),
    btnBannerOpenKey: document.getElementById('btnBannerOpenKey'),

    sourceQuickTabs: document.getElementById('sourceQuickTabs'),
    targetQuickTabs: document.getElementById('targetQuickTabs'),
    btnMoreSourceLang: document.getElementById('btnMoreSourceLang'),
    btnMoreTargetLang: document.getElementById('btnMoreTargetLang'),
    btnSwapLangs: document.getElementById('btnSwapLangs'),
    autoFlipBadge: document.getElementById('autoFlipBadge'),
    selectFormality: document.getElementById('selectFormality'),

    langPopover: document.getElementById('langPopover'),
    langSearchInput: document.getElementById('langSearchInput'),
    btnCloseLangPopover: document.getElementById('btnCloseLangPopover'),
    langGrid: document.getElementById('langGrid'),

    sourceHighlightBackdrop: document.getElementById('sourceHighlightBackdrop'),
    sourceInput: document.getElementById('sourceInput'),
    btnClearSource: document.getElementById('btnClearSource'),
    btnPasteTranslate: document.getElementById('btnPasteTranslate'),
    btnCleanNewlines: document.getElementById('btnCleanNewlines'),
    btnSpeakSource: document.getElementById('btnSpeakSource'),
    sourceCharCount: document.getElementById('sourceCharCount'),
    btnManualTranslate: document.getElementById('btnManualTranslate'),

    targetPane: document.getElementById('targetPane'),
    targetErrorBox: document.getElementById('targetErrorBox'),
    targetErrorText: document.getElementById('targetErrorText'),
    btnErrorOpenKey: document.getElementById('btnErrorOpenKey'),
    btnErrorRetry: document.getElementById('btnErrorRetry'),
    targetDisplay: document.getElementById('targetDisplay'),
    translatingLoader: document.getElementById('translatingLoader'),
    targetParagraphs: document.getElementById('targetParagraphs'),
    targetEditArea: document.getElementById('targetEditArea'),
    translateMetaStat: document.getElementById('translateMetaStat'),
    wordClickHint: document.getElementById('wordClickHint'),
    btnSpeakTarget: document.getElementById('btnSpeakTarget'),
    btnToggleEditTarget: document.getElementById('btnToggleEditTarget'),
    btnCopyTarget: document.getElementById('btnCopyTarget'),
    copyBtnLabel: document.getElementById('copyBtnLabel'),

    historyDrawerBackdrop: document.getElementById('historyDrawerBackdrop'),
    btnCloseHistory: document.getElementById('btnCloseHistory'),
    btnFilterAllHistory: document.getElementById('btnFilterAllHistory'),
    btnFilterStarredHistory: document.getElementById('btnFilterStarredHistory'),
    btnClearHistory: document.getElementById('btnClearHistory'),
    historyList: document.getElementById('historyList'),

    settingsModalBackdrop: document.getElementById('settingsModalBackdrop'),
    btnCloseSettings: document.getElementById('btnCloseSettings'),
    detectedPlanBadge: document.getElementById('detectedPlanBadge'),
    inputApiKey: document.getElementById('inputApiKey'),
    btnToggleKeyVisibility: document.getElementById('btnToggleKeyVisibility'),
    btnTestApiKey: document.getElementById('btnTestApiKey'),
    quotaBox: document.getElementById('quotaBox'),
    quotaSummaryText: document.getElementById('quotaSummaryText'),
    quotaNumbersText: document.getElementById('quotaNumbersText'),
    quotaBarFill: document.getElementById('quotaBarFill'),
    inputCustomEndpoint: document.getElementById('inputCustomEndpoint'),
    selectLayoutMode: document.getElementById('selectLayoutMode'),
    chkAutoTranslate: document.getElementById('chkAutoTranslate'),
    chkSmartAutoFlip: document.getElementById('chkSmartAutoFlip'),
    chkAutoCopyResult: document.getElementById('chkAutoCopyResult'),
    chkCleanPdfNewlines: document.getElementById('chkCleanPdfNewlines'),
    desktopSettingsSection: document.getElementById('desktopSettingsSection'),
    chkEnableCtrlCC: document.getElementById('chkEnableCtrlCC'),
    selectCtrlCCInterval: document.getElementById('selectCtrlCCInterval'),
    electronOnlyShortcutsGroup: document.getElementById('electronOnlyShortcutsGroup'),
    electronOnlyTrayRow: document.getElementById('electronOnlyTrayRow'),
    inputShortcutClipboard: document.getElementById('inputShortcutClipboard'),
    inputShortcutToggle: document.getElementById('inputShortcutToggle'),
    chkCloseToTray: document.getElementById('chkCloseToTray'),
    settingsFeedback: document.getElementById('settingsFeedback'),
    btnCancelSettings: document.getElementById('btnCancelSettings'),
    btnSaveSettings: document.getElementById('btnSaveSettings'),

    wordAltPopover: document.getElementById('wordAltPopover'),
    wordAltTitle: document.getElementById('wordAltTitle'),
    wordAltSourceHint: document.getElementById('wordAltSourceHint'),
    btnWordAltRestore: document.getElementById('btnWordAltRestore'),
    btnCloseWordAlt: document.getElementById('btnCloseWordAlt'),
    wordAltLoading: document.getElementById('wordAltLoading'),
    wordAltEmpty: document.getElementById('wordAltEmpty'),
    wordAltList: document.getElementById('wordAltList'),
    sentenceAltSection: document.getElementById('sentenceAltSection'),
    sentenceAltList: document.getElementById('sentenceAltList'),
    customWordAltForm: document.getElementById('customWordAltForm'),
    inputCustomWordAlt: document.getElementById('inputCustomWordAlt'),

    toast: document.getElementById('toast')
  };

  /* ========================================================================
     4. UI Helpers & Theme / Layout / Typography Adaptation
     ======================================================================== */
  function showToast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.classList.remove('visible');
    }, 2100);
  }

  function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    el.iconThemeSun.hidden = next !== 'dark';
    el.iconThemeMoon.hidden = next === 'dark';
    try {
      localStorage.setItem('deedle_theme', next);
    } catch (_) {}
  }

  function applyLayout(layoutMode) {
    const next = layoutMode === 'vertical' ? 'vertical' : 'horizontal';
    document.documentElement.setAttribute('data-layout', next);
    if (el.iconLayoutHorizontal && el.iconLayoutVertical && el.labelLayoutMode) {
      el.iconLayoutHorizontal.hidden = next === 'vertical';
      el.iconLayoutVertical.hidden = next !== 'vertical';
      el.labelLayoutMode.textContent = next === 'vertical' ? '上下' : '左右';
      el.btnToggleLayout.title =
        next === 'vertical'
          ? '当前：上下分栏 · 点击切换为左右分栏 (Ctrl+L)'
          : '当前：左右分栏 · 点击切换为上下分栏 (Ctrl+L)';
    }
    try {
      localStorage.setItem('deedle_layout_mode', next);
    } catch (_) {}
  }

  async function toggleLayoutMode() {
    const next = state.config.layoutMode === 'vertical' ? 'horizontal' : 'vertical';
    state.config.layoutMode = next;
    applyLayout(next);
    await bridge.saveConfig({ layoutMode: next });
    syncSourceBackdropMetrics();
    showToast(
      next === 'vertical'
        ? '已切换为上下布局（下次打开自动保持）'
        : '已切换为左右布局（下次打开自动保持）'
    );
  }

  function updateAdaptiveFontSize(text) {
    const len = text.trim().length;
    const lineCount = text.split('\n').length;
    let cls = 'size-medium';
    if (len > 0 && len <= 36 && lineCount === 1) {
      cls = 'size-word';
    } else if (len > 180 || lineCount > 4) {
      cls = 'size-long';
    }

    for (const node of [el.sourceHighlightBackdrop, el.sourceInput, el.targetDisplay, el.targetEditArea]) {
      if (!node) continue;
      node.classList.remove('size-word', 'size-medium', 'size-long');
      node.classList.add(cls);
    }
    syncSourceBackdropMetrics();
  }

  function formatCharStats(text) {
    const raw = String(text || '');
    const chars = raw.length;
    if (!raw.trim()) return '0 字符';
    const cjkMatches = raw.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
    const latinWords = raw
      .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const units = (cjkMatches ? cjkMatches.length : 0) + latinWords.length;
    return `${units} 词/字 · ${chars.toLocaleString()} 字符`;
  }

  function cleanBrokenLines(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      // Preserve intentional blank-line paragraph breaks
      .split(/\n{2,}/)
      .map((para) => {
        const lines = para
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length <= 1) return para.trim();
        let merged = lines[0];
        for (let i = 1; i < lines.length; i++) {
          const prevChar = merged.slice(-1);
          const nextChar = lines[i][0] || '';
          // Handle hyphenated word breaks at end of PDF line
          if (/[a-zA-Z]-$/.test(merged) && /^[a-z]/.test(lines[i])) {
            merged = merged.slice(0, -1) + lines[i];
          } else if (
            /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(prevChar) &&
            /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(nextChar)
          ) {
            merged += lines[i];
          } else {
            merged += ' ' + lines[i];
          }
        }
        return merged;
      })
      .join('\n\n');
  }

  function resolveEffectiveTranslationPair(text) {
    const configuredSource = String(state.config.sourceLang || 'AUTO').toUpperCase();
    const configuredTarget = String(state.config.targetLang || 'ZH-HANS').toUpperCase();
    if (!state.config.smartAutoFlip) {
      return { sourceLang: configuredSource, targetLang: configuredTarget, flipped: false };
    }

    const sample = String(text || '').trim();
    if (!sample) {
      return { sourceLang: configuredSource, targetLang: configuredTarget, flipped: false };
    }

    const isAutoSource = configuredSource === 'AUTO';
    const isZhEnPair =
      (configuredSource === 'ZH' && configuredTarget.startsWith('EN')) ||
      (configuredSource === 'EN' && configuredTarget.startsWith('ZH'));
    if (!isAutoSource && !isZhEnPair) {
      return { sourceLang: configuredSource, targetLang: configuredTarget, flipped: false };
    }

    const hanCount = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const latinCount = (sample.match(/[A-Za-z]/g) || []).length;
    const hasKana = /[\u3040-\u30ff]/.test(sample);
    const hasHangul = /[\uac00-\ud7af]/.test(sample);

    const secondary = String(state.config.secondaryTargetLang || '').toUpperCase();
    const englishTarget = configuredTarget.startsWith('EN')
      ? configuredTarget
      : secondary.startsWith('EN')
      ? secondary
      : 'EN-US';
    const chineseTarget = configuredTarget.startsWith('ZH')
      ? configuredTarget
      : secondary.startsWith('ZH')
      ? secondary
      : 'ZH-HANS';

    // Predominantly Chinese input -> ensure target is English
    const isChineseInput =
      hanCount > 0 &&
      !hasKana &&
      !hasHangul &&
      (hanCount >= 2 || latinCount === 0 || hanCount * 2 >= latinCount);
    if (isChineseInput) {
      const nextSource = isAutoSource ? 'AUTO' : 'ZH';
      const nextTarget = englishTarget;
      return {
        sourceLang: nextSource,
        targetLang: nextTarget,
        flipped: nextSource !== configuredSource || nextTarget !== configuredTarget
      };
    }

    // English / Latin input (tolerant of NBSP, symbols, punctuation, accented loanwords) -> ensure target is Chinese
    const isEnglishInput = latinCount >= 1 && hanCount === 0 && !hasKana && !hasHangul;
    if (isEnglishInput) {
      const nextSource = isAutoSource ? 'AUTO' : 'EN';
      const nextTarget = chineseTarget;
      return {
        sourceLang: nextSource,
        targetLang: nextTarget,
        flipped: nextSource !== configuredSource || nextTarget !== configuredTarget
      };
    }

    return { sourceLang: configuredSource, targetLang: configuredTarget, flipped: false };
  }

  /* ========================================================================
     5. Rendering Language Tabs, Popover & Formality
     ======================================================================== */
  function renderLanguageBar() {
    // Source Tabs
    const activeSource = state.effectiveSourceLang || state.config.sourceLang || 'AUTO';
    const sourceTabCodes = [...PINNED_SOURCE_CODES];
    if (!sourceTabCodes.includes(activeSource)) {
      sourceTabCodes.push(activeSource);
    }

    el.sourceQuickTabs.innerHTML = '';
    for (const code of sourceTabCodes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `lang-tab${code === activeSource ? ' active' : ''}`;
      if (code === 'AUTO' && activeSource === 'AUTO' && state.detectedSourceLang) {
        btn.textContent = `自动检测 (${getLangLabel(state.detectedSourceLang)})`;
      } else {
        const entry = state.sourceLangs.find((l) => l.language === code);
        btn.textContent = getLangLabel(code, entry ? entry.name : '');
      }
      btn.addEventListener('click', () => selectSourceLang(code));
      el.sourceQuickTabs.appendChild(btn);
    }

    // Target Tabs
    const activeTarget = state.effectiveTargetLang || state.config.targetLang || 'ZH-HANS';
    const targetTabCodes = [...PINNED_TARGET_CODES];
    if (!targetTabCodes.includes(activeTarget)) {
      targetTabCodes.push(activeTarget);
    }

    el.targetQuickTabs.innerHTML = '';
    for (const code of targetTabCodes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `lang-tab${code === activeTarget ? ' active' : ''}`;
      const entry = state.targetLangs.find((l) => l.language === code);
      btn.textContent = getLangLabel(code, entry ? entry.name : '');
      btn.addEventListener('click', () => selectTargetLang(code));
      el.targetQuickTabs.appendChild(btn);
    }

    updateFormalityVisibility();
  }

  function updateFormalityVisibility() {
    const effCode = state.effectiveTargetLang || state.config.targetLang;
    const entry = state.targetLangs.find((l) => l.language === effCode);
    const supports = Boolean(entry && entry.supports_formality);
    el.selectFormality.hidden = !supports;
    el.selectFormality.value = state.config.formality || 'default';
  }

  function openLangPopover(mode) {
    if (state.langPopoverMode === mode && !el.langPopover.hidden) {
      closeLangPopover();
      return;
    }
    state.langPopoverMode = mode;
    el.langPopover.hidden = false;
    el.btnMoreSourceLang.classList.toggle('open', mode === 'source');
    el.btnMoreTargetLang.classList.toggle('open', mode === 'target');
    el.langSearchInput.value = '';
    renderLangPopoverOptions('');
    setTimeout(() => el.langSearchInput.focus(), 20);
  }

  function closeLangPopover() {
    state.langPopoverMode = null;
    el.langPopover.hidden = true;
    el.btnMoreSourceLang.classList.remove('open');
    el.btnMoreTargetLang.classList.remove('open');
  }

  function renderLangPopoverOptions(query) {
    const q = String(query || '').trim().toLowerCase();
    const isSource = state.langPopoverMode === 'source';
    const list = isSource
      ? [{ language: 'AUTO', name: 'Auto Detect' }, ...state.sourceLangs.filter((l) => l.language !== 'AUTO')]
      : state.targetLangs;
    const currentCode = isSource ? state.config.sourceLang : state.config.targetLang;

    const filtered = list.filter((item) => {
      if (!q) return true;
      const zhName = getLangLabel(item.language, item.name).toLowerCase();
      return (
        item.language.toLowerCase().includes(q) ||
        String(item.name || '').toLowerCase().includes(q) ||
        zhName.includes(q)
      );
    });

    el.langGrid.innerHTML = '';
    for (const item of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `lang-option${item.language === currentCode ? ' selected' : ''}`;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = getLangLabel(item.language, item.name);

      const codeSpan = document.createElement('span');
      codeSpan.className = 'lang-code-hint';
      codeSpan.textContent = item.language === 'AUTO' ? '' : item.language;

      btn.appendChild(nameSpan);
      btn.appendChild(codeSpan);
      btn.addEventListener('click', () => {
        if (isSource) {
          selectSourceLang(item.language);
        } else {
          selectTargetLang(item.language);
        }
        closeLangPopover();
      });
      el.langGrid.appendChild(btn);
    }
  }

  async function selectSourceLang(code) {
    state.config.sourceLang = code;
    state.effectiveSourceLang = code;
    if (code !== 'AUTO') {
      state.detectedSourceLang = '';
    }
    renderLanguageBar();
    await bridge.saveConfig({ sourceLang: code });
    if (el.sourceInput.value.trim()) {
      performTranslation();
    }
  }

  async function selectTargetLang(code) {
    const prevTarget = state.config.targetLang;
    state.config.targetLang = code;
    if (prevTarget && prevTarget.split('-')[0] !== code.split('-')[0]) {
      state.config.secondaryTargetLang = prevTarget;
    }
    state.effectiveSourceLang = state.config.sourceLang || 'AUTO';
    state.effectiveTargetLang = code;
    el.autoFlipBadge.hidden = true;
    renderLanguageBar();
    await bridge.saveConfig({
      targetLang: code,
      secondaryTargetLang: state.config.secondaryTargetLang
    });
    if (el.sourceInput.value.trim()) {
      performTranslation();
    }
  }

  function mapSourceToTargetCode(srcCode) {
    const base = String(srcCode || '').toUpperCase().split('-')[0];
    if (base === 'EN') return 'EN-US';
    if (base === 'ZH') return 'ZH-HANS';
    if (base === 'PT') return 'PT-BR';
    const match = state.targetLangs.find((t) => t.language === base || t.language.startsWith(`${base}-`));
    return match ? match.language : 'EN-US';
  }

  function mapTargetToSourceCode(tgtCode) {
    return String(tgtCode || 'EN').toUpperCase().split('-')[0];
  }

  async function swapLanguagesAndText() {
    el.btnSwapLangs.classList.add('rotating');
    setTimeout(() => el.btnSwapLangs.classList.remove('rotating'), 260);

    const currentSourceCode =
      state.config.sourceLang === 'AUTO'
        ? state.detectedSourceLang || 'EN'
        : state.effectiveSourceLang || state.config.sourceLang;
    const currentTargetCode = state.effectiveTargetLang || state.config.targetLang || 'ZH-HANS';

    const keepAutoDetect = state.config.sourceLang === 'AUTO' && state.config.smartAutoFlip;
    const nextSource = keepAutoDetect ? 'AUTO' : mapTargetToSourceCode(currentTargetCode);
    const nextTarget = mapSourceToTargetCode(currentSourceCode);

    state.config.sourceLang = nextSource;
    state.config.targetLang = nextTarget;
    state.effectiveSourceLang = nextSource;
    state.effectiveTargetLang = nextTarget;
    state.detectedSourceLang = '';
    el.autoFlipBadge.hidden = true;

    const currentOutput = state.isEditingTarget
      ? el.targetEditArea.value
      : state.translatedText;

    if (currentOutput && currentOutput.trim()) {
      el.sourceInput.value = currentOutput;
      onSourceTextChanged(false);
    }

    renderLanguageBar();
    await bridge.saveConfig({
      sourceLang: nextSource,
      targetLang: nextTarget
    });

    if (el.sourceInput.value.trim()) {
      performTranslation();
    }
  }

  /* ========================================================================
     6. Core Translation Execution, Word Tokenization & Alternatives Popover
     ======================================================================== */
  function toBcp47(langCode) {
    const upper = String(langCode || '').toUpperCase();
    if (upper === 'ZH-HANT') return 'zh-TW';
    if (upper.startsWith('ZH')) return 'zh-CN';
    if (upper === 'EN-GB') return 'en-GB';
    if (upper.startsWith('EN')) return 'en-US';
    if (upper === 'PT-BR') return 'pt-BR';
    if (upper === 'PT-PT' || upper === 'PT') return 'pt-PT';
    if (upper === 'NB') return 'nb';
    return (upper.split('-')[0] || 'en').toLowerCase();
  }

  function tokenizeLine(lineText, targetLang) {
    const str = String(lineText || '');
    if (!str) return [];

    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        const segmenter = new Intl.Segmenter(toBcp47(targetLang), { granularity: 'word' });
        const tokens = [];
        for (const seg of segmenter.segment(str)) {
          const isWord = Boolean(seg.isWordLike);
          tokens.push({
            text: seg.segment,
            originalText: seg.segment,
            isWord,
            modified: false
          });
        }
        return tokens;
      } catch (_) {}
    }

    const tokens = [];
    const regex = /([A-Za-z0-9'-]+|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+|[^A-Za-z0-9'\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af-]+)/g;
    let m;
    while ((m = regex.exec(str)) !== null) {
      const part = m[0];
      const isWord = /[A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(part);
      tokens.push({
        text: part,
        originalText: part,
        isWord,
        modified: false
      });
    }
    return tokens;
  }

  function buildTargetModel(text, targetLang) {
    if (!text) return [];
    const lines = String(text).split('\n');
    return lines.map((line) => ({
      isSpacer: !line.trim(),
      tokens: line.trim() ? tokenizeLine(line, targetLang) : []
    }));
  }

  function rebuildTextFromTargetModel() {
    return state.targetModel
      .map((para) => (para.isSpacer ? '' : para.tokens.map((t) => t.text).join('')))
      .join('\n');
  }

  function renderParagraphTokens(pEl, pIdx, tokens) {
    pEl.innerHTML = '';
    tokens.forEach((tok, tIdx) => {
      if (!tok.isWord) {
        pEl.appendChild(document.createTextNode(tok.text));
      } else {
        const span = document.createElement('span');
        span.className = 'word-token';
        if (tok.modified) span.classList.add('modified');
        if (
          state.activeTokenRef &&
          state.activeTokenRef.pIdx === pIdx &&
          state.activeTokenRef.tIdx === tIdx
        ) {
          span.classList.add('selected');
        }
        span.dataset.p = String(pIdx);
        span.dataset.t = String(tIdx);
        span.textContent = tok.text;
        pEl.appendChild(span);
      }
    });
  }

  function renderTargetParagraphs(text, preserveModel = false) {
    if (!preserveModel) {
      closeWordAltPopover();
      state.targetModel = buildTargetModel(
        text,
        state.effectiveTargetLang || state.config.targetLang
      );
    }

    el.targetParagraphs.innerHTML = '';
    if (!text || state.targetModel.length === 0) {
      const ph = document.createElement('span');
      ph.className = 'target-placeholder';
      ph.textContent = '译文将显示在这里';
      el.targetParagraphs.appendChild(ph);
      el.targetPane.classList.remove('has-content');
      return;
    }

    el.targetPane.classList.add('has-content');
    state.targetModel.forEach((para, pIdx) => {
      if (para.isSpacer) {
        const spacer = document.createElement('div');
        spacer.className = 'translated-spacer';
        el.targetParagraphs.appendChild(spacer);
      } else {
        const p = document.createElement('p');
        p.className = 'translated-para';
        p.dataset.p = String(pIdx);
        renderParagraphTokens(p, pIdx, para.tokens);
        el.targetParagraphs.appendChild(p);
      }
    });
  }

  function getNeighborWords(tokens, tIdx) {
    let prevWord = '';
    for (let i = tIdx - 1; i >= 0; i--) {
      if (tokens[i].isWord) {
        prevWord = tokens[i].text;
        break;
      }
    }
    let nextWord = '';
    for (let i = tIdx + 1; i < tokens.length; i++) {
      if (tokens[i].isWord) {
        nextWord = tokens[i].text;
        break;
      }
    }
    return { prevWord, nextWord };
  }

  function findSentenceRangeInTokens(tokens, tIdx) {
    const isSentEnd = (tok) => !tok.isWord && /[.!?。！？；;]/.test(tok.text);
    let startIdx = 0;
    for (let i = tIdx - 1; i >= 0; i--) {
      if (isSentEnd(tokens[i])) {
        startIdx = i + 1;
        break;
      }
    }
    while (startIdx < tIdx && !tokens[startIdx].isWord && !tokens[startIdx].text.trim()) {
      startIdx++;
    }

    let endIdx = tokens.length - 1;
    for (let i = tIdx + 1; i < tokens.length; i++) {
      if (isSentEnd(tokens[i])) {
        endIdx = i;
        break;
      }
    }

    let sentIndex = 0;
    for (let i = 0; i < startIdx; i++) {
      if (isSentEnd(tokens[i])) sentIndex++;
    }

    const totalSentences = tokens.filter(isSentEnd).length + 1;
    const text = tokens
      .slice(startIdx, endIdx + 1)
      .map((t) => t.text)
      .join('')
      .trim();

    return { startIdx, endIdx, sentIndex, totalSentences, text };
  }

  function alignSourceContext(sourceText, pIdx, sentInfo) {
    const rawSource = String(sourceText || '').trim();
    if (!rawSource) return '';

    const srcLines = rawSource.split('\n');
    const paraSrc = (srcLines[pIdx] && srcLines[pIdx].trim()) || rawSource;

    const srcSentences = paraSrc
      .split(/(?<=[.!?。！？])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (srcSentences.length > 1 && srcSentences[sentInfo.sentIndex]) {
      return srcSentences[sentInfo.sentIndex];
    }
    return paraSrc.length <= 320 ? paraSrc : rawSource.slice(0, 320);
  }

  function applyLatinCasing(original, replacement) {
    if (!/^[A-Za-z]/.test(original) || !/^[A-Za-z]/.test(replacement)) {
      return replacement;
    }
    if (original.length > 1 && original === original.toUpperCase()) {
      return replacement.toUpperCase();
    }
    if (original[0] === original[0].toUpperCase() && original.slice(1) === original.slice(1).toLowerCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  }

  function adjustPrecedingIndefiniteArticle(tokens, tIdx, newWord) {
    if (!/^[A-Za-z]/.test(newWord)) return;
    let prevIdx = -1;
    for (let i = tIdx - 1; i >= 0; i--) {
      if (tokens[i].isWord) {
        prevIdx = i;
        break;
      }
    }
    if (prevIdx < 0) return;
    const prevText = tokens[prevIdx].text;
    const lowerPrev = prevText.toLowerCase();
    if (lowerPrev !== 'a' && lowerPrev !== 'an') return;

    const startsVowel = /^[aeiou]/i.test(newWord);
    const nextArticle = startsVowel ? 'an' : 'a';
    if (lowerPrev !== nextArticle) {
      tokens[prevIdx].text = prevText[0] === prevText[0].toUpperCase()
        ? nextArticle[0].toUpperCase() + nextArticle.slice(1)
        : nextArticle;
    }
  }

  function positionWordAltPopover(anchorRect) {
    const pop = el.wordAltPopover;
    if (!pop || !anchorRect) return;
    pop.style.left = '0px';
    pop.style.top = '0px';
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    let left = anchorRect.left;
    if (left + popRect.width > vw - margin) {
      left = vw - popRect.width - margin;
    }
    left = Math.max(margin, left);

    let top = anchorRect.bottom + 6;
    if (top + popRect.height > vh - margin && anchorRect.top - popRect.height - 6 >= margin) {
      top = anchorRect.top - popRect.height - 6;
    } else if (top + popRect.height > vh - margin) {
      top = Math.max(margin, vh - popRect.height - margin);
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function closeWordAltPopover() {
    state.wordAltSeq++;
    state.wordAltFocusIdx = -1;
    if (state.activeTokenRef) {
      const prevEl = el.targetParagraphs.querySelector(
        `.word-token[data-p="${state.activeTokenRef.pIdx}"][data-t="${state.activeTokenRef.tIdx}"]`
      );
      if (prevEl) prevEl.classList.remove('selected');
      state.activeTokenRef = null;
    }
    if (el.wordAltPopover) {
      el.wordAltPopover.hidden = true;
    }
  }

  function syncModifiedTargetState(toastMsg = '') {
    state.translatedText = rebuildTextFromTargetModel();
    el.targetEditArea.value = state.translatedText;
    updateTargetControlsState();
    if (state.config.autoCopyResult && state.translatedText.trim()) {
      bridge.writeClipboard(state.translatedText);
    }
    if (toastMsg) {
      showToast(toastMsg);
    }
  }

  function replaceTokenWord(pIdx, tIdx, newWord) {
    const para = state.targetModel[pIdx];
    if (!para || !para.tokens[tIdx]) return;
    const clean = String(newWord || '').trim();
    if (!clean) return;

    const tok = para.tokens[tIdx];
    const finalWord = applyLatinCasing(tok.text, clean);
    tok.text = finalWord;
    tok.modified = tok.text !== tok.originalText;
    adjustPrecedingIndefiniteArticle(para.tokens, tIdx, finalWord);

    const pEl = el.targetParagraphs.querySelector(`.translated-para[data-p="${pIdx}"]`);
    if (pEl) {
      renderParagraphTokens(pEl, pIdx, para.tokens);
    }
    closeWordAltPopover();
    syncModifiedTargetState(`已替换为「${finalWord}」`);
  }

  function replaceTargetSentence(pIdx, sentStartIdx, sentEndIdx, newSentence) {
    const para = state.targetModel[pIdx];
    if (!para) return;
    const clean = String(newSentence || '').trim();
    if (!clean) return;

    const beforeText = para.tokens.slice(0, sentStartIdx).map((t) => t.text).join('');
    const afterText = para.tokens.slice(sentEndIdx + 1).map((t) => t.text).join('');
    const spaceBefore = beforeText && !/\s$/.test(beforeText) && /^[A-Za-z0-9]/.test(clean) ? ' ' : '';
    const spaceAfter = afterText && !/^\s/.test(afterText) && /[A-Za-z0-9.!?]$/.test(clean) ? ' ' : '';
    const nextLine = `${beforeText}${spaceBefore}${clean}${spaceAfter}${afterText}`;

    para.tokens = tokenizeLine(nextLine, state.effectiveTargetLang || state.config.targetLang);
    const pEl = el.targetParagraphs.querySelector(`.translated-para[data-p="${pIdx}"]`);
    if (pEl) {
      renderParagraphTokens(pEl, pIdx, para.tokens);
    }
    closeWordAltPopover();
    syncModifiedTargetState('已切换整句表达');
  }

  function updateWordAltKeyboardFocus(nextIdx) {
    const items = Array.from(
      el.wordAltPopover.querySelectorAll('.word-alt-item, .sentence-alt-item')
    );
    if (items.length === 0) {
      state.wordAltFocusIdx = -1;
      return;
    }
    const clamped = ((nextIdx % items.length) + items.length) % items.length;
    state.wordAltFocusIdx = clamped;
    items.forEach((node, idx) => {
      node.classList.toggle('focused', idx === clamped);
      if (idx === clamped) {
        node.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  /* ========================================================================
     6B. Synchronized Scrolling & Bidirectional Paragraph / Word Highlighting
     ======================================================================== */
  function syncSourceBackdropMetrics() {
    if (!el.sourceHighlightBackdrop || !el.sourceInput) return;
    const cw = el.sourceInput.clientWidth;
    if (cw > 0) {
      el.sourceHighlightBackdrop.style.width = `${cw}px`;
    }
    el.sourceHighlightBackdrop.scrollTop = el.sourceInput.scrollTop;
  }

  function renderSourceBackdrop(highlight = null) {
    state.sourceHighlight = highlight;
    const bd = el.sourceHighlightBackdrop;
    if (!bd) return;
    bd.innerHTML = '';

    const raw = el.sourceInput.value || '';
    if (!raw || !highlight) {
      syncSourceBackdropMetrics();
      return;
    }

    const sStart = Math.max(0, Math.min(raw.length, highlight.sentStart ?? 0));
    const sEnd = Math.max(sStart, Math.min(raw.length, highlight.sentEnd ?? sStart));
    const wStart =
      typeof highlight.wordStart === 'number'
        ? Math.max(0, Math.min(raw.length, highlight.wordStart))
        : -1;
    const wEnd =
      typeof highlight.wordEnd === 'number'
        ? Math.max(wStart, Math.min(raw.length, highlight.wordEnd))
        : -1;

    const appendText = (parent, str) => {
      if (str) parent.appendChild(document.createTextNode(str));
    };

    const appendMark = (parent, cls, str) => {
      if (!str) return null;
      const m = document.createElement('mark');
      m.className = cls;
      m.textContent = str;
      parent.appendChild(m);
      return m;
    };

    if (sEnd > sStart) {
      appendText(bd, raw.slice(0, sStart));
      const sentMark = document.createElement('mark');
      sentMark.className = 'sync-hl-sent';

      if (wEnd > wStart && wStart >= sStart && wEnd <= sEnd) {
        appendText(sentMark, raw.slice(sStart, wStart));
        appendMark(sentMark, 'sync-hl-word', raw.slice(wStart, wEnd));
        appendText(sentMark, raw.slice(wEnd, sEnd));
      } else {
        sentMark.textContent = raw.slice(sStart, sEnd);
      }

      bd.appendChild(sentMark);
      appendText(bd, raw.slice(sEnd));
    } else if (wEnd > wStart) {
      appendText(bd, raw.slice(0, wStart));
      appendMark(bd, 'sync-hl-word', raw.slice(wStart, wEnd));
      appendText(bd, raw.slice(wEnd));
    } else {
      appendText(bd, raw);
    }

    if (raw.endsWith('\n')) {
      bd.appendChild(document.createTextNode('\n'));
    }
    syncSourceBackdropMetrics();
  }

  function clearTargetSyncHighlights() {
    el.targetParagraphs
      .querySelectorAll('.translated-para.sync-para-active')
      .forEach((n) => n.classList.remove('sync-para-active'));
    el.targetParagraphs
      .querySelectorAll('.word-token.sync-hl-sent, .word-token.sync-hl-word')
      .forEach((n) => n.classList.remove('sync-hl-sent', 'sync-hl-word'));
  }

  function clearAllSyncHighlights() {
    state.alignSeq++;
    clearTimeout(state.alignDebounceTimer);
    state.isHoverHighlight = false;
    clearTargetSyncHighlights();
    renderSourceBackdrop(null);
  }

  function getActiveTargetScrollEl() {
    return state.isEditingTarget ? el.targetEditArea : el.targetDisplay;
  }

  function lockScrollOwner(owner, durationMs = 120) {
    state.scrollSyncOwner = owner;
    clearTimeout(state.scrollSyncTimer);
    state.scrollSyncTimer = setTimeout(() => {
      if (state.scrollSyncOwner === owner) {
        state.scrollSyncOwner = null;
      }
    }, durationMs);
  }

  function syncScrollBetween(leaderEl, followerEl, owner) {
    if (!leaderEl || !followerEl) return;
    if (state.scrollSyncOwner && state.scrollSyncOwner !== owner) return;

    const leaderMax = leaderEl.scrollHeight - leaderEl.clientHeight;
    const followerMax = followerEl.scrollHeight - followerEl.clientHeight;
    if (leaderMax <= 0 || followerMax <= 0) return;

    lockScrollOwner(owner, 120);
    const ratio = leaderEl.scrollTop / leaderMax;
    const nextTop = Math.round(ratio * followerMax);
    if (Math.abs(followerEl.scrollTop - nextTop) >= 1) {
      followerEl.scrollTop = nextTop;
    }
  }

  function scrollTargetElementIntoView(node) {
    if (!node || !el.targetDisplay || state.isEditingTarget) return;
    const container = el.targetDisplay;
    const nodeTop = node.offsetTop;
    const nodeBottom = nodeTop + node.offsetHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;

    if (nodeTop < viewTop + 12 || nodeBottom > viewBottom - 12) {
      lockScrollOwner('target', 180);
      container.scrollTop = Math.max(0, nodeTop - container.clientHeight * 0.25);
    }
  }

  function scrollSourceHighlightIntoView() {
    if (!el.sourceHighlightBackdrop || !el.sourceInput) return;
    const markEl = el.sourceHighlightBackdrop.querySelector('mark.sync-hl-word, mark.sync-hl-sent');
    if (!markEl) return;

    const container = el.sourceInput;
    const markTop = markEl.offsetTop;
    const markBottom = markTop + markEl.offsetHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;

    if (markTop < viewTop + 12 || markBottom > viewBottom - 12) {
      lockScrollOwner('source', 180);
      container.scrollTop = Math.max(0, markTop - container.clientHeight * 0.25);
      syncSourceBackdropMetrics();
    }
  }

  function getSourceParagraphRanges(rawText) {
    const lines = String(rawText || '').split('\n');
    const paras = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const len = lines[i].length;
      paras.push({
        index: i,
        start: offset,
        end: offset + len,
        text: lines[i]
      });
      offset += len + 1;
    }
    return paras;
  }

  function splitParagraphIntoSentenceRanges(paraText) {
    const text = String(paraText || '');
    if (!text.trim()) return [];
    const ranges = [];
    const boundaryRe = /[.!?。！？；;]+[\s]*/g;
    let last = 0;
    let m;
    while ((m = boundaryRe.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const chunk = text.slice(last, end);
      const lead = chunk.length - chunk.trimStart().length;
      const trail = chunk.length - chunk.trimEnd().length;
      if (last + lead < end - trail) {
        ranges.push({
          start: last + lead,
          end: end - trail,
          text: text.slice(last + lead, end - trail)
        });
      }
      last = end;
    }
    if (last < text.length) {
      const chunk = text.slice(last);
      const lead = chunk.length - chunk.trimStart().length;
      const trail = chunk.length - chunk.trimEnd().length;
      if (last + lead < text.length - trail) {
        ranges.push({
          start: last + lead,
          end: text.length - trail,
          text: text.slice(last + lead, text.length - trail)
        });
      }
    }
    return ranges;
  }

  function mapSentenceIndex(idx, fromTotal, toTotal) {
    if (toTotal <= 1 || fromTotal <= 1) return 0;
    if (fromTotal === toTotal) return Math.min(toTotal - 1, Math.max(0, idx));
    return Math.min(toTotal - 1, Math.max(0, Math.round((idx / (fromTotal - 1)) * (toTotal - 1))));
  }

  function getTargetSentenceRanges(tokens) {
    const isSentEnd = (tok) => !tok.isWord && /[.!?。！？；;]/.test(tok.text);
    const ranges = [];
    let startIdx = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (isSentEnd(tokens[i])) {
        while (startIdx < i && !tokens[startIdx].isWord && !tokens[startIdx].text.trim()) {
          startIdx++;
        }
        if (startIdx <= i) {
          ranges.push({ startIdx, endIdx: i });
        }
        startIdx = i + 1;
      }
    }
    if (startIdx < tokens.length) {
      while (startIdx < tokens.length && !tokens[startIdx].isWord && !tokens[startIdx].text.trim()) {
        startIdx++;
      }
      if (startIdx < tokens.length) {
        ranges.push({ startIdx, endIdx: tokens.length - 1 });
      }
    }
    return ranges;
  }

  function extractWordAtSourceOffset(paraText, relOffset, srcLang) {
    if (!paraText || relOffset < 0 || relOffset > paraText.length) return null;

    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        const segmenter = new Intl.Segmenter(toBcp47(srcLang || 'EN'), { granularity: 'word' });
        const segs = Array.from(segmenter.segment(paraText));
        for (const seg of segs) {
          if (!seg.isWordLike) continue;
          const start = seg.index;
          const end = start + seg.segment.length;
          if (relOffset >= start && relOffset <= end) {
            return { text: seg.segment, start, end };
          }
        }
      } catch (_) {}
    }

    const tokenRe = /[A-Za-z0-9'-]+|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
    let m;
    while ((m = tokenRe.exec(paraText)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (relOffset >= start && relOffset <= end) {
        return { text: m[0], start, end };
      }
    }
    return null;
  }

  function getSourceStructureAtOffset(rawSource, selStart, selEnd, srcLang) {
    const paras = getSourceParagraphRanges(rawSource);
    const para = paras.find((p) => selStart >= p.start && selStart <= p.end) || paras[paras.length - 1];
    if (!para || !para.text.trim()) return null;

    const relStart = Math.max(0, Math.min(para.text.length, selStart - para.start));
    const sentRanges = splitParagraphIntoSentenceRanges(para.text);
    let sentIdx = sentRanges.findIndex((r) => relStart >= r.start && relStart <= r.end);
    if (sentIdx < 0 && sentRanges.length > 0) {
      sentIdx = sentRanges.findIndex((r) => relStart < r.start);
      if (sentIdx < 0) sentIdx = sentRanges.length - 1;
    }

    const activeSent = sentRanges[sentIdx] || { start: 0, end: para.text.length };
    let wordStart = -1;
    let wordEnd = -1;
    let wordText = '';

    if (selEnd > selStart && selEnd - selStart <= 40) {
      const rawSel = rawSource.slice(selStart, selEnd);
      const lead = rawSel.length - rawSel.trimStart().length;
      const trail = rawSel.length - rawSel.trimEnd().length;
      const trimmed = rawSel.trim();
      if (trimmed && !trimmed.includes('\n')) {
        wordText = trimmed;
        wordStart = selStart + lead;
        wordEnd = selEnd - trail;
      }
    } else {
      const foundWord = extractWordAtSourceOffset(para.text, relStart, srcLang);
      if (foundWord) {
        wordText = foundWord.text;
        wordStart = para.start + foundWord.start;
        wordEnd = para.start + foundWord.end;
      }
    }

    return {
      pIdx: para.index,
      paraStart: para.start,
      paraEnd: para.end,
      sentIdx: Math.max(0, sentIdx),
      totalSentences: Math.max(1, sentRanges.length),
      sentStart: para.start + activeSent.start,
      sentEnd: para.start + activeSent.end,
      wordText,
      wordStart,
      wordEnd
    };
  }

  function findMatchingTokenIndices(tokens, candidates, prefStart, prefEnd) {
    if (!Array.isArray(tokens) || !Array.isArray(candidates) || candidates.length === 0) return [];

    const searchRange = (rStart, rEnd) => {
      const start = Math.max(0, rStart);
      const end = Math.min(tokens.length - 1, rEnd);

      // Pass 1: exact token or multi-word sequence match
      for (const cand of candidates) {
        const clean = String(cand || '').trim();
        if (!clean) continue;
        const lowerCand = clean.toLowerCase();
        const words = clean.split(/\s+/).filter(Boolean);

        for (let i = start; i <= end; i++) {
          if (!tokens[i].isWord) continue;
          if (tokens[i].text.toLowerCase() === lowerCand) {
            return [i];
          }
          if (words.length > 1 && tokens[i].text.toLowerCase() === words[0].toLowerCase()) {
            const matched = [i];
            let wi = 1;
            for (let j = i + 1; j <= end && wi < words.length; j++) {
              if (!tokens[j].isWord) continue;
              if (tokens[j].text.toLowerCase() === words[wi].toLowerCase()) {
                matched.push(j);
                wi++;
              } else {
                break;
              }
            }
            if (wi === words.length) return matched;
          }
        }
      }

      // Pass 2: CJK substring or Latin 4+ char prefix stem match
      for (const cand of candidates) {
        const clean = String(cand || '').trim();
        if (!clean) continue;
        const lowerCand = clean.toLowerCase();
        const isLatin = /^[A-Za-z0-9'-]+$/.test(clean);

        for (let i = start; i <= end; i++) {
          if (!tokens[i].isWord) continue;
          const tokLower = tokens[i].text.toLowerCase();
          if (isLatin && /^[A-Za-z0-9'-]+$/.test(tokLower)) {
            if (tokLower.length >= 4 && lowerCand.length >= 4) {
              const pLen = Math.min(tokLower.length, lowerCand.length);
              let common = 0;
              while (common < pLen && tokLower[common] === lowerCand[common]) common++;
              if (common >= 4 && common >= Math.floor(pLen * 0.7)) {
                return [i];
              }
            }
          } else if (!isLatin) {
            if (
              (lowerCand.length >= 2 && (tokLower.includes(lowerCand) || lowerCand.includes(tokLower))) ||
              (lowerCand.length === 1 && tokLower.includes(lowerCand))
            ) {
              return [i];
            }
          }
        }
      }
      return [];
    };

    if (typeof prefStart === 'number' && typeof prefEnd === 'number' && prefEnd >= prefStart) {
      const inSent = searchRange(prefStart, prefEnd);
      if (inSent.length > 0) return inSent;
    }
    return searchRange(0, tokens.length - 1);
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function findWordRangeInSourceSlice(rawSource, sliceStart, sliceEnd, candidates) {
    const slice = rawSource.slice(sliceStart, sliceEnd);
    if (!slice || !Array.isArray(candidates)) return null;
    const lowerSlice = slice.toLowerCase();

    for (const cand of candidates) {
      const clean = String(cand || '').trim();
      if (!clean) continue;
      if (/^[A-Za-z'-]+$/.test(clean)) {
        const re = new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'i');
        const m = re.exec(slice);
        if (m) {
          return { start: sliceStart + m.index, end: sliceStart + m.index + m[0].length };
        }
      } else {
        const idx = lowerSlice.indexOf(clean.toLowerCase());
        if (idx >= 0) {
          return { start: sliceStart + idx, end: sliceStart + idx + clean.length };
        }
      }
    }

    // Stem fallback for Latin tokens in slice
    const latinMatches = Array.from(slice.matchAll(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g));
    for (const cand of candidates) {
      const words = String(cand || '').trim().split(/\s+/).filter((w) => /^[A-Za-z]{4,}$/.test(w));
      for (const cw of words) {
        const cwLow = cw.toLowerCase();
        for (const lm of latinMatches) {
          const tok = lm[0];
          const tokLow = tok.toLowerCase();
          if (tokLow.length < 4) continue;
          const minLen = Math.min(cwLow.length, tokLow.length);
          let c = 0;
          while (c < minLen && cwLow[c] === tokLow[c]) c++;
          if (c >= 4 && c >= Math.floor(minLen * 0.68)) {
            return { start: sliceStart + lm.index, end: sliceStart + lm.index + tok.length };
          }
        }
      }
    }
    return null;
  }

  function applyTargetHighlights(pIdx, sentRange, wordTokenIndices = [], shouldScroll = false) {
    clearTargetSyncHighlights();
    const pEl = el.targetParagraphs.querySelector(`.translated-para[data-p="${pIdx}"]`);
    if (!pEl) return;

    pEl.classList.add('sync-para-active');
    if (sentRange && sentRange.endIdx >= sentRange.startIdx) {
      for (let i = sentRange.startIdx; i <= sentRange.endIdx; i++) {
        const tokEl = pEl.querySelector(`.word-token[data-t="${i}"]`);
        if (tokEl) tokEl.classList.add('sync-hl-sent');
      }
    }
    for (const tIdx of wordTokenIndices) {
      const tokEl = pEl.querySelector(`.word-token[data-t="${tIdx}"]`);
      if (tokEl) tokEl.classList.add('sync-hl-word');
    }

    if (shouldScroll) {
      const focusNode =
        (wordTokenIndices.length > 0 && pEl.querySelector(`.word-token[data-t="${wordTokenIndices[0]}"]`)) ||
        pEl;
      scrollTargetElementIntoView(focusNode);
    }
  }

  function highlightSourceByTargetLocation(pIdx, sentIdx, totalTargetSents, wordCandidates = [], shouldScroll = false) {
    const raw = el.sourceInput.value || '';
    if (!raw.trim()) return null;

    const paras = getSourceParagraphRanges(raw);
    const para = paras[pIdx] || paras.find((p) => p.text.trim()) || null;
    if (!para || !para.text.trim()) return null;

    const sentRanges = splitParagraphIntoSentenceRanges(para.text);
    const mappedIdx = mapSentenceIndex(sentIdx, totalTargetSents, Math.max(1, sentRanges.length));
    const activeSent = sentRanges[mappedIdx] || { start: 0, end: para.text.length };

    const sentStart = para.start + activeSent.start;
    const sentEnd = para.start + activeSent.end;

    let wordRange = findWordRangeInSourceSlice(raw, sentStart, sentEnd, wordCandidates);
    if (!wordRange && wordCandidates.length > 0) {
      wordRange = findWordRangeInSourceSlice(raw, para.start, para.end, wordCandidates);
    }

    const hl = {
      sentStart,
      sentEnd,
      wordStart: wordRange ? wordRange.start : undefined,
      wordEnd: wordRange ? wordRange.end : undefined
    };
    renderSourceBackdrop(hl);
    if (shouldScroll) {
      scrollSourceHighlightIntoView();
    }
    return hl;
  }

  function handleSourceSelectionSync() {
    if (state.isEditingTarget) return;
    const raw = el.sourceInput.value || '';
    if (!raw.trim() || !state.translatedText.trim() || state.targetModel.length === 0) {
      clearAllSyncHighlights();
      return;
    }

    const srcLang = state.detectedSourceLang || state.effectiveSourceLang || state.config.sourceLang || 'AUTO';
    const selStart = el.sourceInput.selectionStart ?? 0;
    const selEnd = el.sourceInput.selectionEnd ?? selStart;
    const info = getSourceStructureAtOffset(raw, selStart, selEnd, srcLang);
    if (!info) {
      clearAllSyncHighlights();
      return;
    }

    state.isHoverHighlight = false;
    renderSourceBackdrop({
      sentStart: info.sentStart,
      sentEnd: info.sentEnd,
      wordStart: info.wordStart >= 0 ? info.wordStart : undefined,
      wordEnd: info.wordEnd >= 0 ? info.wordEnd : undefined
    });

    const targetPara = state.targetModel[info.pIdx];
    if (!targetPara || targetPara.isSpacer || targetPara.tokens.length === 0) {
      clearTargetSyncHighlights();
      return;
    }

    const tgtSents = getTargetSentenceRanges(targetPara.tokens);
    const mappedTgtSentIdx = mapSentenceIndex(info.sentIdx, info.totalSentences, Math.max(1, tgtSents.length));
    const activeTgtSent = tgtSents[mappedTgtSentIdx] || {
      startIdx: 0,
      endIdx: targetPara.tokens.length - 1
    };

    const directMatches = info.wordText
      ? findMatchingTokenIndices(
          targetPara.tokens,
          [info.wordText],
          activeTgtSent.startIdx,
          activeTgtSent.endIdx
        )
      : [];

    applyTargetHighlights(info.pIdx, activeTgtSent, directMatches, true);

    state.alignSeq++;
    clearTimeout(state.alignDebounceTimer);
    if (directMatches.length > 0 || !info.wordText || info.wordText.length > 40) {
      return;
    }

    const seq = state.alignSeq;
    const targetLang = state.effectiveTargetLang || state.config.targetLang;
    state.alignDebounceTimer = setTimeout(async () => {
      if (seq !== state.alignSeq || typeof bridge.alignWord !== 'function') return;
      try {
        const res = await bridge.alignWord({
          word: info.wordText,
          sourceLang: srcLang,
          targetLang
        });
        if (seq !== state.alignSeq) return;
        const cands = res && res.ok && res.data && Array.isArray(res.data.candidates)
          ? res.data.candidates
          : [];
        if (cands.length === 0) return;
        const matched = findMatchingTokenIndices(
          targetPara.tokens,
          cands,
          activeTgtSent.startIdx,
          activeTgtSent.endIdx
        );
        if (matched.length > 0) {
          applyTargetHighlights(info.pIdx, activeTgtSent, matched, false);
        }
      } catch (_) {}
    }, 150);
  }

  async function openWordAlternatives(tokenEl) {
    const pIdx = Number(tokenEl.dataset.p);
    const tIdx = Number(tokenEl.dataset.t);
    const para = state.targetModel[pIdx];
    if (!para || !para.tokens[tIdx]) return;
    const tok = para.tokens[tIdx];

    if (
      !el.wordAltPopover.hidden &&
      state.activeTokenRef &&
      state.activeTokenRef.pIdx === pIdx &&
      state.activeTokenRef.tIdx === tIdx
    ) {
      closeWordAltPopover();
      return;
    }

    closeWordAltPopover();
    state.activeTokenRef = { pIdx, tIdx };
    state.isHoverHighlight = false;
    tokenEl.classList.add('selected');

    const { prevWord, nextWord } = getNeighborWords(para.tokens, tIdx);
    const sentInfo = findSentenceRangeInTokens(para.tokens, tIdx);
    const alignedSrc = alignSourceContext(el.sourceInput.value, pIdx, sentInfo);

    // Immediately highlight target paragraph/sentence and matching source paragraph/sentence
    applyTargetHighlights(pIdx, sentInfo, [tIdx], false);
    const directSourceCandidates = [tok.text];
    highlightSourceByTargetLocation(
      pIdx,
      sentInfo.sentIndex,
      sentInfo.totalSentences,
      directSourceCandidates,
      true
    );

    el.wordAltTitle.textContent = tok.text;
    el.wordAltSourceHint.hidden = true;
    el.wordAltSourceHint.textContent = '';
    el.btnWordAltRestore.hidden = !tok.modified;
    el.btnWordAltRestore.onclick = () => replaceTokenWord(pIdx, tIdx, tok.originalText);

    el.wordAltLoading.hidden = false;
    el.wordAltEmpty.hidden = true;
    el.wordAltList.innerHTML = '';
    el.sentenceAltSection.hidden = true;
    el.sentenceAltList.innerHTML = '';
    el.inputCustomWordAlt.value = '';
    el.wordAltPopover.hidden = false;
    positionWordAltPopover(tokenEl.getBoundingClientRect());

    const seq = ++state.wordAltSeq;
    let res = null;
    try {
      res = await bridge.getAlternatives({
        word: tok.text,
        prevWord,
        nextWord,
        targetSentence: sentInfo.text,
        sourceText: alignedSrc,
        sourceLang: state.detectedSourceLang || state.config.sourceLang,
        targetLang: state.effectiveTargetLang || state.config.targetLang
      });
    } catch (_) {
      res = null;
    }

    if (seq !== state.wordAltSeq || el.wordAltPopover.hidden) return;
    el.wordAltLoading.hidden = true;

    const payload = res && res.ok && res.data ? res.data : null;
    const wordAlts = payload && Array.isArray(payload.alternatives) ? payload.alternatives : [];
    const sentAlts =
      payload && Array.isArray(payload.sentenceAlternatives) ? payload.sentenceAlternatives : [];

    if (payload && payload.alignedSource) {
      el.wordAltSourceHint.textContent = `← ${payload.alignedSource}`;
      el.wordAltSourceHint.hidden = false;
      highlightSourceByTargetLocation(
        pIdx,
        sentInfo.sentIndex,
        sentInfo.totalSentences,
        [payload.alignedSource, tok.text],
        false
      );
    }

    if (wordAlts.length === 0) {
      el.wordAltEmpty.hidden = false;
    } else {
      for (const alt of wordAlts) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'word-alt-item';
        btn.setAttribute('role', 'option');

        const main = document.createElement('span');
        main.className = 'word-alt-item-main';

        const wordSpan = document.createElement('span');
        wordSpan.className = 'word-alt-word';
        wordSpan.textContent = alt.text;
        main.appendChild(wordSpan);

        if (alt.hint) {
          const hintSpan = document.createElement('span');
          hintSpan.className = 'word-alt-hint';
          hintSpan.textContent = alt.hint;
          main.appendChild(hintSpan);
        }

        btn.appendChild(main);

        if (alt.pos) {
          const posSpan = document.createElement('span');
          posSpan.className = 'word-alt-pos';
          posSpan.textContent = alt.pos;
          btn.appendChild(posSpan);
        }

        btn.addEventListener('click', () => replaceTokenWord(pIdx, tIdx, alt.text));
        el.wordAltList.appendChild(btn);
      }
    }

    if (sentAlts.length > 0 && sentInfo.text) {
      el.sentenceAltSection.hidden = false;
      for (const sent of sentAlts) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sentence-alt-item';
        btn.textContent = sent;
        btn.addEventListener('click', () =>
          replaceTargetSentence(pIdx, sentInfo.startIdx, sentInfo.endIdx, sent)
        );
        el.sentenceAltList.appendChild(btn);
      }
    }

    positionWordAltPopover(tokenEl.getBoundingClientRect());
    if (wordAlts.length > 0) {
      updateWordAltKeyboardFocus(0);
    }
  }

  function updateTargetControlsState() {
    const hasResult = Boolean(state.translatedText && state.translatedText.trim());
    el.btnCopyTarget.disabled = !hasResult;
    el.btnSpeakTarget.disabled = !hasResult;
    el.btnToggleEditTarget.disabled = !hasResult;
  }

  function setTargetEditMode(editing) {
    closeWordAltPopover();
    clearAllSyncHighlights();
    state.isEditingTarget = Boolean(editing);
    el.btnToggleEditTarget.classList.toggle('active', state.isEditingTarget);
    if (state.isEditingTarget) {
      el.targetEditArea.value = state.translatedText;
      el.targetDisplay.hidden = true;
      el.targetEditArea.hidden = false;
      el.targetEditArea.focus();
    } else {
      state.translatedText = el.targetEditArea.value;
      renderTargetParagraphs(state.translatedText);
      el.targetEditArea.hidden = true;
      el.targetDisplay.hidden = false;
    }
  }

  async function performTranslation() {
    clearTimeout(state.debounceTimer);
    closeWordAltPopover();
    clearAllSyncHighlights();
    const rawText = el.sourceInput.value;

    if (!rawText.trim()) {
      state.translatedText = '';
      state.detectedSourceLang = '';
      state.effectiveSourceLang = state.config.sourceLang || 'AUTO';
      state.effectiveTargetLang = state.config.targetLang || 'ZH-HANS';
      state.lastTranslatedKey = '';
      el.targetErrorBox.hidden = true;
      el.translatingLoader.hidden = true;
      el.translateMetaStat.textContent = '';
      if (el.wordClickHint) el.wordClickHint.hidden = true;
      el.autoFlipBadge.hidden = true;
      if (state.isEditingTarget) setTargetEditMode(false);
      renderTargetParagraphs('');
      updateTargetControlsState();
      renderLanguageBar();
      return;
    }

    if (!state.config.apiKey) {
      el.targetErrorBox.hidden = false;
      el.targetErrorText.textContent = '尚未配置 DeepL API 密钥。请点击顶部状态栏填入你的密钥后再翻译。';
      return;
    }

    const seq = ++state.requestSeq;
    const {
      sourceLang: effectiveSource,
      targetLang: effectiveTarget,
      flipped
    } = resolveEffectiveTranslationPair(rawText);
    state.effectiveSourceLang = effectiveSource;
    state.effectiveTargetLang = effectiveTarget;

    if (flipped) {
      el.autoFlipBadge.textContent = `自动互译 → ${getLangLabel(effectiveTarget)}`;
      el.autoFlipBadge.hidden = false;
    } else {
      el.autoFlipBadge.hidden = true;
    }
    updateFormalityVisibility();

    const targetEntry = state.targetLangs.find((l) => l.language === effectiveTarget);
    const effectiveFormality =
      targetEntry && targetEntry.supports_formality ? state.config.formality : 'default';

    el.targetErrorBox.hidden = true;
    el.translatingLoader.hidden = false;
    if (state.isEditingTarget) {
      setTargetEditMode(false);
    }

    const res = await bridge.translate({
      text: rawText,
      sourceLang: effectiveSource,
      targetLang: effectiveTarget,
      formality: effectiveFormality,
      preserveFormatting: state.config.preserveFormatting
    });

    if (seq !== state.requestSeq) return;
    el.translatingLoader.hidden = true;

    if (!res || !res.ok) {
      el.targetErrorBox.hidden = false;
      el.targetErrorText.textContent = (res && res.error) || '翻译请求失败，请检查网络连接或 API 密钥。';
      return;
    }

    const { text, detectedSourceLang, elapsedMs, history } = res.data;
    state.translatedText = text || '';
    state.detectedSourceLang = detectedSourceLang || '';
    state.lastTranslatedKey = `${rawText.trim()}|${effectiveSource}|${effectiveTarget}|${effectiveFormality}`;
    if (Array.isArray(history)) {
      state.config.history = history;
      updateHistoryBadge();
    }

    renderTargetParagraphs(state.translatedText);
    updateTargetControlsState();
    renderLanguageBar();

    const srcCode = state.detectedSourceLang || state.config.sourceLang;
    el.translateMetaStat.textContent = `${srcCode} → ${effectiveTarget} · ${elapsedMs}ms`;
    if (el.wordClickHint) {
      el.wordClickHint.hidden = !Boolean(state.translatedText && state.translatedText.trim());
    }

    if (state.config.autoCopyResult && state.translatedText.trim()) {
      await bridge.writeClipboard(state.translatedText);
      showToast('已自动复制译文到剪贴板');
    }

    // Refresh usage silently in background (throttled to at most once every 30s)
    refreshQuotaSilently(false);
  }

  function onSourceTextChanged(scheduleAutoTranslate = true) {
    const val = el.sourceInput.value;
    const hasText = Boolean(val.trim());
    el.btnClearSource.hidden = !val.length;
    el.btnCleanNewlines.disabled = !hasText;
    el.btnSpeakSource.disabled = !hasText;
    el.sourceCharCount.textContent = formatCharStats(val);
    updateAdaptiveFontSize(val);

    clearTimeout(state.debounceTimer);
    clearAllSyncHighlights();
    if (!hasText) {
      performTranslation();
      return;
    }

    if (scheduleAutoTranslate && state.config.autoTranslate) {
      state.debounceTimer = setTimeout(() => {
        performTranslation();
      }, Number(state.config.debounceMs) || 550);
    }
  }

  /* ========================================================================
     7. API Key Status, Quota & Settings Modal
     ======================================================================== */
  function updateApiStatusPill() {
    const hasKey = Boolean(state.config.apiKey && state.config.apiKey.trim());
    el.missingKeyBanner.hidden = hasKey;

    if (!hasKey) {
      el.apiStatusPill.className = 'api-pill unconfigured';
      el.apiStatusText.textContent = '未配置 API 密钥 · 点击填写';
      el.apiStatusPill.title = '未配置 API 密钥 · 点击配置 DeepL API 密钥';
      return;
    }

    el.apiStatusPill.className = 'api-pill configured';
    if (state.usage && state.usage.characterLimit > 0) {
      const pct = Math.min(
        100,
        ((state.usage.characterCount / state.usage.characterLimit) * 100).toFixed(1)
      );
      const planLabel = state.usage.planType === 'FREE' ? 'Free' : 'Pro';
      const label = `${planLabel} · 已用 ${pct}% (${state.usage.characterCount.toLocaleString()} / ${state.usage.characterLimit.toLocaleString()})`;
      el.apiStatusText.textContent = label;
      el.apiStatusPill.title = label;
    } else {
      const isFree = state.config.apiKey.trim().endsWith(':fx');
      const label = isFree ? 'API Free 已配置' : 'API Pro 已配置';
      el.apiStatusText.textContent = label;
      el.apiStatusPill.title = label;
    }
  }

  async function refreshQuotaSilently(force = false) {
    if (!state.config.apiKey) return;
    const now = Date.now();
    if (!force && now - state.lastQuotaRefreshAt < 30000) return;
    state.lastQuotaRefreshAt = now;
    const res = await bridge.getUsage({});
    if (res && res.ok && res.data) {
      state.usage = res.data;
      updateApiStatusPill();
    }
  }

  async function refreshSupportedLanguages() {
    if (!state.config.apiKey) return;
    const res = await bridge.getLanguages({});
    if (res && res.ok && res.data) {
      if (Array.isArray(res.data.source) && res.data.source.length > 0) {
        state.sourceLangs = [
          { language: 'AUTO', name: 'Auto Detect' },
          ...res.data.source
        ];
      }
      if (Array.isArray(res.data.target) && res.data.target.length > 0) {
        state.targetLangs = res.data.target;
      }
      renderLanguageBar();
    }
  }

  function updateModalPlanBadge() {
    const rawKey = el.inputApiKey.value.trim();
    const customEp = el.inputCustomEndpoint.value.trim();
    if (!rawKey) {
      el.detectedPlanBadge.textContent = '等待输入密钥';
      return;
    }
    if (customEp) {
      el.detectedPlanBadge.textContent = '自定义节点';
    } else if (rawKey.endsWith(':fx')) {
      el.detectedPlanBadge.textContent = '自动识别：DeepL API Free (api-free.deepl.com)';
    } else {
      el.detectedPlanBadge.textContent = '自动识别：DeepL API Pro (api.deepl.com)';
    }
  }

  function renderQuotaBox(usage) {
    if (!usage || !usage.characterLimit) {
      el.quotaBox.hidden = true;
      return;
    }
    el.quotaBox.hidden = false;
    const ratio = Math.min(100, (usage.characterCount / usage.characterLimit) * 100);
    const remaining = Math.max(0, usage.characterLimit - usage.characterCount);
    el.quotaSummaryText.textContent = `密钥验证成功（剩余 ${remaining.toLocaleString()} 字符可用）`;
    el.quotaNumbersText.textContent = `${usage.characterCount.toLocaleString()} / ${usage.characterLimit.toLocaleString()} (${ratio.toFixed(1)}%)`;
    el.quotaBarFill.style.width = `${ratio}%`;
  }

  function openSettingsModal(focusKeyInput = false) {
    el.inputApiKey.value = state.config.apiKey || '';
    el.inputApiKey.type = 'password';
    el.btnToggleKeyVisibility.textContent = '显示';
    el.inputCustomEndpoint.value = state.config.customEndpoint || '';
    if (el.selectLayoutMode) {
      el.selectLayoutMode.value =
        state.config.layoutMode === 'vertical' ? 'vertical' : 'horizontal';
    }
    el.chkAutoTranslate.checked = Boolean(state.config.autoTranslate);
    el.chkSmartAutoFlip.checked = Boolean(state.config.smartAutoFlip);
    el.chkAutoCopyResult.checked = Boolean(state.config.autoCopyResult);
    el.chkCleanPdfNewlines.checked = Boolean(state.config.cleanPdfNewlinesOnPaste);
    if (el.chkEnableCtrlCC) {
      el.chkEnableCtrlCC.checked = state.config.enableCtrlCC !== false;
    }
    if (el.selectCtrlCCInterval) {
      const iv = String(state.config.ctrlCCIntervalMs || 450);
      el.selectCtrlCCInterval.value = ['350', '450', '600', '800'].includes(iv) ? iv : '450';
    }
    el.inputShortcutClipboard.value = state.config.shortcutTranslateClipboard || 'Alt+D';
    el.inputShortcutToggle.value = state.config.shortcutToggleWindow || 'Alt+Shift+D';
    el.chkCloseToTray.checked = Boolean(state.config.closeToTray);
    el.settingsFeedback.textContent = '';

    updateModalPlanBadge();
    if (state.usage && state.config.apiKey) {
      renderQuotaBox(state.usage);
    } else {
      el.quotaBox.hidden = true;
    }

    el.settingsModalBackdrop.hidden = false;
    if (focusKeyInput || !state.config.apiKey) {
      setTimeout(() => el.inputApiKey.focus(), 30);
    }
  }

  function closeSettingsModal() {
    el.settingsModalBackdrop.hidden = true;
  }

  async function testApiKeyInModal() {
    const candidateKey = el.inputApiKey.value.trim();
    const candidateEndpoint = el.inputCustomEndpoint.value.trim();
    if (!candidateKey) {
      el.settingsFeedback.style.color = 'var(--status-err)';
      el.settingsFeedback.textContent = '请先粘贴 DeepL API 密钥。';
      el.inputApiKey.focus();
      return;
    }

    el.btnTestApiKey.disabled = true;
    el.btnTestApiKey.textContent = '连接验证中…';
    el.settingsFeedback.style.color = 'var(--text-muted)';
    el.settingsFeedback.textContent = '正在向 DeepL 服务器查询密钥状态与本月额度…';

    const res = await bridge.getUsage({
      apiKey: candidateKey,
      customEndpoint: candidateEndpoint
    });

    el.btnTestApiKey.disabled = false;
    el.btnTestApiKey.textContent = '测试并查额度';

    if (!res || !res.ok) {
      el.quotaBox.hidden = true;
      el.settingsFeedback.style.color = 'var(--status-err)';
      el.settingsFeedback.textContent = (res && res.error) || '密钥验证失败，请检查密钥内容。';
      return;
    }

    renderQuotaBox(res.data);
    el.settingsFeedback.style.color = 'var(--status-ok)';
    el.settingsFeedback.textContent = 'API 密钥有效，点击「保存设置」即可生效。';
  }

  async function saveSettingsFromModal() {
    const chosenLayout =
      el.selectLayoutMode && el.selectLayoutMode.value === 'vertical'
        ? 'vertical'
        : 'horizontal';

    const patch = {
      apiKey: el.inputApiKey.value.trim(),
      customEndpoint: el.inputCustomEndpoint.value.trim(),
      layoutMode: chosenLayout,
      autoTranslate: el.chkAutoTranslate.checked,
      smartAutoFlip: el.chkSmartAutoFlip.checked,
      autoCopyResult: el.chkAutoCopyResult.checked,
      cleanPdfNewlinesOnPaste: el.chkCleanPdfNewlines.checked,
      enableCtrlCC: el.chkEnableCtrlCC ? el.chkEnableCtrlCC.checked : true,
      ctrlCCIntervalMs: el.selectCtrlCCInterval ? Number(el.selectCtrlCCInterval.value) || 450 : 450,
      shortcutTranslateClipboard: el.inputShortcutClipboard.value.trim(),
      shortcutToggleWindow: el.inputShortcutToggle.value.trim(),
      closeToTray: el.chkCloseToTray.checked
    };

    const res = await bridge.saveConfig(patch);
    if (res && res.ok && res.data) {
      state.config = res.data;
    } else {
      Object.assign(state.config, patch);
    }

    applyLayout(state.config.layoutMode);

    if (!state.config.apiKey) {
      state.usage = null;
    }

    updateApiStatusPill();
    closeSettingsModal();
    showToast('设置已保存');

    if (state.config.apiKey) {
      await Promise.all([refreshQuotaSilently(true), refreshSupportedLanguages()]);
      if (el.sourceInput.value.trim()) {
        performTranslation();
      }
    }
  }

  /* ========================================================================
     8. History Drawer
     ======================================================================== */
  function updateHistoryBadge() {
    const count = Array.isArray(state.config.history) ? state.config.history.length : 0;
    el.historyCountBadge.hidden = count === 0;
    el.historyCountBadge.textContent = String(count);
  }

  function renderHistoryDrawer() {
    const items = Array.isArray(state.config.history) ? state.config.history : [];
    const filtered = state.historyStarredOnly ? items.filter((i) => i.starred) : items;

    el.btnFilterAllHistory.classList.toggle('active', !state.historyStarredOnly);
    el.btnFilterStarredHistory.classList.toggle('active', state.historyStarredOnly);

    el.historyList.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = state.historyStarredOnly
        ? '暂无收藏的词条或段落'
        : '暂无翻译历史记录';
      el.historyList.appendChild(empty);
      return;
    }

    for (const item of filtered) {
      const card = document.createElement('div');
      card.className = 'history-card';

      const top = document.createElement('div');
      top.className = 'history-card-top';

      const langInfo = document.createElement('span');
      const srcLabel = getLangLabel(item.detectedSourceLang || item.sourceLang || 'AUTO');
      const tgtLabel = getLangLabel(item.targetLang || 'ZH-HANS');
      langInfo.textContent = `${srcLabel} → ${tgtLabel}`;

      const actions = document.createElement('div');
      actions.className = 'history-card-actions';

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = `icon-mini-btn${item.starred ? ' starred' : ''}`;
      starBtn.title = item.starred ? '取消收藏' : '收藏词条';
      starBtn.textContent = item.starred ? '★' : '☆';
      starBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const res = await bridge.toggleStarHistory(item.id);
        if (res && res.ok) {
          state.config.history = res.data;
          renderHistoryDrawer();
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-mini-btn';
      delBtn.title = '删除此条记录';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const res = await bridge.deleteHistoryItem(item.id);
        if (res && res.ok) {
          state.config.history = res.data;
          updateHistoryBadge();
          renderHistoryDrawer();
        }
      });

      actions.appendChild(starBtn);
      actions.appendChild(delBtn);
      top.appendChild(langInfo);
      top.appendChild(actions);

      const srcDiv = document.createElement('div');
      srcDiv.className = 'history-src';
      srcDiv.textContent = item.sourceText;

      const tgtDiv = document.createElement('div');
      tgtDiv.className = 'history-tgt';
      tgtDiv.textContent = item.translatedText;

      card.appendChild(top);
      card.appendChild(srcDiv);
      card.appendChild(tgtDiv);

      card.addEventListener('click', () => {
        el.sourceInput.value = item.sourceText;
        state.translatedText = item.translatedText;
        state.detectedSourceLang = item.detectedSourceLang || '';
        state.effectiveTargetLang = item.targetLang || state.config.targetLang;
        onSourceTextChanged(false);
        renderTargetParagraphs(state.translatedText);
        updateTargetControlsState();
        renderLanguageBar();
        if (el.wordClickHint) {
          el.wordClickHint.hidden = !Boolean(state.translatedText && state.translatedText.trim());
        }
        el.historyDrawerBackdrop.hidden = true;
      });

      el.historyList.appendChild(card);
    }
  }

  /* ========================================================================
     9. Speech Synthesis (TTS)
     ======================================================================== */
  function speakText(text, langCode) {
    if (!('speechSynthesis' in window) || !text.trim()) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const upper = String(langCode || '').toUpperCase();
    if (upper.startsWith('ZH')) utter.lang = upper === 'ZH-HANT' ? 'zh-TW' : 'zh-CN';
    else if (upper === 'EN-GB') utter.lang = 'en-GB';
    else if (upper.startsWith('EN')) utter.lang = 'en-US';
    else if (upper === 'JA') utter.lang = 'ja-JP';
    else if (upper === 'KO') utter.lang = 'ko-KR';
    else if (upper.startsWith('DE')) utter.lang = 'de-DE';
    else if (upper.startsWith('FR')) utter.lang = 'fr-FR';
    else if (upper.startsWith('ES')) utter.lang = 'es-ES';
    else if (upper === 'RU') utter.lang = 'ru-RU';
    window.speechSynthesis.speak(utter);
  }

  /* ========================================================================
     10. Event Listeners & Initialization
     ======================================================================== */
  function bindEvents() {
    // Source Editor Input, Paste, Scroll Sync & Selection Highlighting
    el.sourceInput.addEventListener('input', () => onSourceTextChanged(true));
    el.sourceInput.addEventListener('scroll', () => {
      syncSourceBackdropMetrics();
      if (!el.wordAltPopover.hidden) closeWordAltPopover();
      syncScrollBetween(el.sourceInput, getActiveTargetScrollEl(), 'source');
    });
    el.sourceInput.addEventListener('mouseup', () => {
      setTimeout(() => handleSourceSelectionSync(), 0);
    });
    el.sourceInput.addEventListener('keyup', (e) => {
      const navKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
      if (navKeys.includes(e.key)) {
        handleSourceSelectionSync();
      }
    });
    el.sourceInput.addEventListener('paste', (e) => {
      if (!state.config.cleanPdfNewlinesOnPaste) return;
      const pasted = (e.clipboardData || window.clipboardData).getData('text');
      if (pasted && pasted.includes('\n')) {
        e.preventDefault();
        const cleaned = cleanBrokenLines(pasted);
        const start = el.sourceInput.selectionStart;
        const end = el.sourceInput.selectionEnd;
        const current = el.sourceInput.value;
        el.sourceInput.value = current.slice(0, start) + cleaned + current.slice(end);
        el.sourceInput.selectionStart = el.sourceInput.selectionEnd = start + cleaned.length;
        onSourceTextChanged(true);
      }
    });

    el.btnClearSource.addEventListener('click', () => {
      el.sourceInput.value = '';
      onSourceTextChanged(false);
      el.sourceInput.focus();
    });

    el.btnPasteTranslate.addEventListener('click', async () => {
      try {
        const clip = await bridge.readClipboard();
        if (!clip || !clip.trim()) {
          showToast('剪贴板为空');
          return;
        }
        el.sourceInput.value = state.config.cleanPdfNewlinesOnPaste
          ? cleanBrokenLines(clip)
          : clip;
        onSourceTextChanged(false);
        performTranslation();
      } catch (_) {
        showToast('请在输入框按 Ctrl+V 粘贴');
        el.sourceInput.focus();
      }
    });

    el.btnCleanNewlines.addEventListener('click', () => {
      if (!el.sourceInput.value.trim()) return;
      el.sourceInput.value = cleanBrokenLines(el.sourceInput.value);
      onSourceTextChanged(true);
      showToast('已合并段落内多余断行');
    });

    el.btnManualTranslate.addEventListener('click', () => performTranslation());

    el.btnSpeakSource.addEventListener('click', () => {
      const code = state.detectedSourceLang || state.config.sourceLang || 'EN';
      speakText(el.sourceInput.value, code);
    });

    el.btnSpeakTarget.addEventListener('click', () => {
      const out = state.isEditingTarget ? el.targetEditArea.value : state.translatedText;
      speakText(out, state.effectiveTargetLang || state.config.targetLang);
    });

    el.btnToggleEditTarget.addEventListener('click', () => {
      setTargetEditMode(!state.isEditingTarget);
    });

    // Click any translated word (for alternatives + source highlight) or paragraph (for paragraph highlight)
    el.targetParagraphs.addEventListener('click', (e) => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim()) return;
      const tokenEl = e.target.closest('.word-token');
      if (tokenEl) {
        e.stopPropagation();
        openWordAlternatives(tokenEl);
        return;
      }
      const paraEl = e.target.closest('.translated-para');
      if (paraEl) {
        const pIdx = Number(paraEl.dataset.p);
        const para = state.targetModel[pIdx];
        if (!para || para.isSpacer) return;
        closeWordAltPopover();
        state.isHoverHighlight = false;
        applyTargetHighlights(pIdx, null, [], false);
        highlightSourceByTargetLocation(pIdx, 0, 1, [], true);
      }
    });

    // Subtle hover preview from target paragraph -> source paragraph (when no pinned highlight is active)
    el.targetParagraphs.addEventListener('mouseover', (e) => {
      if (!el.wordAltPopover.hidden) return;
      if (state.sourceHighlight && !state.isHoverHighlight) return;
      const paraEl = e.target.closest('.translated-para');
      if (!paraEl) return;
      const pIdx = Number(paraEl.dataset.p);
      const raw = el.sourceInput.value || '';
      const paras = getSourceParagraphRanges(raw);
      const srcPara = paras[pIdx];
      if (!srcPara || !srcPara.text.trim()) return;
      state.isHoverHighlight = true;
      renderSourceBackdrop({ sentStart: srcPara.start, sentEnd: srcPara.end });
    });

    el.targetParagraphs.addEventListener('mouseleave', () => {
      if (state.isHoverHighlight) {
        state.isHoverHighlight = false;
        renderSourceBackdrop(null);
      }
    });

    el.btnCloseWordAlt.addEventListener('click', () => closeWordAltPopover());
    el.targetDisplay.addEventListener('scroll', () => {
      if (!el.wordAltPopover.hidden) closeWordAltPopover();
      syncScrollBetween(el.targetDisplay, el.sourceInput, 'target');
      syncSourceBackdropMetrics();
    });
    el.targetEditArea.addEventListener('scroll', () => {
      syncScrollBetween(el.targetEditArea, el.sourceInput, 'target');
      syncSourceBackdropMetrics();
    });

    el.customWordAltForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.activeTokenRef) return;
      const customVal = el.inputCustomWordAlt.value.trim();
      if (!customVal) return;
      replaceTokenWord(state.activeTokenRef.pIdx, state.activeTokenRef.tIdx, customVal);
    });

    el.btnCopyTarget.addEventListener('click', async () => {
      const out = state.isEditingTarget ? el.targetEditArea.value : state.translatedText;
      if (!out.trim()) return;
      await bridge.writeClipboard(out);
      el.copyBtnLabel.textContent = '✓ 已复制';
      showToast('译文已复制到剪贴板');
      setTimeout(() => {
        el.copyBtnLabel.textContent = '复制译文';
      }, 1500);
    });

    // Language Selection & Swap
    el.btnMoreSourceLang.addEventListener('click', () => openLangPopover('source'));
    el.btnMoreTargetLang.addEventListener('click', () => openLangPopover('target'));
    el.btnCloseLangPopover.addEventListener('click', () => closeLangPopover());
    el.langSearchInput.addEventListener('input', (e) => renderLangPopoverOptions(e.target.value));
    el.btnSwapLangs.addEventListener('click', () => swapLanguagesAndText());
    el.selectFormality.addEventListener('change', async (e) => {
      state.config.formality = e.target.value;
      await bridge.saveConfig({ formality: state.config.formality });
      if (el.sourceInput.value.trim()) performTranslation();
    });

    // Close popovers when clicking outside
    document.addEventListener('click', (e) => {
      if (
        !el.langPopover.hidden &&
        !el.langPopover.contains(e.target) &&
        !el.btnMoreSourceLang.contains(e.target) &&
        !el.btnMoreTargetLang.contains(e.target)
      ) {
        closeLangPopover();
      }
      if (
        !el.wordAltPopover.hidden &&
        !el.wordAltPopover.contains(e.target) &&
        !e.target.closest('.word-token')
      ) {
        closeWordAltPopover();
      }
      if (
        !el.sourceInput.contains(e.target) &&
        !el.targetParagraphs.contains(e.target) &&
        !el.wordAltPopover.contains(e.target) &&
        state.sourceHighlight
      ) {
        clearAllSyncHighlights();
      }
    });

    // Header Actions
    el.apiStatusPill.addEventListener('click', () => openSettingsModal(true));
    el.btnBannerOpenKey.addEventListener('click', () => openSettingsModal(true));
    el.btnErrorOpenKey.addEventListener('click', () => openSettingsModal(true));
    el.btnErrorRetry.addEventListener('click', () => performTranslation());

    if (el.btnToggleLayout) {
      el.btnToggleLayout.addEventListener('click', () => toggleLayoutMode());
    }

    el.btnToggleTheme.addEventListener('click', async () => {
      const next = state.config.theme === 'dark' ? 'light' : 'dark';
      state.config.theme = next;
      applyTheme(next);
      await bridge.saveConfig({ theme: next });
    });

    el.btnPinWindow.addEventListener('click', async () => {
      const next = !state.config.alwaysOnTop;
      state.config.alwaysOnTop = next;
      el.btnPinWindow.classList.toggle('active', next);
      await bridge.setAlwaysOnTop(next);
      showToast(next ? '已开启窗口始终置顶' : '已取消窗口置顶');
    });

    // Electron Window Controls
    el.btnWinMinimize.addEventListener('click', () => bridge.minimizeWindow());
    el.btnWinMaximize.addEventListener('click', () => bridge.toggleMaximizeWindow());
    el.btnWinClose.addEventListener('click', () => bridge.closeWindow());

    // History Drawer
    el.btnToggleHistory.addEventListener('click', () => {
      el.historyDrawerBackdrop.hidden = false;
      renderHistoryDrawer();
    });
    el.btnCloseHistory.addEventListener('click', () => {
      el.historyDrawerBackdrop.hidden = true;
    });
    el.historyDrawerBackdrop.addEventListener('click', (e) => {
      if (e.target === el.historyDrawerBackdrop) {
        el.historyDrawerBackdrop.hidden = true;
      }
    });
    el.btnFilterAllHistory.addEventListener('click', () => {
      state.historyStarredOnly = false;
      renderHistoryDrawer();
    });
    el.btnFilterStarredHistory.addEventListener('click', () => {
      state.historyStarredOnly = true;
      renderHistoryDrawer();
    });
    el.btnClearHistory.addEventListener('click', async () => {
      const res = await bridge.clearHistory(true);
      if (res && res.ok) {
        state.config.history = res.data;
        updateHistoryBadge();
        renderHistoryDrawer();
        showToast('已清空普通历史记录（保留收藏）');
      }
    });

    // Settings Modal
    el.btnCloseSettings.addEventListener('click', () => closeSettingsModal());
    el.btnCancelSettings.addEventListener('click', () => closeSettingsModal());
    el.settingsModalBackdrop.addEventListener('click', (e) => {
      if (e.target === el.settingsModalBackdrop) closeSettingsModal();
    });
    el.inputApiKey.addEventListener('input', () => updateModalPlanBadge());
    el.inputCustomEndpoint.addEventListener('input', () => updateModalPlanBadge());
    el.btnToggleKeyVisibility.addEventListener('click', () => {
      const isSecret = el.inputApiKey.type === 'password';
      el.inputApiKey.type = isSecret ? 'text' : 'password';
      el.btnToggleKeyVisibility.textContent = isSecret ? '隐藏' : '显示';
    });
    el.btnTestApiKey.addEventListener('click', () => testApiKeyInModal());
    el.btnSaveSettings.addEventListener('click', () => saveSettingsFromModal());

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key === 'Enter') {
        e.preventDefault();
        performTranslation();
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        const sel = window.getSelection();
        if (!sel || !sel.toString()) {
          e.preventDefault();
          el.btnCopyTarget.click();
        }
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        swapLanguagesAndText();
        return;
      }

      if (mod && !e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        toggleLayoutMode();
        return;
      }

      if (mod && e.key === ',') {
        e.preventDefault();
        openSettingsModal(true);
        return;
      }

      if (mod && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        el.historyDrawerBackdrop.hidden = !el.historyDrawerBackdrop.hidden;
        if (!el.historyDrawerBackdrop.hidden) renderHistoryDrawer();
        return;
      }

      if (!el.wordAltPopover.hidden && document.activeElement !== el.inputCustomWordAlt) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          updateWordAltKeyboardFocus(state.wordAltFocusIdx + 1);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          updateWordAltKeyboardFocus(state.wordAltFocusIdx - 1);
          return;
        }
        if (e.key === 'Enter' && !mod) {
          const items = el.wordAltPopover.querySelectorAll('.word-alt-item, .sentence-alt-item');
          const focused = items[state.wordAltFocusIdx];
          if (focused) {
            e.preventDefault();
            focused.click();
            return;
          }
        }
      }

      if (e.key === 'Escape') {
        if (!el.wordAltPopover.hidden) {
          closeWordAltPopover();
        } else if (!el.settingsModalBackdrop.hidden) {
          closeSettingsModal();
        } else if (!el.historyDrawerBackdrop.hidden) {
          el.historyDrawerBackdrop.hidden = true;
        } else if (!el.langPopover.hidden) {
          closeLangPopover();
        } else if (state.sourceHighlight) {
          clearAllSyncHighlights();
        } else if (document.activeElement === el.sourceInput && el.sourceInput.value) {
          el.btnClearSource.click();
        }
      }
    });

    // Main Process Push Events (Electron Global Shortcuts, Ctrl+C+C & Tray)
    bridge.onShortcutTranslate((clipText) => {
      if (clipText && clipText.trim()) {
        const nextText = state.config.cleanPdfNewlinesOnPaste
          ? cleanBrokenLines(clipText)
          : clipText;

        const {
          sourceLang: effectiveSource,
          targetLang: effectiveTarget
        } = resolveEffectiveTranslationPair(nextText);
        const targetEntry = state.targetLangs.find((l) => l.language === effectiveTarget);
        const effectiveFormality =
          targetEntry && targetEntry.supports_formality ? state.config.formality : 'default';
        const candidateKey = `${nextText.trim()}|${effectiveSource}|${effectiveTarget}|${effectiveFormality}`;

        if (
          candidateKey === state.lastTranslatedKey &&
          el.sourceInput.value.trim() === nextText.trim() &&
          state.translatedText.trim()
        ) {
          showToast('已显示当前译文');
          return;
        }

        el.sourceInput.value = nextText;
        onSourceTextChanged(false);
        performTranslation();
      } else {
        el.sourceInput.focus();
      }
    });

    bridge.onOpenSettings(() => {
      openSettingsModal(true);
    });

    bridge.onWindowStateChange((winState) => {
      if (winState && typeof winState.alwaysOnTop === 'boolean') {
        state.config.alwaysOnTop = winState.alwaysOnTop;
        el.btnPinWindow.classList.toggle('active', winState.alwaysOnTop);
      }
    });

    window.addEventListener('resize', () => {
      syncSourceBackdropMetrics();
      if (!el.wordAltPopover.hidden && state.activeTokenRef) {
        const activeEl = el.targetParagraphs.querySelector(
          `.word-token[data-p="${state.activeTokenRef.pIdx}"][data-t="${state.activeTokenRef.tIdx}"]`
        );
        if (activeEl) {
          positionWordAltPopover(activeEl.getBoundingClientRect());
        } else {
          closeWordAltPopover();
        }
      }
    });
  }

  async function init() {
    if (isElectron) {
      el.appShell.classList.add('is-electron');
      el.btnPinWindow.hidden = false;
    }

    try {
      if (typeof bridge.getCapabilities === 'function') {
        const capRes = await bridge.getCapabilities();
        if (capRes && capRes.ok && capRes.data) {
          state.capabilities = { ...state.capabilities, ...capRes.data };
        }
      }
    } catch (_) {}

    const showDesktopSection = Boolean(isElectron || state.capabilities.globalHotkeys);
    el.desktopSettingsSection.hidden = !showDesktopSection;
    if (el.electronOnlyShortcutsGroup) {
      el.electronOnlyShortcutsGroup.hidden = !isElectron;
    }
    if (el.electronOnlyTrayRow) {
      el.electronOnlyTrayRow.hidden = !isElectron;
    }

    bindEvents();

    try {
      const res = await bridge.getConfig();
      if (res && res.ok && res.data) {
        state.config = { ...state.config, ...res.data };
      }
    } catch (_) {
      // Fallback to defaults
    }

    state.effectiveSourceLang = state.config.sourceLang || 'AUTO';
    state.effectiveTargetLang = state.config.targetLang || 'ZH-HANS';
    applyTheme(state.config.theme);
    applyLayout(state.config.layoutMode);
    el.btnPinWindow.classList.toggle('active', Boolean(state.config.alwaysOnTop));
    updateApiStatusPill();
    updateHistoryBadge();
    renderLanguageBar();
    el.sourceInput.focus();

    if (state.config.apiKey) {
      refreshQuotaSilently();
      refreshSupportedLanguages();
    }
  }

  init();
})();
