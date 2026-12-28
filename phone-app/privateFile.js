// A small text file in the browser's private storage for this site, outside the database and its backups
export function privateFile(name) {
  const open = async create => {
    const dir = await navigator.storage.getDirectory();
    return (await dir.getFileHandle(name, { create })).createSyncAccessHandle(); // Safari's only way to write one
  };
  // A file can only be open once, so each operation waits for the one before
  let last = Promise.resolve();
  const inTurn = fn => (...args) => (last = last.catch(() => {}).then(() => fn(...args)));
  return {
    read: inTurn(async () => {
      let file;
      try { file = await open(false); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
      try {
        const bytes = new Uint8Array(file.getSize());
        file.read(bytes, { at: 0 });
        return new TextDecoder().decode(bytes) || null;
      } finally { file.close(); }
    }),
    write: inTurn(async text => {
      const file = await open(true);
      try { file.truncate(0); file.write(new TextEncoder().encode(text), { at: 0 }); file.flush(); } finally { file.close(); }
    }),
    remove: inTurn(async () => {
      const dir = await navigator.storage.getDirectory();
      await dir.removeEntry(name).catch(e => { if (e.name !== 'NotFoundError') throw e; });
    }),
  };
}
