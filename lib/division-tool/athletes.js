const { EVENT_COLUMNS } = require('./constants');
const {
  rankInRange,
  genderMatches,
  computeAgeYears,
  normalizeWeightClass,
  normalizeHeightClass,
  patternEventSkipsWeight
} = require('./utils');

function normalizeAthletesFromRows(rows) {
  return (rows || []).map((row, index) => {
    const registrationId = Number(row.id);
    const athlete = {
      _index: Number.isFinite(registrationId) && registrationId > 0 ? registrationId : index,
      first_name: String(row.first_name || '').trim(),
      last_name: String(row.last_name || '').trim(),
      dob: row.dob || null,
      rank: String(row.rank || '').trim(),
      gender: String(row.gender || '').trim(),
      weight_kg: row.weight_kg != null ? Number(row.weight_kg) : null,
      height_cm: row.height_cm != null ? Number(row.height_cm) : null,
      team_name_or_country: String(row.team_name_or_country || '').trim(),
      team_name_or_country_dirty: String(row.team_name_or_country || '').trim()
    };
    EVENT_COLUMNS.forEach((col) => {
      athlete[col] = Number(row[col] || 0) === 1 ? 1 : 0;
      athlete[`${col}_assigned`] = 0;
    });
    return athlete;
  });
}

function normNameKey(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

/** Compact draw label: "Wooju Yang" → "W. Yang". */
function compactPersonName(firstName, lastName) {
  const first = String(firstName || '').trim();
  const last = String(lastName || '').trim();
  if (!first && !last) return '';
  if (!first) return last;
  if (!last) return first;
  return `${first.charAt(0).toUpperCase()}. ${last}`;
}

/** Compact a stored competitor label; leave comma/paren team rosters alone. */
function compactStoredCompetitorName(name, allAthletes) {
  const text = String(name || '').trim();
  if (!text) return '';
  if (/^\([^)]+\)$/.test(text) || text.includes(',')) {
    return formatTeamRosterDisplay(text, allAthletes);
  }
  if (/^[A-Za-z]\.\s+\S/.test(text)) return text;
  const parts = text.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return text;
  return compactPersonName(parts[0], parts.slice(1).join(' '));
}

function isTeamRegistration(row) {
  const first = String(row?.first_name || '').trim();
  const last = String(row?.last_name || '').trim();
  const team = String(row?.team_name_or_country || row?.team || row?.club || '').trim();
  if (/^\([^)]+\)$/.test(last)) return true;
  if (team && first && first.toLowerCase() === team.toLowerCase() && last.includes(',')) return true;
  return false;
}

function parseRosterMemberTokens(text) {
  let raw = String(text || '').trim();
  const wrapped = /^\(([^)]+)\)$/.exec(raw);
  if (wrapped) raw = wrapped[1].trim();
  if (!raw) return [];
  return raw.split(',').map((part) => part.trim()).filter(Boolean);
}

function indexIndividualsByLastName(athletes) {
  const map = new Map();
  (athletes || []).forEach((row) => {
    if (!row || isTeamRegistration(row)) return;
    const last = String(row.last_name || '').trim();
    if (!last) return;
    const key = normNameKey(last);
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  });
  return map;
}

function resolveRosterMemberLabel(token, individualsByLast) {
  const raw = String(token || '').trim();
  if (!raw) return '';
  const initialForm = /^([A-Za-z])\.\s+(.+)$/.exec(raw);
  if (initialForm) {
    return `${initialForm[1].toUpperCase()}. ${initialForm[2].trim()}`;
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return compactPersonName(parts[0], parts.slice(1).join(' '));
  }

  const key = normNameKey(raw);
  let hits = individualsByLast.get(key) || [];
  if (!hits.length) {
    for (const [lastKey, rows] of individualsByLast.entries()) {
      if (lastKey.startsWith(key) || key.startsWith(lastKey)) {
        hits = hits.concat(rows);
      }
    }
  }
  if (hits.length === 1) {
    return compactPersonName(hits[0].first_name, hits[0].last_name);
  }
  return raw;
}

function formatTeamRosterDisplay(memberText, allAthletes) {
  const tokens = parseRosterMemberTokens(memberText);
  if (!tokens.length) return String(memberText || '').trim();
  const byLast = indexIndividualsByLastName(allAthletes);
  return tokens.map((token) => resolveRosterMemberLabel(token, byLast)).join(', ');
}

/**
 * Team registrations store club in first_name + team_name_or_country, and
 * members in last_name as "(A, B, ...)". Use members-only for the competitor
 * name so the club is not repeated next to the team/country field.
 * Individuals render as first initial + last name for compact draws.
 */
function competitorDisplayName(firstName, lastName, teamName, allAthletes) {
  const first = String(firstName || '').trim();
  const last = String(lastName || '').trim();
  const team = String(teamName || '').trim();
  const membersOnly = /^\(([^)]+)\)$/.exec(last);
  if (
    membersOnly
    && team
    && first
    && first.toLowerCase() === team.toLowerCase()
  ) {
    return formatTeamRosterDisplay(membersOnly[1], allAthletes);
  }
  if (last.includes(',') && team && first && first.toLowerCase() === team.toLowerCase()) {
    return formatTeamRosterDisplay(last, allAthletes);
  }
  return compactPersonName(first, last);
}

function extractCompetitors(athletes, allAthletes) {
  const lookup = allAthletes || athletes;
  return (athletes || []).map((row) => {
    const first = String(row.first_name || '').trim();
    const last = String(row.last_name || '').trim();
    const team = String(row.team_name_or_country || '').trim();
    const pdfTeam = String(row.team_name_or_country_dirty || row.team_name_or_country || '').trim();
    return {
      name: competitorDisplayName(first, last, team, lookup),
      team,
      pdf_team: pdfTeam
    };
  });
}

function athleteSnapshot(athlete, refDate, allAthletes) {
  const age = computeAgeYears(athlete.dob, refDate);
  return {
    index: athlete._index,
    name: competitorDisplayName(
      athlete.first_name,
      athlete.last_name,
      athlete.team_name_or_country,
      allAthletes
    ),
    first_name: athlete.first_name,
    last_name: athlete.last_name,
    dob: athlete.dob,
    age: age != null ? Math.floor(age * 10) / 10 : null,
    weight_kg: athlete.weight_kg,
    height_cm: athlete.height_cm,
    rank: athlete.rank,
    gender: athlete.gender,
    club: athlete.team_name_or_country,
    team: athlete.team_name_or_country
  };
}

function isLmhUnresolvedPlaceholder(leaf) {
  return (
    String(leaf.event_key || '') === 'individual_sparring' &&
    normalizeWeightClass(leaf.weight_class) &&
    leaf.weight_min == null &&
    leaf.weight_max == null
  );
}

function isSmtUnresolvedPlaceholder(leaf) {
  return (
    normalizeHeightClass(leaf.height_class) &&
    leaf.height_min == null &&
    leaf.height_max == null
  );
}

function filterAthletesForLeaf(athletes, leaf, options = {}) {
  const { skipAssigned = false, refDate = null } = options;
  const eventKey = String(leaf.event_key || '').trim();
  let manualIndices = new Set((leaf.manual_include_indices || []).map((x) => Number(x)));

  let idOnly = Boolean(leaf.id_only_membership);
  if (idOnly && manualIndices.size > 0) {
    // resolved manual IDs
  } else if (idOnly && isLmhUnresolvedPlaceholder(leaf)) {
    idOnly = false;
  } else if (idOnly && isSmtUnresolvedPlaceholder(leaf)) {
    idOnly = false;
  }

  if (idOnly) {
    let filtered = athletes.filter((a) => manualIndices.has(a._index));
    if (eventKey) {
      filtered = filtered.filter((a) => Number(a[eventKey]) === 1);
    }
    return filtered;
  }

  let filtered = athletes.slice();
  if (eventKey) {
    filtered = filtered.filter((a) => Number(a[eventKey]) === 1);
    if (skipAssigned) {
      filtered = filtered.filter((a) => Number(a[`${eventKey}_assigned`] || 0) !== 1);
    }
  }

  const gender = String(leaf.gender || 'MIXED').trim().toUpperCase();
  if (gender === 'M' || gender === 'F') {
    filtered = filtered.filter((a) => genderMatches(a.gender, new Set([gender])));
  } else if (gender === 'MIXED') {
    // Mixed divisions are for mixed (X) teams only — not an open M/F bucket.
    filtered = filtered.filter((a) => genderMatches(a.gender, new Set(['MIXED'])));
  }

  const ageMin = leaf.age_min;
  const ageMax = leaf.age_max;
  if (ageMin != null || ageMax != null) {
    filtered = filtered.filter((a) => {
      const age = computeAgeYears(a.dob, refDate);
      if (age == null) return false;
      if (ageMin != null && age < Number(ageMin)) return false;
      if (ageMax != null && age > Number(ageMax)) return false;
      return true;
    });
  }

  const rankMin = String(leaf.rank_min || '').trim();
  const rankMax = String(leaf.rank_max || '').trim();
  if (rankMin || rankMax) {
    filtered = filtered.filter((a) => rankInRange(a.rank, rankMin, rankMax));
  }

  if (eventKey === 'individual_sparring' && !patternEventSkipsWeight(eventKey)) {
    const wMin = leaf.weight_min;
    const wMax = leaf.weight_max;
    const weightClass = normalizeWeightClass(leaf.weight_class);
    const applyKg = (wMin != null || wMax != null) && !(weightClass && wMin == null && wMax == null);
    if (applyKg) {
      filtered = filtered.filter((a) => {
        const w = Number(a.weight_kg);
        if (Number.isNaN(w)) return false;
        if (wMin != null && w < Number(wMin)) return false;
        if (wMax != null && w > Number(wMax)) return false;
        return true;
      });
    }
  }

  const hMin = leaf.height_min;
  const hMax = leaf.height_max;
  const heightClass = normalizeHeightClass(leaf.height_class);
  const applyCm = (hMin != null || hMax != null) && !(heightClass && hMin == null && hMax == null);
  if (applyCm) {
    filtered = filtered.filter((a) => {
      const h = Number(a.height_cm);
      if (Number.isNaN(h)) return false;
      if (hMin != null && h < Number(hMin)) return false;
      if (hMax != null && h > Number(hMax)) return false;
      return true;
    });
  }

  if (manualIndices.size > 0) {
    const forced = athletes.filter((a) => {
      if (!manualIndices.has(a._index)) return false;
      if (eventKey && Number(a[eventKey]) !== 1) return false;
      return true;
    });
    const seen = new Set(filtered.map((a) => a._index));
    forced.forEach((a) => {
      if (!seen.has(a._index)) {
        filtered.push(a);
        seen.add(a._index);
      }
    });
  }

  return filtered;
}

function athletesByIndices(athletes, indices) {
  const map = new Map(athletes.map((a) => [a._index, a]));
  return (indices || [])
    .map((idx) => map.get(Number(idx)))
    .filter(Boolean);
}

module.exports = {
  normalizeAthletesFromRows,
  compactPersonName,
  compactStoredCompetitorName,
  isTeamRegistration,
  parseRosterMemberTokens,
  formatTeamRosterDisplay,
  competitorDisplayName,
  extractCompetitors,
  athleteSnapshot,
  filterAthletesForLeaf,
  athletesByIndices,
  isLmhUnresolvedPlaceholder,
  isSmtUnresolvedPlaceholder
};
