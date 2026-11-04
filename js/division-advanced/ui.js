import { apiFetch } from './api.js';
import { state } from './state.js';
import { applyCombineToTarget, divisionTitleFromSpec } from './merge-division.js';
import {
  buildMoveTargetOptions,
  findLeafByDivisionId,
  MOVE_ALL_OTHERS_SEPARATOR
} from './move-targets.js';

function t(key, params) {
  return (window.PMA_I18N && window.PMA_I18N.t) ? window.PMA_I18N.t(key, params) : key;
}

let toastTimer = null;
let divisionNameQuery = '';

export function showToast(message, isError = false) {
  const el = document.getElementById('daToast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  el.classList.toggle('error', isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

export function showConfirmModal(options = {}) {
  const title = options.title || t('chrome.confirm');
  const message = options.message || '';
  const confirmLabel = options.confirmLabel || t('chrome.confirm');
  const cancelLabel = options.cancelLabel || t('chrome.cancel');
  const danger = Boolean(options.danger);
  const liveWarning = Boolean(options.liveWarning);
  return new Promise((resolve) => {
    const overlay = document.getElementById('daConfirmModal');
    const titleEl = document.getElementById('daConfirmTitle');
    const messageEl = document.getElementById('daConfirmMessage');
    const okBtn = document.getElementById('daConfirmOkBtn');
    const cancelBtn = document.getElementById('daConfirmCancelBtn');
    if (!overlay || !okBtn || !cancelBtn) {
      resolve(false);
      return;
    }

    titleEl.textContent = title;
    messageEl.textContent = message;
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    okBtn.classList.toggle('confirm-dialog-btn-danger', danger);
    messageEl.classList.toggle('confirm-dialog-live-warning', liveWarning);
    overlay.hidden = false;

    const cleanup = (result) => {
      overlay.hidden = true;
      okBtn.classList.remove('confirm-dialog-btn-danger');
      messageEl.classList.remove('confirm-dialog-live-warning');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onOverlay);
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onOverlay = (e) => {
      if (e.target === overlay) cleanup(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') cleanup(false);
      if (e.key === 'Enter') cleanup(true);
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onOverlay);
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}

/**
 * Modal text prompt. Resolves to trimmed string, or null if cancelled / empty.
 */
export function showPromptModal(options = {}) {
  const title = options.title || 'enter a name';
  const message = options.message || '';
  const confirmLabel = options.confirmLabel || t('chrome.save');
  const cancelLabel = options.cancelLabel || t('chrome.cancel');
  const placeholder = options.placeholder || '';
  const defaultValue = options.defaultValue || '';
  return new Promise((resolve) => {
    const overlay = document.getElementById('daPromptModal');
    const titleEl = document.getElementById('daPromptTitle');
    const messageEl = document.getElementById('daPromptMessage');
    const input = document.getElementById('daPromptInput');
    const okBtn = document.getElementById('daPromptOkBtn');
    const cancelBtn = document.getElementById('daPromptCancelBtn');
    if (!overlay || !okBtn || !cancelBtn || !input) {
      resolve(null);
      return;
    }

    titleEl.textContent = title;
    if (messageEl) {
      messageEl.textContent = message || '';
      messageEl.hidden = !message;
    }
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    input.value = defaultValue || '';
    input.placeholder = placeholder || '';
    overlay.hidden = false;

    const cleanup = (result) => {
      overlay.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onOverlay);
      document.removeEventListener('keydown', onKey);
      input.removeEventListener('keydown', onInputKey);
      resolve(result);
    };
    const submit = () => {
      const value = String(input.value || '').trim();
      cleanup(value || null);
    };
    const onOk = () => submit();
    const onCancel = () => cleanup(null);
    const onOverlay = (e) => {
      if (e.target === overlay) cleanup(null);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') cleanup(null);
    };
    const onInputKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onOverlay);
    document.addEventListener('keydown', onKey);
    input.addEventListener('keydown', onInputKey);
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
}

export function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  button.dataset.busy = busy ? '1' : '';
}

export function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function calendarDateFromValue(value) {
  if (value == null || value === '') return null;
  const raw = value instanceof Date ? value.toISOString() : String(value).trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function isEventLiveToday(eventId = state.eventId) {
  const event = (state.events || []).find((e) => String(e.id) === String(eventId));
  if (!event) return false;
  const start = event.event_date_start ? calendarDateFromValue(event.event_date_start) : null;
  const end = event.event_date_end ? calendarDateFromValue(event.event_date_end) : start;
  if (!start) return false;
  const today = new Date();
  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startDate = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const endDate = end ? new Date(end.getFullYear(), end.getMonth(), end.getDate()) : startDate;
  return todayDate >= startDate && todayDate <= endDate;
}

export function eventHasSavedDraws() {
  if (state.creationStatus?.hasDraws) return true;
  return (state.drawsState?.catalog || []).length > 0;
}

/**
 * Confirm before deleting/rewriting existing draws.
 * If draws exist and the event is live today, require a second live warning.
 */
export async function confirmDrawRewrite({
  title = 'rewrite draws',
  message = '',
  confirmLabel = 'continue',
  cancelLabel = 'cancel',
  liveMessage = '',
  liveConfirmLabel = 'I understand \u2014 continue',
  hasExisting = null
} = {}) {
  const existing = hasExisting == null ? eventHasSavedDraws() : Boolean(hasExisting);
  if (!existing) return true;
  const first = await showConfirmModal({
    title,
    message,
    confirmLabel,
    cancelLabel,
    danger: true
  });
  if (!first) return false;
  if (!isEventLiveToday()) return true;
  const eventName = eventNickname() || 'this event';
  return showConfirmModal({
    title: 'LIVE EVENT \u2014 FINAL WARNING',
    message: liveMessage || `This event is happening TODAY. Rewriting draws for "${eventName}" while scoring is live cannot be undone and may break live results.`,
    confirmLabel: liveConfirmLabel,
    cancelLabel: 'cancel',
    danger: true,
    liveWarning: true
  });
}

export function formatDate(value) {
  if (!value) return '';
  const d = calendarDateFromValue(value);
  if (!d) return String(value);
  return d.toLocaleDateString();
}

export function eventNickname(eventId = state.eventId) {
  const event = (state.events || []).find((e) => String(e.id) === String(eventId));
  return String(event?.event_name || '').trim() || (eventId ? `event_${eventId}` : '');
}

function normalizeSearch(value) {
  return String(value || '').toLowerCase().trim();
}

function leafNameHaystack(leaf) {
  const bits = [];
  const push = (v) => {
    const text = String(v || '').trim();
    if (text) bits.push(text.toLowerCase());
  };
  push(leaf?.division_name);
  push(leaf?.event_key);
  push(leaf?.gender);
  push(leaf?.rank_min);
  push(leaf?.rank_max);
  push(leaf?.name);
  push(leaf?.first_name);
  push(leaf?.last_name);
  if (Array.isArray(leaf?.athletes)) {
    leaf.athletes.forEach((athlete) => {
      push(athlete?.name);
      push(athlete?.first_name);
      push(athlete?.last_name);
    });
  }
  return bits.join(' ');
}

function leavesMatchingQuery(leaves, query) {
  const q = normalizeSearch(query);
  if (!q) return leaves;
  return leaves.filter((leaf) => leafNameHaystack(leaf).includes(q));
}

export function setDivisionNameQuery(query) {
  divisionNameQuery = String(query || '');
  renderDivisionsTable();
}

const SIMPLIFIED_DIVISION_PREFIXES = {
  individual_patterns: 'P',
  individual_sparring: 'S',
  individual_special_technique: 'ST',
  individual_power_test: 'PT',
  team_patterns: 'TP',
  team_sparring: 'TS',
  team_special_technique: 'TST',
  team_power_test: 'TPT',
  pre_arranged_sparring: 'PAS'
};

export function setLeafDivisionName(leafIndex, name) {
  const leaf = state.leaves?.[leafIndex];
  if (!leaf) return false;
  const trimmed = String(name || '').trim();
  if (!trimmed) return false;
  leaf.division_name = trimmed;
  return true;
}

export function removeLeafAtIndex(leafIndex) {
  if (!Array.isArray(state.leaves)) return false;
  if (leafIndex < 0 || leafIndex >= state.leaves.length) return false;
  state.leaves.splice(leafIndex, 1);
  renderDivisionsTable();
  return true;
}

export function applyDescriptiveDivisionNames(leaves = state.leaves) {
  if (!Array.isArray(leaves) || !leaves.length) return 0;
  leaves.forEach((leaf) => {
    leaf.division_name = divisionTitleFromSpec(leaf);
  });
  return leaves.length;
}

function normalizeLeafDivisionNames(leaves) {
  return (leaves || []).map((leaf) => {
    if (String(leaf.division_name || '').trim()) return leaf;
    return { ...leaf, division_name: divisionTitleFromSpec(leaf) };
  });
}

export function fillMissingDescriptiveDivisionNames(leaves) {
  return normalizeLeafDivisionNames(leaves);
}

export function applySimplifiedDivisionNames(leaves = state.leaves) {
  if (!Array.isArray(leaves) || !leaves.length) return 0;
  const counters = {};
  leaves.forEach((leaf) => {
    const eventKey = String(leaf.event_key || '').trim();
    const prefix = SIMPLIFIED_DIVISION_PREFIXES[eventKey] || 'D';
    counters[eventKey] = (counters[eventKey] || 0) + 1;
    leaf.division_name = `${prefix}${counters[eventKey]}`;
  });
  return leaves.length;
}

export function renderDivisionsTable() {
  const tbody = document.querySelector('#divisionsTable tbody');
  const summary = document.getElementById('divisionsSummary');
  if (!tbody) return;
  const matches = leavesMatchingQuery(state.leaves, divisionNameQuery);
  if (summary) {
    summary.textContent = divisionNameQuery.trim()
      ? `${matches.length} of ${state.leaves.length} division leaves`
      : `${state.leaves.length} division leaves`;
  }
  if (!matches.length) {
    tbody.innerHTML = '<tr><td colspan="7">no matching divisions found</td></tr>';
    return;
  }
  tbody.innerHTML = matches.slice(0, 500).map((leaf) => {
    const leafIndex = state.leaves.indexOf(leaf);
    return `
    <tr data-leaf-index="${leafIndex}">
      <td class="da-division-remove-col">
        <button
          type="button"
          class="da-division-remove-btn"
          data-leaf-index="${leafIndex}"
          aria-label="remove division"
        >
          <svg class="da-division-remove-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M6 6h8M8 6V4.5h4V6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M5 6l.8 10h8.4L15 6" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
            <path d="M8 9v5M12 9v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </button>
      </td>
      <td class="da-division-name-cell">
        <input
          type="text"
          class="da-input da-input-sm da-division-name-input"
          data-leaf-index="${leafIndex}"
          value="${escapeHtml(leaf.division_name)}"
          maxlength="500"
          aria-label="division name"
        >
      </td>
      <td>${escapeHtml(leaf.event_key)}</td>
      <td>${escapeHtml(leaf.draw_type)}</td>
      <td>${escapeHtml(leaf.gender)}</td>
      <td>${leaf.age_min ?? ''}${leaf.age_max != null ? '–' + leaf.age_max : ''}</td>
      <td>${escapeHtml(leaf.rank_min)}${leaf.rank_max ? '–' + escapeHtml(leaf.rank_max) : ''}</td>
    </tr>
  `;
  }).join('');
  if (matches.length > 500) {
    tbody.innerHTML += `<tr><td colspan="7">… ${matches.length - 500} more matches not shown</td></tr>`;
  }
}

function athleteLine(a) {
  const club = a.club || a.team || a.team_name_or_country || '';
  const bits = [a.name || `${a.first_name || ''} ${a.last_name || ''}`.trim(), club]
    .filter(Boolean);
  return bits.join(' — ');
}

function updateMoveArrowEnabled() {
  const btn = document.getElementById('drawMoveArrowBtn');
  if (!btn) return;
  btn.disabled = !(
    state.selectedDrawId
    && state.selectedAthleteIndices.size > 0
    && state.targetGroupingId
  );
}

function drawTargets(overrides = {}) {
  return {
    subtabSelector: '#tab-draws .da-subtab',
    subpanelSelector: '#tab-draws .da-subpanel',
    rightSelector: '#tab-draws .da-draws-right',
    selectedNameId: 'selectedDrawName',
    athletesListId: 'drawAthletesList',
    matchesTargets: {
      viewportId: 'drawMatchesViewport',
      contentId: 'drawMatchesContent',
      hintId: 'drawMatchesHint',
      zoomInId: 'matchesZoomIn',
      zoomOutId: 'matchesZoomOut',
      zoomFitId: 'matchesZoomFit',
      emptyHint: 'select a draw to view.'
    },
    editTargets: null,
    drawSubtabKey: 'drawSubtab',
    ...overrides
  };
}

function renderDrawAthletes(entry, targets = drawTargets()) {
  const host = document.getElementById(targets.athletesListId);
  if (!host) return;
  const athletes = entry?.athletes || [];
  if (!entry) {
    host.innerHTML = '<p class="da-hint">select a draw to view athletes.</p>';
    return;
  }
  if (!athletes.length) {
    host.innerHTML = '<p class="da-hint">no athletes in this draw.</p>';
    return;
  }
  if (targets.athletesReadOnly) {
    host.innerHTML = athletes.map((a) => {
      const idx = a.index == null || a.index === '' ? NaN : Number(a.index);
      const attr = Number.isFinite(idx) ? ` data-athlete-index="${idx}"` : '';
      return `
      <div class="da-athlete-chip da-athlete-chip-readonly"${attr}>
        ${escapeHtml(athleteLine(a))}
      </div>
    `;
    }).join('');
    return;
  }
  const selectedSet = targets.selectedSet || state.selectedAthleteIndices;
  host.innerHTML = athletes.map((a) => {
    const idx = a.index == null || a.index === '' ? null : Number(a.index);
    const selected = idx != null && selectedSet.has(idx);
    return `
      <div class="da-athlete-chip ${selected ? 'selected' : ''}" data-index="${idx == null ? '' : idx}" role="button" tabindex="0">
        ${escapeHtml(athleteLine(a))}
      </div>
    `;
  }).join('');
}

function renderTargetAthletes() {
  const host = document.getElementById('drawTargetAthletesList');
  if (!host) return;
  const catalog = state.drawsState?.catalog || [];
  const targetId = state.targetGroupingId;
  if (!targetId) {
    host.innerHTML = '<p class="da-hint">select a destination draw to view its athletes.</p>';
    return;
  }
  const entry = catalog.find((e) => String(e.id) === String(targetId));
  if (!entry) {
    host.innerHTML = '<p class="da-hint">destination draw not found.</p>';
    return;
  }
  const athletes = entry.athletes || [];
  if (!athletes.length) {
    host.innerHTML = '<p class="da-hint">no athletes in this destination draw.</p>';
    return;
  }
  host.innerHTML = athletes.map((a) => `
    <div class="da-athlete-chip da-athlete-chip-readonly">
      ${escapeHtml(athleteLine(a))}
    </div>
  `).join('');
}

function populateDrawMoveTargets(sourceEntry) {
  const select = document.getElementById('drawMoveTargetSelect');
  if (!select) return;
  if (!sourceEntry) {
    select.innerHTML = '';
    state.targetGroupingId = '';
    renderTargetAthletes();
    updateMoveArrowEnabled();
    return;
  }

  const catalog = state.drawsState?.catalog || [];
  const leaves = state.leaves || [];
  const { options, suggestedCount } = buildMoveTargetOptions(sourceEntry, catalog, leaves);
  if (!options.length) {
    select.innerHTML = '';
    state.targetGroupingId = '';
    renderTargetAthletes();
    updateMoveArrowEnabled();
    return;
  }

  const previous = state.targetGroupingId;
  const parts = [];
  let insertedSeparator = false;
  options.forEach((opt) => {
    if (!opt.suggested && suggestedCount > 0 && !insertedSeparator) {
      parts.push(`<option disabled value="">${escapeHtml(MOVE_ALL_OTHERS_SEPARATOR)}</option>`);
      insertedSeparator = true;
    }
    parts.push(`<option value="${escapeHtml(opt.id)}">${escapeHtml(opt.label)}</option>`);
  });
  select.innerHTML = parts.join('');
  const ids = options.map((o) => o.id);
  if (previous && ids.includes(previous)) {
    select.value = previous;
    state.targetGroupingId = previous;
  } else {
    // Default to top ★ recommendation (first option).
    state.targetGroupingId = ids[0] || '';
    if (state.targetGroupingId) select.value = state.targetGroupingId;
  }
  renderTargetAthletes();
  updateMoveArrowEnabled();
}

function updateSelectedDrawName(entry) {
  const el = document.getElementById('selectedDrawName');
  if (!el) return;
  const name = String(entry?.division_name || '').trim();
  if (!name) {
    el.textContent = '';
    el.hidden = true;
    el.removeAttribute('title');
    return;
  }
  el.textContent = name;
  el.title = name;
  el.hidden = false;
}

export function switchDrawSubtab(subtab, targets = null) {
  const t = drawTargets(targets || {});
  if (subtab === 'edit' && typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
    subtab = 'pool';
  }
  state[t.drawSubtabKey] = subtab;
  document.querySelectorAll(t.subtabSelector).forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subtab === subtab);
  });
  document.querySelectorAll(t.subpanelSelector).forEach((panel) => {
    const active = panel.dataset.subpanel === subtab;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });
  const right = document.querySelector(t.rightSelector);
  right?.classList.toggle('da-draws-edit-mode', subtab === 'edit' || subtab === 'matches');
}

export async function renderDrawPreviewPanels(entry, targets = null) {
  const t = drawTargets(targets || {});
  const { renderMatchesViewer } = await import('./matches-viewer.js');
  const dirtyHint = document.getElementById('drawDirtyHint');
  if (dirtyHint) dirtyHint.hidden = !state.drawDirty;

  if (state[t.drawSubtabKey] === 'pdf') {
    state[t.drawSubtabKey] = 'pool';
    switchDrawSubtab('pool', t);
  }

  if (t.selectedNameId === 'selectedDrawName') {
    updateSelectedDrawName(entry);
    populateDrawMoveTargets(entry);
    updateMoveArrowEnabled();
  }
  renderDrawAthletes(entry, t);

  if (!entry) {
    renderMatchesViewer(null, t.matchesTargets);
    try {
      const { renderInteractiveEditor, setDrawEditorTargets } = await import('./draw-editor.js');
      setDrawEditorTargets(t.editTargets || null);
      renderInteractiveEditor(null);
    } catch (_) { /* ignore */ }
    return;
  }

  if (state[t.drawSubtabKey] === 'matches') {
    renderMatchesViewer(entry, t.matchesTargets);
  }
  if (state[t.drawSubtabKey] === 'edit') {
    const {
      renderInteractiveEditor,
      loadSlotsForEntry,
      setDrawEditorCallback,
      applyEditedEntryToState,
      setDrawEditorTargets,
      setDrawEditorEntryResolver
    } = await import('./draw-editor.js');
    setDrawEditorTargets(t.editTargets || null);
    if (t.selectedNameId === 'selectedDrawName') {
      setDrawEditorEntryResolver(() => {
        const catalog = state.drawsState?.catalog || [];
        return catalog.find((e) => String(e.id) === String(state.selectedDrawId)) || null;
      });
    }
    setDrawEditorCallback((updatedEntry, slots) => {
      const next = t.onEdited ? t.onEdited(updatedEntry, slots) : applyEditedEntryToState(updatedEntry, slots);
      if (dirtyHint && t.selectedNameId === 'selectedDrawName') dirtyHint.hidden = !state.drawDirty;
      renderInteractiveEditor(next || updatedEntry, slots);
    });
    try {
      const data = await loadSlotsForEntry(entry);
      if (data?.entry) {
        entry._draw_slot_list = data.slots || [];
        if (data.entry.body_text) entry.body_text = data.entry.body_text;
        if (data.entry.json_data) entry.json_data = data.entry.json_data;
      }
      renderInteractiveEditor(entry, data?.slots || entry._draw_slot_list || []);
    } catch (err) {
      showToast(err.message || 'unable to load draw editor.', true);
      renderInteractiveEditor(entry, entry._draw_slot_list || []);
    }
  }
}

export function renderDraws() {
  const catalog = state.drawsState?.catalog || [];
  const tbody = document.querySelector('#drawsTable tbody');
  const withAthletes = catalog.filter(
    (e) => (e.athlete_count || 0) > 0 || (e.athlete_indices || []).length > 0
  );
  const visible = state.filterDrawsToSolo
    ? withAthletes.filter((e) => drawAthleteCount(e) === 1)
    : withAthletes;
  const saveDrawsBtn = document.getElementById('saveDrawsBtn');
  if (saveDrawsBtn) {
    saveDrawsBtn.disabled = !catalog.length || !state.drawDirty;
  }
  const athletesHeader = document.getElementById('drawsAthletesHeader');
  if (athletesHeader) {
    athletesHeader.classList.toggle('da-th-filtered', Boolean(state.filterDrawsToSolo));
    athletesHeader.title = state.filterDrawsToSolo
      ? 'showing solos only — right-click to clear'
      : 'right-click to filter';
  }
  if (tbody) {
    tbody.innerHTML = visible.map((entry) => {
      const athleteCount = entry.athlete_count != null
        ? Number(entry.athlete_count)
        : (entry.athlete_indices || []).length;
      return `
      <tr data-id="${escapeHtml(entry.id)}" class="${String(entry.id) === String(state.selectedDrawId) ? 'selected' : ''}">
        <td>${escapeHtml(entry.division_name)}</td>
        <td>${escapeHtml(entry.division_type)}</td>
        <td>${athleteCount || 0}</td>
      </tr>
    `;
    }).join('');
  }
  const selected = catalog.find((e) => String(e.id) === String(state.selectedDrawId));
  if (!selected && state.selectedDrawId) {
    state.selectedDrawId = '';
    state.selectedAthleteIndices = new Set();
  } else if (
    selected
    && state.filterDrawsToSolo
    && drawAthleteCount(selected) !== 1
  ) {
    state.selectedDrawId = '';
    state.selectedAthleteIndices = new Set();
  }
  const selectedVisible = catalog.find((e) => String(e.id) === String(state.selectedDrawId)) || null;
  renderDrawPreviewPanels(selectedVisible).catch(() => {});
}

/**
 * Move athletes from one draw into another (client-only until save/regenerate).
 */
export function moveAthletesBetweenDrawsLocally(fromId, toId, indices) {
  const catalog = state.drawsState?.catalog || [];
  const from = catalog.find((e) => String(e.id) === String(fromId));
  const to = catalog.find((e) => String(e.id) === String(toId));
  if (!from || !to) throw new Error('select source and target draws.');
  if (String(from.id) === String(to.id)) throw new Error('pick a different target draw.');
  const list = [...indices].map(Number).filter((n) => Number.isFinite(n));
  if (!list.length) throw new Error('select one or more athletes.');

  const movingSet = new Set(list);
  const fromIndices = (from.athlete_indices || []).map(Number);
  const missing = list.filter((i) => !fromIndices.includes(i));
  if (missing.length) throw new Error('selected athlete is not in this draw.');

  const leaves = state.leaves || [];
  const sourceLeaf = findLeafByDivisionId(leaves, from.id);
  const targetLeaf = findLeafByDivisionId(leaves, to.id);
  const sourceAthletesBefore = [...(from.athletes || [])];
  const targetAthletesBefore = [...(to.athletes || [])];

  const movingAthletes = (from.athletes || []).filter((a) => movingSet.has(Number(a.index)));
  from.athlete_indices = fromIndices.filter((i) => !movingSet.has(i));
  from.athletes = (from.athletes || []).filter((a) => !movingSet.has(Number(a.index)));
  from.athlete_count = from.athlete_indices.length;

  const toIndices = (to.athlete_indices || []).map(Number);
  list.forEach((i) => {
    if (!toIndices.includes(i)) toIndices.push(i);
  });
  to.athlete_indices = toIndices;
  const existing = new Set((to.athletes || []).map((a) => Number(a.index)));
  if (!Array.isArray(to.athletes)) to.athletes = [];
  movingAthletes.forEach((a) => {
    if (!existing.has(Number(a.index))) to.athletes.push(a);
  });
  to.athlete_count = to.athlete_indices.length;

  applyCombineToTarget({
    sourceEntry: from,
    targetEntry: to,
    sourceLeaf,
    targetLeaf,
    sourceAthletes: sourceAthletesBefore,
    targetAthletes: targetAthletesBefore
  });

  const fromType = String(from.division_type || '').trim();
  const toType = String(to.division_type || '').trim();
  if (fromType && toType && fromType !== toType) {
    to.division_type = 'Single Elimination';
  }

  from.preserve_structure = false;
  to.preserve_structure = false;
  delete from._draw_slot_list;
  delete to._draw_slot_list;

  state.drawDirty = true;
  return { from, to };
}

/**
 * Move selected athletes from source draw into target draw (client-only until save).
 */
export function moveSelectedAthletesLocally() {
  const moved = moveAthletesBetweenDrawsLocally(
    state.selectedDrawId,
    state.targetGroupingId,
    [...state.selectedAthleteIndices]
  );
  state.selectedAthleteIndices = new Set();
  if (moved.from.athlete_count === 0) {
    state.selectedDrawId = moved.to.id;
  }
}

function drawAthleteCount(entry) {
  if (!entry) return 0;
  if (entry.athlete_count != null) return Number(entry.athlete_count) || 0;
  return (entry.athlete_indices || []).length;
}

export function countSoloDivisions(catalog = state.drawsState?.catalog) {
  return (catalog || []).filter((entry) => drawAthleteCount(entry) === 1).length;
}

/**
 * Merge every 1-athlete draw into its top ★ recommendation (or next non-empty peer).
 * Mutates state.drawsState.catalog in place.
 * @returns {{ merged: number, remaining: number }}
 */
export function combineSoloDivisionsLocally() {
  const catalog = state.drawsState?.catalog;
  if (!Array.isArray(catalog) || !catalog.length) {
    throw new Error('no draws available.');
  }
  const leaves = state.leaves || [];
  let merged = 0;
  const maxPasses = catalog.length + 2;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const solos = catalog.filter((entry) => drawAthleteCount(entry) === 1);
    if (!solos.length) break;
    let progress = false;

    for (const solo of solos) {
      if (drawAthleteCount(solo) !== 1) continue;
      const { options } = buildMoveTargetOptions(solo, catalog, leaves);
      const targetOpt = options.find((opt) => {
        const target = catalog.find((e) => String(e.id) === String(opt.id));
        return target && drawAthleteCount(target) >= 1;
      });
      if (!targetOpt) continue;

      const indices = (solo.athlete_indices || []).map(Number).filter((n) => Number.isFinite(n));
      if (!indices.length) continue;

      moveAthletesBetweenDrawsLocally(solo.id, targetOpt.id, indices);
      merged += 1;
      progress = true;
    }

    if (!progress) break;
  }

  state.drawsState.catalog = catalog.filter((entry) => drawAthleteCount(entry) > 0);
  const remaining = state.drawsState.catalog.filter((entry) => drawAthleteCount(entry) === 1).length;
  return { merged, remaining };
}

function sortEventsByScheduleDate(events) {
  return (Array.isArray(events) ? events.slice() : []).sort((a, b) => {
    const aTime = a?.event_date_start ? (calendarDateFromValue(a.event_date_start)?.getTime() ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
    const bTime = b?.event_date_start ? (calendarDateFromValue(b.event_date_start)?.getTime() ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
    const aValid = Number.isFinite(aTime);
    const bValid = Number.isFinite(bTime);
    if (aValid && bValid && aTime !== bTime) return aTime - bTime;
    if (aValid !== bValid) return aValid ? -1 : 1;
    return String(a?.event_name || '').localeCompare(String(b?.event_name || ''));
  });
}

export async function loadEvents() {
  // Prefer events already loaded by the classic boot script (same as Event Management).
  if (Array.isArray(window.__daClientEvents) && window.__daClientEvents.length) {
    state.events = sortEventsByScheduleDate(window.__daClientEvents);
  } else {
    // Same fetch path as Event Management (`loadClientEvents` in landing.html).
    const res = await fetch('/api/client-events', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Unable to load your events. Please try again.');
    const events = (await res.json()) || [];
    state.events = sortEventsByScheduleDate(Array.isArray(events) ? events : []);
  }
  window.__daClientEvents = state.events;

  const select = document.getElementById('eventSelect');
  if (!select) return state.events;

  select.innerHTML = '<option value="">— select an event —</option>';
  state.events.forEach((event) => {
    const option = document.createElement('option');
    option.value = event.id;
    const startDate = formatDate(event.event_date_start);
    option.textContent = startDate
      ? `${event.event_name} (${startDate})`
      : String(event.event_name || '');
    select.appendChild(option);
  });

  if (state.eventId && [...select.options].some((o) => o.value === String(state.eventId))) {
    select.value = String(state.eventId);
  }
  return state.events;
}

export function closeTemplatePicker() {
  const menu = document.getElementById('wheelTemplateMenu');
  const toggle = document.getElementById('wheelTemplateToggle');
  if (menu) menu.hidden = true;
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}

export function openTemplatePicker() {
  const menu = document.getElementById('wheelTemplateMenu');
  const toggle = document.getElementById('wheelTemplateToggle');
  if (!menu || !toggle) return;
  menu.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
}

export function toggleTemplatePicker() {
  const menu = document.getElementById('wheelTemplateMenu');
  if (!menu) return;
  if (menu.hidden) openTemplatePicker();
  else closeTemplatePicker();
}

export async function loadTemplates() {
  state.templates = await apiFetch('/api/division-advanced/divisions/templates');
  const menu = document.getElementById('wheelTemplateMenu');
  if (!menu) return;

  const templates = state.templates || [];
  if (!templates.length) {
    menu.innerHTML = '<li class="da-template-empty" role="presentation">no templates saved</li>';
    return;
  }

  menu.innerHTML = templates.map((t) => `
    <li role="option" tabindex="-1" data-id="${escapeHtml(t.id)}" data-name="${escapeHtml(t.nickname)}">
      ${escapeHtml(t.nickname)} (${Number(t.leaf_count) || 0})
    </li>
  `).join('');
}

export async function deleteDivisionTemplate(templateId) {
  const id = String(templateId || '').trim();
  if (!id) throw new Error('template id is required.');
  await apiFetch(`/api/division-advanced/divisions/templates/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
  await loadTemplates();
}

export async function loadCreationStatus() {
  if (!state.eventId) {
    state.creationStatus = null;
    return null;
  }
  const status = await apiFetch(`/api/division-advanced/events/${state.eventId}/creation-status`);
  state.creationStatus = status;
  return status;
}

export async function loadEventTemplateLeaves() {
  if (!state.eventId) return [];
  const data = await apiFetch(`/api/division-advanced/events/${state.eventId}/divisions`);
  state.leaves = normalizeLeafDivisionNames(data.leaves || []);
  return state.leaves;
}

export async function saveDivisionsForEvent(leaves = state.leaves) {
  if (!Array.isArray(leaves) || !leaves.length) {
    throw new Error('no divisions to save.');
  }
  if (!state.eventId) throw new Error('select an event first.');
  await apiFetch(`/api/division-advanced/events/${state.eventId}/divisions`, {
    method: 'POST',
    body: JSON.stringify({ leaves })
  });
  return leaves.length;
}

export async function saveNamedDivisionTemplate(nickname, leaves = state.leaves) {
  const name = String(nickname || '').trim();
  if (!name) throw new Error('template name is required.');
  if (!Array.isArray(leaves) || !leaves.length) {
    throw new Error('no divisions to save.');
  }
  await loadTemplates();
  const existing = (state.templates || []).find(
    (t) => String(t.nickname || '').trim().toLowerCase() === name.toLowerCase()
  );
  await apiFetch('/api/division-advanced/divisions/templates', {
    method: 'POST',
    body: JSON.stringify({
      nickname: name,
      leaves,
      overwriteId: existing?.id || null
    })
  });
  await loadTemplates();
  return name;
}

export async function loadSavedForEvent() {
  if (!state.eventId) return;
  state.drawsState = null;
  state.leaves = [];
  try {
    const d = await apiFetch(`/api/division-advanced/events/${state.eventId}/draws`);
    state.drawsState = d.state || null;
  } catch (_) { /* ignore */ }
  try {
    await loadEventTemplateLeaves();
  } catch (_) { /* ignore */ }
  renderDivisionsTable();
  renderDraws();
}
