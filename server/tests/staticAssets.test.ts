import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import express from 'express';
import { compressStaticFiles, precompressedAssets, selectAssetEncoding, sendPrecompressedAsset } from '../staticAssets.ts';

export async function runStaticAssetsTests(): Promise<void> {
  assert.equal(selectAssetEncoding('gzip, br;q=0', ['br', 'gzip']), 'gzip');
  assert.equal(selectAssetEncoding('br;q=0.2, gzip;q=0.8', ['br', 'gzip']), 'gzip');
  assert.equal(selectAssetEncoding('*;q=0.5, br;q=0', ['br', 'gzip']), 'gzip');
  assert.equal(selectAssetEncoding('identity', ['br', 'gzip']), undefined);
  assert.equal(selectAssetEncoding(undefined, ['br', 'gzip']), undefined);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goforgrow-static-'));
  let server: http.Server | undefined;
  try {
    fs.mkdirSync(path.join(directory, 'assets'));
    const html = '<!doctype html><title>GoForGrow</title>' + 'dashboard '.repeat(300);
    const js = 'console.log("GoForGrow");'.repeat(200);
    fs.writeFileSync(path.join(directory, 'index.html'), html);
    fs.writeFileSync(path.join(directory, 'assets', 'app-12345678.js'), js);
    fs.writeFileSync(path.join(directory, 'assets', 'tiny.js'), 'tiny');
    compressStaticFiles(directory);
    assert.ok(fs.statSync(path.join(directory, 'index.html.br')).size < Buffer.byteLength(html));
    assert.ok(fs.statSync(path.join(directory, 'assets', 'app-12345678.js.gz')).size < Buffer.byteLength(js));
    assert.ok(!fs.existsSync(path.join(directory, 'assets', 'tiny.js.gz')));

    const app = express();
    app.use(precompressedAssets(directory));
    app.use(express.static(directory));
    app.get('*', (req, res, next) => {
      if (sendPrecompressedAsset(directory, req, res, next, 'index.html')) return;
      res.sendFile(path.join(directory, 'index.html'));
    });
    server = await new Promise<http.Server>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const request = (route: string, encoding: string, method = 'GET') => fetch(`${base}${route}`, {
      method, headers: { 'accept-encoding': encoding },
    });
    const raw = (route: string, encoding: string) => new Promise<Buffer>((resolve, reject) => {
      http.get(`${base}${route}`, { headers: { 'accept-encoding': encoding } }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      }).on('error', reject);
    });

    const br = await request('/', 'gzip, br');
    assert.equal(br.headers.get('content-encoding'), 'br');
    assert.equal(br.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(br.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
    assert.match(br.headers.get('vary') || '', /Accept-Encoding/i);
    assert.equal(brotliDecompressSync(await raw('/', 'gzip, br')).toString(), html);

    const gzip = await request('/assets/app-12345678.js', 'gzip');
    assert.equal(gzip.headers.get('content-encoding'), 'gzip');
    assert.equal(gzip.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(gunzipSync(await raw('/assets/app-12345678.js', 'gzip')).toString(), js);

    const identity = await request('/assets/app-12345678.js', 'identity');
    assert.equal(identity.headers.get('content-encoding'), null);
    assert.equal(await identity.text(), js);
    const head = await request('/assets/app-12345678.js', 'br', 'HEAD');
    assert.equal(head.headers.get('content-encoding'), 'br');
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const fallback = await request('/dashboard', 'br');
    assert.equal(fallback.headers.get('content-encoding'), 'br');
    assert.equal(brotliDecompressSync(await raw('/dashboard', 'br')).toString(), html);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
