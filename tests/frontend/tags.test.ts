import {
  getTagOptions,
  isTagCommitKey,
  matchesAnyTag,
  normalizeTags,
  rankTags,
  tagColor,
  tagLabels,
  tagRankMap,
} from '../../frontend/src/utils/tags';

describe('tags', () => {
  it('trims, collapses whitespace and drops case-insensitive duplicates and non-strings', () => {
    expect(normalizeTags(['  DB ', 'db', 'dev   tools', '', 42, 'Dev Tools'])).toEqual([
      'DB',
      'dev tools',
    ]);
    expect(normalizeTags(undefined)).toEqual([]);
  });

  it('orders tag options from the most used to the least used, counting each list once', () => {
    const options = getTagOptions([['redis', 'prod'], ['Mongo', 'prod', 'PROD'], ['mongo'], ['kafka']]);

    expect(options).toEqual([
      { value: 'mongo', label: 'Mongo', count: 2 },
      { value: 'prod', label: 'prod', count: 2 },
      { value: 'kafka', label: 'kafka', count: 1 },
      { value: 'redis', label: 'redis', count: 1 },
    ]);
  });

  it('orders a tag list by how often each tag is used', () => {
    const rank = tagRankMap([
      { value: 'prod', label: 'prod', count: 3 },
      { value: 'mongo', label: 'mongo', count: 2 },
      { value: 'kafka', label: 'kafka', count: 1 },
    ]);

    expect(rankTags(['orders', 'Mongo', 'kafka', 'PROD'], rank)).toEqual([
      'PROD',
      'Mongo',
      'kafka',
      'orders',
    ]);
  });

  it('matches any selected tag case-insensitively and everything without a selection', () => {
    expect(matchesAnyTag(['DB', 'test'], [])).toBe(true);
    expect(matchesAnyTag([], [])).toBe(true);
    expect(matchesAnyTag(['DB', 'test'], ['prod', 'db'])).toBe(true);
    expect(matchesAnyTag(['DB', 'test'], ['prod'])).toBe(false);
    expect(matchesAnyTag([123, 'db'], ['db'])).toBe(true);
  });

  it('keeps the known spelling of a selected tag and falls back to its key', () => {
    const options = [{ value: 'db', label: 'DB', count: 1 }];

    expect(tagLabels(['db', 'gone'], options)).toEqual(['DB', 'gone']);
  });

  it('keeps the familiar environment colors and gives other tags a stable color', () => {
    expect(tagColor('PROD')).toBe('var(--hub-err)');
    expect(tagColor('dev')).toBe('var(--hub-ok)');
    expect(tagColor('Mongo')).toBe(tagColor('mongo'));
    expect(tagColor('mongo')).toMatch(/^oklch\(/);
    expect(tagColor('mongo')).not.toBe(tagColor('redis'));
  });

  it('does not commit a tag while an IME composition is active', () => {
    expect(isTagCommitKey('Enter', true)).toBe(false);
    expect(isTagCommitKey(',', true)).toBe(false);
    expect(isTagCommitKey('Enter', false)).toBe(true);
    expect(isTagCommitKey(',', false)).toBe(true);
    expect(isTagCommitKey('a', false)).toBe(false);
  });
});
