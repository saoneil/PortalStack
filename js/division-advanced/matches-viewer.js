/**
 * Read-only pan/zoom matches viewer (combined_app division-viewer style).
 * Driven by portal draw catalog entry.json_data — no scoring edits.
 */

import { athleteDisplayName, fullNameForStoredLabel } from './ui.js';

const MATCH_W_MIN = 280;
const MATCH_W_MAX = 520;
const MATCH_H_MIN = 118;
const H_GAP = 72;
const V_GAP = 28;
const PAD = 36;
const HEADER_H = 28;

let panX = 0;
let panY = 0;
let zoom = 1;
let dragging = false;
let dragStartX = 0;
let dragStartY = 0;
let panStartX = 0;
let panStartY = 0;
let viewerAthletes = [];
const DEFAULT_VIEWER_TARGETS = {
  viewportId: 'drawMatchesViewport',
  contentId: 'drawMatchesContent',
  hintId: 'drawMatchesHint',
  zoomInId: 'matchesZoomIn',
  zoomOutId: 'matchesZoomOut',
  zoomFitId: 'matchesZoomFit',
  emptyHint: 'select a draw to view.'
};
let viewerTargets = { ...DEFAULT_VIEWER_TARGETS };
const boundViewports = new Set();

function resolveViewerTargets(targets) {
  viewerTargets = { ...DEFAULT_VIEWER_TARGETS, ...(targets && typeof targets === 'object' ? targets : {}) };
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeType(entry) {
  const json = parseDrawJson(entry);
  const raw = String(entry?.division_type || json?.division_type || '').toLowerCase();
  if (raw.includes('single')) return 'se';
  if (raw.includes('round')) return 'rr';
  if (raw.includes('premier')) return 'pl';
  if (raw.includes('list')) return 'list';
  return '';
}

function sideLabel(side, athletesById) {
  if (!side || typeof side !== 'object') return { name: 'TBD', team: '' };
  if (side.bye) return { name: 'BYE', team: '' };
  if (side.competitor) {
    return {
      name: fullNameForStoredLabel(side.competitor.name || 'TBD', viewerAthletes),
      team: side.competitor.country_dirty || side.competitor.country || ''
    };
  }
  if (side.name) {
    return { name: fullNameForStoredLabel(side.name, viewerAthletes), team: side.country_dirty || side.country || '' };
  }
  if (side.source_match_id) {
    return { name: `Winner of ${side.source_match_id}`, team: '' };
  }
  if (side.match_id) {
    const kind = side.result === 'loser' ? 'Loser' : 'Winner';
    return { name: `${kind} of ${side.match_id}`, team: '' };
  }
  if (side.pool_id != null) {
    return { name: `${side.pool_id} #${side.pool_rank || 1}`, team: '' };
  }
  if (side.competitor_id != null && athletesById) {
    const a = athletesById.get(String(side.competitor_id));
    if (a) {
      return {
        name: athleteDisplayName(a) || fullNameForStoredLabel(a.name || 'TBD', viewerAthletes),
        team: a.country_dirty || a.country || a.team || ''
      };
    }
  }
  return { name: 'TBD', team: '' };
}

function matchBoxHtml(label, aka, ao) {
  return `
    <div class="mv-match-box">
      <div class="mv-match-label">${escapeHtml(label || '')}</div>
      <div class="mv-athletes">
        <div class="mv-athlete mv-red">
          <div class="mv-name">${escapeHtml(aka.name)}</div>
          ${aka.team ? `<div class="mv-team">${escapeHtml(aka.team)}</div>` : ''}
        </div>
        <div class="mv-athlete mv-blue">
          <div class="mv-name">${escapeHtml(ao.name)}</div>
          ${ao.team ? `<div class="mv-team">${escapeHtml(ao.team)}</div>` : ''}
        </div>
      </div>
    </div>
  `;
}

function matchBoxWidth(aka, ao) {
  const longest = Math.max(
    String(aka?.name || '').length,
    String(ao?.name || '').length,
    String(aka?.team || '').length,
    String(ao?.team || '').length,
    1
  );
  return Math.min(MATCH_W_MAX, Math.max(MATCH_W_MIN, Math.ceil(longest * 7.2) + 48));
}

function createMatchEl(label, aka, ao, width) {
  const el = document.createElement('div');
  el.className = 'mv-match-abs';
  el.style.width = `${width}px`;
  el.style.height = 'auto';
  el.innerHTML = matchBoxHtml(label, aka, ao);
  return el;
}

function measureMatchEl(el) {
  el.style.height = 'auto';
  const h = Math.max(MATCH_H_MIN, el.offsetHeight || MATCH_H_MIN);
  el.style.height = `${h}px`;
  return {
    w: el.offsetWidth || parseFloat(el.style.width) || MATCH_W_MIN,
    h
  };
}

function applyTransform() {
  const content = document.getElementById(viewerTargets.contentId);
  if (!content) return;
  content.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
}

function setHint(text, show) {
  const hint = document.getElementById(viewerTargets.hintId);
  const viewport = document.getElementById(viewerTargets.viewportId);
  if (hint) {
    hint.textContent = text || '';
    hint.hidden = !show;
  }
  if (viewport) viewport.hidden = Boolean(show);
}

function fitToViewport(width, height) {
  const viewport = document.getElementById(viewerTargets.viewportId);
  if (!viewport || viewport.hidden || !width || !height) return;
  const vw = Math.max(120, viewport.clientWidth - 24);
  const vh = Math.max(120, viewport.clientHeight - 24);
  zoom = Math.min(1.2, Math.max(0.25, Math.min(vw / width, vh / height)));
  panX = (vw - width * zoom) / 2 + 8;
  panY = (vh - height * zoom) / 2 + 8;
  applyTransform();
}

function fitAfterLayout(width, height) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => fitToViewport(width, height));
  });
}

function parseDrawJson(entry) {
  let json = entry?.json_data;
  if (typeof json === 'string') {
    try { json = JSON.parse(json); } catch (_) { return null; }
  }
  return json && typeof json === 'object' ? json : null;
}

function entryHasAthletes(entry) {
  if (Number(entry?.athlete_count || 0) > 0) return true;
  if (Array.isArray(entry?.athletes) && entry.athletes.length) return true;
  return Array.isArray(entry?.athlete_indices) && entry.athlete_indices.length > 0;
}

function renderList(content, json) {
  const athletes = json.rows || json.athletes || json.competitors || [];
  const rows = athletes.map((a, i) => {
    const name = athleteDisplayName(a) || fullNameForStoredLabel(a.name || '', viewerAthletes) || '—';
    const team = a.team || a.country || a.club || '';
    return `<tr><td>${i + 1}</td><td>${escapeHtml(name)}</td><td>${escapeHtml(team)}</td></tr>`;
  }).join('');
  content.innerHTML = `
    <div class="mv-list-wrap">
      <table class="mv-list-table">
        <thead><tr><th>#</th><th>athlete</th><th>team</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="3">no athletes</td></tr>'}</tbody>
      </table>
    </div>
  `;
  const wrap = content.querySelector('.mv-list-wrap');
  fitAfterLayout(wrap?.offsetWidth || 400, wrap?.offsetHeight || 200);
}

function renderRoundRobin(content, json) {
  const matches = json.matches || [];
  const prepared = matches.map((m, i) => {
    const aka = sideLabel(m.aka);
    const ao = sideLabel(m.ao);
    return {
      label: m.draw_label || `Match ${i + 1}`,
      aka,
      ao,
      width: matchBoxWidth(aka, ao)
    };
  });
  const matchW = prepared.length
    ? Math.max(...prepared.map((p) => p.width))
    : MATCH_W_MIN;
  const cols = Math.max(1, Math.ceil(Math.sqrt(matches.length || 1)));
  const rows = Math.max(1, Math.ceil(matches.length / cols));
  const host = document.createElement('div');
  host.className = 'mv-bracket';
  host.style.width = `${PAD * 2 + cols * matchW + (cols - 1) * H_GAP}px`;
  host.style.height = '1px';

  const els = prepared.map((p) => {
    const el = createMatchEl(p.label, p.aka, p.ao, matchW);
    host.appendChild(el);
    return el;
  });

  content.innerHTML = '';
  content.appendChild(host);

  const heights = els.map((el) => measureMatchEl(el).h);
  const rowHeights = [];
  for (let r = 0; r < rows; r++) {
    let maxH = MATCH_H_MIN;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (i < heights.length) maxH = Math.max(maxH, heights[i]);
    }
    rowHeights.push(maxH);
  }

  let y = PAD;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!els[i]) continue;
      els[i].style.left = `${PAD + c * (matchW + H_GAP)}px`;
      els[i].style.top = `${y}px`;
      els[i].style.height = `${rowHeights[r]}px`;
    }
    y += rowHeights[r] + V_GAP;
  }

  const width = PAD * 2 + cols * matchW + Math.max(0, cols - 1) * H_GAP;
  const height = Math.max(PAD * 2 + MATCH_H_MIN, y - V_GAP + PAD);
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  fitAfterLayout(width, height);
}

function renderSingleElim(content, json) {
  const matches = json.matches || [];
  const rounds = [...(json.rounds || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const byRound = new Map();
  rounds.forEach((r) => byRound.set(r.round_id, []));
  matches.forEach((m) => {
    const key = m.round_id || 'R1';
    if (!byRound.has(key)) byRound.set(key, []);
    byRound.get(key).push(m);
  });
  const roundIds = rounds.length
    ? rounds.map((r) => r.round_id)
    : [...byRound.keys()];

  const preparedById = {};
  let matchW = MATCH_W_MIN;
  roundIds.forEach((rid, col) => {
    const list = (byRound.get(rid) || []).slice().sort((a, b) => {
      const na = parseInt(String(a.match_id || '').replace(/\D/g, ''), 10) || 0;
      const nb = parseInt(String(b.match_id || '').replace(/\D/g, ''), 10) || 0;
      return na - nb;
    });
    list.forEach((m, i) => {
      const id = m.match_id || `M${col}-${i}`;
      const aka = sideLabel(m.aka);
      const ao = sideLabel(m.ao);
      const width = matchBoxWidth(aka, ao);
      matchW = Math.max(matchW, width);
      preparedById[id] = {
        id,
        match: m,
        label: m.match_id || `Match ${i + 1}`,
        aka,
        ao,
        col,
        index: i
      };
    });
  });

  const host = document.createElement('div');
  host.className = 'mv-bracket';
  host.style.width = `${PAD * 2 + Math.max(1, roundIds.length) * matchW + Math.max(0, roundIds.length - 1) * H_GAP}px`;
  host.style.height = '1px';

  roundIds.forEach((rid, col) => {
    const round = rounds.find((r) => r.round_id === rid);
    const header = document.createElement('div');
    header.className = 'mv-round-header';
    header.style.left = `${PAD + col * (matchW + H_GAP)}px`;
    header.style.top = `${PAD / 2}px`;
    header.style.width = `${matchW}px`;
    header.textContent = round?.name || rid;
    host.appendChild(header);
  });

  const elById = {};
  Object.values(preparedById).forEach((p) => {
    const el = createMatchEl(p.label, p.aka, p.ao, matchW);
    host.appendChild(el);
    elById[p.id] = el;
  });

  content.innerHTML = '';
  content.appendChild(host);

  const sizeById = {};
  Object.keys(elById).forEach((id) => {
    sizeById[id] = measureMatchEl(elById[id]);
  });

  const positions = {};
  roundIds.forEach((rid, col) => {
    const list = (byRound.get(rid) || []).slice().sort((a, b) => {
      const na = parseInt(String(a.match_id || '').replace(/\D/g, ''), 10) || 0;
      const nb = parseInt(String(b.match_id || '').replace(/\D/g, ''), 10) || 0;
      return na - nb;
    });
    let yCursor = PAD + HEADER_H;
    list.forEach((m, i) => {
      const id = m.match_id || `M${col}-${i}`;
      const size = sizeById[id] || { w: matchW, h: MATCH_H_MIN };
      let y;
      if (col === 0) {
        y = yCursor;
        yCursor += size.h + V_GAP;
      } else {
        const srcA = m.aka?.source_match_id;
        const srcB = m.ao?.source_match_id;
        const pa = srcA ? positions[srcA] : null;
        const pb = srcB ? positions[srcB] : null;
        const midA = pa ? pa.y + pa.h / 2 : null;
        const midB = pb ? pb.y + pb.h / 2 : null;
        let mid;
        if (midA != null && midB != null) mid = (midA + midB) / 2;
        else if (midA != null) mid = midA;
        else if (midB != null) mid = midB;
        else mid = PAD + HEADER_H + i * (MATCH_H_MIN + V_GAP) + MATCH_H_MIN / 2;
        y = mid - size.h / 2;
      }
      positions[id] = {
        x: PAD + col * (matchW + H_GAP),
        y,
        w: size.w,
        h: size.h,
        match: m
      };
    });
  });

  let maxBottom = PAD + HEADER_H + MATCH_H_MIN;
  Object.entries(positions).forEach(([id, pos]) => {
    const el = elById[id];
    if (!el) return;
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
    el.style.width = `${matchW}px`;
    el.style.height = `${pos.h}px`;
    maxBottom = Math.max(maxBottom, pos.y + pos.h);
  });

  const width = PAD * 2 + roundIds.length * matchW + Math.max(0, roundIds.length - 1) * H_GAP;
  const height = Math.max(PAD * 2 + HEADER_H + MATCH_H_MIN, maxBottom + PAD);
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'mv-connectors');
  svg.style.width = `${width}px`;
  svg.style.height = `${height}px`;

  Object.values(positions).forEach((pos) => {
    const m = pos.match;
    ['aka', 'ao'].forEach((side) => {
      const srcId = m[side]?.source_match_id;
      const src = srcId ? positions[srcId] : null;
      if (!src) return;
      const x1 = src.x + matchW;
      const y1 = src.y + src.h / 2;
      const x2 = pos.x;
      const y2 = pos.y + pos.h / 2;
      const mid = (x1 + x2) / 2;
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`);
      path.setAttribute('class', 'mv-connector-line');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    });
  });
  host.insertBefore(svg, host.firstChild);

  fitAfterLayout(width, height);
}

function buildAthletesById(json) {
  const map = new Map();
  (json.athletes || []).forEach((a) => {
    if (a.id != null) map.set(String(a.id), a);
    if (a.competitor_id != null) map.set(String(a.competitor_id), a);
  });
  return map;
}

function renderPremierLeague(content, json) {
  const athletesById = buildAthletesById(json);
  const pools = json.pools || [];
  const elim = json.elimination?.matches || [];
  const poolGap = 40;
  let cursorX = PAD;
  let maxBottom = PAD;
  const host = document.createElement('div');
  host.className = 'mv-bracket';

  const poolFrames = [];

  pools.forEach((pool) => {
    const rr = pool.round_robin_matches || pool.matches || [];
    const memberIds = pool.competitor_ids || [];
    const members = memberIds.length
      ? memberIds.map((id) => athletesById.get(String(id)) || { id, name: String(id) })
      : (pool.competitors || pool.athletes || []);
    const prepared = rr.map((m, i) => {
      const aka = sideLabel(m.aka, athletesById);
      const ao = sideLabel(m.ao, athletesById);
      return {
        match: m,
        label: m.draw_label || m.match_id || `M${i + 1}`,
        aka,
        ao,
        width: matchBoxWidth(aka, ao)
      };
    });
    const matchW = prepared.length
      ? Math.max(...prepared.map((p) => p.width))
      : MATCH_W_MIN;
    const cols = Math.max(1, Math.min(2, rr.length || 1));
    const rows = Math.max(1, Math.ceil((rr.length || 1) / cols));
    const membersH = Math.max(members.length, 1) * 18;
    const frame = document.createElement('div');
    frame.className = 'mv-pool-frame';
    frame.style.left = `${cursorX}px`;
    frame.style.top = `${PAD}px`;
    frame.style.width = `${cols * matchW + (cols - 1) * 20 + 24}px`;
    frame.style.height = '1px';
    frame.innerHTML = `<div class="mv-pool-label">${escapeHtml(pool.pool_id || pool.pool_name || pool.name || 'Pool')}</div>`;
    const memberList = document.createElement('div');
    memberList.className = 'mv-pool-members';
    memberList.innerHTML = members.map((a) => (
      `<div>${escapeHtml(athleteDisplayName(a) || fullNameForStoredLabel(a.name || a.id || '—', viewerAthletes))}</div>`
    )).join('') || '<div>—</div>';
    frame.appendChild(memberList);

    const els = prepared.map((p) => {
      const el = createMatchEl(p.label, p.aka, p.ao, matchW);
      el.style.position = 'absolute';
      frame.appendChild(el);
      return el;
    });

    host.appendChild(frame);
    poolFrames.push({
      frame,
      els,
      cols,
      rows,
      matchW,
      membersH,
      startX: cursorX
    });
    cursorX += cols * matchW + (cols - 1) * 20 + 24 + poolGap;
  });

  const elimPrepared = elim.map((m, i) => {
    const aka = sideLabel(m.aka, athletesById);
    const ao = sideLabel(m.ao, athletesById);
    return {
      label: m.stage || m.match_id || `E${i + 1}`,
      aka,
      ao,
      width: matchBoxWidth(aka, ao)
    };
  });
  const elimW = elimPrepared.length
    ? Math.max(...elimPrepared.map((p) => p.width))
    : MATCH_W_MIN;
  const elimEls = elimPrepared.map((p) => {
    const el = createMatchEl(p.label, p.aka, p.ao, elimW);
    host.appendChild(el);
    return el;
  });

  content.innerHTML = '';
  content.appendChild(host);

  poolFrames.forEach((pf) => {
    const heights = pf.els.map((el) => measureMatchEl(el).h);
    const rowHeights = [];
    for (let r = 0; r < pf.rows; r++) {
      let maxH = MATCH_H_MIN;
      for (let c = 0; c < pf.cols; c++) {
        const i = r * pf.cols + c;
        if (i < heights.length) maxH = Math.max(maxH, heights[i]);
      }
      rowHeights.push(maxH);
    }
    const matchesTop = 48 + pf.membersH + 8;
    let y = matchesTop;
    for (let r = 0; r < pf.rows; r++) {
      for (let c = 0; c < pf.cols; c++) {
        const i = r * pf.cols + c;
        if (!pf.els[i]) continue;
        pf.els[i].style.left = `${12 + c * (pf.matchW + 20)}px`;
        pf.els[i].style.top = `${y}px`;
        pf.els[i].style.height = `${rowHeights[r]}px`;
      }
      y += rowHeights[r] + 12;
    }
    const boxW = pf.cols * pf.matchW + Math.max(0, pf.cols - 1) * 20 + 24;
    const boxH = Math.max(matchesTop + MATCH_H_MIN + 24, y + 12);
    pf.frame.style.width = `${boxW}px`;
    pf.frame.style.height = `${boxH}px`;
    maxBottom = Math.max(maxBottom, PAD + boxH);
  });

  const elimStartY = maxBottom + 40;
  const elimTitle = document.createElement('div');
  elimTitle.className = 'mv-section-title';
  elimTitle.style.left = `${PAD}px`;
  elimTitle.style.top = `${elimStartY - 28}px`;
  elimTitle.textContent = 'Elimination';
  host.appendChild(elimTitle);

  let elimMaxH = MATCH_H_MIN;
  elimEls.forEach((el, i) => {
    const size = measureMatchEl(el);
    elimMaxH = Math.max(elimMaxH, size.h);
    el.style.left = `${PAD + i * (elimW + H_GAP)}px`;
    el.style.top = `${elimStartY}px`;
    el.style.height = `${size.h}px`;
  });

  const width = Math.max(
    cursorX + PAD,
    PAD + Math.max(elim.length, 1) * (elimW + H_GAP)
  );
  const height = elimStartY + elimMaxH + PAD;
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  fitAfterLayout(width, height);
}

function bindPanZoom() {
  const viewportId = viewerTargets.viewportId;
  const viewport = document.getElementById(viewportId);
  if (!viewport || boundViewports.has(viewportId)) return;
  boundViewports.add(viewportId);

  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    zoom = Math.min(2.5, Math.max(0.2, zoom * factor));
    applyTransform();
  }, { passive: false });

  viewport.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.da-matches-zoom')) return;
    dragging = true;
    viewport.classList.add('is-dragging');
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = panX;
    panStartY = panY;
    viewport.setPointerCapture?.(e.pointerId);
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    panX = panStartX + (e.clientX - dragStartX);
    panY = panStartY + (e.clientY - dragStartY);
    applyTransform();
  });
  const endDrag = () => {
    dragging = false;
    viewport.classList.remove('is-dragging');
  };
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);

  document.getElementById(viewerTargets.zoomInId)?.addEventListener('click', () => {
    zoom = Math.min(2.5, zoom * 1.15);
    applyTransform();
  });
  document.getElementById(viewerTargets.zoomOutId)?.addEventListener('click', () => {
    zoom = Math.max(0.2, zoom / 1.15);
    applyTransform();
  });
  document.getElementById(viewerTargets.zoomFitId)?.addEventListener('click', () => {
    const bracket = document.querySelector(
      `#${viewerTargets.contentId} .mv-bracket, #${viewerTargets.contentId} .mv-list-wrap`
    );
    if (bracket) {
      fitToViewport(bracket.offsetWidth || 400, bracket.offsetHeight || 300);
    }
  });
}

export function renderMatchesViewer(entry, targets = null) {
  resolveViewerTargets(targets);
  bindPanZoom();
  const content = document.getElementById(viewerTargets.contentId);
  if (!content) return;
  panX = 0;
  panY = 0;
  zoom = 1;
  content.innerHTML = '';
  applyTransform();

  const emptyHint = viewerTargets.emptyHint || 'select a draw to view.';
  if (!entry || !entryHasAthletes(entry)) {
    setHint(emptyHint, true);
    return;
  }
  viewerAthletes = Array.isArray(entry.athletes) ? entry.athletes : [];
  const json = parseDrawJson(entry);
  if (!json) {
    setHint('no draw data yet. save after moving athletes to regenerate.', true);
    return;
  }

  setHint('', false);
  const type = normalizeType(entry);
  if (type === 'list') renderList(content, json);
  else if (type === 'rr') renderRoundRobin(content, json);
  else if (type === 'se') renderSingleElim(content, json);
  else if (type === 'pl') renderPremierLeague(content, json);
  else setHint('unsupported draw type for this view.', true);
}

export function clearMatchesViewer(targets = null) {
  resolveViewerTargets(targets);
  const content = document.getElementById(viewerTargets.contentId);
  if (content) content.innerHTML = '';
  setHint(viewerTargets.emptyHint || 'select a draw to view.', true);
}
