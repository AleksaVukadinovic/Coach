// Loads the backend and answers the page. Kept apart so that messages sent while it loads aren't lost.
const backend = (async () => {
  // Only one tab can hold the database. The lock is freed when its tab closes.
  let mine = false;
  setTimeout(() => { if (!mine) postMessage({ waiting: true }); }, 1500);
  await new Promise(resolve => {
    navigator.locks.request('coach-database', () => { mine = true; resolve(); return new Promise(() => {}); });
  });
  postMessage({ waiting: false });
  return import('./backend.js');
})();

onmessage = async ({ data: { id, file, request } }) => {
  try {
    const { importFile, request: answer } = await backend;
    let last = 0;
    const result = file
      ? await importFile(file, progress => { if (Date.now() - last > 150) { last = Date.now(); postMessage({ id, progress }); } })
      : await answer(request);
    postMessage({ id, result });
  } catch (e) {
    console.error(e);
    postMessage({ id, error: e.message || String(e) });
  }
};
