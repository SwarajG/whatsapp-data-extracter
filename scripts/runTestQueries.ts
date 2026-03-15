/**
 * CLI script to run the 5 canonical test queries and print results.
 * Usage: npx ts-node scripts/runTestQueries.ts
 *
 * Requires that data has already been ingested via ingestChat.ts.
 */

import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';

const QUERIES = [
  {
    id: 'Q1',
    query: 'What is the current status and key details of the NTPC Nabinagar BOP tender?',
  },
  {
    id: 'Q2',
    query: 'Who won the GSECL Ukai and DVC Raghunathpur BOP tenders and at what values?',
  },
  {
    id: 'Q3',
    query: 'What are the common PQ (pre-qualification) criteria across NTPC BOP tenders?',
  },
  {
    id: 'Q4',
    query:
      'Summarize all BOP tenders KCPL has bid on or considered, with their current status',
  },
  {
    id: 'Q5',
    query:
      "What is the role of TCE (Tata Consulting Engineers) in KCPL's BOP bid strategy?",
  },
];

async function main() {
  const { buildBM25Index } = await import('../src/retriever/bm25Index');
  const { runQuery } = await import('../src/pipeline/queryPipeline');

  console.log('Building BM25 index from Qdrant...');
  await buildBM25Index();

  const results: object[] = [];

  for (const { id, query } of QUERIES) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`Running ${id}: ${query}`);
    console.log('='.repeat(60));

    const answer = await runQuery(query);

    console.log(`\nSUMMARY (${answer.confidence}):`);
    console.log(answer.summary);

    if (answer.tenders.length > 0) {
      console.log(`\nTENDERS (${answer.tenders.length}):`);
      for (const t of answer.tenders) {
        console.log(`  - ${t.projectName}: ${t.status} | ${t.estimatedValue ?? 'value unknown'}`);
      }
    }

    if (answer.timeline.length > 0) {
      console.log(`\nTIMELINE (${answer.timeline.length} events):`);
      for (const e of answer.timeline.slice(0, 5)) {
        console.log(`  [${e.date}] ${e.event}`);
      }
    }

    if (answer.gaps.length > 0) {
      console.log('\nGAPS:');
      for (const g of answer.gaps) {
        console.log(`  - ${g}`);
      }
    }

    results.push({ id, query, answer });
  }

  // Save full results to file
  const outPath = path.resolve('data', 'processed', `test_results_${Date.now()}.json`);
  const outDir = path.dirname(outPath);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(`\n\nFull results saved to: ${outPath}`);
}

main().catch((err) => {
  console.error('Test queries failed:', err);
  process.exit(1);
});
