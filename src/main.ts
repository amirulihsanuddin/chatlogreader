import "reflect-metadata";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Module,
  Post,
  Query,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { existsSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ask, ready } from "./chat";
import { Filter, explore, overview, sources, metrics } from "./queries";

const indexFile = "data/logs.sqlite";
const importer = join(__dirname, "import.js");
if (!existsSync(indexFile))
  execFileSync(process.execPath, [importer], { stdio: "inherit" });
const open = () => new DatabaseSync(indexFile, { readOnly: true });
let db = open();
let catalog = sources(db);
let busy = false;
let failure = "";

@Controller("api")
class Dashboard {
  @Get("catalog") async catalog() {
    return { ...catalog, ai: await ready() };
  }
  @Get("summary") summary(@Query() filter: Filter) {
    return overview(db, filter);
  }
  @Get("events") events(@Query() filter: Filter) {
    return explore(db, filter);
  }
  @Get("metrics") metrics() {
    return metrics(db);
  }
  @Get("status") status() {
    return { app: "ChatLogReader", busy, failure };
  }

  @Post("refresh") refresh() {
    if (!busy) {
      busy = true;
      failure = "";
      execFile(process.execPath, [importer], (error, stdout, stderr) => {
        try {
          if (error) throw error;
          const next = open();
          const nextCatalog = sources(next);
          db = next;
          catalog = nextCatalog;
        } catch (e) {
          failure =
            "Import failed. Previous index retained. Check the server terminal.";
          console.error(stderr, e);
        } finally {
          busy = false;
        }
      });
    }
    return this.status();
  }

  @Post("chat") async chat(@Body() data: { filter: Filter; question: string }) {
    if (!data?.filter || typeof data.question !== "string")
      throw new BadRequestException();
    const services = catalog.options
      .filter((r) => r.scope === data.filter.scope)
      .map((r) => String(r.service));
    return ask(db, data.filter, data.question, services);
  }
}

@Module({ controllers: [Dashboard] })
class AppModule {}

async function start() {
  const port = Number(process.env.PORT || 4321);
  const url = "http://127.0.0.1:" + port;
  const status = await fetch(url + "/api/status", {
    signal: AbortSignal.timeout(1500),
    redirect: "error",
  })
    .then((response) => response.json())
    .catch(() => null);
  if (status?.app === "ChatLogReader") {
    console.log("ChatLogReader is already running at " + url);
    return;
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.use((req: any, res: any, next: () => void) => {
    if (
      !["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host) ||
      (req.method === "POST" &&
        req.headers.origin &&
        req.headers.origin !== "http://" + req.headers.host)
    )
      return res.sendStatus(403);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    next();
  });
  app.useStaticAssets(join(process.cwd(), "public"));
  app.useStaticAssets(join(process.cwd(), "node_modules/lucide/dist/umd"), {
    prefix: "/icons/",
  });
  app.useStaticAssets(
    join(process.cwd(), "node_modules/@fontsource-variable/inter/files"),
    { prefix: "/fonts/" },
  );
  try {
    await app.listen(port, "127.0.0.1");
    console.log("ChatLogReader at " + url);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    console.error(
      "Port " +
        port +
        " is busy. Choose another with PORT=" +
        (port + 1) +
        " npm start",
    );
    process.exitCode = 1;
  }
}
start();
