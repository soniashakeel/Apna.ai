# apna.ai

Your space to think, build, and explore with Gemini. Made by Hamid. Made in Pakistan.

apna.ai is a dependency-free web application: a responsive conversational workspace, a Node.js server-side Gemini proxy, and optional in-browser screen sharing, sandboxed code previews, Python, file downloads, and user-configured webhooks.

## What is included

- Gemini 2.5 Flash, Gemini 2.5 Pro, Gemini 2.0 Flash, and Gemini 2.0 Flash Lite, with configurable response style, language, temperature, and additional system instructions.
- Conversations stored in the browser, plus image, PDF, and text/code attachments. Gemini receives images and PDFs as inline multimodal inputs and text documents as text.
- An optional, browser-approved screen share with a compact live preview, one-shot screen questions, and opt-in periodic live guidance. Screen frames are sampled locally; Gemini receives a frame only when asked or while live guidance is enabled.
- Sandboxed HTML, CSS, and JavaScript previews with captured console output. Python executes in an isolated browser iframe using Pyodide loaded on demand, with an eight-second execution limit. Python is unavailable when the Pyodide CDN cannot be reached.
- A file generator for `.txt`, `.md`, `.html`, `.css`, `.js`, `.py`, `.json`, and `.csv` files, with in-chat previews and downloads. Code fences also include save and, for supported languages, run actions.
- Configurable, opt-in file-generator, code-runner, and screen-context plugins; a user-configured webhook can receive a test action.
- Light, dark, and system themes; responsive desktop/mobile layouts; Settings for general preferences, AI/API, screen privacy, plugins/remotes, and credits.

## Requirements

- Node.js 20 or newer.
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) to use Gemini. The workspace itself can still be explored without a key.
- Internet access to call the Gemini API. Running Python also requires access to the Pyodide CDN.

## Run locally

```sh
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Add a Gemini key under **Settings → AI & API**, or set one on the server:

```sh
export GEMINI_API_KEY='your-gemini-api-key'
npm start
```

To use the included environment example, copy `.env.example` to `.env`, edit the key, then export its values in your shell before starting Node. Node does not automatically load `.env` files; do not commit `.env` or paste a server secret into a shared machine.

```sh
set -a
. ./.env
set +a
npm start
```

The server uses `127.0.0.1` and port `3000` by default. `PORT` and `HOST` can be set using environment variables. A session-only Gemini key entered in Settings stays in memory in the current tab and is sent only to the same-origin server proxy; it is not saved in browser storage. The optional custom proxy setting sends requests and an explicitly entered Gemini key to the proxy URL you configure. Only use a proxy you trust.

For deployments accessible by other users, set `APNA_ACCESS_TOKEN` to a random secret of at least 32 characters. Generate one with `openssl rand -base64 32`, store it in your host's secret manager, and enter it under **Settings → AI & API**. The access token stays in the current browser tab. When workspace access protection is configured, chat requests without a matching token are rejected; the app limits chat requests to 20 per IP each minute. Use HTTPS so the token and conversation are protected in transit. For apps with multiple users, place the workspace behind your organization's authenticated gateway rather than distributing one shared access token.

## Verify the app

```sh
npm run check
npm test
```

These commands perform JavaScript syntax checks and run the dependency-free Node test suite, including app serving, security headers, input validation, and Gemini proxy behavior.

## Deploy

Deploy the Node.js app to a Node 20+ host. Configure `GEMINI_API_KEY` and `APNA_ACCESS_TOKEN` as private server-side environment secrets, and set `PORT` as required by the host. For a container or VM behind a TLS-terminating reverse proxy, set `HOST=0.0.0.0` so the app is reachable by the proxy; do not expose the app directly to the public internet without TLS and access control. Set the application's public URL to an HTTPS endpoint and configure a restrictive network policy, request limits, and authentication at the edge for your traffic. The server validates allowed model IDs, generation settings, and request bodies, caps request sizes and per-IP chat calls, applies browser security headers, and does not log API keys or conversation contents.

Screen capture requires browser approval and a compatible browser; production use should always use HTTPS. The default Node server is a single-process development/production baseline, not a distributed rate limiter. Configure your hosting platform's WAF/API gateway and operational monitoring for public deployments.

The remote-action feature sends an explicit JSON POST containing the configured action name and payload to the webhook URL the user enters. The endpoint must support browser CORS. Its bearer token exists only for the life of the tab. Do not configure endpoints or credentials you do not trust.

## Project structure

```text
apna.ai/
├── .env.example
├── .gitignore
├── package.json
├── README.md
├── server.mjs
├── server.test.mjs
└── public/
    ├── app.js
    ├── favicon.svg
    ├── index.html
    └── styles.css
```

Gemini API documentation: [Generate content](https://ai.google.dev/api/generate-content). Pyodide documentation: [pyodide.org](https://pyodide.org/).
