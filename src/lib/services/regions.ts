import { collection, deleteDoc, doc, getDoc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import db from '@/lib/firebase/firebase';
import { encodeManifestUrl } from './objectMetadata';
import type { Region, TeiElementMappingMap } from '@/types/main';

export type DeleteRegionResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'annotations_remain' | 'tei_references_remain' };

/**
 * 領域ノードを削除する。以下の条件をすべて満たす場合のみ削除:
 *  - region が存在し、creator === uid か、ownerProjectId が region の researchProjectId と一致
 *    （呼び出し側が owner のときだけ ownerProjectId を渡す。Firestore ルールと一致）
 *  - test コレクションに regionId 参照が 0 件
 *  - 同マニフェストの TEI element mapping に regionId 参照が 0 件
 */
export async function deleteRegionIfUnused(
  regionId: string,
  uid: string,
  ownerProjectId: string | null = null,
): Promise<DeleteRegionResult> {
  const regionRef = doc(db, 'regions', regionId);
  const regionSnap = await getDoc(regionRef);
  if (!regionSnap.exists()) return { ok: false, reason: 'not_found' };

  const region = regionSnap.data() as { creator?: string; target_manifest?: string; researchProjectId?: string };
  const isCreator = region.creator === uid;
  const isRegionProjectOwner = !!ownerProjectId && region.researchProjectId === ownerProjectId;
  if (!isCreator && !isRegionProjectOwner) return { ok: false, reason: 'forbidden' };

  // アノテーション参照チェック（プロジェクト横断・全ユーザー）
  const annQuery = query(collection(db, 'test'), where('regionId', '==', regionId));
  const annSnap = await getDocs(annQuery);
  if (!annSnap.empty) return { ok: false, reason: 'annotations_remain' };

  // TEI element mapping 参照チェック（該当マニフェスト内のみ）
  if (region.target_manifest) {
    const metaRef = doc(db, 'manifest_metadata', encodeManifestUrl(region.target_manifest));
    const metaSnap = await getDoc(metaRef);
    if (metaSnap.exists()) {
      const mappings = (metaSnap.data().tei_element_mappings ?? {}) as TeiElementMappingMap;
      const referenced = Object.values(mappings).some((m) => m?.regionId === regionId);
      if (referenced) return { ok: false, reason: 'tei_references_remain' };
    }
  }

  await deleteDoc(regionRef);
  return { ok: true };
}

export type UpdateRegionResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'type_mismatch' };

/**
 * 領域ノードの位置・形（selector）を更新する。領域の作成者のみ（Firestore ルールと一致）。
 * 種類（点／ポリゴン／矩形）は変えられない。座標の正は regions で、アノテーションに複製された
 * `data.target.selector` は作成時点のまま（IIIF・RDF 出力は regions を参照する）。
 */
export async function updateRegionSelector(
  regionId: string,
  uid: string,
  selector: Region['selector'],
): Promise<UpdateRegionResult> {
  const regionRef = doc(db, 'regions', regionId);
  const snap = await getDoc(regionRef);
  if (!snap.exists()) return { ok: false, reason: 'not_found' };
  const region = snap.data() as Partial<Region>;
  if (region.creator !== uid) return { ok: false, reason: 'forbidden' };
  if (region.selector?.type !== selector.type) return { ok: false, reason: 'type_mismatch' };
  // Firestore は undefined を受け付けないので落とす
  const clean = Object.fromEntries(Object.entries(selector).filter(([, v]) => v !== undefined));
  await updateDoc(regionRef, { selector: clean, updatedAt: Date.now() });
  return { ok: true };
}

/**
 * 領域・アノテーションの作成者の表示名。所属プロジェクトのメンバー情報（displayName）から引く。
 * 閲覧者がそのプロジェクトのメンバーでなければルールで読めないので null（名前は公開しない）。
 */
export async function fetchMemberDisplayName(creator: string, projectId: string | undefined): Promise<string | null> {
  if (!projectId) return null;
  try {
    const snap = await getDoc(doc(db, 'projects', projectId, 'members', creator));
    return snap.exists() ? ((snap.data().displayName as string | undefined) ?? null) : null;
  } catch {
    return null;
  }
}

/** 領域ノードを編集できるか（作成者のみ） */
export const canEditRegion = (region: { creator?: string } | null | undefined, uid: string | null | undefined) =>
  !!uid && !!region && region.creator === uid;
