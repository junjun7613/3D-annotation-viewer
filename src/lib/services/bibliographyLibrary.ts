import { collection, getDocs, query, where } from 'firebase/firestore';
import db from '@/lib/firebase/firebase';
import type { BibliographyItem, BibliographyRoleType } from '@/types/main';
import { bibliographyKey, documentIdOf } from '@/utils/bibliography';

export { bibliographyKey };

/**
 * プロジェクト内で一度登録された書誌（文献の情報だけ）。
 * 書誌ダイアログで選ぶと、これらの項目を自動入力する。
 * 該当箇所（locators）・関係（relationTypes）・コメントはアノテーションごとに違うので含めない。
 */
export interface LibraryBibliography {
  /** 名寄せのキー（DOI があれば DOI、なければ著者・タイトル・年） */
  key: string;
  /** 文献の id（同じ文献としてまとめる単位。選んだ書誌はこの値を引き継ぐ） */
  documentId: string;
  author: string;
  title: string;
  year: string;
  containerTitle?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  doi?: string;
  page?: string;
  pdf?: string;
  roleType?: BibliographyRoleType;
  /** このプロジェクトで紐づけられている回数 */
  usageCount: number;
  /** 最後に登録・編集された日時（並び順用） */
  lastUsedAt: number;
}

const norm = (s: string | undefined) => (s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

const LIBRARY_FIELDS = [
  'author', 'title', 'year', 'containerTitle', 'volume', 'issue', 'pages',
  'publisher', 'doi', 'page', 'pdf', 'roleType',
] as const;

/**
 * プロジェクトのアノテーション（オブジェクト単位を含む）に紐づく書誌を集め、同じ文献を 1 件にまとめる。
 * 項目ごとに、値が入っている中で最後に登録・編集されたものを使う
 * （ある紐づけで空になっている項目も、別の紐づけに値があれば拾う）。
 */
export async function fetchProjectBibliography(projectId: string): Promise<LibraryBibliography[]> {
  const snap = await getDocs(query(collection(db, 'test'), where('researchProjectId', '==', projectId)));
  // documentId → 項目ごとの {値, その値の日時}
  const byKey = new Map<string, { key: string; keyAt: number; fields: Record<string, { value: string; at: number }>; usageCount: number; lastUsedAt: number }>();
  snap.docs.forEach((d) => {
    const items = (d.data().bibliography ?? []) as BibliographyItem[];
    items.forEach((b) => {
      if (!b?.title && !b?.author) return;
      // 文献の id でまとめる（documentId のない旧データは名寄せキーから決まる id になる）
      const docId = documentIdOf(b);
      const at = b.updatedAt ?? b.addedAt ?? 0;
      const entry = byKey.get(docId) ?? { key: bibliographyKey(b), keyAt: -1, fields: {}, usageCount: 0, lastUsedAt: 0 };
      if (at >= entry.keyAt) { entry.key = bibliographyKey(b); entry.keyAt = at; }
      entry.usageCount += 1;
      entry.lastUsedAt = Math.max(entry.lastUsedAt, at);
      LIBRARY_FIELDS.forEach((f) => {
        const v = (b as unknown as Record<string, unknown>)[f];
        if (typeof v !== 'string' || !v.trim()) return;
        const cur = entry.fields[f];
        if (!cur || at >= cur.at) entry.fields[f] = { value: v, at };
      });
      byKey.set(docId, entry);
    });
  });
  return [...byKey.entries()]
    .map(([documentId, e]) => {
      const v = (f: (typeof LIBRARY_FIELDS)[number]) => e.fields[f]?.value;
      return {
        key: e.key,
        documentId,
        author: v('author') ?? '',
        title: v('title') ?? '',
        year: v('year') ?? '',
        containerTitle: v('containerTitle'),
        volume: v('volume'),
        issue: v('issue'),
        pages: v('pages'),
        publisher: v('publisher'),
        doi: v('doi'),
        page: v('page'),
        pdf: v('pdf'),
        roleType: v('roleType') as BibliographyRoleType | undefined,
        usageCount: e.usageCount,
        lastUsedAt: e.lastUsedAt,
      };
    })
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/**
 * 入力中の文献が登録済みのどれと同じかを名寄せキーで探す（選ばずに手で入力した場合に、同じ文献へまとめるため）
 */
export function findLibraryMatch(items: LibraryBibliography[], b: Pick<BibliographyItem, 'doi' | 'author' | 'title' | 'year'>): LibraryBibliography | undefined {
  const key = bibliographyKey(b);
  return items.find((x) => x.key === key);
}

/** 検索語（空白区切りの AND）で著者・タイトル・年・掲載誌・DOI を絞り込む */
export function filterLibrary(items: LibraryBibliography[], q: string): LibraryBibliography[] {
  const terms = norm(q).split(' ').filter(Boolean);
  if (terms.length === 0) return items;
  return items.filter((b) => {
    const hay = norm([b.author, b.title, b.year, b.containerTitle, b.doi].filter(Boolean).join(' '));
    return terms.every((t) => hay.includes(t));
  });
}
