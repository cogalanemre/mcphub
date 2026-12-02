import React from 'react';
import TagChip from './TagChip';
import type { TagOption } from '@/utils/tags';

interface TagFilterBarProps {
  options: readonly TagOption[];
  selected: readonly string[];
  onToggle: (value: string) => void;
  ariaLabel: string;
}

const TagFilterBar: React.FC<TagFilterBarProps> = ({ options, selected, onToggle, ariaLabel }) => {
  const chips = [
    ...options,
    ...selected
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: value, count: 0 })),
  ];
  if (chips.length === 0) return null;
  return (
    <div role="group" aria-label={ariaLabel} className="flex flex-wrap items-center gap-2 mb-4">
      {chips.map(({ value, label, count }) => {
        const isSelected = selected.includes(value);
        return (
          <TagChip
            key={value}
            tag={label}
            count={count}
            size="md"
            selected={isSelected}
            dimmed={selected.length > 0 && !isSelected}
            onClick={() => onToggle(value)}
          />
        );
      })}
    </div>
  );
};

export default TagFilterBar;
