import { createTaskComment, getTaskOrNull, updateTask, uploadTaskAttachment } from "./clickup.js";
import { HttpError } from "./httpError.js";
import { isImageExtension } from "./fileType.js";
import { downloadTicketAttachment, findTicketAttachment } from "./ticketAttachments.js";

export const ATTACHMENTS_HEADING = "### Attachments";
const HUBSPOT_FILE_ID = /-hs(\d+)\.[a-z0-9]+$/i;
const pendingByBug = new Map();

function serialize(bugId, work) {
  const previous = pendingByBug.get(bugId) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(work);
  pendingByBug.set(bugId, pending);
  pending.finally(() => {
    if (pendingByBug.get(bugId) === pending) pendingByBug.delete(bugId);
  }).catch(() => {});
  return pending;
}

async function requireTask(bugId, options) {
  const task = await getTaskOrNull(bugId, options);

  if (!task) throw new HttpError(404, "That bug no longer exists in ClickUp.");
  return task;
}

export function clickupFilename(attachment) {
  const dot = attachment.name.lastIndexOf(".");
  const base = dot > 0 ? attachment.name.slice(0, dot) : attachment.name;
  return `${base}-hs${attachment.id}.${attachment.extension}`;
}

function hubspotFileIdOf(clickupAttachment) {
  return clickupAttachment.title?.match(HUBSPOT_FILE_ID)?.[1] ?? null;
}

function summarize(clickupAttachment) {
  const extension = (clickupAttachment.extension ?? clickupAttachment.title?.split(".").pop() ?? "").toLowerCase();

  return {
    id: String(clickupAttachment.id),
    title: clickupAttachment.title,
    url: clickupAttachment.url,
    isImage: isImageExtension(extension)
  };
}

export async function copyAttachmentToBug({ bugId, ticketId, fileId }) {
  if (!bugId || !ticketId || !fileId) throw new HttpError(400, "bugId, ticketId and fileId are required.");

  return serialize(bugId, async () => {
    const attachment = await findTicketAttachment(ticketId, fileId);
    const task = await requireTask(bugId);
    const existing = (task.attachments ?? []).find((item) => hubspotFileIdOf(item) === attachment.id);

    if (existing) return { attachment: summarize(existing), alreadyAttached: true };

    const { buffer, contentType } = await downloadTicketAttachment(attachment);
    const uploaded = await uploadTaskAttachment(bugId, { filename: clickupFilename(attachment), buffer, contentType });

    return { attachment: summarize(uploaded), alreadyAttached: false };
  });
}

function attachmentLine({ title, url, isImage }) {
  return isImage ? `![${title}](${url})` : `[${title}](${url})`;
}

export function addToAttachmentsSection(description, attachments) {
  const text = (description ?? "").trim();
  const lines = attachments.filter(({ url }) => !text.includes(url)).map(attachmentLine);

  if (lines.length === 0) return text;

  const headingAt = text.indexOf(ATTACHMENTS_HEADING);

  if (headingAt === -1) return `${text}\n\n${ATTACHMENTS_HEADING}\n${lines.join("\n\n")}`.trim();

  const nextHeading = text.indexOf("\n### ", headingAt + ATTACHMENTS_HEADING.length);
  const end = nextHeading === -1 ? text.length : nextHeading;
  const section = text.slice(0, end).trimEnd();

  return `${section}\n\n${lines.join("\n\n")}${text.slice(end)}`;
}

export function buildAttachmentsComment({ attachments, ticketUrl }) {
  const lines = ["Attachments from HubSpot"];

  if (ticketUrl) lines.push(`Ticket: ${ticketUrl}`);
  lines.push("", ...attachments.map(({ title, url }) => `${title}: ${url}`));
  return lines.join("\n");
}

function descriptionOf(task) {
  return task.markdown_description || task.description || "";
}

export async function recordAttachments({ bugId, attachmentIds, placement, ticketUrl }) {
  if (!bugId) throw new HttpError(400, "bugId is required.");
  if (!["description", "comment"].includes(placement)) throw new HttpError(400, "placement must be description or comment.");

  const wanted = new Set((Array.isArray(attachmentIds) ? attachmentIds : []).map(String));

  if (wanted.size === 0) return { recorded: 0 };

  return serialize(bugId, async () => {
    const task = await requireTask(bugId, { includeMarkdown: true });
    const attachments = (task.attachments ?? []).filter(({ id }) => wanted.has(String(id))).map(summarize);

    if (attachments.length === 0) return { recorded: 0 };

    if (placement === "comment") {
      await createTaskComment(bugId, buildAttachmentsComment({ attachments, ticketUrl }));
    } else {
      const current = descriptionOf(task);
      const next = addToAttachmentsSection(current, attachments);
      if (next !== current.trim()) await updateTask(bugId, { markdown_content: next });
    }

    return { recorded: attachments.length };
  });
}
