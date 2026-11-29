'use strict';
/**
 * TLS 握手读证书到期日：dns.lookup 强制 IPv4（本机/容器无 v6 出口）后按 IP 连 443，
 * servername 保 SNI，rejectUnauthorized:false 只拿证书不校验链。
 */
const tls = require('tls');
const dns = require('dns');

function getCertExpiry(host, opts = {}) {
  return new Promise((resolve) => {
    const h = String(host || '').trim();
    if (!h) return resolve({ ok: false, host: '', error: 'empty host' });
    const port = opts.port || 443;
    const timeout = opts.timeout || 6000;
    dns.lookup(h, { family: 4 }, (err, addr) => {
      if (err) return resolve({ ok: false, host: h, port, error: 'dns: ' + err.message });
      const s = tls.connect({ host: addr, port, servername: h, rejectUnauthorized: false, timeout }, () => {
        const cert = s.getPeerCertificate();
        s.end();
        const validTo = cert && cert.valid_to ? new Date(cert.valid_to) : null;
        const now = Date.now();
        const daysLeft = validTo && !isNaN(validTo.getTime()) ? Math.ceil((validTo.getTime() - now) / 86400000) : null;
        resolve({
          ok: true,
          host: h,
          port,
          ip: addr,
          subjectCN: (cert && cert.subject && cert.subject.CN) || null,
          issuerO: (cert && cert.issuer && cert.issuer.O) || null,
          validTo: validTo ? validTo.toISOString() : null,
          daysLeft,
        });
      });
      s.on('error', (e) => resolve({ ok: false, host: h, port, error: e.message }));
      s.on('timeout', () => { s.destroy(); resolve({ ok: false, host: h, port, error: 'timeout' }); });
    });
  });
}

module.exports = { getCertExpiry };
