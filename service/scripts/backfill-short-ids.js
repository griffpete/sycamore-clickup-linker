import "../src/config.js";
import { assignShortTicketIds } from "../src/shortTicketId.js";

const confirmed = process.argv.includes("--confirm");
const summary = await assignShortTicketIds({ dryRun: !confirmed });

console.log(confirmed ? "Backfill complete." : "Dry run, nothing written. Pass --confirm to write.");
console.log(`Assigned ${summary.assigned}, planned ${summary.planned.length}, NO_ID for no company ${summary.noCompany}, NO_ID for no school ID ${summary.noSchoolId}, failed ${summary.failed}`);

for (const { ticketId, shortId } of summary.planned.slice(0, 20)) {
  console.log(`${ticketId} -> ${shortId}`);
}
