// Applies the saved look before first paint (loaded as a plain script in <head>).
(() => {
  // id, name, swatches shown in the picker: [background, surface, accent]
  const PALETTES = [
    ['paper', 'Paper', ['#f6f6f4', '#fcfcfb', '#e34948']],
    ['ocean', 'Ocean', ['#eef5f9', '#ffffff', '#0a7ea4']],
    ['forest', 'Forest', ['#f1f4ee', '#fcfdfa', '#2f7d4f']],
    ['ember', 'Ember', ['#faf3ee', '#fffbf8', '#d9541e']],
    ['lavender', 'Lavender', ['#f4f2fb', '#fdfcff', '#6b4fd8']],
    ['rose', 'Rose', ['#fbf1f3', '#fffbfc', '#c93a6b']],
    ['nord', 'Nord', ['#2e3440', '#3b4252', '#88c0d0']],
    ['contrast', 'High contrast', ['#ffffff', '#ffffff', '#000000']],
  ];
  const DEFAULTS = { mode: 'system', palette: 'paper', density: 'comfortable', motion: 'full', corners: 'round', privacy: false };
  const KEY = 'appearance';
  const dark = matchMedia('(prefers-color-scheme: dark)');

  const read = () => {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
  };
  let prefs = read();

  function apply() {
    const r = document.documentElement;
    r.dataset.theme = prefs.mode === 'system' ? (dark.matches ? 'dark' : 'light') : prefs.mode;
    r.dataset.palette = prefs.palette;
    r.dataset.density = prefs.density;
    r.dataset.motion = prefs.motion;
    r.dataset.corners = prefs.corners;
    r.classList.toggle('privacy', !!prefs.privacy);
  }
  function set(patch) {
    prefs = { ...prefs, ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch {}
    apply();
    dispatchEvent(new CustomEvent('appearance'));
  }
  dark.addEventListener('change', () => { if (prefs.mode === 'system') { apply(); dispatchEvent(new CustomEvent('appearance')); } });
  apply();
  window.coachTheme = { PALETTES, get: () => prefs, set };
})();
