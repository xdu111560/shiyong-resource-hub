'use strict';

// Express applies the configured proxy trust boundary when resolving req.ip.
// Reading the leftmost X-Forwarded-For entry directly would trust client input
// when an ingress appends the actual client address to that header.
function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

module.exports = { clientIp };
