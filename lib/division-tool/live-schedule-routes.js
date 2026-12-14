const { createStore } = require('./store');
const { buildPdfForCatalogEntry } = require('./draws-pdf');
const { safeDivisionBasename } = require('./utils');
const {
  placeDivisionIds,
  placePatternsThenSparring,
  placePeakEarliest,
  insertAutofillLunchBreaks,
  ensurePackOrder,
  clampScheduleToBounds
} = require('./schedule');

const {
  compactPersonName,
  isTeamRegistration,
  parseRosterMemberTokens
} = require('./athletes');

function stripRosterParens(name) {
  const text = String(name || '').trim();
  const wrapped = /^\(([^)]+)\)$/.exec(text);
  return wrapped ? wrapped[1].trim() : text;
}

function normNameLookup(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function buildScheduleNameIndex(registrationRows) {
  const byFull = new Map();
  const byCompact = new Map();
  (registrationRows || []).forEach((row) => {
    if (!row || isTeamRegistration(row)) return;
    const first = String(row.first_name || '').trim();
    const last = String(row.last_name || '').trim();
    const full = `${first} ${last}`.trim();
    if (!full) return;
    byFull.set(normNameLookup(full), { full, first, last });
    const compact = compactPersonName(first, last);
    if (compact) byCompact.set(normNameLookup(compact), { full, first, last });
  });
  return { byFull, byCompact };
}

function resolveScheduleAthleteName(rawName, first, last, nameIndex) {
  const fromParts = `${first} ${last}`.trim();
  if (fromParts) return { name: fromParts, first, last };

  const raw = stripRosterParens(rawName);
  if (!raw || raw.includes(',')) {
    return { name: raw || String(rawName || '').trim(), first: '', last: '' };
  }

  const fullHit = nameIndex.byFull.get(normNameLookup(raw));
  if (fullHit) return { name: fullHit.full, first: fullHit.first, last: fullHit.last };

  const compactHit = nameIndex.byCompact.get(normNameLookup(raw));
  if (compactHit) {
    return { name: compactHit.full, first: compactHit.first, last: compactHit.last };
  }

  return { name: raw, first: '', last: '' };
}

function ageYears(dob, ref) {
  if (!dob || !ref) return null;
  const born = new Date(dob);
  if (Number.isNaN(born.getTime())) return null;
  let age = ref.getFullYear() - born.getFullYear();
  const month = ref.getMonth() - born.getMonth();
  if (month < 0 || (month === 0 && ref.getDate() < born.getDate())) age -= 1;
  return age;
}

function genderCode(value) {
  const text = String(value || '').trim().toUpperCase();
  if (text === 'F' || text === 'FEMALE') return 'F';
  if (text === 'M' || text === 'MALE') return 'M';
  return '';
}

function divisionGender(entry) {
  const text = `${entry && entry.id || ''} ${entry && entry.division_name || ''}`.toLowerCase();
  if (/\bfemale\b/.test(text)) return 'F';
  if (/\bmale\b/.test(text)) return 'M';
  return '';
}

function divisionAgeBand(entry) {
  const text = String(entry && entry.id || '');
  const range = text.match(/(\d+)\s*To\s*(\d+)/i);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  const plus = text.match(/(\d+)\+/);
  if (plus) return { min: Number(plus[1]), max: 200 };
  return null;
}

function personFullName(row) {
  return `${String(row.first_name || '').trim()} ${String(row.last_name || '').trim()}`.trim();
}

function rosterIndividuals(registrationRows) {
  return (registrationRows || [])
    .filter((row) => row && !isTeamRegistration(row))
    .map((row) => ({
      first_name: String(row.first_name || '').trim(),
      last_name: String(row.last_name || '').trim(),
      gender: String(row.gender || '').trim(),
      dob: row.dob || null,
      full: personFullName(row)
    }))
    .filter((row) => row.full);
}

function tokenParts(token) {
  const raw = String(token || '').trim();
  const initialForm = /^([A-Za-z])\.\s+(.+)$/.exec(raw);
  if (initialForm) {
    return { first: '', initial: initialForm[1].toUpperCase(), last: initialForm[2].trim(), raw };
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return {
      first: parts[0],
      initial: parts[0].charAt(0).toUpperCase(),
      last: parts.slice(1).join(' '),
      raw
    };
  }
  return { first: '', initial: '', last: raw, raw };
}

function resolveRosterMember(token, individuals, entry, rosterTokens, refDate, useTeammates) {
  const parsed = tokenParts(token);
  const lastKey = normNameLookup(parsed.last);
  if (!lastKey) return parsed.raw;

  let candidates = individuals.filter((person) => normNameLookup(person.last_name) === lastKey);
  if (!candidates.length && !parsed.first && !parsed.initial) {
    candidates = individuals.filter((person) => normNameLookup(person.first_name) === lastKey);
  }
  if (parsed.first) {
    const firstKey = normNameLookup(parsed.first);
    const named = candidates.filter((person) => normNameLookup(person.first_name) === firstKey);
    if (named.length) candidates = named;
  } else if (parsed.initial) {
    const initialed = candidates.filter((person) => person.first_name.charAt(0).toUpperCase() === parsed.initial);
    if (initialed.length) candidates = initialed;
  }
  if (candidates.length === 1) return candidates[0].full;
  if (!candidates.length) return parsed.raw;

  const wantGender = divisionGender(entry);
  if (wantGender) {
    const gendered = candidates.filter((person) => genderCode(person.gender) === wantGender);
    if (gendered.length) candidates = gendered;
  }
  if (candidates.length === 1) return candidates[0].full;

  if (useTeammates && rosterTokens && rosterTokens.length) {
    const teammateAges = [];
    rosterTokens.forEach((other) => {
      if (other === token) return;
      const mates = individualsMatchingToken(other, individuals, entry, refDate);
      if (mates.length !== 1) return;
      const age = ageYears(mates[0].dob, refDate);
      if (age != null) teammateAges.push(age);
    });
    if (teammateAges.length) {
      const sorted = teammateAges.slice().sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      const scored = candidates
        .map((person) => ({ person, age: ageYears(person.dob, refDate) }))
        .filter((row) => row.age != null);
      if (scored.length) {
        let best = Infinity;
        scored.forEach((row) => {
          best = Math.min(best, Math.abs(row.age - median));
        });
        const closest = scored.filter((row) => Math.abs(row.age - median) === best);
        if (closest.length === 1) return closest[0].person.full;
      }
    }
  }

  const band = divisionAgeBand(entry);
  if (band) {
    const withAge = candidates
      .map((person) => ({ person, age: ageYears(person.dob, refDate) }))
      .filter((row) => row.age != null);
    const inBand = withAge.filter((row) => row.age >= band.min && row.age <= band.max);
    if (inBand.length === 1) return inBand[0].person.full;
    if (withAge.length) {
      const distance = (age) => {
        if (age < band.min) return band.min - age;
        if (age > band.max) return age - band.max;
        return 0;
      };
      let best = Infinity;
      withAge.forEach((row) => {
        best = Math.min(best, distance(row.age));
      });
      const closest = withAge.filter((row) => distance(row.age) === best);
      if (closest.length === 1) return closest[0].person.full;
    }
  }

  return parsed.raw;
}

function individualsMatchingToken(token, individuals, entry, refDate) {
  const parsed = tokenParts(token);
  const lastKey = normNameLookup(parsed.last);
  let candidates = individuals.filter((person) => normNameLookup(person.last_name) === lastKey);
  if (!candidates.length && !parsed.first && !parsed.initial) {
    candidates = individuals.filter((person) => normNameLookup(person.first_name) === lastKey);
  }
  if (parsed.first) {
    const named = candidates.filter((person) => normNameLookup(person.first_name) === normNameLookup(parsed.first));
    if (named.length) candidates = named;
  } else if (parsed.initial) {
    const initialed = candidates.filter((person) => person.first_name.charAt(0).toUpperCase() === parsed.initial);
    if (initialed.length) candidates = initialed;
  }
  const wantGender = divisionGender(entry);
  if (candidates.length > 1 && wantGender) {
    const gendered = candidates.filter((person) => genderCode(person.gender) === wantGender);
    if (gendered.length) candidates = gendered;
  }
  void refDate;
  return candidates;
}

function expandTeamRosterName(rawName, individuals, entry, refDate) {
  const tokens = parseRosterMemberTokens(stripRosterParens(rawName));
  if (!tokens.length) return String(rawName || '').trim();
  return tokens
    .map((token) => resolveRosterMember(token, individuals, entry, tokens, refDate, true))
    .join(', ');
}

function slimAthletesForClient(athletes, registrationRows, entry, refDate) {
  if (!Array.isArray(athletes)) return [];
  const nameIndex = buildScheduleNameIndex(registrationRows);
  const individuals = rosterIndividuals(registrationRows);
  return athletes.map((athlete) => {
    const rawName = String(athlete?.name || '').trim();
    const first = String(athlete?.first_name || '').trim();
    const last = String(athlete?.last_name || '').trim();
    const club = String(
      athlete?.club || athlete?.team || athlete?.team_name_or_country || ''
    ).trim();
    const teamReg = isTeamRegistration({ first_name: first, last_name: last, team_name_or_country: club })
      || rawName.includes(',')
      || /^\([^)]+\)$/.test(last);

    if (teamReg) {
      return {
        name: expandTeamRosterName(rawName || last, individuals, entry, refDate) || rawName || 'Unnamed athlete',
        club,
        first_name: '',
        last_name: ''
      };
    }

    // Schedule editor/viewer: full individual names. Compact initials stay on draws.
    const resolved = resolveScheduleAthleteName(rawName, first, last, nameIndex);
    return {
      name: resolved.name || 'Unnamed athlete',
      club,
      first_name: resolved.first,
      last_name: resolved.last
    };
  });
}

function slimIndividualsForDigitalId(rows) {
  return (rows || [])
    .filter((row) => !isTeamRegistration(row))
    .map((row) => {
      const first = String(row.first_name || '').trim();
      const last = String(row.last_name || '').trim();
      const team = String(row.team_name_or_country || '').trim();
      const fullName = `${first} ${last}`.trim();
      return {
        // Digital ID uses the full individual name; compact initials stay on draws only.
        name: fullName || 'Unnamed athlete',
        team,
        first_name: first,
        last_name: last,
        full_name: fullName,
        compact_name: compactPersonName(first, last),
        gender: String(row.gender || '').trim(),
        dob: row.dob || null
      };
    })
    .filter((row) => row.last_name || row.first_name);
}

function sanitizeScheduleState(state, registrationRows, eventDate) {
  if (!state || typeof state !== 'object') return state;
  const clone = JSON.parse(JSON.stringify(state));
  const refDate = eventDate ? new Date(eventDate) : new Date();
  const safeDate = Number.isNaN(refDate.getTime()) ? new Date() : refDate;
  (clone.catalog || []).forEach((entry) => {
    if (entry && typeof entry === 'object') {
      entry.athletes = slimAthletesForClient(entry.athletes, registrationRows, entry, safeDate);
    }
  });
  return clone;
}

function registerLiveScheduleRoutes(app, db, middleware) {
  const { requireLogin, requirePrincipleUser, liveScheduleLimiter } = middleware;
  const store = createStore(db);

  function clientIdsMatch(sessionClientId, urlClientId) {
    return String(sessionClientId) === String(urlClientId);
  }

  function resolveCanEdit(req, clientId) {
    return Boolean(
      req.session
      && req.session.loggedIn
      && clientIdsMatch(req.session.clientId, clientId)
      && Number(req.session.principleUser) === 1
    );
  }

  app.get('/api/live-schedule/saved', requireLogin, requirePrincipleUser, async (req, res) => {
    try {
      const items = await store.listSavedSchedules(req.session.clientId);
      res.json({
        clientId: String(req.session.clientId),
        items: items || []
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Unable to list saved schedules.' });
    }
  });

  app.get('/api/live-schedule/:clientId/:eventId/draws/:divisionId.pdf', liveScheduleLimiter, async (req, res) => {
    try {
      const clientId = req.params.clientId;
      const eventId = req.params.eventId;
      const divisionId = decodeURIComponent(String(req.params.divisionId || ''));
      const loaded = await store.loadPublicSchedule(clientId, eventId);
      if (!loaded) {
        return res.status(404).json({ error: 'Schedule not found for this client and event.' });
      }

      const draws = await store.loadDraws(eventId, clientId);
      const catalog = (draws && draws.state && draws.state.catalog)
        || (loaded.state && loaded.state.catalog)
        || [];
      const entry = catalog.find((item) => String(item && item.id) === String(divisionId));
      if (!entry || Number(entry.athlete_count || 0) <= 0) {
        return res.status(404).json({ error: 'Draw not found.' });
      }

      const pdfBytes = await buildPdfForCatalogEntry(entry, {
        eventName: (loaded.event && loaded.event.name) || ''
      });
      const filename = `${safeDivisionBasename(entry.division_name || entry.id || 'draw')}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/"/g, '')}"`);
      res.send(Buffer.from(pdfBytes));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Unable to build draw PDF.' });
    }
  });

  app.get('/api/live-schedule/:clientId/:eventId', liveScheduleLimiter, async (req, res) => {
    try {
      const clientId = req.params.clientId;
      const eventId = req.params.eventId;
      const loaded = await store.loadPublicSchedule(clientId, eventId);
      if (!loaded) {
        return res.status(404).json({ error: 'Schedule not found for this client and event.' });
      }

      let canEdit = resolveCanEdit(req, clientId);
      if (
        req.session
        && req.session.loggedIn
        && clientIdsMatch(req.session.clientId, clientId)
        && !canEdit
        && typeof middleware.lookupUserFlags === 'function'
      ) {
        await new Promise((resolve) => {
          middleware.lookupUserFlags(req.session.username, req.session.clientId, (flags) => {
            req.session.principleUser = flags.principleUser;
            canEdit = Number(flags.principleUser) === 1;
            resolve();
          });
        });
      }

      const stateTimezone = loaded.state && typeof loaded.state.timezone === 'string'
        ? loaded.state.timezone
        : null;
      const sessionTimezone = req.session && req.session.timezone
        ? req.session.timezone
        : null;
      const timezone = (canEdit && sessionTimezone) || stateTimezone || sessionTimezone || null;

      const catalog = (loaded.state && loaded.state.catalog) || [];
      const [completed, inProgress, registrationRows] = await Promise.all([
        store.getCompletedScheduleDivisionIds(eventId, clientId, catalog),
        store.getInProgressScheduleDivisionIds(eventId, clientId, catalog),
        store.fetchAthletesForEvent(eventId).catch(() => [])
      ]);

      res.json({
        event: loaded.event,
        state: sanitizeScheduleState(loaded.state, registrationRows, loaded.event && loaded.event.dateStart),
        format_version: loaded.format_version,
        updated_at: loaded.updated_at,
        canEdit,
        timezone,
        completedDivisionIds: completed.ids || [],
        resultsUpdatedAt: completed.updatedAt || null,
        inProgressDivisionIds: inProgress.ids || [],
        inProgressUpdatedAt: inProgress.updatedAt || null,
        individuals: slimIndividualsForDigitalId(registrationRows)
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Unable to load live schedule.' });
    }
  });

  app.put('/api/live-schedule/:clientId/:eventId', requireLogin, requirePrincipleUser, async (req, res) => {
    try {
      const clientId = req.params.clientId;
      const eventId = req.params.eventId;
      if (!clientIdsMatch(req.session.clientId, clientId)) {
        return res.status(403).json({ error: 'Access denied for this client.' });
      }
      const owned = await store.verifyEventOwnership(eventId, req.session.clientId);
      if (!owned) return res.status(403).json({ error: 'Access denied.' });

      const draws = await store.loadDraws(eventId, req.session.clientId);
      const hasDrawCatalog = (draws?.state?.catalog || []).some(
        (entry) => Number(entry.athlete_count || 0) > 0
      );
      if (!hasDrawCatalog) {
        await store.deleteSchedule(eventId, req.session.clientId);
        return res.status(409).json({
          error: 'Draws for this event were removed. Recreate draws in the draw builder, then open the schedule again.'
        });
      }

      let scheduleState = req.body.state;
      if (!scheduleState) return res.status(400).json({ error: 'State is required.' });
      if (req.session.timezone && !scheduleState.timezone) {
        scheduleState.timezone = req.session.timezone;
      }
      scheduleState = clampScheduleToBounds(scheduleState);
      const saved = await store.saveSchedule(eventId, req.session.clientId, scheduleState);
      const registrationRows = await store.fetchAthletesForEvent(eventId).catch(() => []);
      res.json({
        state: sanitizeScheduleState(saved.state, registrationRows),
        format_version: saved.format_version,
        updated_at: saved.updated_at,
        canEdit: true,
        timezone: (saved.state && saved.state.timezone) || req.session.timezone || null
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: err.message || 'Unable to save live schedule.' });
    }
  });

  app.post('/api/live-schedule/:clientId/:eventId/pack', requireLogin, requirePrincipleUser, async (req, res) => {
    try {
      const clientId = req.params.clientId;
      const eventId = req.params.eventId;
      if (!clientIdsMatch(req.session.clientId, clientId)) {
        return res.status(403).json({ error: 'Access denied for this client.' });
      }
      const owned = await store.verifyEventOwnership(eventId, req.session.clientId);
      if (!owned) return res.status(403).json({ error: 'Access denied.' });

      const scheduleState = req.body.state;
      if (!scheduleState) return res.status(400).json({ error: 'State is required.' });

      let next = clampScheduleToBounds(ensurePackOrder(scheduleState));
      const rawIds = req.body.divisionIds;
      let divisionIds;
      if (rawIds === 'all' || rawIds == null) {
        divisionIds = next.pack_order || (next.catalog || []).map((e) => String(e.id));
      } else if (Array.isArray(rawIds)) {
        divisionIds = rawIds.map(String);
      } else {
        return res.status(400).json({ error: 'divisionIds must be an array or "all".' });
      }
      const replaceExisting = req.body.replaceExisting !== false;
      const startDayIndex = Number(req.body.startDayIndex);
      const dayOnly = req.body.dayOnly === true;
      const expandDays = req.body.expandDays !== false;
      const packMode = String(req.body.packMode || req.body.mode || 'standard').trim();
      const resolvedMode = (
        packMode === 'patterns_then_sparring'
        || packMode === 'peak_earliest'
        || packMode === 'standard'
      ) ? packMode : 'standard';
      // Peak mode never inserts lunch; other full autofills do unless explicitly disabled.
      const insertLunch = resolvedMode === 'peak_earliest'
        ? false
        : req.body.insertLunch !== false;
      const expand = expandDays && !dayOnly;
      let packed;
      if (resolvedMode === 'patterns_then_sparring') {
        packed = placePatternsThenSparring(next, { replaceExisting, expandDays: expand });
      } else if (resolvedMode === 'peak_earliest') {
        packed = placePeakEarliest(next, { replaceExisting, expandDays: expand });
      } else {
        packed = placeDivisionIds(next, divisionIds, {
          replaceExisting,
          startDayIndex: Number.isFinite(startDayIndex) ? startDayIndex : 0,
          dayOnly,
          expandDays: expand
        });
      }

      if (insertLunch && replaceExisting) {
        packed = {
          ...packed,
          state: insertAutofillLunchBreaks(packed.state)
        };
      }

      const registrationRows = await store.fetchAthletesForEvent(eventId).catch(() => []);
      res.json({
        state: sanitizeScheduleState(packed.state, registrationRows),
        placed: packed.placed,
        skipped: packed.skipped,
        packMode: resolvedMode
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: err.message || 'Unable to pack schedule.' });
    }
  });
}

module.exports = { registerLiveScheduleRoutes };
