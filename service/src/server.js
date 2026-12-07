import express from "express";
import { config } from "./config.js";
import { verifyHubSpotRequest } from "./verifyHubSpotRequest.js";
import { getBugData, getCurrentBug } from "./bugCache.js";
import { createBug } from "./bugCreate.js";
import { linkTicketToBug } from "./bugLink.js";
import { buildTicketUrl, getTicketContext } from "./ticketContext.js";
import { searchBugs } from "./bugSearch.js";
import { getLinkedBug, unlinkBug } from "./ticketLink.js";
import { getCompanyBugs } from "./companyBugs.js";
import { listTicketAttachments } from "./ticketAttachments.js";
import { copyAttachmentToBug, recordAttachments } from "./bugAttachments.js";
import { startShortIdJob } from "./shortTicketId.js";

const DEFAULT_SEARCH_LIMIT = 25;
const MAX_SEARCH_LIMIT = 100;

const app = express();

app.use(
  express.json({
    verify: (req, res, buffer) => {
      req.rawBody = buffer.toString("utf8");
    }
  })
);

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    commit: process.env.RENDER_GIT_COMMIT ?? null,
    publicBaseUrl: config.publicBaseUrl,
    hasClientSecret: Boolean(config.hubspotClientSecret),
    clientSecretLength: config.hubspotClientSecret.length,
    hasAccessToken: Boolean(config.hubspotAccessToken),
    createListOverride: config.clickupCreateListId || null
  });
});

app.use("/api", verifyHubSpotRequest);

app.get("/api/bugs", async (req, res) => {
  const data = await getBugData({ forceRefresh: req.query.refresh === "true" });
  const { total, bugs } = searchBugs(data.bugs, {
    query: req.query.query ?? "",
    status: req.query.status ?? "open",
    limit: Math.min(Number(req.query.limit) || DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT)
  });

  res.json({
    listName: data.listName,
    createListName: data.createListName,
    statuses: data.statuses,
    tags: data.tags,
    loadedAt: data.loadedAt,
    total,
    bugs
  });
});

app.get("/api/tickets/:ticketId/bug-context", async (req, res) => {
  res.json(await getTicketContext(req.params.ticketId, req.query.portalId));
});

app.get("/api/tickets/:ticketId/attachments", async (req, res) => {
  const { attachments, emailAccess } = await listTicketAttachments(req.params.ticketId, { fresh: true });
  res.json({ emailAccess, attachments: attachments.map(({ md5, ...attachment }) => attachment) });
});

app.post("/api/bugs/:bugId/attachments", async (req, res) => {
  res.status(201).json(
    await copyAttachmentToBug({ bugId: req.params.bugId, ticketId: req.body?.ticketId, fileId: req.body?.fileId })
  );
});

app.post("/api/bugs/:bugId/attachments/record", async (req, res) => {
  res.json(
    await recordAttachments({
      bugId: req.params.bugId,
      attachmentIds: req.body?.attachmentIds,
      placement: req.body?.placement,
      ticketUrl: buildTicketUrl(req.body?.ticketId, req.query.portalId)
    })
  );
});

app.post("/api/bugs", async (req, res) => {
  const bug = await createBug({
    name: req.body?.name,
    describe: req.body?.describe,
    expected: req.body?.expected,
    steps: req.body?.steps,
    priority: req.body?.priority,
    tags: req.body?.tags,
    ticketId: req.body?.ticketId,
    portalId: req.query.portalId,
    userEmail: req.query.userEmail,
    userName: req.body?.userName
  });

  res.status(201).json({ bug });
});

app.get("/api/tickets/:ticketId/linked-bug", async (req, res) => {
  const linkedBug = await getLinkedBug(req.params.ticketId);

  if (!linkedBug) {
    return res.json({ linkedBug: null });
  }

  const currentBug = await getCurrentBug(linkedBug.id).catch(() => null);

  res.json({
    linkedBug: {
      ...linkedBug,
      currentStatus: currentBug?.status ?? linkedBug.status,
      isOpen: currentBug?.isOpen ?? true,
      stillInList: Boolean(currentBug?.stillInList)
    }
  });
});

app.put("/api/tickets/:ticketId/linked-bug", async (req, res) => {
  const linkedBug = await linkTicketToBug({
    bugId: req.body?.bugId,
    details: req.body?.details,
    ticketId: req.params.ticketId,
    portalId: req.query.portalId,
    userEmail: req.query.userEmail,
    userName: req.body?.userName,
    justCreated: req.body?.justCreated === true
  });

  res.json({ linkedBug });
});

app.delete("/api/tickets/:ticketId/linked-bug", async (req, res) => {
  await unlinkBug(req.params.ticketId);
  res.json({ linkedBug: null });
});

app.get("/api/companies/:companyId/bugs", async (req, res) => {
  res.json(await getCompanyBugs(req.params.companyId, req.query.portalId));
});

app.use((error, req, res, next) => {
  console.error(error.message);

  if (error.expose) {
    return res.status(error.status).json({ error: error.message });
  }

  res.status(502).json({ error: "Something went wrong talking to HubSpot or ClickUp. Check the service logs." });
});

app.listen(config.port, () => {
  console.log(`Sync service listening on port ${config.port}`);
  startShortIdJob();
  getBugData().catch((error) => console.error(`Initial bug load failed: ${error.message}`));
});
