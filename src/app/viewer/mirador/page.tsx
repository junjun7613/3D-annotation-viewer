'use client';

// Mirador 4 ビューア（IIIF マニフェストの表示確認用）
//
// URL: /viewer/mirador?manifest=<manifest URL>[&canvas=<canvas id>][&highlight=0]
//
// - projectmirador.org/embed は古い版で、Canvas 寸法と画像実寸が異なるマニフェスト
//   （例: Canvas 3000px / 画像 5977px）の 2D アノテーション位置が縮んで描画される。
//   4.3.0 で正しく描画されることを確認済みのため、版を固定して CDN から読み込む。
// - 自サイトの API（/api/...）への要求にはサインイン中ユーザーの ID トークンを付与する。
//   これにより private プロジェクトの出力マニフェスト（?pid=...）も表示できる。
// - Mirador の UMD ビルドは自前の React を同梱しているため、アプリの React とは独立に動く。

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAuthState } from 'react-firebase-hooks/auth';
import { auth } from '@/lib/firebase/firebase';

const MIRADOR_VERSION = '4.3.0';
const MIRADOR_SRC = `https://cdn.jsdelivr.net/npm/mirador@${MIRADOR_VERSION}/dist/mirador.min.js`;

type MiradorInstance = { unmount?: () => void };
type MiradorGlobal = { viewer: (config: Record<string, unknown>) => MiradorInstance };
type RequestOptions = { headers?: Record<string, string> } & Record<string, unknown>;

let miradorScriptPromise: Promise<MiradorGlobal> | null = null;

// Mirador の UMD スクリプトを一度だけ読み込み、グローバルの Mirador を返す
function loadMirador(): Promise<MiradorGlobal> {
  const w = window as unknown as { Mirador?: MiradorGlobal };
  if (w.Mirador) return Promise.resolve(w.Mirador);
  if (!miradorScriptPromise) {
    miradorScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = MIRADOR_SRC;
      script.async = true;
      script.onload = () => (w.Mirador ? resolve(w.Mirador) : reject(new Error('Mirador global not found')));
      script.onerror = () => {
        miradorScriptPromise = null;
        reject(new Error(`Failed to load ${MIRADOR_SRC}`));
      };
      document.head.appendChild(script);
    });
  }
  return miradorScriptPromise;
}

function MiradorViewer() {
  const searchParams = useSearchParams();
  const manifestParam = searchParams.get('manifest') || searchParams.get('iiif-content');
  const canvasId = searchParams.get('canvas');
  const highlight = searchParams.get('highlight') !== '0';

  const [user, authLoading] = useAuthState(auth);
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!manifestParam || authLoading || !container) return;
    let cancelled = false;
    let instance: MiradorInstance | null = null;

    (async () => {
      try {
        // 相対 URL（/api/3/...）も受け付ける
        const manifestUrl = new URL(manifestParam, window.location.origin).toString();
        const token = user ? await user.getIdToken() : null;
        const Mirador = await loadMirador();
        if (cancelled) return;

        const apiPrefix = `${window.location.origin}/api/`;
        const addAuthHeader = (url: string, options: RequestOptions) => {
          if (!token || !url.startsWith(apiPrefix)) return options;
          return { ...options, headers: { ...(options?.headers ?? {}), Authorization: `Bearer ${token}` } };
        };

        instance = Mirador.viewer({
          id: container.id,
          requests: { preprocessors: [addAuthHeader] },
          window: {
            allowClose: false,
            highlightAllAnnotations: highlight,
            sideBarOpen: true,
            defaultSideBarPanel: 'annotations',
          },
          workspaceControlPanel: { enabled: false },
          windows: [{ manifestId: manifestUrl, ...(canvasId ? { canvasId } : {}) }],
        });
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      instance?.unmount?.();
      container.innerHTML = '';
    };
  }, [manifestParam, canvasId, highlight, user, authLoading]);

  if (!manifestParam) {
    return (
      <div className="p-6 text-sm text-gray-700">
        <p className="font-semibold">manifest パラメータが指定されていません。</p>
        <p className="mt-2">
          例: <code>/viewer/mirador?manifest=https://example.org/iiif/manifest.json</code>
        </p>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-white">
      {error && (
        <div className="absolute top-0 inset-x-0 z-10 bg-red-50 text-red-700 text-sm p-3 border-b border-red-200">
          Mirador の読み込みに失敗しました: {error}
        </div>
      )}
      <div id="mirador-viewer" ref={containerRef} className="absolute inset-0" />
    </div>
  );
}

export default function MiradorViewerPage() {
  return (
    <Suspense fallback={null}>
      <MiradorViewer />
    </Suspense>
  );
}
