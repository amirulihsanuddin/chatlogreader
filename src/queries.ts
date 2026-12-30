import { BadRequestException } from "@nestjs/common";
import { DatabaseSync } from "node:sqlite";
import { localTime } from "./parse";

export type Filter = {
  scope: string;
  from: string;
  to: string;
  service?: string;
  level?: string;
  search?: string;
  page?: string;
};
export function windowFor(filter: Filter) {
  const start = Date.parse(filter.from + "+08:00");
  const end = Date.parse(filter.to + "+08:00");
  if (
    !filter.scope ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start >= end
  )
    throw new BadRequestException(
      "Choose a valid start and end in Malaysia time.",
    );
  let where = "scope=? AND t>=? AND t<?";
  const args: (number | string)[] = [filter.scope, start, end];
  if (filter.service) {
    where += " AND service=?";
    args.push(filter.service);
  }
  if (filter.level === "Issues") where += " AND level!='Other'";
  else if (filter.level) {
    where += " AND level=?";
    args.push(filter.level);
  }
  if (filter.search) {
    where +=
      " AND (instr(lower(issue),?) OR instr(lower(component),?) OR instr(lower(service),?) OR instr(lower(pod),?))";
    args.push(...Array(4).fill(filter.search.toLowerCase()));
  }
  return { start, end, where, args };
}

export function sources(db: DatabaseSync) {
  const options = db
    .prepare(
      `SELECT scope,service,min(t) first,max(t) last,count(*) n FROM events
    GROUP BY scope,service ORDER BY scope='Server' DESC, scope, service`,
    )
    .all();
  const files = db
    .prepare("SELECT * FROM files ORDER BY origin DESC,name")
    .all();
  return { options, files };
}

export function overview(db: DatabaseSync, filter: Filter) {
  const { where, args, start, end } = windowFor(filter);
  const width =
    [
      1000, 5000, 15000, 60000, 300000, 600000, 1800000, 3600000, 21600000,
      86400000,
    ].find((size) => (end - start) / size <= 96) ||
    Math.ceil((end - start) / 96);
  const activity = db
    .prepare(
      `SELECT cast((t-?)/? as integer) bucket, count(*) n,count(distinct service) active,
    sum(level='Error') errors, sum(level='Warning') warnings
    FROM events WHERE ${where} GROUP BY bucket ORDER BY bucket`,
    )
    .all(start, width, ...args);
  const services = db
    .prepare(
      `SELECT service, count(*) n,max(t) last, sum(level='Error') errors, sum(level='Warning') warnings
    FROM events WHERE ${where} GROUP BY service ORDER BY errors DESC,warnings DESC,n DESC`,
    )
    .all(...args);
  const issues = patterns(db, filter, 12);
  return { activity, services, issues, width, start, end };
}

export function patterns(db: DatabaseSync, filter: Filter, limit: number) {
  const { where, args } = windowFor(filter);
  return db
    .prepare(
      `SELECT service,level,component,issue,count(*) n,min(t) first,max(t) last,
    count(distinct cast(t/60000 as integer)) minutes FROM events
    WHERE level != 'Other' AND ${where} GROUP BY service,level,component,issue
    HAVING count(*)>1 ORDER BY n DESC, last DESC LIMIT ?`,
    )
    .all(...args, limit);
}

export function explore(db: DatabaseSync, filter: Filter) {
  const { where, args } = windowFor(filter);
  const page = Math.max(0, Math.floor(Number(filter.page) || 0));
  const rows = db
    .prepare(
      `SELECT t,service,component,level,issue,line,pod,files.name source FROM events
    JOIN files ON files.id=events.file WHERE ${where} ORDER BY t DESC LIMIT 51 OFFSET ?`,
    )
    .all(...args, page * 50);
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
}

export function metrics(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT service, measure, unit, t, value FROM metrics ORDER BY service,measure,t",
    )
    .all();
}

export const fmt = (ms: unknown) => localTime(Number(ms)).slice(0, 19);
