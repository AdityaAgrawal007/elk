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

const summaryHits = document.getElementById('summary-hits');
const summaryTook = document.getElementById('summary-took');

const summaryBlock = document.getElementById('summary-block');
const summaryContent = document.getElementById('summary-content');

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

// Form Submit Handler
queryForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const question = questionInput.value.trim();
  if (!question) return;

  // Clear previous states
  resetUI();
  showLoading(true);

  try {
    const response = await fetch('/query', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ question })
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw {
        message: data.error || 'Server error occurred',
        failedQuery: data.failedQuery,
        rawResponse: data.rawResponse
      };
    }

    displayQuery(data.query);

    if (data.note) {
      retryWarning.classList.remove('hidden');
      retryWarning.innerHTML = `<h4>⚠️ Notice</h4><p>${escapeHtml(data.note)}</p>`;
    }

    if (data.summary) {
      summaryContent.textContent = data.summary;
      summaryBlock.classList.remove('hidden');
    } else {
      summaryBlock.classList.add('hidden');
    }

    displayResults(data.results);

  } catch (err) {
    console.error('Error executing query:', err);
    showError(err);
  } finally {
    showLoading(false);
  }
});

// UI helper functions
function resetUI() {
  errorBox.classList.add('hidden');
  retryWarning.classList.add('hidden');
  retryWarning.innerHTML = `<h4>⚠️ First attempt failed. Successfully self-corrected!</h4><p id="retry-msg"></p>`;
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
  
  // Set summaries
  const took = esResponse.took !== undefined ? esResponse.took : 0;
  const hitsTotal = esResponse.hits?.total?.value !== undefined 
    ? esResponse.hits.total.value 
    : (esResponse.hits?.total || 0);

  summaryHits.textContent = hitsTotal;
  summaryTook.textContent = `${took}ms`;
  
  resultsSummary.classList.remove('hidden');
  resultTabs.classList.remove('hidden');

  // Set default view based on whether it is an aggregation query or standard hits query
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
    
    // Check if aggregations exist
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

  // Find all unique fields in _source
  const allKeys = new Set();
  hits.forEach(hit => {
    if (hit._source) {
      Object.keys(hit._source).forEach(k => allKeys.add(k));
    }
  });

  // Prioritized columns for logs view
  const priorityCols = [
    'MessageGuid',
    'Status',
    'Sender',
    'Receiver',
    'LogLevel',
    'IntegrationFlowName',
    'LogStart'
  ];

  const headers = priorityCols.filter(c => allKeys.has(c));
  allKeys.forEach(k => {
    if (!headers.includes(k)) {
      headers.push(k);
    }
  });

  // Render headers
  tableHeaders.innerHTML = headers.map(h => `<th>${escapeHtml(h)}</th>`).join('');

  // Render rows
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
          if (col === 'LogLevel') {
            return `<td><strong>${escapeHtml(val)}</strong></td>`;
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
  
  // Set main error message
  errorMsg.textContent = err.message || 'Error executing request.';

  // If we have a failed query DSL returned from backend, display it in the query editor anyway
  if (err.failedQuery) {
    displayQuery(err.failedQuery);
  } else if (err.rawResponse) {
    queryPlaceholder.classList.add('hidden');
    queryCode.classList.remove('hidden');
    queryCode.textContent = `Raw response from Gemini:\n\n${err.rawResponse}`;
  }
}

// JSON syntax highlighter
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

// HTML Escaper
function escapeHtml(unsafe) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
