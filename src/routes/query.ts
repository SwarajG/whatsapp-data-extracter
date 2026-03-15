import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { runQuery } from '../pipeline/queryPipeline';

export const router = Router();

const QueryRequestSchema = z.object({
  query: z.string().min(3).max(1000),
  topK: z.number().int().min(1).max(50).optional(),
  filterProject: z.string().optional(),
  filterSender: z.string().optional(),
  dateFrom: z.string().optional(), // ISO date string
  dateTo: z.string().optional(),
});

router.post('/query', async (req: Request, res: Response) => {
  const parsed = QueryRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid request',
      details: parsed.error.issues,
    });
    return;
  }

  const { query, topK, filterProject, filterSender, dateFrom, dateTo } = parsed.data;

  try {
    const answer = await runQuery(query, {
      topK,
      filterProject,
      filterSender,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
    });

    res.json(answer);
  } catch (err) {
    console.error('[Query route] Error:', err);
    res.status(500).json({
      error: 'Query failed',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
