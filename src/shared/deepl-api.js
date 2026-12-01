const https = require('https');
const http = require('http');
const { URL } = require('url');

const DEFAULT_FREE_HOST = 'https://api-free.deepl.com';
const DEFAULT_PRO_HOST = 'https://api.deepl.com';

class DeepLApiError extends Error {
  constructor(message, statusCode = 0, code = 'DEEPL_ERROR') {
    super(message);
    this.name = 'DeepLApiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Automatically selects api-free.deepl.com when key ends with ":fx",
 * otherwise api.deepl.com, unless customEndpoint is explicitly provided.
 */
function resolveBaseUrl(apiKey, customEndpoint = '') {
  const trimmedEndpoint = String(customEndpoint || '').trim().replace(/\/+$/, '');
  if (trimmedEndpoint) {
    return trimmedEndpoint.replace(/\/v2$/i, '');
  }
  const trimmedKey = String(apiKey || '').trim();
  return trimmedKey.endsWith(':fx') ? DEFAULT_FREE_HOST : DEFAULT_PRO_HOST;
}

function getPlanType(apiKey, customEndpoint = '') {
  if (String(customEndpoint || '').trim()) return 'CUSTOM';
  return String(apiKey || '').trim().endsWith(':fx') ? 'FREE' : 'PRO';
}

function mapHttpError(statusCode, rawBody, apiKey) {
  let serverDetail = '';
  try {
    const parsed = JSON.parse(rawBody);
    if (parsed && parsed.message) serverDetail = parsed.message;
  } catch (_) {
    // ignore JSON parse errors
  }

  switch (statusCode) {
    case 400:
      return new DeepLApiError(
        `请求参数有误（400）${serverDetail ? `：${serverDetail}` : ''}`,
        400,
        'BAD_REQUEST'
      );
    case 401:
    case 403: {
      const hint = String(apiKey || '').trim().endsWith(':fx')
        ? '请确认 DeepL API Free 密钥是否有效，或是否自定义了错误的接口地址。'
        : '若使用的是免费版密钥，请确认包含末尾的 ":fx"；否则请检查 Pro 密钥状态。';
      return new DeepLApiError(
        `API 密钥验证失败（${statusCode}）。${hint}`,
        statusCode,
        'AUTH_FAILED'
      );
    }
    case 404:
      return new DeepLApiError('请求的 API 接口地址不存在（404），请检查自定义接口地址。', 404, 'NOT_FOUND');
    case 413:
      return new DeepLApiError('单次翻译文本过长（413），请分段进行翻译。', 413, 'PAYLOAD_TOO_LARGE');
    case 429:
      return new DeepLApiError('请求过于频繁（429），请稍等几秒后再试。', 429, 'RATE_LIMITED');
    case 456:
      return new DeepLApiError('本月 DeepL API 字符额度已用完（456），请等待下月重置或更换密钥。', 456, 'QUOTA_EXCEEDED');
    default:
      if (statusCode >= 500) {
        return new DeepLApiError(`DeepL 服务器暂时繁忙（${statusCode}），请稍后重试。`, statusCode, 'SERVER_ERROR');
      }
      return new DeepLApiError(
        `DeepL 请求失败（HTTP ${statusCode}）${serverDetail ? `：${serverDetail}` : ''}`,
        statusCode,
        'HTTP_ERROR'
      );
  }
}

function requestJson({ method, urlString, apiKey, body = null, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) {
      reject(new DeepLApiError('尚未填写 DeepL API 密钥，请点击顶部状态栏进行配置。', 401, 'MISSING_KEY'));
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (_) {
      reject(new DeepLApiError('API 接口地址格式无效，请检查设置。', 400, 'INVALID_URL'));
      return;
    }

    const transport = parsedUrl.protocol === 'http:' ? http : https;
    const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;

    const headers = {
      Authorization: `DeepL-Auth-Key ${cleanKey}`,
      Accept: 'application/json',
      'User-Agent': 'DeedleLite/1.0.0'
    };

    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }

    const req = transport.request(
      parsedUrl,
      {
        method,
        headers,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(raw ? JSON.parse(raw) : {});
            } catch (_) {
              reject(new DeepLApiError('解析 DeepL 返回结果失败。', res.statusCode, 'PARSE_ERROR'));
            }
          } else {
            reject(mapHttpError(res.statusCode, raw, cleanKey));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new DeepLApiError('连接 DeepL API 超时，请检查网络连接。', 0, 'TIMEOUT'));
    });

    req.on('error', (err) => {
      reject(new DeepLApiError(`网络请求失败：${err.message}`, 0, 'NETWORK_ERROR'));
    });

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

async function translateText({
  apiKey,
  customEndpoint = '',
  text,
  sourceLang = 'AUTO',
  targetLang = 'ZH-HANS',
  formality = 'default',
  preserveFormatting = true,
  context = ''
}) {
  const inputText = String(text ?? '');
  if (!inputText.trim()) {
    return {
      text: '',
      detectedSourceLang: '',
      elapsedMs: 0
    };
  }

  const baseUrl = resolveBaseUrl(apiKey, customEndpoint);
  const body = {
    text: [inputText],
    target_lang: String(targetLang || 'ZH-HANS').toUpperCase(),
    preserve_formatting: Boolean(preserveFormatting)
  };

  const normalizedSource = String(sourceLang || 'AUTO').toUpperCase();
  if (normalizedSource && normalizedSource !== 'AUTO') {
    // DeepL source_lang uses base code without regional suffix (e.g. EN, PT, ZH)
    body.source_lang = normalizedSource.split('-')[0];
  }

  if (formality && formality !== 'default') {
    body.formality = formality;
  }

  if (context && String(context).trim()) {
    body.context = String(context).trim();
  }

  const startedAt = Date.now();
  const data = await requestJson({
    method: 'POST',
    urlString: `${baseUrl}/v2/translate`,
    apiKey,
    body
  });
  const elapsedMs = Date.now() - startedAt;

  const first = Array.isArray(data.translations) && data.translations[0] ? data.translations[0] : null;
  if (!first) {
    throw new DeepLApiError('DeepL 未返回有效译文。', 500, 'EMPTY_TRANSLATION');
  }

  return {
    text: first.text || '',
    detectedSourceLang: first.detected_source_language || '',
    elapsedMs,
    planType: getPlanType(apiKey, customEndpoint),
    endpointHost: baseUrl
  };
}

async function getUsage({ apiKey, customEndpoint = '' }) {
  const baseUrl = resolveBaseUrl(apiKey, customEndpoint);
  const data = await requestJson({
    method: 'GET',
    urlString: `${baseUrl}/v2/usage`,
    apiKey,
    timeoutMs: 10000
  });

  return {
    characterCount: Number(data.character_count || 0),
    characterLimit: Number(data.character_limit || 0),
    planType: getPlanType(apiKey, customEndpoint),
    endpointHost: baseUrl
  };
}

async function getLanguages({ apiKey, customEndpoint = '' }) {
  const baseUrl = resolveBaseUrl(apiKey, customEndpoint);
  const [sourceList, targetList] = await Promise.all([
    requestJson({
      method: 'GET',
      urlString: `${baseUrl}/v2/languages?type=source`,
      apiKey,
      timeoutMs: 10000
    }),
    requestJson({
      method: 'GET',
      urlString: `${baseUrl}/v2/languages?type=target`,
      apiKey,
      timeoutMs: 10000
    })
  ]);

  return {
    source: Array.isArray(sourceList) ? sourceList : [],
    target: Array.isArray(targetList) ? targetList : []
  };
}

module.exports = {
  DeepLApiError,
  resolveBaseUrl,
  getPlanType,
  translateText,
  getUsage,
  getLanguages
};
