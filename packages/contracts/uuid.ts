let lastTimestampMs = 0n;
let sequenceCounter = 0;

function toHexByte(byte: number): string {
  return byte.toString(16).padStart(2, '0');
}

/**
 * Generates an RFC 9562 UUIDv7 identifier with a 48-bit Unix millisecond timestamp
 * and a 12-bit monotonic intra-millisecond sequence counter for PostgreSQL B-tree locality.
 */
export function uuidv7(): string {
  const randomBytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(randomBytes);

  let timestampMs = BigInt(Date.now());
  if (timestampMs > lastTimestampMs) {
    lastTimestampMs = timestampMs;
    // Leave top bit of 12-bit rand_a unset when seeding so intra-ms bursts have >= 2048 increments.
    sequenceCounter = ((randomBytes[0]! & 0x07) << 8) | randomBytes[1]!;
  } else {
    sequenceCounter += 1;
    if (sequenceCounter > 0x0fff) {
      lastTimestampMs += 1n;
      sequenceCounter = 0;
    }
    timestampMs = lastTimestampMs;
  }

  const bytes = new Uint8Array(16);
  bytes[0] = Number((timestampMs >> 40n) & 0xffn);
  bytes[1] = Number((timestampMs >> 32n) & 0xffn);
  bytes[2] = Number((timestampMs >> 24n) & 0xffn);
  bytes[3] = Number((timestampMs >> 16n) & 0xffn);
  bytes[4] = Number((timestampMs >> 8n) & 0xffn);
  bytes[5] = Number(timestampMs & 0xffn);

  bytes[6] = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  bytes[7] = sequenceCounter & 0xff;

  bytes[8] = 0x80 | (randomBytes[2]! & 0x3f);
  bytes.set(randomBytes.subarray(3, 10), 9);

  return [
    toHexByte(bytes[0]!) + toHexByte(bytes[1]!) + toHexByte(bytes[2]!) + toHexByte(bytes[3]!),
    toHexByte(bytes[4]!) + toHexByte(bytes[5]!),
    toHexByte(bytes[6]!) + toHexByte(bytes[7]!),
    toHexByte(bytes[8]!) + toHexByte(bytes[9]!),
    toHexByte(bytes[10]!) +
      toHexByte(bytes[11]!) +
      toHexByte(bytes[12]!) +
      toHexByte(bytes[13]!) +
      toHexByte(bytes[14]!) +
      toHexByte(bytes[15]!),
  ].join('-');
}
