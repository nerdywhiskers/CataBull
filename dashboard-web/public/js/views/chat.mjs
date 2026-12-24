import { validModel } from '../lib/chat-models.mjs';
import { listModes, runModePrompt } from '../lib/modes.mjs';
import { api } from '../api.mjs';
import { isPermissionLine, stripAnsi } from '../lib/ansi.mjs';
import { isSessionConflict } from '../lib/session-conflict.mjs';
import {
  addAssistantMessage,
  addPermissionMessage,
  addSystemMessage,
  addUserMessage,
  focusInput as focusChatInput,
  getMessagesSnapshot,
  hideWorkingMessage,
  init as initChatUi,
  restoreMessages as restoreChatMessages,
  setAgent as setChatAgent,
  showWorkingMessage,
} from './chatui.mjs';

let agents = [];
let currentAgent = '';
let drawerInitialized = false;
let drawerVisible = false;
let agentsReady = null;
let suppressTranscriptPersistence = false;
let activeChatContextId = '';
const drafts = new Map();
function shouldAutoOpenDrawer() {
  // On mobile the drawer becomes a full overlay. Reopening it automatically
  // from a desktop preference hides the dashboard behind chat on first load.
  return window.innerWidth > 1180 && localStorage.getItem('catabull-terminal-open') !== 'false';
}
const AGENT_STORAGE_KEY = 'catabull-terminal-agent';
const AGENT_SESSIONS_STORAGE_KEY = 'catabull-chat-agent-sessions';
const CHAT_TRANSCRIPTS_STORAGE_KEY = 'catabull-chat-transcripts';
const CHAT_RECORDS_STORAGE_KEY = 'catabull-chat-session-records';
const CURRENT_CHAT_RECORD_STORAGE_KEY = 'catabull-chat-current-session-record';
const MAX_SESSION_RECORDS = 20;

// Per-agent capability map populated from /terminal/agents.
let continuationSupport = {};

// Sticky session id per agent. claude uses --session-id <uuid>; same uuid on
// every turn means "continue this conversation," fresh uuid means "new chat."
// codex falls back to "resume last" (no per-id session control in exec mode),
// so for codex this map only tracks "have we seen at least one turn yet?".
const agentSessions = loadAgentSessions();
const chatRecords = loadChatRecords();
let currentChatRecordId = loadCurrentChatRecordId();
ensureCurrentChatRecord();
activeChatContextId = currentChatRecordId;
pruneOrphanedAgentSessions();

function loadAgentSessions() {
  try {
    const raw = localStorage.getItem(AGENT_SESSIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveAgentSessions() {
  try { localStorage.setItem(AGENT_SESSIONS_STORAGE_KEY, JSON.stringify(agentSessions)); } catch {}
}

function loadLegacyChatTranscripts() {
  try {
    const raw = localStorage.getItem(CHAT_TRANSCRIPTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveChatRecords() {
  try { localStorage.setItem(CHAT_RECORDS_STORAGE_KEY, JSON.stringify(chatRecords)); } catch {}
}

function saveCurrentChatRecordId() {
  try { localStorage.setItem(CURRENT_CHAT_RECORD_STORAGE_KEY, currentChatRecordId || ''); } catch {}
}

function loadCurrentChatRecordId() {
  try { return localStorage.getItem(CURRENT_CHAT_RECORD_STORAGE_KEY) || ''; } catch { return ''; }
}

function createChatRecord({ agent = currentAgent || '', sessionId = null, messages = [] } = {}) {
  return {
    id: newSessionId(),
    model: preferredModel(agent),
    agent,
    sessionId,
    messages,
    title: sessionRecordTitle(messages, agent),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function loadChatRecords() {
  try {
    const raw = localStorage.getItem(CHAT_RECORDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter(record => record && record.id);
    }
  } catch {}

  const legacy = loadLegacyChatTranscripts();
  const migrated = Object.entries(legacy)
    .filter(([, value]) => Array.isArray(value?.messages) && value.messages.length > 0)
    .map(([agent, value]) => ({
      id: newSessionId(),
      agent,
      sessionId: agentSessions[agent] || null,
      messages: value.messages,
      title: sessionRecordTitle(value.messages, agent),
      createdAt: value.updatedAt || Date.now(),
      updatedAt: value.updatedAt || Date.now(),
    }));
  if (migrated.length) {
    try { localStorage.setItem(CHAT_RECORDS_STORAGE_KEY, JSON.stringify(migrated.slice(0, MAX_SESSION_RECORDS))); } catch {}
  }
  return migrated.slice(0, MAX_SESSION_RECORDS);
}

function withTranscriptPersistencePaused(callback) {
  suppressTranscriptPersistence = true;
  try {
    return callback();
  } finally {
    suppressTranscriptPersistence = false;
  }
}

function recordHasAgentSession(name) {
  return chatRecords.some(record => record.agent === name && record.sessionId === agentSessions[name]);
}

function pruneOrphanedAgentSessions() {
  let changed = false;
  for (const name of Object.keys(agentSessions)) {
    if (recordHasAgentSession(name)) continue;
    delete agentSessions[name];
    changed = true;
  }
  if (changed) saveAgentSessions();
}

function persistCurrentTranscript(snapshot = getMessagesSnapshot()) {
  if (suppressTranscriptPersistence) return;
  const record = ensureCurrentChatRecord();
  record.agent = currentAgent || record.agent || '';
  record.sessionId = agentSessions[currentAgent] || record.sessionId || null;
  record.messages = Array.isArray(snapshot) ? snapshot : [];
  record.title = sessionRecordTitle(record.messages, record.agent);
  record.updatedAt = Date.now();
  trimChatRecords();
  saveChatRecords();
}

function sessionRecordTitle(messages = [], agent = '') {
  const firstUser = messages.find(message => message?.role === 'user' && message.text);
  const text = String(firstUser?.text || agent || 'Chat').replace(/\s+/g, ' ').trim();
  return text.length > 44 ? `${text.slice(0, 43)}...` : text;
}

function ensureCurrentChatRecord() {
  let record = chatRecords.find(item => item.id === currentChatRecordId);
  if (!record) {
    record = createChatRecord();
    chatRecords.unshift(record);
    currentChatRecordId = record.id;
    saveCurrentChatRecordId();
    trimChatRecords();
    saveChatRecords();
  }
  return record;
}

// Keep unsent prompts in memory only, never in localStorage or session titles.
function switchDraft(nextId) {
  const input = document.getElementById('chat-composer-input');
  if (!input) return;
  if (input.value) drafts.set(currentChatRecordId, input.value);
  else drafts.delete(currentChatRecordId);
  input.value = drafts.get(nextId) || '';
  input.dispatchEvent(new Event('input'));
}

function trimChatRecords() {
  chatRecords.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const removed of chatRecords.splice(MAX_SESSION_RECORDS)) drafts.delete(removed.id);
}

function restoreCurrentChatTranscript() {
  const record = ensureCurrentChatRecord();
  const snapshot = Array.isArray(record.messages) ? record.messages : [];
  withTranscriptPersistencePaused(() => {
    restoreChatMessages(snapshot, currentAgent);
  });
}

function recordMessageCount(record = {}) {
  return Array.isArray(record.messages) ? record.messages.length : 0;
}

export function resolveAgentSwitchTarget({ currentRecord = null, nextAgent = '', records = [] } = {}) {
  if (!nextAgent) return currentRecord || null;
  if (!currentRecord) {
    return records
      .filter(record => record?.agent === nextAgent)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  }
  if (currentRecord.agent === nextAgent) return currentRecord;
  if (!recordMessageCount(currentRecord)) return currentRecord;
  return records
    .filter(record => record?.id !== currentRecord.id && record?.agent === nextAgent)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
}

function activateChatRecord(record) {
  if (!record) return;
  if (record.agent && !agents.includes(record.agent)) {
    addSystemMessage('This conversation’s agent is not installed.', 'error');
    return;
  }
  switchDraft(record.id);
  activeChatContextId = newSessionId();
  currentChatRecordId = record.id;
  saveCurrentChatRecordId();
  if (record.agent && agents.includes(record.agent)) {
    currentAgent = record.agent;
    localStorage.setItem(AGENT_STORAGE_KEY, currentAgent);
    document.getElementById('agent-select') && (document.getElementById('agent-select').value = currentAgent);
  }
  if (record.agent) {
    if (record.sessionId) agentSessions[record.agent] = record.sessionId;
    else delete agentSessions[record.agent];
    saveAgentSessions();
  }
  setChatAgent(currentAgent);
  restoreCurrentChatTranscript();
  refreshModels();
}
export function formatSessionRecordForMenu(record = {}, now = Date.now()) {
  const updatedAt = Number(record.updatedAt || 0);
  const ageMs = Math.max(0, now - updatedAt);
  const minutes = Math.floor(ageMs / 60_000);
  const hours = Math.floor(ageMs / 3_600_000);
  const days = Math.floor(ageMs / 86_400_000);
  const updatedLabel = !updatedAt
    ? ''
    : minutes < 1
    ? 'just now'
    : minutes < 60
    ? `${minutes}m ago`
    : hours < 24
    ? `${hours}h ago`
    : `${days}d ago`;
  return {
    id: record.id,
    title: record.title || sessionRecordTitle(record.messages, record.agent),
    agent: record.agent || '',
    model: record.model || '',
    updatedLabel,
  };
}

function listSessionRecordsForMenu() {
  return chatRecords
    .filter(record => drafts.has(record.id) || (Array.isArray(record.messages) && record.messages.length > 0))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map(record => formatSessionRecordForMenu(record));
}

function selectChatRecord(recordId) {
  const record = chatRecords.find(item => item.id === recordId);
  if (!record) return;
  activateChatRecord(record);
}

function agentSupportsContinuation(name) {
  return Boolean(continuationSupport[name]);
}

function newSessionId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  // Fallback for very old browsers; not RFC-compliant but unique enough.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function ensureSessionId(name) {
  if (!agentSessions[name]) {
    agentSessions[name] = newSessionId();
    saveAgentSessions();
  }
  if (name === currentAgent) {
    const record = ensureCurrentChatRecord();
    record.agent = name;
    record.sessionId = agentSessions[name];
    record.updatedAt = Date.now();
    saveChatRecords();
  }
  return agentSessions[name];
}

export function shouldApplyChatTurn(turnId, currentTurnId) {
  return Boolean(turnId && currentTurnId && turnId === currentTurnId);
}

// Sticky-session agents create a named session on turn one, then resume it.
export function shouldContinueAgentSession({ supportsContinuation, hasSession }) {
  return Boolean(supportsContinuation && hasSession);
}

export function textContainsPermissionPrompt(value = '') {
  return stripAnsi(String(value || ''))
    .split(/\r?\n/)
    .some(line => isPermissionLine(line));
}

export function resolveInitialChatAgent({ availableAgents = [], persistedAgent = '', preferredAgent = '', currentRecord = null } = {}) {
  if (currentRecord?.agent && availableAgents.includes(currentRecord.agent)) return currentRecord.agent;
  if (persistedAgent && availableAgents.includes(persistedAgent)) return persistedAgent;
  if (preferredAgent && availableAgents.includes(preferredAgent)) return preferredAgent;
  return availableAgents[0] || '';
}

async function loadAgents() {
  try {
    const [agentsRes, profileRes] = await Promise.all([
      fetch('/api/v1/terminal/agents').then(r => r.json()).catch(() => ({ agents: [] })),
      fetch('/api/v1/profile').then(r => r.json()).catch(() => ({ profile: null })),
    ]);
    agents = agentsRes.agents || [];
    continuationSupport = agentsRes.continuationSupport || {};
    const persisted = localStorage.getItem(AGENT_STORAGE_KEY);
    const preferred = profileRes?.profile?.preferences?.agent;
    const currentRecord = ensureCurrentChatRecord();
    currentAgent = resolveInitialChatAgent({
      availableAgents: agents,
      persistedAgent: persisted,
      preferredAgent: preferred,
      currentRecord,
    });
    if (currentAgent && !currentRecord.agent) {
      currentRecord.model = preferredModel(currentAgent);
      currentRecord.agent = currentAgent;
      currentRecord.updatedAt = currentRecord.updatedAt || Date.now();
      saveChatRecords();
    }
    if (currentAgent) {
      localStorage.setItem(AGENT_STORAGE_KEY, currentAgent);
    }
    setChatAgent(currentAgent);
  } catch {
    agents = [];
  }
}

function updateStatus(state) {
  // Status is now reflected in the Chat button in the main nav: dot color
  // for at-a-glance state, tooltip for the literal label. The drawer header
  // no longer carries its own indicator.
  const toggleDot = document.getElementById('terminal-toggle-dot');
  const toggleBtn = document.getElementById('terminal-toggle');
  const color = state === 'connected'
    ? 'var(--green)'
    : state === 'connecting'
    ? 'var(--yellow)'
    : 'var(--red)';
  const text = state === 'connected'
    ? 'Agent available'
    : state === 'connecting'
    ? 'Connecting…'
    : 'Disconnected';

  if (toggleDot) toggleDot.style.background = color;
  if (toggleBtn) toggleBtn.title = `Toggle chat (Ctrl+\`) — ${text}`;
}

function syncChatUiToCurrentAgent() {
  restoreCurrentChatTranscript();
  refreshModels();
}

// "Reset" rotates the current agent's session id so the next message starts
// a brand-new conversation instead of resuming the previous one. Also wipes
// the visible chat history.
function resetChatSession() {
  activeChatContextId = newSessionId();
  if (currentAgent) {
    delete agentSessions[currentAgent];
    saveAgentSessions();
  }
  const record = createChatRecord({ agent: currentAgent });
  chatRecords.unshift(record);
  switchDraft(record.id);
  currentChatRecordId = record.id;
  saveCurrentChatRecordId();
  trimChatRecords();
  saveChatRecords();
  syncChatUiToCurrentAgent();
}

function switchActiveAgent(nextAgent) {
  if (!nextAgent || nextAgent === currentAgent) return;
  const currentRecord = ensureCurrentChatRecord();
  const target = resolveAgentSwitchTarget({
    currentRecord,
    nextAgent,
    records: chatRecords,
  });

  if (target) {
    if (target === currentRecord) {
      target.model = preferredModel(nextAgent);
      target.sessionId = null;
      target.agent = nextAgent;
      // An empty thread must not inherit another thread's agent session.
      target.updatedAt = Date.now();
      saveChatRecords();
    }
    currentAgent = nextAgent;
    localStorage.setItem(AGENT_STORAGE_KEY, currentAgent);
    activateChatRecord(target);
    return;
  }

  const record = createChatRecord({
    agent: nextAgent,
    sessionId: agentSessions[nextAgent] || null,
  });
  chatRecords.unshift(record);
  trimChatRecords();
  saveChatRecords();
  currentAgent = nextAgent;
  localStorage.setItem(AGENT_STORAGE_KEY, currentAgent);
  activateChatRecord(record);
}

function syncMainOffset() {
  const drawer = document.getElementById('terminal-drawer');
  const main = document.getElementById('main-content');
  if (!drawer || !main || !drawerVisible) return;
  main.style.setProperty('--drawer-offset', drawer.offsetWidth + 'px');
}

function attachDrag(el, { markDragging } = {}) {
  const drawer = document.getElementById('terminal-drawer');
  const shell = document.querySelector('.dashboard-shell');
  if (!el || !drawer || !shell) return;

  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.btn') || e.target.closest('select')) return;

    const startX = e.clientX;
    const startW = drawer.offsetWidth;
    if (markDragging) el.classList.add('dragging');
    document.body.style.userSelect = 'none';

    const onMove = (event) => {
      const newW = Math.max(280, Math.min(Math.floor(window.innerWidth * 0.55), startW + (startX - event.clientX)));
      // Drive the grid column width via a CSS variable on the dashboard
      // shell. The rail itself is `width: 100%` so it tracks the column.
      shell.style.setProperty('--rail-width', `${newW}px`);
      try { localStorage.setItem('catabull-rail-width', String(newW)); } catch {}
      syncMainOffset();
    };
    const onUp = () => {
      if (markDragging) el.classList.remove('dragging');
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    e.preventDefault();
  });
}

function setupDragResize() {
  attachDrag(document.getElementById('terminal-resize-handle'), { markDragging: true });
}

function preferredModel(agent) {
  const value = localStorage.getItem(`catabull-model:${agent}`) || '';
  return validModel(value) ? value : '';
}

let menuRevision = 0;
function refreshModels() {
  const select = document.getElementById('chat-model');
  const input = document.getElementById('chat-model-id');
  if (!select || !input) return;
  updateStatus(currentAgent ? 'connected' : 'disconnected');
  const revision = ++menuRevision;
  const agent = currentAgent;
  const record = ensureCurrentChatRecord();
  const selected = record.agent === agent && validModel(record.model) ? record.model : preferredModel(agent);
  select.disabled = !agent;
  select.replaceChildren(new Option('Agent default', ''), new Option('Custom model…', '*'));
  const add = id => {
    if (id && validModel(id) && !Array.from(select.options).some(o => o.value === id)) {
      select.add(new Option(id, id), select.options.length - 1);
    }
  };
  add(selected);
  select.value = selected;
  const catalogHint = 'CLI suggestions, not verified account access';
  select.title = selected ? `${selected} · ${catalogHint}` : catalogHint;
  input.hidden = true;
  input.disabled = true;
  input.value = '';
  input.setCustomValidity('');
  function remember(model) {
    record.model = model;
    saveChatRecords();
    localStorage.setItem(`catabull-model:${agent}`, model);
  }
  select.onchange = () => {
    input.hidden = select.value !== '*';
    input.disabled = input.hidden;
    select.title = input.hidden ? [select.value, catalogHint].filter(Boolean).join(' · ') : 'Enter a custom model ID';
    if (!input.hidden) { input.oninput(); input.focus(); return; }
    input.setCustomValidity('');
    remember(select.value);
  };
  input.oninput = () => {
    const value = input.value.trim();
    const ok = value && validModel(value);
    input.setCustomValidity(ok ? '' : 'Enter a valid model ID, or choose Agent default.');
    if (ok) remember(value);
  };
  if (!agent) return;
  for (const item of chatRecords) if (item.agent === agent) add(item.model);
  api.chatModels(agent).then(({ models }) => {
    if (revision === menuRevision) models.forEach(add);
  }).catch(() => {}); // CLI default and manual ID still work offline.
}

async function submitFromChatView(text) {
  const match = /^\/catabull\s+(\S+)\s*([\s\S]*)$/i.exec(text);
  const skill = match && listModes().find(mode => mode.slash === match[1]);
  if (skill) return runModePrompt(skill.id, { target: match[2], text: match[2] });
  return runPrompt(text);
}

export async function show({ persist = true } = {}) {
  const drawer = document.getElementById('terminal-drawer');
  const main = document.getElementById('main-content');
  if (!drawer) return;

  drawer.style.display = 'flex';
  drawer.classList.add('is-open');
  document.querySelector('.dashboard-shell')?.classList.remove('rail-hidden');
  if (persist) localStorage.setItem('catabull-terminal-open', 'true');
  if (main) main.classList.add('with-drawer-right');
  drawerVisible = true;

  if (!drawerInitialized) {
    setupDragResize();
    // Restore the user's last drag-resize width (capped to 55vw so it can
    // never push the main column off-screen on smaller monitors).
    try {
      const saved = parseInt(localStorage.getItem('catabull-rail-width') || '0', 10);
      const cap = Math.floor(window.innerWidth * 0.55);
      if (saved >= 280 && saved <= cap) {
        document.querySelector('.dashboard-shell')?.style.setProperty('--rail-width', `${saved}px`);
      }
    } catch {}
    drawerInitialized = true;
  }

  if (agentsReady) { try { await agentsReady; } catch {} }
  syncMainOffset();
  focusChatInput();
}

export function hide({ persist = true } = {}) {
  const drawer = document.getElementById('terminal-drawer');
  const main = document.getElementById('main-content');
  if (drawer) {
    drawer.style.display = 'none';
    drawer.classList.remove('is-open');
    document.querySelector('.dashboard-shell')?.classList.add('rail-hidden');
  }
  if (main) {
    main.classList.remove('with-drawer-right');
    main.style.removeProperty('--drawer-offset');
  }
  if (persist) localStorage.setItem('catabull-terminal-open', 'false');
  drawerVisible = false;
}

export function toggle() {
  if (drawerVisible) hide();
  else show();
}

// Match terminal.mjs DEFAULT_RUN_TIMEOUT_MS plus a 30s grace for the HTTP
// round-trip. Long enough for evaluate / deep research / outreach without
// aborting mid-run — including slow local-model fallbacks.
const CHAT_RUN_TIMEOUT_MS = 1_830_000;

export async function runPrompt(text, {
  timeoutMs = CHAT_RUN_TIMEOUT_MS,
  displayText,
} = {}) {
  if (!text) return false;

  // Open the drawer *before* rendering the user message so the message is
  // already on screen by the time the user looks. Avoids the perceived
  // "click → wait → message flashes in" delay.
  //
  // displayText is what the user sees in chat (e.g. `/catabull evaluate
  // <url>`). text is what's sent to the agent (e.g. the multi-paragraph
  // inline expansion built for codex/opencode/hermes/openclaw, which would be ugly
  // to render verbatim). When omitted, displayText defaults to text — that
  // case covers free-form user typing where they already see what they
  // wrote in the composer.
  await show();
  const turnContextId = activeChatContextId;
  const record = ensureCurrentChatRecord();
  const model = record.agent === currentAgent && validModel(record.model) ? record.model : preferredModel(currentAgent);
  const custom = document.getElementById('chat-model-id');
  if (custom && !custom.hidden && !custom.reportValidity()) {
    custom.focus();
    return false;
  }
  addUserMessage(displayText || text);

  if (!currentAgent) {
    addSystemMessage('No supported agent was detected on PATH.', 'error');
    return false;
  }


  {
    showWorkingMessage(`${currentAgent} is working`, currentAgent);
    // claude and openclaw can create or resume a concrete session id that the
    // dashboard owns. opencode can resume a concrete prior session id too, but
    // only after the first run returns the real id. codex and hermes still
    // resume the most recent session globally, so for those agents we only
    // track "have we seen one turn yet?".
    const supportsContinuation = agentSupportsContinuation(currentAgent);
    const usesConcreteSessionId = currentAgent === 'claude' || currentAgent === 'openclaw' || currentAgent === 'opencode';
    const createsSessionFromProvidedId = currentAgent === 'claude' || currentAgent === 'openclaw';
    const hadSession = Boolean(agentSessions[currentAgent]);
    const continueSession = shouldContinueAgentSession({
      supportsContinuation,
      hasSession: hadSession,
    });

    // Run the agent with the current session-id. On session-conflict
    // errors (another claude process holding the same uuid — typically
    // the user's IDE Claude Code or a parallel `claude -p` job), we
    // rotate the uuid and retry once. Issue #27.
    const attempt = async (sessionId) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(`${currentAgent} request timed out.`), timeoutMs);
      try {
        return await api.runTerminalPrompt(currentAgent, text, {
          signal: controller.signal,
          model,
          timeoutMs: timeoutMs - 30_000,
          continueSession,
          sessionId,
        });
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let sessionId = null;
      if (supportsContinuation && createsSessionFromProvidedId) sessionId = ensureSessionId(currentAgent);
      else if (supportsContinuation && currentAgent === 'opencode' && hadSession) sessionId = agentSessions[currentAgent];
      let result = await attempt(sessionId);
      if (!shouldApplyChatTurn(turnContextId, activeChatContextId)) return false;

      if (!result?.ok && createsSessionFromProvidedId && isSessionConflict(result?.error)) {
        // Session conflict — rotate the uuid and retry once. The user
        // loses cross-message continuity for this single turn but the
        // chat keeps working instead of dead-ending.
        delete agentSessions[currentAgent];
        saveAgentSessions();
        sessionId = ensureSessionId(currentAgent);
        addSystemMessage('Started a fresh session — the previous one was busy elsewhere.');
        result = await attempt(sessionId);
        if (!shouldApplyChatTurn(turnContextId, activeChatContextId)) return false;
      }

      if (result?.ok) {
        addAssistantMessage(result.output || 'No output returned.', currentAgent);
        if (result.sessionId && supportsContinuation && usesConcreteSessionId) {
          agentSessions[currentAgent] = result.sessionId;
          const record = ensureCurrentChatRecord();
          record.agent = currentAgent;
          record.sessionId = result.sessionId;
          record.updatedAt = Date.now();
          saveAgentSessions();
          saveChatRecords();
        }
        if (textContainsPermissionPrompt(result.output)) {
          addPermissionMessage('Approval prompt detected in agent output. Complete this request in the agent CLI.');
        }
        try {
          window.dispatchEvent(new CustomEvent('catabull:data-maybe-changed', {
            detail: { source: 'chat', agent: currentAgent },
          }));
        } catch {}
        // For agents on the resume-last path (codex/hermes), mark the agent as
        // "seen" so the next turn requests continuation. Concrete-session-id
        // agents already persisted their real session id above.
        if (supportsContinuation && !usesConcreteSessionId && !agentSessions[currentAgent]) {
          agentSessions[currentAgent] = newSessionId();
          const record = ensureCurrentChatRecord();
          record.agent = currentAgent;
          record.sessionId = agentSessions[currentAgent];
          record.updatedAt = Date.now();
          saveAgentSessions();
          saveChatRecords();
        }
        return true;
      }
      hideWorkingMessage();
      if (textContainsPermissionPrompt(result?.error)) {
        addPermissionMessage(result.error);
        addSystemMessage('Approval required. Complete this request in the agent CLI.', 'error');
        return false;
      }
      addSystemMessage(result?.error || `${currentAgent} request failed.`, 'error');
      return false;
    } catch (error) {
      if (!shouldApplyChatTurn(turnContextId, activeChatContextId)) return false;
      hideWorkingMessage();
      addSystemMessage(error.message || `${currentAgent} request failed or timed out.`, 'error');
      return false;
    }
  }

}

export function isVisible() {
  return drawerVisible;
}

export function getCurrentAgent() {
  return currentAgent;
}

export async function init() {
  agentsReady = loadAgents();
  await agentsReady;

  withTranscriptPersistencePaused(() => {
    initChatUi(document.getElementById('chat-pane'), {
      onSubmit: submitFromChatView,
      onNewChat: resetChatSession,
      onListSessions: listSessionRecordsForMenu,
      onSelectSession: selectChatRecord,
      onMessagesChange: persistCurrentTranscript,
    });
    syncChatUiToCurrentAgent();
  });

  const drawer = document.getElementById('terminal-drawer');
  if (drawer) drawer.classList.add('dock-right');

  document.getElementById('chat-close')?.addEventListener('click', () => {
    hide();
    document.getElementById('terminal-toggle')?.focus({ preventScroll: true });
  });
  const select = document.getElementById('agent-select');
  if (select && !agents.length) {
    select.replaceChildren(new Option('No agent found', ''));
    select.disabled = true;
  }
  if (select && agents.length) {
    select.replaceChildren(...agents.map(agent => new Option(agent, agent)));
    select.value = currentAgent;
    select.onchange = (event) => {
      const nextAgent = event.target.value;
      switchActiveAgent(nextAgent);
    };
  }

  document.getElementById('terminal-toggle')?.addEventListener('click', toggle);

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key === '`') {
      event.preventDefault();
      toggle();
    }
  });

  window.matchMedia?.('(max-width: 1180px)').addEventListener?.('change', event => {
    if (event.matches && drawerVisible) hide({ persist: false });
  });
  if (shouldAutoOpenDrawer()) {
    setTimeout(() => { show({ persist: false }); }, 0);
  } else {
    hide({ persist: false });
  }
}
