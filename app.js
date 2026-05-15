// WorldTour Cycling Races — UI controller.
// Personal-use app: scrapes procyclingstats.com via a public CORS proxy,
// caches results in localStorage, falls back to bundled JSON when offline.

const SEASONS = [2025, 2026];
const DEFAULT_SEASON = 2026;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

const state = {
  season: DEFAULT_SEASON,
  type: 'all',         // all | one-day | stage
  status: 'all',       // all | completed | upcoming
  search: '',
  bySeason: { 2025: null, 2026: null },
  staleSeasons: new Set(),
  detailCache: new Map(), // key: `${year}:${slug}` -> detail obj
  fallback: null
};

const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

function flagEmoji(code) {
  if (!code || code.length !== 2) return '';
  const A = 0x1F1E6, base = 'A'.charCodeAt(0);
  return String.fromCodePoint(A + code.charCodeAt(0) - base) +
         String.fromCodePoint(A + code.charCodeAt(1) - base);
}

function fmtDateRange(race) {
  if (!race.date) return '';
  const start = new Date(race.date + 'T00:00:00');
  if (race.endDate && race.endDate !== race.date) {
    const end = new Date(race.endDate + 'T00:00:00');
    return `${dayFmt.format(start)} – ${dayFmt.format(end)}`;
  }
  return dayFmt.format(start);
}

function readCache(year) {
  try {
    const raw = localStorage.getItem(`pcs:season:${year}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.timestamp || Date.now() - parsed.timestamp > CACHE_TTL_MS) return null;
    return parsed.races;
  } catch { return null; }
}

function writeCache(year, races) {
  try {
    localStorage.setItem(`pcs:season:${year}`, JSON.stringify({
      timestamp: Date.now(), races
    }));
  } catch { /* quota etc., ignore */ }
}

async function ensureFallback() {
  if (state.fallback) return state.fallback;
  try {
    const res = await fetch('data/fallback.json');
    state.fallback = await res.json();
  } catch (err) {
    console.error('Could not load fallback.json', err);
    state.fallback = { seasons: { 2025: [], 2026: [] } };
  }
  return state.fallback;
}

async function loadSeason(year) {
  const cached = readCache(year);
  if (cached) {
    state.bySeason[year] = cached;
    if (year === state.season) renderRaces();
    return;
  }
  try {
    const races = await window.PCS.fetchSeason(year);
    state.bySeason[year] = races;
    writeCache(year, races);
    state.staleSeasons.delete(year);
  } catch (err) {
    console.warn(`Live fetch for ${year} failed, falling back.`, err);
    const fb = await ensureFallback();
    state.bySeason[year] = fb.seasons[year] || [];
    state.staleSeasons.add(year);
  }
  if (year === state.season) {
    renderRaces();
    renderStaleNotice();
  }
}

function applyFilters(races) {
  const q = state.search.trim().toLowerCase();
  return races.filter(r => {
    if (state.type === 'one-day' && r.class !== '1.UWT') return false;
    if (state.type === 'stage' && r.class !== '2.UWT') return false;
    if (state.status !== 'all' && r.status !== state.status) return false;
    if (q && !r.name.toLowerCase().includes(q) &&
        !(r.winner || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function groupByMonth(races) {
  const groups = new Map();
  for (const r of races) {
    if (!r.date) continue;
    const key = r.date.slice(0, 7); // YYYY-MM
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
}

function badgeClass(race) {
  if (race.grandTour) return 'badge badge--gt';
  if (race.monument) return 'badge badge--monument';
  return race.class === '2.UWT' ? 'badge badge--stage' : 'badge badge--oneday';
}

function badgeLabel(race) {
  if (race.grandTour) return 'Grand Tour';
  if (race.monument) return 'Monument';
  return race.class === '2.UWT' ? 'Stage race' : 'One-day';
}

function updateStats(races) {
  const el = document.getElementById('season-stats');
  if (!el) return;
  const total = races.length;
  const done = races.filter(r => r.status === 'completed').length;
  el.innerHTML = `
    <div class="stat-pill"><span class="stat-pill__value">${total}</span>&nbsp;races</div>
    <div class="stat-pill"><span class="stat-pill__value">${done}</span>&nbsp;completed</div>
    <div class="stat-pill"><span class="stat-pill__value">${total - done}</span>&nbsp;upcoming</div>
  `;
}

function renderRaces() {
  const list = document.getElementById('race-list');
  const empty = document.getElementById('empty-state');
  const races = state.bySeason[state.season];

  if (!races) {
    list.innerHTML = renderSkeleton();
    empty.hidden = true;
    return;
  }

  const filtered = applyFilters(races);
  updateStats(races);

  if (filtered.length === 0) {
    list.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  const grouped = groupByMonth(filtered);
  list.innerHTML = grouped.map(([key, rs]) => {
    const monthLabel = monthFmt.format(new Date(key + '-01T00:00:00'));
    return `
      <section class="month-group">
        <h2 class="month-heading">${monthLabel}</h2>
        <ul class="race-cards">
          ${rs.map(renderCard).join('')}
        </ul>
      </section>
    `;
  }).join('');

  const observer = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('visible');
        observer.unobserve(e.target);
      }
    });
  }, { threshold: 0.04, rootMargin: '0px 0px -10px 0px' });

  list.querySelectorAll('.race-card').forEach((card, i) => {
    card.style.transitionDelay = `${Math.min(i * 28, 320)}ms`;
    card.addEventListener('click', () => openDetail(card.dataset.id));
    observer.observe(card);
  });

  document.getElementById('summary').textContent =
    `Showing ${filtered.length} of ${races.length} races`;
}

function winnerHtml(race) {
  if (race.winner)
    return `<div class="winner">
      <span class="winner-label">Winner</span>
      <span class="winner-name">${escapeHtml(race.winner)}</span>
      ${race.winnerTeam ? `<span class="winner-team">${escapeHtml(race.winnerTeam)}</span>` : ''}
    </div>`;
  return `<div class="winner winner--upcoming">Not yet raced</div>`;
}

function renderCard(race) {
  if (race.grandTour) {
    return `
      <li class="race-card race-card--gt" data-id="${escapeHtml(race.id)}">
        <div class="gt-top">
          <div class="gt-meta">
            <span class="flag" title="${escapeHtml(race.country)}">${flagEmoji(race.country)}</span>
            <span class="date-pill">${fmtDateRange(race)}</span>
            <span class="${badgeClass(race)}">${badgeLabel(race)}</span>
          </div>
          <div class="chev">›</div>
        </div>
        <h3 class="race-name">${escapeHtml(race.name)}</h3>
        ${winnerHtml(race)}
      </li>`;
  }
  return `
    <li class="race-card ${race.monument ? 'race-card--monument' : ''}" data-id="${escapeHtml(race.id)}">
      <div class="date-pill">${fmtDateRange(race)}</div>
      <div class="race-main">
        <div class="race-header">
          <span class="flag" title="${escapeHtml(race.country)}">${flagEmoji(race.country)}</span>
          <h3 class="race-name">${escapeHtml(race.name)}</h3>
          <span class="${badgeClass(race)}">${badgeLabel(race)}</span>
        </div>
        ${winnerHtml(race)}
      </div>
      <div class="chev">›</div>
    </li>`;
}

function renderSkeleton() {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += `<li class="race-card skeleton"><div class="date-pill skeleton-block"></div><div class="race-main"><div class="skeleton-line"></div><div class="skeleton-line skeleton-line--short"></div></div></li>`;
  }
  return `<section class="month-group"><ul class="race-cards">${out}</ul></section>`;
}

function renderStaleNotice() {
  const el = document.getElementById('stale-notice');
  if (state.staleSeasons.has(state.season)) {
    el.hidden = false;
    el.textContent = `Live data for ${state.season} is unavailable — showing bundled fallback data.`;
  } else {
    el.hidden = true;
  }
}

async function openDetail(id) {
  const races = state.bySeason[state.season] || [];
  const race = races.find(r => r.id === id);
  if (!race) return;

  const modal = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  modal.hidden = false;
  document.body.classList.add('modal-open');

  body.innerHTML = `
    <header class="modal-header">
      <button class="modal-close" aria-label="Close">×</button>
      <div class="modal-title-row">
        <span class="flag flag--lg">${flagEmoji(race.country)}</span>
        <div>
          <h2>${escapeHtml(race.name)}</h2>
          <p class="modal-meta">${fmtDateRange(race)} · <span class="${badgeClass(race)}">${badgeLabel(race)}</span></p>
        </div>
      </div>
    </header>
    <div class="modal-content">
      ${race.winner ? `
        <div class="podium-card">
          <div class="podium-card__label">Winner</div>
          <div class="podium-card__name">${escapeHtml(race.winner)}</div>
          ${race.winnerTeam ? `<div class="podium-card__team">${escapeHtml(race.winnerTeam)}</div>` : ''}
        </div>` : ''}
      <div id="detail-body">
        <p class="muted">Loading results…</p>
      </div>
    </div>
  `;
  body.querySelector('.modal-close').addEventListener('click', closeDetail);

  if (!race.slug) {
    document.getElementById('detail-body').innerHTML =
      '<p class="muted">No detail available.</p>';
    return;
  }

  const cacheKey = `${state.season}:${race.slug}`;
  let detail = state.detailCache.get(cacheKey);
  if (!detail) {
    try {
      detail = await window.PCS.fetchRaceDetail(race.slug, state.season);
      state.detailCache.set(cacheKey, detail);
    } catch (err) {
      console.warn('Detail fetch failed', err);
      document.getElementById('detail-body').innerHTML =
        race.winner
          ? `<p class="muted">Detailed results unavailable (live source not reachable). Winner: <strong>${escapeHtml(race.winner)}</strong>${race.winnerTeam ? ` · ${escapeHtml(race.winnerTeam)}` : ''}.</p>`
          : '<p class="muted">Results not yet available.</p>';
      return;
    }
  }
  renderDetail(detail);
}

function renderDetail(detail) {
  const target = document.getElementById('detail-body');
  if (!target) return;
  const top = detail.top10 || [];
  const stages = detail.stages || [];

  let html = '';
  if (top.length) {
    html += `
      <h3 class="section-h">Top 10</h3>
      <table class="results">
        <thead><tr><th>#</th><th>Rider</th><th>Team</th><th>Time</th></tr></thead>
        <tbody>
          ${top.map(r => `
            <tr><td class="rank">${r.rank}</td>
                <td>${escapeHtml(r.rider)}</td>
                <td class="team">${escapeHtml(r.team)}</td>
                <td class="time">${escapeHtml(r.time)}</td></tr>
          `).join('')}
        </tbody>
      </table>
    `;
  } else {
    html += '<p class="muted">No results parsed.</p>';
  }
  if (stages.length) {
    html += `
      <details class="stages">
        <summary>Stages (${stages.length})</summary>
        <ol class="stage-list">
          ${stages.map(s => `<li>Stage ${s.number}${s.label && s.label !== `Stage ${s.number}` ? ` — ${escapeHtml(s.label)}` : ''}</li>`).join('')}
        </ol>
      </details>
    `;
  }
  target.innerHTML = html;
}

function closeDetail() {
  const modal = document.getElementById('modal');
  modal.classList.add('closing');
  setTimeout(() => {
    modal.hidden = true;
    modal.classList.remove('closing');
    document.body.classList.remove('modal-open');
  }, 220);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function bindControls() {
  document.querySelectorAll('[data-season]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.season = parseInt(btn.dataset.season, 10);
      document.querySelectorAll('[data-season]').forEach(b =>
        b.classList.toggle('active', parseInt(b.dataset.season, 10) === state.season));
      renderRaces();
      renderStaleNotice();
      if (!state.bySeason[state.season]) loadSeason(state.season);
    });
  });

  document.querySelectorAll('[data-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.type = btn.dataset.type;
      document.querySelectorAll('[data-type]').forEach(b =>
        b.classList.toggle('active', b.dataset.type === state.type));
      renderRaces();
    });
  });

  document.querySelectorAll('[data-status]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.status = btn.dataset.status;
      document.querySelectorAll('[data-status]').forEach(b =>
        b.classList.toggle('active', b.dataset.status === state.status));
      renderRaces();
    });
  });

  const search = document.getElementById('search');
  search.addEventListener('input', debounce(() => {
    state.search = search.value;
    renderRaces();
  }, 200));

  document.getElementById('modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') closeDetail();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDetail();
  });
}

function init() {
  bindControls();
  document.querySelector(`[data-season="${state.season}"]`)?.classList.add('active');
  document.querySelector(`[data-type="all"]`)?.classList.add('active');
  document.querySelector(`[data-status="all"]`)?.classList.add('active');
  renderRaces(); // skeleton

  const topBtn = document.getElementById('back-to-top');
  if (topBtn) {
    window.addEventListener('scroll', () => {
      topBtn.classList.toggle('is-visible', window.scrollY >= 320);
    }, { passive: true });
    topBtn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  }

  SEASONS.forEach(loadSeason);
}

document.addEventListener('DOMContentLoaded', init);
