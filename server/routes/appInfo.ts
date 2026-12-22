import fs from 'node:fs';
import path from 'node:path';
import type { Router } from 'express';
import {
  APP_GITHUB_REPO,
  APP_NAME,
  APP_RELEASE_NOTES,
  APP_VERSION,
  APP_WINDOWS_INSTALL_DIR,
} from '../../src/shared/appVersion.ts';
import { notFound } from './requestHandlers.ts';

export function registerAppInfoRoutes(router: Router): void {
  const serverBootBuildId = `${APP_VERSION}-${Date.now().toString(36)}`;
  router.get('/app-version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    let buildId = serverBootBuildId;
    try {
      const distIndex = path.resolve(process.cwd(), 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        const stat = fs.statSync(distIndex);
        buildId = `${APP_VERSION}-${Math.floor(stat.mtimeMs).toString(36)}-${stat.size}`;
      }
    } catch {
      // Fallback to boot build ID
    }

    return res.json({
      name: APP_NAME,
      version: APP_VERSION,
      buildId,
      repository: APP_GITHUB_REPO,
      windowsInstallDir: APP_WINDOWS_INSTALL_DIR,
      releaseNotes: APP_RELEASE_NOTES,
      checkedAt: new Date().toISOString(),
    });
  });

  router.get('/installer/windows', (_req, res) => {
    const installerPath = path.resolve(process.cwd(), 'installer', 'GoForGrow-Install-Update.bat');
    if (!fs.existsSync(installerPath)) {
      return notFound(res, 'Windows installer file not found');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="GoForGrow-Install-Update.bat"');
    return res.sendFile(installerPath);
  });
}

