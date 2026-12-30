(() => {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const palette = getComputedStyle(document.documentElement);
  const ink = palette.getPropertyValue('--pg-tinta').trim();
  const matcha = palette.getPropertyValue('--pg-matcha').trim();
  const hero = document.querySelector('.hero-field');
  const art = hero.querySelector('.hero-art');
  const subjects = document.querySelectorAll('[data-reveal], [data-field]');
  const copy = document.querySelector('.copy-command');
  const copyResult = document.querySelector('#copy-result');
  const copyBeam = document.querySelector('.copy-beam > span');
  const copyLabel = copy.textContent;
  const copyFeedback = document.documentElement.lang === 'es' ? {
    copied: 'Copiado',
    success: 'Comandos de compilación copiados.',
    failure: 'No se pudieron copiar los comandos. Podés seleccionarlos en la terminal.',
  } : {
    copied: 'Copied',
    success: 'Build commands copied.',
    failure: 'Copy unavailable. You can select the commands in the terminal.',
  };
  let latestPointer;
  let frame = 0;
  let observer;
  let clearCopy;
  let borderPass;

  function seededRandom(seed) {
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  function fold(context, width, height, position) {
    context.beginPath();
    context.moveTo(width * (.27 - position * .21), height * 1.13);
    context.bezierCurveTo(
      width * (.60 - position * .35), height * (.93 - position * .22),
      width * (.51 + position * .20), height * (.31 + position * .35),
      width * (.79 + position * .09), height * (.22 + position * .31),
    );
    context.bezierCurveTo(
      width * (.99 + position * .06), height * (.15 + position * .39),
      width * (.98 + position * .09), height * (-.01 + position * .31),
      width * (1.13 + position * .07), height * (-.13 + position * .37),
    );
  }

  function optics(context, width, height) {
    context.fillStyle = ink;
    context.fillRect(0, 0, width, height);
    const glow = context.createRadialGradient(width * .86, height * .14, 0, width * .86, height * .14, width * .70);
    glow.addColorStop(0, '#4b6840');
    glow.addColorStop(.39, '#2b3d28');
    glow.addColorStop(1, '#12141300');
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    const seam = context.createLinearGradient(width * .36, height * .8, width, height * .1);
    seam.addColorStop(0, '#7da84c00');
    seam.addColorStop(.47, '#7da84c52');
    seam.addColorStop(.79, '#cdf0aeac');
    seam.addColorStop(1, '#8eac725c');
    context.strokeStyle = seam;
    for (let line = 0; line < 48; line += 1) {
      fold(context, width, height, line / 47);
      context.globalAlpha = line % 12 === 0 ? .8 : .34;
      context.lineWidth = line % 12 === 0 ? 1.45 : .65;
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  function accentPlate(context, width, height) {
    const fill = context.createLinearGradient(0, height, width, 0);
    fill.addColorStop(0, '#a7c291');
    fill.addColorStop(.63, matcha);
    fill.addColorStop(1, '#688a4a');
    context.fillStyle = fill;
    context.fillRect(0, 0, width, height);

    const wash = context.createRadialGradient(width * .77, height * .26, 0, width * .77, height * .26, width * .54);
    wash.addColorStop(0, '#f4f5f046');
    wash.addColorStop(1, '#f4f5f000');
    context.fillStyle = wash;
    context.fillRect(0, 0, width, height);

    const random = seededRandom(117);
    for (let index = 0; index < width * height / 48; index += 1) {
      context.fillStyle = index % 3 === 0 ? '#38532525' : '#f4f5f048';
      context.fillRect(random() * width, random() * height, 1 + random() * 1.4, .6 + random() * 1.15);
    }
    const seam = context.createLinearGradient(width * .05, height, width, height * .13);
    seam.addColorStop(0, '#3853250e');
    seam.addColorStop(.55, '#38532583');
    seam.addColorStop(1, '#f4f5f0ce');
    context.strokeStyle = seam;
    for (let line = 0; line < 32; line += 1) {
      fold(context, width, height, line / 31);
      context.lineWidth = line % 8 === 0 ? 1.8 : .7;
      context.stroke();
    }
  }

  function paintPattern(canvas, paint) {
    const context = canvas.getContext('2d');
    if (!context) return;
    function resize() {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (!width || !height) return;
      const density = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.ceil(width * density);
      canvas.height = Math.ceil(height * density);
      context.setTransform(density, 0, 0, density, 0, 0);
      paint(context, width, height);
    }
    resize();
    if ('ResizeObserver' in window) new ResizeObserver(resize).observe(canvas);
  }

  paintPattern(document.querySelector('.hero-pattern'), optics);
  paintPattern(document.querySelector('.matcha-pattern'), accentPlate);

  function selectCopy(text) {
    const field = document.createElement('textarea');
    field.className = 'visually-hidden';
    field.value = text;
    field.readOnly = true;
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      copy.focus({ preventScroll: true });
    }
  }

  copy.hidden = false;
  motion.addEventListener('change', () => {
    if (motion.matches) borderPass?.cancel();
  });
  copy.addEventListener('click', async () => {
    const commands = [...document.querySelectorAll('.command-line span:last-child')];
    const text = commands.map((command) => command.textContent).join('\n');
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        copied = selectCopy(text);
      } catch {
        copied = false;
      }
    }
    clearTimeout(clearCopy);
    copy.dataset.copied = String(copied);
    copy.textContent = copied ? copyFeedback.copied : copyLabel;
    copyResult.textContent = copied ? copyFeedback.success : copyFeedback.failure;
    if (copied && !motion.matches) {
      borderPass?.cancel();
      borderPass = copyBeam.animate([
        { transform: 'translateX(-100%)', opacity: 0 },
        { offset: .18, opacity: .8 },
        { offset: .70, opacity: .8 },
        { transform: 'translateX(16%)', opacity: 0 },
      ], { duration: 520 });
    }
    clearCopy = setTimeout(() => {
      copy.textContent = copyLabel;
      delete copy.dataset.copied;
    }, 1700);
  });

  function resetDepth() {
    cancelAnimationFrame(frame);
    frame = 0;
    art.style.removeProperty('--art-x');
    art.style.removeProperty('--art-y');
  }

  function moveArt() {
    frame = 0;
    const bounds = hero.getBoundingClientRect();
    const x = (latestPointer.clientX - bounds.left) / bounds.width - .5;
    const y = (latestPointer.clientY - bounds.top) / bounds.height - .5;
    art.style.setProperty('--art-x', `${(x * -27).toFixed(2)}px`);
    art.style.setProperty('--art-y', `${(y * -20).toFixed(2)}px`);
  }

  hero.addEventListener('pointermove', (event) => {
    if (motion.matches || !finePointer.matches || event.pointerType === 'touch') return;
    latestPointer = event;
    if (!frame) frame = requestAnimationFrame(moveArt);
  }, { passive: true });

  hero.addEventListener('pointerleave', resetDepth);
  finePointer.addEventListener('change', resetDepth);

  function syncReveals() {
    observer?.disconnect();
    if (motion.matches) {
      resetDepth();
      return;
    }
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      }
    }, { threshold: .22 });
    for (const subject of subjects) {
      if (!subject.classList.contains('is-revealed')) observer.observe(subject);
    }
  }

  if ('IntersectionObserver' in window) {
    motion.addEventListener('change', syncReveals);
    syncReveals();
  }
})();
