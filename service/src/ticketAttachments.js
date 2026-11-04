import { batchReadObjects, getAssociatedIds, getFile, getFileSignedUrl, getTicketProperties } from "./hubspot.js";
import { HttpError } from "./httpError.js";
import { contentTypeFor, isImageExtension, sniffExtension } from "./fileType.js";

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const SMALL_IMAGE_BYTES = 15 * 1024;
const LIST_TTL_MS = 2 * 60 * 1000;
const FORM_UPLOAD_ID = /uploaded-files\/signed-url-redirect\/(\d+)/g;
const SAFE_NAME = /[^a-zA-Z0-9._ -]+/g;
const listCache = new Map();

const EMAIL_SOURCES = {
  INCOMING_EMAIL: "Email from the school",
  EMAIL: "Email reply",
  FORWARDED_EMAIL: "Forwarded email"
};

function splitIds(value) {
  return (value ?? "")
    .split(";")
    .map((id) => id.trim())
    .filter(Boolean);
}

async function formUploads(ticketId) {
  const ticket = await getTicketProperties(ticketId, ["hs_file_upload", "createdate"]);
  const upload = ticket?.properties?.hs_file_upload ?? "";

  return [...upload.matchAll(FORM_UPLOAD_ID)].map((match) => ({
    fileId: match[1],
    source: "Web form",
    at: ticket.properties.createdate
  }));
}

async function engagementFiles(ticketId, objectType, properties, sourceOf) {
  const ids = await getAssociatedIds("tickets", ticketId, objectType);

  if (ids.length === 0) return [];

  const records = await batchReadObjects(objectType, ids, ["hs_attachment_ids", "hs_timestamp", ...properties]);

  return records.flatMap((record) =>
    splitIds(record.properties.hs_attachment_ids).map((fileId) => ({
      fileId,
      source: sourceOf(record.properties),
      at: record.properties.hs_timestamp
    }))
  );
}

async function emailFiles(ticketId) {
  try {
    return {
      files: await engagementFiles(ticketId, "emails", ["hs_email_direction"], (properties) => EMAIL_SOURCES[properties.hs_email_direction] ?? "Email"),
      emailAccess: true
    };
  } catch (error) {
    if (error.status === 403) return { files: [], emailAccess: false };
    throw error;
  }
}

async function readFirstBytes(fileId) {
  const url = await getFileSignedUrl(fileId);
  const response = await fetch(url, { headers: { Range: "bytes=0-65535" } });

  if (!response.ok) return null;
  return Buffer.from(await response.arrayBuffer());
}

function baseName(file, source) {
  if (file.sourceGroup === "FORMS") return "web-form-upload";

  const name = (file.name ?? "").replace(SAFE_NAME, "-").replace(/-{2,}/g, "-").trim();
  return name || source.toLowerCase().replace(/\s+/g, "-");
}

async function describeFile({ fileId, source, at }) {
  const file = await getFile(fileId);

  if (!file || file.archived) return null;

  let extension = (file.extension ?? "").toLowerCase();

  if (!extension || extension === "unknown") {
    extension = sniffExtension(await readFirstBytes(fileId).catch(() => null)) || "bin";
  }

  const size = Number(file.size) || 0;
  const isImage = isImageExtension(extension);
  const tooLarge = size > MAX_ATTACHMENT_BYTES;

  return {
    id: String(file.id),
    name: `${baseName(file, source)}.${extension}`,
    extension,
    size,
    source,
    createdAt: at || file.createdAt,
    isImage,
    md5: file.fileMd5 ?? "",
    tooLarge,
    suggested: !tooLarge && !(isImage && size < SMALL_IMAGE_BYTES)
  };
}

function dedupe(attachments) {
  const seen = new Set();

  return attachments.filter((attachment) => {
    const keys = [attachment.id, attachment.md5 && `md5:${attachment.md5}`].filter(Boolean);
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  });
}

async function loadTicketAttachments(ticketId) {
  const [uploads, notes, emails] = await Promise.all([
    formUploads(ticketId),
    engagementFiles(ticketId, "notes", [], () => "Note"),
    emailFiles(ticketId)
  ]);

  const references = [...uploads, ...notes, ...emails.files];
  const unique = references.filter((reference, index) => references.findIndex(({ fileId }) => fileId === reference.fileId) === index);
  const described = (await Promise.all(unique.map(describeFile))).filter(Boolean);
  const attachments = dedupe(described).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  return { attachments, emailAccess: emails.emailAccess };
}

export async function listTicketAttachments(ticketId, { fresh = false } = {}) {
  const cached = listCache.get(ticketId);

  if (!fresh && cached && Date.now() - cached.at < LIST_TTL_MS) return cached.promise;

  const promise = loadTicketAttachments(ticketId);
  listCache.set(ticketId, { at: Date.now(), promise });
  promise.catch(() => listCache.delete(ticketId));
  return promise;
}

export async function findTicketAttachment(ticketId, fileId) {
  const { attachments } = await listTicketAttachments(ticketId);
  const attachment = attachments.find(({ id }) => id === String(fileId));

  if (!attachment) throw new HttpError(404, "That file is not attached to this ticket.");
  if (attachment.tooLarge) throw new HttpError(400, `${attachment.name} is over 50 MB. Attach it in ClickUp by hand.`);
  return attachment;
}

export async function downloadTicketAttachment(attachment) {
  const response = await fetch(await getFileSignedUrl(attachment.id));

  if (!response.ok) throw new Error(`HubSpot file ${attachment.id} download failed with status ${response.status}`);

  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: contentTypeFor(attachment.extension)
  };
}
