import type { Category, Direction, Owner, RetrySafety } from "./types.js";

export interface StatusInfo {
  code: string; direction: "inbound" | "outbound"; label: string; category: Category;
  retrySafety: RetrySafety; owner: Owner; action: string; retryReason: string;
}
const S = (code: string, direction: "inbound" | "outbound", label: string, category: Category,
  retrySafety: RetrySafety, owner: Owner, action: string, retryReason: string): StatusInfo =>
  ({ code, direction, label, category, retrySafety, owner, action, retryReason });

/**
 * IDoc status semantics (EDIDC-STATUS / EDIDS-STATUS).
 * Labels follow the standard SAP status texts as shown in WE02/WE05.
 * Retry-safety is a conservative triage default, not a reprocessing instruction:
 * this tool never reprocesses anything; a human decides in BD87/WE19 after fixing the cause.
 */
export const STATUS_TABLE: StatusInfo[] = [
  // ---- Inbound (DIRECT = 2) ----
  S("50", "inbound", "IDoc added", "ready", "SAFE-REPROCESS", "BASIS", "Transfer to application (BD87 / RBDAPP01 plan)", "Not yet passed to the application; no posting can exist."),
  S("51", "inbound", "Application document not posted", "application-error", "FIX-DATA-FIRST", "functional", "Fix the application/data error named in the status text, then reprocess", "Reprocessing unchanged data reproduces the same application error."),
  S("52", "inbound", "Application document not fully posted", "application-error", "UNKNOWN", "functional", "Check what already posted before any reprocessing", "Partial posting: blind reprocessing can duplicate the posted part."),
  S("53", "inbound", "Application document posted", "posted", "DO-NOT-REPROCESS", "functional", "None — already posted", "Reprocessing would post the document a second time."),
  S("54", "inbound", "Error during formal application check", "application-error", "FIX-DATA-FIRST", "functional", "Correct the formal check failure with the sender, then reprocess", "Data fails a formal application check."),
  S("56", "inbound", "IDoc with errors added", "ale-error", "FIX-CONFIG-FIRST", "receiver-config", "Fix partner profile / process code (WE20) or ALE customising, then reprocess", "Typically a missing/incorrect partner profile or process code."),
  S("60", "inbound", "Error during syntax check of IDoc (inbound)", "application-error", "FIX-DATA-FIRST", "sender-data", "Sender must correct segment structure/content and resend", "Syntax error in the received IDoc structure."),
  S("61", "inbound", "Processing despite syntax error (inbound)", "ready", "UNKNOWN", "functional", "Inspect the tolerated syntax error before deciding", "Processing continued despite a syntax error; outcome must be checked."),
  S("62", "inbound", "IDoc passed to application", "ready", "UNKNOWN", "functional", "Check application-side processing; do not reprocess while in flight", "Already handed to the application; reprocessing may duplicate."),
  S("63", "inbound", "Error passing IDoc to application", "ale-error", "FIX-CONFIG-FIRST", "receiver-config", "Check process code / function module assignment, then reprocess", "Handover to the application failed, usually process-code configuration."),
  S("64", "inbound", "IDoc ready to be transferred to application", "ready", "SAFE-REPROCESS", "BASIS", "Transfer to application (BD87 / RBDAPP01 plan)", "Waiting for transfer; nothing posted yet."),
  S("65", "inbound", "Error in ALE service", "ale-error", "FIX-CONFIG-FIRST", "BASIS", "Fix ALE distribution/model/port configuration, then reprocess", "ALE service error is configuration, not payload data."),
  S("66", "inbound", "IDoc is waiting for predecessor IDoc (serialization)", "collect", "DO-NOT-REPROCESS", "functional", "Post the predecessor IDoc first; this one follows in sequence", "Serialized processing: reprocessing out of order breaks the sequence."),
  S("68", "inbound", "Error - no further processing", "final", "DO-NOT-REPROCESS", "functional", "Final state. Create a corrected new IDoc via the sender if still needed", "SAP marks this IDoc as not further processable."),
  S("69", "inbound", "IDoc was edited", "edited", "DO-NOT-REPROCESS", "functional", "Edited copy: verify against its original (70) before any use", "Edited IDocs must not be blindly reprocessed alongside the original."),
  S("70", "inbound", "Original of an IDoc which was edited", "edited", "DO-NOT-REPROCESS", "functional", "Original of an edited pair: process the edited copy only, if at all", "Reprocessing the original duplicates the edited copy."),
  // ---- Outbound (DIRECT = 1) ----
  S("01", "outbound", "IDoc generated", "ready", "SAFE-REPROCESS", "BASIS", "Dispatch (BD87 / RSEOUT00 plan)", "Generated but not dispatched; nothing sent yet."),
  S("02", "outbound", "Error passing data to port", "port-error", "SAFE-REPROCESS", "BASIS", "Check port/RFC destination health, then re-dispatch", "Transient port/RFC failure is the common cause; verify port first."),
  S("03", "outbound", "Data passed to port OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — already handed to the port", "Re-dispatch would send the message again."),
  S("04", "outbound", "Error within control information of EDI subsystem", "port-error", "FIX-CONFIG-FIRST", "BASIS", "Fix EDI subsystem control information / port definition", "Control-information error is configuration."),
  S("05", "outbound", "Error during translation", "port-error", "FIX-CONFIG-FIRST", "receiver-config", "Fix EDI translation/mapping for this partner and message type", "Translation (mapping) failure will repeat until fixed."),
  S("06", "outbound", "Translation OK", "ready", "UNKNOWN", "BASIS", "Check EDI subsystem progress before re-dispatch", "Already translated; re-dispatch may duplicate."),
  S("07", "outbound", "Error during syntax check of IDoc (outbound)", "application-error", "FIX-DATA-FIRST", "functional", "Correct the outbound data/segment content, then re-dispatch", "Outbound syntax check failed on content."),
  S("08", "outbound", "Syntax check OK (outbound)", "ready", "UNKNOWN", "BASIS", "Check dispatch progress before re-dispatch", "In-flight state; outcome must be checked."),
  S("09", "outbound", "Error during interchange handling", "port-error", "FIX-CONFIG-FIRST", "BASIS", "Check interchange handling in the EDI subsystem", "Interchange handling error is subsystem configuration."),
  S("10", "outbound", "Interchange handling OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — interchange handled", "Already processed by the EDI subsystem."),
  S("11", "outbound", "Error during dispatch", "port-error", "SAFE-REPROCESS", "BASIS", "Check port/RFC destination health, then re-dispatch", "Dispatch failure is commonly transient; verify port first."),
  S("12", "outbound", "Dispatch OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — dispatched", "Re-dispatch would send the message again."),
  S("13", "outbound", "Retransmission OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — retransmitted", "Already sent."),
  S("14", "outbound", "Interchange acknowledgement expected", "collect", "DO-NOT-REPROCESS", "BASIS", "Wait for the interchange acknowledgement; chase partner if overdue", "Sent; acknowledgement outstanding."),
  S("15", "outbound", "Interchange acknowledgement not yet received", "collect", "DO-NOT-REPROCESS", "BASIS", "Wait/chase acknowledgement; do not resend blindly", "Sent; acknowledgement outstanding — resending duplicates."),
  S("16", "outbound", "Interchange acknowledgement received", "posted", "DO-NOT-REPROCESS", "BASIS", "None — acknowledged", "Complete."),
  S("17", "outbound", "Error during final processing", "final", "UNKNOWN", "BASIS", "Inspect final-processing error manually before any action", "Final processing failed; state at receiver is unclear."),
  S("18", "outbound", "Triggering EDI subsystem OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — EDI subsystem triggered", "Already handed over."),
  S("19", "outbound", "Data transfer to port OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — transferred to port", "Already sent to port."),
  S("20", "outbound", "Error triggering EDI subsystem", "port-error", "SAFE-REPROCESS", "BASIS", "Check EDI subsystem availability, then re-trigger", "Trigger failure is commonly transient."),
  S("21", "outbound", "Error in ALE service", "ale-error", "FIX-CONFIG-FIRST", "BASIS", "Fix ALE distribution model/port configuration, then re-dispatch", "ALE service error is configuration."),
  S("22", "outbound", "Dispatch OK, acknowledgement still expected", "collect", "DO-NOT-REPROCESS", "BASIS", "Wait for acknowledgement; chase partner if overdue", "Dispatched; acknowledgement outstanding."),
  S("23", "outbound", "Error during retransmission", "port-error", "UNKNOWN", "BASIS", "Verify whether the original reached the receiver before retransmitting", "Receiver state unclear; retransmission can duplicate."),
  S("24", "outbound", "Control information of EDI subsystem OK", "posted", "DO-NOT-REPROCESS", "BASIS", "None — control information accepted", "Already processed."),
  S("25", "outbound", "Processing despite syntax error (outbound)", "ready", "UNKNOWN", "functional", "Inspect the tolerated syntax error before deciding", "Processing continued despite a syntax error."),
  S("26", "outbound", "Error during syntax check of IDoc (outbound)", "application-error", "FIX-DATA-FIRST", "functional", "Correct outbound data/segment content, then re-dispatch", "Syntax check failed on content."),
  S("29", "outbound", "Error in ALE service", "ale-error", "FIX-CONFIG-FIRST", "BASIS", "Fix ALE distribution model / partner profile (WE20), then re-dispatch", "ALE/distribution error is configuration, not payload."),
  S("30", "outbound", "IDoc ready for dispatch (ALE)", "collect", "SAFE-REPROCESS", "BASIS", "Dispatch (BD87 / RSEOUT00 plan); check collect setting in WE20", "Waiting for dispatch; nothing sent yet."),
  S("32", "outbound", "IDoc was edited", "edited", "DO-NOT-REPROCESS", "functional", "Edited copy: verify against its original before any use", "Edited IDocs must not be blindly reprocessed."),
  S("33", "outbound", "Original of an IDoc which was edited", "edited", "DO-NOT-REPROCESS", "functional", "Original of an edited pair: use the edited copy only, if at all", "Reprocessing the original duplicates the edited copy."),
];

const byKey = new Map(STATUS_TABLE.map((s) => [`${s.direction}:${s.code}`, s]));

export function padStatus(raw: string): string {
  const v = (raw ?? "").trim();
  return /^\d{1,2}$/.test(v) ? v.padStart(2, "0") : v.toUpperCase();
}

/** Look up semantics. Unknown codes are flagged, never guessed. */
export function statusInfo(direction: Direction, code: string): StatusInfo | null {
  if (direction === "unknown") return null;
  return byKey.get(`${direction}:${code}`) ?? null;
}
export const OPEN_CATEGORIES: Category[] = ["ready", "collect", "application-error", "ale-error", "port-error"];
export const ERROR_CATEGORIES: Category[] = ["application-error", "ale-error", "port-error"];
export const DEFAULT_CRITICAL = ["ORDERS", "DESADV", "INVOIC", "DELVRY", "PAYEXT", "ORDRSP", "INVRPT", "SHPMNT", "CREMAS", "MATMAS"];
