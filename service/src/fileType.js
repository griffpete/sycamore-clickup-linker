const CONTENT_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  bmp: "image/bmp",
  pdf: "application/pdf",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  csv: "text/csv",
  txt: "text/plain"
};

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);

function startsWith(buffer, bytes, offset = 0) {
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function ascii(buffer, start, end) {
  return Buffer.from(buffer.subarray(start, end)).toString("latin1");
}

function zipKind(buffer) {
  const text = ascii(buffer, 0, Math.min(buffer.length, 64 * 1024));

  if (text.includes("word/")) return "docx";
  if (text.includes("xl/")) return "xlsx";
  if (text.includes("ppt/")) return "pptx";
  return "zip";
}

export function sniffExtension(buffer) {
  if (!buffer || buffer.length < 4) return "";
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return "jpg";
  if (ascii(buffer, 0, 4) === "GIF8") return "gif";
  if (ascii(buffer, 0, 4) === "%PDF") return "pdf";
  if (ascii(buffer, 0, 2) === "BM") return "bmp";
  if (ascii(buffer, 0, 4) === "RIFF" && ascii(buffer, 8, 12) === "WEBP") return "webp";
  if (startsWith(buffer, [0x1a, 0x45, 0xdf, 0xa3])) return "webm";
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) return zipKind(buffer);

  if (ascii(buffer, 4, 8) === "ftyp") {
    const brand = ascii(buffer, 8, 12);
    if (brand.startsWith("qt")) return "mov";
    if (brand.startsWith("hei") || brand === "mif1") return "heic";
    return "mp4";
  }

  return "";
}

export function contentTypeFor(extension) {
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

export function isImageExtension(extension) {
  return IMAGE_EXTENSIONS.has(extension);
}
