import { lineDate, rowLabel, rowRemark, rowSource } from "./csv.js";
import { btcText, fiatText, formatDate, formatInteger, rateText } from "./format.js";
import { merchantRate, type Row, type RowValue, type ShownRate } from "./lines.js";
import { fill, type ExportTexts } from "./texts.js";

/*
 * What the export's PDF says (SPEC.md §20), as the merchant's app's « Simple (PDF) » says it
 * (src/features/wallet/export/report-html.ts of the app): the business, the title, when it was
 * made, the period, the summary's blocks (the lines counted by source, what came in and sattle.me's
 * fees on it, what went out and what sending cost, each in BTC and in the currency, one total per
 * currency), then the list of the lines (each in BTC and in the currency, its source under its
 * label, the prices of bitcoin under its value) and a note on the values. The texts and amounts are
 * the app's to the character; pdf.ts lays them out.
 */

/** An amount of a currency, in its minor units. */
type Money = { minor: bigint; currency: string; digits: number };

/**
 * A line of the summary: its label ("" under the first of a total), its BTC ("" for a count and
 * under the first of a total), its value, lead or sub.
 */
export type SummaryLine = { kind: "lead" | "sub"; label: string; btc: string; value: string };

/** A line of the list, each text as the app's HTML holds it. */
export type ReportRow = {
  date: string;
  /** "" without a label: the source alone. */
  label: string;
  source: string;
  /** "" without a remark (and the remark column is left out when no line has one). */
  remark: string;
  btc: string;
  /** « — » without a value. */
  value: string;
  /** The prices of bitcoin under the value: its own, then the merchant's currency's; 0 to 2. */
  rates: string[];
};

export type Report = {
  /** The language of the texts (the document's). */
  language: string;
  businessName: string;
  title: string;
  made: string;
  period: string;
  /** The summary, block by block. */
  summary: SummaryLine[][];
  linesTitle: string;
  /** The list's header: the date, the label, the remark (when any), BTC, the value; null when none. */
  header: string[] | null;
  /** The lines, in the header's order; empty for an empty period. */
  rows: ReportRow[];
  /** The list's place when the period has nothing (null otherwise). */
  none: string | null;
  /** The note on the values. */
  notes: string;
  /** Whether the list has a remark column (then before the amounts). */
  remarks: boolean;
};

const SOURCES = ["pos", "link", "integration", "receive", "send"] as const;

/** A total of the summary: of the sats of its lines, and of their values, one sum per currency. */
class Total {
  sats = 0n;
  private lines = 0;
  private readonly sums = new Map<string, Money>();

  /** A line's sats, and its value (null without one: in the BTC total only). */
  add(sats: bigint, value: Money | null): void {
    this.sats += sats;
    this.lines += 1;
    if (!value) return;
    const known = this.sums.get(value.currency);
    if (!known) {
      this.sums.set(value.currency, value);
      return;
    }
    // With the most digits of the two (rescaled up: exact), as the app's sumMinor.
    const digits = Math.max(known.digits, value.digits);
    const scaled = (money: Money) => money.minor * 10n ** BigInt(digits - money.digits);
    this.sums.set(value.currency, { ...known, minor: scaled(known) + scaled(value), digits });
  }

  /**
   * The sums of the values, the currency of `none` first, then the others by code; `none` without
   * any line; none for lines none of which has a value.
   */
  values(none: Money): Money[] {
    if (this.lines === 0) return [none];
    return [...this.sums.values()].sort(
      (a, b) =>
        Number(b.currency === none.currency) - Number(a.currency === none.currency) ||
        (a.currency < b.currency ? -1 : 1)
    );
  }
}

export type ReportOptions = {
  businessName: string;
  days: { first: string; last: string };
  currency: string;
  digits: number;
  language: string;
  locale: string;
  timeZone: string;
  texts: ExportTexts;
  madeAt: Date;
};

/** The day `value` (YYYY-MM-DD) written long (« 1 octobre 2026 »), whatever the time zone. */
function longDay(value: string, locale: string): string {
  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  return formatDate(new Date(Date.UTC(year, month - 1, day, 12)), locale, "UTC", {
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

/** The report of `rows` with their `values` (rowValues: null for a line without a value). */
export function exportReport(
  rows: readonly Row[],
  values: readonly (RowValue | null)[],
  options: ReportOptions
): Report {
  const { businessName, days, currency, digits, language, locale, timeZone, texts } = options;
  const valueOf = (index: number): RowValue | null => values[index] ?? null;
  const feeOf = (index: number): Money | null => {
    const value = valueOf(index);
    return value && value.feeMinor !== null ? { ...value, minor: value.feeMinor } : null;
  };
  const fiat = ({ minor, currency: code, digits: decimals }: Money, signed: boolean): string =>
    fiatText(minor, decimals, code, locale, signed);
  const zero: Money = { minor: 0n, currency, digits };

  const received = new Total();
  const sent = new Total();
  const fees = new Total();
  const sattleFees = new Total();
  const counts = new Map<string, number>();
  // A sending whose fees are not told (v2 history): no total of the fees, never « 0 ».
  const feesKnown = rows.every((row) => row.kind !== "sent" || row.feeSats !== null);
  const sattleFeesTold = rows.some((row) => row.kind !== "sent" && row.feeSats !== null);
  rows.forEach((row, index) => {
    counts.set(row.line.source, (counts.get(row.line.source) ?? 0) + 1);
    if (row.kind === "sent") {
      sent.add(row.sats, valueOf(index));
      if (row.feeSats !== null) fees.add(row.feeSats, feeOf(index));
    } else {
      received.add(row.sats, valueOf(index));
      if (row.feeSats !== null) sattleFees.add(row.feeSats, feeOf(index));
    }
  });

  const count = (kind: "lead" | "sub", label: string, n: number): SummaryLine => ({
    kind,
    label,
    btc: "",
    value: formatInteger(n, locale)
  });
  const amounts = (
    kind: "lead" | "sub",
    label: string,
    total: Total,
    negate: boolean
  ): SummaryLine[] => {
    const sign = (minor: bigint) => (negate ? -minor : minor);
    const btc = btcText(sign(total.sats), locale, true);
    const sums = total.values(zero);
    // Lines none of which has a value: no total in the currency, never « 0 ».
    if (sums.length === 0) return [{ kind, label, btc, value: "—" }];
    return sums.map((sum, index) => ({
      kind,
      label: index === 0 ? label : "",
      btc: index === 0 ? btc : "",
      value: fiat({ ...sum, minor: sign(sum.minor) }, true)
    }));
  };
  const summary: SummaryLine[][] = [
    [
      count("lead", texts.pdf.count, rows.length),
      ...SOURCES.flatMap((source): SummaryLine[] => {
        const n = counts.get(source) ?? 0;
        return n === 0 ? [] : [count("sub", texts.pdf.countOf[source], n)];
      })
    ],
    [
      ...amounts("lead", texts.pdf.received, received, false),
      ...(sattleFeesTold ? amounts("sub", texts.pdf.sattleFees, sattleFees, true) : [])
    ],
    ...(counts.has("send")
      ? [
          [
            ...amounts("lead", texts.pdf.sent, sent, false),
            ...(feesKnown ? amounts("sub", texts.pdf.fees, fees, true) : [])
          ]
        ]
      : [])
  ];

  const remarks = rows.some((row) => rowRemark(row, texts, locale, timeZone) !== "");
  // The values' currency in their header when they all share it (the merchant's without any).
  const currencies = new Set(values.flatMap((value) => (value ? [value.currency] : [])));
  const valueHeader =
    currencies.size > 1
      ? texts.pdf.amountMixed
      : fill(texts.pdf.amount, { unit: [...currencies][0] ?? currency });
  const price = (rate: ShownRate) =>
    fill(texts.pdf.rate, { rate: rateText(rate, locale), currency: rate.currency });
  return {
    language,
    businessName,
    title: texts.pdf.title,
    made: fill(texts.pdf.made, {
      date: formatDate(options.madeAt, locale, timeZone, {
        day: "numeric",
        month: "long",
        year: "numeric"
      })
    }),
    period: fill(texts.pdf.period, {
      first: longDay(days.first, locale),
      last: longDay(days.last, locale)
    }),
    summary,
    linesTitle: texts.pdf.lines,
    header:
      rows.length === 0
        ? null
        : [
            texts.columns.dateAndTime,
            texts.columns.label,
            ...(remarks ? [texts.columns.remark] : []),
            fill(texts.pdf.amount, { unit: "BTC" }),
            valueHeader
          ],
    rows: rows.map((row, index): ReportRow => {
      const value = valueOf(index);
      return {
        date: lineDate(row.line.at, locale, timeZone),
        label: rowLabel(row, texts),
        source: rowSource(row, texts),
        remark: remarks ? rowRemark(row, texts, locale, timeZone) : "",
        btc: btcText(row.sats, locale, true),
        value: value ? fiat(value, true) : "—",
        rates: [value?.shown ?? null, merchantRate(row, value, currency)].flatMap((rate) =>
          rate ? [price(rate)] : []
        )
      };
    }),
    none: rows.length === 0 ? texts.pdf.none : null,
    // The history copied from a v2 account: its prices are the v2 server's, not CoinGecko's.
    notes: rows.some(({ line }) => line.imported)
      ? texts.pdf.valuesNoteImported
      : texts.pdf.valuesNote,
    remarks
  };
}
