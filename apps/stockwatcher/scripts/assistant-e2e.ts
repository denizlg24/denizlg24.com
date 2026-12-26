/**
 * Holds one real conversation with the assistant through a running app and the
 * real AI Gateway (about a dollar): a screen turned into a table, then a run of
 * "add a column" turns as people write them. No turn may lose a column, and no
 * turn may retype the table. Prints tokens and tools per turn.
 *
 *   DEMO_MODE=1 DEMO_AI=1 bunx next dev -p 3013
 *   bun scripts/assistant-e2e.ts [turns] [origin] [file]
 *
 * With a file the thread is saved there, and a later run continues it.
 */
import { randomUUID } from "node:crypto";
import { readUIMessageStream, type UIMessageChunk } from "ai";
import type { StockwatcherMessage } from "@/lib/ai/tools";

const [turnCount = "7", origin = "http://localhost:3013", file] =
  process.argv.slice(2);
const turns = [
  "which s&p 500 companies have net margin above 45%? show price, market cap, net margin, revenue growth",
  "add a row for PE and PEG",
  "add free cash flow and net debt / EV",
  "add analysts mean target price and the difference with current price in % ",
  "add stock based comp in dollars",
  "add change in operating margin over 5 years, and 2 year weekly beta vs SPY",
  "sort by PEG lowest first and tell me which are cheap for their growth",
  "remove the market cap column and add AVGO",
  "make a report of it",
].slice(0, Number(turnCount));

const failures: string[] = [];
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};

const jar = new Map<string, string>();
async function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("origin", origin);
  headers.set(
    "cookie",
    [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
  );
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers,
    redirect: "manual",
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(";");
    const at = pair.indexOf("=");
    jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return response;
}

const chunks = (body: ReadableStream<Uint8Array>) => {
  let rest = "";
  const decoder = new TextDecoder();
  return body.pipeThrough(
    new TransformStream<Uint8Array, UIMessageChunk>({
      transform(bytes, controller) {
        const lines = (rest + decoder.decode(bytes, { stream: true })).split(
          "\n",
        );
        rest = lines.pop() ?? "";
        for (const line of lines)
          if (line.startsWith("data: {"))
            controller.enqueue(JSON.parse(line.slice(6)));
      },
    }),
  );
};

await request("/auth/demo", { method: "POST" });
const saved: {
  id: string;
  messages: StockwatcherMessage[];
  columns: string[];
} =
  file && (await Bun.file(file).exists())
    ? await Bun.file(file).json()
    : { id: randomUUID(), messages: [], columns: [] };
const { id, messages } = saved;
let { columns } = saved;
const done = messages.filter((message) => message.role === "user").length;
for (const [index, text] of turns.entries()) {
  if (index < done) continue;
  console.log(`\n── ${index + 1}. ${text}`);
  const started = Date.now();
  messages.push({
    id: randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  });
  const response = await request("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id,
      messages,
      context: { timeZone: "Europe/Lisbon" },
    }),
  });
  if (!response.ok || !response.body)
    throw new Error(`${response.status} ${await response.text()}`);
  let answer: StockwatcherMessage | undefined;
  for await (const message of readUIMessageStream<StockwatcherMessage>({
    stream: chunks(response.body),
  }))
    answer = message;
  if (!answer) throw new Error("No answer.");
  messages.push(answer);
  const said = answer.parts
    .flatMap((part) => (part.type === "text" ? part.text : []))
    .join("\n");
  const calls = answer.parts.flatMap((part) =>
    part.type.startsWith("tool-") && "state" in part
      ? [
          `${part.type.slice(5)}${part.state === "output-error" ? " (error)" : ""}`,
        ]
      : [],
  );
  console.log(
    `${((Date.now() - started) / 1000).toFixed(0)}s · ${calls.join(", ") || "no tools"} · ${JSON.stringify(answer.metadata ?? {})}`,
  );
  console.log(said);
  const removing = /remove/.test(text);
  for (const part of answer.parts) {
    if (part.type !== "tool-createTable" && part.type !== "tool-updateTable")
      continue;
    if (part.state !== "output-available") continue;
    if ("error" in part.output) {
      console.log(`table error: ${part.output.error}`);
      continue;
    }
    const { table, warnings } = part.output;
    const now = table.columns.map((column) => column.key);
    const lost = columns.filter((key) => !now.includes(key));
    console.log(
      `table v${table.version}: ${table.rows.length} rows; ${now.join(", ")}`,
    );
    if (warnings.length) console.log(`warnings: ${warnings.join(" | ")}`);
    check(
      removing || !lost.length,
      `kept every column${lost.length ? `, lost ${lost.join(", ")}` : ""}`,
    );
    columns = now;
  }
  check(!/^\s*\|.*\|.*\|\s*$/m.test(said), "did not retype the table");
}
if (file)
  await Bun.write(file, JSON.stringify({ id, messages, columns }, null, 1));
console.log(
  failures.length
    ? `\n${failures.length} checks failed`
    : "\nAll checks passed",
);
process.exit(failures.length ? 1 : 0);
