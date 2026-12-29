import { Fragment } from 'react';
import { maskAmountsInText } from '../lib/privacy';

export type InlineMarkdownToken = {
  type: 'text' | 'bold' | 'code';
  value: string;
};

/**
 * 純函式解析行內 Markdown（支援 **粗體** 與 `行內代碼`），絕不使用 dangerouslySetInnerHTML。
 */
export function parseInlineMarkdownTokens(input: string): InlineMarkdownToken[] {
  if (!input) return [];
  const tokens: InlineMarkdownToken[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      tokens.push({ type: 'bold', value: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'code', value: match[3] });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return tokens;
}

function renderInline(line: string) {
  const tokens = parseInlineMarkdownTokens(line);
  return tokens.map((tok, i) => {
    if (tok.type === 'bold') {
      return (
        <strong key={i} className="font-bold text-[#1D1D1F] dark:text-white">
          {tok.value}
        </strong>
      );
    }
    if (tok.type === 'code') {
      return (
        <code
          key={i}
          className="rounded bg-black/[0.06] px-1 py-0.5 font-mono text-[11.5px] dark:bg-white/[0.12]"
        >
          {tok.value}
        </code>
      );
    }
    return <Fragment key={i}>{tok.value}</Fragment>;
  });
}

interface SafeMarkdownTextProps {
  text: string;
  hideAmounts?: boolean;
  className?: string;
}

/**
 * 安全 React Markdown 氣泡渲染器：先套用隱藏金額遮蔽，再轉譯標題、清單、粗體與代碼。
 */
export function SafeMarkdownText({
  text,
  hideAmounts = false,
  className = '',
}: SafeMarkdownTextProps) {
  const masked = maskAmountsInText(text, hideAmounts);
  const lines = masked.split(/\r?\n/);

  return (
    <div className={`select-text space-y-1 text-[13px] leading-relaxed ${className}`}>
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={idx} className="h-1" aria-hidden="true" />;
        }

        const heading = /^#{1,3}\s+(.+)$/.exec(line);
        if (heading) {
          return (
            <p
              key={idx}
              className="pt-0.5 text-[13.5px] font-bold text-[#1D1D1F] dark:text-white"
            >
              {renderInline(heading[1]!)}
            </p>
          );
        }

        const numbered = /^(\d+)\.\s+(.+)$/.exec(line);
        if (numbered) {
          return (
            <div key={idx} className="flex items-start gap-1.5">
              <span className="shrink-0 font-semibold tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                {numbered[1]}.
              </span>
              <span className="min-w-0 flex-1">{renderInline(numbered[2]!)}</span>
            </div>
          );
        }

        const bullet = /^(?:[-*•])\s+(.+)$/.exec(line);
        if (bullet) {
          return (
            <div key={idx} className="flex items-start gap-1.5">
              <span className="shrink-0 text-[#8E8E93]" aria-hidden="true">
                •
              </span>
              <span className="min-w-0 flex-1">{renderInline(bullet[1]!)}</span>
            </div>
          );
        }

        return (
          <p key={idx} className="break-words">
            {renderInline(rawLine)}
          </p>
        );
      })}
    </div>
  );
}
