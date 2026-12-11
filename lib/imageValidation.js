const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

function detectImageMime(buffer) {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  ) return "image/jpeg";

  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) return "image/png";

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) return "image/webp";

  return null;
}

function validateExerciseImage(imageBase64, declaredMimeType) {
  const invalidMessage = "Image invalide ou trop volumineuse (5 Mo max.).";
  if (
    typeof imageBase64 !== "string" ||
    imageBase64.length === 0 ||
    imageBase64.length > MAX_BASE64_LENGTH ||
    imageBase64.length % 4 !== 0
  ) {
    throw new Error(invalidMessage);
  }

  const paddingLength = imageBase64.endsWith("==") ? 2 : imageBase64.endsWith("=") ? 1 : 0;
  const decodedSize = (imageBase64.length / 4) * 3 - paddingLength;
  if (
    decodedSize <= 0 ||
    decodedSize > MAX_IMAGE_BYTES ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(imageBase64)
  ) {
    throw new Error(invalidMessage);
  }

  const buffer = Buffer.from(imageBase64, "base64");
  if (
    buffer.length === 0 ||
    buffer.length > MAX_IMAGE_BYTES ||
    buffer.toString("base64") !== imageBase64
  ) {
    throw new Error(invalidMessage);
  }

  const detectedMimeType = detectImageMime(buffer);
  if (!detectedMimeType) {
    throw new Error("Le fichier envoyé n'est pas une image JPG, PNG ou WEBP valide.");
  }

  if (
    declaredMimeType !== undefined &&
    declaredMimeType !== null &&
    declaredMimeType !== "" &&
    !["image/jpeg", "image/png", "image/webp"].includes(declaredMimeType)
  ) {
    throw new Error("Format d'image non pris en charge. Utilise JPG, PNG ou WEBP.");
  }

  if (declaredMimeType && declaredMimeType !== detectedMimeType) {
    throw new Error("Le format déclaré ne correspond pas au contenu réel de l'image.");
  }

  return { mimeType: detectedMimeType, sizeBytes: buffer.length };
}

module.exports = { MAX_IMAGE_BYTES, validateExerciseImage };
