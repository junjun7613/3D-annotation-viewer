import React from 'react';
import type { BibliographyItem } from '@/types/main';
import { formatLocators } from '@/utils/locators';

/** 掲載誌・巻号・掲載ページ範囲・出版者を 1 行にまとめる（例: 「考古学雑誌 12(3), pp. 90-97. 〇〇出版」） */
export function formatBibliographicSource(item: BibliographyItem): string {
  let s = item.containerTitle ?? '';
  const volIssue = [item.volume, item.issue ? `(${item.issue})` : ''].join('');
  if (volIssue) s += (s ? ' ' : '') + volIssue;
  if (item.pages) s += (s ? ', ' : '') + `pp. ${item.pages}`;
  if (item.publisher) s += (s ? '. ' : '') + item.publisher;
  return s;
}

/** References タブの書誌カード用：書誌事項（掲載誌・DOI）と、この紐づけで参照する箇所 */
const BibliographyDetails: React.FC<{ item: BibliographyItem }> = ({ item }) => {
  const source = formatBibliographicSource(item);
  const locators = formatLocators(item.locators);
  if (!source && !item.doi && !locators) return null;
  return (
    <div className="mt-1.5 space-y-1 text-xs">
      {source && <p className="text-[var(--text-secondary)]">{source}</p>}
      {item.doi && (
        <p className="text-[var(--text-secondary)]">
          DOI:{' '}
          <a
            href={`https://doi.org/${item.doi}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 hover:underline break-all"
          >
            {item.doi}
          </a>
        </p>
      )}
      {locators && (
        <p className="inline-block px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-900/30 text-amber-900 dark:text-amber-100">
          該当箇所: {locators}
        </p>
      )}
    </div>
  );
};

export default BibliographyDetails;
