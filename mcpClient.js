'use strict';

/**
 * Pure JavaScript aiboom MCP Client for Adobe UXP v5 (Premiere Pro 25.6+ & Photoshop 24.4+)
 * and Node.js tests. Zero Node-only imports so UXP loads it directly via require().
 */

const DEFAULT_MCP_URL = 'https://aiboom.ai/mcp';
const DEFAULT_PRICES_URL = 'https://aiboom.ai/prices.json';
const AIBOOM_SITE_URL = 'https://aiboom.ai';
const AIBOOM_UXP_UTM_URL = 'https://aiboom.ai/?utm_source=adobe&utm_medium=uxp';
const MCP_PROTOCOL_VERSION = '2025-03-26';
const TRUSTED_MCP_HOSTS = new Set(['aiboom.ai', 'getaireels.com']);
const ALLOWED_DIRECT_DOWNLOAD_HOSTS = new Set(['aiboom.ai', 'getaireels.com', 'media.getaireels.com']);

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);
const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'];

const TERMINAL_DONE = new Set(['done', 'completed', 'succeeded']);
const TERMINAL_FAILED = new Set(['failed', 'error', 'canceled', 'cancelled']);

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 180_000;

const UXP_MODELS = Object.freeze({
  video: [
    { id: 'vivix_w12', name: 'Vivix W1.2', clubLabel: '5-15s · Web Club $0.068/5s', defaultSeconds: 5, minSeconds: 5, maxSeconds: 15, resolutions: ['720p', '1080p', '2k'], defaultResolution: '720p', aspects: ['16:9', '9:16', '1:1', '4:3', '3:4'], maxRefs: 5 },
    { id: 'kling45', name: 'Kling 4.5 Preview', clubLabel: '3-45s · Web Club $0.33/5s 480p', defaultSeconds: 5, minSeconds: 3, maxSeconds: 45, resolutions: ['480p', '1080p'], defaultResolution: '480p', aspects: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], maxRefs: 2 },
    { id: 'happywan', name: 'HappyWan', clubLabel: '2-45s · Web Club $0.34-$1.35/5s', defaultSeconds: 5, minSeconds: 2, maxSeconds: 45, resolutions: ['480p', '720p', '1080p'], defaultResolution: '720p', aspects: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], maxRefs: 4 },
    { id: 'magi2', name: 'MAGI-2', clubLabel: '4-30s · Web Club $0.59/5s 1080p', defaultSeconds: 5, minSeconds: 4, maxSeconds: 30, resolutions: ['1080p'], defaultResolution: '1080p', aspects: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], maxRefs: 4 },
  ],
  image: [
    { id: 'nano_banana_3', name: 'Nano Banana 3 (2K)', clubLabel: 'Web Club $0.085', aspects: ['16:9', '9:16', '1:1', '3:4', '4:5'], maxRefs: 4 },
    { id: 'nano_banana_pro', name: 'Nano Banana Pro (2K)', clubLabel: 'Web Club $0.12', aspects: ['16:9', '9:16', '1:1', '3:4', '4:5'], maxRefs: 4 },
    { id: 'seedream_55', name: 'Seedream 5.5 (2K)', clubLabel: 'Web Club $0.043', aspects: ['16:9', '9:16', '1:1', '3:4', '4:5'], maxRefs: 4 },
    { id: 'flux31', name: 'FLUX 3.1 (2K)', clubLabel: 'Web Club $0.081', aspects: ['16:9', '9:16', '1:1', '3:4', '4:5'], maxRefs: 10 },
  ],
  audio: [
    { id: 'suno-v6', name: 'Suno V6 (2 Tracks)', clubLabel: 'Web Club $0.081 / 2 tracks', aspects: [], maxRefs: 0 },
  ],
});

class AiboomUxpError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'AiboomUxpError';
    this.code = opts.code;
    this.statusCode = opts.statusCode;
    this.retryAfterSec = opts.retryAfterSec;
    this.jobId = opts.jobId;
    this.refunded = opts.refunded;
  }
}

function isValidPositiveCredits(val) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function isDirectDownloadAllowed(rawUrl, allowedHosts = ALLOWED_DIRECT_DOWNLOAD_HOSTS) {
  const safe = validateHttpsUrl(rawUrl);
  const host = new URL(safe).hostname.replace(/\.$/, '').toLowerCase();
  return allowedHosts.has(host);
}

function decodeAsciiBytes(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  const view = value instanceof Uint8Array ? value : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
  if (!view) return '';
  let out = '';
  for (let i = 0; i < view.length; i += 1) {
    out += String.fromCharCode(view[i]);
  }
  return out;
}

function sanitizeSecret(text, token) {
  let out = String(text ?? '').trim();
  if (token) {
    out = out.split(token).join('[REDACTED]');
  }
  out = out.replace(/mcp_[0-9a-fA-F]{12,}/g, '[REDACTED_TOKEN]');
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  return out;
}

function isPrivateIpv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map((n) => Number(n));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(rawHost) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) return false;
  const clean = host.split('%')[0];
  if (clean === '::' || clean === '::1') return true;
  const v4Dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(clean);
  if (v4Dotted) return isPrivateIpv4(v4Dotted[1]);
  const v4Hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(clean);
  if (v4Hex) {
    const hi = parseInt(v4Hex[1], 16);
    const lo = parseInt(v4Hex[2], 16);
    const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isPrivateIpv4(dotted);
  }
  if (/^(fc|fd)[0-9a-f]{2}:/.test(clean)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;
  if (/^ff[0-9a-f]{2}:/.test(clean)) return true;
  if (/^64:ff9b:/.test(clean)) return true;
  return false;
}

function validateHttpsUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== 'string') {
    throw new AiboomUxpError('URL must be a string.', { code: 'invalid_url' });
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new AiboomUxpError('Invalid URL: contains whitespace or control characters.', { code: 'invalid_url' });
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiboomUxpError('Invalid URL format.', { code: 'invalid_url' });
  }
  if (parsed.protocol !== 'https:') {
    throw new AiboomUxpError(`Only https:// URLs are allowed (got ${parsed.protocol}).`, { code: 'insecure_url' });
  }
  if (parsed.username || parsed.password) {
    throw new AiboomUxpError('URLs with embedded credentials are not allowed.', { code: 'insecure_url' });
  }
  if (parsed.port && parsed.port !== '443') {
    throw new AiboomUxpError(`Non-standard HTTPS port is not allowed: ${parsed.port}`, { code: 'insecure_url' });
  }
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!host) {
    throw new AiboomUxpError('URL is missing a hostname.', { code: 'invalid_url' });
  }
  if (opts.allowedHosts && !opts.allowedHosts.has(host)) {
    throw new AiboomUxpError(`Untrusted host '${host}'. Use https://aiboom.ai/mcp.`, { code: 'untrusted_host' });
  }
  if (
    BLOCKED_HOSTS.has(host) ||
    BLOCKED_SUFFIXES.some((sfx) => host.endsWith(sfx)) ||
    isPrivateIpv4(host) ||
    isPrivateIpv6(host)
  ) {
    throw new AiboomUxpError(`Blocked internal or non-public URL host: ${host}`, { code: 'blocked_host' });
  }
  return trimmed;
}

function unwrapMcpResult(result, token) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new AiboomUxpError('Unexpected MCP response shape.', { code: 'bad_response' });
  }
  if (result.isError === true) {
    const firstText =
      Array.isArray(result.content) && typeof result.content[0]?.text === 'string'
        ? result.content[0].text
        : 'MCP tool returned an error.';
    throw new AiboomUxpError(sanitizeSecret(firstText, token), { code: 'tool_error' });
  }
  if (result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)) {
    return result.structuredContent;
  }
  if (Array.isArray(result.content) && result.content.length > 0) {
    const first = result.content[0];
    if (first && first.type === 'text' && typeof first.text === 'string') {
      try {
        const parsed = JSON.parse(first.text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        // Fall through
      }
    }
  }
  return result;
}

function extractMediaUrls(statusPayload) {
  const rawUrls = [];
  for (const key of ['urls', 'resultUrls']) {
    const val = statusPayload[key];
    if (Array.isArray(val) && val.length > 0) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) rawUrls.push(item.trim());
      }
      if (rawUrls.length > 0) break;
    }
  }
  if (rawUrls.length === 0 && Array.isArray(statusPayload.tracks)) {
    for (const track of statusPayload.tracks) {
      if (track && typeof track === 'object') {
        const audioUrl =
          (typeof track.audioUrl === 'string' && track.audioUrl.trim()) ||
          (typeof track.streamAudioUrl === 'string' && track.streamAudioUrl.trim()) ||
          '';
        if (audioUrl) rawUrls.push(audioUrl);
      }
    }
  }
  if (rawUrls.length === 0) {
    for (const single of ['signedUrl', 'resultUrl', 'url']) {
      const val = statusPayload[single];
      if (typeof val === 'string' && val.trim()) {
        rawUrls.push(val.trim());
        break;
      }
    }
  }
  return rawUrls.map((u) => validateHttpsUrl(u));
}

function buildSafeFilename({ modelId, jobId, kind, index = 0, url = '' }) {
  const safeModel = String(modelId || 'asset').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'asset';
  const safeJob = String(jobId || 'run').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'run';
  let ext = kind === 'video' ? 'mp4' : kind === 'audio' ? 'mp3' : 'png';
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const m = /\.([a-z0-9]{2,5})$/.exec(pathname);
    if (m && ['mp4', 'mov', 'webm', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'm4a'].includes(m[1])) {
      ext = m[1];
    }
  } catch {
    // Keep default extension by kind
  }
  const suffix = index > 0 ? `_t${index + 1}` : '';
  return `aiboom_${safeModel}_${safeJob}${suffix}.${ext}`;
}

function toExactArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }
  throw new AiboomUxpError('Expected binary ArrayBuffer or TypedArray.', { code: 'bad_binary' });
}

class AiboomUxpClient {
  #token;
  #fetch;
  #sleep;
  #now;
  #rpcId = 0;
  #initialized = false;
  #sessionId = null;
  #skipInitialize;

  constructor({
    apiToken,
    mcpUrl = DEFAULT_MCP_URL,
    fetchImpl = globalThis.fetch,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
    skipInitialize = false,
  }) {
    const cleanToken = String(apiToken ?? '').trim();
    if (!cleanToken || cleanToken.length < 16 || /[\u0000-\u001f\u007f\s]/.test(cleanToken)) {
      throw new AiboomUxpError(
        `Invalid or missing aiboom MCP token. Create one at ${AIBOOM_UXP_UTM_URL}#mcp`,
        { code: 'invalid_token_format', statusCode: 401 },
      );
    }
    this.#token = cleanToken;
    this.mcpUrl = validateHttpsUrl(mcpUrl, { allowedHosts: TRUSTED_MCP_HOSTS });
    this.#fetch = fetchImpl;
    this.#sleep = sleep;
    this.#now = now;
    this.#skipInitialize = Boolean(skipInitialize);
  }

  #raiseError(statusCode, headers, body) {
    let msg = `aiboom MCP error (HTTP ${statusCode})`;
    let code;
    if (body && typeof body === 'object') {
      if (body.error && typeof body.error === 'object') {
        if (typeof body.error.message === 'string') msg = body.error.message;
        code = body.error.data?.code || (body.error.code !== undefined ? String(body.error.code) : undefined);
      } else if (typeof body.error === 'string') {
        msg = body.error;
        code = typeof body.code === 'string' ? body.code : undefined;
      }
    } else if (typeof body === 'string' && body.trim()) {
      msg = body.trim().slice(0, 300);
    }
    const safeMsg = sanitizeSecret(msg, this.#token);
    if (statusCode === 401 || code === 'unauthorized') {
      throw new AiboomUxpError(`Authentication failed (${safeMsg}). Check your aiboom MCP token.`, { code: 'unauthorized', statusCode: 401 });
    }
    if (statusCode === 402 || code === 'insufficient_credits') {
      throw new AiboomUxpError(`Insufficient credits (${safeMsg}). Top up at ${AIBOOM_UXP_UTM_URL}`, { code: 'insufficient_credits', statusCode: 402 });
    }
    if (statusCode === 429 || code === 'rate_limit') {
      const ra = headers && typeof headers.get === 'function' ? headers.get('retry-after') : undefined;
      const retryAfterSec = ra && /^\d+$/.test(ra.trim()) ? Number(ra.trim()) : undefined;
      throw new AiboomUxpError(`Rate limit reached (${safeMsg}).`, { code: 'rate_limit', statusCode: 429, retryAfterSec });
    }
    const errStatus = statusCode >= 400 && statusCode <= 599 ? statusCode : 502;
    throw new AiboomUxpError(safeMsg, { code, statusCode: errStatus });
  }

  #parseMcpBody(text, headers, expectedId) {
    const selectMessage = (items) => {
      const objs = items.filter((m) => m && typeof m === 'object' && !Array.isArray(m));
      if (objs.length === 0) return null;
      if (expectedId !== null && expectedId !== undefined) {
        const exact = objs.find((m) => m.id === expectedId);
        if (exact) return exact;
        return { __idMismatch: true };
      }
      return objs.find((m) => m.error !== undefined && m.error !== null) || objs[objs.length - 1];
    };

    const contentType = String(headers && typeof headers.get === 'function' ? headers.get('content-type') || '' : '').toLowerCase();
    if (contentType.includes('text/event-stream') || /^\s*(event:|data:)/m.test(text)) {
      const messages = [];
      for (const block of text.replace(/\r\n/g, '\n').split(/\n\n+/)) {
        const dataLines = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
        }
        if (dataLines.length === 0) continue;
        const joined = dataLines.join('\n').trim();
        if (!joined || joined === '[DONE]') continue;
        try {
          const parsed = JSON.parse(joined);
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item && typeof item === 'object' && !Array.isArray(item)) messages.push(item);
            }
          } else if (parsed && typeof parsed === 'object') {
            messages.push(parsed);
          }
        } catch {
          // Ignore non-JSON SSE control frames
        }
      }
      if (messages.length > 0) return selectMessage(messages);
    }
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return selectMessage(parsed);
      if (parsed && typeof parsed === 'object' && expectedId !== null && expectedId !== undefined && parsed.id !== expectedId) {
        return { __idMismatch: true };
      }
      return parsed;
    } catch {
      return text;
    }
  }

  async #rpc(method, params, { includeProtocolHeader = true, isNotification = false } = {}) {
    if (!isNotification) this.#rpcId += 1;
    const reqId = isNotification ? null : this.#rpcId;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.#token}`,
    };
    if (includeProtocolHeader) headers['MCP-Protocol-Version'] = MCP_PROTOCOL_VERSION;
    const sentSessionId = this.#sessionId;
    if (sentSessionId) headers['Mcp-Session-Id'] = sentSessionId;

    const payload = isNotification
      ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
      : { jsonrpc: '2.0', id: reqId, method, params };

    let res;
    try {
      res = await this.#fetch(this.mcpUrl, {
        method: 'POST',
        redirect: 'manual',
        headers,
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new AiboomUxpError(
        `Network error calling aiboom MCP: ${sanitizeSecret(err?.message || String(err), this.#token)}`,
        { code: 'network_error' },
      );
    }

    if (res.status >= 300 && res.status < 400) {
      throw new AiboomUxpError(`Blocked unexpected redirect (HTTP ${res.status}).`, { code: 'redirect_blocked', statusCode: res.status });
    }
    if (res.status === 404 && sentSessionId) {
      this.#sessionId = null;
      this.#initialized = false;
      throw new AiboomUxpError('MCP session expired (HTTP 404).', { code: 'session_expired', statusCode: 404 });
    }
    const returnedSession = res.headers && typeof res.headers.get === 'function' ? res.headers.get('mcp-session-id') : null;
    if (typeof returnedSession === 'string' && returnedSession.trim()) {
      this.#sessionId = returnedSession.trim();
    }
    if (isNotification && (res.status === 202 || res.status === 204)) {
      return null;
    }

    const text = await res.text();
    const parsed = this.#parseMcpBody(text, res.headers, reqId);

    if (!res.ok) this.#raiseError(res.status, res.headers, parsed);
    if (isNotification) {
      if (parsed && typeof parsed === 'object' && parsed.error) {
        this.#raiseError(res.status, res.headers, parsed);
      }
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.__idMismatch) {
      throw new AiboomUxpError('Invalid or mismatched JSON-RPC response id from aiboom MCP.', { code: 'bad_response', statusCode: 502 });
    }
    if (parsed.error) this.#raiseError(res.status, res.headers, parsed);
    return parsed.result;
  }

  async initialize() {
    if (this.#initialized || this.#skipInitialize) return;
    try {
      await this.#rpc(
        'initialize',
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'adobe-uxp-aiboom', version: '1.0.0' },
        },
        { includeProtocolHeader: false },
      );
      await this.#rpc('notifications/initialized', undefined, { includeProtocolHeader: true, isNotification: true });
      this.#initialized = true;
    } catch (err) {
      this.#initialized = false;
      this.#sessionId = null;
      throw err;
    }
  }

  async callTool(name, args = {}) {
    try {
      await this.initialize();
      const result = await this.#rpc('tools/call', { name, arguments: args });
      return unwrapMcpResult(result, this.#token);
    } catch (err) {
      if (err instanceof AiboomUxpError && err.code === 'session_expired' && !this.#skipInitialize) {
        await this.initialize();
        const result = await this.#rpc('tools/call', { name, arguments: args });
        return unwrapMcpResult(result, this.#token);
      }
      throw err;
    }
  }

  async catalog() {
    return this.callTool('catalog', {});
  }

  async quote({ modelId, seconds, aspect, resolution, refCount } = {}) {
    const cleanModel = String(modelId ?? '').trim();
    if (!cleanModel) throw new AiboomUxpError('modelId is required.', { code: 'bad_input' });
    const args = { modelId: cleanModel };
    if (seconds !== undefined && seconds !== null && Number.isFinite(Number(seconds)) && Number(seconds) > 0) {
      args.seconds = Math.trunc(Number(seconds));
    }
    if (aspect && String(aspect).trim()) args.aspect = String(aspect).trim();
    if (resolution && String(resolution).trim()) args.resolution = String(resolution).trim();
    if (refCount !== undefined && refCount !== null && Number.isFinite(Number(refCount)) && Number(refCount) >= 0) {
      args.refCount = Math.trunc(Number(refCount));
    }
    return this.callTool('quote', args);
  }

  async start({ quoteToken, prompt, imageUrls = [], audioUrls = [] } = {}) {
    const cleanQuote = String(quoteToken ?? '').trim();
    const cleanPrompt = String(prompt ?? '').trim();
    if (!cleanQuote) throw new AiboomUxpError('quoteToken is required before start.', { code: 'missing_quote_token' });
    if (!cleanPrompt) throw new AiboomUxpError('prompt must not be empty.', { code: 'empty_prompt' });
    const args = { quoteToken: cleanQuote, prompt: cleanPrompt };
    if (Array.isArray(imageUrls) && imageUrls.length > 0) {
      args.imageUrls = imageUrls.map((u) => validateHttpsUrl(u));
    }
    if (Array.isArray(audioUrls) && audioUrls.length > 0) {
      args.audioUrls = audioUrls.map((u) => validateHttpsUrl(u));
    }
    return this.callTool('start', args);
  }

  async status(jobId) {
    const cleanId = String(jobId ?? '').trim();
    if (!cleanId) throw new AiboomUxpError('jobId is required.', { code: 'missing_job_id' });
    return this.callTool('status', { jobId: cleanId });
  }

  async waitForJob(jobId, { pollIntervalMs = 3000, timeoutMs = 300_000, onProgress = null } = {}) {
    const interval = Math.max(500, pollIntervalMs);
    const deadline = this.#now() + Math.max(5000, timeoutMs);
    let transient = 0;

    while (true) {
      let payload;
      try {
        payload = await this.status(jobId);
        transient = 0;
      } catch (err) {
        if (err instanceof AiboomUxpError && err.statusCode === 429) {
          const remaining = deadline - this.#now();
          if (remaining <= 0) throw new AiboomUxpError(`Timed out waiting for job ${jobId}.`, { code: 'timeout', jobId });
          await this.#sleep(Math.min((err.retryAfterSec ?? 10) * 1000, remaining));
          continue;
        }
        if (err instanceof AiboomUxpError && err.statusCode >= 400 && err.statusCode < 500) throw err;
        transient += 1;
        const remaining = deadline - this.#now();
        if (transient > 3 || remaining <= 0) throw err;
        await this.#sleep(Math.min(interval * transient, remaining));
        continue;
      }

      const state = String(payload.status || '').trim().toLowerCase();
      if (typeof onProgress === 'function') onProgress(state, payload);
      if (TERMINAL_DONE.has(state)) {
        const mediaUrls = extractMediaUrls(payload);
        if (mediaUrls.length === 0) {
          throw new AiboomUxpError(`Job ${jobId} finished without a downloadable media URL.`, {
            code: 'missing_media',
            jobId,
          });
        }
        return { ...payload, mediaUrls, primaryUrl: mediaUrls[0] };
      }
      if (TERMINAL_FAILED.has(state)) {
        const refunded = Boolean(payload.refunded);
        const errText = sanitizeSecret(String(payload.error || payload.errorCode || 'Generation failed'), this.#token);
        throw new AiboomUxpError(
          `Job ${jobId} failed: ${errText}.${refunded ? ' Credits were automatically refunded.' : ''}`,
          { code: String(payload.errorCode || 'job_failed'), jobId, refunded },
        );
      }

      const remaining = deadline - this.#now();
      if (remaining <= 0) {
        throw new AiboomUxpError(`Job ${jobId} timed out after ${Math.round(timeoutMs / 1000)}s.`, { code: 'timeout', jobId });
      }
      await this.#sleep(Math.min(interval, remaining));
    }
  }

  /**
   * Stream-download generated media from a manifest-permitted host with timeout (works even without AbortController)
   * and incremental chunk byte cap (refuses unbounded arrayBuffer when both getReader and Content-Length are absent).
   * Returns an exact-sized ArrayBuffer ready for Adobe UXP `File.write(arrayBuffer, { format: formats.binary })`.
   */
  async downloadMediaBuffer(
    mediaUrl,
    {
      kind = 'video',
      maxBytes = null,
      timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
      allowedHosts = ALLOWED_DIRECT_DOWNLOAD_HOSTS,
    } = {},
  ) {
    const safeUrl = validateHttpsUrl(mediaUrl);
    if (!isDirectDownloadAllowed(safeUrl, allowedHosts)) {
      throw new AiboomUxpError(
        'Signed media URL is hosted outside the UXP manifest network allowlist; open the link in your browser to save.',
        { code: 'external_media_host' },
      );
    }
    const limit =
      maxBytes || (kind === 'video' ? MAX_VIDEO_BYTES : kind === 'audio' ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES);

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) controller.abort();
        reject(new AiboomUxpError(`Media download timed out after ${Math.round(timeoutMs / 1000)}s.`, { code: 'timeout' }));
      }, timeoutMs);
    });

    const work = (async () => {
      const res = await this.#fetch(safeUrl, {
        method: 'GET',
        redirect: 'manual',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.status >= 300 && res.status < 400) {
        throw new AiboomUxpError(`Blocked redirect during media download (HTTP ${res.status}).`, {
          code: 'redirect_blocked',
          statusCode: res.status,
        });
      }
      if (!res.ok) {
        throw new AiboomUxpError(`Media download failed (HTTP ${res.status}).`, {
          code: 'download_failed',
          statusCode: res.status,
        });
      }

      const contentLengthHeader = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
      const contentLength = contentLengthHeader !== null && /^\d+$/.test(String(contentLengthHeader).trim())
        ? Number(String(contentLengthHeader).trim())
        : NaN;
      if (Number.isFinite(contentLength) && contentLength > limit) {
        if (controller) controller.abort();
        throw new AiboomUxpError(`Media file exceeds maximum allowed size (${limit} bytes).`, { code: 'file_too_large' });
      }

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          received += chunk.byteLength;
          if (received > limit) {
            await reader.cancel().catch(() => {});
            if (controller) controller.abort();
            throw new AiboomUxpError(`Downloaded media exceeded limit (${limit} bytes).`, { code: 'file_too_large' });
          }
          chunks.push(chunk);
        }
        const merged = new Uint8Array(received);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        return merged.buffer;
      }

      // No ReadableStream reader available: require valid Content-Length <= limit before allocating full arrayBuffer!
      if (!Number.isFinite(contentLength)) {
        throw new AiboomUxpError(
          'Host fetch lacks streaming reader and server omitted Content-Length; open the signed URL in your browser to download safely.',
          { code: 'unbounded_download' },
        );
      }

      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > limit) {
        throw new AiboomUxpError(`Downloaded media exceeded limit (${limit} bytes).`, { code: 'file_too_large' });
      }
      return toExactArrayBuffer(arrayBuf);
    })();

    try {
      return await Promise.race([work, timeoutPromise]);
    } catch (err) {
      if (err instanceof AiboomUxpError) throw err;
      if (err && err.name === 'AbortError') {
        throw new AiboomUxpError(`Media download timed out after ${Math.round(timeoutMs / 1000)}s.`, { code: 'timeout' });
      }
      throw new AiboomUxpError(sanitizeSecret(err?.message || 'Media download failed.', this.#token), {
        code: 'download_failed',
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  toJSON() {
    return { mcpUrl: this.mcpUrl };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `[AiboomUxpClient mcpUrl=${this.mcpUrl}]`;
  }
}

module.exports = {
  AIBOOM_SITE_URL,
  AIBOOM_UXP_UTM_URL,
  AiboomUxpClient,
  AiboomUxpError,
  ALLOWED_DIRECT_DOWNLOAD_HOSTS,
  buildSafeFilename,
  decodeAsciiBytes,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_MCP_URL,
  DEFAULT_PRICES_URL,
  extractMediaUrls,
  isDirectDownloadAllowed,
  isValidPositiveCredits,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  MCP_PROTOCOL_VERSION,
  sanitizeSecret,
  toExactArrayBuffer,
  TRUSTED_MCP_HOSTS,
  unwrapMcpResult,
  UXP_MODELS,
  validateHttpsUrl,
};
