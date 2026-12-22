// A stand-in for a model server. Each route returns { status, type, chunks } or a string body.
import http from 'node:http';

export async function fakeServer(routes) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('access-control-allow-headers', 'authorization, content-type');
    if (request.method === 'OPTIONS') return void response.writeHead(204).end();
    let body = '';
    for await (const piece of request) body += piece;
    const seen = { method: request.method, path: request.url, headers: request.headers, body: body && JSON.parse(body) };
    requests.push(seen);
    const route = routes[request.url];
    const reply = typeof route === 'function' ? route(seen, requests.length) : route;
    if (reply === undefined) {
      response.writeHead(404).end('404 page not found');
      return;
    }
    const { status = 200, type = 'application/json', headers = {}, chunks = [], drop = false } =
      typeof reply === 'string' ? { chunks: [reply] } : Array.isArray(reply) || !('chunks' in reply) ? { chunks: [JSON.stringify(reply)] } : reply;
    response.writeHead(status, { 'content-type': type, ...headers });
    for (const chunk of chunks) {
      if (response.destroyed) return;
      response.write(chunk);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    if (drop) response.destroy();
    else response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

/** Cuts text into pieces of `size` bytes, which can split characters. */
export function shred(text, size) {
  const bytes = Buffer.from(text);
  const chunks = [];
  for (let at = 0; at < bytes.length; at += size) chunks.push(bytes.subarray(at, at + size));
  return chunks;
}

export const jsonLines = (...parts) => parts.map((part) => JSON.stringify(part) + '\n').join('');
export const events = (...parts) => parts.map((part) => `data: ${typeof part === 'string' ? part : JSON.stringify(part)}\n\n`).join('');
