import { useMemo, useState } from 'react';
import { Hash, Plus, X } from 'lucide-react';
import {
  MAX_TAGS_PER_ENTRY,
  normalizeTag,
  normalizeTags,
  TAG_MAX_LENGTH,
} from '@ledgerflow/shared';

interface TagInputProps {
  tags: string[];
  onChange: (next: string[]) => void;
  suggestions?: string[];
  maxTags?: number;
  disabled?: boolean;
}

const STARTER_SUGGESTIONS = ['家用', '旅行', '聚餐', '報銷', '自願醫保', '年金', '租金', '捐款'];

export function TagInput({
  tags,
  onChange,
  suggestions = [],
  maxTags = MAX_TAGS_PER_ENTRY,
  disabled = false,
}: TagInputProps) {
  const [inputValue, setInputValue] = useState('');

  const selectedKeys = useMemo(
    () => new Set(tags.map((t) => normalizeTag(t).toLowerCase()).filter(Boolean)),
    [tags],
  );

  const quickSuggestions = useMemo(() => {
    const merged = normalizeTags([...suggestions, ...STARTER_SUGGESTIONS]);
    return merged.filter((item) => !selectedKeys.has(item.toLowerCase())).slice(0, 12);
  }, [suggestions, selectedKeys]);

  const atLimit = tags.length >= maxTags;

  function addTag(raw: string) {
    if (disabled || atLimit) return;
    const normalized = normalizeTag(raw).slice(0, TAG_MAX_LENGTH).trim();
    if (!normalized) return;
    if (selectedKeys.has(normalized.toLowerCase())) {
      setInputValue('');
      return;
    }
    const next = normalizeTags([...tags, normalized]).slice(0, maxTags);
    onChange(next);
    setInputValue('');
  }

  function removeTag(tagToRemove: string) {
    if (disabled) return;
    const targetKey = tagToRemove.toLowerCase();
    onChange(tags.filter((t) => t.toLowerCase() !== targetKey));
  }

  function handleInputChange(value: string) {
    if (value.includes(',') || value.includes('，')) {
      const parts = value.split(/[,，]/);
      const completed = parts.slice(0, -1);
      let nextTags = [...tags];
      for (const part of completed) {
        const clean = normalizeTag(part).slice(0, TAG_MAX_LENGTH).trim();
        if (clean && nextTags.length < maxTags) {
          nextTags = normalizeTags([...nextTags, clean]).slice(0, maxTags);
        }
      }
      onChange(nextTags);
      setInputValue(parts[parts.length - 1] ?? '');
      return;
    }
    setInputValue(value);
  }

  return (
    <div className="space-y-2 rounded-2xl bg-white p-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
          <Hash className="h-3 w-3 text-[#5856D6] dark:text-[#5E5CE6]" />
          標籤 / 專案（選填）
        </span>
        <span className="text-[10px] tabular-nums text-[#8E8E93]">
          {tags.length}/{maxTags}
        </span>
      </div>

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-[11px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#7D7AFF]"
            >
              <span>#{tag}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  aria-label={`移除標籤 ${tag}`}
                  className="rounded-full p-0.5 transition hover:bg-[#5856D6]/15 active:scale-90"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={inputValue}
          disabled={disabled || atLimit}
          maxLength={TAG_MAX_LENGTH + 2}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addTag(inputValue);
            }
          }}
          placeholder={
            atLimit
              ? `已達上限 ${maxTags} 個標籤`
              : '輸入標籤（例：日本旅行），按 Enter 或逗號新增'
          }
          className="min-w-0 flex-1 rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-xs text-[#1D1D1F] outline-none placeholder:text-[#8E8E93] focus:ring-1.5 focus:ring-[#007AFF] disabled:opacity-50 dark:bg-[#3A3A3C] dark:text-white dark:focus:ring-[#0A84FF]"
        />
        <button
          type="button"
          disabled={disabled || atLimit || !normalizeTag(inputValue)}
          onClick={() => addTag(inputValue)}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#007AFF]/12 px-2.5 py-1.5 text-[11px] font-semibold text-[#007AFF] transition active:scale-95 disabled:opacity-40 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
        >
          <Plus className="h-3 w-3" />
          新增
        </button>
      </div>

      {quickSuggestions.length > 0 && !atLimit && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {quickSuggestions.map((item) => (
            <button
              key={item}
              type="button"
              disabled={disabled}
              onClick={() => addTag(item)}
              className="shrink-0 rounded-full bg-[#F2F2F7] px-2.5 py-1 text-[10px] font-semibold text-[#6E6E73] transition hover:bg-[#5856D6]/12 hover:text-[#5856D6] active:scale-95 disabled:opacity-40 dark:bg-[#3A3A3C] dark:text-[#AEAEB2] dark:hover:bg-[#5E5CE6]/20 dark:hover:text-[#7D7AFF]"
            >
              + #{item}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
