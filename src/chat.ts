import { BadRequestException } from "@nestjs/common";
import { DatabaseSync } from "node:sqlite";
import { Filter, fmt, windowFor, patterns } from "./queries";
const intents = [
  "recurring",
  "peak",
  "services",
  "latest",
  "count",
  "search",
  "metrics",
] as const;
type Intent = (typeof intents)[number];
const model = "qwen3:4b";
const local = "http://127.0.0.1:11434/api/";

export async function ready() {
  try {
    const response = await fetch(local + "tags", {
      signal: AbortSignal.timeout(1200),
    });
    const data = (await response.json()) as { models: { name: string }[] };
    return data.models.some((item) => item.name === model);
  } catch {
    return false;
  }
}

async function interpret(question: string, services: string[]) {
  const format = {
    type: "object",
    properties: {
      intent: { type: "string", enum: intents },
      service: { type: "string", enum: ["", ...services] },
      level: { type: "string", enum: ["", "Error", "Warning"] },
      search: { type: "string" },
    },
    required: ["intent", "service", "level", "search"],
    additionalProperties: false,
  };
  const response = await fetch(local + "chat", {
    method: "POST",
    signal: AbortSignal.timeout(45000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format,
      options: { temperature: 0 },
      messages: [
        {
          role: "system",
          content:
            "Plan a log search. Pick an intent. Only set service or level if explicitly requested. For search use a single literal substring from the question, such as a component, error code or timeout. Otherwise use empty string. For general investigation use recurring. For which service use services. For when or spikes use peak. Time range is handled separately.",
        },
        { role: "user", content: question },
      ],
    }),
  });
  const data = (await response.json()) as { message: { content: string } };
  const plan = JSON.parse(data.message.content);
  if (
    !intents.includes(plan.intent) ||
    !["", ...services].includes(plan.service) ||
    !["", "Error", "Warning"].includes(plan.level) ||
    typeof plan.search !== "string"
  )
    throw Error("Invalid plan");
  return plan as {
    intent: Intent;
    service: string;
    level: string;
    search: string;
  };
}

function localIntent(q: string): Intent | undefined {
  if (/memory|cpu|restart|metric/.test(q)) return "metrics";
  if (/peak|busiest|spike|when (did|were)|highest minute/.test(q))
    return "peak";
  if (
    /which service|by service|most (errors|warnings)|top service|noisiest/.test(
      q,
    )
  )
    return "services";
  if (/latest|last seen|recent|currently|right now/.test(q)) return "latest";
  if (/how many|count|total/.test(q)) return "count";
  if (
    /recur|repeat|frequen|common|overview|summar|pattern|top issue|going wrong/.test(
      q,
    )
  )
    return "recurring";
  if (/find|search|show|error|warn|fail|what happened|logs/.test(q))
    return "search";
}

export async function ask(
  db: DatabaseSync,
  original: Filter,
  question: string,
  services: string[],
) {
  if (!question?.trim() || question.length > 800)
    throw new BadRequestException("Enter a question up to 800 characters.");
  const q = question.toLowerCase();
  const filter = { ...original, page: "0", search: "", level: "" };
  const { start, end } = windowFor(filter);
  const quoted = question.match(/["“]([^"”]+)["”]/)?.[1];
  const term =
    quoted ||
    q.match(
      /\b(?:ehostunreach|etimedout|econnreset|econnrefused|timeout|deadlock|unauthorized|[45]\d\d|tmforce|ppoe|cron|redis|database)\b/,
    )?.[0];
  let intent = localIntent(q);
  let engine = "Local query";
  const service =
    services.find((name) => q.includes(name.toLowerCase())) ||
    services.find((name) => {
      const alias = name.replace(/^mvp\d+-/, "").replace(/-service$/, "");
      return alias.length >= 3 && q.split(/[^a-z0-9-]/).includes(alias);
    });
  if (service && (!filter.service || filter.service === service))
    filter.service = service;
  else if (service)
    return {
      answer:
        "Select " + service + " or All services in the dashboard filter first.",
      engine,
    };
  if (await ready()) {
    try {
      const plan = await interpret(
        question,
        filter.service ? [filter.service] : services,
      );
      intent = intent || plan.intent;
      filter.service ||= plan.service;
      filter.level = plan.level;
      if (plan.search && q.includes(plan.search.toLowerCase()))
        filter.search = plan.search;
      engine = "Qwen3 4B · local query";
    } catch {
      engine = "Local query · model unavailable";
    }
  }
  if (term) filter.search = term;
  const requestedDay = q.match(/\d{4}-\d\d-\d\d/)?.[0];
  if (
    !requestedDay &&
    /\b(yesterday|today|last (?:week|month|hour|day|\d+ (?:minutes?|hours?|days?)))\b/.test(
      q,
    )
  )
    return {
      answer:
        "Set the time range in the dashboard to the period you want. This dataset is a historical snapshot.",
      engine,
    };
  if (/error|fail/.test(q) && !/warn/.test(q)) filter.level = "Error";
  if (/warn/.test(q) && !/error|fail/.test(q)) filter.level = "Warning";
  if (/warn/.test(q) && /error|fail/.test(q)) filter.level = "";
  const times = [
    ...q.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/g),
  ];
  if (
    times.length > 2 ||
    (times.length === 2 && /compare|versus|\bvs\b/.test(q))
  )
    return {
      answer:
        "Choose one time range per question. Enter times as HH:MM:SS in MYT.",
      engine,
    };
  if (times.length) {
    const day = q.match(/\d{4}-\d\d-\d\d/)?.[0] || filter.from.slice(0, 10);
    if (!q.includes(day) && day !== fmt(end - 1).slice(0, 10))
      return {
        answer:
          "Include a date such as 2026-12-30 with the time, or select a single day.",
        engine,
      };
    const toMs = (m: RegExpMatchArray) => {
      const period = q
        .slice((m.index ?? 0) + m[0].length)
        .match(/^\s*(am|pm)\b/)?.[1];
      const hour = period
        ? (Number(m[1]) % 12) + (period === "pm" ? 12 : 0)
        : Number(m[1]);
      return Date.parse(
        day +
          "T" +
          String(hour).padStart(2, "0") +
          ":" +
          m[2] +
          ":" +
          (m[3] || "00") +
          "+08:00",
      );
    };
    const a = toMs(times[0]),
      b = times[1] ? toMs(times[1]) : a + (times[0][3] ? 1000 : 60000);
    if (a < start || b > end || b <= a)
      return {
        answer:
          "That time is outside the selected range. Adjust the date and time filters in MYT.",
        engine,
      };
    filter.from = fmt(a).replace(" ", "T");
    filter.to = fmt(b).replace(" ", "T");
  }
  if (requestedDay && !times.length) {
    const midnight = Date.parse(requestedDay + "T00:00:00+08:00");
    const startOfDay = Math.max(midnight, start);
    const endOfDay = Math.min(midnight + 86400000, end);
    if (!Number.isFinite(midnight) || startOfDay >= endOfDay)
      return {
        answer:
          "That date is outside the selected range. Adjust the time filter in MYT.",
        engine,
      };
    filter.from = fmt(startOfDay).replace(" ", "T");
    filter.to = fmt(endOfDay).replace(" ", "T");
  }
  if (intent === "metrics") {
    const rows = db
      .prepare(
        "SELECT service,measure,unit,min(t) first,max(t) last,max(value) peak FROM metrics GROUP BY service,measure",
      )
      .all();
    return {
      engine,
      answer:
        "Separate metric exports, full available ranges (MYT)\n" +
        rows
          .map(
            (r) =>
              r.service +
              " · " +
              r.measure +
              " peak " +
              r.peak +
              " " +
              r.unit +
              " · " +
              fmt(r.first) +
              " to " +
              fmt(r.last),
          )
          .join("\n"),
    };
  }
  if (!intent && !filter.search && !service)
    return {
      engine,
      answer:
        "Try asking about recurring issues, peak minutes, latest errors or counts by service. Put an exact search term in double quotes.",
    };
  const range = windowFor(filter);
  const generalEvents =
    /what happened|all (logs|events)|(?:total|many|show|count) (?:of )?(?:log lines|logs|events)/.test(
      q,
    );
  const issueOnly = !filter.level && !filter.search && !generalEvents;
  const where = range.where + (issueOnly ? " AND level!='Other'" : "");
  const { args } = range;
  const scope = [
    filter.scope,
    filter.service,
    filter.level || (issueOnly ? "Errors and warnings" : "All levels"),
    filter.search,
    fmt(range.start) + " – " + fmt(range.end) + " MYT",
  ]
    .filter(Boolean)
    .join(" · ");
  const results = db
    .prepare(
      "SELECT count(*) n, min(t) first, max(t) last FROM events WHERE " + where,
    )
    .get(...args)!;
  const count = Number(results.n).toLocaleString("en-US");
  if (!results.n)
    return {
      engine,
      scope,
      answer: "No matching events in the imported data for this selection.",
    };
  let answer =
    count +
    " matching events. First seen " +
    fmt(results.first) +
    ", last seen " +
    fmt(results.last) +
    " MYT.";
  if (intent === "recurring") {
    const rows = patterns(db, filter, 6);
    answer = rows.length
      ? "Most frequent recurring errors and warnings\n" +
        rows
          .map(
            (r) =>
              Number(r.n).toLocaleString("en-US") +
              " × " +
              r.issue +
              " · " +
              r.service +
              " · " +
              r.minutes +
              " active minutes · last " +
              fmt(r.last),
          )
          .join("\n")
      : "No error or warning pattern appeared more than once in this selection.";
  } else if (intent === "services" || intent === "peak") {
    const group =
      intent === "services" ? "service" : "cast(t/60000 as integer)*60000";
    const rows = db
      .prepare(
        "SELECT " +
          group +
          " label,count(*) n FROM events WHERE " +
          where +
          " GROUP BY label ORDER BY n DESC,label LIMIT 6",
      )
      .all(...args);
    answer =
      (intent === "services" ? "Services" : "Minutes (MYT)") +
      " with the most matching events\n" +
      rows
        .map(
          (r) =>
            (intent === "services" ? r.label : fmt(r.label)) +
            " · " +
            Number(r.n).toLocaleString("en-US"),
        )
        .join("\n");
  } else if (intent !== "count") {
    const rows = db
      .prepare(
        "SELECT t, service,issue,component FROM events WHERE " +
          where +
          " ORDER BY t DESC LIMIT 5",
      )
      .all(...args);
    answer +=
      "\n" +
      rows
        .map(
          (r) =>
            fmt(r.t) + " · " + r.service + " · " + (r.issue || r.component),
        )
        .join("\n");
  }
  if (/why|root cause|cause of/.test(q))
    answer += "\nThese records show symptoms. They do not establish the cause.";
  return {
    answer,
    scope,
    engine,
    filter: { ...filter, level: issueOnly ? "Issues" : filter.level },
  };
}
