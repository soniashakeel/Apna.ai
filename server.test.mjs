import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from './server.mjs';

async function withServer(options, run) {
  const server = createAppServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('serves the workspace and reports server-side Gemini configuration', async () => {
  await withServer({ apiKey: 'server-test-key' }, async (origin) => {
    const [page, health] = await Promise.all([
      fetch(origin),
      fetch(`${origin}/api/health`),
    ]);

    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(await page.text(), /apna\.ai/);
    assert.deepEqual(await health.json(), { status: 'ok', geminiConfigured: true });
  });
});

test('rejects invalid chat requests before calling Gemini', async () => {
  let called = false;
  await withServer({
    apiKey: 'test-key',
    fetchImpl: async () => {
      called = true;
      throw new Error('Gemini must not be called for invalid requests');
    },
  }, async (origin) => {
    const response = await fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'not-a-model', contents: [] }),
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /supported Gemini model/);
    assert.equal(called, false);
  });
});

test('forwards only validated Gemini requests and reports upstream failures safely', async () => {
  let upstreamRequest;
  await withServer({
    apiKey: 'test-key',
    fetchImpl: async (url, options) => {
      upstreamRequest = { url: String(url), options };
      return new Response(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Hello from Gemini.' }] } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  }, async (origin) => {
    const response = await fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        generationConfig: { temperature: 0.4 },
      }),
    });

    assert.equal(response.status, 200);
    assert.match((await response.json()).candidates[0].content.parts[0].text, /Hello from Gemini/);
    assert.match(upstreamRequest.url, /gemini-2\.5-flash:generateContent/);
    assert.equal(upstreamRequest.options.headers['x-goog-api-key'], 'test-key');
    assert.deepEqual(JSON.parse(upstreamRequest.options.body).contents, [
      { role: 'user', parts: [{ text: 'Hello' }] },
    ]);
  });
});
