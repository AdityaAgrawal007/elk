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
    exampleLength: 36,
    prefix: 'CORR-',
    description: 'UUID or 32/36-character hexadecimal correlation identifier (Family 1 & 2 CorrelationId)'
  },
  {
    field: 'msgGUID',
    regex: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$|^[0-9a-fA-F]{32}$',
    exampleLength: 36,
    prefix: 'MSG-',
    description: 'Message GUID 32/36-character hexadecimal identifier (Family 1 msgGUID or Family 2 MessageGuid)'
  },
  {
    field: 'order.sales_order',
    regex: '^\\d{10}$|^SO[-_]?\\d+$',
    exampleLength: 10,
    prefix: 'SO-',
    description: '10-digit numeric Sales Order number or SO-prefixed identifier'
  },
  {
    field: 'order.material',
    regex: '^MAT[-_]?[A-Za-z0-9]+$|^[A-Za-z0-9]{8,18}$',
    exampleLength: 10,
    prefix: 'MAT-',
    description: 'Material code with MAT- prefix or 8-18 character alphanumeric code'
  },
  {
    field: 'transaction.transaction_id',
    regex: '^TXN[-_]?[A-Za-z0-9]+$|^[0-9a-fA-F-]{32,36}$',
    exampleLength: 12,
    prefix: 'TXN-',
    description: 'Transaction ID with TXN- prefix or 32-36 character identifier (Family 1 transaction_id or Family 2 TransactionId)'
  },
  {
    field: 'external_id',
    regex: '^EXT[-_]?[A-Za-z0-9]+$|^[A-Za-z0-9]{6,20}$',
    exampleLength: 10,
    prefix: 'EXT-',
    description: 'External reference ID with EXT- prefix or 6-20 alphanumeric characters'
  },
  {
    field: 'production_id',
    regex: '^PRD[-_]?\\d+$|^\\d{8,12}$',
    exampleLength: 10,
    prefix: 'PRD-',
    description: 'Production ID with PRD- prefix or 8-12 digit number'
  },
  {
    field: 'customHeader.id',
    regex: '^\\d{1,10}$',
    exampleLength: 6,
    prefix: 'HDR-',
    description: 'Numeric Custom Header ID'
  },
  {
    field: 'CustomHeaderProperties.ClientId',
    regex: '^CL[-_]?\\d+$|^\\d{3}$|^[A-Za-z0-9]{3,10}$',
    exampleLength: 3,
    prefix: 'CL-',
    description: 'SAP Client ID (e.g. 3-digit numeric client like 100/800 or CL- prefix)'
  }
];

const VALIDATION_SYSTEM_PROMPT = `You are a structural identifier validator for an enterprise logistics and SAP integration log system.

You are provided with an ID_PATTERN_REGISTRY defining known identifier formats:
${JSON.stringify(ID_PATTERN_REGISTRY, null, 2)}

Your task:
1. Extract every distinct token or term in the user's question that could be an identifier (e.g., sales order, material code, transaction ID, external ID, correlation ID, message GUID, client ID, etc.).
2. For each token, classify it against the ID_PATTERN_REGISTRY:
   - "valid_match": Token matches a known pattern regex and format (provide matched field and confidence 0.0-1.0).
   - "concatenated": Token appears to be two or more identifiers joined together (e.g. "SO1000000001MAT12345678"). Propose possible splits into known patterns in "proposedSplits".
   - "partial": Token is shorter than any matching pattern or looks like a prefix/truncated ID (e.g. "SO-12", "MAT-45"). Propose the closest matching field in "closestField".
   - "mismatched": Token doesn't fit any known pattern despite the user's field label (e.g. user asks for "sales order ABC_XYZ" when sales orders are 10-digit numeric).
   - "none": Token is not an identifier.
3. Determine the overall issue:
   - "none": A valid identifier or searchable candidate was found with no structural conflict.
   - "concatenated": An identifier token appears concatenated and needs splitting clarification.
   - "partial": An identifier token is partial/truncated and needs disambiguation.
   - "mismatched": An identifier token format is invalid/mismatched with the requested type.
   - "none_found": No identifier token was found in the question.

4. If issue is not "none", provide a helpful, concise "clarificationMessage" explaining what is needed or asking the user to confirm/clarify. If issue is "none", clarificationMessage should be empty or omitted.

Output strict JSON ONLY matching this format:
{
  "candidates": [
    {
      "token": "<extracted token>",
      "classification": "valid_match" | "concatenated" | "partial" | "mismatched" | "none",
      "field": "<matched or closest field name>",
      "confidence": 0.95,
      "proposedSplits": ["<part1>", "<part2>"],
      "closestField": "<fieldName>"
    }
  ],
  "issue": "none" | "concatenated" | "partial" | "mismatched" | "none_found",
  "clarificationMessage": "<human readable clarification if issue != none>"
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

Field names are case-sensitive and family-specific. Do NOT mix families in the same field reference (e.g. never write "correlationID" when querying a Family 2 document, and never write "CorrelationId" when querying a Family 1 document).

Family 1 correct names: correlationID, timestamp, msgGUID, order.material, order.sales_order, transaction.transaction_id, transaction.external_id, transaction.sales_order, transaction.status, interface.name, interface.source, interface.target, sap_context.user, sap_context.transaction_code, customHeader.id, log_type.

Family 2 correct names: CorrelationId, MessageGuid, LogStart, LogEnd, Status, LogLevel, IntegrationFlowName, TransactionId, IntegrationArtifact.Id, IntegrationArtifact.Name, IntegrationArtifact.PackageName, CustomHeaderProperties.*.

When the value the user mentions could belong to either family, build a query that searches broadly (query_string across all fields, or an OR/should clause covering both families' likely field, e.g. both correlationID.keyword and CorrelationId.keyword) rather than assuming one family.

For exact matching on text fields, use their .keyword subfield.

Examples:
- correlationID.keyword / CorrelationId.keyword
- msgGUID.keyword / MessageGuid.keyword
- order.material.keyword
- IntegrationFlowName.keyword
- Status.keyword
- CustomHeaderProperties.Region.keyword
- log_type.keyword

timestamp and LogStart/LogEnd are date fields. NEVER use .keyword on them.

For timestamp sorting:
Family 1: sort on "timestamp"
Family 2: sort on "LogStart"

For exact text matching, use term queries on .keyword fields.

For free-text searches, use match or query_string.

For numeric fields, do not use .keyword.

QUERY GENERATION RULES:

1. Use bool/filter whenever possible.
2. Use term queries for exact identifier/value matches.
3. Use match queries for free-text searches.
4. Use range queries for dates and numeric comparisons.
5. Use aggregations when the user asks for count, group by, top, distribution, frequency, or statistics.
6. Do NOT automatically add a time range unless the user explicitly asks for a time range or the application requires one.
7. For lifecycle/status questions, sort by the family-appropriate timestamp field ascending.
8. For latest/current status questions, sort descending and return the latest relevant document.
9. For questions about whether something reached a particular stage, use the appropriate field or log_type/IntegrationFlowName from the matching family's schema.
10. Do not invent fields outside the two families listed above.
11. Do not assume a value belongs to a specific family's identifier field without evidence, if ambiguous, search broadly first.
12. Identifiers (material, transaction ID, sales order, external ID, production ID, MessageGuid, TransactionId) may exist in only one particular log type/family. The common relationship WITHIN Family 1 is correlationID, and WITHIN Family 2 is CorrelationId. The two families are not cross-linked by a shared correlation field, treat them as separate lookup domains unless the question explicitly spans both.
13. When a resolved correlationID/CorrelationId is supplied by the application, it is the primary join key for retrieving related logs within that same family.
14. CustomHeaderProperties (Family 2) is a dynamic object, not all records have the same sub-fields, some records have an empty CustomHeaderProperties object. Use an exists query when unsure a sub-field is present.

Return ONLY valid Elasticsearch Query DSL JSON.`;

const STEP2_SYSTEM_PROMPT = SYSTEM_PROMPT + `

Step 2 Specific Instructions:
- You must build an Elasticsearch query filtering CorrelationId.keyword (or correlationID.keyword) to the resolved Correlation ID.
- Narrow the query by log_type.keyword and message content based on the question intent if applicable.
- If the question is about status/lifecycle, sort the results by Timestamp ascending (timestamp.keyword is invalid, sort by Timestamp field directly).`;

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

async function validateIdentifierWithGroq(question) {
  let attempt = 1;
  let currentPrompt = question;
  let responseText = '';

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
            { role: 'system', content: VALIDATION_SYSTEM_PROMPT },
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
      const cleanText = cleanMarkdown(responseText);
      const parsed = JSON.parse(cleanText);
      return parsed;
    } catch (parseErr) {
      console.error(`Validation Groq error (attempt ${attempt}):`, parseErr.message);
      if (attempt === 1) {
        attempt++;
        currentPrompt = `${question}\n\nYour previous response failed to parse as JSON. Error: ${parseErr.message}. Output ONLY strict valid JSON matching the schema without markdown or explanations.`;
      } else {
        throw parseErr;
      }
    }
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
            content: 'You are a helpful assistant. Translate this technical Elasticsearch error into one plain, simple sentence that a non-technical user can understand. Do not use technical jargon or stack traces. Return ONLY the plain text sentence.'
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
      esQuery = JSON.parse(cleanText);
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
        currentPrompt = `${userPrompt}\n\nYour previous Elasticsearch query:\n${JSON.stringify(esQuery, null, 2)}\n\nfailed with error:\n${errorDescription}\n\nPlease fix the query, ensuring all field names and query structure are valid, and output ONLY valid Elasticsearch Query DSL JSON.`;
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
    value: val || 'N/A',
    log_type: logType,
    timestamp: timestamp,
    correlationId: corrId
  };
}

app.post('/query', async (req, res) => {
  const { question, correlationId: explicitCorrelationId, resolvedCorrelationId } = req.body;
  if (!question || typeof question !== 'string') {
    return res.status(400).json({
      success: false,
      error: 'Question is required',
      pipelineTrace: [
        {
          stage: 'validation',
          status: 'failed',
          message: 'Question is required',
          detail: {}
        }
      ]
    });
  }

  const ES_INDEX = process.env.ES_INDEX || 'syngenta-message-logs';
  const pipelineTrace = [];
  let resolvedCorrId = explicitCorrelationId || resolvedCorrelationId;

  try {
    // -------------------------------------------------------------
    // If Correlation ID was already resolved (e.g. from user disambiguation)
    // -------------------------------------------------------------
    if (resolvedCorrId) {
      pipelineTrace.push({
        stage: 'validation',
        status: 'ok',
        message: 'Resolved Correlation ID provided directly',
        detail: { correlationId: resolvedCorrId }
      });
      pipelineTrace.push({
        stage: 'grounding',
        status: 'ok',
        message: `Correlation ID ${resolvedCorrId} selected`,
        detail: { correlationId: resolvedCorrId }
      });
    } else {
      // -------------------------------------------------------------
      // STAGE A — Structural Validation (no DB call)
      // -------------------------------------------------------------
      console.log('--- Executing Stage A (Structural Validation) ---');
      let validationResult;
      try {
        validationResult = await validateIdentifierWithGroq(question);
      } catch (valErr) {
        pipelineTrace.push({
          stage: 'validation',
          status: 'failed',
          message: `Failed to validate question structure: ${valErr.message}`,
          detail: { error: valErr.message }
        });
        return res.status(400).json({
          success: false,
          error: `Structural validation failed: ${valErr.message}`,
          pipelineTrace
        });
      }

      const issue = validationResult.issue || 'none';
      const candidates = validationResult.candidates || [];
      const primaryCandidate = candidates.find(c => c.classification === 'valid_match' || c.classification === 'partial') || candidates[0];

      // If structural issue found that requires clarification without DB call
      if (issue !== 'none' && (!primaryCandidate || (primaryCandidate.classification !== 'valid_match' && primaryCandidate.classification !== 'partial'))) {
        const clarificationMsg = validationResult.clarificationMessage || `Clarification needed regarding the identifier in your question. (Issue: ${issue})`;
        pipelineTrace.push({
          stage: 'validation',
          status: 'needs_clarification',
          message: clarificationMsg,
          detail: validationResult
        });
        return res.json({
          success: false,
          needsClarification: true,
          stage: 'validation',
          message: clarificationMsg,
          error: clarificationMsg,
          pipelineTrace
        });
      }

      // Stage A validated successfully
      pipelineTrace.push({
        stage: 'validation',
        status: 'ok',
        message: 'Identifier validated successfully',
        detail: {
          candidate: primaryCandidate,
          allCandidates: candidates
        }
      });

      // -------------------------------------------------------------
      // STAGE B — Grounding Search (DB)
      // -------------------------------------------------------------
      console.log('--- Executing Stage B (Grounding Search) ---');
      const candidateValue = primaryCandidate?.token || question;
      const isPartial = primaryCandidate?.classification === 'partial' || issue === 'partial';

      if (isPartial) {
        // Run prefix/wildcard query_string search on guessed field, size 10
        const guessedField = primaryCandidate?.field || primaryCandidate?.closestField;
        const partialQuery = {
          query: {
            query_string: {
              query: guessedField ? `${guessedField}:*${candidateValue}*` : `*${candidateValue}*`,
              analyze_wildcard: true
            }
          },
          size: 10
        };

        let esResult;
        try {
          esResult = await executeEsSearchWithRetry({
            index: ES_INDEX,
            ...partialQuery
          });
        } catch (dbErr) {
          pipelineTrace.push({
            stage: 'grounding',
            status: 'failed',
            message: `Grounding search error: ${dbErr.message}`,
            detail: { error: dbErr.message }
          });
          return res.status(400).json({
            success: false,
            error: `Database search failed: ${dbErr.message}`,
            pipelineTrace
          });
        }

        const hits = esResult.hits?.hits || [];
        if (hits.length === 0) {
          pipelineTrace.push({
            stage: 'grounding',
            status: 'failed',
            message: `No records match that partial value "${candidateValue}"`,
            detail: { candidate: candidateValue, field: guessedField }
          });
          return res.status(400).json({
            success: false,
            error: `No records match that partial value "${candidateValue}"`,
            pipelineTrace
          });
        }

        // Return matching rows as needs_clarification
        const summarizedHits = hits.map(h => summarizeHit(h, guessedField, candidateValue));
        pipelineTrace.push({
          stage: 'grounding',
          status: 'needs_clarification',
          message: `Found ${hits.length} matching records for partial value "${candidateValue}". Please select one.`,
          detail: { options: summarizedHits }
        });
        return res.json({
          success: false,
          needsClarification: true,
          stage: 'grounding',
          message: `Found ${hits.length} matching records for partial value "${candidateValue}". Please select one:`,
          options: summarizedHits,
          pipelineTrace
        });

      } else {
        // Run query_string / multi_match search, size 5 against index
        const validMatchQuery = {
          query: {
            query_string: {
              query: `"${candidateValue}"`
            }
          },
          size: 5
        };

        let esResult;
        try {
          esResult = await executeEsSearchWithRetry({
            index: ES_INDEX,
            ...validMatchQuery
          });
        } catch (dbErr) {
          pipelineTrace.push({
            stage: 'grounding',
            status: 'failed',
            message: `Grounding search error: ${dbErr.message}`,
            detail: { error: dbErr.message }
          });
          return res.status(400).json({
            success: false,
            error: `Database search failed: ${dbErr.message}`,
            pipelineTrace
          });
        }

        const hits = esResult.hits?.hits || [];
        if (hits.length === 0) {
          pipelineTrace.push({
            stage: 'grounding',
            status: 'failed',
            message: `No record found for ${candidateValue}`,
            detail: { candidate: candidateValue }
          });
          return res.status(400).json({
            success: false,
            error: `No record found for ${candidateValue}`,
            pipelineTrace
          });
        }

        // Check distinct correlation IDs across hits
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
          const summarizedHits = hits.slice(0, 5).map(h => summarizeHit(h, primaryCandidate?.field, candidateValue));
          pipelineTrace.push({
            stage: 'grounding',
            status: 'needs_clarification',
            message: `Multiple records found for "${candidateValue}" with different correlation IDs.`,
            detail: { options: summarizedHits }
          });
          return res.json({
            success: false,
            needsClarification: true,
            stage: 'grounding',
            message: `Multiple records found for "${candidateValue}" with different correlation IDs. Please select one:`,
            options: summarizedHits,
            pipelineTrace
          });
        }

        resolvedCorrId = Array.from(correlationIdMap.keys())[0] || hits[0]._source?.CorrelationId || hits[0]._source?.correlationID;
        if (!resolvedCorrId) {
          pipelineTrace.push({
            stage: 'grounding',
            status: 'failed',
            message: `No correlation ID found in the matched record for ${candidateValue}`,
            detail: { candidate: candidateValue }
          });
          return res.status(400).json({
            success: false,
            error: `No correlation ID found in the matched record for ${candidateValue}`,
            pipelineTrace
          });
        }

        pipelineTrace.push({
          stage: 'grounding',
          status: 'ok',
          message: `Resolved Correlation ID: ${resolvedCorrId}`,
          detail: { correlationId: resolvedCorrId, candidate: candidateValue }
        });
      }
    }

    // -------------------------------------------------------------
    // STAGE C — Correlation-scoped Query (Step 2 logic)
    // -------------------------------------------------------------
    console.log('--- Executing Stage C (Correlation-scoped Query) ---');
    const step2UserPrompt = `Original Question: ${question}\nResolved CorrelationID: ${resolvedCorrId}`;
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

      pipelineTrace.push({
        stage: 'correlation_query',
        status: 'ok',
        message: 'Correlation-scoped query executed successfully',
        detail: {
          query: step2Result.esQuery,
          totalHits,
          took: step2Result.esResult?.took
        }
      });
    } catch (corrErr) {
      console.error('Stage C correlation query error:', corrErr);
      const translatedMsg = await translateErrorForUser(
        corrErr.message || corrErr,
        corrErr.failedQuery || step2UserPrompt
      );

      pipelineTrace.push({
        stage: 'correlation_query',
        status: 'failed',
        message: translatedMsg,
        detail: {
          rawError: corrErr.message,
          failedQuery: corrErr.failedQuery
        }
      });

      const status = corrErr.statusCode || 400;
      return res.status(status).json({
        success: false,
        error: translatedMsg,
        rawError: corrErr.message,
        ...(corrErr.rawResponse && { rawResponse: corrErr.rawResponse }),
        ...(corrErr.failedQuery && { failedQuery: corrErr.failedQuery }),
        pipelineTrace
      });
    }

    // -------------------------------------------------------------
    // STAGE D — Summarization
    // -------------------------------------------------------------
    console.log('--- Executing Stage D (Summarization) ---');
    const esResponse = (step2Result.esResult.aggregations && Object.keys(step2Result.esResult.aggregations).length > 0)
      ? step2Result.esResult.aggregations
      : step2Result.esResult.hits;

    let summary = null;
    try {
      summary = await summarizeResults(question, esResponse);
      if (summary) {
        pipelineTrace.push({
          stage: 'summarization',
          status: 'ok',
          message: 'Results summarized successfully',
          detail: { summary }
        });
      } else {
        pipelineTrace.push({
          stage: 'summarization',
          status: 'failed',
          message: 'Summarization returned empty response',
          detail: {}
        });
      }
    } catch (sumErr) {
      console.error('Stage D summarization error:', sumErr);
      pipelineTrace.push({
        stage: 'summarization',
        status: 'failed',
        message: `Summarization failed: ${sumErr.message}`,
        detail: { error: sumErr.message }
      });
    }

    return res.json({
      success: true,
      query: step2Result.esQuery,
      results: step2Result.esResult,
      ...(summary && { summary }),
      ...(step2Result.note && { note: step2Result.note }),
      pipelineTrace
    });

  } catch (error) {
    console.error('Query flow unhandled error:', error);
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      error: error.message,
      ...(error.rawResponse && { rawResponse: error.rawResponse }),
      ...(error.failedQuery && { failedQuery: error.failedQuery }),
      pipelineTrace
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
