import { timeAxisTicks } from './time-axis.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const exactNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
let nextChartId = 0;
let axisMeasureContext;

// Keep the UTC bucket's identity for tooltips and averages. Its plotted
// position belongs to the part of that bucket inside the requested window.
export function visibleBucket(start, intervalEnd, from, to) {
    const clamp = t => Math.max(from, Math.min(to, t));
    return [clamp(start), clamp(intervalEnd)];
}

export function formatValue(value, unit = '') {
    if (!Number.isFinite(value)) return 'No reading';
    return `${exactNumber.format(value)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

// Format display text without converting exact decimal strings to floating point.
export function formatTooltipExact(value) {
    const [whole, fraction] = value.replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1').split('.');
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction === undefined ? '' : `.${fraction}`);
}

// Calculate tooltip shares in integer units, preserving the nanogram
// precision of staking values and the integer counts used by actions.
export function tooltipShare(value, total, decimal = false) {
    const pattern = decimal ? /^\d+(?:\.\d+)?$/ : /^\d+$/;
    if (typeof value !== 'string' || typeof total !== 'string' || !pattern.test(value) || !pattern.test(total)) return '';
    const scale = decimal ? Math.max((value.split('.')[1] || '').length, (total.split('.')[1] || '').length) : 0;
    const units = raw => {
        const [whole, fraction = ''] = raw.split('.');
        return BigInt(whole + fraction.padEnd(scale, '0'));
    };
    const count = units(value), denominator = units(total);
    if (denominator === 0n) return '';
    const hundredths = (count * 10000n + denominator / 2n) / denominator;
    const percent = count > 0n && hundredths === 0n ? '<0.01' : formatTooltipExact(`${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}`);
    return ` (${percent}%)`;
}

export function formatSummary(value, unit = '') {
    if (!Number.isFinite(value)) return '—';
    if (unit === '%') return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(value);
    return Math.abs(value) >= 100000
        ? compactNumber.format(value)
        : new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
}

const utcDate = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
const utcTime = { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' };
const dateFormats = {
    day: new Intl.DateTimeFormat('en-GB', utcDate),
    minute: new Intl.DateTimeFormat('en-GB', { ...utcDate, ...utcTime }),
    second: new Intl.DateTimeFormat('en-GB', { ...utcDate, ...utcTime, second: '2-digit' }),
};
export function formatDate(date, { seconds = false } = {}) {
    const value = new Date(date);
    if (!date || !Number.isFinite(value.getTime())) return 'unknown';
    return dateFormats[date.length > 10 ? seconds ? 'second' : 'minute' : 'day'].format(value).replace(', ', ' ');
}

export function sumReadings(values) {
    if (!values.length || values.some((value) => !Number.isFinite(value))) return null;
    if (values.length === 1) return values[0];
    // Avoid exposing binary floating-point tails in stacked demo totals.
    const decimals = Math.max(...values.map((value) => (String(value).split('.')[1] || '').length));
    return Number(values.reduce((sum, value) => sum + value, 0).toFixed(Math.min(decimals, 15)));
}

export function buildRows(dates, series) {
    const lookups = series.map((item) => new Map(item.points));
    return dates.map((date, index) => {
        const values = lookups.map((lookup, seriesIndex) => {
            const s = series[seriesIndex];
            const value = s.ordered && s.points[index]?.[0] === date ? s.points[index][1] : lookup.get(date);
            return Number.isFinite(value) ? value : null;
        });
        return { date, values, total: sumReadings(values.filter((_, i) => !series[i].overlay)) };
    });
}

// Tooltip totals use the same lossless decimal strings as individual readings.
export function exactStackTotal(series, date, index) {
    const values = series.filter(s => !s.overlay).map(s => s.ordered ? s.exactByIndex?.[index] : s.exact?.[date]);
    if (!values.length || values.some(v => typeof v !== 'string' || !/^\d+(\.\d+)?$/.test(v))) return null;
    const scale = Math.max(...values.map(v => (v.split('.')[1] || '').length));
    const sum = values.reduce((sum, v) => {
        const [whole, fraction = ''] = v.split('.');
        return sum + BigInt(whole + fraction.padEnd(scale, '0'));
    }, 0n).toString().padStart(scale + 1, '0');
    return scale ? `${sum.slice(0, -scale)}.${sum.slice(-scale)}` : sum;
}

function node(tag, attrs = {}, text) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    if (text !== undefined) element.textContent = text;
    return element;
}

function html(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function demoMark() {
    const mark = html('span', 'demo-mark', '*');
    mark.setAttribute('aria-label', 'Demo data');
    return mark;
}

function contiguous(rows, valid) {
    const segments = [];
    let segment = [];
    rows.forEach((row, index) => {
        if (valid(row)) segment.push({ ...row, index });
        else if (segment.length) {
            segments.push(segment);
            segment = [];
        }
    });
    if (segment.length) segments.push(segment);
    return segments;
}

function niceCeiling(value) {
    if (value <= 0) return 1;
    // Two significant digits keep the top tick close to the peak, even just
    // above a round boundary (e.g. 104M should not produce a 200M axis).
    const step = 10 ** (Math.floor(Math.log10(value)) - 1);
    return Math.ceil(value / step) * step;
}

export function domain(config, rows) {
    if (config.share) return [0, 100];
    const stacked = config.kind.startsWith('stacked');
    const values = rows.flatMap((row) =>
        stacked ? [...(row.total === null ? [] : [row.total]), ...row.values.filter((v, i) => config.series?.[i]?.overlay && Number.isFinite(v))] : row.values.filter((value, i) => Number.isFinite(value) && config.series?.[i]?.axis !== 'right'),
    );
    if (!values.length) return [0, 1];
    const minimum = Math.min(...values);
    const maximum = Math.max(...values);
    if (config.zero) {
        const upper = niceCeiling((maximum || 1) * 1.08);
        return [0, config.integer ? Math.ceil(upper) : upper];
    }
    const padding = (maximum - minimum || Math.abs(maximum) * 0.02 || 1) * 0.18;
    let lower = config.signed ? minimum - padding : Math.max(0, minimum - padding);
    let upper = maximum + padding;
    if (config.integer) {
        lower = Math.max(0, Math.floor(lower));
        upper = Math.ceil(upper);
    }
    return [lower, upper];
}

function axisNumber(value, range, unit) {
    const absolute = Math.abs(value);
    const divisor = absolute >= 1e9 ? 1e9 : absolute >= 1e6 ? 1e6 : absolute >= 1e3 ? 1e3 : 1;
    const suffix = divisor === 1e9 ? 'B' : divisor === 1e6 ? 'M' : divisor === 1e3 ? 'K' : '';
    const digits = Math.max(0, Math.min(6, Math.ceil(Math.log10(divisor / (range / 2 || 1))) + 1));
    const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(value / divisor);
    return `${number}${suffix}${unit === '%' ? '%' : ''}`;
}

/** One accessible, dependency-free SVG plot. Dates with no reading stay gaps. */
export class TimeChart {
    constructor(surface, config, dates) {
        this.surface = surface;
        this.id = `plot-${++nextChartId}`;
        this.focused = false;
        this.pinned = false;
        this.svg = node('svg', { class: 'chart-svg', 'aria-hidden': 'true' });
        this.tooltip = html('div', 'chart-tooltip');
        this.tooltip.id = `${this.id}-tooltip`;
        this.tooltip.hidden = true;
        this.tooltip.setAttribute('role', 'status');
        this.tooltip.setAttribute('aria-live', 'polite');
        this.tooltip.setAttribute('aria-atomic', 'true');
        surface.append(this.svg, this.tooltip);
        surface.tabIndex = 0;
        surface.setAttribute('role', 'group');
        surface.setAttribute('aria-roledescription', 'interactive chart');
        surface.setAttribute('aria-describedby', 'chart-help');

        this.onMove = (event) => {
            if (this.tooltip.contains(event.target)) return;
            if (this.drag) {
                const p = this.pointerPosition(event);
                this.drag.end = p;
                this.drag.rect.setAttribute('x', Math.min(this.drag.start, p));
                this.drag.rect.setAttribute('width', Math.abs(p - this.drag.start));
                if (Math.abs(p - this.drag.start) >= 8) this.hide();
                return;
            }
            if (this.pinned) return;
            if (event.target.closest('.chart-average')) { this.hide(); return; }
            if (event.pointerType !== 'touch') this.showAtPointer(event);
        };
        this.onDown = (event) => {
            if (this.tooltip.contains(event.target) || event.target.closest('button, .chart-average')) return;
            if (event.button === 0 && event.pointerType === 'mouse' && this.config.onRange) {
                const p = this.pointerPosition(event);
                const rect = node('rect', { x: p, y: this.geometry.top, width: 0, height: this.geometry.bottom - this.geometry.top, class: 'range-selection' });
                this.svg.append(rect);
                this.drag = { start: p, end: p, rect, wasPinned: this.pinned, previousIndex: this.selectedIndex };
                surface.setPointerCapture(event.pointerId);
                event.preventDefault();
            }
            if (event.pointerType !== 'mouse') this.pin();
            this.showAtPointer(event);
        };
        this.onUp = (event) => {
            const drag = this.drag;
            if (!drag) return;
            this.drag = null;
            drag.rect.remove();
            if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
            if (event.type === 'pointercancel') return;
            if (Math.abs(drag.end - drag.start) < 8) {
                if (drag.wasPinned && this.selectedIndex === drag.previousIndex) this.hide();
                else { this.pin(); this.showAtPointer(event); }
                return;
            }
            const { left, right } = this.geometry;
            const start = this.config.rangeStart ?? Date.parse(this.rows[0].date);
            const end = this.config.rangeEnd ?? Date.parse(this.rows.at(-1).date) + 86400000;
            const at = (x) => start + (x - left) / (right - left) * (end - start);
            this.config.onRange(at(Math.min(drag.start, drag.end)), at(Math.max(drag.start, drag.end)));
        };
        this.onLeave = () => {
            if (!this.focused && !this.pinned) this.hide();
        };
        this.onFocus = () => {
            this.focused = true;
            if (!this.pinned) this.show(this.selectedIndex);
        };
        this.onBlur = () => {
            this.focused = false;
            if (!this.pinned) this.hide();
        };
        this.onKey = (event) => {
            const actions = {
                ArrowLeft: this.selectedIndex - 1,
                ArrowRight: this.selectedIndex + 1,
                Home: 0,
                End: this.rows.length - 1,
            };
            if (event.key === 'Escape') {
                this.hide();
                event.preventDefault();
            } else if (Object.hasOwn(actions, event.key)) {
                event.preventDefault();
                this.show(actions[event.key]);
            }
        };
        this.onOutside = (event) => {
            if (!surface.contains(event.target) && this.pinned) {
                this.hide();
            }
        };
        surface.addEventListener('pointermove', this.onMove);
        surface.addEventListener('pointerdown', this.onDown);
        surface.addEventListener('pointerup', this.onUp);
        surface.addEventListener('pointercancel', this.onUp);
        surface.addEventListener('pointerleave', this.onLeave);
        surface.addEventListener('focus', this.onFocus);
        surface.addEventListener('blur', this.onBlur);
        surface.addEventListener('keydown', this.onKey);
        document.addEventListener('pointerdown', this.onOutside);
        this.update(config, dates);
        if (typeof ResizeObserver !== 'undefined') {
            this.observer = new ResizeObserver(([entry]) => {
                if (entry.contentRect.width > 0) this.draw();
            });
            this.observer.observe(surface);
        } else {
            this.onResize = () => this.draw();
            window.addEventListener('resize', this.onResize);
        }
    }

    update(config, dates, rows) {
        this.config = config;
        this.rows = rows ?? buildRows(dates, config.series);
        this.selectedIndex = this.rows.findLastIndex((row) => row.values.some(Number.isFinite));
        if (this.selectedIndex < 0) this.selectedIndex = this.rows.length - 1;
        this.surface.setAttribute(
            'aria-label',
            `${config.title}${config.series.some((item) => item.demo) ? ', includes demo data' : ''}. ${formatDate(dates[0])} to ${formatDate(dates.at(-1))}. ${(config.annotations || []).map(event => `${event.label}: ${formatDate(new Date(event.utime * 1000).toISOString(), { seconds: true })} UTC.`).join(' ')}`,
        );
        this.hide();
        this.draw();
    }

    draw() {
        const width = this.surface.clientWidth || 480;
        const height = this.surface.clientHeight || 273;
        const footerHeight = this.surface.querySelector('.chart-average')?.offsetHeight || 0;
        const left = this.config.secondaryOverlay && width < 600 ? 48 : 80;
        const secondary = this.config.series.some((s) => s.axis === 'right');
        const right = width - (secondary ? 80 : 24);
        const top = 27;
        const bottom = height - footerHeight - 41;
        const rewardTop = this.config.secondaryOverlay ? top : bottom - (bottom - top) * 0.27;
        const primaryBottom = secondary && !this.config.secondaryOverlay ? rewardTop - 22 : bottom;
        const [minimum, maximum] = domain(this.config, this.rows);
        const timestamps = this.rows.map((r) => Date.parse(r.date));
        const timeStart = this.config.time ? (this.config.rangeStart ?? timestamps[0]) : timestamps[0];
        const timeEnd = this.config.time ? (this.config.rangeEnd ?? timestamps.at(-1)) : timestamps.at(-1);
        const span = timeEnd - timeStart;
        const timeScale = this.config.time || this.config.round;
        const timeX = (at) => span > 0 ? left + (at - timeStart) / span * (right - left) : (left + right) / 2;
        const bucketBounds = (index) => {
            const date = new Date(timestamps[index]);
            const end = this.config.calendarMonths ? Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)
                : timestamps[index] + this.config.barIntervalSeconds * 1000;
            return visibleBucket(timestamps[index], end, timeStart, timeEnd);
        };
        const intervalBars = this.config.kind.includes('bar') && (this.config.calendarMonths || this.config.barIntervalSeconds > 0);
        const plottedTime = (index) => this.config.barIntervalSeconds > 0 || this.config.calendarMonths
            ? (bucketBounds(index)[0]+bucketBounds(index)[1])/2 : timestamps[index];
        const x = (index) =>
            timeScale && span > 0
                ? timeX(plottedTime(index))
                : left + ((index + 0.5) / this.rows.length) * (right - left);
        const y = (value) => primaryBottom - ((value - minimum) / (maximum - minimum)) * (primaryBottom - top);
        const rewardRows = this.rows.map((row) => ({ values: row.values.filter((_, i) => this.config.series[i].axis === 'right') }));
        const [, rewardMax] = domain({ kind: 'bar', zero: true, integer: this.config.integer }, rewardRows);
        const rewardY = (value) => bottom - value / rewardMax * (bottom - rewardTop);
        const bucketWidth = (index) => span > 0 ? Math.max(0,(bucketBounds(index)[1]-bucketBounds(index)[0])/span*(right-left)*0.68) : 0;
        this.geometry = { width, height, left, right, top, bottom, primaryBottom, x, y, intervalBars, bucketWidth, rewardY };
        this.svg.replaceChildren();
        this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

        const hasReadings = this.rows.some((row) => row.values.some(Number.isFinite));
        const hasPrimary = this.rows.some((row) => row.values.some((v, i) => Number.isFinite(v) && this.config.series[i].axis !== 'right'));
        if (this.config.primaryAxisLabel) {
            this.svg.append(node('text', { x: left, y: top - 8, class: 'axis-label primary-axis-title', fill: this.config.series.find(s => s.axis !== 'right')?.color || 'var(--muted)' }, this.config.primaryAxisLabel));
        }
        if (hasPrimary) {
            const ticks = [minimum, (minimum + maximum) / 2, maximum];
            for (let value of ticks) {
                if (this.config.integer) value = Math.round(value);
                this.svg.append(node('line', { x1: left, x2: right, y1: y(value), y2: y(value), class: 'grid-line' }));
                this.svg.append(
                    node(
                        'text',
                        { x: left - 9, y: y(value) + 3, 'text-anchor': 'end', class: 'axis-label' },
                        axisNumber(value, maximum - minimum, this.config.unit),
                    ),
                );
            }
        }
        if (secondary) {
            this.svg.append(node('text', { x: right, y: rewardTop - 8, 'text-anchor': 'end', class: 'axis-label reward-axis-title', fill: this.config.secondaryOverlay ? this.config.series.find(s => s.axis === 'right').color : 'var(--muted)' }, this.config.secondaryAxisLabel));
            if (rewardRows.some((row) => row.values.some(Number.isFinite))) {
                for (let value of this.config.secondaryOverlay ? [0, rewardMax / 2, rewardMax] : [0, rewardMax]) {
                    if (this.config.integer) value = Math.round(value);
                    if (!this.config.secondaryOverlay) this.svg.append(node('line', { x1: left, x2: right, y1: rewardY(value), y2: rewardY(value), class: 'grid-line' }));
                    this.svg.append(node('text', { x: right + 9, y: rewardY(value) + 3, class: 'axis-label reward-axis-label' }, axisNumber(value, rewardMax, this.config.unit)));
                }
                if (!this.config.secondaryOverlay) this.drawSecondaryBars();
            } else {
                this.svg.append(node('text', { x: right + 9, y: bottom + 3, class: 'axis-label reward-axis-label' }, '—'));
            }
        }
        const axis = node('g', { class: 'axis-label time-axis' });
        this.svg.append(axis);
        const { fontWeight, fontSize, fontFamily } = getComputedStyle(axis);
        axisMeasureContext ??= document.createElement('canvas').getContext('2d');
        if (axisMeasureContext) axisMeasureContext.font = `${fontWeight} ${fontSize} ${fontFamily}`;
        const ticks = timeAxisTicks({
            start: timeStart,
            end: this.config.time && this.config.rangeEnd != null ? timeEnd - 1 : timeEnd,
            left, right, width,
            project: timeScale ? timeX : (at) => x((at - timeStart) / 86400000),
            measure: (label) => axisMeasureContext?.measureText(label).width ?? label.length * 8,
            resolution: this.config.axisResolution ?? (timeScale ? undefined : 'day'),
        });
        for (const tick of ticks) {
            if (tick.mark) axis.append(node('line', { x1: tick.x, x2: tick.x, y1: bottom, y2: bottom + 5, stroke: 'currentColor' }));
            axis.append(node('text', { x: tick.labelX, y: bottom + 22, 'text-anchor': 'middle' }, tick.label));
        }
        if (!hasReadings) {
            this.svg.append(
                node(
                    'text',
                    { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'chart-empty' },
                    this.config.loading ? 'Loading readings…' : this.config.allSeriesHidden ? 'All series hidden' : this.config.emptyMessage || 'No readings in this period',
                ),
            );
        } else if (this.config.kind.includes('bar')) {
            this.drawBars();
            if (this.config.kind === 'stacked-bar' && this.config.series.some(s => s.overlay)) this.drawLines();
        } else if (this.config.kind === 'stacked-area' || this.config.kind === 'stacked-line') { this.drawStack(); this.drawLines(); }
        else this.drawLines();

        const markerStart = this.config.time || !hasReadings
            ? (this.config.rangeStart ?? timestamps[0]) : timestamps[0];
        const markerEnd = this.config.time || !hasReadings
            ? (this.config.rangeEnd ?? timestamps.at(-1) + 86400000) : timestamps.at(-1) + 86400000;
        for (const event of this.config.annotations || []) {
            const at = event.utime * 1000;
            if ((!event.clamp && (at < markerStart || at >= markerEnd)) || markerEnd <= markerStart) continue;
            const mx = left + (Math.max(markerStart, Math.min(markerEnd, at)) - markerStart) / (markerEnd - markerStart) * (right - left);
            const label = at < markerStart ? `← ${event.label} (before range)` : at >= markerEnd ? `${event.label} →` : event.label;
            const marker = node('g', { 'data-event': event.id, class: 'event-marker' });
            marker.append(node('title', {}, `${event.label} · ${formatDate(new Date(at).toISOString(), { seconds: true })} UTC${event.mc == null ? '' : ` · MC ${event.mc}`}`));
            marker.append(node('line', { x1: mx, x2: mx, y1: top, y2: bottom, stroke: event.color, 'stroke-width': 1.5, 'stroke-dasharray': '6 5' }));
            marker.append(node('text', { x: mx + (mx > (left + right) / 2 ? -6 : 6), y: event.position === 'bottom' ? bottom - 8 : top + 14,
                fill: event.color, 'text-anchor': mx > (left + right) / 2 ? 'end' : 'start', class: 'event-marker-label' }, label));
            this.svg.append(marker);
        }

        this.selection = node('g', { visibility: 'hidden' });
        this.svg.append(this.selection);
        if (!this.tooltip.hidden) this.show(this.selectedIndex);
    }

    drawBars() {
        const { x, y, left, right, bottom } = this.geometry;
        const stacked = this.config.kind === 'stacked-bar';
        const defaultWidth = Math.max(2, ((right - left) / this.rows.length) * 0.68);
        this.rows.forEach((row, index) => {
            const width = this.geometry.intervalBars ? this.geometry.bucketWidth(index) : defaultWidth;
            if (width <= 0) return;
            if (stacked && row.total === null) return;
            let base = 0;
            this.config.series.forEach((item, seriesIndex) => {
                const value = row.values[seriesIndex];
                if (item.overlay || value === null) return;
                const upper = stacked ? base + value : value;
                const lower = stacked ? y(base) : bottom;
                this.svg.append(
                    node('rect', {
                        x: x(index) - width / 2,
                        y: y(upper),
                        width,
                        height: Math.max(0, lower - y(upper)),
                        fill: item.color,
                        'fill-opacity': 0.83,
                        rx: 0.8,
                    }),
                );
                base = upper;
            });
        });
    }

    drawLines() {
        const { x, y: primaryY, rewardY, primaryBottom: bottom } = this.geometry;
        this.config.series.forEach((item, seriesIndex) => {
            if (item.axis === 'right' && !this.config.secondaryOverlay) return;
            const y = item.axis === 'right' ? rewardY : primaryY;
            if (this.config.kind.startsWith('stacked') && !item.overlay) return;
            const segments = contiguous(this.rows, (row) => row.values[seriesIndex] !== null);
            for (const segment of segments) {
                const path = segment
                    .map((row, i) =>
                        i && (this.config.kind === 'step' || this.config.step)
                            ? `H${x(row.index)}V${y(row.values[seriesIndex])}`
                            : `${i ? 'L' : 'M'}${x(row.index)},${y(row.values[seriesIndex])}`,
                    )
                    .join(' ');
                if (segment.length > 1 && this.config.kind !== 'dot') {
                    if (this.config.fill && seriesIndex === 0) {
                        this.svg.append(
                            node('path', {
                                d: `${path} L${x(segment.at(-1).index)},${bottom} L${x(segment[0].index)},${bottom} Z`,
                                fill: item.color,
                                'fill-opacity': 0.07,
                            }),
                        );
                    }
                    this.svg.append(node('path', { d: path, class: 'series-line', stroke: item.color }));
                }
                const dots = segment.length === 1 || this.config.kind === 'dot' ? segment : [segment.at(-1)];
                for (const row of dots) {
                    const single = segment.length === 1 || this.config.kind === 'dot';
                    if (single)
                        this.svg.append(
                            node('circle', {
                                cx: x(row.index),
                                cy: y(row.values[seriesIndex]),
                                r: 7,
                                fill: item.color,
                                'fill-opacity': 0.12,
                            }),
                        );
                    this.svg.append(
                        node('circle', {
                            cx: x(row.index),
                            cy: y(row.values[seriesIndex]),
                            r: single ? 3.5 : 2.2,
                            fill: item.color,
                        }),
                    );
                }
            }
        });
    }

    drawSecondaryBars() {
        const { x, rewardY, left, right, bottom } = this.geometry;
        this.rows.forEach((row, index) => {
            const spacing = Math.min(index ? x(index) - x(index - 1) : Infinity,
                index + 1 < this.rows.length ? x(index + 1) - x(index) : Infinity);
            const width = Math.max(0.2, Math.min(28, spacing * 0.68));
            const start = Math.max(left, x(index) - width / 2);
            const end = Math.min(right, x(index) + width / 2);
            this.config.series.forEach((item, i) => {
                if (item.axis !== 'right' || row.values[i] === null) return;
                this.svg.append(node('rect', { x: start, y: rewardY(row.values[i]), width: Math.max(0, end - start),
                    height: bottom - rewardY(row.values[i]), fill: item.color, 'fill-opacity': 0.65, class: 'reward-bar' }));
            });
        });
    }

    drawStack() {
        const { x, y } = this.geometry;
        const segments = contiguous(this.rows, (row) => row.total !== null);
        this.config.series.forEach((item, seriesIndex) => {
            if (item.overlay) return;
            for (const segment of segments) {
                const upper = segment.map((row) => [
                    x(row.index),
                    y(sumReadings(row.values.slice(0, seriesIndex + 1).filter((_, i) => !this.config.series[i].overlay))),
                ]);
                const lower = segment.map((row) => [
                    x(row.index),
                    y(row.values.slice(0, seriesIndex).filter((_, i) => !this.config.series[i].overlay).reduce((sum, v) => sum + v, 0)),
                ]);
                const line = upper.map((point, i) => i && this.config.step ? `H${point[0]}V${point[1]}` : `${i ? 'L' : 'M'}${point.join(',')}`).join(' ');
                const base = lower
                    .reverse()
                    .map((point, i) => i && this.config.step ? `V${point[1]}H${point[0]}` : `L${point.join(',')}`)
                    .join(' ');
                if (this.config.kind !== 'stacked-line') this.svg.append(node('path', { d: `${line} ${base} Z`, fill: item.color, 'fill-opacity': item.fillOpacity ?? 0.24 }));
                this.svg.append(
                    node('path', { d: line, stroke: item.color, class: 'series-line', 'stroke-width': 1.2 }),
                );
                if (this.config.kind === 'stacked-line') {
                    const [cx, cy] = upper.at(-1);
                    this.svg.append(node('circle', { cx, cy, r: segment.length === 1 ? 3.5 : 2.2, fill: item.color }));
                }
            }
        });
    }

    pointerPosition(event) {
        const { left, right } = this.geometry;
        return Math.max(left, Math.min(right, event.clientX - this.surface.getBoundingClientRect().left));
    }

    showAtPointer(event) {
        const { left, right } = this.geometry;
        const position = event.clientX - this.surface.getBoundingClientRect().left;
        if (this.config.round || this.config.time) {
            let best = 0;
            for (let i = 1; i < this.rows.length; i++)
                if (Math.abs(this.geometry.x(i) - position) < Math.abs(this.geometry.x(best) - position)) best = i;
            this.show(best);
        } else this.show(Math.floor(((position - left) / (right - left)) * this.rows.length));
    }

    show(index) {
        this.selectedIndex = Math.max(0, Math.min(this.rows.length - 1, index));
        const row = this.rows[this.selectedIndex];
        const { x, y, top, bottom, width } = this.geometry;
        const position = x(this.selectedIndex);
        this.selection.replaceChildren(
            node('line', { x1: position, x2: position, y1: top, y2: bottom, class: 'chart-cursor' }),
        );
        this.selection.setAttribute('visibility', 'visible');
        let base = 0;
        this.config.series.forEach((item, seriesIndex) => {
            const value = row.values[seriesIndex];
            if (value === null) return;
            if (!item.overlay) base = this.config.kind.startsWith('stacked') ? base + value : value;
            if ((item.axis !== 'right' || this.config.secondaryOverlay) && !this.config.kind.includes('bar') && (item.overlay || !this.config.kind.startsWith('stacked') || row.total !== null)) {
                this.selection.append(
                    node('circle', {
                        cx: position,
                        cy: item.axis === 'right' ? this.geometry.rewardY(value) : y(item.overlay ? value : base),
                        r: 3.2,
                        fill: item.color,
                        stroke: '#fff',
                        'stroke-width': 1.5,
                    }),
                );
            }
        });

        this.tooltip.replaceChildren(html('strong', 'tooltip-date', this.config.periodLabel?.(row.date) ?? formatDate(row.date, { seconds: this.config.id === 'supply' || this.config.id === 'activated_wallets' || this.config.round })));
        const tooltipSeries = [...this.config.series];
        const exactFor = item => item.ordered ? item.exactByIndex?.[this.selectedIndex] : item.exact?.[row.date];
        const rawShareTotal = this.config.tooltipShare ? exactFor(this.config.series.find(s => s.overlay) || {}) : null;
        if (this.config.id === 'accounts') tooltipSeries.reverse();
        if (this.config.tooltipSort === 'value-desc') tooltipSeries.sort((a, b) => {
            // Only the tooltip changes order. Stack geometry and legend remain
            // stable, and the independent Total stays below the categories.
            if (Boolean(a.overlay) !== Boolean(b.overlay)) return a.overlay ? 1 : -1;
            const ae = exactFor(a), be = exactFor(b);
            if (typeof ae === 'string' && /^\d+$/.test(ae) && typeof be === 'string' && /^\d+$/.test(be)) {
                const av = BigInt(ae), bv = BigInt(be);
                return av === bv ? 0 : av > bv ? -1 : 1;
            }
            const av = row.values[this.config.series.indexOf(a)], bv = row.values[this.config.series.indexOf(b)];
            return av === null ? (bv === null ? 0 : 1) : bv === null ? -1 : bv - av;
        });
        tooltipSeries.forEach((item) => {
            const seriesIndex = this.config.series.indexOf(item);
            const entry = html('div', `tooltip-row${item.overlay ? ' tooltip-total' : ''}`);
            const label = html(item.emphasis ? 'strong' : 'span', 'tooltip-label');
            const swatch = html('span', 'swatch');
            swatch.style.setProperty('--series-color', item.color);
            label.append(swatch, document.createTextNode(item.label));
            if (item.demo) label.append(demoMark());
            const exact = exactFor(item);
            const share = this.config.tooltipShare ? tooltipShare(exact, rawShareTotal, this.config.tooltipShare === 'decimal') : '';
            entry.append(
                label,
                html(
                    'span',
                    'tooltip-value',
                    (exact != null
                         ? `${formatTooltipExact(exact)} ${this.config.unit}`
                        : formatValue(row.values[seriesIndex], this.config.unit)).trimEnd() + share,
                ),
            );
            this.tooltip.append(entry);
        });
        if (this.config.kind.startsWith('stacked') && !this.config.series.some(s => s.overlay)) {
            const total = html('div', 'tooltip-row tooltip-total');
            const exact = exactStackTotal(this.config.series, row.date, this.selectedIndex);
            total.append(
                html('span', '', this.config.stackTotalLabel || 'Total'),
                html('span', 'tooltip-value', exact === null ? formatValue(row.total, this.config.unit) : `${formatTooltipExact(exact)} ${this.config.unit}`),
            );
            this.tooltip.append(total);
        }
        if (this.config.note) this.tooltip.append(html('p', 'tooltip-note', this.config.note));
        const detailSeries = this.config.series.find((s) => s.details?.[row.date]);
        const detail = detailSeries?.ordered ? detailSeries.detailsByIndex?.[this.selectedIndex] : detailSeries?.details[row.date];
        if (detail) this.tooltip.append(html('p', 'tooltip-note', detail));
        this.tooltip.hidden = false;
        const tooltipWidth = this.tooltip.offsetWidth;
        const tooltipHeight = this.tooltip.offsetHeight;
        const preferred = position > width / 2 ? position - tooltipWidth - 12 : position + 12;
        this.tooltip.style.left = `${Math.max(8, Math.min(width - tooltipWidth - 8, preferred))}px`;
        this.tooltip.style.top = `${Math.max(8, Math.min(15, this.surface.clientHeight - tooltipHeight - 8))}px`;
    }

    hide() {
        this.pinned = false;
        this.tooltip.classList.remove('pinned');
        this.tooltip.hidden = true;
        if (this.selection) this.selection.setAttribute('visibility', 'hidden');
    }

    pin() {
        this.pinned = true;
        this.tooltip.classList.add('pinned');
    }

    destroy() {
        this.observer?.disconnect();
        if (this.onResize) window.removeEventListener('resize', this.onResize);
        this.surface.removeEventListener('pointermove', this.onMove);
        this.surface.removeEventListener('pointerdown', this.onDown);
        this.surface.removeEventListener('pointerup', this.onUp);
        this.surface.removeEventListener('pointercancel', this.onUp);
        this.surface.removeEventListener('pointerleave', this.onLeave);
        this.surface.removeEventListener('focus', this.onFocus);
        this.surface.removeEventListener('blur', this.onBlur);
        this.surface.removeEventListener('keydown', this.onKey);
        document.removeEventListener('pointerdown', this.onOutside);
    }
}
