import assert from "node:assert/strict";
import test from "node:test";
import { mediaResponse } from "./chromium-media.mjs";

const object = { body: Buffer.from("0123456789"), type: "video/mp4" };

test("full response and byte range metadata", () => {
  const full = mediaResponse(object);
  assert.equal(full.status, 200);
  assert.equal(full.headers["content-type"], "video/mp4");
  assert.equal(full.headers["accept-ranges"], "bytes");
  assert.equal(full.body.toString(), "0123456789");
  const partial = mediaResponse(object, "bytes=2-4");
  assert.equal(partial.status, 206);
  assert.equal(partial.headers["content-range"], "bytes 2-4/10");
  assert.equal(partial.body.toString(), "234");
});

test("open-ended, clipped and suffix ranges", () => {
  for (const [range, expected] of [
    ["bytes=8-", "89"],
    ["bytes=8-100", "89"],
    ["bytes=-3", "789"],
    ["bytes=-100", "0123456789"],
  ]) {
    assert.equal(mediaResponse(object, range).body.toString(), expected);
  }
});

test("invalid ranges fail closed", () => {
  for (const range of [
    "bytes=10-",
    "bytes=4-2",
    "bytes=-0",
    "bytes=0-2,5-7",
    "bytes=-",
  ]) {
    const response = mediaResponse(object, range);
    assert.equal(response.status, 416);
    assert.equal(response.headers["content-range"], "bytes */10");
  }
});
