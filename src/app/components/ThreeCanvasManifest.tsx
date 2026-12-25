'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { auth } from '@/lib/firebase/firebase';
import { useAuthState } from 'react-firebase-hooks/auth';
import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { GLTFLoader } from 'three-stdlib';
import { DRACOLoader } from 'three-stdlib';
import { OBJLoader } from 'three-stdlib';
import { FBXLoader } from 'three-stdlib';
import { PLYLoader } from 'three-stdlib';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { gsap } from 'gsap';

import db from '@/lib/firebase/firebase';
import { addDoc, collection, getDocs, query, onSnapshot } from 'firebase/firestore';
import { useSetAtom } from 'jotai';
import { infoPanelAtom, regionPanelAtom } from '@/app/atoms/infoPanelAtom';

// uuidをインポート
import { v4 as uuidv4 } from 'uuid';
import { buildDrapedPolygonGeometry } from '@/utils/drapePolygon';
import { buildRegionPanel } from '@/lib/services/regionAnnotations';
import type { Region } from '@/types/main';

// ポリゴン領域のマテリアル。表面に沿わせたジオメトリでも残る微小な食い込みを
// polygonOffset で手前に寄せる
const polygonMaterialParams = {
  side: THREE.DoubleSide,
  transparent: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
} as const;


interface ThreeCanvasProps {
  annotationsVisible: boolean;
  annotationMode: boolean;
  manifestUrl: string;
  /** 現在の研究プロジェクト ID。null/undefined のときアノテーション作成は無効 */
  researchProjectId?: string | null;
  /** true: 領域マーカークリック時に他プロジェクトのアノテも含めて一覧表示する（read-only） */
  showAllProjects?: boolean;
  editable?: boolean;
  compactMarkers?: boolean;
  /** 強調表示する領域 */
  focusRegionId?: string | null;
  /** 指定領域の保存視点へカメラを移動する。nonce を変えるたびに実行 */
  flyToRegion?: { regionId: string; nonce: number } | null;
  /** 領域マーカーをクリックして領域が選ばれたとき */
  onRegionSelect?: (regionId: string) => void;
  /** ポリゴンアノテーションの色（CSS color string） */
  polygonColor?: string;
  /** ポリゴンアノテーションの不透明度（0.0〜1.0） */
  polygonOpacity?: number;
  /** ライティング全体の輝度係数（1.0 が既定） */
  lightIntensity?: number;
  onCapture?: (dataUrl: string) => void;
  onObjectClick?: () => void; // マーカー以外をクリックしたとき（オブジェクト全体選択）
  /** 表示するキャンバス（manifest.items のうち 3D モデルを持つものの順番）。既定 0 */
  canvasIndex?: number;
  /** マニフェスト読み込み後、3D モデルを持つキャンバスの一覧を通知する */
  onCanvasesLoaded?: (canvases: ModelCanvas[]) => void;
  /**
   * 位置・形を編集中の領域。指定中は点なら置き直し、ポリゴンなら頂点のドラッグで変形でき、
   * マーカーのクリック・新規作成は受け付けない。
   */
  editingRegionId?: string | null;
  /** 編集の保存。selector は編集後のもの（種類は元のまま） */
  onRegionEditSave?: (regionId: string, selector: Region['selector']) => Promise<void> | void;
  onRegionEditCancel?: () => void;
}

/** 編集中のハンドル（頂点・点）の色 */
const EDIT_COLOR = 0xf59e0b;

/** 3D モデルを持つキャンバス（マニフェスト中の順） */
export interface ModelCanvas {
  id: string;
  label: string;
  modelUrl: string;
  format?: string;
}

/** IIIF の言語マップから表示用ラベルを取り出す */
const labelText = (label: unknown, fallback: string): string => {
  if (typeof label === 'string') return label;
  if (label && typeof label === 'object') {
    const values = Object.values(label as Record<string, unknown>).flat();
    const first = values.find((v) => typeof v === 'string');
    if (typeof first === 'string') return first;
  }
  return fallback;
};

/** manifest.items から、最初の painting annotation の body が 3D モデルであるキャンバスを取り出す */
const extractModelCanvases = (manifest: {
  items?: { id: string; label?: unknown; items?: { items?: { body?: { id?: string; format?: string } }[] }[] }[];
}): ModelCanvas[] =>
  (manifest.items ?? []).flatMap((c, i) => {
    const body = c.items?.[0]?.items?.[0]?.body;
    if (!body?.id) return [];
    return [{ id: c.id, label: labelText(c.label, `Model ${i + 1}`), modelUrl: body.id, format: body.format }];
  });

// regions コレクションからマーカー用データを取得する関数
interface RegionDoc {
  id: string;
  creator: string;
  createdAt?: number;
  target_manifest: string;
  target_canvas: string;
  selector: {
    type: string;
    value?: [number, number, number];
    area?: number[];
    camPos?: [number, number, number];
  };
}

const getRegions = async (): Promise<RegionDoc[]> => {
  const q = query(collection(db, 'regions'));
  const querySnapshot = await getDocs(q);
  return querySnapshot.docs.map((doc) => ({
    id: doc.id,
    ...(doc.data() as Omit<RegionDoc, 'id'>),
  }));
};

//const ThreeCanvas = () => {
const ThreeCanvas: React.FC<ThreeCanvasProps> = ({
  annotationsVisible,
  annotationMode,
  manifestUrl,
  researchProjectId = null,
  showAllProjects = false,
  editable = true,
  compactMarkers = false,
  focusRegionId = null,
  flyToRegion = null,
  onRegionSelect,
  polygonColor = '#ffff00',
  polygonOpacity = 0.1,
  lightIntensity = 1.0,
  onCapture,
  onObjectClick,
  canvasIndex = 0,
  onCanvasesLoaded,
  editingRegionId = null,
  onRegionEditSave,
  onRegionEditCancel,
}) => {
  //const canvasRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  // イベントリスナーの存在を追跡するフラグ
  // window に登録中のマウスイベントハンドラ（領域の再取得ごとに最新のものへ付け替える）
  const windowListenersRef = useRef<{
    click?: (e: MouseEvent) => void;
    dblclick?: (e: MouseEvent) => void;
    contextmenu?: (e: MouseEvent) => void;
  }>({});
  const [user] = useAuthState(auth);
  const userRef = useRef(user);
  const setInfoPanel = useSetAtom(infoPanelAtom);
  const setRegionPanel = useSetAtom(regionPanelAtom);
  const selectedSpriteRef = useRef<THREE.Sprite | null>(null);
  const selectedPolygonRef = useRef<THREE.Mesh | null>(null);
  const infoPanelRef = useRef<CSS2DObject | null>(null);
  const spritesRef = useRef<THREE.Sprite[]>([]);
  const polygonsRef = useRef<THREE.Mesh[]>([]);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const modelRef = useRef<THREE.Object3D | null>(null); // 3Dモデルへの参照
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null); // カメラへの参照
  const controlsRef = useRef<OrbitControls | null>(null); // コントロールへの参照
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);
  const frameCountRef = useRef(0); // フレームカウンタ
  const raycasterRef = useRef(new THREE.Raycaster()); // Raycasterのインスタンスを再利用
  const [annotationInputVisible, setAnnotationInputVisible] = useState(false);
  const [annotationPosition, setAnnotationPosition] = useState<THREE.Vector3 | null>(null);
  const camPos = useRef<THREE.Vector3 | null>(null);
  const lookAt = useRef<THREE.Vector3 | null>(null);
  const polygonArea = useRef<Float32Array | null>(null); // 型を明示的に指定
  const polygonRef = useRef<THREE.Mesh | null>(null);
  const [title, setTitle] = useState('');
  const [, /*description*/ setDescription] = useState('');
  const polygonVertices = useRef<THREE.Vector3[]>([]);
  const tempPointsRef = useRef<THREE.Mesh[]>([]); // 一時的な点の表示
  const tempLinesRef = useRef<THREE.Line[]>([]); // 一時的な線の表示
  const annotationModeRef = useRef<boolean>(annotationMode);
  const compactMarkersRef = useRef<boolean>(compactMarkers);
  const polygonColorRef = useRef<string>(polygonColor);
  const polygonOpacityRef = useRef<number>(polygonOpacity);
  const onObjectClickRef = useRef<(() => void) | undefined>(onObjectClick);
  useEffect(() => { onObjectClickRef.current = onObjectClick; }, [onObjectClick]);
  const onRegionSelectRef = useRef(onRegionSelect);
  useEffect(() => { onRegionSelectRef.current = onRegionSelect; }, [onRegionSelect]);
  // マーカーを作り直すたびに増やす（強調表示・fly-to をやり直すため）
  const [markersVersion, setMarkersVersion] = useState(0);
  const researchProjectIdRef = useRef<string | null>(researchProjectId);
  useEffect(() => { researchProjectIdRef.current = researchProjectId; }, [researchProjectId]);
  const showAllProjectsRef = useRef<boolean>(showAllProjects);
  useEffect(() => { showAllProjectsRef.current = showAllProjects; }, [showAllProjects]);

  // lightIntensity が変わったら既存ライトの intensity を更新
  useEffect(() => {
    if (ambientLightRef.current) ambientLightRef.current.intensity = 0.5 * lightIntensity;
    if (directionalLightRef.current) directionalLightRef.current.intensity = 1 * lightIntensity;
  }, [lightIntensity]);

  // polygonColor / polygonOpacity が変わったら ref と既存ポリゴンマテリアルを更新
  useEffect(() => {
    polygonColorRef.current = polygonColor;
    polygonsRef.current.forEach((p) => {
      if (p.userData?.transient) return; // 描画中の暫定ポリゴンはスキップ
      // 選択中（focusRegionId 等で highlight 中）のマーカーは別の useEffect が制御するためスキップ
      if (focusRegionId && p.userData.regionId === focusRegionId) return;
      const mat = p.material as THREE.MeshBasicMaterial;
      mat.color.set(polygonColor);
    });
  }, [polygonColor, focusRegionId]);

  useEffect(() => {
    polygonOpacityRef.current = polygonOpacity;
    polygonsRef.current.forEach((p) => {
      if (p.userData?.transient) return;
      if (focusRegionId && p.userData.regionId === focusRegionId) return;
      const mat = p.material as THREE.MeshBasicMaterial;
      mat.opacity = polygonOpacity;
    });
  }, [polygonOpacity, focusRegionId]);

  const [isProgressVisible, setIsProgressVisible] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dracoRejectionListenerRef = useRef<((e: PromiseRejectionEvent) => void) | null>(null);
  const dracoErrorListenerRef = useRef<((e: ErrorEvent) => void) | null>(null);


  const targetManifest = useRef<string | null>(null);
  const tagetCanvas = useRef<string | null>(null);
  // キャンバス切り替え: マニフェスト読み込み effect の中で作った関数を、外の effect から呼ぶ
  const canvasIndexRef = useRef(canvasIndex);
  const onCanvasesLoadedRef = useRef(onCanvasesLoaded);
  useEffect(() => { onCanvasesLoadedRef.current = onCanvasesLoaded; }, [onCanvasesLoaded]);
  const canvasesRef = useRef<ModelCanvas[]>([]);
  const loadCanvasRef = useRef<((index: number) => void) | null>(null);
  const latestRegionsRef = useRef<RegionDoc[]>([]);
  const editingRegionIdRef = useRef<string | null>(editingRegionId);
  useEffect(() => { editingRegionIdRef.current = editingRegionId; }, [editingRegionId]);
  const buildMarkersRef = useRef<((regions: RegionDoc[]) => void) | null>(null);

  // focusRegionId に対応するマーカーをハイライト（textual エディタ用）
  useEffect(() => {
    const highlightColor = '#3b82f6';
    const dimSprite = (s: THREE.Sprite) => {
      const mat = s.material as THREE.SpriteMaterial;
      mat.color.set('#ffffff');
      mat.opacity = compactMarkersRef.current ? 1.0 : 0.7;
    };
    const dimPolygon = (m: THREE.Mesh) => {
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.set(polygonColorRef.current);
      mat.opacity = polygonOpacityRef.current;
    };
    const highlightSprite = (s: THREE.Sprite) => {
      const mat = s.material as THREE.SpriteMaterial;
      mat.color.set(highlightColor);
      mat.opacity = 1.0;
    };
    const highlightPolygon = (m: THREE.Mesh) => {
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.set(highlightColor);
      mat.opacity = 0.35;
    };

    spritesRef.current.forEach((s) => {
      if (focusRegionId && s.userData.regionId === focusRegionId) highlightSprite(s);
      else dimSprite(s);
    });
    polygonsRef.current.forEach((p) => {
      if (p.userData?.transient) return;
      if (focusRegionId && p.userData.regionId === focusRegionId) highlightPolygon(p);
      else dimPolygon(p);
    });
  }, [focusRegionId, manifestUrl, markersVersion]);

  // flyToRegion が要求されたら、その領域の保存視点へカメラを移動する。
  // マーカーがまだ読み込まれていなければ、作り直し（markersVersion）を待って再試行する。
  const cameraAnimationRef = useRef<gsap.core.Tween | null>(null);
  const pendingFlyRef = useRef<string | null>(null);
  useEffect(() => {
    if (flyToRegion) pendingFlyRef.current = flyToRegion.regionId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyToRegion?.nonce]);

  useEffect(() => {
    const regionId = pendingFlyRef.current;
    const camera = cameraRef.current;
    if (!regionId || !camera) return;
    const marker = [...spritesRef.current, ...polygonsRef.current].find(
      (m) => m.userData.regionId === regionId
    );
    if (!marker) return;
    pendingFlyRef.current = null;
    const camPos = marker.userData.camPos as [number, number, number] | undefined;
    if (!camPos) return;

    if (cameraAnimationRef.current) cameraAnimationRef.current.kill();
    cameraAnimationRef.current = gsap.to(camera.position, {
      x: camPos[0],
      y: camPos[1],
      z: camPos[2],
      duration: 0.8,
      ease: 'power2.out',
      onUpdate: () => { controlsRef.current?.update(); },
      onComplete: () => { cameraAnimationRef.current = null; },
    });
  }, [flyToRegion?.nonce, markersVersion]);

  // ユーザーがマウス操作を開始したらアニメーションを停止
  useEffect(() => {
    const stopAnimation = () => {
      // GSAPアニメーションを停止
      if (cameraAnimationRef.current) {
        cameraAnimationRef.current.kill();
        cameraAnimationRef.current = null;
      }
      // OrbitControlsのダンピングを即座にリセット
      if (controlsRef.current) {
        // 一時的にダンピングを無効にして即座に停止
        controlsRef.current.enableDamping = false;
        controlsRef.current.update();
        // 次のフレームでダンピングを再有効化
        requestAnimationFrame(() => {
          if (controlsRef.current) {
            controlsRef.current.enableDamping = true;
          }
        });
      }
    };

    const canvas = document.getElementById('canvas');
    if (canvas) {
      canvas.addEventListener('mousedown', stopAnimation);
      canvas.addEventListener('wheel', stopAnimation);
      canvas.addEventListener('touchstart', stopAnimation);
    }

    return () => {
      if (canvas) {
        canvas.removeEventListener('mousedown', stopAnimation);
        canvas.removeEventListener('wheel', stopAnimation);
        canvas.removeEventListener('touchstart', stopAnimation);
      }
    };
  }, []);

  //もしannotationModeが変更されたら、annotationModeRefを更新
  //menifestUrlが変更されたら、manifestUrlを出力
  useEffect(() => {
    annotationModeRef.current = annotationMode;
  }, [annotationMode]);

  // compactMarkersが変更されたら、compactMarkersRefを更新
  useEffect(() => {
    compactMarkersRef.current = compactMarkers;
  }, [compactMarkers]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    // canvas要素を取得
    const canvas = document.getElementById('canvas') as HTMLCanvasElement;

    // シーン
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // 既存のinfoPanelを削除
    if (infoPanelRef.current) {
      scene.remove(infoPanelRef.current);
      infoPanelRef.current = null;
    }

    // サイズ
    const sizes = {
      width: canvas.clientWidth,
      height: canvas.clientHeight,
    };

    // カメラ
    const camera = new THREE.PerspectiveCamera(75, sizes.width / sizes.height, 0.1, 1000);
    camera.position.z = 2;
    cameraRef.current = camera; // カメラをRefに保存

    // レンダラー
    const renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true, // toDataURL() のために必要
    });
    renderer.setSize(sizes.width, sizes.height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setClearColor(0x000000); // 背景色を黒に設定
    rendererRef.current = renderer;

    // CSS2DRenderer
    const labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(sizes.width, sizes.height);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    labelRenderer.domElement.style.pointerEvents = 'none';
    document.body.appendChild(labelRenderer.domElement);

    // この effect の後片付け用（manifest・editable が変わったときや StrictMode の再実行で、
    // 古いシーン・描画ループ・カメラ操作・購読が残って新しいものと重ならないようにする）
    let disposed = false;
    let rafId = 0;
    let unsubscribeRegions: (() => void) | null = null;
    let controlsInstance: OrbitControls | null = null;
    const removeWindowListeners = () => {
      const l = windowListenersRef.current;
      if (l.click) window.removeEventListener('click', l.click);
      if (l.dblclick) window.removeEventListener('dblclick', l.dblclick);
      if (l.contextmenu) window.removeEventListener('contextmenu', l.contextmenu);
      windowListenersRef.current = {};
    };

    // manifest 切替時は前のマニフェストのキャンバス情報を捨てる
    //（読み込み完了前にキャンバス番号が変わっても、古いマニフェストのモデルを読まないように）
    canvasesRef.current = [];
    loadCanvasRef.current = null;
    buildMarkersRef.current = null;
    latestRegionsRef.current = [];

    // manifest 切替時はエラー・進捗状態をリセット
    setLoadError(null);
    setIsProgressVisible(true);

    // Draco Worker 内で発生した Aborted() は onError に届かず
    // unhandledrejection として window に流れることがあるので拾う。
    // manifest 切替のたびに登録されるので、前回のを外してから登録する。
    if (dracoRejectionListenerRef.current) {
      window.removeEventListener('unhandledrejection', dracoRejectionListenerRef.current);
    }
    const handleUnhandledRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason;
      // reason は文字列・Error・DRACOLoader Worker からの生 object などバリエーションがある
      const parts = [
        typeof reason === 'string' ? reason : '',
        reason?.message,
        reason?.error,
        reason?.type,
      ];
      let text = parts.filter(Boolean).join(' ');
      try {
        text += ' ' + JSON.stringify(reason);
      } catch {
        /* JSON 化できない場合は無視 */
      }
      console.log('[loadError] unhandledrejection reason text:', text, reason);
      if (
        text.includes('Aborted') ||
        text.includes('_emscripten') ||
        text.includes('DRACO') ||
        text.includes('draco')
      ) {
        setIsProgressVisible(false);
        setLoadError('このモデルはサイズが大きすぎるためブラウザで表示できません。');
      }
    };
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    dracoRejectionListenerRef.current = handleUnhandledRejection;

    // Draco Worker が Aborted() で死ぬと Worker の onerror がメインスレッドに伝播する
    if (dracoErrorListenerRef.current) {
      window.removeEventListener('error', dracoErrorListenerRef.current);
    }
    const handleWindowError = (e: ErrorEvent) => {
      const msg = String(e.message ?? '');
      console.log('[loadError] window error:', msg, e);
      if (msg.includes('Aborted') || msg.includes('_emscripten')) {
        setIsProgressVisible(false);
        setLoadError('このモデルはサイズが大きすぎるためブラウザで表示できません。');
      }
    };
    window.addEventListener('error', handleWindowError);
    dracoErrorListenerRef.current = handleWindowError;

    // manifestファイルの読み込み
    const fetchManifest = async () => {
      const response = await fetch(manifestUrl);
      const data = await response.json();
      return data;
    };

    fetchManifest().then((manifest) => {
      if (disposed) return;
      //getAnnotations().then(annotationData => {

      console.log('Loaded manifest:', manifest);

      const canvases = extractModelCanvases(manifest);
      if (canvases.length === 0) {
        console.error('Invalid manifest structure:', manifest);
        return;
      }
      canvasesRef.current = canvases;
      targetManifest.current = manifestUrl;
      onCanvasesLoadedRef.current?.(canvases);

      // body.format (MIME) または URL 拡張子から loader を選択
      const detectKind = (url: string, format?: string): 'gltf' | 'obj' | 'fbx' | 'ply' => {
        const f = (format || '').toLowerCase();
        if (f.includes('gltf') || f.includes('glb')) return 'gltf';
        if (f.includes('obj')) return 'obj';
        if (f.includes('fbx')) return 'fbx';
        if (f.includes('ply')) return 'ply';
        const ext = url.split('?')[0].split('#')[0].split('.').pop()?.toLowerCase();
        if (ext === 'obj') return 'obj';
        if (ext === 'fbx') return 'fbx';
        if (ext === 'ply') return 'ply';
        return 'gltf';
      };

      const onProgress = (xhr: ProgressEvent) => {
        if (xhr.total > 0) {
          const progress = (xhr.loaded / xhr.total) * 100;
          console.log(`Loading model: ${progress.toFixed(2)}%`);
          const progressBar = document.getElementById('progress-bar');
          if (progressBar) {
            progressBar.style.width = `${progress}%`;
          }
        }
      };

      // 切り替えで古いモデルの読み込みが後から終わった場合に捨てるための番号
      let loadSeq = 0;
      const disposeModel = (model: THREE.Object3D) => {
        scene.remove(model);
        model.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => m?.dispose());
        });
      };

      const onLoaded = (model: THREE.Object3D, seq: number) => {
        if (disposed || seq !== loadSeq) {
          disposeModel(model);
          return;
        }
        console.log('Model loaded successfully:', model);
        scene.add(model);
        modelRef.current = model;
        // モデルより先に読み込まれた領域ポリゴンを表面に沿わせ直す
        polygonsRef.current.forEach((p) => {
          const verts = p.userData?.vertices as THREE.Vector3[] | undefined;
          if (!verts || p.userData.draped) return;
          p.geometry.dispose();
          p.geometry = buildDrapedPolygonGeometry(verts, model);
          p.userData.draped = true;
        });
        setIsProgressVisible(false);
      };

      const onError = (error: unknown, seq: number) => {
        if (disposed || seq !== loadSeq) return;
        console.error('An error happened loading the model:', error);
        setIsProgressVisible(false);
        // Draco の Aborted() は Emscripten の WASM heap 上限に達したときに発生する。
        // モデルが大きすぎてブラウザで decode できないケース。
        const message = String((error as { message?: string })?.message ?? error);
        console.log('[loadError] setting from onError, message:', message);
        if (message.includes('Aborted') || message.includes('memory')) {
          setLoadError(
            'このモデルはサイズが大きすぎるためブラウザで表示できません。'
          );
        } else {
          setLoadError('モデルの読み込みに失敗しました。');
        }
      };

      const loadCanvas = (index: number) => {
        const target = canvases[Math.min(Math.max(index, 0), canvases.length - 1)];
        const seq = ++loadSeq;
        tagetCanvas.current = target.id;
        if (modelRef.current) {
          disposeModel(modelRef.current);
          modelRef.current = null;
        }
        setLoadError(null);
        setIsProgressVisible(true);
        const progressBar = document.getElementById('progress-bar');
        if (progressBar) progressBar.style.width = '0%';

        const importedModel = target.modelUrl;
        const importedFormat = target.format;
        console.log('Model URL:', importedModel, 'format:', importedFormat);
        const done = (model: THREE.Object3D) => onLoaded(model, seq);
        const fail = (error: unknown) => onError(error, seq);
        const kind = detectKind(importedModel, importedFormat);

        if (kind === 'gltf') {
          const loader = new GLTFLoader();
          try {
            const dracoLoader = new DRACOLoader();
            dracoLoader.setDecoderPath('/draco/');
            dracoLoader.setDecoderConfig({ type: 'wasm' });
            dracoLoader.preload();
            loader.setDRACOLoader(dracoLoader);
            console.log('DRACO loader configured');
          } catch (error) {
            console.warn('DRACO loader failed to initialize, continuing without it:', error);
          }
          loader.load(importedModel, (gltf) => done(gltf.scene), onProgress, fail);
        } else if (kind === 'obj') {
          const loader = new OBJLoader();
          loader.load(importedModel, (obj) => done(obj), onProgress, fail);
        } else if (kind === 'fbx') {
          const loader = new FBXLoader();
          loader.load(importedModel, (fbx) => done(fbx), onProgress, fail);
        } else if (kind === 'ply') {
          const loader = new PLYLoader();
          loader.load(
            importedModel,
            (geometry) => {
              geometry.computeVertexNormals();
              const material = geometry.hasAttribute('color')
                ? new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide })
                : new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide });
              const mesh = new THREE.Mesh(geometry, material);
              done(mesh);
            },
            onProgress,
            fail
          );
        }
      };
      loadCanvasRef.current = loadCanvas;
      loadCanvas(canvasIndexRef.current);

      const buildMarkers = (regions: RegionDoc[]) => {
        // 現在のマーカーを削除
        spritesRef.current.forEach((sprite) => scene.remove(sprite));
        polygonsRef.current.forEach((polygon) => scene.remove(polygon));

        const sprites: THREE.Sprite[] = [];
        const polygons: THREE.Mesh[] = [];

        regions
          // 表示中のキャンバスの領域だけ（target_canvas のない古い領域は先頭キャンバス扱い）
          .filter((region) => region.target_manifest === manifestUrl)
          .filter((region) =>
            region.target_canvas
              ? region.target_canvas === tagetCanvas.current
              : tagetCanvas.current === canvases[0].id
          )
          .forEach((region) => {
            const sel = region.selector;

            if (sel.type === '3DSelector' && sel.value) {
              let material: THREE.SpriteMaterial;
              if (compactMarkersRef.current) {
                const canvas = document.createElement('canvas');
                canvas.width = 64;
                canvas.height = 64;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  ctx.beginPath();
                  ctx.arc(32, 32, 28, 0, Math.PI * 2);
                  ctx.strokeStyle = '#ef4444';
                  ctx.lineWidth = 4;
                  ctx.stroke();
                }
                const texture = new THREE.CanvasTexture(canvas);
                material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, opacity: 1.0 });
              } else {
                const texture = new THREE.TextureLoader().load('/images/button.png');
                texture.colorSpace = THREE.SRGBColorSpace;
                material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, opacity: 0.7 });
              }

              const sprite = new THREE.Sprite(material);
              sprite.renderOrder = 999;
              sprite.position.set(Number(sel.value[0]), Number(sel.value[1]), Number(sel.value[2]));
              sprite.scale.set(
                compactMarkersRef.current ? 0.05 : 0.1,
                compactMarkersRef.current ? 0.05 : 0.1,
                0.2
              );
              sprite.userData = {
                regionId: region.id,
                camPos: sel.camPos,
              };
              scene.add(sprite);
              sprites.push(sprite);

            } else if (sel.type === 'PolygonSelector' && sel.area) {
              const coordinates = sel.area;
              const vertices: THREE.Vector3[] = [];
              for (let i = 0; i < coordinates.length; i += 3) {
                vertices.push(new THREE.Vector3(Number(coordinates[i]), Number(coordinates[i + 1]), Number(coordinates[i + 2])));
              }
              // モデル表面の凹凸に沿わせた表示用ジオメトリ（保存データは頂点のまま）
              const geometry = buildDrapedPolygonGeometry(vertices, modelRef.current);
              const material = new THREE.MeshBasicMaterial({
                ...polygonMaterialParams,
                color: polygonColorRef.current,
                opacity: polygonOpacityRef.current,
              });
              const polygon = new THREE.Mesh(geometry, material);
              polygon.userData = {
                regionId: region.id,
                camPos: sel.camPos,
                vertices,
                draped: !!modelRef.current,
              };
              scene.add(polygon);
              polygons.push(polygon);
            }
          });

        spritesRef.current = sprites;
        polygonsRef.current = polygons;
        setMarkersVersion((v) => v + 1);
      };
      buildMarkersRef.current = buildMarkers;

      // regions コレクションの変更を監視してマーカーを再生成
      //
      // 領域ノードはプロジェクト横断の公開資産なので、表示中のマニフェスト・キャンバスの全領域を
      // マーカー化する。クリック時のアノテーション一覧は現プロジェクトのものに絞る
      // （onMouseClick 内の buildRegionPanel 参照）。
      const regionsQuery = query(collection(db, 'regions'));
      unsubscribeRegions = onSnapshot(regionsQuery, () => {
        getRegions()
          .then((regions) => {
            if (disposed) return;
            latestRegionsRef.current = regions;
            buildMarkers(regions);

            // マウスクリックイベントの設定
            const raycaster = new THREE.Raycaster();
            const mouse = new THREE.Vector2();

            const onMouseClick = (event: MouseEvent) => {
              if (event.target !== renderer.domElement) return;
              // 領域の編集中は編集用の操作だけ（下の編集用 useEffect）
              if (editingRegionIdRef.current) return;
              // マウスの位置を正規化
              const rect = renderer.domElement.getBoundingClientRect();
              mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
              mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

              // レイキャストを設定
              raycaster.setFromCamera(mouse, camera);

              // 交差するオブジェクトを取得
              const intersects = raycaster.intersectObjects(
                [...spritesRef.current, ...polygonsRef.current],
                true
              );

              if (intersects.length > 0) {
                // classNameが'panel'のエレメントを削除する
                const panels = document.getElementsByClassName('panel');
                for (let i = 0; i < panels.length; i++) {
                  panels[i].remove();
                }

                // クリック位置に重なっている領域をすべて集める。ポリゴンはモデルを貫いて
                // 裏側のものにも当たるので、見えている表面付近のものだけに絞る。
                // スプライトは depthTest なしで常に見えるので距離を問わない。
                const modelHit = modelRef.current
                  ? raycaster.intersectObject(modelRef.current, true)[0]
                  : undefined;
                const nearestPolygon = intersects.find((h) => !(h.object instanceof THREE.Sprite));
                const baseDist = modelHit?.distance ?? nearestPolygon?.distance ?? Infinity;
                const tol = 0.01 + baseDist * 0.01;
                const visibleHits = intersects.filter(
                  (h) => h.object instanceof THREE.Sprite || h.distance <= baseDist + tol
                );
                if (visibleHits.length === 0) {
                  onObjectClickRef.current?.();
                  return;
                }
                const regionIds: string[] = [];
                visibleHits.forEach((h) => {
                  const rid = h.object.userData.regionId as string | undefined;
                  if (rid && !regionIds.includes(rid)) regionIds.push(rid);
                });
                const intersectedObject = visibleHits[0].object;

                // 既存の情報パネルを削除
                if (infoPanelRef.current) {
                  scene.remove(infoPanelRef.current);
                }
                selectedSpriteRef.current = null;
                selectedPolygonRef.current = null;

                // マーカーは常に regionId を持つ
                const regionId = regionIds[0];
                if (!regionId) return;
                onRegionSelectRef.current?.(regionId);

                // regionId に紐づくアノテーションを取得（重なっている領域は切り替え候補として添える）。
                // showAllProjects = true のときは projectId フィルタを掛けず全件取る（read-only 用途）。
                buildRegionPanel(regionIds, researchProjectIdRef.current, showAllProjectsRef.current).then((panel) => {
                  setRegionPanel(panel);
                  setInfoPanel(null);
                });

                if (intersectedObject instanceof THREE.Sprite) {
                  selectedSpriteRef.current = intersectedObject;
                } else if (intersectedObject instanceof THREE.Mesh) {
                  selectedPolygonRef.current = intersectedObject;
                }
              } else {
                // マーカー以外をクリック → オブジェクト全体選択
                onObjectClickRef.current?.();
              }
            };

            const onMouseDblClick = (event: MouseEvent) => {
              if (event.target !== renderer.domElement) return;
              if (editingRegionIdRef.current) return;
              // マウスの位置を正規化
              const rect = renderer.domElement.getBoundingClientRect();
              mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
              mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

              // レイキャストを設定
              raycaster.setFromCamera(mouse, camera);

              // ポリゴンモードの場合は3Dモデルのみをレイキャスト、それ以外はシーン全体
              const targetObjects = annotationModeRef.current && modelRef.current
                ? [modelRef.current]
                : scene.children;

              // クリック位置の3次元空間内の位置情報を取得
              const intersects = raycaster.intersectObjects(targetObjects, true);
              if (intersects.length > 0) {
                const intersectedPoint = intersects[0].point;

                if (annotationModeRef.current == false) {
                  const cameraDirection = new THREE.Vector3();
                  camera.getWorldDirection(cameraDirection);
                  const offset = cameraDirection.multiplyScalar(-0.01); // オフセットの距離を調整
                  // スプライトの位置をオフセット
                  const spritePosition = intersectedPoint
                    .clone()
                    .add(offset || new THREE.Vector3(0, 0, 0));

                  // オフセット後の位置をlookAtに格納
                  lookAt.current = spritePosition;

                  const sprite = new THREE.Sprite(
                    new THREE.SpriteMaterial({
                      map: new THREE.TextureLoader().load('/images/button.png'),
                    })
                  );
                  sprite.position.copy(spritePosition);
                  sprite.scale.set(0.1, 0.1, 0.1); // スプライトのサイズを調整
                  //scene.add(sprite);
                  spritesRef.current.push(sprite);

                  const screenPosition = new THREE.Vector3(
                    intersectedPoint.x,
                    intersectedPoint.y,
                    intersectedPoint.z
                  ).project(camera);
                  const x = (screenPosition.x * 0.5 + 0.5) * sizes.width;
                  const y = (screenPosition.y * -0.5 + 0.5) * sizes.height;
                  setAnnotationPosition(new THREE.Vector3(x, y, 0));
                  //　カメラの位置を取得
                  const cameraPosition = camera.position;
                  camPos.current = cameraPosition;

                  if (!userRef.current) {
                    alert('アノテーションを作成するにはログインが必要です。');
                    return;
                  }
                  setAnnotationInputVisible(true);
                } else {
                  // 頂点を追加
                  const cameraDirection = new THREE.Vector3();
                  camera.getWorldDirection(cameraDirection);
                  const offset = cameraDirection.multiplyScalar(-0.005); // オフセットの距離を調整
                  const newPoint = intersectedPoint.clone().add(offset);

                  polygonVertices.current.push(newPoint);

                  // 頂点の視覚的フィードバックを追加（小さな球体）
                  const pointGeometry = new THREE.SphereGeometry(0.02, 16, 16);
                  const pointMaterial = new THREE.MeshBasicMaterial({
                    color: 0x00ff00,
                    depthTest: false,  // 常に手前に表示
                    transparent: true,
                    opacity: 0.8
                  });
                  const pointMesh = new THREE.Mesh(pointGeometry, pointMaterial);
                  pointMesh.position.copy(newPoint);
                  pointMesh.renderOrder = 999; // 最後にレンダリング
                  scene.add(pointMesh);
                  tempPointsRef.current.push(pointMesh);

                  // 線の視覚的フィードバックを追加
                  if (polygonVertices.current.length > 1) {
                    const lineGeometry = new THREE.BufferGeometry().setFromPoints([
                      polygonVertices.current[polygonVertices.current.length - 2],
                      polygonVertices.current[polygonVertices.current.length - 1],
                    ]);
                    const lineMaterial = new THREE.LineBasicMaterial({
                      color: 0x00ff00,
                      linewidth: 3,
                      depthTest: false,  // 常に手前に表示
                      transparent: true,
                      opacity: 0.8
                    });
                    const line = new THREE.Line(lineGeometry, lineMaterial);
                    line.renderOrder = 999; // 最後にレンダリング
                    scene.add(line);
                    tempLinesRef.current.push(line);
                  }
                }
              }
            };

            // 右クリックでポリゴンを確定
            const onContextMenu = (event: MouseEvent) => {
              event.preventDefault(); // デフォルトのコンテキストメニューを無効化
              if (editingRegionIdRef.current) return;

              if (annotationModeRef.current && polygonVertices.current.length >= 3) {
                // 最低3点以上でポリゴンを作成
                // 保存用: クリックした頂点そのもの（PolygonZSelector の元データ）
                const clicked = polygonVertices.current.map((p) => p.clone());
                const vertices = new Float32Array(clicked.length * 3);
                clicked.forEach((p, i) => {
                  vertices[i * 3] = p.x;
                  vertices[i * 3 + 1] = p.y;
                  vertices[i * 3 + 2] = p.z;
                });

                // 表示用: モデル表面の凹凸に沿わせたジオメトリ
                const geometry = buildDrapedPolygonGeometry(clicked, modelRef.current);
                const material = new THREE.MeshBasicMaterial({
                  ...polygonMaterialParams,
                  color: 0xff0000,
                  opacity: 0.2,
                });
                const polygon = new THREE.Mesh(geometry, material);
                // 描画中の暫定ポリゴン。polygonColor/Opacity 更新の対象外として識別
                polygon.userData = { ...(polygon.userData || {}), transient: true, vertices: clicked };
                scene.add(polygon);
                polygonRef.current = polygon;
                polygonArea.current = vertices;
                polygonsRef.current.push(polygon);

                // 最後の頂点の位置でアノテーション入力を表示
                const lastPoint = polygonVertices.current[polygonVertices.current.length - 1];
                const screenPosition = new THREE.Vector3(
                  lastPoint.x,
                  lastPoint.y,
                  lastPoint.z
                ).project(camera);
                const x = (screenPosition.x * 0.5 + 0.5) * sizes.width;
                const y = (screenPosition.y * -0.5 + 0.5) * sizes.height;

                setAnnotationPosition(new THREE.Vector3(x, y, 0));

                // カメラの位置を取得
                const cameraPosition = camera.position;
                camPos.current = cameraPosition;

                if (!userRef.current) {
                  alert('アノテーションを作成するにはログインが必要です。');
                  return;
                }
                setAnnotationInputVisible(true);

                // 一時的な視覚的フィードバックをクリーンアップ
                tempPointsRef.current.forEach((point) => scene.remove(point));
                tempLinesRef.current.forEach((line) => scene.remove(line));
                tempPointsRef.current = [];
                tempLinesRef.current = [];

                // 頂点リストをリセット
                polygonVertices.current = [];
              }
            };

            // イベントリスナーの設定（前回登録分を外して、このシーンのハンドラに付け替える）
            removeWindowListeners();
            window.addEventListener('click', onMouseClick);
            if (editable) window.addEventListener('dblclick', onMouseDblClick);
            window.addEventListener('contextmenu', onContextMenu);
            windowListenersRef.current = {
              click: onMouseClick,
              dblclick: editable ? onMouseDblClick : undefined,
              contextmenu: onContextMenu,
            };
          })
          .catch((error) => console.error('Error loading annotations:', error));
        //})
      }); // ここでPromiseチェーンを閉じる

      // コントロール
      const controls = new OrbitControls(camera, renderer.domElement);
      controlsInstance = controls;
      controls.enableDamping = true; // 慣性を有効にする
      controls.dampingFactor = 0.1; // ダンピングの強さ（大きいほど早く止まる）
      controls.minDistance = 0.8; // ズームインの最小距離
      controls.maxDistance = 100; // ズームアウトの最大距離
      controls.domElement = renderer.domElement;
      controlsRef.current = controls; // コントロールへの参照を保存

      /*
    // ボックスジオメトリー
    const boxGeometry = new THREE.BoxGeometry(1, 1, 1)
    const boxMaterial = new THREE.MeshLambertMaterial({
      color: '#2497f0'
    })
    const boxMesh = new THREE.Mesh(boxGeometry, boxMaterial)
    scene.add(boxMesh)
    */

      // 照明（intensity は lightIntensity prop の係数を掛ける）
      const ambientLight = new THREE.AmbientLight(0xffffff, 0.5 * lightIntensity);
      scene.add(ambientLight);
      ambientLightRef.current = ambientLight;

      const directionalLight = new THREE.DirectionalLight(0xffffff, 1 * lightIntensity);
      directionalLight.position.set(5, 5, 5);
      scene.add(directionalLight);
      directionalLightRef.current = directionalLight;

      // レイキャストの頻度を減らすためのカウンタ
      //const raycastCounter = 0;

      // アニメーションループ
      const animate = () => {
        if (disposed) return;
        rafId = requestAnimationFrame(animate);
        controls.update(); // コントロールの更新
        renderer.render(scene, camera);
        labelRenderer.render(scene, camera);

        // スプライトのスケールをカメラの距離に基づいて調整
        spritesRef.current.forEach((sprite) => {
          const distance = camera.position.distanceTo(sprite.position);
          const scale = distance * 0.05; // 距離に反比例してスケールを調整
          sprite.scale.set(scale, scale, scale);
        });

        // Check occlusion every 10 frames to minimize performance impact
        frameCountRef.current++;
        if (frameCountRef.current % 10 === 0) {
          spritesRef.current.forEach((sprite) => {
            if (modelRef.current) {
              // Raycast from camera to sprite
              const direction = new THREE.Vector3();
              direction.subVectors(sprite.position, camera.position).normalize();
              raycasterRef.current.set(camera.position, direction);

              const intersects = raycasterRef.current.intersectObject(modelRef.current, true);
              const distance = camera.position.distanceTo(sprite.position);

              // If something is between camera and sprite, make it more transparent
              if (intersects.length > 0 && intersects[0].distance < distance - 0.01) {
                sprite.material.opacity = 0.0;
              } else {
                sprite.material.opacity = 0.7;
              }
            }
          });
        }

        // 情報パネルの位置を更新
        // 選択されたスプライトがある場合には、情報パネルの位置をスプライトの位置に設定, 選択されたポリゴンがある場合には、情報パネルの位置をポリゴンの位置に設定
        if (infoPanelRef.current) {
          if (selectedSpriteRef.current) {
            infoPanelRef.current.position.set(
              selectedSpriteRef.current.position.x,
              selectedSpriteRef.current.position.y + 0.02,
              selectedSpriteRef.current.position.z
            );
          } else if (selectedPolygonRef.current) {
            const mesh = selectedPolygonRef.current as THREE.Mesh;
            const positionAttribute = mesh.geometry.attributes.position;
            const vertex = new THREE.Vector3();
            vertex.fromBufferAttribute(positionAttribute, 0); // 最初の頂点を取得
            infoPanelRef.current.position.set(vertex.x, vertex.y, vertex.z);
          }
        }
      };
      animate();


      /*
      // ブラウザのリサイズ処理
      window.addEventListener('resize', () => {
        sizes.width = window.innerWidth;
        sizes.height = window.innerHeight;
        camera.aspect = sizes.width / sizes.height;
        camera.updateProjectionMatrix();
        renderer.setSize(sizes.width, sizes.height);
        renderer.setPixelRatio(window.devicePixelRatio);
      });
      */
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      unsubscribeRegions?.();
      removeWindowListeners();
      controlsInstance?.dispose();
      if (cameraAnimationRef.current) {
        cameraAnimationRef.current.kill();
        cameraAnimationRef.current = null;
      }
      // このシーンのモデル・マーカーを解放
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((m) => m.dispose());
      });
      scene.clear();
      modelRef.current = null;
      spritesRef.current = [];
      polygonsRef.current = [];
      infoPanelRef.current = null;
      selectedSpriteRef.current = null;
      selectedPolygonRef.current = null;
      canvasesRef.current = [];
      loadCanvasRef.current = null;
      buildMarkersRef.current = null;
      renderer.dispose();
      labelRenderer.domElement.remove();
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('error', handleWindowError);
    };
  }, [manifestUrl, editable, setInfoPanel, setRegionPanel]);

  // キャンバス切り替え: モデルを読み直し、そのキャンバスの領域だけをマーカーにする。
  // シーン・レンダラ・リスナーはマニフェスト単位のまま使い回す
  useEffect(() => {
    if (canvasIndexRef.current === canvasIndex) return;
    canvasIndexRef.current = canvasIndex;
    const loadCanvas = loadCanvasRef.current;
    if (!loadCanvas || canvasesRef.current.length === 0) return; // マニフェスト読み込み前なら初回読み込みが使う
    if (infoPanelRef.current) {
      sceneRef.current?.remove(infoPanelRef.current);
      infoPanelRef.current = null;
    }
    selectedSpriteRef.current = null;
    selectedPolygonRef.current = null;
    // 視点を初期位置に戻す（領域への移動要求があれば、マーカー再生成後に flyToRegion が上書きする）
    if (cameraAnimationRef.current) {
      cameraAnimationRef.current.kill();
      cameraAnimationRef.current = null;
    }
    cameraRef.current?.position.set(0, 0, 2);
    controlsRef.current?.target.set(0, 0, 0);
    controlsRef.current?.update();
    loadCanvas(canvasIndex);
    buildMarkersRef.current?.(latestRegionsRef.current);
  }, [canvasIndex]);

  // compactMarkersの変更時にスプライトのマテリアルとサイズを更新
  useEffect(() => {
    spritesRef.current.forEach((sprite) => {
      let material: THREE.SpriteMaterial;

      if (compactMarkers) {
        // 小さな赤い枠線のみの円（中は透明）
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.beginPath();
          ctx.arc(32, 32, 28, 0, Math.PI * 2);
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 4;
          ctx.stroke();
        }
        const texture = new THREE.CanvasTexture(canvas);
        material = new THREE.SpriteMaterial({
          map: texture,
          depthTest: false,
          transparent: true,
          opacity: 1.0,
        });
      } else {
        // 通常のボタン画像
        const texture = new THREE.TextureLoader().load('/images/button.png');
        texture.colorSpace = THREE.SRGBColorSpace;
        material = new THREE.SpriteMaterial({
          map: texture,
          depthTest: false,
          transparent: true,
          opacity: 0.7,
        });
      }

      // 古いマテリアルを破棄
      sprite.material.dispose();
      sprite.material = material;
    });
  }, [compactMarkers]);

  const handleAnnotationSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    // アノテーションの保存処理をここに追加
    setAnnotationInputVisible(false);
  };

  const saveAnnotation = async () => {
    if (!user) return;
    const id = uuidv4();

    // セレクタを種別に応じて構築
    const selector = annotationModeRef.current
      ? {
          type: 'PolygonSelector',
          area: polygonArea.current ? Array.from(polygonArea.current) : [],
          camPos: [camPos.current?.x, camPos.current?.y, camPos.current?.z],
        }
      : {
          type: '3DSelector',
          value: [lookAt.current?.x, lookAt.current?.y, lookAt.current?.z],
          camPos: [camPos.current?.x, camPos.current?.y, camPos.current?.z],
        };

    const pid = researchProjectIdRef.current;
    if (!pid) {
      alert('プロジェクトが選択されていません。ホームから開き直してください。');
      return;
    }

    // 1. 領域ノードを regions コレクションに保存
    const regionDoc = await addDoc(collection(db, 'regions'), {
      creator: user.uid,
      // 作成したプロジェクト。そのプロジェクトの owner も領域を削除できる
      researchProjectId: pid,
      createdAt: Date.now(),
      target_manifest: targetManifest.current,
      target_canvas: tagetCanvas.current,
      selector,
    });

    // 2. アノテーションを regionId と researchProjectId を付与して保存
    const annotationData = {
      id,
      regionId: regionDoc.id,
      researchProjectId: pid,
      target_manifest: targetManifest.current,
      target_canvas: tagetCanvas.current,
      creator: user.uid,
      createdAt: Date.now(),
      media: [],
      wikidata: [],
      bibliography: [],
      data: {
        body: { label: title, value: '', type: 'TextualBody' },
        target: { selector },
      },
    };
    addDoc(collection(db, 'test'), annotationData);

    setAnnotationInputVisible(false);
    setTitle('');
    setDescription('');
  };

  useEffect(() => {
    spritesRef.current.forEach((sprite) => {
      sprite.visible = annotationsVisible;
    });
    polygonsRef.current.forEach((polygon) => {
      polygon.visible = annotationsVisible;
    });
    if (!annotationsVisible && infoPanelRef.current) {
      sceneRef.current?.remove(infoPanelRef.current);
      infoPanelRef.current = null;
    }
  }, [annotationsVisible]);


  const handleCapture = useCallback(() => {
    if (!rendererRef.current || !onCapture) return;
    const dataUrl = rendererRef.current.domElement.toDataURL('image/jpeg', 0.85);
    onCapture(dataUrl);
  }, [onCapture]);

  // --- 領域の位置・形の編集（作成者のみ。権限は呼び出し側と Firestore ルールで確認） ---
  const [editInfo, setEditInfo] = useState<{ kind: 'point' | 'polygon'; dirty: boolean } | null>(null);
  const [editUseCurrentView, setEditUseCurrentView] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  /** 編集中の下書き（点の位置 or ポリゴンの頂点） */
  const onRegionEditCancelRef = useRef(onRegionEditCancel);
  useEffect(() => { onRegionEditCancelRef.current = onRegionEditCancel; }, [onRegionEditCancel]);
  const editDraftRef = useRef<{ kind: 'point'; value: THREE.Vector3 } | { kind: 'polygon'; vertices: THREE.Vector3[] } | null>(null);

  // 編集中は元のマーカーを隠す（regions の更新でマーカーが作り直されても隠し直す）
  useEffect(() => {
    [...spritesRef.current, ...polygonsRef.current].forEach((o) => {
      if (o.userData?.regionId) o.visible = o.userData.regionId !== editingRegionId;
    });
  }, [editingRegionId, markersVersion]);

  useEffect(() => {
    setEditUseCurrentView(false);
    setEditSaving(false);
    if (!editingRegionId) { setEditInfo(null); editDraftRef.current = null; return; }
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const renderer = rendererRef.current;
    const region = latestRegionsRef.current.find((r) => r.id === editingRegionId);
    const sel = region?.selector;
    if (!scene || !camera || !renderer || !sel) { setEditInfo(null); return; }

    const group = new THREE.Group();
    scene.add(group);
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const setRay = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
    };
    /** モデル表面の点（作成時と同じく、カメラ側へ少し浮かせる） */
    const surfacePoint = (clientX: number, clientY: number, lift: number) => {
      if (!modelRef.current) return null;
      setRay(clientX, clientY);
      const hit = raycaster.intersectObject(modelRef.current, true)[0];
      if (!hit) return null;
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      return hit.point.clone().add(dir.multiplyScalar(-lift));
    };
    const markDirty = () => setEditInfo((cur) => (cur && !cur.dirty ? { ...cur, dirty: true } : cur));
    const cleanups: (() => void)[] = [];
    /** 画面上の大きさを一定に保つ対象（距離に比例してスケール） */
    const scaled: { obj: THREE.Object3D; k: number }[] = [];

    if (sel.type === '3DSelector' && sel.value) {
      // 点: クリック（ドラッグでない）した位置のモデル表面へ置き直す
      const value = new THREE.Vector3(Number(sel.value[0]), Number(sel.value[1]), Number(sel.value[2]));
      editDraftRef.current = { kind: 'point', value };
      const c = document.createElement('canvas');
      c.width = 64; c.height = 64;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.beginPath(); ctx.arc(32, 32, 24, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(245,158,11,0.85)'; ctx.fill();
        ctx.lineWidth = 6; ctx.strokeStyle = '#ffffff'; ctx.stroke();
      }
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
      sprite.renderOrder = 1000;
      sprite.position.copy(value);
      group.add(sprite);
      scaled.push({ obj: sprite, k: 0.04 });

      let down: { x: number; y: number } | null = null;
      const onDown = (e: PointerEvent) => { if (e.button === 0) down = { x: e.clientX, y: e.clientY }; };
      const onUp = (e: PointerEvent) => {
        if (!down || e.target !== renderer.domElement) { down = null; return; }
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        if (moved > 4) return; // 視点の回転
        const p = surfacePoint(e.clientX, e.clientY, 0.01);
        if (!p) return;
        value.copy(p);
        sprite.position.copy(p);
        markDirty();
      };
      renderer.domElement.addEventListener('pointerdown', onDown);
      window.addEventListener('pointerup', onUp);
      cleanups.push(() => {
        renderer.domElement.removeEventListener('pointerdown', onDown);
        window.removeEventListener('pointerup', onUp);
      });
      setEditInfo({ kind: 'point', dirty: false });
    } else if (sel.type === 'PolygonSelector' && sel.area && sel.area.length >= 9) {
      // ポリゴン: 頂点のハンドルをドラッグするとモデル表面に沿って動く
      const vertices: THREE.Vector3[] = [];
      for (let i = 0; i + 2 < sel.area.length; i += 3) {
        vertices.push(new THREE.Vector3(Number(sel.area[i]), Number(sel.area[i + 1]), Number(sel.area[i + 2])));
      }
      editDraftRef.current = { kind: 'polygon', vertices };

      const fillMat = new THREE.MeshBasicMaterial({ ...polygonMaterialParams, color: EDIT_COLOR, opacity: 0.3 });
      const fill = new THREE.Mesh(buildDrapedPolygonGeometry(vertices, modelRef.current), fillMat);
      group.add(fill);
      const outline = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(vertices),
        new THREE.LineBasicMaterial({ color: EDIT_COLOR, depthTest: false, transparent: true }),
      );
      outline.renderOrder = 999;
      group.add(outline);
      const handleGeo = new THREE.SphereGeometry(1, 16, 16);
      const handleMat = new THREE.MeshBasicMaterial({ color: EDIT_COLOR, depthTest: false, transparent: true, opacity: 0.95 });
      const handles = vertices.map((v, i) => {
        const h = new THREE.Mesh(handleGeo, handleMat);
        h.position.copy(v);
        h.renderOrder = 1000;
        h.userData = { vertexIndex: i };
        group.add(h);
        scaled.push({ obj: h, k: 0.012 });
        return h;
      });

      let rebuildQueued = false;
      const rebuild = () => {
        if (rebuildQueued) return;
        rebuildQueued = true;
        requestAnimationFrame(() => {
          rebuildQueued = false;
          fill.geometry.dispose();
          fill.geometry = buildDrapedPolygonGeometry(vertices, modelRef.current);
          outline.geometry.dispose();
          outline.geometry = new THREE.BufferGeometry().setFromPoints(vertices);
        });
      };

      let dragIndex: number | null = null;
      const onDown = (e: PointerEvent) => {
        if (e.button !== 0) return;
        setRay(e.clientX, e.clientY);
        const hit = raycaster.intersectObjects(handles, false)[0];
        if (!hit) return;
        dragIndex = hit.object.userData.vertexIndex as number;
        // 視点の回転を止めて頂点だけ動かす
        if (controlsRef.current) controlsRef.current.enabled = false;
        e.stopPropagation();
      };
      const onMove = (e: PointerEvent) => {
        if (dragIndex === null) return;
        const p = surfacePoint(e.clientX, e.clientY, 0.005);
        if (!p) return;
        vertices[dragIndex].copy(p);
        handles[dragIndex].position.copy(p);
        rebuild();
        markDirty();
      };
      const onUp = () => {
        if (dragIndex === null) return;
        dragIndex = null;
        if (controlsRef.current) controlsRef.current.enabled = true;
      };
      // OrbitControls より先に受け取る（capture）
      renderer.domElement.addEventListener('pointerdown', onDown, { capture: true });
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      cleanups.push(() => {
        renderer.domElement.removeEventListener('pointerdown', onDown, { capture: true });
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (controlsRef.current) controlsRef.current.enabled = true;
        handleGeo.dispose();
        handleMat.dispose();
      });
      setEditInfo({ kind: 'polygon', dirty: false });
    } else {
      setEditInfo(null);
    }

    // ハンドルの見かけの大きさをカメラ距離に合わせる
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      scaled.forEach(({ obj, k }) => {
        const d = camera.position.distanceTo(obj.position);
        obj.scale.setScalar(d * k);
      });
    };
    tick();

    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onRegionEditCancelRef.current?.(); };
    window.addEventListener('keydown', onKey);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      cleanups.forEach((fn) => fn());
      scene.remove(group);
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = (m as { material?: THREE.Material | THREE.Material[] }).material;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
          (x as THREE.SpriteMaterial).map?.dispose();
          x.dispose();
        });
      });
      editDraftRef.current = null;
    };
  }, [editingRegionId]);

  const saveRegionEdit = async () => {
    const draft = editDraftRef.current;
    const region = latestRegionsRef.current.find((r) => r.id === editingRegionId);
    const camera = cameraRef.current;
    if (!editingRegionId || !draft || !region || editSaving) return;
    const camPos: [number, number, number] | undefined = editUseCurrentView && camera
      ? [camera.position.x, camera.position.y, camera.position.z]
      : region.selector.camPos;
    const selector: Region['selector'] = draft.kind === 'point'
      ? { ...region.selector, value: [draft.value.x, draft.value.y, draft.value.z], camPos }
      : { ...region.selector, area: draft.vertices.flatMap((v) => [v.x, v.y, v.z]), camPos };
    setEditSaving(true);
    try {
      await onRegionEditSave?.(editingRegionId, selector);
    } finally {
      setEditSaving(false);
    }
  };

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <canvas id="canvas" style={{ width: '100%', height: '100%', display: 'block' }} />
      {editingRegionId && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex flex-wrap items-center justify-center gap-3 max-w-[95%] bg-[var(--card-bg)]/95 backdrop-blur-sm border border-amber-400 rounded-lg px-4 py-2 text-sm shadow">
          <span className="text-[var(--text-secondary)]">
            {!editInfo
              ? 'この領域は表示中のキャンバスにありません'
              : editInfo.kind === 'point'
              ? 'モデル上をクリックした位置へ点を移動します'
              : '頂点（橙の球）をドラッグすると、モデル表面に沿って動きます'}
          </span>
          {editInfo && (
            <label className="flex items-center gap-1 text-xs text-[var(--text-secondary)]" title="領域へ移動するときの視点（camPos）">
              <input type="checkbox" checked={editUseCurrentView} onChange={(e) => setEditUseCurrentView(e.target.checked)} />
              今の視点を保存視点にする
            </label>
          )}
          <button type="button" onClick={() => onRegionEditCancel?.()}
            className="px-3 py-1 text-xs rounded-md border border-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--secondary-bg)]">
            キャンセル
          </button>
          <button type="button" onClick={saveRegionEdit}
            disabled={!editInfo || (!editInfo.dirty && !editUseCurrentView) || editSaving}
            className="px-3 py-1 text-xs rounded-md bg-amber-500 text-white hover:opacity-90 disabled:opacity-50">
            {editSaving ? '保存中…' : '保存'}
          </button>
        </div>
      )}
      {onCapture && (
        <button
          onClick={handleCapture}
          title="現在のビューをサムネイルとして保存"
          className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-black/60 text-white hover:bg-black/80 transition-colors backdrop-blur-sm"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
            <path d="M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
            <path fillRule="evenodd" d="M.664 10.59a1.651 1.651 0 0 1 0-1.186A10.004 10.004 0 0 1 10 3c4.257 0 7.893 2.66 9.336 6.41.147.381.146.804 0 1.186A10.004 10.004 0 0 1 10 17c-4.257 0-7.893-2.66-9.336-6.41ZM14 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" clipRule="evenodd" />
          </svg>
          サムネイルを保存
        </button>
      )}
      {annotationInputVisible && annotationPosition && (
        <div
          className="absolute bg-[var(--card-bg)] p-3 border border-[var(--border)] rounded-lg shadow-lg z-[100]"
          style={{
            top: `${annotationPosition.y}px`,
            left: `${annotationPosition.x}px`,
          }}
        >
          <form onSubmit={handleAnnotationSubmit}>
            <label className="text-[var(--text-primary)] font-medium text-sm">
              Title:
              <br />
              <input
                type="text"
                name="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                className="mt-1 w-full px-3 py-2 bg-[var(--background)] text-[var(--text-primary)] border border-[var(--border)] rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:border-transparent"
              />
            </label>
            <br />
            <div className="flex justify-between gap-2 mt-3">
              <button
                type="button"
                onClick={() => saveAnnotation()}
                className="btn-primary"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setAnnotationInputVisible(false);
                  if (polygonRef.current) {
                    sceneRef.current?.remove(polygonRef.current);
                  }
                }}
                className="btn-secondary"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
      {loadError && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            maxWidth: '480px',
            padding: '20px 24px',
            backgroundColor: 'rgba(30, 30, 30, 0.92)',
            color: '#fff',
            borderRadius: '8px',
            boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
            zIndex: 1001,
            textAlign: 'center',
            lineHeight: 1.6,
          }}
        >
          <div style={{ fontSize: '16px', fontWeight: 600, marginBottom: '8px' }}>
            3D モデルを表示できません
          </div>
          <div style={{ fontSize: '14px', opacity: 0.9 }}>{loadError}</div>
          <div style={{ fontSize: '12px', opacity: 0.65, marginTop: '10px' }}>
            軽量化されたモデルの提供をご検討ください。
          </div>
        </div>
      )}
      {isProgressVisible && !loadError && (
        <div
          id="progress-container"
          style={{
            position: 'absolute',
            top: '50%', // 垂直方向の中央
            left: '50%', // 水平方向の中央
            transform: 'translate(-50%, -50%)', // 中央に配置
            width: '300px', // コンテナの幅
            height: '20px', // コンテナの高さ
            backgroundColor: '#ccc', // 背景色
            borderRadius: '5px', // 角を丸くする
            overflow: 'hidden', // 子要素がはみ出さないようにする
            zIndex: 1000, // 他の要素より前面に表示
          }}
        >
          <div
            id="progress-bar"
            style={{
              width: '0%', // 初期幅を0%に設定
              height: '100%', // 親要素の高さに合わせる
              backgroundColor: '#4caf50', // プログレスバーの色
              transition: 'width 0.2s ease', // 幅の変更をアニメーション化
            }}
          ></div>
        </div>
      )}
    </div>
  );
};

export default ThreeCanvas;
