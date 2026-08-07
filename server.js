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

Rules:
- Output ONLY the JSON query body.
- Do NOT output markdown.
- Do NOT output explanations.
- Do NOT wrap the JSON in backticks.
- The output must be valid JSON that can be passed directly as the request body to the Elasticsearch Search API.

Index mapping:

- MessageGuid (text with keyword subfield)
- CorrelationId (text with keyword subfield)
- LogStart (date)
- LogEnd (date)
- Sender (text with keyword subfield)
- Receiver (text with keyword subfield)
- IntegrationFlowName (text with keyword subfield)
- Status (text with keyword subfield)
- LogLevel (text with keyword subfield)
- IntegrationArtifact.PackageName (text with keyword subfield)
- IntegrationArtifact.Name (text with keyword subfield)

Rules for query generation:

1. Use bool/filter whenever possible.
2. Use term queries for exact matches.
3. Use match queries only when the user is searching free text.
4. Use range queries for date filters.
5. Use aggregations whenever the user asks for:
   - count
   - group by
   - top
   - distribution
   - frequency
   - statistics
6. Unless the user explicitly specifies a different time range, always filter:
{
  "range": {
    "LogStart": {
      "gte": "now-30d",
      "lte": "now"
    }
  }
}
7. All string fields are mapped as text with a keyword subfield.
   Therefore:
   - For aggregations ALWAYS use the .keyword field.
   - For sorting ALWAYS use the .keyword field.
   - For exact term filters ALWAYS use the .keyword field.
   - Never aggregate, sort, or use term queries directly on the text field.

Examples:
- MessageGuid.keyword
- CorrelationId.keyword
- Sender.keyword
- Receiver.keyword
- IntegrationFlowName.keyword
- Status.keyword
- LogLevel.keyword
- IntegrationArtifact.PackageName.keyword
- IntegrationArtifact.Name.keyword

8. Never use:
{
  "terms": {
    "field": "MessageGuid"
  }
}

Instead use:
{
  "terms": {
    "field": "MessageGuid.keyword"
  }
}

9. Never use .keyword on LogStart or LogEnd because they are date fields.

10. If the user asks for logs, return matching documents.

11. If the user asks for counts, summaries, trends, grouping, or top values, include the appropriate aggregations.

Return only the Elasticsearch Query DSL JSON.`;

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

app.post('/query', async (req, res) => {
  const { question } = req.body;
  if (!question || typeof question !== 'string') {
    return res.status(400).json({ success: false, error: 'Question is required' });
  }

  let attempt = 1;
  let currentPrompt = question;
  let esQuery = null;
  let responseText = "";
  let lastError = null;

  const ES_INDEX = process.env.ES_INDEX || 'logs-*';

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
            { role: "system", content: SYSTEM_PROMPT },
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
        currentPrompt = `${question}\n\nYour previous response failed to parse as JSON. Error: ${parseErr.message}. Please output ONLY valid JSON without markdown formatting, backticks, or explanation.`;
        continue;
      } else {
        return res.status(400).json({
          success: false,
          error: `Failed to parse Groq response as JSON on second attempt: ${parseErr.message}`,
          rawResponse: responseText
        });
      }
    }

    try {
      console.log(`Executing ES query on index '${ES_INDEX}'...`);
      console.log(`Query DSL:`, JSON.stringify(esQuery, null, 2));

      let esResult = await esClient.search({
        index: ES_INDEX,
        ...esQuery
      });

      let note = undefined;
      const totalHits = esResult.hits?.total?.value !== undefined 
        ? esResult.hits.total.value 
        : (esResult.hits?.total || 0);

      if (totalHits === 0 && hasLogStartRelativeRange(esQuery)) {
        console.log("No hits found with relative LogStart range. Widening range to last 30 days and retrying once...");
        widenLogStartRange(esQuery);
        note = "No results in requested range, showing last 30 days instead";

        console.log(`Re-executing query DSL:`, JSON.stringify(esQuery, null, 2));
        esResult = await esClient.search({
          index: ES_INDEX,
          ...esQuery
        });
      }

      console.log('ES Search Success');
      return res.json({
        success: true,
        query: esQuery,
        results: esResult,
        ...(note && { note })
      });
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
        currentPrompt = `${question}\n\nYour previous Elasticsearch query:\n${JSON.stringify(esQuery, null, 2)}\n\nfailed with error:\n${errorDescription}\n\nPlease fix the query, ensuring all field names and query structure are valid, and output ONLY valid Elasticsearch Query DSL JSON.`;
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

  return res.status(400).json({
    success: false,
    error: `Elasticsearch query execution failed after retry. Error: ${finalErrorDescription}`,
    failedQuery: esQuery
  });
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
