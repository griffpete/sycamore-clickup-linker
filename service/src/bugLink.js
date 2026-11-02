import { findBug } from "./bugCache.js";
import { ensureCurrentQuarterBug } from "./bugQuarterCopy.js";
import { addReportToBug, validateReportDetails } from "./bugReport.js";
import { linkBug } from "./ticketLink.js";
import { HttpError } from "./httpError.js";

export async function linkTicketToBug({ bugId, details, ticketId, portalId, userEmail, userName, justCreated = false }) {
  if (!bugId) throw new HttpError(400, "bugId is required.");
  validateReportDetails(details, justCreated);

  const selected = await findBug(bugId);

  if (!selected) {
    throw new HttpError(404, "That bug is no longer in the ClickUp list. Refresh and pick another.");
  }

  const bug = await ensureCurrentQuarterBug(selected);
  await addReportToBug({ bugId: bug.id, details, ticketId, portalId, userEmail, userName, justCreated });
  const linkedBug = await linkBug(ticketId, bug, userEmail);

  return { ...linkedBug, currentStatus: bug.status, isOpen: bug.isOpen, stillInList: true };
}
