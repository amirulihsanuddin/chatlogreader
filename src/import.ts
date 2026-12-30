import { DatabaseSync } from "node:sqlite";
import {
  createReadStream,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { parse } from "csv-parse/sync";
import { clean, parseLine, severity, topic } from "./parse";

process.umask(0o077);
mkdirSync("data", { recursive: true });
const path = "data/build-" + process.pid + ".sqlite";
const db = new DatabaseSync(path);
db.exec(
  "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-64000;",
);
db.exec(
  "CREATE TABLE files(id INTEGER PRIMARY KEY, name TEXT, origin TEXT, size INTEGER, records INTEGER, skipped INTEGER);",
);
db.exec(
  "CREATE TABLE events(t INTEGER, scope TEXT, service TEXT, level TEXT, component TEXT, issue TEXT, file INTEGER, line INTEGER, pod TEXT);",
);
db.exec(
  "CREATE TABLE metrics(t INTEGER, service TEXT, measure TEXT, value REAL, unit TEXT, file INTEGER);",
);
const insert = db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)");
const metric = db.prepare("INSERT INTO metrics VALUES(?,?,?,?,?,?)");
const saveFile = db.prepare("INSERT INTO files VALUES(?,?,?,?,?,?)");
let id = 0,
  records = 0,
  skipped = 0;

function add(
  time: number,
  scope: string,
  service: string,
  rawLevel: string,
  component: string,
  body: string,
  row: number,
  pod = "",
) {
  if (!Number.isFinite(time)) throw new Error("Invalid time at record " + row);
  const level = severity(rawLevel);
  const issue = level === "Other" ? "" : topic(body, component);
  insert.run(time, scope, service, level, component, issue, id, row, pod);
  records++;
}

async function server(file: string) {
  const service = basename(file).replace(/[\d.]*\.log$/i, "");
  let number = 0;
  for await (const line of createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  })) {
    number++;
    const event = parseLine(clean(line));
    if (!event) {
      skipped++;
      continue;
    }
    add(
      event.time,
      "Server",
      service,
      event.level,
      event.component || "Application",
      event.body,
      number,
    );
  }
}

const seen = new Map<string, number>();
type Fields = Record<string, string>;
function grafana(
  fields: Fields,
  timestamp: string,
  line: string,
  index: number,
  inFile: Map<string, number>,
) {
  let envelope;
  if (line.startsWith("{")) {
    try {
      envelope = JSON.parse(line);
    } catch {
      /* plain message */
    }
  }
  const msg = clean(fields.log || envelope?.log || line);
  const pod =
    fields.kubernetes_pod_name || envelope?.kubernetes?.pod_name || "";
  const service =
    fields.kubernetes_labels_app || fields.service_name || "Unknown";
  const namespace =
    fields.kubernetes_namespace_name ||
    envelope?.kubernetes?.namespace_name ||
    "unknown";
  const scope =
    "Grafana · " + (fields.cluster || "unknown") + " / " + namespace;
  const key = createHash("sha256")
    .update(JSON.stringify([timestamp, scope, service, pod, msg]))
    .digest("hex");
  const occurrence = (inFile.get(key) || 0) + 1;
  inFile.set(key, occurrence);
  if (occurrence <= (seen.get(key) || 0)) {
    skipped++;
    return;
  }
  const event = parseLine(msg);
  const level =
    event?.level || (/^Error:/i.test(msg) ? "error" : fields.detected_level);
  add(
    Number(BigInt(timestamp) / 1000000n),
    scope,
    service,
    level || "unknown",
    event?.component || "Application",
    event?.body || msg,
    index,
    pod,
  );
}

function spill(file: string) {
  const inFile = new Map<string, number>();
  const input = readFileSync(file, "utf8");
  if (file.endsWith(".json")) {
    const rows = JSON.parse(input);
    rows.forEach((r: any, i: number) =>
      grafana(r.fields, r.timestamp, r.line, i + 1, inFile),
    );
  } else {
    const rows: Fields[] = parse(input, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    });
    rows.forEach((r, i) => {
      if (r.tsNs) return grafana(r, r.tsNs, r.Line, i + 2, inFile);
      if (r.createdAt) {
        const code = Number(r.http_response_status);
        add(
          Date.parse(r.createdAt.replace(" ", "T") + "+08:00"),
          "Audit",
          "audit-log",
          code >= 500 || r.error_summary
            ? "error"
            : code >= 400
              ? "warn"
              : "info",
          r.module_name || "Audit",
          "Audit HTTP " + (code || "unspecified"),
          i + 2,
        );
        return;
      }
      const column = Object.keys(r)[1];
      const value = parseFloat(r[column]);
      if (!Number.isFinite(value) || !r.Time) {
        skipped++;
        return;
      }
      const measure = file.includes("Memory")
        ? "Memory"
        : file.includes("CPU")
          ? "CPU"
          : "Restart counter";
      const unit =
        measure === "Memory" ? "MB" : measure === "CPU" ? "cores" : "restarts";
      const factor = /GB$/i.test(r[column])
        ? 1000
        : /kB$/i.test(r[column])
          ? 0.001
          : 1;
      metric.run(
        Date.parse(r.Time.replace(" ", "T") + "+08:00"),
        column.match(/container="([^"]+)"/)?.[1] || column,
        measure,
        value * factor,
        unit,
        id,
      );
      records++;
    });
  }
  for (const [key, count] of inFile)
    seen.set(key, Math.max(count, seen.get(key) || 0));
}

async function run() {
  for (const dir of ["server_logs", "logs"]) {
    const base = resolve("../..", dir);
    for (const name of readdirSync(base).sort()) {
      if (!name.match(dir === "server_logs" ? /\.log$/i : /\.(csv|json)$/i))
        continue;
      const file = join(base, name);
      const stat = statSync(file);
      id++;
      records = skipped = 0;
      db.exec("BEGIN");
      if (dir === "server_logs") await server(file);
      else spill(file);
      saveFile.run(id, name, dir, stat.size, records, skipped);
      db.exec("COMMIT");
    }
  }
  db.exec(
    "CREATE INDEX by_time ON events(scope,t); CREATE INDEX by_service ON events(scope,service,t);",
  );
  db.exec("CREATE INDEX by_issue ON events(scope,t) WHERE level != 'Other';");
  console.log(
    db
      .prepare(
        "SELECT scope, count(*) AS events, min(t) AS first, max(t) AS last FROM events GROUP BY scope",
      )
      .all(),
  );
  db.close();
  renameSync(path, "data/logs.sqlite");
}
run().catch((error) => {
  console.error("Import stopped at file", id, error.message);
  process.exitCode = 1;
});
