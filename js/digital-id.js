(function () {
  'use strict';

  function t(key, params) {
    return (window.PMA_I18N && window.PMA_I18N.t) ? window.PMA_I18N.t(key, params) : key;
  }

  const SLOT_MINUTES = 5;
  const DEFAULT_MATCH_MINUTES = 3;
  const DEFAULT_BUFFER_MINUTES = 0.5;

  const els = {
    eventTitle: document.getElementById('eventTitle'),
    eventMeta: document.getElementById('eventMeta'),
    athleteSearch: document.getElementById('athleteSearch'),
    athleteSuggestions: document.getElementById('athleteSuggestions'),
    statusMessage: document.getElementById('statusMessage'),
    athleteResult: document.getElementById('athleteResult'),
    selectedAthleteName: document.getElementById('selectedAthleteName'),
    athleteDivisions: document.getElementById('athleteDivisions')
  };

  const state = {
    clientId: '',
    eventId: '',
    event: null,
    schedule: null,
    athletes: [],
    activeSuggestionIndex: -1
  };

  function logInteraction(action, details) {
    if (typeof window.portalLogInteraction === 'function') {
      window.portalLogInteraction(action, details, 'digital-id');
      return;
    }
    fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        interaction: Object.assign({ action: action, page: 'digital-id' }, details || {})
      })
    }).catch(function () {});
  }

  function parseRoute() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts[0] === 'digital-id' && parts.length >= 3) {
      return { clientId: decodeURIComponent(parts[1]), eventId: decodeURIComponent(parts[2]) };
    }
    return { clientId: '', eventId: '' };
  }

  function norm(value) {
    return String(value || '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ');
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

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

  function snapMinutes(minutes) {
    let m = Math.max(0, Math.floor(minutes));
    const rem = m % SLOT_MINUTES;
    if (rem) m += SLOT_MINUTES - rem;
    return m;
  }

  function matchCount(entry) {
    const divisionType = String(entry.division_type || '').trim();
    const n = Number(entry.athlete_count || 0) || 0;
    const jsonData = entry.json_data;
    if (divisionType === 'List') return Math.max(0, n);
    if (jsonData && typeof jsonData === 'object') {
      if (divisionType === 'Single Elimination' || divisionType === 'Round Robin') {
        return (jsonData.matches || []).length;
      }
      if (divisionType === 'Premier League') {
        const poolMatches = (jsonData.pools || []).reduce(
          (sum, p) => sum + ((p.round_robin_matches || []).length),
          0
        );
        const elimMatches = (
          ((jsonData.elimination || {}).matches || jsonData.elimination_matches || [])
        ).length;
        return poolMatches + elimMatches;
      }
    }
    if (divisionType === 'Round Robin') return n >= 2 ? (n * (n - 1)) / 2 : 0;
    if (divisionType === 'Single Elimination') return Math.max(0, n - 1);
    return Math.max(0, n);
  }

  function placementForDivision(placements, divisionId, poolId) {
    const map = placements || {};
    const id = String(divisionId || '');
    if (poolId) {
      const poolKey = `${id}::${poolId}`;
      if (map[poolKey]) return map[poolKey];
    }
    if (map[id]) return map[id];
    const prefix = `${id}::`;
    const keys = Object.keys(map).filter((key) => key.indexOf(prefix) === 0);
    return keys.length ? map[keys[0]] : null;
  }

  function displayDurationMinutes(entry, matchDurations, bufferDurations) {
    const id = String(entry.id || '');
    const match = Number((matchDurations || {})[id] || DEFAULT_MATCH_MINUTES) || 0;
    const buffer = Number((bufferDurations || {})[id] || DEFAULT_BUFFER_MINUTES) || 0;
    const raw = (match + buffer) * matchCount(entry);
    return Math.max(SLOT_MINUTES, snapMinutes(raw));
  }

  function extractTeam(obj) {
    if (!obj || typeof obj !== 'object') return '';
    return String(
      obj.country_dirty
      || obj.pdf_team
      || obj.country
      || obj.team
      || obj.club
      || obj.team_name_or_country
      || ''
    ).trim();
  }

  function normNameKey(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '');
  }

  function isRosterName(name) {
    const text = String(name || '').trim();
    if (!text) return false;
    if (text.includes(',')) return true;
    return /^\([^)]+\)$/.test(text);
  }

  function rosterTokens(name) {
    let raw = String(name || '').trim();
    const wrapped = /^\(([^)]+)\)$/.exec(raw);
    if (wrapped) raw = wrapped[1].trim();
    if (!raw) return [];
    return raw.split(',').map((part) => part.trim()).filter(Boolean);
  }

  function parsePersonName(name) {
    const text = String(name || '').trim();
    if (!text || isRosterName(text)) {
      return { first: '', last: '', initial: '', raw: text };
    }
    const initialForm = /^([A-Za-z])\.\s+(.+)$/.exec(text);
    if (initialForm) {
      const last = initialForm[2].trim();
      return {
        first: initialForm[1].toUpperCase(),
        last,
        initial: initialForm[1].toUpperCase(),
        raw: text
      };
    }
    const parts = text.split(/\s+/).filter(Boolean);
    if (parts.length === 1) {
      return { first: '', last: parts[0], initial: '', raw: text };
    }
    const first = parts[0];
    const last = parts.slice(1).join(' ');
    return {
      first,
      last,
      initial: first ? first.charAt(0).toUpperCase() : '',
      raw: text
    };
  }

  function lastNamesCompatible(a, b) {
    const left = normNameKey(a);
    const right = normNameKey(b);
    if (!left || !right) return false;
    // Exact only after normalization (hyphen/space/punct stripped).
    // Prefix matching wrongly maps "Bonilla" onto "Bonilla-Gamez" and "Bonilla-Smith".
    return left === right;
  }

  function personIdentity(person) {
    const first = String(person && person.first_name || '').trim();
    const last = String(person && person.last_name || '').trim();
    if (first || last) {
      return {
        first,
        last: last || parsePersonName(person && person.name).last,
        initial: first ? first.charAt(0).toUpperCase() : parsePersonName(person && person.name).initial,
        raw: String(person && person.name || '').trim()
      };
    }
    return parsePersonName(person && person.name);
  }

  function eventRefDate() {
    const raw = state.event && (state.event.dateStart || state.event.event_date_start);
    const parsed = raw ? new Date(raw) : null;
    if (parsed && !Number.isNaN(parsed.getTime())) return parsed;
    return new Date();
  }

  function ageYears(dob, ref) {
    if (!dob) return null;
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

  function firstNamesCompatible(left, right) {
    const leftFirst = normNameKey(left.first);
    const rightFirst = normNameKey(right.first);
    if (!leftFirst || !rightFirst) return true;
    const leftInitialOnly = leftFirst.length === 1;
    const rightInitialOnly = rightFirst.length === 1;
    if (!leftInitialOnly && !rightInitialOnly) return leftFirst === rightFirst;
    return Boolean(left.initial && right.initial && left.initial === right.initial);
  }

  function sameRegisteredPerson(a, b) {
    const left = personIdentity(a);
    const right = personIdentity(b);
    if (!lastNamesCompatible(left.last, right.last)) return false;
    const leftFirst = normNameKey(left.first);
    const rightFirst = normNameKey(right.first);
    if (leftFirst && rightFirst && leftFirst.length > 1 && rightFirst.length > 1) {
      return leftFirst === rightFirst;
    }
    return Boolean(left.initial && right.initial && left.initial === right.initial);
  }

  function softNameMatch(candidate, selected) {
    if (!candidate || !selected) return false;
    const left = personIdentity(candidate);
    const right = personIdentity(selected);
    const candidateFull = norm(candidate.full_name || candidate.name);
    const selectedFull = norm(selected.full_name || selected.name);
    if (candidateFull && selectedFull && candidateFull === selectedFull) return true;

    if (!lastNamesCompatible(left.last, right.last)) return false;
    if (left.initial && right.initial && left.initial !== right.initial) return false;
    if (!firstNamesCompatible(left, right)) return false;

    // Compact labels such as "A. Vikraman" are unique only when one registered
    // athlete has that last name and initial.
    const candidateFirst = normNameKey(left.first);
    const selectedFirst = normNameKey(right.first);
    const candidateCompact = !candidateFirst || candidateFirst.length === 1;
    const selectedCompact = !selectedFirst || selectedFirst.length === 1;
    if (candidateCompact || selectedCompact) {
      const matches = (state.athletes || []).filter((person) => {
        const id = personIdentity(person);
        return lastNamesCompatible(id.last, left.last || right.last)
          && id.initial
          && id.initial === (left.initial || right.initial);
      });
      if (matches.length > 1) return false;
    }
    return true;
  }

  function rosterTokenIdentity(token) {
    const raw = String(token || '').trim();
    if (!raw) return { last: '', initial: '' };
    const initialForm = /^([A-Za-z])\.\s+(.+)$/.exec(raw);
    if (initialForm) {
      return {
        last: initialForm[2].trim(),
        initial: initialForm[1].toUpperCase()
      };
    }
    // Team roster members are surnames (Bonilla, Bonilla-Smith), not "First Last".
    return { last: raw, initial: '' };
  }

  function resolveRosterCandidates(token, entry, rosterName, useTeammates) {
    const member = rosterTokenIdentity(token);
    let candidates = (state.athletes || []).filter((person) => {
      const id = personIdentity(person);
      if (!lastNamesCompatible(member.last, id.last)) return false;
      if (member.initial && id.initial && member.initial !== id.initial) return false;
      return true;
    });
    if (candidates.length <= 1) return candidates;

    const wantGender = divisionGender(entry);
    if (wantGender) {
      const gendered = candidates.filter((person) => genderCode(person.gender) === wantGender);
      if (gendered.length) candidates = gendered;
    }
    if (candidates.length <= 1) return candidates;

    const ref = eventRefDate();
    if (useTeammates && rosterName) {
      const teammateAges = [];
      rosterTokens(rosterName).forEach((other) => {
        if (other === token) return;
        const mates = resolveRosterCandidates(other, entry, rosterName, false);
        if (mates.length !== 1) return;
        const age = ageYears(mates[0].dob, ref);
        if (age != null) teammateAges.push(age);
      });
      if (teammateAges.length) {
        const sorted = teammateAges.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        const scored = candidates
          .map((person) => ({ person, age: ageYears(person.dob, ref) }))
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

    const band = divisionAgeBand(entry);
    if (!band) return candidates;
    const withAge = candidates
      .map((person) => ({ person, age: ageYears(person.dob, ref) }))
      .filter((row) => row.age != null);
    if (!withAge.length) return candidates;

    const inBand = withAge.filter((row) => row.age >= band.min && row.age <= band.max);
    if (inBand.length === 1) return [inBand[0].person];
    if (inBand.length > 1) return inBand.map((row) => row.person);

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
    if (closest.length === 1) return [closest[0].person];
    return candidates;
  }

  function rosterIncludesAthlete(rosterName, selected, entry) {
    const selectedId = personIdentity(selected);
    if (!selectedId.last) return false;
    return rosterTokens(rosterName).some((token) => {
      const resolved = resolveRosterCandidates(token, entry, rosterName, true);
      if (resolved.length === 1) return sameRegisteredPerson(resolved[0], selected);
      // Shared surname that the division cannot uniquely resolve stays unassigned.
      return false;
    });
  }

  function competitorMentionsAthlete(competitor, selected, entry) {
    if (!competitor || !selected) return false;
    const name = String(competitor.name || '').trim();
    const last = String(competitor.last_name || '').trim();
    if (isRosterName(name)) return rosterIncludesAthlete(name, selected, entry);
    if (isRosterName(last)) return rosterIncludesAthlete(last, selected, entry);
    return softNameMatch(competitor, selected);
  }

  function personFromParts(name, teamSource) {
    const cleanedName = String(name || '').trim();
    if (!cleanedName) return null;
    const source = typeof teamSource === 'object' && teamSource ? teamSource : { team: teamSource };
    const first = String(source.first_name || '').trim();
    const last = String(source.last_name || '').trim();
    // Team roster rows sometimes store club in first_name; never treat that as a person.
    if (isRosterName(cleanedName) || isRosterName(last)) {
      return {
        name: cleanedName || last,
        team: extractTeam(source),
        first_name: '',
        last_name: '',
        full_name: '',
        compact_name: ''
      };
    }
    return {
      name: cleanedName,
      team: extractTeam(source),
      first_name: first,
      last_name: last,
      full_name: String(source.full_name || '').trim(),
      compact_name: String(source.compact_name || '').trim()
    };
  }

  function sidePerson(side) {
    if (!side || typeof side !== 'object' || side.bye) return null;
    if (side.competitor && typeof side.competitor === 'object') {
      return personFromParts(side.competitor.name, side.competitor);
    }
    return personFromParts(side.name, side);
  }

  function athleteKey(person) {
    const id = personIdentity(person);
    const lastKey = normNameKey(id.last || person && person.name);
    const firstKey = normNameKey(id.first || id.initial);
    return `${lastKey}\0${firstKey}\0${norm(person && person.team)}`;
  }

  function formatAthleteLabel(person) {
    const name = String(
      (person && (person.full_name || person.name)) || ''
    ).trim();
    const team = String(person && person.team || '').trim();
    if (!name) return '';
    return team ? `${name} — ${team}` : name;
  }

  function sameAthlete(candidate, selected, entry) {
    // Digital ID keys off the person, not club/country field mismatches.
    return competitorMentionsAthlete(candidate, selected, entry);
  }

  function athleteSearchHaystack(person) {
    return norm([
      person.name,
      person.full_name,
      person.compact_name,
      person.first_name,
      person.last_name,
      person.team,
      formatAthleteLabel(person)
    ].filter(Boolean).join(' '));
  }

  function parseMatchNumber(label, fallbackIndex) {
    const text = String(label || '');
    const match = text.match(/(\d+)/);
    if (match) return Number(match[1]);
    return fallbackIndex + 1;
  }

  function collectAthletesFromEntry(entry, intoMap) {
    const json = entry.json_data;
    const divisionType = String(entry.division_type || '').trim();
    const add = (person) => {
      if (!person || !person.name) return;
      if (isRosterName(person.name)) return;
      const key = athleteKey(person);
      if (!intoMap.has(key)) intoMap.set(key, person);
    };

    if (Array.isArray(entry.athletes)) {
      entry.athletes.forEach((athlete) => add(personFromParts(athlete && athlete.name, athlete)));
    }

    if (!json || typeof json !== 'object') return;

    if (divisionType === 'List') {
      (json.rows || []).forEach((row) => add(personFromParts(row && row.name, row)));
      (json.athletes || []).forEach((athlete) => add(personFromParts(athlete && athlete.name, athlete)));
      return;
    }

    if (divisionType === 'Premier League') {
      (json.athletes || []).forEach((athlete) => add(personFromParts(athlete && athlete.name, athlete)));
      return;
    }

    (json.matches || []).forEach((match) => {
      add(sidePerson(match && match.aka));
      add(sidePerson(match && match.ao));
    });
    (json.competitors || []).forEach((competitor) => add(personFromParts(competitor && competitor.name, competitor)));
  }

  function entryContainsAthlete(entry, selected) {
    if (firstMatchForAthlete(entry, selected)) return true;
    if (Array.isArray(entry.athletes)) {
      return entry.athletes.some((a) => sameAthlete(personFromParts(a && a.name, a), selected, entry));
    }
    return false;
  }

  function firstMatchForAthlete(entry, selected) {
    const json = entry.json_data;
    const divisionType = String(entry.division_type || '').trim();
    if (!json || typeof json !== 'object') {
      if (Array.isArray(entry.athletes)
        && entry.athletes.some((a) => sameAthlete(personFromParts(a && a.name, a), selected, entry))) {
        return { matchIndex: 0, matchNumber: 1, label: 'Division' };
      }
      return null;
    }

    if (divisionType === 'List') {
      const rows = json.rows || [];
      for (let i = 0; i < rows.length; i += 1) {
        if (sameAthlete(personFromParts(rows[i] && rows[i].name, rows[i]), selected, entry)) {
          return { matchIndex: i, matchNumber: i + 1, label: `Entry ${i + 1}` };
        }
      }
      const listAthletes = json.athletes || [];
      for (let i = 0; i < listAthletes.length; i += 1) {
        if (sameAthlete(personFromParts(listAthletes[i] && listAthletes[i].name, listAthletes[i]), selected, entry)) {
          return { matchIndex: i, matchNumber: i + 1, label: `Entry ${i + 1}` };
        }
      }
      return null;
    }

    if (divisionType === 'Premier League') {
      const athletes = json.athletes || [];
      const found = athletes.find((a) => sameAthlete(personFromParts(a && a.name, a), selected, entry));
      if (!found) return null;
      const athleteId = found.id;
      let index = 0;
      for (const pool of (json.pools || [])) {
        const matches = pool.round_robin_matches || [];
        for (let i = 0; i < matches.length; i += 1) {
          const m = matches[i];
          const ids = [m.aka_id, m.ao_id, m.aka_competitor_id, m.ao_competitor_id]
            .map((v) => (v == null ? '' : String(v)));
          if (ids.includes(String(athleteId))) {
            return {
              matchIndex: index + i,
              matchNumber: parseMatchNumber(m.match_id || m.draw_label, index + i),
              label: m.match_id || m.draw_label || `Match ${index + i + 1}`,
              poolId: pool.pool_id || ''
            };
          }
        }
        index += matches.length;
      }
      return { matchIndex: 0, matchNumber: 1, label: 'Pool' };
    }

    const matches = json.matches || [];
    let best = null;
    matches.forEach((match, index) => {
      const aka = sidePerson(match && match.aka);
      const ao = sidePerson(match && match.ao);
      if (!sameAthlete(aka, selected, entry) && !sameAthlete(ao, selected, entry)) return;
      const number = parseMatchNumber(match.draw_label || match.match_id, index);
      if (!best || number < best.matchNumber) {
        best = {
          matchIndex: index,
          matchNumber: number,
          label: match.draw_label || match.match_id || `Match ${number}`
        };
      }
    });
    if (best) return best;

    const competitors = json.competitors || [];
    const competitorHit = competitors.findIndex(
      (c) => sameAthlete(personFromParts(c && c.name, c), selected, entry)
    );
    if (competitorHit >= 0) {
      return {
        matchIndex: competitorHit,
        matchNumber: competitorHit + 1,
        label: 'Draw'
      };
    }
    return null;
  }

  function buildAthleteIndex(schedule, individuals) {
    const map = new Map();
    const addPerson = (athlete) => {
      if (!athlete) return;
      if (isRosterName(athlete.name) || isRosterName(athlete.last_name)) return;
      const person = {
        name: String(athlete.full_name || athlete.name || '').trim(),
        team: String(athlete.team || athlete.club || '').trim(),
        first_name: String(athlete.first_name || '').trim(),
        last_name: String(athlete.last_name || '').trim(),
        full_name: String(athlete.full_name || '').trim(),
        compact_name: String(athlete.compact_name || '').trim(),
        gender: String(athlete.gender || '').trim(),
        dob: athlete.dob || null
      };
      if (!person.name) return;
      if (!person.full_name) person.full_name = person.name;
      if (!person.last_name) {
        const parsed = parsePersonName(person.name);
        person.last_name = parsed.last;
        if (!person.first_name) person.first_name = parsed.first;
      }
      const key = athleteKey(person);
      if (!map.has(key)) map.set(key, person);
    };

    // Prefer registered individuals so search is always people, never team rosters.
    (individuals || []).forEach(addPerson);
    if (!map.size) {
      (schedule.catalog || []).forEach((entry) => collectAthletesFromEntry(entry, map));
    }
    return Array.from(map.values()).sort((a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (byName) return byName;
      return String(a.team || '').localeCompare(String(b.team || ''));
    });
  }

  function isTeamEventEntry(entry) {
    const key = String(entry && entry.event_key || '').toLowerCase();
    if (key.startsWith('team_') || key === 'pre_arranged_sparring') return true;
    return /team|pre-?arranged/i.test(String(entry && entry.division_name || ''));
  }

  function athleteScheduleRows(schedule, selected) {
    const rows = [];
    const days = schedule.days || [];
    const placements = schedule.placements || {};
    const scratchIds = new Set((schedule.scratch_ids || []).map((id) => String(id)));
    const matchDurations = schedule.match_durations || {};
    const bufferDurations = schedule.buffer_durations || {};

    (schedule.catalog || []).forEach((entry) => {
      const hit = firstMatchForAthlete(entry, selected);
      if (!hit && !entryContainsAthlete(entry, selected)) return;
      const teamEvent = isTeamEventEntry(entry);
      const matchInfo = hit || {
        matchIndex: 0,
        matchNumber: 1,
        label: teamEvent ? 'Team bout' : 'Division'
      };
      if (teamEvent && hit && hit.label && !/team/i.test(hit.label)) {
        matchInfo.label = `Team bout (${hit.label})`;
      }

      const id = String(entry.id || '');
      const placement = placementForDivision(placements, id, matchInfo.poolId);
      const onScratch = scratchIds.has(id);
      const matchMinutes = Number(matchDurations[id] || DEFAULT_MATCH_MINUTES) || 0;
      const bufferMinutes = Number(bufferDurations[id] || DEFAULT_BUFFER_MINUTES) || 0;

      if (!placement) {
        rows.push({
          divisionId: id,
          divisionName: entry.division_name || entry.id || 'Division',
          dayName: onScratch ? 'Scratch pad' : 'Not scheduled yet',
          ring: '—',
          divisionStart: '—',
          divisionEnd: '—',
          estimatedStart: '—',
          estimatedEnd: '—',
          matchNumber: matchInfo.matchNumber,
          matchLabel: matchInfo.label,
          scheduled: false,
          sortKey: 1e9 + matchInfo.matchIndex
        });
        return;
      }

      const day = days[Number(placement.day_index) || 0] || { name: 'Day 1', start_time: '08:00' };
      const dayStart = parseHhmm(day.start_time) || 8 * 60;
      const startOffset = Number(placement.start_offset_minutes || 0) || 0;
      const blockDuration = displayDurationMinutes(entry, matchDurations, bufferDurations);
      const divisionStart = dayStart + startOffset;
      const divisionEnd = divisionStart + blockDuration;
      const estStart = divisionStart + matchInfo.matchIndex * (matchMinutes + bufferMinutes);
      const estEnd = estStart + Math.max(matchMinutes, 1);

      rows.push({
        divisionId: id,
        divisionName: entry.division_name || entry.id || 'Division',
        dayName: day.name || `Day ${(Number(placement.day_index) || 0) + 1}`,
        ring: (Number(placement.ring_index) || 0) + 1,
        divisionStart: formatHhmm(divisionStart),
        divisionEnd: formatHhmm(divisionEnd),
        estimatedStart: formatHhmm(estStart),
        estimatedEnd: formatHhmm(estEnd),
        matchNumber: matchInfo.matchNumber,
        matchLabel: matchInfo.label,
        scheduled: true,
        sortKey: divisionStart + matchInfo.matchIndex * 0.01
      });
    });

    rows.sort((a, b) => a.sortKey - b.sortKey);
    return rows;
  }

  function setStatus(message, isError) {
    if (!els.statusMessage) return;
    els.statusMessage.textContent = message || '';
    els.statusMessage.dataset.error = isError ? '1' : '0';
  }

  function hideSuggestions() {
    if (!els.athleteSuggestions) return;
    els.athleteSuggestions.hidden = true;
    els.athleteSuggestions.innerHTML = '';
    state.activeSuggestionIndex = -1;
  }

  function clearResult() {
    if (els.athleteResult) els.athleteResult.hidden = true;
    if (els.athleteDivisions) els.athleteDivisions.innerHTML = '';
  }

  function renderSuggestions(query) {
    const q = norm(query);
    if (!q) {
      hideSuggestions();
      clearResult();
      return;
    }

    const matches = state.athletes
      .filter((athlete) => athleteSearchHaystack(athlete).includes(q))
      .slice(0, 40);
    els.athleteSuggestions.innerHTML = '';

    if (!matches.length) {
      const empty = document.createElement('li');
      empty.className = 'digital-id-suggestion-empty';
      empty.textContent = t('landing.noData');
      els.athleteSuggestions.appendChild(empty);
      els.athleteSuggestions.hidden = false;
      state.activeSuggestionIndex = -1;
      return;
    }

    matches.forEach((athlete, index) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'digital-id-suggestion';
      btn.dataset.index = String(index);
      const displayName = athlete.full_name || athlete.name || '';
      btn.dataset.name = displayName;
      btn.dataset.team = athlete.team || '';
      btn.dataset.firstName = athlete.first_name || '';
      btn.dataset.lastName = athlete.last_name || '';
      btn.dataset.fullName = athlete.full_name || displayName;
      btn.dataset.compactName = athlete.compact_name || '';
      btn.innerHTML =
        `<span class="digital-id-suggestion-name">${escapeHtml(displayName)}</span>` +
        `<span class="digital-id-suggestion-meta">${escapeHtml(athlete.team || 'no team')}</span>`;
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selectAthlete(athlete);
      });
      li.appendChild(btn);
      els.athleteSuggestions.appendChild(li);
    });

    els.athleteSuggestions.hidden = false;
    state.activeSuggestionIndex = -1;
  }

  function updateActiveSuggestion(nextIndex) {
    const buttons = Array.from(els.athleteSuggestions.querySelectorAll('.digital-id-suggestion'));
    if (!buttons.length) return;
    state.activeSuggestionIndex = (nextIndex + buttons.length) % buttons.length;
    buttons.forEach((btn, idx) => {
      btn.classList.toggle('active', idx === state.activeSuggestionIndex);
    });
    buttons[state.activeSuggestionIndex].scrollIntoView({ block: 'nearest' });
  }

  function selectAthlete(athlete) {
    const selected = {
      name: String(athlete && (athlete.full_name || athlete.name) || '').trim(),
      team: String(athlete && athlete.team || '').trim(),
      first_name: String(athlete && athlete.first_name || '').trim(),
      last_name: String(athlete && athlete.last_name || '').trim(),
      full_name: String(athlete && (athlete.full_name || athlete.name) || '').trim(),
      compact_name: String(athlete && athlete.compact_name || '').trim()
    };
    if (!selected.name) return;
    if (!selected.last_name) {
      const parsed = parsePersonName(selected.name);
      selected.last_name = parsed.last;
      if (!selected.first_name) selected.first_name = parsed.first;
    }
    if (!selected.compact_name && selected.first_name && selected.last_name) {
      selected.compact_name = `${selected.first_name.charAt(0).toUpperCase()}. ${selected.last_name}`;
    }

    els.athleteSearch.value = formatAthleteLabel(selected);
    hideSuggestions();
    const rows = athleteScheduleRows(state.schedule, selected);
    els.selectedAthleteName.textContent = formatAthleteLabel(selected);
    els.athleteDivisions.innerHTML = '';

    if (!rows.length) {
      els.athleteDivisions.innerHTML =
        '<div class="digital-id-card"><p>No scheduled divisions found for this athlete yet.</p></div>';
    } else {
      rows.forEach((row) => {
        const card = document.createElement('article');
        card.className = 'digital-id-card';
        const pdfHref = row.divisionId
          ? `/api/live-schedule/${encodeURIComponent(state.clientId)}/${encodeURIComponent(state.eventId)}/draws/${encodeURIComponent(row.divisionId)}.pdf`
          : '';
        const pdfLink = pdfHref
          ? `<p><a href="${escapeHtml(pdfHref)}" target="_blank" rel="noopener">View draw PDF</a></p>`
          : '';
        if (row.scheduled) {
          card.innerHTML =
            `<h3>${escapeHtml(row.divisionName)}</h3>` +
            `<p><strong>Day:</strong> ${escapeHtml(row.dayName)}</p>` +
            `<p><strong>Ring:</strong> ${escapeHtml(String(row.ring))}</p>` +
            `<p><strong>Division window:</strong> ${escapeHtml(row.divisionStart)} – ${escapeHtml(row.divisionEnd)}</p>` +
            `<p><strong>Your match:</strong> ${escapeHtml(row.matchLabel || `Match ${row.matchNumber}`)}` +
            ` (Estimated bout time: ${escapeHtml(row.estimatedStart)} – ${escapeHtml(row.estimatedEnd)})</p>` +
            pdfLink;
        } else {
          card.innerHTML =
            `<h3>${escapeHtml(row.divisionName)}</h3>` +
            `<p><strong>Status:</strong> ${escapeHtml(row.dayName)}</p>` +
            `<p><strong>Your match:</strong> ${escapeHtml(row.matchLabel || `Match ${row.matchNumber}`)}</p>` +
            `<p>Ring and bout times will appear once this division is placed on the live schedule.</p>` +
            pdfLink;
        }
        els.athleteDivisions.appendChild(card);
      });
    }

    els.athleteResult.hidden = false;
    setStatus(`${rows.length} division${rows.length === 1 ? '' : 's'} found.`);
    logInteraction('digital_id_athlete_selected', {
      eventId: state.eventId,
      clientId: state.clientId,
      athleteName: selected.name,
      divisionCount: rows.length
    });
  }

  function formatEventMeta(event) {
    if (!event) return '';
    const parts = [];
    if (event.dateStart || event.event_date_start || event.eventDateStart) {
      const raw = event.dateStart || event.event_date_start || event.eventDateStart;
      const iso = raw instanceof Date ? raw.toISOString() : String(raw).trim();
      const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
      const date = match
        ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
        : new Date(iso);
      if (!Number.isNaN(date.getTime())) {
        parts.push(date.toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric'
        }));
      }
    }
    if (event.location || event.event_location || event.eventLocation) {
      parts.push(event.location || event.event_location || event.eventLocation);
    }
    return parts.join(' · ');
  }

  async function loadSchedule() {
    const route = parseRoute();
    state.clientId = route.clientId;
    state.eventId = route.eventId;

    if (!state.clientId || !state.eventId) {
      els.eventTitle.textContent = 'Invalid link';
      setStatus('This page needs a valid event link: /digital-id/{clientId}/{eventId}', true);
      return;
    }

    try {
      const res = await fetch(
        `/api/live-schedule/${encodeURIComponent(state.clientId)}/${encodeURIComponent(state.eventId)}`
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Unable to load schedule.');
      }

      state.event = body.event || null;
      state.schedule = body.state || null;
      state.athletes = buildAthleteIndex(state.schedule || {}, body.individuals || []);

      els.eventTitle.textContent =
        (state.event && (state.event.name || state.event.event_name || state.event.eventName))
        || 'Event schedule';
      els.eventMeta.textContent = formatEventMeta(state.event);
      els.athleteSearch.disabled = false;
      setStatus(
        state.athletes.length
          ? `Ready — ${state.athletes.length} athlete${state.athletes.length === 1 ? '' : 's'} available to search.`
          : 'Schedule loaded, but no athlete names were found yet.'
      );
      logInteraction('page_view', {
        description: 'Digital ID page loaded',
        eventId: state.eventId,
        clientId: state.clientId,
        athleteCount: state.athletes.length
      });
    } catch (err) {
      els.eventTitle.textContent = 'Schedule unavailable';
      setStatus(err.message || 'Unable to load schedule.', true);
      logInteraction('digital_id_load_error', {
        eventId: state.eventId,
        clientId: state.clientId,
        error: err.message || 'unknown'
      });
    }
  }

  function bindEvents() {
    els.athleteSearch.addEventListener('input', () => {
      clearResult();
      renderSuggestions(els.athleteSearch.value);
    });

    els.athleteSearch.addEventListener('keydown', (e) => {
      if (els.athleteSuggestions.hidden) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        updateActiveSuggestion(state.activeSuggestionIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        updateActiveSuggestion(state.activeSuggestionIndex - 1);
      } else if (e.key === 'Enter') {
        const buttons = els.athleteSuggestions.querySelectorAll('.digital-id-suggestion');
        if (!buttons.length) return;
        e.preventDefault();
        const idx = state.activeSuggestionIndex >= 0 ? state.activeSuggestionIndex : 0;
        const btn = buttons[idx];
        if (btn) {
          selectAthlete({
            name: btn.dataset.name || '',
            team: btn.dataset.team || '',
            first_name: btn.dataset.firstName || '',
            last_name: btn.dataset.lastName || '',
            full_name: btn.dataset.fullName || '',
            compact_name: btn.dataset.compactName || ''
          });
        }
      } else if (e.key === 'Escape') {
        hideSuggestions();
      }
    });

    document.addEventListener('click', (e) => {
      if (!els.athleteSearch.contains(e.target) && !els.athleteSuggestions.contains(e.target)) {
        hideSuggestions();
      }
    });
  }

  bindEvents();
  loadSchedule();
}());
