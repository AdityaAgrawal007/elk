// Element Selections
const queryForm = document.getElementById('query-form');
const questionInput = document.getElementById('question');
const submitBtn = document.getElementById('submit-btn');

const queryPlaceholder = document.getElementById('query-placeholder');
const queryCode = document.getElementById('query-code');

const resultsPlaceholder = document.getElementById('results-placeholder');
const resultsLoader = document.getElementById('results-loader');
const resultsSummary = document.getElementById('results-summary');
const resultsTableWrapper = document.getElementById('results-table-wrapper');
const resultsJson = document.getElementById('results-json');
const resultTabs = document.getElementById('result-tabs');

const btnTable = document.getElementById('btn-table');
const btnJson = document.getElementById('btn-json');

const retryWarning = document.getElementById('retry-warning');
const retryMsg = document.getElementById('retry-msg');
const errorBox = document.getElementById('error-box');
const errorMsg = document.getElementById('error-msg');
const errorTitle = document.getElementById('error-title');

const summaryHits = document.getElementById('summary-hits');
const summaryTook = document.getElementById('summary-took');

const summaryBlock = document.getElementById('summary-block');
const summaryContent = document.getElementById('summary-content');

const stepperOverallStatus = document.getElementById('stepper-overall-status');

// State Management
let currentResults = null;
let currentView = 'table'; // 'table' | 'json'

// Helpers Tag clicks
document.querySelectorAll('.helper-tag').forEach(tag => {
  tag.addEventListener('click', () => {
    questionInput.value = tag.getAttribute('data-query');
    questionInput.focus();
  });
});

// View Tab Toggles
btnTable.addEventListener('click', () => {
  currentView = 'table';
  btnTable.classList.add('active');
  btnJson.classList.remove('active');
  renderDataView();
});

btnJson.addEventListener('click', () => {
  currentView = 'json';
  btnJson.classList.add('active');
  btnTable.classList.remove('active');
  renderDataView();
});

// Stepper Management
const STAGES = ['validation', 'grounding', 'correlation_query', 'summarization'];

function resetStepper() {
  stepperOverallStatus.className = 'step-badge badge-running';
  stepperOverallStatus.textContent = 'Running';

  STAGES.forEach((stage, idx) => {
    const item = document.getElementById(`step-${stage}`);
    const badge = document.getElementById(`badge-${stage}`);
    const msg = document.getElementById(`msg-${stage}`);
    const diag = document.getElementById(`diag-${stage}`);
    const options = document.getElementById(`options-${stage}`);
    const iconInner = item.querySelector('.step-icon-inner');

    item.className = 'step-item';
    badge.className = 'step-badge badge-pending';
    badge.textContent = 'Pending';
    if (iconInner) iconInner.textContent = idx + 1;
    if (diag) {
      diag.classList.add('hidden');
      diag.innerHTML = '';
    }
    if (options) {
      options.classList.add('hidden');
      options.innerHTML = '';
    }
  });
}

function updateStepperStage(item) {
  const { stage, status, message, diagnostic, detail, options } = item;
  const stepElem = document.getElementById(`step-${stage}`);
  const badge = document.getElementById(`badge-${stage}`);
  const msg = document.getElementById(`msg-${stage}`);
  const diagElem = document.getElementById(`diag-${stage}`);
  const optionsElem = document.getElementById(`options-${stage}`);

  if (!stepElem || !badge) return;

  stepElem.className = `step-item step-${status}`;
  const iconInner = stepElem.querySelector('.step-icon-inner');

  if (status === 'running') {
    badge.className = 'step-badge badge-running';
    badge.textContent = 'Running';
    if (iconInner) iconInner.innerHTML = `<span class="spinner" style="width:10px;height:10px;border-width:2px;"></span>`;
  } else if (status === 'ok') {
    badge.className = 'step-badge badge-ok';
    badge.textContent = 'Completed';
    if (iconInner) iconInner.textContent = '✓';
  } else if (status === 'failed') {
    badge.className = 'step-badge badge-failed';
    badge.textContent = 'Failed';
    if (iconInner) iconInner.textContent = '✕';
    stepperOverallStatus.className = 'step-badge badge-failed';
    stepperOverallStatus.textContent = 'Failed';
  } else if (status === 'needs_clarification') {
    badge.className = 'step-badge badge-clarification';
    badge.textContent = 'Clarification';
    if (iconInner) iconInner.textContent = '?';
    stepperOverallStatus.className = 'step-badge badge-clarification';
    stepperOverallStatus.textContent = 'Needs Clarification';
  }

  if (message && msg) {
    msg.textContent = message;
  }

  // Render inline diagnostic if present
  if (diagnostic && diagElem) {
    diagElem.classList.remove('hidden');
    diagElem.innerHTML = `
      <h5>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
        Diagnostic Information
      </h5>
      <div class="diag-grid">
        <span class="diag-label">Searched Value:</span>
        <span class="diag-val">${escapeHtml(diagnostic.searchedValue || 'N/A')}</span>
        <span class="diag-label">Searched Field:</span>
        <span class="diag-val">${escapeHtml(diagnostic.searchedField || 'unknown')}</span>
        <span class="diag-label">Stage:</span>
        <span class="diag-val">${escapeHtml(diagnostic.failedStage || stage)}</span>
        <span class="diag-label">Specific Reason:</span>
        <span class="diag-val">${escapeHtml(diagnostic.reason || 'N/A')}</span>
      </div>
      <div class="diag-action">
        <strong>Suggested Action:</strong> ${escapeHtml(diagnostic.nextAction || 'Please check input.')}
      </div>
    `;
  }

  // Render options if present (from disambiguation / partial search)
  const optionList = options || detail?.options;
  if (optionList && Array.isArray(optionList) && optionList.length > 0 && optionsElem) {
    optionsElem.classList.remove('hidden');
    optionsElem.innerHTML = `
      <div style="font-weight:600;font-size:12px;color:#92400e;margin-bottom:4px;">Select a matching record to proceed:</div>
      ${optionList.map((opt, idx) => `
        <div class="option-card" data-corr="${escapeHtml(opt.correlationId || '')}" data-val="${escapeHtml(opt.value || opt.matched_value || '')}">
          <div>
            <strong>${escapeHtml(opt.field || 'field')}:</strong> ${escapeHtml(opt.value || opt.matched_value || 'N/A')}
            <span class="option-meta">
              <span>Log: ${escapeHtml(opt.log_type || 'Unknown')}</span>
              <span>Time: ${escapeHtml(String(opt.timestamp || 'N/A'))}</span>
            </span>
          </div>
          <button class="option-btn">Select</button>
        </div>
      `).join('')}
    `;

    optionsElem.querySelectorAll('.option-card').forEach(card => {
      card.addEventListener('click', () => {
        const corr = card.getAttribute('data-corr');
        const val = card.getAttribute('data-val');
        if (corr) {
          executeSearchWithCorrelationId(questionInput.value.trim(), corr);
        } else if (val) {
          questionInput.value = val;
          executeSearchWithCorrelationId(val, null);
        }
      });
    });
  }
}

// Form Submit Handler
queryForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = questionInput.value.trim();
  if (!question) return;
  executeSearchWithCorrelationId(question, null);
});

async function executeSearchWithCorrelationId(question, resolvedCorrelationId) {
  resetUI();
  resetStepper();
  showLoading(true);

  try {
    const response = await fetch('/query', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      body: JSON.stringify({
        question,
        correlationId: resolvedCorrelationId,
        stream: true
      })
    });

    if (!response.ok && !response.headers.get('content-type')?.includes('text/event-stream')) {
      const errData = await response.json();
      throw errData;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep partial line in buffer

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data:')) {
          const jsonStr = trimmed.substring(5).trim();
          if (!jsonStr) continue;

          try {
            const eventPayload = JSON.parse(jsonStr);
            handleStreamEvent(eventPayload, question);
          } catch (pe) {
            console.warn('Could not parse SSE event:', jsonStr);
          }
        }
      }
    }

  } catch (err) {
    console.error('Error executing query pipeline:', err);
    showError(err);
  } finally {
    showLoading(false);
  }
}

function handleStreamEvent(eventPayload, originalQuestion) {
  const { event, data } = eventPayload;

  if (event === 'stage') {
    updateStepperStage(data);
  } else if (event === 'complete') {
    handlePipelineComplete(data, originalQuestion);
  } else if (event === 'error') {
    showError(data);
  }
}

function handlePipelineComplete(data, originalQuestion) {
  stepperOverallStatus.className = data.success ? 'step-badge badge-ok' : 'step-badge badge-failed';
  stepperOverallStatus.textContent = data.success ? 'Completed' : (data.needsClarification ? 'Clarification Required' : 'Failed');

  // Handle Query DSL display
  const primaryResult = (data.results && data.results[0]) || data;
  if (primaryResult.query) {
    displayQuery(primaryResult.query);
  }

  // Handle Note
  if (primaryResult.note) {
    retryWarning.classList.remove('hidden');
    retryWarning.innerHTML = `<h4>⚠️ Notice</h4><p>${escapeHtml(primaryResult.note)}</p>`;
  }

  // Handle AI Summary
  if (primaryResult.summary) {
    summaryContent.textContent = primaryResult.summary;
    summaryBlock.classList.remove('hidden');
  } else if (data.summary) {
    summaryContent.textContent = data.summary;
    summaryBlock.classList.remove('hidden');
  } else {
    summaryBlock.classList.add('hidden');
  }

  // Handle Results Display (Hits / Aggs)
  const esResult = primaryResult.esResult || primaryResult.resultsData || data.resultsData;
  if (esResult) {
    displayResults(esResult);
  } else if (data.results && data.results.length > 0) {
    // Combine hits from multiple pieces
    const combinedHits = [];
    data.results.forEach(r => {
      const h = r.esResult?.hits?.hits || [];
      h.forEach(item => combinedHits.push(item));
    });
    if (combinedHits.length > 0) {
      displayResults({
        took: data.results.reduce((acc, r) => acc + (r.esResult?.took || 0), 0),
        hits: {
          total: { value: combinedHits.length },
          hits: combinedHits
        }
      });
    }
  }

  // Handle Partial Failures (Concatenated / Multi-piece queries)
  if (data.failures && data.failures.length > 0) {
    errorBox.classList.remove('hidden');
    errorTitle.textContent = data.results && data.results.length > 0 ? 'Partial Execution Notice' : 'Query Failed';
    
    let failureHtml = '';
    data.failures.forEach(f => {
      const diag = f.diagnostic;
      if (diag) {
        failureHtml += `
          <div style="margin-bottom:8px;">
            <strong>${escapeHtml(diag.searchedField || 'Identifier')}: "${escapeHtml(diag.searchedValue || '')}"</strong> — ${escapeHtml(diag.reason || f.error || 'Failed')}
            <br><small style="color:#7f1d1d;">Suggested Action: ${escapeHtml(diag.nextAction || 'Check input.')}</small>
          </div>
        `;
      } else {
        failureHtml += `<div>${escapeHtml(f.error || f.message || 'One or more pieces failed.')}</div>`;
      }
    });
    errorMsg.innerHTML = failureHtml;
  }

  // Handle Needs Clarification
  if (data.needsClarification && data.message) {
    errorBox.classList.remove('hidden');
    errorBox.className = 'alert alert-info';
    errorTitle.textContent = 'Clarification Required';
    errorMsg.textContent = data.message;
  }
}

// UI helper functions
function resetUI() {
  errorBox.classList.add('hidden');
  errorBox.className = 'alert alert-error';
  errorTitle.textContent = 'Query Failed';
  retryWarning.classList.add('hidden');
  retryWarning.innerHTML = `<h4>⚠️ Notice</h4><p id="retry-msg"></p>`;
  resultsPlaceholder.classList.add('hidden');
  resultsSummary.classList.add('hidden');
  resultsTableWrapper.classList.add('hidden');
  resultsJson.classList.add('hidden');
  resultTabs.classList.add('hidden');
  queryCode.classList.add('hidden');
  queryPlaceholder.classList.remove('hidden');
  if (summaryBlock) {
    summaryBlock.classList.add('hidden');
  }
}

function showLoading(isLoading) {
  if (isLoading) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner"></span> &nbsp; Searching...`;
    resultsLoader.classList.remove('hidden');
    resultsPlaceholder.classList.add('hidden');
  } else {
    submitBtn.disabled = false;
    submitBtn.innerHTML = `<span class="btn-text">Execute Search</span>`;
    resultsLoader.classList.add('hidden');
  }
}

function displayQuery(query) {
  queryPlaceholder.classList.add('hidden');
  queryCode.classList.remove('hidden');
  queryCode.innerHTML = syntaxHighlight(query);
}

function displayResults(esResponse) {
  currentResults = esResponse;
  
  const took = esResponse.took !== undefined ? esResponse.took : 0;
  const hitsTotal = esResponse.hits?.total?.value !== undefined 
    ? esResponse.hits.total.value 
    : (esResponse.hits?.total || 0);

  summaryHits.textContent = hitsTotal;
  summaryTook.textContent = `${took}ms`;
  
  resultsSummary.classList.remove('hidden');
  resultTabs.classList.remove('hidden');

  if (esResponse.aggregations && Object.keys(esResponse.aggregations).length > 0) {
    currentView = 'table';
    btnTable.classList.add('active');
    btnJson.classList.remove('active');
  }

  renderDataView();
}

function renderDataView() {
  if (!currentResults) return;

  if (currentView === 'table') {
    resultsJson.classList.add('hidden');
    resultsTableWrapper.classList.remove('hidden');
    
    if (currentResults.aggregations && Object.keys(currentResults.aggregations).length > 0) {
      renderAggregations(currentResults.aggregations);
    } else {
      renderHits(currentResults.hits?.hits || []);
    }
  } else {
    resultsTableWrapper.classList.add('hidden');
    resultsJson.classList.remove('hidden');
    resultsJson.innerHTML = syntaxHighlight(currentResults);
  }
}

function renderHits(hits) {
  const tableHeaders = document.getElementById('table-headers');
  const tableBody = document.getElementById('table-body');
  
  if (hits.length === 0) {
    tableHeaders.innerHTML = `<th>No Logs Found</th>`;
    tableBody.innerHTML = `<tr><td style="text-align: center; padding: 2rem;">No matching documents in the Elasticsearch index.</td></tr>`;
    return;
  }

  const allKeys = new Set();
  hits.forEach(hit => {
    if (hit._source) {
      Object.keys(hit._source).forEach(k => allKeys.add(k));
    }
  });

  const priorityCols = [
    'MessageGuid',
    'Status',
    'Sender',
    'Receiver',
    'LogLevel',
    'IntegrationFlowName',
    'LogStart',
    'timestamp',
    'correlationID',
    'CorrelationId'
  ];

  const headers = priorityCols.filter(c => allKeys.has(c));
  allKeys.forEach(k => {
    if (!headers.includes(k)) {
      headers.push(k);
    }
  });

  tableHeaders.innerHTML = headers.map(h => `<th>${escapeHtml(h)}</th>`).join('');

  tableBody.innerHTML = hits.map(hit => {
    const source = hit._source || {};
    return `
      <tr>
        ${headers.map(col => {
          let val = source[col];
          if (val === undefined || val === null) {
            return `<td>-</td>`;
          }
          if (col === 'Status') {
            return `<td><span class="status-pill status-${val}">${escapeHtml(val)}</span></td>`;
          }
          if (col === 'LogLevel' || col === 'level') {
            return `<td><strong>${escapeHtml(String(val))}</strong></td>`;
          }
          if (typeof val === 'object') {
            return `<td>${escapeHtml(JSON.stringify(val))}</td>`;
          }
          return `<td>${escapeHtml(String(val))}</td>`;
        }).join('')}
      </tr>
    `;
  }).join('');
}

function renderAggregations(aggs) {
  const tableHeaders = document.getElementById('table-headers');
  const tableBody = document.getElementById('table-body');
  
  tableHeaders.innerHTML = `
    <th>Aggregation Name</th>
    <th>Bucket Value / Key</th>
    <th>Document Count</th>
  `;

  let rowsHtml = '';
  
  for (const [aggKey, aggData] of Object.entries(aggs)) {
    if (aggData.buckets && Array.isArray(aggData.buckets)) {
      aggData.buckets.forEach(b => {
        const keyVal = b.key_as_string || b.key;
        rowsHtml += `
          <tr>
            <td><strong>${escapeHtml(aggKey)}</strong></td>
            <td>${escapeHtml(String(keyVal))}</td>
            <td><span class="status-pill status-COMPLETED">${b.doc_count}</span></td>
          </tr>
        `;
      });
    } else if (aggData.value !== undefined) {
      rowsHtml += `
        <tr>
          <td><strong>${escapeHtml(aggKey)}</strong></td>
          <td>Metric Value</td>
          <td><span class="status-pill status-COMPLETED">${aggData.value}</span></td>
        </tr>
      `;
    }
  }

  if (!rowsHtml) {
    rowsHtml = `<tr><td colspan="3" style="text-align: center;">No bucket details available in aggregation.</td></tr>`;
  }

  tableBody.innerHTML = rowsHtml;
}

function showError(err) {
  errorBox.classList.remove('hidden');
  
  const diag = err.diagnostic;
  if (diag) {
    errorTitle.textContent = `Stage ${diag.failedStage || 'Execution'} Failure`;
    errorMsg.innerHTML = `
      <div><strong>Reason:</strong> ${escapeHtml(diag.reason || err.message || 'Operation failed')}</div>
      <div style="margin-top:4px;"><strong>Searched:</strong> ${escapeHtml(diag.searchedField || '')} = ${escapeHtml(diag.searchedValue || '')}</div>
      <div style="margin-top:6px;font-weight:600;color:#7f1d1d;"><strong>Action:</strong> ${escapeHtml(diag.nextAction || 'Please check input.')}</div>
    `;
  } else {
    errorMsg.textContent = err.message || err.error || 'Server error occurred';
  }

  if (err.failedQuery) {
    displayQuery(err.failedQuery);
  } else if (err.rawResponse) {
    queryPlaceholder.classList.add('hidden');
    queryCode.classList.remove('hidden');
    queryCode.textContent = `Raw response:\n\n${err.rawResponse}`;
  }
}

function syntaxHighlight(json) {
  if (typeof json !== 'string') {
    json = JSON.stringify(json, undefined, 2);
  }
  json = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return json.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g, function (match) {
    let cls = 'number';
    if (/^"/.test(match)) {
      if (/:$/.test(match)) {
        cls = 'key';
      } else {
        cls = 'string';
      }
    } else if (/true|false/.test(match)) {
      cls = 'boolean';
    } else if (/null/.test(match)) {
      cls = 'null';
    }
    return '<span class="json-' + cls + '">' + match + '</span>';
  });
}

function escapeHtml(unsafe) {
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
