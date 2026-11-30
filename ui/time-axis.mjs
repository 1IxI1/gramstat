const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 365.2425 * DAY / 12; // For choosing a step only; positions use UTC calendar months.
const LABEL_SPACING = 76;
const YEAR_LABEL_SPACING = 60;
const LABEL_GAP = 10;
const EDGE_PADDING = 8;

const steps = [
    [SECOND, [1, 2, 5, 10, 15, 30]],
    [MINUTE, [1, 2, 5, 10, 15, 30]],
    [HOUR, [1, 2, 3, 4, 6, 12]],
    [DAY, [1, 2, 3]],
    [WEEK, [1, 2]],
    [MONTH, [1, 2, 3, 6, 12, 24, 36, 60, 120, 240]],
].flatMap(([unit, counts]) => counts.map(count => ({ unit, count, duration: unit * count })));

const utc = options => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const day = { day: 'numeric', month: 'short' };
const minute = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const formats = {
    day: utc(day),
    datedDay: utc({ ...day, year: 'numeric' }),
    month: utc({ month: 'short' }),
    datedMonth: utc({ month: 'short', year: 'numeric' }),
    year: utc({ year: 'numeric' }),
    minute: utc(minute),
    second: utc({ ...minute, second: '2-digit' }),
};

function calendarMarks(start, end, { unit, count, duration }) {
    const marks = [];
    if (unit === MONTH) {
        const date = new Date(start);
        const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
        for (let index = Math.ceil(month / count) * count; ; index += count) {
            const at = Date.UTC(Math.floor(index / 12), index % 12, 1);
            if (at > end) break;
            if (at >= start) marks.push({ at });
        }
    } else {
        const offset = unit === WEEK ? 4 * DAY : 0; // Monday 5 Jan 1970.
        const first = offset + Math.ceil((start - offset) / duration) * duration;
        for (let at = first; at <= end; at += duration) marks.push({ at });
    }
    return marks;
}

function labelFor(mark, previous, step, crossesYear) {
    const date = new Date(mark.at);
    const newYear = !previous || date.getUTCFullYear() !== new Date(previous.at).getUTCFullYear();
    if (!mark.boundary && step.unit === MONTH) {
        if (step.count >= 12) return formats.year.format(date);
        return formats[newYear ? 'datedMonth' : 'month'].format(date);
    }
    if (step.unit >= DAY) return formats[newYear ? 'datedDay' : 'day'].format(date);

    const clock = formats[step.unit === SECOND ? 'second' : 'minute'].format(date);
    const newDay = !previous || Math.floor(mark.at / DAY) !== Math.floor(previous.at / DAY);
    if (!newDay) return clock;
    const dateFormat = crossesYear && newYear ? 'datedDay' : 'day';
    return `${formats[dateFormat].format(date)}, ${clock}`;
}

export function timeAxisTicks({ start, end, left, right, width, project, measure, resolution }) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || right <= left) return [];
    const minimum = { month: MONTH, day: DAY, hour: HOUR }[resolution] ?? SECOND;
    const span = end - start;
    const minimumStep = Math.max(minimum, span > 2 * DAY ? DAY : SECOND);
    const firstStep = steps.findIndex(step => {
        const spacing = step.unit === MONTH && step.count >= 12 ? YEAR_LABEL_SPACING : LABEL_SPACING;
        return step.duration >= minimumStep && step.duration * (right - left) >= span * spacing;
    });
    // If the range exceeds even the coarsest step, try that step.
    const candidates = steps.slice(firstStep);
    const crossesYear = new Date(start).getUTCFullYear() !== new Date(end).getUTCFullYear();

    function layout(marks, step) {
        const ticks = [];
        let previousRight = -Infinity;
        for (const mark of marks) {
            const label = labelFor(mark, ticks.at(-1), step, crossesYear);
            const half = measure(label) / 2;
            const x = project(mark.at);
            const labelX = Math.max(EDGE_PADDING + half, Math.min(x, width - EDGE_PADDING - half));
            if (labelX + half > width - EDGE_PADDING || labelX - half < previousRight + LABEL_GAP) return null;
            ticks.push({ at: mark.at, x, labelX, label, mark: !mark.contextOnly });
            previousRight = labelX + half;
        }
        return ticks;
    }

    function withBoundaries(marks, step, ticks) {
        if (resolution === 'month') return ticks;
        const precision = step.unit >= DAY ? DAY : step.unit === SECOND ? SECOND : MINUTE;
        for (const at of [start, end]) {
            if (marks.some(mark => Math.floor(mark.at / precision) === Math.floor(at / precision) ||
                Math.abs(project(mark.at) - project(at)) < LABEL_SPACING * 0.7)) continue;
            const expanded = [...marks, { at, boundary: true }].sort((a, b) => a.at - b.at);
            const placed = layout(expanded, step);
            if (placed) { marks = expanded; ticks = placed; }
        }
        return ticks;
    }

    for (const step of candidates) {
        const marks = calendarMarks(start, end, step);
        if (!marks.length) break;
        const ticks = layout(marks, step);
        if (ticks) return withBoundaries(marks, step, ticks);
    }

    if (resolution === 'month') {
        const monthly = steps.find(step => step.unit === MONTH);
        const months = calendarMarks(start, end, monthly);
        // If there is no month boundary in view, label the bucket without drawing a tick.
        const center = months[Math.floor(months.length / 2)] ?? { at: start + (end - start) / 2, contextOnly: true };
        return layout([center], monthly) ?? [];
    }
    return withBoundaries([], candidates[0], []);
}
