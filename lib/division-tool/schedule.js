/**
 * Schedule packing for PMA Score — original implementation by Performance Martial Arts,
 * evolved from the author's earlier division-tool prototypes.
 * Supports durations, pack order, scratch pad, age/rank sort metadata.
 */

const { RANK_ORDER } = require('./constants');

const SCHEDULE_FORMAT_VERSION = 5;
const SCHEDULE_SLOT_MINUTES = 5;
const SCHEDULE_MIN_GAP_MINUTES = 5;
const DEFAULT_RING_COUNT = 3;
const DEFAULT_MATCH_MINUTES = 3;
const DEFAULT_BUFFER_MINUTES = 0.5;
const DEFAULT_DAY = { name: 'Day 1', start_time: '08:00', end_time: '18:00' };
/** Latest clock time a day may auto-extend to before a new day is created. */
const MAX_DAY_END_MINUTES = 23 * 60 + 55;
const MAX_AUTO_DAYS = 31;
const AUTOFILL_LUNCH_MINUTES = 30;
const AUTOFILL_LUNCH_ID_PREFIX = 'brk_autofill_lunch_';

const RANK_INDEX = Object.fromEntries(
  RANK_ORDER.map((rank, idx) => [String(rank).toLowerCase(), idx])
);

function parseHhmm(text) {
  const match = String(text || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) return null;
  return hours * 60 + mins;
}

function formatHhmm(totalMinutes) {
  const m = Math.max(0, Math.floor(totalMinutes));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function dayWindowMinutes(day) {
  const start = parseHhmm(day?.start_time || '08:00');
  let end = parseHhmm(day?.end_time || '18:00');
  if (start == null || end == null) return 12 * 60;
  if (end <= start) end += 24 * 60;
  return Math.max(SCHEDULE_SLOT_MINUTES, end - start);
}

function snapMinutes(minutes) {
  let m = Math.max(0, Math.floor(minutes));
  const rem = m % SCHEDULE_SLOT_MINUTES;
  if (rem) m += SCHEDULE_SLOT_MINUTES - rem;
  return m;
}

function premierMatchCountFallback(n) {
  if (n < 6) return 0;
  const poolCount = n <= 12 ? 2 : n <= 24 ? 4 : 8;
  const base = Math.floor(n / poolCount);
  const rem = n % poolCount;
  const sizes = Array.from({ length: poolCount }, (_, i) => base + (i < rem ? 1 : 0));
  const poolRr = sizes.reduce((sum, p) => sum + (p >= 2 ? (p * (p - 1)) / 2 : 0), 0);
  const elim = { 2: 1, 4: 3, 8: 7 }[poolCount] || 0;
  return poolRr + elim;
}

function matchCount(entry) {
  const divisionType = String(entry.division_type || '').trim();
  const n = Number(entry.athlete_count || 0) || 0;
  const jsonData = entry.json_data;

  if (divisionType === 'List') return Math.max(0, n);

  if (jsonData && typeof jsonData === 'object') {
    if (divisionType === 'Single Elimination' || divisionType === 'Round Robin') {
      const fromJson = (jsonData.matches || []).length;
      if (fromJson > 0) return fromJson;
    } else if (divisionType === 'Premier League') {
      const poolMatches = (jsonData.pools || []).reduce(
        (sum, p) => sum + ((p.round_robin_matches || []).length),
        0
      );
      const elimMatches = (
        ((jsonData.elimination || {}).matches || jsonData.elimination_matches || [])
      ).length;
      const fromJson = poolMatches + elimMatches;
      if (fromJson > 0) return fromJson;
    }
  }

  if (n <= 0) return 0;
  if (divisionType === 'Single Elimination') return Math.max(0, n - 1);
  if (divisionType === 'Round Robin') return (n * (n - 1)) / 2;
  if (divisionType === 'Premier League') return premierMatchCountFallback(n);
  return Math.max(0, n);
}

function divisionDurationMinutes(entry, matchDurations, bufferDurations) {
  const id = String(entry.id || '').trim();
  const match = Number(matchDurations[id] || 0) || 0;
  const buffer = Number(bufferDurations[id] || 0) || 0;
  return (match + buffer) * matchCount(entry);
}

function displayDurationMinutes(entry, matchDurations, bufferDurations) {
  const raw = divisionDurationMinutes(entry, matchDurations, bufferDurations);
  if (raw <= 0) return 0;
  const slots = Math.ceil(raw / SCHEDULE_SLOT_MINUTES);
  return Math.max(SCHEDULE_SLOT_MINUTES, slots * SCHEDULE_SLOT_MINUTES);
}

function entryAthletes(entry) {
  return Array.isArray(entry?.athletes) ? entry.athletes : [];
}

function divisionHasBlackBelt(entry) {
  return entryAthletes(entry).some((a) => String(a.rank || '').toLowerCase().includes('dan'));
}

function beltCategory(entry) {
  return divisionHasBlackBelt(entry) ? 'black' : 'color';
}

function entryMinAge(entry) {
  const ages = entryAthletes(entry)
    .map((a) => (a.age != null ? Number(a.age) : null))
    .filter((a) => a != null && !Number.isNaN(a));
  if (!ages.length) return null;
  return Math.min(...ages);
}

function entryMaxAge(entry) {
  const ages = entryAthletes(entry)
    .map((a) => (a.age != null ? Number(a.age) : null))
    .filter((a) => a != null && !Number.isNaN(a));
  if (!ages.length) return null;
  return Math.max(...ages);
}

function entryMinRankIndex(entry) {
  const idxs = entryAthletes(entry)
    .map((a) => RANK_INDEX[String(a.rank || '').trim().toLowerCase()])
    .filter((idx) => idx != null);
  if (!idxs.length) return null;
  return Math.min(...idxs);
}

function entryMatchesAgeFilter(entry, ageMin, ageMax) {
  const min = ageMin == null || ageMin === '' ? null : Number(ageMin);
  const max = ageMax == null || ageMax === '' ? null : Number(ageMax);
  if ((min == null || Number.isNaN(min)) && (max == null || Number.isNaN(max))) return true;
  const athletes = entryAthletes(entry);
  if (!athletes.length) return false;
  return athletes.some((a) => {
    const age = a.age != null ? Number(a.age) : null;
    if (age == null || Number.isNaN(age)) return false;
    if (min != null && !Number.isNaN(min) && age < min) return false;
    if (max != null && !Number.isNaN(max) && age > max) return false;
    return true;
  });
}

function filterCatalog(entries, {
  belt = 'all',
  ageMin = null,
  ageMax = null,
  hideTimed = false,
  matchDurations = {},
  bufferDurations = {}
} = {}) {
  return (entries || []).filter((entry) => {
    if (belt === 'color' && beltCategory(entry) !== 'color') return false;
    if (belt === 'black' && beltCategory(entry) !== 'black') return false;
    if (!entryMatchesAgeFilter(entry, ageMin, ageMax)) return false;
    if (hideTimed && displayDurationMinutes(entry, matchDurations, bufferDurations) > 0) return false;
    return true;
  });
}

function sortCatalog(entries, mode = 'catalog') {
  const list = [...(entries || [])];
  if (mode === 'age' || mode === 'age_rank') {
    list.sort((a, b) => {
      const aa = entryMinAge(a);
      const ba = entryMinAge(b);
      if (aa == null && ba == null) return 0;
      if (aa == null) return 1;
      if (ba == null) return -1;
      if (aa !== ba) return aa - ba;
      if (mode === 'age_rank') {
        const ar = entryMinRankIndex(a);
        const br = entryMinRankIndex(b);
        if (ar == null && br == null) {
          return String(a.division_name || '').localeCompare(String(b.division_name || ''));
        }
        if (ar == null) return 1;
        if (br == null) return -1;
        if (ar !== br) return ar - br;
      }
      return String(a.division_name || '').localeCompare(String(b.division_name || ''));
    });
  } else if (mode === 'rank' || mode === 'rank_age') {
    list.sort((a, b) => {
      const ar = entryMinRankIndex(a);
      const br = entryMinRankIndex(b);
      if (ar == null && br == null) return 0;
      if (ar == null) return 1;
      if (br == null) return -1;
      if (ar !== br) return ar - br;
      if (mode === 'rank_age') {
        const aa = entryMinAge(a);
        const ba = entryMinAge(b);
        if (aa == null && ba == null) {
          return String(a.division_name || '').localeCompare(String(b.division_name || ''));
        }
        if (aa == null) return 1;
        if (ba == null) return -1;
        if (aa !== ba) return aa - ba;
      }
      return String(a.division_name || '').localeCompare(String(b.division_name || ''));
    });
  } else if (mode === 'name') {
    list.sort((a, b) => String(a.division_name || '').localeCompare(String(b.division_name || '')));
  }
  return list;
}

function enrichCatalogFromGroupings(catalog, groupingsState) {
  const byId = {};
  (groupingsState?.catalog || []).forEach((entry) => {
    byId[String(entry.id)] = entry;
  });
  return (catalog || []).map((entry) => {
    const source = byId[String(entry.id)];
    if (!source) return entry;
    const athletes = Array.isArray(source.athletes) ? JSON.parse(JSON.stringify(source.athletes)) : [];
    return {
      ...entry,
      athletes,
      event_key: entry.event_key || source.event_key || '',
      age_min: source.age_min != null ? source.age_min : entry.age_min,
      age_max: source.age_max != null ? source.age_max : entry.age_max,
      rank_min: source.rank_min || entry.rank_min || '',
      rank_max: source.rank_max || entry.rank_max || ''
    };
  });
}

function ensurePackOrder(state) {
  const catalogIds = (state.catalog || []).map((e) => String(e.id));
  const existing = Array.isArray(state.pack_order) ? state.pack_order.map(String) : [];
  const kept = existing.filter((id) => catalogIds.includes(id));
  const missing = catalogIds.filter((id) => !kept.includes(id));
  return { ...state, pack_order: [...kept, ...missing] };
}

function occupiedIntervals(state, dayIndex, excludeId = null) {
  const intervals = [];
  const ringCount = state.ring_count || DEFAULT_RING_COUNT;
  Object.entries(state.placements || {}).forEach(([divisionId, placement]) => {
    if (excludeId && divisionId === excludeId) return;
    const pDay = Number(placement.day_index || 0);
    const ring = Number(placement.ring_index || 0);
    const start = Number(placement.start_offset_minutes || 0);
    if (pDay !== dayIndex || ring < 0 || ring >= ringCount) return;
    const entry = (state.catalog || []).find((e) => String(e.id) === divisionId);
    if (!entry) return;
    const duration = displayDurationMinutes(entry, state.match_durations, state.buffer_durations);
    if (duration <= 0) return;
    intervals.push({ ring, start, end: start + duration, id: divisionId });
  });
  Object.entries(state.breaks || {}).forEach(([breakId, block]) => {
    if (excludeId && breakId === excludeId) return;
    if ((state.scratch_ids || []).map(String).includes(String(breakId))) return;
    const pDay = Number(block.day_index || 0);
    if (pDay !== dayIndex) return;
    const allRings = Boolean(block.all_rings);
    const ring = allRings ? 0 : Number(block.ring_index || 0);
    const span = allRings
      ? Math.max(1, ringCount)
      : Math.max(1, Number(block.ring_span || 1));
    const start = Number(block.start_offset_minutes || 0);
    const duration = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(Number(block.duration_minutes || 0)));
    for (let r = ring; r < Math.min(ringCount, ring + span); r += 1) {
      intervals.push({ ring: r, start, end: start + duration, id: breakId });
    }
  });
  return intervals;
}

function slotFits(state, { dayIndex, ringIndex, startOffset, duration, ringSpan = 1, excludeId = null }) {
  const ringCount = state.ring_count || DEFAULT_RING_COUNT;
  const span = Math.max(1, ringSpan);
  if (ringIndex < 0 || ringIndex + span > ringCount) return false;
  const window = dayWindowMinutes((state.days || [])[dayIndex]);
  if (startOffset < 0 || startOffset + duration > window) return false;
  const intervals = occupiedIntervals(state, dayIndex, excludeId);
  const gap = SCHEDULE_MIN_GAP_MINUTES;
  for (let r = ringIndex; r < ringIndex + span; r += 1) {
    for (const iv of intervals) {
      if (iv.ring !== r) continue;
      if (startOffset < iv.end + gap && startOffset + duration + gap > iv.start) return false;
    }
  }
  return true;
}

function earliestOnRing(state, dayIndex, ringIndex, duration, ringSpan = 1, excludeId = null) {
  const window = dayWindowMinutes((state.days || [])[dayIndex]);
  let start = 0;
  while (start + duration <= window) {
    if (slotFits(state, {
      dayIndex,
      ringIndex,
      startOffset: start,
      duration,
      ringSpan,
      excludeId
    })) {
      return start;
    }
    start += SCHEDULE_SLOT_MINUTES;
  }
  return null;
}

function findPackSlot(state, entry, { startDayIndex = 0, endDayIndex = null, preferredRing = null } = {}) {
  const duration = displayDurationMinutes(entry, state.match_durations, state.buffer_durations);
  if (duration <= 0) return null;
  const ringCount = Math.max(1, state.ring_count || DEFAULT_RING_COUNT);
  const firstRing = (preferredRing != null ? preferredRing : state.pack_next_ring || 0) % ringCount;
  const days = state.days || [DEFAULT_DAY];
  const lastDay = endDayIndex == null
    ? days.length - 1
    : Math.min(endDayIndex, days.length - 1);
  for (let dayIndex = startDayIndex; dayIndex <= lastDay; dayIndex += 1) {
    for (let step = 0; step < ringCount; step += 1) {
      const ringIndex = (firstRing + step) % ringCount;
      const start = earliestOnRing(state, dayIndex, ringIndex, duration);
      if (start != null) return { dayIndex, ringIndex, startOffset: start };
    }
  }
  return null;
}

/** Extend a day's end_time toward end-of-day. Returns false when already at max. */
function tryExtendDayEnd(day, minutesNeeded) {
  if (!day || typeof day !== 'object') return false;
  const start = parseHhmm(day.start_time || DEFAULT_DAY.start_time) ?? 8 * 60;
  let end = parseHhmm(day.end_time || DEFAULT_DAY.end_time) ?? 18 * 60;
  if (end <= start) end += 24 * 60;
  if (end >= MAX_DAY_END_MINUTES) return false;
  const bump = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(minutesNeeded || SCHEDULE_SLOT_MINUTES));
  const nextEnd = Math.min(MAX_DAY_END_MINUTES, end + bump);
  if (nextEnd <= end) return false;
  day.end_time = formatHhmm(nextEnd);
  return true;
}

/**
 * Find a slot, growing the schedule as needed:
 * 1) extend the current day's length (up to 23:55)
 * 2) if that day is fully extended, add another day and repeat
 */
function findPackSlotExpanding(state, entry, packOpts = {}, options = {}) {
  const allowNewDays = options.allowNewDays !== false;
  const maxAutoDays = Math.max(1, Number(options.maxAutoDays) || MAX_AUTO_DAYS);
  const duration = displayDurationMinutes(entry, state.match_durations, state.buffer_durations);
  if (duration <= 0) return null;

  if (!Array.isArray(state.days) || !state.days.length) {
    state.days = [{ ...DEFAULT_DAY }];
  }

  for (let attempt = 0; attempt < 500; attempt += 1) {
    const slot = findPackSlot(state, entry, packOpts);
    if (slot) return slot;

    const days = state.days;
    const rangeStart = Math.max(0, Number(packOpts.startDayIndex) || 0);
    const rangeEnd = packOpts.endDayIndex == null
      ? days.length - 1
      : Math.min(Number(packOpts.endDayIndex), days.length - 1);
    const targetDay = days[Math.max(rangeStart, rangeEnd)];
    const need = duration + SCHEDULE_MIN_GAP_MINUTES;

    if (targetDay && tryExtendDayEnd(targetDay, need)) {
      continue;
    }

    if (!allowNewDays || days.length >= maxAutoDays) {
      return null;
    }

    days.push({
      name: `Day ${days.length + 1}`,
      start_time: DEFAULT_DAY.start_time,
      end_time: DEFAULT_DAY.end_time
    });
  }

  return null;
}

function applyDefaultDurations(state) {
  const matchDurations = { ...(state.match_durations || {}) };
  const bufferDurations = { ...(state.buffer_durations || {}) };
  (state.catalog || []).forEach((entry) => {
    const id = String(entry.id || '').trim();
    if (!id) return;
    if (!(id in matchDurations) || !Number(matchDurations[id])) {
      matchDurations[id] = DEFAULT_MATCH_MINUTES;
    }
    if (!(id in bufferDurations)) {
      bufferDurations[id] = DEFAULT_BUFFER_MINUTES;
    }
  });
  return { ...state, match_durations: matchDurations, buffer_durations: bufferDurations };
}

function setDurationsForIds(state, divisionIds, { matchMinutes = null, bufferMinutes = null } = {}) {
  const next = JSON.parse(JSON.stringify(state));
  next.match_durations = next.match_durations || {};
  next.buffer_durations = next.buffer_durations || {};
  divisionIds.forEach((rawId) => {
    const id = String(rawId || '').trim();
    if (!id) return;
    if (matchMinutes != null && matchMinutes !== '') {
      next.match_durations[id] = Math.max(0, Number(matchMinutes) || 0);
    }
    if (bufferMinutes != null && bufferMinutes !== '') {
      next.buffer_durations[id] = Math.max(0, Number(bufferMinutes) || 0);
    }
  });
  return next;
}

function placeDivisionIds(state, divisionIds, {
  replaceExisting = true,
  startDayIndex = 0,
  dayOnly = false,
  expandDays = false
} = {}) {
  const next = ensurePackOrder(JSON.parse(JSON.stringify(state)));
  next.placements = next.placements || {};
  if (!Array.isArray(next.days) || !next.days.length) {
    next.days = [{ ...DEFAULT_DAY }];
  }
  const ringCount = Math.max(1, next.ring_count || DEFAULT_RING_COUNT);
  const dayStart = Math.max(0, Math.min(Number(startDayIndex) || 0, next.days.length - 1));
  const dayEnd = dayOnly ? dayStart : null;
  let placed = 0;
  let skipped = 0;

  if (replaceExisting) {
    divisionIds.forEach((id) => {
      delete next.placements[String(id).trim()];
    });
    next.pack_next_ring = 0;
  }

  divisionIds.forEach((rawId) => {
    const divisionId = String(rawId || '').trim();
    if (!divisionId) return;
    const entry = (next.catalog || []).find((e) => String(e.id) === divisionId);
    if (!entry) {
      skipped += 1;
      return;
    }

    // Ensure durations exist so every athlete division can be timed on the board.
    next.match_durations = next.match_durations || {};
    next.buffer_durations = next.buffer_durations || {};
    if (!(divisionId in next.match_durations) || !Number(next.match_durations[divisionId])) {
      next.match_durations[divisionId] = DEFAULT_MATCH_MINUTES;
    }
    if (!(divisionId in next.buffer_durations)) {
      next.buffer_durations[divisionId] = DEFAULT_BUFFER_MINUTES;
    }

    if (displayDurationMinutes(entry, next.match_durations, next.buffer_durations) <= 0) {
      if (!Array.isArray(next.scratch_ids)) next.scratch_ids = [];
      if (!next.scratch_ids.includes(divisionId)) next.scratch_ids.push(divisionId);
      skipped += 1;
      return;
    }
    if (!replaceExisting && next.placements[divisionId]) {
      skipped += 1;
      return;
    }
    next.scratch_ids = (next.scratch_ids || []).filter((d) => d !== divisionId);
    const preferred = (next.pack_next_ring || 0) % ringCount;
    const packOpts = {
      startDayIndex: dayStart,
      endDayIndex: dayEnd,
      preferredRing: preferred
    };

    let slot = expandDays
      ? findPackSlotExpanding(next, entry, packOpts, {
        allowNewDays: !dayOnly,
        maxAutoDays: MAX_AUTO_DAYS
      })
      : findPackSlot(next, entry, packOpts);

    if (!slot) {
      if (!Array.isArray(next.scratch_ids)) next.scratch_ids = [];
      if (!next.scratch_ids.includes(divisionId)) next.scratch_ids.push(divisionId);
      skipped += 1;
      return;
    }
    next.placements[divisionId] = {
      day_index: slot.dayIndex,
      ring_index: slot.ringIndex,
      start_offset_minutes: slot.startOffset
    };
    next.pack_next_ring = (slot.ringIndex + 1) % ringCount;
    placed += 1;
  });

  return { state: next, placed, skipped };
}

const AGE_WAVE = {
  '5-7': 0,
  '8-9': 1,
  '10-11': 2,
  '12-14': 3,
  '0-14': 4,
  '0-17': 4,
  '15-17': 5,
  '10-17': 5,
  '18-34': 6,
  '18-45': 6,
  '18-35': 6,
  '18+': 6,
  '35+': 7,
  '36-45': 7
};

function scheduleAgeBand(name) {
  const s = String(name || '');
  const range = s.match(/(\d+)\s*To\s*(\d+)/i);
  if (range) return `${Number(range[1])}-${Number(range[2])}`;
  const plus = s.match(/(\d+)\+/);
  if (plus) return `${Number(plus[1])}+`;
  return '99';
}

function scheduleEntryIsBlackBelt(entry) {
  const athletes = entryAthletes(entry);
  if (athletes.some((a) => {
    const rank = String(a.rank || '').toLowerCase();
    return rank.includes('dan') || /black\s*belt/.test(rank);
  })) return true;
  const label = `${entry?.division_name || ''} ${entry?.id || ''} ${entry?.rank_min || ''} ${entry?.rank_max || ''}`.toLowerCase();
  return /\bdan\b/.test(label) || /black\s*belt/.test(label);
}

function scheduleWaveKey(name, isBb) {
  const band = scheduleAgeBand(name);
  const base = AGE_WAVE[band] != null ? AGE_WAVE[band] : 50;
  if (isBb && (band === '0-14' || band === '0-17')) return 4;
  if (isBb && (band === '15-17' || band === '10-17')) return 5;
  if (isBb && (String(band).startsWith('18') || band === '35+' || band === '36-45')) return 8;
  return base;
}

function scheduleGenderKey(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('female')) return 0;
  if (s.includes('mixed')) return 1;
  if (s.includes('male')) return 2;
  return 3;
}

function scheduleRankFloor(name) {
  const s = String(name || '').toLowerCase();
  let best = 99;
  Object.entries(RANK_INDEX).forEach(([rank, idx]) => {
    if (s.includes(rank)) best = Math.min(best, idx);
  });
  if (/black\s*belt/.test(s)) best = Math.min(best, RANK_INDEX['1st dan'] ?? 11);
  return best;
}

function scheduleAthleteIdSet(entry) {
  const ids = new Set();
  (Array.isArray(entry?.athlete_indices) ? entry.athlete_indices : []).forEach((x) => {
    const n = Number(x);
    if (Number.isFinite(n)) ids.add(n);
  });
  if (ids.size) return ids;
  (entryAthletes(entry)).forEach((a) => {
    const name = String(a.name || '').trim().toLowerCase();
    if (name) ids.add(name);
  });
  return ids;
}

function overlapSize(a, b) {
  let n = 0;
  a.forEach((id) => {
    if (b.has(id)) n += 1;
  });
  return n;
}

function buildScheduleMetas(state) {
  return (state.catalog || []).map((entry) => {
    const id = String(entry.id || '').trim();
    const name = String(entry.division_name || id);
    const eventKey = String(entry.event_key || '').trim();
    const isBb = scheduleEntryIsBlackBelt(entry);
    const duration = displayDurationMinutes(entry, state.match_durations, state.buffer_durations);
    return {
      id,
      entry,
      name,
      eventKey,
      ids: scheduleAthleteIdSet(entry),
      isBb,
      wave: scheduleWaveKey(name, isBb),
      rankFloor: scheduleRankFloor(name),
      gender: scheduleGenderKey(name),
      duration: duration > 0 ? duration : SCHEDULE_SLOT_MINUTES,
      isPatterns: eventKey.includes('pattern'),
      isSparring: eventKey.includes('sparring')
    };
  }).filter((m) => m.id && Number(m.entry.athlete_count || 0) > 0);
}

function waveSortKey(a, b) {
  return (
    a.wave - b.wave
    || a.rankFloor - b.rankFloor
    || a.gender - b.gender
    || a.name.localeCompare(b.name)
  );
}

/**
 * Shared constrained packer:
 * - all patterns (then other non-sparring) before sparring
 * - no same-athlete time overlap (athlete free-at + gap)
 * - sparring never starts until those athletes finish patterns
 *
 * orderMode:
 * - wave: youngest / novice first (finish-early athlete flow)
 * - peak: longest patterns first, then place each division at the globally
 *   earliest feasible ring slot (minimize makespan)
 *
 * preferSameRing: bias sparring onto the patterns ring with most overlap
 */
function placeConstrainedSchedule(state, {
  replaceExisting = true,
  expandDays = true,
  orderMode = 'wave',
  preferSameRing = true,
  maxAutoDays = MAX_AUTO_DAYS
} = {}) {
  let next = ensurePackOrder(JSON.parse(JSON.stringify(state)));
  next.placements = next.placements || {};
  if (!Array.isArray(next.days) || !next.days.length) {
    next.days = [{ ...DEFAULT_DAY }];
  }
  next = applyDefaultDurations(next);
  const ringCount = Math.max(1, next.ring_count || DEFAULT_RING_COUNT);
  const metas = buildScheduleMetas(next);
  const peak = orderMode === 'peak';

  let patterns = metas.filter((m) => m.isPatterns);
  let sparring = metas.filter((m) => m.isSparring);
  let other = metas.filter((m) => !m.isPatterns && !m.isSparring);

  if (peak) {
    patterns = [...patterns].sort((a, b) => (
      b.duration - a.duration
      || waveSortKey(a, b)
    ));
    other = [...other].sort((a, b) => (
      b.duration - a.duration
      || waveSortKey(a, b)
    ));
    sparring = [...sparring].sort((a, b) => (
      b.duration - a.duration
      || waveSortKey(a, b)
    ));
  } else {
    patterns = [...patterns].sort(waveSortKey);
    sparring = [...sparring].sort(waveSortKey);
    other = [...other].sort(waveSortKey);
  }

  if (replaceExisting) {
    next.placements = {};
    next.scratch_ids = [];
    removeAutofillLunchBreaks(next);
  }

  const autoDayLimit = Math.max(1, Number(maxAutoDays) || MAX_AUTO_DAYS);
  // Per-day ring cursors so packing can spill onto Day 2, Day 3, …
  const ringEndByDay = (next.days || []).map(() => Array.from({ length: ringCount }, () => 0));
  if (!ringEndByDay.length) {
    ringEndByDay.push(Array.from({ length: ringCount }, () => 0));
  }
  // Athlete readiness: { dayIndex, offset } within that day's window.
  const athleteFreeAt = new Map();
  const athletePatternRing = new Map();
  const athletePatternEnd = new Map();
  const placedBlocks = [];
  const packOrder = [];
  let placed = 0;
  let skipped = 0;
  const ABS_DAY = 100000;

  function ensureDaySlots(dayIndex) {
    while (next.days.length <= dayIndex) {
      if (!expandDays || next.days.length >= autoDayLimit) return false;
      next.days.push({
        name: `Day ${next.days.length + 1}`,
        start_time: DEFAULT_DAY.start_time,
        end_time: DEFAULT_DAY.end_time
      });
    }
    while (ringEndByDay.length <= dayIndex) {
      ringEndByDay.push(Array.from({ length: ringCount }, () => 0));
    }
    return true;
  }

  function readinessAbs(ids) {
    let t = 0;
    ids.forEach((id) => {
      const free = athleteFreeAt.get(id);
      if (!free) return;
      t = Math.max(t, free.dayIndex * ABS_DAY + free.offset);
    });
    return t;
  }

  function notBeforeOnDay(ids, dayIndex) {
    let t = 0;
    ids.forEach((id) => {
      const free = athleteFreeAt.get(id);
      if (!free) return;
      if (free.dayIndex < dayIndex) return;
      if (free.dayIndex > dayIndex) {
        t = Math.max(t, ABS_DAY);
        return;
      }
      t = Math.max(t, free.offset);
    });
    return t;
  }

  function patternsDoneOnDay(ids, dayIndex) {
    let t = 0;
    let any = false;
    ids.forEach((id) => {
      const pe = athletePatternEnd.get(id);
      if (!pe) return;
      any = true;
      if (pe.dayIndex < dayIndex) return;
      if (pe.dayIndex > dayIndex) {
        t = Math.max(t, ABS_DAY);
        return;
      }
      t = Math.max(t, pe.offset);
    });
    return any ? t : 0;
  }

  function preferredRingFor(meta, dayIndex) {
    const ringEnd = ringEndByDay[dayIndex] || Array.from({ length: ringCount }, () => 0);
    if (!preferSameRing) {
      let earliest = 0;
      for (let r = 1; r < ringCount; r += 1) {
        if (ringEnd[r] < ringEnd[earliest]) earliest = r;
      }
      return earliest;
    }
    if (meta.isSparring) {
      let best = null;
      let bestOv = -1;
      placedBlocks.forEach((block) => {
        if (!block.meta.isPatterns) return;
        const ov = overlapSize(meta.ids, block.meta.ids);
        if (ov > bestOv) {
          bestOv = ov;
          best = block.ring;
        }
      });
      if (best != null && bestOv > 0) return best;
    }
    const votes = new Map();
    meta.ids.forEach((id) => {
      if (!athletePatternRing.has(id)) return;
      const ring = athletePatternRing.get(id);
      votes.set(ring, (votes.get(ring) || 0) + 1);
    });
    let bestRing = null;
    let bestVotes = -1;
    votes.forEach((count, ring) => {
      if (count > bestVotes || (count === bestVotes && ring < bestRing)) {
        bestVotes = count;
        bestRing = ring;
      }
    });
    if (bestRing != null) return bestRing;
    let earliest = 0;
    for (let r = 1; r < ringCount; r += 1) {
      if (ringEnd[r] < ringEnd[earliest]) earliest = r;
    }
    return earliest;
  }

  function ringOrder(preferred, dayIndex) {
    const ringEnd = ringEndByDay[dayIndex] || Array.from({ length: ringCount }, () => 0);
    if (!preferSameRing || peak) {
      return [...Array(ringCount).keys()].sort((a, b) => ringEnd[a] - ringEnd[b] || a - b);
    }
    const order = [];
    if (preferred != null && preferred >= 0 && preferred < ringCount) order.push(preferred);
    const rest = [];
    for (let r = 0; r < ringCount; r += 1) {
      if (r === preferred) continue;
      rest.push(r);
    }
    rest.sort((a, b) => ringEnd[a] - ringEnd[b] || a - b);
    return order.concat(rest);
  }

  function conflictsAthletes(meta, dayIndex, ring, start, end) {
    for (let i = 0; i < placedBlocks.length; i += 1) {
      const block = placedBlocks[i];
      if (block.dayIndex !== dayIndex) continue;
      if (block.end + SCHEDULE_MIN_GAP_MINUTES <= start) continue;
      if (end + SCHEDULE_MIN_GAP_MINUTES <= block.start) continue;
      if (overlapSize(meta.ids, block.meta.ids) > 0) return true;
    }
    for (let i = 0; i < placedBlocks.length; i += 1) {
      const block = placedBlocks[i];
      if (block.dayIndex !== dayIndex || block.ring !== ring) continue;
      if (start < block.end + SCHEDULE_MIN_GAP_MINUTES
        && end + SCHEDULE_MIN_GAP_MINUTES > block.start) {
        return true;
      }
    }
    return false;
  }

  function commitPlacement(meta, dayIndex, ring, start) {
    const end = start + meta.duration;
    next.placements[meta.id] = {
      day_index: dayIndex,
      ring_index: ring,
      start_offset_minutes: start
    };
    next.scratch_ids = (next.scratch_ids || []).filter((d) => d !== meta.id);
    packOrder.push(meta.id);
    placedBlocks.push({ meta, dayIndex, ring, start, end });
    const ringEnd = ringEndByDay[dayIndex];
    ringEnd[ring] = Math.max(ringEnd[ring], end + SCHEDULE_MIN_GAP_MINUTES);
    meta.ids.forEach((id) => {
      const freeAt = end + SCHEDULE_MIN_GAP_MINUTES;
      const prev = athleteFreeAt.get(id);
      if (
        !prev
        || dayIndex > prev.dayIndex
        || (dayIndex === prev.dayIndex && freeAt > prev.offset)
      ) {
        athleteFreeAt.set(id, { dayIndex, offset: freeAt });
      }
      if (meta.isPatterns) {
        if (!athletePatternRing.has(id)) athletePatternRing.set(id, ring);
        const prevPat = athletePatternEnd.get(id);
        if (
          !prevPat
          || dayIndex > prevPat.dayIndex
          || (dayIndex === prevPat.dayIndex && freeAt > prevPat.offset)
        ) {
          athletePatternEnd.set(id, { dayIndex, offset: freeAt });
        }
      }
    });
    placed += 1;
  }

  function maxUsableDayWindow(day) {
    const start = parseHhmm(day?.start_time || DEFAULT_DAY.start_time) ?? 8 * 60;
    return Math.max(0, MAX_DAY_END_MINUTES - start);
  }

  function placeOne(meta) {
    const dayLimit = expandDays
      ? autoDayLimit
      : Math.max(1, next.days.length);

    // A division longer than the longest possible day cannot be placed by
    // spilling days — avoid creating dozens of empty calendar days.
    const seedDay = next.days[0] || DEFAULT_DAY;
    if (meta.duration > maxUsableDayWindow(seedDay)) {
      if (!Array.isArray(next.scratch_ids)) next.scratch_ids = [];
      if (!next.scratch_ids.includes(meta.id)) next.scratch_ids.push(meta.id);
      skipped += 1;
      return false;
    }

    for (let dayIndex = 0; dayIndex < dayLimit; dayIndex += 1) {
      if (!ensureDaySlots(dayIndex)) break;
      const day = next.days[dayIndex];
      const ringEnd = ringEndByDay[dayIndex];

      for (let attempt = 0; attempt < 500; attempt += 1) {
        let notBefore = notBeforeOnDay(meta.ids, dayIndex);
        if (meta.isSparring) {
          notBefore = Math.max(notBefore, patternsDoneOnDay(meta.ids, dayIndex));
        }
        // Athlete still busy on a later day — try the next calendar day.
        if (notBefore >= ABS_DAY) break;

        const window = dayWindowMinutes(day);
        const preferred = preferredRingFor(meta, dayIndex);
        let best = null;
        ringOrder(preferred, dayIndex).forEach((ring) => {
          let start = Math.max(ringEnd[ring], notBefore);
          while (start + meta.duration <= window) {
            const end = start + meta.duration;
            if (!conflictsAthletes(meta, dayIndex, ring, start, end)) {
              if (
                !best
                || start < best.start
                || (start === best.start && preferSameRing && ring === preferred && best.ring !== preferred)
                || (start === best.start && ring < best.ring && !(preferSameRing && best.ring === preferred))
              ) {
                best = { ring, start };
              }
              break;
            }
            start += SCHEDULE_SLOT_MINUTES;
          }
        });
        if (best) {
          commitPlacement(meta, dayIndex, best.ring, best.start);
          return true;
        }
        if (!expandDays) break;
        const need = notBefore + meta.duration + SCHEDULE_SLOT_MINUTES - window;
        if (!tryExtendDayEnd(day, Math.max(SCHEDULE_SLOT_MINUTES, need))) break;
      }
      // Day is full (even after extending) — continue onto the next day.
      if (!expandDays) break;
    }

    if (!Array.isArray(next.scratch_ids)) next.scratch_ids = [];
    if (!next.scratch_ids.includes(meta.id)) next.scratch_ids.push(meta.id);
    skipped += 1;
    return false;
  }

  // Patterns and other non-sparring first so sparring can never precede patterns.
  patterns.forEach((p) => placeOne(p));
  other.forEach((o) => placeOne(o));

  const sparringOrdered = [...sparring].sort((a, b) => (
    readinessAbs(a.ids) - readinessAbs(b.ids)
    || (peak ? (b.duration - a.duration) : 0)
    || waveSortKey(a, b)
  ));
  sparringOrdered.forEach((s) => placeOne(s));

  next.pack_order = packOrder.length
    ? [...packOrder, ...(next.pack_order || []).filter((id) => !packOrder.includes(String(id)))]
    : next.pack_order;
  next.pack_next_ring = 0;
  return { state: next, placed, skipped };
}

function placePatternsThenSparring(state, options = {}) {
  return placeConstrainedSchedule(state, {
    ...options,
    orderMode: 'wave',
    preferSameRing: true
  });
}

/** Minimize makespan: earliest feasible slot per division, patterns before sparring, no lunch. */
function placePeakEarliest(state, options = {}) {
  return placeConstrainedSchedule(state, {
    ...options,
    orderMode: 'peak',
    preferSameRing: false
  });
}

function buildCatalogFromDraws(drawsState, groupingsState = null) {
  let catalog = (drawsState?.catalog || [])
    .filter((e) => Number(e.athlete_count || 0) > 0)
    .map((e) => JSON.parse(JSON.stringify(e)));
  if (groupingsState) {
    catalog = enrichCatalogFromGroupings(catalog, groupingsState);
  }
  return catalog;
}

function createEmptyScheduleState(catalog, ringCount = DEFAULT_RING_COUNT) {
  let state = {
    format_version: SCHEDULE_FORMAT_VERSION,
    match_durations: {},
    buffer_durations: {},
    placements: {},
    breaks: {},
    scratch_ids: [],
    pack_order: catalog.map((e) => String(e.id)),
    pack_next_ring: 0,
    color_code: false,
    days: [{ ...DEFAULT_DAY }],
    active_day_index: 0,
    ring_count: Math.max(1, Math.min(32, Number(ringCount) || DEFAULT_RING_COUNT)),
    catalog
  };
  state = applyDefaultDurations(state);
  return ensurePackOrder(state);
}

function createScheduleFromDraws(drawsState, options = {}) {
  const catalog = buildCatalogFromDraws(drawsState, options.groupingsState || null);
  let state = createEmptyScheduleState(catalog, options.ringCount);
  if (options.days) state.days = options.days;
  if (options.autoPlace === false) {
    return { state, placed: 0, skipped: 0 };
  }
  const ids = state.pack_order || catalog.map((e) => String(e.id));
  const packed = placeDivisionIds(state, ids, { replaceExisting: true, expandDays: true });
  return {
    state: packed.state,
    placed: packed.placed,
    skipped: packed.skipped
  };
}

/**
 * Create or update the single event schedule from current draws.
 * - create / no existing: full auto-pack
 * - update: keep days/rings/times/placements/scratch; refresh catalog; pack only new unplaced ids
 */
function syncScheduleFromDraws(existingState, drawsState, options = {}) {
  const mode = options.mode || (existingState ? 'update' : 'create');
  if (mode === 'create' || !existingState || typeof existingState !== 'object') {
    return createScheduleFromDraws(drawsState, {
      groupingsState: options.groupingsState || null,
      ringCount: options.ringCount,
      autoPlace: options.autoPlace !== false
    });
  }

  const catalog = buildCatalogFromDraws(drawsState, options.groupingsState || null);
  const catalogIds = new Set(catalog.map((e) => String(e.id)));
  let next = JSON.parse(JSON.stringify(existingState));
  next.catalog = catalog;
  next.format_version = SCHEDULE_FORMAT_VERSION;
  next.placements = next.placements || {};
  next.breaks = next.breaks || {};
  next.scratch_ids = Array.isArray(next.scratch_ids) ? next.scratch_ids : [];
  next.match_durations = next.match_durations || {};
  next.buffer_durations = next.buffer_durations || {};

  const placementBelongsToCatalog = (id) => {
    const text = String(id);
    if (catalogIds.has(text)) return true;
    const sep = text.indexOf('::');
    return sep > 0 && catalogIds.has(text.slice(0, sep));
  };
  Object.keys(next.placements).forEach((id) => {
    if (!placementBelongsToCatalog(id)) delete next.placements[id];
  });
  next.scratch_ids = next.scratch_ids.filter((id) => placementBelongsToCatalog(id));
  Object.keys(next.match_durations).forEach((id) => {
    if (!catalogIds.has(String(id))) delete next.match_durations[id];
  });
  Object.keys(next.buffer_durations).forEach((id) => {
    if (!catalogIds.has(String(id))) delete next.buffer_durations[id];
  });

  next = applyDefaultDurations(next);
  next = ensurePackOrder(next);
  next = clampScheduleToBounds(next);

  const scratchSet = new Set((next.scratch_ids || []).map(String));
  const toPack = (next.pack_order || catalog.map((e) => String(e.id))).filter((id) => {
    if (!catalogIds.has(String(id))) return false;
    if (next.placements[String(id)]) return false;
    if (scratchSet.has(String(id))) return false;
    return true;
  });

  if (!toPack.length) {
    return { state: next, placed: 0, skipped: 0 };
  }
  const packed = placeDivisionIds(next, toPack, { replaceExisting: false, expandDays: true });
  return {
    state: packed.state,
    placed: packed.placed,
    skipped: packed.skipped
  };
}

/** Drop or clamp placements/breaks that fall outside current days/rings. */
function clampScheduleToBounds(state) {
  const next = JSON.parse(JSON.stringify(state || {}));
  const ringCount = Math.max(1, Math.min(32, Number(next.ring_count) || DEFAULT_RING_COUNT));
  next.ring_count = ringCount;
  if (!Array.isArray(next.days) || !next.days.length) {
    next.days = [{ ...DEFAULT_DAY }];
  }
  const dayCount = next.days.length;
  next.active_day_index = Math.max(0, Math.min(Number(next.active_day_index) || 0, dayCount - 1));
  next.placements = next.placements || {};
  next.breaks = next.breaks || {};
  next.scratch_ids = Array.isArray(next.scratch_ids) ? next.scratch_ids.map(String) : [];

  Object.entries(next.placements).forEach(([id, placement]) => {
    const dayIndex = Number(placement?.day_index || 0);
    const ringIndex = Number(placement?.ring_index || 0);
    if (dayIndex < 0 || dayIndex >= dayCount || ringIndex < 0 || ringIndex >= ringCount) {
      delete next.placements[id];
      if (!next.scratch_ids.includes(String(id))) next.scratch_ids.push(String(id));
    }
  });

  Object.entries(next.breaks).forEach(([breakId, br]) => {
    const dayIndex = Number(br?.day_index || 0);
    if (dayIndex < 0 || dayIndex >= dayCount) {
      delete next.breaks[breakId];
      return;
    }
    if (br.all_rings) {
      br.ring_index = 0;
      br.ring_span = ringCount;
      return;
    }
    const ringIndex = Number(br?.ring_index || 0);
    if (ringIndex < 0 || ringIndex >= ringCount) {
      delete next.breaks[breakId];
      return;
    }
    br.ring_span = Math.min(Math.max(1, Number(br.ring_span || 1)), ringCount - ringIndex);
  });

  return ensurePackOrder(next);
}

function boardRowsForDay(state, dayIndex = 0) {
  const day = (state.days || [])[dayIndex] || DEFAULT_DAY;
  const startAbs = parseHhmm(day.start_time) ?? 8 * 60;
  const ringCount = state.ring_count || DEFAULT_RING_COUNT;
  const rows = [];

  Object.entries(state.placements || {}).forEach(([divisionId, placement]) => {
    if (Number(placement.day_index || 0) !== dayIndex) return;
    const entry = (state.catalog || []).find((e) => String(e.id) === divisionId);
    if (!entry) return;
    const duration = displayDurationMinutes(entry, state.match_durations, state.buffer_durations);
    const start = Number(placement.start_offset_minutes || 0);
    rows.push({
      kind: 'division',
      id: divisionId,
      name: entry.division_name,
      type: entry.division_type,
      event_key: entry.event_key,
      athletes: entry.athlete_count || 0,
      ring: Number(placement.ring_index || 0),
      start,
      end: start + duration,
      startLabel: formatHhmm(startAbs + start),
      endLabel: formatHhmm(startAbs + start + duration),
      duration
    });
  });

  Object.entries(state.breaks || {}).forEach(([breakId, block]) => {
    if ((state.scratch_ids || []).map(String).includes(String(breakId))) return;
    if (Number(block.day_index || 0) !== dayIndex) return;
    const duration = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(Number(block.duration_minutes || 0)));
    const start = Number(block.start_offset_minutes || 0);
    const allRings = Boolean(block.all_rings);
    const ring = allRings ? 0 : Number(block.ring_index || 0);
    const span = allRings
      ? Math.max(1, ringCount)
      : Math.max(1, Number(block.ring_span || 1));
    rows.push({
      kind: 'break',
      id: breakId,
      name: String(block.label || '').trim() || (allRings ? 'Break · all rings' : 'Break'),
      type: 'Break',
      event_key: '',
      athletes: 0,
      ring,
      ring_span: span,
      all_rings: allRings,
      start,
      end: start + duration,
      startLabel: formatHhmm(startAbs + start),
      endLabel: formatHhmm(startAbs + start + duration),
      duration
    });
  });

  rows.sort((a, b) => a.ring - b.ring || a.start - b.start || String(a.name).localeCompare(String(b.name)));
  return { day, ringCount, rows, startAbs };
}

function isAutofillLunchBreakId(breakId) {
  return String(breakId || '').startsWith(AUTOFILL_LUNCH_ID_PREFIX);
}

function removeAutofillLunchBreaks(state) {
  const next = state;
  next.breaks = next.breaks || {};
  Object.keys(next.breaks).forEach((breakId) => {
    const block = next.breaks[breakId];
    if (isAutofillLunchBreakId(breakId) || block?.autofill_lunch) {
      delete next.breaks[breakId];
    }
  });
  next.scratch_ids = (next.scratch_ids || []).filter((id) => !isAutofillLunchBreakId(id));
  return next;
}

/**
 * After packing, insert a 30-minute all-rings lunch near the middle of the
 * packed competition span on each day that has divisions, and shift later
 * (or overlapping) blocks down so lunch does not collide.
 */
function insertAutofillLunchBreaks(state, {
  durationMinutes = AUTOFILL_LUNCH_MINUTES
} = {}) {
  let next = ensurePackOrder(JSON.parse(JSON.stringify(state)));
  removeAutofillLunchBreaks(next);
  next.breaks = next.breaks || {};
  next.placements = next.placements || {};
  if (!Array.isArray(next.days) || !next.days.length) {
    next.days = [{ ...DEFAULT_DAY }];
  }
  next = applyDefaultDurations(next);
  const lunchDur = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(durationMinutes || AUTOFILL_LUNCH_MINUTES));
  const shiftAmount = lunchDur + SCHEDULE_MIN_GAP_MINUTES;
  const ringCount = Math.max(1, next.ring_count || DEFAULT_RING_COUNT);

  next.days.forEach((day, dayIndex) => {
    const blocks = [];
    Object.entries(next.placements).forEach(([divisionId, placement]) => {
      if (Number(placement.day_index || 0) !== dayIndex) return;
      const entry = (next.catalog || []).find((e) => String(e.id) === String(divisionId));
      if (!entry) return;
      const duration = displayDurationMinutes(entry, next.match_durations, next.buffer_durations);
      if (duration <= 0) return;
      const start = Number(placement.start_offset_minutes || 0);
      blocks.push({ start, end: start + duration });
    });
    Object.entries(next.breaks).forEach(([breakId, block]) => {
      if (Number(block.day_index || 0) !== dayIndex) return;
      if ((next.scratch_ids || []).map(String).includes(String(breakId))) return;
      const duration = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(Number(block.duration_minutes || 0)));
      const start = Number(block.start_offset_minutes || 0);
      blocks.push({ start, end: start + duration });
    });

    if (!blocks.length) return;

    const minStart = Math.min(...blocks.map((b) => b.start));
    const maxEnd = Math.max(...blocks.map((b) => b.end));
    if (maxEnd - minStart < SCHEDULE_SLOT_MINUTES * 2) return;

    const midTarget = snapMinutes(minStart + ((maxEnd - minStart) / 2));
    const endCuts = [...new Set(blocks.map((b) => b.end))]
      .filter((t) => t > minStart && t < maxEnd)
      .sort((a, b) => a - b);
    let lunchStart = midTarget;
    if (endCuts.length) {
      let best = endCuts[0];
      let bestDist = Math.abs(best - midTarget);
      endCuts.forEach((t) => {
        const dist = Math.abs(t - midTarget);
        if (dist < bestDist) {
          best = t;
          bestDist = dist;
        }
      });
      lunchStart = best;
    }
    lunchStart = snapMinutes(lunchStart);

    Object.entries(next.placements).forEach(([divisionId, placement]) => {
      if (Number(placement.day_index || 0) !== dayIndex) return;
      const entry = (next.catalog || []).find((e) => String(e.id) === String(divisionId));
      const duration = entry
        ? displayDurationMinutes(entry, next.match_durations, next.buffer_durations)
        : 0;
      const start = Number(placement.start_offset_minutes || 0);
      const end = start + Math.max(0, duration);
      if (end > lunchStart) {
        placement.start_offset_minutes = start + shiftAmount;
      }
    });

    Object.entries(next.breaks).forEach(([breakId, block]) => {
      if (Number(block.day_index || 0) !== dayIndex) return;
      if ((next.scratch_ids || []).map(String).includes(String(breakId))) return;
      const duration = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(Number(block.duration_minutes || 0)));
      const start = Number(block.start_offset_minutes || 0);
      if (start + duration > lunchStart) {
        block.start_offset_minutes = start + shiftAmount;
      }
    });

    const lunchId = `${AUTOFILL_LUNCH_ID_PREFIX}d${dayIndex}`;
    next.breaks[lunchId] = {
      day_index: dayIndex,
      ring_index: 0,
      ring_span: ringCount,
      all_rings: true,
      start_offset_minutes: lunchStart,
      duration_minutes: lunchDur,
      autofill_lunch: true,
      label: 'Lunch'
    };

    let latest = lunchStart + lunchDur;
    Object.entries(next.placements).forEach(([divisionId, placement]) => {
      if (Number(placement.day_index || 0) !== dayIndex) return;
      const entry = (next.catalog || []).find((e) => String(e.id) === String(divisionId));
      if (!entry) return;
      const duration = displayDurationMinutes(entry, next.match_durations, next.buffer_durations);
      const end = Number(placement.start_offset_minutes || 0) + duration;
      if (end > latest) latest = end;
    });
    Object.values(next.breaks).forEach((block) => {
      if (Number(block.day_index || 0) !== dayIndex) return;
      const duration = Math.max(SCHEDULE_SLOT_MINUTES, snapMinutes(Number(block.duration_minutes || 0)));
      const end = Number(block.start_offset_minutes || 0) + duration;
      if (end > latest) latest = end;
    });
    const window = dayWindowMinutes(day);
    if (latest > window) {
      tryExtendDayEnd(day, latest - window + SCHEDULE_SLOT_MINUTES);
    }
  });

  return next;
}

module.exports = {
  SCHEDULE_FORMAT_VERSION,
  SCHEDULE_SLOT_MINUTES,
  SCHEDULE_MIN_GAP_MINUTES,
  DEFAULT_RING_COUNT,
  DEFAULT_MATCH_MINUTES,
  DEFAULT_BUFFER_MINUTES,
  AUTOFILL_LUNCH_MINUTES,
  createScheduleFromDraws,
  syncScheduleFromDraws,
  clampScheduleToBounds,
  createEmptyScheduleState,
  buildCatalogFromDraws,
  placeDivisionIds,
  placeConstrainedSchedule,
  placePatternsThenSparring,
  placePeakEarliest,
  insertAutofillLunchBreaks,
  removeAutofillLunchBreaks,
  applyDefaultDurations,
  setDurationsForIds,
  ensurePackOrder,
  filterCatalog,
  sortCatalog,
  beltCategory,
  entryMinAge,
  entryMinRankIndex,
  boardRowsForDay,
  displayDurationMinutes,
  divisionDurationMinutes,
  matchCount,
  formatHhmm,
  parseHhmm
};
