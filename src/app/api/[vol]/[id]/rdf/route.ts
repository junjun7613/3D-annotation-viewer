import { NextResponse } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase/admin';
import { decodeSlug, createSlug } from '@/utils/converter';
import { buildTurtle } from '@/utils/rdf';
import type { NewAnnotation, ObjectMetadata, Project } from '@/types/main';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ vol: string; id: string }> }
) {
  const { id } = await params;
  const manifestId = decodeSlug(id);

  const url = new URL(request.url);
  const pid = url.searchParams.get('pid');
  // scope=shared : pid プロジェクトのアノテに加え、同一 regionId を持つ
  //                他の public プロジェクトのアノテも併せて出力する
  const scope = url.searchParams.get('scope');

  // ----- 認証 (Bearer ID Token) を先に試みる。任意：private 判定に必要なら 401 を返す。
  let callerUid: string | null = null;
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decoded = await getAuth().verifyIdToken(authHeader.slice('Bearer '.length));
      callerUid = decoded.uid;
    } catch {
      // トークン不正は無視（未認証として扱う）
      callerUid = null;
    }
  }

  // ----- pid 指定時：プロジェクト存在チェック + private なら member 必須
  if (pid) {
    const pjSnap = await db.collection('projects').doc(pid).get();
    if (!pjSnap.exists) {
      return new NextResponse('project not found', { status: 404, headers: CORS_HEADERS });
    }
    const visibility = (pjSnap.data() as { visibility?: string }).visibility ?? 'private';
    if (visibility === 'private') {
      if (!callerUid) {
        return new NextResponse('unauthenticated', { status: 401, headers: CORS_HEADERS });
      }
      const memberSnap = await db.doc(`projects/${pid}/members/${callerUid}`).get();
      if (!memberSnap.exists) {
        return new NextResponse('forbidden: not a member', { status: 403, headers: CORS_HEADERS });
      }
    }
  }

  // ----- 全件出力 (pid 無し) のときに private を弾くため、public プロジェクト集合を先に取る
  let publicProjectIds: Set<string> | null = null;
  if (!pid) {
    const pubSnap = await db.collection('projects').where('visibility', '==', 'public').get();
    publicProjectIds = new Set(pubSnap.docs.map((d) => d.id));
  }

  // ----- アノテーション取得
  const baseQuery = db.collection('test').where('target_manifest', '==', manifestId);
  const annotationsSnap = pid
    ? await baseQuery.where('researchProjectId', '==', pid).get()
    : await baseQuery.get();
  const objectMetadataDoc = await db
    .collection('manifest_metadata')
    .doc(createSlug(manifestId))
    .get();

  const allDocs = annotationsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

  // 全件出力時 / scope=shared：private プロジェクト所属のアノテを除外するため
  // public プロジェクト集合を事前取得
  if (!pid || scope === 'shared') {
    if (!publicProjectIds) {
      const pubSnap = await db.collection('projects').where('visibility', '==', 'public').get();
      publicProjectIds = new Set(pubSnap.docs.map((d) => d.id));
    }
  }

  // 全件出力時：private プロジェクト所属のアノテを除外
  let visibleDocs = !pid && publicProjectIds
    ? allDocs.filter((d) => {
        const rpid = (d as Record<string, unknown>).researchProjectId as string | undefined;
        // researchProjectId 欠落（過渡期データ）は出力する（旧 RDF と互換）。
        // private に属していたら除外。
        return !rpid || publicProjectIds!.has(rpid);
      })
    : allDocs;

  // ----- scope=shared : 同一 regionId を共有する他 public プロジェクトのアノテを追加
  if (pid && scope === 'shared' && publicProjectIds) {
    const regionIds = Array.from(new Set(
      allDocs
        .map((d) => (d as Record<string, unknown>).regionId as string | undefined)
        .filter((v): v is string => !!v)
    ));
    if (regionIds.length > 0) {
      // Firestore `in` クエリは最大 30 件 → 30 件単位でチャンク
      const chunks: string[][] = [];
      for (let i = 0; i < regionIds.length; i += 30) {
        chunks.push(regionIds.slice(i, i + 30));
      }
      const seenIds = new Set(allDocs.map((d) => (d as { id: string }).id));
      const extraDocs: Array<{ id: string } & Record<string, unknown>> = [];
      for (const chunk of chunks) {
        const snap = await db.collection('test')
          .where('target_manifest', '==', manifestId)
          .where('regionId', 'in', chunk)
          .get();
        snap.docs.forEach((doc) => {
          if (seenIds.has(doc.id)) return;
          const data = doc.data() as Record<string, unknown>;
          const rpid = data.researchProjectId as string | undefined;
          // 同一プロジェクト分は既に拾い済み（researchProjectId == pid は seenIds で除外可能だが念のため）
          if (rpid === pid) return;
          // public プロジェクトのみ採用（researchProjectId 欠落データは安全側で除外）
          if (!rpid || !publicProjectIds!.has(rpid)) return;
          seenIds.add(doc.id);
          extraDocs.push({ id: doc.id, ...data });
        });
      }
      visibleDocs = [...visibleDocs, ...extraDocs];
    }
  }

  // isObjectLevel アノテーションと通常アノテーションを分離
  const objectLevelDocs = visibleDocs.filter((d) => (d as Record<string, unknown>).isObjectLevel);
  const annotations = visibleDocs.filter((d) => !(d as Record<string, unknown>).isObjectLevel) as NewAnnotation[];

  // objectMetadata: manifest_metadata の location + isObjectLevel アノテーションのリソースをマージ
  let objectMetadata: ObjectMetadata | null = null;
  const metaBase: Partial<ObjectMetadata> = {};
  if (objectMetadataDoc.exists) {
    const d = objectMetadataDoc.data()!;
    metaBase.location = d.location;
  }
  if (objectLevelDocs.length > 0 || objectMetadataDoc.exists) {
    // 各リソースにマージ元のアノテーション ID を付ける（E13 の P17 で紐づけの文脈を示すため）
    const mergeFrom = <K extends 'media' | 'wikidata' | 'bibliography'>(key: K) =>
      objectLevelDocs.flatMap((d) =>
        (((d as Record<string, unknown>)[key] as ObjectMetadata[K] | undefined) ?? [])
          .map((item) => ({ ...item, sourceAnnotationId: d.id }))
      ) as ObjectMetadata[K];
    objectMetadata = {
      manifest_url: manifestId,
      media: mergeFrom('media'),
      wikidata: mergeFrom('wikidata'),
      bibliography: mergeFrom('bibliography'),
      location: metaBase.location,
      objectAnnotations: objectLevelDocs.map((d) => {
        const data = d as Record<string, unknown>;
        return {
          id: d.id,
          creator: data.creator as string | undefined,
          createdAt: data.createdAt as number | undefined,
          researchProjectId: data.researchProjectId as string | undefined,
        };
      }),
    };
  }

  // ----- 出力対象のアノテーションが参照する researchProjectId の集合からプロジェクトを取得
  //       private プロジェクトはここまでのフィルタで visibleDocs に残らないが、
  //       念のため visibility=public のもののみ採用する。
  const referencedProjectIds = Array.from(new Set(
    visibleDocs
      .map((d) => (d as Record<string, unknown>).researchProjectId as string | undefined)
      .filter((v): v is string => !!v)
  ));
  const projects: Project[] = [];
  if (referencedProjectIds.length > 0) {
    const chunks: string[][] = [];
    for (let i = 0; i < referencedProjectIds.length; i += 30) {
      chunks.push(referencedProjectIds.slice(i, i + 30));
    }
    for (const chunk of chunks) {
      const snap = await db.collection('projects')
        .where(FieldPath.documentId(), 'in', chunk)
        .get();
      snap.docs.forEach((doc) => {
        const data = doc.data() as Project;
        if (data.visibility !== 'public') return;
        projects.push({ ...data, id: doc.id });
      });
    }
  }

  // 領域ノードの座標は regions が正（領域の作成者が編集できる）。アノテーションに複製された
  // selector は作成時点のまま古くなりうるので、RDF でも regions のものを使う。
  const regionIds = [...new Set(
    annotations.map((a) => (a as unknown as Record<string, unknown>).regionId as string | undefined).filter(Boolean)
  )] as string[];
  const regionsMap = new Map<string, Record<string, unknown>>();
  if (regionIds.length > 0) {
    const regionSnaps = await db.getAll(...regionIds.map((rid) => db.collection('regions').doc(rid)));
    regionSnaps.forEach((snap) => {
      if (snap.exists) regionsMap.set(snap.id, snap.data() as Record<string, unknown>);
    });
  }

  const turtle = buildTurtle(manifestId, annotations, objectMetadata, projects, regionsMap);

  return new NextResponse(turtle, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'text/turtle; charset=utf-8',
    },
  });
}

export async function OPTIONS() {
  return new Response(null, { status: 200, headers: CORS_HEADERS });
}
