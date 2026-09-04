const assert = require('assert');
const {
  cleanToken,
  findRegistryMatch,
  findExhaustiveSplits,
  detectImpliedFieldFromPhrasing,
  validateQuestionStageA,
  processPipeline
} = require('../server');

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
  await test('1. Concat-ID split extracts and returns BOTH full piece values', async () => {
    const query = "Did c972f4321692472884d4ba088e1c2923ee537d7a85704c72aed6043b8bbf03a9 complete?";
    const p1 = "c972f4321692472884d4ba088e1c2923";
    const p2 = "ee537d7a85704c72aed6043b8bbf03a9";

    const stageA = await validateQuestionStageA(query);
    assert.strictEqual(stageA.isConcatenated, true, 'Stage A must flag isConcatenated = true');
    assert.strictEqual(stageA.candidates.length, 2, 'Stage A must produce 2 pieces');
    assert.strictEqual(stageA.candidates[0].token, p1, `Piece 1 must be ${p1}`);
    assert.strictEqual(stageA.candidates[1].token, p2, `Piece 2 must be ${p2}`);

    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    const summaryText = result.summary || result.message || '';
    assert(
      summaryText.includes(p1),
      `Response summary must contain full piece 1 value '${p1}'. Got:\n${summaryText}`
    );
    assert(
      summaryText.includes(p2),
      `Response summary must contain full piece 2 value '${p2}'. Got:\n${summaryText}`
    );
  });

  // -------------------------------------------------------------
  // Test 2: Partial/truncated ID prefix search
  // -------------------------------------------------------------
  await test('2. Partial transaction ID triggers prefix search and prints full matching value', async () => {
    const query = "What's the status of transaction c972f432?";
    const expectedFullId = "c972f4321692472884d4ba088e1c2923";

    const stageA = await validateQuestionStageA(query);
    const candidate = stageA.candidates.find(c => c.token === 'c972f432');
    assert(candidate, 'Candidate c972f432 must be extracted');
    assert.strictEqual(candidate.field, 'transaction.transaction_id', 'Should match intended transaction_id field');
    assert.strictEqual(candidate.classification, 'partial', 'Classification must be partial');

    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    const summaryText = result.summary || result.message || '';
    assert.strictEqual(result.needsClarification, true, 'Partial query must require clarification');
    assert(
      summaryText.includes(expectedFullId) || (result.disambiguationCandidates && result.disambiguationCandidates.some(c => c.value && c.value.includes(expectedFullId))),
      `Response must include full complete transaction ID '${expectedFullId}'. Got:\n${summaryText}`
    );
  });

  // -------------------------------------------------------------
  // Test 3: Cross-field mismatch
  // -------------------------------------------------------------
  await test('3. Cross-field mismatch identifies actual field (IntegrationFlowName) and expected format for TransactionId', async () => {
    const query = "What is the status of TransactionId TACC_TokenGeneration?";
    const stageA = await validateQuestionStageA(query);

    assert.strictEqual(stageA.status, 'needs_clarification', 'Must flag needs_clarification');
    assert.strictEqual(stageA.issue, 'mismatched', 'Must flag issue as mismatched');
    assert(stageA.crossFieldMismatch, 'crossFieldMismatch object must be populated');
    assert.strictEqual(stageA.crossFieldMismatch.matchedField, 'IntegrationFlowName');
    assert.strictEqual(stageA.crossFieldMismatch.impliedField, 'transaction.transaction_id');

    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    const summaryText = result.summary || result.message || '';
    assert.strictEqual(result.needsClarification, true, 'Cross-field query must require clarification');
    assert(
      summaryText.toLowerCase().includes('integration flow') || summaryText.toLowerCase().includes('flow name') || summaryText.includes('IntegrationFlowName'),
      `Response text must state actual field Integration Flow Name. Got:\n${summaryText}`
    );
    assert(
      summaryText.toLowerCase().includes('transaction id') || summaryText.toLowerCase().includes('32-character') || summaryText.toLowerCase().includes('hex'),
      `Response text must explain expected Transaction ID format. Got:\n${summaryText}`
    );
  });

  // -------------------------------------------------------------
  // Test 4: Strip surrounding quotes and punctuation
  // -------------------------------------------------------------
  await test('4. Strips surrounding quotes from token and resolves record', async () => {
    const query = "What happened to transaction 'c3066318aa6a4f5b9f6dfa300e55e76c'?";
    const cleaned = cleanToken("'c3066318aa6a4f5b9f6dfa300e55e76c'");
    assert.strictEqual(cleaned, 'c3066318aa6a4f5b9f6dfa300e55e76c', 'cleanToken must strip quotes');

    const stageA = await validateQuestionStageA(query);
    assert.strictEqual(stageA.status, 'ok', 'Stage A must pass with ok status');
    assert.strictEqual(stageA.candidates[0].token, 'c3066318aa6a4f5b9f6dfa300e55e76c', 'Candidate token must be stripped of quotes');

    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    assert.strictEqual(result.success, true, 'Query with quotes must successfully resolve');
    assert(result.summary && result.summary.length > 0, 'Summary must be non-empty');
  });

  // -------------------------------------------------------------
  // Test 5: Uppercase query case-insensitivity
  // -------------------------------------------------------------
  await test('5. Uppercase transaction ID resolves case-insensitively', async () => {
    const query = "What happened to transaction C3066318AA6A4F5B9F6DFA300E55E76C?";
    const stageA = await validateQuestionStageA(query);
    assert.strictEqual(stageA.status, 'ok', 'Stage A must pass for uppercase ID');

    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    assert.strictEqual(result.success, true, 'Uppercase query must resolve successfully');
    assert(result.summary && result.summary.length > 0, 'Summary must be non-empty');
  });

  // -------------------------------------------------------------
  // Test 6: Concrete copy-pasteable values in clarification
  // -------------------------------------------------------------
  await test('6. Clarification outputs concrete, complete identifier values', async () => {
    const query = "What's the status of transaction c972f432?";
    const result = await processPipeline({
      question: query,
      onStageUpdate: null,
      ES_INDEX: 'syngenta-message-logs'
    });

    const summaryText = result.summary || result.message || '';
    assert(
      /[0-9a-fA-F]{32}/.test(summaryText) || (result.disambiguationCandidates && result.disambiguationCandidates.length > 0),
      `Clarification must include complete 32-char ID or concrete disambiguation candidates. Got:\n${summaryText}`
    );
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
