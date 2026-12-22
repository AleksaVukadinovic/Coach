import { parentPort } from 'node:worker_threads';
import { parsePiece } from './exportParser.js';

parentPort.on('message', ({ id, bytes }) => {
  const part = parsePiece(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  parentPort.postMessage({ id, part }, [part.hrT.buffer, part.hrV.buffer]);
});
