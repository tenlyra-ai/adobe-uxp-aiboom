import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import clientMod from '../mcpClient.js';
import mainMod from '../main.js';

const {
  AiboomUxpClient,
  buildSafeFilename,
  decodeAsciiBytes,
  isValidPositiveCredits,
  sanitizeSecret,
  UXP_MODELS,
  validateHttpsUrl,
} = clientMod;
const { loadSavedToken, openExternalWithResult, persistToken, prependListItem, writeAssetToFolder } = mainMod;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('adobe-uxp-aiboom manifests, security & host compatibility', () => {
  it('ships separate single-host Adobe UXP v5 manifests with Exchange plugin IDs, icons, and Premiere Pro 25.6+ / Photoshop 24.4+ compatibility', () => {
    const pr = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assert.equal(pr.id, '8bfb105c');
    assert.equal(pr.version, '1.0.1');
    assert.equal(pr.manifestVersion, 5);
    assert.equal(pr.host.app, 'premierepro');
    assert.equal(pr.host.minVersion, '25.6.0');
    assert.ok(Array.isArray(pr.icons) && pr.icons.length > 0);
    assert.ok(Array.isArray(pr.entrypoints[0].icons) && pr.entrypoints[0].icons.length > 0);
    assert.equal(pr.requiredPermissions.localFileSystem, 'request');
    assert.deepEqual(pr.requiredPermissions.network.domains, [
      'https://aiboom.ai',
      'https://getaireels.com',
      'https://media.getaireels.com',
    ]);

    const ps = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.photoshop.json'), 'utf8'));
    assert.equal(ps.id, '0eb8a251');
    assert.equal(ps.version, '1.0.1');
    assert.equal(ps.manifestVersion, 5);
    assert.equal(ps.host.app, 'PS');
    assert.equal(ps.host.minVersion, '24.4.0');
    assert.ok(Array.isArray(ps.icons) && ps.icons.length > 0);
    assert.ok(Array.isArray(ps.entrypoints[0].icons) && ps.entrypoints[0].icons.length > 0);

    for (const icon of ['icons/icon-23.png', 'icons/icon-23@2x.png', 'icons/icon-48.png', 'icons/icon-48@2x.png']) {
      assert.ok(fs.existsSync(path.join(ROOT, icon)), `missing icon ${icon}`);
    }
  });

  it('validates positive credits strictly, decodes token bytes without TextDecoder, uses insertBefore, and keeps #token private', async () => {
    assert.equal(isValidPositiveCredits(null), false);
    assert.equal(isValidPositiveCredits(''), false);
    assert.equal(isValidPositiveCredits(0), false);
    assert.equal(isValidPositiveCredits(-10), false);
    assert.equal(isValidPositiveCredits(25), true);

    const bytes = new Uint8Array([...Buffer.from('mcp_1234567890abcdef1234567890abcdef', 'ascii')]);
    assert.equal(decodeAsciiBytes(bytes), 'mcp_1234567890abcdef1234567890abcdef');
    const loaded = await loadSavedToken({ async getItem() { return bytes; } });
    assert.equal(loaded, 'mcp_1234567890abcdef1234567890abcdef');

    // insertBefore compatibility helper (Photoshop 24.4+ safe — no Element.prepend)
    const fakeList = {
      children: [],
      get firstChild() { return this.children[0] || null; },
      appendChild(el) { this.children.push(el); },
      insertBefore(el, ref) { this.children.splice(this.children.indexOf(ref), 0, el); },
    };
    prependListItem(fakeList, 'first');
    prependListItem(fakeList, 'second');
    assert.deepEqual(fakeList.children, ['second', 'first']);

    const secretTok = 'mcp_1234567890abcdef1234567890abcdef';
    const client = new AiboomUxpClient({ apiToken: secretTok });
    assert.equal(JSON.stringify(client).includes(secretTok), false);
    assert.equal(inspect(client).includes(secretTok), false);
    assert.equal(Object.keys(client).includes('_token'), false);

    for (const bad of ['http://aiboom.ai/mcp', 'https://127.0.0.1/x.png', 'https://169.254.169.254/meta', 'https://[::ffff:127.0.0.1]/a.png']) {
      assert.throws(() => validateHttpsUrl(bad));
    }
    const safeName = buildSafeFilename({ modelId: '../../etc', jobId: 'a/b\\c', kind: 'video', url: 'https://media.getaireels.com/v/out.mp4' });
    assert.match(safeName, /^aiboom_[a-zA-Z0-9_-]+\.mp4$/);
  });

  it('enforces MCP initialize handshake, streaming caps, external-host & unbounded-download guards, and ArrayBuffer File.write', async () => {
    const secretTok = 'mcp_99998888777766665555444433332222';
    assert.equal(sanitizeSecret(`Error with Bearer ${secretTok}`, secretTok).includes(secretTok), false);

    // notifications/initialized HTTP 500 AND HTTP 200 JSON-RPC error must both propagate
    const badInitClient = new AiboomUxpClient({
      apiToken: secretTok,
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(init.body);
        if (body.method === 'initialize') {
          return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) };
        }
        return { ok: false, status: 500, headers: new Headers(), text: async () => JSON.stringify({ error: 'init notification failed' }) };
      },
    });
    await assert.rejects(() => badInitClient.catalog(), /init notification failed/i);

    const jsonRpcErrInitClient = new AiboomUxpClient({
      apiToken: secretTok,
      fetchImpl: async (_u, init) => {
        const body = JSON.parse(init.body);
        if (body.method === 'initialize') {
          return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'notification rejected' } }),
        };
      },
    });
    await assert.rejects(
      () => jsonRpcErrInitClient.catalog(),
      (err) => /notification rejected/i.test(err.message) && err.statusCode === 502,
    );

    // MCP Streamable HTTP: SSE batch id matching, 404 session-expiry re-init, and foreign-id rejection
    const seenSessions = [];
    let uxpInits = 0;
    let expireOnce = true;
    const sseClient = new AiboomUxpClient({
      apiToken: secretTok,
      fetchImpl: async (_u, init) => {
        seenSessions.push(init.headers['Mcp-Session-Id'] || null);
        const body = JSON.parse(init.body);
        if (body.method === 'initialize') {
          uxpInits += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'mcp-session-id': `sess_uxp_${uxpInits}`, 'content-type': 'application/json' }),
            text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }),
          };
        }
        if (body.method === 'notifications/initialized') {
          return { ok: true, status: 202, headers: new Headers(), text: async () => '' };
        }
        if (expireOnce) {
          expireOnce = false;
          return { ok: false, status: 404, headers: new Headers(), text: async () => '{"error":"session expired"}' };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          text: async () =>
            `event: message\ndata: [{"jsonrpc":"2.0","id":999,"result":{"wrong":true}},{"jsonrpc":"2.0","id":${body.id},"result":{"structuredContent":{"ok":true}}}]\n\n`,
        };
      },
    });
    assert.deepEqual(await sseClient.catalog(), { ok: true });
    assert.equal(uxpInits, 2);
    assert.deepEqual(seenSessions, [null, 'sess_uxp_1', 'sess_uxp_1', null, 'sess_uxp_2', 'sess_uxp_2']);

    const foreignClient = new AiboomUxpClient({
      apiToken: secretTok,
      skipInitialize: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: 888, result: { structuredContent: { ok: true } } }),
      }),
    });
    await assert.rejects(() => foreignClient.catalog(), /mismatched JSON-RPC response id/i);

    // openExternalWithResult handles Adobe UXP error string return, throws, and success ""
    const errRes = await openExternalWithResult({ async openExternal() { return 'Blocked by OS policy'; } }, 'https://media.getaireels.com/x.mp4');
    assert.deepEqual(errRes, { opened: false, error: 'Blocked by OS policy' });
    const okRes = await openExternalWithResult({ async openExternal() { return ''; } }, 'https://media.getaireels.com/x.mp4');
    assert.deepEqual(okRes, { opened: true, error: '' });
    const missingShellRes = await openExternalWithResult(null, 'https://media.getaireels.com/x.mp4');
    assert.equal(missingShellRes.opened, false);

    let readerCancelled = false;
    const client = new AiboomUxpClient({
      apiToken: secretTok,
      skipInitialize: true,
      sleep: async () => {},
      fetchImpl: async (url) => {
        if (url === 'https://media.getaireels.com/v/broll.mp4') {
          const chunks = [new Uint8Array([0, 0, 0, 24]), new Uint8Array([102, 116, 121, 112])];
          let idx = 0;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            body: {
              getReader() {
                return {
                  async read() { return idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true }; },
                  async cancel() {},
                };
              },
            },
          };
        }
        if (url === 'https://media.getaireels.com/v/unbounded_stream.mp4') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            body: {
              getReader() {
                return {
                  async read() { return { done: false, value: new Uint8Array(600) }; },
                  async cancel() { readerCancelled = true; },
                };
              },
            },
          };
        }
        if (url === 'https://media.getaireels.com/v/no_reader_no_len.mp4') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => new ArrayBuffer(10),
          };
        }
        if (url === 'https://media.getaireels.com/v/redirect.mp4') {
          return { ok: false, status: 302, headers: new Headers({ location: 'https://127.0.0.1/secret' }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    // External signed R2 host cleanly raises external_media_host so UI triggers browser fallback instead of losing paid asset
    await assert.rejects(
      () => client.downloadMediaBuffer('https://acct123.r2.cloudflarestorage.com/bucket/clip.mp4'),
      (err) => err.code === 'external_media_host',
    );

    // No streaming reader AND no Content-Length -> refuses unbounded arrayBuffer allocation!
    await assert.rejects(
      () => client.downloadMediaBuffer('https://media.getaireels.com/v/no_reader_no_len.mp4'),
      (err) => err.code === 'unbounded_download',
    );

    // Streaming cap aborts mid-stream
    await assert.rejects(() => client.downloadMediaBuffer('https://media.getaireels.com/v/unbounded_stream.mp4', { maxBytes: 1000 }), /exceeded limit/i);
    assert.equal(readerCancelled, true);

    // Redirect blocked
    await assert.rejects(() => client.downloadMediaBuffer('https://media.getaireels.com/v/redirect.mp4'), /redirect/i);

    // Valid download returns ArrayBuffer and writes ArrayBuffer to UXP File.write
    const arrayBuf = await client.downloadMediaBuffer('https://media.getaireels.com/v/broll.mp4');
    assert.ok(arrayBuf instanceof ArrayBuffer);
    let writtenData = null;
    const savedPath = await writeAssetToFolder({
      folder: {
        async createFile(name) {
          return { nativePath: `/project/${name}`, async write(d) { writtenData = d; } };
        },
      },
      filename: 'aiboom_kling45_job1.mp4',
      bytes: arrayBuf,
      formats: { binary: 'binary' },
    });
    assert.equal(savedPath, '/project/aiboom_kling45_job1.mp4');
    assert.ok(writtenData instanceof ArrayBuffer);
    assert.equal(await persistToken(null, secretTok), false);
    assert.equal(UXP_MODELS.video.find((m) => m.id === 'vivix_w12').maxSeconds, 15);
  });
});
