import { writeFileSync } from "node:fs";
import "../src/config.js";
import { assignShortTicketIds } from "../src/shortTicketId.js";

const confirmed = process.argv.includes("--confirm");
const outIndex = process.argv.indexOf("--out");
const outPath = outIndex === -1 ? null : process.argv[outIndex + 1];
const summary = await assignShortTicketIds({ dryRun: !confirmed });

console.log(confirmed ? "Backfill complete." : "Dry run, nothing written. Pass --confirm to write.");
console.log(`Assigned ${summary.assigned}, planned ${summary.planned.length}, NO_ID for no company ${summary.noCompany}, NO_ID for no school ID ${summary.noSchoolId}, failed ${summary.failed}`);

for (const { ticketId, shortId } of summary.planned.slice(0, 20)) {
  console.log(`${ticketId} -> ${shortId}`);
}

if (outPath) {
  const rows = summary.planned.map(({ ticketId, shortId, companyId, schoolId, createdate }) =>
    [ticketId, shortId, companyId, schoolId, createdate].join(",")
  );
  writeFileSync(outPath, ["ticket_id,short_ticket_id,company_id,school_id,createdate", ...rows].join("\n") + "\n");
  console.log(`Wrote ${rows.length} rows to ${outPath}`);
}
