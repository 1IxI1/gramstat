import { CATALOGUE } from './catalogue.mjs';
import { readObservedMetrics, expandActivityColumns, monthlyActivity, supplySeries, inflationSeries, accountsSeries, walletSeries, dailyAverage, rangeDurationLabel, observationPeriodLabel } from './data.mjs';
import { BINARY_TYPE, decodeColumns } from './wire.mjs';
import { TimeChart, buildRows, formatDate, formatSummary } from './charts.mjs';
import { createWalletRegistry } from './wallet-registry.mjs';
import { createStakeRegistry } from './stake-registry.mjs';
import { ACTION_TYPES, excludedActionTypes, totalActionSeries, createActionLegend } from './action-types.mjs';
import { activationSelection, writeActivationSelection, activationSeries, activationTotal, createActivationLegend } from './wallet-activations.mjs';
import { ValidatorMap } from './validator-map.mjs';
import { AccountTypes } from './account-types.mjs';
import { RANGE_PRESETS, inputTime, displayTime, indexedTime, resolveTimeRange, defaultTimeRange, timeRangeLabel, timeRangeFromURL, writeTimeRange } from './time-ranges.mjs';

const $ = (id) => document.getElementById(id);
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let preferredTheme;
try { preferredTheme = localStorage.getItem('gramstat-theme'); } catch {}
function applyTheme() {
    const dark = preferredTheme === 'dark' || (preferredTheme !== 'light' && systemTheme.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('theme-toggle').setAttribute('aria-pressed', String(dark));
    $('theme-toggle').textContent = dark ? '☀' : '☾';
    $('theme-toggle').title = dark ? 'Switch to light theme' : 'Switch to dark theme';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#10161f' : '#ffffff';
}
applyTheme();
systemTheme.addEventListener('change', applyTheme);
$('theme-toggle').addEventListener('click', () => {
    preferredTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('gramstat-theme', preferredTheme); } catch {}
    applyTheme();
});
window.addEventListener('storage', event => {
    if (event.key === 'gramstat-theme' || event.key === null) {
        preferredTheme = event.newValue;
        applyTheme();
    }
});
const cards = new Map();
const visibleCharts = CATALOGUE.filter(chart => !chart.hidden);
let excludedActions = excludedActionTypes(new URLSearchParams(location.search));
let selectedWallets = activationSelection(new URLSearchParams(location.search));
const pageLinks = [...document.querySelectorAll('.page-navigation a')];
const chartPage = (id) => {
    const definition = visibleCharts.find((chart) => chart.id === id);
    return definition && (definition.section === 'validator' || (definition.section === 'gram' && !['accounts', 'transactions'].includes(id))) ? 'tokenomics' : 'activity';
};
const chartIdFromHash = () => {
    if (!location.hash.startsWith('#chart-')) return null;
    const id = location.hash.slice('#chart-'.length);
    return visibleCharts.some((chart) => chart.id === id) ? id : null;
};
const pageFromURL = () => {
    const anchored = chartIdFromHash();
    if (anchored) return chartPage(anchored);
    const params = new URLSearchParams(location.search);
    if (params.has('chart') && visibleCharts.some((chart) => chart.id === params.get('chart'))) return chartPage(params.get('chart'));
    return params.get('page') === 'tokenomics' ? 'tokenomics' : 'activity';
};
let currentPage;
let requestPageRounds;
let activeAnchorId = null;
let highlightedCard = null;
function syncChartAnchor(scroll = false, force = false) {
    const id = chartIdFromHash();
    if (id && currentPage !== chartPage(id)) showPage(chartPage(id));
    const card = id ? cards.get(id)?.card : null;
    if (id !== activeAnchorId || force) {
        highlightedCard?.classList.remove('chart-linked');
        highlightedCard = card;
        card?.classList.add('chart-linked');
    }
    activeAnchorId = id;
    if (scroll && card && !expandedDialog.open) card.scrollIntoView({ block: 'start', behavior: 'instant' });
}
function syncPageLinks(page) {
    for (const link of pageLinks) {
        const selected = link.dataset.page === page;
        if (selected) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
        const url = new URL(location.href);
        url.searchParams.set('page', link.dataset.page);
        url.searchParams.delete('chart');
        url.hash = '';
        link.href = url;
    }
}
function showPage(page, scroll = false) {
    const changed = currentPage && currentPage !== page;
    currentPage = page;
    for (const name of ['activity', 'tokenomics']) $(`page-${name}`).hidden = name !== page;
    document.querySelector('.skip-link').href = page === 'activity' ? '#accounts-section' : '#gram-and-ton';
    syncPageLinks(page);
    $('time-picker').open = false;
    if (changed) {
        if (page === 'tokenomics') requestPageRounds?.();
        render();
    }
    if (scroll) window.scrollTo({ top: 0, behavior: 'instant' });
}
showPage(pageFromURL());
for (const link of pageLinks) link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (link.dataset.page === currentPage && !expandedId && !location.hash) return;
    const url = new URL(location.href);
    url.searchParams.set('page', link.dataset.page);
    url.searchParams.delete('chart');
    url.hash = '';
    history.pushState(null, '', url);
    syncExpandedChart(false);
    showPage(link.dataset.page, true);
    syncChartAnchor();
});
let readings;
let roundReadings;
let chainError = '';
let loading = true;
const pendingCharts = new Set();
let requestId = 0;
let controller;
let coverage = [];
let supplyData;
let supplyError = '';
let inflationData;
let inflationError = '';
let accountsData;
let accountsError = '';
let walletsData;
let walletsError = '';
const activityModes = ['hourly', 'daily', 'monthly'];
const activityFromURL = () => activityModes.includes(new URLSearchParams(location.search).get('activity')) ? new URLSearchParams(location.search).get('activity') : 'daily';
let activityMode = activityFromURL();
const activityTabs = [];
let activityRequest = 0;
let activityController;
let activityLoading = false;
let activityError = '';
let rangeLoad = Promise.resolve();
const sectionModeFromURL = () => new URLSearchParams(location.search).get('activityInterval') === 'monthly' ? 'monthly' : 'daily';
let sectionMode = sectionModeFromURL();
let sectionReadings;
let dailyActivityReadings;
let monthlyActivityReadings;
let activitySource;
let sectionLoading = false;
let sectionError = '';
const sectionTabs = [...$('activity-interval').querySelectorAll('button')];

function syncSectionTabs() {
    for (const tab of sectionTabs) {
        const selected = tab.dataset.mode === sectionMode;
        tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1;
    }
    $('activity-charts').setAttribute('aria-labelledby', `activity-section-${sectionMode}`);
}

function selectSectionMode(mode) {
    if (sectionMode === mode) return;
    sectionMode = mode;
    syncSectionTabs();
    const url = new URL(location.href);
    url.searchParams.set('activityInterval', mode);
    history.pushState(null, '', url);
    loadSectionActivity();
}

for (const [i, tab] of sectionTabs.entries()) {
    tab.onclick = () => selectSectionMode(tab.dataset.mode);
    tab.onkeydown = (event) => {
        const index = ['ArrowLeft', 'ArrowRight'].includes(event.key) ? 1-i : event.key === 'Home' ? 0 : event.key === 'End' ? 1 : -1;
        if (index < 0) return;
        event.preventDefault(); sectionTabs[index].focus(); selectSectionMode(sectionTabs[index].dataset.mode);
    };
}

function selectedActivityReadings() {
    if (!dailyActivityReadings || sectionMode !== 'monthly') return dailyActivityReadings;
    const { from, to } = dailyActivityReadings.period;
    const fullMonths = activitySource.period.from === from && activitySource.period.to === to;
    return monthlyActivityReadings ??= monthlyActivity(activitySource, fullMonths ? dailyActivityReadings : undefined);
}

function loadSectionActivity() {
    sectionLoading = pendingCharts.has('activity');
    sectionReadings = selectedActivityReadings();
    render('activity');
}

function selectActivity(mode) {
    if (mode === activityMode) return;
    activityMode = mode;
    syncActivityTabs();
    const url = new URL(location.href);
    url.searchParams.set('activity', mode);
    history.pushState(null, '', url);
    loadActivity();
}

async function loadActivity() {
    const id = ++activityRequest;
    activityController?.abort();
    activityLoading = true;
    activityError = '';
    render('wallets', false, 'active_wallets_daily');
    // A range load shares the eight reader slots. Wait for it without
    // restarting it, then fetch only the newly selected wallet view.
    await rangeLoad;
    if (id !== activityRequest || !activeRange) return;
    const request = new AbortController();
    activityController = request;
    const timeout = setTimeout(() => request.abort(), 25000);
    const mode = activityMode;
    const params = new URLSearchParams({
        from: new Date(activeRange.from).toISOString().replace('.000Z', 'Z'),
        to: new Date(activeRange.to).toISOString().replace('.000Z', 'Z'),
        activity: mode,
        maxPoints: pointBudget('active_wallets_daily'),
    });
    try {
        const data = await getJSON(`/api/v1/wallets?${params}`, request.signal);
        if (id !== activityRequest) return;
        // Retain the other wallet charts and their publication snapshot.
        walletsData = walletsData ? { ...walletsData, active: data.active } : data;
    } catch (e) {
        if (id === activityRequest) activityError = `Active wallets unavailable: ${e.message}`;
    } finally {
        clearTimeout(timeout);
        if (id === activityRequest) {
            activityLoading = false;
            render('wallets', false, 'active_wallets_daily');
        }
    }
}

function syncActivityTabs() {
    for (const tab of activityTabs) {
        const selected = tab.dataset.mode === activityMode;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
    }
    const surface = cards.get('active_wallets_daily')?.chart.surface;
    surface?.setAttribute('aria-labelledby', `activity-${activityMode}`);
}
let validatorsError = '';
let activeRange;
let rangeChoice = timeRangeFromURL(new URLSearchParams(location.search));
const recentRanges = [];
let calendarMonth;
let calendarStart = null;
let calendarView = 'days';
const calendarMinimumYear = 2019;
const monthName = (year, month) => new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month, 1)));
const decadeStart = (year) => Math.floor((year - 1) / 10) * 10 + 1;

function drawCalendar() {
    if (!calendarMonth) return;
    const year = calendarMonth.getUTCFullYear();
    const month = calendarMonth.getUTCMonth();
    const current = new Date();
    const latestYear = current.getUTCFullYear();
    const latestMonth = current.getUTCMonth();
    $('calendar-month').textContent = monthName(year, month);
    $('calendar-year').textContent = String(year);
    $('calendar-decade').textContent = `${decadeStart(year)} – ${decadeStart(year) + 9}`;
    $('calendar-month').hidden = $('calendar-year').hidden = calendarView === 'years';
    $('calendar-decade').hidden = calendarView !== 'years';
    document.querySelector('.calendar-weekdays').hidden = calendarView !== 'days';
    $('calendar-days').hidden = calendarView !== 'days';
    $('calendar-choices').hidden = calendarView === 'days';
    $('calendar-prev').disabled = calendarView === 'days' ? year === calendarMinimumYear && month === 0
        : calendarView === 'months' ? year === calendarMinimumYear : decadeStart(year) <= calendarMinimumYear;
    $('calendar-next').disabled = calendarView === 'days' ? year === latestYear && month === latestMonth
        : calendarView === 'months' ? year === latestYear : decadeStart(year) + 10 > latestYear;
    if (calendarView !== 'days') {
        const years = calendarView === 'years';
        $('calendar-choices').setAttribute('aria-label', years ? 'Choose calendar year' : 'Choose calendar month');
        $('calendar-choices').replaceChildren(...Array.from({length: years ? 10 : 12}, (_, i) => {
            const choice = years ? decadeStart(year) + i : i;
            const b = element('button', '', years ? String(choice) : monthName(year, choice));
            b.type = 'button';
            b.setAttribute('aria-pressed', String(choice === (years ? year : month)));
            b.disabled = years ? choice < calendarMinimumYear || choice > latestYear : year === latestYear && choice > latestMonth;
            b.onclick = () => {
                calendarMonth = new Date(Date.UTC(years ? choice : year, years ? month : choice, 1));
                calendarView = years ? 'months' : 'days';
                drawCalendar();
            };
            return b;
        }));
        return;
    }
    const first = Date.UTC(calendarMonth.getUTCFullYear(), calendarMonth.getUTCMonth(), 1);
    const offset = (new Date(first).getUTCDay() + 6) % 7;
    const start = Date.parse(`${$('from').value.slice(0,10)}T00:00:00Z`);
    const end = Date.parse(`${$('to').value.slice(0,10)}T00:00:00Z`);
    const ceiling = Date.parse(`${new Date().toISOString().slice(0,10)}T00:00:00Z`);
    $('calendar-days').replaceChildren(...Array.from({length:42}, (_,i) => {
        const ms = first + (i - offset) * 86400000;
        const date = new Date(ms);
        const b = element('button', '', String(date.getUTCDate())); b.type='button';
        b.setAttribute('aria-label', date.toISOString().slice(0,10));
        b.classList.toggle('outside', date.getUTCMonth() !== calendarMonth.getUTCMonth());
        b.classList.toggle('selected', ms >= start && ms <= end);
        b.classList.toggle('edge', ms === start || ms === end);
        b.setAttribute('aria-pressed', String(ms >= start && ms <= end));
        b.disabled = ms > ceiling || ms < Date.parse('2019-01-01T00:00:00Z');
        b.onclick = () => {
            if (calendarStart === null) {
                calendarStart = ms;
                $('from').value = inputTime(ms); $('to').value = inputTime(ms + 86400000 - 1000);
                $('calendar-help').textContent = 'Now choose the end date.';
            } else {
                $('from').value = inputTime(Math.min(calendarStart, ms));
                $('to').value = inputTime(Math.max(calendarStart, ms) + 86400000 - 1000);
                calendarStart = null;
                $('calendar-help').textContent = 'Choose a start date, then an end date.';
            }
            drawCalendar();
        };
        return b;
    }));
}

function setRange(from, to, remember = true) {
    applyRangeChoice({ kind: 'absolute', from, to, completeDays: $('complete-days').checked }, { remember });
}

function syncRangeControls(range = activeRange) {
    if (!range || !rangeChoice) return;
    $('from').value = inputTime(range.from);
    $('to').value = inputTime(range.to - 1000);
    $('range-label').textContent = timeRangeLabel(rangeChoice, range);
    $('range-complete').hidden = !rangeChoice.completeDays;
    $('complete-days').checked = rangeChoice.completeDays;
    const live = rangeChoice.kind !== 'absolute' && !rangeChoice.completeDays;
    accountTypes.setLiveRange(live);
    $('range-bounds').textContent = `${displayTime(range.from)} — ${displayTime(range.to - 1000)}${live ? ' (now)' : ''} UTC`;
    syncIndexedTime();
    for (const b of $('range-presets').children) b.setAttribute('aria-pressed', String(rangeChoice.kind === 'relative' && Number(b.dataset.seconds) === rangeChoice.seconds));
    $('range-all').setAttribute('aria-pressed', String(rangeChoice.kind === 'all'));
}

function syncIndexedTime() {
    const latest = indexedTime(coverage);
    $('range-data-through').textContent = latest === null ? 'Data through: unavailable' : `Data through: ${displayTime(latest)} UTC`;
}

function applyRangeChoice(choice, { remember = true, historyMode, keepOpen = false } = {}) {
    let range;
    try {
        // Keep the requested end when excluding partial days, but normalize
        // absolute links/recents to the same supported bounds as the inputs.
        if (choice.kind === 'absolute') choice = { ...choice, ...resolveTimeRange({ ...choice, completeDays: false }, coverage) };
        range = resolveTimeRange(choice, coverage);
    }
    catch (e) {
        $('range-error').textContent = e.message;
        $('complete-days').checked = rangeChoice?.completeDays ?? false;
        if (!$('time-picker').open) warning(e.message);
        return false;
    }
    rangeChoice = choice;
    syncRangeControls(range);
    $('range-error').textContent = '';
    const url = new URL(location.href);
    writeTimeRange(url.searchParams, choice);
    if (historyMode !== 'none' && url.href !== location.href) {
        // Initial coverage selection defines the current view; user selections
        // create history entries immediately, independently of fetch completion.
        if (historyMode !== 'replace' && activeRange) history.pushState(null, '', url);
        else history.replaceState(null, '', url);
    }
    syncPageLinks(currentPage);
    if (!keepOpen) $('time-picker').open = false;
    else drawCalendar();
    if (remember) {
        if (!recentRanges.some(r => JSON.stringify(r.choice) === JSON.stringify(choice))) recentRanges.unshift({ choice, range });
        recentRanges.splice(5);
        $('recent-ranges').replaceChildren(...recentRanges.map(({ choice: r, range }) => {
            const b = element('button', '', `${timeRangeLabel(r, range)}${r.completeDays ? ' · Complete days' : ''}`);
            b.type = 'button';
            b.onclick = () => loadLatest(r, { remember: false });
            return b;
        }));
    }
    load();
    return true;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function writeChartDescription(target, definition) {
    let parts = [definition.description];
    for (const [terms, tag] of [[definition.descriptionStrong, 'strong'], [definition.descriptionEmphasis, 'em']]) {
        for (const term of Array.isArray(terms) ? terms : [terms]) {
            if (!term) continue;
            parts = parts.flatMap(part => typeof part === 'string'
                ? part.split(term).flatMap((text, i) => i ? [element(tag, '', term), text] : [text])
                : [part]);
        }
    }
    target.replaceChildren(...parts);
}

const walletRegistry = createWalletRegistry(element);
const stakeRegistry = createStakeRegistry(element);
const validatorMap = new ValidatorMap($('validator-map'));

for (const definition of visibleCharts) {
    const card = element('article', `chart-card ${definition.layout || ''}`);
    card.id = `chart-${definition.id}`;
    const heading = element('div', 'chart-heading');
    const title = element('h3', '', definition.title);
    title.id = `title-${definition.id}`;
    const anchor = element('a', 'chart-anchor', '#');
    anchor.href = `#${card.id}`;
    anchor.setAttribute('aria-label', `Link to ${definition.title}`);
    anchor.title = `Link to ${definition.title}`;
    anchor.addEventListener('click', () => {
        if (location.hash === anchor.getAttribute('href')) syncChartAnchor(true, true);
    });
    title.append(anchor);
    const expand = element('button', 'chart-expand', '⛶');
    expand.type = 'button';
    expand.setAttribute('aria-label', `Expand ${definition.title}`);
    expand.setAttribute('aria-haspopup', 'dialog');
    expand.title = 'Expand chart';
    expand.onclick = () => navigateChart(expandedId === definition.id ? null : definition.id);
    heading.append(title);
    const readout = element('div', definition.section === 'wallet' ? 'readout wallet-readout' : 'readout');
    const value = element('span', 'readout-value', '—');
    const detail = element('span', 'readout-detail');
    readout.append(value, element('span', 'readout-unit', definition.unit), detail);
    let secondaryValue;
    if (definition.id === 'validator_geo') {
        readout.classList.add('geo-readout');
        const primaryUnit = readout.querySelector('.readout-unit');
        primaryUnit.textContent = 'located validators';
        secondaryValue = element('span', 'readout-value', '—');
        const primary = element('span', 'geo-metric');
        const secondary = element('span', 'geo-metric');
        primary.append(value, primaryUnit);
        secondary.append(secondaryValue, element('span', 'readout-unit', 'countries'));
        readout.replaceChildren(primary, element('span', 'readout-separator', '·'), secondary, detail);
    }
    const surface = element('div', 'chart-surface');
    if (definition.emptyMessage) {
        surface.classList.add('has-explanation');
        const explanation = element('div', 'chart-explanation');
        explanation.append(element('strong', '', definition.emptyMessage.title), element('p', '', definition.emptyMessage.text));
        surface.append(explanation);
    }
    if (definition.id === 'active_wallets_daily') {
        const tabs = element('div', 'activity-tabs');
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Active wallets interval');
        surface.id = 'active-wallets-panel';
        surface.setAttribute('role', 'tabpanel');
        for (const [i, mode] of activityModes.entries()) {
            const tab = element('button', '', mode[0].toUpperCase() + mode.slice(1));
            tab.type = 'button'; tab.id = `activity-${mode}`; tab.dataset.mode = mode;
            tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', surface.id);
            tab.onclick = () => selectActivity(mode);
            tab.onkeydown = (e) => {
                const index = e.key === 'ArrowRight' ? (i + 1) % 3 : e.key === 'ArrowLeft' ? (i + 2) % 3 : e.key === 'Home' ? 0 : e.key === 'End' ? 2 : -1;
                if (index < 0) return;
                e.preventDefault(); activityTabs[index].focus(); selectActivity(activityModes[index]);
            };
            activityTabs.push(tab); tabs.append(tab);
        }
        heading.append(tabs);
    }
    surface.append(expand);
    let average;
    let averageValue;
    if (definition.showAverage !== false && (definition.averageUnit || definition.section === 'activity' || definition.activityAverage)) {
        average = element('div', 'chart-average');
        if (definition.section === 'activity' || definition.activityAverage) average.classList.add('activity-average');
        const dot = element('span', 'average-dot');
        dot.style.backgroundColor = definition.series[0].color;
        dot.setAttribute('aria-hidden', 'true');
        averageValue = element('span', '', 'Avg: —');
        average.append(dot, averageValue);
        surface.append(average);
    }
    const legend = element('div', 'chart-legend');
    const status = element('p', 'chart-status');
    card.append(heading, readout, surface, legend, status);
    if (definition.collapseDescription) {
        status.hidden = true;
        const details = element('div', 'chart-method');
        const preview = element('p', 'chart-status', definition.descriptionPreview);
        const toggle = element('button', 'chart-method-link', 'Show details');
        const description = element('p', 'chart-status chart-method-description');
        description.id = `method-${definition.id}`;
        description.hidden = true;
        writeChartDescription(description, definition);
        toggle.type = 'button';
        toggle.setAttribute('aria-controls', description.id);
        toggle.setAttribute('aria-expanded', 'false');
        toggle.onclick = () => {
            description.hidden = !description.hidden;
            toggle.setAttribute('aria-expanded', String(!description.hidden));
            toggle.textContent = description.hidden ? 'Show details' : 'Hide details';
        };
        if (definition.descriptionPreview) preview.append(' ');
        preview.append(toggle);
        details.append(preview, description);
        card.append(details);
    }
    if (definition.registryTerm) card.append(walletRegistry.description(definition));
    if (definition.stakeRegistry) card.append(stakeRegistry.button());
    const grid = $(definition.container || `${definition.section}-charts`);
    if (definition.row && !$(definition.row)) {
        const row = element('div', 'chart-row');
        row.id = definition.row;
        grid.append(row);
    }
    (definition.row ? $(definition.row) : grid).append(card);
    const chart = definition.emptyMessage ? null : new TimeChart(surface, { ...definition, series: [], loading }, [new Date().toISOString().slice(0, 10)]);
    cards.set(definition.id, { definition, value, secondaryValue, detail, legend, status, surface, chart, card, expand, heading, average, averageValue });
}

const accountTypes = new AccountTypes($('accounts-charts'));
const expandedDialog = element('dialog', 'expanded-chart');
document.body.append(expandedDialog);
let expandedId = null;
let chartPlaceholder;

function navigateChart(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set('chart', id);
    else url.searchParams.delete('chart');
    history.pushState(null, '', url);
    syncExpandedChart();
}

function syncExpandedChart(reload = true) {
    const requested = new URLSearchParams(location.search).get('chart');
    const anchored = chartIdFromHash();
    const id = cards.has(requested) && (!anchored || anchored === requested) ? requested : null;
    if (id === expandedId) return;
    const previous = cards.get(expandedId);
    if (previous) {
        expandedDialog.close();
        chartPlaceholder.replaceWith(previous.card);
        previous.surface.append(previous.expand);
        previous.expand.textContent = '⛶';
        previous.expand.setAttribute('aria-label', `Expand ${previous.definition.title}`);
        previous.expand.title = 'Expand chart';
    }
    expandedId = id;
    document.body.classList.toggle('chart-expanded', Boolean(id));
    if (id) {
        const state = cards.get(id);
        chartPlaceholder = document.createComment(`chart-${id}`);
        state.card.before(chartPlaceholder);
        expandedDialog.append(state.card);
        state.heading.append(state.expand);
        expandedDialog.setAttribute('aria-labelledby', `title-${id}`);
        state.expand.textContent = '×';
        state.expand.setAttribute('aria-label', `Close ${state.definition.title}`);
        state.expand.title = 'Close chart (Esc)';
        expandedDialog.showModal();
        state.expand.focus({ preventScroll: true });
    } else previous?.expand.focus({ preventScroll: true });
    // Supply's point budget follows its new plot width.
    if (reload && readings && ([id, previous?.definition.id].some((name) => ['supply', 'inflation', 'accounts', 'activated_wallets', 'active_wallets_daily'].includes(name)))) load();
}

expandedDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    navigateChart(null);
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !expandedDialog.open || walletRegistry.dialog.open || stakeRegistry.dialog.open || accountTypes.panel.open || accountTypes.expanded.open || expandedDialog.querySelector('.action-legend[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    navigateChart(null);
}, true);
expandedDialog.addEventListener('click', (event) => {
    if (event.target !== expandedDialog) return;
    const r = expandedDialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) navigateChart(null);
});
document.addEventListener('click', (event) => {
    if (!event.target.closest('.chart-anchor')) highlightedCard?.classList.remove('chart-linked');
});
window.addEventListener('hashchange', () => {
    showPage(pageFromURL());
    syncExpandedChart(false);
    syncChartAnchor(true);
});
window.addEventListener('popstate', () => {
    const q = new URLSearchParams(location.search);
    excludedActions = excludedActionTypes(q);
    selectedWallets = activationSelection(q);
    showPage(pageFromURL());
    const choice = timeRangeFromURL(q);
    const changedActivity = activityMode !== activityFromURL();
    activityMode = activityFromURL();
    const changedSection = sectionMode !== sectionModeFromURL();
    sectionMode = sectionModeFromURL();
    syncActivityTabs();
    syncSectionTabs();
    if (JSON.stringify(choice) !== JSON.stringify(rangeChoice)) {
        syncExpandedChart(false);
        loadLatest(choice, { remember: false, historyMode: 'none' });
    } else if (changedActivity || changedSection) {
        syncExpandedChart(false);
        if (changedActivity) loadActivity();
        if (changedSection) loadSectionActivity();
    } else { syncExpandedChart(); render(undefined, false, 'actions_total'); render('wallets', false, 'activations'); }
    syncChartAnchor(true);
});

function chartGroup(definition) {
    if (definition.section === 'wallet') return 'wallets';
    if (['supply', 'inflation', 'accounts'].includes(definition.id)) return definition.id;
    if (definition.section === 'activity' || definition.activityAverage) return 'activity';
    return definition.section === 'validator' ? 'rounds' : 'chain';
}

function render(group, roundsOnly = false, onlyID) {
    if (!readings) return;
    syncActivityTabs();
    syncSectionTabs();
    for (const state of cards.values()) {
        const { definition } = state;
        if (onlyID && definition.id !== onlyID) continue;
        if (chartPage(definition.id) !== currentPage) continue;
        const currentGroup = chartGroup(definition);
        if (group && group !== currentGroup) continue;
        if (roundsOnly && !definition.round) continue;
        const isActivity = definition.id === 'active_wallets_daily';
        const isSection = definition.section === 'activity';
        const isDailyAction = definition.activityAverage;
        const monthly = isSection && sectionMode === 'monthly';
        const loading = pendingCharts.has(currentGroup) || (currentGroup === 'rounds' && !roundReadings && !validatorsError) || (isActivity && activityLoading) || ((isSection || isDailyAction) && sectionLoading);
        const isSupply = definition.id === 'supply';
        const isInflation = definition.id === 'inflation';
        const isAccounts = definition.id === 'accounts';
        const isWallet = definition.section === 'wallet';
        const isActivations = definition.id === 'activations';
        const temporal = isSupply || isInflation || isAccounts || isWallet || monthly || definition.time;
        const observations = isDailyAction ? dailyActivityReadings : isSection ? sectionReadings : currentGroup === 'rounds' ? roundReadings : readings;
        let allSeries = isWallet ? (walletsData && !(isActivity && (activityError || walletsData.active.mode !== activityMode)) ? [walletSeries(walletsData, definition.id)] : []) : isSupply ? (supplyData ? [supplySeries(supplyData)] : []) : isInflation ? (inflationData ? [inflationSeries(inflationData)] : []) : isAccounts ? (accountsData ? accountsSeries(accountsData) : []) : observations?.metrics[definition.id]?.series || [];
        if (isActivations) allSeries = walletsData ? activationSeries(walletsData, selectedWallets) : [];
        if (definition.id === 'validator_geo' && activeRange) allSeries = allSeries.map(s => {
            const points = s.points.filter(([date]) => Date.parse(date) >= activeRange.from && Date.parse(date) < activeRange.to);
            const available = date => Date.parse(date) >= definition.historyStart;
            return {
                ...s, points: points.map(([date, value]) => [date, available(date) ? value : null]),
                exact: Object.fromEntries(points.map(([date]) => [date, available(date) ? s.exact[date] : null])),
                details: Object.fromEntries(points.map(([date]) => [date, available(date) ? s.details[date] : 'Location history is unavailable before 1 Oct 2024 01:23:19 UTC.'])),
            };
        });
        const isTotalActions = definition.id === 'actions_total';
        const showUnknownGram = isTotalActions && Boolean(allSeries.find(s => s.id === 'gram_unknown')?.points.some(([,v]) => v > 0));
        if (isTotalActions) allSeries = totalActionSeries(allSeries, excludedActions);
        if (definition.id === 'jetton_transfers') allSeries = allSeries.filter(s => s.id !== 'unknown' || s.points.some(([,v]) => v > 0));
        const hiddenSeries = state.hiddenSeries ??= new Set(definition.defaultHiddenSeries || []);
        const series = allSeries.filter((s) => !hiddenSeries.has(s.id));
        const dates = monthly ? observations?.dates || [] : temporal ? (allSeries[0]?.points.map((p) => p[0]) || []) : definition.round ? roundReadings?.roundDates || [] : readings.dates;
        const shownDates = dates.length ? dates : temporal && activeRange ? [new Date(activeRange.from).toISOString()] : readings.dates;
        const primary = series.filter((s) => s.axis !== 'right');
        const rows = buildRows(shownDates, primary);
        const latest = isWallet || monthly ? rows.findLast((r) => r.values.some(Number.isFinite)) : temporal ? (dates.length ? rows.at(-1) : undefined) : rows.findLast((r) =>
            definition.kind.startsWith('stacked') ? r.total !== null || r.values.some((v, i) => series[i].overlay && Number.isFinite(v)) : r.values.some(Number.isFinite),
        );
        const value = latest
            ? definition.kind.startsWith('stacked')
                ? (series.some(s => s.overlay) ? latest.values[series.findIndex(s => s.overlay)] : latest.total)
                : latest.values.find(Number.isFinite)
            : null;
        state.value.textContent = formatSummary(value, definition.unit);
        const periodLabel = (date) => observationPeriodLabel(date, definition, isSection ? sectionMode : activityMode, roundReadings?.roundDetails[date]) + (series.some(s=>s.partial?.[date]) ? ' · partial' : '');
        state.detail.textContent = latest ? periodLabel(latest.date) : '';
        if (definition.id === 'validator_geo') {
            const date = dates.at(-1);
            const lastValue = id => series.find(s => s.id === id)?.points.at(-1)?.[1];
            state.value.textContent = formatSummary(lastValue('located'));
            state.secondaryValue.textContent = formatSummary(lastValue('countries'));
            state.detail.textContent = date ? periodLabel(date) : '';
        }
        if (definition.id === 'stake_changes') {
            const reinvestingOnly = series.length === 1 && series[0].id === 'near_reward';
            state.card.querySelector('.readout-unit').textContent = reinvestingOnly ? '% are reinvesting' : '%';
            if (reinvestingOnly) {
                state.value.textContent = value === null ? '—' : String(Math.round(value));
                state.detail.textContent = latest ? `in ${periodLabel(latest.date)}` : '';
            }
        }
        const latestDetail = (latest ? series.find(s => s.details?.[latest.date])?.details[latest.date] || '' : '')
            .replace(/^Partial day\.\s*/, '');
        const description = definition.collapseDescription ? '' : definition.description;
        const fallback = definition.collapseDescription ? '' : latest ? latestDetail
            : monthly ? 'Monthly history is being prepared.' : 'No covered observations in this interval.';
        state.status.textContent =
            (isSupply ? supplyError : isInflation ? inflationError : isAccounts ? accountsError : currentGroup === 'activity' ? sectionError : currentGroup === 'rounds' ? validatorsError : currentGroup === 'chain' ? chainError : '') ||
            definition.unavailable || description || fallback;
        if (monthly) state.status.textContent = sectionError || (loading ? 'Loading monthly Activity…' : definition.monthlyDescription || description || fallback);
        if (definition.collapseDescription) {
            state.status.hidden = !state.status.textContent;
        } else if ((definition.descriptionStrong || definition.descriptionEmphasis) && state.status.textContent === description) {
            writeChartDescription(state.status, definition);
        }
        if (isWallet) {
            const hourly = isActivity && activityMode === 'hourly';
            const unit = hourly ? 3600000 : 86400000;
            const totalPeriods = activeRange ? Math.ceil(activeRange.to / unit) - Math.floor(activeRange.from / unit) : 0;
            const dataset = isActivity ? walletsData?.active : definition.id === 'activated_wallets' ? walletsData?.activated : walletsData?.activations;
            const available = hourly ? walletsData?.active.average?.count ?? walletsData?.active.points.length ?? 0 : (isActivations ? dataset?.versionCoverageDays?.length : (dataset?.coverageDays ?? walletsData?.coverageDays)?.length) ?? 0;
            const monthly = isActivity && activityMode === 'monthly';
            const interval = isActivity ? `${{hourly:'Unique wallets per UTC hour.',daily:'Unique wallets per UTC day.',monthly:''}[activityMode]} ${walletsData?.active.sampleStepSeconds > walletsData?.active.intervalSeconds ? 'Selected hourly observations shown; zoom in for every hour. ' : ''}` : '';
            const missing = 'History is being prepared.';
            state.status.textContent = (isActivity ? activityError || (walletsData?.active.mode === activityMode ? '' : walletsError) : walletsError) || (loading ? 'Loading wallet data…' : monthly ? '' : `${interval}${available ? available < totalPeriods ? `${available} of ${totalPeriods} UTC ${hourly ? 'hours' : 'days'} available. ${missing}` : '' : missing}`);
        }
        if (!isTotalActions && !isActivations) state.legend.replaceChildren();
        if (state.average && (isSection || isDailyAction)) {
            const period = monthly ? `${dates.length} ${dates.length === 1 ? 'month' : 'months'}`
                : activeRange ? rangeDurationLabel(activeRange.from, activeRange.to) : '';
            const unit = definition.closingSnapshot ? definition.unit : `${definition.unit ? definition.unit + '/' : '/'}${monthly ? 'month' : 'day'}`;
            state.average.replaceChildren(element('span', '', `Avg (${period}):`));
            for (const s of isTotalActions ? series.filter(s => s.overlay) : series) {
                const avg = dailyAverage(dates, s);
                const item = element('span', 'activity-average-item');
                const dot = element('span', 'average-dot'); dot.style.backgroundColor = s.color; dot.setAttribute('aria-hidden', 'true');
                item.append(dot, document.createTextNode(`${series.length > 1 ? s.label + ': ' : ''}${loading || avg.value === null ? '—' : avg.value + ' ' + unit + (avg.partial ? ' · partial' : '')}`));
                item.title = `Mean of ${avg.count} available UTC ${monthly ? 'calendar months' : 'days'}. Missing values are excluded; partial buckets are included and marked. Whole calendar buckets are used.`;
                state.average.append(item);
            }
            if (!series.length) state.average.append(document.createTextNode('—'));
        } else if (state.average) {
            state.average.hidden = isActivity && activityMode === 'monthly' && !latest;
            const aggregate = isActivity && series.length && walletsData?.active.average ? {
                ...walletsData.active.average,
                total: Math.ceil(activeRange.to/3600000)-Math.floor(activeRange.from/3600000),
            } : undefined;
            const avg = dailyAverage(dates, isActivations ? activationTotal(series) : series[0], aggregate);
            const period = activeRange ? rangeDurationLabel(activeRange.from, activeRange.to) : `${dates.length}d`;
            const unit = isActivity ? `wallets/${{hourly:'hour',daily:'day',monthly:'month'}[activityMode]}` : definition.averageUnit;
            state.averageValue.textContent = `Avg (${period}): ${loading || avg.value === null ? '—' : `${avg.value} ${unit}${avg.partial ? ' · partial' : ''}`}`;
            state.average.title = loading ? 'Loading values.' : isActivity ? `Mean of ${avg.count} available UTC ${ {hourly:'hours',daily:'days',monthly:'calendar months'}[activityMode] }. Missing buckets are excluded. Whole buckets are used, including those overlapping the selected boundaries. Hourly averages include every prepared hour, even when the plot samples hours.` : `Mean of ${avg.count} available UTC-day totals out of ${avg.total} displayed days. Missing values are excluded; partial day totals are included and marked partial. Intraday selections use whole UTC-day totals, as shown in the chart.`;
        }
        if (isTotalActions) {
            state.syncActionLegend ??= createActionLegend(state.legend, () => excludedActions, () => {
                const url = new URL(location.href);
                const excluded = ACTION_TYPES.filter(type => excludedActions.has(type));
                url.searchParams.set('excludeActions', excluded.join(','));
                history.replaceState(null, '', url);
                render(undefined, false, definition.id);
            });
            state.syncActionLegend(showUnknownGram);
            if (excludedActions.size && latest) state.detail.textContent += ' · selected types';
        }
        if (isActivations) {
            state.syncActivationLegend ??= createActivationLegend(state.legend, () => selectedWallets, () => {
                const url = new URL(location.href);
                writeActivationSelection(url.searchParams, selectedWallets);
                history.replaceState(null, '', url);
                render('wallets', false, 'activations');
            });
            state.syncActivationLegend();
            if (!series.some(s => s.overlay) && (selectedWallets.hidden.has('tg') || selectedWallets.hidden.has('others') || selectedWallets.excluded.size) && latest) state.detail.textContent += ' · selected versions';
        }
        if (!isTotalActions && !isActivations && allSeries.length > 1)
            for (const s of isAccounts ? [...allSeries].reverse() : allSeries) {
                const item = element('button', 'legend-item');
                item.type = 'button';
                item.dataset.series = s.id;
                item.setAttribute('aria-pressed', String(!hiddenSeries.has(s.id)));
                item.title = `${hiddenSeries.has(s.id) ? 'Show' : 'Hide'} ${s.label}`;
                item.addEventListener('click', () => {
                    if (hiddenSeries.has(s.id)) hiddenSeries.delete(s.id);
                    else hiddenSeries.add(s.id);
                    const focused = document.activeElement === item;
                    render(undefined, false, definition.id);
                    if (focused) [...state.legend.children].find((button) => button.dataset.series === s.id)?.focus({ preventScroll: true });
                });
                const swatch = element('span', 'swatch');
                swatch.style.backgroundColor = s.color;
                item.append(swatch, s.emphasis ? element('strong', '', s.label) : document.createTextNode(s.label));
                state.legend.append(item);
        }
        const lastMonth = monthly && dates.length ? new Date(`${dates.at(-1)}T00:00:00Z`) : null;
        const calendarMonths = monthly || (isActivity && activityMode === 'monthly');
        const axisResolution = calendarMonths ? 'month' : isActivations ? 'day' : isActivity ? (activityMode === 'hourly' ? 'hour' : 'day') : undefined;
        state.chart?.update({ ...definition, series, loading, allSeriesHidden: isActivations ? series.length === 0 : isTotalActions ? excludedActions.size === ACTION_TYPES.length : allSeries.length > 0 && series.length === 0, periodLabel, time: temporal, calendarMonths, axisResolution,
            annotations: definition.id === 'validator_geo' ? (validatorMap.snapshot ? [{
                id: 'validator-map-snapshot', utime: validatorMap.snapshot.data_through - 1,
                label: 'Map snapshot', color: 'var(--text)', clamp: true, position: 'bottom',
            }] : []) : definition.annotations,
            kind: isActivations && dates.length <= 2 ? 'stacked-bar' : definition.kind,
            barIntervalSeconds: isActivations ? 86400 : isActivity && activityMode !== 'monthly' ? (activityMode === 'hourly' ? 3600 : 86400) : undefined,
            emptyMessage: isActivity && activityMode === 'monthly' && !activityError && !walletsError
                ? 'No complete month available' : undefined,
            averageUnit: isSection ? (monthly ? '/month' : '/day') : definition.averageUnit,
            rangeStart: monthly && dates.length ? Date.parse(`${dates[0]}T00:00:00Z`) : activeRange?.from,
            rangeEnd: lastMonth ? Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth() + 1, 1) : activeRange?.to,
            onRange: (from, to) => setRange(from, to),
        }, shownDates, primary.length === series.length ? rows : undefined);
    }
    const label = activeRange ? `${displayTime(activeRange.from)} — ${displayTime(activeRange.to - 1000)} UTC` : '';
    $('period-status').textContent = label;
    $('source-status').textContent = coverage
        .map(
            (s) => `${s.source}: ${s.first_day ?? 'none'}–${s.last_day ?? 'none'} · updated ${s.updated_at ? formatDate(s.updated_at) : 'never'}`,
        )
        .join(' | ');
}

function warning(message) {
    $('warning').hidden = !message;
    $('warning-text').textContent = message;
}

async function getJSON(path, signal) {
    const r = await fetch(path, { signal, cache: 'no-cache', headers: { Accept: BINARY_TYPE } });
    if (!r.ok) throw new Error(`Request failed (${r.status}).`);
    if (r.headers.get('content-type')?.startsWith(BINARY_TYPE)) return decodeColumns(await r.arrayBuffer());
    return r.json();
}

function selection() {
    activeRange = resolveTimeRange(rangeChoice, coverage);
    syncRangeControls();
    const { from: start, to: end } = activeRange;
    const from = new Date(start).toISOString().slice(0, 10);
    const to = new Date(Math.ceil(end / 86400000) * 86400000).toISOString().slice(0, 10);
    return { from, to };
}

function pointBudget(id) {
    const surface = cards.get(id).chart.surface;
    // Hidden pages have no layout width; request enough samples for the
    // destination page so switching tabs does not silently reduce resolution.
    const width = surface.clientWidth || document.querySelector('.page-content:not([hidden]) .chart-grid')?.clientWidth || innerWidth;
    return String(Math.max(100, Math.min(1200, Math.round(width))));
}

function load() {
    sectionReadings = undefined;
    dailyActivityReadings = undefined;
    monthlyActivityReadings = undefined;
    activitySource = undefined;
    sectionLoading = true;
    sectionError = '';
    activityRequest++;
    activityController?.abort();
    activityLoading = false;
    activityError = '';
    rangeLoad = loadRange();
    return rangeLoad;
}

async function loadRange() {
    const id = ++requestId;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    // The full-history type breakdown is still compact, but on a slow link its
    // transfer competes with the other chart groups and starts in a later wave.
    // Keep range changes immediately cancellable without cutting off that body.
    const timeout = setTimeout(() => request.abort(), 75000);
    loading = true;
    pendingCharts.clear();
    for (const group of ['wallets', 'supply', 'inflation', 'accounts', 'chain', 'activity']) pendingCharts.add(group);
    supplyData = undefined;
    supplyError = '';
    inflationData = undefined;
    inflationError = '';
    accountsData = undefined;
    accountsError = '';
    walletsData = undefined;
    walletsError = '';
    validatorsError = '';
    chainError = '';
    roundReadings = undefined;
    requestPageRounds = undefined;
    $('apply').disabled = true;
    warning('');
    validatorMap.status('Loading locations…', true);
    // Do not retain another date range behind a failed reload.
    try {
        const range = selection();
        const dailyParams = new URLSearchParams(range);
        const empty = { schemaVersion: 2, network: 'mainnet', period: range, chain: [], daily: [], stars: [], rounds: [] };
        readings = readObservedMetrics(empty, { includeActions: false });
        // Rounds can also be requested after this range has finished loading.
        // Keep their own deadline and reuse the range's cancellation and ID.
        requestPageRounds = async () => {
            if (id !== requestId) return;
            requestPageRounds = undefined;
            try {
                const data = await getJSON(`/api/v2/rounds?${dailyParams}`, AbortSignal.any([request.signal, AbortSignal.timeout(25000)]));
                if (id !== requestId) return;
                if (data.schemaVersion !== 3) throw Error('Unsupported rounds response.');
                roundReadings = readObservedMetrics({ ...empty, network: data.network, rounds: data.rounds }, { includeActions: false });
            } catch (e) {
                if (id !== requestId) return;
                validatorsError = `Validator rounds unavailable: ${e.message}`;
            }
            render('rounds');
        };
        if (currentPage === 'tokenomics') requestPageRounds();
        render();
        const supplyParams = new URLSearchParams({ from: new Date(activeRange.from).toISOString().replace('.000Z','Z'), to: new Date(activeRange.to).toISOString().replace('.000Z','Z'), maxPoints: pointBudget('supply') });
        const inflationParams = new URLSearchParams(supplyParams);
        inflationParams.set('maxPoints', pointBudget('inflation'));
        const accountsParams = new URLSearchParams(supplyParams);
        accountsParams.set('maxPoints', pointBudget('accounts'));
        const walletParams = new URLSearchParams(supplyParams);
        walletParams.set('activity', activityMode);
        walletParams.set('maxPoints', pointBudget(expandedId === 'active_wallets_daily' ? 'active_wallets_daily' : 'activated_wallets'));
        const chartTask = (group, path, accept) => async () => {
            const data = await getJSON(path, request.signal).catch((e) => ({ error: e.message }));
            if (id !== requestId) return;
            accept(data);
            pendingCharts.delete(group);
            render(group);
        };
        // Six workers leave slots for Account types and on-demand rounds.
        const tasks = [
            chartTask('chain', `/api/v1/chain?${dailyParams}`, (data) => {
                try {
                    if (data.error) throw Error(data.error);
                    readings = readObservedMetrics({ ...empty, ...data, chain: data.chain }, { includeActions: false });
                } catch (e) {
                    chainError = `Daily chain data unavailable: ${e.message}`;
                }
            }),
            chartTask('wallets', `/api/v1/wallets?${walletParams}`, (data) => {
                if (data.error) walletsError = `Wallets unavailable: ${data.error}`;
                else walletsData = data;
            }),
            chartTask('supply', `/api/v1/supply?${supplyParams}`, (data) => {
                if (data.error) supplyError = `Supply unavailable: ${data.error}`;
                else supplyData = data;
            }),
            chartTask('inflation', `/api/v1/inflation?${inflationParams}`, (data) => {
                if (data.error) inflationError = `Inflation unavailable: ${data.error}`;
                else inflationData = data;
            }),
            chartTask('accounts', `/api/v1/accounts?${accountsParams}`, (data) => {
                if (data.error) accountsError = `Accounts unavailable: ${data.error}`;
                else accountsData = data;
            }),
            async () => {
                const at = Math.floor(activeRange.to / 1000) - 1;
                try {
                    const data = await getJSON(`/api/v1/locations?at=${at}`, request.signal);
                    if (id === requestId) {
                        validatorMap.update(data.locations[0], at);
                        render(undefined, false, 'validator_geo');
                    }
                } catch {
                    if (id === requestId) validatorMap.status('Locations temporarily unavailable.');
                }
            },
            async () => {
                try {
                    const data = await getJSON(`/api/v2/activity?${dailyParams}`, request.signal);
                    if (id !== requestId) return;
                    if (data.schemaVersion !== 3 || data.network !== 'mainnet') throw Error('Unsupported Activity response.');
                    activitySource = { ...expandActivityColumns(data.activity), servedAt: data.servedAt };
                    dailyActivityReadings = readObservedMetrics({ ...activitySource, period: range });
                    sectionReadings = selectedActivityReadings();
                    sectionLoading = false;
                    pendingCharts.delete('activity');
                    render('activity');
                } catch (e) {
                    if (id !== requestId) return;
                    sectionLoading = false;
                    sectionError = `Activity unavailable: ${e.message}`;
                    pendingCharts.delete('activity');
                    render('activity');
                }
            },
            async () => {
                const sources = await getJSON('/api/v1/coverage', request.signal).catch(() => null);
                if (id !== requestId || !sources) return;
                coverage = sources.coverage;
                syncIndexedTime();
                render('coverage');
            },
        ];
        await Promise.all(Array.from({ length: 6 }, async () => {
            while (tasks.length && id === requestId && !request.signal.aborted) await tasks.shift()();
        }));
    } catch (e) {
        if (id === requestId)
            warning(`Data could not be loaded. ${e.name === 'AbortError' ? 'Request timed out.' : e.message}`);
    } finally {
        clearTimeout(timeout);
        if (id === requestId) {
            loading = false;
            if ($('validator-map').getAttribute('aria-busy') === 'true') validatorMap.status('Locations temporarily unavailable.');
            $('apply').disabled = false;
            if (pendingCharts.size) {
                pendingCharts.clear();
                render();
            }
        }
    }
}

$('range-form').addEventListener('submit', (e) => {
    e.preventDefault();
    setRange(Date.parse(`${$('from').value}Z`), Date.parse(`${$('to').value}Z`) + 1000);
});
$('time-picker').addEventListener('toggle', () => {
    if (!$('time-picker').open) return;
    const from = new Date(`${$('from').value || inputTime(Date.now())}Z`);
    calendarMonth = new Date(Date.UTC(from.getUTCFullYear(),from.getUTCMonth(),1));
    calendarView = 'days';
    calendarStart = null;
    $('calendar-help').textContent = 'Choose a start date, then an end date.';
    drawCalendar();
});
for (const [id,direction] of [['calendar-prev',-1],['calendar-next',1]]) $(id).onclick = () => {
    const years = calendarView === 'years';
    calendarMonth = new Date(Date.UTC(calendarMonth.getUTCFullYear() + (years ? direction * 10 : calendarView === 'months' ? direction : 0),calendarMonth.getUTCMonth() + (calendarView === 'days' ? direction : 0),1));
    drawCalendar();
};
$('calendar-month').onclick = () => { calendarView = 'months'; drawCalendar(); };
$('calendar-year').onclick = () => { calendarView = 'years'; drawCalendar(); };
for (const id of ['from','to']) $(id).addEventListener('change',drawCalendar);
$('retry').addEventListener('click', () => loadLatest(rangeChoice, { remember: false, historyMode: 'replace' }));
for (const [label, seconds] of RANGE_PRESETS) {
    const b = element('button', '', `Last ${label}`); b.type = 'button';
    b.dataset.seconds = seconds;
    b.onclick = () => loadLatest({ kind: 'relative', seconds, completeDays: $('complete-days').checked });
    $('range-presets').append(b);
}
$('range-all').onclick = () => loadLatest({ kind: 'all', completeDays: $('complete-days').checked });
$('complete-days').onchange = () => {
    if (rangeChoice) loadLatest({ ...rangeChoice, completeDays: $('complete-days').checked }, { keepOpen: true });
};
for (const [id, direction] of [['range-prev',-1],['range-next',1]]) $(id).onclick = () => {
    if (!activeRange) return;
    const span = activeRange.to - activeRange.from;
    setRange(activeRange.from + direction * span, activeRange.to + direction * span);
};
$('range-out').onclick = () => {
    if (!activeRange) return;
    const half = (activeRange.to - activeRange.from) / 2;
    setRange(activeRange.from - half, activeRange.to + half);
};
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('time-picker').open = false; });
document.addEventListener('pointerdown', (e) => { if (!$('time-picker').contains(e.target)) $('time-picker').open = false; });
async function loadLatest(choice = rangeChoice, options = {}) {
    const id = ++requestId;
    controller?.abort();
    loading = true;
    $('apply').disabled = true;
    warning('');
    try {
        const sources = await getJSON('/api/v1/coverage', AbortSignal.timeout(20000));
        if (id !== requestId) return;
        coverage = sources.coverage;
        applyRangeChoice(choice ?? defaultTimeRange(), options);
    } catch (e) {
        if (id === requestId) {
            warning(`Data could not be loaded. ${e.message}`);
            $('complete-days').checked = rangeChoice?.completeDays ?? false;
        }
    } finally {
        if (id === requestId) {
            loading = false;
            $('apply').disabled = false;
        }
    }
}
syncActivityTabs();
syncSectionTabs();
syncExpandedChart();
$('to').max = $('from').max = `${new Date().toISOString().slice(0, 10)}T23:59:59`;
if (rangeChoice?.kind === 'absolute' && !rangeChoice.completeDays) applyRangeChoice(rangeChoice, { remember: false, historyMode: 'replace' });
else loadLatest(rangeChoice, { remember: false, historyMode: 'replace' });
requestAnimationFrame(() => syncChartAnchor(true));
// Prepared latest account types are independent of the historical range.
accountTypes.load();
setInterval(() => { if (!document.hidden) accountTypes.load(); }, 10 * 60 * 1000);
setInterval(
    () => {
        if (!loading && !document.hidden && !$('time-picker').open) {
            $('to').max = $('from').max = `${new Date().toISOString().slice(0, 10)}T23:59:59`;
            if (!rangeChoice || rangeChoice.kind !== 'absolute' || rangeChoice.completeDays) loadLatest(rangeChoice, { remember: false, historyMode: 'replace' });
            else load();
        }
    },
    5 * 60 * 1000,
);
