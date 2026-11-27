import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateSmartTape,
  buildFootprintBars,
  classifyTickAggressor,
  computeTpoProfile,
  computeVolumeProfile,
  detectBigTrades,
  isValidFyersSymbol,
  parseFyersFuturesMasterCsv,
  quantizePrice,
} from './orderflow';
import { formatIstTime, getIstDayBounds, toIstDateString } from './istTime';
import { OrderFlowDatabase } from '../../server/db';
import type { MarketTick } from './types';

test('quantizePrice snaps prices cleanly without floating-point drift', () => {
  assert.equal(quantizePrice(24682.4, 5), 24680);
  assert.equal(quantizePrice(24682.6, 5), 24685);
  assert.equal(quantizePrice(1298.74, 0.5), 1298.5);
  assert.equal(quantizePrice(245.14, 0.1), 245.1);
});

test('IST timezone helpers convert UTC timestamps strictly to Asia/Kolkata dates and times', () => {
  // 2026-11-26 19:00:00 UTC === 2026-11-27 00:30:00 IST (crosses midnight into next IST day!)
  const ts = Date.UTC(2026, 10, 26, 19, 0, 0);
  assert.equal(toIstDateString(ts), '2026-11-27');
  assert.equal(formatIstTime(ts), '00:30');

  const bounds = getIstDayBounds('2026-11-27');
  assert.equal(toIstDateString(bounds.startMs), '2026-11-27');
  assert.equal(toIstDateString(bounds.endMs), '2026-11-27');
  assert.equal(bounds.endMs - bounds.startMs, 24 * 60 * 60 * 1000 - 1);
});

test('parseFyersFuturesMasterCsv resolves current-month NFO/MCX and next-month standard GOLD (excluding GOLDM)', () => {
  const nowSec = 1_795_000_000;
  const expired = nowSec - 86_400;
  const currExp = nowSec + 10 * 86_400;
  const nextExp = nowSec + 45 * 86_400;

  const makeRow = (
    ticker: string,
    underlying: string,
    expiry: number,
    lot: number,
    tick: number,
    optType = 'XX'
  ) =>
    [
      '1010000',
      ticker,
      '11',
      String(lot),
      String(tick),
      '',
      '0915-1530',
      '2026-11-27',
      String(expiry),
      ticker,
      '10',
      '11',
      '12345',
      underlying,
      '123',
      '0',
      optType,
      '999',
    ].join(',');

  const csv = [
    makeRow('NSE:NIFTY26OCTFUT', 'NIFTY', expired, 75, 0.05),
    makeRow('NSE:NIFTY26NOVFUT', 'NIFTY', currExp, 75, 0.05),
    makeRow('NSE:NIFTY26DECFUT', 'NIFTY', nextExp, 75, 0.05),
    makeRow('NSE:NIFTY26NOV24500CE', 'NIFTY', currExp, 75, 0.05, 'CE'),
    makeRow('MCX:GOLDM26DECFUT', 'GOLD', currExp, 100, 1), // mini variant must be excluded
    makeRow('MCX:GOLD26DECFUT', 'GOLD', currExp, 100, 1),
    makeRow('MCX:GOLD27FEBFUT', 'GOLD', nextExp, 100, 1),
  ].join('\n');

  const parsed = parseFyersFuturesMasterCsv(csv, ['NIFTY', 'GOLD'], nowSec);
  const niftyList = parsed.get('NIFTY') ?? [];
  assert.equal(niftyList.length, 2);
  assert.equal(niftyList[0].ticker, 'NSE:NIFTY26NOVFUT');

  const goldList = parsed.get('GOLD') ?? [];
  assert.equal(goldList.length, 2);
  assert.equal(goldList[0].ticker, 'MCX:GOLD26DECFUT');
  assert.equal(goldList[1].ticker, 'MCX:GOLD27FEBFUT'); // Next-month contract
});

test('classifyTickAggressor applies quote rule then tick rule cleanly', () => {
  assert.equal(
    classifyTickAggressor({ price: 24705, prevPrice: 24700, bestBid: 24700, bestAsk: 24705, lastSide: 'sell' }),
    'buy'
  );
  assert.equal(
    classifyTickAggressor({ price: 24700, prevPrice: 24705, bestBid: 24700, bestAsk: 24705, lastSide: 'buy' }),
    'sell'
  );
  assert.equal(
    classifyTickAggressor({ price: 24702, prevPrice: 24700, bestBid: null, bestAsk: null, lastSide: 'sell' }),
    'buy'
  );
});

test('isValidFyersSymbol accepts valid NSE/NFO/MCX symbols and rejects malformed input', () => {
  assert.equal(isValidFyersSymbol('NSE:NIFTY26NOVFUT'), true);
  assert.equal(isValidFyersSymbol('MCX:NATURALGAS26DECFUT'), true);
  assert.equal(isValidFyersSymbol('http://evil.com/ssrf'), false);
});

test('buildFootprintBars computes diagonal Buy/Sell imbalances and Stacked Imbalance zones', () => {
  const baseTs = 1_700_000_000_000;
  const ticks: MarketTick[] = [
    { id: '1', ts: baseTs + 100, price: 100, qty: 50, side: 'sell' },
    { id: '2', ts: baseTs + 200, price: 105, qty: 40, side: 'sell' },
    { id: '3', ts: baseTs + 300, price: 105, qty: 300, side: 'buy' },
    { id: '4', ts: baseTs + 400, price: 110, qty: 60, side: 'sell' },
    { id: '5', ts: baseTs + 500, price: 110, qty: 400, side: 'buy' },
    { id: '6', ts: baseTs + 600, price: 115, qty: 360, side: 'buy' },
  ];

  const bars = buildFootprintBars(ticks, 300, 5, 3.0, 50);
  assert.equal(bars.length, 1);
  assert.equal(bars[0].stackedZones.length, 1);
  assert.equal(bars[0].stackedZones[0].side, 'buy');
  assert.equal(bars[0].stackedZones[0].count, 3);
});

test('computeVolumeProfile calculates exact POC and 70% Value Area (VAH/VAL)', () => {
  const baseTs = 1_700_000_000_000;
  const ticks: MarketTick[] = [
    { id: '1', ts: baseTs + 100, price: 100, qty: 100, side: 'sell' },
    { id: '2', ts: baseTs + 200, price: 105, qty: 250, side: 'buy' },
    { id: '3', ts: baseTs + 300, price: 110, qty: 500, side: 'buy' },
    { id: '4', ts: baseTs + 400, price: 115, qty: 120, side: 'sell' },
    { id: '5', ts: baseTs + 500, price: 120, qty: 30, side: 'sell' },
  ];
  const bars = buildFootprintBars(ticks, 300, 5, 3.0, 50);
  const vp = computeVolumeProfile(bars, 0.7);
  assert.equal(vp.pocPrice, 110);
  assert.equal(vp.valPrice, 105);
  assert.equal(vp.vahPrice, 110);
});

test('computeTpoProfile, detectBigTrades, and aggregateSmartTape behave deterministically', () => {
  const baseTs = 1_700_000_000_000;
  const ticks: MarketTick[] = [
    { id: '1', ts: baseTs + 100, price: 24500, qty: 225, side: 'buy' },
    { id: '2', ts: baseTs + 250, price: 24505, qty: 450, side: 'buy' },
    { id: '3', ts: baseTs + 35 * 60_000, price: 24520, qty: 1500, side: 'buy' },
  ];
  const bars = buildFootprintBars(ticks, 300, 5, 3.0, 50);
  const tpo = computeTpoProfile(bars, 30);
  assert.equal(tpo.ibLow, 24500);
  assert.equal(tpo.ibHigh, 24520);

  const big = detectBigTrades(ticks, bars, 300, 1200);
  assert.equal(big.length, 1);
  assert.equal(big[0].qty, 1500);

  const tape = aggregateSmartTape(ticks, {
    minQty: 300,
    sideFilter: 'buy',
    aggregateSweeps: true,
    bigTradeThreshold: 1200,
  });
  assert.equal(tape.length, 2);
  assert.equal(tape[1].fills, 2);
});

test('OrderFlowDatabase persists NIFTY/BANKNIFTY ticks across IST dates, supports beforeTs pagination, and validates Arkenwell URLs', () => {
  const db = new OrderFlowDatabase(':memory:');
  try {
    const day1Ts = Date.UTC(2026, 10, 26, 5, 0, 0); // 2026-11-26 10:30 IST
    const day2Ts = Date.UTC(2026, 10, 27, 5, 0, 0); // 2026-11-27 10:30 IST

    db.enqueueTick('NIFTY_FUT', 'NSE:NIFTY26NOVFUT', {
      id: 't1',
      ts: day1Ts,
      price: 24610,
      qty: 75,
      side: 'buy',
    });
    db.enqueueTick('NIFTY_FUT', 'NSE:NIFTY26NOVFUT', {
      id: 't2',
      ts: day2Ts,
      price: 24720,
      qty: 150,
      side: 'sell',
    });
    db.flushNow();

    const dates = db.getAvailableDates('NIFTY_FUT');
    assert.deepEqual(
      dates.map((d) => d.dateIst),
      ['2026-11-27', '2026-11-26']
    );

    const day1Ticks = db.queryTicksByDate('NIFTY_FUT', '2026-11-26');
    assert.equal(day1Ticks.length, 1);
    assert.equal(day1Ticks[0].price, 24610);

    const olderPage = db.queryTicksBefore('NIFTY_FUT', day2Ts, 100);
    assert.equal(olderPage.ticks.length, 1);
    assert.equal(olderPage.ticks[0].price, 24610);

    // Arkenwell URL validation blocks javascript: injection and persists valid https:// URL
    assert.throws(() => db.saveArkenwellSettings({ url: 'javascript:alert(1)' }));
    const saved = db.saveArkenwellSettings({ url: 'https://arkenwell.example.com', layout: 'split' });
    assert.equal(saved.url, 'https://arkenwell.example.com/');
    assert.equal(saved.layout, 'split');
  } finally {
    db.close();
  }
});
