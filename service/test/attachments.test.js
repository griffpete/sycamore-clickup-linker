import assert from "node:assert/strict";
import { test } from "node:test";
import { sniffExtension } from "../src/fileType.js";

Object.assign(process.env, {
  PUBLIC_BASE_URL: "https://example.test",
  HUBSPOT_CLIENT_SECRET: "test",
  HUBSPOT_ACCESS_TOKEN: "test",
  CLICKUP_API_TOKEN: "test",
  CLICKUP_WORKSPACE_ID: "test"
});

const { listTicketAttachments } = await import("../src/ticketAttachments.js");
const { addToAttachmentsSection, copyAttachmentToBug, recordAttachments } = await import("../src/bugAttachments.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = Buffer.from("%PDF-1.4\n%test");

const FILES = {
  101: { id: "101", name: "garbled-TICKET.hs_file_upload-hssfile", extension: "unknown", size: 2000, sourceGroup: "FORMS", fileMd5: "a" },
  202: { id: "202", name: "screenshot 1", extension: "png", size: 90000, fileMd5: "b" },
  303: { id: "303", name: "image001", extension: "png", size: 4000, fileMd5: "c" },
  404: { id: "404", name: "screenshot copy", extension: "png", size: 90000, fileMd5: "b" },
  505: { id: "505", name: "huge video", extension: "mp4", size: 80 * 1024 * 1024, fileMd5: "d" }
};

const CONTENT = { 101: PDF, 202: PNG, 303: PNG, 404: PNG, 505: PNG };

function mockApis(t, { emailStatus = 200, taskAttachments = [], description = "### Describe the issue\nBroken" } = {}) {
  const calls = [];
  const task = { id: "bug", attachments: [...taskAttachments], markdown_description: description };

  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { hostname, pathname } = new URL(url);
    const method = options.method ?? "GET";
    const body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
    calls.push({ hostname, path: pathname, method, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });

    if (hostname === "cdn.test") return new Response(CONTENT[pathname.slice(1)]);
    if (/\/crm\/v3\/objects\/tickets\/[^/]+$/.test(pathname)) {
      return reply({
        properties: {
          createdate: "2026-11-03T10:00:00Z",
          hs_file_upload: "https://api-na2.hubspot.com/form-integrations/v1/uploaded-files/signed-url-redirect/101?portalId=1"
        }
      });
    }
    if (pathname.endsWith("/associations/notes")) return reply({ results: [{ toObjectId: 1 }] });
    if (pathname.endsWith("/associations/emails")) {
      return emailStatus === 200 ? reply({ results: [{ toObjectId: 2 }] }) : reply({ message: "missing scopes" }, emailStatus);
    }
    if (pathname === "/crm/v3/objects/notes/batch/read") {
      return reply({ results: [{ id: "1", properties: { hs_attachment_ids: "101;202", hs_timestamp: "2026-11-03T11:00:00Z" } }] });
    }
    if (pathname === "/crm/v3/objects/emails/batch/read") {
      return reply({
        results: [{ id: "2", properties: { hs_attachment_ids: "303;404;505", hs_email_direction: "INCOMING_EMAIL", hs_timestamp: "2026-11-03T12:00:00Z" } }]
      });
    }
    if (pathname.endsWith("/signed-url")) return reply({ url: `https://cdn.test/${pathname.split("/")[4]}` });
    if (pathname.startsWith("/files/v3/files/")) return reply(FILES[pathname.split("/")[4]]);
    if (pathname === "/api/v2/task/bug" && method === "GET") return reply(task);
    if (pathname === "/api/v2/task/bug" && method === "PUT") {
      task.markdown_description = body.markdown_content;
      return reply(task);
    }
    if (pathname === "/api/v2/task/bug/attachment") {
      const file = body.get("attachment");
      const uploaded = { id: `up-${task.attachments.length}`, title: file.name, extension: file.name.split(".").pop(), url: `https://t350.test/${file.name}` };
      task.attachments.push(uploaded);
      return reply(uploaded);
    }
    if (pathname === "/api/v2/task/bug/comment") return reply({});
    throw new Error(`Unexpected request: ${method} ${pathname}`);
  });

  return { calls, task };
}

test("recognizes file types HubSpot leaves without an extension", () => {
  assert.equal(sniffExtension(PNG), "png");
  assert.equal(sniffExtension(PDF), "pdf");
  assert.equal(sniffExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(sniffExtension(Buffer.from("\0\0\0\x18ftypqt  ", "latin1")), "mov");
  assert.equal(sniffExtension(Buffer.from("\0\0\0\x18ftypisom", "latin1")), "mp4");
  assert.equal(sniffExtension(Buffer.from("PK\x03\x04....word/document.xml", "latin1")), "docx");
  assert.equal(sniffExtension(Buffer.from("hello")), "");
});

test("collects form, note and email files once each, flagging logos and oversized files", async (t) => {
  mockApis(t);
  const { attachments, emailAccess } = await listTicketAttachments("t-list", { fresh: true });

  assert.equal(emailAccess, true);
  assert.deepEqual(attachments.map(({ id }) => id), ["101", "202", "303", "505"]);

  const [form, screenshot, logo, video] = attachments;
  assert.equal(form.name, "web-form-upload.pdf");
  assert.equal(form.source, "Web form");
  assert.equal(screenshot.name, "screenshot 1.png");
  assert.equal(screenshot.suggested, true);
  assert.equal(logo.source, "Email from the school");
  assert.equal(logo.suggested, false);
  assert.equal(video.tooLarge, true);
  assert.equal(video.suggested, false);
});

test("still lists form and note files when the email scope is missing", async (t) => {
  mockApis(t, { emailStatus: 403 });
  const { attachments, emailAccess } = await listTicketAttachments("t-noscope", { fresh: true });

  assert.equal(emailAccess, false);
  assert.deepEqual(attachments.map(({ id }) => id), ["101", "202"]);
});

test("uploads a ticket file under a name that carries its HubSpot id, and skips it the second time", async (t) => {
  const { calls, task } = mockApis(t);

  const first = await copyAttachmentToBug({ bugId: "bug", ticketId: "t-copy", fileId: "101" });
  assert.equal(first.alreadyAttached, false);
  assert.equal(first.attachment.title, "web-form-upload-hs101.pdf");
  assert.equal(task.attachments.length, 1);

  const second = await copyAttachmentToBug({ bugId: "bug", ticketId: "t-copy", fileId: "101" });
  assert.equal(second.alreadyAttached, true);
  assert.equal(calls.filter(({ path }) => path.endsWith("/attachment")).length, 1);
});

test("refuses files that are not on the ticket or are too large", async (t) => {
  mockApis(t);
  await assert.rejects(copyAttachmentToBug({ bugId: "bug", ticketId: "t-refuse", fileId: "999" }), { status: 404 });
  await assert.rejects(copyAttachmentToBug({ bugId: "bug", ticketId: "t-refuse", fileId: "505" }), { status: 400 });
});

test("adds an Attachments section, embedding images and linking other files", () => {
  const files = [
    { title: "a.png", url: "https://x.test/a.png", isImage: true },
    { title: "b.pdf", url: "https://x.test/b.pdf", isImage: false }
  ];

  assert.equal(
    addToAttachmentsSection("### Describe the issue\nBroken", files),
    "### Describe the issue\nBroken\n\n### Attachments\n![a.png](https://x.test/a.png)\n\n[b.pdf](https://x.test/b.pdf)"
  );

  const existing = "### Attachments\n![a.png](https://x.test/a.png)\n### Later\ntext";
  assert.equal(
    addToAttachmentsSection(existing, files),
    "### Attachments\n![a.png](https://x.test/a.png)\n\n[b.pdf](https://x.test/b.pdf)\n### Later\ntext"
  );
  assert.equal(addToAttachmentsSection(existing, files.slice(0, 1)), existing);
});

test("records copied files in the description of new bugs and as a comment on existing ones", async (t) => {
  const { calls, task } = mockApis(t, {
    taskAttachments: [
      { id: "x1", title: "shot-hs202.png", extension: "png", url: "https://t350.test/shot-hs202.png" },
      { id: "x2", title: "unrelated.png", extension: "png", url: "https://t350.test/unrelated.png" }
    ]
  });

  assert.deepEqual(await recordAttachments({ bugId: "bug", attachmentIds: ["x1"], placement: "description" }), { recorded: 1 });
  assert.match(task.markdown_description, /### Attachments\n!\[shot-hs202\.png\]\(https:\/\/t350\.test\/shot-hs202\.png\)$/);
  assert.doesNotMatch(task.markdown_description, /unrelated/);

  await recordAttachments({ bugId: "bug", attachmentIds: ["x1"], placement: "description" });
  assert.equal(calls.filter(({ method }) => method === "PUT").length, 1);

  await recordAttachments({ bugId: "bug", attachmentIds: ["x1"], placement: "comment", ticketUrl: "https://app.test/ticket/1" });
  const comment = calls.find(({ path }) => path.endsWith("/comment")).body.comment_text;
  assert.equal(comment, "Attachments from HubSpot\nTicket: https://app.test/ticket/1\n\nshot-hs202.png: https://t350.test/shot-hs202.png");

  await assert.rejects(recordAttachments({ bugId: "bug", attachmentIds: ["x1"], placement: "elsewhere" }), { status: 400 });
});
