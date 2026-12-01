/**
 * The backup product assembly: the ZIP engine over the resolved ports, the programmatic facade and
 * the settings card.
 *
 * The old wiring did all three in one IIFE and published `window.backupSvc` / `window.backupCard`
 * at the end. The split keeps the same two globals and the same lazy ZIP loading: `ensureGlobal`
 * fetches `/shared/lib/zip-read.js` or `zip-write.js` only when an export or import actually needs
 * them, so a user who never opens the card pays nothing at boot.
 * @module services/data/backup/product
 */
import { createBackupService } from "../backup";
import type { BackupApi, BackupZipReadPort, BackupZipWritePort } from "../backup";
import { createBackupCard } from "./card";
import type { BackupCard } from "./card";
import type { BackupDeps } from "./deps";
import { createBackupFacade } from "./facade";
import type { BackupFacade } from "./facade";

/** The frozen `window.backupSvc` shape. */
export interface BackupSvc {
  v: 1;
  exportAll: BackupFacade["exportAll"];
  importAll: BackupFacade["importAll"];
  snapshot: BackupFacade["snapshot"];
}

/** What the wiring adapter publishes. */
export interface BackupProduct {
  readonly svc: BackupSvc;
  readonly card: BackupCard;
}

/** A record value; used to narrow the two lazily-loaded ZIP globals. */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `/shared/lib/zip-read.js` publishes `{ readZip }`. */
function isZipReader(value: unknown): value is BackupZipReadPort {
  return isRecordValue(value) && typeof value["readZip"] === "function";
}

/** `/shared/lib/zip-write.js` publishes `{ writeZip }`. */
function isZipWriter(value: unknown): value is BackupZipWritePort {
  return isRecordValue(value) && typeof value["writeZip"] === "function";
}

/**
 * Build the backup product over one dependency object.
 * @param deps - platform and service ports resolved by the adapter.
 * @returns The frozen facade and the settings card.
 */
export function createBackupProduct(deps: BackupDeps): BackupProduct {
  function zipRead(): Promise<BackupZipReadPort> {
    return deps.ensureGlobal("ZipRead", "/shared/lib/zip-read.js").then(function (reader) {
      if (!isZipReader(reader)) throw new Error("ZIP 读取器未就绪");
      return reader;
    });
  }

  function zipWrite(): Promise<BackupZipWritePort> {
    return deps.ensureGlobal("ZipWrite", "/shared/lib/zip-write.js").then(function (writer) {
      if (!isZipWriter(writer)) throw new Error("ZIP 写入器未就绪");
      return writer;
    });
  }

  const service: BackupApi = createBackupService({
    db: deps.db,
    zipRead: zipRead,
    zipWrite: zipWrite,
    sessionEvents: deps.sessionEvents,
    alert: function (message: string, level?: string) {
      deps.toast(message, level === "error" ? "err" : "warn");
    },
    now: deps.now,
  });

  const facade: BackupFacade = createBackupFacade(service, deps);
  const card: BackupCard = createBackupCard(deps, facade);
  return {
    svc: { v: 1, exportAll: facade.exportAll, importAll: facade.importAll, snapshot: facade.snapshot },
    card: card,
  };
}
