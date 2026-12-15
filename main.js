'use strict';

/**
 * Adobe UXP v5 Panel Controller for Premiere Pro 25.6+ & Photoshop 24.4+.
 * - Pure-JS token byte decoding (no TextDecoder dependency — Premiere UXP safe)
 * - DOM Level 1 insertBefore (no Element.prepend — Photoshop 24.4+ safe)
 * - Strict monotonic quoteRequestSeq so stale quotes never re-enable Generate
 * - Graceful 1-click browser download fallback when signed R2/CDN host is outside manifest domains
 */

const {
  AIBOOM_UXP_UTM_URL,
  AiboomUxpClient,
  buildSafeFilename,
  decodeAsciiBytes,
  isValidPositiveCredits,
  sanitizeSecret,
  toExactArrayBuffer,
  UXP_MODELS,
  validateHttpsUrl,
} = require('./mcpClient.js');

function getUxpModules() {
  try {
    const uxp = require('uxp');
    return {
      fs: uxp.storage.localFileSystem,
      formats: uxp.storage.formats,
      secureStorage: uxp.storage.secureStorage || null,
      shell: uxp.shell || null,
    };
  } catch {
    return { fs: null, formats: null, secureStorage: null, shell: null };
  }
}

const TOKEN_STORAGE_KEY = 'aiboom_mcp_token_v1';

async function loadSavedToken(secureStorage) {
  if (!secureStorage) return '';
  try {
    const bytes = await secureStorage.getItem(TOKEN_STORAGE_KEY);
    return decodeAsciiBytes(bytes).trim();
  } catch {
    return '';
  }
}

async function persistToken(secureStorage, token) {
  if (!secureStorage) return false;
  await secureStorage.setItem(TOKEN_STORAGE_KEY, token);
  return true;
}

/**
 * Writes binary media strictly as an ArrayBuffer (Adobe UXP File.write binary contract)
 * into the user-selected folder with overwrite: false.
 */
async function writeAssetToFolder({ folder, filename, bytes, formats }) {
  if (!folder || typeof folder.createFile !== 'function') {
    throw new Error('Select a local output folder first.');
  }
  const arrayBuffer = toExactArrayBuffer(bytes);
  const file = await folder.createFile(filename, { overwrite: false });
  await file.write(arrayBuffer, formats ? { format: formats.binary } : undefined);
  return file.nativePath || filename;
}

function prependListItem(listEl, li) {
  if (listEl.firstChild) {
    listEl.insertBefore(li, listEl.firstChild);
  } else {
    listEl.appendChild(li);
  }
}

/**
 * Open a signed media URL via Adobe UXP shell.openExternal and return `{ opened, error }`.
 * Adobe UXP returns "" on success or a non-empty error string if the browser could not be opened.
 */
async function openExternalWithResult(shell, url) {
  if (!shell || typeof shell.openExternal !== 'function') {
    return { opened: false, error: 'UXP shell.openExternal is unavailable; copy the URL manually.' };
  }
  try {
    const res = await shell.openExternal(url);
    if (typeof res === 'string' && res.trim()) {
      return { opened: false, error: res.trim() };
    }
    return { opened: true, error: '' };
  } catch (err) {
    return { opened: false, error: err?.message || 'Browser launch failed.' };
  }
}

function initPanel() {
  if (typeof document === 'undefined') return;

  const { fs, formats, secureStorage, shell } = getUxpModules();
  const els = {
    tokenInput: document.getElementById('tokenInput'),
    saveTokenBtn: document.getElementById('saveTokenBtn'),
    getTokenBtn: document.getElementById('getTokenBtn'),
    chooseFolderBtn: document.getElementById('chooseFolderBtn'),
    folderLabel: document.getElementById('folderLabel'),
    tabs: [...document.querySelectorAll('.tab')],
    modelSelect: document.getElementById('modelSelect'),
    videoOptions: document.getElementById('videoOptions'),
    secondsInput: document.getElementById('secondsInput'),
    resolutionSelect: document.getElementById('resolutionSelect'),
    aspectWrap: document.getElementById('aspectWrap'),
    aspectSelect: document.getElementById('aspectSelect'),
    refUrlWrap: document.getElementById('refUrlWrap'),
    refUrlInput: document.getElementById('refUrlInput'),
    promptInput: document.getElementById('promptInput'),
    quoteBox: document.getElementById('quoteBox'),
    quoteBtn: document.getElementById('quoteBtn'),
    generateBtn: document.getElementById('generateBtn'),
    statusBox: document.getElementById('statusBox'),
    savedFilesList: document.getElementById('savedFilesList'),
  };

  let currentKind = 'video';
  let outputFolder = null;
  let lastQuote = null;
  let quoteRequestSeq = 0;
  let busy = false;

  function setStatus(msg, level = 'muted') {
    els.statusBox.className = `status ${level}`;
    els.statusBox.textContent = sanitizeSecret(msg, els.tokenInput.value.trim());
  }

  function clearQuote() {
    quoteRequestSeq += 1; // Invalidates any in-flight quote response!
    lastQuote = null;
    els.quoteBox.classList.add('hidden');
    els.generateBtn.disabled = true;
  }

  function selectedModelSpec() {
    const list = UXP_MODELS[currentKind] || [];
    return list.find((m) => m.id === els.modelSelect.value) || list[0] || null;
  }

  function populateModels(kind) {
    const list = UXP_MODELS[kind] || [];
    els.modelSelect.innerHTML = '';
    for (const m of list) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.name} (${m.clubLabel})`;
      els.modelSelect.appendChild(opt);
    }
    els.videoOptions.classList.toggle('hidden', kind !== 'video');
    els.aspectWrap.classList.toggle('hidden', kind === 'audio');
    els.refUrlWrap.classList.toggle('hidden', kind === 'audio');
    syncModelDetails();
    clearQuote();
  }

  function syncModelDetails() {
    const selected = selectedModelSpec();
    if (!selected) return;

    if (currentKind === 'video') {
      els.resolutionSelect.innerHTML = '';
      for (const r of selected.resolutions || []) {
        const opt = document.createElement('option');
        opt.value = r;
        opt.textContent = r;
        if (r === selected.defaultResolution) opt.selected = true;
        els.resolutionSelect.appendChild(opt);
      }
      els.secondsInput.min = String(selected.minSeconds || 5);
      els.secondsInput.max = String(selected.maxSeconds || 15);
      els.secondsInput.value = String(selected.defaultSeconds || 5);
    }

    if (currentKind !== 'audio') {
      els.aspectSelect.innerHTML = '';
      for (const a of selected.aspects || []) {
        const opt = document.createElement('option');
        opt.value = a;
        opt.textContent = a;
        els.aspectSelect.appendChild(opt);
      }
    }
    clearQuote();
  }

  function readRequestParams() {
    const spec = selectedModelSpec();
    const refRaw = (els.refUrlInput.value || '').trim();
    const imageUrls = currentKind !== 'audio' && refRaw ? [validateHttpsUrl(refRaw)] : [];
    let seconds;
    if (currentKind === 'video') {
      seconds = Number(els.secondsInput.value || spec?.defaultSeconds || 5);
      if (!Number.isInteger(seconds) || seconds < (spec?.minSeconds || 2) || seconds > (spec?.maxSeconds || 45)) {
        throw new Error(`${spec?.name || 'Model'} supports durations between ${spec?.minSeconds}s and ${spec?.maxSeconds}s.`);
      }
    }
    return {
      kind: currentKind,
      modelId: els.modelSelect.value,
      seconds,
      resolution: currentKind === 'video' ? els.resolutionSelect.value : undefined,
      aspect: currentKind !== 'audio' ? els.aspectSelect.value : undefined,
      prompt: (els.promptInput.value || '').trim(),
      imageUrls,
    };
  }

  function quoteSignature(params) {
    return JSON.stringify({
      kind: params.kind,
      modelId: params.modelId,
      seconds: params.seconds,
      resolution: params.resolution,
      aspect: params.aspect,
      imageUrls: params.imageUrls,
    });
  }

  function buildClient() {
    return new AiboomUxpClient({ apiToken: els.tokenInput.value.trim() });
  }

  function addBrowserFallbackEntry(filename, mediaUrl) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'secondary';
    btn.textContent = `Open ${filename} in Browser`;
    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.readOnly = true;
    urlInput.value = mediaUrl;
    urlInput.style.marginTop = '4px';
    urlInput.setAttribute('aria-label', `Copyable download URL for ${filename}`);

    btn.addEventListener('click', async () => {
      const outcome = await openExternalWithResult(shell, mediaUrl);
      if (!outcome.opened) {
        setStatus(`Could not open browser (${outcome.error}). Copy the full signed URL from the box below.`, 'err');
      } else {
        setStatus(`Opened ${filename} in your default browser.`, 'ok');
      }
    });
    li.appendChild(btn);
    li.appendChild(urlInput);
    prependListItem(els.savedFilesList, li);
  }

  loadSavedToken(secureStorage).then((tok) => {
    if (tok) {
      els.tokenInput.value = tok;
      setStatus('Loaded saved aiboom MCP token from UXP Secure Storage.', 'ok');
    }
  });

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      els.tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      currentKind = tab.dataset.kind;
      populateModels(currentKind);
    });
  });

  els.modelSelect.addEventListener('change', syncModelDetails);
  els.secondsInput.addEventListener('input', clearQuote);
  els.resolutionSelect.addEventListener('change', clearQuote);
  els.aspectSelect.addEventListener('change', clearQuote);
  els.refUrlInput.addEventListener('input', clearQuote);

  els.saveTokenBtn.addEventListener('click', async () => {
    const tok = els.tokenInput.value.trim();
    if (!tok) return setStatus('Enter your aiboom MCP token first.', 'err');
    try {
      const client = buildClient();
      setStatus('Verifying token against aiboom.ai/mcp...');
      await client.catalog();
      const persisted = await persistToken(secureStorage, tok);
      setStatus(
        persisted
          ? 'Token verified and saved in UXP Secure Storage.'
          : 'Token verified for this session only (UXP Secure Storage is unavailable in this host).',
        'ok',
      );
    } catch (err) {
      setStatus(err.message || 'Token verification failed.', 'err');
    }
  });

  els.getTokenBtn.addEventListener('click', () => {
    if (shell && typeof shell.openExternal === 'function') {
      shell.openExternal(`${AIBOOM_UXP_UTM_URL}#mcp`);
    } else {
      setStatus(`Open ${AIBOOM_UXP_UTM_URL}#mcp in your browser to create a free token (45 credits).`);
    }
  });

  els.chooseFolderBtn.addEventListener('click', async () => {
    if (!fs) return setStatus('UXP localFileSystem unavailable outside Adobe host.', 'err');
    try {
      const picked = await fs.getFolder();
      if (picked) {
        outputFolder = picked;
        els.folderLabel.textContent = `Output folder: ${picked.nativePath || picked.name}`;
        setStatus('Output folder ready. Generated assets will save here for timeline drag-and-drop.', 'ok');
      }
    } catch (err) {
      setStatus(`Folder selection cancelled: ${err.message}`, 'err');
    }
  });

  els.quoteBtn.addEventListener('click', async () => {
    if (busy) return;
    const reqSeq = ++quoteRequestSeq;
    try {
      busy = true;
      const params = readRequestParams();
      const sig = quoteSignature(params);
      const client = buildClient();
      setStatus('Fetching exact MCP credit quote from aiboom.ai/mcp...');
      const q = await client.quote({
        modelId: params.modelId,
        seconds: params.seconds,
        aspect: params.aspect,
        resolution: params.resolution,
        refCount: params.imageUrls.length,
      });
      // Ignore stale quote response if user changed any form field while request was in flight!
      if (reqSeq !== quoteRequestSeq) return;
      if (!q.quoteToken || !isValidPositiveCredits(q.credits)) {
        throw new Error('Server quote returned an invalid credit amount or missing quoteToken.');
      }
      const ttlMs = Math.min(10 * 60_000, Number(q.expiresInSec || 600) * 1000);
      lastQuote = {
        quote: q,
        signature: sig,
        expiresAt: Date.now() + ttlMs,
      };
      els.quoteBox.textContent = `Confirmed MCP Quote: ${q.name || params.modelId} · ${q.credits} credits (valid 10 min). Click "2. Confirm & Generate" to spend ${q.credits} credits.`;
      els.quoteBox.classList.remove('hidden');
      els.generateBtn.disabled = false;
      setStatus('Quote ready. Zero credits spent until you click "2. Confirm & Generate".', 'ok');
    } catch (err) {
      if (reqSeq === quoteRequestSeq) {
        clearQuote();
        setStatus(err.message || 'Quote failed.', 'err');
      }
    } finally {
      busy = false;
    }
  });

  els.generateBtn.addEventListener('click', async () => {
    if (busy) return;
    try {
      busy = true;
      const params = readRequestParams();
      if (!params.prompt) {
        setStatus('Enter a prompt before generating.', 'err');
        return;
      }
      if (!outputFolder) {
        setStatus('Choose an output folder first so the rendered file saves directly to your project.', 'err');
        return;
      }

      if (!lastQuote || lastQuote.signature !== quoteSignature(params) || Date.now() >= lastQuote.expiresAt) {
        clearQuote();
        setStatus('Parameters changed or quote expired. Click "1. Get Exact Quote" first to confirm credit cost.', 'err');
        return;
      }

      const quoteObj = lastQuote.quote;
      clearQuote();

      const client = buildClient();
      setStatus(`Starting ${quoteObj.name || params.modelId} (${quoteObj.credits} MCP credits)...`);
      const started = await client.start({
        quoteToken: quoteObj.quoteToken,
        prompt: params.prompt,
        imageUrls: params.imageUrls,
      });

      const jobId = started.jobId || started.taskId;
      const finished = await client.waitForJob(jobId, {
        onProgress: (state) => setStatus(`Rendering (${jobId}): ${state}...`),
      });
      if (!finished.mediaUrls || finished.mediaUrls.length === 0) {
        throw new Error(`Job ${jobId} finished without downloadable media files.`);
      }

      let savedCount = 0;
      let browserFallbackCount = 0;
      for (let i = 0; i < finished.mediaUrls.length; i += 1) {
        const mediaUrl = finished.mediaUrls[i];
        const filename = buildSafeFilename({
          modelId: params.modelId,
          jobId,
          kind: params.kind,
          index: i,
          url: mediaUrl,
        });
        setStatus(`Downloading asset ${i + 1}/${finished.mediaUrls.length}...`);
        try {
          const arrayBuffer = await client.downloadMediaBuffer(mediaUrl, { kind: params.kind });
          await writeAssetToFolder({ folder: outputFolder, filename, bytes: arrayBuffer, formats });
          const li = document.createElement('li');
          li.textContent = `${filename} (saved to project folder)`;
          prependListItem(els.savedFilesList, li);
          savedCount += 1;
        } catch (dlErr) {
          // Never lose a paid generation when the signed URL lives on an external R2/CDN host outside manifest domains!
          addBrowserFallbackEntry(filename, mediaUrl);
          browserFallbackCount += 1;
        }
      }

      const spent = started.creditsSpent ?? quoteObj.credits;
      if (browserFallbackCount > 0) {
        setStatus(
          `Done (${spent} credits · job ${jobId}): saved ${savedCount} file(s) locally; ${browserFallbackCount} external signed link(s) ready via the "Open in Browser" button below.`,
          'ok',
        );
      } else {
        setStatus(`Saved ${savedCount} file(s) (${spent} credits spent). Ready for drag-and-drop!`, 'ok');
      }
    } catch (err) {
      setStatus(err.message || 'Generation failed.', 'err');
    } finally {
      busy = false;
    }
  });

  populateModels('video');
}

if (typeof document !== 'undefined') {
  initPanel();
}

module.exports = {
  initPanel,
  loadSavedToken,
  openExternalWithResult,
  persistToken,
  prependListItem,
  writeAssetToFolder,
};
