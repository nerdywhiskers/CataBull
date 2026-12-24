/**
 * views/discover.mjs — Discover tab (PR 1.3).
 *
 * Aggregated card-style view of pending postings across portals.yml,
 * sorted by fit score with the rationale surfaced inline (not just in a
 * tooltip the way Pipeline shows it).
 *
 * The post-onboarding experience: fresh user lands here and sees real
 * roles to act on, not a config screen.
 *
 * Data: reuses /applications (which already returns pending items
 * enriched with relevance + factors). Card actions reuse the existing
 * pipeline routes (skip / apply) so the data contract stays consistent
 * across views.
 */

import { api } from '../api.mjs';
import { deepProgressFromEvent, quickProgressFromEvent, renderScanProgress } from '../components/scan-progress.mjs';
import { toast } from '../components/toast.mjs';
import { confirmModal } from '../components/confirm.mjs';
import { openScoreModal } from '../components/score-modal.mjs';
import { notifyScanComplete, requestPermission } from '../components/notifications.mjs';
import { preserveFocus } from '../lib/focus.mjs';
import {
  applyContextualScoreResults,
  contextualScoringEnabled,
  mergePendingContextualState,
  resetPendingToHeuristicScores,
  setContextualScoringEnabled,
} from '../lib/pending-contextual-scoring.mjs';
import {
  buildDiscoverFilter,
  sortByRelevance,
  collectIndustries,
  areAllDiscoverItemsSelected,
  setDiscoverSelectionForItems,
  selectionForDragRect,
} from '../lib/discover-grouping.mjs';

const DISCOVER_FILTER_KEY = 'catabull-discover-filter';
const DATE_RANGE_OPTIONS = [
  { value: 'any', label: 'Any time' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

function loadDiscoverFilters() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DISCOVER_FILTER_KEY) || '{}');
    return {
      industries: new Set(Array.isArray(parsed.industries) ? parsed.industries : []),
      location: typeof parsed.location === 'string' ? parsed.location : '',
      dateRange: DATE_RANGE_OPTIONS.some((option) => option.value === parsed.dateRange) ? parsed.dateRange : 'any',
    };
  } catch {
    return { industries: new Set(), location: '', dateRange: 'any' };
  }
}

const savedFilters = loadDiscoverFilters();

// Cached state — refreshed on render or when actions mutate.
let pending = [];
let portals = null;
let scanStatus = null;
let scanProgress = { visible: false };
let minScore = 2.5;     // default threshold; matches the scan relevance default
let exactScore = null;
let industryFilter = savedFilters.industries;   // empty = no filter
let locationFilter = savedFilters.location;
let dateRangeFilter = savedFilters.dateRange;
let companyFilter = '';          // free-text
let searchQuery = '';
let viewMode = localStorage.getItem('catabull-discover-view') === 'list' ? 'list' : 'cards';
let activeContainer = null;
let contextualScoringRun = 0;
let contextualScoringActive = false;
let contextualScoringError = '';
let selected = new Set();
let filterPopoverOpen = false;
let filterOutsideHandler = null;
let suppressCardClickUntil = 0;

// Scan controls moved here from the Portals page (2026-05-16). The
// `catabull-scan-limit` localStorage key stays shared with portals.mjs
// so the per-company Scan button there honors the same cap.
const SCAN_LIMIT_KEY = 'catabull-scan-limit';
const SCAN_LIMIT_OPTIONS = [
  { value: '5', label: '5' },
  { value: '10', label: '10' },
  { value: '25', label: '25' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: '0', label: 'All' },
];

function isContainerActive(container) {
  return Boolean(container?.isConnected && container.classList.contains('active'));
}

function rerenderIfActive(container) {
  if (!isContainerActive(container)) return;
  rerender(container);
}

function ensureDiscoverUpdates(container) {
  activeContainer = container;
  if (!window.__catabullDiscoverRefreshBound) {
    window.__catabullDiscoverRefreshBound = true;
    window.addEventListener('catabull:data-maybe-changed', () => {
      if (!isContainerActive(activeContainer)) return;
      loadData().then(() => rerenderIfActive(activeContainer)).catch(() => {});
    });
  }
}

function timeAgo(dateStr, future = false) {
  const diff = future ? new Date(dateStr) - Date.now() : Date.now() - new Date(dateStr);
  const abs = Math.abs(diff);
  if (abs < 60000) return future ? 'in less than a minute' : 'just now';
  if (abs < 3600000) { const m = Math.floor(abs / 60000); return future ? `in ${m}m` : `${m}m ago`; }
  if (abs < 86400000) { const h = Math.floor(abs / 3600000); return future ? `in ${h}h` : `${h}h ago`; }
  const d = Math.floor(abs / 86400000);
  return future ? `in ${d}d` : `${d}d ago`;
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function scoreValue(p) {
  if (Number.isFinite(p?.contextualScore)) return p.contextualScore;
  return Number.isFinite(p?.relevance) ? p.relevance : 0;
}

function normalizeTitleFilter(filter = {}) {
  const unique = (items) => [...new Set((Array.isArray(items) ? items : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean))];
  return {
    positive: unique(filter.positive),
    negative: unique(filter.negative),
  };
}

function setScanProgress(progress) {
  scanProgress = progress || { visible: false };
}

function updateScanProgressSlot(container) {
  const slot = container.querySelector('.scan-progress-slot');
  if (slot) slot.innerHTML = renderScanProgress(scanProgress);
}

function scoreClass(score) {
  if (score >= 4.5) return 'excellent';
  if (score >= 4.0) return 'good';
  if (score >= 3.5) return 'decent';
  if (score >= 3.0) return 'low';
  return 'poor';
}

// Same circular score ring used in the Pipeline table, kept in sync with
// pipeline.mjs:renderScoreRing so both views feel the same at a glance.
function renderScoreRing(score, tone, title = '') {
  const radius = 20;
  const circumference = 2 * Math.PI * radius;
  const ratio = Math.max(0, Math.min(1, (Number(score) || 0) / 5));
  const offset = circumference * (1 - ratio);
  const t = title ? ` title="${esc(title)}"` : '';
  return `
    <span class="score-ring tone-${tone}"${t}>
      <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
        <circle class="ring-track" cx="24" cy="24" r="${radius}" fill="none" stroke-width="4" />
        <circle class="ring-fill"  cx="24" cy="24" r="${radius}" fill="none" stroke-width="4"
                stroke-linecap="round"
                stroke-dasharray="${circumference.toFixed(2)}"
                stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
      <span class="score-ring-value">${(Number(score) || 0).toFixed(1)}</span>
    </span>
  `;
}

function renderScoreLoading(title = 'Evaluating contextual match...') {
  return `
    <span class="score-ring score-ring-loading" title="${esc(title)}">
      <span class="spinner"></span>
    </span>
  `;
}

// Build a one-line description from the heuristic match factors. Falls back
// to the canned rationale when factors aren't available so an early-onboarded
// user still sees something useful. Factor labels from lib/relevance.mjs are
// already self-describing (e.g. "Matches target role 'staff engineer'") so
// we join them as-is instead of prepending extra words.
function describeMatch(p) {
  if (p.contextualScoring) return 'Contextual match scoring in progress...';
  if (p.contextualRationale) return p.contextualRationale;
  const factors = Array.isArray(p.relevanceFactors) ? p.relevanceFactors : [];
  if (factors.length === 0) {
    return p.relevanceRationale || 'Heuristic match preview — run a full evaluation to see the A–E breakdown.';
  }
  const positives = factors.filter((f) => Number(f.delta) > 0).slice(0, 2).map((f) => f.label);
  const negatives = factors.filter((f) => Number(f.delta) < 0).slice(0, 1).map((f) => f.label);
  const parts = [...positives, ...negatives];
  return parts.length ? parts.join(' · ') : (p.relevanceRationale || 'Heuristic match preview.');
}

// Map a posting's company name → its portals.yml entry (for industries).
function portalCompany(name) {
  if (!portals?.tracked_companies) return null;
  const lower = String(name || '').trim().toLowerCase();
  return portals.tracked_companies.find((c) => String(c.name || '').toLowerCase() === lower) || null;
}

function postingIndustries(p) {
  const company = portalCompany(p.company);
  return Array.isArray(company?.industries) ? company.industries : [];
}

function applyFilters(items) {
  const predicate = buildDiscoverFilter({
    minScore,
    exactScore,
    industries: industryFilter,
    company: companyFilter,
    search: searchQuery,
    location: locationFilter,
    dateRange: dateRangeFilter,
    resolveIndustries: postingIndustries,
  });
  return items.filter(predicate);
}

function uniqueIndustries() {
  return collectIndustries(portals?.tracked_companies);
}

function saveDiscoverFilters() {
  try {
    localStorage.setItem(DISCOVER_FILTER_KEY, JSON.stringify({
      industries: [...industryFilter],
      location: locationFilter,
      dateRange: dateRangeFilter,
    }));
  } catch { /* localStorage can be disabled */ }
}

function activeDiscoverFilterCount() {
  let count = 0;
  if (industryFilter.size > 0) count++;
  if (locationFilter.trim()) count++;
  if (dateRangeFilter !== 'any') count++;
  return count;
}

function renderScanSchedule() {
  if (!scanStatus) return '';
  const savedLimit = localStorage.getItem(SCAN_LIMIT_KEY) || '0';
  const busy = scanStatus.running || scanProgress?.visible;
  const titleFilter = normalizeTitleFilter(portals?.title_filter);
  const keywordCount = titleFilter.positive.length + titleFilter.negative.length;

  let lastScanBadge = '';
  if (scanStatus.lastScanAt) {
    const r = scanStatus.lastScanResult;
    const resultText = r
      ? (r.success
          ? `${r.newOffers} new offer${r.newOffers !== 1 ? 's' : ''}`
          : 'failed')
      : '';
    const tone = r ? (r.success ? 'var(--green)' : 'var(--red)') : 'var(--subtext)';
    lastScanBadge = `<span class="scan-card-last" style="color:${tone}" title="Last scan ${esc(scanStatus.lastScanAt)}">${timeAgo(scanStatus.lastScanAt)}${resultText ? ` · ${resultText}` : ''}</span>`;
  } else {
    lastScanBadge = '<span class="scan-card-last">never</span>';
  }

  return `
    <div class="scan-card">
      <div class="scan-card-left">
        <button class="btn btn-sm btn-soft" id="search-keywords-btn" type="button" title="Edit keywords used to score and filter search results">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg>
          Search Keywords${keywordCount ? ` (${keywordCount})` : ''}
        </button>
        <input class="form-input discover-search scan-card-search" id="discover-search" placeholder="Search company or role..." value="${esc(searchQuery)}" />
        <label class="discover-context-toggle scan-card-context-toggle" title="Use your configured agent to rescore pending roles against profile and archetypes after scans finish">
          <span class="toggle">
            <input type="checkbox" id="contextual-scoring-toggle" ${contextualScoringEnabled() ? 'checked' : ''}>
            <span class="toggle-track"></span>
            <span class="toggle-thumb"></span>
          </span>
          <span class="discover-context-toggle-copy">
            <span>AI Score</span>
            ${contextualScoringActive ? '<span class="discover-context-toggle-state"><span class="spinner"></span> scoring</span>' : ''}
          </span>
        </label>
        <span class="scan-card-last-group">
          <span class="scan-card-label scan-card-last-label">Last</span>
          ${lastScanBadge}
        </span>
      </div>
      <div class="scan-card-controls">
        <select class="form-select scan-card-select" id="scan-limit-select" ${busy ? 'disabled' : ''} title="Cap on new roles added to Discover per scan">
          ${SCAN_LIMIT_OPTIONS.map(o => `<option value="${o.value}"${o.value === savedLimit ? ' selected' : ''}>Max: ${o.label}</option>`).join('')}
        </select>
        <button class="btn btn-sm btn-primary" id="scan-now-btn" ${busy ? 'disabled' : ''} title="ATS-only quick scan. Direct providers only; no branded-page scraping.">
          <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true"><path d="M7.5 0L0 7.5h4L3.5 14 11 6.5H7L7.5 0z"/></svg>
          ${busy ? 'Scanning' : 'Quick Scan'}
        </button>
        <button class="btn btn-sm btn-secondary" id="deep-scan-btn" ${busy ? 'disabled' : ''} title="Quick Scan + WebSearch on job boards + JobSpy aggregator scrape. Several minutes; uses WebSearch quota.">Deep Scan</button>
        <button class="btn-icon" id="discover-refresh-btn" title="Refresh Discover results" ${busy ? 'disabled' : ''}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 6a4.5 4.5 0 1 1-1.3-3.18"/><polyline points="11.5 1 11.5 4 8.5 4"/></svg>
        </button>
      </div>
    </div>
  `;
}

function renderKeywordGroup(type, label, draft) {
  const items = draft[type] || [];
  return `
    <section class="keyword-modal-section">
      <div class="keyword-modal-section-head">
        <h4>${esc(label)}</h4>
        <button class="btn btn-ghost btn-sm keyword-clear-btn" data-keyword-clear="${type}" ${items.length ? '' : 'disabled'}>Clear</button>
      </div>
      <div class="tag-list keyword-modal-tags">
        ${items.length
          ? items.map((keyword) => `<span class="tag">${esc(keyword)}<span class="tag-remove" data-keyword-type="${type}" data-keyword="${esc(keyword)}">&times;</span></span>`).join('')
          : '<span class="muted" style="font-size:12px">No keywords yet.</span>'}
      </div>
      <div class="keyword-modal-add-row">
        <input class="form-input" id="keyword-${type}-input" placeholder="Add keyword..." autocomplete="off">
        <button class="btn btn-sm" data-keyword-add="${type}" type="button">Add</button>
      </div>
    </section>
  `;
}

function openSearchKeywordsModal(container) {
  if (!portals) return;
  let draft = normalizeTitleFilter(portals.title_filter);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';

  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };

  const addKeyword = (type) => {
    const input = overlay.querySelector(`#keyword-${type}-input`);
    const value = input?.value.trim();
    if (!value) return;
    if (!draft[type].includes(value)) draft[type] = [...draft[type], value];
    renderModal();
    overlay.querySelector(`#keyword-${type}-input`)?.focus();
  };

  const removeKeyword = (type, keyword) => {
    draft[type] = draft[type].filter((item) => item !== keyword);
    renderModal();
  };

  const clearKeywords = (type) => {
    draft[type] = [];
    renderModal();
  };

  const save = async () => {
    const saveBtn = overlay.querySelector('#keyword-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      await api.updateFilters(draft);
      portals.title_filter = normalizeTitleFilter(draft);
      toast('Search keywords saved');
      close();
      rerender(container);
    } catch (error) {
      toast(`Failed to save keywords: ${error.message}`, 'error');
      if (saveBtn) saveBtn.disabled = false;
    }
  };

  function bindModalEvents() {
    overlay.querySelector('#keyword-cancel-btn')?.addEventListener('click', close);
    overlay.querySelector('#keyword-save-btn')?.addEventListener('click', save);
    overlay.querySelectorAll('[data-keyword-add]').forEach((button) => {
      button.addEventListener('click', () => addKeyword(button.dataset.keywordAdd));
    });
    overlay.querySelectorAll('.keyword-modal-add-row input').forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') addKeyword(input.id.includes('positive') ? 'positive' : 'negative');
      });
    });
    overlay.querySelectorAll('[data-keyword-type]').forEach((button) => {
      button.addEventListener('click', () => removeKeyword(button.dataset.keywordType, button.dataset.keyword));
    });
    overlay.querySelectorAll('[data-keyword-clear]').forEach((button) => {
      button.addEventListener('click', () => clearKeywords(button.dataset.keywordClear));
    });
  }

  function renderModal() {
    overlay.innerHTML = `
      <div class="modal search-keywords-modal" role="dialog" aria-modal="true" aria-label="Search keywords">
        <div class="modal-title">Search Keywords</div>
        <p class="keyword-modal-copy">Positive keywords boost role matches. Negative keywords suppress roles you do not want.</p>
        ${renderKeywordGroup('positive', 'Positive Keywords', draft)}
        ${renderKeywordGroup('negative', 'Negative Keywords', draft)}
        <div class="modal-actions">
          <button class="btn" id="keyword-cancel-btn" type="button">Cancel</button>
          <button class="btn btn-primary" id="keyword-save-btn" type="button">Save Keywords</button>
        </div>
      </div>
    `;
    bindModalEvents();
  }

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  renderModal();
  document.body.appendChild(overlay);
  overlay.querySelector('#keyword-positive-input')?.focus();
}

function renderHeader() {
  const totalIfFiltered = applyFilters(pending).length;
  const scoringStatus = contextualScoringEnabled()
    ? (contextualScoringActive
        ? 'Contextual scoring running'
        : contextualScoringError
          ? 'Contextual scoring unavailable'
          : 'Contextual scoring on')
    : 'Heuristic scoring';
  return `
    <header class="section-header">
      <div>
        <h1 class="section-title">Discover</h1>
        <p class="section-sub">Scored roles across your tracked portals and job boards. ${totalIfFiltered} of ${pending.length} pending postings shown. ${scoringStatus}.</p>
      </div>
    </header>
  `;
}

function renderDiscoverFilterButton() {
  const count = activeDiscoverFilterCount();
  const badge = count > 0 ? `<span class="pipeline-filter-badge">${count}</span>` : '';
  return `
    <button class="btn-icon pipeline-filter-btn${count > 0 ? ' is-active' : ''}${filterPopoverOpen ? ' is-open' : ''}" id="discover-filter-btn" type="button" aria-label="Filter Discover roles" aria-expanded="${filterPopoverOpen ? 'true' : 'false'}" title="Filter by industry, location, posted date">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M1.5 2h11l-4 5v5l-3-1.5V7l-4-5z"/>
      </svg>
      ${badge}
    </button>
  `;
}

function renderDiscoverFilterPopover() {
  const industries = uniqueIndustries().map((industry) => {
    const active = industryFilter.has(industry);
    return `<button class="pipeline-filter-chip${active ? ' is-active' : ''}" data-discover-industry="${esc(industry)}" type="button">${esc(industry)}</button>`;
  }).join('');
  const dateOptions = DATE_RANGE_OPTIONS.map((option) =>
    `<option value="${option.value}"${option.value === dateRangeFilter ? ' selected' : ''}>${option.label}</option>`
  ).join('');
  return `
    <div class="pipeline-filter-popover discover-filter-popover" role="dialog" aria-label="Filter Discover roles">
      <div class="pipeline-filter-section">
        <div class="pipeline-filter-section-head">
          <span class="pipeline-filter-section-title">Industry</span>
          ${industryFilter.size ? `<button class="pipeline-filter-clear" type="button" data-discover-clear="industries">Clear (${industryFilter.size})</button>` : ''}
        </div>
        <div class="pipeline-filter-chips">${industries || '<span class="pipeline-filter-hint">No tracked industries.</span>'}</div>
      </div>
      <div class="pipeline-filter-section">
        <div class="pipeline-filter-section-head">
          <span class="pipeline-filter-section-title">Location</span>
          ${locationFilter ? '<button class="pipeline-filter-clear" type="button" data-discover-clear="location">Clear</button>' : ''}
        </div>
        <input type="text" class="form-input pipeline-filter-location" id="discover-filter-location-input" placeholder="e.g. Remote, Los Angeles, US" value="${esc(locationFilter)}" />
        <p class="pipeline-filter-hint">Substring match. Roles without a location won't appear when this is set.</p>
      </div>
      <div class="pipeline-filter-section">
        <div class="pipeline-filter-section-head">
          <span class="pipeline-filter-section-title">Posted</span>
          ${dateRangeFilter !== 'any' ? '<button class="pipeline-filter-clear" type="button" data-discover-clear="date">Clear</button>' : ''}
        </div>
        <select class="form-select pipeline-filter-date" id="discover-filter-date-select">${dateOptions}</select>
        <p class="pipeline-filter-hint">Roles without a posted date won't appear when a window is set.</p>
      </div>
      <div class="pipeline-filter-footer">
        <button class="btn btn-ghost btn-sm" type="button" id="discover-filter-reset">Reset all</button>
        <button class="btn btn-sm btn-primary" type="button" id="discover-filter-close">Done</button>
      </div>
    </div>
  `;
}

function renderTopBar() {
  return `
    ${renderHeader()}
    ${renderScanSchedule()}
    <div class="scan-progress-slot">${renderScanProgress(scanProgress)}</div>

    <div class="discover-toolbar${filterPopoverOpen ? ' has-popover' : ''}">
      <div class="discover-toolbar-row">
        <div class="discover-group-toggle" aria-label="Discover view">
          <button class="discover-toggle-btn${viewMode === 'cards' ? ' active' : ''}" data-view="cards" type="button">Cards</button>
          <button class="discover-toggle-btn${viewMode === 'list' ? ' active' : ''}" data-view="list" type="button">List</button>
        </div>
        <div class="discover-filter-wrap">
          ${renderDiscoverFilterButton()}
          ${filterPopoverOpen ? renderDiscoverFilterPopover() : ''}
        </div>
        <label class="discover-score-slider">
          <span>Min score: <strong id="discover-min-label">${minScore.toFixed(1)}</strong></span>
          <input type="range" min="0" max="5" step="0.5" value="${minScore}" id="discover-min-input" />
        </label>
        <label class="discover-exact-score">
          <span>Exact score</span>
          <input class="form-input" id="discover-exact-input" type="number" min="0" max="5" step="0.1" placeholder="Any" value="${exactScore == null ? '' : exactScore.toFixed(1)}" />
        </label>
      </div>
    </div>
  `;
}

function renderCard(p) {
  const score = scoreValue(p);
  const tone = scoreClass(score);
  const description = describeMatch(p);
  const inds = postingIndustries(p);
  const indPills = inds.slice(0, 3).map((i) => `<span class="discover-card-tag">${esc(i)}</span>`).join('');
  const posted = p.postedAt ? `<span class="discover-card-meta-item">Posted ${esc(p.postedAt)}</span>` : '';
  const skipped = p.status === 'SKIP';

  return `
    <article class="discover-card${skipped ? ' is-skipped' : ''}${selected.has(p.url) ? ' is-selected' : ''}" data-url="${esc(p.url)}" data-company="${esc(p.company)}" data-role="${esc(p.role)}" role="button" tabindex="0" aria-label="View match details for ${esc(p.role)} at ${esc(p.company)}">
      <header class="discover-card-head">
        <input type="checkbox" class="discover-check" data-url="${esc(p.url)}" ${selected.has(p.url) ? 'checked' : ''} aria-label="Select ${esc(p.role)} at ${esc(p.company)}" data-card-stop>
        <div class="discover-card-title">
          <span class="discover-card-company">${esc(p.company)}</span>
          <span class="discover-card-role">${esc(p.role)}</span>
        </div>
        <button type="button" class="score-trigger discover-card-score-btn" data-score-trigger title="Click for match details">
          ${p.contextualScoring ? renderScoreLoading() : renderScoreRing(score, tone, p.contextualScoreSource === 'llm' ? 'LLM contextual score' : '')}
        </button>
      </header>
      <p class="discover-card-rationale">${esc(description)}</p>
      <div class="discover-card-meta">
        ${posted}
        ${indPills}
      </div>
      <div class="discover-card-actions">
        <a class="btn btn-ghost btn-sm" href="${esc(p.url)}" target="_blank" rel="noreferrer" data-card-stop>Open</a>
        <button class="btn btn-ghost btn-sm discover-delete" type="button" data-card-stop>Delete</button>
        <button class="btn btn-sm btn-primary discover-add" type="button" data-card-stop>Add to pipeline</button>
      </div>
    </article>
  `;
}

function renderGroups(filtered) {
  const sorted = sortByRelevance(filtered);
  const selectionBar = `
    <div class="discover-selection-bar">
      <label><input type="checkbox" id="discover-select-all" ${areAllDiscoverItemsSelected(selected, sorted) ? 'checked' : ''}> Select all shown</label>
      <span class="discover-selected-count">${selected.size} selected</span>
      <button class="btn btn-sm btn-primary" id="discover-add-selected" type="button" ${selected.size ? '' : 'disabled'}>Add selected to pipeline</button>
      <button class="btn btn-sm btn-danger" id="discover-delete-selected" type="button" ${selected.size ? '' : 'disabled'}>Delete selected</button>
    </div>`;
  if (viewMode === 'cards') return `${selectionBar}<div class="discover-grid">${sorted.map(renderCard).join('')}</div>`;
  return `${selectionBar}<div class="table-scroll"><table class="data-table discover-list"><thead><tr><th class="col-check"><span class="sr-only">Select</span></th><th>Company</th><th>Role</th><th>Score</th><th>Posted</th><th>Location</th><th>Actions</th></tr></thead><tbody>${sorted.map((p) => `
    <tr data-url="${esc(p.url)}" data-company="${esc(p.company)}" data-role="${esc(p.role)}">
      <td class="col-check"><input type="checkbox" class="discover-check" data-url="${esc(p.url)}" ${selected.has(p.url) ? 'checked' : ''} aria-label="Select ${esc(p.role)} at ${esc(p.company)}" data-card-stop></td>
      <td>${esc(p.company)}</td><td>${esc(p.role)}</td><td>${scoreValue(p).toFixed(1)}</td><td>${esc(p.postedAt || '—')}</td><td>${esc(p.location || '—')}</td>
      <td class="cell-actions"><a class="btn btn-ghost btn-sm" href="${esc(p.url)}" target="_blank" rel="noreferrer" title="Open posting" data-card-stop>&#x2197;</a><button class="btn btn-ghost btn-sm discover-delete" type="button" data-card-stop>Delete</button><button class="btn btn-sm btn-primary discover-add" type="button" data-card-stop>Add to pipeline</button></td>
    </tr>`).join('')}</tbody></table></div>`;
}

function renderEmptyState() {
  if (pending.length === 0) {
    return `
      <div class="empty-state">
        <h3>No pending roles yet</h3>
        <p>Run a scan or a Deep scan to discover roles.</p>
      </div>
    `;
  }
  return `
    <div class="empty-state">
      <h3>No matches with current filters</h3>
      <p>Lower the minimum score, clear filters, or change your search keywords.</p>
    </div>
  `;
}

function renderBody() {
  if (pending.length === 0) return renderEmptyState();
  const filtered = applyFilters(pending);
  if (filtered.length === 0) return renderEmptyState();
  return renderGroups(filtered);
}

function rerender(container) {
  // Preserve scroll while re-rendering for filter changes.
  const prevScroll = container.scrollTop;
  container.innerHTML = `
    ${renderTopBar()}
    <div class="discover-body">${renderBody()}</div>
  `;
  bindEvents(container);
  container.scrollTop = prevScroll;
}

function bindDiscoverFilter(container) {
  if (filterOutsideHandler) {
    document.removeEventListener('click', filterOutsideHandler, true);
    filterOutsideHandler = null;
  }

  container.querySelector('#discover-filter-btn')?.addEventListener('click', (event) => {
    event.stopPropagation();
    filterPopoverOpen = !filterPopoverOpen;
    rerender(container);
  });
  if (!filterPopoverOpen) return;

  filterOutsideHandler = (event) => {
    if (event.target.closest('.discover-filter-wrap')) return;
    filterPopoverOpen = false;
    rerender(container);
  };
  document.addEventListener('click', filterOutsideHandler, true);

  container.querySelectorAll('[data-discover-industry]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const industry = button.dataset.discoverIndustry;
      if (industryFilter.has(industry)) industryFilter.delete(industry);
      else industryFilter.add(industry);
      saveDiscoverFilters();
      rerender(container);
    });
  });

  const locationInput = container.querySelector('#discover-filter-location-input');
  if (locationInput) {
    let debounceTimer;
    locationInput.addEventListener('input', (event) => {
      clearTimeout(debounceTimer);
      const value = event.target.value;
      debounceTimer = setTimeout(() => {
        locationFilter = value;
        saveDiscoverFilters();
        preserveFocus(container, () => rerender(container));
      }, 220);
    });
  }

  container.querySelector('#discover-filter-date-select')?.addEventListener('change', (event) => {
    dateRangeFilter = DATE_RANGE_OPTIONS.some((option) => option.value === event.target.value)
      ? event.target.value
      : 'any';
    saveDiscoverFilters();
    rerender(container);
  });

  container.querySelectorAll('[data-discover-clear]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (button.dataset.discoverClear === 'industries') industryFilter = new Set();
      if (button.dataset.discoverClear === 'location') locationFilter = '';
      if (button.dataset.discoverClear === 'date') dateRangeFilter = 'any';
      saveDiscoverFilters();
      rerender(container);
    });
  });

  container.querySelector('#discover-filter-reset')?.addEventListener('click', (event) => {
    event.stopPropagation();
    industryFilter = new Set();
    locationFilter = '';
    dateRangeFilter = 'any';
    saveDiscoverFilters();
    rerender(container);
  });

  container.querySelector('#discover-filter-close')?.addEventListener('click', (event) => {
    event.stopPropagation();
    filterPopoverOpen = false;
    rerender(container);
  });
}

function bindEvents(container) {
  container.querySelector('#discover-refresh-btn')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      await loadData();
      rerender(container);
      toast('Discover refreshed');
    } finally {
      if (e.currentTarget.isConnected) e.currentTarget.disabled = false;
    }
  });

  bindScanControls(container);
  bindDiscoverFilter(container);
  container.querySelector('#search-keywords-btn')?.addEventListener('click', () => openSearchKeywordsModal(container));
  container.querySelector('#contextual-scoring-toggle')?.addEventListener('change', async (e) => {
    const enabled = Boolean(e.target.checked);
    setContextualScoringEnabled(enabled);
    contextualScoringError = '';
    if (!enabled) {
      contextualScoringRun++;
      contextualScoringActive = false;
      pending = resetPendingToHeuristicScores(pending);
      rerender(container);
      return;
    }
    rerender(container);
    startContextualScoring(container);
  });

  // preserveFocus keeps the cursor in the search input across rerender()'s
  // full innerHTML rewrite — otherwise typing more than once de-focuses.
  container.querySelector('#discover-search')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    preserveFocus(container, () => rerender(container));
  });

  // The slider used to call rerender() on every `input`, which destroys
  // the slider element mid-drag and forces the user to click-step rather
  // than drag. Update the label + filtered body in place so the slider
  // keeps focus and drag works the way the OS native range control wants.
  container.querySelector('#discover-min-input')?.addEventListener('input', (e) => {
    minScore = Number.parseFloat(e.target.value);
    const label = container.querySelector('#discover-min-label');
    if (label) label.textContent = minScore.toFixed(1);
    const body = container.querySelector('.discover-body');
    if (body) {
      body.innerHTML = renderBody();
      bindCardEvents(container);
    }
  });

  container.querySelector('#discover-exact-input')?.addEventListener('input', (e) => {
    const value = e.target.value.trim();
    const parsed = value === '' ? null : Number.parseFloat(value);
    exactScore = Number.isFinite(parsed) && parsed >= 0 && parsed <= 5 ? parsed : null;
    const body = container.querySelector('.discover-body');
    if (body) {
      body.innerHTML = renderBody();
      bindCardEvents(container);
    }
  });


  container.querySelectorAll('.discover-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewMode = btn.dataset.view === 'list' ? 'list' : 'cards';
      localStorage.setItem('catabull-discover-view', viewMode);
      rerender(container);
    });
  });


  bindCardEvents(container);
}

// Scan card handlers (Scan Now / Deep Scan / max-new). Lives
// on Discover since 2026-05-16 — Portals used to own this card.
function bindScanControls(container) {
  const limitSelect = container.querySelector('#scan-limit-select');
  if (limitSelect) {
    limitSelect.onchange = () => localStorage.setItem(SCAN_LIMIT_KEY, limitSelect.value);
  }

  // Quick Scan — ATS-only fast path streamed via SSE so progress matches Deep Scan UX.
  const scanNowBtn = container.querySelector('#scan-now-btn');
  if (scanNowBtn) {
    scanNowBtn.onclick = async () => {
      const limit = parseInt(localStorage.getItem(SCAN_LIMIT_KEY) || '0', 10) || 0;
      setScanProgress(quickProgressFromEvent({ stage: 'quick:start' }));
      rerender(container);
      toast(limit ? `Quick scan started (up to ${limit} new offers)…` : 'Quick scan started — ATS providers only…');
      const stream = api.runQuickScanStream({ limit });
      let lastStage = 'quick:start';

      await new Promise((resolve) => {
        const done = (fn) => { try { stream.close(); } catch {} fn(); };

        stream.addEventListener('progress', (ev) => {
          let data; try { data = JSON.parse(ev.data); } catch { return; }
          lastStage = data.stage || lastStage;
          const next = quickProgressFromEvent(data);
          if (next) {
            setScanProgress(next);
            updateScanProgressSlot(container);
          }
        });

        stream.addEventListener('complete', async (ev) => {
          let data; try { data = JSON.parse(ev.data); } catch { data = { summary: {} }; }
          const quick = data.summary?.quick?.added ?? 0;
          toast(`Quick scan complete: ${quick} new offer${quick !== 1 ? 's' : ''}`);
          await requestPermission();
          notifyScanComplete(quick || 0, 0);
          done(async () => {
            setScanProgress({ visible: false });
            await loadData();
            rerender(container);
            startContextualScoring(container);
            resolve();
          });
        });

        stream.addEventListener('error', (ev) => {
          let data; try { data = JSON.parse(ev.data || '{}'); } catch { data = {}; }
          const message = data.message
            ? `Quick scan failed: ${data.message}`
            : `Quick scan disconnected (last stage: ${lastStage}).`;
          toast(message, 'error');
          done(() => {
            setScanProgress({ visible: false });
            rerender(container);
            resolve();
          });
        });
      });
    };
  }

  // Deep Scan — Levels 1+2 (node scan.mjs) + Level 3 (WebSearch +
  // Playwright liveness) + Level 4 (JobSpy) in-process, streamed via SSE.
  const deepScanBtn = container.querySelector('#deep-scan-btn');
  if (deepScanBtn) {
    deepScanBtn.onclick = async () => {
      const ok = await confirmModal({
        title: 'Run Deep Scan?',
        body: `
          <p style="font-size:14px;color:var(--subtext);margin-bottom:8px">Starts with the same ATS-only Quick Scan, then searches broader job boards (Wellfound / RemoteOK / Ladders / JobSpy aggregators) and Playwright-verifies each hit before adding it to Discover.</p>
          <ul style="font-size:13px;color:var(--text);margin:8px 0 8px 20px;line-height:1.7">
            <li>Takes <strong>several minutes</strong> (vs the ATS-only quick scan)</li>
            <li>Uses your configured WebSearch provider quota (Brave / Serper / scrape)</li>
            <li>Finds roles at companies that aren't in <code>tracked_companies</code></li>
          </ul>
          <p style="font-size:13px;color:var(--subtext0)">Run weekly, not on every visit. New roles appear in this view when finished.</p>
        `,
        confirmText: 'Start Deep Scan',
      });
      if (!ok) return;

      const limit = parseInt(localStorage.getItem(SCAN_LIMIT_KEY) || '0', 10) || 0;
      setScanProgress(deepProgressFromEvent({ stage: 'quick:start' }) || { visible: true, tone: 'running', eyebrow: 'Deep Scan', title: 'Starting…', detail: '', meta: '' });
      rerender(container);

      let lastStage = 'starting';
      const stream = api.scanDeepStream({ limit });

      await new Promise((resolve) => {
        const done = (fn) => { try { stream.close(); } catch {} fn(); };

        stream.addEventListener('progress', (ev) => {
          let data; try { data = JSON.parse(ev.data); } catch { return; }
          lastStage = data.stage;
          const next = deepProgressFromEvent(data);
          if (next) {
            setScanProgress(next);
            updateScanProgressSlot(container);
          }
        });

        stream.addEventListener('complete', async (ev) => {
          let data; try { data = JSON.parse(ev.data); } catch { data = { summary: {} }; }
          const total = data.summary?.totalNew ?? 0;
          const lvl3 = data.summary?.level3?.added ?? 0;
          const lvl4 = data.summary?.level4?.added?.length ?? 0;
          const quick = data.summary?.quick?.added ?? 0;
          toast(`Deep scan complete — ${total} new role${total === 1 ? '' : 's'} (${quick} APIs + ${lvl3} WebSearch + ${lvl4} JobSpy). Refreshing…`);
          done(async () => {
            setScanProgress({ visible: false });
            await loadData();
            rerender(container);
            startContextualScoring(container);
            resolve();
          });
        });

        stream.addEventListener('error', (ev) => {
          let data; try { data = JSON.parse(ev.data || '{}'); } catch { data = {}; }
          const message = data.message
            ? `Deep scan failed: ${data.message}`
            : `Deep scan disconnected (last stage: ${lastStage}).`;
          toast(message, 'error');
          done(() => {
            setScanProgress({ visible: false });
            rerender(container);
            resolve();
          });
        });
      });
    };
  }
}

// Card-only handlers, separated from bindEvents so the slider's live-drag
// path (which only repaints `.discover-body`) can re-attach them without
// touching the toolbar inputs that would otherwise lose focus mid-drag.
async function confirmDeleteDiscovery(container, urls) {
  if (!urls.length) return false;
  const ok = await confirmModal({
    title: `Delete ${urls.length === 1 ? 'role' : `${urls.length} roles`}?`,
    body: '<p>This deletes every selected role, including selections hidden by current filters. Deleted roles stay excluded from future scans.</p>',
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return false;
  try {
    const result = await api.deleteDiscovery(urls);
    urls.forEach((url) => selected.delete(url));
    toast(`Deleted ${result.removed} role${result.removed === 1 ? '' : 's'}`);
    await loadData();
    rerender(container);
    return true;
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'error');
    return false;
  }
}

async function addSelectedDiscoveriesToPipeline(container, urls) {
  if (!urls.length) return false;
  const addButton = container.querySelector('#discover-add-selected');
  if (addButton) addButton.disabled = true;
  try {
    const result = await api.addDiscoveriesToPipeline(urls);
    urls.forEach((url) => selected.delete(url));
    toast(`Added ${result.promoted} role${result.promoted === 1 ? '' : 's'} to pipeline${result.failed ? ` · ${result.failed} failed` : ''}`,
      result.failed ? 'error' : undefined);
    await loadData();
    rerender(container);
    window.dispatchEvent(new CustomEvent('catabull:data-maybe-changed'));
    return result.failed === 0;
  } catch (err) {
    toast(`Add failed: ${err.message}`, 'error');
    if (addButton?.isConnected) addButton.disabled = false;
    return false;
  }
}

function syncDiscoverSelectionUi(container, filtered) {
  container.querySelectorAll('.discover-card').forEach((card) => {
    card.classList.toggle('is-selected', selected.has(card.dataset.url));
  });
  container.querySelectorAll('.discover-check').forEach((checkbox) => {
    checkbox.checked = selected.has(checkbox.dataset.url);
  });
  const selectAll = container.querySelector('#discover-select-all');
  if (selectAll) selectAll.checked = areAllDiscoverItemsSelected(selected, filtered);
  const count = container.querySelector('.discover-selected-count');
  if (count) count.textContent = `${selected.size} selected`;
  const addButton = container.querySelector('#discover-add-selected');
  const deleteButton = container.querySelector('#discover-delete-selected');
  if (addButton) addButton.disabled = selected.size === 0;
  if (deleteButton) deleteButton.disabled = selected.size === 0;
}

function bindCardDragSelection(container, filtered) {
  if (viewMode !== 'cards') return;
  const grid = container.querySelector('.discover-grid');
  if (!grid) return;
  let drag = null;

  const finish = (event) => {
    if (!drag) return;
    if (drag.active) suppressCardClickUntil = Date.now() + 150;
    drag.marquee?.remove();
    grid.classList.remove('is-drag-selecting');
    if (grid.hasPointerCapture?.(event.pointerId)) grid.releasePointerCapture(event.pointerId);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    drag = null;
  };

  grid.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('[data-card-stop], button, a, input, select, textarea')) return;
    drag = {
      startX: event.clientX,
      startY: event.clientY,
      baseSelection: new Set(selected),
      cards: [...grid.querySelectorAll('.discover-card')].map((card) => ({
        url: card.dataset.url,
        rect: card.getBoundingClientRect(),
      })),
      active: false,
      marquee: null,
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });

  grid.addEventListener('pointermove', (event) => {
    if (!drag) return;
    if ((event.buttons & 1) === 0) {
      finish(event);
      return;
    }
    const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (!drag.active && distance < 6) return;
    if (!drag.active) {
      drag.active = true;
      drag.marquee = document.createElement('div');
      drag.marquee.className = 'discover-drag-marquee';
      document.body.appendChild(drag.marquee);
      grid.classList.add('is-drag-selecting');
      grid.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    const rect = {
      left: Math.min(drag.startX, event.clientX),
      top: Math.min(drag.startY, event.clientY),
      right: Math.max(drag.startX, event.clientX),
      bottom: Math.max(drag.startY, event.clientY),
    };
    Object.assign(drag.marquee.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.right - rect.left}px`,
      height: `${rect.bottom - rect.top}px`,
    });
    selected = selectionForDragRect(drag.baseSelection, drag.cards, rect);
    syncDiscoverSelectionUi(container, filtered);
  });

  grid.addEventListener('pointerup', finish);
  grid.addEventListener('pointercancel', finish);
}

function bindCardEvents(container) {
  const filtered = sortByRelevance(applyFilters(pending));
  const selectAll = container.querySelector('#discover-select-all');
  if (selectAll) {
    selectAll.onchange = () => {
      selected = setDiscoverSelectionForItems(selected, filtered, selectAll.checked);
      const body = container.querySelector('.discover-body');
      if (body) {
        body.innerHTML = renderBody();
        bindCardEvents(container);
      }
    };
  }
  container.querySelector('#discover-add-selected')?.addEventListener('click', () => {
    addSelectedDiscoveriesToPipeline(container, [...selected]);
  });
  container.querySelector('#discover-delete-selected')?.addEventListener('click', () => {
    confirmDeleteDiscovery(container, [...selected]);
  });
  container.querySelectorAll('.discover-check').forEach((checkbox) => {
    checkbox.addEventListener('change', (event) => {
      event.stopPropagation();
      if (checkbox.checked) selected.add(checkbox.dataset.url);
      else selected.delete(checkbox.dataset.url);
      const body = container.querySelector('.discover-body');
      if (body) {
        body.innerHTML = renderBody();
        bindCardEvents(container);
      }
    });
  });

  bindCardDragSelection(container, filtered);

  container.querySelectorAll('.discover-card, .discover-list tbody tr').forEach((card) => {
    const url = card.dataset.url;
    const company = card.dataset.company;
    const role = card.dataset.role;

    // Clicking the card body opens the match-score modal. Action buttons
    // inside the card are tagged with data-card-stop so they don't bubble.
    const openMatchModal = () => {
      const posting = pending.find((p) => p.url === url);
      if (!posting) return;
      openScoreModal(posting, { kind: 'pending', allowEvaluate: false });
    };
    card.addEventListener('click', (e) => {
      if (Date.now() < suppressCardClickUntil) return;
      if (e.target.closest('[data-card-stop]')) return;
      openMatchModal();
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('[data-card-stop]')) return;
        e.preventDefault();
        openMatchModal();
      }
    });

    card.querySelector('.discover-delete')?.addEventListener('click', (e) => {
      e.stopPropagation();
      confirmDeleteDiscovery(container, [url]);
    });

    card.querySelector('.discover-add')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await api.addDiscoveryToPipeline(url);
        selected.delete(url);
        toast(`${role} added to pipeline`);
        await loadData();
        rerender(container);
        window.dispatchEvent(new CustomEvent('catabull:data-maybe-changed'));
      } catch (err) {
        toast(`Add failed: ${err.message}`, 'error');
      }
    });
  });
}

async function loadData() {
  try {
    const [appsResp, portalsResp, statusResp] = await Promise.all([
      api.getApplications(),
      api.getPortals(),
      api.getScanStatus().catch(() => null),
    ]);
    const nextPending = Array.isArray(appsResp.discover) ? appsResp.discover : [];
    pending = mergePendingContextualState(nextPending, pending);
    const availableUrls = new Set(pending.map((item) => item.url));
    selected = new Set([...selected].filter((url) => availableUrls.has(url)));
    portals = portalsResp?.portals || portalsResp || null;
    scanStatus = statusResp || null;
  } catch (err) {
    pending = [];
    portals = null;
    scanStatus = null;
    toast(`Failed to load discover data: ${err.message}`, 'error');
  }
}

async function startContextualScoring(container) {
  if (!contextualScoringEnabled() || contextualScoringActive || pending.length === 0) return;
  const urls = pending
    .filter((p) => p.url && p.contextualScoreSource !== 'llm')
    .map((p) => p.url);
  if (!urls.length) return;

  const runId = ++contextualScoringRun;
  contextualScoringActive = true;
  contextualScoringError = '';
  pending = pending.map((p) => urls.includes(p.url) ? { ...p, contextualScoring: true } : p);
  rerenderIfActive(container);

  try {
    const result = await api.getContextualScores(urls, 'discover');
    if (runId !== contextualScoringRun) return;
    pending = applyContextualScoreResults(pending, result.scores || []);
  } catch (err) {
    if (runId !== contextualScoringRun) return;
    contextualScoringError = err.message || String(err);
    pending = pending.map((p) => ({ ...p, contextualScoring: false }));
    toast(`Contextual scoring unavailable: ${contextualScoringError}`, 'error');
  } finally {
    if (runId === contextualScoringRun) {
      contextualScoringActive = false;
      rerenderIfActive(container);
    }
  }
}

export async function render(container) {
  ensureDiscoverUpdates(container);
  container.innerHTML = '<div class="empty-state"><p>Loading…</p></div>';
  await loadData();
  rerender(container);
}
