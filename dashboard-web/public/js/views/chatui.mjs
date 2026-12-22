import { createAnsiLineParser, isPermissionLine, normalizeComparable } from '../lib/ansi.mjs';
import { renderMarkdown } from '../components/markdown.mjs';
import { listModes } from '../lib/modes.mjs';

const MAX_ECHO_AGE_MS = 30000;
const SCROLL_BOTTOM_THRESHOLD = 72;
const COMMAND_PREFIX = '/catabull';

let root = null;
let onSubmitPrompt = null;
let onNewChatRequest = null;
let onListSessionsRequest = null;
let onSelectSessionRequest = null;
let messagesEl = null;
let jumpToLatestEl = null;
let formEl = null;
let inputEl = null;
let sendEl = null;
let newChatEl = null;
let sessionPickerEl = null;
let sessionMenuEl = null;
let suggestionsEl = null;
let currentAgent = '';
let messages = [];
let pendingEchoes = [];
let messageId = 0;
let visibleSuggestions = [];
let activeSuggestionIndex = -1;
let commandSuggestions = null;
let workingMessageId = null;
let onMessagesChange = null;
let followingOutput = true;

const MAX_PERSISTED_MESSAGES = 200;
const PERSISTABLE_ROLES = new Set(['user', 'assistant', 'system', 'permission']);

const parser = createAnsiLineParser(handleParsedLine);

function isEphemeralSystemMessage(message = {}) {
  if (message.role !== 'system') return false;
  const text = String(message.text || '').trim();
  return (message.tone === 'error' && /^connection error$/i.test(text))
    || /^switching to .+(\.\.\.|…)$/i.test(text);
}

function esc(value = '') {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function consumeEcho(line) {
  const now = Date.now();
  const normalized = normalizeComparable(line);
  pendingEchoes = pendingEchoes.filter(item => now - item.createdAt < MAX_ECHO_AGE_MS);
  const index = pendingEchoes.findIndex(item => item.line === normalized);
  if (index === -1) return false;
  pendingEchoes.splice(index, 1);
  return true;
}

function queueUserEchoes(text) {
  const createdAt = Date.now();
  const lines = text
    .split(/\r?\n/)
    .map(line => normalizeComparable(line))
    .filter(Boolean);
  pendingEchoes.push(...lines.map(line => ({ line, createdAt })));
}

function createMessage(role, text, meta = {}) {
  return { id: ++messageId, role, text, tone: meta.tone || 'default', agent: meta.agent || '' };
}

function sanitizePersistedMessages(snapshot = []) {
  if (!Array.isArray(snapshot)) return [];
  return snapshot
    .filter((message) => message && typeof message === 'object' && PERSISTABLE_ROLES.has(message.role))
    .filter((message) => !isEphemeralSystemMessage(message))
    .map((message) => createMessage(message.role, String(message.text || ''), {
      tone: message.tone === 'error' ? 'error' : 'default',
      agent: typeof message.agent === 'string' ? message.agent : '',
    }))
    .filter((message) => message.text || message.role === 'permission')
    .slice(-MAX_PERSISTED_MESSAGES);
}

function getPersistedMessagesSnapshot() {
  return messages
    .filter((message) => PERSISTABLE_ROLES.has(message.role))
    .filter((message) => !isEphemeralSystemMessage(message))
    .map((message) => ({
      role: message.role,
      text: message.text,
      tone: message.tone === 'error' ? 'error' : 'default',
      agent: message.agent || '',
    }))
    .slice(-MAX_PERSISTED_MESSAGES);
}

function emitMessagesChange() {
  if (typeof onMessagesChange !== 'function') return;
  onMessagesChange(getPersistedMessagesSnapshot());
}

function removeMessageById(id) {
  if (!id) return;
  messages = messages.filter(message => message.id !== id);
}

function pushMessage(role, text, meta = {}) {
  messages.push(createMessage(role, text, meta));
  renderMessages();
}

function appendAssistantLine(line) {
  const last = messages[messages.length - 1];
  if (last?.role === 'assistant') {
    last.text += `${last.text ? '\n' : ''}${line}`;
  } else {
    messages.push(createMessage('assistant', line, { agent: currentAgent }));
  }
  renderMessages();
}

function handleParsedLine(line) {
  if (!line) return;
  if (consumeEcho(line)) return;
  if (isPermissionLine(line)) {
    addPermissionMessage(line);
    return;
  }
  appendAssistantLine(line);
}

function renderMessage(message) {
  if (message.role === 'working') {
    return `
      <article class="chat-bubble assistant working">
        <div class="chat-meta">${esc(message.agent || currentAgent || 'assistant')}</div>
        <div class="chat-working">
          <span class="chat-working-label">${esc(message.text || 'Working')}</span>
          <span class="chat-working-dots" aria-hidden="true">
            <span></span>
            <span></span>
            <span></span>
          </span>
        </div>
      </article>
    `;
  }

  if (message.role === 'assistant') {
    return `
      <article class="chat-bubble assistant">
        <div class="chat-meta">${esc(message.agent || currentAgent || 'assistant')}</div>
        <div class="chat-markdown markdown-body">${renderMarkdown(message.text)}</div>
      </article>
    `;
  }

  if (message.role === 'permission') {
    return `<div class="permission-chip" role="status">${esc(message.text)}</div>`;
  }

  if (message.role === 'system') {
    return `<div class="chat-system ${message.tone === 'error' ? 'error' : ''}">${esc(message.text)}</div>`;
  }

  return `
    <article class="chat-bubble user">
      <div class="chat-meta">you</div>
      <div class="chat-text">${esc(message.text)}</div>
    </article>
  `;
}

export function shouldFollowChatOutput({ scrollHeight = 0, scrollTop = 0, clientHeight = 0, threshold = SCROLL_BOTTOM_THRESHOLD } = {}) {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

function renderMessages() {
  if (!messagesEl) return;
  const shouldFollow = followingOutput || shouldFollowChatOutput(messagesEl);
  messagesEl.innerHTML = messages.length
    ? messages.map(renderMessage).join('')
    : `
      <div class="chat-empty-state">
        <span class="chat-empty-icon" aria-hidden="true">
          <svg width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h26a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H17l-7 7v-7H9a3 3 0 0 1-3-3V15a3 3 0 0 1 3-3z"/><circle cx="17" cy="22" r="1.6" fill="currentColor" stroke="none"/><circle cx="22" cy="22" r="1.6" fill="currentColor" stroke="none"/><circle cx="27" cy="22" r="1.6" fill="currentColor" stroke="none"/></svg>
        </span>
        <h3>How can I help?</h3>
        <p>Choose a skill to evaluate a role, tailor your CV or prepare for an interview.</p>
      </div>
    `;
  if (shouldFollow) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
    followingOutput = true;
  } else {
    followingOutput = false;
  }
  if (jumpToLatestEl) jumpToLatestEl.hidden = followingOutput || !messages.length;
  emitMessagesChange();
}

function getCommandSuggestions() {
  if (commandSuggestions) return commandSuggestions;
  commandSuggestions = listModes().map((mode) => ({
    id: mode.id,
    command: `${COMMAND_PREFIX} ${mode.slash}`,
    description: mode.description,
    needsTarget: mode.needsTarget,
    targetKind: mode.targetKind,
    search: [mode.label, mode.description, mode.group, mode.slash, `${COMMAND_PREFIX} ${mode.slash}`]
      .join(' ')
      .toLowerCase(),
  }));
  return commandSuggestions;
}

function suggestionHint(item) {
  if (!item.needsTarget) return 'Insert into chat.';
  if (item.targetKind === 'url') return 'Add a job URL after the command.';
  if (item.targetKind === 'company') return 'Add a company name after the command.';
  if (item.targetKind === 'jd-text') return 'Paste the job text or prompt context after the command.';
  return 'Add any required context after the command.';
}

function escapeAttribute(value = '') {
  return esc(value).replace(/'/g, '&#39;');
}

function sessionTitle(record = {}) {
  return record.title || `${record.agent || 'chat'} session`;
}

function renderSessionMenu(records = []) {
  if (!sessionMenuEl) return;
  const visible = records.filter(record => record && record.id);
  if (!visible.length) {
    sessionMenuEl.innerHTML = '<div class="chat-session-empty">No saved sessions yet.</div>';
    return;
  }
  sessionMenuEl.innerHTML = `
    <div class="chat-session-menu-title">Previous sessions</div>
    <div class="chat-session-list">
      ${visible.map((record) => `
        <button type="button" class="chat-session-item" data-session-record-id="${escapeAttribute(record.id)}">
          <span class="chat-session-main">${esc(sessionTitle(record))}</span>
          <span class="chat-session-meta">${esc(record.agent || 'agent')}${record.model ? ' / ' + esc(record.model) : ''} · ${esc(record.updatedLabel || '')}</span>
        </button>
      `).join('')}
    </div>
  `;
}

function closeSessionMenu() {
  if (!sessionMenuEl) return;
  sessionMenuEl.hidden = true;
}

function toggleSessionMenu() {
  if (!sessionMenuEl) return;
  if (!sessionMenuEl.hidden) {
    closeSessionMenu();
    return;
  }
  const records = typeof onListSessionsRequest === 'function' ? onListSessionsRequest() : [];
  renderSessionMenu(records);
  sessionMenuEl.hidden = false;
}

function parseCommandQuery(value = '') {
  const [firstLine = ''] = value.split(/\r?\n/, 1);
  const query = firstLine.trim();
  if (!query.startsWith('/')) return null;

  const lower = query.toLowerCase();
  if (COMMAND_PREFIX.startsWith(lower)) {
    return '';
  }

  if (lower === COMMAND_PREFIX) {
    return '';
  }

  if (!lower.startsWith(`${COMMAND_PREFIX} `)) {
    return null;
  }

  return lower.slice(COMMAND_PREFIX.length + 1).trim();
}

function closeSuggestions() {
  visibleSuggestions = [];
  activeSuggestionIndex = -1;
  renderSuggestions();
}

function renderSuggestions() {
  if (!suggestionsEl) return;
  root.querySelector('#chat-skills')?.setAttribute('aria-expanded', String(Boolean(visibleSuggestions.length)));
  if (!visibleSuggestions.length) {
    suggestionsEl.hidden = true;
    suggestionsEl.innerHTML = '';
    return;
  }

  suggestionsEl.hidden = false;
  suggestionsEl.innerHTML = `
    <div class="chat-command-header">CataBull skills</div>
    <div class="chat-command-list" role="listbox" aria-label="CataBull skills">
      ${visibleSuggestions.map((item, index) => `
        <button
          type="button"
          class="chat-command-item${index === activeSuggestionIndex ? ' active' : ''}"
          data-command-index="${index}"
          data-command-value="${escapeAttribute(item.command)}"
          role="option"
          aria-selected="${index === activeSuggestionIndex ? 'true' : 'false'}"
        >
          <span class="chat-command-name">${esc(item.command)}</span>
          <span class="chat-command-desc">${esc(item.description)}</span>
          <span class="chat-command-hint">${esc(suggestionHint(item))}</span>
        </button>
      `).join('')}
    </div>
  `;
}

function updateSuggestions() {
  const query = parseCommandQuery(inputEl?.value || '');
  if (query === null) {
    closeSuggestions();
    return;
  }

  visibleSuggestions = getCommandSuggestions().filter((item) => (
    !query || item.search.includes(query)
  ));
  activeSuggestionIndex = visibleSuggestions.length ? 0 : -1;
  renderSuggestions();
}

function applySuggestion(index) {
  const item = visibleSuggestions[index];
  if (!item || !inputEl) return false;
  const draft = parseCommandQuery(inputEl.value) === null ? inputEl.value : '';
  inputEl.setCustomValidity('');
  inputEl.value = item.command + (draft || item.needsTarget ? ' ' + draft : '');
  inputEl.focus();
  inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
  closeSuggestions();
  return true;
}

function moveSuggestion(delta) {
  if (!visibleSuggestions.length) return false;
  const total = visibleSuggestions.length;
  activeSuggestionIndex = activeSuggestionIndex < 0
    ? 0
    : (activeSuggestionIndex + delta + total) % total;
  renderSuggestions();
  return true;
}

function bindComposer() {
  if (!formEl || !inputEl || !sendEl || !suggestionsEl) return;

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = inputEl.value.trim();
    if (!value || !onSubmitPrompt) return;
    const incomplete = getCommandSuggestions().find(item => item.needsTarget && item.command === value);
    if (incomplete) {
      inputEl.setCustomValidity(suggestionHint(incomplete));
      inputEl.reportValidity();
      return;
    }
    inputEl.value = '';
    closeSuggestions();
    await onSubmitPrompt(value);
  });

  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && visibleSuggestions.length) {
      event.preventDefault();
      moveSuggestion(1);
      return;
    }

    if (event.key === 'ArrowUp' && visibleSuggestions.length) {
      event.preventDefault();
      moveSuggestion(-1);
      return;
    }

    if ((event.key === 'Enter' || event.key === 'Tab') && visibleSuggestions.length && activeSuggestionIndex >= 0) {
      event.preventDefault();
      applySuggestion(activeSuggestionIndex);
      return;
    }

    if (event.key === 'Escape' && visibleSuggestions.length) {
      event.preventDefault();
      closeSuggestions();
      return;
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      formEl.requestSubmit();
    }
  });

  inputEl.addEventListener('input', () => { inputEl.setCustomValidity(''); updateSuggestions(); });
  inputEl.addEventListener('focus', updateSuggestions);

  suggestionsEl.addEventListener('mousedown', event => event.preventDefault());
  suggestionsEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-command-index]');
    if (!button) return;
    event.preventDefault();
    applySuggestion(Number(button.dataset.commandIndex));
  });
}

export function init(container, { onSubmit, onNewChat, onListSessions, onSelectSession, onMessagesChange: onMessagesChangeCallback } = {}) {
  root = container;
  onSubmitPrompt = onSubmit || null;
  onNewChatRequest = onNewChat || null;
  onListSessionsRequest = onListSessions || null;
  onSelectSessionRequest = onSelectSession || null;
  onMessagesChange = onMessagesChangeCallback || null;

  if (!root) return;
  root.innerHTML = `
    <div class="chatui-shell">
      <div class="chat-messages" id="chat-messages"></div>
      <button type="button" class="chat-jump-latest" id="chat-jump-latest" hidden>Jump to latest ↓</button>
      <form class="chat-composer" id="chat-composer">
        <div class="chat-pickers">
          <label>Agent<select id="agent-select" aria-label="Agent"></select></label>
          <label>Model<select id="chat-model" aria-label="Model" title="CLI suggestions, not verified account access"></select></label>
        </div>
        <input id="chat-model-id" aria-label="Custom model ID" placeholder="Model ID or provider/model" maxlength="200" required disabled hidden>
        <textarea aria-label="Message" id="chat-composer-input" class="form-textarea chat-composer-input" placeholder="Ask CataBull or type / for skills…" rows="3"></textarea>
        <div class="chat-command-suggestions" id="chat-command-suggestions" hidden></div>
        <div class="chat-composer-actions">
          <button type="button" class="btn btn-ghost btn-sm chat-new-btn" id="chat-new-btn" title="Start a new chat">+ New</button>
          <div class="chat-session-picker">
            <button type="button" class="btn btn-ghost btn-sm chat-session-btn" id="chat-session-btn" title="Previous sessions" aria-label="Previous sessions">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg>
            </button>
            <div class="chat-session-menu" id="chat-session-menu" hidden></div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="chat-skills" aria-expanded="false" aria-controls="chat-command-suggestions">✦ Skills</button>
          <button type="submit" class="btn btn-primary btn-sm" id="chat-composer-send">Send</button>
        </div>
      </form>
    </div>
  `;

  messagesEl = root.querySelector('#chat-messages');
  jumpToLatestEl = root.querySelector('#chat-jump-latest');
  formEl = root.querySelector('#chat-composer');
  inputEl = root.querySelector('#chat-composer-input');
  sendEl = root.querySelector('#chat-composer-send');
  newChatEl = root.querySelector('#chat-new-btn');
  sessionPickerEl = root.querySelector('#chat-session-btn');
  sessionMenuEl = root.querySelector('#chat-session-menu');
  suggestionsEl = root.querySelector('#chat-command-suggestions');

  bindComposer();
  const skills = root.querySelector('#chat-skills');
  skills.onclick = () => {
    if (!suggestionsEl.hidden) { closeSuggestions(); return; }
    closeSessionMenu();
    inputEl.focus();
    visibleSuggestions = getCommandSuggestions();
    activeSuggestionIndex = 0;
    renderSuggestions();
  };
  document.addEventListener('click', event => {
    if (!formEl.contains(event.target) || sessionPickerEl?.contains(event.target)) closeSuggestions();
  });
  if (messagesEl) {
    messagesEl.addEventListener('scroll', () => {
      followingOutput = shouldFollowChatOutput(messagesEl);
      if (jumpToLatestEl) jumpToLatestEl.hidden = followingOutput || !messages.length;
    }, { passive: true });
  }
  jumpToLatestEl?.addEventListener('click', () => {
    followingOutput = true;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    jumpToLatestEl.hidden = true;
  });
  if (newChatEl) {
    newChatEl.addEventListener('click', () => {
      closeSessionMenu();
      if (typeof onNewChatRequest === 'function') onNewChatRequest();
    });
  }
  if (sessionPickerEl) {
    sessionPickerEl.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleSessionMenu();
    });
  }
  if (sessionMenuEl) {
    sessionMenuEl.addEventListener('click', (event) => {
      const button = event.target.closest('[data-session-record-id]');
      if (!button) return;
      closeSessionMenu();
      if (typeof onSelectSessionRequest === 'function') onSelectSessionRequest(button.dataset.sessionRecordId);
    });
  }
  document.addEventListener('click', closeSessionMenu);
  renderMessages();
}

export function reset(agent = '') {
  currentAgent = agent || currentAgent;
  messages = [];
  pendingEchoes = [];
  workingMessageId = null;
  parser.reset();
  renderMessages();
}

export function restoreMessages(snapshot = [], agent = '') {
  currentAgent = agent || currentAgent;
  pendingEchoes = [];
  workingMessageId = null;
  parser.reset();
  messages = sanitizePersistedMessages(snapshot);
  renderMessages();
}

export function getMessagesSnapshot() {
  return getPersistedMessagesSnapshot();
}

export function setAgent(agent) {
  currentAgent = agent || '';
}

export function addUserMessage(text) {
  queueUserEchoes(text);
  pushMessage('user', text);
}

export function addSystemMessage(text, tone = 'default') {
  pushMessage('system', text, { tone });
}

export function addPermissionMessage(text) {
  if (!text) return;
  hideWorkingMessage();
  pushMessage('permission', text);
}

export function addAssistantMessage(text, agent = '') {
  if (!text) return;
  hideWorkingMessage();
  pushMessage('assistant', text, { agent: agent || currentAgent });
}

export function showWorkingMessage(text = 'Working', agent = '') {
  hideWorkingMessage();
  const message = createMessage('working', text, { agent: agent || currentAgent });
  workingMessageId = message.id;
  messages.push(message);
  renderMessages();
}

export function hideWorkingMessage() {
  if (!workingMessageId) return;
  removeMessageById(workingMessageId);
  workingMessageId = null;
  renderMessages();
}

export function handleOutput(chunk) {
  parser.push(chunk);
}

export function handleError(text) {
  hideWorkingMessage();
  addSystemMessage(text, 'error');
}

export function handleExit(code) {
  addSystemMessage(`Session ended (exit code: ${code})`);
}

export function focusInput() {
  inputEl?.focus();
}