// notes-board.js

const NOTE_COLORS = {
  '#FFD700': '#FFF9C4',
  '#FF6B6B': '#FFCDD2',
  '#66CDAA': '#C8E6C9',
  '#87CEEB': '#BBDEFB',
  '#DDA0DD': '#E1BEE7',
  '#FF8C00': '#FFE0B2',
  '#98FB98': '#DCEDC8',
};

function lightColor(hex) {
  return NOTE_COLORS[hex] || hex + '44';
}

function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('zh-CN') + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function typeLabel(note) {
  if (note.type === 'text') return { icon: '📝', label: '文字' };
  if (note.type === 'rect') return { icon: '□', label: '矩形' };
  if (note.type === 'draw') return { icon: '✏', label: '绘画' };
  return { icon: '?', label: '未知' };
}

function pointsToPath(pts) {
  if (!pts || !pts.length) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) d += ` L ${pts[i].x} ${pts[i].y}`;
  return d;
}

function drawThumbnail(note) {
  if (note.type !== 'draw' || !note.points?.length) return null;
  const xs = note.points.map(p => p.x);
  const ys = note.points.map(p => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const maxX = Math.max(...xs), maxY = Math.max(...ys);
  const w = maxX - minX + 10, h = maxY - minY + 10;
  const scale = Math.min(180 / w, 80 / h, 1);
  const relPts = note.points.map(p => ({ x: (p.x - minX + 5), y: (p.y - minY + 5) }));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', Math.round(w * scale));
  svg.setAttribute('height', Math.round(h * scale));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pointsToPath(relPts));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', note.color || '#333');
  path.setAttribute('stroke-width', note.strokeWidth || 3);
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  const wrap = document.createElement('div');
  wrap.className = 'note-svg-thumb';
  wrap.appendChild(svg);
  return wrap;
}

function escHtml(s) {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ═══════════════════════════════════════ */
/*  MAIN                                   */
/* ═══════════════════════════════════════ */
let allEntries = [];
let translateMode = false;
let zoom = 1;
let panX = 0, panY = 0;

async function loadAll() {
  const resp = await send({ type: 'GET_ALL_URLS' });
  allEntries = resp?.entries || [];
  render(allEntries);
}

function render(entries) {
  const inner = document.getElementById('board-inner');
  const empty = document.getElementById('empty-state');
  // Clear previous groups
  inner.querySelectorAll('.page-group').forEach(g => g.remove());

  if (!entries.length) {
    empty.style.display = 'flex';
    return;
  }
  empty.style.display = 'none';

  // Sort by most recent note
  entries.sort((a, b) => {
    const aMax = Math.max(...a.notes.map(n => n.createdAt || 0));
    const bMax = Math.max(...b.notes.map(n => n.createdAt || 0));
    return bMax - aMax;
  });

  for (const entry of entries) {
    inner.appendChild(buildGroup(entry));
  }
}

function buildGroup(entry) {
  const group = document.createElement('div');
  group.className = 'page-group';
  group.dataset.url = entry.url;

  const header = document.createElement('div');
  header.className = 'page-group-header';

  const title = document.createElement('div');
  title.className = 'page-group-title';
  // Use page title from any note, fall back to URL
  const titleStr = entry.notes.find(n => n.pageTitle)?.pageTitle || entry.url;
  title.textContent = titleStr;
  title.title = entry.url;

  const countBadge = document.createElement('span');
  countBadge.className = 'page-note-count';
  countBadge.textContent = entry.notes.length + ' 条';

  const link = document.createElement('a');
  link.className = 'page-link';
  link.href = entry.url;
  link.target = '_blank';
  link.innerHTML = '🔗 打开网页';

  header.appendChild(title);
  header.appendChild(countBadge);
  header.appendChild(link);
  group.appendChild(header);

  const row = document.createElement('div');
  row.className = 'notes-row';
  entry.notes.forEach(note => row.appendChild(buildCard(note, entry.url)));
  group.appendChild(row);

  return group;
}

function buildCard(note, url) {
  const { icon, label } = typeLabel(note);
  const bg = lightColor(note.color || '#FFD700');
  const headerBg = note.color || '#FFD700';

  const card = document.createElement('div');
  card.className = `note-card type-${note.type}`;
  card.dataset.noteId = note.id;
  card.dataset.url = url;
  card.style.background = bg;

  const hdr = document.createElement('div');
  hdr.className = 'note-card-header';
  hdr.style.background = headerBg;
  hdr.innerHTML = `<span class="note-type-icon">${icon}</span><span>${label}笔记</span><span class="note-card-time">${formatTime(note.createdAt || 0)}</span>`;
  card.appendChild(hdr);

  if (note.type === 'draw') {
    const thumb = drawThumbnail(note);
    if (thumb) card.appendChild(thumb);
    const body = document.createElement('div');
    body.className = 'note-card-body';
    body.textContent = '[绘画笔记]';
    card.appendChild(body);
  } else if (note.type === 'rect') {
    const body = document.createElement('div');
    body.className = 'note-card-body';
    body.textContent = `[矩形标注 ${Math.round(note.w || 0)}×${Math.round(note.h || 0)}]`;
    card.appendChild(body);
  } else {
    const body = document.createElement('div');
    body.className = 'note-card-body';
    body.dataset.original = note.content || '';
    body.textContent = note.content || '(空白笔记)';
    card.appendChild(body);
  }

  const delBtn = document.createElement('button');
  delBtn.className = 'note-card-del';
  delBtn.title = '删除';
  delBtn.textContent = '✕';
  delBtn.addEventListener('click', async e => {
    e.stopPropagation();
    if (!confirm('确认删除这条笔记？')) return;
    await send({ type: 'DELETE_NOTE', url, noteId: note.id });
    card.remove();
    // Update count badge
    const group = document.querySelector(`.page-group[data-url="${CSS.escape(url)}"]`);
    if (group) {
      const remaining = group.querySelectorAll('.note-card').length;
      const badge = group.querySelector('.page-note-count');
      if (badge) badge.textContent = remaining + ' 条';
      if (remaining === 0) group.remove();
    }
  });
  card.appendChild(delBtn);

  return card;
}

/* ─── Translation ─── */
async function translateAll() {
  const bodies = document.querySelectorAll('.note-card-body[data-original]');
  if (translateMode) {
    // Restore originals
    bodies.forEach(b => {
      b.textContent = b.dataset.original;
      b.classList.remove('translated');
    });
    translateMode = false;
    document.getElementById('btn-translate-all').textContent = '🌐 翻译笔记';
    return;
  }
  translateMode = true;
  document.getElementById('btn-translate-all').textContent = '🌐 显示原文';
  for (const body of bodies) {
    const orig = body.dataset.original;
    if (!orig || orig === '(空白笔记)') continue;
    body.classList.add('translating');
    const resp = await send({ type: 'TRANSLATE', text: orig, lang: 'zh-CN' });
    body.classList.remove('translating');
    if (resp?.translation) {
      body.dataset.translated = resp.translation;
      body.textContent = resp.translation;
      body.classList.add('translated');
    }
  }
}

/* ─── Search ─── */
function applySearch(query) {
  const q = query.toLowerCase();
  document.querySelectorAll('.note-card').forEach(card => {
    const body = card.querySelector('.note-card-body');
    const text = (body?.textContent || '').toLowerCase();
    const groupTitle = card.closest('.page-group')?.querySelector('.page-group-title')?.textContent.toLowerCase() || '';
    card.style.display = (!q || text.includes(q) || groupTitle.includes(q)) ? '' : 'none';
  });
}

/* ─── Zoom & Pan ─── */
function applyTransform() {
  const board = document.getElementById('board');
  board.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  board.style.transformOrigin = '0 0';
  document.getElementById('zoom-label').textContent = Math.round(zoom * 100) + '%';
}

function setupZoomPan() {
  const wrap = document.getElementById('board-wrap');
  // Wheel to zoom
  wrap.addEventListener('wheel', e => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    zoom = Math.max(0.2, Math.min(3, zoom + delta));
    applyTransform();
  }, { passive: false });

  // Drag to pan
  let dragging = false, startX = 0, startY = 0, startPanX = 0, startPanY = 0;
  wrap.addEventListener('mousedown', e => {
    if (e.target.closest('.note-card') || e.target.closest('.page-link') || e.target.closest('button')) return;
    dragging = true;
    startX = e.clientX; startY = e.clientY;
    startPanX = panX; startPanY = panY;
    wrap.classList.add('panning');
  });
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    panX = startPanX + (e.clientX - startX);
    panY = startPanY + (e.clientY - startY);
    applyTransform();
  });
  document.addEventListener('mouseup', () => { dragging = false; wrap.classList.remove('panning'); });

  // Zoom buttons
  document.getElementById('btn-zoom-in').addEventListener('click', () => { zoom = Math.min(3, zoom + 0.1); applyTransform(); });
  document.getElementById('btn-zoom-out').addEventListener('click', () => { zoom = Math.max(0.2, zoom - 0.1); applyTransform(); });
  document.getElementById('btn-zoom-reset').addEventListener('click', () => { zoom = 1; panX = 0; panY = 0; applyTransform(); });
}

/* ─── Init ─── */
document.getElementById('btn-translate-all').addEventListener('click', translateAll);
document.getElementById('search-box').addEventListener('input', e => applySearch(e.target.value));
setupZoomPan();
applyTransform();
loadAll();
