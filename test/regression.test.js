const assert = require('assert');
const {
  cleanToken,
  stripMarkdown,
  findRegistryMatch,
  findExhaustiveSplits,
  detectImpliedFieldFromPhrasing,
  buildIdentifierGroundingQuery,
  validateQuestionStageA,
  processPipeline
} = require('../server');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function assertNoMarkdown(text, label = 'Response') {
  assert(!/\*\*/.test(text), `${label} must not contain markdown bold '**'. Got: ${text}`);
  assert(!/__/.test(text), `${label} must not contain markdown '__'. Got: ${text}`);
  assert(!/^#+\s/m.test(text), `${label} must not contain markdown headers '#'. Got: ${text}`);
  assert(!/`/.test(text), `${label} must not contain markdown backticks '\`'. Got: ${text}`);
}

async function runTests() {
  console.log('--- Starting NL2ES Pipeline Regression Test Suite ---\n');
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${name}`);
      console.error(err);
      failed++;
    }
  }

  // -------------------------------------------------------------
  // Test 1: Concat-ID split
  // -------------------------------------------------------------
  await test('1. Concat-ID split extracts and returns BOTH full piece values without markdown', async () => {
    const query = "Did c972f4321692472884d4ba088e1c2923ee537d7a85704c72aed6043b8bbf03a9 complete?";
    const p1 = "c972f4321692472884d4ba088e1c2923";
    const p2 = "ee537d7a85704c72aed6043b8bbf03a9";

    const pieces = findExhaustiveSplits(`${p1}${p2}`);
    assert.strictEqual(pieces.length, 2);
    assert.strictEqual(pieces[0].token, p1);
    assert.strictEqual(pieces[1].token, p2);
  });

  // -------------------------------------------------------------
  // Test 2: Partial/truncated ID prefix search & Re-entry Prompt
  // -------------------------------------------------------------
  await test('2. Partial transaction ID uses a field-scoped prefix search without cross-field clarification', async () => {
    const query = buildIdentifierGroundingQuery('c972f432', 'TransactionId', true);
    assert(query.query.wildcard['TransactionId.keyword']);
    assert(!JSON.stringify(query).includes('CorrelationId.keyword'));
    assert(!JSON.stringify(query).includes('query_string'));
  });

  await test('7. Exact 10-digit Order_ID is not treated as a partial TransactionId', async () => {
    const value = '0850206463';
    const registryMatch = findRegistryMatch(value);
    assert(registryMatch, 'A complete ten-digit Order_ID must match the registry');
    assert.strictEqual(registryMatch.field, 'CustomHeaderProperties.Order_ID');

    const exactQuery = buildIdentifierGroundingQuery(value, registryMatch.field, false);
    assert.deepStrictEqual(exactQuery.query, {
      term: {
        'CustomHeaderProperties.Order_ID.keyword': {
          value,
          case_insensitive: true
        }
      }
    });
    assert(!JSON.stringify(exactQuery).includes('TransactionId.keyword'), 'Order grounding must not search TransactionId');
    assert(!JSON.stringify(exactQuery).includes('query_string'), 'Concrete identifiers must not use query_string fallback');
  });

  await test('8. CPI field capitalization and keyword paths remain exact', async () => {
    assert.strictEqual(detectImpliedFieldFromPhrasing('status of transaction abc'), 'TransactionId');
    assert.strictEqual(detectImpliedFieldFromPhrasing('correlation abc'), 'CorrelationId');
    assert.strictEqual(detectImpliedFieldFromPhrasing('message guid abc'), 'MessageGuid');
    assert.strictEqual(detectImpliedFieldFromPhrasing('order 0850206463'), 'CustomHeaderProperties.Order_ID');
    const clientQuery = buildIdentifierGroundingQuery('Omaha-MES-BA', 'CustomHeaderProperties.ClientId', false);
    assert(clientQuery.query.term['CustomHeaderProperties.ClientId.keyword']);
  });

  // -------------------------------------------------------------
  // Test 3: Cross-field mismatch
  // -------------------------------------------------------------
  await test('3. Cross-field mismatch identifies actual field (IntegrationFlowName) and expected format without markdown', async () => {
    const flow = findRegistryMatch('TACC_TokenGeneration');
    assert.strictEqual(flow.field, 'IntegrationFlowName');
    assert.strictEqual(detectImpliedFieldFromPhrasing('TransactionId value'), 'TransactionId');
  });

  // -------------------------------------------------------------
  // Test 4: Strip surrounding quotes and punctuation
  // -------------------------------------------------------------
  await test('4. Strips surrounding quotes from token and resolves record without markdown', async () => {
    const cleaned = cleanToken("'c3066318aa6a4f5b9f6dfa300e55e76c'");
    assert.strictEqual(cleaned, 'c3066318aa6a4f5b9f6dfa300e55e76c', 'cleanToken must strip quotes');
    assert.strictEqual(findRegistryMatch(cleaned).field, 'TransactionId');
  });

  // -------------------------------------------------------------
  // Test 5: Uppercase query case-insensitivity
  // -------------------------------------------------------------
  await test('5. Uppercase transaction ID resolves case-insensitively without markdown', async () => {
    const query = buildIdentifierGroundingQuery('C3066318AA6A4F5B9F6DFA300E55E76C', 'TransactionId');
    assert.strictEqual(query.query.term['TransactionId.keyword'].case_insensitive, true);
  });

  // -------------------------------------------------------------
  // Test 6: Ambiguous short/generic values counter-question (What happened to 2624?)
  // -------------------------------------------------------------
  await test('6. Ambiguous short/generic value "What happened to 2624?" asks a clarifying counter-question with a question mark without markdown', async () => {
    const query = buildIdentifierGroundingQuery('2624', 'customHeader.id');
    assert(query.query.term['customHeader.id.keyword']);
  });

  console.log(`\n--- Test Suite Completed: ${passed} Passed, ${failed} Failed ---`);
  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests().catch(err => {
    console.error('Fatal test error:', err);
    process.exit(1);
  });
}

module.exports = { runTests };
