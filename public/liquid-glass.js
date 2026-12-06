/* ==========================================================
   Liquid glass for chen-verify

   Real refraction + a specular rim highlight, done with an SVG
   filter used as a backdrop-filter (technique from
   kube.io/blog/liquid-glass-css-svg).

   Only Chromium (Chrome, Edge, Brave, Opera, Android WebViews...)
   can use an SVG filter as a backdrop-filter. Everywhere else this
   script does nothing and the frosted-glass CSS stays as the
   fallback.

   Add ?glass=frosted to the URL to force the frosted fallback.
   ========================================================== */
(function () {
    'use strict';

    /* ------------------------------------------------------
       1. Only run on Chromium
       ------------------------------------------------------ */
    function isChromium() {
        const data = navigator.userAgentData;
        if (data && Array.isArray(data.brands)) {
            return data.brands.some(function (b) { return /Chromium/i.test(b.brand); });
        }
        // Older Chromium without userAgentData. Chrome on iOS ("CriOS") is
        // really WebKit, so it is excluded and gets frosted glass.
        return /Chrome\/\d+/.test(navigator.userAgent) &&
               !/CriOS|FxiOS|OPiOS|EdgiOS|Firefox/.test(navigator.userAgent);
    }

    const forceFrosted = new URLSearchParams(location.search).get('glass') === 'frosted';

    if (forceFrosted || !isChromium() || !window.CSS || !CSS.supports('backdrop-filter', 'blur(1px)')) {
        return;
    }

    /* ------------------------------------------------------
       2. Settings
       ------------------------------------------------------ */
    const REFRACTIVE_INDEX = 2.3;                       // how strongly the glass bends light (1.5 = normal glass)
    const SPECULAR_ANGLE = -60 * Math.PI / 180;         // where the light comes from

    // bezel     = width (px) of the curved rim that bends light
    // thickness = height (px) of the glass; bigger = stronger bend
    // blur      = background blur inside the glass
    // specular  = strength of the bright rim (0 to 1)
    const TARGETS = [
        { selector: '#form-step',    bezel: 34, thickness: 52, blur: 3.5, saturate: 1.45, specular: 0.65, refraction: 1 },
        { selector: '#success-step', bezel: 34, thickness: 52, blur: 3.5, saturate: 1.45, specular: 0.65, refraction: 1 },
        { selector: '.github-link',  bezel: 14, thickness: 22, blur: 1.2, saturate: 1.45, specular: 0.65, refraction: 1 }
    ];

    /* ------------------------------------------------------
       3. Glass surface and refraction maths
       ------------------------------------------------------ */

    // Convex "squircle" profile: 0 at the outer edge, 1 where the surface goes flat.
    function surface(x) {
        return Math.pow(1 - Math.pow(1 - x, 4), 0.25);
    }

    // How far (px) a straight-down ray is pushed sideways, for each
    // distance from the edge (Snell's law). Returns a lookup table.
    function buildDisplacementTable(bezel, thickness, samples) {
        const table = new Float32Array(samples);
        const eps = 1e-3;
        let max = 0;

        for (let i = 0; i < samples; i++) {
            const x = i / (samples - 1);
            const x1 = Math.max(x - eps, 0);
            const x2 = Math.min(x + eps, 1);

            const slope = (thickness / bezel) * (surface(x2) - surface(x1)) / (x2 - x1);
            const incident = Math.atan(slope);
            const refracted = Math.asin(Math.sin(incident) / REFRACTIVE_INDEX);
            const height = thickness * surface(x);

            const shift = height * Math.tan(incident - refracted);
            table[i] = shift;
            if (shift > max) max = shift;
        }
        return { table: table, max: max || 1 };
    }

    // Signed distance to a rounded rectangle. Writes into `out`:
    // [0] = distance inside the border (<= 0 means outside)
    // [1], [2] = outward unit normal
    const out = new Float64Array(3);

    function roundedRect(px, py, cx, cy, hx, hy, r) {
        const dx = px - cx;
        const dy = py - cy;
        const sx = dx < 0 ? -1 : 1;
        const sy = dy < 0 ? -1 : 1;
        const qx = Math.abs(dx) - hx;
        const qy = Math.abs(dy) - hy;
        const ox = Math.max(qx, 0);
        const oy = Math.max(qy, 0);
        const outer = Math.sqrt(ox * ox + oy * oy);

        out[0] = -(outer + Math.min(Math.max(qx, qy), 0) - r);

        if (outer > 0) {
            out[1] = sx * ox / outer;
            out[2] = sy * oy / outer;
        } else if (qx > qy) {
            out[1] = sx;
            out[2] = 0;
        } else {
            out[1] = 0;
            out[2] = sy;
        }
    }

    function makeCanvas(w, h) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
    }

    // Displacement map: red = x shift, green = y shift, 127.5 = no shift.
    function buildDisplacementMap(w, h, radius, cfg, lookup) {
        const canvas = makeCanvas(w, h);
        const ctx = canvas.getContext('2d');
        const img = ctx.createImageData(w, h);
        const data = img.data;

        const cx = w / 2, cy = h / 2;
        const hx = w / 2 - radius, hy = h / 2 - radius;
        const last = lookup.table.length - 1;

        let o = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++, o += 4) {
                let r = 127.5, g = 127.5;

                roundedRect(x + 0.5, y + 0.5, cx, cy, hx, hy, radius);
                const d = out[0];

                if (d > 0 && d < cfg.bezel) {
                    const t = (d / cfg.bezel) * last;
                    const i = Math.min(Math.floor(t), last - 1);
                    const f = t - i;
                    const m = (lookup.table[i] * (1 - f) + lookup.table[i + 1] * f) / lookup.max;

                    // Convex glass: look further INSIDE the shape, so push against the outward normal.
                    r = 127.5 - out[1] * m * 127.5;
                    g = 127.5 - out[2] * m * 127.5;
                }

                data[o] = r;
                data[o + 1] = g;
                data[o + 2] = 128;
                data[o + 3] = 255;
            }
        }

        ctx.putImageData(img, 0, 0);
        return canvas.toDataURL('image/png');
    }

    // Specular map: a thin bright rim that is strongest where the edge faces the light.
    function buildSpecularMap(w, h, radius, cfg, scale) {
        const cw = Math.round(w * scale);
        const ch = Math.round(h * scale);
        const canvas = makeCanvas(cw, ch);
        const ctx = canvas.getContext('2d');
        const img = ctx.createImageData(cw, ch);
        const data = img.data;

        const cx = w / 2, cy = h / 2;
        const hx = w / 2 - radius, hy = h / 2 - radius;

        const lightX = Math.cos(SPECULAR_ANGLE);
        const lightY = Math.sin(SPECULAR_ANGLE);

        const rim = 1.7;                                   // crisp line width (px)
        const glowWidth = Math.max(cfg.bezel * 0.6, 6);    // soft glow width (px)

        let o = 0;
        for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++, o += 4) {
                roundedRect((x + 0.5) / scale, (y + 0.5) / scale, cx, cy, hx, hy, radius);
                const d = out[0];
                if (d <= 0 || d > glowWidth) continue;

                // How directly this part of the edge faces the light (both sides glow).
                const facing = Math.abs(out[1] * lightX + out[2] * lightY);

                const feather = Math.min(d / 0.8, 1);
                const crisp = d < rim ? Math.pow(1 - d / rim, 2) * feather : 0;
                const glow = Math.pow(1 - d / glowWidth, 2) * 0.22;

                const a = (crisp * (0.25 + 0.75 * facing) + glow * facing) * cfg.specular;

                data[o] = 255;
                data[o + 1] = 255;
                data[o + 2] = 255;
                data[o + 3] = Math.min(255, a * 255);
            }
        }

        ctx.putImageData(img, 0, 0);
        return canvas.toDataURL('image/png');
    }

    /* ------------------------------------------------------
       4. SVG filter
       ------------------------------------------------------ */
    const SVG_NS = 'http://www.w3.org/2000/svg';

    function svg(tag, attrs) {
        const el = document.createElementNS(SVG_NS, tag);
        for (const k in attrs) el.setAttribute(k, attrs[k]);
        return el;
    }

    let defs = null;

    function ensureDefs() {
        if (defs) return defs;
        const root = svg('svg', { width: '0', height: '0', 'aria-hidden': 'true' });
        root.style.position = 'absolute';
        root.style.pointerEvents = 'none';
        defs = svg('defs', {});
        root.appendChild(defs);
        document.body.appendChild(root);
        return defs;
    }

    function createFilter(id, w, h, maps, cfg) {
        const filter = svg('filter', {
            id: id,
            x: 0, y: 0, width: w, height: h,
            filterUnits: 'userSpaceOnUse',
            'color-interpolation-filters': 'sRGB'
        });

        filter.appendChild(svg('feGaussianBlur', { 'in': 'SourceGraphic', stdDeviation: cfg.blur, result: 'blurred' }));
        filter.appendChild(svg('feImage', { href: maps.displacement, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'dmap' }));
        filter.appendChild(svg('feDisplacementMap', {
            'in': 'blurred', in2: 'dmap',
            // the map only spans +/- scale/2, so double it to reach the real pixel shift
            scale: 2 * maps.maxShift * cfg.refraction,
            xChannelSelector: 'R', yChannelSelector: 'G',
            result: 'refracted'
        }));
        filter.appendChild(svg('feColorMatrix', { 'in': 'refracted', type: 'saturate', values: cfg.saturate, result: 'vivid' }));
        filter.appendChild(svg('feImage', { href: maps.specular, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'spec' }));
        filter.appendChild(svg('feComposite', { 'in': 'spec', in2: 'vivid', operator: 'over' }));

        ensureDefs().appendChild(filter);
        return filter;
    }

    /* ------------------------------------------------------
       5. Apply to elements and keep sized correctly
       ------------------------------------------------------ */
    let counter = 0;
    const applied = new Map();   // element -> { w, h, filter }

    function parseRadius(value, w, h) {
        const n = parseFloat(value) || 0;
        const px = String(value).indexOf('%') > -1 ? (n / 100) * Math.min(w, h) : n;
        return Math.max(0, Math.min(px, w / 2, h / 2));
    }

    function apply(el, cfg) {
        const w = Math.round(el.offsetWidth);
        const h = Math.round(el.offsetHeight);
        if (!w || !h) return;                               // hidden right now

        const prev = applied.get(el);
        if (prev && prev.w === w && prev.h === h) return;   // nothing changed

        try {
            // Turn on the liquid styles first so we read the radius they set.
            el.setAttribute('data-liquid', '');
            const radius = parseRadius(getComputedStyle(el).borderTopLeftRadius, w, h);

            const lookup = buildDisplacementTable(cfg.bezel, cfg.thickness, 128);
            const maps = {
                displacement: buildDisplacementMap(w, h, radius, cfg, lookup),
                specular: buildSpecularMap(w, h, radius, cfg, Math.min(window.devicePixelRatio || 1, 2)),
                maxShift: lookup.max
            };

            // A fresh id each time forces Chrome to redraw the backdrop.
            const id = 'liquid-glass-' + (++counter);
            const filter = createFilter(id, w, h, maps, cfg);

            el.style.webkitBackdropFilter = 'url(#' + id + ')';
            el.style.backdropFilter = 'url(#' + id + ')';

            if (prev && prev.filter.parentNode) prev.filter.parentNode.removeChild(prev.filter);
            applied.set(el, { w: w, h: h, filter: filter });
        } catch (err) {
            // Anything goes wrong: drop back to the frosted-glass CSS.
            console.warn('Liquid glass disabled for', el, err);
            el.removeAttribute('data-liquid');
            el.style.removeProperty('-webkit-backdrop-filter');
            el.style.removeProperty('backdrop-filter');
            applied.delete(el);
        }
    }

    function start() {
        TARGETS.forEach(function (cfg) {
            const el = document.querySelector(cfg.selector);
            if (!el) return;

            apply(el, cfg);                                 // first build is immediate

            let timer = null;
            new ResizeObserver(function () {
                // Later size changes are debounced so we don't rebuild on every frame.
                clearTimeout(timer);
                timer = setTimeout(function () { apply(el, cfg); }, applied.has(el) ? 120 : 0);
            }).observe(el, { box: 'border-box' });
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
