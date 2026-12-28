const join = (...parts) => parts.join('/').replace(/\/{2,}/g, '/');
const basename = p => p.slice(p.lastIndexOf('/') + 1);
export default {
  join, basename,
  resolve: p => p,
  dirname: p => p.slice(0, Math.max(0, p.lastIndexOf('/'))),
};
