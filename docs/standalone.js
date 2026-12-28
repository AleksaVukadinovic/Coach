// Runs before app.js in the phone app: sends its /api/ requests to the worker instead of a server.
(() => {
  const base = document.currentScript.dataset.base;
  const worker = new Worker(`${base}/worker.js`, { type: 'module' });
  const waiting = new Map();
  let next = 0;

  function notice(text) {
    let n = document.querySelector('.app-notice');
    if (!text) return n?.remove();
    if (!n) { n = document.createElement('p'); n.className = 'app-notice'; n.setAttribute('role', 'alert'); document.body.prepend(n); }
    n.textContent = text;
  }
  function broken(message) {
    console.error(message);
    notice('Coach can’t open its storage here. It needs iOS 17.4 or newer, and doesn’t work in a private tab.');
  }

  worker.onmessage = ({ data }) => {
    if ('waiting' in data) return addEventListenerOnce(() => notice(data.waiting ? 'Coach is open in another tab. Close that one to continue here.' : ''));
    const w = waiting.get(data.id);
    if (data.progress) return w.onProgress(data.progress);
    waiting.delete(data.id);
    if (data.error) w.reject(new Error(data.error)); else w.resolve(data.result);
  };
  worker.onerror = e => broken(e.message);
  const addEventListenerOnce = fn => (document.body ? fn() : addEventListener('DOMContentLoaded', fn, { once: true }));
  const ask = (message, onProgress) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...message });
  });

  const realFetch = window.fetch.bind(window);
  async function localFetch(url, { method = 'GET', body } = {}) {
    let answer;
    try { answer = await ask({ request: { method, url, body } }); } catch (e) { broken(e); throw e; }
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  }
  window.fetch = (url, options) => (typeof url === 'string' && url.startsWith('/api/') ? localFetch(url, options) : realFetch(url, options));

  // Downloads: iPhones get the share sheet (Save to Files, AirDrop, Claude…), others a normal download
  document.addEventListener('click', async e => {
    const href = e.target.closest?.('a')?.getAttribute('href');
    if (!href?.startsWith('/api/export/')) return;
    e.preventDefault();
    const r = await window.fetch(href);
    const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition'))?.[1] || 'coach.txt';
    const file = new File([await r.blob()], name, { type: r.headers.get('Content-Type') });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { return await navigator.share({ files: [file] }); } catch (err) { if (err.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
  }, true);

  window.coachLocal = {
    base,
    async upload(file, onProgress, hasData) {
      const isBackup = await file.slice(0, 15).text() === 'SQLite format 3';
      if (isBackup && hasData && !confirm('Replace everything in Coach on this device with this backup?')) throw new Error('not restored');
      navigator.storage?.persist?.();
      const awake = await navigator.wakeLock?.request('screen').catch(() => null); // a locked phone would pause the import
      try { return await ask({ file }, onProgress); } finally { awake?.release(); }
    },
  };

  // On an iPhone, Safari and the Home Screen app don't share storage, and only the app's is kept for good
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  document.documentElement.classList.toggle('needs-install', /iPhone|iPad/.test(navigator.userAgent) && !installed);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register(`${base}/sw.js`).catch(e => console.warn('Offline use is unavailable:', e));
})();
