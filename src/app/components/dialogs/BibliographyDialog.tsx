'use client';

import React, { useState, useEffect, useCallback } from 'react';
import DialogWrapper from './DialogWrapper';
import RelationTypeSelector from '@/app/components/RelationTypeSelector';
import { useRelationHierarchy } from '@/app/hooks/useRelationHierarchy';
import type { BibliographyItem, BibliographyRoleType, BibliographicRelationType, LocatorItem, LocatorType } from '@/types/main';
import { LOCATOR_TYPES, getLocatorType, formatLocators } from '@/utils/locators';
import { fetchProjectBibliography, filterLibrary, findLibraryMatch, type LibraryBibliography } from '@/lib/services/bibliographyLibrary';
import { documentIdOf } from '@/utils/bibliography';

const ROLE_OPTIONS: { value: BibliographyRoleType; label: string; description: string }[] = [
  { value: ':PrimarySource', label: 'Primary Source', description: '碑文・遺物を直接記録した一次文献（銘文録・図録・発掘報告書など）' },
  { value: ':ResearchLiterature', label: 'Research Literature', description: '対象に言及・分析した研究文献（論文・著書など）' },
  { value: ':SurveyReport', label: 'Survey Report', description: '調査・踏査・保存に関する報告書・レポート' },
];

function resourceTypeLabel(type: string): string {
  const map: Record<string, string> = {
    'journal-article': '雑誌論文',
    'proceedings-article': '会議論文',
    'book-chapter': '図書章',
    'book': '図書',
    'monograph': '図書',
    'report': '報告書',
    'dataset': 'データセット',
    'dissertation': '学位論文',
  };
  return map[type] ?? type;
}

type FetchedBib = {
  author: string;
  title: string;
  year: string;
  page: string;
  containerTitle?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  doi?: string;
  resourceType?: string;
};

function detectInputType(value: string): 'doi' | 'isbn' | 'unknown' {
  const trimmed = value.trim();
  if (trimmed.startsWith('10.')) return 'doi';
  const digits = trimmed.replace(/[-\s]/g, '');
  if (/^\d{10}$/.test(digits) || /^\d{13}$/.test(digits)) return 'isbn';
  if (trimmed.toLowerCase().startsWith('isbn')) {
    const stripped = digits.replace(/^isbn/i, '');
    if (/^\d{10}$/.test(stripped) || /^\d{13}$/.test(stripped)) return 'isbn';
  }
  return 'unknown';
}

async function fetchByDoi(doi: string): Promise<FetchedBib | null> {
  const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi.trim())}`);
  if (!res.ok) return null;
  const json = await res.json();
  const msg = json.message;

  const authors: string = (msg.author ?? [])
    .map((a: { family?: string; given?: string; name?: string }) =>
      a.family ? (a.given ? `${a.family}, ${a.given}` : a.family) : (a.name ?? '')
    )
    .filter(Boolean)
    .join('; ');

  const titleArr = msg.title ?? [];
  const title: string = Array.isArray(titleArr) ? titleArr[0] ?? '' : titleArr;

  const dateParts =
    msg.published?.['date-parts']?.[0] ??
    msg['published-print']?.['date-parts']?.[0] ??
    msg['published-online']?.['date-parts']?.[0] ?? [];
  const year: string = dateParts[0] ? String(dateParts[0]) : '';

  const page: string = msg.URL ?? msg.resource?.primary?.URL ?? '';

  const containerTitleArr = msg['container-title'] ?? [];
  const containerTitle: string = Array.isArray(containerTitleArr)
    ? containerTitleArr[0] ?? ''
    : containerTitleArr;

  return {
    author: authors,
    title,
    year,
    page,
    containerTitle: containerTitle || undefined,
    volume: msg.volume ? String(msg.volume) : undefined,
    issue: msg.issue ? String(msg.issue) : undefined,
    pages: msg.page || undefined,
    publisher: msg.publisher || undefined,
    doi: doi.trim(),
    resourceType: msg.type ? resourceTypeLabel(msg.type) : undefined,
  };
}

async function fetchByIsbn(isbn: string): Promise<FetchedBib | null> {
  const digits = isbn.replace(/[-\s]/g, '').replace(/^isbn/i, '');
  const res = await fetch(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${digits}&cnt=1`);
  if (!res.ok) return null;
  const text = await res.text();
  const xmlDoc = new DOMParser().parseFromString(text, 'application/xml');

  const item = xmlDoc.querySelector('item');
  if (!item) return null;

  const getText = (tag: string, ns?: string): string => {
    const el = ns
      ? item.getElementsByTagNameNS(ns, tag.split(':')[1] ?? tag)[0]
      : item.getElementsByTagName(tag)[0];
    return el?.textContent?.trim() ?? '';
  };

  const DC = 'http://purl.org/dc/elements/1.1/';
  const DCTERMS = 'http://purl.org/dc/terms/';

  const title = getText('dc:title', DC) || getText('title');
  const author = getText('dc:creator', DC);
  const year = (getText('dc:date', DC) || getText('issued', DCTERMS)).slice(0, 4);
  const page = getText('link');
  const publisher = getText('dc:publisher', DC);

  if (!title) return null;
  return { author, title, year, page, publisher: publisher || undefined, resourceType: '図書' };
}

export interface BibliographyFormData {
  author: string;
  title: string;
  year: string;
  page: string;
  pdf: string;
  roleType: BibliographyRoleType;
  relationTypes: BibliographicRelationType[];
  addedComment: string;
  containerTitle?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  doi?: string;
  /** この紐づけで参照する箇所（ページ・図版・註など、順序つき） */
  locators?: LocatorItem[];
  /** 文献の id（登録済みの書誌と同じ文献ならその値。空なら新しい文献） */
  documentId?: string;
}

interface BibliographyDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: BibliographyFormData) => void;
  /** 編集時の既存の書誌。null なら新規 */
  initialItem?: BibliographyItem | null;
  /** 登録済みの書誌を候補として出すプロジェクト。null なら候補なし */
  projectId?: string | null;
}

// フォームの見た目（ダイアログ内で統一）
const sectionHeading = 'text-base font-bold text-[var(--text-primary)] m-0';
const fieldLabel = 'block text-sm font-semibold text-[var(--text-primary)]';
// .input-field はレイヤー外の CSS なので Tailwind の幅・余白ユーティリティより優先される（width:100%・margin-top あり）。
// 幅はグリッドのセルで決め、余白を変えたいところは style で指定する
const fieldInput = 'input-field font-normal';

const BibliographyDialog: React.FC<BibliographyDialogProps> = ({
  isOpen,
  onClose,
  onSave,
  initialItem = null,
  projectId = null,
}) => {
  const [identifier, setIdentifier] = useState('');
  const [fetchStatus, setFetchStatus] = useState<'idle' | 'loading' | 'success' | 'error' | 'unknown'>('idle');
  const [fetchMessage, setFetchMessage] = useState('');
  const [resourceType, setResourceType] = useState('');

  const [author, setAuthor] = useState('');
  const [title, setTitle] = useState('');
  const [year, setYear] = useState('');
  const [page, setPage] = useState('');
  const [pdf, setPdf] = useState('');
  const [roleType, setRoleType] = useState<BibliographyRoleType>(':PrimarySource');
  const [relationTypes, setRelationTypes] = useState<BibliographicRelationType[]>([]);
  const [addedComment, setAddedComment] = useState('');
  const [containerTitle, setContainerTitle] = useState('');
  const [volume, setVolume] = useState('');
  const [issue, setIssue] = useState('');
  const [pages, setPages] = useState('');
  const [publisher, setPublisher] = useState('');
  const [doi, setDoi] = useState('');
  const [locators, setLocators] = useState<LocatorItem[]>([]);
  // 同じ文献としてまとめる先（登録済みの書誌から選んだ／編集中の書誌の文献 id）。空なら保存時に名寄せで探す
  const [documentId, setDocumentId] = useState('');
  // 「別の文献として登録」を選んだら、保存時の名寄せもしない
  const [separateDocument, setSeparateDocument] = useState(false);
  // 登録済みの書誌（プロジェクト内）から選んで自動入力する
  const [library, setLibrary] = useState<LibraryBibliography[]>([]);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryMessage, setLibraryMessage] = useState('');
  useEffect(() => {
    if (!isOpen || !projectId) return;
    let cancelled = false;
    fetchProjectBibliography(projectId)
      .then((items) => { if (!cancelled) setLibrary(items); })
      .catch((e) => console.error('Failed to load project bibliography:', e));
    return () => { cancelled = true; };
  }, [isOpen, projectId]);
  const libraryMatches = filterLibrary(library, libraryQuery).slice(0, 8);
  // 同じ文献としてまとめる先（この書誌だけが使っている文献なら出さない）
  const linkedLibraryItem = documentId
    ? library.find((b) => b.documentId === documentId && (!initialItem || b.usageCount > 1))
    : undefined;

  // 文献の情報だけを入れる（該当箇所・関係・コメントはアノテーションごとなので触らない）
  const applyLibraryItem = (b: LibraryBibliography) => {
    setAuthor(b.author);
    setTitle(b.title);
    setYear(b.year);
    setContainerTitle(b.containerTitle ?? '');
    setVolume(b.volume ?? '');
    setIssue(b.issue ?? '');
    setPages(b.pages ?? '');
    setPublisher(b.publisher ?? '');
    setDoi(b.doi ?? '');
    setPage(b.page ?? '');
    setPdf(b.pdf ?? '');
    if (b.roleType) setRoleType(b.roleType);
    setDocumentId(b.documentId);
    setSeparateDocument(false);
    setLibraryQuery('');
    setLibraryOpen(false);
    setLibraryMessage(`「${b.title || b.author}」の文献情報を入力しました。該当箇所・関係・コメントはこのアノテーション用に入力してください。`);
  };

  const { getNodesForResource } = useRelationHierarchy();
  const bibNodes = getNodesForResource('bibliography');

  useEffect(() => {
    if (isOpen) {
      setIdentifier('');
      setLibraryQuery('');
      setLibraryOpen(false);
      setLibraryMessage('');
      setFetchStatus('idle');
      setFetchMessage('');
      setResourceType('');
      // 編集時は既存の値をすべて読み込む（読み込まない項目は保存時に消えてしまうため）
      const it = initialItem;
      setAuthor(it?.author ?? '');
      setTitle(it?.title ?? '');
      setYear(it?.year ?? '');
      setPage(it?.page ?? '');
      setPdf(it?.pdf ?? '');
      setRoleType(it?.roleType ?? ':PrimarySource');
      setRelationTypes(it?.relationTypes ?? []);
      setAddedComment(it?.addedComment ?? '');
      setContainerTitle(it?.containerTitle ?? '');
      setVolume(it?.volume ?? '');
      setIssue(it?.issue ?? '');
      setPages(it?.pages ?? '');
      setPublisher(it?.publisher ?? '');
      setDoi(it?.doi ?? '');
      setLocators(it?.locators ? it.locators.map((l) => ({ ...l })) : []);
      setDocumentId(it ? documentIdOf(it) : '');
      setSeparateDocument(false);
    }
    // 開いた時点の値で初期化する（開いている間に親が再描画しても入力中の内容を消さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleFetch = useCallback(async () => {
    const type = detectInputType(identifier);
    if (type === 'unknown') {
      setFetchStatus('unknown');
      setFetchMessage('DOI（10.で始まる）またはISBN（10桁・13桁）を入力してください。');
      return;
    }
    setFetchStatus('loading');
    setFetchMessage('');
    try {
      const result = type === 'doi' ? await fetchByDoi(identifier) : await fetchByIsbn(identifier);
      if (!result) {
        setFetchStatus('error');
        setFetchMessage(type === 'doi'
          ? 'CrossRef に該当する書誌情報が見つかりませんでした。'
          : 'NDL に該当する書誌情報が見つかりませんでした。');
        return;
      }
      setAuthor(result.author);
      setTitle(result.title);
      setYear(result.year);
      setPage(result.page);
      setContainerTitle(result.containerTitle ?? '');
      setVolume(result.volume ?? '');
      setIssue(result.issue ?? '');
      setPages(result.pages ?? '');
      setPublisher(result.publisher ?? '');
      setDoi(result.doi ?? '');
      setResourceType(result.resourceType ?? '');
      setFetchStatus('success');
      setFetchMessage('書誌情報を取得しました。内容を確認・編集してください。');
    } catch {
      setFetchStatus('error');
      setFetchMessage('取得中にエラーが発生しました。手動で入力してください。');
    }
  }, [identifier]);

  const handleSave = () => {
    // 選ばずに手で入力した場合も、DOI（なければ著者・タイトル・年）が登録済みの書誌と一致すれば同じ文献にまとめる
    const resolvedDocumentId = documentId
      || (separateDocument ? '' : findLibraryMatch(library, { doi, author, title, year })?.documentId ?? '');
    onSave({
      documentId: resolvedDocumentId || undefined,
      author, title, year, page, pdf, roleType, relationTypes, addedComment,
      containerTitle: containerTitle || undefined,
      volume: volume || undefined,
      issue: issue || undefined,
      pages: pages || undefined,
      publisher: publisher || undefined,
      doi: doi || undefined,
      locators,
    });
  };

  const statusColor =
    fetchStatus === 'success' ? 'text-green-600 dark:text-green-400' :
    fetchStatus === 'error' || fetchStatus === 'unknown' ? 'text-red-500' :
    'text-[var(--text-secondary)]';

  return (
    <DialogWrapper isOpen={isOpen} onClose={onClose} width="w-[820px] max-w-[95vw]">
      <form className="flex flex-col gap-4">

        {/* 登録済みの書誌から選ぶ（プロジェクト内で一度登録した文献） */}
        {projectId && (
          <div className="p-3 rounded-lg bg-[var(--secondary-bg)] border border-[var(--border)]">
            <p className="text-sm font-semibold text-[var(--text-primary)] mb-2">
              登録済みの書誌から選ぶ
              <span className="ml-2 text-xs font-normal text-[var(--text-secondary)]">
                （このプロジェクトで {library.length} 件。文献の情報だけを入力します）
              </span>
            </p>
            <div className="relative">
              <input
                type="text"
                value={libraryQuery}
                onChange={(e) => { setLibraryQuery(e.target.value); setLibraryOpen(true); }}
                onFocus={() => setLibraryOpen(true)}
                onBlur={() => setTimeout(() => setLibraryOpen(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setLibraryOpen(false);
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (libraryMatches[0]) applyLibraryItem(libraryMatches[0]);
                  }
                }}
                placeholder={library.length > 0 ? '著者・タイトル・年・雑誌名・DOI で検索' : 'まだ登録された書誌はありません'}
                disabled={library.length === 0}
                className="input-field text-sm"
                style={{ marginTop: 0 }}
              />
              {libraryOpen && libraryMatches.length > 0 && (
                <ul className="absolute z-10 left-0 right-0 mt-1 max-h-72 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--card-bg)] shadow-lg">
                  {libraryMatches.map((b) => (
                    <li key={b.key}>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyLibraryItem(b)}
                        className="w-full text-left px-3 py-2 hover:bg-[var(--secondary-bg)]"
                      >
                        <span className="block text-sm text-[var(--text-primary)] line-clamp-1">
                          {b.author}{b.year ? ` (${b.year})` : ''} {b.title}
                        </span>
                        <span className="block text-xs text-[var(--text-secondary)] line-clamp-1">
                          {[b.containerTitle, b.doi ? `DOI: ${b.doi}` : ''].filter(Boolean).join(' · ')}
                          {b.usageCount > 1 ? `${b.containerTitle || b.doi ? ' · ' : ''}${b.usageCount} 件で使用` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {libraryMessage && <p className="text-xs mt-1.5 text-green-600 dark:text-green-400">{libraryMessage}</p>}
            {linkedLibraryItem && (
              <p className="text-xs mt-1.5 text-[var(--text-secondary)]">
                登録済みの「{linkedLibraryItem.title || linkedLibraryItem.author}」と同じ文献として扱います（RDF では同じ書誌ノードになります）。
                <button
                  type="button"
                  className="ml-2 underline hover:text-[var(--text-primary)]"
                  onClick={() => { setDocumentId(''); setSeparateDocument(true); setLibraryMessage(''); }}
                >
                  別の文献として登録
                </button>
              </p>
            )}
          </div>
        )}

        {/* Auto-fetch section */}
        <div className="p-3 rounded-lg bg-[var(--secondary-bg)] border border-[var(--border)]">
          <p className="text-sm font-semibold text-[var(--text-primary)] mb-2">自動取得（DOI / ISBN）</p>
          <div className="flex gap-2">
            <input
              type="text"
              value={identifier}
              onChange={(e) => { setIdentifier(e.target.value); setFetchStatus('idle'); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleFetch(); } }}
              placeholder="例: 10.1234/example または 978-4-XXXXXXXX-X"
              className="input-field mb-0 flex-1 text-sm"
            />
            <button
              type="button"
              onClick={handleFetch}
              disabled={!identifier.trim() || fetchStatus === 'loading'}
              className="px-3 py-1.5 text-sm font-medium rounded-md bg-[var(--primary)] text-white disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 transition-opacity flex-shrink-0"
            >
              {fetchStatus === 'loading' ? (
                <span className="flex items-center gap-1.5">
                  <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                  </svg>
                  取得中
                </span>
              ) : '取得'}
            </button>
          </div>
          {fetchMessage && (
            <p className={`text-xs mt-1.5 ${statusColor}`}>{fetchMessage}</p>
          )}
          {resourceType && (
            <p className="text-xs mt-1 text-[var(--text-secondary)]">
              資料種別: <span className="font-medium text-[var(--text-primary)]">{resourceType}</span>
            </p>
          )}
        </div>

        {/* ===== 文献の情報（同じ文献なら紐づけ先が違っても共通） ===== */}
        <section className="flex flex-col gap-3">
          <h3 className={sectionHeading}>文献の情報</h3>
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            <label className={fieldLabel}>
              著者 Author
              <input name="bibAuthor" value={author} onChange={(e) => setAuthor(e.target.value)} className={fieldInput} />
            </label>
            <label className={fieldLabel}>
              年 Year
              <input name="bibYear" value={year} onChange={(e) => setYear(e.target.value)} className={fieldInput} />
            </label>
          </div>
          <label className={fieldLabel}>
            タイトル Title
            <textarea name="bibTitle" value={title} onChange={(e) => setTitle(e.target.value)} className={`${fieldInput} resize-y min-h-16`} />
          </label>

          {/* 論文・章として掲載されている場合 */}
          <div className="flex flex-col gap-3 p-3 rounded-lg border border-[var(--border)]">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">掲載情報（論文・章の場合。任意）</p>
            <label className={fieldLabel}>
              雑誌名・収録書名
              <input value={containerTitle} onChange={(e) => setContainerTitle(e.target.value)} className={fieldInput} />
            </label>
            <div className="grid grid-cols-[6rem_6rem_1fr] gap-3">
              <label className={fieldLabel}>
                巻 Volume
                <input value={volume} onChange={(e) => setVolume(e.target.value)} className={fieldInput} />
              </label>
              <label className={fieldLabel}>
                号 Issue
                <input value={issue} onChange={(e) => setIssue(e.target.value)} className={fieldInput} />
              </label>
              <label className={fieldLabel}>
                掲載ページ範囲 Pages
                <input value={pages} onChange={(e) => setPages(e.target.value)} className={fieldInput} placeholder="論文が載っている範囲。例: 90-97" />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className={fieldLabel}>
                出版者 Publisher
                <input value={publisher} onChange={(e) => setPublisher(e.target.value)} className={fieldInput} />
              </label>
              <label className={fieldLabel}>
                DOI
                <input value={doi} onChange={(e) => setDoi(e.target.value)} className={fieldInput} placeholder="例: 10.1234/example" />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className={fieldLabel}>
              Web ページ URL
              <input name="bibPage" value={page} onChange={(e) => setPage(e.target.value)} className={fieldInput} placeholder="https://..." />
            </label>
            <label className={fieldLabel}>
              PDF URL
              <input name="bibPDF" value={pdf} onChange={(e) => setPdf(e.target.value)} className={fieldInput} placeholder="https://..." />
            </label>
          </div>

          {/* 文書タイプ */}
          <div>
            <p className={fieldLabel}>文書タイプ Document Type</p>
            <div className="grid grid-cols-3 gap-2 mt-1">
              {ROLE_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                    roleType === opt.value
                      ? 'border-[var(--primary)] bg-blue-50 dark:bg-blue-900/20'
                      : 'border-[var(--border)] hover:bg-[var(--secondary-bg)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="bibRoleType"
                    value={opt.value}
                    checked={roleType === opt.value}
                    onChange={() => setRoleType(opt.value)}
                    className="mt-0.5 accent-[var(--primary)]"
                  />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text-primary)]">{opt.label}</p>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">{opt.description}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </section>

        {/* ===== この紐づけの情報（このアノテーションと文献の関係。紐づけごとに違う） ===== */}
        <section className="flex flex-col gap-3 p-4 rounded-lg bg-[var(--secondary-bg)] border border-[var(--border)]">
          <h3 className={sectionHeading}>このアノテーションとの関係</h3>

          {/* 該当箇所：種類つき・順序つき。文献の掲載ページ範囲（上の Pages）とは別 */}
          <div>
            <p className={fieldLabel}>該当箇所</p>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5 mb-2">
              文献の中で、このアノテーションに関わる記述がある箇所。範囲や枝番は「箇所」にそのまま書きます。
            </p>
            {locators.length > 0 && (
              <div className="grid grid-cols-[9rem_1fr_2rem] gap-x-2 gap-y-2 items-center">
                <span className="text-xs text-[var(--text-secondary)]">種類</span>
                <span className="text-xs text-[var(--text-secondary)]">箇所（番号・範囲）</span>
                <span />
                {locators.map((loc, i) => (
                  <React.Fragment key={i}>
                    <select
                      value={loc.type}
                      onChange={(e) => setLocators((prev) => prev.map((l, j) => (j === i ? { ...l, type: e.target.value as LocatorType } : l)))}
                      className="w-full text-sm"
                      title={getLocatorType(loc.type)?.description}
                      aria-label={`該当箇所 ${i + 1} の種類`}
                    >
                      {LOCATOR_TYPES.map((t) => (
                        <option key={t.id} value={t.id} title={t.description}>{t.label}</option>
                      ))}
                    </select>
                    <input
                      value={loc.value}
                      onChange={(e) => setLocators((prev) => prev.map((l, j) => (j === i ? { ...l, value: e.target.value } : l)))}
                      className={fieldInput}
                      style={{ marginTop: 0 }}
                      placeholder={`例: ${getLocatorType(loc.type)?.example ?? ''}`}
                      aria-label={`該当箇所 ${i + 1} の箇所`}
                    />
                    <button
                      type="button"
                      onClick={() => setLocators((prev) => prev.filter((_, j) => j !== i))}
                      className="text-red-500 hover:text-red-700 text-lg leading-none"
                      title="この箇所を削除"
                      aria-label={`該当箇所 ${i + 1} を削除`}
                    >
                      ×
                    </button>
                  </React.Fragment>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between mt-2">
              <button
                type="button"
                onClick={() => setLocators((prev) => [...prev, { type: prev.length === 0 ? 'page' : prev[prev.length - 1].type, value: '' }])}
                className="text-sm text-[var(--primary)] hover:underline"
              >
                ＋ 箇所を追加
              </button>
              {formatLocators(locators) && (
                <span className="text-xs text-[var(--text-secondary)]">表示: {formatLocators(locators)}</span>
              )}
            </div>
          </div>

          {/* 関係性プロパティ */}
          <div>
            <p className={fieldLabel}>関係 Relation Type <span className="text-xs font-normal text-[var(--text-secondary)]">（複数選択可）</span></p>
            <div className="mt-1">
              <RelationTypeSelector
                nodes={bibNodes}
                selected={relationTypes}
                onChange={(vals) => setRelationTypes(vals as BibliographicRelationType[])}
              />
            </div>
          </div>

          {/* 付与者コメント */}
          <label className={fieldLabel}>
            コメント Comment <span className="text-xs font-normal text-[var(--text-secondary)]">（任意）この書誌を紐づける理由・補足</span>
            <input
              value={addedComment}
              onChange={(e) => setAddedComment(e.target.value)}
              placeholder="例: 第3章が特に関連する"
              className={fieldInput}
            />
          </label>
        </section>

        <div className="flex justify-end gap-3">
          <button type="button" onClick={handleSave} className="btn-info">Save</button>
          <button type="button" onClick={onClose} className="btn-primary">Close</button>
        </div>
      </form>
    </DialogWrapper>
  );
};

export default BibliographyDialog;
