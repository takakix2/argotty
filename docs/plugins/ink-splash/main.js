// ink-splash — India ink is thrown at the screen, runs down and fades.
//
//   printf '\a'               a few drops when any pane rings the bell (at most once every 3 seconds)
//   printf '\e]9;ink\a'       a few drops now
//   printf '\e]9;ink:14\a'    as many as you like (up to 30)
//
// It draws on a canvas of its own over the page. That is outside the plugin API, so a later Argotty may break it.
function createSplats(host, { color = "#050506" } = {}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50";
  host.append(canvas);
  const g = canvas.getContext("2d");
  const rand = (a, b) => a + Math.random() * (b - a);
  let splats = [], frame = 0;

  const resize = () => {
    const k = window.devicePixelRatio || 1;
    canvas.width = innerWidth * k;
    canvas.height = innerHeight * k;
    g.setTransform(k, 0, 0, k, 0, 0);
  };
  resize();
  addEventListener("resize", resize);

  const dot = (c, x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); };

  function paint(r) {
    const k = window.devicePixelRatio || 1, half = r * 3;
    const s = document.createElement("canvas");
    s.width = s.height = Math.ceil(half * 2 * k);
    const c = s.getContext("2d");
    c.scale(k, k);
    c.translate(half, half);
    c.fillStyle = color;
    // the body: a round blob with an uneven edge
    const edge = Array.from({ length: 22 }, () => r * rand(0.86, 1.14));
    const pt = (i) => { const a = (i / edge.length) * Math.PI * 2, d = edge[i % edge.length]; return [Math.cos(a) * d, Math.sin(a) * d]; };
    const mid = (i) => { const [a, b] = pt(i), [x, y] = pt(i + 1); return [(a + x) / 2, (b + y) / 2]; };
    c.beginPath();
    c.moveTo(...mid(0));
    for (let i = 1; i <= edge.length; i++) c.quadraticCurveTo(...pt(i), ...mid(i));
    c.fill();
    // fingers thrown out of the edge, each ending in a bead, and loose drops further out
    for (let i = 0, n = Math.round(rand(7, 12)); i < n; i++) {
      const a = rand(0, Math.PI * 2), len = r * rand(1.25, 2), w = r * rand(0.07, 0.16);
      const cos = Math.cos(a), sin = Math.sin(a);
      c.beginPath();
      c.moveTo(cos * r * 0.7 - sin * w * 2, sin * r * 0.7 + cos * w * 2);
      c.quadraticCurveTo(cos * r * 1.1, sin * r * 1.1, cos * len, sin * len);
      c.quadraticCurveTo(cos * r * 1.1, sin * r * 1.1, cos * r * 0.7 + sin * w * 2, sin * r * 0.7 - cos * w * 2);
      c.fill();
      dot(c, cos * len, sin * len, w * rand(0.8, 1.2));
    }
    for (let i = 0, n = Math.round(rand(10, 22)); i < n; i++) {
      const a = rand(0, Math.PI * 2), d = r * rand(1.3, 2.8);
      dot(c, Math.cos(a) * d, Math.sin(a) * d, r * rand(0.02, 0.09));
    }
    return { canvas: s, half };
  }

  function add(x, y, r, now) {
    const drips = Array.from({ length: Math.round(rand(1, 3)) }, () => ({
      dx: rand(-0.6, 0.6) * r, w: r * rand(0.08, 0.15), len: r * rand(1.2, 4), speed: rand(0.5, 1.1),
    }));
    splats.push({ x, y, r, born: now, image: paint(r), drips });
  }

  function draw(now) {
    g.clearRect(0, 0, innerWidth, innerHeight);
    splats = splats.filter((s) => now - s.born < s.life);
    for (const s of splats) {
      const age = (now - s.born) / 1000;
      if (age < 0) continue; // not thrown yet
      // hits bigger than it settles, within a tenth of a second
      const pop = age < 0.07 ? 0.45 + (age / 0.07) * 0.7 : 1 + 0.15 * Math.max(0, 1 - (age - 0.07) / 0.08);
      g.globalAlpha = 0.9 * Math.min(1, (s.life - (now - s.born)) / 900);
      g.fillStyle = color;
      for (const d of s.drips) {
        const t = Math.max(0, age - 0.15) * d.speed;
        const len = d.len * (1 - Math.exp(-t));
        const x = s.x + d.dx, top = s.y + s.r * 0.6;
        g.beginPath();
        g.moveTo(x - d.w, top);
        g.quadraticCurveTo(x - d.w * 0.35, top + len * 0.3, x - d.w * 0.4, top + len);
        g.lineTo(x + d.w * 0.4, top + len);
        g.quadraticCurveTo(x + d.w * 0.35, top + len * 0.3, x + d.w, top);
        g.fill();
        dot(g, x, top + len, d.w * 0.75);
      }
      const h = s.image.half * pop;
      g.drawImage(s.image.canvas, s.x - h, s.y - h, h * 2, h * 2);
    }
    g.globalAlpha = 1;
    frame = splats.length ? requestAnimationFrame(draw) : 0;
  }

  return {
    // `count` hits, one after another ("bota bota bota"), gone after `ms`.
    burst(count = 6, ms = 3200) {
      const now = performance.now(), unit = Math.min(innerWidth, innerHeight);
      let at = now;
      for (let i = 0; i < count; i++) {
        add(rand(0.08, 0.92) * innerWidth, rand(0.08, 0.72) * innerHeight, unit * (i === 0 ? 0.085 : rand(0.03, 0.075)), at);
        splats.at(-1).life = ms + rand(0, 500);
        at += rand(70, 190);
      }
      if (!frame) frame = requestAnimationFrame(draw);
    },
    clear() { splats = []; },
    remove() { cancelAnimationFrame(frame); removeEventListener("resize", resize); canvas.remove(); },
  };
}

export default function (argotty) {
  const splats = createSplats(document.body);
  let rung = -Infinity;
  argotty.on("bell", () => {
    // a shell may ring on every failed completion
    if (performance.now() - rung < 3000) return;
    rung = performance.now();
    splats.burst(6);
  });
  argotty.on("notify", ({ text }) => {
    const m = /^ink(?::(\d+))?$/.exec(text);
    if (m) splats.burst(Math.min(30, Number(m[1] ?? 6)));
  });
  return () => splats.remove();
}
