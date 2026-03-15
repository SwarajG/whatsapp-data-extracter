import { RetrievedChunk } from '../retriever/hybridRetriever';
import { PAYLOAD_FIELDS } from '../indexer/schema';

const MAX_CONTEXT_CHARS = 20000;

const DOMAIN_GLOSSARY = `DOMAIN GLOSSARY (for reference):
BOP = Balance of Plant (non-boiler/non-turbine civil and auxiliary systems in a power plant)
L1 = Lowest Bidder (tender winner in Indian govt procurement)
L2 = Second-lowest bidder
Cr = Crore (Indian monetary unit; 1 Cr = 10 million INR)
PQ / PQ Criteria = Pre-Qualification criteria
BG = Bank Guarantee
EPC = Engineering, Procurement & Construction
STPP = Super Thermal Power Project
USC = Ultra Super Critical (advanced boiler technology)
NTPC = National Thermal Power Corporation (India's largest power utility)
BHEL = Bharat Heavy Electricals Limited (Indian PSU)
DVC = Damodar Valley Corporation
SCCL = Singareni Collieries Company Limited
GSECL = Gujarat State Electricity Corporation Limited
TCE = Tata Consulting Engineers
NIT = Notice Inviting Tender
---`;

/**
 * Assembles retrieved chunks into a coherent LLM context string.
 *
 * Steps:
 * 1. Deduplicate chunks with >50% overlapping message IDs
 * 2. Sort chronologically
 * 3. Prepend domain glossary
 * 4. Cap at MAX_CONTEXT_CHARS (drop lowest-ranked chunks first)
 */
export function assembleContext(chunks: RetrievedChunk[]): string {
  // Step 1: Deduplicate
  const deduped = deduplicateChunks(chunks);

  // Step 2: Sort chronologically
  deduped.sort((a, b) => {
    const tsA = a.payload[PAYLOAD_FIELDS.startTs] as number ?? 0;
    const tsB = b.payload[PAYLOAD_FIELDS.startTs] as number ?? 0;
    return tsA - tsB;
  });

  // Step 3: Build chunk sections (drop from lowest rank first if over limit)
  // We already sorted chronologically, so re-sort by rank for budget trimming
  const byRank = [...deduped].sort((a, b) => a.rank - b.rank);
  const selectedChunks: RetrievedChunk[] = [];
  let totalChars = DOMAIN_GLOSSARY.length + 200; // budget for glossary + separators

  for (const chunk of byRank) {
    const text = chunk.payload[PAYLOAD_FIELDS.text] as string ?? '';
    if (totalChars + text.length + 50 > MAX_CONTEXT_CHARS) break;
    selectedChunks.push(chunk);
    totalChars += text.length + 50;
  }

  // Re-sort selected chunks chronologically for LLM readability
  selectedChunks.sort((a, b) => {
    const tsA = a.payload[PAYLOAD_FIELDS.startTs] as number ?? 0;
    const tsB = b.payload[PAYLOAD_FIELDS.startTs] as number ?? 0;
    return tsA - tsB;
  });

  // Step 4: Assemble
  const sections = selectedChunks.map((chunk, i) => {
    const start = chunk.payload[PAYLOAD_FIELDS.startTimestamp] as string ?? '';
    const end = chunk.payload[PAYLOAD_FIELDS.endTimestamp] as string ?? '';
    const text = chunk.payload[PAYLOAD_FIELDS.text] as string ?? '';
    return `--- Excerpt ${i + 1} [${formatDate(start)} → ${formatDate(end)}] ---\n${text}`;
  });

  return DOMAIN_GLOSSARY + '\n\n' + sections.join('\n\n');
}

/**
 * Removes chunks that share more than 50% of their text with a higher-ranked chunk.
 * Uses a simple character-level overlap heuristic.
 */
function deduplicateChunks(chunks: RetrievedChunk[]): RetrievedChunk[] {
  const result: RetrievedChunk[] = [];
  const seenTexts: string[] = [];

  for (const chunk of chunks) {
    const text = (chunk.payload[PAYLOAD_FIELDS.text] as string ?? '').toLowerCase();
    const isDuplicate = seenTexts.some((seen) => overlapRatio(text, seen) > 0.5);
    if (!isDuplicate) {
      result.push(chunk);
      seenTexts.push(text);
    }
  }

  return result;
}

/**
 * Estimates the character-level overlap ratio between two strings.
 * Uses the shorter string as the reference (ratio = overlap / shorter.length).
 */
function overlapRatio(a: string, b: string): number {
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  if (shorter.length === 0) return 0;

  // Sample every 10th character for efficiency
  let matches = 0;
  const step = Math.max(1, Math.floor(shorter.length / 100));
  let checks = 0;

  for (let i = 0; i < shorter.length; i += step) {
    const chunk = shorter.slice(i, i + 20);
    if (longer.includes(chunk)) matches++;
    checks++;
  }

  return checks === 0 ? 0 : matches / checks;
}

function formatDate(isoStr: string): string {
  if (!isoStr) return 'unknown';
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return isoStr;
  }
}
