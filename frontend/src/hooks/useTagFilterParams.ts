import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { tagKey } from '@/utils/tags';

export const useTagFilterParams = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const tagParams = searchParams.getAll('tag').join('\n');
  const selectedTags = useMemo(
    () => Array.from(new Set(tagParams.split('\n').map(tagKey).filter(Boolean))),
    [tagParams],
  );

  const setSelectedTags = useCallback(
    (tags: readonly string[]) =>
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('tag');
          for (const value of tags) next.append('tag', value);
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );

  const toggleTag = useCallback(
    (value: string) =>
      setSelectedTags(
        selectedTags.includes(value)
          ? selectedTags.filter((item) => item !== value)
          : [...selectedTags, value],
      ),
    [selectedTags, setSelectedTags],
  );

  const addTag = useCallback(
    (tag: string) => {
      const key = tagKey(tag);
      if (key && !selectedTags.includes(key)) setSelectedTags([...selectedTags, key]);
    },
    [selectedTags, setSelectedTags],
  );

  return { selectedTags, setSelectedTags, toggleTag, addTag };
};
