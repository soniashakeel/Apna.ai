import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from './server.mjs';

async function withServer(options, run) {
  const server = createAppServer({ accessToken: '', ...options });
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
    assert.deepEqual(await health.json(), {
      status: 'ok',
      geminiConfigured: true,
      accessRequired: false,
    });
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
    assert.deepEqual(JSON.parse(upstreamRequest.options.body).generationConfig, {
      temperature: 0.4,
      maxOutputTokens: 8192,
    });
  });
});

test('uses a session-only request key without logging or returning it in errors', async () => {
  const sessionKey = 'session-key-that-must-not-leak';
  const loggedErrors = [];
  const originalError = console.error;
  console.error = (message) => loggedErrors.push(String(message));

  try {
    await withServer({
      apiKey: 'server-key',
      fetchImpl: async (url, options) => {
        assert.match(String(url), /gemini-2\.5-flash:generateContent/);
        assert.equal(options.headers['x-goog-api-key'], sessionKey);
        return new Response(JSON.stringify({
          error: { message: `Invalid key ${sessionKey}` },
        }), { status: 401, headers: { 'content-type': 'application/json' } });
      },
    }, async (origin) => {
      const response = await fetch(`${origin}/api/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-gemini-api-key': sessionKey,
        },
        body: JSON.stringify({
          model: 'gemini-2.5-flash',
          contents: [{
            role: 'user',
            parts: [{ inline_data: { mime_type: 'image/png', data: 'cG5n' } }],
          }],
        }),
      });

      assert.equal(response.status, 502);
      assert.doesNotMatch(JSON.stringify(await response.json()), new RegExp(sessionKey));
      assert.equal(loggedErrors.some((line) => line.includes(sessionKey)), false);
    });
  } finally {
    console.error = originalError;
  }
});

test('rejects invalid multimodal content before forwarding it', async () => {
  let upstreamCalled = false;
  await withServer({
    apiKey: 'server-key',
    fetchImpl: async () => {
      upstreamCalled = true;
      return Response.json({});
    },
  }, async (origin) => {
    const response = await fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ inline_data: { mime_type: '', data: {} } }] }],
      }),
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /invalid or oversized inline data/i);
    assert.equal(upstreamCalled, false);
  });
});

test('protects configured workspaces and caps Gemini response sizes', async () => {
  assert.throws(() => createAppServer({ accessToken: 'too-short' }), /at least 32 characters/);
  let upstreamCalled = false;
  await withServer({
    apiKey: 'server-key',
    accessToken: 'workspace-secret-token-must-be-at-least-32-chars',
    fetchImpl: async () => {
      upstreamCalled = true;
      return Response.json({});
    },
  }, async (origin) => {
    const [health, unauthorized] = await Promise.all([
      fetch(`${origin}/api/health`),
      fetch(`${origin}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{invalid body',
      }),
    ]);
    assert.equal((await health.json()).accessRequired, true);
    assert.equal(unauthorized.status, 401);
    assert.match((await unauthorized.json()).error, /workspace access is protected/i);

    const oversizedGeneration = await fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-apna-access-token': 'workspace-secret-token-must-be-at-least-32-chars',
      },
      body: JSON.stringify({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1_000_000 },
      }),
    });
    assert.equal(oversizedGeneration.status, 400);
    assert.match((await oversizedGeneration.json()).error, /1 and 8192 tokens/);
    assert.equal(upstreamCalled, false);
  });
});
