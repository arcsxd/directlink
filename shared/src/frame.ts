/**
 * Binary chunk frame used on the DataChannel.
 *
 * Layout (little endian, 16-byte header):
 *   0  u8   magic   (0xD1)
 *   1  u8   version (1)
 *   2  u16  reserved
 *   4  u32  handle  (file handle assigned in the offer)
 *   8  f64  offset  (byte offset of this chunk inside the file)
 *  16  ...  payload
 */
export const FRAME_MAGIC = 0xd1;
export const FRAME_VERSION = 1;
export const FRAME_HEADER = 16;

export interface DecodedFrame {
  handle: number;
  offset: number;
  payload: Uint8Array;
}

export function encodeFrame(handle: number, offset: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FRAME_HEADER + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, FRAME_MAGIC);
  view.setUint8(1, FRAME_VERSION);
  view.setUint16(2, 0, true);
  view.setUint32(4, handle >>> 0, true);
  view.setFloat64(8, offset, true);
  out.set(payload, FRAME_HEADER);
  return out;
}

export function decodeFrame(data: ArrayBuffer | Uint8Array): DecodedFrame | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < FRAME_HEADER) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== FRAME_MAGIC || view.getUint8(1) !== FRAME_VERSION) return null;
  const handle = view.getUint32(4, true);
  const offset = view.getFloat64(8, true);
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  return { handle, offset, payload: bytes.subarray(FRAME_HEADER) };
}
