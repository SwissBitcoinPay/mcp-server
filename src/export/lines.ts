import { currencyDigits } from "./format.js";

/*
 * The lines of the export (SPEC.md §20) and their values in a currency, as the merchant's app makes
 * them from its rows (src/features/wallet/export/rows.ts of the app): what a line is (a sale paid,
 * a transfer received or sent), its sats signed, its fees, and its value: the sale's own amount,
 * else its sats at the price of bitcoin recorded at its payment, rounded to the nearest minor
 * unit, and the price it was valued at as the files write it (ShownRate). Amounts are integers to the
 * end; a rate is a price, never an amount.
 */

const SATS_PER_BTC = 100_000_000n;

/** A payment of a line, as the merchant's wallet lists it (what the export reads of it). */
export type LinePayment = {
  /** The wallet's id of the payment, or the line's own for a payment the wallet does not name. */
  id: string;
  direction: "receive" | "send";
  status: "completed" | "pending" | "failed";
  /** Sats, a decimal string. */
  amountSats: string;
  /** Sats, a decimal string. */
  feeSats: string;
  /** Unix seconds. */
  timestamp: number;
  network: "lightning" | "bitcoin" | "spark" | "unknown";
  paymentHash: string | null;
  txId: string | null;
  lightningAddress: string | null;
  description: string | null;
};

export type LineFiat = { minor: number; digits: number; currency: string };

/** A line of the export: what the app's row holds that the export reads (vectors/app/export.json). */
export type Line = {
  /** Stable: orders two lines of one second. */
  id: string;
  source: "pos" | "link" | "integration" | "receive" | "send";
  /** Unix seconds: when it was paid. */
  at: number;
  note: string;
  invoice: { number: string; recipient: string } | null;
  /** « Par »: « Vous », a seat's name, or nobody. */
  by: { kind: "you" } | { kind: "seat"; name: string } | null;
  /** The newest first. */
  payments: LinePayment[];
  /** What moved, in sats (received, or sent without fees), unsigned: a decimal string. */
  sats: string;
  /** The sale's own amount; null for a transfer. */
  fiat: LineFiat | null;
  /** The price of bitcoin recorded at its payment; null when none. */
  rate: { currency: string; rate: number } | null;
  /** A row of the history copied from the v2 account (no payment of the wallet). */
  imported: boolean;
  /** The owner's acceptance of a sale paid short. */
  acceptance: { received: string; due: string; at: number; fiat: LineFiat | null } | null;
};

export type RowKind = "paid" | "received" | "sent";

/**
 * A line as the files write it: its kind, its sats signed (sent negative), its fees: what the wallet
 * paid to send, or sattle.me's on a line received (null when none is published).
 */
export type Row = { line: Line; kind: RowKind; sats: bigint; feeSats: bigint | null };

const KINDS = {
  pos: "paid",
  link: "paid",
  integration: "paid",
  receive: "received",
  send: "sent"
} as const;

/** « Référence » of a payment, as the merchant's app writes it. */
export function referenceOf(payment: LinePayment): string {
  return payment.paymentHash ?? payment.txId ?? payment.id;
}

/**
 * The rows of `lines` within `range` (both bounds included), the oldest first, then by id (UTF-16
 * order): a line without a payment of the wallet only when it is of the v2 history. `fees`:
 * sattle.me's, in sats, by the reference of the payment received.
 */
export function exportRows(
  lines: readonly Line[],
  range: { start: number; end: number },
  fees: ReadonlyMap<string, bigint>
): Row[] {
  const rows: Row[] = [];
  // Each counts once: one transaction may pay several lines.
  const left = new Map(fees);
  const receivedFees = (line: Line) =>
    line.payments.reduce<bigint | null>((total, payment) => {
      const reference = referenceOf(payment);
      const fee = left.get(reference);
      if (fee === undefined) return total;
      left.delete(reference);
      return (total ?? 0n) + fee;
    }, null);
  for (const line of lines) {
    if (line.at < range.start || line.at > range.end) continue;
    if (line.payments.length === 0 && !line.imported) continue;
    const kind = KINDS[line.source];
    const sats = BigInt(line.sats);
    rows.push({
      line,
      kind,
      sats: kind === "sent" ? -sats : sats,
      // None told (a v2 history row, a payment received without one published): null, never « 0 ».
      feeSats:
        kind !== "sent"
          ? receivedFees(line)
          : line.imported
            ? null
            : line.payments.reduce(
                (total, payment) =>
                  payment.status === "completed" ? total + BigInt(payment.feeSats) : total,
                0n
              )
    });
  }
  return rows.sort(
    (a, b) => a.line.at - b.line.at || (a.line.id < b.line.id ? -1 : a.line.id > b.line.id ? 1 : 0)
  );
}

/**
 * A price of bitcoin as the files write it: `scaled / 10^decimals` units of `currency` for 1 BTC
 * (the app's ShownRate). An integer and its decimals, never a float.
 */
export type ShownRate = { scaled: bigint; decimals: number; currency: string };

/** A price of bitcoin exactly: `numerator / denominator` units of its currency for 1 BTC. */
export type RateFraction = { numerator: bigint; denominator: bigint };

/** A row's value in a currency: its sale's own amount, or its sats at its rate. */
export type RowValue = {
  minor: bigint;
  currency: string;
  digits: number;
  /** The row's fees at the price of its value; null when none are told. */
  feeMinor: bigint | null;
  /** The sale's own amount (not a conversion). */
  own: boolean;
  /** The rate recorded at its payment; null when none. */
  rate: { currency: string; rate: number } | null;
  /** The price it is valued at (a sale's own, ownRate; else `rate`'s); null without one to tell. */
  shown: ShownRate | null;
};

/** A positive price as an exact fraction of its shortest decimal (JavaScript's Number::toString). */
export function rateToFraction(rate: number): RateFraction {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid rate");
  const text = rate.toString().includes("e") ? rate.toFixed(20) : rate.toString();
  const [whole, fraction = ""] = text.split(".");
  const numerator = BigInt(whole! + fraction);
  if (numerator <= 0n) throw new Error("Invalid rate");
  return { numerator, denominator: 10n ** BigInt(fraction.length) };
}

/** Sats at `rate` in minor units of `digits` decimals, rounded half up, on integers. */
export function satsToMinor(sats: bigint, digits: number, rate: number): bigint {
  if (sats < 0n) throw new Error("Invalid sats");
  const { numerator, denominator } = rateToFraction(rate);
  const divisor = SATS_PER_BTC * denominator;
  return (sats * numerator * 10n ** BigInt(digits) + divisor / 2n) / divisor;
}

/** Decimals a price may take beyond its currency's: always enough (shownRate). */
const MAX_EXTRA_DECIMALS = 20;

/** `dividend / divisor` rounded half up, for a dividend at least 0 and a divisor above 0. */
function roundHalfUp(dividend: bigint, divisor: bigint): bigint {
  return (2n * dividend + divisor) / (2n * divisor);
}

const abs = (value: bigint): bigint => (value < 0n ? -value : value);

/**
 * The price `exact` written so that BTC times it, rounded half up to the minor unit, makes `minor`
 * again (the app's shownRate): with its currency's decimals (`digits`), more only when those do not,
 * the fewest that do. `sats` and `minor` unsigned; null for no sats or an amount of nothing.
 */
export function shownRate(
  sats: bigint,
  minor: bigint,
  digits: number,
  exact: RateFraction,
  currency: string
): ShownRate | null {
  if (sats <= 0n || minor <= 0n) return null;
  const minorScale = 10n ** BigInt(digits);
  for (let decimals = digits; decimals <= digits + MAX_EXTRA_DECIMALS; decimals++) {
    const scale = 10n ** BigInt(decimals);
    const scaled = roundHalfUp(exact.numerator * scale, exact.denominator);
    if (scaled > 0n && roundHalfUp(sats * scaled * minorScale, SATS_PER_BTC * scale) === minor) {
      return { scaled, decimals, currency };
    }
  }
  return null;
}

/**
 * A sale's own price of bitcoin: its amount typed over the sats received, in the currency typed
 * (the app's ownRate); null for a line without an amount typed.
 */
export function ownRate(row: Row): ShownRate | null {
  const { fiat } = row.line;
  if (fiat === null) return null;
  const sats = abs(row.sats);
  const minor = abs(BigInt(fiat.minor));
  if (sats === 0n) return null;
  const exact = { numerator: minor * SATS_PER_BTC, denominator: sats * 10n ** BigInt(fiat.digits) };
  return shownRate(sats, minor, fiat.digits, exact, fiat.currency);
}

/** A price recorded, written for `sats` (unsigned) as the app's recordedRate; null for nothing. */
export function recordedRate(
  sats: bigint,
  rate: { currency: string; rate: number }
): ShownRate | null {
  const digits = currencyDigits(rate.currency);
  const minor = satsToMinor(sats, digits, rate.rate);
  return shownRate(sats, minor, digits, rateToFraction(rate.rate), rate.currency);
}

/**
 * The price in the merchant's `currency` of a line whose value is in another (a sale typed in
 * euros in a shop in francs): the rate recorded at its payment (the app's merchantRate); null for a
 * value in `currency` and without a rate recorded in it.
 */
export function merchantRate(row: Row, value: RowValue | null, currency: string): ShownRate | null {
  if (!value || value.currency === currency || value.rate?.currency !== currency) return null;
  return recordedRate(abs(row.sats), value.rate);
}

/** A row's value (the app's rowValue): its own amount, else its sats at its rate; null without. */
export function rowValue(row: Row): RowValue | null {
  const { line } = row;
  const rate = line.rate;
  const sats = abs(row.sats);
  if (line.fiat !== null) {
    const minor = BigInt(line.fiat.minor);
    return {
      minor,
      currency: line.fiat.currency,
      digits: line.fiat.digits,
      feeMinor: row.feeSats === null || sats === 0n ? null : roundHalfUp(row.feeSats * minor, sats),
      own: true,
      rate,
      shown: ownRate(row)
    };
  }
  if (rate === null) return null;
  const digits = currencyDigits(rate.currency);
  const minor = satsToMinor(sats, digits, rate.rate);
  return {
    minor: row.sats < 0n ? -minor : minor,
    currency: rate.currency,
    digits,
    feeMinor: row.feeSats === null ? null : satsToMinor(row.feeSats, digits, rate.rate),
    own: false,
    rate,
    shown: recordedRate(sats, rate)
  };
}

/**
 * The values of `rows`, as the app reads them: a line of the v2 history at the v2 server's rate,
 * whether or not a row has a completed payment of the wallet.
 */
export function rowValues(rows: readonly Row[]): (RowValue | null)[] {
  return rows.map(rowValue);
}
