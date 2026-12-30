# Export recipes

## SE16/SE16N (recommended)

1. EDIDC: selection by `CREDAT` (your window), optionally `MESTYP`/`STATUS`.
   Field list: DOCNUM, DIRECT, STATUS, MESTYP, IDOCTP, SNDPRN, RCVPRN,
   SNDPOR, RCVPOR, CREDAT, CRETIM. Export as spreadsheet/CSV.
2. EDIDS: same DOCNUM range (or `LOGDAT` window). Fields: DOCNUM, STATUS,
   STATXT, STACOD, LOGDAT, LOGTIM, UNAME.
3. Optional WE20 summary: partner, message type, direction, process code,
   immediate vs collect. A hand-maintained CSV for your top partners is enough.

## WE02/WE05 list export

Export the list with the EDIDC names above or map the headers as shown below.
Without EDIDS status texts the verdict is INCOMPLETE (degraded).

### Renamed columns

Put an optional `column-mapping.csv` next to the exports. For example, a control
file headed `Number;Direction;Code;MESTYP` and a history file headed
`Number;STATUS;Code` can use different meanings for `Code`.

```csv
table,source,target
EDIDC,Number,DOCNUM
EDIDC,Code,STATUS
EDIDS,Number,DOCNUM
EDIDS,Code,STACOD
```

Use the exact source header after trimming spaces. Quote a header containing a
comma. The target is the SAP field. Headers left out of the map keep their
existing names and aliases, including `Direction` for `DIRECT`.

With a map, EDIDC needs `DOCNUM`, `DIRECT`, `STATUS` and `MESTYP`. If supplied,
EDIDS needs `DOCNUM` and `STATUS`. A missing source, duplicate mapped header or
missing required column stops the CLI with exit code 64 before reports are
written. Each export folder, including `--previous`, uses its own map. The
report includes the map's row count and SHA-256 alongside the original files.

## Reference column for duplicate detection

Add `EXTERNAL_REFERENCE` (partner PO/delivery/invoice number) from your mapping
table or an enhancement if available. `REFEXT`, `REFERENCE`, `REFINT`,
`REFGRP`, `REFMES` are also recognised, in that priority order.
