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
function cleanMarkdown(text) {
  let cleanText = text.trim();
  // Strip starting ```json or ```
  if (cleanText.startsWith('```json')) {
    cleanText = cleanText.substring(7);
  } else if (cleanText.startsWith('```')) {
    cleanText = cleanText.substring(3);
  }
  // Strip ending ```
  if (cleanText.endsWith('```')) {
    cleanText = cleanText.substring(0, cleanText.length - 3);
  }
  return cleanText.trim();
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
        model: "openai/gpt-oss-20b",
        messages: [
          {
            role: "system",
            content: "You are a helpful assistant. Given a user's question and the raw Elasticsearch JSON results, answer the question in one or two plain, direct sentences. No JSON, no markdown, no field names, just a natural language answer a non-technical person would understand. If results are empty, say no matching data was found."
          },
          {
            role: "user",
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

const STEP1_SYSTEM_PROMPT = `You are an Elasticsearch Query DSL generator.

Your task is to identify if the user's question mentions any specific identifying value. This could be:
- a material code
- a sales_order number
- a transaction_id
- an external_id
- a msgGUID
- a production_id
- or any other specific value (not a fixed field name, you must infer which value from the question looks like an identifier).

If the question does not mention any specific identifying value (e.g. it is a general aggregation question like "how many failed today"), output exactly:
{ "skip": true }

If you find a specific identifying value, output a simple Elasticsearch query_string or multi_match query to find documents containing that value across all fields. Set size to 1.
Example:
{
  "query": {
    "query_string": {
      "query": "\\"VALUE\\""
    }
  },
  "size": 1
}

Rules:
- Output ONLY the JSON query.
- Do NOT output markdown or backticks.
- Do NOT output explanations.`;

const STEP2_SYSTEM_PROMPT = SYSTEM_PROMPT + `

Step 2 Specific Instructions:
- You must build an Elasticsearch query filtering CorrelationId.keyword (or correlationID.keyword) to the resolved Correlation ID.
- Narrow the query by log_type.keyword and message content based on the question intent if applicable.
- If the question is about status/lifecycle, sort the results by Timestamp ascending (timestamp.keyword is invalid, sort by Timestamp field directly).`;

async function executeStepWithRetry(userPrompt, systemPrompt, indexName, allowWiden = false) {
  let attempt = 1;
  let currentPrompt = userPrompt;
  let esQuery = null;
  let responseText = "";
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
          model: "openai/gpt-oss-20b",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: currentPrompt }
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
        console.log("No hits found with relative LogStart range. Widening range to last 30 days and retrying once...");
        widenLogStartRange(esQuery);
        note = "No results in requested range, showing last 30 days instead";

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

app.post('/query', async (req, res) => {
  const { question } = req.body;
  if (!question || typeof question !== 'string') {
    return res.status(400).json({ success: false, error: 'Question is required' });
  }

  const ES_INDEX = process.env.ES_INDEX || 'syngenta-message-logs';

  try {
    // Step 1: resolve correlationID
    console.log("--- Executing Step 1 (Resolve correlationID) ---");
    const step1Result = await executeStepWithRetry(
      question,
      STEP1_SYSTEM_PROMPT,
      ES_INDEX,
      false
    );

    if (step1Result.skipped) {
      console.log("Step 1 skipped. Executing single-step logic directly...");
      const directResult = await executeStepWithRetry(
        question,
        SYSTEM_PROMPT,
        ES_INDEX,
        true
      );

      const esResponse = (directResult.esResult.aggregations && Object.keys(directResult.esResult.aggregations).length > 0)
        ? directResult.esResult.aggregations
        : directResult.esResult.hits;

      const summary = await summarizeResults(question, esResponse) || undefined;

      return res.json({
        success: true,
        query: directResult.esQuery,
        results: directResult.esResult,
        ...(summary && { summary }),
        ...(directResult.note && { note: directResult.note })
      });
    }

    // Process Step 1 Hit
    const hit = step1Result.esResult.hits?.hits?.[0];
    if (!hit) {
      return res.status(400).json({
        success: false,
        error: "No matching record found for the value mentioned in your question"
      });
    }

    const source = hit._source || {};
    const correlationId = source.CorrelationId || source.correlationId || source.CorrelationID || source.correlationID;
    if (!correlationId) {
      return res.status(400).json({
        success: false,
        error: "No matching record found for the value mentioned in your question"
      });
    }

    console.log(`Resolved correlationId: ${correlationId}`);

    // Step 2: fetch full context using correlationID
    console.log("--- Executing Step 2 (Fetch full context using correlationID) ---");
    const step2UserPrompt = `Original Question: ${question}\nResolved CorrelationID: ${correlationId}`;
    
    const step2Result = await executeStepWithRetry(
      step2UserPrompt,
      STEP2_SYSTEM_PROMPT,
      ES_INDEX,
      true
    );

    const esResponse = (step2Result.esResult.aggregations && Object.keys(step2Result.esResult.aggregations).length > 0)
      ? step2Result.esResult.aggregations
      : step2Result.esResult.hits;

    const summary = await summarizeResults(question, esResponse) || undefined;

    return res.json({
      success: true,
      query: step2Result.esQuery,
      results: step2Result.esResult,
      ...(summary && { summary }),
      ...(step2Result.note && { note: step2Result.note })
    });

  } catch (error) {
    console.error("Query flow error:", error);
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      error: error.message,
      ...(error.rawResponse && { rawResponse: error.rawResponse }),
      ...(error.failedQuery && { failedQuery: error.failedQuery })
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
