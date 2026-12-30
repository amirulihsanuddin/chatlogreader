export const MYT = 8 * 3600000;
export const localTime = (ms: number) =>
  new Date(ms + MYT).toISOString().slice(0, 23).replace("T", " ");
export const clean = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").trim();
const nest =
  /^\[Nest\]\s+\d+\s+-\s+(\d+)\/(\d+)\/(\d{4}),\s+(\d+):(\d+):(\d+) ([AP]M)\s+(\w+)\s+(?:\[([\w. -]+)\]\s*)?(.*)/s;
const alternate =
  /^(\d+)-(\d+)-(\d{4}) (\d+):(\d+):(\d+) \[(\w+)\]:\s*(?:\[([\w. -]+)\]\s*)?(.*)/s;

export function parseLine(line: string) {
  const match = nest.exec(line);
  if (match) {
    const [, month, day, year, h, m, s, period, level, component, body] = match;
    const hour = (Number(h) % 12) + (period === "PM" ? 12 : 0);
    return {
      time: Date.UTC(+year, +month - 1, +day, hour, +m, +s),
      level,
      component,
      body,
    };
  }
  const other = alternate.exec(line);
  if (other) {
    const [, day, month, year, h, m, s, level, component, body] = other;
    return {
      time: Date.UTC(+year, +month - 1, +day, +h, +m, +s),
      level,
      component,
      body,
    };
  }
}

export function severity(level: string) {
  if (/^(error|fatal|critical)$/i.test(level)) return "Error";
  if (/^warn(ing)?$/i.test(level)) return "Warning";
  return "Other";
}

// Use short message templates for grouping. Never index entire request/response bodies.
export function topic(body: string, component: string) {
  let text = body
    .slice(0, 350)
    .replace(/^\[([^\]]+)\]\[nttID:[^\]]+\]\[([^\]]+)\]/i, "$1 · $2 ·")
    .replace(/(?:\{|\s+—\s+|\s+\|\s+|https?:\/\/).*$/s, "")
    .replace(
      /\b(?:authorization|password|token|api[-_]?key|bearer|email|staffId)\b.*/i,
      "[redacted]",
    )
    .replace(/\S+@\S+|[\w-]{24,}|\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "…")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "…")
    .replace(/\b\d{4,}\b|\b\w*\d{5,}\w*\b/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || /^Object\s*\(?\d*\)?\s*:?$/i.test(text))
    text = component + " · structured event";
  return text.slice(0, 112);
}
