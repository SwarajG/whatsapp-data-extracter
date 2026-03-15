import { Router, Request, Response } from 'express';
import { getChatList } from '../indexer/qdrantClient';

export const router = Router();

/**
 * GET /chats
 * Returns a list of all ingested chats, derived from Qdrant payload data.
 * No separate persistence needed.
 */
router.get('/chats', async (_req: Request, res: Response) => {
  try {
    const chats = await getChatList();
    res.json({ chats });
  } catch (err) {
    console.error('[Chats route] Error:', err);
    res.status(500).json({ error: 'Failed to retrieve chat list' });
  }
});
