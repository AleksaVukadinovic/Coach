// What the code in lib/ expects from Node, for the browser. esbuild injects these where they are used.
import { Buffer } from 'buffer/';

// The polyfill builds strings one character at a time, far too slow for a health export of several hundred MB
const slowToString = Buffer.prototype.toString;
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
Buffer.prototype.toString = function (encoding = 'utf8', start = 0, end = this.length) {
  if (encoding === 'utf8') return utf8.decode(this.subarray(start, end));
  if (encoding !== 'latin1') return slowToString.call(this, encoding, start, end);
  const out = [];
  for (let i = start; i < end; i += 8192) out.push(String.fromCharCode.apply(null, this.subarray(i, Math.min(end, i + 8192))));
  return out.join('');
};

const process = { env: { DATA_DIR: '/data' }, platform: 'browser' };
const setImmediate = fn => setTimeout(fn, 0);
export { Buffer, process, setImmediate };
