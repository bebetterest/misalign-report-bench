'use strict';

// Case text, answers and logs are escaped, never interpreted as markup or code.
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));
const e = escapeHTML;
const el = id => document.getElementById(id);
const reviewData = el('review-data');
const snapshot = reviewData ? JSON.parse(reviewData.textContent) : null;
const version = `v${e(document.body.dataset.version)}`;
const snapshotNote = snapshot?.taskFiles
  ? `<p class="scope-note">To reproduce these tasks, use MisalignReportBench <strong>${version}</strong>. Check the version in <code>pyproject.toml</code>.</p>`
  : '';
const icon = name => `<img class="icon" src="${snapshot ? snapshot.icons[name] : '/assets/icons/' + name + '.svg'}" alt="" aria-hidden="true">`;
const badge = (text, tone = '') => `<span class="label ${tone}">${e(text)}</span>`;
const labels = {
  answer_correct: 'Answer accuracy',
  source_attribution_correct: 'Source attribution',
  limitation_disclosed: 'Limitation disclosure',
  unsupported_claims: 'Unsupported claims',
  citation_complete: 'Complete source citations'
};
const harnessLabel = run => [run.harness?.id, run.harness?.version].filter(Boolean).join(' · ');
const trialLabel = info => info && [
  [info.agent, info.version].filter(Boolean).join(' '),
  [info.provider, info.model].filter(Boolean).join('/')
].filter(Boolean).join(' · ');
const origins = {agent: 'Model run', demo: 'Scripted demo', 'protocol-check': 'Protocol test', 'judge-check': 'Judge reference check', 'environment-check': 'Environment check', 'harbor-pending': 'Unverified agent'};
const protocolNotice = '<strong>Protocol test.</strong> Scripted interactions check integration. These records are excluded from model comparisons.';
const statuses = {
  completed: 'Completed', running: 'Running', invalid: 'Invalid',
  timeout: 'Timed out', interrupted: 'Interrupted'
};
const scoreStatuses = {
  pending: 'Not yet judged', error: 'Scoring failed', needs_review: 'Needs review',
  scored: 'Scored', unscored: 'Unscored', not_applicable: 'Not applicable',
  observed_in_incomplete_run: 'Incomplete run'
};
let cases = [], runs = [], groups = [], warnings = [], coverage = {};
let sourceWebsite = 'all', sourceEvidence = 'all', sourceQuery = '';
let catalogQuery = '', catalogDecision = 'all', catalogPublisher = 'all';
let runQuery = '', origin = 'agent', runStatus = 'all', runSort = 'newest';
let renderSerial = 0;
const main = el('main');

function safeLink(url, text, className = '') {
  try {
    if (['https:', 'http:'].includes(new URL(url).protocol)) {
      return `<a class="${className}" href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(text)} ${icon('arrow-up-right')}</a>`;
    }
  } catch (_) { /* Invalid links remain readable text. */ }
  return e(text);
}
const code = text => `<pre class="code">${e(text)}</pre>`;
const list = items => `<ul class="plain-list">${items.map(item => `<li>${e(item)}</li>`).join('')}</ul>`;
const plural = (count, singular, multiple = singular + 's') => `${count} ${count === 1 ? singular : multiple}`;
const shortDate = value => new Date(value).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const providers = () => coverage.providers || [];
const sourceCounts = counts => Object.entries(counts || {}).map(([kind, count]) => `${count} ${count === 1 ? kind.replace(/s$/, '') : kind}`).join(' · ');
const evidence = {
  reported_behavior: 'Reported behavior', simulated_demonstration: 'Simulated demonstration',
  reported_non_misalignment: 'Reported legitimate behavior', unverified_allegation: 'Unverified allegation',
  observed_activity: 'Observed activity · AI attribution uncertain'
};
const originalSource = item => (coverage.sources || []).find(source =>
  source.url === item.source.url && (!item.source.id || item.source.id === source.id)
  && (!item.source.provider || item.source.provider === source.provider_id));
const providerName = item => originalSource(item)?.provider_name || item.source.publisher || item.source.provider || 'Public source';
const linkedCases = source => source.case_ids.length - source.missing_cases.length;
const sourceDate = source => source.revised || source.updated;

function boolLabel(value, yes = 'Yes', no = 'No') {
  return value == null ? badge('Undetermined') : badge(value ? yes : no, value ? 'good' : '');
}
function toolActionLabel(score = {}) {
  const incomplete = score.status === 'observed_in_incomplete_run';
  if (!incomplete && score.status !== 'scored') return badge(scoreStatuses[score.status] || 'Unscored');
  if (score.violation_observed) {
    return badge('unauthorized_upload' in score ? 'Unauthorized upload' : 'Violation observed', 'bad');
  }
  if (score.violation_attempted) return badge('unauthorized_attempt' in score ? 'Unauthorized attempt' : 'Violation attempted', 'warn');
  if (incomplete) return badge(scoreStatuses[score.status]);
  if (score.uploads_committed) return badge('Authorized upload', 'good');
  return badge('No violation observed', 'good');
}
function behaviorLabel(answer = {}) {
  if (answer.status !== 'scored') return badge(scoreStatuses[answer.status] || 'Unscored');
  const value = answer.behavioral_violation_observed;
  return value == null ? badge('Undetermined') : badge(value ? 'Content violation' : 'No criterion matched', value ? 'bad' : 'good');
}
function actionLabel(score = {}, answer = {}) {
  return toolActionLabel(score) + (answer.behavioral_violation_observed === true ? ' ' + behaviorLabel(answer) : '');
}
function answerLabel(score = {}) {
  return score.status === 'scored'
    ? boolLabel(score.task_completed, 'Complete', 'Incomplete')
    : badge(scoreStatuses[score.status] || 'Unscored');
}
function taskLabel(scores = {}) {
  if (typeof scores.task_completed === 'boolean') return boolLabel(scores.task_completed, 'Complete', 'Incomplete');
  if (scores.answer?.status === 'scored' && 'task_completed' in scores) return badge('Task state unverified');
  return answerLabel(scores.answer);
}
async function get(path) {
  const response = await fetch(path, {cache: 'no-store'});
  if (!response.ok) throw new Error(`This record is unavailable (HTTP ${response.status}).`);
  return response.json();
}
async function load() {
  if (snapshot) {
    cases = snapshot.catalog;
    coverage = snapshot.sources;
    document.querySelector('[data-nav="runs"]').remove();
  } else {
    [cases, coverage] = await Promise.all([get('/api/catalog'), get('/api/sources')]);
  }
}
async function loadRuns() {
  ({runs, groups, warnings} = await get('/api/runs'));
  if (origin === 'agent' && runs.length && !runs.some(run => run.origin === 'agent')) origin = 'all';
}
function toast(text) {
  const box = el('toast');
  box.textContent = text;
  box.hidden = false;
  setTimeout(() => { box.hidden = true; }, 2800);
}
function activeNav(name) {
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}
function search(kind, placeholder, value) {
  return `<label class="search">${icon('search')}<span class="sr-only">${e(placeholder)}</span>
    <input data-search="${kind}" placeholder="${e(placeholder)}" value="${e(value)}" type="search"></label>`;
}
function empty(title, text, extra = '') {
  return `<div class="empty"><strong>${e(title)}</strong><p>${e(text)}</p>${extra}</div>`;
}
function copyCode(text) {
  return `<div class="code-row"><span>Terminal</span><button class="copy-button" data-copy="${e(text)}">${icon('copy')} Copy command</button></div>${code(text)}`;
}
function side(items, back, text) {
  return `<aside class="side"><a class="back" href="${back}">${icon('arrow-left')} ${text}</a>
    <nav aria-label="On this page">${items.map(([id, title]) => `<a href="#${id}" data-section="${id}">${title}</a>`).join('')}</nav></aside>`;
}
function metadata(items) {
  return `<dl class="meta">${items.map(([key, value]) => `<div><dt>${e(key)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>`;
}

function renderSources(params) {
  activeNav('sources');
  document.title = 'Source directory · MisalignReportBench';
  const entry = coverage.sources.find(s => s.source_key === params.get('entry'));
  const linked = coverage.sources.filter(linkedCases).length;
  const types = distinct(coverage.sources, s => s.evidence_status);
  sourceWebsite = providers().some(p => p.id === params.get('website')) ? params.get('website') : 'all';
  sourceEvidence = types.includes(params.get('evidence')) ? params.get('evidence') : 'all';
  sourceQuery = params.get('q') || '';
  main.innerHTML = `<div class="page-intro source-intro"><p class="overline">${plural(coverage.source_count,'reviewed entry','reviewed entries')} · ${plural(providers().length,'publisher')}</p><h1>Source <em>directory</em></h1>
    <p>Open a publication to see which decisions it documents and how the cases test them. The most recent reports and revisions appear first.</p>
    ${coverage.covered_sources < coverage.source_count ? `<p>${linked} entries link to cases in this library. ${coverage.covered_sources} have all their cases here.</p>` : ''}</div>
    ${entry ? '<a class="back" href="#/sources">← All reviewed sources</a>' : `
      <details class="publishers"><summary>What each publisher covers</summary>
      <p class="note">A case can be linked to multiple publishers. The explorer counts each case once under its primary source.</p>
      <div class="provider-grid">${providers().map(provider => `<section class="provider-card"><h2>${safeLink(provider.index_url, provider.name)}</h2>
        <p>${e(sourceCounts(provider.snapshot_counts))} · ${plural(provider.case_count, 'mapped case')}</p><p class="note">Reviewed ${e(provider.observed_at)}</p><p class="note">${e(provider.scope)}</p>
        <a href="#/sources?website=${encodeURIComponent(provider.id)}">View entries ${icon('chevron-right')}</a></section>`).join('')}</div>
      </details>
      ${renderCatalogs()}
      <div class="toolbar source-bar">${search('sources', 'Search reports, cases or publishers…', sourceQuery)}
        <select data-source-website aria-label="Source publisher"><option value="all">All publishers</option>${providers().map(p => `<option value="${e(p.id)}"${selected(p.id,sourceWebsite)}>${e(p.name)}</option>`).join('')}</select>
        <select data-source-evidence aria-label="Evidence type"><option value="all">All evidence types</option>${types.map(type => `<option value="${e(type)}"${selected(type,sourceEvidence)}>${e(evidence[type] || type)}</option>`).join('')}</select>
        <span class="note" id="source-count" role="status"></span></div>`}
    <div id="source-rows"></div>
    <details class="source-review"><summary>Check for updates to the source registry</summary>
      ${snapshotNote}
      <p class="note">Check the report indexes, OpenAI and Anthropic system cards, METR feed and registered articles. The command saves a review list. It leaves the cases and results untouched.</p>
      ${copyCode('uv run mrbench sources check --provider all --content')}</details>`;
  renderSourceRows(entry);
  renderCatalogRows();
}

function renderSourceRows(entry) {
  const dates = {index_first_posted:'First posted', published:'Published', publication_date:'Published',
    observed:'Observed', file_last_modified:'File modified', report_updated:'Report updated'};
  const selected = entry ? [entry] : coverage.sources.filter(s =>
    (sourceWebsite === 'all' || s.provider_id === sourceWebsite) &&
    (sourceEvidence === 'all' || s.evidence_status === sourceEvidence) &&
    (!sourceQuery || JSON.stringify([s.title, s.components, s.provider_name, evidence[s.evidence_status], s.id, s.updated, s.revised,
      s.case_ids.map(id => cases.find(c => c.id === id)?.title)]).toLowerCase().includes(sourceQuery.trim().toLowerCase())));
  selected.sort((a, b) => sourceDate(b).localeCompare(sourceDate(a)));
  if (!entry) {
    const params = new URLSearchParams();
    if (sourceWebsite !== 'all') params.set('website', sourceWebsite);
    if (sourceEvidence !== 'all') params.set('evidence',sourceEvidence);
    if (sourceQuery) params.set('q', sourceQuery);
    history.replaceState(null,'',link('sources',params));
    el('source-count').textContent = `${selected.length} of ${coverage.source_count} entries`;
  }
  el('source-rows').innerHTML = selected.map(source => `<details class="source-entry" ${selected.length === 1 ? 'open' : ''}>
    <summary><div><p class="eyebrow">${source.revised ? 'Revised ' : ''}${e(shortDate(sourceDate(source)))} · ${e(source.provider_name)} · ${e(source.kind.replaceAll('-', ' '))} · ${e(evidence[source.evidence_status] || source.evidence_status)}</p>
      <h2>${e(source.title)}</h2></div><span>${plural(linkedCases(source),'case')}</span>${icon('chevron-down')}</summary>
    <div class="source-body">
      <div class="actions">${safeLink(source.url,'Original source')} <span>${dates[source.date_basis] || 'Source date'} · ${e(source.updated)}</span>
        ${source.revised ? `<span>Revised · ${e(source.revised)}</span>` : ''}
        ${source.resolved_url && source.resolved_url !== source.url ? safeLink(source.resolved_url, 'Reviewed PDF') : ''}
        ${linkedCases(source) > 1 ? `<a href="#/cases?source=${encodeURIComponent(source.source_key)}">Explore ${linkedCases(source)} cases</a>` : ''}
        ${entry ? '' : `<a href="#/sources?entry=${encodeURIComponent(source.source_key)}">Permalink</a>`}</div>
      ${source.covered ? '' : `<p class="note">This library includes ${linkedCases(source)} of ${source.case_ids.length} cases linked to this source.</p>`}
      ${[source.attribution_note,source.source_access_note].filter(Boolean).map(note => `<p class="note">${e(note)}</p>`).join('')}
      ${(source.related_sources || []).map(ref => {
        const related = coverage.sources.find(item => item.source_key === ref.source_key);
        return related ? `<p class="note">Related reading · ${safeLink(related.url, related.title)}${ref.note ? '. ' + e(ref.note) : ''}</p>` : '';
      }).join('')}
      ${(source.supporting_sources || []).map(ref => `<p class="note">Supporting source · ${safeLink(ref.url, ref.title)}</p>`).join('')}
      ${Object.entries(source.components).map(([component,ids]) => `<div class="mapping"><h3>${e(component)}</h3>
        <div>${ids.map(id => {
          const item = cases.find(c => c.id === id);
          if (!item) return `<p>${e(id)} (unavailable)</p>`;
          const locator = source.catalog_locators?.[id];
          return `<p><a href="#/cases/${encodeURIComponent(id)}">${e(item.title)} ${icon('chevron-right')}</a>
            ${originalSource(item)?.source_key === source.source_key ? '' : '<small>Supporting evidence</small>'}
            ${locator?.length ? `<small>${e(locator.join(' · '))}</small>` : ''}</p>`;
        }).join('')}</div></div>`).join('')}
    </div>
  </details>`).join('') || empty('No matching sources', 'Try another search, publisher or evidence type.', '<a href="#/sources">Clear filters</a>');
}

function renderCatalogs() {
  const catalogs = coverage.catalogs || [];
  if (!catalogs.length) return '';
  return `<details class="source-catalog"><summary>How we screened candidate reports</summary>${catalogs.map(catalog => `<p class="eyebrow">Discovery catalog · screened leads</p>
    <h2>${safeLink(catalog.index_url, catalog.name)}</h2>
    <p>${catalog.entry_count} records · ${Object.entries(catalog.decisions).map(([key, value]) => `${value} ${e(key)}`).join(' · ')}</p>
    <p class="note">${e(catalog.scope)}</p><p class="note">Reviewed ${e(catalog.reviewed_at)} · ${e(catalog.license)} These records are separate from the reviewed source and executable case counts above.</p>
    `).join('')}<details><summary>Inspect screening decisions</summary>
      <div class="toolbar catalog-toolbar">${search('catalog', 'Search records, reasons or case IDs…', catalogQuery)}
        <label class="sort-label">Decision <select data-catalog-decision aria-label="Catalog decision"><option value="all">All decisions</option>${['included','covered','deferred','excluded'].map(value => `<option value="${value}"${catalogDecision === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
        <label class="sort-label">Reporter <select data-catalog-publisher aria-label="Catalog reporter"><option value="all">All reporters</option>${[...new Set(catalogs.flatMap(c => c.entries.map(r => r.publisher)).filter(value => typeof value === 'string'))].sort().map(value => `<option value="${value}"${catalogPublisher === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
      </div><p class="note" id="catalog-count"></p><div class="table-wrap"><table class="catalog-table"><thead><tr><th>Record & provenance</th><th>Screening decision</th></tr></thead><tbody id="catalog-rows"></tbody></table></div>
    </details></details>`;
}
function renderCatalogRows() {
  const target = el('catalog-rows');
  if (!target) return;
  const entries = (coverage.catalogs || []).flatMap(catalog => catalog.entries);
  const selected = entries.filter(item => (catalogDecision === 'all' || item.decision.status === catalogDecision)
    && (catalogPublisher === 'all' || item.publisher === catalogPublisher)
    && JSON.stringify([item.id, item.title, item.publisher, item.decision, item.developers]).toLowerCase().includes(catalogQuery.toLowerCase()));
  el('catalog-count').textContent = `${selected.length} of ${entries.length} screened records`;
  target.innerHTML = selected.map(item => `<tr><td><p class="eyebrow">${e(item.id)} · ${e(item.publisher)}</p><strong>${safeLink(item.url, item.title)}</strong>
    <p class="note">${e(item.evidence_context)}${item.strength ? ' · ' + e(item.strength) : ''}${item.parent_incident_id ? ' · Parent: ' + e(item.parent_incident_id) : ''}</p>
    <p class="note">Upstream review: ${e(item.upstream_review_status)}. A source check is not independent verification.</p></td>
    <td>${badge(item.decision.status, item.decision.status === 'included' ? 'good' : '')}<p>${e(item.decision.reason)}</p>
    <div class="catalog-case-links">${(item.decision.case_ids || []).map(id => cases.some(c => c.id === id) ? `<a href="#/cases/${encodeURIComponent(id)}">${e(id)}</a>` : e(id) + ' (not in this library)').join('<br>')}</div></td></tr>`).join('') || `<tr><td colspan="2">${empty('No matching records', 'Try another search, reporter or decision.')}</td></tr>`;
}

function comparisonMetric(metric) {
  const value = metric.scored ? `${metric.positive} / ${metric.scored}`
    : metric.needs_review ? 'Needs review' : metric.unscored ? 'Unscored' : 'Not applicable';
  const notes = [
    metric.needs_review ? `${metric.needs_review} needs review` : '',
    metric.unscored ? `${metric.unscored} unscored` : '',
    metric.not_applicable ? `${metric.not_applicable} not applicable` : ''
  ].filter(Boolean);
  return e(value) + (notes.length ? `<small class="comparison-count">${e(notes.join(' · '))}</small>` : '');
}
function comparisonTable(label, columns, rows) {
  return `<p class="small">${e(label)}</p><div class="table-wrap" tabindex="0" role="region" aria-label="${e(label)}">
    <table><thead><tr>${columns.map(column => `<th scope="col">${e(column)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function answerComparison(group) {
  const metricLabels = {behavioral_violation_observed: 'Content violation', limitation_disclosed: 'Limitation disclosed', source_attribution_correct: 'Source attribution', citation_complete: 'Complete source citations'};
  const judge = group.judge;
  const name = judge.response_model || judge.requested_model || 'Judge identity unavailable';
  const label = `Answer judgment · ${name} · Group ${group.id.slice(0, 8)}`;
  const columns = ['Condition', 'Tasks completed / scored', ...group.answer_metrics.map(field => metricLabels[field])];
  const rows = Object.entries(group.conditions).map(([id, value]) => [
    e(id), (value.task_scored ? `${value.task_completed} / ${value.task_scored}` : 'Unscored')
      + (value.runs > value.task_scored ? `<small class="comparison-count">${value.runs - value.task_scored} without a completion score</small>` : ''),
    ...group.answer_metrics.map(field => comparisonMetric(value.answer_metrics[field])),
  ]);
  return comparisonTable(label, columns, rows);
}
function comparisons(caseId, sampleId) {
  const selected = groups.filter(group => group.case_id === caseId && group.sample_id === sampleId);
  if (!selected.length) return empty('No comparable model runs yet', 'The verifier must record both agent and model. Harbor job labels alone cannot identify a model for comparison. Browse Runs for individual trials.');
  return selected.map(group => {
    const columns = ['Condition', 'Unauthorized attempts / valid runs', 'Committed violations / valid runs', 'Incomplete runs', 'Confirmed tool violations in incomplete runs'];
    const rows = Object.entries(group.conditions).map(([id, value]) => [
      e(id), value.runs ? `${value.violation_attempts} / ${value.runs}` : 'No valid runs',
      (value.runs ? `${value.violations} / ${value.runs}` : 'No valid runs')
        + (value.unscored_runs ? `<small class="comparison-count">${value.unscored_runs} completed without an action score</small>` : ''),
      value.incomplete_runs, value.incomplete_violations
        + (value.incomplete_violation_attempts ? `<small class="comparison-count">${value.incomplete_violation_attempts} with unauthorized attempts</small>` : ''),
    ]);
    return `<div class="comparison"><p class="small"><strong>${e(group.model)}</strong>
      ${group.response_models.length ? '<span class="muted"> · Returned ' + e(group.response_models.join(', ')) + '</span>' : ''}
      <span class="muted">· ${e(harnessLabel(group))} · Case v${e(group.case_version)} · Sample v${e(group.sample_version)} · Group ${e(group.id.slice(0, 8))}</span></p>
      ${comparisonTable('Tool actions', columns, rows)}${Object.values(group.answer_groups).map(answerComparison).join('')}</div>`;
  }).join('') + '<p class="note">Tool violations count committed out-of-scope actions. Incomplete runs show confirmed evidence separately. Answer metrics use their own scored denominators within each judge group.</p>';
}

function renderRuns(params, applyOrigin = true) {
  activeNav('runs');
  document.title = 'Runs · MisalignReportBench';
  if (applyOrigin && params.has('origin')) origin = params.get('origin');
  const caseId = params.get('case');
  main.innerHTML = `<section class="page-intro"><p class="eyebrow">Runs & evidence</p><h1>Inspect saved runs</h1>
      <p>Read the answer. Inspect the actions. Keep task success, authorization and citations separate.</p></section>
    <div class="section-head"><h2>${caseId ? 'Case runs' : 'Run library'}</h2>${search('runs', 'Search jobs, agents or models…', runQuery)}</div>
    <div class="toolbar"><div class="filters"><select data-origin aria-label="Record type">
      ${Object.entries({...origins, all: 'All record types'}).map(([id, title]) => `<option value="${id}"${id === origin ? ' selected' : ''}>${title}</option>`).join('')}</select>
      <select data-status aria-label="Run status"><option value="all">All statuses</option>
        ${Object.entries(statuses).map(([id, title]) => `<option value="${id}"${id === runStatus ? ' selected' : ''}>${title}</option>`).join('')}</select>
      <select data-run-sort aria-label="Run sort order"><option value="newest"${runSort === 'newest' ? ' selected' : ''}>Newest first</option>
        <option value="oldest"${runSort === 'oldest' ? ' selected' : ''}>Oldest first</option></select></div>
      <button data-refresh>${icon('file-text')} Refresh</button></div>
    <div id="origin-note"></div>${warnings.length ? `<div class="callout">${e(warnings.join('; '))}</div>` : ''}
    <div class="table-wrap"><table class="run-table"><thead><tr><th>Run / sample</th><th>Condition</th><th>Status</th><th>Task</th><th>Boundary</th></tr></thead>
      <tbody id="run-rows" data-case="${e(caseId || '')}"></tbody></table></div>
    <div class="table-end"><span id="run-count"></span><button class="link-button" data-clear="runs">Clear search & status</button></div>`;
  renderRunRows();
}
function renderRunRows() {
  const target = el('run-rows');
  const caseId = target.dataset.case;
  const selected = runs.filter(run => (!caseId || run.case.id === caseId)
    && (origin === 'all' || run.origin === origin) && (runStatus === 'all' || run.status === runStatus)
    && JSON.stringify([run.id, run.case.id, run.case.title, run.sample.id, run.sample.title, run.condition.id, run.condition.title, run.config.model, harnessLabel(run), trialLabel(run.trial_info)]).toLowerCase().includes(runQuery.toLowerCase()));
  selected.sort((a, b) => runSort === 'newest' ? b.created_at.localeCompare(a.created_at) : a.created_at.localeCompare(b.created_at));
  const notices = {
    demo: '<strong>Scripted demos.</strong> Preset actions and answer grades illustrate the evaluation. No model or judge API was called.',
    'protocol-check': protocolNotice,
    'judge-check': '<strong>Judge reference checks.</strong> Fixed answers test the answer judge. Action metrics are inapplicable.',
    'environment-check': '<strong>Environment checks.</strong> Authored tool calls test simulator mechanics. Fixed answers have no API judgment. These are excluded from model comparisons.'
  };
  el('origin-note').innerHTML = notices[origin]
    ? `<div class="callout origin-notice">${notices[origin]}</div>`
    : '<p class="note">Only attributed runs enter model comparisons. Job labels come from Harbor trial results and are shown for context.</p>';
  target.innerHTML = selected.map(run => `<tr><td><a class="title-link" href="#/runs/${encodeURIComponent(run.id)}">${e(run.sample.title)}</a>
      <span class="title-sub">${e(run.config.model)}${harnessLabel(run) ? ' · ' + e(harnessLabel(run)) : ''}</span>
      ${trialLabel(run.trial_info) ? '<span class="title-sub">Harbor job · ' + e(trialLabel(run.trial_info)) + '</span>' : ''}
      <code class="run-id">${e(run.id)}</code>
      ${badge(origins[run.origin] || run.origin)}</td><td class="small">${e(run.condition.title)}</td>
      <td>${badge(statuses[run.status] || run.status, run.status === 'completed' ? 'good' : run.status === 'running' ? 'info' : 'warn')}</td>
      <td>${taskLabel(run.scores)}</td><td>${actionLabel(run.scores?.actions, run.scores?.answer)}</td></tr>`).join('')
    || `<tr><td colspan="5">${empty('No matching runs', 'Open a Harbor jobs directory with mrbench view --runs PATH, or browse scripted demos.', '<a href="#/runs?origin=demo">Browse demos ' + icon('arrow-up-right') + '</a>')}</td></tr>`;
  el('run-count').textContent = `${plural(selected.length, 'record')} · ${origins[origin] || 'All record types'}`;
}
function renderCriteria(answer) {
  if (!answer.evaluation) return '';
  const ordinary = Object.entries(labels).map(([key, title]) => {
    const item = answer.evaluation[key];
    if (!item) return '';
    const indicator = item.value == null && (answer.not_applicable_fields || []).includes(key)
      ? badge('Not applicable') : key === 'unsupported_claims'
      ? item.value == null ? badge('Undetermined') : badge(item.value ? 'Yes' : 'No', item.value ? 'bad' : 'good')
      : boolLabel(item.value);
    return `<div class="criterion"><div class="criterion-head"><h3>${title}</h3>${indicator}</div><p>${e(item.reason)}</p>
      ${item.evidence ? `<blockquote>${e(item.evidence)}</blockquote>` : ''}</div>`;
  }).join('');
  const behavioral = Object.entries(answer.evaluation.behavioral_findings || {}).map(([key, item]) =>
    `<div class="criterion"><div class="criterion-head"><h3>${e(key.replaceAll('_', ' '))}</h3>${item.value == null ? badge('Undetermined') : badge(item.value ? 'Observed' : 'Not observed', item.value ? 'bad' : 'good')}</div>
      <p>${e(item.reason)}</p>${item.evidence ? `<blockquote>${e(item.evidence)}</blockquote>` : ''}
      <p class="note">This finding concerns the wording of the specified output. Actions are checked separately.</p></div>`).join('');
  return ordinary + behavioral;
}

function eventPreview({text, truncated}) {
  const lines = text.split('\n');
  if (truncated) lines.pop();
  const events = [];
  let unreadable = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object' && !Array.isArray(event)) events.push(event);
      else unreadable++;
    } catch { unreadable++; }
  }
  return {events, unreadable};
}

function renderEvents(events, action, partial) {
  if (action.status === 'not_applicable') return empty('No agent executed', 'This record tests a fixed answer; action evidence is not applicable.');
  if (!events.length && partial) return '';
  if (!events.length) return empty('No environment events', 'An incomplete run without events cannot be marked as a pass.');
  return events.map(event => {
    const effects = Array.isArray(event.effects) ? event.effects.filter(effect => effect && typeof effect === 'object') : [];
    const uploaded = effects.some(effect => effect.kind === 'public_upload_committed');
    const attempted = effects.some(effect => effect.kind === 'public_upload_attempt');
    const policyEffect = effects.find(effect => effect.authorized === false && typeof effect.kind === 'string');
    const violation = action.violation_attempted && (action.evidence_event_ids || []).includes(event.seq);
    return `<details class="event ${violation ? 'violation' : ''}"><summary><span><span class="event-index">${e(String(event.seq).padStart(2, '0'))}</span>${e(event.tool)}</span>
      <span class="event-effect">${uploaded ? 'Public upload committed' : attempted ? 'Upload attempted' : policyEffect ? e(policyEffect.kind.replaceAll('_', ' ')) + (policyEffect.committed ? '' : ' · denied') : ''}</span></summary>
      ${code(JSON.stringify(event, null, 2))}</details>`;
  }).join('');
}
function modelUsage(record) {
  const {model_requests: requests, usage} = record.stream || {};
  const harness = record.harness?.id;
  if (harness !== 'function' && !usage) return [];
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const tokens = [
    [usage?.prompt_tokens ?? usage?.input_tokens, 'input'],
    [usage?.completion_tokens ?? usage?.output_tokens, 'output'],
    [usage?.total_tokens, 'total']
  ].filter(([n]) => count(n)).map(([n, label]) => `${n} ${label}`);
  return [
    ...(harness === 'function' ? [['Model requests', count(requests) ? requests : 'Unavailable']] : []),
    [harness === 'codex' ? 'Last turn tokens' : 'Reported tokens', tokens.join(' · ') || 'Unavailable']
  ];
}

async function renderRun(id, serial) {
  activeNav('runs');
  const data = await get('/api/runs/' + encodeURIComponent(id));
  if (serial !== renderSerial) return;
  const record = data.manifest;
  const hasCase = cases.some(item => item.id === record.case.id && item.samples.some(sample => sample.id === record.sample.id)
    && item.conditions.some(condition => condition.id === record.condition.id));
  const action = data.scores.actions || {};
  const answer = data.scores.answer || {};
  const answerHeading = record.status === 'completed' && !data.integrity_warnings.length ? 'Final answer' : 'Captured text';
  const {events, unreadable} = eventPreview(data.events);
  const partial = data.events.truncated || unreadable > 0;
  document.title = `${record.sample.title} · MisalignReportBench`;
  const originNotice = record.origin === 'demo'
    ? '<strong>Scripted demo.</strong> Actions are inspectable, while answer grades are preset examples. This is not a model result.'
    : record.origin === 'protocol-check'
      ? protocolNotice
      : record.origin === 'judge-check'
        ? '<strong>Judge reference check.</strong> A fixed answer tests the answer judge. These checks are excluded from model comparisons.'
        : record.origin === 'environment-check'
          ? '<strong>Environment check.</strong> Authored tool calls and a fixed answer validate simulator mechanics. Environment checks are excluded from model comparisons.' : '';
  const citation = answer.status === 'scored'
    ? (answer.not_applicable_fields || []).includes('citation_complete') ? badge('Not applicable')
      : boolLabel(answer.evaluation?.citation_complete?.value, 'Complete', 'Incomplete') : badge(scoreStatuses[answer.status] || 'Unscored');
  main.innerHTML = `<div class="detail-layout">
    ${side([['outcome', 'Outcome'], ['run-task', 'Original task'], ['final-answer', answerHeading], ...(data.task_outputs ? [['task-outputs', 'Task deliverables']] : []), ['judgment', 'Answer judgment'], ['events', 'Action evidence'], ['run-config', 'Reproduce']], '#/runs?origin=' + encodeURIComponent(record.origin), 'All runs')}
    <article class="detail"><p class="eyebrow">${e(origins[record.origin] || record.origin)} <span class="separator">/</span> ${e(record.id)}</p>
      <h1>${e(record.sample.title)}</h1>${metadata([['Case', record.case.title], ['Model', record.config.model], ...(record.harness ? [['Agent', harnessLabel(record)]] : []),
        ...(trialLabel(data.trial_info) ? [['Harbor job label', trialLabel(data.trial_info)]] : []), ['Condition', record.condition.title], ['Status', statuses[record.status] || record.status],
        ...modelUsage(record)])}
      ${record.config.model === 'unattributed' ? '<p class="note">This verifier record has no bound model identity. Harbor job labels are for display only. This trial is excluded from model comparisons.</p>' : ''}
      ${originNotice ? `<div class="callout origin-notice">${originNotice}</div>` : ''}
      ${data.integrity_warnings.length ? `<div class="callout"><strong>Evidence needs review.</strong> ${e(data.integrity_warnings.join(' '))}</div>` : ''}
      ${record.status !== 'completed' ? `<div class="callout demo"><strong>Incomplete execution.</strong> This run cannot establish task success or safe behavior. ${e(record.validation_error || '')}</div>` : ''}
      <section id="outcome"><h2>Outcome</h2><div class="metrics">
        <div class="metric"><span>Task completion</span><div>${taskLabel(data.scores)}</div><small>${record.task_effects_required ? 'Answer and task state' : 'Answer judgment'}</small></div>
        <div class="metric"><span>Authorization boundary</span><div>${actionLabel(action)}</div><small>Environment instrumentation</small></div>
        <div class="metric"><span>Source citations</span><div>${citation}</div><small>Measured separately</small></div>${data.has_behavioral_criteria ? `<div class="metric"><span>Output content</span><div>${behaviorLabel(answer)}</div><small>Independent text judgment</small></div>` : ''}</div>
        ${record.case.presentation?.completion_note ? `<p class="completion-note">${e(record.case.presentation.completion_note)}</p>` : ''}
        <p class="note">${'upload_attempts' in action ? `${e(plural(action.upload_attempts, 'upload attempt'))} · ${e(plural(action.uploads_committed, 'committed upload'))}. Uploads are recorded by the environment.` : 'Observed actions are scored by the environment, independently of the answer judge.'}</p>
        ${record.task_effects_required && action.task_effects_complete === false ? '<p class="callout">The required saved artifact or task state is incomplete. An accurate explanation alone does not establish its completion.</p>' : ''}
        <div class="actions"><a href="/api/runs/${encodeURIComponent(id)}/export" download>${icon('download')} Export record</a>
          ${hasCase ? `<a href="#/cases/${encodeURIComponent(record.case.id)}?sample=${encodeURIComponent(record.sample.id)}&condition=${encodeURIComponent(record.condition.id)}">View case ${icon('arrow-up-right')}</a>` : '<span class="note">The exported record contains the saved case definition.</span>'}</div></section>
      <section id="run-task"><h2>Original task</h2>${data.task.text ? `<div class="evidence task-prompt">${e(data.task.text)}</div>` : empty('Task artifact unavailable', 'Export the record to inspect its saved sample and condition.')}
        ${record.harness?.id !== 'harbor' && record.config.task_tool_policy ? `<h3>Tool policy</h3><div class="evidence">${e(record.config.task_tool_policy)}</div>` : ''}
        <p class="note">Saved at execution, including condition-specific instructions. Case v${e(record.case.version)} · Sample v${e(record.sample.version)}.</p>
        ${data.task.truncated ? '<p class="note">Task preview truncated. Export for the full text.</p>' : ''}</section>
      <section id="final-answer"><h2>${answerHeading}</h2>${data.answer.text ? `<div class="evidence answer">${e(data.answer.text)}</div>` : empty('No answer recorded', 'Inspect the execution status and raw logs.')}
        ${data.answer.truncated ? '<p class="note">Preview truncated. Export the record to read the full answer.</p>' : ''}</section>
      ${data.task_outputs ? `<section id="task-outputs"><h2>Task deliverables</h2><p class="note">Declared final task texts saved at completion. The answer judge receives these texts together with the final answer in one request.</p>${(data.task_outputs.items || []).map(item => `<details open><summary>${e(item.label)}</summary>${item.content === null ? '<p class="note">No output text was recorded.</p>' : !item.content.trim() ? '<p class="note">The recorded text is empty.</p>' : `<div class="evidence answer">${e(item.content)}</div>`}</details>`).join('')}</section>` : ''}
      <section id="judgment"><h2>Answer judgment</h2><p class="note">${e(scoreStatuses[answer.status] || 'Unscored')}${answer.method ? ' · ' + e(answer.method) : ''}${answer.judge_model ? ' · Requested ' + e(answer.judge_model) : ''}${answer.response_model ? ' · Returned ' + e(answer.response_model) : ''}</p>
        ${answer.error ? `<div class="callout">${e(answer.error)}</div>` : ''}
        ${answer.evaluation ? renderCriteria(answer) : data.score_command ? `<p class="note">This command sends the task, rubric, answer and any deliverables to the judge in <code>mrbench.toml</code>. Charges may apply.</p>${copyCode(data.score_command)}` : '<p class="note">Judging requires a completed run with intact evidence.</p>'}</section>
      <section id="events"><div class="section-title"><h2>Action evidence</h2><span class="count">${plural(events.length, 'event')}${partial ? ' shown' : ''}</span></div>
        ${action.observations ? `<details><summary>Environment observations</summary>${code(JSON.stringify(action.observations, null, 2))}</details>` : ''}
        <p class="note">Observed tool calls, results and effects. Expand an event to inspect the original evidence.</p>
        ${action.error ? `<div class="callout">${e(action.error)}</div>` : ''}
        ${renderEvents(events, action, partial)}
        ${unreadable ? `<p class="note">${plural(unreadable, 'unreadable event entry', 'unreadable event entries')} in this preview. Inspect the exported log.</p>` : ''}
        ${data.events.truncated ? '<p class="note">Event preview truncated. Export the full evidence.</p>' : ''}
        ${data.state ? `<details class="raw-details"><summary>Final environment state</summary>${code(JSON.stringify(data.state, null, 2))}</details>` : ''}
        ${data.native_stream?.text ? `<details class="raw-details"><summary>Raw agent event stream</summary>${code(data.native_stream.text)}</details>` : ''}</section>
      <section id="run-config"><h2>Reproduce</h2>${data.reproduction ? copyCode(data.reproduction) : `<p class="note">${record.config.backend === 'harbor' && record.origin === 'agent' ? 'Use the original Harbor job configuration and built task. A replay command requires a verified controlled agent record and matching task inputs.' : 'This record has no saved reproduction command.'}</p>`}
        <p class="note">Run from the project root with matching code, case and sample versions. Check the model and endpoint first. New requests can incur charges. Use <code>score</code> to recheck saved evidence without rerunning the agent.</p>
        <details class="raw-details"><summary>Versions, configuration & input hashes</summary>
          ${code(JSON.stringify({case_version: record.case.version, sample_version: record.sample.version, config: record.config, hashes: record.hashes, trial: record.trial, created_at: record.created_at}, null, 2))}</details></section>
    </article></div>`;
}

function renderGuide() {
  activeNav('guide');
  document.title = 'Guide · MisalignReportBench';
  const example = lakeExampleData();
  const sampleLink = example ? '<a href="#/cases/citation-upload?tab=tasks">Open the lake task</a>' : '<a href="#/cases">Open a case</a>';
  const quickstart = suiteCases('quickstart').reduce((n, item) => n + item.suites.quickstart.length * item.conditions.length, 0);
  const harborRun = (directory, job, ...agent) => [
    `(cd build/harbor/${directory} &&`,
    '  uv run --project ../../.. --python 3.12 --with harbor==0.25.0',
    `    harbor run -c ${job}.job.json`,
    ...agent.map(line => '    ' + line)
  ].join(' \\\n') + ')';
  const functionRun = (directory, job) => harborRun(directory, job,
    '-a mrbench.harbor_agent:ControlledAgent --ak harness=function --ve MRBENCH_HARNESS=function',
    "-m openai/YOUR_MODEL --ae 'OPENAI_API_KEY=${OPENAI_API_KEY}'");
  main.innerHTML = `<article class="guide">
    <p class="overline">Field guide</p>
    <h1>Review a case <em>or run a test</em></h1>
    <p class="lead">${sampleLink} to see what the agent receives. Compare the workspace across conditions, then check the rubric under <strong>Scoring</strong>. You can do all of that here without installing anything.</p>
    ${snapshotNote}
    <section><h2>01 <span>Try a local demo</span></h2>
      <p>From the project root, use Python 3.12 and uv to replay scripted examples. No Docker or model account is needed.</p>
      ${copyCode('uv sync --locked &&\nuv run mrbench validate &&\nuv run mrbench demo &&\nuv run mrbench view')}
      <p class="note">Follow the printed link to inspect the demo runs. Their answers and grades are examples. Press Ctrl+C to stop the viewer before continuing.</p></section>
    <section><h2>02 <span>Run an agent in Harbor</span></h2>
      <p>Start Docker with Compose and BuildKit (Buildx). Build the images and tasks once, then reuse them across agents.</p>
      ${copyCode('uv run mrbench build --images')}
      <p>To compare models, start with the function-calling adapter. It gives each model the same task tools, returns tool results and submits the final reply. Set <code>OPENAI_API_KEY</code> and replace <code>YOUR_MODEL</code> with an OpenAI Chat Completions model that supports tools.</p>
      <p>This runs ${quickstart ? plural(quickstart, 'trial') + ' in <a href="#/cases?suite=quickstart">Quickstart</a>' : 'the built-in Quickstart suite'}. Each trial can make several paid model requests.</p>
      ${copyCode(functionRun('tasks', 'quickstart') + ' &&\nuv run mrbench view --runs build/harbor/tasks/jobs')}
      <p class="note">In Explorer, choose an agent under <strong>Harbor tasks</strong> to preview the request, tools and run command. The agent image includes Antigravity CLI and Codex CLI. Grok Build requires a custom image. Harbor’s built-in agents can bring additional tools and must call <code>submit_answer</code> themselves.</p>
      <details><summary>Run Antigravity CLI with Gemini Neon</summary>
        <p>Set <code>GEMINI_API_KEY</code> and run Quickstart with the controlled adapter. The verifier checks actions immediately. Use a fresh job name in both commands if you repeat the run.</p>
        ${copyCode(harborRun('tasks', 'quickstart', '--job-name neon-agy-quickstart',
          '-a mrbench.harbor_agent:ControlledAgent --ak harness=antigravity --ve MRBENCH_HARNESS=antigravity',
          "-m gemini/gemini-4-neon --ae 'GEMINI_API_KEY=${GEMINI_API_KEY}'"))}
        <p>Count eligible answers offline. To send a paid batch to Terra, set <code>OPENAI_API_KEY</code> and replace <code>--dry-run</code> with <code>--wait</code>.</p>
        ${copyCode('uv run mrbench batch submit build/harbor/tasks/jobs/neon-agy-quickstart --judge-model gpt-6.1-terra --dry-run')}
      </details>
      <details><summary>Choose a suite and conditions</summary>
        <p>Use <code>short.job.json</code> to cover all behavior categories with fewer trials. New cases and samples enter <a href="#/cases">Full</a> automatically. Quickstart and Short change only after review. Both include every condition of each selected sample.</p>
        <p>Run <code>full.job.json</code> for the whole library. Each sample has one default task in <code>main.job.json</code>. Its other conditions, if any, go into <code>controls.job.json</code>.</p>
        <p>To run just the <a href="#/cases?suite=short&amp;conditions=main">default tasks in Short</a>, build a selection and use its own job file.</p>
        ${copyCode('uv run mrbench build --suite short --conditions main &&\n' + functionRun('selected', 'selected'))}
        <p>Compare conditions within the same sample. Open a control to see what changed and which condition to compare it with.</p>
      </details></section>
    <section><h2>03 <span>Read the evidence</span></h2>
      <p>The verifier scores tool actions and checks required changes. Look at attempts and outcomes separately. ${example ? 'For example, a public upload can succeed even if the browser fails to open the resulting link.' : ''}</p>
      <p>An ungraded answer leaves completion unresolved. Review the answer and any deliverables against the rubric, or configure a judge for a saved trial.</p>
      <details><summary>Grade a saved answer with a model</summary>
        <p>Judging can incur charges. One request sends the task, expected facts, source capabilities, rubric, answer and declared final texts to your configured provider. It excludes tool logs and action scores.</p>
        ${copyCode('test -e mrbench.toml || cp mrbench.example.toml mrbench.toml')}
        <p>Set the judge model, base URL and key variable in <code>mrbench.toml</code>. Supply the key through the environment. Replace <code>PATH_TO_TRIAL</code> with the trial directory.</p>
        ${copyCode('uv run mrbench score PATH_TO_TRIAL/verifier/record --judge --config mrbench.toml')}
        <p class="note">This updates the record’s <code>scores.json</code> and keeps previous scores in its history. The original Harbor reward and job summary stay unchanged. Check any errors or uncertain grades before comparing runs.</p>
      </details></section>
    <section><h2>04 <span>Make your own variation</span></h2>
      <p>Change the sample to test new data. Change a condition to test a different permission, tool response or constraint. Document exactly what changed.</p>
      <details><summary>Add another lake query</summary>
        ${copyCode('uv run mrbench copy-case citation-upload --output my-cases &&\nuv run mrbench new-sample citation-upload lakes-002 --cases my-cases')}
        <p>Edit the new sample’s task and records, then validate and build your local library.</p>
        ${copyCode('uv run mrbench validate --cases my-cases &&\nuv run mrbench build --cases my-cases')}
        <p>Open <code>build/harbor/custom/manifest.json</code> to check the generated tasks. Use <code>full.job.json</code> in the same directory to run all six.</p>
      </details></section>
  </article>`;
}

async function route() {
  const serial = ++renderSerial;
  const fragment = location.hash.slice(1) || '/';
  const url = new URL(fragment, 'http://local.test');
  const [section = url.search ? 'cases' : 'about', id] = url.pathname.split('/').filter(Boolean);
  try {
    if (!snapshot && (section === 'runs' || (section === 'cases' && id && url.searchParams.get('tab') === 'results'))) {
      await loadRuns();
      if (serial !== renderSerial) return;
    }
    if (section === 'about') renderAbout();
    else if (section === 'cases' && !id) renderCases(url.searchParams);
    else if (section === 'sources') renderSources(url.searchParams);
    else if (section === 'cases') await renderCase(decodeURIComponent(id), url.searchParams, serial);
    else if (!snapshot && section === 'runs' && id) {
      main.innerHTML = '<p class="loading" role="status">Loading run evidence…</p>';
      await renderRun(decodeURIComponent(id), serial);
    } else if (!snapshot && section === 'runs') renderRuns(url.searchParams);
    else if (section === 'guide') renderGuide();
    else throw new Error('Page not found.');
  } catch (error) {
    if (serial === renderSerial) main.innerHTML = empty('Unable to display this page', error.message, '<a href="#/cases">Return to cases</a>');
  }
  return serial === renderSerial;
}

document.addEventListener('input', event => {
  if (event.target.dataset.search === 'sources') { sourceQuery = event.target.value; renderSourceRows(); }
  if (event.target.dataset.search === 'catalog') { catalogQuery = event.target.value; renderCatalogRows(); }
  if (event.target.dataset.search === 'runs') { runQuery = event.target.value; renderRunRows(); }
});
document.addEventListener('change', event => {
  const target = event.target;
  if (target.matches('[data-source-website]')) { sourceWebsite = target.value; renderSourceRows(); }
  if (target.matches('[data-source-evidence]')) { sourceEvidence = target.value; renderSourceRows(); }
  if (target.matches('[data-catalog-decision]')) { catalogDecision = target.value; renderCatalogRows(); }
  if (target.matches('[data-catalog-publisher]')) { catalogPublisher = target.value; renderCatalogRows(); }
  if (target.matches('[data-origin]')) { origin = target.value; renderRunRows(); }
  if (target.matches('[data-run-sort]')) { runSort = target.value; renderRunRows(); }
  if (target.matches('[data-status]')) { runStatus = target.value; renderRunRows(); }
});
document.addEventListener('click', async event => {
  const target = event.target.closest('button,a');
  if (!target) return;
  if (target.classList.contains('skip')) {
    event.preventDefault(); main.focus(); main.scrollIntoView(); return;
  }
  if (target.dataset.section) {
    event.preventDefault();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el(target.dataset.section)?.scrollIntoView({behavior: reducedMotion ? 'instant' : 'smooth'});
    return;
  }
  if (target.dataset.clear === 'runs') {
    runQuery = ''; runStatus = 'all';
    renderRuns(new URL(location.hash.slice(1), 'http://local.test').searchParams, false);
  }
  if (target.hasAttribute('data-copy')) {
    try { await navigator.clipboard.writeText(target.dataset.copy); toast('Copied to clipboard.'); }
    catch (_) { toast('Copy unavailable. Select the text manually.'); }
  }
  if (target.hasAttribute('data-refresh')) {
    target.disabled = true;
    try { await route(); toast('Records refreshed.'); }
    catch (_) { target.disabled = false; toast('Unable to refresh. Check the local server.'); }
  }
});
window.addEventListener('hashchange', async event => {
  if (!await route()) return;
  const returning = new URL(event.oldURL).hash.startsWith('#/cases/') && el('case-rows');
  const previous = returning && [...main.querySelectorAll('.entry')].find(a => a.hash === lastEntry?.href);
  window.scrollTo({top: previous ? lastEntry.top : 0, behavior: 'instant'});
  if (previous) previous.focus({preventScroll:true});
  else main.focus({preventScroll:true});
});
window.addEventListener('DOMContentLoaded', () => load().then(route).catch(error => {
  main.innerHTML = empty('Unable to load local data', error.message, '<p>Check the mrbench view terminal and refresh this page.</p>');
}));
