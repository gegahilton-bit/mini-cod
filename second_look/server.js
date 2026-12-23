// Serves the app to the browser on this computer. It needs nothing but Node.
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import { totalmem } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8642);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// The sites that pages written by a model may load something from are in preview.html. Its policy leaves a gap, though: a link that
// makes Chrome or Edge fetch another page ahead. Since version 152 they hold a page to this list in everything it does.
const PREVIEW = path.join(ROOT, 'preview.html');
const SITES = [...new Set(readFileSync(PREVIEW, 'utf8').match(/https:\/\/[\w.-]+/g))].map((site) => `"${site}/*"`).join(' ');

const server = http.createServer(async (request, response) => {
  const send = (status, text, headers = {}) => {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers }).end(text);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, 'Only GET is supported');

  // Browsers keep chats per address, so 127.0.0.1 and localhost would each have their own.
  const host = request.headers.host ?? '';
  if (host.startsWith('127.0.0.1')) return send(302, '', { Location: `http://localhost:${PORT}${request.url}` });

  let name;
  try {
    name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    return send(400, 'Bad address');
  }
  // The app uses this to suggest a model that fits. A browser can only guess.
  if (name === '/system') {
    const computer = { memoryGB: Math.round(totalmem() / 2 ** 30), appleChip: process.platform === 'darwin' && process.arch === 'arm64' };
    return send(200, JSON.stringify(computer), { 'Content-Type': 'application/json' });
  }

  const file = path.join(ROOT, name.endsWith('/') ? `${name}index.html` : name);
  const info = file.startsWith(ROOT + path.sep) && !name.includes('\0') && (await stat(file).catch(() => null));
  if (!info || !info.isFile()) return send(404, 'Not found');
  response.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "frame-ancestors 'self'",
    'X-Content-Type-Options': 'nosniff',
    ...(file === PREVIEW && { 'Connection-Allowlist': `(${SITES});redirects=allow` }),
  });
  if (request.method === 'HEAD') return response.end();
  pipeline(createReadStream(file), response, () => {});
});

function stop(...lines) {
  for (const line of lines) console.error(line);
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) stop(`PORT has to be a number from 1 to 65535, not “${process.env.PORT}”.`);

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    stop(`Port ${PORT} is already in use. If Second Look is already running, open http://localhost:${PORT}`,
      'To use a different port, set the PORT environment variable. Each port keeps its own chats.');
  }
  stop(`The app cannot be served at port ${PORT}: ${error.message}`, 'Set the PORT environment variable to use a different port, such as 8642.');
});

server.listen(PORT, HOST, () => {
  console.log(`Second Look is running. Open http://localhost:${PORT}`);
  console.log('Press Ctrl+C to stop it.');
});
