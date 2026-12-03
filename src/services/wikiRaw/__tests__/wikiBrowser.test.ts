import fs from 'fs';
import os from 'os';
import path from 'path';
import { WikiPathError, listWikiTree, readWikiFile } from '../wikiBrowser.js';

describe('wikiBrowser', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-browser-'));
    fs.mkdirSync(path.join(root, 'raw/slack/_assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'raw/log.md'), '# log\n');
    fs.writeFileSync(path.join(root, 'raw/slack/_assets/F1.png'), Buffer.from('png'));
    fs.writeFileSync(path.join(root, 'raw/slack/_assets/F2.pdf'), Buffer.from('pdf'));
    fs.writeFileSync(path.join(root, 'raw/slack/x.md.1.2.tmp'), 'partial');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lists files recursively without temporary files', () => {
    expect(listWikiTree(root).files.map((file) => file.path)).toEqual([
      'raw/log.md',
      'raw/slack/_assets/F1.png',
      'raw/slack/_assets/F2.pdf',
    ]);
    expect(listWikiTree(path.join(root, 'missing')).files).toEqual([]);
  });

  it('previews text, images and binary files', () => {
    expect(readWikiFile(root, 'raw/log.md')).toMatchObject({ kind: 'text', text: '# log\n' });
    expect(readWikiFile(root, 'raw/slack/_assets/F1.png')).toMatchObject({
      kind: 'image',
      mimeType: 'image/png',
      base64: Buffer.from('png').toString('base64'),
    });
    expect(readWikiFile(root, 'raw/slack/_assets/F2.pdf')).toMatchObject({ kind: 'binary' });
  });

  it('rejects paths outside the wiki root', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    try {
      expect(() => readWikiFile(root, '../secret.txt')).toThrow(WikiPathError);
      expect(() => readWikiFile(root, path.join(outside, 'secret.txt'))).toThrow(WikiPathError);
      expect(() => readWikiFile(root, 'link.txt')).toThrow(WikiPathError);
      expect(() => readWikiFile(root, 'raw')).toThrow(WikiPathError);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
