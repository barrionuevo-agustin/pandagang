(() => {
  const nav = document.querySelector('.primary-nav');
  const sectionLinks = [...nav.querySelectorAll('a[href^="#"]')].map((link) => ({
    link,
    section: document.getElementById(link.hash.slice(1)),
  }));
  const alternate = document.querySelector('.language-nav a:not([aria-current])');
  let active;
  let frame = 0;

  function updateSection() {
    const navBottom = Math.max(0, nav.getBoundingClientRect().bottom);
    const readingLine = navBottom + (innerHeight - navBottom) * .24;
    const atBottom = window.scrollY > 0 && document.documentElement.scrollHeight - window.scrollY - innerHeight <= 2;
    const visible = atBottom ? sectionLinks.at(-1) : sectionLinks.findLast(({ section }) => (
      section.getBoundingClientRect().top <= readingLine
    ));
    if (visible === active) return;
    active?.link.removeAttribute('aria-current');
    visible?.link.setAttribute('aria-current', 'location');
    alternate.hash = visible?.link.hash ?? '';
    active = visible;
  }

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      updateSection();
    });
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('hashchange', updateSection);
  window.addEventListener('pageshow', updateSection);
  updateSection();
})();
