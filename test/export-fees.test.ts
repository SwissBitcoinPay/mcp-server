import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { exportRows, rowValue, type Line, type LinePayment } from "../src/export/lines.js";
import { exportReport } from "../src/export/report.js";
import { feesOf } from "../src/export/sources/fees.js";
import { readWalletEvents } from "../src/export/sources/sends.js";
import { EXPORT_TEXTS } from "../src/export/texts.js";
import { withCall } from "../src/protocol/context.js";

import { PAID_AT, WALLET_SENDS, walletFee } from "./helpers/export-world.js";
import { World } from "./helpers/world.js";

/*
 * The sattle.me fees (SPEC.md §20): read from the records the merchant's app publishes, then given
 * to the lines whose payments they are of.
 */

const HASH = "ab".repeat(32);
const TXID = "cd".repeat(32);
const RANGE = { start: PAID_AT - 3600, end: PAID_AT + 3600 };

describe("the records of the fees", () => {
  let world: World;

  beforeEach(async () => {
    world = await new World().start();
  });

  afterEach(async () => {
    await world.stop();
  });

  const read = (range = RANGE) =>
    withCall(world.services(), async (call) =>
      feesOf(
        await readWalletEvents(call, world.relays, WALLET_SENDS, world.keys.member.nostr, range),
        WALLET_SENDS
      )
    );

  it("are told by reference, both parts of a payment added up", async () => {
    walletFee(world);
    walletFee(world, { part: "released", feeSats: "44" });
    walletFee(world, { payment: "payment-2", feeSats: "0", reference: TXID });
    expect(await read()).toEqual(
      new Map([
        [HASH, 200n],
        [TXID, 0n]
      ])
    );
  });

  it("are read 24 hours around the period, no further", async () => {
    walletFee(world);
    const day = 24 * 3600;
    expect((await read({ start: PAID_AT - 7200, end: PAID_AT - day })).size).toBe(1);
    expect((await read({ start: PAID_AT - 7200, end: PAID_AT - day - 1 })).size).toBe(0);
    expect((await read({ start: PAID_AT + day, end: PAID_AT + day })).size).toBe(1);
    expect((await read({ start: PAID_AT + day + 1, end: PAID_AT + day + 1 })).size).toBe(0);
  });

  it.each([
    ["payment", ""],
    ["at", PAID_AT + 1],
    ["at", String(PAID_AT)],
    ["part", "sold"],
    ["feeSats", 156],
    ["feeSats", "-1"],
    ["feeSats", "01"],
    ["reference", null],
    ["version", 0]
  ])("leave out one whose %s is %j", async (field, value) => {
    walletFee(world, { [field]: value });
    expect((await read()).size).toBe(0);
  });

  it("leave out one at another address than its own", async () => {
    walletFee(world, {}, "wallet-fee/released/payment-1");
    expect((await read()).size).toBe(0);
  });

  it("fail the export when one is of a newer format", async () => {
    walletFee(world);
    walletFee(world, { version: 2, payment: "payment-2" });
    await expect(read()).rejects.toMatchObject({ code: "newer" });
  });

  it("fail the export without a majority of the relays", async () => {
    walletFee(world);
    await world.net.remove(world.relays[0]!);
    await world.net.remove(world.relays[1]!);
    await expect(read()).rejects.toMatchObject({ code: "network" });
  });
});

describe("the fees of the lines", () => {
  const payment = (changes: Partial<LinePayment>): LinePayment => ({
    id: "p",
    direction: "receive",
    status: "completed",
    amountSats: "10000",
    feeSats: "0",
    timestamp: PAID_AT,
    network: "lightning",
    paymentHash: null,
    txId: null,
    lightningAddress: null,
    description: null,
    ...changes
  });
  const lightning = payment({ id: HASH, paymentHash: HASH });
  const onchain = payment({ id: TXID, txId: TXID, network: "bitcoin" });
  const sale = (id: string, payments: LinePayment[], changes: Partial<Line> = {}): Line => ({
    id,
    source: "pos",
    at: PAID_AT,
    note: "",
    invoice: null,
    by: null,
    payments,
    sats: "20000",
    fiat: { minor: 1_650, digits: 2, currency: "CHF" },
    rate: null,
    imported: false,
    acceptance: null,
    ...changes
  });
  const fees = new Map([
    [HASH, 100n],
    [TXID, 50n]
  ]);
  const feesOf = (lines: Line[]) => exportRows(lines, RANGE, fees).map(({ feeSats }) => feeSats);

  it("are those published of its payments, one or several", () => {
    expect(feesOf([sale("a", [lightning])])).toEqual([100n]);
    expect(feesOf([sale("a", [lightning, onchain])])).toEqual([150n]);
  });

  it("are none for a line none of whose payments has one", () => {
    const [row] = exportRows([sale("a", [payment({ paymentHash: "ef".repeat(32) })])], RANGE, fees);
    expect(row!.feeSats).toBeNull();
    expect(rowValue(row!)!.feeMinor).toBeNull();
  });

  it("count once for a transaction that pays two lines", () => {
    expect(feesOf([sale("a", [onchain]), sale("b", [onchain])])).toEqual([50n, null]);
  });

  it("are valued at the price of the line's value, rounded to the nearest minor unit", () => {
    const value = (line: Line) => rowValue(exportRows([line], RANGE, fees)[0]!)!.feeMinor;
    // 100 of 20 000 sats for CHF 16.50: 8.25 centimes; at 90 000 CHF, 9 centimes.
    expect(value(sale("a", [lightning]))).toBe(8n);
    const rate = { currency: "CHF", rate: 90_000 };
    expect(value(sale("a", [lightning], { fiat: null, rate }))).toBe(9n);
  });

  it("add up in the summary under the total received, never with the sending fees", () => {
    const report = (lines: Line[]) => {
      const rows = exportRows(lines, RANGE, fees);
      return exportReport(rows, rows.map(rowValue), {
        businessName: "Marie Conseil",
        days: { first: "2026-11-03", last: "2026-11-03" },
        currency: "CHF",
        digits: 2,
        language: "en",
        locale: "en-GB",
        timeZone: "UTC",
        texts: EXPORT_TEXTS.en,
        madeAt: new Date(PAID_AT * 1000)
      })
        .summary.slice(1)
        .map((block) => block.map(({ label, btc }) => [label, btc]));
    };
    const send = sale("s", [payment({ direction: "send", feeSats: "7" })], {
      source: "send",
      fiat: null,
      sats: "10000"
    });
    expect(report([sale("a", [lightning]), sale("b", [onchain]), send])).toEqual([
      [
        ["Total received", "+0.00040000 BTC"],
        ["sattle.me fee", "−0.00000150 BTC"]
      ],
      [
        ["Total sent", "−0.00010000 BTC"],
        ["Sending fees", "−0.00000007 BTC"]
      ]
    ]);
    expect(report([sale("a", [payment({})])])).toEqual([[["Total received", "+0.00020000 BTC"]]]);
  });
});
