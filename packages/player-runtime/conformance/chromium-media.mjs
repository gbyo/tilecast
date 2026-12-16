// Byte ranges for fixture video seeking; no production transport uses this.
export function mediaResponse({ body, type }, range) {
  const headers = { "content-type": type, "accept-ranges": "bytes" };
  if (!range) return { status: 200, headers, body };
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const size = body.length;
  const invalid = {
    status: 416,
    headers: { ...headers, "content-range": "bytes */" + size },
  };
  if (!match || (!match[1] && !match[2])) return invalid;
  const suffixStart = Math.max(0, size - Number(match[2]));
  const start = match[1] ? Number(match[1]) : suffixStart;
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start >= size ||
    end < start
  ) {
    return invalid;
  }
  return {
    status: 206,
    headers: {
      ...headers,
      "content-range": "bytes " + start + "-" + end + "/" + size,
    },
    body: body.subarray(start, end + 1),
  };
}
