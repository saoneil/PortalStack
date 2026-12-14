import { apiFetch } from './api.js';
import { state } from './state.js';
import { applyCombineToTarget, divisionTitleFromSpec, leafSpecFromAthletes, addHeightToDuplicateDivisionNames, divisionHeightTitlePart } from './merge-division.js';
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

export function athleteDisplayName(athlete) {
  if (!athlete) return '';
  const first = String(athlete.first_name || '').trim();
  const last = String(athlete.last_name || '').trim();
  const team = String(athlete.club || athlete.team || athlete.team_name_or_country || '').trim();
  if (last && team && first && first.toLowerCase() === team.toLowerCase()) {
    return last.replace(/^\(|\)$/g, '').trim() || String(athlete.name || '').trim();
  }
  const full = `${first} ${last}`.trim();
  return full || String(athlete.name || '').trim();
}

export function fullNameForStoredLabel(label, athletes) {
  const text = String(label || '').trim();
  if (!text || text === 'BYE' || text === 'TBD' || text.startsWith('Winner of ') || text.startsWith('Loser of ')) {
    return text;
  }
  const parts = text.split(' | ');
  const storedName = parts[0];
  const matches = (athletes || []).filter((athlete) => String(athlete.name || '').trim() === storedName);
  if (matches.length !== 1) return text;
  const full = athleteDisplayName(matches[0]);
  if (!full || full === storedName) return text;
  return parts.length > 1 ? `${full} | ${parts.slice(1).join(' | ')}` : full;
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
  addHeightToDuplicateDivisionNames(leaves);
  return leaves.length;
}

function heightPartForDraw(entry, leaf) {
  const fromLeaf = divisionHeightTitlePart(leaf || entry);
  if (fromLeaf) return fromLeaf;
  const heights = (entry?.athletes || [])
    .map((athlete) => (athlete?.height_cm != null ? Number(athlete.height_cm) : null))
    .filter((n) => n != null && Number.isFinite(n));
  if (!heights.length) return '';
  return divisionHeightTitlePart({
    height_min: Math.min(...heights),
    height_max: Math.max(...heights)
  });
}

function disambiguateDrawNamesByHeight(entries) {
  const groups = new Map();
  (entries || []).forEach((entry) => {
    const name = String(entry.division_name || '').trim();
    if (!name) return;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(entry);
  });
  groups.forEach((group, base) => {
    if (group.length < 2) return;
    const used = new Set();
    group.forEach((entry) => {
      const leaf = (state.leaves || []).find((item) => (
        !used.has(item) && String(item.division_name || '').trim() === base
      )) || null;
      if (leaf) used.add(leaf);
      const height = heightPartForDraw(entry, leaf);
      if (!height) return;
      const next = `${base} - ${height}`;
      if (leaf) leaf.division_name = next;
      setDrawDivisionName(entry, next);
    });
  });
}

function normalizeLeafDivisionNames(leaves) {
  const generated = new Set();
  const filled = (leaves || []).map((leaf) => {
    if (String(leaf.division_name || '').trim()) return leaf;
    const next = { ...leaf, division_name: divisionTitleFromSpec(leaf) };
    generated.add(next);
    return next;
  });
  filled.forEach((leaf) => {
    if (!generated.has(leaf)) return;
    const base = String(leaf.division_name || '').trim();
    const clash = filled.some((other) => other !== leaf && String(other.division_name || '').trim() === base);
    if (!clash) return;
    const height = divisionHeightTitlePart(leaf);
    if (height) leaf.division_name = `${base} - ${height}`;
  });
  return filled;
}

export function fillMissingDescriptiveDivisionNames(leaves) {
  return normalizeLeafDivisionNames(leaves);
}

const SIMPLE_DIVISION_LABELS = {
  individual_patterns: 'Patterns',
  individual_sparring: 'Sparring',
  individual_special_technique: 'Special Technique',
  individual_power_test: 'Power Test',
  team_patterns: 'Team Patterns',
  team_sparring: 'Team Sparring',
  team_special_technique: 'Team Special Technique',
  team_power_test: 'Team Power Test',
  pre_arranged_sparring: 'Pre-Arranged Sparring'
};

function drawHasAthletes(entry) {
  if (Number(entry?.athlete_count || 0) > 0) return true;
  if (Array.isArray(entry?.athlete_indices) && entry.athlete_indices.length) return true;
  return Array.isArray(entry?.athletes) && entry.athletes.length > 0;
}

function namedDraws() {
  return (state.drawsState?.catalog || []).filter(drawHasAthletes);
}

function takeLeafByName(oldName, used) {
  const name = String(oldName || '').trim();
  const leaf = (state.leaves || []).find((item) => (
    !used.has(item) && String(item.division_name || '').trim() === name
  ));
  if (leaf) used.add(leaf);
  return leaf || null;
}

function setDrawDivisionName(entry, newName) {
  entry.division_name = newName;
  if (entry.json_data && typeof entry.json_data === 'object') {
    entry.json_data.division_name = newName;
  }
  entry.draw_dirty = true;
}

function applySpecToLeaf(leaf, spec) {
  if (!leaf || !spec) return;
  leaf.event_key = spec.event_key || leaf.event_key;
  leaf.gender = spec.gender;
  leaf.age_min = spec.age_min;
  leaf.age_max = spec.age_max;
  leaf.rank_min = spec.rank_min;
  leaf.rank_max = spec.rank_max;
  leaf.weight_class = spec.weight_class;
  leaf.weight_min = spec.weight_min;
  leaf.weight_max = spec.weight_max;
  leaf.height_class = spec.height_class;
  leaf.height_min = spec.height_min;
  leaf.height_max = spec.height_max;
}

export function applySimpleDrawNames() {
  const draws = namedDraws();
  if (!draws.length) return 0;
  const counters = {};
  const used = new Set();
  draws.forEach((entry) => {
    const eventKey = String(entry.event_key || '').trim();
    const label = SIMPLE_DIVISION_LABELS[eventKey] || 'Division';
    counters[eventKey] = (counters[eventKey] || 0) + 1;
    const oldName = entry.division_name;
    const newName = `${label} ${counters[eventKey]}`;
    const leaf = takeLeafByName(oldName, used);
    if (leaf) leaf.division_name = newName;
    setDrawDivisionName(entry, newName);
  });
  return draws.length;
}

function isTeamAthlete(athlete) {
  const first = String(athlete?.first_name || '').trim();
  const last = String(athlete?.last_name || '').trim();
  const team = String(athlete?.team || athlete?.club || athlete?.team_name_or_country || '').trim();
  if (/^\([^)]+\)$/.test(last) || last.includes(',')) return true;
  return Boolean(team && first && first.toLowerCase() === team.toLowerCase() && last.includes(','));
}

function rosterTokensFromAthlete(athlete) {
  let raw = String(athlete?.last_name || '').trim();
  const wrapped = /^\(([^)]+)\)$/.exec(raw);
  if (wrapped) raw = wrapped[1].trim();
  if (!raw) return [];
  return raw.split(',').map((part) => part.trim()).filter(Boolean);
}

function athleteAgeYears(athlete) {
  if (athlete?.age != null && Number.isFinite(Number(athlete.age))) return Number(athlete.age);
  return null;
}

function genderCode(value) {
  const text = String(value || '').trim().toUpperCase();
  if (text === 'F' || text === 'FEMALE') return 'F';
  if (text === 'M' || text === 'MALE') return 'M';
  return '';
}

function rosterCandidates(token, people, gender) {
  const last = String(token || '').trim().toLowerCase();
  let candidates = people.filter((person) => String(person?.last_name || '').trim().toLowerCase() === last);
  const want = genderCode(gender);
  if (want && candidates.length > 1) {
    const gendered = candidates.filter((person) => genderCode(person.gender) === want);
    if (gendered.length) candidates = gendered;
  }
  return candidates;
}

function resolveRosterMember(token, people, gender, roster, useTeammates) {
  let candidates = rosterCandidates(token, people, gender);
  if (candidates.length <= 1) return candidates;
  if (useTeammates) {
    const teammateAges = [];
    roster.forEach((other) => {
      if (other === token) return;
      const mates = resolveRosterMember(other, people, gender, roster, false);
      if (mates.length !== 1) return;
      const age = athleteAgeYears(mates[0]);
      if (age != null) teammateAges.push(age);
    });
    if (teammateAges.length) {
      const sorted = teammateAges.slice().sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      const scored = candidates
        .map((person) => ({ person, age: athleteAgeYears(person) }))
        .filter((row) => row.age != null);
      if (scored.length) {
        let best = Infinity;
        scored.forEach((row) => {
          best = Math.min(best, Math.abs(row.age - median));
        });
        const closest = scored.filter((row) => Math.abs(row.age - median) === best);
        if (closest.length === 1) return [closest[0].person];
      }
    }
  }
  return candidates;
}

function agesForAthleteDrawName(drawAthletes, allAthletes, gender) {
  const people = (Array.isArray(allAthletes) ? allAthletes : []).filter((athlete) => !isTeamAthlete(athlete));
  const ages = [];
  (drawAthletes || []).forEach((athlete) => {
    if (!isTeamAthlete(athlete)) {
      const age = athleteAgeYears(athlete);
      if (age != null) ages.push(age);
      return;
    }
    const roster = rosterTokensFromAthlete(athlete);
    const members = people.length ? people : [];
    roster.forEach((token) => {
      const matches = resolveRosterMember(token, members, gender, roster, true);
      matches.forEach((member) => {
        const age = athleteAgeYears(member);
        if (age != null) ages.push(age);
      });
    });
  });
  return ages;
}

export function applyAthleteDrawNames(allAthletes) {
  const draws = namedDraws();
  if (!draws.length) return 0;
  const used = new Set();
  let count = 0;
  draws.forEach((entry) => {
    const athletes = Array.isArray(entry.athletes) ? entry.athletes : [];
    if (!athletes.length) return;
    const spec = leafSpecFromAthletes(athletes, entry.event_key);
    const oldName = entry.division_name;
    const leaf = takeLeafByName(oldName, used);
    if (athletes.some(isTeamAthlete)) {
      const ages = agesForAthleteDrawName(athletes, allAthletes, leaf?.gender || spec.gender);
      spec.age_min = ages.length ? Math.min(...ages) : null;
      spec.age_max = ages.length ? Math.max(...ages) : null;
    }
    const titleSource = leaf || { event_key: entry.event_key };
    applySpecToLeaf(titleSource, spec);
    const newName = divisionTitleFromSpec(titleSource);
    if (leaf) leaf.division_name = newName;
    setDrawDivisionName(entry, newName);
    count += 1;
  });
  disambiguateDrawNamesByHeight(draws);
  return count;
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
  const bits = [athleteDisplayName(a), club]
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
  disambiguateDrawNamesByHeight(state.drawsState?.catalog || []);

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
