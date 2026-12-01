/* MAS STUDIO knobs: turns the range inputs inside `.knobs` into rotary knobs.
   The real <input type="range"> stays in the DOM (hidden), so the app logic, presets, projects and undo keep working unchanged. */
(() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg', A0 = -135, A1 = 135, CX = 44, CY = 44;
  const polar = (r, deg) => { const a = (deg - 90) * Math.PI / 180; return [CX + r * Math.cos(a), CY + r * Math.sin(a)]; };
  const arc = (r, a, b) => { if (Math.abs(b - a) < 0.4) return ''; const p = polar(r, a), q = polar(r, b); return 'M' + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + 'A' + r + ' ' + r + ' 0 ' + ((b - a) > 180 ? 1 : 0) + ' 1 ' + q[0].toFixed(2) + ' ' + q[1].toFixed(2); };
  const el = (name, attrs, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.appendChild(n); return n; };
  const decimals = (step) => { const s = String(step); return s.indexOf('.') < 0 ? 0 : s.length - s.indexOf('.') - 1; };
  const knobs = [];

  function build(ctl) {
    const input = ctl.querySelector('input[type="range"]'); if (!input || ctl.classList.contains('knob-ctl')) return;
    const label = ctl.querySelector('label'), out = ctl.querySelector('output');
    const min = parseFloat(input.min), max = parseFloat(input.max), step = parseFloat(input.step) || 1, dec = decimals(input.step || '1');
    const bipolar = min < 0 && max > 0;
    ctl.classList.add('knob-ctl');
    const node = document.createElement('div'); node.className = 'knob'; node.tabIndex = 0; node.setAttribute('role', 'slider');
    node.setAttribute('aria-label', label ? label.textContent.trim() : input.id);
    node.setAttribute('aria-valuemin', min); node.setAttribute('aria-valuemax', max);
    const svg = el('svg', { viewBox: '4 4 80 70', 'aria-hidden': 'true' }, node);
    const defs = el('defs', {}, svg);
    const rg = el('radialGradient', { id: 'kc-' + input.id, cx: '.35', cy: '.3', r: '.9' }, defs);
    el('stop', { offset: '0', 'stop-color': '#4a4a52' }, rg); el('stop', { offset: '.55', 'stop-color': '#1c1c21' }, rg); el('stop', { offset: '1', 'stop-color': '#0a0a0c' }, rg);
    el('path', { d: arc(35, A0, A1), class: 'k-track', fill: 'none', 'stroke-linecap': 'round' }, svg);
    const val = el('path', { class: 'k-val', fill: 'none', 'stroke-linecap': 'round' }, svg);
    el('circle', { cx: CX, cy: CY, r: 25, fill: 'url(#kc-' + input.id + ')', class: 'k-cap' }, svg);
    el('circle', { cx: CX, cy: CY, r: 25, fill: 'none', class: 'k-rim' }, svg);
    const notch = el('line', { x1: CX, y1: CY - 9, x2: CX, y2: CY - 21, class: 'k-notch', 'stroke-linecap': 'round' }, svg);
    ctl.prepend(node);
    input.tabIndex = -1; input.setAttribute('aria-hidden', 'true');
    const k = { input, node, val, notch, out, min, max, step, dec, bipolar };
    knobs.push(k);

    const fire = (type) => input.dispatchEvent(new Event(type, { bubbles: true }));
    const setValue = (v, commit) => {
      v = Math.max(min, Math.min(max, Math.round((v - min) / step) * step + min)); v = Number(v.toFixed(dec + 1));
      if (String(v) !== String(parseFloat(input.value))) { input.value = String(v); fire('input'); }
      paint(k); if (commit) fire('change');
    };
    let drag = null;
    node.addEventListener('pointerdown', (e) => { if (e.button) return; node.setPointerCapture(e.pointerId); node.focus({ preventScroll: true }); drag = { y: e.clientY, v: parseFloat(input.value) }; node.classList.add('drag'); e.preventDefault(); });
    node.addEventListener('pointermove', (e) => { if (!drag) return; const span = e.shiftKey ? 520 : 170; setValue(drag.v + (drag.y - e.clientY) / span * (max - min), false); });
    const end = () => { if (!drag) return; drag = null; node.classList.remove('drag'); fire('change'); };
    node.addEventListener('pointerup', end); node.addEventListener('pointercancel', end);
    node.addEventListener('dblclick', () => { const d = parseFloat(input.defaultValue); if (!isNaN(d)) setValue(d, true); });
    node.addEventListener('keydown', (e) => {
      const v = parseFloat(input.value); let n = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') n = v + step; else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') n = v - step;
      else if (e.key === 'PageUp') n = v + step * 10; else if (e.key === 'PageDown') n = v - step * 10; else if (e.key === 'Home') n = min; else if (e.key === 'End') n = max;
      if (n === null) return; e.preventDefault(); setValue(n, true);
    });
    paint(k);
  }

  function paint(k) {
    const v = parseFloat(k.input.value), f = (v - k.min) / ((k.max - k.min) || 1), ang = A0 + Math.max(0, Math.min(1, f)) * (A1 - A0);
    const from = k.bipolar ? A0 + ((0 - k.min) / ((k.max - k.min) || 1)) * (A1 - A0) : A0;
    k.val.setAttribute('d', arc(35, Math.min(from, ang), Math.max(from, ang)));
    k.notch.setAttribute('transform', 'rotate(' + ang.toFixed(1) + ' ' + CX + ' ' + CY + ')');
    k.node.setAttribute('aria-valuenow', v);
    k.node.setAttribute('aria-valuetext', k.out && k.out.textContent.trim() ? k.out.textContent.trim() : String(v));
  }
  window.knobsRefresh = () => knobs.forEach(paint);

  function init() { document.querySelectorAll('.knobs .ctl').forEach(build); window.knobsRefresh(); }
  document.addEventListener('input', (e) => { if (e.target && e.target.type === 'range') knobs.forEach((k) => { if (k.input === e.target) paint(k); }); }, true);
  document.addEventListener('change', () => setTimeout(window.knobsRefresh, 0), true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
