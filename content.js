/* content.js - WebNotes overlay injected into every page */
(function () {
  'use strict';
  if (window.__webNotesInitialized) return;
  window.__webNotesInitialized = true;

  /* ───────── helpers ───────── */
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function normalizeUrlLocal(href) {
    try {
      const u = new URL(href);
      if (u.hostname.endsWith('.translate.goog')) {
        const originalHost = u.hostname.replace('.translate.goog', '').replace(/---/g, '.');
        u.searchParams.delete('_x_tr_sl');
        u.searchParams.delete('_x_tr_tl');
        u.searchParams.delete('_x_tr_hl');
        u.searchParams.delete('_x_tr_pto');
        return `https://${originalHost}${u.pathname}${u.search}`.replace(/\/$/, '').replace(/\?$/, '');
      }
      u.hash = '';
      return u.toString().replace(/\/$/, '');
    } catch { return href; }
  }

  function isTranslateGoog() {
    return window.location.hostname.endsWith('.translate.goog');
  }

  // Get nearest text element near point for anchoring
  function getTextAnchor(x, y) {
    const els = document.elementsFromPoint(x - window.scrollX, y - window.scrollY);
    for (const el of els) {
      if (el === state.overlay || el.closest('#wn-toolbar') || el.closest('#wn-overlay')) continue;
      const txt = (el.textContent || '').trim().slice(0, 80);
      if (txt.length > 10) {
        return { selector: getSelector(el), text: txt };
      }
    }
    return null;
  }

  function getSelector(el) {
    if (el.id) return '#' + el.id;
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && parts.length < 4) {
      let s = cur.tagName.toLowerCase();
      if (cur.className) s += '.' + [...cur.classList].slice(0, 2).join('.');
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  // Resolve anchored position: try to find the anchor element, fall back to scroll%
  function resolvePosition(note) {
    const scrollH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, 1);
    const scrollW = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, 1);
    if (note.anchor) {
      try {
        const el = document.querySelector(note.anchor.selector);
        if (el) {
          const rect = el.getBoundingClientRect();
          const elPageY = rect.top + window.scrollY;
          const elPageX = rect.left + window.scrollX;
          return {
            x: elPageX + (note.anchorOffset ? note.anchorOffset.x : 0),
            y: elPageY + (note.anchorOffset ? note.anchorOffset.y : 0),
          };
        }
      } catch { /* ignore */ }
    }
    // Fallback: percentage
    return {
      x: (note.xPct || 0) * scrollW,
      y: (note.yPct || 0) * scrollH,
    };
  }

  function send(msg) {
    return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
  }

  /* ───────── state ───────── */
  const COLORS = ['#FFD700', '#FF6B6B', '#66CDAA', '#87CEEB', '#DDA0DD', '#FF8C00', '#98FB98'];
  const state = {
    notes: [],
    tool: 'select',   // select | text | rect | draw
    color: '#FFD700',
    strokeWidth: 3,
    visible: true,
    isDrawing: false,
    drawPoints: [],
    rectStart: null,
    activeNoteEl: null,
    pageUrl: normalizeUrlLocal(window.location.href),
    pageTitle: document.title,
    isGoogTranslate: isTranslateGoog(),
  };

  /* ───────── DOM refs ───────── */
  let toolbar, overlay, svgEl, rectPreview;
  let minimap, minimapVp;

  /* ══════════════════════════════════════════
     INIT
  ══════════════════════════════════════════ */
  function init() {
    createOverlay();
    createToolbar();
    createMinimap();
    loadNotes();
    watchLangChange();
    listenMessages();
  }

  /* ══════════════════════════════════════════
     OVERLAY  (absolute, sits over page)
  ══════════════════════════════════════════ */
  function createOverlay() {
    overlay = document.createElement('div');
    overlay.id = 'wn-overlay';
    // pointer-events managed per-tool
    document.body.appendChild(overlay);

    // SVG layer for rects & drawings
    svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.id = 'wn-svg';
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    overlay.appendChild(svgEl);

    // Resize SVG to match document
    resizeSvg();
    const ro = new ResizeObserver(resizeSvg);
    ro.observe(document.body);

    // Event listeners for drawing on overlay
    overlay.addEventListener('mousedown', onOverlayMouseDown);
    overlay.addEventListener('mousemove', onOverlayMouseMove);
    overlay.addEventListener('mouseup', onOverlayMouseUp);
  }

  function resizeSvg() {
    const h = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    const w = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth);
    svgEl.setAttribute('width', w);
    svgEl.setAttribute('height', h);
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
  }

  /* ══════════════════════════════════════════
     TOOLBAR
  ══════════════════════════════════════════ */
  function createToolbar() {
    // Outer group: holds minimap + toolbar side by side, and is what gets dragged
    const group = document.createElement('div');
    group.id = 'wn-tb-group';

    toolbar = document.createElement('div');
    toolbar.id = 'wn-toolbar';
    toolbar.innerHTML = `
      <div id="wn-tb-drag" title="拖动工具栏">⠿</div>
      <div class="wn-sep"></div>
      <button class="wn-btn wn-tool active" data-tool="select" title="选择/移动">▲</button>
      <button class="wn-btn wn-tool" data-tool="text" title="文字笔记 (T)">T</button>
      <button class="wn-btn wn-tool" data-tool="rect" title="矩形框选 (R)">□</button>
      <button class="wn-btn wn-tool" data-tool="draw" title="自由绘画 (D)">✏</button>
      <div class="wn-sep"></div>
      <div id="wn-color-wrap">
        <div id="wn-color-swatch"></div>
        <div id="wn-color-palette">
          ${COLORS.map(c => `<div class="wn-color-opt" data-color="${c}" style="background:${c}"></div>`).join('')}
          <input type="color" id="wn-color-custom" title="自定义颜色">
        </div>
      </div>
      <div class="wn-sep"></div>
      <label id="wn-width-wrap" title="笔触粗细">
        <span>粗细</span>
        <input type="range" id="wn-stroke-slider" min="1" max="12" value="3">
      </label>
      <div class="wn-sep"></div>
      <button class="wn-btn" id="wn-btn-translate" title="一键翻译 (切换中/英)">🌐</button>
      <button class="wn-btn" id="wn-btn-toggle" title="显示/隐藏笔记">👁</button>
      <button class="wn-btn" id="wn-btn-board" title="查看过往笔记">📋</button>
    `;
    group.appendChild(toolbar);
    document.body.appendChild(group);
    updateColorSwatch();
    setupToolbarEvents();
  }

  function updateColorSwatch() {
    const sw = document.getElementById('wn-color-swatch');
    if (sw) sw.style.background = state.color;
  }

  function setupToolbarEvents() {
    // Tool buttons
    toolbar.querySelectorAll('.wn-tool').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        setTool(btn.dataset.tool);
      });
    });

    // Color swatch toggle palette
    const swatch = document.getElementById('wn-color-swatch');
    const palette = document.getElementById('wn-color-palette');
    swatch.addEventListener('click', e => {
      e.stopPropagation();
      palette.style.display = palette.style.display === 'grid' ? 'none' : 'grid';
    });
    document.addEventListener('click', () => { palette.style.display = 'none'; });

    // Color options
    toolbar.querySelectorAll('.wn-color-opt').forEach(opt => {
      opt.addEventListener('click', e => {
        e.stopPropagation();
        state.color = opt.dataset.color;
        updateColorSwatch();
        palette.style.display = 'none';
      });
    });

    // Custom color
    const customColor = document.getElementById('wn-color-custom');
    customColor.addEventListener('input', () => {
      state.color = customColor.value;
      updateColorSwatch();
    });

    // Stroke slider
    const slider = document.getElementById('wn-stroke-slider');
    slider.addEventListener('input', () => { state.strokeWidth = +slider.value; });

    // Translate button
    document.getElementById('wn-btn-translate').addEventListener('click', toggleTranslate);

    // Toggle visibility
    document.getElementById('wn-btn-toggle').addEventListener('click', toggleVisibility);

    // Open notes board
    document.getElementById('wn-btn-board').addEventListener('click', () => {
      send({ type: 'OPEN_NOTES_BOARD' });
    });

    // Draggable: drag moves the whole group (minimap + toolbar)
    const group = document.getElementById('wn-tb-group');
    const dragHandle = document.getElementById('wn-tb-drag');
    let dragging = false, ox = 0, oy = 0;
    dragHandle.addEventListener('mousedown', e => {
      dragging = true;
      ox = e.clientX - group.getBoundingClientRect().left;
      oy = e.clientY - group.getBoundingClientRect().top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      group.style.left = (e.clientX - ox) + 'px';
      group.style.top = (e.clientY - oy) + 'px';
      group.style.right = 'auto';
      group.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
      if (e.key === 't' || e.key === 'T') setTool('text');
      if (e.key === 'r' || e.key === 'R') setTool('rect');
      if (e.key === 'd' || e.key === 'D') setTool('draw');
      if (e.key === 'Escape') setTool('select');
    });
  }

  function setTool(tool) {
    state.tool = tool;
    toolbar.querySelectorAll('.wn-tool').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));

    // cursor & pointer-events
    if (tool === 'select') {
      overlay.style.pointerEvents = 'none';
      document.body.style.cursor = '';
    } else {
      overlay.style.pointerEvents = 'all';
      document.body.style.cursor = tool === 'text' ? 'text' : tool === 'draw' ? 'crosshair' : 'crosshair';
    }
  }

  /* ══════════════════════════════════════════
     OVERLAY EVENTS
  ══════════════════════════════════════════ */
  function onOverlayMouseDown(e) {
    if (e.target.closest('#wn-toolbar')) return;
    const px = e.pageX, py = e.pageY;
    if (state.tool === 'text') {
      createTextNote(px, py);
      setTool('select');
    } else if (state.tool === 'rect') {
      state.isDrawing = true;
      state.rectStart = { x: px, y: py };
      rectPreview = document.createElement('div');
      rectPreview.className = 'wn-rect-preview';
      rectPreview.style.cssText = `left:${px}px;top:${py}px;border-color:${state.color};`;
      overlay.appendChild(rectPreview);
    } else if (state.tool === 'draw') {
      state.isDrawing = true;
      state.drawPoints = [{ x: px, y: py }];
    }
  }

  function onOverlayMouseMove(e) {
    const px = e.pageX, py = e.pageY;
    if (!state.isDrawing) return;
    if (state.tool === 'rect' && state.rectStart) {
      const x = Math.min(px, state.rectStart.x);
      const y = Math.min(py, state.rectStart.y);
      const w = Math.abs(px - state.rectStart.x);
      const h = Math.abs(py - state.rectStart.y);
      if (rectPreview) {
        rectPreview.style.left = x + 'px';
        rectPreview.style.top = y + 'px';
        rectPreview.style.width = w + 'px';
        rectPreview.style.height = h + 'px';
      }
    } else if (state.tool === 'draw') {
      state.drawPoints.push({ x: px, y: py });
      // Live draw preview via SVG path
      updateLiveDrawPreview();
    }
  }

  function onOverlayMouseUp(e) {
    if (!state.isDrawing) return;
    state.isDrawing = false;
    const px = e.pageX, py = e.pageY;

    if (state.tool === 'rect' && state.rectStart) {
      const x = Math.min(px, state.rectStart.x);
      const y = Math.min(py, state.rectStart.y);
      const w = Math.abs(px - state.rectStart.x);
      const h = Math.abs(py - state.rectStart.y);
      if (rectPreview) rectPreview.remove();
      rectPreview = null;
      if (w > 5 && h > 5) {
        addNote({ type: 'rect', x, y, w, h });
      }
      state.rectStart = null;
    } else if (state.tool === 'draw') {
      removeLiveDrawPreview();
      if (state.drawPoints.length > 2) {
        const pts = state.drawPoints;
        addNote({
          type: 'draw',
          points: pts,
          x: Math.min(...pts.map(p => p.x)),
          y: Math.min(...pts.map(p => p.y)),
        });
      }
      state.drawPoints = [];
    }
  }

  /* ══════════════════════════════════════════
     LIVE DRAW PREVIEW (SVG path while drawing)
  ══════════════════════════════════════════ */
  let livePathEl = null;
  function updateLiveDrawPreview() {
    if (!livePathEl) {
      livePathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      livePathEl.setAttribute('fill', 'none');
      livePathEl.setAttribute('stroke', state.color);
      livePathEl.setAttribute('stroke-width', state.strokeWidth);
      livePathEl.setAttribute('stroke-linecap', 'round');
      livePathEl.setAttribute('stroke-linejoin', 'round');
      svgEl.appendChild(livePathEl);
    }
    livePathEl.setAttribute('d', pointsToPath(state.drawPoints));
    livePathEl.setAttribute('stroke', state.color);
    livePathEl.setAttribute('stroke-width', state.strokeWidth);
  }

  function removeLiveDrawPreview() {
    if (livePathEl) { livePathEl.remove(); livePathEl = null; }
  }

  function pointsToPath(pts) {
    if (!pts.length) return '';
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L ${pts[i].x} ${pts[i].y}`;
    }
    return d;
  }

  /* ══════════════════════════════════════════
     NOTE CREATION
  ══════════════════════════════════════════ */
  function makeBaseNote(extra) {
    const scrollH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, 1);
    const scrollW = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, 1);
    return {
      id: uid(),
      url: state.pageUrl,
      pageTitle: document.title,
      color: state.color,
      strokeWidth: state.strokeWidth,
      createdAt: Date.now(),
      xPct: (extra.x || 0) / scrollW,
      yPct: (extra.y || 0) / scrollH,
      ...extra,
    };
  }

  function addNote(extra) {
    const anchor = getTextAnchor(extra.x || 0, extra.y || 0);
    const note = makeBaseNote({ ...extra, anchor: anchor || null });
    state.notes.push(note);
    renderNote(note);
    updateMinimap();
    persistNote(note);
  }

  function createTextNote(px, py) {
    const anchor = getTextAnchor(px, py);
    const note = makeBaseNote({ type: 'text', x: px, y: py, content: '', anchor: anchor || null });
    state.notes.push(note);
    const el = renderNote(note);
    // Focus for immediate typing
    const ta = el.querySelector('.wn-text-content');
    if (ta) { ta.focus(); }
    persistNote(note);
  }

  /* ══════════════════════════════════════════
     NOTE RENDERING
  ══════════════════════════════════════════ */
  function renderNote(note) {
    let el;
    if (note.type === 'text') el = renderTextNote(note);
    else if (note.type === 'rect') el = renderRectNote(note);
    else if (note.type === 'draw') el = renderDrawNote(note);
    return el;
  }

  function renderTextNote(note) {
    const pos = resolvePosition(note);
    const el = document.createElement('div');
    el.className = 'wn-note wn-note-text';
    el.dataset.noteId = note.id;
    el.style.cssText = `left:${pos.x}px;top:${pos.y}px;border-color:${note.color};`;
    el.innerHTML = `
      <div class="wn-note-header" style="background:${note.color}">
        <span class="wn-note-drag">⠿</span>
        <button class="wn-note-del" title="删除">✕</button>
      </div>
      <div class="wn-text-content" contenteditable="true" spellcheck="false">${escHtml(note.content || '')}</div>
    `;
    overlay.appendChild(el);
    makeDraggable(el, note);

    el.querySelector('.wn-note-del').addEventListener('click', e => {
      e.stopPropagation();
      deleteNote(note.id);
    });

    const ta = el.querySelector('.wn-text-content');
    ta.addEventListener('input', () => {
      note.content = ta.innerText;
      persistNote(note);
    });
    ta.addEventListener('mousedown', e => e.stopPropagation());

    return el;
  }

  function renderRectNote(note) {
    const pos = resolvePosition(note);
    const el = document.createElement('div');
    el.className = 'wn-note wn-note-rect';
    el.dataset.noteId = note.id;
    el.style.cssText = `left:${pos.x}px;top:${pos.y}px;width:${note.w}px;height:${note.h}px;border-color:${note.color};`;
    el.innerHTML = `<button class="wn-note-del" title="删除">✕</button>`;
    overlay.appendChild(el);
    makeDraggable(el, note, true);

    el.querySelector('.wn-note-del').addEventListener('click', e => {
      e.stopPropagation();
      deleteNote(note.id);
    });
    return el;
  }

  function renderDrawNote(note) {
    if (!note.points || note.points.length < 2) return null;
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const relPoints = note.points.map(p => ({ x: p.x, y: p.y }));
    pathEl.setAttribute('d', pointsToPath(relPoints));
    pathEl.setAttribute('fill', 'none');
    pathEl.setAttribute('stroke', note.color);
    pathEl.setAttribute('stroke-width', note.strokeWidth || 3);
    pathEl.setAttribute('stroke-linecap', 'round');
    pathEl.setAttribute('stroke-linejoin', 'round');
    pathEl.dataset.noteId = note.id;
    pathEl.style.cursor = 'pointer';
    pathEl.addEventListener('click', () => {
      if (confirm('删除这条笔迹？')) deleteNote(note.id);
    });
    svgEl.appendChild(pathEl);
    return pathEl;
  }

  function escHtml(s) {
    return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ══════════════════════════════════════════
     DRAGGABLE NOTES
  ══════════════════════════════════════════ */
  function makeDraggable(el, note, isRect) {
    const handle = isRect ? el : el.querySelector('.wn-note-drag');
    if (!handle) return;
    let dragging = false, ox = 0, oy = 0;
    handle.addEventListener('mousedown', e => {
      if (e.target.classList.contains('wn-note-del')) return;
      dragging = true;
      const rect = el.getBoundingClientRect();
      ox = e.clientX - rect.left;
      oy = e.clientY - rect.top;
      e.preventDefault();
      e.stopPropagation();
    });
    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      const newX = e.pageX - ox;
      const newY = e.pageY - oy;
      el.style.left = newX + 'px';
      el.style.top = newY + 'px';
      note.x = newX;
      note.y = newY;
      const scrollH = Math.max(document.body.scrollHeight, 1);
      const scrollW = Math.max(document.body.scrollWidth, 1);
      note.xPct = newX / scrollW;
      note.yPct = newY / scrollH;
    });
    document.addEventListener('mouseup', () => {
      if (dragging) { dragging = false; persistNote(note); }
    });
  }

  /* ══════════════════════════════════════════
     RESOLVE POSITION (anchor-aware)
  ══════════════════════════════════════════ */
  function resolvePosition(note) {
    return { x: note.x || 0, y: note.y || 0 };
  }

  /* ══════════════════════════════════════════
     STORAGE
  ══════════════════════════════════════════ */
  async function loadNotes() {
    const resp = await send({ type: 'GET_NOTES', url: state.pageUrl });
    if (!resp || !resp.notes) return;
    state.notes = resp.notes;
    renderAllNotes();
  }

  function renderAllNotes() {
    // Clear existing rendered notes
    overlay.querySelectorAll('.wn-note').forEach(e => e.remove());
    svgEl.querySelectorAll('[data-note-id]').forEach(e => e.remove());
    state.notes.forEach(note => renderNote(note));
    updateMinimap();
  }

  async function persistNote(note) {
    await send({ type: 'SAVE_NOTE', url: state.pageUrl, note });
  }

  async function deleteNote(noteId) {
    // Remove from DOM
    const el = overlay.querySelector(`[data-note-id="${noteId}"]`);
    if (el) el.remove();
    const svgEl2 = svgEl.querySelector(`[data-note-id="${noteId}"]`);
    if (svgEl2) svgEl2.remove();
    // Remove from state
    state.notes = state.notes.filter(n => n.id !== noteId);
    updateMinimap();
    await send({ type: 'DELETE_NOTE', url: state.pageUrl, noteId });
  }

  /* ══════════════════════════════════════════
     MINIMAP SCROLLBAR
  ══════════════════════════════════════════ */
  function createMinimap() {
    const group = document.getElementById('wn-tb-group');

    minimap = document.createElement('div');
    minimap.id = 'wn-minimap';

    minimapVp = document.createElement('div');
    minimapVp.id = 'wn-minimap-vp';
    minimap.appendChild(minimapVp);

    // Insert minimap to the LEFT of the toolbar
    group.insertBefore(minimap, toolbar);

    // Click anywhere → scroll to that % of document
    minimap.addEventListener('click', e => {
      if (e.target.classList.contains('wn-mm-bar')) return;
      const rect = minimap.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / rect.height;
      const docH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
      window.scrollTo({ top: ratio * docH - window.innerHeight / 2, behavior: 'smooth' });
    });

    window.addEventListener('scroll', updateMinimap, { passive: true });
    window.addEventListener('resize', updateMinimap, { passive: true });
  }

  function updateMinimap() {
    if (!minimap) return;
    const docH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, 1);
    const winH = window.innerHeight;
    const scrollTop = window.scrollY;

    // Viewport indicator position
    minimapVp.style.top = (scrollTop / docH * 100) + '%';
    minimapVp.style.height = Math.max(4, winH / docH * 100) + '%';

    // Remove old note bars
    minimap.querySelectorAll('.wn-mm-bar').forEach(b => b.remove());

    // Draw a bar for each note
    state.notes.forEach(note => {
      const noteY = note.y != null ? note.y
        : note.points && note.points.length ? Math.min(...note.points.map(p => p.y))
        : (note.yPct || 0) * docH;
      const bar = document.createElement('div');
      bar.className = 'wn-mm-bar';
      bar.style.top = (noteY / docH * 100) + '%';
      bar.style.background = note.color || '#FFD700';
      bar.title = note.type === 'text' ? (note.content || '文字笔记') : (note.type === 'rect' ? '矩形标注' : '绘画');
      bar.addEventListener('click', e => {
        e.stopPropagation();
        window.scrollTo({ top: Math.max(0, noteY - winH / 2), behavior: 'smooth' });
      });
      minimap.appendChild(bar);
    });
  }

  /* ══════════════════════════════════════════
     VISIBILITY TOGGLE
  ══════════════════════════════════════════ */
  // 👁 toolbar button: only show/hide notes overlay
  function toggleVisibility() {
    state.visible = !state.visible;
    overlay.style.display = state.visible ? '' : 'none';
    document.getElementById('wn-btn-toggle').style.opacity = state.visible ? '1' : '0.45';
  }

  // Popup "打开/关闭工具条": hide the entire plugin UI
  function toggleToolbar() {
    const group = document.getElementById('wn-tb-group');
    if (!group) return;
    const hidden = group.style.display === 'none';
    group.style.display = hidden ? '' : 'none';
    // Also sync overlay visibility with toolbar state
    overlay.style.display = hidden ? '' : 'none';
    state.visible = hidden;
  }

  /* ══════════════════════════════════════════
     TRANSLATION
  ══════════════════════════════════════════ */
  function toggleTranslate() {
    if (state.isGoogTranslate) {
      // Already on translate.goog → go back to original
      const orig = normalizeUrlLocal(window.location.href);
      window.location.href = orig;
    } else {
      const translateUrl = `https://translate.google.com/translate?sl=auto&tl=zh-CN&u=${encodeURIComponent(window.location.href)}`;
      window.location.href = translateUrl;
    }
  }

  /* ══════════════════════════════════════════
     WATCH FOR BROWSER TRANSLATE (html lang change)
  ══════════════════════════════════════════ */
  function watchLangChange() {
    const htmlEl = document.documentElement;
    let lastLang = htmlEl.lang;
    const obs = new MutationObserver(() => {
      if (htmlEl.lang !== lastLang) {
        lastLang = htmlEl.lang;
        // Re-resolve positions after small delay (DOM reflow)
        setTimeout(renderAllNotes, 500);
      }
    });
    obs.observe(htmlEl, { attributes: true, attributeFilter: ['lang'] });
  }

  /* ══════════════════════════════════════════
     LISTEN FOR MESSAGES FROM POPUP
  ══════════════════════════════════════════ */
  function listenMessages() {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'GET_STATUS') {
        sendResponse({ noteCount: state.notes.length, url: state.pageUrl });
      } else if (msg.type === 'TOGGLE_TOOLBAR') {
        toggleToolbar();
        sendResponse({});
      }
      return false;
    });
  }

  init();
})();
