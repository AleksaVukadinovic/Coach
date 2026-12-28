// Builds the phone app into docs/, which GitHub Pages serves: npm install && npm run build:phone
import { build } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname, ROOT = path.join(HERE, '..');
const OUT = path.join(ROOT, 'docs'), PUBLIC = path.join(ROOT, 'public');
const BASE = process.env.APP_BASE ?? '/Coach'; // the path the site is served under

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT);

const shim = name => path.join(HERE, 'shims', `${name}.js`);
await build({
  entryPoints: [path.join(HERE, 'backend.js')], outfile: path.join(OUT, 'backend.js'),
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none',
  inject: [shim('globals')],
  alias: Object.fromEntries(['fs', 'path', 'os', 'zlib', 'sqlite', 'worker_threads'].map(n => [`node:${n}`, shim(n)])),
});
fs.copyFileSync(path.join(ROOT, 'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'), path.join(OUT, 'sqlite3.wasm'));

for (const f of fs.readdirSync(PUBLIC)) if (!/^pair\.|^index\.html$/.test(f)) fs.copyFileSync(path.join(PUBLIC, f), path.join(OUT, f));
for (const f of ['worker.js', 'standalone.js']) fs.copyFileSync(path.join(HERE, f), path.join(OUT, f));

// The page may only talk to its own site (plus the map library and tiles, and Hevy to read workouts), so health
// data can't be sent away
const csp = ["default-src 'self'", "script-src 'self' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com", "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://cdnjs.cloudflare.com", "connect-src 'self' https://api.hevyapp.com", "object-src 'none'", "base-uri 'none'", "form-action 'self'"].join('; ');
const replace = (html, from, to) => { if (!html.includes(from)) throw new Error(`index.html no longer has ${from}`); return html.replace(from, to); };
let html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
html = replace(html, '<html lang="en">', '<html lang="en" class="standalone">');
html = replace(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`);
html = replace(html, ' crossorigin="use-credentials"', '');
html = replace(html, '<script src="/theme.js">', `<script src="/standalone.js" data-base="${BASE}"></script>\n  <script src="/theme.js">`);
html = html.replace(/(href|src)="\/([\w-]+\.(?:js|css|png|webmanifest))"/g, `$1="${BASE}/$2"`);
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.writeFileSync(path.join(OUT, '404.html'), html); // GitHub Pages' answer for /workouts and the like

fs.writeFileSync(path.join(OUT, 'manifest.webmanifest'), JSON.stringify({
  name: 'Coach', short_name: 'Coach', id: `${BASE}/`, scope: `${BASE}/`, start_url: `${BASE}/`, display: 'standalone',
  background_color: '#f6f6f4', theme_color: '#f6f6f4',
  icons: [180, 512].map(s => ({ src: `${BASE}/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })),
}));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

const files = fs.readdirSync(OUT).filter(f => !['index.html', '404.html', '.nojekyll'].includes(f));
const hash = crypto.createHash('sha256');
for (const f of [...files, 'index.html']) hash.update(f).update(fs.readFileSync(path.join(OUT, f)));
const sw = fs.readFileSync(path.join(HERE, 'sw.js'), 'utf8')
  .replace("'coach-__VERSION__'", `'coach-${hash.digest('hex').slice(0, 12)}'`).replace("'__BASE__'", `'${BASE}'`).replace('= __FILES__', `= ${JSON.stringify(['', ...files])}`);
fs.writeFileSync(path.join(OUT, 'sw.js'), sw);
console.log(`Built ${files.length} files into docs/`);
