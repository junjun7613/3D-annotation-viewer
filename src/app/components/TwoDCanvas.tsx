'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import OpenSeadragon from 'openseadragon';
import { LuRotateCcw } from 'react-icons/lu';

export interface Annotation2D {
  id: string;
  label: string;
  kind: 'rect' | 'polygon';
  // rect fields
  x?: number;      // normalized 0–1
  y?: number;
  width?: number;
  height?: number;
  // polygon fields
  points?: { x: number; y: number }[];
}

/** 正規化座標 (nx, ny) が領域の内側にあるか */
const containsPoint = (a: Annotation2D, nx: number, ny: number): boolean => {
  if (a.kind === 'rect' && a.x != null && a.y != null && a.width != null && a.height != null) {
    return nx >= a.x && nx <= a.x + a.width && ny >= a.y && ny <= a.y + a.height;
  }
  if (a.kind === 'polygon' && a.points && a.points.length >= 3) {
    // ray casting
    let inside = false;
    const pts = a.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if ((yi > ny) !== (yj > ny) && nx < ((xj - xi) * (ny - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  return false;
};

/** 正規化座標での外接矩形 */
const boundsOf = (a: Annotation2D): { x: number; y: number; w: number; h: number } | null => {
  if (a.kind === 'rect' && a.x != null && a.y != null && a.width != null && a.height != null) {
    return { x: a.x, y: a.y, w: a.width, h: a.height };
  }
  if (a.kind === 'polygon' && a.points && a.points.length) {
    const xs = a.points.map((p) => p.x);
    const ys = a.points.map((p) => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  return null;
};

/** 矩形の 4 隅（正規化座標、時計回り）。回転した画面では多角形として描く */
const rectCorners = (a: { x?: number; y?: number; width?: number; height?: number }): { x: number; y: number }[] | null => {
  if (a.x == null || a.y == null || a.width == null || a.height == null) return null;
  return [
    { x: a.x, y: a.y }, { x: a.x + a.width, y: a.y },
    { x: a.x + a.width, y: a.y + a.height }, { x: a.x, y: a.y + a.height },
  ];
};

/** 表示の回転（度）を -180〜180 に丸める */
const normalizeDegrees = (d: number) => {
  const r = ((d + 180) % 360 + 360) % 360 - 180;
  return Object.is(r, -0) ? 0 : r;
};

/** 正規化座標での面積（重なり候補を小さい順に並べるため） */
const areaOf = (a: Annotation2D): number => {
  if (a.kind === 'rect') return (a.width ?? 0) * (a.height ?? 0);
  const pts = a.points ?? [];
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) sum += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  return Math.abs(sum / 2);
};

/**
 * One selectable image body of a canvas whose painting body is a `Choice`
 * (IIIF Cookbook recipe 0033) — e.g. the same subject shot under VL / IR / UVF.
 * All choices paint the same canvas, so annotations are shared across them.
 */
export interface CanvasChoice {
  label: string;
  serviceId: string;
}

/**
 * How the current canvas's images are shown.
 * `single` paints one choice (the behaviour before compare existed); the others
 * paint a second choice (B) over the first (A) and cut or fade it.
 */
export type CompareMode = 'single' | 'swipe' | 'spyglass' | 'overlay';

/** Which way the swipe line runs. */
export type SwipeDirection = 'horizontal' | 'vertical';

/** Radius of the spyglass window, in CSS pixels. */
const LENS_RADIUS = 140;

/** Hides B completely — used in spyglass mode while the pointer is away. */
const CLIP_HIDDEN = 'inset(0 0 0 100%)';

/**
 * The clip-path that leaves B visible: on one side of the swipe line, or inside
 * the spyglass window. Overlay fades B instead of cutting it, so it has none.
 */
const compareClipOf = (
  mode: CompareMode,
  split: number,
  lens: { x: number; y: number } | null,
  direction: SwipeDirection,
): string => {
  if (mode === 'swipe') {
    return direction === 'vertical' ? `inset(${split}% 0 0 0)` : `inset(0 0 0 ${split}%)`;
  }
  if (mode === 'spyglass') {
    return lens ? `circle(${LENS_RADIUS}px at ${lens.x}px ${lens.y}px)` : CLIP_HIDDEN;
  }
  return 'none';
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pickLabel = (label: any): string => {
  if (!label) return '';
  if (typeof label === 'string') return label;
  // v3: LanguageMap
  if (typeof label === 'object') {
    const preferred = label.ja || label.en || label.none || label['@none'];
    if (Array.isArray(preferred) && preferred.length) return String(preferred[0]);
    const firstKey = Object.keys(label)[0];
    const first = firstKey ? label[firstKey] : null;
    if (Array.isArray(first) && first.length) return String(first[0]);
  }
  return '';
};

/** Image API service id of an image body, falling back to the body's own id. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const serviceIdOf = (body: any): string | undefined => {
  if (!body) return undefined;
  const svc = Array.isArray(body.service) ? body.service[0] : body.service;
  return svc?.id || svc?.['@id'] || body.id || body['@id'];
};

/**
 * Selectable image bodies of a canvas. A `Choice` body yields one entry per
 * alternative (recipe 0033); any other image body yields a single entry.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extractChoices = (canvas: any): CanvasChoice[] => {
  const body = canvas?.items?.[0]?.items?.[0]?.body;
  if (!body) return [];
  if (body.type === 'Choice' && Array.isArray(body.items)) {
    return body.items
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((alt: any, i: number) => {
        const serviceId = serviceIdOf(alt);
        return serviceId ? { label: pickLabel(alt.label) || `Image ${i + 1}`, serviceId } : null;
      })
      .filter((c: CanvasChoice | null): c is CanvasChoice => c !== null);
  }
  const serviceId = serviceIdOf(body);
  return serviceId ? [{ label: pickLabel(body.label) || '', serviceId }] : [];
};

export interface CanvasInfo {
  id: string;
  label: string;
  thumbnail?: string;
  /** Range (`structures`) this canvas belongs to. Absent when the manifest has no Range grouping. */
  groupId?: string;
  groupLabel?: string;
  /** Selectable image bodies. Length > 1 only when the painting body is a `Choice`. */
  choices?: CanvasChoice[];
}

interface TwoDCanvasProps {
  manifestUrl: string;
  annotations: Annotation2D[];
  annotationMode: 'none' | 'rect' | 'polygon';
  annotationsVisible: boolean;
  focusAnnotationId?: string | null;
  currentCanvasIndex?: number;
  /** Index into the current canvas's `choices` (Choice bodies only). The A side. */
  currentChoiceIndex?: number;
  /** How A and B are shown together. `single` paints A alone. */
  compareMode?: CompareMode;
  /** Index into `choices` for the B (reference) side. Ignored when `single`. */
  compareChoiceIndex?: number;
  /** Swipe divider, 0–100 (% from the left, or from the top when vertical). */
  compareSplit?: number;
  compareDirection?: SwipeDirection;
  /** B's opacity 0–100, `overlay` only. */
  compareOpacity?: number;
  /** Spyglass magnification of B (1 = the same scale as A). */
  compareZoom?: number;
  /** Fired when the swipe divider is dropped, so the page can own `split`. */
  onCompareSplitChange?: (split: number) => void;
  onRectAnnotation?: (x: number, y: number, width: number, height: number, canvasId: string) => void;
  onPolygonAnnotation?: (points: { x: number; y: number }[], canvasId: string) => void;
  /**
   * 領域クリック時。id はクリックした領域、overlappingIds はその位置に重なっている
   * 全領域（id を先頭に、残りは面積の小さい順）。
   */
  onAnnotationClick?: (id: string, overlappingIds: string[]) => void;
  /** 指定領域が見えるようにビューポートを移動する。nonce を変えるたびに実行 */
  flyToRegion?: { regionId: string; canvasId?: string | null; nonce: number } | null;
  onObjectClick?: () => void;
  onCanvasesLoaded?: (canvases: CanvasInfo[]) => void;
  /**
   * 位置・形を編集中の領域（annotations の id）。指定中はその領域をハンドル付きで表示し、
   * 他の領域のクリック・新規作成・オブジェクト選択は受け付けない。
   */
  editingRegionId?: string | null;
  /** 編集の保存。shape は編集後の形（種類は元のまま） */
  onRegionEditSave?: (regionId: string, shape: Annotation2D) => Promise<void> | void;
  onRegionEditCancel?: () => void;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 編集中の領域のドラッグ操作 */
type EditDrag =
  | { kind: 'move'; start: { x: number; y: number }; orig: Annotation2D }
  | { kind: 'corner'; fixed: { x: number; y: number } }
  | { kind: 'vertex'; index: number };

export default function TwoDCanvas({
  manifestUrl,
  annotations,
  annotationMode,
  annotationsVisible,
  focusAnnotationId,
  currentCanvasIndex = 0,
  currentChoiceIndex = 0,
  compareMode = 'single',
  compareChoiceIndex = 1,
  compareSplit = 50,
  compareDirection = 'horizontal',
  compareOpacity = 50,
  compareZoom = 2,
  onCompareSplitChange,
  onRectAnnotation,
  onPolygonAnnotation,
  onAnnotationClick,
  flyToRegion = null,
  onObjectClick,
  onCanvasesLoaded,
  editingRegionId = null,
  onRegionEditSave,
  onRegionEditCancel,
}: TwoDCanvasProps) {
  const viewerRef = useRef<OpenSeadragon.Viewer | null>(null);
  const osdContainerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const canvasIdRef = useRef<string>('');
  /** 画像の読み込みが完了したキャンバスの ID（canvasIdRef は open 開始時点で切り替わる） */
  const loadedCanvasIdRef = useRef<string>('');
  const annotationsRef = useRef(annotations);
  useEffect(() => { annotationsRef.current = annotations; }, [annotations]);
  const pendingFlyRef = useRef<{ regionId: string; canvasId?: string | null } | null>(null);

  // 保留中の fly-to を、画像と領域データが揃っていれば実行する
  const tryFly = useCallback(() => {
    const viewer = viewerRef.current;
    const req = pendingFlyRef.current;
    if (!viewer || !req || !viewer.world.getItemCount()) return;
    if (req.canvasId && req.canvasId !== loadedCanvasIdRef.current) return;
    const anno = annotationsRef.current.find((a) => a.id === req.regionId);
    const b = anno ? boundsOf(anno) : null;
    if (!b) return;
    pendingFlyRef.current = null;
    const imgSize = viewer.world.getItemAt(0).getContentSize();
    // 領域の周囲に余白を取る（小さすぎる領域は最低サイズまで広げる）
    const w = Math.max(b.w, 0.05), h = Math.max(b.h, 0.05);
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const rect = viewer.viewport.imageToViewportRectangle(
      (cx - w) * imgSize.x, (cy - h) * imgSize.y, 2 * w * imgSize.x, 2 * h * imgSize.y,
    );
    viewer.viewport.fitBounds(rect);
  }, []);

  useEffect(() => {
    if (!flyToRegion) return;
    pendingFlyRef.current = { regionId: flyToRegion.regionId, canvasId: flyToRegion.canvasId };
    tryFly();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyToRegion?.nonce, tryFly]);

  useEffect(() => { tryFly(); }, [annotations, tryFly]);

  // Compare (B) side
  const rootRef = useRef<HTMLDivElement>(null);
  const viewerBRef = useRef<OpenSeadragon.Viewer | null>(null);
  const osdContainerBRef = useRef<HTMLDivElement>(null);
  /** Pointer position for the spyglass, in root-element pixels. */
  const lensRef = useRef<{ x: number; y: number } | null>(null);
  const swipeHandleRef = useRef<HTMLDivElement>(null);
  /** Holds OSD's control docks above every image layer. */
  const controlsLayerRef = useRef<HTMLDivElement>(null);
  const syncingRef = useRef(false);
  /** Bumped once the manifest cache is filled, so the B loader can run. */
  const [manifestReady, setManifestReady] = useState(0);

  const compareActive = compareMode !== 'single';

  // 表示の回転（度）。表示だけの変換で、領域の座標は常に画像の座標で記録する
  const [rotation, setRotation] = useState(0);
  const rotationRef = useRef(0);
  useEffect(() => {
    rotationRef.current = rotation;
    viewerRef.current?.viewport.setRotation(rotation, true);
  }, [rotation]);

  // Rect drag state. 画像の正規化座標で持つ（回転中も画像の軸に沿った矩形になる）
  const [dragRect, setDragRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const dragStartNorm = useRef<{ x: number; y: number } | null>(null);

  // Polygon in-progress points (normalized)。プレビューも正規化座標
  const polygonPointsRef = useRef<{ x: number; y: number }[]>([]);
  const [polygonPreview, setPolygonPreview] = useState<{ x: number; y: number }[]>([]);

  // Refs so OSD handlers (registered once) always see latest values
  const annotationModeRef = useRef(annotationMode);
  const onRectAnnotationRef = useRef(onRectAnnotation);
  const onPolygonAnnotationRef = useRef(onPolygonAnnotation);
  const onObjectClickRef = useRef(onObjectClick);
  const onCanvasesLoadedRef = useRef(onCanvasesLoaded);
  useEffect(() => { annotationModeRef.current = annotationMode; }, [annotationMode]);
  useEffect(() => { onRectAnnotationRef.current = onRectAnnotation; }, [onRectAnnotation]);
  useEffect(() => { onPolygonAnnotationRef.current = onPolygonAnnotation; }, [onPolygonAnnotation]);
  useEffect(() => { onObjectClickRef.current = onObjectClick; }, [onObjectClick]);
  useEffect(() => { onCanvasesLoadedRef.current = onCanvasesLoaded; }, [onCanvasesLoaded]);
  const editingRegionIdRef = useRef(editingRegionId);
  useEffect(() => { editingRegionIdRef.current = editingRegionId; }, [editingRegionId]);

  // The viewport sync handler is registered once but must see the live compare
  // settings, so they are mirrored into refs (as with annotationMode above).
  const compareModeRef = useRef(compareMode);
  const compareZoomRef = useRef(compareZoom);
  useEffect(() => { compareModeRef.current = compareMode; }, [compareMode]);
  useEffect(() => { compareZoomRef.current = compareZoom; }, [compareZoom]);

  // Reset in-progress state when mode changes
  useEffect(() => {
    dragStartNorm.current = null;
    setDragRect(null);
    polygonPointsRef.current = [];
    setPolygonPreview([]);
  }, [annotationMode]);

  // Helper: normalize a pixel Point to image-relative 0–1 coords
  const toNorm = useCallback((viewer: OpenSeadragon.Viewer, px: OpenSeadragon.Point) => {
    const item = viewer.world.getItemAt(0);
    if (!item) return null;
    const imgSize = item.getContentSize();
    // 表示中（current）の位置・回転で逆変換する（toPixel と揃える）
    const vp = viewer.viewport.pointFromPixel(px, true);
    const ip = viewer.viewport.viewportToImageCoordinates(vp);
    return { nx: ip.x / imgSize.x, ny: ip.y / imgSize.y };
  }, []);

  // Helper: convert normalized point to pixel coords in viewer element
  const toPixel = useCallback((viewer: OpenSeadragon.Viewer, nx: number, ny: number) => {
    const item = viewer.world.getItemAt(0);
    if (!item) return null;
    const imgSize = item.getContentSize();
    const vp = viewer.viewport.imageToViewportCoordinates(nx * imgSize.x, ny * imgSize.y);
    return viewer.viewport.viewportToViewerElementCoordinates(vp);
  }, []);

  // Initialize OpenSeadragon viewer once
  useEffect(() => {
    if (!osdContainerRef.current) return;

    const viewer = OpenSeadragon({
      element: osdContainerRef.current,
      prefixUrl: 'https://openseadragon.github.io/openseadragon/images/',
      showNavigationControl: true,
      navigationControlAnchor: OpenSeadragon.ControlAnchor.TOP_RIGHT,
      gestureSettingsMouse: { clickToZoom: false },
      animationTime: 0.3,
      // 既定の WebGL 描画は、CORS ヘッダのない外部 IIIF 画像でテクスチャを作れず canvas 描画に
      // 切り替わるが、その後ビューが動くまで描き直さないため初期表示が空になる。最初から canvas
      // 描画にする（回転にも対応している）
      drawer: 'canvas',
    });
    viewerRef.current = viewer;

    // The annotation overlay is a sibling of the viewer containers (see render),
    // not a child of this one: viewer B is stacked between the two, and a
    // clip-path on B must not cut the annotations. The overlay box matches A's
    // element exactly, so `toPixel` coordinates are unchanged.

    // Same reasoning for OSD's zoom / home / fullscreen buttons: they are built
    // inside A's container, which sits under B, so comparing would bury them
    // and swallow their clicks. Move the docks they live in up to the controls
    // layer, which is above every image. They are absolutely positioned against
    // their offset parent, and that layer has the same box as A's element, so
    // the buttons keep their corners.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const docks = (viewer as any).controls as Record<string, HTMLElement> | undefined;
    const controlsLayer = controlsLayerRef.current;
    if (docks && controlsLayer) {
      (['topleft', 'topright', 'bottomright', 'bottomleft'] as const).forEach((corner) => {
        const dock = docks[corner];
        if (dock) controlsLayer.appendChild(dock);
      });
    }

    // --- Rect mode: press → drag → drag-end ---
    // 始点・終点は画像の正規化座標に直してから矩形にする。画面が回転していても、
    // 記録される矩形は画像の軸に沿ったもの（プレビューも同じ矩形を回転して描く）。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    viewer.addHandler('canvas-press', (event: any) => {
      if (editingRegionIdRef.current) return;
      if (annotationModeRef.current !== 'rect') return;
      const n = toNorm(viewer, event.position);
      dragStartNorm.current = n ? { x: n.nx, y: n.ny } : null;
    });

    const rectFrom = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
      x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y),
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    viewer.addHandler('canvas-drag', (event: any) => {
      if (annotationModeRef.current !== 'rect' || !dragStartNorm.current) return;
      event.preventDefaultAction = true;
      const e = toNorm(viewer, event.position);
      if (e) setDragRect(rectFrom(dragStartNorm.current, { x: e.nx, y: e.ny }));
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    viewer.addHandler('canvas-drag-end', (event: any) => {
      if (annotationModeRef.current !== 'rect' || !dragStartNorm.current) return;
      event.preventDefaultAction = true;

      const e = toNorm(viewer, event.position);
      if (e) {
        const r = rectFrom(dragStartNorm.current, { x: e.nx, y: e.ny });
        if (r.w > 0.005 && r.h > 0.005) {
          onRectAnnotationRef.current?.(r.x, r.y, r.w, r.h, canvasIdRef.current);
        }
      }
      dragStartNorm.current = null;
      setDragRect(null);
    });

    // --- Polygon mode: click to add vertex, double-click to close ---
    // None mode: quick click on empty area → object-level select
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    viewer.addHandler('canvas-click', (event: any) => {
      if (editingRegionIdRef.current) return;
      if (annotationModeRef.current === 'none') {
        if (event.quick) onObjectClickRef.current?.();
        return;
      }
      if (annotationModeRef.current !== 'polygon' || !event.quick) return;
      const norm = toNorm(viewer, event.position);
      if (!norm) return;
      polygonPointsRef.current.push({ x: norm.nx, y: norm.ny });
      // プレビューは正規化座標で持ち、描画時に画面座標へ直す（ズーム・回転に追従）
      setPolygonPreview([...polygonPointsRef.current]);
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    viewer.addHandler('canvas-double-click', () => {
      if (editingRegionIdRef.current) return;
      if (annotationModeRef.current !== 'polygon') return;
      const pts = polygonPointsRef.current;
      if (pts.length >= 3) {
        onPolygonAnnotationRef.current?.(pts, canvasIdRef.current);
      }
      polygonPointsRef.current = [];
      setPolygonPreview([]);
    });

    return () => {
      viewer.destroy();
      viewerRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cache the fetched manifest per URL so canvas switching doesn't re-fetch
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const manifestCacheRef = useRef<{ url: string; canvases: any[] } | null>(null);
  // Which canvas is currently open, so a choice switch can be told apart from a canvas switch.
  const lastOpenedRef = useRef<{ url: string; canvasIndex: number } | null>(null);

  // Load IIIF manifest (fetches once per manifestUrl, then opens canvas at currentCanvasIndex)
  useEffect(() => {
    if (!viewerRef.current || !manifestUrl) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const extractThumbnail = (canvas: any): string | undefined => {
      const t = canvas.thumbnail;
      if (!t) return undefined;
      if (typeof t === 'string') return t;
      if (Array.isArray(t) && t[0]) return t[0].id || t[0]['@id'];
      return t.id || t['@id'];
    };

    /**
     * Map canvasId -> group, from IIIF v3 `structures`.
     * Walks the Range tree and treats the deepest Range that directly contains
     * Canvases as that canvas's group, so a wrapper Range ("撮影対象") does not
     * collapse every canvas into one group.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const groupsFromStructures = (manifest: any) => {
      const map = new Map<string, { id: string; label: string }>();
      const structures = manifest?.structures;
      if (!Array.isArray(structures)) return map;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const walk = (range: any) => {
        if (!range || range.type !== 'Range' || !Array.isArray(range.items)) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const canvasChildren = range.items.filter((it: any) => it?.type === 'Canvas' && it.id);
        if (canvasChildren.length) {
          const group = { id: range.id || '', label: pickLabel(range.label) };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          canvasChildren.forEach((c: any) => {
            if (!map.has(c.id)) map.set(c.id, group);
          });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        range.items.forEach((it: any) => { if (it?.type === 'Range') walk(it); });
      };
      structures.forEach(walk);
      return map;
    };

    /**
     * Opens a canvas, optionally a specific `Choice` alternative. When
     * `preserveView` is set the current zoom/pan is restored after the new image
     * loads — choices of one canvas share a coordinate system, so the viewport
     * carries over exactly.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const openCanvas = (canvas: any, choiceIndex = 0, preserveView = false) => {
      if (!canvas || !viewerRef.current) return;
      const viewer = viewerRef.current;
      const canvasId = canvas.id || canvas['@id'] || '';
      canvasIdRef.current = canvasId;
      viewer.addOnceHandler('open', () => {
        loadedCanvasIdRef.current = canvasId;
        // キャンバスを切り替えても回転は保つ
        viewer.viewport.setRotation(rotationRef.current, true);
        tryFly();
      });

      const bounds = preserveView && viewer.world.getItemCount()
        ? viewer.viewport.getBounds()
        : null;
      const openWith = (serviceId: string) => {
        if (bounds) {
          viewer.addOnceHandler('open', () => {
            // `true` = apply immediately, without the default spring animation.
            viewer.viewport.fitBounds(bounds, true);
          });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (viewer as any).open(`${serviceId}/info.json`);
      };

      // IIIF v3 — including Choice bodies
      const choices = extractChoices(canvas);
      if (choices.length) {
        const choice = choices[Math.max(0, Math.min(choiceIndex, choices.length - 1))];
        openWith(choice.serviceId);
        return;
      }
      // IIIF v2
      const resource = canvas.images?.[0]?.resource;
      if (resource) {
        const serviceId = serviceIdOf(resource);
        if (serviceId) openWith(serviceId);
      }
    };

    const loadManifest = async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let canvases: any[];
        if (manifestCacheRef.current?.url === manifestUrl) {
          canvases = manifestCacheRef.current.canvases;
        } else {
          const res = await fetch(manifestUrl);
          const manifest = await res.json();
          // v3: items[], v2: sequences[0].canvases[]
          canvases = manifest.items || manifest.sequences?.[0]?.canvases || [];
          manifestCacheRef.current = { url: manifestUrl, canvases };

          const groupMap = groupsFromStructures(manifest);

          const infos: CanvasInfo[] = canvases.map((c, i) => {
            const id = c.id || c['@id'] || `canvas-${i}`;
            const group = groupMap.get(id);
            const choices = extractChoices(c);
            return {
              id,
              label: pickLabel(c.label) || `Canvas ${i + 1}`,
              thumbnail: extractThumbnail(c),
              groupId: group?.id,
              groupLabel: group?.label,
              choices: choices.length > 1 ? choices : undefined,
            };
          });
          onCanvasesLoadedRef.current?.(infos);
        }

        if (!canvases.length) return;
        const idx = Math.max(0, Math.min(currentCanvasIndex, canvases.length - 1));
        // Switching between choices of the same canvas keeps zoom/pan; moving to
        // a different canvas (or manifest) starts fresh.
        const sameCanvas =
          lastOpenedRef.current?.url === manifestUrl && lastOpenedRef.current.canvasIndex === idx;
        openCanvas(canvases[idx], currentChoiceIndex, sameCanvas);
        lastOpenedRef.current = { url: manifestUrl, canvasIndex: idx };
        // The cache is filled asynchronously; tell the B loader it can read it.
        setManifestReady((n) => n + 1);
      } catch { /* ignore */ }
    };
    loadManifest();
  }, [manifestUrl, currentCanvasIndex, currentChoiceIndex, tryFly]);

  // --- Compare: viewer B ---------------------------------------------------

  /**
   * Puts B's image where A's is on screen.
   *
   * The two viewports cannot simply share bounds: OSD normalises every image to
   * width 1 (height becomes h/w), so one viewport unit means a different number
   * of image pixels in each viewer whenever the two choices differ in pixel
   * size. Matching bounds would then misplace and mis-scale B.
   *
   * Instead this works in container pixels, which both viewers share: take two
   * opposite corners of A's image, ask A where they land on screen, and fit B's
   * own image corners to those same screen points. `zoom` magnifies B about
   * `lens` (a container-pixel point) for the spyglass.
   */
  const alignB = useCallback((
    viewerA: OpenSeadragon.Viewer,
    viewerB: OpenSeadragon.Viewer,
    lens: { x: number; y: number } | null,
    zoom: number,
  ) => {
    const itemA = viewerA.world.getItemAt(0);
    const itemB = viewerB.world.getItemAt(0);
    if (!itemA || !itemB) return;

    // A が回転していれば B も同じ角度にする。どちらも表示領域の中心まわりに回るので、
    // 以下の位置合わせは回転前の画面座標（NoRotate）で行えばよい。
    const degrees = viewerA.viewport.getRotation(true);
    if (viewerB.viewport.getRotation(true) !== degrees) viewerB.viewport.setRotation(degrees, true);

    const sizeA = itemA.getContentSize();
    // Where A's image corners sit in container pixels right now (before rotation).
    const tl = viewerA.viewport.pixelFromPointNoRotate(itemA.imageToViewportCoordinates(0, 0), true);
    const br = viewerA.viewport.pixelFromPointNoRotate(
      itemA.imageToViewportCoordinates(sizeA.x, sizeA.y), true,
    );
    if (!isFinite(tl.x) || !isFinite(br.x) || br.x === tl.x || br.y === tl.y) return;

    // Magnify about the lens so the point under the cursor stays put. The lens is
    // a point on the (rotated) screen, so take it back to unrotated pixels first.
    const containerA = viewerA.viewport.getContainerSize();
    const lensUnrotated = lens && degrees
      ? new OpenSeadragon.Point(lens.x, lens.y).rotate(-degrees, new OpenSeadragon.Point(containerA.x / 2, containerA.y / 2))
      : lens;
    const about = lensUnrotated ?? { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 };
    const left = about.x + (tl.x - about.x) * zoom;
    const top = about.y + (tl.y - about.y) * zoom;
    const widthPx = (br.x - tl.x) * zoom;

    // B's image must start at the same screen point and be the same width.
    // `fitBounds` would letterbox it (it fits to contain), so set zoom and
    // centre directly.
    //
    // OSD zoom counts viewport widths per container width, so one viewport unit
    // is `container.x * zoom` pixels. B's image spans `imgB.width` units, hence
    // the zoom that renders it `widthPx` wide:
    const imgB = itemB.getBounds(true);
    const container = viewerB.viewport.getContainerSize();
    const zoomB = widthPx / (imgB.width * container.x);
    if (!isFinite(zoomB) || zoomB <= 0) return;

    // Pan so that A's image top-left lands on B's. Only the width is matched:
    // B keeps its own aspect ratio, as two choices of one canvas should agree
    // in shape anyway, and forcing B's height would distort it if they differ.
    const pxPerUnit = container.x * zoomB;
    viewerB.viewport.zoomTo(zoomB, undefined, true);
    viewerB.viewport.panTo(
      new OpenSeadragon.Point(
        imgB.x + (container.x / 2 - left) / pxPerUnit,
        imgB.y + (container.y / 2 - top) / pxPerUnit,
      ),
      true,
    );
  }, []);
  // B shows a second Choice of the same canvas. It never takes input: its
  // viewport is slaved to A, so the two images stay registered pixel for pixel.

  // Create B while comparing, destroy it when leaving compare mode.
  useEffect(() => {
    if (!compareActive || !osdContainerBRef.current) return;

    const noGestures = {
      scrollToZoom: false, clickToZoom: false, dblClickToZoom: false,
      pinchToZoom: false, flickEnabled: false, dragToPan: false,
    };
    const viewerB = OpenSeadragon({
      element: osdContainerBRef.current,
      prefixUrl: 'https://openseadragon.github.io/openseadragon/images/',
      showNavigationControl: false,
      showNavigator: false,
      mouseNavEnabled: false,
      drawer: 'canvas', // A と同じ理由

      // A drives B's size, so B must not poll the container on its own frame.
      autoResize: false,
      // B has no springs of its own; it snaps to whatever A reports.
      animationTime: 0,
      springStiffness: 100,
      blendTime: 0,
      gestureSettingsMouse: noGestures,
      gestureSettingsTouch: noGestures,
      gestureSettingsPen: noGestures,
      gestureSettingsUnknown: noGestures,
    });
    viewerBRef.current = viewerB;

    return () => {
      viewerB.destroy();
      viewerBRef.current = null;
    };
  }, [compareActive]);

  // Slave B's viewport to A's. One-directional: B originates no changes
  // (mouseNavEnabled is false and nothing is bound to B), so there is no loop.
  useEffect(() => {
    const viewerA = viewerRef.current;
    if (!compareActive || !viewerA) return;

    const sync = () => {
      const viewerB = viewerBRef.current;
      if (!viewerB || syncingRef.current) return;
      if (!viewerA.world.getItemCount() || !viewerB.world.getItemCount()) return;
      syncingRef.current = true;
      try {
        // Spyglass magnifies B around the pointer; the others match A exactly.
        const lens = compareModeRef.current === 'spyglass' ? lensRef.current : null;
        alignB(viewerA, viewerB, lens, lens ? compareZoomRef.current : 1);
      } finally {
        syncingRef.current = false;
      }
    };

    const syncResize = () => {
      const viewerB = viewerBRef.current;
      if (!viewerB) return;
      viewerB.viewport.resize(viewerA.viewport.getContainerSize(), true);
      sync();
    };

    viewerA.addHandler('viewport-change', sync);
    viewerA.addHandler('open', sync);
    viewerA.addHandler('resize', syncResize);
    syncResize();

    return () => {
      viewerA.removeHandler('viewport-change', sync);
      viewerA.removeHandler('open', sync);
      viewerA.removeHandler('resize', syncResize);
    };
  }, [compareActive, alignB]);

  // Open B's image (a Choice of the canvas A is showing).
  useEffect(() => {
    const viewerB = viewerBRef.current;
    if (!compareActive || !viewerB) return;
    const canvases = manifestCacheRef.current?.canvases;
    if (!canvases?.length) return;

    const idx = Math.max(0, Math.min(currentCanvasIndex, canvases.length - 1));
    const choices = extractChoices(canvases[idx]);
    const choice = choices[compareChoiceIndex];
    if (!choice) return;

    let cancelled = false;
    viewerB.addOnceHandler('open', () => {
      // Align as soon as B has an image; until then `sync` bails on item count.
      if (cancelled) return;
      const viewerA = viewerRef.current;
      if (!viewerA || !viewerA.world.getItemCount()) return;
      viewerB.viewport.resize(viewerA.viewport.getContainerSize(), true);
      const lens = compareModeRef.current === 'spyglass' ? lensRef.current : null;
      alignB(viewerA, viewerB, lens, lens ? compareZoomRef.current : 1);
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (viewerB as any).open(`${choice.serviceId}/info.json`);

    return () => { cancelled = true; };
  }, [compareActive, currentCanvasIndex, compareChoiceIndex, manifestUrl, manifestReady, alignB]);

  // Cut or fade B. Spyglass rewrites clipPath imperatively on pointer move.
  useEffect(() => {
    const el = osdContainerBRef.current;
    if (!el) return;
    el.style.clipPath = compareClipOf(compareMode, compareSplit, lensRef.current, compareDirection);
    el.style.opacity = compareMode === 'overlay' ? String(compareOpacity / 100) : '1';
  }, [compareMode, compareSplit, compareDirection, compareOpacity, compareActive]);

  // Re-align B whenever the mode or magnification changes. Leaving spyglass
  // must undo its zoom: B keeps whatever viewport it was left with, and A need
  // not move afterwards, so nothing else would correct it.
  useEffect(() => {
    const viewerA = viewerRef.current;
    const viewerB = viewerBRef.current;
    if (!compareActive || !viewerA || !viewerB) return;
    if (!viewerA.world.getItemCount() || !viewerB.world.getItemCount()) return;
    const lens = compareMode === 'spyglass' ? lensRef.current : null;
    alignB(viewerA, viewerB, lens, lens ? compareZoom : 1);
  }, [compareMode, compareZoom, compareActive, alignB]);

  // Spyglass: follow the pointer over A, and magnify B inside the lens.
  useEffect(() => {
    if (compareMode !== 'spyglass') {
      lensRef.current = null;
      return;
    }
    const host = rootRef.current;
    const elB = osdContainerBRef.current;
    if (!host || !elB) return;

    const onMove = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      const lens = { x: e.clientX - r.left, y: e.clientY - r.top };
      lensRef.current = lens;
      elB.style.clipPath = `circle(${LENS_RADIUS}px at ${lens.x}px ${lens.y}px)`;

      const viewerA = viewerRef.current;
      const viewerB = viewerBRef.current;
      if (!viewerA || !viewerB || !viewerB.world.getItemCount()) return;
      // Re-align about the new lens point, so the place under the cursor is the
      // same in both images and only the magnification differs.
      alignB(viewerA, viewerB, lens, compareZoom);
    };
    const onLeave = () => {
      lensRef.current = null;
      elB.style.clipPath = CLIP_HIDDEN;
    };

    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerleave', onLeave);
    return () => {
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
    };
  }, [compareMode, compareZoom, compareActive, alignB]);

  // Draw annotation overlays
  const drawOverlays = useCallback(() => {
    if (!viewerRef.current || !overlayRef.current) return;
    const viewer = viewerRef.current;
    overlayRef.current.innerHTML = '';
    if (!annotationsVisible || !viewer.world.getItemCount()) return;

    // クリック位置に重なっている全領域を求めて通知する
    const handleClick = (e: MouseEvent, clickedId: string) => {
      e.stopPropagation();
      if (editingRegionId) return;
      const r = overlayRef.current?.getBoundingClientRect();
      const norm = r ? toNorm(viewer, new OpenSeadragon.Point(e.clientX - r.left, e.clientY - r.top)) : null;
      const others = norm
        ? annotations
            .filter((a) => a.id !== clickedId && containsPoint(a, norm.nx, norm.ny))
            .sort((a, b) => areaOf(a) - areaOf(b))
            .map((a) => a.id)
        : [];
      onAnnotationClick?.(clickedId, [clickedId, ...others]);
    };

    annotations.forEach((anno) => {
      // 編集中の領域は編集レイヤー（下の JSX）で描く
      if (anno.id === editingRegionId) return;
      const isFocused = anno.id === focusAnnotationId;
      const color = isFocused ? '#2563eb' : '#3b82f6';
      const fill  = isFocused ? 'rgba(59,130,246,0.25)' : 'rgba(59,130,246,0.12)';

      // 矩形も 4 隅を画面座標に直して多角形で描く（画面が回転していても画像に沿う）
      const pts = anno.kind === 'rect'
        ? rectCorners(anno)
        : anno.kind === 'polygon' && anno.points && anno.points.length >= 3 ? anno.points : null;
      if (pts) {
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;';
        const poly = document.createElementNS(svgNS, 'polygon');
        poly.setAttribute('points', pts.map((p) => {
          const px = toPixel(viewer, p.x, p.y);
          return px ? `${px.x},${px.y}` : '0,0';
        }).join(' '));
        poly.setAttribute('fill', fill);
        poly.setAttribute('stroke', color);
        poly.setAttribute('stroke-width', '2');
        poly.setAttribute('stroke-linejoin', 'round');
        poly.style.pointerEvents = 'all';
        poly.style.cursor = 'pointer';
        const title = document.createElementNS(svgNS, 'title');
        title.textContent = anno.label;
        poly.appendChild(title);
        poly.addEventListener('click', (e) => handleClick(e, anno.id));
        svg.appendChild(poly);
        overlayRef.current?.appendChild(svg);
      }
    });
  }, [annotations, annotationsVisible, focusAnnotationId, onAnnotationClick, toPixel, toNorm, editingRegionId]);

  // --- 領域の位置・形の編集 ---
  const [editDraft, setEditDraft] = useState<Annotation2D | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  /** ビューポートが動いたらハンドルの画面位置を描き直す */
  const [, setViewTick] = useState(0);
  const editDragRef = useRef<EditDrag | null>(null);

  // 編集開始時に元の形を下書きにする（編集中に元データが更新されても下書きは保つ）
  useEffect(() => {
    if (!editingRegionId) { setEditDraft(null); return; }
    const anno = annotationsRef.current.find((a) => a.id === editingRegionId);
    setEditDraft(anno ? { ...anno, points: anno.points?.map((p) => ({ ...p })) } : null);
    setEditSaving(false);
  }, [editingRegionId]);

  // 画面座標を React で描いているもの（編集ハンドル・作成中のポリゴン・矩形のプレビュー）は
  // ズーム・パン・回転のたびに描き直す
  const needsViewTick = !!editingRegionId || polygonPreview.length > 0 || !!dragRect;
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !needsViewTick) return;
    const tick = () => setViewTick((n) => n + 1);
    viewer.addHandler('update-viewport', tick);
    return () => { viewer.removeHandler('update-viewport', tick); };
  }, [needsViewTick]);

  // Esc でキャンセル
  useEffect(() => {
    if (!editingRegionId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onRegionEditCancel?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingRegionId, onRegionEditCancel]);

  const normFromClient = useCallback((clientX: number, clientY: number) => {
    const viewer = viewerRef.current;
    const r = overlayRef.current?.getBoundingClientRect();
    if (!viewer || !r) return null;
    const n = toNorm(viewer, new OpenSeadragon.Point(clientX - r.left, clientY - r.top));
    return n ? { x: clamp01(n.nx), y: clamp01(n.ny) } : null;
  }, [toNorm]);

  const startEditDrag = useCallback((e: React.PointerEvent, drag: EditDrag) => {
    e.preventDefault();
    e.stopPropagation();
    editDragRef.current = drag;
    const move = (ev: PointerEvent) => {
      const d = editDragRef.current;
      const p = normFromClient(ev.clientX, ev.clientY);
      if (!d || !p) return;
      setEditDraft((cur) => {
        if (!cur) return cur;
        if (d.kind === 'vertex' && cur.points) {
          const points = cur.points.map((q, i) => (i === d.index ? p : q));
          return { ...cur, points };
        }
        if (d.kind === 'corner') {
          return {
            ...cur,
            x: Math.min(d.fixed.x, p.x), y: Math.min(d.fixed.y, p.y),
            width: Math.abs(p.x - d.fixed.x), height: Math.abs(p.y - d.fixed.y),
          };
        }
        if (d.kind === 'move') {
          const o = d.orig;
          const b = boundsOf(o);
          if (!b) return cur;
          // 画像の外にはみ出さない範囲で平行移動
          const dx = Math.min(1 - (b.x + b.w), Math.max(-b.x, p.x - d.start.x));
          const dy = Math.min(1 - (b.y + b.h), Math.max(-b.y, p.y - d.start.y));
          if (o.kind === 'rect') return { ...cur, x: (o.x ?? 0) + dx, y: (o.y ?? 0) + dy };
          return { ...cur, points: o.points?.map((q) => ({ x: q.x + dx, y: q.y + dy })) };
        }
        return cur;
      });
    };
    const up = () => {
      editDragRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [normFromClient]);

  const editDraftValid = !!editDraft && (
    editDraft.kind === 'rect'
      ? (editDraft.width ?? 0) > 0.005 && (editDraft.height ?? 0) > 0.005
      : (editDraft.points?.length ?? 0) >= 3
  );

  const saveEdit = async () => {
    if (!editingRegionId || !editDraft || !editDraftValid || editSaving) return;
    setEditSaving(true);
    try {
      await onRegionEditSave?.(editingRegionId, editDraft);
    } finally {
      setEditSaving(false);
    }
  };

  /** 編集レイヤー（ハンドル・下書きの形）。画面座標はレンダーごとに計算する */
  const renderEditLayer = () => {
    const viewer = viewerRef.current;
    if (!viewer || !editDraft || !viewer.world.getItemCount()) return null;
    const px = (x: number, y: number) => toPixel(viewer, x, y) ?? { x: 0, y: 0 };
    const handle = (key: string, x: number, y: number, onDown: (e: React.PointerEvent) => void, opts: { small?: boolean; title?: string; onDouble?: () => void; cursor?: string } = {}) => {
      const p = px(x, y);
      return (
        <circle
          key={key}
          cx={p.x}
          cy={p.y}
          r={opts.small ? 4 : 6}
          fill={opts.small ? 'rgba(255,255,255,0.85)' : '#f59e0b'}
          stroke={opts.small ? '#f59e0b' : 'white'}
          strokeWidth={2}
          style={{ pointerEvents: 'all', cursor: opts.cursor ?? 'grab' }}
          onPointerDown={onDown}
          onDoubleClick={(e) => { e.stopPropagation(); opts.onDouble?.(); }}
        >
          {opts.title && <title>{opts.title}</title>}
        </circle>
      );
    };
    const moveDown = (e: React.PointerEvent) => {
      const p = normFromClient(e.clientX, e.clientY);
      if (p) startEditDrag(e, { kind: 'move', start: p, orig: editDraft });
    };
    const shapeStyle = { pointerEvents: 'all' as const, cursor: 'move' };

    if (editDraft.kind === 'rect') {
      const x = editDraft.x ?? 0, y = editDraft.y ?? 0, w = editDraft.width ?? 0, h = editDraft.height ?? 0;
      const corners = rectCorners({ x, y, width: w, height: h }) ?? [];
      // 角の向きは画面の回転で変わるので、リサイズのカーソルは汎用のものにする
      return (
        <>
          <polygon points={corners.map((c) => { const p = px(c.x, c.y); return `${p.x},${p.y}`; }).join(' ')}
            fill="rgba(245,158,11,0.18)" stroke="#f59e0b" strokeWidth={2} strokeDasharray="6 3"
            style={shapeStyle} onPointerDown={moveDown} />
          {corners.map((c, i) => handle(`c${i}`, c.x, c.y,
            (e) => startEditDrag(e, { kind: 'corner', fixed: corners[(i + 2) % 4] }),
            { cursor: 'crosshair' }))}
        </>
      );
    }

    const pts = editDraft.points ?? [];
    return (
      <>
        <polygon points={pts.map((q) => { const p = px(q.x, q.y); return `${p.x},${p.y}`; }).join(' ')}
          fill="rgba(245,158,11,0.18)" stroke="#f59e0b" strokeWidth={2} strokeDasharray="6 3"
          style={shapeStyle} onPointerDown={moveDown} />
        {/* 辺の中点: ドラッグすると頂点を追加 */}
        {pts.map((q, i) => {
          const n = pts[(i + 1) % pts.length];
          const mx = (q.x + n.x) / 2, my = (q.y + n.y) / 2;
          return handle(`m${i}`, mx, my, (e) => {
            setEditDraft((cur) => {
              if (!cur?.points) return cur;
              const points = [...cur.points];
              points.splice(i + 1, 0, { x: mx, y: my });
              return { ...cur, points };
            });
            startEditDrag(e, { kind: 'vertex', index: i + 1 });
          }, { small: true, title: 'ドラッグで頂点を追加', cursor: 'copy' });
        })}
        {pts.map((q, i) => handle(`v${i}`, q.x, q.y,
          (e) => startEditDrag(e, { kind: 'vertex', index: i }),
          {
            title: 'ドラッグで移動・ダブルクリックで削除',
            onDouble: () => setEditDraft((cur) =>
              cur?.points && cur.points.length > 3
                ? { ...cur, points: cur.points.filter((_, k) => k !== i) }
                : cur),
          }))}
      </>
    );
  };

  useEffect(() => {
    if (!viewerRef.current) return;
    const viewer = viewerRef.current;
    viewer.addHandler('update-viewport', drawOverlays);
    viewer.addHandler('open', drawOverlays);
    drawOverlays();
    return () => {
      viewer.removeHandler('update-viewport', drawOverlays);
      viewer.removeHandler('open', drawOverlays);
    };
  }, [drawOverlays]);

  // Drag the swipe divider. Updates clip-path and the handle imperatively for a
  // smooth 60fps drag, and commits the value to the owner on release.
  const onSwipeDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    const elB = osdContainerBRef.current;
    const handle = swipeHandleRef.current;
    if (!root || !elB) return;
    e.preventDefault();
    e.stopPropagation();

    const vertical = compareDirection === 'vertical';
    let latest = compareSplit;

    const move = (ev: PointerEvent) => {
      const r = root.getBoundingClientRect();
      const pct = vertical
        ? ((ev.clientY - r.top) / r.height) * 100
        : ((ev.clientX - r.left) / r.width) * 100;
      latest = Math.min(100, Math.max(0, pct));
      elB.style.clipPath = compareClipOf('swipe', latest, null, compareDirection);
      if (handle) {
        if (vertical) handle.style.top = `${latest}%`;
        else handle.style.left = `${latest}%`;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onCompareSplitChange?.(latest);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [compareDirection, compareSplit, onCompareSplitChange]);

  const cursor = annotationMode === 'none' ? 'default' : annotationMode === 'polygon' ? 'crosshair' : 'crosshair';

  return (
    // `isolate` makes this a stacking context, so the z-indexes below are
    // resolved among themselves and cannot rise above the page's own chrome
    // (the canvas / compare switcher) that is layered over this component.
    // overflow-hidden: 領域の SVG は overflow:visible なので、拡大時にビューアの枠の外へ描かれないよう切る
    <div ref={rootRef} className="relative isolate overflow-hidden w-full h-full bg-gray-900" style={{ cursor }}>
      {/* A: the interactive viewer — all drawing and clicking happens here. */}
      <div ref={osdContainerRef} className="absolute inset-0" style={{ zIndex: 0 }} />

      {/* B: the reference image, cut by clip-path or faded. Never takes input. */}
      <div
        ref={osdContainerBRef}
        className="absolute inset-0"
        style={{ zIndex: 10, pointerEvents: 'none', display: compareActive ? 'block' : 'none' }}
      />

      {/* Annotations — above both images, so a clip-path on B never cuts them. */}
      <div ref={overlayRef} className="absolute inset-0 pointer-events-none" style={{ zIndex: 20 }} />

      {/* Rect drag preview（画像の軸に沿った矩形を、表示の回転に合わせて描く） */}
      {dragRect && viewerRef.current && (
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" style={{ zIndex: 30 }}>
          <polygon
            points={(rectCorners({ x: dragRect.x, y: dragRect.y, width: dragRect.w, height: dragRect.h }) ?? [])
              .map((p) => {
                const px = toPixel(viewerRef.current!, p.x, p.y);
                return px ? `${px.x},${px.y}` : '0,0';
              })
              .join(' ')}
            fill="rgba(59,130,246,0.2)"
            stroke="#3b82f6"
            strokeWidth={2}
          />
        </svg>
      )}

      {/* Polygon in-progress preview */}
      {annotationMode === 'polygon' && polygonPreview.length > 0 && (
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
          style={{ zIndex: 30 }}
        >
          <polyline
            points={polygonPreview.map(p => {
              const px = viewerRef.current ? toPixel(viewerRef.current, p.x, p.y) : null;
              return px ? `${px.x},${px.y}` : '0,0';
            }).join(' ')}
            fill="rgba(59,130,246,0.15)"
            stroke="#3b82f6"
            strokeWidth={2}
            strokeDasharray="4 2"
          />
          {polygonPreview.map((p, i) => {
            const px = viewerRef.current ? toPixel(viewerRef.current, p.x, p.y) : null;
            return px ? <circle key={i} cx={px.x} cy={px.y} r={4} fill="#3b82f6" stroke="white" strokeWidth={1.5} /> : null;
          })}
        </svg>
      )}

      {/* 領域の位置・形の編集 */}
      {editingRegionId && editDraft && (
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" style={{ zIndex: 35 }}>
          {renderEditLayer()}
        </svg>
      )}
      {editingRegionId && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 bg-[var(--card-bg)]/95 backdrop-blur-sm border border-amber-400 rounded-lg px-4 py-2 text-sm shadow">
          <span className="text-[var(--text-secondary)]">
            {!editDraft
              ? 'この領域は表示中のキャンバスにありません'
              : editDraft.kind === 'rect'
              ? '枠をドラッグで移動・角をドラッグで大きさを変更'
              : '形をドラッグで移動・頂点をドラッグで変形（ダブルクリックで削除・辺の中点で追加）'}
          </span>
          <button type="button" onClick={() => onRegionEditCancel?.()}
            className="px-3 py-1 text-xs rounded-md border border-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--secondary-bg)]">
            キャンセル
          </button>
          <button type="button" onClick={saveEdit} disabled={!editDraftValid || editSaving}
            className="px-3 py-1 text-xs rounded-md bg-amber-500 text-white hover:opacity-90 disabled:opacity-50">
            {editSaving ? '保存中…' : '保存'}
          </button>
        </div>
      )}

      {/* Swipe divider. Dragging writes the clip-path and its own position
          directly, and only reports the final value on release — the page that
          owns `split` is large and should not re-render on every frame. */}
      {compareMode === 'swipe' && (
        <div
          ref={swipeHandleRef}
          role="separator"
          aria-orientation={compareDirection === 'vertical' ? 'horizontal' : 'vertical'}
          aria-label="Compare divider"
          onPointerDown={onSwipeDown}
          className={`absolute flex items-center justify-center touch-none ${
            compareDirection === 'vertical'
              ? 'left-0 right-0 h-4 -mt-2 cursor-ns-resize'
              : 'top-0 bottom-0 w-4 -ml-2 cursor-ew-resize'
          }`}
          style={{
            zIndex: 40,
            ...(compareDirection === 'vertical'
              ? { top: `${compareSplit}%` }
              : { left: `${compareSplit}%` }),
          }}
        >
          <div
            className={`bg-white shadow-[0_0_4px_rgba(0,0,0,0.6)] ${
              compareDirection === 'vertical' ? 'h-0.5 w-full' : 'w-0.5 h-full'
            }`}
          />
          <div className="absolute w-7 h-7 rounded-full bg-white shadow flex items-center justify-center text-gray-700 text-xs select-none">
            {compareDirection === 'vertical' ? '⇕' : '⇔'}
          </div>
        </div>
      )}

      {/* 表示の回転（連続的に変えられる。0° に戻すボタン付き） */}
      <div
        className="absolute bottom-4 left-4 z-40 flex items-center gap-2 bg-[var(--card-bg)]/90 backdrop-blur-sm border border-[var(--border)] rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] shadow"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <span title="画像の表示を回転（領域の座標は画像の座標で記録されます）">回転</span>
        <input
          type="range"
          min={-180}
          max={180}
          step={0.5}
          value={rotation}
          onChange={(e) => setRotation(normalizeDegrees(Number(e.target.value)))}
          onDoubleClick={() => setRotation(0)}
          className="w-36 accent-[var(--primary)] cursor-pointer"
          aria-label="表示の回転"
        />
        <span className="w-12 text-right font-mono tabular-nums text-[var(--text-primary)]">{rotation.toFixed(1)}°</span>
        <button
          type="button"
          onClick={() => setRotation(0)}
          disabled={rotation === 0}
          className={`flex items-center gap-1 px-2 py-1 rounded-md border font-medium transition-colors ${
            rotation === 0
              ? 'border-[var(--border)] text-[var(--text-secondary)] opacity-50 cursor-default'
              : 'border-[var(--primary)] text-[var(--primary)] hover:bg-[var(--primary)] hover:text-white'
          }`}
          title="元の角度（0°）に戻す"
          aria-label="回転をリセット"
        >
          <LuRotateCcw className="w-3.5 h-3.5" />
          リセット
        </button>
      </div>

      {/* OSD's own buttons, re-parented here on init so they stay clickable
          above B. The layer itself lets pointer events through; the docks
          inside it are opaque to them, so drawing on A is unaffected. */}
      <div
        ref={controlsLayerRef}
        className="absolute inset-0 pointer-events-none [&>*]:pointer-events-auto"
        style={{ zIndex: 50 }}
      />

      {annotationMode !== 'none' && !editingRegionId && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 bg-[var(--card-bg)]/90 backdrop-blur-sm border border-[var(--border)] rounded-lg px-4 py-2 text-sm text-[var(--text-secondary)]">
          {annotationMode === 'rect'
            ? 'Drag to select a region'
            : `Click to add points (${polygonPreview.length}) — double-click to close polygon`}
        </div>
      )}
    </div>
  );
}
