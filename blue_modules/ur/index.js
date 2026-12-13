import { Bytes, CryptoPSBT } from '@keystonehq/bc-ur-registry/dist';
import { URDecoder } from '@ngraveio/bc-ur';
import { joinQRs } from '../bbqr/join';
import { decodeUR, extractSingleWorkload } from '../bc-ur/dist/decodeUR';
import { hexToUint8Array, uint8ArrayToBase64, uint8ArrayToString } from '../uint8array-extras';

function decodeBytes(bytes) {
  return uint8ArrayToString(bytes.slice(0, 4)) === 'psbt' ? uint8ArrayToBase64(bytes) : uint8ArrayToString(bytes);
}

// One decoder per scan. BBQr and legacy UR have numbered parts. UR v2
// uses fountain coding and reports its own estimate of progress.
export class BlueURDecoder {
  decoder = new URDecoder();
  parts = new Map();
  total = 0;
  format = '';

  receivePart(data) {
    if (data.startsWith('B$')) {
      const header = data.slice(0, 6);
      if (!/^B\$[A-Z0-9]{6}/.test(data)) throw new Error('Invalid BBQr header');
      return this.addPart(header, parseInt(data.slice(6, 8), 36), parseInt(header.slice(4), 36), data);
    }
    if (/^ur:bytes\//i.test(data) && !/^ur:bytes\/\d+-\d+\//i.test(data)) {
      // A single UR:BYTES has the same prefix in both versions.
      if (data.split('/').length === 2) {
        try {
          return this.decoder.receivePart(data);
        } catch {
          // A legacy payload is encoded with BC32 instead of bytewords.
        }
      }
      const [index, total] = extractSingleWorkload(data);
      return this.addPart('legacy', index - 1, total, data);
    }
    return this.decoder.receivePart(data);
  }

  addPart(format, index, total, data) {
    if (!Number.isSafeInteger(total) || !Number.isInteger(index) || index < 0 || index >= total) throw new Error('Invalid QR sequence');
    if (this.total && (total !== this.total || format !== this.format)) throw new Error('Inconsistent QR sequence');
    this.total = total;
    this.format = format;
    this.parts.set(index, data);
    return true;
  }

  isComplete() {
    return this.total ? this.parts.size === this.total : this.decoder.isComplete();
  }

  estimatedPercentComplete() {
    return this.total ? this.parts.size / this.total : this.decoder.estimatedPercentComplete();
  }

  toString() {
    if (this.format === 'legacy') return decodeBytes(hexToUint8Array(decodeUR([...this.parts.values()])));
    if (this.total) {
      const { fileType, raw } = joinQRs([...this.parts.values()]);
      return fileType === 'P' ? uint8ArrayToBase64(raw) : uint8ArrayToString(raw);
    }
    const { type, cbor } = this.decoder.resultUR();
    if (type === 'crypto-psbt') return CryptoPSBT.fromCBOR(cbor).getPSBT().toString('base64');
    if (type === 'bytes') return decodeBytes(Bytes.fromCBOR(cbor).getData());
    throw new Error('Unsupported QR format');
  }
}
