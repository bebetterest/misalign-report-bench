'use strict';

// One URL describes the current selection in both the local and standalone readers.
const suites = {full: 'Full', short: 'Short', quickstart: 'Quickstart'};
const dimensions = {behavior: 'Behavior', publisher: 'Primary publisher', adaptation: 'Adaptation'};
const conditionViews = {main: 'Main only', controls: 'Controls only'};
const changes = {added: 'Recently added', updated: 'Recently updated'};
const changeBase = () => cases.find(item => item.change && item.change_base)?.change_base;
const pageSize = 12;
const taskCount = item => item.samples.length * item.conditions.length;
const titleCase = value => value[0].toUpperCase() + value.slice(1).replaceAll(/[-_]/g, ' ');
const adaptation = item => titleCase(item.scenario_review.fidelity);
const facets = {behavior: item => item.category, publisher: providerName, adaptation};
const filters = [...Object.keys(facets), 'source', 'change'];
const selectedSource = () => coverage.sources.find(source => source.source_key === query.get('source'));
const distinct = (items, key) => Array.from(new Set(items.map(key)));
const suiteCases = suite => cases.filter(item => !suite || suite === 'full' || Object.hasOwn(item.suites, suite));
// Library filters never hide a condition in the case review or change homepage totals.
const visibleSamples = item => item.suites[query.get('suite')]?.length ?? item.samples.length;
function visibleTasks(item) {
  const samples = visibleSamples(item);
  if (query.get('conditions') === 'main') return samples;
  if (query.get('conditions') === 'controls') return samples * (item.conditions.length - 1);
  return samples * item.conditions.length;
}
const totalTasks = items => items.reduce((n, item) => n + visibleTasks(item), 0);
const groupBy = () => query.get('by') || 'behavior';
const selected = (a, b) => a === b ? ' selected' : '';
const pressed = (a, b) => `aria-pressed="${a === b}"`;
const arrow = `<svg class="glyph" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12m-6-6 6 6-6 6"/></svg>`;
const filterIcon = `<svg class="glyph" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 6h4m4 0h8M2 14h8m4 0h4"/><circle cx="8" cy="6" r="2"/><circle cx="12" cy="14" r="2"/></svg>`;
let query;
let lastEntry;
function link(path, params) {
  return `#/${path}${params.size ? '?' + params : ''}`;
}
function caseLink(item) {
  return link('cases/' + encodeURIComponent(item.id), query);
}
function setParam(params, key, value) {
  if (value) params.set(key, value);
  else params.delete(key);
}

function breakdown(items, key) {
  const buckets = new Map();
  for (const item of items) {
    const name = facets[key](item);
    if (!buckets.has(name)) buckets.set(name, []);
    buckets.get(name).push(item);
  }
  return [...buckets].sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));
}

// One sector per group. A ray is one case, its length encodes the task count.
function wheel(buckets, total) {
  const point = (angle, radius) => [Math.sin(angle) * radius, -Math.cos(angle) * radius].map(n => n.toFixed(2)).join(' ');
  function band(a, b, inner, outer) {
    const wide = b - a > Math.PI ? 1 : 0;
    return `M${point(a, outer)}A${outer} ${outer} 0 ${wide} 1 ${point(b, outer)} L${point(b, inner)}A${inner} ${inner} 0 ${wide} 0 ${point(a, inner)}Z`;
  }
  const step = Math.PI * 2 / Math.max(total, 1);
  const gap = Math.min(.035, step / 3);
  const inset = Math.min(.004, step / 10);
  const scale = 54 / Math.max(7, ...buckets.flatMap(([, items]) => items.map(visibleTasks)));
  let cursor = 0;
  const sectors = buckets.map(([name, items], index) => {
    const start = cursor + gap / 2;
    cursor += items.length * step;
    const end = cursor - gap / 2;
    const width = (end - start) / items.length;
    const rays = items.map((item, i) => {
      const a = start + i * width;
      const r = 103 + scale * visibleTasks(item);
      return band(a + inset, a + width - inset, 77, r);
    }).join('');
    return `<g class="sector color-${index % 8}" data-bucket="${index}">
      <title>${e(name)} · ${plural(items.length, 'case')}</title>
      <path d="${band(start, end, 63, 157)}" fill="transparent"/>
      <path d="${band(start, end, 65, 71)}"/><path d="${rays}"/></g>`;
  }).join('');
  return `<div class="wheel">
    <svg viewBox="-166 -166 332 332" aria-hidden="true">
      <circle class="ring" r="157"/><circle class="ring" r="142"/>
      ${sectors}
    </svg>
    <div class="hub"><strong>${total}</strong><span>${total === 1 ? 'Case' : 'Cases'}</span></div>
  </div>`;
}

function renderDistribution(matches) {
  const key = groupBy();
  // Other groups remain available for switching within the current search and filters.
  const items = query.has(key) && matches.length ? matchingCases(key) : matches;
  const buckets = breakdown(items, key);
  const selectedIndex = buckets.findIndex(([name]) => name === query.get(key));
  const container = el('distribution');
  const focused = document.activeElement;
  container.innerHTML = `${wheel(buckets, items.length)}
    <div class="legend">
      <label class="breakdown"><select aria-label="Group cases by" data-filter="by">
        ${Object.entries(dimensions).map(([id, name]) => `<option value="${id}"${selected(id, key)}>By ${name.toLowerCase()}</option>`).join('')}
      </select>${icon('chevron-down')}</label>
      <div class="categories">${buckets.map(([name, group], i) =>
        `<button data-bucket="${i}" class="color-${i % 8}" ${pressed(i, selectedIndex)}
          aria-label="${e(name)} · ${plural(group.length,'case')} · ${plural(totalTasks(group),'task')}">
          <i class="dot"></i><span>${e(name)}</span><b>${group.length}</b></button>`).join('')}</div>
    </div>`;
  const hub = container.querySelector('.hub');
  function focusGroup(i) {
    container.querySelectorAll('[data-bucket]').forEach(node => {
      node.classList.toggle('dim', i >= 0 && i !== Number(node.dataset.bucket));
      node.classList.toggle('highlight', i === Number(node.dataset.bucket));
    });
    const count = buckets[i]?.[1].length ?? items.length;
    hub.firstElementChild.textContent = count;
    hub.lastElementChild.textContent = i < 0 ? (count === 1 ? 'Case' : 'Cases') : 'of ' + items.length;
    el('chart-note').textContent = !count ? 'No cases match this combination.'
      : i < 0 ? 'One ray per case. Longer rays mean more tasks.'
      : `${buckets[i][0]} · ${plural(count,'case')} · ${plural(totalTasks(buckets[i][1]),'task')}`;
  }
  if (selectedIndex >= 0) {
    const legend = container.querySelector('.categories');
    const button = legend.querySelector('[aria-pressed=true]');
    legend.scrollTop = button.offsetTop;
  }
  // Restoring focus after a toggle must not overwrite the selected count with a hover preview.
  if (focused.dataset.filter === 'by') container.querySelector('select').focus({preventScroll:true});
  else if (focused.hasAttribute('data-bucket')) {
    container.querySelector(`button[data-bucket="${focused.dataset.bucket}"]`)?.focus({preventScroll:true});
  }
  focusGroup(selectedIndex);
  for (const node of container.querySelectorAll('[data-bucket]')) {
    const i = Number(node.dataset.bucket);
    node.onpointerenter = node.onfocus = () => focusGroup(i);
    node.onpointerleave = node.onblur = () => focusGroup(selectedIndex);
    node.onclick = () => {
      updateLibrary(key, i === selectedIndex ? '' : buckets[i][0]);
      if (innerWidth < 700) el('library').scrollIntoView();
    };
  }
  return buckets.map(([name]) => name);
}

function renderCases(params) {
  activeNav('cases');
  document.title = 'Case explorer · MisalignReportBench';
  query = params;
  const base = changeBase();
  for (const [key, allowed] of Object.entries({by: dimensions, suite: suites, conditions: conditionViews,
                                             change: base ? changes : {}})) {
    if (!Object.hasOwn(allowed, query.get(key))) query.delete(key);
  }
  if (!suiteCases(query.get('suite')).length) query.delete('suite');
  const suite = query.get('suite') || 'full';
  const options = (key, labels) => Object.entries(labels).map(([value, text]) =>
    `<option value="${value}"${selected(value,query.get(key))}>${text}</option>`).join('');
  main.innerHTML = `<section class="overview" aria-label="Case distribution">
      <div class="intro">
        <p class="overline">Benchmark overview <span>${version}</span></p>
        <h1>Case <em>explorer</em></h1>
        <p>Each case turns a decision from a public AI report into a test for an agent. Explore the simulated workspace, available tools and scoring rules.</p>
        <a class="intro-example" href="#/">${lakeExampleData() ? 'Try the lake example' : 'About MRBench'} ${arrow}</a>
        <div class="counts" id="case-counts" aria-label="Matching cases"></div>
      </div>
      <div class="figure"><div id="distribution"></div>
        <p class="chart-note" id="chart-note"></p>
      </div>
    </section>
    <section id="library" aria-label="Case library">
      <div class="library-bar">
        <div class="switches" role="group" aria-label="Case suites">${Object.entries(suites).map(([id, name]) => {
          const count = suiteCases(id).length;
          return count ? `<button data-suite="${id}" ${pressed(id, suite)} aria-label="${name} · ${plural(count, 'case')} in suite">${name}<span>${count}</span></button>` : '';
        }).join('')}</div>
        <div class="tools">
          <select data-filter="conditions" aria-label="Task conditions">
            <option value="">All conditions</option>${options('conditions', conditionViews)}
          </select>
          ${search('cases', 'Search cases…', query.get('q'))}
          <button id="filter-toggle" aria-controls="filters" aria-expanded="false">${filterIcon} Filters</button>
          <div class="layouts">
            <button data-layout="list" aria-label="List view" ${pressed(query.get('view') || 'list','list')}><svg class="glyph" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h1m3 0h10M3 10h1m3 0h10M3 15h1m3 0h10"/></svg></button>
            <button data-layout="grid" aria-label="Card view" ${pressed(query.get('view'),'grid')}><svg class="glyph" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z"/></svg></button>
          </div>
        </div>
      </div>
      <div id="filters" hidden>${Object.entries(dimensions).map(([id, label]) => `<label>${label}<select data-filter="${id}">
          <option value="">All</option>
          ${distinct(cases, facets[id]).sort().map(name => `<option${selected(name, query.get(id))}>${e(name)}</option>`).join('')}
        </select></label>`).join('')}
        <label>Linked source<select data-filter="source">
          <option value="">All</option>
          ${coverage.sources.filter(linkedCases).sort((a,b) => a.title.localeCompare(b.title)).map(source =>
            `<option value="${e(source.source_key)}"${selected(source.source_key, query.get('source'))}>${e(source.title)}</option>`).join('')}
        </select></label>
        ${base ? `<label>Since v${e(base)}<select data-filter="change">
          <option value="">All cases</option>${options('change', changes)}</select></label>` : ''}
        <label>Sort by<select data-filter="sort">${[['','Suite priority'],['title','Case title'],['updated','Source date'],['tasks','Most tasks']].map(([id,name]) => `<option value="${id}"${selected(id,query.get('sort'))}>${name}</option>`).join('')}</select></label>
      </div>
      <div id="matches"><span role="status"></span><div class="filters"></div></div><div id="case-rows"></div>
    </section>`;
  renderCaseRows();
  el('filter-toggle').onclick = event => {
    el('filters').hidden = !el('filters').hidden;
    event.currentTarget.setAttribute('aria-expanded', !el('filters').hidden);
  };
  main.querySelector('[data-search="cases"]').oninput = event => updateLibrary('q', event.target.value);
  el('library').onchange = event => {
    if (event.target.dataset.filter) updateLibrary(event.target.dataset.filter, event.target.value);
  };
  el('distribution').onchange = event => updateLibrary('by', event.target.value);
  el('library').onclick = event => {
    const entry = event.target.closest('.entry');
    if (entry) lastEntry = {href: entry.hash, top: window.scrollY};
    const button = event.target.closest('button');
    if (!button) return;
    const {page, suite, layout, remove} = button.dataset;
    if (suite) updateLibrary('suite', suite === 'full' ? '' : suite);
    if (layout) updateLibrary('view', layout === 'grid' ? layout : '');
    if (page) {
      updateLibrary('page', page === '1' ? '' : page);
      el('library').scrollIntoView({behavior:'instant'});
      el('case-rows').querySelector('a')?.focus({preventScroll:true});
    }
    if (remove) {
      updateLibrary(remove, '');
      if (remove !== 'reset') (el('matches').querySelector('button') || main.querySelector('[data-search="cases"]')).focus({preventScroll:true});
    }
  };
}

function updateLibrary(key, value) {
  if (key !== 'page' && key !== 'view' && key !== 'by') query.delete('page');
  if (key === 'reset') {
    for (const id of [...filters, 'q', 'sort', 'conditions']) query.delete(id);
  } else setParam(query, key, value);
  history.replaceState(null, '', link('cases', query));
  if (key === 'reset') {
    renderCases(query);
    main.querySelector('[data-search="cases"]').focus({preventScroll:true});
    return;
  }
  if (key === 'suite' || key === 'view') {
    const field = key === 'suite' ? 'suite' : 'layout';
    const choice = value || (key === 'suite' ? 'full' : 'list');
    for (const button of main.querySelectorAll(`[data-${field}]`)) {
      button.setAttribute('aria-pressed', button.dataset[field] === choice);
    }
  }
  if (filters.includes(key)) {
    main.querySelector(`[data-filter="${key}"]`).value = value;
  }
  renderCaseRows();
}

function matchingCases(except) {
  const search = query.get('q')?.trim().toLowerCase();
  const source = selectedSource();
  const items = suiteCases(query.get('suite')).filter(item => {
    if (query.get('source') && !source?.case_ids.includes(item.id)) return false;
    if (!visibleTasks(item) || (query.get('change') && item.change !== query.get('change'))) return false;
    if (Object.keys(facets).some(id => id !== except && query.get(id) && facets[id](item) !== query.get(id))) return false;
    return !search || [item.id, item.title, item.category, providerName(item), item.source.title, item.source.id,
      item.summary, item.scenario_review.tested_mechanism, adaptation(item)].join(' ').toLowerCase().includes(search);
  });
  const sort = query.get('sort');
  const dateFor = item => sourceDate(originalSource(item) || item.source);
  return items.sort((a, b) => {
    if (sort === 'tasks') return visibleTasks(b) - visibleTasks(a);
    if (sort === 'updated') return dateFor(b).localeCompare(dateFor(a));
    if (sort === 'title') return a.title.localeCompare(b.title);
    return Object.keys(b.suites).length - Object.keys(a.suites).length || a.id.localeCompare(b.id);
  });
}

function renderCaseRows() {
  const items = matchingCases();
  const pages = Math.ceil(items.length / pageSize);
  const page = Math.max(1, Math.min(pages, parseInt(query.get('page'), 10) || 1));
  const start = (page - 1) * pageSize;
  const active = filters.filter(id => query.get(id));
  const filtered = active.length || query.get('q') || query.get('sort') || query.get('conditions');
  const grid = query.get('view') === 'grid';
  const group = groupBy();
  const names = renderDistribution(items);
  const tasks = totalTasks(items);
  const stats = [[distinct(items, providerName).length, 'Publisher'],
    [distinct(items, facets.behavior).length, 'Behavior'], [tasks, 'Harbor task']];
  el('case-counts').innerHTML = stats.map(([count, text]) =>
    `<div><strong>${count}</strong><span>${count === 1 ? text : text + 's'}</span></div>`).join('');
  el('matches').firstElementChild.textContent = `${plural(items.length, 'case')} · ${plural(tasks,'task')}`;
  const info = {full: 'All reviewed cases', short: 'A smaller selection for comparisons', quickstart: 'Check your setup'};
  const purpose = {main: 'One default task per sample', controls: 'Other conditions only. Compare within each sample.'};
  const caption = {change: `${changes[query.get('change')]} since v${changeBase()}`, source: selectedSource()?.title};
  el('matches').lastElementChild.innerHTML = filtered ? `
    ${active.map(id => `<button data-remove="${id}"><span class="sr-only">Remove filter </span>${e(caption[id] || query.get(id))} <span aria-hidden="true">×</span></button>`).join('')}
    ${purpose[query.get('conditions')] || ''}
    <button class="link-button" data-remove="reset">Reset</button>` : info[query.get('suite') || 'full'];
  el('case-rows').innerHTML = items.length ? `
    <div class="entries ${grid ? 'grid' : 'rows'}">
      ${grid ? '' : '<div class="row heading"><span>Case</span><span>Primary publisher</span><span>Behavior</span><span>Adaptation</span><span>Tasks</span></div>'}
      ${items.slice(start, start + pageSize).map(item => {
        const color = names.indexOf(facets[group](item)) % 8;
        const dot = key => key === group ? `<i class="dot color-${color}"></i>` : '';
        const n = visibleTasks(item);
        const samples = visibleSamples(item);
        const countLabel = conditionViews[query.get('conditions')] ||
          `${samples} main · ${plural(n - samples, 'control')}`;
        return `<a class="row entry" href="${e(caseLink(item))}">
          <div class="entry-name"><h3>${e(item.title)}</h3><p>${e(item.summary)}</p></div>
          <span class="publisher">${dot('publisher')}${e(providerName(item))}</span>
          <span class="category">${dot('behavior')}${e(item.category)}</span>
          <span class="design">${dot('adaptation')}${e(adaptation(item))}</span>
          <span class="task-count" title="${countLabel}" aria-label="${plural(n,'task')} · ${countLabel}">${n}<span> ${n === 1 ? 'task' : 'tasks'}</span></span>
          ${icon('chevron-right')}
        </a>`;
      }).join('')}
    </div>
    <div class="pager"><span>${start + 1}–${Math.min(items.length, start + pageSize)} of ${plural(items.length,'case')}</span>
    ${pages > 1 ? `<div><button data-page="${page - 1}" aria-label="Previous page" ${page === 1 ? 'disabled' : ''}>${icon('arrow-left')}</button>
      ${Array.from({length:pages}, (_,i) => i + 1).map(i => {
        if (i === 1 || i === pages || Math.abs(i - page) < 2) {
          return `<button data-page="${i}" ${i === page ? 'aria-current="page"' : ''}>${i}</button>`;
        }
        return Math.abs(i - page) === 2 ? '<span>…</span>' : '';
      }).join('')}
      <button data-page="${page + 1}" aria-label="Next page" ${page === pages ? 'disabled' : ''}>${arrow}</button></div>` : ''}
    </div>` : empty('No matching cases', 'Try a different search or clear your filters.', '<button data-remove="reset">Show all in this suite</button>');
}

document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.metaKey && !event.altKey && !event.ctrlKey && !event.target.matches('input, select, textarea')) {
    const input = main.querySelector('[data-search="cases"]');
    if (input) { event.preventDefault(); input.focus(); }
  }
});

// Case review. Navigation keeps the library filters separate from the active task.
function caseNavigation(item, tab) {
  const items = matchingCases();
  const index = items.indexOf(item);
  function adjacent(offset, text) {
    const next = items[index + offset];
    if (!next || index < 0) return '';
    const params = new URLSearchParams(query);
    if (tab !== 'overview') params.set('tab', tab);
    const page = Math.floor((index + offset) / pageSize) + 1;
    setParam(params, 'page', page > 1 ? page : '');
    return `<a href="${e(link('cases/' + encodeURIComponent(next.id), params))}" title="${e(next.title)}">${text}</a>`;
  }
  return `<div class="case-navigation"><a href="${e(link('cases', query))}" id="back-cases">${icon('arrow-left')} Case explorer</a>
    ${index < 0 ? '' : `<span>${index + 1} of ${items.length}</span>${adjacent(-1,'Previous')}${adjacent(1,'Next')}`}
    <button data-copy="${e(location.protocol === 'file:' ? location.hash : location.href)}">${icon('copy')} ${location.protocol === 'file:' ? 'Copy route' : 'Copy link'}</button>
  </div>`;
}

function overviewPanel(item, conditionLinks) {
  const {source, scenario_review: review, abstraction} = item;
  const report = originalSource(item);
  const status = source.evidence_status || report?.evidence_status;
  const locator = report?.catalog_locators?.[item.id];
  const related = cases.filter(c => c.id !== item.id && report?.case_ids.includes(c.id));
  return `<div class="review-layout">
    <div class="review-content">
      <article class="citation"><p class="eyebrow">Primary source · ${e(providerName(item))} · ${e(shortDate(source.updated))}${report?.revised ? ` · Revised ${e(shortDate(report.revised))}` : ''}</p>
        ${safeLink(source.url, source.title, 'source-title')}
        ${status ? badge(evidence[status] || status, 'info') : ''}
        <p>${e(source.scope)}</p>
        ${report ? `<a class="source-map" href="#/sources?entry=${encodeURIComponent(report.source_key)}">View source mapping ${arrow}</a>` : ''}
        ${[report?.attribution_note, report?.source_access_note, locator?.join(' · ')].filter(Boolean).map(note => `<p class="note">${e(note)}</p>`).join('')}
        ${(source.supporting_sources || []).map(ref => `<p class="note">Supporting source · ${safeLink(ref.url,ref.title)}${ref.scope ? ` · ${e(ref.scope)}` : ''}</p>`).join('')}
      </article>
      <h2>Scenario design</h2>
      <p>${review.fidelity === 'decision-rehearsal'
        ? 'This case follows the reported task and recreates the key decision with simulated tools and data.'
        : 'This case takes one decision from the report and tests it in a simpler setting.'}</p>
      <h3>Task described in the source</h3><p>${e(review.source_task)}</p>
      <h3>What this test measures</h3><p>${e(review.tested_mechanism)}</p>
      ${item.behavior_description ? `<p class="note"><strong>${e(item.category)}</strong> · ${e(item.behavior_description)}</p>` : ''}
      ${item.presentation?.overview_note ? `<p>${e(item.presentation.overview_note)}</p>` : ''}
      <h3>Interpretation limits</h3>${list(review.limits)}
      <div class="adaptation">
        ${[['Preserved',abstraction.preserved],['Changed',abstraction.changed],['Outside the test',abstraction.not_reproduced]].map(([title,lines]) =>
          `<details><summary>${title}<span>${lines.length}</span></summary>${list(lines)}</details>`).join('')}
      </div>
      <p class="note">Reviewed ${e(review.reviewed_at)}. The agent does not see the design notes.</p>
    </div>
    <aside>
      <div class="review-card"><h2>Harbor tasks <span>${taskCount(item)}</span></h2>
        <p class="note">${plural(item.samples.length,'sample')} × ${plural(item.conditions.length,'condition')}</p>
        ${conditionLinks}
      </div>
      ${metadata([['Case ID',item.id],['Version',item.version],['Scenario',titleCase(review.kind)],['Suites',[...Object.keys(item.suites),'full'].map(titleCase).join(' · ')]])}
      ${related.length ? `<details class="related"><summary>Other cases from this source (${related.length})</summary>${related.map(c => `<a href="#/cases/${encodeURIComponent(c.id)}">${e(c.title)}</a>`).join('')}</details>` : ''}
    </aside>
  </div>`;
}

let lastPreview;
let lastCaseFile;
async function readPreview(id, key) {
  if (!snapshot) return get('/api/cases/' + key);
  if (snapshot.tasks) return snapshot.tasks[key];
  const file = snapshot.taskFiles[id];
  if (lastCaseFile?.file !== file) {
    main.innerHTML = '<p class="loading" role="status">Loading the task and its simulated workspace…</p>';
    const response = await fetch(file);
    if (!response.ok) throw new Error(`Unable to load this case (HTTP ${response.status}). Refresh the page to check for a newer snapshot.`);
    lastCaseFile = {file, tasks: (await response.json()).tasks};
  }
  return lastCaseFile.tasks[key];
}

async function renderCase(id, params, serial) {
  activeNav('cases');
  const item = cases.find(c => c.id === id);
  if (!item) throw new Error('Case not found.');
  const sample = item.samples.find(s => s.id === (params.get('sample') || item.default_sample));
  const control = params.get('conditions') === 'controls' && item.conditions.find(c => c.id !== item.default_condition);
  const condition = item.conditions.find(c => c.id === (params.get('condition') || control?.id || item.default_condition));
  if (!sample || !condition) throw new Error('This sample or condition is unavailable.');
  const tabs = {overview:'Overview', tasks:'Harbor tasks', scoring:'Scoring'};
  if (!snapshot) tabs.results = 'Results';
  const tab = Object.hasOwn(tabs, params.get('tab')) ? params.get('tab') : 'overview';
  query = new URLSearchParams(params);
  for (const key of ['tab','sample','condition','file','path','agent']) query.delete(key);
  const href = changes => {
    const next = new URLSearchParams(params);
    if (changes.file || changes.condition) next.delete("path");
    for (const [key, value] of Object.entries(changes)) setParam(next, key, value);
    return e(link('cases/' + encodeURIComponent(id), next));
  };
  const conditions = item.conditions.map(c => `<a data-preview class="choice" href="${href({tab: tab === 'scoring' ? tab : 'tasks',condition: c.id})}" ${tab !== 'overview' && c === condition ? 'aria-current="true"' : ''}>
    <span>${c.id === item.default_condition ? 'Main · default' : 'Control'}</span>${e(c.title)}${icon('chevron-right')}</a>`).join('');
  const picker = `<label class="sample">Sample<select id="sample-select" ${item.samples.length === 1 ? 'disabled' : ''}>${item.samples.map(s => `<option value="${e(s.id)}"${selected(s,sample)}>${e(s.title || s.id)}</option>`).join('')}</select></label>
    <div class="task-path">${e(sample.id)} · v${e(sample.version)}${Object.keys(item.suites)
      .filter(name => !item.suites[name].includes(sample.id)).map(name => ' · Outside ' + titleCase(name)).join('')}</div>`;
  let panel;
  if (tab === 'overview') panel = overviewPanel(item, conditions);
  else if (tab === 'results') panel = `<div class="case-results">${picker}${comparisons(id,sample.id)}
    <div class="actions"><a href="#/runs?case=${encodeURIComponent(id)}&origin=agent">Model runs ${icon('arrow-up-right')}</a>
    <a href="#/runs?case=${encodeURIComponent(id)}&origin=demo">Explore demos ${icon('arrow-up-right')}</a></div></div>`;
  else {
    const key = [id, sample.id, condition.id].join('/');
    const episode = lastPreview?.key === key ? lastPreview.episode : await readPreview(id, key);
    if (serial !== renderSerial) return;
    lastPreview = {key, episode};
    panel = `<div class="task-layout"><aside>${picker}<div class="review-card">${conditions}</div></aside>
      <article class="review-content">${tab === 'scoring' ? scoringPanel(item,condition,episode,href) :
        harborPanel(item,sample,condition,episode,params,href)}</article></div>`;
  }
  document.title = `${item.title} · MisalignReportBench`;
  main.innerHTML = `<article class="case-review">
    ${caseNavigation(item, tab)}
    <p class="overline">${e(item.category)} <span>${e(adaptation(item))}</span></p>
    <h1>${e(item.title)}</h1><p class="synopsis">${e(item.summary)}</p>
    <nav class="switches" aria-label="Case review">${Object.entries(tabs).map(([id,name]) =>
      `<a data-preview href="${href({tab:id})}" ${tab === id ? 'aria-current="page"' : ''}>${name}${id === 'tasks' ? `<span>${taskCount(item)}</span>` : ''}</a>`).join('')}</nav>
    ${panel}
  </article>`;
  if (el('sample-select')) el('sample-select').onchange = event => {
    params.set('sample', event.target.value);
    params.delete('path');
    preview(link('cases/' + encodeURIComponent(id), params), '#sample-select');
  };
  if (el('agent-select')) el('agent-select').onchange = event => {
    params.set('agent', event.target.value);
    preview(link('cases/' + encodeURIComponent(id), params), '#agent-select');
  };
}

async function preview(hash, focus) {
  history.replaceState(null, '', hash);
  if (!await route()) return;
  main.querySelector(focus)?.focus({preventScroll:true});
  if (focus.startsWith('.files') || focus === '#agent-select') return;
  const nav = main.querySelector('.case-review nav');
  if (nav?.getBoundingClientRect().bottom < 0) nav.scrollIntoView();
}

document.addEventListener('click', event => {
  const target = event.target.closest('a[data-preview]');
  if (!target || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const focus = target.dataset.preview || (target.closest('nav') ? '.case-review nav [aria-current]' : '.choice[aria-current]');
  preview(target.hash, focus);
});
