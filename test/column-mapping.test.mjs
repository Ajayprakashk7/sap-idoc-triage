import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadDataset } from "../dist/index.js";

function exportsDir(t, mapping) {
  const dir = mkdtempSync(join(tmpdir(), "idoc-columns-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "column-mapping.csv"), "table,source,target\n" + mapping);
  return dir;
}

test("maps control and history headers separately without editing the exports", (t) => {
  const dir = exportsDir(t, [
    'EDIDC,"Doc, no.",DOCNUM',
    "EDIDC,Code,STATUS",
    "EDIDS,Number,DOCNUM",
    "EDIDS,Code,STACOD",
  ].join("\n"));
  const control = "Doc, no.;Code;Direction;MESTYP;CREDAT\n00042;51;2;ORDERS;20261230\n";
  writeFileSync(join(dir, "edidc.csv"), control);
  writeFileSync(join(dir, "edids.csv"), "Number,STATUS,Code,STATXT\n00042,51,X07,Missing item\n");

  const ds = loadDataset(dir);
  assert.equal(ds.idocs[0].docnum, "00042");
  assert.equal(ds.idocs[0].direction, "inbound");
  assert.equal(ds.idocs[0].status, "51");
  assert.equal(ds.statuses[0].docnum, ds.idocs[0].docnum);
  assert.equal(ds.statuses[0].stacod, "X07");
  assert.equal(ds.statuses[0].text, "Missing item");
  assert.equal(ds.files.find((f) => f.name === "column-mapping.csv").rows, 4);
  assert.equal(readFileSync(join(dir, "edidc.csv"), "utf8"), control);
});

test("an unmapped required header stops the CLI before writing reports", (t) => {
  const dir = exportsDir(t, "EDIDC,Code,STATUS\n");
  writeFileSync(join(dir, "edidc.csv"), "Number,Code,DIRECT,MESTYP\n00042,51,2,ORDERS\n");

  const result = spawnSync(process.execPath, ["dist/cli.js", "analyze", dir, "--out", dir], { encoding: "utf8" });
  assert.equal(result.status, 64);
  assert.match(result.stderr, /EDIDC.*required.*DOCNUM/);
  assert.equal(existsSync(join(dir, "idoc-triage-report.json")), false);
});

test("rejects a mapped column that would overwrite a native header", (t) => {
  const dir = exportsDir(t, "EDIDC,Code,STATUS\n");
  writeFileSync(join(dir, "edidc.csv"), "DOCNUM,Code,Status,DIRECT,MESTYP\n00042,51,53,2,ORDERS\n");
  assert.throws(() => loadDataset(dir), /EDIDC.*duplicate.*STATUS/i);
});
