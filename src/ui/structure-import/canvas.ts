import type { DrawingBond, DrawingPage, DrawingPoint } from '../../structure-import/drawing';
import { button, node } from '../project-dialog';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function createOriginalViewport(selectStructure: (id: string) => void) {
  const host = node('div'), controls = node('div'), surface = node('canvas'), status = node('p');
  host.className = 'structure-canvas';
  controls.className = 'structure-controls';
  surface.tabIndex = 0;
  surface.setAttribute('aria-label', '原始路线重建，方向键平移，加减键缩放');
  status.className = 'structure-hint';
  const ctx = surface.getContext('2d')!;
  let page: DrawingPage | undefined, highlight = new Set<string>(), x = 0, y = 0, scale = 1, fitScale = 1, frame = 0, fitOnRender = true;
  let drag: { id: number; x: number; y: number; moved: boolean } | null = null;

  const requestRender = () => { if (!frame) frame = requestAnimationFrame(render); };
  const show = ([a, b]: DrawingPoint): DrawingPoint => [a * scale + x, b * scale + y];
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  };

  function strokeBond(bond: DrawingBond) {
    let [x1, y1] = show(bond.start), [x2, y2] = show(bond.end);
    if (bond.display.endsWith('End')) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length === 0) return;
    const nx = (y1 - y2) / length, ny = (x2 - x1) / length;
    const spacing = clamp(scale * 2.6, 2, 7);
    ctx.lineWidth = bond.display === 'Bold' ? 2.5 : 1.2;
    if (bond.display.startsWith('Wedge')) {
      ctx.beginPath(); ctx.moveTo(x1, y1);
      ctx.lineTo(x2 + nx * spacing, y2 + ny * spacing); ctx.lineTo(x2 - nx * spacing, y2 - ny * spacing);
      ctx.fill();
    } else if (bond.display.startsWith('WedgedHash')) {
      for (let i = 1; i <= 6; i++) {
        const ratio = i / 7, w = spacing * ratio;
        const a = x1 + (x2 - x1) * ratio, b = y1 + (y2 - y1) * ratio;
        line(a - nx * w, b - ny * w, a + nx * w, b + ny * w);
      }
    } else if (bond.display === 'Wavy') {
      ctx.beginPath(); ctx.moveTo(x1, y1);
      for (let i = 1; i <= 12; i++) {
        const ratio = i / 12, shift = i === 12 ? 0 : Math.sin(i * Math.PI / 2) * spacing * .65;
        ctx.lineTo(x1 + (x2 - x1) * ratio + nx * shift, y1 + (y2 - y1) * ratio + ny * shift);
      }
      ctx.stroke();
    } else {
      const orders = bond.order === 3 ? [-spacing, 0, spacing] : bond.order >= 1.5 ? [-spacing / 2, spacing / 2] : [0];
      for (const [index, offset] of orders.entries()) {
        if (bond.order === 1.5 && index === 1 || ['Dash', 'Hash'].includes(bond.display)) ctx.setLineDash([3, 2]);
        line(x1 + nx * offset, y1 + ny * offset, x2 + nx * offset, y2 + ny * offset);
        ctx.setLineDash([]);
      }
    }
  }

  function render() {
    frame = 0;
    const width = surface.clientWidth, height = surface.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (surface.width !== Math.round(width * dpr)) surface.width = Math.round(width * dpr);
    if (surface.height !== Math.round(height * dpr)) surface.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!page) return;
    if (fitOnRender) {
      const [left, top, right, bottom] = page.bounds;
      scale = fitScale = Math.min(3.5, Math.max(0.000002,
        Math.min((width - 55) / Math.max(20, right - left), (height - 55) / Math.max(20, bottom - top))));
      x = width / 2 - (left + right) * scale / 2;
      y = height / 2 - (top + bottom) * scale / 2;
      fitOnRender = false;
    }
    for (const object of page.structures) {
      if (!object.bounds) continue;
      const [left, top, right, bottom] = object.bounds, [sx, sy] = show([left, top]), [ex, ey] = show([right, bottom]);
      if (ex < -30 || ey < -30 || sx > width + 30 || sy > height + 30) continue;
      const selected = highlight.has(object.id);
      if (selected || !object.nodes.length) {
        ctx.fillStyle = '#e0f0ff'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1.25;
        ctx.fillRect(sx - 12, sy - 12, ex - sx + 24, ey - sy + 24);
        ctx.strokeRect(sx - 12, sy - 12, ex - sx + 24, ey - sy + 24);
      }
      ctx.fillStyle = ctx.strokeStyle = '#0f172a';
      for (const bond of object.bonds) strokeBond(bond);
      ctx.font = clamp(10 * scale, 10, 22) + 'px Inter, Segoe UI, Microsoft YaHei UI, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const atom of object.nodes) {
        if (!atom.label) continue;
        const [px, py] = show(atom.at);
        ctx.strokeStyle = selected ? '#e0f0ff' : '#f8fafc'; ctx.lineWidth = 3.2;
        ctx.strokeText(atom.label, px, py); ctx.fillText(atom.label, px, py);
      }
      if (!object.nodes.length) ctx.fillText('对象 ' + object.id, sx, sy);
    }
    for (const arrow of page.arrows) {
      const [a, b] = show(arrow.start), [c, d] = show(arrow.end);
      ctx.strokeStyle = highlight.has(arrow.id) ? '#007aff' : '#475569'; ctx.lineWidth = 1.6;
      if (!arrow.directed) ctx.setLineDash([4, 3]);
      line(a, b, c, d); ctx.setLineDash([]);
      if (arrow.directed) {
        const angle = Math.atan2(d - b, c - a);
        for (const tip of [-.53, .53]) line(c, d, c - 9 * Math.cos(angle + tip), d - 9 * Math.sin(angle + tip));
      }
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.font = clamp(9 * scale, 10, 18) + 'px Inter, Segoe UI, Microsoft YaHei UI, sans-serif'; ctx.fillStyle = '#334155';
    for (const annotation of page.annotations) { const [a, b] = show(annotation.at); ctx.fillText(annotation.text, a, b); }
  }

  function zoom(factor: number, atX = surface.clientWidth / 2, atY = surface.clientHeight / 2) {
    const next = clamp(scale * factor, fitScale / 4, fitScale * 12);
    x = atX - (atX - x) * next / scale;
    y = atY - (atY - y) * next / scale;
    scale = next; requestRender();
  }
  const fit = () => { fitOnRender = true; requestRender(); };
  controls.append(button('放大', () => zoom(1.25)), button('缩小', () => zoom(.8)), button('适应视图', fit));
  surface.onpointerdown = event => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    surface.setPointerCapture(event.pointerId);
  };
  surface.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    drag.moved = true; drag.x = event.clientX; drag.y = event.clientY;
    x += dx; y += dy; requestRender();
  };
  surface.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    const moved = drag.moved; drag = null;
    if (moved || !page) return;
    const box = surface.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top;
    const candidates = page.structures.flatMap(object => {
      if (!object.bounds) return [];
      const [left, top, right, bottom] = object.bounds, [sx, sy] = show([left, top]), [ex, ey] = show([right, bottom]);
      if (px < sx - 14 || px > ex + 14 || py < sy - 14 || py > ey + 14) return [];
      const distance = Math.hypot(px - (sx + ex) / 2, py - (sy + ey) / 2);
      return [{ id: object.id, distance }];
    }).sort((a, b) => a.distance - b.distance);
    if (candidates[0]) selectStructure(candidates[0].id);
  };
  surface.onpointercancel = () => { drag = null; };
  surface.onkeydown = event => {
    const directions = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] };
    const shift = Object.hasOwn(directions, event.key) ? directions[event.key as keyof typeof directions] : undefined;
    if (shift) { x += shift[0]!; y += shift[1]!; requestRender(); }
    else if (event.key === '+' || event.key === '=') zoom(1.25);
    else if (event.key === '-') zoom(.8);
    else return;
    event.preventDefault();
  };
  const observer = new ResizeObserver(() => requestRender());
  observer.observe(surface);
  host.append(controls, surface, status);
  return { host, set(selectedPage: DrawingPage | undefined, emphasis: readonly string[]) {
    if (page !== selectedPage) fitOnRender = true;
    page = selectedPage; highlight = new Set(emphasis);
    status.textContent = page ? '按原有坐标重建 · 拖动平移' + (page.omitted ? ' · ' + page.omitted + ' 处绘图未完整重建，请参照原文件' : '')
      : '当前页没有可用的原图坐标。';
    requestRender();
  }, dispose() { observer.disconnect(); cancelAnimationFrame(frame); } };
}
