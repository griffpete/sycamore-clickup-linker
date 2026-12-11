import { writeFileSync } from "node:fs";
import { config } from "../src/config.js";
import { hubspotRequest, updateTicketProperties } from "../src/hubspot.js";
import { assignShortTicketIds } from "../src/shortTicketId.js";

const BATCH_SIZE = 100;
const confirmed = process.argv.includes("--confirm");
const outIndex = process.argv.indexOf("--out");
const outPath = outIndex === -1 ? null : process.argv[outIndex + 1];
const summary = await assignShortTicketIds({ dryRun: true });
const planned = summary.planned;

console.log(`Planned ${planned.length}, NO_ID for no company ${summary.noCompany}, NO_ID for no school ID ${summary.noSchoolId}`);

for (const { ticketId, shortId } of planned.slice(0, 20)) {
  console.log(`${ticketId} -> ${shortId}`);
}

if (outPath) {
  const rows = planned.map(({ ticketId, shortId, companyId, schoolId, createdate }) =>
    [ticketId, shortId, companyId, schoolId, createdate].join(",")
  );
  writeFileSync(outPath, ["ticket_id,short_ticket_id,company_id,school_id,createdate", ...rows].join("\n") + "\n");
  console.log(`Wrote ${rows.length} rows to ${outPath}`);
}

if (!confirmed) {
  console.log("Dry run, nothing written. Pass --confirm to write.");
  process.exit(0);
}

let written = 0;
let failed = 0;

for (let start = 0; start < planned.length; start += BATCH_SIZE) {
  const batch = planned.slice(start, start + BATCH_SIZE);

  try {
    await hubspotRequest("POST", "/crm/v3/objects/tickets/batch/update", {
      inputs: batch.map(({ ticketId, shortId }) => ({ id: ticketId, properties: { [config.shortIdTicketProperty]: shortId } }))
    });
    written += batch.length;
  } catch (error) {
    console.log(`Batch at ${start} failed, writing one by one: ${error.message}`);

    for (const { ticketId, shortId } of batch) {
      try {
        await updateTicketProperties(ticketId, { [config.shortIdTicketProperty]: shortId });
        written++;
      } catch (singleError) {
        failed++;
        console.log(`Ticket ${ticketId} (${shortId}) failed: ${singleError.message}`);
      }
    }
  }

  if ((start / BATCH_SIZE) % 50 === 0) {
    console.log(`Written ${written} of ${planned.length}`);
  }
}

console.log(`Backfill complete. Written ${written}, failed ${failed}.`);
