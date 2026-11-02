import { config } from "./config.js";
import { createTask, getListTasks, getTaskOrNull } from "./clickup.js";
import { getBugLists } from "./bugLists.js";
import { addBugToCache } from "./bugCache.js";
import { CUSTOM_FIELD_IDS } from "./bugTemplate.js";
import { HttpError } from "./httpError.js";

const pendingCopies = new Map();
const SOURCE_LINE = /^Original bug: (?:\[[^\]\n]+\]\()?https:\/\/app\.clickup\.com\/t\/([a-zA-Z0-9_-]+)\)?[ \t]*$/m;

function descriptionOf(task) {
  return task.markdown_description || task.description || task.text_content || "";
}

function originalBugId(task) {
  for (const description of [task.description, task.text_content, task.markdown_description]) {
    const id = description?.match(SOURCE_LINE)?.[1];
    if (id) return id;
  }

  return task.id;
}

export function buildQuarterCopy(source, lists) {
  const description = descriptionOf(source).trim();
  const sourceLine = `Original bug: https://app.clickup.com/t/${originalBugId(source)}`;
  const allowedTags = new Set([...config.clickupBugTags, ...lists.tags].map((tag) => tag.toLowerCase()));
  const tags = (source.tags ?? []).map((tag) => tag.name.toLowerCase()).filter((tag) => allowedTags.has(tag));
  const copiedFields = new Set(Object.values(CUSTOM_FIELD_IDS));

  return {
    name: source.name,
    markdown_content: SOURCE_LINE.test(description) ? description : `${description}\n\n${sourceLine}`.trim(),
    priority: source.priority ? Number(source.priority.id) : null,
    tags: [...new Set([...config.clickupBugTags, ...tags])],
    custom_fields: (source.custom_fields ?? [])
      .filter((field) => copiedFields.has(field.id) && typeof field.value === "string" && field.value)
      .map(({ id, value }) => ({ id, value }))
  };
}

export async function ensureCurrentQuarterBug(bug) {
  const lists = await getBugLists();
  const source = await getTaskOrNull(bug.id, { includeMarkdown: true });

  if (!source) throw new HttpError(404, "That bug no longer exists in ClickUp.");
  if (String(source.list?.id) === lists.current.id) return addBugToCache(source);

  const originalId = originalBugId(source);
  const key = `${lists.current.id}:${originalId}`;

  if (pendingCopies.has(key)) return pendingCopies.get(key);

  const pending = (async () => {
    const tasks = await getListTasks(lists.current.id, { includeClosed: true, includeMarkdown: true });
    const existing = tasks.find((task) => String(task.list?.id) === lists.current.id && originalBugId(task) === originalId);

    if (existing) return addBugToCache(existing);

    const copy = await createTask(lists.current.id, buildQuarterCopy(source, lists));
    return addBugToCache(copy);
  })();

  pendingCopies.set(key, pending);

  try {
    return await pending;
  } finally {
    pendingCopies.delete(key);
  }
}
