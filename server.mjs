import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicRoot = resolve(root, 'public');
const maxRequestBytes = 24 * 1024 * 1024;
const allowedModels = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
]);
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function jsonResponse(response, statusCode, data) {
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

async function readJsonBody(request) {
  const declaredLength = Number(request.headers['content-length'] || 0);
  if (declaredLength > maxRequestBytes) {
    const error = new Error('Request is too large. Reduce the size of your attachments and try again.');
    error.statusCode = 413;
    throw error;
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > maxRequestBytes) {
      const error = new Error('Request is too large. Reduce the size of your attachments and try again.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('The request body must be valid JSON.');
    error.statusCode = 400;
    throw error;
  }
}

function validateChatRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'The chat request must be a JSON object.';
  }
  if (!allowedModels.has(body.model)) {
    return 'Choose a supported Gemini model.';
  }
  if (!Array.isArray(body.contents) || body.contents.length === 0 || body.contents.length > 100) {
    return 'Provide between 1 and 100 conversation messages.';
  }
  for (const message of body.contents) {
    if (!message || !['user', 'model'].includes(message.role) || !Array.isArray(message.parts)) {
      return 'Each conversation message needs a user/model role and content parts.';
    }
    for (const part of message.parts) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) {
        return 'Each content part must be a JSON object.';
      }
      if (typeof part.text === 'string') {
        if (part.text.length > 100_000) return 'Text input exceeds the 100,000 character limit.';
        continue;
      }
      if (part.inline_data && typeof part.inline_data === 'object') {
        const { mime_type: mimeType, data } = part.inline_data;
        if (
          typeof mimeType !== 'string'
          || mimeType.length > 100
          || typeof data !== 'string'
          || data.length > maxRequestBytes
        ) {
          return 'An attachment has invalid or oversized inline data.';
        }
        continue;
      }
      return 'Content parts may only contain text or inline attachments.';
    }
  }
  if (body.systemInstruction !== undefined) {
    if (
      !body.systemInstruction
      || !Array.isArray(body.systemInstruction.parts)
      || body.systemInstruction.parts.some((part) => (
        !part || typeof part.text !== 'string' || part.text.length > 10_000
      ))
    ) {
      return 'System instructions must contain text parts under 10,000 characters.';
    }
  }
  const temperature = body.generationConfig?.temperature;
  if (
    temperature !== undefined
    && (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2)
  ) {
    return 'Temperature must be a number between 0 and 2.';
  }
  return null;
}

function safeUpstreamError(message, apiKey) {
  const sanitized = String(message || 'The Gemini service returned an error.')
    .replaceAll(apiKey, '[redacted]')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 500);
  return sanitized || 'The Gemini service returned an error.';
}

export function createAppServer({
  apiKey = process.env.GEMINI_API_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  const requestCounts = new Map();
  let nextRateLimitCleanup = 0;

  return createServer(async (request, response) => {
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=()');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' data: blob:; connect-src 'self' https: wss:",
    );

    const requestUrl = new URL(request.url || '/', 'http://localhost');
    if (request.method === 'GET' && requestUrl.pathname === '/api/health') {
      return jsonResponse(response, 200, {
        status: 'ok',
        geminiConfigured: Boolean(apiKey || process.env.GEMINI_API_KEY),
      });
    }

    if (request.method === 'POST' && requestUrl.pathname === '/api/chat') {
      const now = Date.now();
      if (now >= nextRateLimitCleanup) {
        for (const [address, entry] of requestCounts) {
          if (entry.resetAt <= now) requestCounts.delete(address);
        }
        nextRateLimitCleanup = now + 60_000;
      }
      const address = request.socket.remoteAddress || 'unknown';
      const limit = requestCounts.get(address);
      if (limit?.resetAt > now && limit.count >= 30) {
        return jsonResponse(response, 429, { error: 'Too many chat requests. Please wait a minute and try again.' });
      }
      requestCounts.set(address, limit?.resetAt > now
        ? { count: limit.count + 1, resetAt: limit.resetAt }
        : { count: 1, resetAt: now + 60_000 });

      try {
        const body = await readJsonBody(request);
        const validationError = validateChatRequest(body);
        if (validationError) return jsonResponse(response, 400, { error: validationError });

        const key = request.headers['x-gemini-api-key'] || apiKey || process.env.GEMINI_API_KEY;
        if (typeof key !== 'string' || !key.trim()) {
          return jsonResponse(response, 503, {
            error: 'Gemini is not configured. Add GEMINI_API_KEY to the server environment or enter a session-only API key in Settings.',
          });
        }

        const safeKey = key.trim();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60_000);
        let upstream;
        try {
          upstream = await fetchImpl(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(body.model)}:generateContent`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': safeKey,
              },
              body: JSON.stringify({
                contents: body.contents,
                generationConfig: body.generationConfig,
                systemInstruction: body.systemInstruction,
              }),
              signal: controller.signal,
            },
          );
        } finally {
          clearTimeout(timeout);
        }

        let result;
        try {
          result = await upstream.json();
        } catch {
          return jsonResponse(response, 502, { error: 'Gemini returned a response that could not be read.' });
        }
        if (!upstream.ok) {
          const message = result.error?.message || `Gemini returned HTTP ${upstream.status}.`;
          const safeMessage = safeUpstreamError(message, safeKey);
          console.error(`Gemini upstream error (${upstream.status}): ${safeMessage}`);
          return jsonResponse(response, upstream.status === 429 ? 429 : 502, { error: safeMessage });
        }
        return jsonResponse(response, 200, result);
      } catch (error) {
        if (response.headersSent || response.destroyed) return;
        const statusCode = error.statusCode || (error.name === 'AbortError' ? 504 : 500);
        const message = error.name === 'AbortError'
          ? 'Gemini did not respond within 60 seconds. Please try again.'
          : error.message || 'The chat request could not be completed.';
        if (statusCode >= 500) console.error(`Chat request failed: ${String(message).replace(/[\r\n]/g, ' ')}`);
        return jsonResponse(response, statusCode, { error: message });
      }
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse(response, 405, { error: 'Method not allowed.' });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      return jsonResponse(response, 400, { error: 'Invalid request path.' });
    }
    const requestedPath = pathname === '/' ? '/index.html' : pathname;
    const resolvedPath = resolve(publicRoot, `.${requestedPath}`);
    if (resolvedPath !== publicRoot && !resolvedPath.startsWith(`${publicRoot}${sep}`)) {
      return jsonResponse(response, 403, { error: 'Forbidden.' });
    }
    try {
      if (!statSync(resolvedPath).isFile()) throw new Error('Not a file');
      response.writeHead(200, {
        'Cache-Control': resolvedPath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
        'Content-Type': mimeTypes[extname(resolvedPath)] || 'application/octet-stream',
      });
      if (request.method === 'HEAD') return response.end();
      createReadStream(resolvedPath).on('error', () => {
        if (!response.headersSent) jsonResponse(response, 500, { error: 'Unable to read this file.' });
        else response.destroy();
      }).pipe(response);
    } catch {
      return jsonResponse(response, 404, { error: 'Not found.' });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error('PORT must be an integer between 1 and 65535.');
    process.exitCode = 1;
  } else {
    const server = createAppServer();
    server.listen(port, process.env.HOST || '127.0.0.1', () => {
      console.log(`apna.ai is listening on http://${process.env.HOST || '127.0.0.1'}:${port}`);
      console.log(process.env.GEMINI_API_KEY
        ? 'Gemini API key is configured on the server.'
        : 'No server Gemini key found. Configure GEMINI_API_KEY or add a session-only key in Settings.');
    });
  }
}
