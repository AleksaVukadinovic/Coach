import { inflateSync } from 'fflate';

export default {
  inflateRawSync(data) { const out = inflateSync(data); return Buffer.from(out.buffer, out.byteOffset, out.length); },
  // Stands in for a transform stream: fs.createReadStream().pipe() hands it the compressed bytes
  createInflateRaw: () => ({
    async* from(blob) {
      const reader = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield Buffer.from(value.buffer, value.byteOffset, value.length);
      }
    },
  }),
};
