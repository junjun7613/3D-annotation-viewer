'use client';

import { useEffect, useState } from 'react';
import { useAuthState } from 'react-firebase-hooks/auth';
import { auth } from '@/lib/firebase/firebase';
import { fetchMemberDisplayName } from '@/lib/services/regions';

/** `${projectId}/${uid}` → 表示名の取得結果（セッション中は使い回す） */
const nameCache = new Map<string, Promise<string | null>>();

const lookup = (uid: string, projectId: string | undefined) => {
  const key = `${projectId ?? ''}/${uid}`;
  let p = nameCache.get(key);
  if (!p) {
    p = fetchMemberDisplayName(uid, projectId);
    nameCache.set(key, p);
  }
  return p;
};

interface Props {
  /** 作成者の uid */
  uid?: string | null;
  /** 名前を引くプロジェクト（アノテーション・領域の researchProjectId）。そのメンバー情報の displayName を使う */
  projectId?: string | null;
  className?: string;
  /** 本人のときの強調クラス */
  selfClassName?: string;
}

/**
 * 作成者の名前。本人なら「あなた」、プロジェクトのメンバー情報から表示名が引ければその名前、
 * 引けなければ（閲覧者がそのプロジェクトのメンバーでない・旧データ）uid の先頭 8 文字。
 * マウスを重ねると uid 全体を出す。
 */
export default function CreatorName({ uid, projectId, className = '', selfClassName = '' }: Props) {
  const [user] = useAuthState(auth);
  const [name, setName] = useState<string | null>(null);
  const isSelf = !!uid && uid === user?.uid;

  useEffect(() => {
    setName(null);
    if (!uid || isSelf) return;
    let cancelled = false;
    lookup(uid, projectId ?? undefined).then((n) => { if (!cancelled) setName(n); });
    return () => { cancelled = true; };
  }, [uid, projectId, isSelf]);

  if (!uid) return <span className={className}>不明</span>;
  return (
    <span className={`${className} ${isSelf ? selfClassName : ''}`} title={`uid: ${uid}`}>
      {isSelf ? 'あなた' : name ?? `${uid.slice(0, 8)}…`}
    </span>
  );
}
