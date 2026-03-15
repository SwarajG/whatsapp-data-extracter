/**
 * CLI script to ingest a WhatsApp .txt export.
 * Usage: npx ts-node scripts/ingestChat.ts <path-to-chat.txt>
 */

import * as path from 'path';
import * as fs from 'fs';
// Load .env before config
import 'dotenv/config';

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: npx ts-node scripts/ingestChat.ts <path-to-chat.txt>');
    process.exit(1);
  }

  const filepath = path.resolve(args[0]);
  if (!fs.existsSync(filepath)) {
    console.error(`File not found: ${filepath}`);
    process.exit(1);
  }

  if (!filepath.endsWith('.txt')) {
    console.error('File must be a .txt WhatsApp export');
    process.exit(1);
  }

  // Dynamic import after env is loaded
  const { createCollection } = await import('../src/indexer/qdrantClient');
  const { runIngest } = await import('../src/pipeline/ingestPipeline');

  console.log(`Ingesting: ${filepath}`);

  await createCollection();
  const result = await runIngest(filepath);

  console.log('\nIngest Result:');
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error('Ingest failed:', err);
  process.exit(1);
});
