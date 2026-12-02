export const normalizeTag = (value: string): string => value.trim().replace(/\s+/g, ' ');

export const tagKey = (value: string): string => normalizeTag(value).toLowerCase();

export const normalizeTags = (values?: readonly unknown[]): string[] => {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string') continue;
    const tag = normalizeTag(value);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
};

export const isTagCommitKey = (key: string, isComposing: boolean): boolean =>
  !isComposing && (key === 'Enter' || key === ',');

const FIXED_TAG_COLORS: Record<string, string> = {
  prod: 'var(--hub-err)',
  uat: 'var(--hub-warn)',
  test: 'var(--hub-accent)',
  dev: 'var(--hub-ok)',
};

export const tagColor = (tag: string): string => {
  const key = tagKey(tag);
  const fixed = FIXED_TAG_COLORS[key];
  if (fixed) return fixed;
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return `oklch(0.7 0.14 ${hash % 360})`;
};

export interface TagOption {
  value: string;
  label: string;
  count: number;
}

export const getTagOptions = (tagLists: readonly (readonly unknown[])[]): TagOption[] => {
  const options = new Map<string, TagOption>();
  for (const tags of tagLists) {
    for (const tag of normalizeTags(tags)) {
      const key = tag.toLowerCase();
      const existing = options.get(key);
      if (existing) existing.count += 1;
      else options.set(key, { value: key, label: tag, count: 1 });
    }
  }
  return Array.from(options.values()).sort(
    (a, b) =>
      b.count - a.count || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
  );
};

export const tagRankMap = (options: readonly TagOption[]): Map<string, number> =>
  new Map(options.map((option, index) => [option.value, index]));

export const tagLabels = (values: readonly string[], options: readonly TagOption[]): string[] =>
  values.map((value) => options.find((option) => option.value === value)?.label ?? value);

export const rankTags = (tags: readonly string[], rank: ReadonlyMap<string, number>): string[] =>
  [...tags].sort(
    (a, b) => (rank.get(tagKey(a)) ?? rank.size) - (rank.get(tagKey(b)) ?? rank.size),
  );

export const matchesAnyTag = (tags: readonly unknown[], selected: readonly string[]): boolean => {
  if (selected.length === 0) return true;
  const keys = new Set(selected);
  return normalizeTags(tags).some((tag) => keys.has(tag.toLowerCase()));
};
