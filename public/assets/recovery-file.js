/* Recovery file parsing is local-only; never persist the credential in browser storage. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SYRecoveryFile = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  function parse(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > 16384) throw Error('文件过大，请选择下载的恢复凭证文件（最多16 KB）');
    const matches = text.match(/(?<![a-f0-9])(?:[a-f0-9]{8}-){7}[a-f0-9]{8}(?![a-f0-9])|(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/gi) || [];
    const values = [...new Set(matches.map(v => v.replace(/-/g, '').toLowerCase()))];
    if (values.length !== 1) throw Error('未找到唯一有效的恢复凭证，请选择拾用导出的 .txt 文件');
    return values[0].match(/.{8}/g).join('-').toUpperCase();
  }
  return { parse };
});
