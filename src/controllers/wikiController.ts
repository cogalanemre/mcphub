import { Request, Response } from 'express';
import { loadWikiRawConfig } from '../services/wikiRaw/config.js';
import fs from 'fs';
import path from 'path';
import {
  WikiPathError,
  listWikiTree,
  readWikiFile,
  resolveWikiPath,
} from '../services/wikiRaw/wikiBrowser.js';
import { logger } from '../utils/logger.js';

const wikiRoot = (res: Response): string | null => {
  let root: string | null = null;
  try {
    root = loadWikiRawConfig()?.wikiRoot ?? null;
  } catch (error) {
    logger.error('Wiki config could not be loaded', error);
  }
  if (!root) {
    res.status(404).json({ success: false, message: 'Wiki is not configured' });
  }
  return root;
};

const fail = (res: Response, error: unknown): void => {
  if (error instanceof WikiPathError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  logger.error('Wiki request failed', error);
  res.status(500).json({ success: false, message: 'Wiki request failed' });
};

const queryPath = (req: Request): string =>
  typeof req.query.path === 'string' ? req.query.path : '';

export const getWikiTree = (_req: Request, res: Response): void => {
  const root = wikiRoot(res);
  if (!root) return;
  try {
    res.set('Cache-Control', 'private, no-store').json({ success: true, data: listWikiTree(root) });
  } catch (error) {
    fail(res, error);
  }
};

export const getWikiFile = (req: Request, res: Response): void => {
  const root = wikiRoot(res);
  if (!root) return;
  try {
    res
      .set('Cache-Control', 'private, no-store')
      .json({ success: true, data: readWikiFile(root, queryPath(req)) });
  } catch (error) {
    fail(res, error);
  }
};

export const downloadWikiFile = (req: Request, res: Response): void => {
  const root = wikiRoot(res);
  if (!root) return;
  try {
    const absolute = resolveWikiPath(root, queryPath(req));
    if (!fs.statSync(absolute).isFile()) throw new WikiPathError('Wiki file not found');
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.attachment(path.basename(absolute));
    res.sendFile(absolute);
  } catch (error) {
    fail(res, error);
  }
};
