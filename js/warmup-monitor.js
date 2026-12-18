import { logInteraction } from './portal-log.js';

// Match the scoreboard/control-panel design canvas (16:9).
const SOURCE_W = 1920;
const SOURCE_H = 1080;

function t(key, params) {
  return (window.PMA_I18N && window.PMA_I18N.t) ? window.PMA_I18N.t(key, params) : key;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isMobileWall() {
  return window.matchMedia('(max-width: 768px)').matches;
}

function gridForCount(count) {
  const n = Math.max(0, Number(count) || 0);
  // Phones: one ring per row so scoreboard + draw stay readable.
  if (isMobileWall()) {
    const rows = Math.max(1, n);
    return { cols: 1, rows };
  }
  if (n <= 1) return { cols: 1, rows: 1 };
  if (n === 2) return { cols: 2, rows: 1 };
  if (n <= 4) return { cols: 2, rows: 2 };
  if (n <= 6) return { cols: 3, rows: 2 };
  if (n <= 9) return { cols: 3, rows: 3 };
  return { cols: 4, rows: 3 };
}

function buildRingSection(inst) {
  const ringLabel = escapeHtml(inst.ringLabel || t('warmup.ringN', { n: inst.ringNumber || '' }));
  const base = String(inst.appUrl || '').replace(/\/+$/, '');

  if (!base) {
    return (
      `<section class="warmup-ring-cell is-empty" data-ring="${ringLabel}">`
      + `<div class="warmup-ring-label">${ringLabel}</div>`
      + `<div class="warmup-ring-empty">${escapeHtml(t('warmup.noData'))}</div>`
      + `</section>`
    );
  }

  const tiles = [
    [t('warmup.scoreboard'), `${base}/scoreboard?monitor=1`, 'scoreboard'],
    [t('domain.division'), `${base}/control_panel?monitor=1&warmup=1`, 'division']
  ];

  const tileHtml = tiles.map(([label, url, kind]) => (
    `<div class="warmup-tile warmup-tile-${kind}">`
    + `<div class="warmup-frame-wrap">`
    + `<iframe src="${escapeHtml(url)}" title="${ringLabel} — ${escapeHtml(label)}"></iframe>`
    + `<div class="warmup-blocker" title="View only"></div>`
    + `</div></div>`
  )).join('');

  return (
    `<section class="warmup-ring-cell" data-ring="${ringLabel}">`
    + `<div class="warmup-ring-label">${ringLabel}</div>`
    + `<div class="warmup-tiles">${tileHtml}</div>`
    + `</section>`
  );
}

function fitFrameInBox(maxW, maxH) {
  const boxW = Math.max(1, maxW);
  const boxH = Math.max(1, maxH);
  let frameW = boxW;
  let frameH = (frameW * SOURCE_H) / SOURCE_W;
  if (frameH > boxH) {
    frameH = boxH;
    frameW = (frameH * SOURCE_W) / SOURCE_H;
  }
  return {
    frameW: Math.max(1, Math.floor(frameW)),
    frameH: Math.max(1, Math.floor(frameH))
  };
}

let lastRingCount = 0;

function applyGridVars(host, count) {
  if (!host) return;
  const { cols, rows } = gridForCount(count);
  host.style.setProperty('--warmup-cols', String(cols));
  host.style.setProperty('--warmup-rows', String(rows));
  host.classList.toggle('is-mobile', isMobileWall());
}

function layoutWall() {
  const wall = document.getElementById('warmupMonitorWall');
  if (!wall) return;
  if (lastRingCount > 0 && wall.classList.contains('warmup-monitor-grid')) {
    applyGridVars(wall, lastRingCount);
  }
  const tiles = wall.querySelectorAll('.warmup-tile');
  if (!tiles.length) return;

  tiles.forEach((tile) => {
    const wrap = tile.querySelector('.warmup-frame-wrap');
    const iframe = wrap && wrap.querySelector('iframe');
    if (!wrap || !iframe) return;

    const maxW = Math.max(1, tile.clientWidth);
    const maxH = Math.max(1, tile.clientHeight);
    const { frameW, frameH } = fitFrameInBox(maxW, maxH);
    const scale = frameW / SOURCE_W;

    wrap.style.setProperty('--frame-w', `${frameW}px`);
    wrap.style.setProperty('--frame-h', `${frameH}px`);
    wrap.style.width = `${frameW}px`;
    wrap.style.height = `${frameH}px`;

    iframe.style.width = `${SOURCE_W}px`;
    iframe.style.height = `${SOURCE_H}px`;
    iframe.style.transform = `scale(${scale})`;
    iframe.style.left = '0';
    iframe.style.top = '0';
  });
}

function renderWall(instances) {
  const host = document.getElementById('warmupMonitorWall');
  if (!host) return;
  if (!instances.length) {
    lastRingCount = 0;
    host.className = 'warmup-monitor-wall';
    host.removeAttribute('style');
    host.innerHTML = (
      '<p class="warmup-monitor-empty">'
      + 'No schedule rings found for this organizer account.'
      + '</p>'
    );
    return;
  }

  lastRingCount = instances.length;
  host.className = 'warmup-monitor-wall warmup-monitor-grid';
  applyGridVars(host, instances.length);
  host.innerHTML = instances.map(buildRingSection).join('');

  requestAnimationFrame(() => {
    layoutWall();
    requestAnimationFrame(layoutWall);
  });
}

async function loadRings() {
  const params = new URLSearchParams(window.location.search || '');
  const eventId = String(params.get('eventId') || '').trim();
  const ring = String(params.get('ring') || '').trim();
  const qs = new URLSearchParams();
  if (eventId) qs.set('eventId', eventId);
  if (ring) qs.set('ring', ring);
  const query = qs.toString();
  const res = await fetch('/api/warmup-monitor/rings' + (query ? '?' + query : ''), { credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return {
    instances: Array.isArray(data.instances) ? data.instances : [],
    event: data.event || null,
    ringCount: Number(data.ringCount) || 0
  };
}

function ringsForWall(instances) {
  const params = new URLSearchParams(window.location.search || '');
  const ring = String(params.get('ring') || '').trim();
  if (!ring) return instances;
  return instances.filter((inst) => String(inst.ringNumber) === ring);
}

async function init() {
  logInteraction('page_view', { description: 'Warm-Up Area Monitor opened' });
  window.addEventListener('resize', () => layoutWall());
  try {
    const params = new URLSearchParams(window.location.search || '');
    const ring = String(params.get('ring') || '').trim();
    const { instances, event, ringCount } = await loadRings();
    const shown = ringsForWall(instances);
    const host = document.getElementById('warmupMonitorWall');
    if (ring && !shown.length && host) {
      host.className = 'warmup-monitor-wall';
      host.removeAttribute('style');
      host.innerHTML = (
        `<p class="warmup-monitor-empty">Ring ${escapeHtml(ring)} is not on this schedule.</p>`
      );
    } else {
      renderWall(shown);
    }
    logInteraction('warmup_monitor_loaded', {
      ringCount: shown.length || ringCount,
      eventId: event && event.id ? event.id : null,
      ring: ring || null
    });
  } catch (err) {
    const host = document.getElementById('warmupMonitorWall');
    if (host) {
      host.innerHTML = (
        `<p class="warmup-monitor-empty">${escapeHtml(err.message || 'Unable to load rings.')}</p>`
      );
    }
  }
}

init();
