import test from 'node:test';
import assert from 'node:assert/strict';
import { createLabServer } from '../dev-server.mjs';

async function withServer(run) {
  const server = createLabServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('serves the lab and local modules with restrictive security headers', async () => {
  await withServer(async base => {
    const response = await fetch(base);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /不是正式测评/);
    for (const path of ['/src/scene.js', '/src/working-memory-engine.js']) {
      const module = await fetch(`${base}${path}`);
      assert.equal(module.status, 200);
      assert.match(module.headers.get('content-type'), /javascript/);
    }
  });
});

test('does not expose configuration, tests, arbitrary files or write routes', async () => {
  await withServer(async base => {
    for (const path of ['/package.json', '/dev-server.mjs', '/tests/server.test.js', '/.env', '/%2e%2e/package.json']) {
      assert.equal((await fetch(`${base}${path}`)).status, 404, path);
    }
    const post = await fetch(base, { method: 'POST', body: 'no-write' });
    assert.equal(post.status, 405);
    assert.equal((await fetch(base, { method: 'HEAD' })).status, 200);
  });
});
