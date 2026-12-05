// Force-directed graph of notes and their [[links]], drawn on a canvas.
// Drag background to pan, scroll to zoom, drag nodes to move, click to open.

export function drawGraph(canvas, app, onOpen) {
  const { state } = app;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const css = getComputedStyle(document.documentElement);
  const color = v => css.getPropertyValue(v).trim();

  const paths = [...state.notes.keys()];
  const nodes = paths.map((p, i) => {
    const a = (i / paths.length) * Math.PI * 2;
    const r = 50 + Math.sqrt(paths.length) * 20;
    return { id: p, label: app.baseName(p), x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, deg: 0 };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = [];
  const seen = new Set();
  for (const [src, targets] of state.links) {
    for (const t of targets) {
      const dst = app.resolve(t);
      if (!dst || dst === src || !byId.has(src)) continue;
      const key = [src, dst].sort().join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([byId.get(src), byId.get(dst)]);
      byId.get(src).deg++; byId.get(dst).deg++;
    }
  }

  let view = { x: 0, y: 0, k: 1 };
  let hover = null, drag = null, pan = null, alpha = 1, raf = 0;
  const current = state.current;

  function resize() {
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
  }
  resize();

  function step() {
    if (alpha < 0.005) return;
    alpha *= 0.985;
    // repulsion
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy || 0.01;
        if (d2 > 250000) continue;
        const f = (1500 / d2) * alpha;
        const d = Math.sqrt(d2);
        dx /= d; dy /= d;
        a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
      }
    }
    // springs
    for (const [a, b] of edges) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - 80) * 0.02 * alpha;
      a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
    // gravity + integrate
    for (const n of nodes) {
      n.vx -= n.x * 0.002 * alpha; n.vy -= n.y * 0.002 * alpha;
      if (n === drag) continue;
      n.vx *= 0.85; n.vy *= 0.85;
      n.x += n.vx; n.y += n.vy;
    }
  }

  const radius = n => 4 + Math.min(10, Math.sqrt(n.deg) * 2);

  function draw() {
    const w = canvas.width, h = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, w / 2 + view.x * dpr, h / 2 + view.y * dpr);
    const linked = hover ? new Set(edges.filter(e => e.includes(hover)).flat()) : null;

    ctx.lineWidth = 1 / view.k;
    for (const [a, b] of edges) {
      const hot = hover && (a === hover || b === hover);
      ctx.strokeStyle = hot ? color('--accent') : color('--border');
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.font = `${12 / view.k}px sans-serif`;
    ctx.textAlign = 'center';
    for (const n of nodes) {
      const dim = linked && !linked.has(n);
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = n.id === current ? color('--accent-2') : n === hover ? color('--accent') : color('--fg-dim');
      ctx.beginPath(); ctx.arc(n.x, n.y, radius(n), 0, Math.PI * 2); ctx.fill();
      if (view.k > 0.6 || n === hover || n.deg > 3) {
        ctx.fillStyle = color('--fg');
        ctx.fillText(n.label, n.x, n.y + radius(n) + 12 / view.k);
      }
    }
    ctx.globalAlpha = 1;
  }

  function loop() { step(); draw(); raf = requestAnimationFrame(loop); }
  loop();

  const toWorld = e => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left - r.width / 2 - view.x) / view.k, y: (e.clientY - r.top - r.height / 2 - view.y) / view.k };
  };
  const hit = p => nodes.find(n => (n.x - p.x) ** 2 + (n.y - p.y) ** 2 <= (radius(n) + 4) ** 2);
  let moved = false;

  const onDown = e => {
    moved = false;
    const p = toWorld(e);
    drag = hit(p);
    if (!drag) pan = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = e => {
    const p = toWorld(e);
    if (drag) { drag.x = p.x; drag.y = p.y; alpha = Math.max(alpha, 0.3); moved = true; }
    else if (pan) { view.x = pan.vx + e.clientX - pan.sx; view.y = pan.vy + e.clientY - pan.sy; moved = true; }
    else { hover = hit(p) || null; canvas.style.cursor = hover ? 'pointer' : 'grab'; }
  };
  const onUp = () => {
    if (drag && !moved) onOpen(drag.id);
    drag = null; pan = null;
  };
  const onWheel = e => {
    e.preventDefault();
    const k = Math.min(4, Math.max(0.2, view.k * (e.deltaY < 0 ? 1.1 : 0.9)));
    view.x *= k / view.k; view.y *= k / view.k; view.k = k;
  };

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('resize', resize);

  return () => {
    cancelAnimationFrame(raf);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('wheel', onWheel);
    window.removeEventListener('resize', resize);
  };
}
