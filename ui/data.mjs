import { CATALOGUE, colorAt, periodDates, stakePoolSeries } from './catalogue.mjs';
import { formatDate, formatTooltipExact } from './charts.mjs';
import { WALLET_REGISTRY_SHA256 } from './wallet-registry.mjs';
import { actionTypeReadings, transferSplits } from './action-types.mjs';

// Exact strings remain in the response and tooltips. Conversion to Number is
// restricted to display coordinates; null and missing rows never become zero.
export function decimal(value, scale = 0) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const digits = value.padStart(scale + 1, '0');
    return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}

// Mean of displayed UTC-day totals. Missing values never count as zero.
// Keep monetary arithmetic exact until rounding the displayed mean to 2 places.
export function dailyAverage(dates, series, aggregate) {
    let sum = 0n;
    let count = 0;
    let partial = false;
    let total = dates.length;
    for (const date of aggregate ? [] : dates) {
        const value = series?.exact?.[date];
        if (typeof value !== 'string' || !/^\d+(\.\d{1,9})?$/.test(value)) continue;
        const [whole, fraction = ''] = value.split('.');
        sum += BigInt(whole) * 1000000000n + BigInt(fraction.padEnd(9, '0'));
        count++;
        partial ||= Boolean(series.partial?.[date]);
    }
    if (aggregate) {
        sum = BigInt(aggregate.sum) * 1000000000n;
        count = aggregate.count;
        total = aggregate.total;
        partial = Boolean(aggregate.partial);
    }
    if (!count) return { value: null, count, total, partial: true };
    const denominator = BigInt(count) * 1000000000n;
    const cents = (sum * 100n + denominator / 2n) / denominator;
    const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return { value: `${whole}.${(cents % 100n).toString().padStart(2, '0')}`, count, total, partial: partial || count !== total };
}

export function walletPeriodLabel(date, id, mode = 'daily') {
    if (id === 'activated_wallets') return `as of ${formatDate(date, { seconds: true })} UTC`;
    const start = new Date(date);
    if (id === 'active_wallets_daily' && mode === 'monthly') {
        return `for ${new Intl.DateTimeFormat('en-GB', { month:'short', year:'numeric', timeZone:'UTC' }).format(start)} · UTC month`;
    }
    if (id === 'active_wallets_daily' && mode === 'hourly') {
        return `for ${formatDate(date)} – ${formatDate(new Date(start.getTime()+3600000).toISOString())} UTC`;
    }
    return `for ${new Intl.DateTimeFormat('en-GB', { day:'numeric', month:'short', year:'numeric', timeZone:'UTC' }).format(start)} · UTC day`;
}

export function observationPeriodLabel(date, definition, mode, round) {
    if (definition.section === 'wallet') return walletPeriodLabel(date, definition.id, mode);
    if (definition.section === 'activity' && mode === 'monthly') return walletPeriodLabel(date, 'active_wallets_daily', mode);
    if (['supply','accounts','validator_geo'].includes(definition.id)) return `as of ${formatDate(date,{seconds:true})} UTC`;
    if (definition.id === 'inflation') return `24h ending ${formatDate(date)} UTC`;
    if (definition.id === 'stake_locked') {
        if (!Number.isInteger(round?.locked_previous) || !Number.isInteger(round?.utime_until))
            return 'two rounds · interval unavailable';
        return `two rounds ${formatDate(new Date(round.locked_previous * 1000).toISOString(), { seconds: true })} – ${formatDate(new Date(round.utime_until * 1000).toISOString(), { seconds: true })} UTC`;
    }
    if (definition.round) return round
        ? `round ${formatDate(date,{seconds:true})} – ${formatDate(new Date(round.utime_until*1000).toISOString(),{seconds:true})} UTC`
        : `round starting ${formatDate(date,{seconds:true})} UTC`;
    return walletPeriodLabel(date, 'activations');
}

export function rangeDurationLabel(from, to) {
    const seconds = (to - from) / 1000;
    for (const [unit, size] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
        if (seconds >= size) return `${Number((seconds / size).toFixed(2))}${unit}`;
    }
    return '0s';
}

// Inclusive date controls follow the indexed chain, rather than today's wall clock.
export function latestChainRange(coverage) {
    const chain = coverage.find((s) => s.source === 'chain');
    if (!chain?.first_day || !chain?.last_day) return null;
    const end = Date.parse(`${chain.last_day}T00:00:00Z`);
    const start = Date.parse(`${chain.first_day}T00:00:00Z`);
    if (!Number.isFinite(end) || !Number.isFinite(start) || start > end) return null;
    return { from: new Date(Math.max(start, end - 89 * 86400000)).toISOString().slice(0, 10), to: chain.last_day };
}

export function supplySeries(data) {
    if (data?.schemaVersion !== 2 || !Array.isArray(data.points)) throw new Error('Unsupported supply response.');
    const s = { id: 'total', label: 'Total supply', color: colorAt(0), ordered: true, points: [], exact: {}, details: {}, exactByIndex: [], detailsByIndex: [] };
    for (const p of data.points) {
        const date = new Date(p.utime * 1000).toISOString();
        const exact = decimal(p.supply_nanoton, 9);
        s.points.push([date, exact === null ? null : Number(exact)]);
        s.exact[date] = exact;
        s.details[date] = `MC ${p.mc_seqno} · ${data.intervalSeconds ? `interval ${data.intervalSeconds}s` : 'every MC'}`;
        s.exactByIndex.push(exact);
        s.detailsByIndex.push(s.details[date]);
    }
    return s;
}

export function inflationSeries(data) {
    if (data?.schemaVersion !== 2 || data.windowSeconds !== 86400 || !Array.isArray(data.points)) throw new Error('Unsupported inflation response.');
    const s = { id: 'total', label: 'Annual inflation', color: colorAt(0), points: [], exact: {}, details: {} };
    for (const p of data.points) {
        const date = new Date(p.utime * 1000).toISOString();
        const exact = typeof p.annualized_percent === 'string' && /^-?\d+(\.\d+)?$/.test(p.annualized_percent) ? p.annualized_percent : null;
        s.points.push([date, exact === null ? null : Number(exact)]);
        s.exact[date] = exact;
        const amount = (value) => value === null ? 'unknown' : formatTooltipExact(decimal(value, 9) ?? 'unknown');
        s.details[date] = `24h window: ${formatDate(new Date(p.window_from * 1000).toISOString())} — ${formatDate(date)}. Minted: ${amount(p.minted_24h_nanoton)} GRAM. Burned: ${amount(p.burned_24h_nanoton)} GRAM. Supply: ${amount(p.supply_nanoton)} GRAM (MC ${p.supply_mc}).`;
    }
    return s;
}

export function accountsSeries(data) {
    if (data?.schemaVersion !== 2 || !Array.isArray(data.points)) throw new Error('Unsupported Accounts response.');
    const series = CATALOGUE.find((c) => c.id === 'accounts').series.map((s) => ({ ...s, ordered: true, points: [], exact: {}, details: {}, exactByIndex: [], detailsByIndex: [] }));
    for (const p of data.points) {
        const date = new Date(p.utime * 1000).toISOString();
        for (const s of series) {
            const exact = decimal(p[s.id]);
            const detail = `MC ${p.mc_seqno}`;
            s.points.push([date, exact === null ? null : Number(exact)]);
            s.exact[date] = exact; s.details[date] = detail;
            s.exactByIndex.push(exact); s.detailsByIndex.push(detail);
        }
    }
    return series;
}

export function walletSeries(data, id) {
    if (data?.schemaVersion !== 2 || data.registry !== WALLET_REGISTRY_SHA256 || !Array.isArray(data.coverageDays)) throw new Error('Unsupported wallet response.');
    const key = { activated_wallets: 'activated', activations: 'activations', active_wallets_daily: 'active' }[id];
    const dataset = data[key];
    if (!Array.isArray(dataset?.points)) throw new Error('Incomplete wallet response.');
    const definition = CATALOGUE.find((c) => c.id === id);
    const s = { ...definition.series[0], ordered: true, points: [], exact: {}, details: {}, partial: {}, exactByIndex: [], detailsByIndex: [] };
    const rows = [...dataset.points];
    const fromDate = new Date(data.period.from);
    const monthly = dataset.calendarMonths === true;
    const start = monthly ? Date.UTC(fromDate.getUTCFullYear(),fromDate.getUTCMonth(),1)/1000 : Math.floor(Date.parse(data.period.from) / 86400000) * 86400;
    const end = Date.parse(data.period.to) / 1000;
    const covered = new Set(dataset.coverageDays || data.coverageDays);
    for (let t = start; t < end;) {
        const date = new Date(t*1000);
        const next = monthly ? Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)/1000 : t+86400;
        if (!covered.has(new Date(t * 1000).toISOString().slice(0, 10))) {
            rows.push({ utime: t, value: null });
            if (!monthly) rows.push({ utime: Math.min(t + 86399, end - 1), value: null });
        }
        t=next;
    }
    rows.sort((a, b) => a.utime - b.utime || (a.mc_seqno ?? 0) - (b.mc_seqno ?? 0));
    for (const p of rows) {
        const date = new Date(p.utime * 1000).toISOString();
        const exact = decimal(p.value);
        const detail = exact === null ? 'No covered observations.' : key === 'activated'
            ? `MC ${p.mc_seqno} · ${dataset.intervalSeconds ? `interval ${dataset.intervalSeconds}s` : 'every MC'}`
            : `${formatDate(date)} — ${formatDate(new Date((p.end_utime ?? p.utime + dataset.intervalSeconds) * 1000).toISOString(), { seconds: Boolean(p.is_partial) })} UTC (end exclusive)${monthly ? ' · calendar-month unique wallets' : ''}${p.is_partial ? ' · partial' : ''}`;
        s.points.push([date, exact === null ? null : Number(exact)]);
        s.exact[date] = exact; s.details[date] = detail;
        s.partial[date] = Boolean(p.is_partial);
        s.exactByIndex.push(exact); s.detailsByIndex.push(detail);
    }
    return s;
}

// Geography is observed at each snapshot's exclusive cutoff, not at round start.
// A missing round or snapshot breaks both lines rather than carrying positions.
export function validatorGeoSeries(rounds) {
    const definition = CATALOGUE.find(c => c.id === 'validator_geo');
    const series = definition.series.map(s => ({ ...s, points: [], exact: {}, details: {}, partial: {} }));
    const append = (at, round) => {
        const date = new Date(at * 1000).toISOString();
        for (const s of series) {
            const raw = round?.[s.id];
            const value = Number.isInteger(raw) && raw >= 0 ? raw : null;
            s.points.push([date, value]);
            s.exact[date] = value === null ? null : String(value);
            s.partial[date] = round?.geo_status !== 'complete';
            s.details[date] = round
                ? `Round ${formatDate(new Date(round.utime_since * 1000).toISOString(), { seconds: true })} – ${formatDate(new Date(round.utime_until * 1000).toISOString(), { seconds: true })} UTC. Locations ${round.located ?? '?'}/${round.total}; ${round.geo_status ?? 'unavailable'}.`
                : 'No location snapshot for this interval.';
        }
    };
    let previousUntil;
    for (const r of rounds) {
        if (previousUntil != null && previousUntil < r.utime_since) append(previousUntil, null);
        const validCutoff = Number.isInteger(r.geo_data_through) && r.geo_data_through > r.utime_since && r.geo_data_through <= r.utime_until;
        append(validCutoff ? r.geo_data_through - 1 : r.utime_since, validCutoff ? r : null);
        previousUntil = r.utime_until;
    }
    return series;
}

function lockedPoolBreakdown(round) {
    const total = round.locked_total_nanogram;
    const amounts = ['telegram', 'pools', 'others'].map(key => round[`locked_${key}_nanogram`]);
    const breakdown = round.locked_pool_breakdown;
    if (!['complete', 'partial_attribution'].includes(round.locked_status)
        || decimal(total) === null || amounts.some(v => decimal(v) === null)
        || amounts.reduce((sum, v) => sum + BigInt(v), 0n) !== BigInt(total)
        || !breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) return null;
    const values = Object.values(breakdown);
    if (values.some(v => decimal(v) === null)
        || values.reduce((sum, v) => sum + BigInt(v), 0n) !== BigInt(round.locked_pools_nanogram)) return null;
    return breakdown;
}

// Missing publication, no priced reserves, and zero funded pools are distinct.
function closingReserves(row) {
    const b = row.breakdown ?? {};
    const method = b.method ?? '0'; // Older days have no estimate fields.
    const weighted = row.metric === 'dex_tvl_gram_v2';
    if (weighted ? method !== '3' : method !== '0' && method !== '2') return null;
    const doubled = method !== '0';
    const venues = ['stonfi', 'dedust'];
    const amount = (v, kind) => {
        const g = b[`${v}:${kind}_gram`], n = b[`${v}:${kind}_nano`];
        return decimal(g) !== null && decimal(n) !== null && BigInt(n) < 1000000000n
            ? BigInt(g) * 1000000000n + BigInt(n) : null;
    };
    const values = {}, notes = [];
    let total = 0n, count = 0n, fully = 0n, partly = 0n, missing = 0n;
    for (const v of venues) {
        const fields = ['full','partial','none'].map(k => b[`${v}:${k}`]);
        if (fields.some(s => decimal(s) === null)) return null;
        if (doubled && decimal(b[`${v}:estimated`]) === null) return null;
        const estimatedCount = doubled ? BigInt(b[`${v}:estimated`]) : 0n;
        const [f,p,u] = fields.map(s => BigInt(s));
        const w = b[`${v}:weighted_full`];
        if (weighted && (decimal(w) === null || BigInt(w)>f)) return null;
        const [both,one,native] = ['full','partial','native'].map(k => amount(v,k));
        const estimate = doubled ? amount(v,'estimated') : 0n;
        if ([both,one,native,estimate].some(n => n === null) || estimate % 2n ||
            native > both + estimate/2n + one || (!f && both) || (!p && one) || (!estimatedCount && estimate)) return null;
        total += both + estimate + one; count += f+estimatedCount+p+u; fully += f+estimatedCount; partly += p; missing += u;
        values[v] = u && !f && !estimatedCount && !p ? null : String(both + estimate + one);
        const gram = n => formatTooltipExact(decimal(String(n),9));
        const estimates = doubled ? ` ${estimatedCount} estimated at 2× (${gram(estimate)} GRAM);` : '';
        const checked = weighted && BigInt(w) ? `, including ${w} weighted with a corroborated price` : '';
        notes.push(`${v === 'stonfi' ? 'STON.fi' : 'DeDust'}: ${f} fully priced pools (${gram(both)} GRAM${checked});${estimates} ${p} partly priced (${gram(one)} GRAM known); ${u} unpriced. Actual GRAM/pTON reserves: ${gram(native)} GRAM.`);
    }
    const partial = partly+missing > 0n;
    if (String(count) !== row.value || Boolean(row.is_partial) !== partial ||
        (fully+partly > 0n || !count ? String(total) !== row.amount_nanoton : row.amount_nanoton !== null)) return null;
    if (!doubled) notes.push('Previous method: only priced balances are included; no reserve was doubled.');
    else if (!weighted) notes.push('This close uses the earlier weighted-pool valuation.');
    return { values, partial, detail: notes.join('\n') };
}

// Preserve details[date] for consumers, but format tooltip-only text on its
// first read. Related series share the same per-round description.
function lazyText(target, key, format) {
    Object.defineProperty(target, key, { configurable: true, enumerable: true, get() {
        const value = format();
        Object.defineProperty(target, key, { value, enumerable: true, configurable: true });
        return value;
    } });
}

function volumeCoverage({ priced, missing, ambiguous }) {
    return `Swaps included: ${priced.toLocaleString('en-US')}\nUnrecognized: ${missing.toLocaleString('en-US')} (swaps without a usable value)\nUnresolved swap traces: ${ambiguous.toLocaleString('en-US')}`;
}

export function readObservedMetrics(data, { includeActions = true } = {}) {
    if (data?.schemaVersion !== 2 || data.network !== 'mainnet' || !data.period)
        throw new Error('Unsupported API response.');
    const dates = periodDates(data.period.from, data.period.to);
    for (const key of ['chain', 'daily', 'stars', 'rounds'])
        if (!Array.isArray(data[key])) throw new Error('Incomplete API response.');
    const metrics = Object.fromEntries(
        CATALOGUE.map((c) => [c.id, { series: c.series.map((s) => ({ ...s, points: [], exact: {}, details: {} })) }]),
    );
    const lockedBreakdowns = new Map(data.rounds.map(r => [r.utime_since, lockedPoolBreakdown(r)]));
    const poolLabels = [...lockedBreakdowns.values()].flatMap(breakdown => Object.keys(breakdown || {}));
    metrics.stake_locked.series.splice(1, 0, ...stakePoolSeries(poolLabels).map(s => ({ ...s, points: [], exact: {}, details: {} })));
    const lockedDetails = {}, changeDetails = {};
    for (const s of metrics.stake_locked.series) s.details = lockedDetails;
    for (const s of metrics.stake_changes.series) s.details = changeDetails;
    const dailyIDs = new Set(dates);
    const roundDates = [];
    const roundDetails = {};
    const put = (id, key, date, raw, scale, detail, partial = false) => {
        const item = metrics[id]?.series.find((s) => s.id === key);
        if (!item) return;
        const exact = scale === 'percent'
            ? (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw) ? raw : null)
            : decimal(raw, scale);
        const value = exact === null ? null : Number(exact);
        item.points.push([date, Number.isFinite(value) ? value : null]);
        item.exact[date] = exact;
        if (typeof detail === 'function') lazyText(item.details, date, detail);
        else if (detail !== undefined) item.details[date] = detail;
        (item.partial ??= {})[date] = partial;
    };
    for (const r of data.chain) {
        if (!dailyIDs.has(r.day)) continue;
        const detail = r.is_partial ? 'Partial day.' : '';
        for (const [id, field, scale] of [
            ['supply', 'supply_nanoton', 9],
            ['fees', 'fees_nanoton', 9],
            ['minted', 'minted_nanoton', 9],
            ['burned', 'burned_nanoton', 9],
            ['transactions', 'transactions', 0],
        ]) {
            put(
                id,
                'total',
                r.day,
                r[field],
                scale,
                detail,
                Boolean(r.is_partial),
            );
        }
    }
    const dexes = [
        ...new Set(data.daily.filter((r) => r.metric === 'swaps_total').flatMap((r) => Object.keys(r.breakdown || {}))),
    ].sort();
    metrics.swaps_dex.series = dexes.map((id, i) => ({
        id,
        label: id,
        color: colorAt(i),
        points: [],
        exact: {},
        details: {},
    }));
    const jettonKeys = ['usdt', 'others', 'unknown'];
    const jettonSplit = transferSplits(data.daily, 'jetton_transfer_assets_v1', jettonKeys);
    const volumeVersions = ['dex_volume_gram_v1', 'dex_volume_gram_v2', 'dex_volume_gram_v3', 'dex_volume_gram_v4', 'dex_volume_gram_v5', 'dex_volume_gram_v6', 'dex_volume_gram_v7'];
    const volumeByDay = new Map();
    const weightedCloses = new Set(data.daily.filter(r => r.metric === 'dex_tvl_gram_v2').map(r => r.day));
    metrics.dex_volume.coverage = {};
    for (const r of data.daily) {
        const version = volumeVersions.indexOf(r.metric);
        if (version > (volumeByDay.get(r.day) ?? -1)) volumeByDay.set(r.day, version);
    }
    for (const r of data.daily) {
        if (!dailyIDs.has(r.day)) continue;
        const detail = r.is_partial ? 'Partial day.' : '';
        put(r.metric, 'total', r.day, r.value, 0, detail, Boolean(r.is_partial));
        if (r.metric === 'jetton_transfers') {
            const split = jettonSplit(r, r.value);
            for (const k of jettonKeys) put(r.metric, k, r.day, split?.[k] ?? null, 0, detail, Boolean(r.is_partial));
        }
        for (const type of ['jetton', 'nft'])
            if ([`${type}_senders`, `${type}_receivers`].includes(r.metric))
                put(`${type}_users`, r.metric, r.day, r.value, 0, detail, Boolean(r.is_partial));
        if (r.metric.startsWith('liquid_staking_deposits_')) {
            const pool = r.metric.slice('liquid_staking_deposits_'.length);
            put('liquid_staking_deposits', pool, r.day, r.value, 0, detail, Boolean(r.is_partial));
            put('lst_amount', pool, r.day, r.amount_nanoton, 9, detail, Boolean(r.is_partial));
        }
        // Earlier publications cover the four pools that existed then. A
        // missing Telegram publication after launch must leave a gap.
        if (r.metric === 'liquid_staking_deposits' && r.day < '2026-11-28' && decimal(r.value) !== null) {
            put('liquid_staking_deposits', 'telegram', r.day, '0', 0, detail, Boolean(r.is_partial));
            put('lst_amount', 'telegram', r.day, '0', 9, detail, Boolean(r.is_partial));
        }
        if (r.metric === 'swaps_total')
            for (const dex of dexes) put('swaps_dex', dex, r.day, String(r.breakdown?.[dex] ?? '0'), 0, detail, Boolean(r.is_partial));
        const version = volumeVersions.indexOf(r.metric);
        if (version >= 0 && version === volumeByDay.get(r.day)) {
            const series = metrics.dex_volume.series, b = r.breakdown || {};
            const get = key => BigInt(b[key] ?? '0');
            const keysValid = Object.entries(b).every(([k, v]) => typeof v === 'string' && /^\d+$/.test(v)
                && (k === 'ambiguous' || (k === 'carried' && version >= 1) || (k === 'intermediate' && version >= 2) || series.some(s => ['gram:', 'nano:', 'priced:', 'unpriced:'].some(p => k === p + s.id))));
            const amounts = keysValid ? series.map(s => get('gram:' + s.id) * 1000000000n + get('nano:' + s.id)) : [];
            const sum = values => values.reduce((a, v) => a + v, 0n);
            const priced = keysValid ? sum(series.map(s => get('priced:' + s.id))) : 0n;
            const missing = keysValid ? sum(series.map(s => get('unpriced:' + s.id))) : 0n;
            const ambiguous = keysValid ? get('ambiguous') : 0n;
            const carried = keysValid ? get('carried') : 0n;
            const intermediate = keysValid ? get('intermediate') : 0n;
            const valid = keysValid && decimal(r.amount_nanoton) !== null && decimal(r.value) !== null
                && sum(amounts) === BigInt(r.amount_nanoton) && priced === BigInt(r.value) && carried + intermediate <= priced
                && series.every(s => get('nano:' + s.id) < 1000000000n)
                && (priced > 0n || (missing === 0n && ambiguous === 0n));
            const counts = { priced, missing, ambiguous };
            const knownCounts = valid || (keysValid && r.amount_nanoton == null && r.value === '0' && priced + intermediate + carried === 0n && missing + ambiguous > 0n);
            if (knownCounts) metrics.dex_volume.coverage[r.day] = counts;
            const coverage = volumeCoverage(counts) + '\n' +
                (version === 0 ? 'This day still uses the previous 15-minute price limit.' : `Included using an older price: ${carried}.`) +
                (version >= 2 ? ` Valued from GRAM or USDT passed between swap steps: ${intermediate}.` : ' The execution-based recalculation is pending for this day.') +
                (version === 2 ? ' This day still uses the previous 1% liquidity limit.' : '') +
                (version === 3 ? ' This day still uses the previous swap routing rules.' : '') +
                (version === 3 || version === 4 ? ' The 20% size limit for this day uses the previous liquidity measure.' : '') +
                (version === 5 ? ' This day uses the earlier STON.fi split and swap.coffee payout rules.' : '');
            series.forEach((s, i) => put('dex_volume', s.id, r.day, valid ? String(amounts[i]) : null, 9,
                knownCounts ? coverage : 'Coverage unavailable.', !valid || Boolean(r.is_partial) || missing > 0n || ambiguous > 0n));
        }
        if (r.metric === 'dex_tvl_gram_v2' || (r.metric === 'dex_tvl_gram_v1' && !weightedCloses.has(r.day))) {
            const obs = closingReserves(r);
            for (const s of metrics.dex_tvl.series) put('dex_tvl', s.id, r.day, obs?.values[s.id] ?? null, 9,
                obs?.detail ?? 'Reserve coverage unavailable.', !obs || obs.partial);
        }
    }
    for (const r of data.stars) {
        if (!dailyIDs.has(r.day)) continue;
        const detail = r.is_partial ? 'Partial day.' : '';
        for (const [id, field] of [
            ['stars_quantity', 'known_stars_total'],
            ['stars_unknown', 'unknown_purchases'],
        ])
            put(id, 'total', r.day, r[field], 0,
                id === 'stars_unknown' ? `${detail ? `${detail} ` : ''}${r.unknown_purchases} purchases with unknown size.` : detail,
                Boolean(r.is_partial));
    }
    let previousRoundUntil;
    for (const r of data.rounds) {
        if (previousRoundUntil != null && previousRoundUntil < r.utime_since) {
            const gap = new Date(previousRoundUntil * 1000).toISOString();
            roundDates.push(gap);
            for (const id of ['validator_count', 'staking_apr']) put(id, 'total', gap, null);
            for (const key of ['submitted', 'selected', 'remaining', 'reward']) put('stake', key, gap, null);
            for (const s of metrics.stake_changes.series) put('stake_changes', s.id, gap, null);
            for (const s of metrics.stake_locked.series) put('stake_locked', s.id, gap, null);
        }
        const date = new Date(r.utime_since * 1000).toISOString();
        const until = new Date(r.utime_until * 1000).toISOString();
        roundDates.push(date);
        const detail = () => `Round until ${formatDate(until, { seconds: true })}. Count through ${formatDate(new Date(r.data_through * 1000).toISOString())}. Locations ${r.located ?? '?'}/${r.total}; ${r.geo_status ?? 'unavailable'}. Geo updated ${r.geo_calculated_at ? formatDate(r.geo_calculated_at) : 'never'}.`;
        roundDetails[date] = r;
        put('validator_count', 'total', date, String(r.total), 0, detail);
        const stakeDetail = () => r.unfreeze_utime == null ? 'Final principal has not been collected.' : `Principal before release on ${formatDate(new Date(r.unfreeze_utime * 1000).toISOString(), { seconds: true })} UTC; rewards excluded.`;
        for (const key of ['submitted', 'selected', 'remaining', 'reward']) {
            put('stake', key, date, r[`${key}_nanogram`], 9,
                key === 'reward' ? 'Accumulated election reward before distribution; principal excluded.' : key === 'remaining' ? stakeDetail : `Election ${r.election_id ?? 'unknown'}; ${key === 'submitted' ? 'accepted applications before selection' : 'maximum observed selected principal'}.`);
        }
        const aprDetail = () => r.apr_percent == null ? `APR unavailable: ${(r.apr_status || 'missing inputs').replaceAll('_', ' ')}.`
            : `Rewards: ${decimal(r.reward_nanogram, 9)} GRAM.\nSelected stake: ${decimal(r.selected_nanogram, 9)} GRAM.\nAPR = (Rewards / Selected stake) × (31,536,000 s / ${r.apr_cycle_seconds} s) × 100%.`;
        put('staking_apr', 'total', date, r.apr_percent, 'percent', aprDetail);
        const lockedTotal = decimal(r.locked_total_nanogram, 9);
        const breakdown = lockedBreakdowns.get(r.utime_since);
        const splitKnown = breakdown != null;
        const amount = raw => decimal(raw, 9) === null ? 'unknown' : `${formatTooltipExact(decimal(raw, 9))} GRAM`;
        lazyText(lockedDetails, date, () => lockedTotal === null
            ? 'Two adjacent verified rounds with known selected stake are required.'
            : [
                `Current round: ${amount(r.selected_nanogram)}.`,
                `Previous round${r.locked_previous ? ` (${formatDate(new Date(r.locked_previous * 1000).toISOString(), { seconds: true })} UTC)` : ''}: ${amount(r.locked_previous_selected_nanogram)}.`,
                splitKnown ? `Attribution: contract types ${r.locked_typed_positions}/${r.locked_positions}; ISP evidence ${r.locked_isp_observed_positions}/${r.locked_positions}. Others includes unclassified positions.` : 'Category breakdown unavailable; the total is independently known.',
                ...(splitKnown ? [`Liquid Staking total: ${amount(r.locked_pools_nanogram)}.`] : []),
            ].join('\n'));
        for (const s of metrics.stake_locked.series) {
            const raw = s.overlay ? r.locked_total_nanogram : !splitKnown ? null
                : s.poolLabel ? (Object.hasOwn(breakdown, s.poolLabel) ? breakdown[s.poolLabel] : '0')
                : r[`locked_${s.id}_nanogram`];
            put('stake_locked', s.id, date, raw, 9,
                 undefined, Boolean(r.locked_is_partial) || (!s.overlay && r.locked_status === 'partial_attribution'));
        }
        const changeKeys = metrics.stake_changes.series.map(s => s.id);
        const counts = changeKeys.map(key => r[`stake_change_${key}`]);
        const matched = r.stake_change_matched;
        const covered = r.stake_change_status === 'complete' && Number.isInteger(matched) && matched > 0
            && counts.every(n => Number.isInteger(n) && n >= 0) && counts.reduce((a, b) => a + b, 0) === matched;
        lazyText(changeDetails, date, () => covered
            ? `Compared with ${formatDate(new Date(r.stake_change_previous * 1000).toISOString(), { seconds: true })} UTC (n−2).\nMatched: ${matched} of ${r.stake_change_current_holders} current addresses (${(matched / r.stake_change_current_holders * 100).toFixed(2)}%); ${r.stake_change_previous_holders} previous addresses. New: ${r.stake_change_new}. Exited: ${r.stake_change_exited}.\n${metrics.stake_changes.series.map((s, i) => `${s.label}: ${counts[i]}`).join('; ')}.`
            : `Comparison unavailable: ${(r.stake_change_status || 'missing inputs').replaceAll('_', ' ')}.`);
        // Round the cumulative shares, then difference them: the five displayed
        // percentages sum to exactly 100%, including after decimal formatting.
        let cumulative = 0, previousUnits = 0;
        for (let i = 0; i < changeKeys.length; i++) {
            cumulative += covered ? counts[i] : 0;
            const units = covered ? Math.round(cumulative * 1000000 / matched) : 0;
            put('stake_changes', changeKeys[i], date, covered ? ((units - previousUnits) / 10000).toFixed(4) : null, 'percent');
            previousUnits = units;
        }
        previousRoundUntil = r.utime_until;
    }
    metrics.validator_geo.series = validatorGeoSeries(data.rounds);
    if (includeActions) metrics.actions_total.series = actionTypeReadings(data.daily, dates);
    return { metrics, dates, roundDates, roundDetails, period: data.period, servedAt: data.servedAt };
}

// Restore the existing adapter contract from shared-axis columns. There is no
// numerical conversion here: exact strings, zeros and unknowns remain distinct.
export function expandActivityColumns(data) {
    const dates = data?.dates;
    if (!Array.isArray(dates) || !data.period || !Array.isArray(data.metrics)) throw Error('Invalid Activity columns.');
    const column = (values) => {
        if (!Array.isArray(values) || values.length !== dates.length) throw Error('Invalid Activity column length.');
        return values;
    };
    const daily = [];
    for (const metric of data.metrics) {
        const values = column(metric.values), amounts = column(metric.amounts), partial = column(metric.partial);
        const entries = Object.entries(metric.breakdown || {});
        for (const [, values] of entries) column(values);
        for (let i = 0; i < dates.length; i++) {
            if (values[i] === null) continue;
            daily.push({ metric: metric.metric, day: dates[i], value: values[i], amount_nanoton: amounts[i], is_partial: partial[i],
                breakdown: Object.fromEntries(entries.map(([key, values]) => [key, values[i]])) });
        }
    }
    const { total, known, unknown, partial } = data.stars;
    [total, known, unknown, partial].forEach(column);
    const stars = dates.flatMap((day, i) => known[i] === null ? [] : [{ day, stars_total: total[i], known_stars_total: known[i], unknown_purchases: unknown[i], is_partial: partial[i] }]);
    return { schemaVersion: 2, network: 'mainnet', period: data.period, chain: [], daily, stars, rounds: [] };
}

// Calendar-month sums use exact strings. Unique addresses come only from the
// independently prepared monthly observations, never the sum of daily uniques.
export function monthlyActivity(data, daily = readObservedMetrics(data)) {
    const todayUTC = (data.servedAt || new Date().toISOString()).slice(0, 10);
    const months = [...new Set(daily.dates.map((d) => `${d.slice(0, 7)}-01`))];
    const unique = new Map(data.daily.filter((r) => r.metric.startsWith('monthly_')).map((r) => [`${r.metric}/${r.day}`, r]));
    const buckets = months.map(month => {
        const start = new Date(`${month}T00:00:00Z`);
        const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
        const days = periodDates(month, end).filter(d => d < data.period.to);
        const closed = days.filter(d => d < todayUTC);
        const counts = daily.metrics.dex_volume.coverage;
        const volumeDetail = closed.length && closed.every(d => counts?.[d])
            ? volumeCoverage(closed.reduce((sum, d) => {
                for (const key of ['priced', 'missing', 'ambiguous']) sum[key] += counts[d][key];
                return sum;
            }, { priced: 0n, missing: 0n, ambiguous: 0n })) : null;
        return { month, end, days, volumeDetail };
    });
    const metrics = {};
    for (const definition of CATALOGUE.filter((c) => c.section === 'activity')) {
        metrics[definition.id] = { series: daily.metrics[definition.id].series.map((source) => {
            const series = { ...source, points: [], exact: {}, details: {}, partial: {} };
            for (const { month, end, days: requested, volumeDetail } of buckets) {
                const days = definition.id === 'dex_volume' || definition.closingSnapshot
                    ? requested.filter(day => day < todayUTC)
                    : requested;
                const uniqueName = ['jetton_users', 'nft_users'].includes(definition.id) ? source.id : definition.id === 'swaps_users' ? 'swaps_users' : null;
                let exact = null;
                let partial = end > data.period.to || days.length !== requested.length;
                if (definition.closingSnapshot) {
                    const close = days.at(-1);
                    exact = source.exact[close] ?? null;
                    partial ||= Boolean(source.partial?.[close]);
                    if (exact !== null) series.details[month] = `UTC close: ${close}.\n${source.details[close] ?? ''}`;
                } else if (uniqueName) {
                    const row = unique.get(`monthly_${uniqueName}/${month}`);
                    exact = decimal(row?.value);
                    partial ||= Boolean(row?.is_partial);
                } else if (days.length && days.every((d) => source.exact[d] != null)) {
                    const scale = definition.unit === 'GRAM' ? 9 : 0;
                    const sum = days.reduce((total, day) => {
                        const [whole, fraction = ''] = source.exact[day].split('.');
                        return total + BigInt(whole + fraction.padEnd(scale, '0'));
                    }, 0n);
                    exact = decimal(String(sum), scale);
                    partial ||= days.some((d) => source.partial?.[d]);
                }
                series.exact[month] = exact;
                series.points.push([month, exact === null ? null : Number(exact)]);
                series.partial[month] = partial;
                series.details[month] ??= exact === null ? 'Monthly history is being prepared.' : partial ? 'Partial calendar month.' : '';
                if (definition.id === 'dex_volume' && volumeDetail) series.details[month] = [series.details[month], volumeDetail].filter(Boolean).join('\n');
            }
            return series;
        }) };
    }
    return { ...daily, metrics, dates: months };
}
