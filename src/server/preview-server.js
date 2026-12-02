const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const { ConfigStore } = require('../shared/config-store');
const { translateText, getUsage, getLanguages } = require('../shared/deepl-api');
const { getWordAlternatives, alignWord } = require('../shared/alternatives-api');
const { WinCtrlCCHelper, focusWindowByTitleSubstring } = require('../main/win-hotkey-helper');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '';
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const ASSETS_DIR = path.join(__dirname, '..', '..', 'assets');

const configStore = new ConfigStore(
  process.env.DEEPL_LITE_CONFIG_DIR || path.join(os.homedir(), '.deedle-lite')
);

const sseClients = new Set();
let pendingClip = '';
let ctrlCCHelper = null;

function openAppWindowOnWindows(url) {
  if (process.platform !== 'win32') return;
  try {
    const cmd = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-WindowStyle',
        'Hidden',
        '-Command',
        `if (Get-Command msedge -ErrorAction SilentlyContinue) { Start-Process msedge -ArgumentList '--app=${url}','--window-size=980,640' } else { Start-Process '${url}' }`
      ],
      { stdio: 'ignore', windowsHide: true, detached: true }
    );
    cmd.unref();
  } catch (_) {}
}

function broadcastClipboardTranslate(clipText) {
  const text = String(clipText || '');
  if (sseClients.size === 0) {
    pendingClip = text;
    openAppWindowOnWindows(`http://${HOST || '127.0.0.1'}:${PORT}`);
    return;
  }
  const payload = `event: translate\ndata: ${JSON.stringify({ text })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch (_) {
      sseClients.delete(res);
    }
  }
  focusWindowByTitleSubstring('Va译');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('无效的 JSON 请求体'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, baseDir, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(baseDir, safePath);
  if (!fullPath.startsWith(baseDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, data: configStore.getPublicConfig() });
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updated = configStore.update(body || {});
      if (ctrlCCHelper) {
        ctrlCCHelper.updateConfig({
          enabled: updated.enableCtrlCC,
          thresholdMs: updated.ctrlCCIntervalMs
        });
      }
      return sendJson(res, 200, { ok: true, data: updated });
    }

    if (pathname === '/api/capabilities' && req.method === 'GET') {
      const hotkeyEnabled =
        process.platform === 'win32' && process.env.DEEDLE_DISABLE_HOTKEY !== '1';
      return sendJson(res, 200, {
        ok: true,
        data: {
          isElectron: false,
          isWindows: process.platform === 'win32',
          globalHotkeys: hotkeyEnabled,
          ctrlCC: hotkeyEnabled
        }
      });
    }

    if (pathname === '/api/alternatives' && req.method === 'POST') {
      const payload = await readJsonBody(req);
      try {
        const data = await getWordAlternatives(payload || {});
        return sendJson(res, 200, { ok: true, data });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err.message || '获取备选表达失败'
        });
      }
    }

    if (pathname === '/api/align-word' && req.method === 'POST') {
      const payload = await readJsonBody(req);
      try {
        const data = await alignWord(payload || {});
        return sendJson(res, 200, { ok: true, data });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err.message || '词对齐查询失败'
        });
      }
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      res.write(': connected\n\n');
      sseClients.add(res);

      if (pendingClip && pendingClip.trim()) {
        const queued = pendingClip;
        pendingClip = '';
        res.write(`event: translate\ndata: ${JSON.stringify({ text: queued })}\n\n`);
      }

      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/translate' && req.method === 'POST') {
      const payload = await readJsonBody(req);
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;

      try {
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

        return sendJson(res, 200, { ok: true, data: { ...result, history } });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err.message || '翻译请求失败',
          code: err.code || 'UNKNOWN',
          statusCode: err.statusCode || 0
        });
      }
    }

    if (pathname === '/api/usage' && req.method === 'POST') {
      const payload = await readJsonBody(req);
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;

      try {
        const usage = await getUsage({ apiKey, customEndpoint });
        return sendJson(res, 200, { ok: true, data: usage });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err.message || '无法获取 API 额度',
          code: err.code || 'UNKNOWN',
          statusCode: err.statusCode || 0
        });
      }
    }

    if (pathname === '/api/languages' && req.method === 'POST') {
      const payload = await readJsonBody(req);
      const cfg = configStore.getAll();
      const apiKey = payload.apiKey !== undefined ? payload.apiKey : cfg.apiKey;
      const customEndpoint =
        payload.customEndpoint !== undefined ? payload.customEndpoint : cfg.customEndpoint;

      try {
        const langs = await getLanguages({ apiKey, customEndpoint });
        return sendJson(res, 200, { ok: true, data: langs });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          error: err.message || '无法获取语言列表',
          code: err.code || 'UNKNOWN',
          statusCode: err.statusCode || 0
        });
      }
    }

    if (pathname === '/api/history/star' && req.method === 'POST') {
      const { id } = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: configStore.toggleStarHistory(id) });
    }

    if (pathname === '/api/history/delete' && req.method === 'POST') {
      const { id } = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: configStore.deleteHistoryItem(id) });
    }

    if (pathname === '/api/history/clear' && req.method === 'POST') {
      const { keepStarred = true } = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: configStore.clearHistory(keepStarred) });
    }

    // Static assets
    if (pathname.startsWith('/assets/')) {
      return serveStaticFile(res, ASSETS_DIR, pathname.slice('/assets/'.length));
    }

    const staticTarget = pathname === '/' ? 'index.html' : pathname.slice(1);
    return serveStaticFile(res, RENDERER_DIR, staticTarget);
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message || 'Internal Server Error' });
  }
});

const onListening = () => {
  console.log(`Va译 local server running at http://${HOST || 'localhost'}:${PORT}`);
  if (process.platform === 'win32' && process.env.DEEDLE_DISABLE_HOTKEY !== '1') {
    const cfg = configStore.getAll();
    ctrlCCHelper = new WinCtrlCCHelper({
      enabled: cfg.enableCtrlCC !== false,
      thresholdMs: cfg.ctrlCCIntervalMs || 450
    });
    ctrlCCHelper.on('ctrl-cc', ({ text }) => {
      broadcastClipboardTranslate(text);
    });
    ctrlCCHelper.on('error', (err) => {
      console.warn('Ctrl+C+C helper warning:', err.message);
    });
    ctrlCCHelper.start();
  }
};

process.on('SIGINT', () => {
  if (ctrlCCHelper) ctrlCCHelper.stop();
  process.exit(0);
});

process.on('SIGTERM', () => {
  if (ctrlCCHelper) ctrlCCHelper.stop();
  process.exit(0);
});

if (HOST) {
  server.listen(PORT, HOST, onListening);
} else {
  server.listen(PORT, onListening);
}
