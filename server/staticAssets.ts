import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function selectAssetEncoding(header: string | undefined, available: readonly string[]): string | undefined {
  if (!header) return undefined;
  const qualities = new Map<string, number>();
  for (const entry of header.split(',')) {
    const [rawName, ...params] = entry.trim().toLowerCase().split(';');
    const name = rawName.trim();
    if (!name) continue;
    const quality = params.find((param) => param.trim().startsWith('q='));
    const value = quality ? Number(quality.trim().slice(2)) : 1;
    if (Number.isFinite(value) && value >= 0 && value <= 1) qualities.set(name, value);
  }
  let selected: string | undefined;
  let best = 0;
  for (const encoding of available) {
    const quality = qualities.get(encoding) ?? qualities.get('*') ?? 0;
    if (quality > best) {
      selected = encoding;
      best = quality;
    }
  }
  return selected;
}

export function compressStaticFiles(directory: string): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      compressStaticFiles(file);
      continue;
    }
    if (!entry.isFile() || !contentTypes[path.extname(entry.name)]) continue;
    const source = fs.readFileSync(file);
    if (source.length < 1024) continue;
    const variants = {
      br: brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
      gz: gzipSync(source, { level: 9 }),
    };
    for (const [extension, compressed] of Object.entries(variants)) {
      if (compressed.length < source.length) fs.writeFileSync(`${file}.${extension}`, compressed);
    }
  }
}

export function sendPrecompressedAsset(
  directory: string, req: Request, res: Response, next: NextFunction, assetPath = req.path
): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(assetPath);
  } catch {
    return false;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const original = path.resolve(directory, relative);
  if (!original.startsWith(`${directory}${path.sep}`)) return false;
  const contentType = contentTypes[path.extname(original)];
  if (!contentType) return false;
  res.vary('Accept-Encoding');
  const encoding = selectAssetEncoding(req.headers['accept-encoding'], ['br', 'gzip']);
  const compressed = encoding && `${original}.${encoding === 'br' ? 'br' : 'gz'}`;
  if (!compressed || !fs.existsSync(compressed)) return false;
  res.type(contentType);
  res.setHeader('Content-Encoding', encoding!);
  if (path.basename(original) === 'index.html' || path.basename(original) === 'sw.js' ||
      path.basename(original) === 'manifest.webmanifest' || path.basename(original) === 'registerSW.js') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  } else if (path.dirname(original) === path.join(directory, 'assets') &&
             /-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(path.basename(original))) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=604800');
  }
  res.sendFile(compressed, (error) => { if (error) next(error); });
  return true;
}

export function precompressedAssets(directory: string): RequestHandler {
  return (req, res, next) => {
    if (!sendPrecompressedAsset(directory, req, res, next)) next();
  };
}
