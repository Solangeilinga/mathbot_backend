const test = require("node:test");
const assert = require("node:assert/strict");
const { MAX_IMAGE_BYTES, validateExerciseImage } = require("../lib/imageValidation");

function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

test("accepts valid JPEG, PNG and WEBP signatures", () => {
  const samples = [
    { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff, 0x00] },
    { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { mime: "image/webp", bytes: [...Buffer.from("RIFF"), 0x04, 0x00, 0x00, 0x00, ...Buffer.from("WEBP")] },
  ];

  for (const sample of samples) {
    const result = validateExerciseImage(toBase64(sample.bytes), sample.mime);
    assert.equal(result.mimeType, sample.mime);
  }
});

test("infers the MIME type from bytes when the client omits it", () => {
  const result = validateExerciseImage(toBase64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(result.mimeType, "image/png");
});

test("rejects malformed or non-canonical base64", () => {
  for (const value of ["", "abc", "not base64", "AAAA====", "data:image/png;base64,AAAA"]) {
    assert.throws(() => validateExerciseImage(value), /Image invalide/);
  }
});

test("rejects unsupported content and mismatched declared MIME types", () => {
  assert.throws(
    () => validateExerciseImage(toBase64([0x00, 0x01, 0x02]), "image/png"),
    /n'est pas une image/
  );
  assert.throws(
    () => validateExerciseImage(toBase64([0xff, 0xd8, 0xff]), "image/png"),
    /ne correspond pas/
  );
  assert.throws(
    () => validateExerciseImage(toBase64([0xff, 0xd8, 0xff]), "image/gif"),
    /Format d'image non pris en charge/
  );
});

test("enforces the 5 MiB limit on decoded bytes, not base64 string length", () => {
  const tooLarge = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  tooLarge[0] = 0xff;
  tooLarge[1] = 0xd8;
  tooLarge[2] = 0xff;
  assert.throws(() => validateExerciseImage(tooLarge.toString("base64")), /5 Mo max/);
});
