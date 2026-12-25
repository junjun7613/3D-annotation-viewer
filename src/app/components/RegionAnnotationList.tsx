'use client';

import React, { useEffect, useState } from 'react';
import { FaPlus, FaLink, FaTrashAlt, FaDrawPolygon } from 'react-icons/fa';
import type { InfoPanelContent, AnnotationRelationType, AnnotationRelation } from '@/types/main';
import ForeignProjectBadge from '@/app/components/ForeignProjectBadge';
import { fetchRegionCreatorName } from '@/lib/services/regions';

const RELATION_OPTIONS: { value: AnnotationRelationType; label: string; color: string }[] = [
  { value: 'supports',    label: '支持',  color: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
  { value: 'challenges',  label: '批判',  color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  { value: 'supplements', label: '補足',  color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
];

interface Props {
  regionId: string;
  annotations: InfoPanelContent[];
  onSelect: (annotation: InfoPanelContent) => void;
  onAddNew: () => void;
  onAddRelation?: (fromId: string, relation: AnnotationRelation) => void;
  existingRelations?: Record<string, AnnotationRelation[]>; // annotationId → relations
  /** 現プロジェクト ID。これと異なる researchProjectId を持つアノテはバッジ + read-only として扱う */
  currentProjectId?: string | null;
  /** 領域ノードを削除できる場合（作成者本人 かつ アノテーション 0 件）に true */
  canDelete?: boolean;
  /** 削除ボタン押下時のハンドラ。呼び出し側で確認ダイアログ・実削除・panel クローズを行う */
  onDeleteRegion?: () => void;
  /** クリック位置に重なっていた領域の候補（2 件以上のときだけ切り替え UI を出す） */
  overlapping?: { regionId: string; label: string; count: number }[];
  /** 重なり候補から別の領域を選んだとき */
  onSwitchRegion?: (regionId: string) => void;
  /** 領域の位置・形を編集できる場合（領域の作成者本人）に true */
  canEditGeometry?: boolean;
  /** 「位置・形を編集」ボタン押下時 */
  onEditGeometry?: () => void;
  /** この領域を編集中 */
  isEditingGeometry?: boolean;
  /** 領域ノードの作成者 uid・作成日時・作成時のプロジェクト */
  regionCreator?: string;
  regionCreatedAt?: number;
  regionProjectId?: string;
  /** ログイン中のユーザー（作成者が本人なら「あなた」と出す） */
  currentUid?: string | null;
}

export default function RegionAnnotationList({
  regionId, annotations, onSelect, onAddNew, onAddRelation, existingRelations = {}, currentProjectId = null,
  canDelete = false, onDeleteRegion, overlapping, onSwitchRegion,
  canEditGeometry = false, onEditGeometry, isEditingGeometry = false,
  regionCreator, regionCreatedAt, regionProjectId, currentUid = null,
}: Props) {
  // 作成者の表示名（作成時のプロジェクトのメンバーなら引ける。引けなければ uid の先頭）
  const [creatorName, setCreatorName] = useState<string | null>(null);
  useEffect(() => {
    setCreatorName(null);
    if (!regionCreator || regionCreator === currentUid) return;
    let cancelled = false;
    fetchRegionCreatorName(regionCreator, regionProjectId).then((name) => {
      if (!cancelled) setCreatorName(name);
    });
    return () => { cancelled = true; };
  }, [regionCreator, regionProjectId, currentUid]);
  const isOwnRegion = !!regionCreator && regionCreator === currentUid;
  const creatorLabel = !regionCreator
    ? '不明'
    : isOwnRegion
    ? 'あなた'
    : creatorName ?? `${regionCreator.slice(0, 8)}…`;

  const [relatingFrom, setRelatingFrom] = useState<string | null>(null);
  const [selectedRelation, setSelectedRelation] = useState<AnnotationRelationType>('supports');
  const [relationComment, setRelationComment] = useState('');
  const [expandedRelation, setExpandedRelation] = useState<string | null>(null); // "annId-index"

  const handleAddRelation = (toAnnotation: InfoPanelContent) => {
    if (!relatingFrom || !onAddRelation) return;
    onAddRelation(relatingFrom, {
      annotationId: toAnnotation.id,
      relation: selectedRelation,
      comment: relationComment.trim() || undefined,
    });
    setRelatingFrom(null);
    setRelationComment('');
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wide">領域ノード</p>
          <p className="text-xs text-[var(--text-secondary)] font-mono mt-0.5 opacity-60">{regionId}</p>
          <p className="flex flex-wrap items-center gap-1 text-xs text-[var(--text-secondary)] mt-1">
            <span>作成者:</span>
            <span
              className={isOwnRegion ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-[var(--text-primary)]'}
              title={regionCreator ? `uid: ${regionCreator}` : undefined}
            >
              {creatorLabel}
            </span>
            {regionCreatedAt && (
              <>
                <span className="opacity-40">·</span>
                <span>{new Date(regionCreatedAt).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
              </>
            )}
            {regionProjectId && regionProjectId !== currentProjectId && (
              <ForeignProjectBadge projectId={regionProjectId} />
            )}
          </p>
          {currentUid && regionCreator && !isOwnRegion && (
            <p className="text-[11px] text-[var(--text-secondary)] opacity-70 mt-0.5">
              位置・形の編集は作成者のみ
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {canEditGeometry && onEditGeometry && (
            <button
              onClick={onEditGeometry}
              disabled={isEditingGeometry}
              title="この領域の位置・形を編集（領域の作成者のみ）"
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-amber-400 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-900/20 disabled:opacity-50 transition-colors"
            >
              <FaDrawPolygon size={10} />
              {isEditingGeometry ? '編集中' : '位置・形を編集'}
            </button>
          )}
          {annotations.length === 0 && canDelete && onDeleteRegion && (
            <button
              onClick={onDeleteRegion}
              title="この領域ノードを削除"
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
            >
              <FaTrashAlt size={10} />
              領域を削除
            </button>
          )}
          <button
            onClick={onAddNew}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--primary)] text-white hover:opacity-90 transition-opacity"
          >
            <FaPlus size={10} />
            新規アノテーション
          </button>
        </div>
      </div>

      {/* 重なっている領域の切り替え */}
      {overlapping && overlapping.length > 1 && onSwitchRegion && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-[var(--text-secondary)]">
            この位置には {overlapping.length} 個の領域が重なっています
          </p>
          <div className="flex flex-wrap gap-1.5">
            {overlapping.map((o, i) => {
              const active = o.regionId === regionId;
              return (
                <button
                  key={o.regionId}
                  type="button"
                  onClick={() => { if (!active) onSwitchRegion(o.regionId); }}
                  title={o.regionId}
                  className={`max-w-[14rem] truncate px-2.5 py-1 text-xs rounded-full border transition-colors ${
                    active
                      ? 'bg-[var(--primary)] text-white border-[var(--primary)]'
                      : 'border-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--secondary-bg)]'
                  }`}
                >
                  {i + 1}. {o.label}{o.count > 1 ? ` 他${o.count - 1}件` : ''}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 関係付け中の案内 */}
      {relatingFrom && (
        <div className="p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/10 flex flex-col gap-2">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
            「{annotations.find(a => a.id === relatingFrom)?.title || '（タイトルなし）'}」から関係を付与する先を選択してください
            <span className="ml-1 font-normal opacity-70">（他プロジェクトのアノテも選択可・参照のみ記録されます）</span>
          </p>
          <div className="flex gap-2">
            {RELATION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setSelectedRelation(opt.value)}
                className={`px-2.5 py-1 text-xs rounded-full border-2 transition-colors ${
                  selectedRelation === opt.value
                    ? `${opt.color} border-current font-semibold`
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--secondary-bg)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={relationComment}
            onChange={(e) => setRelationComment(e.target.value)}
            placeholder="補足コメント（任意）"
            className="input-field mb-0 text-xs"
          />
          <button
            type="button"
            onClick={() => { setRelatingFrom(null); setRelationComment(''); }}
            className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] self-end"
          >
            キャンセル
          </button>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {annotations.length === 0 && (
          <p className="text-sm text-[var(--text-secondary)] py-2">アノテーションがありません。</p>
        )}
        {annotations.map((ann) => {
          const isForeign =
            currentProjectId !== null &&
            ann.researchProjectId !== undefined &&
            ann.researchProjectId !== currentProjectId;
          const isSource = relatingFrom === ann.id;
          // 方針 A (片方向 cross-project): from が自プロジェクトの relation であれば、
          // to は他プロジェクトでも可（書き込みは from 側のみ、rules はそれを許容）。
          const isTarget = relatingFrom !== null && relatingFrom !== ann.id;
          const relations = existingRelations[ann.id] ?? [];

          return (
            <div key={ann.id} className="flex flex-col gap-1">
              <div className="flex items-stretch gap-1">
                {/* メインカード */}
                <button
                  onClick={() => isTarget ? handleAddRelation(ann) : onSelect(ann)}
                  className={`flex-1 text-left flex flex-col gap-1.5 p-3 rounded-lg border transition-colors group ${
                    isSource
                      ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/10'
                      : isTarget
                      ? 'border-[var(--primary)] bg-blue-50 dark:bg-blue-900/10 cursor-pointer'
                      : isForeign
                      ? 'border-[var(--border)] bg-[var(--secondary-bg)]/40 hover:border-[var(--primary)]'
                      : 'border-[var(--border)] hover:border-[var(--primary)] hover:bg-blue-50 dark:hover:bg-blue-900/10'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <p className={`text-sm font-medium truncate flex-1 ${
                      isTarget ? 'text-[var(--primary)]' : 'text-[var(--text-primary)] group-hover:text-[var(--primary)]'
                    }`}>
                      {isTarget && <span className="mr-1">→</span>}
                      {ann.title || '（タイトルなし）'}
                    </p>
                    {isForeign && ann.researchProjectId && (
                      <ForeignProjectBadge projectId={ann.researchProjectId} />
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <span>{ann.creator}</span>
                    {ann.createdAt && (
                      <>
                        <span className="opacity-40">·</span>
                        <span>{new Date(ann.createdAt).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                      </>
                    )}
                  </div>
                  <div className="flex gap-2 text-xs text-[var(--text-secondary)]">
                    {ann.wikidata.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">
                        Linked Data: {ann.wikidata.length}
                      </span>
                    )}
                    {ann.bibliography.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300">
                        Bibliography: {ann.bibliography.length}
                      </span>
                    )}
                    {ann.media.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">
                        Media: {ann.media.length}
                      </span>
                    )}
                  </div>
                </button>

                {/* 関係付けボタン（他アノテーションが存在する場合のみ・自プロジェクトのみ） */}
                {onAddRelation && annotations.length > 1 && !relatingFrom && !isForeign && (
                  <button
                    type="button"
                    onClick={() => { setRelatingFrom(ann.id); setSelectedRelation('supports'); }}
                    title="他のアノテーションと関係を付与"
                    className="flex-shrink-0 w-8 flex items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--primary)] hover:border-[var(--primary)] transition-colors"
                  >
                    <FaLink size={11} />
                  </button>
                )}
              </div>

              {/* 既存の関係表示 */}
              {relations.length > 0 && (
                <div className="ml-3 flex flex-col gap-0.5">
                  {relations.map((rel, i) => {
                    const target = annotations.find(a => a.id === rel.annotationId);
                    const opt = RELATION_OPTIONS.find(o => o.value === rel.relation);
                    const key = `${ann.id}-${i}`;
                    const isExpanded = expandedRelation === key;
                    const targetIsForeign =
                      !!target &&
                      currentProjectId !== null &&
                      target.researchProjectId !== undefined &&
                      target.researchProjectId !== currentProjectId;
                    return (
                      <div key={i} className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                          <button
                            type="button"
                            onClick={() => setExpandedRelation(isExpanded ? null : key)}
                            className={`px-1.5 py-0.5 rounded-full text-xs transition-opacity ${opt?.color} ${rel.comment ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
                            title={rel.comment ? (isExpanded ? 'コメントを閉じる' : 'コメントを表示') : undefined}
                          >
                            {opt?.label}
                          </button>
                          <span>→</span>
                          <span className="truncate">{target?.title || rel.annotationId}</span>
                          {targetIsForeign && target?.researchProjectId && (
                            <ForeignProjectBadge projectId={target.researchProjectId} />
                          )}
                          {rel.comment && (
                            <span className="opacity-40 text-xs">{isExpanded ? '▲' : '▼'}</span>
                          )}
                        </div>
                        {isExpanded && rel.comment && (
                          <div className="ml-6 text-xs text-[var(--text-secondary)] bg-[var(--secondary-bg)] rounded px-2 py-1 italic">
                            {rel.comment}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
