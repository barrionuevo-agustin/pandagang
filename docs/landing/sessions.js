(() => {
  const canvas = document.querySelector('#session-scene');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = 800;
  const height = 520;
  const backdrop = document.createElement('canvas');
  const palette = getComputedStyle(document.documentElement);
  const matcha = palette.getPropertyValue('--pg-matcha').trim();
  const paper = palette.getPropertyValue('--pg-piedra').trim();
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const status = document.querySelector('#process-status');
  const currentStatus = document.querySelector('#process-status-current');
  const previousStatus = document.querySelector('#process-status-previous');
  const description = document.querySelector('#stage-description');
  const steps = [...document.querySelectorAll('[data-step]')];
  const playback = document.querySelector('#playback');
  const progressBar = document.querySelector('#scene-progress');
  const scene = canvas.closest('.scene');
  const duration = 6800;
  const resetStart = 7600;
  const loopDuration = 8220;
  const closing = 5090;
  const retract = 5400;
  const released = 6480;
  const statusFadeDuration = 180;
  const labels = document.documentElement.lang === 'es' ? {
    connect: 'Playwright envía una petición CDP por WebSocket al gateway.',
    launch: 'Cada conexión admitida inicia su propio proceso de Lightpanda.',
    release: 'Al cerrarse el navegador y detenerse el proceso, se libera el cupo.',
    admission: 'ADMISIÓN', session: 'SESIÓN', slot: 'Cupo libre',
    closing: 'CERRANDO', starting: 'INICIANDO', active: 'ACTIVO',
    activeProcess: '1 proceso activo', activeProcesses: 'procesos activos',
    closingAll: 'Cerrando las sesiones restantes', stopping: 'Deteniendo el proceso', closingBrowser: 'Cerrando el navegador',
    pause: 'Pausar', replay: 'Repetir', play: 'Seguir',
  } : {
    connect: 'Playwright sends a CDP WebSocket request to the gateway.',
    launch: 'Each admitted connection opens its own Lightpanda process.',
    release: 'One browser closes. The slot is available once its process stops.',
    admission: 'ADMISSION', session: 'SESSION', slot: 'Slot available',
    closing: 'CLOSING', starting: 'STARTING', active: 'ACTIVE',
    activeProcess: '1 active process', activeProcesses: 'active processes',
    closingAll: 'Closing remaining sessions', stopping: 'Stopping process', closingBrowser: 'Closing browser',
    pause: 'Pause', replay: 'Replay', play: 'Play',
  };
  const stepsData = [
    { start: 0, snapshot: 1030, text: labels.connect },
    { start: 1280, snapshot: 4720, text: labels.launch },
    { start: 4940, snapshot: duration, text: labels.release },
  ];
  const windows = [
    { x: 418, y: 58, w: 194, h: 122, port: [513, 239], send: 1280, arrive: 1980, label: '01',
      line: [[352, 333], [389, 316], [389, 285], [474, 245], [489, 251], [513, 239]] },
    { x: 590, y: 175, w: 184, h: 118, port: [679, 352], send: 2570, arrive: 3220, label: '02',
      line: [[352, 333], [413, 360], [513, 314], [570, 339], [604, 323], [679, 352]] },
    { x: 389, y: 286, w: 186, h: 118, port: [481, 462], send: 3500, arrive: 4150, label: '03',
      line: [[326, 350], [387, 378], [350, 397], [395, 416], [433, 399], [433, 443], [481, 462]] },
  ];
  const inbound = route([[65, 367], [135, 399], [197, 371], [233, 387], [298, 355]]);
  const incoming = [180, 1630, 2570];
  const requestTravel = 850;
  const firstAdmission = incoming[0] + requestTravel;
  const exits = windows.map(({ line }) => route(line));
  const returning = route([...windows[2].line].reverse());
  const floor = [[19, 349], [466, 155], [788, 299], [340, 505]];
  const gatewayCore = [[251, 307], [288, 289], [328, 308], [291, 327]];
  const mono = 'ui-monospace, SFMono-Regular, Consolas, monospace';
  let time = 0;
  let limit = loopDuration;
  let frame = 0;
  let lastFrame;
  let playing = false;
  let visible = false;
  let currentStep = -1;
  let statusFadeStart;
  let compact = false;

  const clamp = (value) => Math.max(0, Math.min(1, value));
  const easeOut = (value) => 1 - (1 - clamp(value)) ** 3;
  const easeInOut = (value) => .5 - .5 * Math.cos(Math.PI * clamp(value));
  const mix = (a, b, weight) => [a[0] + (b[0] - a[0]) * weight, a[1] + (b[1] - a[1]) * weight];

  const gatewayDots = [];
  for (let row = 1; row < 9; row += 1) {
    const across = row / 9;
    const left = mix(gatewayCore[0], gatewayCore[1], across);
    const right = mix(gatewayCore[3], gatewayCore[2], across);
    for (let column = 1; column < 10; column += 1) {
      const down = column / 10;
      const [x, y] = mix(left, right, down);
      const distance = Math.hypot(across - .5, down - .5) * 1.43;
      gatewayDots.push({ x, y, distance });
    }
  }

  function route(points) {
    let length = 0;
    const lengths = [0];
    for (let i = 1; i < points.length; i += 1) {
      length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      lengths.push(length);
    }
    return { points, lengths, length };
  }

  function polygon(g, points, fill, stroke) {
    g.beginPath();
    g.moveTo(...points[0]);
    for (let i = 1; i < points.length; i += 1) g.lineTo(...points[i]);
    g.closePath();
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.stroke();
    }
  }

  function line(g, points, color, size = 1) {
    g.beginPath();
    g.moveTo(...points[0]);
    for (let i = 1; i < points.length; i += 1) g.lineTo(...points[i]);
    g.strokeStyle = color;
    g.lineWidth = size;
    g.stroke();
  }

  function label(g, value, x, y, color, size = 11, align = 'left') {
    g.font = `500 ${size}px ${mono}`;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(value, x, y);
  }

  function gradient(g, x, y, x2, y2, start, end) {
    const fill = g.createLinearGradient(x, y, x2, y2);
    fill.addColorStop(0, start);
    fill.addColorStop(1, end);
    return fill;
  }

  function glow(g, x, y, radius, color, strength) {
    g.save();
    g.translate(x, y);
    g.scale(1, .53);
    g.globalAlpha = strength;
    const fill = g.createRadialGradient(0, 0, 0, 0, 0, radius);
    fill.addColorStop(0, color);
    fill.addColorStop(1, 'transparent');
    g.fillStyle = fill;
    g.fillRect(-radius, -radius, radius * 2, radius * 2);
    g.restore();
  }

  function drawBackdrop(g) {
    const [left, back, right, front] = floor;
    glow(g, 538, 344, 280, '#26391e', .55);
    polygon(g, [left, front, right, [right[0], right[1] + 8], [front[0], front[1] + 8], [left[0], left[1] + 8]],
      gradient(g, 280, 390, 385, 525, '#151c13', '#1d2419'), '#394334');
    polygon(g, floor, gradient(g, 361, 156, 394, 501, '#1c251a', '#1a1f18'), '#4c5944');
    for (let row = 1; row < 18; row += 1) {
      const ratio = row / 18;
      line(g, [mix(left, back, ratio), mix(front, right, ratio)], '#2d372b');
      line(g, [mix(left, front, ratio), mix(back, right, ratio)], '#2d372b');
    }
    line(g, inbound.points, '#607253', 1.65);
    for (const exit of exits) line(g, exit.points, '#56694a', 1.2);
    line(g, [[39, 344], [65, 344], [65, 367]], '#75846a');
    label(g, compact ? 'Playwright' : 'PLAYWRIGHT', 38, compact ? 327 : 315, paper, compact ? 29 : 15);
    if (!compact) label(g, 'CDP WebSocket', 38, 333, '#abb7a4', 12);
  }

  function pointAt(path, distance) {
    const { points, lengths } = path;
    const end = lengths.findIndex((length, index) => index > 0 && distance <= length);
    if (end === -1) return points.at(-1);
    return mix(points[end - 1], points[end], clamp((distance - lengths[end - 1]) / (lengths[end] - lengths[end - 1])));
  }

  function pulse(path, start, end, color = matcha) {
    const progress = (time - start) / (end - start);
    if (progress < 0 || progress > 1) return;
    const distance = path.length * progress;
    const tail = Math.max(0, distance - 38);
    const lit = [pointAt(path, tail)];
    for (let i = 1; i < path.lengths.length - 1; i += 1) {
      if (path.lengths[i] > tail && path.lengths[i] < distance) lit.push(path.points[i]);
    }
    const tip = pointAt(path, distance);
    lit.push(tip);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.globalAlpha = Math.min(easeOut(progress * 9), easeOut((1 - progress) * 9));
    ctx.shadowColor = color;
    ctx.shadowBlur = 9;
    line(ctx, lit, color, 2.8);
    ctx.fillStyle = paper;
    ctx.beginPath();
    ctx.arc(...tip, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function port(x, y, lift, freed = 0) {
    glow(ctx, x, y, 34, matcha, lift * .3 + freed * .26);
    ctx.beginPath();
    ctx.ellipse(x, y, 14, 6, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#171d16';
    ctx.fill();
    ctx.strokeStyle = lift > .45 || freed > 0 ? matcha : '#5a6b52';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x, y, 4.3, 2.1, 0, 0, Math.PI * 2);
    ctx.fillStyle = lift > .45 || freed > 0 ? paper : '#65735d';
    ctx.fill();
  }

  function revealGateway() {
    const elapsed = time - firstAdmission;
    if (motion.matches || elapsed <= 0 || elapsed >= 450) return;
    const radius = easeOut(elapsed / 255);
    const opacity = .82 * (1 - easeInOut((elapsed - 200) / 250));
    ctx.save();
    ctx.fillStyle = matcha;
    for (const { x, y, distance } of gatewayDots) {
      if (distance >= radius) continue;
      ctx.globalAlpha = opacity * clamp((radius - distance) * 5);
      ctx.fillRect(x - 1.35, y - .9, 2.7, 1.8);
    }
    ctx.restore();
  }

  function gateway(remaining) {
    const light = easeOut((time - firstAdmission + 20) / 260) * remaining;
    glow(ctx, 282, 325, 117, '#6d9347', light * .33);
    const top = [[212, 307], [288, 271], [368, 308], [291, 347]];
    const bottom = top.map(([x, y]) => [x, y + 22]);
    ctx.lineWidth = 1;
    polygon(ctx, [top[0], top[3], bottom[3], bottom[0]], '#293228', '#53614b');
    polygon(ctx, [top[3], top[2], bottom[2], bottom[3]], '#192119', '#53614b');
    polygon(ctx, top, gradient(ctx, 235, 275, 299, 346, '#3a4634', '#222b20'), '#76866a');
    polygon(ctx, [[229, 307], [288, 280], [350, 308], [291, 337]], '#293427', '#708164');
    polygon(ctx, gatewayCore, '#161d15', light > .45 ? matcha : '#596852');
    revealGateway();
    line(ctx, [[262, 307], [284, 317], [313, 303]], light > .45 ? '#b9d896' : '#67765d', 1.6);
    line(ctx, [[292, 354], [339, 330]], light > .45 ? matcha : '#516148', 1.65);
    for (let i = 0; i < 4; i += 1) {
      const x = 228 + i * 12;
      const y = 325 + i * 6;
      line(ctx, [[x, y], [x, y + 5]], '#819077');
    }
    line(ctx, [[245, 372], [245, 417], [270, 428]], '#67795e');
    label(ctx, compact ? 'PandaGang' : 'PANDAGANG', 274, compact ? 443 : 433, paper, compact ? 29 : 15);
    if (!compact) label(ctx, labels.admission, 274, 449, '#a8b6a0', 11);
  }

  function windowLift(browser, index) {
    const opening = easeOut((time - browser.arrive) / 475);
    return index === 2 ? opening * (1 - easeInOut((time - retract) / 450)) : opening;
  }

  function browserWindow(browser, lift, spotlight, isClosing) {
    const { x, y, w, h } = browser;
    const depth = 11;
    const visibleBody = lift > .025;
    const scaleY = .57 + .43 * lift;
    ctx.save();
    ctx.globalAlpha = .25 + .75 * lift;
    ctx.transform(1, .155, 0, scaleY, x, y + (1 - scaleY) * h);
    ctx.lineWidth = 1;
    polygon(ctx, [[0, 0], [depth, -depth], [w + depth, -depth], [w, 0]], '#495745', '#78896d');
    polygon(ctx, [[w, 0], [w + depth, -depth], [w + depth, h - depth], [w, h]],
      gradient(ctx, w, 0, w + depth, 0, '#344230', '#222a20'), '#65745a');
    ctx.fillStyle = gradient(ctx, 11, 12, w, h, '#384732', '#1a2419');
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = visibleBody ? '#92a986' : '#899582';
    ctx.strokeRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha *= spotlight;
    ctx.fillStyle = gradient(ctx, 22, 27, w, h, paper, '#b4c8a9');
    ctx.fillRect(1, 25, w - 2, h - 26);
    ctx.restore();
    ctx.fillStyle = '#202a20';
    ctx.fillRect(1, 1, w - 2, 24);
    line(ctx, [[0, 25], [w, 25]], '#698062');
    for (let dot = 0; dot < 3; dot += 1) {
      ctx.beginPath();
      ctx.arc(13 + dot * 9, 12, 2.05, 0, Math.PI * 2);
      ctx.fillStyle = dot === 0 ? matcha : '#71876d';
      ctx.fill();
    }
    label(ctx, compact ? browser.label : `${labels.session} ${browser.label}`, w - 25, compact ? 19 : 16, '#d2dcce', compact ? 18 : 10, 'right');
    if (isClosing) {
      ctx.fillStyle = matcha;
      ctx.fillRect(w - 18, 5, 14, 14);
    }
    label(ctx, '×', w - 11, 16, isClosing ? '#202a20' : '#b8c5b3', 12, 'center');
    if (!visibleBody) {
      ctx.restore();
      return;
    }
    const lit = spotlight > .55;
    ctx.fillStyle = lit ? '#d2e0c8' : '#2c3b28';
    ctx.fillRect(12, 38, w - 24, 21);
    label(ctx, 'Lightpanda', 20, compact ? 60 : 53, lit ? '#1e2c1c' : paper, compact ? 25 : 13);
    if (!compact) label(ctx, 'CDP', w - 19, 52, lit ? '#284224' : '#d0e0cb', 9, 'right');
    ctx.fillStyle = lit ? '#496740' : '#758d62';
    ctx.fillRect(13, 69, (w - 26) * .52, 4);
    ctx.fillStyle = lit ? '#638258' : '#51684d';
    ctx.fillRect(13, 80, (w - 26) * .68, 3);
    ctx.fillRect(13, 90, (w - 26) * .44, 3);
    ctx.fillStyle = lit ? '#2b4a25' : matcha;
    ctx.fillRect(13, 103, 4, 4);
    const windowStatus = isClosing ? labels.closing : lift > .65 ? labels.active : labels.starting;
    if (!compact) label(ctx, windowStatus, 23, 109, lit ? '#2b4a25' : '#d1dfc8', 9);
    ctx.restore();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(backdrop, 0, 0, width, height);
    const remaining = 1 - easeInOut((time - resetStart) / (loopDuration - resetStart));
    const lifts = windows.map((browser, index) => windowLift(browser, index) * remaining);
    const freed = easeOut((time - released) / 240) * remaining;
    port(65, 367, .7);
    for (let i = 0; i < windows.length; i += 1) {
      const browser = windows[i];
      port(...browser.port, lifts[i], i === 2 ? freed : 0);
      if (lifts[i] > .02) {
        const [x, y] = browser.port;
        line(ctx, [[x, y - 6], [x, y - 27 * lifts[i]]], '#7a946b');
      }
    }
    for (const start of incoming) pulse(inbound, start, start + requestTravel);
    for (let i = 0; i < windows.length; i += 1) pulse(exits[i], windows[i].send, windows[i].arrive);
    pulse(returning, 5850, released, '#d5dfcf');
    gateway(remaining);
    let foreground = 0;
    const emphasis = [];
    for (let i = windows.length - 1; i >= 0; i -= 1) {
      emphasis[i] = lifts[i] * (1 - foreground);
      foreground = Math.max(foreground, lifts[i]);
    }
    for (let i = 0; i < windows.length; i += 1) {
      const isClosing = lifts[i] > .025 && (time >= resetStart || (i === 2 && time >= closing));
      browserWindow(windows[i], lifts[i], emphasis[i], isClosing);
    }
    if (freed > 0) {
      ctx.save();
      ctx.globalAlpha = freed;
      label(ctx, compact ? labels.slot : labels.slot.toUpperCase(), 513, 483, paper, compact ? 27 : 13);
      ctx.restore();
    }
    updateText();
  }

  function settleStatus() {
    statusFadeStart = undefined;
    previousStatus.textContent = '';
    previousStatus.style.removeProperty('opacity');
    currentStatus.style.removeProperty('opacity');
  }

  function updateStatus() {
    const active = windows.filter(({ arrive }, index) => time >= arrive + 475 && (index !== 2 || time < released)).length;
    const count = active === 1 ? labels.activeProcess : `${active} ${labels.activeProcesses}`;
    const state = time >= resetStart ? labels.closingAll
      : time >= retract && time < released ? labels.stopping
        : time >= closing && time < retract ? labels.closingBrowser : count;
    if (currentStatus.textContent !== state) {
      if (playing && !motion.matches && time < limit && currentStatus.textContent) {
        previousStatus.textContent = currentStatus.textContent;
        previousStatus.dataset.ready = currentStatus.dataset.ready;
        statusFadeStart = time;
      }
      currentStatus.textContent = state;
      currentStatus.dataset.ready = String(time >= released);
    }
    if (statusFadeStart === undefined) return;
    const elapsed = (time - statusFadeStart + loopDuration) % loopDuration;
    if (elapsed >= statusFadeDuration || time >= limit) {
      settleStatus();
      return;
    }
    const opacity = easeInOut(elapsed / statusFadeDuration);
    currentStatus.style.opacity = opacity;
    previousStatus.style.opacity = 1 - opacity;
  }

  function updateText() {
    updateStatus();
    progressBar.style.transform = `scaleX(${time / (limit === loopDuration ? loopDuration : duration)})`;
    const selected = stepsData.findLastIndex((step) => time >= step.start);
    if (currentStep === selected) return;
    currentStep = selected;
    description.textContent = stepsData[selected].text;
    steps.forEach((step, index) => step.setAttribute('aria-pressed', String(index === selected)));
  }

  function resize() {
    const density = Math.min(window.devicePixelRatio || 1, 2);
    const displayWidth = canvas.getBoundingClientRect().width;
    compact = displayWidth < 440;
    const resolution = Math.max(.45, displayWidth / width) * density;
    canvas.width = Math.ceil(width * resolution);
    canvas.height = Math.ceil(height * resolution);
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    const background = backdrop.getContext('2d');
    for (const g of [ctx, background]) g.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    drawBackdrop(background);
    draw();
  }

  function syncPlayback() {
    playback.hidden = motion.matches;
    scene.dataset.motion = String(!motion.matches);
    playback.dataset.playing = String(playing);
    playback.textContent = playing ? labels.pause : time >= limit ? labels.replay : labels.play;
  }

  function schedule() {
    if (playing && visible && !document.hidden && !frame) frame = requestAnimationFrame(tick);
  }

  function tick(timestamp) {
    frame = 0;
    if (lastFrame !== undefined) {
      const next = time + timestamp - lastFrame;
      time = limit === loopDuration ? next % loopDuration : Math.min(limit, next);
    }
    lastFrame = timestamp;
    draw();
    if (time >= limit) {
      playing = false;
      syncPlayback();
    }
    schedule();
  }

  function suspendFrame() {
    cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = undefined;
  }

  function playRange(from, to) {
    suspendFrame();
    if (from !== time) settleStatus();
    time = from;
    limit = to;
    playing = true;
    syncPlayback();
    draw();
    schedule();
  }

  function select(index) {
    if (!motion.matches) {
      playRange(stepsData[index].start, stepsData[index + 1] ? stepsData[index + 1].start - 1 : duration);
      return;
    }
    suspendFrame();
    playing = false;
    settleStatus();
    time = stepsData[index].snapshot;
    draw();
    syncPlayback();
  }

  steps.forEach((step, index) => step.addEventListener('click', () => select(index)));
  playback.addEventListener('click', () => {
    if (playing) {
      playing = false;
      suspendFrame();
      settleStatus();
      syncPlayback();
    } else if (time >= limit) {
      playRange(0, loopDuration);
    } else {
      playRange(time, limit);
    }
  });
  motion.addEventListener('change', () => {
    if (motion.matches) select(currentStep);
    else syncPlayback();
  });
  document.addEventListener('visibilitychange', () => {
    suspendFrame();
    schedule();
  });

  document.querySelector('#scene-fallback').hidden = true;
  document.querySelector('#scene-controls').hidden = false;
  status.hidden = false;
  canvas.hidden = false;
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    suspendFrame();
    schedule();
  }).observe(canvas);
  new ResizeObserver(resize).observe(canvas);
  if (motion.matches) time = stepsData[1].snapshot;
  resize();
  if (motion.matches) syncPlayback();
  else playRange(0, loopDuration);
})();
