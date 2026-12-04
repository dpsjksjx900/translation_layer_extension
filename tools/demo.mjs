import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const types = {'index.html': 'text/html', 'viewer.html': 'text/html', 'demo.css': 'text/css',
  'demo.js': 'text/javascript', 'originals/page-a.png': 'image/png', 'originals/page-b.png': 'image/png'};
export function demoServer() {
  return createServer(async (request, response) => {
    const path = request.url.split('?')[0].slice(1) || 'index.html';
    if (!Object.hasOwn(types, path)) { response.writeHead(404).end(); return; }
    try {
      const body = await readFile(new URL('../examples/' + path, import.meta.url));
      response.writeHead(200, {'Content-Type': types[path]}).end(body);
    } catch { response.writeHead(500).end(); }
  });
}
if (process.argv[1]?.endsWith('demo.mjs')) {
  demoServer().listen(8765, '127.0.0.1', () => console.log('Demo: http://127.0.0.1:8765/'));
}

