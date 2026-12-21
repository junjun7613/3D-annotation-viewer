import type { BibliographyItem } from '@/types/main';
import type { BibliographyFormData } from '@/app/components/dialogs/BibliographyDialog';
import { v4 as uuidv4 } from 'uuid';
import { normalizeLocators } from './locators';

const norm = (s: string | undefined) => (s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

/** 名寄せのキー（DOI があれば DOI、なければ著者・タイトル・年。表記の揺れを正規化） */
export function bibliographyKey(b: Pick<BibliographyItem, 'doi' | 'author' | 'title' | 'year'>): string {
  const doi = norm(b.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
  if (doi) return `doi:${doi}`;
  return `t:${norm(b.author)}|${norm(b.title)}|${norm(b.year)}`;
}

// 64 ビット FNV-1a（同期・環境非依存。暗号用途ではなく、キーから短い id を作るだけ）
function fnv1a64(s: string): string {
  let h = BigInt('0xcbf29ce484222325');
  const prime = BigInt('0x100000001b3');
  const mask = (BigInt(1) << BigInt(64)) - BigInt(1);
  for (const byte of new TextEncoder().encode(s)) {
    h ^= BigInt(byte);
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * 文献の id（プロジェクト内で同じ文献なら同じ値。RDF の書誌ノードの URI に使う）。
 * 保存済みの documentId を優先し、ない旧データは名寄せキーから決まる値（`k` + ハッシュ）を使う。
 * 登録済みの書誌から選んだときもこの値を引き継ぐので、旧データと新データが同じノードになる。
 */
export function documentIdOf(b: Pick<BibliographyItem, 'documentId' | 'doi' | 'author' | 'title' | 'year'>): string {
  return b.documentId || `k${fnv1a64(bibliographyKey(b))}`;
}

/**
 * 書誌ノード（文献そのもの）の URI。RDF と IIIF（seeAlso の id）で共通。
 * プロジェクト内で同じ文献なら同じ URI。プロジェクトのない旧データは紐づけごと（{manifest}/bibliography/{legacyPath}）。
 */
export function bibliographyDocumentUri(
  item: Pick<BibliographyItem, 'documentId' | 'doi' | 'author' | 'title' | 'year'>,
  projectId: string | undefined | null,
  manifestBase: string,
  legacyPath: string
): string {
  return projectId
    ? `urn:project:${projectId}:bibliography:${documentIdOf(item)}`
    : `${manifestBase}/bibliography/${legacyPath}`;
}

/**
 * ダイアログの入力から保存用の BibliographyItem を作る。
 *
 * - 新規: id・addedBy・addedAt（E13 の付与者・付与日時）を付ける
 * - 編集: id・addedBy・addedAt は既存の値を残し、updatedBy・updatedAt に編集者・日時を記録する
 *   （共同編集で別の人が直しても「誰が紐づけたか」が変わらないように）
 * - 空の任意項目は入れない（Firestore は undefined を受け付けないため、キーごと省く）
 * - ダイアログで扱わない既存の項目は残す
 */
export function buildBibliographyItem(
  form: BibliographyFormData,
  opts: { id: string; uid?: string; existing?: BibliographyItem | null; now?: number }
): BibliographyItem {
  const now = opts.now ?? Date.now();
  const existing = opts.existing ?? null;
  const optional = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

  // 編集時は既存の値を土台にする（ダイアログで扱わない旧データの項目 property / referenceLevel 等を残すため）。
  // ダイアログで扱う項目は、空にされたら消えるよう下の Object.assign で上書き → undefined を削除する
  const item: Record<string, unknown> = { ...(existing ?? {}) };
  // 廃止した項目（参照箇所の旧形式。文字列 1 つだった）は locators に置き換わったので捨てる
  delete item.locator;
  Object.assign(item, {
    id: existing?.id ?? opts.id,
    // 同じ文献か（ダイアログで登録済みの書誌から選んだ・名寄せで一致した値）。なければ新しい文献として発行
    documentId: form.documentId || uuidv4(),
    author: form.author,
    title: form.title,
    year: form.year,
    page: form.page,
    pdf: form.pdf,
    roleType: form.roleType,
    relationTypes: form.relationTypes,
    addedComment: form.addedComment,
    containerTitle: optional(form.containerTitle),
    volume: optional(form.volume),
    issue: optional(form.issue),
    pages: optional(form.pages),
    publisher: optional(form.publisher),
    doi: optional(form.doi),
    locators: (() => {
      const locs = normalizeLocators(form.locators);
      return locs.length > 0 ? locs : undefined;
    })(),
  });

  if (existing) {
    // 旧データで addedBy / addedAt がないものは捏造せず、無いまま残す
    item.addedBy = existing.addedBy;
    item.addedAt = existing.addedAt;
    item.updatedBy = opts.uid;
    item.updatedAt = now;
  } else {
    item.addedBy = opts.uid;
    item.addedAt = now;
  }

  Object.keys(item).forEach((k) => item[k] === undefined && delete item[k]);
  return item as unknown as BibliographyItem;
}
