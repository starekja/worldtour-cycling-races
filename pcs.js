// PCS scraping module. All HTML parsing of procyclingstats.com lives here so
// that future layout changes only require patching this file.

const PROXY = 'https://corsproxy.io/?url=';
const BASE = 'https://www.procyclingstats.com';

async function proxiedFetch(url, { timeoutMs = 9000, retries = 1 } = {}) {
  const target = PROXY + encodeURIComponent(url);
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(target, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      clearTimeout(timer);
      if (attempt === retries) throw err;
    }
  }
}

function parseHTML(html) {
  return new DOMParser().parseFromString(html, 'text/html');
}

const COUNTRY_NAME_TO_CODE = {
  'Australia': 'AU', 'United Arab Emirates': 'AE', 'Belgium': 'BE',
  'France': 'FR', 'Italy': 'IT', 'Spain': 'ES', 'Netherlands': 'NL',
  'Switzerland': 'CH', 'Canada': 'CA', 'Germany': 'DE', 'Norway': 'NO',
  'Denmark': 'DK', 'Slovenia': 'SI', 'Slovakia': 'SK', 'Poland': 'PL',
  'Great Britain': 'GB', 'United Kingdom': 'GB', 'Portugal': 'PT',
  'Austria': 'AT', 'Czech Republic': 'CZ', 'Czechia': 'CZ', 'Luxembourg': 'LU',
  'Ireland': 'IE', 'Sweden': 'SE', 'Finland': 'FI', 'Croatia': 'HR',
  'Hungary': 'HU', 'Romania': 'RO', 'Turkey': 'TR', 'Greece': 'GR',
  'Andorra': 'AD', 'Monaco': 'MC', 'San Marino': 'SM', 'United States': 'US',
  'USA': 'US', 'Argentina': 'AR', 'Brazil': 'BR', 'Colombia': 'CO',
  'Chile': 'CL', 'Mexico': 'MX', 'China': 'CN', 'Japan': 'JP',
  'South Korea': 'KR', 'Korea': 'KR', 'Saudi Arabia': 'SA', 'Oman': 'OM',
  'Qatar': 'QA', 'Israel': 'IL', 'Rwanda': 'RW', 'South Africa': 'ZA',
  'New Zealand': 'NZ'
};

function extractCountryCode(cell) {
  if (!cell) return '';
  const flag = cell.querySelector('span.flag, .flag');
  if (flag) {
    const cls = flag.className || '';
    const m = cls.match(/flag\s+([a-z]{2})/i);
    if (m) return m[1].toUpperCase();
    const title = flag.getAttribute('title') || flag.getAttribute('alt') || '';
    if (COUNTRY_NAME_TO_CODE[title]) return COUNTRY_NAME_TO_CODE[title];
  }
  const text = cell.textContent.trim();
  if (COUNTRY_NAME_TO_CODE[text]) return COUNTRY_NAME_TO_CODE[text];
  if (/^[A-Z]{2,3}$/.test(text)) return text.slice(0, 2);
  return '';
}

function slugFromHref(href) {
  if (!href) return '';
  const m = href.match(/race\/([^\/]+)\//);
  return m ? m[1] : '';
}

function parseDateRange(text, year) {
  // PCS dates often look like "21.01" or "21.01 - 26.01" or "21/01"
  if (!text) return { date: '', endDate: '' };
  const norm = text.replace(/\s/g, '').replace(/\//g, '.');
  const parts = norm.split('-');
  const toIso = (s) => {
    const m = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
    if (!m) return '';
    const dd = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    const yyyy = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : String(year);
    return `${yyyy}-${mm}-${dd}`;
  };
  const date = toIso(parts[0]);
  const endDate = parts[1] ? toIso(parts[1]) : '';
  return { date, endDate };
}

// PCS frequently renders the time cell with two children: visible value +
// hover/duplicate. Pick the first span/div with text, then collapse repeated
// halves like "5:16:525:16:52" -> "5:16:52" and trim leading punctuation.
function cleanTimeCell(cell) {
  if (!cell) return '';
  let raw = '';
  const child = cell.querySelector('span, div');
  if (child && child.textContent.trim()) raw = child.textContent.trim();
  else raw = (cell.textContent || '').trim();
  raw = raw.replace(/^[,\s]+/, '');
  const half = Math.floor(raw.length / 2);
  if (raw.length > 0 && raw.length % 2 === 0 && raw.slice(0, half) === raw.slice(half)) {
    raw = raw.slice(0, half);
  }
  return raw;
}

function classifyMonument(name) {
  const n = name.toLowerCase();
  return /sanremo|vlaanderen|roubaix|liege|lombardia/.test(n);
}

function classifyGrandTour(name) {
  const n = name.toLowerCase();
  return /tour de france|giro d'italia|vuelta a espana|vuelta a españa/.test(n);
}

// Pulls the season's WorldTour calendar with winners.
// Endpoint: /calendar/uci/{year}/winners
// Returns Race[] with at least: id, date, name, slug, country, class, status, winner.
async function fetchSeason(year) {
  const url = `${BASE}/calendar/uci/${year}/winners`;
  const html = await proxiedFetch(url);
  const doc = parseHTML(html);

  // PCS wraps the main table inside .page-content or similar. Grab the largest
  // table on the page (it is the calendar) and walk its rows.
  const tables = Array.from(doc.querySelectorAll('table'));
  if (tables.length === 0) throw new Error('PCS: no table found on calendar page');
  const table = tables.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));

  const headerCells = Array.from(table.rows[0]?.cells || []).map(c =>
    c.textContent.trim().toLowerCase()
  );
  const idx = (...candidates) => {
    for (const c of candidates) {
      const i = headerCells.findIndex(h => h.includes(c));
      if (i >= 0) return i;
    }
    return -1;
  };
  const iDate = idx('date');
  const iRace = idx('race');
  const iCountry = idx('country', 'nat');
  const iClass = idx('class', 'cat');
  const iWinner = idx('winner');

  const races = [];
  for (let r = 1; r < table.rows.length; r++) {
    const row = table.rows[r];
    if (!row.cells.length) continue;
    const dateCell = iDate >= 0 ? row.cells[iDate] : row.cells[0];
    const raceCell = iRace >= 0 ? row.cells[iRace] : row.cells[1];
    const countryCell = iCountry >= 0 ? row.cells[iCountry] : raceCell;
    const classCell = iClass >= 0 ? row.cells[iClass] : null;
    const winnerCell = iWinner >= 0 ? row.cells[iWinner] : row.cells[row.cells.length - 1];

    const klass = (classCell?.textContent || '').trim();
    if (!/UWT/i.test(klass)) continue; // WorldTour only

    const link = raceCell.querySelector('a');
    const name = (link?.textContent || raceCell.textContent).trim();
    const slug = slugFromHref(link?.getAttribute('href') || '');
    const { date, endDate } = parseDateRange(dateCell.textContent.trim(), year);
    const country = extractCountryCode(countryCell);

    const winnerLink = winnerCell?.querySelector('a');
    const winner = (winnerLink?.textContent || winnerCell?.textContent || '').trim();
    const winnerSlug = winnerLink ? slugFromHref(winnerLink.getAttribute('href') || '') : '';

    const status = winner ? 'completed' : 'upcoming';

    races.push({
      id: `${year}-${slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      date, endDate, name, slug, country,
      class: /^2\./.test(klass) ? '2.UWT' : '1.UWT',
      winner: winner || '',
      winnerSlug,
      status,
      monument: classifyMonument(name),
      grandTour: classifyGrandTour(name)
    });
  }

  if (races.length === 0) throw new Error('PCS: parsed 0 WorldTour races');
  races.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return races;
}

// Lazy detail: top 10 GC and stage list (if present).
async function fetchRaceDetail(slug, year) {
  const url = `${BASE}/race/${slug}/${year}/result`;
  const html = await proxiedFetch(url);
  const doc = parseHTML(html);

  const top10 = [];
  // The result table has rider, team, time. Grab the first table whose first
  // header contains "Rnk" or "Rank".
  const tables = Array.from(doc.querySelectorAll('table'));
  const resultTable = tables.find(t => {
    const h = (t.rows[0]?.cells[0]?.textContent || '').toLowerCase();
    return h.includes('rnk') || h.includes('rank') || h === '#';
  }) || tables[0];

  if (resultTable) {
    for (let r = 1; r < resultTable.rows.length && top10.length < 10; r++) {
      const cells = resultTable.rows[r].cells;
      if (!cells || cells.length < 3) continue;
      const rank = cells[0].textContent.trim();
      if (!rank || isNaN(parseInt(rank, 10))) continue;
      const riderLink = resultTable.rows[r].querySelector('a[href*="rider/"]');
      const teamLink = resultTable.rows[r].querySelector('a[href*="team/"]');
      const timeCell = cells[cells.length - 1];
      top10.push({
        rank: parseInt(rank, 10),
        rider: riderLink?.textContent.trim() || cells[1]?.textContent.trim() || '',
        team: teamLink?.textContent.trim() || '',
        time: cleanTimeCell(timeCell)
      });
    }
  }

  // Stage list — PCS shows a "Stages" section with links to individual stages.
  const stages = [];
  const stageLinks = doc.querySelectorAll('a[href*="/stage-"]');
  const seenStages = new Set();
  stageLinks.forEach(a => {
    const href = a.getAttribute('href') || '';
    const m = href.match(/stage-(\d+)/);
    if (!m) return;
    const num = parseInt(m[1], 10);
    if (seenStages.has(num)) return;
    seenStages.add(num);
    stages.push({ number: num, label: a.textContent.trim() });
  });
  stages.sort((a, b) => a.number - b.number);

  return { top10, stages };
}

window.PCS = { fetchSeason, fetchRaceDetail };
