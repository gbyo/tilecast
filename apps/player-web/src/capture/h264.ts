/**
 * The light Annex B checks the server makes on each access unit
 * (apps/server/internal/livestream/h264.go), made before a unit is sent so a
 * unit the server would refuse never goes out. Not a decoder.
 */

const NAL_SLICE = 1;
const NAL_IDR = 5;
const NAL_SPS = 7;
const NAL_PPS = 8;

/** Positions just after each 00 00 01 start code. */
function* nalStarts(payload: Uint8Array): Generator<number> {
  for (let index = 0; index + 2 < payload.length; index++) {
    if (
      payload[index] === 0 &&
      payload[index + 1] === 0 &&
      payload[index + 2] === 1
    ) {
      yield index + 3;
      index += 2;
    }
  }
}

function startsWithStartCode(payload: Uint8Array): boolean {
  return (
    (payload[0] === 0 && payload[1] === 0 && payload[2] === 1) ||
    (payload[0] === 0 &&
      payload[1] === 0 &&
      payload[2] === 0 &&
      payload[3] === 1)
  );
}

/** True when the server would accept the unit as a keyframe or a delta. */
export function validAccessUnit(
  payload: Uint8Array,
  keyframe: boolean,
): boolean {
  if (payload.length < 4 || !startsWithStartCode(payload)) return false;
  let sps = false;
  let pps = false;
  let idr = false;
  let slice = false;
  for (const header of nalStarts(payload)) {
    if (header >= payload.length) return false;
    const nal = payload[header]!;
    if ((nal & 0x80) !== 0) return false;
    switch (nal & 0x1f) {
      case NAL_SPS:
        sps = true;
        break;
      case NAL_PPS:
        pps = true;
        break;
      case NAL_IDR:
        if (!sps || !pps) return false;
        idr = true;
        break;
      case NAL_SLICE:
        slice = true;
        break;
    }
  }
  return keyframe ? sps && pps && idr : !idr && slice;
}

/**
 * True when the unit's first SPS is Constrained Baseline (profile 66 with
 * constraint_set1) at level 3.1 or below: the stream that `avc1.42e01f`
 * names. A hardware encoder can produce plain Baseline instead, which Studio
 * is not promised to decode.
 */
export function constrainedBaseline(payload: Uint8Array): boolean {
  for (const header of nalStarts(payload)) {
    if (((payload[header] ?? 0) & 0x1f) !== NAL_SPS) continue;
    if (header + 3 >= payload.length) return false;
    const profileIdc = payload[header + 1]!;
    const constraints = payload[header + 2]!;
    const level = payload[header + 3]!;
    return profileIdc === 66 && (constraints & 0x40) !== 0 && level <= 31;
  }
  return false;
}
