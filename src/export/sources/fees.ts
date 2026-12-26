import { NewerRecordError } from "../../../vendor/checkout-node/src/nostr/record.js";

import { AssistantError } from "../../protocol/errors.js";
import type { ReadKeys } from "../grant.js";
import {
  isObject,
  isText,
  isUnixSeconds,
  MAX_ID_LENGTH,
  recordsOf,
  SATS,
  type RelayEvents
} from "./sends.js";

/*
 * sattle.me's fees on the payments the merchant's wallet received (SPEC.md §20, The sattle.me
 * fees), as the merchant's app publishes them once decided (its src/lib/wallet-fees/record.ts),
 * under the keys of its sendings: read, never worked out here.
 */

const FEE_TYPE = "wallet-fee";
const PARTS = ["kept", "released"] as const;

type Fee = {
  payment: string;
  at: number;
  /** Of the share kept in bitcoin, or of the share to convert that was kept in bitcoin after all. */
  part: (typeof PARTS)[number];
  feeSats: string;
  reference: string;
};

function feeOf(value: unknown): Fee | null {
  if (!isObject(value)) return null;
  if (typeof value.version === "number" && value.version > 1) throw new NewerRecordError();
  if (
    value.version !== 1 ||
    !isText(value.payment, MAX_ID_LENGTH) ||
    !isUnixSeconds(value.at) ||
    !(PARTS as readonly unknown[]).includes(value.part) ||
    typeof value.feeSats !== "string" ||
    !SATS.test(value.feeSats) ||
    !isText(value.reference, MAX_ID_LENGTH)
  ) {
    return null;
  }
  return {
    payment: value.payment,
    at: value.at,
    part: value.part as Fee["part"],
    feeSats: value.feeSats,
    reference: value.reference
  };
}

/**
 * The fees published among `events` (readWalletEvents), in sats, both parts added up, by the
 * payment's reference (its payment hash, else its transaction). The events go 24 hours further than
 * the export's range: the wallet may date a payment otherwise than the line it pays. Throws `newer`
 * for a record of a newer format.
 */
export function feesOf(events: RelayEvents, keys: ReadKeys): Map<string, bigint> {
  const { records, newer } = recordsOf(
    events,
    keys,
    FEE_TYPE,
    feeOf,
    ({ part, payment }) => `${FEE_TYPE}/${part}/${payment}`
  );
  if (newer) throw new AssistantError("newer", "A payment's fee is of a newer format");
  const fees = new Map<string, bigint>();
  for (const { reference, feeSats } of records.values()) {
    fees.set(reference, (fees.get(reference) ?? 0n) + BigInt(feeSats));
  }
  return fees;
}
