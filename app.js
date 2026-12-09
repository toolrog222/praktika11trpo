const TEST_LOGS = `[2026-12-03 09:14:02] INFO 192.168.1.15 GET /api/users 200 34ms "User list loaded"
[2026-12-03 09:14:18] WARN 10.0.0.42 POST /api/login?token=abc987xyz 401 120ms "Invalid password for admin@site.ru"
[2026-12-03 09:15:01] ERROR 192.168.1.15 GET /api/orders/99 500 845ms "Database timeout"
--- server worker restarted manually ---
[2026-12-03 09:15:33] INFO 172.16.0.8 POST /api/orders 201 62ms "Order created by user@mail.ru"
[2026-12-03 09:16:10] WARN 192.168.1.15 DELETE /api/users/5 403 18ms "Access denied"
[2026-12-03 09:16:45] INFO 10.0.0.42 GET /api/products?api_key=SECRET_KEY_42 200 29ms "Catalog fetched"
[2026-12-03 09:17:02] ERROR 192.168.1.15 GET /api/payments 502 1520ms "Upstream gateway error"
BROKEN LINE WITHOUT FORMAT
[2026-12-03 09:17:40] INFO 172.16.0.8 GET /api/health 200 5ms "OK"
[2026-12-03 09:18:11] WARN 85.140.12.99 GET /admin 404 11ms "Route not found"
[2026-12-03 09:18:55] ERROR 10.0.0.42 POST /api/export 500 910ms "Out of memory"`;

const LOG_PATTERN = /^\[(?<timestamp>\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\s+(?<level>INFO|WARN|ERROR)\s+(?<ip>\d{1,3}(?:\.\d{1,3}){3})\s+(?<method>GET|POST|PUT|PATCH|DELETE)\s+(?<path>\S+)\s+(?<status>\d{3})\s+(?<duration>\d+)ms\s+"(?<message>[^"]*)"\s*$/gm;

function parseLogs(rawText) {
  const lines = rawText.split(/\r?\n/).filter((line) => line.trim() !== '');
  const records = [];
  const unrecognized = [];

  for (const line of lines) {
    const match = [...line.matchAll(LOG_PATTERN)][0];
    if (!match) {
      unrecognized.push(line);
      continue;
    }
    const g = match.groups;
    records.push({
      timestamp: g.timestamp,
      level: g.level,
      ip: g.ip,
      method: g.method,
      path: g.path,
      status: Number(g.status),
      duration: Number(g.duration),
      message: g.message,
    });
  }

  return { records, totalLines: lines.length, unrecognized };
}

function computeStats(records) {
  const total = records.length;
  const errors = records.filter((r) => r.status >= 400).length;
  const errorShare = total > 0 ? ((errors / total) * 100).toFixed(1) : '0.0';

  const durations = records.map((r) => r.duration);
  const avgDuration = durations.length
    ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
    : 0;
  const maxDuration = durations.length ? Math.max(...durations) : 0;

  const ipCounts = new Map();
  for (const r of records) {
    ipCounts.set(r.ip, (ipCounts.get(r.ip) || 0) + 1);
  }
  const topIp = [...ipCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  return { total, errors, errorShare, avgDuration, maxDuration, topIp };
}

function anonymizeLogs(rawText) {
  return rawText
    .replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\b/g, '$1.xxx')
    .replace(/\b(token|api_key|password)=[^&\s"']+/gi, '$1=***')
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***@$2');
}

/* ---------- Рендер ---------- */

const els = {
  raw: document.getElementById('raw-logs'),
  btnTest: document.getElementById('btn-test'),
  btnParse: document.getElementById('btn-parse'),
  btnAnon: document.getElementById('btn-anonymize'),
  stats: document.getElementById('stats'),
  filterLevel: document.getElementById('filter-level'),
  filterStatus: document.getElementById('filter-status'),
  filterSearch: document.getElementById('filter-search'),
  tbody: document.getElementById('log-tbody'),
  tableEmpty: document.getElementById('table-empty'),
  btnCopy: document.getElementById('btn-copy'),
  copyStatus: document.getElementById('copy-status'),
  anonOutput: document.getElementById('anonymized-output'),
};

let state = {
  records: [],
  totalLines: 0,
  unrecognized: [],
};

function statCard(label, value) {
  const card = document.createElement('div');
  card.className = 'stat-card';

  const l = document.createElement('div');
  l.className = 'stat-label';
  l.textContent = label;

  const v = document.createElement('div');
  v.className = 'stat-value';
  v.textContent = String(value);

  card.append(l, v);
  return card;
}

function renderStats() {
  els.stats.innerHTML = '';

  const { total, errors, errorShare, avgDuration, maxDuration, topIp } = computeStats(state.records);

  els.stats.append(
    statCard('Всего строк', state.totalLines),
    statCard('Распознано', state.records.length),
    statCard('Не распознано', state.unrecognized.length),
    statCard('Ошибок (4xx/5xx)', `${errors} (${errorShare}%)`),
    statCard('Среднее время', `${avgDuration} ms`),
    statCard('Макс. время', `${maxDuration} ms`),
  );

  topIp.forEach(([ip, count], i) => {
    els.stats.append(statCard(`Топ IP #${i + 1}`, `${ip} — ${count}`));
  });
}

function levelBadge(level) {
  const span = document.createElement('span');
  span.className = `badge badge-${level.toLowerCase()}`;
  span.textContent = level;
  return span;
}

function statusClass(status) {
  if (status >= 500) return 'status-5xx';
  if (status >= 400) return 'status-4xx';
  if (status >= 200 && status < 300) return 'status-2xx';
  return '';
}

function renderTable() {
  const level = els.filterLevel.value;
  const statusGroup = els.filterStatus.value;
  const search = els.filterSearch.value.trim().toLowerCase();

  const filtered = state.records.filter((r) => {
    if (level && r.level !== level) return false;

    if (statusGroup) {
      const prefix = Math.floor(r.status / 100);
      if (statusGroup === '2xx' && prefix !== 2) return false;
      if (statusGroup === '4xx' && prefix !== 4) return false;
      if (statusGroup === '5xx' && prefix !== 5) return false;
    }

    if (search) {
      const haystack = `${r.ip} ${r.path} ${r.message}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  els.tbody.innerHTML = '';

  filtered.forEach((r, index) => {
    const tr = document.createElement('tr');
    if (r.level === 'ERROR') tr.classList.add('row-error');
    else if (r.level === 'WARN') tr.classList.add('row-warn');

    const cells = [
      { text: String(index + 1), className: 'mono' },
      { text: r.timestamp, className: 'mono' },
      { node: levelBadge(r.level) },
      { text: r.ip, className: 'mono' },
      { text: r.method, className: 'mono' },
      { text: r.path, className: 'mono' },
      { text: String(r.status), className: `mono ${statusClass(r.status)}` },
      { text: `${r.duration} ms`, className: 'mono' },
      { text: r.message },
    ];

    for (const c of cells) {
      const td = document.createElement('td');
      if (c.className) td.className = c.className;
      if (c.node) td.appendChild(c.node);
      else td.textContent = c.text;
      tr.appendChild(td);
    }

    els.tbody.appendChild(tr);
  });

  els.tableEmpty.hidden = filtered.length !== 0;
}

function renderAll() {
  renderStats();
  renderTable();
}

/* ---------- Обработчики ---------- */

els.btnTest.addEventListener('click', () => {
  els.raw.value = TEST_LOGS;
});

els.btnParse.addEventListener('click', () => {
  const result = parseLogs(els.raw.value);
  state.records = result.records;
  state.totalLines = result.totalLines;
  state.unrecognized = result.unrecognized;
  renderAll();
});

els.filterLevel.addEventListener('change', renderTable);
els.filterStatus.addEventListener('change', renderTable);
els.filterSearch.addEventListener('input', renderTable);

els.btnAnon.addEventListener('click', () => {
  els.anonOutput.textContent = anonymizeLogs(els.raw.value);
  els.btnCopy.disabled = false;
  els.copyStatus.textContent = '';
});

els.btnCopy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.anonOutput.textContent);
    els.copyStatus.textContent = 'Скопировано';
  } catch (e) {
    els.copyStatus.textContent = 'Не удалось скопировать';
  }
});