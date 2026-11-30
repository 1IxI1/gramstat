import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOGUE, periodDates } from './catalogue.mjs';
import { buildRows, formatDate, formatTooltipExact, domain } from './charts.mjs';
import { timeAxisTicks } from './time-axis.mjs';
import { decimal, readObservedMetrics, latestChainRange, supplySeries, inflationSeries, dailyAverage, rangeDurationLabel } from './data.mjs';

const fixture = () => ({
    schemaVersion: 2,
    network: 'mainnet',
    period: { from: '2026-10-21', to: '2026-10-28' },
    chain: [
        {
            day: '2026-10-22',
            supply_nanoton: '5258373238061259412',
            fees_nanoton: null,
            transactions: '7',
            is_partial: 0,
        },
    ],
    daily: [{ day: '2026-10-22', metric: 'jetton_transfers', value: '0' }],
    stars: [{ day: '2026-10-22', stars_total: null, known_stars_total: '1234', unknown_purchases: '1' }],
    rounds: [
        {
            utime_since: 1792540800,
            utime_until: 1792606336,
            total: 380,
            countries: null,
            located: null,
            data_through: 1792606336,
        },
    ],
});

test('daily averages preserve exact amounts and distinguish zero, missing and partial days', () => {
    const dates = ['2024-01-01', '2024-01-02', '2024-01-03'];
    const series = { exact: { [dates[0]]: '9007199254740993.01', [dates[1]]: '0', [dates[2]]: null } };
    assert.deepEqual(dailyAverage(dates, series), { value: '4,503,599,627,370,496.51', count: 2, total: 3, partial: true });
    assert.equal(dailyAverage(dates, { exact: {} }).value, null);
    assert.deepEqual(dailyAverage([dates[0]], { exact: { [dates[0]]: '0' } }), { value: '0.00', count: 1, total: 1, partial: false });
    assert.equal(dailyAverage([dates[0]], { exact: { [dates[0]]: '10' }, partial: { [dates[0]]: true } }).partial, true);
    assert.equal(rangeDurationLabel(0, 7 * 86400000), '7d');
    assert.equal(rangeDurationLabel(0, 2 * 3600000), '2h');
    const f = fixture();
    f.chain[0].is_partial = 1;
    const data = readObservedMetrics(f);
    assert.equal(dailyAverage(data.dates, data.metrics.transactions.series[0]).partial, true);
});

test('no live chart uses generated data; unsupported metrics stay empty', () => {
    assert.ok(CATALOGUE.every((c) => c.series.every((s) => !s.demo)));
    const data = readObservedMetrics(fixture());
    for (const c of CATALOGUE.filter((c) => c.unavailable)) {
        assert.ok(data.metrics[c.id].series.every((s) => s.points.length === 0));
    }
    assert.equal(data.metrics.jetton_transfers.series[0].points[0][1], 0);
    assert.deepEqual(data.metrics.fees.series[0].points[0], ['2026-10-22', null]);
    const rows = buildRows(data.dates, data.metrics.supply.series);
    assert.equal(rows[0].values[0], null);
    assert.equal(rows[1].values[0], 5258373238.061259);
    assert.equal(data.metrics.supply.series[0].exact['2026-10-22'], '5258373238.061259412');
});

test('Stars purchased shows known quantities while unknown geography stays unknown', () => {
    const data = readObservedMetrics(fixture());
    assert.equal(data.metrics.stars_quantity.series[0].points[0][1], 1234);
    assert.equal(data.metrics.stars_quantity.series[0].partial['2026-10-22'], false);
    assert.equal(data.metrics.validator_geo.series[0].points[0][1], null);
    assert.equal(data.metrics.validator_geo.series[1].points[0][1], null);
    assert.equal(data.roundDates[0], '2026-10-21T00:00:00.000Z');
    assert.equal(CATALOGUE.find((c) => c.id === 'validator_count').kind, 'step');
});

test('zero-based chart axes leave headroom without doubling the peak', () => {
    const accounts = CATALOGUE.find((c) => c.id === 'accounts');
    const transactions = CATALOGUE.find((c) => c.id === 'transactions');
    assert.deepEqual(domain(accounts, [{ values: [0, 6_000_000, 98_040_000], total: 104_040_000 }]), [0, 120_000_000]);
    assert.deepEqual(domain(transactions, [{ values: [20_000_000], total: 20_000_000 }]), [0, 22_000_000]);
    assert.deepEqual(domain(transactions, [{ values: [1], total: 1 }]), [0, 1.1]);
    assert.deepEqual(domain(accounts, [{ values: [0, 0, 1], total: 1 }]), [0, 2]);
    assert.deepEqual(domain(transactions, [{ values: [0], total: 0 }]), [0, 1.1]);
    assert.deepEqual(domain(transactions, [{ values: [null], total: null }]), [0, 1]);
});

test('missing validator rounds remain gaps rather than carrying counts forward', () => {
    const f = fixture();
    f.rounds.push({ ...f.rounds[0], utime_since: 1792700000, utime_until: 1792760000, total: 400 });
    const data = readObservedMetrics(f);
    const rows = buildRows(data.roundDates, data.metrics.validator_count.series);
    assert.deepEqual(rows.map((r) => r.values[0]), [380, null, 400]);
    assert.equal(data.roundDates[1], new Date(f.rounds[0].utime_until * 1000).toISOString());
    assert.equal(Object.keys(data.roundDetails).length, 2);
});

test('date intervals cross months and years, with exclusive upper bounds', () => {
    assert.deepEqual(periodDates('2026-12-31', '2027-01-02'), ['2026-12-31', '2027-01-01']);
    assert.throws(() => periodDates('2026-02-30', '2026-03-04'));
    assert.equal(periodDates('2026-01-01', '2026-12-31').length, 364);
    assert.throws(() => periodDates('2019-01-01', '2030-01-01'));
    assert.match(formatDate('2026-11-07'), /Nov/);
    assert.equal(decimal(null, 9), null);
    assert.equal(decimal('0', 9), '0.000000000');
    assert.equal(decimal('1e9', 9), null);
    assert.throws(() => readObservedMetrics({ ...fixture(), schemaVersion: 1 }));
});

function axis(from, to, width, resolution) {
    const start = Date.parse(from), end = Date.parse(to) - 1;
    const left = 80, right = width - 24;
    const measure = label => label.length * 7;
    const ticks = timeAxisTicks({
        start, end, width, left, right, resolution, measure,
        project: at => left + (at - start) / (end - start) * (right - left),
    });
    let previousRight = 0;
    for (const { at, x, label, labelX } of ticks) {
        const half = measure(label) / 2;
        assert.ok(at >= start && at <= end && x >= left && x <= right);
        assert.ok(labelX - half >= previousRight && labelX + half <= width);
        previousRight = labelX + half;
    }
    return ticks;
}

test('wide all-time axes show half-years; narrower axes use coarser calendar steps', () => {
    const from = '2019-11-15', to = '2026-11-30';
    const desktop = axis(from, to, 1200);
    const tablet = axis(from, to, 670);
    const phone = axis(from, to, 390);
    assert.deepEqual(desktop.slice(0, 3).map(tick => tick.label), ['Jan 2020', 'Jul', 'Jan 2021']);
    assert.deepEqual(tablet.slice(0, 3).map(tick => tick.label), ['2020', '2021', '2022']);
    assert.deepEqual(phone.map(tick => tick.label), ['2020', '2022', '2024', '2026']);
    assert.ok(desktop.length > tablet.length && tablet.length > phone.length);
});

test('monthly axes use true UTC month boundaries across February and the new year', () => {
    const ticks = axis('2023-12-19', '2024-04-01', 650, 'month');
    assert.deepEqual(ticks.map(tick => new Date(tick.at).toISOString().slice(0, 10)), ['2024-01-01', '2024-02-01', '2024-03-01']);
    assert.deepEqual(ticks.map(tick => tick.label), ['Jan 2024', 'Feb', 'Mar']);
    assert.ok(ticks[1].x - ticks[0].x > ticks[2].x - ticks[1].x);
    const clipped = axis('2024-02-03', '2024-02-15', 320, 'month');
    assert.equal(clipped.length, 1);
    assert.equal(clipped[0].label, 'Feb 2024');
    assert.equal(clipped[0].mark, false);
});

test('short time axes mark UTC midnight and use seconds when zoomed in', () => {
    const hours = axis('2026-12-31T18:00Z', '2027-01-01T10:00Z', 850, 'hour');
    assert.equal(hours[0].label, '31 Dec 2026, 18:00');
    assert.ok(hours.some(tick => tick.label === '1 Jan 2027, 00:00'));
    assert.ok(hours.some(tick => tick.label === '02:00'));
    const seconds = axis('2026-11-30T11:59:57Z', '2026-11-30T12:00:03Z', 750);
    assert.ok(seconds.some(tick => tick.label === '12:00:00'));
    assert.deepEqual(axis('2026-11-30', '2026-12-01', 600, 'day').map(tick => tick.label), ['30 Nov 2026']);
});

test('Hamster Kombat listing marks the UTC day on wallet activations only', () => {
    const marker = CATALOGUE.find((chart) => chart.id === 'activations').annotations;
    assert.equal(marker.length, 1);
    assert.equal(marker[0].id, 'hamster-kombat-listing');
    assert.equal(marker[0].label, 'Hamster Kombat listing');
    assert.equal(marker[0].utime, Date.parse('2024-09-27T00:00:00Z') / 1000);
    assert.equal(CATALOGUE.find((chart) => chart.id === 'activated_wallets').annotations, undefined);
});

test('tooltip groups whole digits and removes only insignificant fractional zeroes', () => {
    assert.equal(formatTooltipExact('49677279'), '49,677,279');
    assert.equal(formatTooltipExact('161758846'), '161,758,846');
    assert.equal(formatTooltipExact('577149.900000000'), '577,149.9');
    assert.equal(formatTooltipExact('100.000000000'), '100');
    assert.equal(formatTooltipExact('0.000000000'), '0');
    assert.equal(formatTooltipExact('0.000000001'), '0.000000001');
    assert.equal(formatTooltipExact('5258373238.061259412'), '5,258,373,238.061259412');
    assert.equal(formatTooltipExact('9007199254740993.01'), '9,007,199,254,740,993.01');
    assert.equal(formatTooltipExact('-0.120000000000'), '-0.12');
});

test('default range follows chain indexing rather than newer independent sources', () => {
    assert.deepEqual(latestChainRange([
        { source: 'actions', first_day: '2026-10-21', last_day: '2026-11-08' },
        { source: 'chain', first_day: '2019-11-15', last_day: '2024-01-03' },
    ]), { from: '2023-10-06', to: '2024-01-03' });
    assert.deepEqual(latestChainRange([{ source: 'chain', first_day: '2019-11-15', last_day: '2019-11-16' }]),
        { from: '2019-11-15', to: '2019-11-16' });
    assert.equal(latestChainRange([]), null);
    assert.equal(latestChainRange([{ source: 'chain', first_day: null, last_day: null }]), null);
});

test('per-MC supply retains distinct exact values within the same second', () => {
    const series = supplySeries({schemaVersion:2, intervalSeconds:0, points:[
        {utime:1793741108,mc_seqno:103190382,supply_nanoton:'5000000000000000001'},
        {utime:1793741108,mc_seqno:103190383,supply_nanoton:null},
    ]});
    const rows=buildRows(series.points.map((p)=>p[0]),[series]);
    assert.equal(rows.length,2);
    assert.equal(rows[0].values[0],5000000000);
    assert.equal(rows[1].values[0],null);
    assert.equal(series.exactByIndex[0],'5000000000.000000001');
    assert.match(series.detailsByIndex[0],/MC 103190382/);
    assert.match(series.detailsByIndex[1],/MC 103190383/);
});

test('burn-start annotations share the exact on-chain boundary', () => {
    for (const id of ['supply','burned','inflation']) {
        const [event] = CATALOGUE.find((c) => c.id === id).annotations;
        assert.equal(event.mc,30410593);
        assert.equal(new Date(event.utime*1000).toISOString(),'2023-06-17T06:33:26.000Z');
    }
});

test('annualized inflation preserves negative rates, exact inputs and unknown windows', () => {
    const series=inflationSeries({schemaVersion:2,windowSeconds:86400,points:[
        {utime:1792627200,window_from:1792540800,annualized_percent:'-0.123456789012',minted_24h_nanoton:'9007199254740993',burned_24h_nanoton:'9007199254741993',supply_nanoton:'5000000000000000001',supply_mc:123},
        {utime:1792630800,window_from:1792544400,annualized_percent:null,minted_24h_nanoton:null,burned_24h_nanoton:'1',supply_nanoton:null,supply_mc:124},
    ]});
    const rows=buildRows(series.points.map((p)=>p[0]),[series]);
    assert.equal(rows[0].values[0],-0.123456789012);
    assert.equal(rows[1].values[0],null);
    assert.match(series.details[rows[0].date],/9,007,199\.254740993 GRAM/);
    assert.match(series.details[rows[0].date],/5,000,000,000\.000000001 GRAM/);
    const [min,max]=domain(CATALOGUE.find((c)=>c.id==='inflation'),rows);
    assert.ok(min<rows[0].values[0] && max>rows[0].values[0]);
    assert.throws(()=>inflationSeries({schemaVersion:2,windowSeconds:3600,points:[]}));
});
