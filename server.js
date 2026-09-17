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
    field: 'TransactionId',
    name: 'Transaction ID',
    regex: '^TXN[-_]?[A-Za-z0-9]{4,}$|^[0-9a-fA-F]{32,36}$',
    minLength: 32,
    exampleLength: 32,
    prefix: 'TXN-',
    formatDescription: '32-character hexadecimal string (e.g. c3066318aa6a4f5b9f6dfa300e55e76c) or TXN-prefixed ID',
    description: 'CPI transaction identifier stored in TransactionId'
  },
  {
    field: 'CorrelationId',
    name: 'Correlation ID',
    regex: '^AGq[A-Za-z0-9_-]{20,64}$',
    minLength: 20,
    exampleLength: 28,
    prefix: 'CORR-',
    formatDescription: '32 or 36-character UUID/hexadecimal identifier (e.g. AGqPHFBxJ4ozUYvWZPPJiFrdR399)',
    description: 'CPI correlation identifier stored in CorrelationId'
  },
  {
    field: 'MessageGuid',
    name: 'Message GUID',
    regex: '^AGq[A-Za-z0-9_-]{20,64}$',
    minLength: 20,
    exampleLength: 28,
    prefix: 'MSG-',
    formatDescription: '32 or 36-character Message GUID',
    description: 'CPI message identifier stored in MessageGuid'
  },
  {
    field: 'CustomHeaderProperties.Order_ID',
    name: 'Order Reference',
    regex: '^\\d{10}$',
    minLength: 10,
    exampleLength: 10,
    prefix: '',
    formatDescription: '10-digit CPI custom-header order reference',
    description: 'CPI CustomHeaderProperties.Order_ID'
  },
  {
    field: 'order.material',
    name: 'Material Code',
    regex: '^MAT[-_]?[A-Za-z0-9]{4,}$|^\\d{8,18}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'MAT-',
    formatDescription: 'MAT-prefixed code (e.g. MAT-100234) or 8-18 digit numeric material code',
    description: 'Material number or code'
  },
  {
    field: 'IntegrationFlowName',
    name: 'Integration Flow Name',
    regex: '^[A-Za-z0-9]{3,10}_[A-Za-z0-9_]+$',
    minLength: 5,
    exampleLength: 20,
    prefix: '',
    formatDescription: 'Process flow name with underscore (e.g. TACC_TokenGeneration or Foundation_PaymentResponse_Multisoftware)',
    description: 'Integration flow name',
    groundByCorrelation: false
  },
  {
    field: 'external_id',
    name: 'External ID',
    regex: '^EXT[-_]?[A-Za-z0-9]{3,}$|^[A-Za-z0-9]{6,20}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'EXT-',
    formatDescription: 'EXT-prefixed ID or 6-20 alphanumeric characters',
    description: 'External reference ID'
  },
  {
    field: 'production_id',
    name: 'Production ID',
    regex: '^PRD[-_]?\\d{3,}$|^\\d{8,12}$',
    minLength: 6,
    exampleLength: 10,
    prefix: 'PRD-',
    formatDescription: 'PRD-prefixed ID or 8-12 digit numeric ID',
    description: 'Production ID'
  },
  {
    field: 'customHeader.id',
    name: 'Header Reference Number',
    regex: '^\\d{1,10}$',
    minLength: 1,
    exampleLength: 6,
    prefix: 'HDR-',
    formatDescription: 'Numeric custom header ID (e.g. 2624)',
    description: 'Numeric Custom Header ID'
  },
  {
    field: 'CustomHeaderProperties.ClientId',
    name: 'Client ID',
    regex: '^(?=.*-)[A-Za-z0-9][A-Za-z0-9_-]{2,255}$|^\\d{3}$',
    minLength: 3,
    exampleLength: 3,
    prefix: 'CL-',
    formatDescription: 'CPI custom-header client value (e.g. Omaha-MES-BA)',
    description: 'CPI CustomHeaderProperties.ClientId',
    groundByCorrelation: false
  }
];

const VALIDATION_SYSTEM_PROMPT = `You are a structural identifier extractor for an enterprise logistics and SAP integration log system.

Known ID Registry:
${JSON.stringify(ID_PATTERN_REGISTRY, null, 2)}

Your task:
1. Extract every distinct token in the user's question that represents an identifier, code, or value.
2. Strip any wrapping quotes or punctuation.
3. For each extracted token, indicate what field the user's surrounding phrasing implied (e.g. "transaction", "order", "material", "external", "correlation", "guid").

Return strict JSON ONLY:
{
  "tokens": [
    {
      "value": "<raw token without quotes>",
      "impliedField": "<transaction.transaction_id | order.sales_order | order.material | IntegrationFlowName | external_id | correlationID | msgGUID | CustomHeaderProperties.ClientId | customHeader.id | unknown>"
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

This current index contains SAP CPI message-monitoring documents. Field names are case-sensitive: never invent fields or substitute similarly named fields.

LEGACY FAMILY 1 (retain only when documents actually contain its fields; do not mix it with CPI fields):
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

CURRENT CPI FAMILY (Logswithcustomheaders.jsonl and the live syngenta-message-logs mapping):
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
  - CustomHeaderProperties.Order_ID

IMPORTANT FIELD-NAME RULES:

Field names are case-sensitive and family-specific. Do NOT mix families in the same field reference.
Family 1 correct names: correlationID, timestamp, msgGUID, order.material, order.sales_order, transaction.transaction_id, transaction.external_id, transaction.sales_order, transaction.status, interface.name, interface.source, interface.target, sap_context.user, sap_context.transaction_code, customHeader.id, log_type.
Family 2 correct names: CorrelationId, MessageGuid, LogStart, LogEnd, Status, LogLevel, IntegrationFlowName, TransactionId, IntegrationArtifact.Id, IntegrationArtifact.Name, IntegrationArtifact.PackageName, CustomHeaderProperties.*.

For concrete identifiers, use term queries on the exact field only: TransactionId.keyword, CorrelationId.keyword, MessageGuid.keyword, CustomHeaderProperties.ClientId.keyword, or CustomHeaderProperties.Order_ID.keyword as appropriate. Do not search unrelated identifier fields or use query_string fallback. If a user explicitly supplies a ClientId fragment such as Omaha-MES-BA, a wildcard is allowed only on CustomHeaderProperties.ClientId.keyword.
For exact text matching, use term queries on .keyword fields with case_insensitive: true. All listed CPI text fields have .keyword in the current mapping; LogStart and LogEnd are dates and must not use .keyword.
For free-text searches, use match or query_string.
For numeric fields, do not use .keyword.
For date sorting, sort by "LogStart" or "LogEnd" ascending for CPI documents.

Return ONLY valid Elasticsearch Query DSL JSON.`;

const STEP2_SYSTEM_PROMPT = SYSTEM_PROMPT + `

Step 2 Specific Instructions:
  - You must build an Elasticsearch query filtering CorrelationId.keyword to the resolved Correlation ID.
  - Do not query correlationID or any lower-case alternative for CPI documents.
  - If the question is about status/lifecycle, sort the results by LogStart ascending.`;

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

function cleanToken(token) {
  if (!token || typeof token !== 'string') return '';
  return token
    .trim()
    .replace(/^[\s'"“”‘’`\[\](){}<>.,;:?!*#]+|[\s'"“”‘’`\[\](){}<>.,;:?!*#]+$/g, '')
    .trim();
}

function stripMarkdown(text) {
  if (!text || typeof text !== 'string') return text;
  let clean = text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*([^\*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#+\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*#_`]/g, '')
    .trim();
  return clean;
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
  const clean = cleanToken(token);
  if (!clean) return null;
  for (const reg of ID_PATTERN_REGISTRY) {
    const rx = new RegExp(reg.regex, 'i');
    if (rx.test(clean)) {
      return { field: reg.field, entry: reg, token: clean };
    }
  }
  return null;
}

function findRegistryEntryByField(field) {
  if (!field) return null;
  const norm = field.toLowerCase().replace(/[-_.]/g, '');
  return ID_PATTERN_REGISTRY.find(r => r.field.toLowerCase().replace(/[-_.]/g, '') === norm || r.name.toLowerCase().replace(/[-_.\s]/g, '') === norm);
}

function findExhaustiveSplits(token) {
  const clean = cleanToken(token);
  if (clean.length < 12) return null;

  for (let i = 4; i <= clean.length - 4; i++) {
    const left = clean.substring(0, i);
    const right = clean.substring(i);
    const matchLeft = findRegistryMatch(left);
    const matchRight = findRegistryMatch(right);
    if (matchLeft && matchRight) {
      return [
        { token: left, field: matchLeft.field, name: matchLeft.entry.name, classification: 'valid_match', confidence: 0.95 },
        { token: right, field: matchRight.field, name: matchRight.entry.name, classification: 'valid_match', confidence: 0.95 }
      ];
    }
  }

  for (let i = 4; i <= clean.length - 8; i++) {
    for (let j = i + 4; j <= clean.length - 4; j++) {
      const p1 = clean.substring(0, i);
      const p2 = clean.substring(i, j);
      const p3 = clean.substring(j);
      const m1 = findRegistryMatch(p1);
      const m2 = findRegistryMatch(p2);
      const m3 = findRegistryMatch(p3);
      if (m1 && m2 && m3) {
        return [
          { token: p1, field: m1.field, name: m1.entry.name, classification: 'valid_match', confidence: 0.95 },
          { token: p2, field: m2.field, name: m2.entry.name, classification: 'valid_match', confidence: 0.95 },
          { token: p3, field: m3.field, name: m3.entry.name, classification: 'valid_match', confidence: 0.95 }
        ];
      }
    }
  }
  return null;
}

function detectImpliedFieldFromPhrasing(question) {
  const q = question.toLowerCase();
  if (/\b(client|clientid)\b/i.test(q)) return 'CustomHeaderProperties.ClientId';
  if (/\btoken\s+generation\b/i.test(q)) return 'IntegrationFlowName';
  if (/\b(transaction|transactionid|txn|trx)\b/i.test(q)) return 'TransactionId';
  if (/\b(sales\s*order|order|so)\b/i.test(q)) return 'CustomHeaderProperties.Order_ID';
  if (/\b(material|mat)\b/i.test(q)) return 'order.material';
  if (/\b(integration\s*flow|flowname|flow)\b/i.test(q)) return 'IntegrationFlowName';
  if (/\b(external|ext)\b/i.test(q)) return 'external_id';
  if (/\b(production|prd)\b/i.test(q)) return 'production_id';
  if (/\b(correlation|corr|correlationid)\b/i.test(q)) return 'CorrelationId';
  if (/\b(message\s*guid|guid|msgguid)\b/i.test(q)) return 'MessageGuid';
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
      if (response.status === 429) {
        await new Promise(r => setTimeout(r, 2000));
      }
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

  let rawTokens = [];
  if (groqResult && Array.isArray(groqResult.tokens) && groqResult.tokens.length > 0) {
    rawTokens = groqResult.tokens.map(t => {
      const val = cleanToken(typeof t === 'string' ? t : t.value);
      const imp = (typeof t === 'object' && t.impliedField) ? t.impliedField : impliedField;
      return { value: val, impliedField: imp };
    });
  } else {
    const words = question.match(/[A-Za-z0-9_.-]{3,}/g) || [];
    const stopWords = new Set(['what', 'whats', 'when', 'where', 'which', 'status', 'happened', 'show', 'find', 'logs', 'with', 'from', 'today', 'failed', 'yesterday', 'completed', 'error', 'did', 'the', 'of', 'for', 'transaction', 'transactionid', 'integration', 'flow', 'token', 'generation', 'client', 'clientid', 'package', 'invoice', 'sap', 'reached', 'successfully', 'was', 'all', 'me', 'used', 'has', 'its', 'time', 'which']);
    rawTokens = words
      .map(w => cleanToken(w))
      .filter(w => w && !stopWords.has(w.toLowerCase()))
      .map(w => ({ value: w, impliedField }));
  }

  rawTokens = rawTokens.filter(t => Boolean(t.value));

  if (rawTokens.length === 0) {
    return {
      status: 'ok',
      issue: 'none_found',
      candidates: [{ token: cleanToken(question), classification: 'valid_match', field: 'query_string' }]
    };
  }

  const processedCandidates = [];
  let crossFieldMismatch = null;
  let concatenatedPieces = null;

  for (const item of rawTokens) {
    const val = cleanToken(item.value);
    if (!val) continue;

    const itemImpliedField = item.impliedField || impliedField;
    const impliedReg = itemImpliedField ? findRegistryEntryByField(itemImpliedField) : null;

    // Check if token matches the intended / implied field first
    if (impliedReg) {
      const rxImplied = new RegExp(impliedReg.regex, 'i');
      if (rxImplied.test(val)) {
        processedCandidates.push({
          token: val,
          field: impliedReg.field,
          name: impliedReg.name,
          classification: 'valid_match',
          confidence: 0.98
        });
        continue;
      }

      // A complete match for another registered identifier type takes priority
      // over a length-based partial classification. This prevents values such
      // as a complete Order_ID from being called a partial TransactionId.
      const completeOtherMatch = findRegistryMatch(val);
      if (completeOtherMatch && completeOtherMatch.field !== impliedReg.field) {
        if (!/^\d+$/.test(val)) {
          crossFieldMismatch = {
            token: val,
            matchedField: completeOtherMatch.field,
            matchedFieldName: completeOtherMatch.entry.name || completeOtherMatch.field,
            impliedField: impliedReg.field,
            impliedFieldName: impliedReg.name || impliedReg.field,
            expectedFormat: impliedReg.formatDescription,
            message: `The value '${val}' looks like a ${completeOtherMatch.entry.name || completeOtherMatch.field}, not a ${impliedReg.name || impliedReg.field} (which expects ${impliedReg.formatDescription}). Did you mean to search by ${completeOtherMatch.entry.name || completeOtherMatch.field} instead?`
          };
        }
        processedCandidates.push({
          token: val,
          field: completeOtherMatch.field,
          name: completeOtherMatch.entry.name,
          classification: 'valid_match',
          confidence: 0.95
        });
        continue;
      }

      if (val.length < (impliedReg.minLength || impliedReg.exampleLength) && /^[A-Za-z0-9_-]+$/.test(val)) {
        processedCandidates.push({
          token: val,
          field: impliedReg.field,
          name: impliedReg.name,
          closestField: impliedReg.field,
          classification: 'partial',
          confidence: 0.85
        });
        continue;
      }
    }

    // Check single match in entire registry
    const match = findRegistryMatch(val);

    if (match) {
      if (impliedReg && match.field !== impliedReg.field) {
        const matchesImplied = new RegExp(impliedReg.regex, 'i').test(val);
        if (!matchesImplied) {
          crossFieldMismatch = {
            token: val,
            matchedField: match.field,
            matchedFieldName: match.entry.name || match.field,
            impliedField: impliedReg.field,
            impliedFieldName: impliedReg.name || impliedReg.field,
            expectedFormat: impliedReg.formatDescription,
            message: `The value '${val}' looks like a ${match.entry.name || match.field}, not a ${impliedReg.name || impliedReg.field} (which expects ${impliedReg.formatDescription}). Did you mean to search by ${match.entry.name || match.field} instead?`
          };
        }
      }
      processedCandidates.push({
        token: val,
        field: match.field,
        name: match.entry.name,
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

    if (impliedReg && val.length < (impliedReg.minLength || impliedReg.exampleLength)) {
      processedCandidates.push({
        token: val,
        field: impliedReg.field,
        name: impliedReg.name,
        closestField: impliedReg.field,
        classification: 'partial',
        confidence: 0.7
      });
      continue;
    }

    processedCandidates.push({
      token: val,
      field: itemImpliedField || 'unknown',
      classification: 'mismatched',
      confidence: 0.1
    });
  }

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

  const failedToken = processedCandidates[0]?.token || question;
  return {
    status: 'failed',
    issue: 'mismatched',
    clarificationMessage: `The value "${failedToken}" does not match any known identifier format in the system.`,
    candidates: processedCandidates
  };
}

function buildIdentifierGroundingQuery(token, field, isPartial = false) {
  const cleanVal = cleanToken(token);
  if (!field || field === 'unknown' || field === 'query_string') {
    throw new Error('Identifier grounding requires a concrete mapped field.');
  }

  // The current CPI mapping exposes .keyword for its concrete identifier
  // fields. Grounding intentionally stays field-scoped: a value in an order
  // header must not become a transaction ID merely because it shares digits.
  const wildcardValue = field === 'CustomHeaderProperties.ClientId' ? `*${cleanVal}*` : `${cleanVal}*`;
  return isPartial
    ? { query: { wildcard: { [`${field}.keyword`]: { value: wildcardValue, case_insensitive: true } } }, size: 10 }
    : { query: { term: { [`${field}.keyword`]: { value: cleanVal, case_insensitive: true } } }, size: 10 };
}

async function searchIdentifierInEs(token, field, isPartial = false, esIndex = 'syngenta-message-logs') {
  // Always prefer exact equality. A fallback wildcard stays on the same
  // classified field and is used only when that exact value has no document.
  const exactResult = await executeEsSearchWithRetry({ index: esIndex, ...buildIdentifierGroundingQuery(token, field, false) });
  const exactHits = exactResult.hits?.total?.value ?? exactResult.hits?.hits?.length ?? 0;
  if (exactHits > 0) return exactResult;

  const fallbackResult = await executeEsSearchWithRetry({ index: esIndex, ...buildIdentifierGroundingQuery(token, field, true) });
  const fallbackHits = fallbackResult.hits?.total?.value ?? fallbackResult.hits?.hits?.length ?? 0;
  return fallbackHits > 0 ? { ...fallbackResult, wasWildcardFallback: true } : exactResult;
}

// -------------------------------------------------------------
// Natural Language User-Facing Clarification & Explanation Generator
// -------------------------------------------------------------
async function generateUserFacingClarification({ question, context, outcomeType, previousContext }) {
  try {
    const prompt = `You are a helpful, professional conversational AI assistant for an enterprise SAP integration and logistics monitoring system.
The user asked: "${question}"

Investigation outcome:
Type: ${outcomeType}
Context: ${JSON.stringify(context, null, 2)}
${previousContext ? `Previous turn context / candidates:\n${JSON.stringify(previousContext, null, 2)}\n` : ''}

CRITICAL RULES:
1. Speak directly to the user in a natural, friendly, non-technical conversational tone (1 to 3 clear sentences).
2. FORMATTING: Output plain text only. Never use markdown formatting — no asterisks, no bold, no bullet points, no headers. Write identifiers and values as plain inline text.
3. CONCRETE VALUES REQUIREMENT: Always include the EXACT, complete, copy-pasteable identifier values found in the context (e.g. full 32-character transaction ID, full piece values, or matching flow names). Never output vague phrases like "provide a date or flow name" when specific candidate values or pieces are present in context.
4. CONCATENATED IDs (Type: concatenated_multi_piece):
   - You MUST explicitly print BOTH extracted piece values in full! (e.g. "I found two separate identifiers in your question: c972f4321692472884d4ba088e1c2923 and ee537d7a85704c72aed6043b8bbf03a9").
   - State the status of EACH piece independently based on the context (e.g. which one grounded to a completed record, which one is ambiguous, or which one was not found).
5. PARTIAL / TRUNCATED IDs (Type: partial_underspecified):
   - State that the partial value matched complete records in the database.
   - Print the FULL, complete matching identifier string(s) from "matchedFullValues" so the user can see and copy it.
   - You MUST close with an explicit instruction telling the user to re-ask their original question using the full ID (e.g. "If this is the one you meant, please ask your question again using this full ID.").
6. GENUINELY AMBIGUOUS SHORT / GENERIC VALUES (Type: multi_hit):
   - When a value matches multiple records across different dates or executions with no unique match, NEVER arbitrarily pick one record or timestamp to describe as the answer.
   - State how many matching records were found (e.g. "I found 10 matching records for '2624' across different dates.").
   - Ask an open clarifying counter-question asking what the user wants to know — for example, whether they are looking for a specific date, a specific execution/occurrence, or all occurrences — so they can narrow down the request.
   - The message MUST contain a question mark ('?') asking for clarification.
7. CROSS-FIELD MISMATCH (Type: cross_field_mismatch):
   - Name the actual field it matches (e.g. Integration Flow Name).
   - State the expected format for the original field (e.g. 32-character hexadecimal ID).
   - Ask if the user meant to search by that field instead.
8. NEVER mention technical database internals like "regex", "ID_PATTERN_REGISTRY", "Stage A", "Stage B", "Elasticsearch DSL", or raw code field paths like "transaction.transaction_id".

Output plain text only. Never use markdown formatting — no asterisks, no bold, no bullet points, no headers. Write identifiers and values as plain inline text.`;

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          { role: 'system', content: 'You are a helpful enterprise conversational AI assistant. Output plain text only. Never use markdown formatting — no asterisks, no bold, no bullet points, no headers. Write identifiers and values as plain inline text.' },
          { role: 'user', content: prompt }
        ]
      })
    });

    if (!response.ok) {
      if (response.status === 429) {
        await new Promise(r => setTimeout(r, 2500));
      }
      return null;
    }
    const data = await response.json();
    return stripMarkdown(cleanMarkdown(data.choices[0].message.content).replace(/^"|"$/g, '').trim());
  } catch (err) {
    console.error('Error generating user-facing clarification:', err.message);
    return null;
  }
}

async function matchFollowUpWithPreviousCandidates({ question, previousCandidates, previousQuestion }) {
  try {
    const cleanQ = cleanToken(question);
    const prompt = `The user was previously asked to clarify between these candidate records:
${JSON.stringify(previousCandidates, null, 2)}

Original Question: "${previousQuestion}"
User's Follow-up Response: "${cleanQ}"

Your task:
Analyze if the user's follow-up response (such as a date, time, flow name, reference, or full value) points to one of the candidate records above.

Return strict JSON ONLY:
{
  "matchedCorrelationId": "<correlationId from candidate list if matched, else null>",
  "confidence": <number between 0 and 1>,
  "isNewQuestion": <true if user changed topic, false if answering clarification>
}`;

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          { role: 'system', content: 'You are an intelligent intent matcher. Output ONLY strict JSON.' },
          { role: 'user', content: prompt }
        ]
      })
    });

    if (!response.ok) return null;
    const data = await response.json();
    const clean = cleanMarkdown(data.choices[0].message.content);
    return JSON.parse(clean);
  } catch (err) {
    console.warn('Error matching follow-up with previous candidates:', err.message);
    return null;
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
            content: 'You are a helpful assistant. Translate this technical Elasticsearch error into one plain, simple sentence that a non-technical user can understand. Output plain text only. Never use markdown formatting — no asterisks, no bold, no bullet points, no headers. Write identifiers and values as plain inline text. Do not use technical jargon, backticks, or stack traces. Return ONLY the plain text sentence.'
          },
          {
            role: 'user',
            content: `Attempted Query: ${typeof attemptedQuery === 'object' ? JSON.stringify(attemptedQuery) : attemptedQuery}\n\nRaw Error: ${typeof rawError === 'object' ? JSON.stringify(rawError) : rawError}`
          }
        ]
      })
    });

    if (!response.ok) return 'The search query encountered an issue while retrieving correlated log data.';
    const data = await response.json();
    return stripMarkdown(data.choices[0].message.content.trim());
  } catch (err) {
    console.error('Error translating ES error:', err.message);
    return 'The search query could not be executed due to a database error.';
  }
}

async function summarizeResults(userQuestion, esResponse) {
  let attempt = 1;
  while (attempt <= 2) {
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
              content: 'You are a helpful assistant. Given a user\'s question and the raw Elasticsearch JSON results, answer the question in one or two plain, direct sentences. Output plain text only. Never use markdown formatting — no asterisks, no bold, no bullet points, no headers. Write identifiers and values as plain inline text. No JSON, no field names, just a natural language answer a non-technical person would understand. If results are empty, say no matching data was found.'
            },
            {
              role: 'user',
              content: `Question: ${userQuestion}\n\nElasticsearch results: ${JSON.stringify(esResponse)}`
            }
          ]
        })
      });

      if (!response.ok) {
        if (response.status === 429 && attempt === 1) {
          console.warn('Groq 429 rate limit during summarization. Backing off 3s...');
          await new Promise(r => setTimeout(r, 3000));
          attempt++;
          continue;
        }
        return null;
      }

      const data = await response.json();
      return stripMarkdown(data.choices[0].message.content.trim());
    } catch (err) {
      console.error('Error during Groq summarization:', err.message);
      return null;
    }
  }
  return null;
}

function hasLogStartRelativeRange(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.LogStart && typeof obj.LogStart === 'object') {
    const gteVal = obj.LogStart.gte;
    if (typeof gteVal === 'string' && gteVal.startsWith('now-')) return true;
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'object' && hasLogStartRelativeRange(obj[key])) return true;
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
    if (typeof obj[key] === 'object') widenLogStartRange(obj[key]);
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

  while (attempt <= 3) {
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
        if (response.status === 429) {
          console.warn(`Groq 429 Rate Limit encountered. Backing off 3.5s...`);
          await new Promise(r => setTimeout(r, 3500));
          attempt++;
          continue;
        }
        const errorText = await response.text();
        throw new Error(`Groq API returned status ${response.status}: ${errorText}`);
      }

      const data = await response.json();
      responseText = data.choices[0].message.content;
      const cleanText = cleanMarkdown(responseText);
      esQuery = sanitizeEsQuery(JSON.parse(cleanText));
    } catch (parseErr) {
      console.error(`JSON Parse/Groq API error (attempt ${attempt}):`, parseErr.message);
      lastError = parseErr;
      if (attempt <= 2) {
        attempt++;
        currentPrompt = `${userPrompt}\n\nYour previous response failed to parse as JSON. Error: ${parseErr.message}. Please output ONLY valid JSON without markdown formatting, backticks, or explanation.`;
        continue;
      } else {
        const err = new Error(`Failed to parse Groq response as JSON on retry: ${parseErr.message}`);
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

      if (attempt <= 2) {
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

function deduplicateHitsByCorrelationId(hits, matchedField, matchedValue) {
  const map = new Map();
  for (const hit of hits) {
    const src = hit._source || {};
    const corrId = src.CorrelationId || src.correlationId || src.CorrelationID || src.correlationID || hit._id;
    if (!corrId) continue;

    const timestamp = src.timestamp || src.LogStart || src.LogEnd || (src.CustomHeaderProperties && src.CustomHeaderProperties.TimeStamp) || 'Unknown';
    const logType = src.log_type || src.IntegrationFlowName || src.LogLevel || src.level || 'Unknown';
    const val = matchedValue || (matchedField ? getNestedField(src, matchedField) : null) || src.order?.sales_order || src.order?.material || src.transaction?.transaction_id || src.TransactionId || corrId;

    if (!map.has(corrId)) {
      map.set(corrId, {
        correlationId: corrId,
        field: matchedField || 'identifier',
        value: val || 'N/A',
        log_type: logType,
        timestamp: timestamp,
        firstHit: hit
      });
    } else {
      const existing = map.get(corrId);
      if (existing.timestamp === 'Unknown' || (timestamp !== 'Unknown' && new Date(timestamp) < new Date(existing.timestamp))) {
        existing.timestamp = timestamp;
      }
    }
  }
  return Array.from(map.values());
}

function extractFullMatchingValues(hits, field) {
  const values = new Set();
  for (const hit of hits) {
    const src = hit._source || {};
    const matchedValue = field ? getNestedField(src, field) : null;
    if (matchedValue && typeof matchedValue === 'string' && matchedValue.trim()) {
      values.add(matchedValue.trim());
    }
  }
  return Array.from(values);
}

// Core Pipeline Processor
async function processPipeline({ question, resolvedCorrelationId, conversationContext, onStageUpdate, ES_INDEX }) {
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

  let activeCorrelationId = resolvedCorrelationId;
  if (!activeCorrelationId && conversationContext?.previousCandidates && conversationContext.previousCandidates.length > 0) {
    recordStage('grounding', 'running', 'Checking follow-up context against previous candidates...');
    const matchResult = await matchFollowUpWithPreviousCandidates({
      question,
      previousCandidates: conversationContext.previousCandidates,
      previousQuestion: conversationContext.previousQuestion
    });

    if (matchResult && matchResult.matchedCorrelationId) {
      activeCorrelationId = matchResult.matchedCorrelationId;
      recordStage('grounding', 'ok', `Matched follow-up reply to correlation ID ${activeCorrelationId}`, { matchedCorrelationId: activeCorrelationId });
    }
  }

  if (activeCorrelationId) {
    recordStage('validation', 'ok', 'Correlation ID resolved from user context.', { correlationId: activeCorrelationId });
    recordStage('grounding', 'ok', `Correlation ID ${activeCorrelationId} selected.`, { correlationId: activeCorrelationId });

    const effectiveQuestion = (conversationContext?.previousQuestion && question.length < 40)
      ? `${conversationContext.previousQuestion} (Clarification: ${question})`
      : question;

    const singleResult = await runCorrelationAndSummarization({
      question: effectiveQuestion,
      correlationId: activeCorrelationId,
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
      status: singleResult.success ? 'ok' : 'failed',
      results,
      failures,
      pipelineTrace,
      summary: singleResult.summary || (singleResult.success ? 'Query completed.' : singleResult.error),
      ...(singleResult.query && { query: singleResult.query }),
      ...(singleResult.esResult && { resultsData: singleResult.esResult })
    };
  }

  // STAGE A — Structural Validation (no DB call)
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

    let chatClarification = await generateUserFacingClarification({
      question,
      context: { crossFieldMismatch: validation.crossFieldMismatch, candidates: validation.candidates },
      outcomeType: 'cross_field_mismatch',
      previousContext: conversationContext
    }) || validation.clarificationMessage;
    chatClarification = stripMarkdown(chatClarification);

    return {
      success: false,
      status: 'needs_clarification',
      needsClarification: true,
      stage: 'validation',
      message: chatClarification,
      summary: chatClarification,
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

    let chatExplanation = await generateUserFacingClarification({
      question,
      context: { candidates: validation.candidates, failureReason: 'Unmatched format across all known ID formats' },
      outcomeType: 'invalid_format',
      previousContext: conversationContext
    }) || `I could not recognize a valid identifier in your question. Please check the ID format and try again.`;
    chatExplanation = stripMarkdown(chatExplanation);

    return {
      success: false,
      status: 'failed',
      stage: 'validation',
      error: chatExplanation,
      summary: chatExplanation,
      diagnostic: diag,
      pipelineTrace,
      results,
      failures: [{ stage: 'validation', diagnostic: diag, message: chatExplanation }]
    };
  }

  recordStage('validation', 'ok', validation.isConcatenated ? `Concatenated string split into ${validation.candidates.length} valid identifier pieces: ${validation.candidates.map(c => c.token).join(' and ')}` : 'Identifier validated successfully against pattern registry.', {
    candidates: validation.candidates,
    isConcatenated: validation.isConcatenated
  });

  // STAGE B — Grounding Search (DB) per candidate piece
  const candidatesToGround = validation.candidates.filter(c => {
    if (c.classification !== 'valid_match' && c.classification !== 'partial') return false;
    return findRegistryEntryByField(c.field)?.groundByCorrelation !== false;
  });

  if (candidatesToGround.length === 0) {
    recordStage('grounding', 'ok', 'General question detected. Executing broad query directly.');
    const singleResult = await runDirectEsQuery({ question, recordStage, ES_INDEX });
    if (singleResult.success) results.push(singleResult);
    else failures.push(singleResult);
    return {
      success: singleResult.success,
      status: singleResult.success ? 'ok' : 'failed',
      results,
      failures,
      pipelineTrace,
      summary: singleResult.summary,
      ...(singleResult.query && { query: singleResult.query }),
      ...(singleResult.esResult && { resultsData: singleResult.esResult })
    };
  }

  const pieceOutcomes = [];

  for (const candidate of candidatesToGround) {
    const candidateValue = cleanToken(candidate.token);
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
      pieceOutcomes.push({ piece: candidateValue, field: candidate.field, status: 'error', diagnostic: diag, error: dbErr.message });
      continue;
    }

    const rawHits = esResult.hits?.hits || [];
    const totalHits = esResult.hits?.total?.value !== undefined ? esResult.hits.total.value : rawHits.length;

    const fullMatchingValues = extractFullMatchingValues(rawHits, candidate.field).filter(v => v.toLowerCase().startsWith(candidateValue.toLowerCase()) || v.toLowerCase().includes(candidateValue.toLowerCase()));

    const dedupedHits = deduplicateHitsByCorrelationId(rawHits, candidate.field, candidateValue);

    if (totalHits === 0 || dedupedHits.length === 0) {
      const diag = createDiagnostic({
        value: candidateValue,
        field: candidate.field,
        stage: 'grounding',
        reason: `Zero records found in ${ES_INDEX} after exact and wildcard searches.`,
        nextAction: `Verify that the ${candidate.field} value "${candidateValue}" is correct.`
      });
      recordStage('grounding', 'failed', `No record found for "${candidateValue}" on ${candidate.field}`, { candidate: candidateValue }, diag);
      pieceOutcomes.push({ piece: candidateValue, field: candidate.field, status: 'not_found', diagnostic: diag });
      continue;
    }

    // A partial value is not automatically ambiguous. After a field-scoped
    // exact-then-wildcard search, a single correlation can be resolved safely;
    // clarification is required only when more than one correlated record remains.
    if (dedupedHits.length > 1) {
      recordStage('grounding', 'needs_clarification', `Found ${dedupedHits.length} distinct matching records for "${candidateValue}". Natural language clarification needed.`, { options: dedupedHits, fullMatchingValues });
      pieceOutcomes.push({
        piece: candidateValue,
        field: candidate.field,
        status: 'ambiguous',
        candidates: dedupedHits,
        fullMatchingValues: fullMatchingValues.length > 0 ? fullMatchingValues : dedupedHits.map(d => d.value),
        isPartial
      });
      continue;
    }

    const resolvedCorr = dedupedHits[0].correlationId;
    recordStage('grounding', 'ok', `Resolved Correlation ID: ${resolvedCorr} for piece "${candidateValue}"`, { correlationId: resolvedCorr, candidate: candidateValue });

    const pieceResult = await runCorrelationAndSummarization({
      question,
      correlationId: resolvedCorr,
      pieceValue: candidateValue,
      recordStage,
      ES_INDEX
    });

    if (pieceResult.success) {
      results.push(pieceResult);
      pieceOutcomes.push({ piece: candidateValue, field: candidate.field, status: 'resolved', correlationId: resolvedCorr, summary: pieceResult.summary, result: pieceResult });
    } else {
      failures.push(pieceResult);
      pieceOutcomes.push({ piece: candidateValue, field: candidate.field, status: 'failed', error: pieceResult.error, diagnostic: pieceResult.diagnostic });
    }
  }

  const ambiguousPieces = pieceOutcomes.filter(p => p.status === 'ambiguous');
  const notFoundPieces = pieceOutcomes.filter(p => p.status === 'not_found' || p.status === 'error');
  const resolvedPieces = pieceOutcomes.filter(p => p.status === 'resolved');

  // Handle Concatenated Queries (Point 1 & Point 4: Always report BOTH pieces)
  if (validation.isConcatenated && pieceOutcomes.length >= 2) {
    const allPiecesContext = {
      isConcatenated: true,
      pieces: pieceOutcomes.map(p => ({
        pieceValue: p.piece,
        field: p.field,
        status: p.status,
        summary: p.summary,
        correlationId: p.correlationId,
        matchingFullValues: p.fullMatchingValues,
        candidates: p.candidates ? p.candidates.map(c => ({ log_type: c.log_type, timestamp: c.timestamp, value: c.value })) : undefined,
        reason: p.diagnostic?.reason
      }))
    };

    let chatClarification = await generateUserFacingClarification({
      question,
      context: allPiecesContext,
      outcomeType: 'concatenated_multi_piece',
      previousContext: conversationContext
    });

    if (!chatClarification) {
      const p1 = pieceOutcomes[0];
      const p2 = pieceOutcomes[1];
      const p1Msg = p1.status === 'resolved' ? `grounded to a record (summary: ${p1.summary})` : (p1.status === 'ambiguous' ? `matches multiple records (matching IDs: ${p1.fullMatchingValues?.join(', ') || 'multiple'})` : `was not found`);
      const p2Msg = p2.status === 'resolved' ? `grounded to a record (summary: ${p2.summary})` : (p2.status === 'ambiguous' ? `matches multiple records (matching IDs: ${p2.fullMatchingValues?.join(', ') || 'multiple'})` : `was not found in known records`);
      chatClarification = `I found two separate identifiers in your question: ${p1.piece} and ${p2.piece}. The first ${p1Msg}, and the second ${p2Msg}. Could you clarify or confirm these values?`;
    }
    chatClarification = stripMarkdown(chatClarification);

    const allDisambiguationCandidates = [];
    pieceOutcomes.forEach(p => {
      if (p.candidates) p.candidates.forEach(c => allDisambiguationCandidates.push(c));
    });

    return {
      success: resolvedPieces.length > 0 && ambiguousPieces.length === 0 && notFoundPieces.length === 0,
      status: (ambiguousPieces.length > 0 || notFoundPieces.length > 0) ? 'needs_clarification' : 'ok',
      needsClarification: ambiguousPieces.length > 0 || notFoundPieces.length > 0,
      stage: 'grounding',
      message: chatClarification,
      summary: chatClarification,
      disambiguationCandidates: allDisambiguationCandidates,
      pipelineTrace,
      results,
      failures
    };
  }

  // Handle Single Partial / Ambiguous Piece (Point 2: print full matching values + re-entry ask; Point 3: counter-question for multi_hit)
  if (ambiguousPieces.length > 0) {
    const ambPiece = ambiguousPieces[0];
    const fullValuesList = ambPiece.fullMatchingValues || ambPiece.candidates?.map(c => c.value) || [];

    let chatClarification = await generateUserFacingClarification({
      question,
      context: {
        piece: ambPiece.piece,
        field: ambPiece.field,
        isPartial: ambPiece.isPartial,
        matchedCount: ambPiece.candidates?.length || fullValuesList.length,
        matchedFullValues: fullValuesList,
        candidates: ambPiece.candidates ? ambPiece.candidates.map(c => ({ log_type: c.log_type, timestamp: c.timestamp, value: c.value })) : undefined
      },
      outcomeType: ambPiece.isPartial ? 'partial_underspecified' : 'multi_hit',
      previousContext: conversationContext
    });

    if (!chatClarification) {
      if (ambPiece.isPartial) {
        chatClarification = fullValuesList.length > 0
          ? `I found matching records for partial value ${ambPiece.piece} with full identifier ${fullValuesList[0]}. If this is the one you meant, please ask your question again using this full ID.`
          : `I found multiple matching records for ${ambPiece.piece}. If one of these is what you meant, please ask your question again using the full ID.`;
      } else {
        const count = ambPiece.candidates ? ambPiece.candidates.length : 'multiple';
        chatClarification = `I found ${count} matching records for ${ambPiece.piece} across different dates. Are you looking for a specific date, a specific occurrence, or all occurrences?`;
      }
    }
    chatClarification = stripMarkdown(chatClarification);

    return {
      success: false,
      status: 'needs_clarification',
      needsClarification: true,
      stage: 'grounding',
      message: chatClarification,
      summary: chatClarification,
      disambiguationCandidates: ambPiece.candidates || [],
      pipelineTrace,
      results,
      failures
    };
  }

  // If all pieces failed / not found
  if (resolvedPieces.length === 0) {
    const notFoundPiece = notFoundPieces[0];
    let chatError = await generateUserFacingClarification({
      question,
      context: { notFoundPieces: notFoundPieces.map(p => ({ piece: p.piece, field: p.field, reason: p.diagnostic?.reason })) },
      outcomeType: 'not_found',
      previousContext: conversationContext
    }) || `No matching records were found for ${notFoundPiece?.piece || question}. Please verify the identifier and try again.`;
    chatError = stripMarkdown(chatError);

    return {
      success: false,
      status: 'failed',
      stage: 'grounding',
      error: chatError,
      summary: chatError,
      diagnostic: notFoundPiece?.diagnostic,
      pipelineTrace,
      results,
      failures
    };
  }

  // Successful resolution
  const finalSummary = stripMarkdown(results.map(r => r.summary).filter(Boolean).join('\n\n') || 'Search completed successfully.');
  return {
    success: true,
    status: 'ok',
    results,
    failures,
    pipelineTrace,
    summary: finalSummary,
    ...(results[0]?.query && { query: results[0].query }),
    ...(results[0]?.esResult && { resultsData: results[0].esResult })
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

// HTTP & SSE Streaming Endpoint
app.post('/query', async (req, res) => {
  const { question, correlationId, resolvedCorrelationId, conversationContext, stream } = req.body;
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
      summary: 'Please enter a question to search.',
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
        conversationContext,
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
      res.write(`data: ${JSON.stringify({ event: 'error', data: { success: false, error: unhandledErr.message, summary: 'An unexpected server error occurred.', diagnostic: diag } })}\n\n`);
    }
    return res.end();
  }

  try {
    const finalResult = await processPipeline({
      question,
      resolvedCorrelationId: resolvedCorrId,
      conversationContext,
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
      summary: 'An unexpected server error occurred.',
      diagnostic: diag,
      pipelineTrace: [{ stage: 'unknown', status: 'failed', message: err.message, diagnostic: diag }]
    });
  }
});

// Export helper functions and pattern registry for testing
module.exports = {
  app,
  ID_PATTERN_REGISTRY,
  cleanToken,
  stripMarkdown,
  findRegistryMatch,
  findExhaustiveSplits,
  detectImpliedFieldFromPhrasing,
  validateQuestionStageA,
  buildIdentifierGroundingQuery,
  searchIdentifierInEs,
  processPipeline
};

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}
