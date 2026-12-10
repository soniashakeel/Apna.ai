const STORAGE_KEY = 'apna-ai-workspace-v1';
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_REQUEST_FILE_BYTES = 12 * 1024 * 1024;
const MAX_HISTORY_ATTACHMENT_BUDGET = 16 * 1024 * 1024;
const REQUEST_CONTEXT_RESERVE = 6 * 1024 * 1024;
const MAX_CODE_BYTES = 300_000;
const PYODIDE_VERSION = 'v0.28.2';
const DEFAULTS = {
  theme: 'system',
  density: 'comfortable',
  responseStyle: 'balanced',
  language: 'English',
  model: 'gemini-2.5-flash',
  temperature: 0.7,
  systemPrompt: '',
  proxyUrl: '',
  remoteUrl: '',
  frameInterval: 5,
  plugins: { fileGenerator: true, codeRunner: true, screenContext: true },
};
const ICONS = {
  chat: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2 1.1-4.1A7.4 7.4 0 0 1 4.5 6.5 7.5 7.5 0 0 1 20 11.5Z"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10l-7-7Z"/><path d="M13 3v7h7m-12 5h8"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m8 5 11 7-11 7V5Z"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3"/></svg>',
  preview: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="m9 21 3-4 3 4m-7 0h8"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 11a8 8 0 1 0 1 4m-1-11v7h-7"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const elements = {
  sidebar: $('#sidebar'),
  sidebarBackdrop: $('#sidebar-backdrop'),
  history: $('#chat-history'),
  historySearchWrap: $('#chat-search-wrap'),
  historySearch: $('#chat-search-input'),
  chatScroll: $('#chat-scroll-area'),
  welcome: $('#welcome-screen'),
  messageList: $('#message-list'),
  typing: $('#typing-indicator'),
  form: $('#composer-form'),
  input: $('#message-input'),
  send: $('#send-button'),
  attachments: $('#attachment-tray'),
  fileInput: $('#file-input'),
  toast: $('#toast-region'),
  screenToggle: $('#screen-share-toggle'),
  screenHud: $('#screen-hud'),
  screenPreview: $('#screen-preview'),
  liveGuidance: $('#live-guidance-toggle'),
  settings: $('#settings-dialog'),
  artifactDialog: $('#artifact-dialog'),
  previewDialog: $('#preview-dialog'),
};

function readStorage() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function initialState() {
  const saved = readStorage();
  const settings = { ...DEFAULTS, ...(saved.settings || {}) };
  settings.plugins = { ...DEFAULTS.plugins, ...(saved.settings?.plugins || {}) };
  const chats = Array.isArray(saved.chats)
    ? saved.chats.filter((chat) => (
      chat && typeof chat.id === 'string' && Array.isArray(chat.messages)
      && chat.messages.every((message) => (
        message && typeof message.text === 'string'
        && ['user', 'model'].includes(message.role)
      ))
    )).slice(0, 40)
    : [];
  const activeChatId = chats.some((chat) => chat.id === saved.activeChatId)
    ? saved.activeChatId
    : null;
  return {
    settings,
    chats,
    activeChatId,
    pendingFiles: [],
    sessionApiKey: '',
    sessionAccessToken: '',
    remoteToken: '',
    stream: null,
    streamTrackListener: null,
    guidanceTimer: null,
    sending: false,
    activeArtifact: null,
    pythonRuntime: null,
    currentPreview: null,
    mobileSidebarOpen: false,
  };
}

const state = initialState();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      settings: state.settings,
      chats: state.chats.map((chat) => ({
        ...chat,
        messages: chat.messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
          createdAt: message.createdAt,
          attachments: message.attachments || [],
          file: message.file && message.file.content.length <= 200_000
            ? message.file
            : undefined,
        })),
      })),
      activeChatId: state.activeChatId,
    }));
  } catch {
    showToast('This conversation could not be saved in browser storage. You can still keep using this chat.', 'error');
  }
}

function createId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

function activeChat() {
  return state.chats.find((chat) => chat.id === state.activeChatId) || null;
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast${type === 'error' ? ' error' : ''}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  elements.toast.append(toast);
  setTimeout(() => toast.remove(), 5_200);
}

function applyTheme() {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const actualTheme = state.settings.theme === 'system'
    ? (prefersDark ? 'dark' : 'light')
    : state.settings.theme;
  document.documentElement.dataset.theme = actualTheme;
  $$('[data-theme-choice]').forEach((button) => {
    const isActive = button.dataset.themeChoice === state.settings.theme;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  $$('.theme-quick-toggle').forEach((button) => {
    button.setAttribute('aria-label', `Switch to ${actualTheme === 'dark' ? 'light' : 'dark'} theme`);
  });
}

function displayTime(value) {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
  } catch {
    return '';
  }
}

function updateHistory() {
  const filter = elements.historySearch.value.trim().toLocaleLowerCase();
  elements.history.replaceChildren();
  const chats = [...state.chats]
    .filter((chat) => !filter || chat.title.toLocaleLowerCase().includes(filter))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const chat of chats) {
    const item = document.createElement('div');
    item.className = `history-item${chat.id === state.activeChatId ? ' active' : ''}`;
    item.dataset.chatId = chat.id;
    const open = document.createElement('button');
    open.className = 'history-open';
    open.type = 'button';
    open.dataset.chatId = chat.id;
    open.setAttribute('aria-current', chat.id === state.activeChatId ? 'page' : 'false');
    open.setAttribute('aria-label', `${chat.title}${chat.id === state.activeChatId ? ', current conversation' : ''}`);
    open.innerHTML = `${ICONS.chat}<span class="history-item-title"></span>`;
    $('.history-item-title', open).textContent = chat.title;
    const remove = document.createElement('button');
    remove.className = 'history-remove';
    remove.type = 'button';
    remove.dataset.chatId = chat.id;
    remove.setAttribute('aria-label', `Delete ${chat.title}`);
    remove.title = `Delete ${chat.title}`;
    remove.innerHTML = ICONS.close;
    item.append(open, remove);
    elements.history.append(item);
  }
  if (!chats.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-history';
    empty.textContent = filter ? 'No conversations found. Try a different search.' : 'Your conversations will find a home here.';
    elements.history.append(empty);
  }
}

function renderChat() {
  const chat = activeChat();
  $('#active-chat-title').textContent = chat?.title || 'New chat';
  $('#current-model-label').textContent = state.settings.model
    .replace('gemini-', 'Gemini ')
    .replace(/-flash-lite$/, ' Flash Lite')
    .replace(/-flash$/, ' Flash')
    .replace(/-pro$/, ' Pro')
    .replaceAll('-', ' ');
  elements.welcome.hidden = Boolean(chat?.messages.length);
  elements.messageList.replaceChildren();
  state.currentPreview = null;
  if (chat) {
    for (const message of chat.messages) elements.messageList.append(renderMessage(message));
  }
  elements.typing.hidden = !state.sending;
  updateHistory();
  updateSendButton();
}

function createMessageHeading(role, createdAt) {
  const heading = document.createElement('div');
  heading.className = 'message-heading';
  const name = document.createElement('strong');
  name.textContent = role === 'user' ? 'You' : 'apna.ai';
  const time = document.createElement('time');
  time.dateTime = new Date(createdAt).toISOString();
  time.textContent = displayTime(createdAt);
  heading.append(name, time);
  return heading;
}

function makeAvatar(role) {
  const avatar = document.createElement('span');
  avatar.className = `avatar ${role === 'user' ? 'user-avatar' : 'ai-avatar'}`;
  if (role === 'user') avatar.textContent = 'A';
  else avatar.innerHTML = '<svg viewBox="0 0 34 34" fill="none" aria-hidden="true"><path d="M17 3.5 30.5 17 17 30.5 3.5 17 17 3.5Z" fill="currentColor"/><path d="m17 10.1 6.9 6.9-6.9 6.9-6.9-6.9 6.9-6.9Z" fill="#FBFAF7"/><path d="m17 13.5 3.5 3.5-3.5 3.5-3.5-3.5 3.5-3.5Z" fill="#2C6C54"/></svg>';
  return avatar;
}

const languageExtensions = {
  bash: 'sh', c: 'c', cpp: 'cpp', css: 'css', csv: 'csv', html: 'html', htm: 'html',
  java: 'java', javascript: 'js', js: 'js', json: 'json', jsx: 'jsx', markdown: 'md',
  md: 'md', php: 'php', py: 'py', python: 'py', ruby: 'rb', rust: 'rs',
  shell: 'sh', sql: 'sql', svg: 'svg', text: 'txt', toml: 'toml', ts: 'ts',
  typescript: 'ts', xml: 'xml', yaml: 'yaml', yml: 'yaml',
};

function splitInlineText(text) {
  const fragment = document.createDocumentFragment();
  const matcher = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_([^_\n]+)_|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;
  for (const match of text.matchAll(matcher)) {
    const index = match.index ?? 0;
    if (index > cursor) fragment.append(document.createTextNode(text.slice(cursor, index)));
    const token = match[0];
    if (token.startsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      fragment.append(code);
    } else if (token.startsWith('**') || token.startsWith('__')) {
      const bold = document.createElement('strong');
      bold.textContent = token.slice(2, -2);
      fragment.append(bold);
    } else if (token.startsWith('*') || token.startsWith('_')) {
      const italic = document.createElement('em');
      italic.textContent = token.slice(1, -1);
      fragment.append(italic);
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        let safeUrl = null;
        try {
          const parsed = new URL(linkMatch[2], window.location.origin);
          if (['https:', 'http:', 'mailto:'].includes(parsed.protocol)) safeUrl = parsed.href;
        } catch {
          safeUrl = null;
        }
        if (safeUrl) {
          const link = document.createElement('a');
          link.href = safeUrl;
          link.rel = 'noopener noreferrer';
          link.target = '_blank';
          link.textContent = linkMatch[1];
          fragment.append(link);
        } else {
          fragment.append(document.createTextNode(linkMatch[1]));
        }
      } else {
        fragment.append(document.createTextNode(token));
      }
    }
    cursor = index + token.length;
  }
  fragment.append(document.createTextNode(text.slice(cursor)));
  return fragment;
}

function appendInline(target, text) {
  target.append(splitInlineText(text));
}

function renderMarkdownText(text, target) {
  const lines = text.split(/\r?\n/);
  let paragraphLines = [];
  let list = null;

  function flushParagraph() {
    if (!paragraphLines.length) return;
    const paragraph = document.createElement('p');
    paragraphLines.forEach((line, index) => {
      if (index) paragraph.append(document.createElement('br'));
      appendInline(paragraph, line);
    });
    target.append(paragraph);
    paragraphLines = [];
  }
  function closeList() {
    list = null;
  }

  for (const line of lines) {
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const listItem = /^\s*([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }
    if (heading) {
      flushParagraph();
      closeList();
      const title = document.createElement(`h${Math.min(heading[1].length + 1, 4)}`);
      appendInline(title, heading[2]);
      target.append(title);
      continue;
    }
    if (/^\s*([-*_]\s*){3,}$/.test(line)) {
      flushParagraph();
      closeList();
      target.append(document.createElement('hr'));
      continue;
    }
    if (/^\s*>/.test(line)) {
      flushParagraph();
      closeList();
      const quote = document.createElement('blockquote');
      appendInline(quote, line.replace(/^\s*>\s?/, ''));
      target.append(quote);
      continue;
    }
    if (listItem) {
      flushParagraph();
      const ordered = /^\d/.test(listItem[1]);
      if (!list || list.dataset.ordered !== String(ordered)) {
        list = document.createElement(ordered ? 'ol' : 'ul');
        list.dataset.ordered = String(ordered);
        target.append(list);
      }
      const item = document.createElement('li');
      appendInline(item, listItem[2]);
      list.append(item);
      continue;
    }
    closeList();
    paragraphLines.push(line);
  }
  flushParagraph();
}

function makeActionButton({ action, label, icon, attributes = {} }) {
  const button = document.createElement('button');
  button.className = 'code-action-button';
  button.type = 'button';
  button.dataset.action = action;
  button.textContent = '';
  button.insertAdjacentHTML('beforeend', icon);
  button.append(document.createTextNode(label));
  for (const [key, value] of Object.entries(attributes)) button.dataset[key] = value;
  return button;
}

function renderCodeBlock(code, language, messageId, codeIndex) {
  const card = document.createElement('section');
  card.className = 'code-block-card';
  const header = document.createElement('div');
  header.className = 'code-block-header';
  const languageLabel = document.createElement('span');
  languageLabel.className = 'code-language';
  languageLabel.textContent = language || 'code';
  const buttons = document.createElement('div');
  buttons.className = 'code-buttons';
  const attributes = { messageId, codeIndex: String(codeIndex) };
  const normalized = language.toLowerCase();
  if (state.settings.plugins.codeRunner && ['html', 'htm', 'css', 'js', 'javascript', 'py', 'python'].includes(normalized)) {
    buttons.append(makeActionButton({
      action: 'run-code',
      label: normalized === 'python' || normalized === 'py' ? 'Run Python' : 'Run',
      icon: ICONS.run,
      attributes,
    }));
  }
  buttons.append(makeActionButton({ action: 'download-code', label: 'Save file', icon: ICONS.download, attributes }));
  header.append(languageLabel, buttons);
  const pre = document.createElement('pre');
  const codeElement = document.createElement('code');
  codeElement.textContent = code;
  pre.append(codeElement);
  card.append(header, pre);
  return card;
}

function renderFormattedContent(text, messageId) {
  const output = document.createDocumentFragment();
  const fence = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  let cursor = 0;
  let codeIndex = 0;
  for (const match of text.matchAll(fence)) {
    const index = match.index ?? 0;
    if (index > cursor) renderMarkdownText(text.slice(cursor, index), output);
    output.append(renderCodeBlock(match[2], match[1].trim().split(/\s+/)[0] || 'text', messageId, codeIndex));
    cursor = index + match[0].length;
    codeIndex += 1;
  }
  if (cursor < text.length || codeIndex === 0) renderMarkdownText(text.slice(cursor), output);
  return output;
}

function renderFileCard(message) {
  const card = document.createElement('section');
  card.className = 'file-card';
  const icon = document.createElement('span');
  icon.className = 'file-card-icon';
  icon.innerHTML = ICONS.file;
  const copy = document.createElement('span');
  copy.className = 'file-card-copy';
  const name = document.createElement('strong');
  name.textContent = message.file.name;
  const metadata = document.createElement('small');
  metadata.textContent = `${formatBytes(new Blob([message.file.content]).size)} · Ready to keep`;
  copy.append(name, metadata);
  const actions = document.createElement('span');
  actions.className = 'file-card-actions';
  const preview = document.createElement('button');
  preview.className = 'file-card-button';
  preview.type = 'button';
  preview.title = `Preview ${message.file.name}`;
  preview.setAttribute('aria-label', `Preview ${message.file.name}`);
  preview.dataset.action = 'preview-file';
  preview.dataset.messageId = message.id;
  preview.innerHTML = ICONS.preview;
  const download = document.createElement('button');
  download.className = 'file-card-button';
  download.type = 'button';
  download.title = `Download ${message.file.name}`;
  download.setAttribute('aria-label', `Download ${message.file.name}`);
  download.dataset.action = 'download-file';
  download.dataset.messageId = message.id;
  download.innerHTML = ICONS.download;
  actions.append(preview, download);
  card.append(icon, copy, actions);
  return card;
}

function renderMessage(message) {
  const item = document.createElement('article');
  item.className = `message-item ${message.role === 'user' ? 'user-message' : 'assistant-message'}`;
  const avatarWrap = document.createElement('div');
  avatarWrap.className = 'message-avatar-wrap';
  avatarWrap.append(makeAvatar(message.role));
  const body = document.createElement('div');
  body.className = 'message-body';
  body.append(createMessageHeading(message.role, message.createdAt));
  if (message.role === 'user' && message.attachments?.length) {
    const attachments = document.createElement('div');
    attachments.className = 'message-attachments';
    for (const filename of message.attachments) {
      const attachment = document.createElement('span');
      attachment.className = 'message-attachment';
      attachment.innerHTML = ICONS.file;
      const name = document.createElement('span');
      name.textContent = filename;
      attachment.append(name);
      attachments.append(attachment);
    }
    body.append(attachments);
  }
  const content = document.createElement('div');
  content.className = 'message-content';
  if (message.role === 'user') content.textContent = message.text;
  else content.append(renderFormattedContent(message.text, message.id));
  body.append(content);
  if (message.file) body.append(renderFileCard(message));
  if (message.role === 'model' && message.text && !message.isError) {
    const actions = document.createElement('div');
    actions.className = 'message-actions';
    const copy = document.createElement('button');
    copy.className = 'message-action';
    copy.type = 'button';
    copy.dataset.action = 'copy-message';
    copy.dataset.messageId = message.id;
    copy.innerHTML = `${ICONS.copy}<span>Copy</span>`;
    const save = document.createElement('button');
    save.className = 'message-action';
    save.type = 'button';
    save.dataset.action = 'save-response';
    save.dataset.messageId = message.id;
    save.innerHTML = `${ICONS.download}<span>Save as file</span>`;
    actions.append(copy, save);
    body.append(actions);
  }
  item.append(avatarWrap, body);
  return item;
}

function updateSendButton() {
  elements.send.disabled = state.sending
    || (!elements.input.value.trim() && state.pendingFiles.length === 0);
  elements.send.setAttribute('aria-label', state.sending ? 'Waiting for Gemini' : 'Send message');
}

function updateFileTray() {
  elements.attachments.replaceChildren();
  elements.attachments.hidden = state.pendingFiles.length === 0;
  for (const [index, item] of state.pendingFiles.entries()) {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip';
    chip.innerHTML = ICONS.file;
    const filename = document.createElement('span');
    filename.textContent = `${item.name} · ${formatBytes(item.size)}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'attachment-remove';
    remove.dataset.removeFileIndex = String(index);
    remove.setAttribute('aria-label', `Remove ${item.name}`);
    remove.innerHTML = ICONS.close;
    chip.append(filename, remove);
    elements.attachments.append(chip);
  }
  updateSendButton();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes;
  let index = -1;
  do {
    value /= 1024;
    index += 1;
  } while (value >= 1024 && index < units.length - 1);
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[index]}`;
}

function getCodeBlock(message, index) {
  const fence = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  const match = [...message.text.matchAll(fence)][index];
  if (!match) return null;
  return { language: match[1].trim().split(/\s+/)[0]?.toLowerCase() || 'text', code: match[2] };
}

function startNewChat({ focus = true } = {}) {
  const chat = { id: createId(), title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
  state.chats.unshift(chat);
  state.activeChatId = chat.id;
  persist();
  renderChat();
  if (focus) elements.input.focus();
}

function ensureChat() {
  if (!activeChat()) startNewChat({ focus: false });
  return activeChat();
}

function titleFromMessage(text) {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > 38 ? `${cleaned.slice(0, 37).trimEnd()}…` : cleaned || 'New chat';
}

function addMessage(role, text, { attachments = [], file = null, isError = false } = {}) {
  return appendMessageToChat(ensureChat(), role, text, { attachments, file, isError });
}

function appendMessageToChat(chat, role, text, { attachments = [], file = null, isError = false } = {}) {
  const message = {
    id: createId(),
    role,
    text,
    attachments,
    createdAt: Date.now(),
    ...(file ? { file } : {}),
    ...(isError ? { isError } : {}),
  };
  chat.messages.push(message);
  if (role === 'user' && (chat.title === 'New chat' || chat.messages.length === 1)) {
    chat.title = titleFromMessage(text || attachments[0] || 'Shared a file');
  }
  chat.updatedAt = Date.now();
  persist();
  if (state.activeChatId === chat.id) renderChat();
  else updateHistory();
  return message;
}

function scrollToBottom() {
  requestAnimationFrame(() => { elements.chatScroll.scrollTop = elements.chatScroll.scrollHeight; });
}

function styleInstruction() {
  const language = state.settings.language;
  const tone = {
    concise: 'Be clear and concise. Keep explanations focused and avoid unnecessary detail.',
    detailed: 'Be thoughtful and thorough. Explain reasoning, useful context, and practical next steps.',
    balanced: 'Use warm, clear, balanced language. Be helpful without overwhelming the reader.',
  }[state.settings.responseStyle];
  const languageInstruction = language === 'English'
    ? 'Respond in English unless the user writes in another language.'
    : `Respond in ${language} unless the user explicitly requests a different language.`;
  const instructions = [
    'You are apna.ai, a thoughtful, kind, practical conversational assistant. Keep the user in control.',
    'When the user asks for an interactive website, include a complete HTML document in an html code fence. For JavaScript, CSS, or Python, use the appropriate fenced code block.',
    'When creating a file, clearly provide its entire contents in a code fence and state the suggested filename in your response.',
    tone,
    languageInstruction,
  ];
  if (state.settings.systemPrompt.trim()) instructions.push(state.settings.systemPrompt.trim());
  return instructions.join('\n');
}

function convertHistory(attachmentBudget = MAX_HISTORY_ATTACHMENT_BUDGET) {
  const chat = activeChat();
  const messages = chat?.messages.filter((message) => !message.isError) || [];
  const recentMessages = messages.slice(-40);
  const messageParts = new Map();
  for (let index = recentMessages.length - 1; index >= 0; index -= 1) {
    const message = recentMessages[index];
    const storedParts = message.parts || [{ text: message.text || 'Please help me with this attachment.' }];
    const parts = storedParts.filter((part) => {
      if (!part.inline_data) return true;
      const size = part.inline_data.data.length;
      if (size > attachmentBudget) return false;
      attachmentBudget -= size;
      return true;
    });
    messageParts.set(message, parts.length ? parts : [{ text: message.text || 'Please help me with this attachment.' }]);
  }
  return recentMessages.map((message) => ({
      role: message.role === 'model' ? 'model' : 'user',
      parts: messageParts.get(message),
  }));
}

function fileToPart(file) {
  if (file.type.startsWith('image/') || file.type === 'application/pdf') {
    return {
      inline_data: {
        mime_type: file.type || 'application/octet-stream',
        data: file.dataUrl.split(',')[1],
      },
    };
  }
  return {
    text: `\n\n--- Attached file: ${file.name} ---\n${file.text}\n--- End of ${file.name} ---`,
  };
}

async function requestGemini(contents) {
  const request = {
    model: state.settings.model,
    contents,
    generationConfig: { temperature: Number(state.settings.temperature), maxOutputTokens: 8192 },
    systemInstruction: { parts: [{ text: styleInstruction() }] },
  };
  const customProxy = state.settings.proxyUrl.trim();
  const headers = { 'content-type': 'application/json' };
  if (state.sessionApiKey.trim()) headers['x-gemini-api-key'] = state.sessionApiKey.trim();
  if (!customProxy && state.sessionAccessToken.trim()) {
    headers['x-apna-access-token'] = state.sessionAccessToken.trim();
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(customProxy || '/api/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify(customProxy ? {
        model: request.model,
        contents: request.contents,
        generationConfig: request.generationConfig,
        systemInstruction: request.systemInstruction,
      } : request),
      signal: controller.signal,
      mode: customProxy ? 'cors' : 'same-origin',
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('The Gemini service returned a response we could not read.');
    }
    if (!response.ok) throw new Error(result.error?.message || result.error || `Gemini returned HTTP ${response.status}.`);
    const text = result.candidates?.[0]?.content?.parts
      ?.filter((part) => typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    if (!text) {
      if (result.candidates?.[0]?.finishReason === 'SAFETY') {
        throw new Error('Gemini could not provide this response because it did not meet its safety guidelines. Try rephrasing your request.');
      }
      throw new Error('Gemini did not return any text. Please try asking another way.');
    }
    return text;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Gemini did not respond within 60 seconds. Please try again.');
    if (error instanceof TypeError && customProxy) {
      throw new Error('Could not reach the custom proxy. Check its URL, network connection, and browser CORS settings.');
    }
    if (error instanceof TypeError) {
      throw new Error('Could not reach the apna.ai server. Check your connection and make sure the app server is running.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function sendMessage(text, { files = [], automatic = false, volatileContext = false } = {}) {
  if (state.sending) {
    if (!automatic) showToast('One reply is already in progress. Try again when it’s finished.');
    return;
  }
  const prompt = text.trim();
  if (!prompt && files.length === 0) return;
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_REQUEST_FILE_BYTES) {
    showToast('Keep the combined attachments under 12 MB so Gemini can process them.', 'error');
    return;
  }
  const chat = ensureChat();
  const userMessage = addMessage('user', prompt, { attachments: files.map((file) => file.name) });
  scrollToBottom();
  const parts = [{ text: prompt || 'Please help me understand the attached file.' }];
  for (const file of files) {
    const part = fileToPart(file);
    if (part.inline_data) parts.push(part);
    else parts[0].text += part.text;
  }
  userMessage.parts = volatileContext ? [{ text: parts[0].text }] : parts;
  const currentAttachmentBytes = parts.reduce((total, part) => total + (part.inline_data?.data.length || 0), 0);
  const previousAttachmentBudget = Math.min(
    MAX_HISTORY_ATTACHMENT_BUDGET,
    Math.max(0, 24 * 1024 * 1024 - REQUEST_CONTEXT_RESERVE - currentAttachmentBytes),
  );
  const previous = convertHistory(previousAttachmentBudget).slice(0, -1);
  const contents = [
    ...previous,
    { role: 'user', parts },
  ];
  state.sending = true;
  elements.typing.hidden = false;
  updateSendButton();
  scrollToBottom();
  try {
    const response = await requestGemini(contents);
    if (!state.chats.includes(chat)) {
      showToast('This conversation was deleted before the response finished.');
      return;
    }
    appendMessageToChat(chat, 'model', response);
    if (activeChat()?.id !== chat.id) showToast('Your reply is ready in the conversation you started it from.');
  } catch (error) {
    if (!state.chats.includes(chat)) {
      showToast(error.message || 'The response could not be completed.', 'error');
      return;
    }
    appendMessageToChat(chat, 'model', `I couldn’t complete that response: ${error.message || 'Please try again.'}`, { isError: true });
    if (activeChat()?.id !== chat.id) showToast(error.message || 'The response could not be completed.', 'error');
  } finally {
    state.sending = false;
    elements.typing.hidden = true;
    updateSendButton();
    if (activeChat()?.id === chat.id) scrollToBottom();
  }
}

function sendFromComposer() {
  if (state.sending) return;
  const prompt = elements.input.value.trim();
  const files = state.pendingFiles;
  if (!prompt && !files.length) return;
  elements.input.value = '';
  elements.input.style.height = 'auto';
  state.pendingFiles = [];
  updateFileTray();
  sendMessage(prompt, { files });
}

async function addSelectedFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  if (state.pendingFiles.length + files.length > 6) {
    showToast('Add up to 6 files to a single message.', 'error');
    return;
  }
  let pendingBytes = state.pendingFiles.reduce((total, file) => total + file.size, 0);
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      showToast(`${file.name} is too large. Each attachment must be 12 MB or smaller.`, 'error');
      continue;
    }
    if (pendingBytes + file.size > MAX_REQUEST_FILE_BYTES) {
      showToast('Keep the combined attachments under 12 MB so Gemini can process them.', 'error');
      continue;
    }
    const safeExtension = /\.(png|jpe?g|webp|gif|pdf|txt|md|csv|json|html|css|js|py|xml|ya?ml|log)$/i.test(file.name);
    if (!safeExtension) {
      showToast(`${file.name} is not a supported file type.`, 'error');
      continue;
    }
    if (state.pendingFiles.some((existing) => existing.name === file.name && existing.size === file.size)) continue;
    try {
      const lowerName = file.name.toLowerCase();
      const mimeType = file.type || (
        lowerName.endsWith('.pdf') ? 'application/pdf'
          : lowerName.endsWith('.png') ? 'image/png'
            : lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') ? 'image/jpeg'
              : lowerName.endsWith('.webp') ? 'image/webp'
                : lowerName.endsWith('.gif') ? 'image/gif'
                  : 'text/plain'
      );
      if (
        mimeType.startsWith('image/')
        && !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)
      ) {
        showToast(`${file.name}: use a PNG, JPEG, WebP, or GIF image.`, 'error');
        continue;
      }
      const acceptedTextTypes = new Set([
        'application/csv',
        'application/javascript',
        'application/json',
        'application/vnd.ms-excel',
        'application/x-yaml',
        'application/xml',
        'application/yaml',
      ]);
      if (
        !mimeType.startsWith('image/')
        && mimeType !== 'application/pdf'
        && !mimeType.startsWith('text/')
        && !acceptedTextTypes.has(mimeType)
      ) {
        showToast(`${file.name} is not a supported image, PDF, or text document.`, 'error');
        continue;
      }
      const dataUrl = await readFileAsDataUrl(file);
      let text = '';
      if (!mimeType.startsWith('image/') && mimeType !== 'application/pdf') {
        text = atob(dataUrl.split(',')[1]);
        if (file.type.includes('charset=utf-8') || /\.(txt|md|csv|json|html|css|js|py|xml|yaml|yml|log)$/i.test(file.name)) {
          try {
            text = new TextDecoder().decode(Uint8Array.from(text, (character) => character.charCodeAt(0)));
          } catch {
            showToast(`${file.name} could not be decoded as text.`, 'error');
            continue;
          }
        }
        if (text.includes('\0')) {
          showToast(`${file.name} is not a readable text document.`, 'error');
          continue;
        }
        if (text.length > 100_000) {
          showToast(`${file.name} is too long to attach as text (100,000 character limit).`, 'error');
          continue;
        }
      }
      state.pendingFiles.push({
        name: file.name,
        type: mimeType,
        size: file.size,
        dataUrl,
        text,
      });
      pendingBytes += file.size;
    } catch {
      showToast(`Could not read ${file.name}. Try another copy of the file.`, 'error');
    }
  }
  updateFileTray();
  elements.input.focus();
  elements.fileInput.value = '';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(new Error('Unable to read attachment.')));
    reader.readAsDataURL(file);
  });
}

function blobDownload(filename, contents, type) {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function sanitizeFilename(name, extension) {
  const leaf = name.trim().replace(/^.*[\\/]/, '').replace(/[^a-zA-Z0-9._ -]/g, '-').replace(/\s+/g, '-').slice(0, 80);
  const withoutExtension = leaf.replace(/\.[^.]+$/, '');
  return `${withoutExtension || 'apna-file'}.${extension}`;
}

function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  return copied ? Promise.resolve() : Promise.reject(new Error('Clipboard access is unavailable.'));
}

function codeMime(extension) {
  return {
    css: 'text/css;charset=utf-8',
    html: 'text/html;charset=utf-8',
    js: 'text/javascript;charset=utf-8',
    json: 'application/json;charset=utf-8',
    md: 'text/markdown;charset=utf-8',
    py: 'text/x-python;charset=utf-8',
    txt: 'text/plain;charset=utf-8',
  }[extension] || 'text/plain;charset=utf-8';
}

function createFileDialog() {
  $('#artifact-filename').value = 'notes.txt';
  $('#artifact-type').value = 'txt';
  $('#artifact-content').value = '';
  $('#artifact-preview').hidden = true;
  $('#artifact-preview').textContent = '';
  elements.artifactDialog.showModal();
  $('#artifact-content').focus();
}

function syncFilenameExtension() {
  const filename = $('#artifact-filename');
  const extension = $('#artifact-type').value;
  const base = filename.value.trim().replace(/\.[^.]*$/, '') || 'notes';
  filename.value = `${base}.${extension}`;
}

function previewArtifact(artifact) {
  state.activeArtifact = artifact;
  $('#preview-dialog-heading').textContent = artifact.name;
  $('#file-preview-metadata').textContent = `${formatBytes(new Blob([artifact.content]).size)} · ${artifact.type.toUpperCase()} file`;
  const previewBody = $('#file-preview-body');
  previewBody.replaceChildren();
  if (artifact.type === 'html') {
    const iframe = document.createElement('iframe');
    iframe.title = `Preview of ${artifact.name}`;
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.srcdoc = safePreviewDocument(artifact.content);
    previewBody.append(iframe);
  } else {
    const content = document.createElement('pre');
    content.textContent = artifact.content.slice(0, 20_000);
    if (artifact.type === 'json') {
      try {
        content.textContent = JSON.stringify(JSON.parse(artifact.content), null, 2).slice(0, 20_000);
      } catch {
        // Keep the original text visible when a draft JSON file is not valid yet.
      }
    }
    previewBody.append(content);
  }
  elements.previewDialog.showModal();
}

function safePreviewDocument(source, { token = '', runningJs = false } = {}) {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; worker-src blob: https://cdn.jsdelivr.net">`;
  const bridge = token
    ? `<script>(()=>{const token=${JSON.stringify(token)};for(const level of ['log','info','warn','error']){const original=console[level].bind(console);console[level]=(...values)=>{original(...values);parent.postMessage({token,type:'console',level,text:values.map(value=>{try{return typeof value==='string'?value:JSON.stringify(value)}catch{return String(value)}}).join(' ')},'*')}}window.onerror=(message)=>parent.postMessage({token,type:'console',level:'error',text:String(message)},'*');window.onunhandledrejection=(event)=>parent.postMessage({token,type:'console',level:'error',text:String(event.reason)},'*');parent.postMessage({token,type:'ready'},'*')})()</script>`
    : '';
  const viewport = '<meta name="viewport" content="width=device-width,initial-scale=1">';
  const baseStyle = '<style>body{font-family:system-ui,sans-serif;padding:16px;margin:0;color:#242b25}</style>';
  if (runningJs) {
    const script = source.replace(/<\/script/gi, '<\\/script');
    return `<!doctype html><html><head>${csp}${viewport}</head><body><div style="font:14px system-ui;padding:20px;color:#45524a">Your JavaScript is running in this sandboxed preview.</div>${bridge}<script>${script}</script></body></html>`;
  }
  const html = source || '<main style="font:14px system-ui;padding:24px;color:#45524a">Your HTML preview is ready.</main>';
  if (!/<html[\s>]/i.test(html)) {
    const body = /<body[^>]*>/i.test(html)
      ? html.replace(/<body([^>]*)>/i, `<body$1>${bridge}`)
      : `<body>${bridge}${html}</body>`;
    return `<!doctype html><html><head>${csp}${viewport}${/<style[\s>]/i.test(html) ? '' : baseStyle}</head>${body}</html>`;
  }
  let documentHtml = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (opening) => `${opening}${csp}${viewport}`)
    : html.replace(/<html[^>]*>/i, (opening) => `${opening}<head>${csp}${viewport}</head>`);
  if (/<body[^>]*>/i.test(documentHtml)) {
    documentHtml = documentHtml.replace(/<body([^>]*)>/i, `<body$1>${bridge}`);
  } else {
    documentHtml = documentHtml.replace(/<\/html>/i, `<body>${bridge}</body></html>`);
  }
  return documentHtml;
}

function createPreviewCard({ title, documentHtml, pythonCode = null, rerun = null, token = '' }) {
  const card = document.createElement('section');
  card.className = 'preview-card';
  const header = document.createElement('div');
  header.className = 'preview-card-header';
  const titleElement = document.createElement('span');
  titleElement.className = 'preview-title';
  titleElement.innerHTML = `${ICONS.preview}<span></span>`;
  $('span', titleElement).textContent = title;
  const actions = document.createElement('div');
  actions.className = 'preview-actions';
  const status = document.createElement('span');
  status.className = 'preview-status';
  status.textContent = pythonCode ? 'Starting isolated Python…' : 'Sandboxed preview';
  const rerunButton = document.createElement('button');
  rerunButton.className = 'code-action-button';
  rerunButton.type = 'button';
  rerunButton.dataset.action = 'rerun-preview';
  rerunButton.innerHTML = `${ICONS.refresh}<span>Run again</span>`;
  rerunButton.hidden = !rerun;
  const closeButton = document.createElement('button');
  closeButton.className = 'code-action-button';
  closeButton.type = 'button';
  closeButton.dataset.action = 'close-preview';
  closeButton.innerHTML = `${ICONS.close}<span>Close</span>`;
  actions.append(status, rerunButton, closeButton);
  header.append(titleElement, actions);
  const iframe = document.createElement('iframe');
  iframe.className = 'preview-viewport';
  iframe.title = `${title} sandboxed live preview`;
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.srcdoc = documentHtml || safePreviewDocument('', { token: createId() });
  const consoleOutput = document.createElement('div');
  consoleOutput.className = 'preview-console';
  card.append(header, iframe, consoleOutput);
  card._preview = { iframe, status, consoleOutput, pythonCode, rerun, token };
  state.currentPreview = card._preview;
  if (pythonCode) {
    iframe.hidden = true;
    runPythonInFrame(iframe, pythonCode, status, consoleOutput);
  }
  if (rerun) rerunButton._rerun = rerun;
  return card;
}

function addConsoleLine(container, text, level = 'log') {
  const line = document.createElement('p');
  line.className = `console-line${level === 'error' ? ' error' : ''}`;
  line.textContent = text;
  container.append(line);
  container.scrollTop = container.scrollHeight;
}

function addPreviewToLatestAssistant(card) {
  const messages = $$('.message-item.assistant-message', elements.messageList);
  const last = messages.at(-1);
  if (!last) return;
  $('.message-content', last).append(card);
  scrollToBottom();
}

function executeCodeBlock(messageId, codeIndex, { replace = false } = {}) {
  const previousPreview = state.currentPreview;
  const message = activeChat()?.messages.find((item) => item.id === messageId);
  const block = message && getCodeBlock(message, Number(codeIndex));
  if (!block) return;
  if (new Blob([block.code]).size > MAX_CODE_BYTES) {
    showToast('This code block is too large to run safely. Limit it to 300 KB.', 'error');
    return;
  }
  let card;
  if (block.language === 'python' || block.language === 'py') {
    card = createPreviewCard({
      title: 'Python · isolated browser runtime',
      pythonCode: block.code,
      rerun: () => executeCodeBlock(messageId, codeIndex, { replace: true }),
    });
  } else if (block.language === 'css') {
    const token = createId();
    const documentHtml = safePreviewDocument(
      `<body><main class="preview-sample"><h2>A small idea, taking shape.</h2><p>Your styles are live in this safe preview.</p><button>Give it a try</button></main><style>${block.code.replace(/<\/style/gi, '<\\/style')}</style></body>`,
      { token },
    );
    card = createPreviewCard({
      title: 'CSS · live preview',
      documentHtml,
      token,
      rerun: () => executeCodeBlock(messageId, codeIndex, { replace: true }),
    });
  } else if (block.language === 'js' || block.language === 'javascript') {
    const token = createId();
    card = createPreviewCard({
      title: 'JavaScript · sandboxed preview',
      documentHtml: safePreviewDocument(block.code, { token, runningJs: true }),
      token,
      rerun: () => executeCodeBlock(messageId, codeIndex, { replace: true }),
    });
  } else {
    const token = createId();
    card = createPreviewCard({
      title: 'HTML · sandboxed live preview',
      documentHtml: safePreviewDocument(block.code, { token }),
      token,
      rerun: () => executeCodeBlock(messageId, codeIndex, { replace: true }),
    });
  }
  if (replace && previousPreview?.card?.isConnected) previousPreview.card.replaceWith(card);
  state.currentPreview = card._preview;
  state.currentPreview.card = card;
  if (!(replace && previousPreview?.card?.isConnected)) addPreviewToLatestAssistant(card);
}

function createPyodideFrameDocument(code) {
  const token = createId();
  const safeCode = JSON.stringify(code);
  const source = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; connect-src https://cdn.jsdelivr.net; form-action 'none'; base-uri 'none'; object-src 'none'; worker-src blob: https://cdn.jsdelivr.net"></head><body><script>
(() => {
const token=${JSON.stringify(token)}; const source=${safeCode};
const output=(text,level='log')=>parent.postMessage({token,type:'python-output',text:String(text),level},'*');
const workerSource = \`importScripts("https://cdn.jsdelivr.net/pyodide/${PYODIDE_VERSION}/full/pyodide.js");let pyodide;self.onmessage=async({data})=>{try{pyodide=pyodide||await loadPyodide({indexURL:"https://cdn.jsdelivr.net/pyodide/${PYODIDE_VERSION}/full/"});self.postMessage({type:"ready"});pyodide.setStdout({batched:(text)=>self.postMessage({type:"stdout",text})});pyodide.setStderr({batched:(text)=>self.postMessage({type:"stderr",text})});await pyodide.runPythonAsync(data.code);self.postMessage({type:"done"})}catch(error){self.postMessage({type:"error",text:String(error.message||error)})}}\`;
const blob=new Blob([workerSource],{type:'text/javascript'});const url=URL.createObjectURL(blob);const worker=new Worker(url);let finished=false;
const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);worker.terminate();URL.revokeObjectURL(url)};
let timer=setTimeout(()=>{output('Pyodide took too long to download. Check your connection and try again.','error');output('Python could not be loaded.','status');finish()},45000);
worker.onmessage=({data})=>{if(data.type==='ready'){output('Python is ready.','status');clearTimeout(timer);timer=setTimeout(()=>{output('Execution stopped after 8 seconds. Shorten the code and try again.','error');output('Your code may be making a long-running calculation.','status');finish()},8000);worker.postMessage({code:source})}else if(data.type==='stdout')output(data.text);else if(data.type==='stderr')output(data.text,'error');else if(data.type==='error'){output(data.text,'error');finish()}else if(data.type==='done'){output('Finished running.','status');finish()}};
worker.onerror=(event)=>{output(event.message||'The Python runtime could not start.','error');finish()};
parent.postMessage({token,type:'python-ready'},'*');
})();
</script></body></html>`;
  return { token, document: source };
}

function runPythonInFrame(iframe, code, status, consoleOutput) {
  const execution = createPyodideFrameDocument(code);
  iframe.srcdoc = execution.document;
  const listener = (event) => {
    if (event.source !== iframe.contentWindow || event.data?.token !== execution.token) return;
    if (event.data.type === 'python-ready') {
      status.textContent = `Loading Pyodide ${PYODIDE_VERSION}…`;
    } else if (event.data.type === 'python-output') {
      if (event.data.level === 'status') status.textContent = event.data.text;
      else if (event.data.level === 'error') {
        status.textContent = 'Python run stopped with an error.';
        addConsoleLine(consoleOutput, event.data.text, 'error');
      } else {
        addConsoleLine(consoleOutput, event.data.text);
      }
    }
  };
  window.addEventListener('message', listener);
  const removeOnClose = () => window.removeEventListener('message', listener);
  const observer = new MutationObserver(() => {
    if (!iframe.isConnected) {
      removeOnClose();
      observer.disconnect();
    }
  });
  observer.observe(elements.messageList, { childList: true, subtree: true });
}

window.addEventListener('message', (event) => {
  const current = state.currentPreview;
  if (!current || event.source !== current.iframe?.contentWindow || event.data?.token !== current.token) return;
  if (event.data.type === 'console') addConsoleLine(current.consoleOutput, event.data.text, event.data.level);
  if (event.data.type === 'ready') current.status.textContent = 'Sandboxed preview';
});

async function inspectServer() {
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    const result = await response.json();
    $('#ai-connection-status').textContent = result.accessRequired && !state.sessionAccessToken
      ? 'Workspace access protection is on. Enter its session-only token above to use this server.'
      : result.geminiConfigured
        ? 'Secure server proxy ready. Your API key stays on the server.'
        : 'Server proxy is ready. Add a session-only key or configure GEMINI_API_KEY on the server.';
    $('#ai-connection-status').classList.add('settings-helper');
  } catch {
    $('#ai-connection-status').textContent = 'Server status unavailable. Make sure the app server is running.';
  }
}

function selectSettingsTab(tab) {
  const selectedTab = $('[data-settings-tab="' + CSS.escape(tab) + '"]');
  const selectedPanel = $('[data-settings-panel="' + CSS.escape(tab) + '"]');
  if (!selectedTab || !selectedPanel) return;
  $$('.settings-nav-item').forEach((button) => button.classList.toggle('active', button === selectedTab));
  $$('.settings-panel').forEach((panel) => panel.classList.toggle('active', panel === selectedPanel));
  $('#settings-current-label').textContent = selectedTab.textContent.trim();
  $('.settings-scroll').scrollTop = 0;
  if (tab === 'ai') inspectServer();
}

function openSettings(tab = 'general') {
  selectSettingsTab(tab);
  closeMobileSidebar();
  elements.settings.showModal();
}

function closeMobileSidebar() {
  state.mobileSidebarOpen = false;
  elements.sidebar.classList.remove('is-open');
  elements.sidebarBackdrop.classList.remove('is-open');
  $('#open-sidebar').setAttribute('aria-expanded', 'false');
}

function openMobileSidebar() {
  state.mobileSidebarOpen = true;
  elements.sidebar.classList.add('is-open');
  elements.sidebarBackdrop.classList.add('is-open');
  $('#open-sidebar').setAttribute('aria-expanded', 'true');
}

async function startScreenShare() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    showToast('Screen sharing is not available in this browser. Try a recent desktop browser over HTTPS.', 'error');
    return;
  }
  if (!state.settings.plugins.screenContext) {
    showToast('Enable the Screen context plugin in Settings → Plugins & remote first.');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } },
      audio: false,
    });
    state.stream = stream;
    elements.screenPreview.srcObject = stream;
    await elements.screenPreview.play().catch(() => undefined);
    elements.screenHud.hidden = false;
    elements.screenToggle.innerHTML = `${ICONS.close}<span>Stop sharing</span>`;
    elements.screenToggle.setAttribute('aria-pressed', 'true');
    const track = stream.getVideoTracks()[0];
    const onEnded = () => stopScreenShare();
    track?.addEventListener('ended', onEnded, { once: true });
    state.streamTrackListener = onEnded;
    if (elements.liveGuidance.checked) startLiveGuidance();
    closeMobileSidebar();
  } catch (error) {
    if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
      showToast('Screen sharing was cancelled. Your screen will only be shared when you approve it in the browser.');
    } else {
      showToast('Could not start screen sharing. Try a supported desktop browser over HTTPS.', 'error');
    }
  }
}

function stopScreenShare() {
  if (!state.stream) return;
  if (state.guidanceTimer) clearInterval(state.guidanceTimer);
  state.guidanceTimer = null;
  for (const track of state.stream.getTracks()) {
    if (state.streamTrackListener) track.removeEventListener('ended', state.streamTrackListener);
    track.stop();
  }
  state.stream = null;
  state.streamTrackListener = null;
  elements.screenPreview.srcObject = null;
  elements.screenHud.hidden = true;
  elements.screenToggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="m9 21 3-4 3 4m-7 0h8"/></svg><span>Share screen</span>';
  elements.screenToggle.setAttribute('aria-pressed', 'false');
  elements.liveGuidance.checked = false;
}

async function captureScreenFrame() {
  if (!state.stream || elements.screenPreview.readyState < 2) throw new Error('Wait for your shared screen preview to appear.');
  const source = elements.screenPreview;
  const scale = Math.min(1, 1280 / source.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(source.videoHeight * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Screen frame capture is not available in this browser.');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = canvas.toDataURL('image/jpeg', 0.72);
  return {
    inline_data: { mime_type: 'image/jpeg', data: image.split(',')[1] },
  };
}

async function askAboutScreen({ automatic = false } = {}) {
  if (!state.stream) {
    showToast('Start sharing your screen first.');
    return;
  }
  if (state.sending) {
    if (!automatic) showToast('Gemini is still thinking. Wait a moment before asking about another screen frame.');
    return;
  }
  try {
    const frame = await captureScreenFrame();
    const prompt = automatic
      ? 'Please look at this recent screen frame and briefly point out anything useful, unexpected, or worth my attention. If the screen has not changed meaningfully, say that. Do not repeat previous observations unnecessarily.'
      : 'Please look carefully at the current screen I am sharing. Explain what you see and help me with anything that looks confusing, broken, or important. Ask one focused question if more context would help.';
    await sendMessage(prompt, {
      files: [{
        ...frame,
        name: 'Shared screen frame',
        type: 'image/jpeg',
        size: frame.inline_data.data.length,
        dataUrl: `data:image/jpeg;base64,${frame.inline_data.data}`,
      }],
      automatic,
      volatileContext: true,
    });
  } catch (error) {
    if (!automatic) showToast(error.message || 'Could not capture the shared screen.', 'error');
  }
}

function startLiveGuidance() {
  if (!state.stream || !state.settings.plugins.screenContext) {
    elements.liveGuidance.checked = false;
    return;
  }
  if (state.guidanceTimer) clearInterval(state.guidanceTimer);
  showToast('Live guidance is on. Frames are sampled in this browser; Gemini receives one at a time.');
  state.guidanceTimer = setInterval(() => {
    if (!document.hidden && state.stream && !state.sending) askAboutScreen({ automatic: true });
  }, Number(state.settings.frameInterval) * 1000);
}

function saveSettings() {
  const proxyUrl = $('#proxy-url').value.trim();
  if (proxyUrl) {
    try {
      const parsed = new URL(proxyUrl);
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('invalid protocol');
    } catch {
      showToast('Enter a valid HTTPS proxy URL (HTTP is only recommended for local development).', 'error');
      return false;
    }
  }
  const systemPrompt = $('#system-prompt').value.trim();
  if (systemPrompt.length > 10_000) {
    showToast('Additional guidance must stay under 10,000 characters.', 'error');
    return false;
  }
  state.settings.model = $('#model-select').value;
  state.settings.temperature = Number($('#temperature-setting').value);
  state.settings.systemPrompt = systemPrompt;
  state.settings.proxyUrl = proxyUrl;
  state.settings.language = $('#language-pref').value;
  state.settings.responseStyle = $('#response-style').value;
  state.settings.density = $('#layout-density').value;
  state.settings.frameInterval = Number($('#screen-interval').value);
  state.sessionApiKey = $('#session-api-key').value.trim();
  state.sessionAccessToken = $('#session-access-token').value.trim();
  state.settings.remoteUrl = $('#remote-url').value.trim();
  state.remoteToken = $('#remote-token').value.trim();
  state.settings.plugins = Object.fromEntries(
    $$('[data-plugin-toggle]').map((input) => [input.dataset.pluginToggle, input.checked]),
  );
  if (!state.settings.plugins.screenContext) stopScreenShare();
  if (!state.settings.plugins.codeRunner) {
    $$('.preview-card', elements.messageList).forEach((preview) => preview.remove());
    state.currentPreview = null;
  }
  applyDensity();
  persist();
  renderChat();
  updateScreenCapability();
  showToast('Your settings are saved for this browser. API keys stay in memory only.');
  return true;
}

function syncSettingsFields() {
  $('#model-select').value = state.settings.model;
  $('#temperature-setting').value = String(state.settings.temperature);
  $('#temperature-value').textContent = Number(state.settings.temperature).toFixed(1);
  $('#system-prompt').value = state.settings.systemPrompt;
  $('#proxy-url').value = state.settings.proxyUrl;
  $('#response-style').value = state.settings.responseStyle;
  $('#language-pref').value = state.settings.language;
  $('#layout-density').value = state.settings.density;
  $('#screen-interval').value = String(state.settings.frameInterval);
  $('#remote-url').value = state.settings.remoteUrl;
  $('[data-plugin-toggle="fileGenerator"]').checked = state.settings.plugins.fileGenerator;
  $('[data-plugin-toggle="codeRunner"]').checked = state.settings.plugins.codeRunner;
  $('[data-plugin-toggle="screenContext"]').checked = state.settings.plugins.screenContext;
  applyTheme();
  applyDensity();
}

function applyDensity() {
  document.documentElement.dataset.density = state.settings.density;
}

function updateScreenCapability() {
  const available = Boolean(navigator.mediaDevices?.getDisplayMedia);
  const capability = $('#screen-capability');
  capability.textContent = available ? 'Available in this browser' : 'Not available here';
  capability.classList.toggle('unavailable', !available);
  elements.screenToggle.disabled = !available;
  elements.screenToggle.title = available
    ? 'Share a screen after choosing it in your browser'
    : 'This browser does not support screen sharing';
}

async function sendRemoteAction() {
  const endpoint = $('#remote-url').value.trim();
  const feedback = $('#remote-feedback');
  if (!endpoint) {
    feedback.textContent = 'Add a webhook URL first.';
    return;
  }
  const action = $('#remote-action-name').value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(action)) {
    feedback.textContent = 'Use a valid action name with letters, numbers, dots, underscores, or hyphens.';
    return;
  }
  let payload;
  try {
    payload = JSON.parse($('#remote-action-payload').value || '{}');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
  } catch {
    feedback.textContent = 'Payload must be a valid JSON object.';
    return;
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > 10_000) {
    feedback.textContent = 'Action payloads must be 10,000 bytes or smaller.';
    return;
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error();
  } catch {
    feedback.textContent = 'Enter a valid HTTPS webhook URL.';
    return;
  }
  if (parsed.protocol !== 'https:' && location.protocol === 'https:') {
    feedback.textContent = 'HTTPS pages cannot connect to HTTP endpoints. Use HTTPS.';
    return;
  }
  if (!$('#remote-url').value.trim()) return;
  feedback.textContent = 'Sending test action…';
  $('#trigger-remote-action').disabled = true;
  const headers = { 'content-type': 'application/json' };
  const token = $('#remote-token').value.trim();
  if (token) headers.authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(parsed.href, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action,
        timestamp: new Date().toISOString(),
        source: 'apna.ai',
        payload,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`The endpoint replied with HTTP ${response.status}.`);
    feedback.textContent = `Action delivered (${response.status}).`;
  } catch (error) {
    feedback.textContent = error.name === 'AbortError'
      ? 'The endpoint took too long to respond.'
      : error.message?.includes('HTTP ')
        ? error.message
        : 'Could not reach the endpoint. Check network and CORS settings.';
  } finally {
    clearTimeout(timeout);
    $('#trigger-remote-action').disabled = false;
    setTimeout(() => { feedback.textContent = ''; }, 7_000);
  }
}

function makeUserFile() {
  const type = $('#artifact-type').value;
  const rawName = $('#artifact-filename').value.trim();
  const name = sanitizeFilename(rawName || `apna-file.${type}`, type);
  const content = $('#artifact-content').value;
  if (!content.trim()) {
    showToast('Add a little content before creating your file.');
    $('#artifact-content').focus();
    return;
  }
  if (new Blob([content]).size > 200_000) {
    showToast('Files created in chat must be 200 KB or smaller.', 'error');
    return;
  }
  const message = addMessage('model', `Here’s your file, ready to preview or download.`, {
    file: { name, type, content },
  });
  persist();
  elements.artifactDialog.close();
  showToast(`${name} is ready in your chat.`);
  scrollToBottom();
  return message;
}

function findMessage(messageId) {
  return activeChat()?.messages.find((message) => message.id === messageId);
}

function handleMessageAction(actionButton) {
  const { action, messageId, codeIndex } = actionButton.dataset;
  const message = findMessage(messageId);
  if (action === 'run-code') {
    if (!state.settings.plugins.codeRunner) {
      showToast('Enable the In-chat code runner in Settings → Plugins & remote first.');
      return;
    }
    executeCodeBlock(messageId, codeIndex);
  } else if (action === 'download-code') {
    const block = message && getCodeBlock(message, Number(codeIndex));
    if (!block) return;
    const extension = languageExtensions[block.language] || 'txt';
    const filename = sanitizeFilename(`apna-${block.language}`, extension);
    blobDownload(filename, block.code, codeMime(extension));
    showToast(`${filename} downloaded.`);
  } else if (action === 'copy-message' && message) {
    copyText(message.text).then(() => showToast('Copied to your clipboard.')).catch((error) => showToast(error.message, 'error'));
  } else if (action === 'save-response' && message) {
    const filename = sanitizeFilename('apna-response.md', 'md');
    blobDownload(filename, message.text, codeMime('md'));
    showToast(`${filename} downloaded.`);
  } else if ((action === 'preview-file' || action === 'download-file') && message?.file) {
    if (action === 'preview-file') previewArtifact(message.file);
    else {
      blobDownload(message.file.name, message.file.content, codeMime(message.file.type));
      showToast(`${message.file.name} downloaded.`);
    }
  } else if (action === 'close-preview') {
    actionButton.closest('.preview-card')?.remove();
    state.currentPreview = null;
  } else if (action === 'rerun-preview' && actionButton._rerun) {
    actionButton._rerun();
  }
}

function deleteChat(chatId) {
  state.chats = state.chats.filter((chat) => chat.id !== chatId);
  if (state.activeChatId === chatId) state.activeChatId = null;
  persist();
  renderChat();
}

function bindEvents() {
  elements.form.addEventListener('submit', (event) => {
    event.preventDefault();
    sendFromComposer();
  });
  elements.input.addEventListener('input', () => {
    elements.input.style.height = 'auto';
    elements.input.style.height = `${Math.min(elements.input.scrollHeight, 160)}px`;
    updateSendButton();
  });
  elements.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendFromComposer();
    }
  });
  elements.fileInput.addEventListener('change', () => addSelectedFiles(elements.fileInput.files));
  elements.attachments.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-file-index]');
    if (!remove) return;
    state.pendingFiles.splice(Number(remove.dataset.removeFileIndex), 1);
    updateFileTray();
  });
  elements.messageList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button) handleMessageAction(button);
  });
  $('#new-chat').addEventListener('click', () => {
    startNewChat();
    closeMobileSidebar();
  });
  $('#collapse-sidebar').addEventListener('click', (event) => {
    const collapsed = document.documentElement.classList.toggle('sidebar-collapsed');
    event.currentTarget.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    event.currentTarget.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  });
  document.addEventListener('click', (event) => {
    const remove = event.target.closest('.history-remove');
    if (remove) {
      deleteChat(remove.dataset.chatId);
      return;
    }
    const chat = event.target.closest('.history-open');
    if (!chat) return;
    state.activeChatId = chat.dataset.chatId;
    renderChat();
    closeMobileSidebar();
  });
  $('#search-chats').addEventListener('click', () => {
    elements.historySearchWrap.hidden = !elements.historySearchWrap.hidden;
    if (!elements.historySearchWrap.hidden) elements.historySearch.focus();
    else {
      elements.historySearch.value = '';
      updateHistory();
    }
  });
  elements.historySearch.addEventListener('input', updateHistory);
  $('#open-sidebar').addEventListener('click', openMobileSidebar);
  elements.sidebarBackdrop.addEventListener('click', closeMobileSidebar);
  $('#open-settings').addEventListener('click', () => openSettings());
  $('#open-settings-top').addEventListener('click', () => openSettings());
  $('#settings-close').addEventListener('click', () => elements.settings.close());
  $('#settings-close-mobile').addEventListener('click', () => elements.settings.close());
  $('#settings-done').addEventListener('click', () => elements.settings.close());
  elements.settings.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-settings-tab]');
    if (tab) selectSettingsTab(tab.dataset.settingsTab);
  });
  $$('.theme-quick-toggle').forEach((button) => button.addEventListener('click', () => {
    state.settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    persist();
  }));
  $('#theme-selector').addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-choice]');
    if (!button) return;
    state.settings.theme = button.dataset.themeChoice;
    applyTheme();
    persist();
  });
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.settings.theme === 'system') applyTheme();
  });
  $('#temperature-setting').addEventListener('input', (event) => {
    $('#temperature-value').textContent = Number(event.target.value).toFixed(1);
  });
  $('#save-ai-settings').addEventListener('click', () => {
    if (saveSettings()) inspectServer();
  });
  $('#save-plugins').addEventListener('click', () => saveSettings());
  $('#toggle-api-key-visibility').addEventListener('click', (event) => {
    const input = $('#session-api-key');
    input.type = input.type === 'password' ? 'text' : 'password';
    event.currentTarget.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
  $('#toggle-access-token-visibility').addEventListener('click', (event) => {
    const input = $('#session-access-token');
    input.type = input.type === 'password' ? 'text' : 'password';
    event.currentTarget.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
  $('#toggle-remote-token-visibility').addEventListener('click', (event) => {
    const input = $('#remote-token');
    input.type = input.type === 'password' ? 'text' : 'password';
    event.currentTarget.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
  $('#trigger-remote-action').addEventListener('click', sendRemoteAction);
  elements.screenToggle.addEventListener('click', () => state.stream ? stopScreenShare() : startScreenShare());
  $('#screen-share-stop').addEventListener('click', stopScreenShare);
  $('#ask-screen').addEventListener('click', () => askAboutScreen());
  elements.liveGuidance.addEventListener('change', () => {
    if (elements.liveGuidance.checked) startLiveGuidance();
    else {
      clearInterval(state.guidanceTimer);
      state.guidanceTimer = null;
      showToast('Live guidance is off. Your screen remains shared until you stop it.');
    }
  });
  $$('.suggestion-card').forEach((button) => button.addEventListener('click', () => {
    elements.input.value = button.dataset.prompt || '';
    updateSendButton();
    sendFromComposer();
  }));
  $('#generate-file-open').addEventListener('click', () => {
    if (!state.settings.plugins.fileGenerator) {
      showToast('Enable the File generator in Settings → Plugins & remote first.');
      return;
    }
    createFileDialog();
  });
  $('#artifact-dialog-close').addEventListener('click', () => elements.artifactDialog.close());
  $('#preview-dialog-close').addEventListener('click', () => elements.previewDialog.close());
  $('#artifact-type').addEventListener('change', syncFilenameExtension);
  $('#artifact-filename').addEventListener('blur', () => {
    const filename = $('#artifact-filename');
    const extension = $('#artifact-type').value;
    if (!filename.value.toLowerCase().endsWith(`.${extension}`)) syncFilenameExtension();
  });
  $('#artifact-preview-toggle').addEventListener('click', () => {
    const preview = $('#artifact-preview');
    const type = $('#artifact-type').value;
    preview.hidden = !preview.hidden;
    if (!preview.hidden) {
      preview.textContent = $('#artifact-content').value.slice(0, 20_000) || 'Your preview will appear here.';
      if (type === 'json') {
        try {
          preview.textContent = JSON.stringify(JSON.parse($('#artifact-content').value), null, 2).slice(0, 20_000);
        } catch {
          preview.textContent = 'This draft is not valid JSON yet.\n\n' + preview.textContent;
        }
      }
    }
  });
  $('#artifact-create').addEventListener('click', makeUserFile);
  $('#file-preview-download').addEventListener('click', () => {
    if (!state.activeArtifact) return;
    blobDownload(state.activeArtifact.name, state.activeArtifact.content, codeMime(state.activeArtifact.type));
    showToast(`${state.activeArtifact.name} downloaded.`);
  });
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      startNewChat();
    }
    if (event.key === 'Escape' && state.mobileSidebarOpen) closeMobileSidebar();
  });
  window.addEventListener('beforeunload', () => {
    if (state.stream) stopScreenShare();
  });
}

function init() {
  syncSettingsFields();
  bindEvents();
  renderChat();
  updateScreenCapability();
  if (!state.chats.length) startNewChat({ focus: false });
  else renderChat();
  $('#app-version').textContent = `v${document.title.includes('apna.ai') ? '1.0.0' : ''}`;
}

init();
