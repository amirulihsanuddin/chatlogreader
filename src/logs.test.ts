import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ask } from "./chat";
import { parseLine, localTime, clean } from "./parse";
import { overview } from "./queries";

test("server timestamps and ANSI levels are parsed as UTC", () => {
  const event = parseLine(
    clean("\x1b[32m[Nest] 1 - 12/30/2026, 12:33:15 AM ERROR [Test] fail"),
  )!;
  assert.equal(localTime(event.time), "2026-12-30 08:33:15.000");
  assert.equal(event.level, "ERROR");
});

test("one-second chat includes ordinary activity, respects scope and excludes upper bound", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("create table events(t,scope,service,component,issue,level,pod)");
  const start = Date.parse("2026-12-30T00:33:15Z");
  for (const [offset, scope, level] of [
    [0, "Server", "Other"],
    [999, "Server", "Other"],
    [1000, "Server", "Error"],
    [1, "SIT", "Error"],
  ] as const) {
    db.prepare("insert into events values(?,?,?,?,?,?,?)").run(
      start + offset,
      scope,
      "ticket",
      "Test",
      "",
      level,
      "",
    );
  }
  const range = {
    scope: "Server",
    from: "2026-12-30T00:00",
    to: "2026-12-31T00:00",
  };
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw Error("offline");
  };
  try {
    const reply = await ask(db, range, "What happened at 08:33:15?", [
      "ticket",
    ]);
    assert.match(reply.answer, /2 matching events/);
    const dashboard = overview(db, range);
    assert.equal(dashboard.services[0].errors, 1);
    assert.equal(dashboard.services[0].n, 3);
    assert.equal(dashboard.activity[0].active, 1);
    const empty = await ask(db, range, "How many errors at 08:33:15?", [
      "ticket",
    ]);
    assert.match(empty.answer, /No matching/);
  } finally {
    globalThis.fetch = original;
    db.close();
  }
});
