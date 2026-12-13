'use strict';
import { sha256 as _sha256 } from '@noble/hashes/sha256';
Object.defineProperty(exports, '__esModule', { value: true });
exports.compose3 = exports.sha256Hash = void 0;
exports.sha256Hash = function (data) {
  return Buffer.from(_sha256(Uint8Array.from(data)));
};

exports.compose3 = function (f, g, h) {
  return function (x) {
    return f(g(h(x)));
  };
};
// # sourceMappingURL=utils.js.map
