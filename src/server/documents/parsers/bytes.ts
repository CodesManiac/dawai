const asciiDecoder = new TextDecoder("ascii");

export function readUint16LE(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > data.byteLength) {
    throw new RangeError("Uint16 read out of bounds.");
  }

  return data[offset]! | (data[offset + 1]! << 8);
}

export function readUint32LE(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > data.byteLength) {
    throw new RangeError("Uint32 read out of bounds.");
  }

  return (
    (data[offset]! |
      (data[offset + 1]! << 8) |
      (data[offset + 2]! << 16) |
      (data[offset + 3]! << 24)) >>>
    0
  );
}

export function hasAsciiAt(data: Uint8Array, offset: number, value: string): boolean {
  if (offset < 0 || offset + value.length > data.byteLength) {
    return false;
  }

  for (let index = 0; index < value.length; index += 1) {
    if (data[offset + index] !== value.charCodeAt(index)) {
      return false;
    }
  }

  return true;
}

export function findAscii(
  data: Uint8Array,
  value: string,
  start = 0,
  end = data.byteLength,
): number {
  const lastOffset = Math.min(end, data.byteLength) - value.length;

  for (let offset = Math.max(0, start); offset <= lastOffset; offset += 1) {
    if (hasAsciiAt(data, offset, value)) {
      return offset;
    }
  }

  return -1;
}

export function decodeAscii(data: Uint8Array): string {
  return asciiDecoder.decode(data);
}
