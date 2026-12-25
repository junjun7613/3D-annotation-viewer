import { collection, doc, getDoc, getDocs, query, where, type DocumentData } from 'firebase/firestore';
import db from '@/lib/firebase/firebase';
import type { InfoPanelContent, RegionPanelContent } from '@/types/main';

/** test コレクションのドキュメントを詳細パネル用の形に変換する */
export function toInfoPanelContent(id: string, a: DocumentData): InfoPanelContent {
  return {
    id,
    creator: a.creator ?? '',
    createdAt: a.createdAt ?? undefined,
    researchProjectId: a.researchProjectId ?? undefined,
    title: a.data?.body?.label ?? '',
    description: a.data?.body?.value ?? '',
    media: a.media ?? [],
    wikidata: a.wikidata ?? [],
    bibliography: a.bibliography ?? [],
    tags: a.tags ?? [],
    relatedAnnotations: a.relatedAnnotations ?? [],
  };
}

/**
 * 領域ノードに紐づくアノテーションを取得する。
 * showAllProjects が true か pid がない場合は全プロジェクト分を返す。
 */
export async function fetchRegionAnnotations(
  regionId: string,
  pid: string | null,
  showAllProjects: boolean,
): Promise<InfoPanelContent[]> {
  const q = (!showAllProjects && pid)
    ? query(collection(db, 'test'), where('regionId', '==', regionId), where('researchProjectId', '==', pid))
    : query(collection(db, 'test'), where('regionId', '==', regionId));
  const snap = await getDocs(q);
  return snap.docs.map((d) => toInfoPanelContent(d.id, d.data()));
}

/**
 * クリック位置に重なっている領域群から領域パネルの内容を作る。
 * regionIds[0] を選択状態にし、2 件以上なら切り替え用に overlapping を付ける。
 */
export async function buildRegionPanel(
  regionIds: string[],
  pid: string | null,
  showAllProjects: boolean,
  selectedRegionId: string = regionIds[0],
): Promise<RegionPanelContent> {
  const lists = await Promise.all(regionIds.map((rid) => fetchRegionAnnotations(rid, pid, showAllProjects)));
  const idx = Math.max(0, regionIds.indexOf(selectedRegionId));
  const regionSnap = await getDoc(doc(db, 'regions', regionIds[idx]));
  const r = regionSnap.exists() ? regionSnap.data() : undefined;
  const panel: RegionPanelContent = {
    regionId: regionIds[idx],
    annotations: lists[idx],
    ...(r?.creator ? { regionCreator: r.creator as string } : {}),
    ...(r?.createdAt ? { regionCreatedAt: r.createdAt as number } : {}),
    ...(r?.researchProjectId ? { regionProjectId: r.researchProjectId as string } : {}),
  };
  if (regionIds.length > 1) {
    panel.overlapping = regionIds.map((rid, i) => ({
      regionId: rid,
      label: lists[i][0]?.title || '(アノテーションなし)',
      count: lists[i].length,
    }));
  }
  return panel;
}

/** アノテーション一覧から飛ぶ先の情報（詳細パネルの内容と、それが載る領域・キャンバス） */
export async function fetchAnnotationTarget(annotationId: string): Promise<{
  panel: InfoPanelContent;
  regionId: string | null;
  canvasId: string | null;
} | null> {
  const snap = await getDoc(doc(db, 'test', annotationId));
  if (!snap.exists()) return null;
  const a = snap.data();
  let canvasId: string | null = a.target_canvas || null;
  const regionId: string | null = a.regionId || null;
  if (regionId && !canvasId) {
    const r = await getDoc(doc(db, 'regions', regionId));
    if (r.exists()) canvasId = r.data().target_canvas || null;
  }
  return { panel: toInfoPanelContent(snap.id, a), regionId, canvasId };
}
