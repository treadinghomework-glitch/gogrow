import 'dotenv/config';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.PORT || '3000';
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  throw new Error('PORT must be a number between 1 and 65535.');
}
const url = `http://localhost:${port}/`;

async function isRunning() {
  try {
    const response = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok && (await response.json()).status === 'ok';
  } catch {
    return false;
  }
}

function npm(args, sync = false) {
  const options = { cwd: root, stdio: sync ? 'inherit' : 'ignore', windowsHide: !sync };
  if (process.platform === 'win32') {
    return sync
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], options)
      : spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], { ...options, detached: true });
  }
  return sync ? spawnSync('npm', args, options) : spawn('npm', args, { ...options, detached: true });
}

function openBrowser() {
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  browser.unref();
  browser.on('error', (error) => {
    console.error(`Could not open the browser: ${error.message}. Open ${url} manually.`);
    process.exitCode = 1;
  });
}

if (!await isRunning()) {
  if (!existsSync(path.join(root, 'dist', 'index.html'))) {
    const build = npm(['run', 'build'], true);
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error(`Frontend build failed (${build.status}).`);
  }
  const server = npm(['start']);
  server.unref();
  server.on('error', (error) => {
    console.error(`Could not start GoForGrow: ${error.message}`);
    process.exitCode = 1;
  });
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (await isRunning()) {
      ready = true;
      break;
    }
  }
  if (!ready) {
    throw new Error(`GoForGrow did not start at ${url}. Check that the port is available and run npm start for details.`);
  }
}

openBrowser();
