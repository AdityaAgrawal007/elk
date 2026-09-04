const express = require('express');
const { Client } = require('@elastic/elasticsearch');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Validate GROQ_API_KEY
if (!process.env.GROQ_API_KEY) {
  console.warn('WARNING: GROQ_API_KEY is not configured in .env file.');
}

// Initialize Elasticsearch Client
const esClient = new Client({
  node: process.env.ES_URL || 'http://localhost:9200'
});

const ID_PATTERN_REGISTRY = [
  {
    field: 'correlationID',
    regex: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$|^[0-9a-fA-F]{32}$',
    minLength: 32,
    exampleLength: 36,
    prefix: 'CORR-',
    description: 'UUID or 32/36-character hexadecimal correlation identifier (Family 1 correlationID or Family 2 CorrelationId)'
  },
  {
    field: 'msgGUID',
    regex: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$|^[0-9a-fA-F]{32}$',
    minLength: 32,
    exampleLength: 36,
    prefix: 'MSG-',
    description: 'Message GUID 32/36-character hexadecimal identifier (Family 1 msgGUID or Family 2 MessageGuid)'
  },
  {
    field: 'order.sales_order',
    regex: '^\\d{10}$|^SO[-_]?\\d{4,}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'SO-',
    description: '10-digit numeric Sales Order number or SO-prefixed identifier'
  },
  {
    field: 'order.material',
    regex: '^MAT[-_]?[A-Za-z0-9]{4,}$|^[A-Za-z0-9]{8,18}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'MAT-',
    description: 'Material code with MAT- prefix or 8-18 character alphanumeric code'
  },
  {
    field: 'transaction.transaction_id',
    regex: '^TXN[-_]?[A-Za-z0-9]{4,}$|^[0-9a-fA-F-]{32,36}$',
    minLength: 6,
    exampleLength: 12,
    prefix: 'TXN-',
    description: 'Transaction ID with TXN- prefix or 32-36 character identifier (Family 1 transaction_id or Family 2 TransactionId)'
  },
  {
    field: 'external_id',
    regex: '^EXT[-_]?[A-Za-z0-9]{3,}$|^[A-Za-z0-9]{6,20}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'EXT-',
    description: 'External reference ID with EXT- prefix or 6-20 alphanumeric characters'
  },
  {
    field: 'production_id',
    regex: '^PRD[-_]?\\d{3,}$|^\\d{8,12}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'PRD-',
    description: 'Production ID with PRD- prefix or 8-12 digit number'
  },
  {
    field: 'customHeader.id',
    regex: '^\\d{1,10}$',
    minLength: 1,
    exampleLength: 6,
    prefix: 'HDR-',
    description: 'Numeric Custom Header ID'
  },
  {
    field: 'CustomHeaderProperties.ClientId',
    regex: '^CL[-_]?[A-Za-z0-9]+$|^\\d{3}$|^[A-Za-z0-9]{3,10}$',
    minLength: 3,
    exampleLength: 3,
    prefix: 'CL-',
    description: 'SAP Client ID (e.g. 3-digit numeric client like 100/800 or CL- prefix)'
  }
];

const VALIDATION_SYSTEM_PROMPT = `You are a structural identifier extractor for an enterprise logistics and SAP integration log system.

Known ID Registry:
${JSON.stringify(ID_PATTERN_REGISTRY, null, 2)}

Your task:
1. Extract every distinct token in the user's question that represents an identifier, code, or value (e.g. sales orders, materials, transactions, GUIDs, correlation IDs, client IDs).
2. For each extracted token, indicate what field the user's surrounding phrasing implied (e.g. "transaction", "order", "material", "external", "correlation", "guid").

Return strict JSON ONLY:
{
  "tokens": [
    {
      "value": "<raw token>",
      "impliedField": "<order.sales_order | order.material | transaction.transaction_id | external_id | correlationID | msgGUID | CustomHeaderProperties.ClientId | customHeader.id | unknown>"
    }
  ]
}`;

const SYSTEM_PROMPT = `You are an Elasticsearch Query DSL generator.

Convert the user's natural language request into a valid Elasticsearch Query DSL JSON object.

RULES:
- Output ONLY the JSON query body.
- Do NOT output markdown.
- Do NOT output explanations.
- Do NOT wrap the JSON in backticks.
- The output must be valid JSON that can be passed directly as the request body to the Elasticsearch Search API.

ACTUAL INDEX SCHEMA:

This index contains TWO different log families, distinguished by which field set is present on a given document. Both are valid, use whichever matches the document type relevant to the question.

FAMILY 1 (pipeline/production logs):
- timestamp (date)
- level
- log_type
- logger
- message
- msgGUID (text with keyword subfield)
- correlationID (text with keyword subfield)
- production_id (text with keyword subfield)
- external_id (text with keyword subfield)
- customHeader.id (numeric)
- order.sales_order (text with keyword subfield)
- order.material (text with keyword subfield)
- order.quantity (numeric)
- order.plant (text with keyword subfield)
- transaction.transaction_id (text with keyword subfield)
- transaction.type (text with keyword subfield)
- transaction.external_id (text with keyword subfield)
- transaction.sales_order (text with keyword subfield)
- transaction.status (text with keyword subfield)
- interface.name (text with keyword subfield)
- interface.source (text with keyword subfield)
- interface.target (text with keyword subfield)
- sap_context.user (text with keyword subfield)
- sap_context.transaction_code (text with keyword subfield)

FAMILY 2 (SAP CPI integration logs, e.g. Logswithcustomheaders.jsonl):
- MessageGuid (text with keyword subfield)
- CorrelationId (text with keyword subfield)
- LogStart (date)
- LogEnd (date)
- Status (text with keyword subfield)
- LogLevel (text with keyword subfield)
- IntegrationFlowName (text with keyword subfield)
- TransactionId (text with keyword subfield)
- IntegrationArtifact.Id (text with keyword subfield)
- IntegrationArtifact.Name (text with keyword subfield)
- IntegrationArtifact.PackageName (text with keyword subfield)
- CustomHeaderProperties (object, dynamic/variable sub-fields depending on record, may be empty {}). Known sub-fields observed so far, each text with keyword subfield:
  - CustomHeaderProperties.TimeStamp
  - CustomHeaderProperties.Receiver
  - CustomHeaderProperties.Sender
  - CustomHeaderProperties.Region
  - CustomHeaderProperties.BusinessObject
  - CustomHeaderProperties.Queue
  - CustomHeaderProperties.ClientId

IMPORTANT FIELD-NAME RULES:

Field names are case-sensitive and family-specific. Do NOT mix families in the same field reference.
Family 1 correct names: correlationID, timestamp, msgGUID, order.material, order.sales_order, transaction.transaction_id, transaction.external_id, transaction.sales_order, transaction.status, interface.name, interface.source, interface.target, sap_context.user, sap_context.transaction_code, customHeader.id, log_type.
Family 2 correct names: CorrelationId, MessageGuid, LogStart, LogEnd, Status, LogLevel, IntegrationFlowName, TransactionId, IntegrationArtifact.Id, IntegrationArtifact.Name, IntegrationArtifact.PackageName, CustomHeaderProperties.*.

For exact text matching, use term queries on .keyword fields with case_insensitive: true.
For free-text searches, use match or query_string.
For numeric fields, do not use .keyword.
For date sorting, sort by "timestamp" or "LogStart" ascending.

Return ONLY valid Elasticsearch Query DSL JSON.`;

const STEP2_SYSTEM_PROMPT = SYSTEM_PROMPT + `

Step 2 Specific Instructions:
- You must build an Elasticsearch query filtering CorrelationId.keyword (or correlationID.keyword) to the resolved Correlation ID.
- Match either correlationID.keyword or CorrelationId.keyword using a bool should or term filter.
- If the question is about status/lifecycle, sort the results by timestamp or LogStart ascending.`;

function cleanMarkdown(text) {
  let cleanText = text.trim();
  if (cleanText.startsWith('```json')) {
    cleanText = cleanText.substring(7);
  } else if (cleanText.startsWith('```')) {
    cleanText = cleanText.substring(3);
  }
  if (cleanText.endsWith('```')) {
    cleanText = cleanText.substring(0, cleanText.length - 3);
  }
  return cleanText.trim();
}

function createDiagnostic({ value, field, stage, reason, nextAction, rawError }) {
  return {
    searchedValue: value || 'N/A',
    searchedField: field || 'unknown',
    failedStage: stage,
    reason: reason || 'Operation could not be completed.',
    nextAction: nextAction || 'Please check the identifier or query parameters and try again.',
    ...(rawError && { rawError: typeof rawError === 'object' ? (rawError.message || JSON.stringify(rawError)) : String(rawError) })
  };
}

function sanitizeEsQuery(query) {
  if (!query || typeof query !== 'object') return query;
  const cloned = JSON.parse(JSON.stringify(query));

  if (Array.isArray(cloned.sort)) {
    cloned.sort = cloned.sort.map(sortItem => {
      if (typeof sortItem === 'string') {
        const fieldName = sortItem.startsWith('-') ? sortItem.substring(1) : sortItem;
        const order = sortItem.startsWith('-') ? 'desc' : 'asc';
        const isDate = /date|time|start|end/i.test(fieldName);
        return {
          [fieldName]: {
            order,
            unmapped_type: isDate ? 'date' : 'keyword'
          }
        };
      }
      if (typeof sortItem === 'object' && sortItem !== null) {
        const updated = {};
        for (const [key, val] of Object.entries(sortItem)) {
          const isDate = /date|time|start|end/i.test(key);
          if (typeof val === 'object' && val !== null) {
            updated[key] = {
              ...val,
              unmapped_type: val.unmapped_type || (isDate ? 'date' : 'keyword')
            };
          } else {
            updated[key] = {
              order: val,
              unmapped_type: isDate ? 'date' : 'keyword'
            };
          }
        }
        return updated;
      }
      return sortItem;
    });
  }
  return cloned;
}

function findRegistryMatch(token) {
  if (!token || typeof token !== 'string') return null;
  const clean = token.trim();
  for (const reg of ID_PATTERN_REGISTRY) {
    const rx = new RegExp(reg.regex, 'i');
    if (rx.test(clean)) {
      return { field: reg.field, entry: reg, token: clean };
    }
  }
  return null;
}

function findClosestRegistryEntry(token) {
  if (!token || typeof token !== 'string') return null;
  const clean = token.trim();
  for (const reg of ID_PATTERN_REGISTRY) {
    if (reg.prefix) {
      const pfxClean = reg.prefix.replace(/[-_]/g, '');
      const tokClean = clean.replace(/[-_]/g, '');
      if (tokClean.toLowerCase().startsWith(pfxClean.toLowerCase()) || clean.toLowerCase().startsWith(reg.prefix.toLowerCase())) {
        return reg;
      }
    }
  }
  // Check length / type proximity
  if (/^\d+$/.test(clean)) {
    return ID_PATTERN_REGISTRY.find(r => r.field === 'order.sales_order' || r.field === 'customHeader.id');
  }
  if (/^[0-9a-fA-F-]+$/.test(clean)) {
    return ID_PATTERN_REGISTRY.find(r => r.field === 'correlationID' || r.field === 'transaction.transaction_id');
  }
  return ID_PATTERN_REGISTRY[0];
}

function findExhaustiveSplits(token) {
  const clean = token.trim();
  if (clean.length < 4) return null;

  // 1. Try 2-way splits
  for (let i = 2; i <= clean.length - 2; i++) {
    const left = clean.substring(0, i);
    const right = clean.substring(i);
    const matchLeft = findRegistryMatch(left);
    const matchRight = findRegistryMatch(right);
    if (matchLeft && matchRight) {
      return [
        { token: left, field: matchLeft.field, classification: 'valid_match', confidence: 0.95 },
        { token: right, field: matchRight.field, classification: 'valid_match', confidence: 0.95 }
      ];
    }
  }

  // 2. Try 3-way splits
  for (let i = 2; i <= clean.length - 4; i++) {
    for (let j = i + 2; j <= clean.length - 2; j++) {
      const p1 = clean.substring(0, i);
      const p2 = clean.substring(i, j);
      const p3 = clean.substring(j);
      const m1 = findRegistryMatch(p1);
      const m2 = findRegistryMatch(p2);
      const m3 = findRegistryMatch(p3);
      if (m1 && m2 && m3) {
        return [
          { token: p1, field: m1.field, classification: 'valid_match', confidence: 0.95 },
          { token: p2, field: m2.field, classification: 'valid_match', confidence: 0.95 },
          { token: p3, field: m3.field, classification: 'valid_match', confidence: 0.95 }
        ];
      }
    }
  }
  return null;
}

function detectImpliedFieldFromPhrasing(question) {
  const q = question.toLowerCase();
  if (/\b(sales\s*order|order|so)\b/i.test(q)) return 'order.sales_order';
  if (/\b(material|mat)\b/i.test(q)) return 'order.material';
  if (/\b(transaction|txn|trx)\b/i.test(q)) return 'transaction.transaction_id';
  if (/\b(external|ext)\b/i.test(q)) return 'external_id';
  if (/\b(production|prd)\b/i.test(q)) return 'production_id';
  if (/\b(correlation|corr)\b/i.test(q)) return 'correlationID';
  if (/\b(message\s*guid|guid|msg)\b/i.test(q)) return 'msgGUID';
  if (/\b(client|clientid)\b/i.test(q)) return 'CustomHeaderProperties.ClientId';
  if (/\b(header|customheader)\b/i.test(q)) return 'customHeader.id';
  return null;
}

async function extractTokensWithGroq(question) {
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          { role: 'system', content: VALIDATION_SYSTEM_PROMPT },
          { role: 'user', content: question }
        ]
      })
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    const clean = cleanMarkdown(data.choices[0].message.content);
    return JSON.parse(clean);
  } catch (err) {
    console.warn('Groq token extraction fallback to heuristic:', err.message);
    return null;
  }
}

async function validateQuestionStageA(question) {
  const impliedField = detectImpliedFieldFromPhrasing(question);
  const groqResult = await extractTokensWithGroq(question);

  // Extract candidate tokens using Groq + regex fallback
  let rawTokens = [];
  if (groqResult && Array.isArray(groqResult.tokens) && groqResult.tokens.length > 0) {
    rawTokens = groqResult.tokens.map(t => typeof t === 'string' ? { value: t, impliedField } : { value: t.value, impliedField: t.impliedField || impliedField });
  } else {
    // Regex heuristics for tokens
    const words = question.match(/[A-Za-z0-9_.-]{3,}/g) || [];
    const stopWords = new Set(['what', 'when', 'where', 'which', 'status', 'happened', 'show', 'find', 'logs', 'with', 'from', 'today', 'failed', 'yesterday', 'completed', 'error']);
    rawTokens = words.filter(w => !stopWords.has(w.toLowerCase())).map(w => ({ value: w, impliedField }));
  }

  if (rawTokens.length === 0) {
    return {
      status: 'ok',
      issue: 'none_found',
      candidates: [{ token: question, classification: 'valid_match', field: 'query_string' }]
    };
  }

  const processedCandidates = [];
  let crossFieldMismatch = null;
  let concatenatedPieces = null;

  for (const item of rawTokens) {
    const val = item.value.trim().replace(/^['"`]|['"`]$/g, '');
    if (!val) continue;

    // Check single match in registry
    const match = findRegistryMatch(val);
    const itemImpliedField = item.impliedField || impliedField;

    if (match) {
      // Check cross-field mismatch
      if (itemImpliedField && itemImpliedField !== 'unknown' && match.field !== itemImpliedField) {
        // Check if val fits the implied field as well
        const impliedReg = ID_PATTERN_REGISTRY.find(r => r.field === itemImpliedField);
        const matchesImplied = impliedReg && new RegExp(impliedReg.regex, 'i').test(val);
        if (!matchesImplied) {
          crossFieldMismatch = {
            token: val,
            matchedField: match.field,
            impliedField: itemImpliedField,
            message: `That value looks like a ${match.field}, not a ${itemImpliedField}. Did you mean to search by ${match.field}?`
          };
        }
      }
      processedCandidates.push({
        token: val,
        field: match.field,
        classification: 'valid_match',
        confidence: 0.95
      });
      continue;
    }

    // Attempt exhaustive split before flagging mismatch
    const splits = findExhaustiveSplits(val);
    if (splits && splits.length >= 2) {
      concatenatedPieces = splits;
      splits.forEach(s => processedCandidates.push(s));
      continue;
    }

    // Check partial match
    const closest = findClosestRegistryEntry(val);
    if (closest && val.length < (closest.minLength || closest.exampleLength)) {
      processedCandidates.push({
        token: val,
        field: closest.field,
        closestField: closest.field,
        classification: 'partial',
        confidence: 0.7
      });
      continue;
    }

    // Mismatched / Unknown format
    processedCandidates.push({
      token: val,
      field: itemImpliedField || 'unknown',
      classification: 'mismatched',
      confidence: 0.1
    });
  }

  // Determine issue
  if (crossFieldMismatch) {
    return {
      status: 'needs_clarification',
      issue: 'mismatched',
      clarificationMessage: crossFieldMismatch.message,
      crossFieldMismatch,
      candidates: processedCandidates
    };
  }

  if (concatenatedPieces) {
    return {
      status: 'ok',
      issue: 'concatenated',
      isConcatenated: true,
      candidates: concatenatedPieces
    };
  }

  const hasValid = processedCandidates.some(c => c.classification === 'valid_match' || c.classification === 'partial');
  if (hasValid) {
    return {
      status: 'ok',
      issue: 'none',
      candidates: processedCandidates
    };
  }

  // All tokens mismatched
  const failedToken = processedCandidates[0]?.token || question;
  return {
    status: 'failed',
    issue: 'mismatched',
    clarificationMessage: `The value "${failedToken}" does not match any known identifier format in the system.`,
    candidates: processedCandidates
  };
}

async function searchIdentifierInEs(token, field, isPartial = false, esIndex = 'syngenta-message-logs') {
  const cleanVal = token.trim();
  const lowerVal = cleanVal.toLowerCase();
  const upperVal = cleanVal.toUpperCase();

  if (isPartial) {
    const wildcardQueries = [
      { wildcard: { "CorrelationId.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "correlationID.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "MessageGuid.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "msgGUID.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "TransactionId.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "transaction.transaction_id.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "order.sales_order.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "order.material.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { wildcard: { "external_id.keyword": { value: `*${cleanVal}*`, case_insensitive: true } } },
      { query_string: { query: `*${cleanVal}* OR *${lowerVal}* OR *${upperVal}*`, analyze_wildcard: true } }
    ];

    if (field && field !== 'unknown' && field !== 'query_string') {
      wildcardQueries.unshift(
        { wildcard: { [`${field}.keyword`]: { value: `*${cleanVal}*`, case_insensitive: true } } },
        { wildcard: { [field]: { value: `*${cleanVal}*`, case_insensitive: true } } }
      );
    }

    const queryDsl = {
      query: {
        bool: {
          should: wildcardQueries,
          minimum_should_match: 1
        }
      },
      size: 10
    };

    return await executeEsSearchWithRetry({
      index: esIndex,
      ...queryDsl
    });
  } else {
    const exactShould = [
      { term: { "CorrelationId.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "correlationID.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "MessageGuid.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "msgGUID.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "TransactionId.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "transaction.transaction_id.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "order.sales_order.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "order.material.keyword": { value: cleanVal, case_insensitive: true } } },
      { term: { "external_id.keyword": { value: cleanVal, case_insensitive: true } } },
      { query_string: { query: `"${cleanVal}" OR "${lowerVal}" OR "${upperVal}"` } }
    ];

    if (field && field !== 'unknown' && field !== 'query_string') {
      exactShould.unshift(
        { term: { [`${field}.keyword`]: { value: cleanVal, case_insensitive: true } } },
        { term: { [field]: { value: cleanVal, case_insensitive: true } } }
      );
    }

    const queryDsl = {
      query: {
        bool: {
          should: exactShould,
          minimum_should_match: 1
        }
      },
      size: 10
    };

    let result = await executeEsSearchWithRetry({
      index: esIndex,
      ...queryDsl
    });

    const hitsCount = result.hits?.total?.value !== undefined ? result.hits.total.value : (result.hits?.hits?.length || 0);

    // If 0 hits, try wildcard search as fallback before declaring 0 hits
    if (hitsCount === 0) {
      console.log(`0 exact hits for "${cleanVal}". Executing wildcard fallback search...`);
      const wildcardFallback = {
        query: {
          query_string: {
            query: `*${cleanVal}* OR *${lowerVal}* OR *${upperVal}*`,
            analyze_wildcard: true
          }
        },
        size: 10
      };
      const fallbackResult = await executeEsSearchWithRetry({
        index: esIndex,
        ...wildcardFallback
      });
      const fallbackHits = fallbackResult.hits?.total?.value !== undefined ? fallbackResult.hits.total.value : (fallbackResult.hits?.hits?.length || 0);
      if (fallbackHits > 0) {
        return { ...fallbackResult, wasWildcardFallback: true };
      }
    }

    return result;
  }
}

async function translateErrorForUser(rawError, attemptedQuery) {
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          {
            role: 'system',
            content: 'You are a helpful assistant. Translate this technical Elasticsearch error into one plain, simple sentence that a non-technical user can understand. Do not use technical jargon, backticks, or stack traces. Return ONLY the plain text sentence.'
          },
          {
            role: 'user',
            content: `Attempted Query: ${typeof attemptedQuery === 'object' ? JSON.stringify(attemptedQuery) : attemptedQuery}\n\nRaw Error: ${typeof rawError === 'object' ? JSON.stringify(rawError) : rawError}`
          }
        ]
      })
    });

    if (!response.ok) {
      return 'The search query encountered an issue while retrieving correlated log data.';
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  } catch (err) {
    console.error('Error translating ES error:', err.message);
    return 'The search query could not be executed due to a database error.';
  }
}

async function summarizeResults(userQuestion, esResponse) {
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          {
            role: 'system',
            content: 'You are a helpful assistant. Given a user\'s question and the raw Elasticsearch JSON results, answer the question in one or two plain, direct sentences. No JSON, no markdown, no field names, just a natural language answer a non-technical person would understand. If results are empty, say no matching data was found.'
          },
          {
            role: 'user',
            content: `Question: ${userQuestion}\n\nElasticsearch results: ${JSON.stringify(esResponse)}`
          }
        ]
      })
    });

    if (!response.ok) {
      console.warn(`Groq summarization failed with status ${response.status}`);
      return null;
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  } catch (err) {
    console.error('Error during Groq summarization:', err.message);
    return null;
  }
}

function hasLogStartRelativeRange(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.LogStart && typeof obj.LogStart === 'object') {
    const gteVal = obj.LogStart.gte;
    if (typeof gteVal === 'string' && gteVal.startsWith('now-')) {
      return true;
    }
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'object') {
      if (hasLogStartRelativeRange(obj[key])) {
        return true;
      }
    }
  }
  return false;
}

function widenLogStartRange(obj) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.LogStart && typeof obj.LogStart === 'object') {
    const gteVal = obj.LogStart.gte;
    if (typeof gteVal === 'string' && gteVal.startsWith('now-')) {
      obj.LogStart.gte = 'now-30d';
      obj.LogStart.lte = 'now';
      return;
    }
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'object') {
      widenLogStartRange(obj[key]);
    }
  }
}

async function executeEsSearchWithRetry(searchParams, maxAttempts = 2) {
  let attempt = 1;
  let lastErr = null;
  while (attempt <= maxAttempts) {
    try {
      console.log(`Executing ES search (attempt ${attempt}):`, JSON.stringify(searchParams, null, 2));
      const res = await esClient.search(searchParams);
      return res;
    } catch (err) {
      console.error(`ES search attempt ${attempt} failed:`, err.message);
      lastErr = err;
      attempt++;
    }
  }
  throw lastErr;
}

async function executeStepWithRetry(userPrompt, systemPrompt, indexName, allowWiden = false) {
  let attempt = 1;
  let currentPrompt = userPrompt;
  let esQuery = null;
  let responseText = '';
  let lastError = null;

  while (attempt <= 2) {
    console.log(`\n--- Attempt ${attempt} ---`);
    console.log(`Prompt: "${currentPrompt}"`);

    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-20b',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: currentPrompt }
          ]
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Groq API returned status ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      responseText = data.choices[0].message.content;
      console.log(`Groq response:`, responseText);

      const cleanText = cleanMarkdown(responseText);
      esQuery = sanitizeEsQuery(JSON.parse(cleanText));
    } catch (parseErr) {
      console.error(`JSON Parse/Groq API error (attempt ${attempt}):`, parseErr.message);
      lastError = parseErr;
      if (attempt === 1) {
        attempt++;
        currentPrompt = `${userPrompt}\n\nYour previous response failed to parse as JSON. Error: ${parseErr.message}. Please output ONLY valid JSON without markdown formatting, backticks, or explanation.`;
        continue;
      } else {
        const err = new Error(`Failed to parse Groq response as JSON on second attempt: ${parseErr.message}`);
        err.statusCode = 400;
        err.rawResponse = responseText;
        throw err;
      }
    }

    try {
      console.log(`Executing ES query on index '${indexName}'...`);
      console.log(`Query DSL:`, JSON.stringify(esQuery, null, 2));

      if (esQuery && esQuery.skip === true) {
        return { esQuery, esResult: null, note: null, skipped: true };
      }

      let esResult = await esClient.search({
        index: indexName,
        ...esQuery
      });

      let note = undefined;
      const totalHits = esResult.hits?.total?.value !== undefined 
        ? esResult.hits.total.value 
        : (esResult.hits?.total || 0);

      if (allowWiden && totalHits === 0 && hasLogStartRelativeRange(esQuery)) {
        console.log('No hits found with relative LogStart range. Widening range to last 30 days and retrying once...');
        widenLogStartRange(esQuery);
        note = 'No results in requested range, showing last 30 days instead';

        console.log(`Re-executing query DSL:`, JSON.stringify(esQuery, null, 2));
        esResult = await esClient.search({
          index: indexName,
          ...esQuery
        });
      }

      console.log('ES Search Success');
      return { esQuery, esResult, note, skipped: false };
    } catch (esErr) {
      console.error(`Elasticsearch execution error (attempt ${attempt}):`, esErr);
      lastError = esErr;

      if (attempt === 1) {
        attempt++;
        let errorDescription = esErr.message;
        if (esErr.meta && esErr.meta.body) {
          errorDescription = typeof esErr.meta.body === 'string'
            ? esErr.meta.body
            : JSON.stringify(esErr.meta.body);
        }
        currentPrompt = `${userPrompt}\n\nYour previous Elasticsearch query:\n${JSON.stringify(esQuery, null, 2)}\n\nfailed with error:\n${errorDescription}\n\nPlease fix the query, ensuring all field names and sort clauses are valid (use unmapped_type: "date" or "keyword" for sort fields), and output ONLY valid Elasticsearch Query DSL JSON.`;
      } else {
        break;
      }
    }
  }

  let finalErrorDescription = lastError.message;
  if (lastError.meta && lastError.meta.body) {
    finalErrorDescription = typeof lastError.meta.body === 'string'
      ? lastError.meta.body
      : JSON.stringify(lastError.meta.body);
  }
  const err = new Error(`Elasticsearch query execution failed after retry. Error: ${finalErrorDescription}`);
  err.statusCode = 400;
  err.failedQuery = esQuery;
  throw err;
}

function getNestedField(obj, path) {
  if (!obj || !path) return undefined;
  if (obj[path] !== undefined) return obj[path];
  const parts = path.split('.');
  let current = obj;
  for (const part of parts) {
    if (current === undefined || current === null) return undefined;
    current = current[part];
  }
  return current;
}

function summarizeHit(hit, matchedField, matchedValue) {
  const src = hit._source || {};
  const corrId = src.CorrelationId || src.correlationId || src.CorrelationID || src.correlationID || hit._id;
  const logType = src.log_type || src.IntegrationFlowName || src.LogLevel || src.level || src['transaction.type'] || 'Log';
  const timestamp = src.timestamp || src.LogStart || src.LogEnd || (src.CustomHeaderProperties && src.CustomHeaderProperties.TimeStamp) || 'N/A';
  let val = matchedValue;
  if (!val && matchedField) {
    val = getNestedField(src, matchedField);
  }
  if (!val) {
    val = src.order?.sales_order || src.order?.material || src.transaction?.transaction_id || src.TransactionId || corrId;
  }
  return {
    field: matchedField || 'identifier',
    matched_value: val || 'N/A',
    value: val || 'N/A',
    log_type: logType,
    timestamp: timestamp,
    correlationId: corrId
  };
}

// -------------------------------------------------------------
// Core Pipeline Processor (Supports SSE streaming & JSON responses)
// -------------------------------------------------------------
async function processPipeline({ question, resolvedCorrelationId, onStageUpdate, ES_INDEX }) {
  const pipelineTrace = [];
  const failures = [];
  const results = [];

  function recordStage(stage, status, message, detail = {}, diagnostic = null) {
    const item = {
      stage,
      status,
      message,
      detail,
      ...(diagnostic && { diagnostic }),
      timestamp: new Date().toISOString()
    };
    pipelineTrace.push(item);
    if (onStageUpdate) {
      onStageUpdate(item);
    }
    return item;
  }

  // Handle direct Correlation ID
  if (resolvedCorrelationId) {
    recordStage('validation', 'ok', 'Correlation ID supplied directly from user selection.', { correlationId: resolvedCorrelationId });
    recordStage('grounding', 'ok', `Correlation ID ${resolvedCorrelationId} selected.`, { correlationId: resolvedCorrelationId });

    const singleResult = await runCorrelationAndSummarization({
      question,
      correlationId: resolvedCorrelationId,
      recordStage,
      ES_INDEX
    });

    if (singleResult.success) {
      results.push(singleResult);
    } else {
      failures.push(singleResult);
    }

    return {
      success: singleResult.success,
      results,
      failures,
      pipelineTrace,
      ...(singleResult.query && { query: singleResult.query }),
      ...(singleResult.esResult && { resultsData: singleResult.esResult }),
      ...(singleResult.summary && { summary: singleResult.summary })
    };
  }

  // -------------------------------------------------------------
  // STAGE A — Structural Validation (no DB call)
  // -------------------------------------------------------------
  recordStage('validation', 'running', 'Validating identifier formats against static pattern registry...');
  const validation = await validateQuestionStageA(question);

  if (validation.status === 'needs_clarification') {
    const diag = createDiagnostic({
      value: validation.crossFieldMismatch?.token || question,
      field: validation.crossFieldMismatch?.impliedField || 'unknown',
      stage: 'validation',
      reason: `Format mismatched with implied field (${validation.crossFieldMismatch?.impliedField}). Matched alternative registry pattern: ${validation.crossFieldMismatch?.matchedField}.`,
      nextAction: `Confirm if you want to search by ${validation.crossFieldMismatch?.matchedField} instead.`
    });
    recordStage('validation', 'needs_clarification', validation.clarificationMessage, validation, diag);
    return {
      success: false,
      needsClarification: true,
      stage: 'validation',
      message: validation.clarificationMessage,
      diagnostic: diag,
      pipelineTrace,
      results,
      failures
    };
  }

  if (validation.status === 'failed') {
    const diag = createDiagnostic({
      value: validation.candidates[0]?.token || question,
      field: validation.candidates[0]?.field || 'unknown',
      stage: 'validation',
      reason: 'Invalid format against all known pattern registry formats.',
      nextAction: 'Please verify the identifier format (e.g. Sales Order: 10 digits/SO-, Material: MAT-, CorrelationId: UUID).'
    });
    recordStage('validation', 'failed', validation.clarificationMessage, validation, diag);
    return {
      success: false,
      stage: 'validation',
      error: validation.clarificationMessage,
      diagnostic: diag,
      pipelineTrace,
      results,
      failures: [{ stage: 'validation', diagnostic: diag, message: validation.clarificationMessage }]
    };
  }

  recordStage('validation', 'ok', validation.isConcatenated ? `Concatenated string split into ${validation.candidates.length} valid identifier pieces.` : 'Identifier validated successfully against pattern registry.', {
    candidates: validation.candidates,
    isConcatenated: validation.isConcatenated
  });

  // -------------------------------------------------------------
  // STAGE B — Grounding Search (DB) per candidate piece
  // -------------------------------------------------------------
  const candidatesToGround = validation.candidates.filter(c => c.classification === 'valid_match' || c.classification === 'partial');

  if (candidatesToGround.length === 0) {
    // General aggregation question with no specific identifier
    recordStage('grounding', 'ok', 'General question detected. Executing broad query directly.');
    const singleResult = await runDirectEsQuery({ question, recordStage, ES_INDEX });
    if (singleResult.success) results.push(singleResult);
    else failures.push(singleResult);
    return {
      success: singleResult.success,
      results,
      failures,
      pipelineTrace,
      ...(singleResult.query && { query: singleResult.query }),
      ...(singleResult.esResult && { resultsData: singleResult.esResult }),
      ...(singleResult.summary && { summary: singleResult.summary })
    };
  }

  for (const candidate of candidatesToGround) {
    const candidateValue = candidate.token;
    const isPartial = candidate.classification === 'partial';
    recordStage('grounding', 'running', `Grounding search in ${ES_INDEX} for ${candidate.field}: "${candidateValue}"...`);

    let esResult;
    try {
      esResult = await searchIdentifierInEs(candidateValue, candidate.field, isPartial, ES_INDEX);
    } catch (dbErr) {
      const diag = createDiagnostic({
        value: candidateValue,
        field: candidate.field,
        stage: 'grounding',
        reason: `Elasticsearch query execution error: ${dbErr.message}`,
        nextAction: 'Check Elasticsearch cluster status and index accessibility.',
        rawError: dbErr
      });
      recordStage('grounding', 'failed', `Grounding search error for "${candidateValue}": ${dbErr.message}`, { error: dbErr.message }, diag);
      failures.push({ piece: candidateValue, stage: 'grounding', diagnostic: diag });
      continue;
    }

    const hits = esResult.hits?.hits || [];
    const totalHits = esResult.hits?.total?.value !== undefined ? esResult.hits.total.value : hits.length;

    // Check partial search results
    if (isPartial || esResult.wasWildcardFallback) {
      if (totalHits === 0) {
        const diag = createDiagnostic({
          value: candidateValue,
          field: candidate.field,
          stage: 'grounding',
          reason: `Zero records matched wildcard search for partial value "${candidateValue}" in ${ES_INDEX}.`,
          nextAction: 'Provide a longer prefix or check if the record exists in the system.'
        });
        recordStage('grounding', 'failed', `No records match that partial value "${candidateValue}"`, { candidate }, diag);
        failures.push({ piece: candidateValue, stage: 'grounding', diagnostic: diag });
        continue;
      }

      // 1+ hits on partial -> needs_clarification with prompt
      const summarizedHits = hits.slice(0, 10).map(h => summarizeHit(h, candidate.field, candidateValue));
      const clarificationMsg = 'Did you mean one of these? Reply with the full value.';
      recordStage('grounding', 'needs_clarification', clarificationMsg, { options: summarizedHits });
      return {
        success: false,
        needsClarification: true,
        stage: 'grounding',
        message: clarificationMsg,
        options: summarizedHits,
        pipelineTrace,
        results,
        failures
      };
    }

    // Exact search results
    if (totalHits === 0) {
      const diag = createDiagnostic({
        value: candidateValue,
        field: candidate.field,
        stage: 'grounding',
        reason: `Zero hits found after exact and wildcard searches in ${ES_INDEX}.`,
        nextAction: `Verify that the ${candidate.field} value "${candidateValue}" exists in Elasticsearch.`
      });
      recordStage('grounding', 'failed', `No record found for "${candidateValue}" on ${candidate.field}`, { candidate: candidateValue }, diag);
      failures.push({ piece: candidateValue, stage: 'grounding', diagnostic: diag });
      continue;
    }

    // Check distinct correlation IDs
    const correlationIdMap = new Map();
    for (const hit of hits) {
      const src = hit._source || {};
      const cId = src.CorrelationId || src.correlationId || src.CorrelationID || src.correlationID;
      if (cId) {
        if (!correlationIdMap.has(cId)) correlationIdMap.set(cId, []);
        correlationIdMap.get(cId).push(hit);
      }
    }

    if (correlationIdMap.size > 1) {
      const summarizedHits = hits.slice(0, 5).map(h => summarizeHit(h, candidate.field, candidateValue));
      const clarificationMsg = `Multiple records found for "${candidateValue}" with different correlation IDs. Please select one:`;
      recordStage('grounding', 'needs_clarification', clarificationMsg, { options: summarizedHits });
      return {
        success: false,
        needsClarification: true,
        stage: 'grounding',
        message: clarificationMsg,
        options: summarizedHits,
        pipelineTrace,
        results,
        failures
      };
    }

    const resolvedCorr = Array.from(correlationIdMap.keys())[0] || hits[0]._source?.CorrelationId || hits[0]._source?.correlationID;
    if (!resolvedCorr) {
      const diag = createDiagnostic({
        value: candidateValue,
        field: candidate.field,
        stage: 'grounding',
        reason: `Record matched for "${candidateValue}", but it did not contain a correlationID/CorrelationId join key.`,
        nextAction: 'Ensure source logs contain a valid CorrelationId field.'
      });
      recordStage('grounding', 'failed', `No correlation ID found in matched document for "${candidateValue}"`, { candidate: candidateValue }, diag);
      failures.push({ piece: candidateValue, stage: 'grounding', diagnostic: diag });
      continue;
    }

    recordStage('grounding', 'ok', `Resolved Correlation ID: ${resolvedCorr} for piece "${candidateValue}"`, { correlationId: resolvedCorr, candidate: candidateValue });

    // -------------------------------------------------------------
    // STAGE C & D — Correlation Query & Summarization for this piece
    // -------------------------------------------------------------
    const pieceResult = await runCorrelationAndSummarization({
      question,
      correlationId: resolvedCorr,
      pieceValue: candidateValue,
      recordStage,
      ES_INDEX
    });

    if (pieceResult.success) {
      results.push(pieceResult);
    } else {
      failures.push(pieceResult);
    }
  }

  const overallSuccess = results.length > 0;
  return {
    success: overallSuccess,
    results,
    failures,
    pipelineTrace,
    ...(results[0]?.query && { query: results[0].query }),
    ...(results[0]?.esResult && { resultsData: results[0].esResult }),
    ...(results[0]?.summary && { summary: results[0].summary }),
    ...(!overallSuccess && failures[0]?.diagnostic && { diagnostic: failures[0].diagnostic })
  };
}

async function runCorrelationAndSummarization({ question, correlationId, pieceValue, recordStage, ES_INDEX }) {
  recordStage('correlation_query', 'running', `Building and executing correlation-scoped query for ${correlationId}...`);
  const step2UserPrompt = `Original Question: ${question}\nResolved CorrelationID: ${correlationId}`;
  let step2Result;

  try {
    step2Result = await executeStepWithRetry(
      step2UserPrompt,
      STEP2_SYSTEM_PROMPT,
      ES_INDEX,
      true
    );

    const totalHits = step2Result.esResult?.hits?.total?.value !== undefined 
      ? step2Result.esResult.hits.total.value 
      : (step2Result.esResult?.hits?.total || 0);

    recordStage('correlation_query', 'ok', `Retrieved ${totalHits} correlated logs in ${step2Result.esResult?.took || 0}ms`, {
      query: step2Result.esQuery,
      totalHits,
      took: step2Result.esResult?.took
    });
  } catch (corrErr) {
    const plainErrorMsg = await translateErrorForUser(corrErr.message, corrErr.failedQuery || step2UserPrompt);
    const diag = createDiagnostic({
      value: correlationId,
      field: 'CorrelationId',
      stage: 'correlation_query',
      reason: `Elasticsearch DSL query execution failed: ${corrErr.message}`,
      nextAction: 'Refine query constraints or verify schema mapping for CorrelationId.',
      rawError: corrErr
    });
    recordStage('correlation_query', 'failed', plainErrorMsg, { failedQuery: corrErr.failedQuery, rawError: corrErr.message }, diag);
    return {
      success: false,
      piece: pieceValue || correlationId,
      stage: 'correlation_query',
      diagnostic: diag,
      error: plainErrorMsg
    };
  }

  // STAGE D — Summarization
  recordStage('summarization', 'running', 'Generating AI natural language summary...');
  const esResponse = (step2Result.esResult.aggregations && Object.keys(step2Result.esResult.aggregations).length > 0)
    ? step2Result.esResult.aggregations
    : step2Result.esResult.hits;

  let summary = null;
  try {
    summary = await summarizeResults(question, esResponse);
    if (summary) {
      recordStage('summarization', 'ok', 'Summary generated successfully.', { summary });
    } else {
      const diag = createDiagnostic({
        value: correlationId,
        field: 'summary',
        stage: 'summarization',
        reason: 'Summarization model returned an empty response.',
        nextAction: 'Review raw logs table or verify LLM connectivity.'
      });
      recordStage('summarization', 'failed', 'Summary generation returned empty response.', {}, diag);
    }
  } catch (sumErr) {
    const diag = createDiagnostic({
      value: correlationId,
      field: 'summary',
      stage: 'summarization',
      reason: `Summarization model call failed: ${sumErr.message}`,
      nextAction: 'Check Groq API availability.',
      rawError: sumErr
    });
    recordStage('summarization', 'failed', `Summarization error: ${sumErr.message}`, {}, diag);
  }

  return {
    success: true,
    piece: pieceValue || correlationId,
    correlationId,
    query: step2Result.esQuery,
    esResult: step2Result.esResult,
    summary,
    note: step2Result.note
  };
}

async function runDirectEsQuery({ question, recordStage, ES_INDEX }) {
  recordStage('correlation_query', 'running', 'Translating natural language directly to Elasticsearch DSL...');
  let directResult;

  try {
    directResult = await executeStepWithRetry(
      question,
      SYSTEM_PROMPT,
      ES_INDEX,
      true
    );

    const totalHits = directResult.esResult?.hits?.total?.value !== undefined 
      ? directResult.esResult.hits.total.value 
      : (directResult.esResult?.hits?.total || 0);

    recordStage('correlation_query', 'ok', `Direct query completed with ${totalHits} results.`, {
      query: directResult.esQuery,
      totalHits
    });
  } catch (err) {
    const plainErrorMsg = await translateErrorForUser(err.message, err.failedQuery || question);
    const diag = createDiagnostic({
      value: question,
      field: 'direct_query',
      stage: 'correlation_query',
      reason: `Query translation and execution failed: ${err.message}`,
      nextAction: 'Try rephrasing the question with specific filters or time range.',
      rawError: err
    });
    recordStage('correlation_query', 'failed', plainErrorMsg, { failedQuery: err.failedQuery }, diag);
    return {
      success: false,
      stage: 'correlation_query',
      diagnostic: diag,
      error: plainErrorMsg
    };
  }

  recordStage('summarization', 'running', 'Summarizing aggregation/query results...');
  const esResponse = (directResult.esResult.aggregations && Object.keys(directResult.esResult.aggregations).length > 0)
    ? directResult.esResult.aggregations
    : directResult.esResult.hits;

  const summary = await summarizeResults(question, esResponse);
  if (summary) {
    recordStage('summarization', 'ok', 'Summary generated successfully.', { summary });
  } else {
    recordStage('summarization', 'failed', 'Summary unavailable.');
  }

  return {
    success: true,
    query: directResult.esQuery,
    esResult: directResult.esResult,
    summary,
    note: directResult.note
  };
}

// -------------------------------------------------------------
// HTTP & SSE Streaming Endpoint
// -------------------------------------------------------------
app.post('/query', async (req, res) => {
  const { question, correlationId, resolvedCorrelationId, stream } = req.body;
  const isSse = stream === true || req.headers.accept === 'text/event-stream';

  if (!question || typeof question !== 'string') {
    const diag = createDiagnostic({
      value: 'N/A',
      field: 'question',
      stage: 'validation',
      reason: 'Question payload is missing or not a valid string.',
      nextAction: 'Provide a valid non-empty natural language question.'
    });
    if (isSse) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ event: 'error', message: 'Question is required', diagnostic: diag })}\n\n`);
      return res.end();
    }
    return res.status(400).json({
      success: false,
      error: 'Question is required',
      diagnostic: diag,
      pipelineTrace: [{ stage: 'validation', status: 'failed', message: 'Question is required', diagnostic: diag }]
    });
  }

  const ES_INDEX = process.env.ES_INDEX || 'syngenta-message-logs';
  const resolvedCorrId = correlationId || resolvedCorrelationId;

  if (isSse) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (res.flushHeaders) res.flushHeaders();

    const onStageUpdate = (item) => {
      res.write(`data: ${JSON.stringify({ event: 'stage', data: item })}\n\n`);
    };

    try {
      const finalResult = await processPipeline({
        question,
        resolvedCorrelationId: resolvedCorrId,
        onStageUpdate,
        ES_INDEX
      });

      res.write(`data: ${JSON.stringify({ event: 'complete', data: finalResult })}\n\n`);
    } catch (unhandledErr) {
      console.error('Unhandled SSE pipeline error:', unhandledErr);
      const diag = createDiagnostic({
        value: question,
        field: 'pipeline',
        stage: 'unknown',
        reason: unhandledErr.message,
        nextAction: 'Check server logs for error details.',
        rawError: unhandledErr
      });
      res.write(`data: ${JSON.stringify({ event: 'error', data: { success: false, error: unhandledErr.message, diagnostic: diag } })}\n\n`);
    }
    return res.end();
  }

  // Standard JSON response
  try {
    const finalResult = await processPipeline({
      question,
      resolvedCorrelationId: resolvedCorrId,
      onStageUpdate: null,
      ES_INDEX
    });

    const status = finalResult.success ? 200 : (finalResult.needsClarification ? 200 : 400);
    return res.status(status).json(finalResult);
  } catch (err) {
    console.error('Query endpoint unhandled error:', err);
    const diag = createDiagnostic({
      value: question,
      field: 'pipeline',
      stage: 'unknown',
      reason: err.message,
      nextAction: 'Check server configuration and logs.',
      rawError: err
    });
    return res.status(500).json({
      success: false,
      error: err.message,
      diagnostic: diag,
      pipelineTrace: [{ stage: 'unknown', status: 'failed', message: err.message, diagnostic: diag }]
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
