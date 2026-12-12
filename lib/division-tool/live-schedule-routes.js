const { createStore } = require('./store');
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
  isTeamRegistration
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

function slimAthletesForClient(athletes, registrationRows) {
  if (!Array.isArray(athletes)) return [];
  const nameIndex = buildScheduleNameIndex(registrationRows);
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
        name: stripRosterParens(rawName || last) || rawName || 'Unnamed athlete',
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

function sanitizeScheduleState(state, registrationRows) {
  if (!state || typeof state !== 'object') return state;
  const clone = JSON.parse(JSON.stringify(state));
  (clone.catalog || []).forEach((entry) => {
    if (entry && typeof entry === 'object') {
      entry.athletes = slimAthletesForClient(entry.athletes, registrationRows);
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
        state: sanitizeScheduleState(loaded.state, registrationRows),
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
