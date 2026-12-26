import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { exportCsv, exportFileName, type ExportColumn } from "../src/export/csv.js";
import { currencyDigits, formatDate } from "../src/export/format.js";
import { exportRows, rowValues, type Line } from "../src/export/lines.js";
import { exportPdf } from "../src/export/pdf.js";
import { exportReport, type Report, type ReportRow } from "../src/export/report.js";
import { EXPORT_TEXTS } from "../src/export/texts.js";
import type { TextLanguage } from "../src/protocol/constants.js";

/*
 * The export's files as the merchant's app writes them (SPEC.md §20): every case of the app's
 * vectors (vectors/app/export.json, made by its src/__tests__/export-vectors.test.ts), the CSV
 * byte for byte, the report's every text as the app's HTML holds it.
 */

type VectorCase = {
  name: string;
  options: {
    language: TextLanguage;
    locale: string;
    timeZone: string;
    businessName: string;
    currency: string;
    columns: ExportColumn[];
    days: { first: string; last: string };
    range: { start: number; end: number };
    madeAt: number;
  };
  lines: string[];
  csv: string;
  html: string;
  fileNames: { csv: string; pdf: string };
};

const vectors = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "vectors", "app", "export.json"), "utf8")
) as { lines: Line[]; fees: Record<string, string>; cases: VectorCase[] };
/** The sattle.me fees published, by the reference of their payment. */
const fees = new Map(Object.entries(vectors.fees).map(([key, sats]) => [key, BigInt(sats)]));

const unescape = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m);
const one = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text);
  return found ? unescape(found[1]!) : null;
};

/** A line of the app's list: each text in its element and class (report-html.ts of the app). */
function rowOf(html: string): ReportRow {
  const cells = all(html, /<td(?: class="([a-z]+)")?>(.*?)<\/td>/g).map((m) => ({
    kind: m[1] ?? "",
    inner: m[2]!
  }));
  const [date, described, ...rest] = cells;
  const [worth, btc] = [rest.pop()!, rest.pop()!];
  const remark = rest.pop();
  return {
    date: unescape(date!.inner),
    label: one(described!.inner, /<div class="label">(.*?)<\/div>/) ?? "",
    source: one(described!.inner, /<div class="source">(.*?)<\/div>/)!,
    remark: remark ? unescape(remark.inner) : "",
    btc: unescape(btc.inner),
    value: one(worth.inner, /<div class="fiat">(.*?)<\/div>/)!,
    rates: all(worth.inner, /<div class="rate">(.*?)<\/div>/g).map((m) => unescape(m[1]!))
  };
}

/** What the app's HTML says, in the shape of the server's report. */
function reportOf(html: string): Omit<Report, "remarks"> {
  const list = /<table class="list">([\s\S]*?)<\/table>/.exec(html)?.[1] ?? null;
  const header = list
    ? all(/<thead>([\s\S]*?)<\/thead>/.exec(list)![1]!, /<th(?: class="num")?>(.*?)<\/th>/g).map(
        (m) => unescape(m[1]!)
      )
    : null;
  const body = list ? /<tbody>\n([\s\S]*?)\n {2}<\/tbody>/.exec(list)![1]! : "";
  return {
    language: one(html, /<html lang="(.*?)">/)!,
    businessName: one(html, /<div class="business">(.*?)<\/div>/)!,
    title: one(html, /<h1>(.*?)<\/h1>/)!,
    made: one(html, /<p class="made">(.*?)<\/p>/)!,
    period: one(html, /<div class="band">(.*?)<\/div>/)!,
    summary: all(html, /<tbody class="block">\n([\s\S]*?)\n<\/tbody>/g).map((block) =>
      all(
        block[1]!,
        /<tr class="(lead|sub)"><td>(.*?)<\/td><td class="num">(.*?)<\/td><td class="num">(.*?)<\/td><\/tr>/g
      ).map((m) => ({
        kind: m[1] as "lead" | "sub",
        label: unescape(m[2]!),
        btc: unescape(m[3]!),
        value: unescape(m[4]!)
      }))
    ),
    linesTitle: one(html, /<h2>(.*?)<\/h2>/)!,
    header,
    rows: all(body, /<tr>\n([\s\S]*?)\n<\/tr>/g).map((row) => rowOf(row[1]!)),
    none: one(html, /<p class="empty">(.*?)<\/p>/),
    notes: one(html, /<p class="notes">(.*?)<\/p>/)!
  };
}

/**
 * The ICU the vectors were made with (Node 22.23.5's, the app's): the texts are compared exactly
 * there. Another ICU may group thousands with another character (fr-CH: U+202F in 78.2, the hosted
 * server's Node 22.22.2, an apostrophe in 78.3), as two phones of the merchant may: elsewhere the
 * group separators are compared as one, everything else exactly.
 */
const VECTORS_ICU = "78.3";
const exact = process.versions.icu === VECTORS_ICU;
const GROUPS = /(?<=\d)[\u202f\u00a0'\u2019.\s](?=\d{3}(?!\d))/g;
const grouped = <T>(value: T): T =>
  exact ? value : (JSON.parse(JSON.stringify(value).replace(GROUPS, "\u2009")) as T);

describe("the export's files, as the app's vectors (vectors/app/export.json)", () => {
  it("hold every case the app made", () => {
    expect(vectors.cases.length).toBeGreaterThanOrEqual(9);
  });

  for (const vector of vectors.cases) {
    describe(vector.name, () => {
      const { options } = vector;
      const lines = vectors.lines.filter(({ id }) => vector.lines.includes(id));
      const rows = exportRows(lines, options.range, fees);
      const values = rowValues(rows);
      const texts = EXPORT_TEXTS[options.language];
      const digits = currencyDigits(options.currency);

      it("writes the CSV byte for byte", () => {
        expect(
          exportCsv(rows, values, {
            columns: options.columns,
            currency: options.currency,
            digits,
            locale: options.locale,
            timeZone: options.timeZone,
            texts
          })
        ).toBe(vector.csv);
      });

      it("says in its report what the app's says", () => {
        const { remarks, ...report } = exportReport(rows, values, {
          businessName: options.businessName,
          days: options.days,
          currency: options.currency,
          digits,
          language: options.language,
          locale: options.locale,
          timeZone: options.timeZone,
          texts,
          madeAt: new Date(options.madeAt * 1000)
        });
        expect(grouped(report)).toEqual(grouped(reportOf(vector.html)));
        expect(remarks).toBe(vector.html.includes('<td class="remark">'));
      });

      it("names its files as the app does", () => {
        expect(exportFileName(options.businessName, options.days, "csv")).toBe(
          vector.fileNames.csv
        );
        expect(exportFileName(options.businessName, options.days, "pdf")).toBe(
          vector.fileNames.pdf
        );
      });
    });
  }
});

describe("the export's PDF", () => {
  it("draws lines of two texts, prices with more decimals and remarks, page after page", async () => {
    const vector = vectors.cases.find(({ name }) => name === "fr-CH, CHF, every column")!;
    const { options } = vector;
    // Every line of the vectors six times: several pages, the header again on each.
    const lines = Array.from({ length: 6 }, (_, copy) =>
      vectors.lines.map((line) => ({ ...line, id: `${line.id}#${copy}` }))
    ).flat();
    const rows = exportRows(lines, options.range, fees);
    const report = exportReport(rows, rowValues(rows), {
      businessName: options.businessName,
      days: options.days,
      currency: options.currency,
      digits: currencyDigits(options.currency),
      language: options.language,
      locale: options.locale,
      timeZone: options.timeZone,
      texts: EXPORT_TEXTS[options.language],
      madeAt: new Date(options.madeAt * 1000)
    });
    // A remark column; a sale in euros with its price in francs too; a price above 1 BTC with a
    // decimal more; a line without a value.
    expect(report.remarks).toBe(true);
    expect(report.rows.some(({ rates }) => rates.length === 2)).toBe(true);
    expect(report.rows.some(({ rates }) => rates.some((rate) => /,\d{3} CHF$/.test(rate)))).toBe(
      true
    );
    expect(report.rows.some(({ value, rates }) => value === "—" && rates.length === 0)).toBe(true);
    const pdf = await exportPdf(report, new Date(options.madeAt * 1000));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1").match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(2);
  });
});

describe("dates in the merchant's time zone", () => {
  it("writes a line's date and time in the time zone it is given, not the server's", () => {
    // 26.10.2026 09:46 UTC: 10:46 in Zurich, 05:46 in New York.
    const at = new Date(1_793_008_000 * 1000);
    const options = {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    } as const;
    expect(formatDate(at, "fr-CH", "Europe/Zurich", options)).toBe("26.10.2026 10:46");
    expect(formatDate(at, "en-US", "America/New_York", options)).toBe("10/26/2026, 05:46 AM");
    expect(formatDate(at, "fr-CH", "UTC", options)).toBe("26.10.2026 09:46");
  });
});
