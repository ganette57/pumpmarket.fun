'use strict';
const allowed = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);
function host(input) {
  if (typeof input === 'string' || input instanceof URL) { try { return new URL(input).hostname; } catch { return ''; } }
  return input?.hostname || input?.host?.split(':')[0] || '';
}
const deny = () => { throw Error('BUILD_EXTERNAL_SERVICE_BLOCKED'); };
for (const name of ['http', 'https']) {
  const mod = require(name);
  for (const method of ['request', 'get']) { const original = mod[method]; mod[method] = function (...args) { if (!allowed.has(host(args[0]))) return deny(); return original.apply(this, args); }; }
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => { if (!allowed.has(host(input?.url || input))) return Promise.reject(Error('BUILD_EXTERNAL_SERVICE_BLOCKED')); return originalFetch(input, { ...init, redirect: 'error' }); };
const tls = require('tls'), connect = tls.connect;
tls.connect = function (...args) { const option = args.find(item => item && typeof item === 'object'); if (!allowed.has(option?.servername || host(option))) return deny(); return connect.apply(this, args); };
const net = require('net'), socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) { const option = Array.isArray(args[0]) ? args[0][0] : args[0]; if (!allowed.has(host(option))) return deny(); return socketConnect.apply(this, args); };
