import { createTaskComment, getTaskOrNull, setTaskCustomField } from "./clickup.js";
import { HttpError } from "./httpError.js";
import { getTicketContext } from "./ticketContext.js";
import { buildAgentNote, getAgentIdentity } from "./agentIdentity.js";
import { CUSTOM_FIELD_IDS } from "./bugTemplate.js";

const MAX_DETAILS_LENGTH = 5000;
const pendingReports = new Map();

export function buildReportComment({ details, school, username, ticketUrl, reportedBy, justCreated = false }) {
  const lines = [justCreated ? "Bug created from HubSpot" : "Additional report from HubSpot"];

  if (school) lines.push(`School: ${school}`);
  if (username) lines.push(`Reporter: ${username}`);
  if (ticketUrl) lines.push(`Ticket: ${ticketUrl}`);
  if (reportedBy) lines.push(`Filed by: ${reportedBy}`);

  if (details?.trim()) lines.push("", details.trim());
  return lines.join("\n");
}

async function saveAgentNote(bugId, note) {
  const task = await getTaskOrNull(bugId);

  if (!task) throw new HttpError(404, "That bug no longer exists in ClickUp.");

  const field = task.custom_fields?.find((field) => field.id === CUSTOM_FIELD_IDS.note);

  if (!field) {
    throw new HttpError(400, "The ClickUp bug is missing the Note field. Add it to the bug's list and try again.");
  }

  const existing = field.value ?? "";

  if (typeof existing !== "string") throw new Error("The ClickUp Note field must contain text.");
  if (existing.split("\n").includes(note)) return;

  await setTaskCustomField(bugId, CUSTOM_FIELD_IDS.note, existing ? `${existing}\n${note}` : note);
}

export function validateReportDetails(details, justCreated = false) {
  const trimmed = typeof details === "string" ? details.trim() : "";

  if (!justCreated && !trimmed) {
    throw new HttpError(400, "Describe what this school reported before linking the bug.");
  }

  if (trimmed.length > MAX_DETAILS_LENGTH) {
    throw new HttpError(400, `Keep the report under ${MAX_DETAILS_LENGTH} characters.`);
  }

  return trimmed;
}

export async function addReportToBug({ bugId, details, ticketId, portalId, userEmail, userName, justCreated = false }) {
  const trimmed = validateReportDetails(details, justCreated);

  const context = ticketId ? await getTicketContext(ticketId, portalId) : {};
  const agent = getAgentIdentity(userName, userEmail);
  const previous = pendingReports.get(bugId) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    await saveAgentNote(bugId, buildAgentNote(agent));
    await createTaskComment(
      bugId,
      buildReportComment({
        details: trimmed,
        school: context.school,
        username: context.username,
        ticketUrl: context.ticketUrl,
        reportedBy: agent,
        justCreated
      })
    );
  });

  pendingReports.set(bugId, pending);

  try {
    await pending;
  } finally {
    if (pendingReports.get(bugId) === pending) pendingReports.delete(bugId);
  }
}
