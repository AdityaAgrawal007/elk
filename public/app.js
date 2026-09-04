// Element Selections
const queryForm = document.getElementById('query-form');
const questionInput = document.getElementById('question');
const submitBtn = document.getElementById('submit-btn');

const devToggleBtn = document.getElementById('dev-toggle-btn');
const stepperCard = document.getElementById('stepper-card');
const queryCard = document.getElementById('query-card');
const queryCode = document.getElementById('query-code');

const resultsPlaceholder = document.getElementById('results-placeholder');
const resultsLoader = document.getElementById('results-loader');
const resultsSummary = document.getElementById('results-summary');
const resultsTableWrapper = document.getElementById('results-table-wrapper');
const resultsJson = document.getElementById('results-json');
const resultTabs = document.getElementById('result-tabs');

const btnTable = document.getElementById('btn-table');
const btnJson = document.getElementById('btn-json');

const summaryHits = document.getElementById('summary-hits');
const summaryTook = document.getElementById('summary-took');

const summaryBlock = document.getElementById('summary-block');
const summaryContent = document.getElementById('summary-content');
const summaryTitleText = document.getElementById('summary-title-text');

const stepperOverallStatus = document.getElementById('stepper-overall-status');

// State Management
let currentResults = null;
let currentView = 'table'; // 'table' | 'json'
let activeConversationContext = null;

// Debug Mode Flag (defaults to false)
const urlParams = new URLSearchParams(window.location.search);
let debugMode = urlParams.get('debug') === 'true';

function updateDebugModeUI() {
  if (debugMode) {
    stepperCard.classList.remove('hidden');
    if (queryCode.textContent.trim()) {
      queryCard.classList.remove('hidden');
    }
    devToggleBtn.classList.add('active');
    devToggleBtn.textContent = 'Dev View: ON';
  } else {
    stepperCard.classList.add('hidden');
    queryCard.classList.add('hidden');
    devToggleBtn.classList.remove('active');
    devToggleBtn.textContent = 'Dev View: OFF';
  }
}
updateDebugModeUI();

devToggleBtn.addEventListener('click', () => {
  debugMode = !debugMode;
  updateDebugModeUI();
});

// Helpers Tag clicks
document.querySelectorAll('.helper-tag').forEach(tag => {
  tag.addEventListener('click', () => {
    questionInput.value = tag.getAttribute('data-query');
    questionInput.focus();
    activeConversationContext = null;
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

// Stepper Management (Dev view only)
const STAGES = ['validation', 'grounding', 'correlation_query', 'summarization'];

function resetStepper() {
  if (stepperOverallStatus) {
    stepperOverallStatus.className = 'step-badge badge-running';
    stepperOverallStatus.textContent = 'Running';
  }

  STAGES.forEach((stage, idx) => {
    const item = document.getElementById(`step-${stage}`);
    const badge = document.getElementById(`badge-${stage}`);
    const msg = document.getElementById(`msg-${stage}`);
    const iconInner = item ? item.querySelector('.step-icon-inner') : null;

    if (item) item.className = 'step-item';
    if (badge) {
      badge.className = 'step-badge badge-pending';
      badge.textContent = 'Pending';
    }
    if (iconInner) iconInner.textContent = idx + 1;
  });
}

function updateStepperStage(item) {
  const { stage, status, message } = item;
  const stepElem = document.getElementById(`step-${stage}`);
  const badge = document.getElementById(`badge-${stage}`);
  const msg = document.getElementById(`msg-${stage}`);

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
    if (stepperOverallStatus) {
      stepperOverallStatus.className = 'step-badge badge-failed';
      stepperOverallStatus.textContent = 'Failed';
    }
  } else if (status === 'needs_clarification') {
    badge.className = 'step-badge badge-clarification';
    badge.textContent = 'Clarification';
    if (iconInner) iconInner.textContent = '?';
    if (stepperOverallStatus) {
      stepperOverallStatus.className = 'step-badge badge-clarification';
      stepperOverallStatus.textContent = 'Clarification';
    }
  }

  if (message && msg) {
    msg.textContent = message;
  }
}

// Form Submit Handler
queryForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = questionInput.value.trim();
  if (!question) return;
  executeSearch(question);
});

async function executeSearch(question) {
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
        conversationContext: activeConversationContext,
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
      buffer = lines.pop();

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
    showChatError(err.summary || err.error || err.message || 'An unexpected error occurred. Please try again.');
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
    showChatError(data.summary || data.error || data.message || 'An unexpected error occurred.');
  }
}

function handlePipelineComplete(data, originalQuestion) {
  if (stepperOverallStatus) {
    stepperOverallStatus.className = data.success ? 'step-badge badge-ok' : (data.needsClarification ? 'step-badge badge-clarification' : 'step-badge badge-failed');
    stepperOverallStatus.textContent = data.success ? 'Completed' : (data.needsClarification ? 'Clarification Required' : 'Failed');
  }

  // Handle Query DSL display (dev mode)
  const primaryResult = (data.results && data.results[0]) || data;
  if (primaryResult.query) {
    queryCode.innerHTML = syntaxHighlight(primaryResult.query);
    if (debugMode) queryCard.classList.remove('hidden');
  }

  // Handle User-facing AI Summary / Answer Box
  const summaryText = data.summary || primaryResult.summary || data.message || (data.success ? 'Search completed.' : 'Unable to complete search.');
  summaryContent.textContent = summaryText;
  summaryBlock.classList.remove('hidden');

  if (data.needsClarification) {
    summaryBlock.className = 'summary-block needs-clarification';
    summaryTitleText.textContent = 'Clarification Needed';
    // Save conversation context for follow-up message
    activeConversationContext = {
      previousQuestion: originalQuestion,
      previousCandidates: data.disambiguationCandidates || []
    };
  } else if (!data.success) {
    summaryBlock.className = 'summary-block failed-state';
    summaryTitleText.textContent = 'Notice';
    activeConversationContext = null;
  } else {
    summaryBlock.className = 'summary-block';
    summaryTitleText.textContent = 'AI Assistant Answer';
    activeConversationContext = null;
  }

  // Handle Execution Results Display (Hits / Aggregations)
  const esResult = primaryResult.esResult || primaryResult.resultsData || data.resultsData;
  if (esResult) {
    displayResults(esResult);
  } else if (data.results && data.results.length > 0) {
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
}

function showChatError(message) {
  summaryBlock.classList.remove('hidden');
  summaryBlock.className = 'summary-block failed-state';
  summaryTitleText.textContent = 'Notice';
  summaryContent.textContent = message;
}

// UI helper functions
function resetUI() {
  resultsPlaceholder.classList.add('hidden');
  resultsSummary.classList.add('hidden');
  resultsTableWrapper.classList.add('hidden');
  resultsJson.classList.add('hidden');
  resultTabs.classList.add('hidden');
  queryCard.classList.add('hidden');
  if (summaryBlock) {
    summaryBlock.classList.add('hidden');
  }
}

function showLoading(isLoading) {
  if (isLoading) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner"></span> &nbsp; Thinking...`;
    resultsLoader.classList.remove('hidden');
    resultsPlaceholder.classList.add('hidden');
  } else {
    submitBtn.disabled = false;
    submitBtn.innerHTML = `<span class="btn-text">Send Question</span>`;
    resultsLoader.classList.add('hidden');
  }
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
