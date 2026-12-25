'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { auth } from '@/lib/firebase/firebase';
import { useAuthState } from 'react-firebase-hooks/auth';
import type { NextPage } from 'next';
import SignIn from '@/app/components/SignIn';
import ProjectSwitcher from '@/app/components/ProjectSwitcher';
import type { Annotation2D, CanvasInfo, CompareMode, SwipeDirection } from '@/app/components/TwoDCanvas';

const TwoDCanvas = dynamic(() => import('@/app/components/TwoDCanvas'), { ssr: false });
import { FaPencilAlt, FaBook, FaRegFilePdf, FaTrashAlt, FaList, FaUpload } from 'react-icons/fa';
import { LuMousePointer, LuSquareDashed, LuLasso, LuEye, LuEyeOff } from 'react-icons/lu';
import { FaLink } from 'react-icons/fa6';
import { PiShareNetwork } from 'react-icons/pi';
import { IoDocumentTextOutline } from 'react-icons/io5';
import { LiaMapMarkedSolid } from 'react-icons/lia';
import { useAtom, useSetAtom } from 'jotai';
import { infoPanelAtom, regionPanelAtom, objectAnnotationListAtom, objectAnnotationPanelOpenAtom } from '@/app/atoms/infoPanelAtom';
import { showAllProjectsAtom } from '@/app/atoms/annotationFilterAtom';
import ForeignProjectBadge from '@/app/components/ForeignProjectBadge';
import CreatorName from '@/app/components/CreatorName';
import { LuGlobe } from 'react-icons/lu';


import { createSlug } from '@/utils/converter';
import { renderMarkdown } from '@/utils/markdown';

import { v4 as uuidv4 } from 'uuid';

import db from '@/lib/firebase/firebase';
import { deleteDoc, doc, getDoc, getDocs, updateDoc, collection, addDoc, onSnapshot } from 'firebase/firestore';
import { createWikidataItem } from '@/lib/services/wikidata';
import { objectAnnotationService } from '@/lib/services/objectMetadata';
import { deleteRegionIfUnused, updateRegionSelector, canEditRegion } from '@/lib/services/regions';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { MediaItem, WikidataItem, BibliographyItem, AuthorityRelationType, AuthorityEntityType, MediaRelationType, ReferenceLevel, MediaRoleType, LocationItem, TagItem } from '@/types/main';
import type { TagFormData } from '@/app/components/dialogs/TagDialog';

// Custom hooks
import { useManifestUrl } from '@/app/hooks/useManifestUrl';
import { useObjectMetadata } from '@/app/hooks/useObjectMetadata';
import { useAnnotationList } from '@/app/hooks/useAnnotationList';
import { useIIIFThumbnails } from '@/app/hooks/useIIIFThumbnails';
import { useTagVocabulary } from '@/app/hooks/useTagVocabulary';
import { useCurrentProject } from '@/app/hooks/useCurrentProject';

// Dialog components
import {
  MediaDialog,
  WikidataDialog,
  BibliographyDialog,
  TitleEditDialog,
  DescriptionDialog,
  AnnotationListDialog,
  TagDialog,
} from '@/app/components/dialogs';
import type { BibliographyFormData } from '@/app/components/dialogs/BibliographyDialog';
import { buildBibliographyItem } from '@/utils/bibliography';
import BibliographyDetails from '@/app/components/BibliographyDetails';
import RegionAnnotationList from '@/app/components/RegionAnnotationList';
import { canManageProject } from '@/lib/services/projects';
import { buildRegionPanel, fetchAnnotationTarget } from '@/lib/services/regionAnnotations';
import { panelHeadingClass } from '@/app/components/panelStyles';
import { FEATURES } from '@/lib/features';

// Display modes offered when the canvas has a Choice body. `single` is the
// plain one-image view; the rest show a second choice over the first.
const COMPARE_MODES: { value: CompareMode; label: string }[] = [
  { value: 'single', label: '単体' },
  { value: 'swipe', label: 'スワイプ' },
  { value: 'spyglass', label: 'ルーペ' },
  { value: 'overlay', label: '重ね' },
];

const compareLabelClass = 'flex items-center gap-1 text-[11px] leading-tight text-white/80';
// `text-black` keeps the open menu legible: the popup is drawn by the OS in its
// own colours, not against the dark bar.
const compareSelectClass =
  'bg-white/10 text-white rounded px-1.5 py-0.5 text-[11px] max-w-[10rem] [&>option]:text-black';

const Home: NextPage = () => {
  const [user] = useAuthState(auth);

  const [annotationsVisible, setAnnotationsVisible] = useState(true);
  const [annotationMode, setAnnotationMode] = useState<'none' | 'rect' | 'polygon'>('none');
  const [canvases, setCanvases] = useState<CanvasInfo[]>([]);
  const [currentCanvasIndex, setCurrentCanvasIndex] = useState(0);
  const [canvasPage, setCanvasPage] = useState(0);
  const [currentChoiceIndex, setCurrentChoiceIndex] = useState(0);
  const CANVAS_PAGE_SIZE = 5;

  // How the chosen images are shown: one at a time, or two compared. Annotations
  // always belong to the A side (they are shared across choices anyway).
  const [compareMode, setCompareMode] = useState<CompareMode>('single');
  const [compareChoiceIndex, setCompareChoiceIndex] = useState(1);
  const [compareSplit, setCompareSplit] = useState(50);
  const [compareDirection, setCompareDirection] = useState<SwipeDirection>('horizontal');
  const [compareOpacity, setCompareOpacity] = useState(50);
  const [compareZoom, setCompareZoom] = useState(2);

  // Selectable image bodies of the current canvas (IIIF `Choice`, e.g. VL / IR /
  // UVF of one subject). They all paint the same canvas, so annotations are shared.
  const currentChoices = canvases[currentCanvasIndex]?.choices ?? [];

  // Reset the choice when moving to another canvas, which may offer different ones.
  useEffect(() => {
    setCurrentChoiceIndex(0);
    setCompareMode('single');
    setCompareChoiceIndex(1);
  }, [currentCanvasIndex]);

  // Comparing needs two choices; fall back if the canvas cannot offer them.
  useEffect(() => {
    if (currentChoices.length <= 1) setCompareMode('single');
    else if (compareChoiceIndex >= currentChoices.length) setCompareChoiceIndex(1);
  }, [currentChoices.length, compareChoiceIndex]);

  // A and B must differ; nudge B aside when A is moved onto it.
  useEffect(() => {
    if (compareMode === 'single' || currentChoices.length <= 1) return;
    if (compareChoiceIndex === currentChoiceIndex) {
      setCompareChoiceIndex((currentChoiceIndex + 1) % currentChoices.length);
    }
  }, [compareMode, compareChoiceIndex, currentChoiceIndex, currentChoices.length]);

  // Canvas groups from the manifest's `structures` (e.g. 表面 / 裏面, each holding
  // the same subject shot under different imaging modalities). Empty when the
  // manifest has no Range grouping — the switcher then stays a flat pager.
  const canvasGroups = useMemo(() => {
    const groups: { id: string; label: string; indices: number[] }[] = [];
    const byId = new Map<string, number>();
    canvases.forEach((c, i) => {
      if (!c.groupId) return;
      let pos = byId.get(c.groupId);
      if (pos === undefined) {
        pos = groups.length;
        byId.set(c.groupId, pos);
        groups.push({ id: c.groupId, label: c.groupLabel || `Group ${pos + 1}`, indices: [] });
      }
      groups[pos].indices.push(i);
    });
    // A single group conveys no more than the flat list does.
    return groups.length > 1 && groups.every((g) => g.indices.length) ? groups : [];
  }, [canvases]);

  const activeGroupIndex = useMemo(() => {
    if (!canvasGroups.length) return 0;
    const found = canvasGroups.findIndex((g) => g.indices.includes(currentCanvasIndex));
    return found >= 0 ? found : 0;
  }, [canvasGroups, currentCanvasIndex]);

  // Keep the pager showing the page that contains the currently selected canvas.
  useEffect(() => {
    if (canvases.length === 0) return;
    setCanvasPage(Math.floor(currentCanvasIndex / CANVAS_PAGE_SIZE));
  }, [currentCanvasIndex, canvases.length]);


  // Custom hooks
  const { manifestUrl, handleManifestUrlChange } = useManifestUrl();

  // Reset canvas selection when manifest URL changes
  useEffect(() => {
    setCanvases([]);
    setCurrentCanvasIndex(0);
  }, [manifestUrl]);
  const { projectId, canEdit: projectCanEdit, project: currentProject, role: projectRole } = useCurrentProject();
  const [showAllProjects, setShowAllProjects] = useAtom(showAllProjectsAtom);
  const [infoPanelContent] = useAtom(infoPanelAtom);
  const [regionPanelContent, setRegionPanelContent] = useAtom(regionPanelAtom);
  const [objectAnnotationList, setObjectAnnotationList] = useAtom(objectAnnotationListAtom);
  const [objectAnnotationPanelOpen, setObjectAnnotationPanelOpen] = useAtom(objectAnnotationPanelOpenAtom);
  const {
    objectMetadata,
    setObjectMetadata,
  } = useObjectMetadata(manifestUrl, projectId);
  const {
    annotationList,
    isAnnotationListOpen,
    setIsAnnotationListOpen,
    handleAnnotationListOpen,
  } = useAnnotationList(manifestUrl, projectId, showAllProjects);
  // ビューア上で強調する領域と、ビューポート移動の要求
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null);
  /** 位置・形を編集中の領域（領域の作成者のみ） */
  const [editingRegionId, setEditingRegionId] = useState<string | null>(null);
  const [flyToRegion, setFlyToRegion] = useState<{ regionId: string; canvasId?: string | null; nonce: number } | null>(null);

  // 現在開いているアノテが他プロジェクトのものか
  const isForeignAnnotation =
    !!infoPanelContent?.researchProjectId &&
    !!projectId &&
    infoPanelContent.researchProjectId !== projectId;
  const isAnnotationCreator = infoPanelContent?.creator === user?.uid;
  // 編集権限（共同編集）：プロジェクトに編集権限があり、かつ自プロジェクトのアノテなら作成者でなくても編集できる。
  // researchProjectId のない旧データは Firestore ルール上 creator のみ
  const annotationCanEdit =
    projectCanEdit &&
    !isForeignAnnotation &&
    (infoPanelContent?.researchProjectId ? infoPanelContent.researchProjectId === projectId : isAnnotationCreator);
  // 削除権限：作成者か、プロジェクト owner（自プロジェクトの全アノテーション）。editor は他人のアノテを削除しない
  // （researchProjectId のない旧データは Firestore ルール上 creator のみ）
  const isProjectOwner = canManageProject(projectRole ?? null);
  const annotationCanDelete =
    (projectCanEdit && !isForeignAnnotation && isAnnotationCreator) ||
    (isProjectOwner && !!projectId && infoPanelContent?.researchProjectId === projectId);

  // infoPanelContentという連想配列を作成

  const [infoTab, setInfoTab] = useState<'resources' | 'linkedData' | 'references' | 'location'>('resources');

  // ----- タグ（key:value の軽量分類） -----
  const [isTagDialogOpen, setIsTagDialogOpen] = useState(false);
  const { keys: tagKeys, valuesFor: tagValuesFor, record: recordTagVocabulary } = useTagVocabulary(projectId);

  const saveTag = async (data: TagFormData) => {
    if (!infoPanelContent?.id || !user) return;
    const docRef = doc(db, 'test', infoPanelContent.id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) {
      console.warn('No such document!');
      return;
    }
    const existing = (docSnap.data().tags ?? []) as TagItem[];
    const addedAt = Date.now();
    // 同一 key:value の重複付与は無視する。同じ key に複数の値を付けるのは正常系
    const newTags: TagItem[] = data.values
      .filter((v) => !existing.some((t) => t.key === data.key && t.value === v))
      .map((v) => ({
        key: data.key,
        value: v,
        addedBy: user.uid,
        addedAt,
        ...(data.addedComment && { addedComment: data.addedComment }),
      }));
    if (newTags.length === 0) {
      setIsTagDialogOpen(false);
      return;
    }
    const tags = [...existing, ...newTags];
    await updateDoc(docRef, { tags });
    setInfoPanel({ ...infoPanelContent, tags });
    await recordTagVocabulary(newTags);
    setIsTagDialogOpen(false);
  };

  const deleteTag = async (index: number) => {
    if (!infoPanelContent?.id) return;
    const docRef = doc(db, 'test', infoPanelContent.id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return;
    const existing = (docSnap.data().tags ?? []) as TagItem[];
    const tags = existing.filter((_, i) => i !== index);
    await updateDoc(docRef, { tags });
    setInfoPanel({ ...infoPanelContent, tags });
  };

  interface MediaItem {
    id: string;
    type: string;
    source: string;
    caption: string;
  }

  /*
  interface InfoPanelContent {
    title: string;
    description: OutputData | undefined; // descriptionをOutputData型に変更
    id: string;
    creator?: string;
    media?: MediaItem[];
    wikidata?: WikidataItem[];
    bibliography?: BibliographyItem[];
  }
  */

  const [uploadedAuthorityContent, setUploadedAuthorityContent] = useState('');
  const [uploadedMediaContent, setUploadedMediaContent] = useState('');
  const [uploadedBibContent, setUploadedBibContent] = useState('');

  const [isRDFDialogOpen, setIsRDFDialogOpen] = useState(false);
  const [isMediaDialogOpen, setIsMediaDialogOpen] = useState(false);
  const [isBibDialogOpen, setIsBibDialogOpen] = useState(false);
  const [isDescDialogOpen, setIsDescDialogOpen] = useState(false);
  const [isWikidataDialogOpen, setIsWikidataDialogOpen] = useState(false);
  const [isTitleDialogOpen, setIsTitleDialogOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');

  const [isMediaUploadDialogOpen, setIsMediaUploadDialogOpen] = useState(false);
  const [isAuthorityUploadDialogOpen, setIsAuthorityUploadDialogOpen] = useState(false);
  const [isBibUploadDialogOpen, setIsBibUploadDialogOpen] = useState(false);
  const [isBulkWikidataDialogOpen, setIsBulkWikidataDialogOpen] = useState(false);

  // Object専用のダイアログ状態
  const [isObjectMediaDialogOpen, setIsObjectMediaDialogOpen] = useState(false);
  const [isObjectWikidataDialogOpen, setIsObjectWikidataDialogOpen] = useState(false);
  const [isObjectBibDialogOpen, setIsObjectBibDialogOpen] = useState(false);

  // Edit mode state for annotation-level resources
  const [editMediaIndex, setEditMediaIndex] = useState<number | null>(null);
  const [editWikiIndex, setEditWikiIndex] = useState<number | null>(null);
  const [editBibIndex, setEditBibIndex] = useState<number | null>(null);

  // Edit mode state for object-level resources
  const [editObjectMediaIndex, setEditObjectMediaIndex] = useState<number | null>(null);
  const [editObjectWikiIndex, setEditObjectWikiIndex] = useState<number | null>(null);
  const [editObjectBibIndex, setEditObjectBibIndex] = useState<number | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [isObjectMediaUploadDialogOpen, setIsObjectMediaUploadDialogOpen] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [isObjectAuthorityUploadDialogOpen, setIsObjectAuthorityUploadDialogOpen] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [isObjectBibUploadDialogOpen, setIsObjectBibUploadDialogOpen] = useState(false);
  const [bulkWikidataFile, setBulkWikidataFile] = useState<string>('');
  const [bulkWikidataResult, setBulkWikidataResult] = useState<{
    matched: { label: string; annotationTitle: string; wikidata: string }[];
    skipped: { label: string; reason: string }[];
    notFound: { label: string }[];
  } | null>(null);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ current: 0, total: 0, currentLabel: '' });
  const [bulkWikidataLang, setBulkWikidataLang] = useState('ja');
  // 2D annotations
  const [annotations2D, setAnnotations2D] = useState<Annotation2D[]>([]);
  // pending annotation waiting for title input
  const [pendingAnnotation, setPendingAnnotation] = useState<{
    kind: 'rect';
    x: number; y: number; width: number; height: number; canvasId: string;
  } | {
    kind: 'polygon';
    points: { x: number; y: number }[]; canvasId: string;
  } | null>(null);
  const [pendingTitle, setPendingTitle] = useState('');
  const [regionNewTitle, setRegionNewTitle] = useState('');
  const [isRegionNewAnnotationOpen, setIsRegionNewAnnotationOpen] = useState(false);
  const setInfoPanel = useSetAtom(infoPanelAtom);
  const setRegionPanel = useSetAtom(regionPanelAtom);

  // アノテーション一覧から選んだアノテーションへ移動：キャンバスを切り替え、領域へズームし、詳細を開く
  const jumpToAnnotation = async (annotationId: string) => {
    const t = await fetchAnnotationTarget(annotationId);
    if (!t) return;
    setRegionPanel(null);
    setObjectAnnotationPanelOpen(false);
    setInfoPanel(t.panel);
    setActiveRegionId(t.regionId);
    const idx = t.canvasId ? canvases.findIndex((c) => c.id === t.canvasId) : -1;
    if (idx >= 0 && idx !== currentCanvasIndex) setCurrentCanvasIndex(idx);
    if (t.regionId) {
      setFlyToRegion({ regionId: t.regionId, canvasId: idx >= 0 ? t.canvasId : null, nonce: Date.now() });
    }
  };

  // 重なっている領域の切り替え
  // キャンバスを切り替えたら編集をやめる
  useEffect(() => { setEditingRegionId(null); }, [currentCanvasIndex]);

  // 別の領域を開いた・パネルを閉じたら編集をやめる
  useEffect(() => {
    if (editingRegionId && regionPanelContent?.regionId !== editingRegionId) setEditingRegionId(null);
  }, [regionPanelContent?.regionId, editingRegionId]);

  const saveRegionEdit = async (regionId: string, shape: Annotation2D) => {
    if (!user) return;
    const selector = shape.kind === 'rect'
      ? { type: '2DRectSelector', x: shape.x, y: shape.y, width: shape.width, height: shape.height }
      : { type: '2DPolygonSelector', points: shape.points };
    let result: Awaited<ReturnType<typeof updateRegionSelector>>;
    try {
      result = await updateRegionSelector(regionId, user.uid, selector);
    } catch (e) {
      console.error('Failed to update region', e);
      window.alert('保存に失敗しました（権限がないか、通信に失敗しました）。');
      return;
    }
    if (result.ok) {
      setEditingRegionId(null);
    } else {
      const msg: Record<string, string> = {
        not_found: '領域が見つかりませんでした（削除された可能性があります）。',
        forbidden: '領域の位置・形を編集できるのは、その領域の作成者だけです。',
        type_mismatch: '領域の種類は変更できません。',
      };
      window.alert(msg[result.reason] ?? '保存に失敗しました。');
    }
  };

  const switchRegion = async (regionId: string) => {
    if (!regionPanelContent?.overlapping) return;
    const ids = regionPanelContent.overlapping.map((o) => o.regionId);
    setRegionPanel(await buildRegionPanel(ids, projectId, showAllProjects, regionId));
    setActiveRegionId(regionId);
  };

  // showAllProjects を OFF にしたら、他プロジェクトのアノテを開いていれば自動で閉じる
  useEffect(() => {
    if (!showAllProjects && isForeignAnnotation) {
      setInfoPanel(null);
    }
  }, [showAllProjects, isForeignAnnotation, setInfoPanel]);

  //descriptionの情報をstateで管理
  const [desc, setDesc] = useState('');
  // locationの情報をstateで管理（annotation用）
  const [locationLat, setLocationLat] = useState('');
  const [locationLng, setLocationLng] = useState('');

  // Object用の入力データ状態
  const [objectSource, setObjectSource] = useState('');
  const [objectType, setObjectType] = useState('img');
  const [objectCaption, setObjectCaption] = useState('');
  const [objectWikiType, setObjectWikiType] = useState('wikidata');
  const [objectIRI, setObjectIRI] = useState('');
  const [objectBibAuthor, setObjectBibAuthor] = useState('');
  const [objectBibTitle, setObjectBibTitle] = useState('');
  const [objectBibYear, setObjectBibYear] = useState('');
  const [objectBibPage, setObjectBibPage] = useState('');
  const [objectBibPDF, setObjectBibPDF] = useState('');

  const [selectedImage, setSelectedImage] = useState<{
    source: string;
    caption: string;
    index: number;
  } | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<{
    source: string;
    caption: string;
    index: number;
  } | null>(null);
  const [selectedIIIF, setSelectedIIIF] = useState<{
    manifestUrl: string;
    caption: string;
    index: number;
  } | null>(null);
  const [selectedSketchFab, setSelectedSketchFab] = useState<{
    modelId: string;
    caption: string;
    index: number;
  } | null>(null);

  // (manifest URL useEffect and object metadata useEffect are now managed by
  //  useManifestUrl / useObjectMetadata hooks. TEI editing was moved to /editor/textual.)

  // 2D regions: real-time sync from Firestore（マーカーは regions コレクションをソースとする）
  // 領域ノードはプロジェクト横断の公開資産なので、target_manifest が一致する全領域を表示する。
  // ただし複数 canvas を持つマニフェストでは、現 canvas に紐づく領域だけに絞る。
  // target_canvas が空文字/未設定のレガシーレコードは全 canvas で表示（従来動作維持）。
  // クリック時のアノテーション一覧は現プロジェクトのものに絞る（onAnnotationClick 参照）。
  const currentCanvasId = canvases[currentCanvasIndex]?.id ?? '';
  useEffect(() => {
    if (!manifestUrl) return;
    const unsubscribe = onSnapshot(collection(db, 'regions'), (snapshot) => {
      const list: Annotation2D[] = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (d.target_manifest !== manifestUrl) return;
        // Canvas filter: skip if region has a specific canvas that differs from the current one.
        // Empty/missing target_canvas is treated as "applies to all canvases" for legacy data.
        if (d.target_canvas && currentCanvasId && d.target_canvas !== currentCanvasId) return;
        const sel = d.selector;
        if (sel?.type === '2DRectSelector') {
          list.push({ kind: 'rect', id: docSnap.id, label: '', x: sel.x, y: sel.y, width: sel.width, height: sel.height });
        } else if (sel?.type === '2DPolygonSelector') {
          list.push({ kind: 'polygon', id: docSnap.id, label: '', points: sel.points });
        }
      });
      setAnnotations2D(list);
    });
    return () => unsubscribe();
  }, [manifestUrl, currentCanvasId]);

  const handleRectAnnotation = (x: number, y: number, width: number, height: number, canvasId: string) => {
    setPendingAnnotation({ kind: 'rect', x, y, width, height, canvasId });
    setPendingTitle('');
  };

  const handlePolygonAnnotation2D = (points: { x: number; y: number }[], canvasId: string) => {
    if (points.length < 3) return;
    setPendingAnnotation({ kind: 'polygon', points, canvasId });
    setPendingTitle('');
  };

  const savePendingAnnotation = async () => {
    if (!pendingAnnotation || !pendingTitle.trim()) return;
    if (!projectId) return;
    const id = uuidv4();
    const selector = pendingAnnotation.kind === 'rect'
      ? { type: '2DRectSelector', x: pendingAnnotation.x, y: pendingAnnotation.y, width: pendingAnnotation.width, height: pendingAnnotation.height }
      : { type: '2DPolygonSelector', points: pendingAnnotation.points };

    // 1. 領域ノードを regions コレクションに保存
    const regionDoc = await addDoc(collection(db, 'regions'), {
      creator: user?.uid || '',
      // 作成したプロジェクト。そのプロジェクトの owner も領域を削除できる
      researchProjectId: projectId,
      createdAt: Date.now(),
      target_manifest: manifestUrl,
      target_canvas: pendingAnnotation.canvasId,
      selector,
    });

    // 2. アノテーションに regionId と researchProjectId を付与して保存
    await addDoc(collection(db, 'test'), {
      id,
      regionId: regionDoc.id,
      researchProjectId: projectId,
      target_manifest: manifestUrl,
      target_canvas: pendingAnnotation.canvasId,
      creator: user?.uid || '',
      createdAt: Date.now(),
      media: [],
      wikidata: [],
      bibliography: [],
      data: {
        body: { label: pendingTitle, value: '', type: 'TextualBody' },
        target: { selector },
      },
    });
    setPendingAnnotation(null);
    setPendingTitle('');
  };

  const saveRegionNewAnnotation = async () => {
    if (!user || !regionNewTitle.trim() || !regionPanelContent || !projectId) return;
    const id = uuidv4();
    const regionDoc = await getDoc(doc(db, 'regions', regionPanelContent.regionId));
    if (!regionDoc.exists()) return;
    const regionData = regionDoc.data();
    const newAnnotation = {
      id,
      regionId: regionPanelContent.regionId,
      researchProjectId: projectId,
      target_manifest: regionData.target_manifest,
      target_canvas: regionData.target_canvas,
      creator: user.uid,
      createdAt: Date.now(),
      media: [],
      wikidata: [],
      bibliography: [],
      data: {
        body: { label: regionNewTitle, value: '', type: 'TextualBody' },
        target: { selector: regionData.selector },
      },
    };
    const docRef = await addDoc(collection(db, 'test'), newAnnotation);
    const created = {
      id: docRef.id,
      creator: user.uid,
      title: regionNewTitle,
      description: '',
      media: [],
      wikidata: [],
      bibliography: [],
    };
    setRegionPanel(null);
    setInfoPanel(created);
    setRegionNewTitle('');
    setIsRegionNewAnnotationOpen(false);
  };

  const saveAnnotationRelation = async (fromId: string, relation: import('@/types/main').AnnotationRelation) => {
    if (!user) return;
    const docRef = doc(db, 'test', fromId);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return;
    const existing = (docSnap.data().relatedAnnotations ?? []) as import('@/types/main').AnnotationRelation[];
    // Firestore は undefined フィールドを許容しないため、明示的に取り除く
    const newRelation: import('@/types/main').AnnotationRelation = {
      annotationId: relation.annotationId,
      relation: relation.relation,
      createdBy: user.uid,
      createdAt: Date.now(),
      ...(relation.comment ? { comment: relation.comment } : {}),
    };
    await updateDoc(docRef, { relatedAnnotations: [...existing, newRelation] });
    if (regionPanelContent) {
      setRegionPanelContent({ ...regionPanelContent });
    }
  };

  // オブジェクトレベルアノテーション一覧をリフレッシュ
  const refreshObjectAnnotations = async () => {
    if (!manifestUrl || !projectId) return;
    const anns = await objectAnnotationService.getAll(manifestUrl, projectId, showAllProjects);
    setObjectAnnotationList(anns.map((a) => ({
      id: (a as Record<string, unknown>).docId as string,
      creator: (a as Record<string, unknown>).creator as string ?? '',
      createdAt: (a as Record<string, unknown>).createdAt as number | undefined,
      researchProjectId: (a as Record<string, unknown>).researchProjectId as string | undefined,
      title: ((a as Record<string, unknown>).data as Record<string, unknown>)?.body
        ? (((a as Record<string, unknown>).data as Record<string, unknown>).body as Record<string, unknown>).label as string ?? ''
        : '',
      description: '',
      media: (a as Record<string, unknown>).media as import('@/types/main').MediaItem[] ?? [],
      wikidata: (a as Record<string, unknown>).wikidata as import('@/types/main').WikidataItem[] ?? [],
      bibliography: (a as Record<string, unknown>).bibliography as import('@/types/main').BibliographyItem[] ?? [],
      tags: (a as Record<string, unknown>).tags as TagItem[] ?? [],
    })));
  };

  useEffect(() => {
    if (manifestUrl) refreshObjectAnnotations();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifestUrl, showAllProjects]);

  // 領域パネル表示中はオブジェクトレベルパネルを閉じる
  useEffect(() => {
    if (regionPanelContent) setObjectAnnotationPanelOpen(false);
  }, [regionPanelContent, setObjectAnnotationPanelOpen]);

  // 現アノテーションの IIIF メディアについて manifest 経由でサムネを取得
  const iiifThumbnails = useIIIFThumbnails(infoPanelContent?.media);

  // description は Markdown 文字列で保持し、表示用に HTML 化する
  useEffect(() => {
    const md = typeof infoPanelContent?.description === 'string'
      ? infoPanelContent.description
      : '';
    setDesc(renderMarkdown(md, {
      bibliography: infoPanelContent?.bibliography,
      wikidata: infoPanelContent?.wikidata,
      media: infoPanelContent?.media,
      iiifThumbnails,
    }));
    if (infoPanelContent?.location) {
      setLocationLat(infoPanelContent.location.lat || '');
      setLocationLng(infoPanelContent.location.lng || '');
    } else {
      setLocationLat('');
      setLocationLng('');
    }
  }, [infoPanelContent, iiifThumbnails]);

  /** Description 本文（rendered HTML）内のメディアサムネクリックを処理 */
  const handleDescriptionClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const figure = target.closest<HTMLElement>('.md-embed-media');
    if (!figure) return;
    e.preventDefault();
    e.stopPropagation();
    const refId = figure.dataset.refId;
    if (!refId || !infoPanelContent?.media) return;
    const idx = infoPanelContent.media.findIndex((m) => m.id === refId);
    if (idx < 0) return;
    const m = infoPanelContent.media[idx];
    if (m.type === 'img') {
      setSelectedImage({ source: m.source, caption: m.caption, index: idx });
    } else if (m.type === 'video') {
      const ytId = m.source.split('/')[3] || m.source;
      setSelectedVideo({ source: `https://www.youtube.com/embed/${ytId}`, caption: m.caption, index: idx });
    } else if (m.type === 'iiif' && m.manifestUrl) {
      setSelectedIIIF({ manifestUrl: m.manifestUrl, caption: m.caption, index: idx });
    } else if (m.type === 'sketchfab' && m.canvasId) {
      setSelectedSketchFab({ modelId: m.canvasId, caption: m.caption, index: idx });
    }
  };

  const saveDescription = async (markdown: string) => {
    if (!infoPanelContent?.id) return;
    const docRef = doc(db, 'test', infoPanelContent.id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) {
      console.warn('No such document!');
      return;
    }
    const origData = docSnap.data();
    await updateDoc(docRef, {
      data: {
        body: {
          value: markdown,
          label: origData.data.body.label,
          type: origData.data.body.type,
        },
        target: origData.data.target,
      },
    });
  };

  const base64ToCsv = (base64: string): string => {
    const base64Data = base64.split(',')[1]; // `data:text/csv;base64,`の後ろの部分を取得
    const decodedData = atob(base64Data); // Base64デコード
    return decodedData;
  };

  const uploadAuthorityCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          setUploadedAuthorityContent(e.target.result.toString());
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const uploadMediaCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          setUploadedMediaContent(e.target.result.toString());
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const uploadBibCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          setUploadedBibContent(e.target.result.toString());
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const saveMedias = async (dialogData: { source: string; type: string; caption: string; relationTypes: MediaRelationType[]; addedComment: string }) => {
    const { source, type, caption, relationTypes, addedComment } = dialogData;
    const data: {
      id: string;
      source: string;
      type: string;
      caption: string;
      manifestUrl?: string;
      canvasId?: string;
      relationTypes: MediaRelationType[];
      addedBy?: string;
      addedAt?: number;
      addedComment: string;
    } = {
      id: uuidv4(),
      source: source,
      type: type,
      caption: caption,
      relationTypes,
      addedBy: user?.uid,
      addedAt: Date.now(),
      addedComment,
    };

    // If type is IIIF, fetch manifest and extract first canvas image
    if (type === 'iiif') {
      try {
        const response = await fetch(source);
        const manifest = await response.json();

        // Check for IIIF Presentation API 3.0 (items)
        if (manifest.items && manifest.items.length > 0) {
          const canvas = manifest.items[0];
          data.canvasId = canvas.id;

          // Get thumbnail or first image from canvas
          if (canvas.thumbnail && canvas.thumbnail.length > 0) {
            data.source = canvas.thumbnail[0].id;
          } else if (canvas.items && canvas.items.length > 0 &&
                     canvas.items[0].items && canvas.items[0].items.length > 0 &&
                     canvas.items[0].items[0].body) {
            data.source = canvas.items[0].items[0].body.id;
          }

          data.manifestUrl = source;
        }
        // Check for IIIF Presentation API 2.0 (sequences)
        else if (manifest.sequences && manifest.sequences.length > 0) {
          const sequence = manifest.sequences[0];

          // Get thumbnail from sequence or first canvas
          if (sequence.thumbnail && sequence.thumbnail['@id']) {
            data.source = sequence.thumbnail['@id'];
          } else if (sequence.canvases && sequence.canvases.length > 0) {
            const canvas = sequence.canvases[0];
            data.canvasId = canvas['@id'];

            // Try to get image from canvas
            if (canvas.images && canvas.images.length > 0 && canvas.images[0].resource) {
              data.source = canvas.images[0].resource['@id'];
            } else if (canvas.thumbnail && canvas.thumbnail['@id']) {
              data.source = canvas.thumbnail['@id'];
            }
          }

          data.manifestUrl = source;
        }
      } catch (error) {
        console.error('Failed to fetch IIIF manifest:', error);
        alert('Failed to load IIIF manifest. Please check the URL.');
        return;
      }
    }

    // If type is SketchFab, extract model ID from HTML embed code
    if (type === 'sketchfab') {
      try {
        let modelId = '';
        let modelTitle = caption; // Default to caption

        // Extract model ID from iframe src in embed code
        const iframeSrcMatch = source.match(/src="https:\/\/sketchfab\.com\/models\/([a-f0-9]+)\/embed/);
        if (iframeSrcMatch) {
          modelId = iframeSrcMatch[1];
        }

        // Try to extract title from iframe title attribute
        const titleMatch = source.match(/title="([^"]+)"/);
        if (titleMatch && titleMatch[1]) {
          modelTitle = titleMatch[1];
          data.caption = modelTitle; // Update caption with extracted title
        }

        if (modelId) {
          // SketchFab oEmbed API to get thumbnail
          const oembedUrl = `https://sketchfab.com/oembed?url=https://sketchfab.com/models/${modelId}`;
          const response = await fetch(oembedUrl);
          const oembedData = await response.json();

          if (oembedData.thumbnail_url) {
            data.source = oembedData.thumbnail_url;
          }

          // If oEmbed returned a title and we don't have one from HTML, use it
          if (!titleMatch && oembedData.title) {
            data.caption = oembedData.title;
          }

          data.manifestUrl = source; // Store original embed code
          data.canvasId = modelId; // Store model ID
        } else {
          alert('Could not extract model ID from SketchFab embed code. Please check the format.');
          return;
        }
      } catch (error) {
        console.error('Failed to process SketchFab embed code:', error);
        alert('Failed to process SketchFab embed code.');
        return;
      }
    }

    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const origData = docSnap.data();
      if (editMediaIndex !== null) {
        const existing = origData.media[editMediaIndex];
        const updatedItem = { ...existing, ...data, id: existing.id };
        const newMedia = origData.media.map((m: MediaItem, i: number) => i === editMediaIndex ? updatedItem : m);
        await updateDoc(docRef, { media: newMedia });
        if (infoPanelContent?.media) {
          infoPanelContent.media[editMediaIndex] = updatedItem;
        }
      } else {
        await updateDoc(docRef, { media: [...origData.media, data] });
        infoPanelContent?.media.push(data);
      }
    } else {
      console.warn('No such document!');
    }

    handleMediaCloseDialog();
  };

  const saveMediaUpload = async () => {
    // Base64デコードしてCSVデータを取得
    const csvData = base64ToCsv(uploadedMediaContent);
    //console.log(csvData);

    // CSVデータを行ごとに分割して、最初の行を削除
    const rows = csvData.split('\n').slice(1);
    //console.log(rows);

    //infoPanelContent.wikidataを一旦クリア
    if (infoPanelContent) {
      infoPanelContent.media = [];
    } else {
      alert('Please choose an annotation first.');
    }
    const media = [];

    for (const item of rows) {
      const media_id = item.split(',')[0];
      const media_type = item.split(',')[1];
      const media_source = item.split(',')[2];
      const media_caption = item.split(',')[3].replace('\r', '');

      let data = {
        id: '',
        source: '',
        type: '',
        caption: '',
      };

      if (media_id !== '') {
        // idがすでに存在する場合には、既存のidを使う
        //console.log(media_id, media_type, media_source, media_caption);
        data = {
          id: media_id,
          source: media_source,
          type: media_type,
          caption: media_caption,
        };
        //console.log(data);
        infoPanelContent?.media.push(data);
        media.push(data);
      } else {
        // idが存在しない場合には、uuidを生成
        data = {
          id: uuidv4(),
          source: media_source,
          type: media_type,
          caption: media_caption,
        };
        //console.log(data);
        infoPanelContent?.media.push(data);
        media.push(data);
      }

      // firebaseのannotationsコレクションのidを持つdocのmediaフィールド(Array)のdataをfirebaseから取得
      //const docRef = doc(db, 'annotations', infoPanelContent?.id || '');
      const docRef = doc(db, 'test', infoPanelContent?.id || '');
      const docSnap = await getDoc(docRef);

      //既存のmediaのデータを、mediaデータで上書き
      if (docSnap.exists()) {
        //const origData = docSnap.data();
        // firebaseのannotationsコレクションのidを持つdocのMediaフィールド(Array)にdataを追記
        await updateDoc(docRef, {
          media: media,
        });
      } else {
        console.warn('No such document!');
      }
    }

    handleMediaUploadCloseDialog();
  };

  const saveWikidata = async (dialogData: { wikiType: string; uri: string; entityType: AuthorityEntityType | null; relationTypes: AuthorityRelationType[]; addedComment: string }) => {
    const { wikiType, uri: wikidata, entityType, relationTypes, addedComment } = dialogData;
    const now = Date.now();
    let data: WikidataItem = {
      type: '',
      uri: '',
      label: '',
      wikipedia: '',
      lat: '',
      lng: '',
      thumbnail: '',
      property: 'crm:P67_refers_to',
      entityType: entityType ?? undefined,
      relationTypes,
      addedBy: user?.uid,
      addedAt: now,
      addedComment,
    };
    if (wikiType === 'wikidata') {
      data = { ...await createWikidataItem(wikidata), property: 'crm:P67_refers_to', entityType: entityType ?? undefined, relationTypes, addedBy: user?.uid, addedAt: now, addedComment };
    } else if (wikiType === 'geonames') {
      const id = wikidata.split('/').pop();
      const url = `http://api.geonames.org/getJSON?geonameId=${id}&username=${process.env.NEXT_PUBLIC_GEONAMES_USERNAME}`;

      const result = await fetch(url).then((res) => res.json());

      const label = result.name;
      const wikipedia = `https://${result.wikipediaURL}`;
      const lat = result.lat;
      const lng = result.lng;

      data = {
        type: wikiType,
        uri: wikidata,
        label: label,
        lat: lat,
        lng: lng,
        property: 'crm:P67_refers_to',
        entityType: entityType ?? undefined,
        relationTypes,
        addedBy: user?.uid,
        addedAt: now,
        addedComment,
      };
      if (wikipedia) {
        data.wikipedia = wikipedia;
      }
    }

    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const origData = docSnap.data();
      if (editWikiIndex !== null) {
        const newWikidata = origData.wikidata.map((w: WikidataItem, i: number) => i === editWikiIndex ? data : w);
        await updateDoc(docRef, { wikidata: newWikidata });
        if (infoPanelContent?.wikidata) {
          infoPanelContent.wikidata[editWikiIndex] = data;
        }
      } else {
        await updateDoc(docRef, { wikidata: [...origData.wikidata, data] });
        infoPanelContent?.wikidata.push(data);
      }
    } else {
      console.warn('No such document!');
    }

    handleWikidataCloseDialog();
  };

  const saveAuthorityUpload = async () => {
    // Base64デコードしてCSVデータを取得
    const csvData = base64ToCsv(uploadedAuthorityContent);
    //console.log(csvData);

    // CSVデータを行ごとに分割して、最初の行を削除
    const rows = csvData.split('\n').slice(1);
    //console.log(rows);

    //infoPanelContent.wikidataを一旦クリア
    if (infoPanelContent) {
      infoPanelContent.wikidata = [];
    } else {
      alert('Please choose an annotation first.');
    }
    const authority = [];

    for (const item of rows) {
      const authority_type = item.split(',')[0];
      const authority_uri = item.split(',')[1].replace('\r', '');

      let data: WikidataItem = {
        type: '',
        uri: '',
        label: '',
        wikipedia: '',
        lat: '',
        lng: '',
        thumbnail: '',
      };

      if (authority_type === 'wikidata') {
        // 共通ライブラリを使用してWikidata情報を取得
        data = await createWikidataItem(authority_uri);
        infoPanelContent?.wikidata.push(data);
        authority.push(data);
      } else if (authority_type === 'geonames') {
        const id = authority_uri.split('/').pop();
        const url = `http://api.geonames.org/getJSON?geonameId=${id}&username=${process.env.NEXT_PUBLIC_GEONAMES_USERNAME}`;

        //console.log(url);
        const result = await fetch(url).then((res) => res.json());
        //console.log(result);

        const label = result.name;
        const wikipedia = `https://${result.wikipediaURL}`;
        const lat = result.lat;
        const lng = result.lng;

        data = {
          type: authority_type,
          uri: authority_uri,
          label: label,
          lat: lat,
          lng: lng,
        };
        if (wikipedia) {
          data.wikipedia = wikipedia;
        }
        // infoPanelContentのwikidataにdataを追記
        infoPanelContent?.wikidata.push(data);
        authority.push(data);
      }
    }

    // firebaseのannotationsコレクションのidを持つdocのWikidataフィールド(Array)のdataをfirebaseから取得
    //const docRef = doc(db, 'annotations', infoPanelContent?.id || '');
    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    //既存のWikidataのデータを、authorityデータで上書き
    if (docSnap.exists()) {
      //const origData = docSnap.data();
      // firebaseのannotationsコレクションのidを持つdocのWikidataフィールド(Array)にdataを追記
      await updateDoc(docRef, {
        wikidata: authority,
      });
    } else {
      console.warn('No such document!');
    }

    /*
    if (docSnap.exists()) {
      const origData = docSnap.data();
      // firebaseのannotationsコレクションのidを持つdocのMediaフィールド(Array)にdataを追記
      await updateDoc(docRef, {
        media: [...origData.media, data],
      });
    } else {
      console.warn('No such document!');
    }

    //console.log(updatedData?.wikidata);
    
    */

    setIsAuthorityUploadDialogOpen(false);
  };

  const saveBib = async (dialogData: BibliographyFormData) => {
    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const origData = docSnap.data();
      if (editBibIndex !== null) {
        const existing = origData.bibliography[editBibIndex] as BibliographyItem;
        const updatedItem = buildBibliographyItem(dialogData, { id: existing.id, uid: user?.uid, existing });
        const newBib = origData.bibliography.map((b: BibliographyItem, i: number) => i === editBibIndex ? updatedItem : b);
        await updateDoc(docRef, { bibliography: newBib });
        if (infoPanelContent?.bibliography) {
          infoPanelContent.bibliography[editBibIndex] = updatedItem;
        }
      } else {
        const data = buildBibliographyItem(dialogData, { id: uuidv4(), uid: user?.uid });
        await updateDoc(docRef, { bibliography: [...origData.bibliography, data] });
        infoPanelContent?.bibliography.push(data);
      }
    } else {
      console.warn('No such document!');
    }

    handleBibCloseDialog();
  };

  const saveLocation = async () => {
    const data = {
      lat: locationLat,
      lng: locationLng,
    };

    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      await updateDoc(docRef, {
        location: data,
      });
      // infoPanelContentのlocationを更新
      if (infoPanelContent) {
        infoPanelContent.location = data;
      }
    } else {
      console.warn('No such document!');
    }
  };

  // Object用の保存関数群
  const saveObjectMedia = async () => {
    if (!manifestUrl || !user || !projectId) return;

    const data: {
      id: string;
      source: string;
      type: string;
      caption: string;
      manifestUrl?: string;
      canvasId?: string;
    } = {
      id: uuidv4(),
      source: objectSource,
      type: objectType,
      caption: objectCaption,
    };

    // If type is IIIF, fetch manifest and extract first canvas image
    if (objectType === 'iiif') {
      try {
        const response = await fetch(objectSource);
        const manifest = await response.json();

        // Check for IIIF Presentation API 3.0 (items)
        if (manifest.items && manifest.items.length > 0) {
          const canvas = manifest.items[0];
          data.canvasId = canvas.id;

          // Get thumbnail or first image from canvas
          if (canvas.thumbnail && canvas.thumbnail.length > 0) {
            data.source = canvas.thumbnail[0].id;
          } else if (canvas.items && canvas.items.length > 0 &&
                     canvas.items[0].items && canvas.items[0].items.length > 0 &&
                     canvas.items[0].items[0].body) {
            data.source = canvas.items[0].items[0].body.id;
          }

          data.manifestUrl = objectSource;
        }
        // Check for IIIF Presentation API 2.0 (sequences)
        else if (manifest.sequences && manifest.sequences.length > 0) {
          const sequence = manifest.sequences[0];

          // Get thumbnail from sequence or first canvas
          if (sequence.thumbnail && sequence.thumbnail['@id']) {
            data.source = sequence.thumbnail['@id'];
          } else if (sequence.canvases && sequence.canvases.length > 0) {
            const canvas = sequence.canvases[0];
            data.canvasId = canvas['@id'];

            // Try to get image from canvas
            if (canvas.images && canvas.images.length > 0 && canvas.images[0].resource) {
              data.source = canvas.images[0].resource['@id'];
            } else if (canvas.thumbnail && canvas.thumbnail['@id']) {
              data.source = canvas.thumbnail['@id'];
            }
          }

          data.manifestUrl = objectSource;
        }
      } catch (error) {
        console.error('Failed to fetch IIIF manifest:', error);
        alert('Failed to load IIIF manifest. Please check the URL.');
        return;
      }
    }

    // If type is SketchFab, extract model ID from HTML embed code
    if (objectType === 'sketchfab') {
      try {
        let modelId = '';
        let modelTitle = objectCaption; // Default to caption

        // Extract model ID from iframe src in embed code
        const iframeSrcMatch = objectSource.match(/src="https:\/\/sketchfab\.com\/models\/([a-f0-9]+)\/embed/);
        if (iframeSrcMatch) {
          modelId = iframeSrcMatch[1];
        }

        // Try to extract title from iframe title attribute
        const titleMatch = objectSource.match(/title="([^"]+)"/);
        if (titleMatch && titleMatch[1]) {
          modelTitle = titleMatch[1];
          data.caption = modelTitle; // Update caption with extracted title
        }

        if (modelId) {
          // SketchFab oEmbed API to get thumbnail
          const oembedUrl = `https://sketchfab.com/oembed?url=https://sketchfab.com/models/${modelId}`;
          const response = await fetch(oembedUrl);
          const oembedData = await response.json();

          if (oembedData.thumbnail_url) {
            data.source = oembedData.thumbnail_url;
          }

          // If oEmbed returned a title and we don't have one from HTML, use it
          if (!titleMatch && oembedData.title) {
            data.caption = oembedData.title;
          }

          data.manifestUrl = objectSource; // Store original embed code
          data.canvasId = modelId; // Store model ID
        } else {
          alert('Could not extract model ID from SketchFab embed code. Please check the format.');
          return;
        }
      } catch (error) {
        console.error('Failed to process SketchFab embed code:', error);
        alert('Failed to process SketchFab embed code.');
        return;
      }
    }

    if (editObjectMediaIndex !== null) {
      const existing = objectMetadata?.media[editObjectMediaIndex];
      if (existing) {
        const updatedItem = { ...existing, ...data, id: existing.id };
        const newMedia = (objectMetadata?.media || []).map((m, i) => i === editObjectMediaIndex ? updatedItem : m);
        await objectAnnotationService.updateMedia(manifestUrl, newMedia, user.uid, projectId);
        setObjectMetadata(prev => prev ? { ...prev, media: newMedia } : null);
      }
    } else {
      await objectAnnotationService.addMedia(manifestUrl, data, user.uid, projectId);
      setObjectMetadata(prev => prev ? { ...prev, media: [...(prev?.media || []), data] } : null);
    }

    // フォームをリセット
    setObjectSource('');
    setObjectCaption('');
    setEditObjectMediaIndex(null);
    setIsObjectMediaDialogOpen(false);
  };

  const saveObjectWikidata = async () => {
    if (!manifestUrl || !user || !projectId) return;

    const data = await createWikidataItem(objectIRI);

    if (editObjectWikiIndex !== null) {
      const newWikidata = (objectMetadata?.wikidata || []).map((w, i) => i === editObjectWikiIndex ? data : w);
      await objectAnnotationService.updateWikidata(manifestUrl, newWikidata, user.uid, projectId);
      setObjectMetadata(prev => prev ? { ...prev, wikidata: newWikidata } : null);
    } else {
      await objectAnnotationService.addWikidata(manifestUrl, data, user.uid, projectId);
      setObjectMetadata(prev => prev ? { ...prev, wikidata: [...(prev?.wikidata || []), data] } : null);
    }

    // フォームをリセット
    setObjectIRI('');
    setEditObjectWikiIndex(null);
    setIsObjectWikidataDialogOpen(false);
  };

  const saveObjectBibliography = async () => {
    if (!manifestUrl || !user || !projectId) return;

    if (editObjectBibIndex !== null) {
      const existing = objectMetadata?.bibliography[editObjectBibIndex];
      const data = {
        id: existing?.id || uuidv4(),
        author: objectBibAuthor,
        title: objectBibTitle,
        year: objectBibYear,
        page: objectBibPage,
        pdf: objectBibPDF,
      };
      const newBib = (objectMetadata?.bibliography || []).map((b, i) => i === editObjectBibIndex ? data : b);
      await objectAnnotationService.updateBibliography(manifestUrl, newBib, user.uid, projectId);
      setObjectMetadata(prev => prev ? { ...prev, bibliography: newBib } : null);
    } else {
      const data = {
        id: uuidv4(),
        author: objectBibAuthor,
        title: objectBibTitle,
        year: objectBibYear,
        page: objectBibPage,
        pdf: objectBibPDF,
      };
      await objectAnnotationService.addBibliography(manifestUrl, data, user.uid, projectId);
      setObjectMetadata(prev => prev ? { ...prev, bibliography: [...(prev?.bibliography || []), data] } : null);
    }

    // フォームをリセット
    setObjectBibAuthor('');
    setObjectBibTitle('');
    setObjectBibYear('');
    setObjectBibPage('');
    setObjectBibPDF('');
    setEditObjectBibIndex(null);
    setIsObjectBibDialogOpen(false);
  };

  const saveBibUpload = async () => {
    // Base64デコードしてCSVデータを取得
    const csvData = base64ToCsv(uploadedBibContent);
    //console.log(csvData);

    // CSVデータを行ごとに分割して、最初の行を削除
    const rows = csvData.split('\n').slice(1);
    //console.log(rows);

    //infoPanelContent.wikidataを一旦クリア
    if (infoPanelContent) {
      infoPanelContent.bibliography = [];
    } else {
      alert('Please choose an annotation first.');
    }
    const bibliography = [];

    for (const item of rows) {
      const bib_id = item.split(',')[0];
      const bib_title = item.split(',')[1];
      const bib_author = item.split(',')[2];
      const bib_year = item.split(',')[3];
      const bib_uri = item.split(',')[4];
      const bib_pdf = item.split(',')[5].replace('\r', '');

      let data = {
        id: '',
        title: '',
        author: '',
        year: '',
        page: '',
        pdf: '',
      };

      if (bib_id !== '') {
        // idがすでに存在する場合には、既存のidを使う
        //console.log(media_id, media_type, media_source, media_caption);
        data = {
          id: bib_id,
          title: bib_title,
          author: bib_author,
          year: bib_year,
          page: bib_uri,
          pdf: bib_pdf,
        };
        //console.log(data);
        infoPanelContent?.bibliography.push(data);
        bibliography.push(data);
      } else {
        // idが存在しない場合には、uuidを生成
        data = {
          id: uuidv4(),
          title: bib_title,
          author: bib_author,
          year: bib_year,
          page: bib_uri,
          pdf: bib_pdf,
        };
        //console.log(data);
        infoPanelContent?.bibliography.push(data);
        bibliography.push(data);
      }

      // firebaseのannotationsコレクションのidを持つdocのmediaフィールド(Array)のdataをfirebaseから取得
      //const docRef = doc(db, 'annotations', infoPanelContent?.id || '');
      const docRef = doc(db, 'test', infoPanelContent?.id || '');
      const docSnap = await getDoc(docRef);

      //既存のmediaのデータを、mediaデータで上書き
      if (docSnap.exists()) {
        //const origData = docSnap.data();
        // firebaseのannotationsコレクションのidを持つdocのMediaフィールド(Array)にdataを追記
        await updateDoc(docRef, {
          bibliography: bibliography,
        });
      } else {
        console.warn('No such document!');
      }
    }

    handleBibUploadCloseDialog();
  };

  /*
  const saveDesc = async () => {
    console.log(desc);
    // descriptionの情報をfirebaseのannotationsコレクションのidを持つdocのdata/body/valueに保存
    //const docRef = doc(db, 'annotations', infoPanelContent?.id || '');
    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const origData = docSnap.data();
      // firebaseのannotationsコレクションのidを持つdocのMediaフィールド(Array)にdataを追記
      await updateDoc(docRef, {
        data: {
          body: {
            value: desc,
            label: origData.data.body.label,
            type: origData.data.body.type,
          },
          target: origData.data.target,
        },
      });
    } else {
      console.warn('No such document!');
    }

    handleDescCloseDialog();
  };
  */

  /*
  const saveDesc = async () => {
    if (editorData) {
      const description = editorData.blocks.map((block) => block.data.text).join('\n');
      console.log('Saving description:', description);

      // Firebaseに保存
      const docRef = doc(db, 'annotations', infoPanelContent?.id || '');
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const origData = docSnap.data();
        await updateDoc(docRef, {
          data: {
            body: {
              value: description,
              label: origData.data.body.label,
              type: origData.data.body.type,
            },
            target: origData.data.target,
          },
        });
      } else {
        console.warn('No such document!');
      }

      alert('Description saved successfully!');
      handleDescCloseDialog();
    }
  };
  */

  const deleteAnnotation = (id: string) => {
    if (annotationCanDelete) {
      const confirmed = confirm('Are you sure you want to delete this annotation?');
      if (confirmed) {
        //idのdocをfirebaseデータベースから削除
        //deleteDoc(doc(db, 'annotations', id));
        deleteDoc(doc(db, 'test', id));
      }
    } else {
      alert('このアノテーションを削除する権限がありません（作成者またはプロジェクト owner のみ）。');
    }
  };

  const downloadAnnotation = (id: string) => {
    // idのdocをfirebaseデータベースから取得
    //const docRef = doc(db, 'annotations', id);
    const docRef = doc(db, 'test', id);
    const download = async () => {
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        // dataをjson形式でダウンロード
        const element = document.createElement('a');
        const file = new Blob([JSON.stringify(data)], { type: 'text/plain' });
        element.href = URL.createObjectURL(file);
        element.download = `${id}.json`;
        document.body.appendChild(element); // Required for this to work in FireFox
        element.click();
      } else {
        console.warn('No such document!');
      }
    };
    if (infoPanelContent?.id) {
      download();
    }
  };

  // scope:
  //   'project' — 現在のプロジェクトのアノテーションのみ
  //   'shared'  — 上記 + 同一 regionId を持つ他 public プロジェクトのアノテーションも含める
  //   'all'     — pid を渡さず、当該マニフェストに紐づく全 public アノテーションを出力
  const downloadRDF = async (id: string, scope: 'project' | 'shared' | 'all' = 'project') => {
    // API route 経由でダウンロードする（private プロジェクト保護を route 側で担保）。
    const slug = createSlug(id);
    const params = new URLSearchParams();
    if (scope !== 'all' && projectId) {
      params.set('pid', projectId);
      if (scope === 'shared') params.set('scope', 'shared');
    }
    const qs = params.toString();
    const target = `/api/3/${slug}/rdf${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = {};
    if (user) {
      try {
        const token = await user.getIdToken();
        headers['Authorization'] = `Bearer ${token}`;
      } catch { /* token 取得失敗時は public 出力のみ */ }
    }
    const res = await fetch(target, { headers });
    if (!res.ok) {
      alert(`RDF 取得に失敗しました: ${res.status}`);
      return;
    }
    const turtleData = await res.text();
    const blob = new Blob([turtleData], { type: 'text/turtle' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'graph-data.ttl';
    a.click();
    URL.revokeObjectURL(url);
    handleRDFCloseDialog();
  };

  const [isIIIFScopeDialogOpen, setIsIIIFScopeDialogOpen] = useState(false);
  const openIIIFManifest = async (scope: 'project' | 'all', target: 'json' | 'mirador' = 'json') => {
    if (!manifestUrl) return;
    const slug = createSlug(manifestUrl);
    const url = scope === 'project' && projectId
      ? `/api/3/${slug}/manifest?pid=${encodeURIComponent(projectId)}`
      : `/api/3/${slug}/manifest`;
    if (target === 'mirador') {
      // private プロジェクトの認証はビューアページ側で ID トークンを付与して行う
      window.open(`/viewer/mirador?manifest=${encodeURIComponent(url)}`, '_blank', 'noopener,noreferrer');
      setIsIIIFScopeDialogOpen(false);
      return;
    }
    if (scope === 'project' && currentProject?.visibility === 'private') {
      if (!user) {
        alert('private プロジェクトの IIIF 出力にはサインインが必要です。');
        return;
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) {
          alert(`IIIF 取得に失敗しました: ${res.status}`);
          return;
        }
        const json = await res.json();
        const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
        const blobUrl = URL.createObjectURL(blob);
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      } catch (e) {
        alert(`IIIF 取得に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    setIsIIIFScopeDialogOpen(false);
  };
  const handleIIIFButtonClick = () => {
    if (!manifestUrl) return;
    setIsIIIFScopeDialogOpen(true);
  };

  const deleteMedia = (id: string, index: number) => {
    if (annotationCanEdit) {
      const confirmed = confirm('Are you sure you want to delete this Wiki Item?');
      if (confirmed) {
        //idのdocのBibliographyフィールドのindexの要素を削除
        //const docRef = doc(db, 'annotations', id);
        const docRef = doc(db, 'test', id);
        const deleteField = async () => {
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const origData = docSnap.data();
            const newMedia = origData.media.filter((_: MediaItem, i: number) => i !== index);
            await updateDoc(docRef, {
              media: newMedia,
            });
          } else {
            console.warn('No such document!');
          }
        };
        deleteField();

        //infoPanelContentのmediaからindexの要素を削除
        if (infoPanelContent?.media) {
          infoPanelContent.media.splice(index, 1);
        }
      }
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  const deleteBib = (id: string, index: number) => {
    if (annotationCanEdit) {
      const confirmed = confirm('Are you sure you want to delete this bibliography?');
      if (confirmed) {
        //idのdocのBibliographyフィールドのindexの要素を削除
        //const docRef = doc(db, 'annotations', id);
        const docRef = doc(db, 'test', id);
        const deleteField = async () => {
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const origData = docSnap.data();
            const newBib = origData.bibliography.filter((_: MediaItem, i: number) => i !== index);
            await updateDoc(docRef, {
              bibliography: newBib,
            });
          } else {
            console.warn('No such document!');
          }
        };
        deleteField();

        //infoPanelContentのbibliographyからindexの要素を削除
        if (infoPanelContent?.bibliography) {
          infoPanelContent.bibliography.splice(index, 1);
        }
      }
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  const deleteWiki = async (id: string, index: number) => {
    if (annotationCanEdit) {
      const confirmed = confirm('Are you sure you want to delete this Wiki Item?');
      if (confirmed) {
        //idのdocのBibliographyフィールドのindexの要素を削除
        //const docRef = doc(db, 'annotations', id);
        const docRef = doc(db, 'test', id);
        const deleteField = async () => {
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const origData = docSnap.data();
            const newWiki = origData.wikidata.filter((_: MediaItem, i: number) => i !== index);
            await updateDoc(docRef, {
              wikidata: newWiki,
            });
          } else {
            console.warn('No such document!');
          }
        };
        deleteField();

        // wikiの削除が直ちにブラウザに反映されるようにinfoPanelContentのwikidataからindexの要素を削除
        //if (infoPanelContent?.wikidata) {
        //infoPanelContent.wikidata.splice(index, 1);
        //}
      }
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  // Edit handlers for annotation-level resources
  const editMedia = (_id: string, index: number) => {
    if (annotationCanEdit) {
      setEditMediaIndex(index);
      setIsMediaDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  const editWiki = (_id: string, index: number) => {
    if (annotationCanEdit) {
      setEditWikiIndex(index);
      setIsWikidataDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  const editBib = (_id: string, index: number) => {
    if (annotationCanEdit) {
      setEditBibIndex(index);
      setIsBibDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };

  const handleRDFOpenDialog = () => {
    setIsRDFDialogOpen(true);
  };
  const handleRDFCloseDialog = () => {
    setIsRDFDialogOpen(false);
  };

  const handleMediaOpenDialog = () => {
    if (annotationCanEdit) {
      setEditMediaIndex(null);
      setIsMediaDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const handleMediaCloseDialog = () => {
    setIsMediaDialogOpen(false);
    setEditMediaIndex(null);
  };
  const handleMediaUploadCloseDialog = () => {
    setIsMediaUploadDialogOpen(false);
  };
  const handleMediaUpload = () => {
    setIsMediaUploadDialogOpen(true);
  };

  const handleBibOpenDialog = () => {
    if (annotationCanEdit) {
      setEditBibIndex(null);
      setIsBibDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const handleBibCloseDialog = () => {
    setIsBibDialogOpen(false);
    setEditBibIndex(null);
  };
  const handleBibUploadCloseDialog = () => {
    setIsBibUploadDialogOpen(false);
  };
  const handleBibUpload = () => {
    setIsBibUploadDialogOpen(true);
  };

  const handleDescOpenDialog = () => {
    if (annotationCanEdit) {
      //setDesc(infoPanelContent?.description || '');
      setIsDescDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const handleDescCloseDialog = () => {
    setIsDescDialogOpen(false);
  };


  const handleTitleOpenDialog = () => {
    if (annotationCanEdit) {
      setEditTitle(infoPanelContent?.title || '');
      setIsTitleDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const handleTitleCloseDialog = () => {
    setIsTitleDialogOpen(false);
  };
  const saveTitle = async (newTitle: string) => {
    const docRef = doc(db, 'test', infoPanelContent?.id || '');
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      await updateDoc(docRef, {
        'data.body.label': newTitle,
      });
      // infoPanelContentのtitleを更新
      if (infoPanelContent) {
        infoPanelContent.title = newTitle;
      }
    } else {
      console.warn('No such document!');
    }
    setIsTitleDialogOpen(false);
  };

  const handleWikidataOpenDialog = () => {
    if (annotationCanEdit) {
      setEditWikiIndex(null);
      setIsWikidataDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const handleWikidataCloseDialog = () => {
    setIsWikidataDialogOpen(false);
    setEditWikiIndex(null);
  };
  const handleAuthorityUploadCloseDialog = () => {
    setIsAuthorityUploadDialogOpen(false);
  };
  const handleAuthorityUpload = () => {
    if (annotationCanEdit) {
      setIsAuthorityUploadDialogOpen(true);
    } else {
      alert('You are not the creator of this annotation.');
    }
  };
  const ShowMap = (lat: string, lng: string) => {
    window.open(`https://www.google.com/maps?q=${lat},${lng}`, '_blank');
  };

  // 一括Wikidata登録用のCSVアップロード
  const handleBulkWikidataFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          setBulkWikidataFile(e.target.result.toString());
        }
      };
      reader.readAsText(file);
    }
  };

  const processBulkWikidata = async () => {
    if (!bulkWikidataFile || !manifestUrl) {
      alert('Please select a CSV file and enter manifest URL first.');
      return;
    }

    setIsBulkProcessing(true);
    setBulkWikidataResult(null);
    setBulkProgress({ current: 0, total: 0, currentLabel: '' });

    try {
      // CSVをパース（ヘッダー行をスキップ）
      const lines = bulkWikidataFile.split('\n').filter(line => line.trim());
      const headers = lines[0].split(',').map(h => h.trim().toLowerCase());

      // ヘッダーのインデックスを取得
      const labelIdx = headers.findIndex(h => h === 'label');
      const wikidataIdx = headers.findIndex(h => h === 'wikidata');

      if (labelIdx === -1 || wikidataIdx === -1) {
        alert('CSV must have "label" and "wikidata" columns.');
        setIsBulkProcessing(false);
        return;
      }

      // CSVデータをパース
      const csvData: { label: string; wikidata: string | null }[] = [];
      for (let i = 1; i < lines.length; i++) {
        const values = lines[i].split(',').map(v => v.trim());
        const label = values[labelIdx];
        const wikidata = values[wikidataIdx] || null;

        if (label) {
          csvData.push({ label, wikidata });
        }
      }

      // 進捗の総数を設定
      setBulkProgress({ current: 0, total: csvData.length, currentLabel: '' });

      // Firebaseからアノテーションを取得
      const querySnapshot = await getDocs(collection(db, 'test'));
      const annotations: { id: string; title: string; docRef: ReturnType<typeof doc> }[] = [];
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        if (data.target_manifest === manifestUrl) {
          annotations.push({
            id: docSnap.id,
            title: data.data?.body?.label || '',
            docRef: doc(db, 'test', docSnap.id),
          });
        }
      });

      const matched: { label: string; annotationTitle: string; wikidata: string }[] = [];
      const skipped: { label: string; reason: string }[] = [];
      const notFound: { label: string }[] = [];

      // 各CSVエントリに対してマッチング
      for (let i = 0; i < csvData.length; i++) {
        const csvEntry = csvData[i];

        // 進捗を更新
        setBulkProgress({ current: i + 1, total: csvData.length, currentLabel: csvEntry.label });

        // アノテーションのタイトルとCSVのlabelをマッチング
        const matchedAnnotation = annotations.find(a => a.title === csvEntry.label);

        if (!matchedAnnotation) {
          notFound.push({ label: csvEntry.label });
          continue;
        }

        // wikidataがnullまたは空の場合は空配列で上書き
        if (!csvEntry.wikidata) {
          await updateDoc(matchedAnnotation.docRef, {
            wikidata: [],
          });
          matched.push({
            label: csvEntry.label,
            annotationTitle: matchedAnnotation.title,
            wikidata: '(cleared)',
          });
          continue;
        }

        // 共通ライブラリを使用してWikidata情報を取得
        let newWikidataEntry: WikidataItem;
        try {
          newWikidataEntry = await createWikidataItem(csvEntry.wikidata, bulkWikidataLang);
        } catch {
          newWikidataEntry = {
            type: 'wikidata',
            uri: csvEntry.wikidata,
            label: csvEntry.label,
            lat: '',
            lng: '',
            thumbnail: '',
          };
        }

        // 既存のwikidataを完全に上書き（新しいエントリのみ）
        await updateDoc(matchedAnnotation.docRef, {
          wikidata: [newWikidataEntry],
        });
        matched.push({
          label: csvEntry.label,
          annotationTitle: matchedAnnotation.title,
          wikidata: csvEntry.wikidata,
        });
      }

      setBulkWikidataResult({ matched, skipped, notFound });
    } catch (error) {
      console.error('Error processing bulk wikidata:', error);
      alert('Error processing CSV file.');
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleBulkWikidataClose = () => {
    setIsBulkWikidataDialogOpen(false);
    setBulkWikidataFile('');
    setBulkWikidataResult(null);
  };

  return (
    <>
      <style jsx global>{`
        html,
        body,
        #__next {
          margin: 0;
          padding: 0;
          height: 100%;
          width: 100%;
        }
        * {
          box-sizing: border-box;
        }
      `}</style>
      <div className="flex flex-col h-full w-full bg-[var(--background)]">
        <header className="bg-[var(--card-bg)] border-b border-[var(--border)] h-14 px-6 flex justify-between items-center shadow-sm flex-shrink-0">
          <h1 className="m-0 text-lg sm:text-xl font-bold text-[var(--text-primary)]">IIIF 2D Semantic Editor</h1>
          <nav className="flex items-center gap-4">
            <Link href="/" className="text-[var(--text-secondary)] hover:text-[var(--primary)] transition-colors text-sm font-medium">
              Home
            </Link>
            <Link href="/about" className="text-[var(--text-secondary)] hover:text-[var(--primary)] transition-colors text-sm font-medium">
              About
            </Link>
            {FEATURES.textualEditor && (
              <Link
                href={`/editor/textual${manifestUrl ? `?manifest=${encodeURIComponent(manifestUrl)}${projectId ? `&pid=${projectId}` : ''}` : ''}`}
                className="text-[var(--text-secondary)] hover:text-[var(--primary)] transition-colors text-sm font-medium"
              >
                Textual
              </Link>
            )}
            <ProjectSwitcher />
            <button
              type="button"
              onClick={() => setShowAllProjects(v => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                showAllProjects
                  ? 'bg-[var(--primary)] text-white border-[var(--primary)]'
                  : 'bg-transparent text-[var(--text-secondary)] border-[var(--border)] hover:text-[var(--primary)] hover:border-[var(--primary)]'
              }`}
              title={showAllProjects
                ? '全プロジェクトのアノテーションを表示中（他プロジェクトは読み取り専用）'
                : '現プロジェクトのアノテーションのみ表示中'}
            >
              <LuGlobe className="w-3.5 h-3.5" />
              All projects
            </button>
            <div className="ml-2 border-l border-[var(--border)] pl-4">
              <SignIn />
            </div>
          </nav>
        </header>
        {!projectId ? (
          <div className="bg-amber-50 dark:bg-amber-900/30 border-b border-amber-200 dark:border-amber-800 px-6 py-2 text-xs text-amber-900 dark:text-amber-100">
            プロジェクトが選択されていません。アノテーションを作成するには、
            <Link href="/" className="underline mx-1">ホーム</Link>
            からプロジェクトを選んで資料を開いてください。
          </div>
        ) : !projectCanEdit ? (
          <div className="bg-blue-50 dark:bg-blue-900/30 border-b border-blue-200 dark:border-blue-800 px-6 py-2 text-xs text-blue-900 dark:text-blue-100">
            読み取り専用モード：このプロジェクトの編集権限がありません。閲覧のみ可能です。
          </div>
        ) : null}
        <div className="flex flex-1">
          <div className="flex-1 border-r border-[var(--border)] relative">
            {/*
              Two-tier switcher. Top row selects the subject (a Choice canvas, or
              a Range group when the manifest groups canvases instead); bottom row
              selects the image within it. With a Choice body the bottom row
              switches the painted image on one canvas, so annotations and the
              viewport carry over.
            */}
            {(currentChoices.length > 1 || canvasGroups.length > 0) && (() => {
              // With Choice bodies each canvas is a subject; too many to list as
              // tabs, so fall back to no subject row and let the pager handle it.
              const subjects = canvasGroups.length > 0
                ? canvasGroups.map((g) => ({ key: g.id, label: g.label, canvasIndex: g.indices[0] }))
                : canvases.length <= CANVAS_PAGE_SIZE
                  ? canvases.map((c, i) => ({ key: c.id || String(i), label: c.label, canvasIndex: i }))
                  : [];
              const activeSubject = canvasGroups.length > 0
                ? activeGroupIndex
                : currentCanvasIndex;
              // Bottom row: Choice alternatives if present, else the group's canvases.
              const variants = currentChoices.length > 1
                ? currentChoices.map((ch, i) => ({
                    key: `${ch.serviceId}-${i}`,
                    label: ch.label,
                    active: i === currentChoiceIndex,
                    thumbnail: undefined as string | undefined,
                    onSelect: () => setCurrentChoiceIndex(i),
                  }))
                : (canvasGroups[activeGroupIndex]?.indices ?? []).map((idx) => ({
                    key: canvases[idx]?.id || String(idx),
                    label: canvases[idx]?.label ?? '',
                    active: idx === currentCanvasIndex,
                    thumbnail: canvases[idx]?.thumbnail,
                    onSelect: () => setCurrentCanvasIndex(idx),
                  }));
              // Comparing needs two images of one canvas, i.e. a Choice body.
              // This implies variants.length > 1, so the guard below never hides it.
              const canCompare = currentChoices.length > 1;
              // Nothing to switch between — don't render chrome over the image.
              if (subjects.length <= 1 && variants.length <= 1) return null;
              return (
                <div className="absolute left-1/2 -translate-x-1/2 top-2 z-10 flex flex-col items-center gap-1 bg-black/60 backdrop-blur-sm rounded-lg p-1">
                  {subjects.length > 1 && (
                    <div className="flex items-center gap-1" role="tablist" aria-label="撮影対象">
                      {subjects.map((s, si) => {
                        const active = canvasGroups.length > 0 ? si === activeSubject : s.canvasIndex === activeSubject;
                        return (
                          <button
                            key={s.key}
                            role="tab"
                            aria-selected={active}
                            onClick={() => setCurrentCanvasIndex(s.canvasIndex)}
                            className={`px-3 py-1 rounded-md text-[11px] leading-tight transition ${
                              active ? 'bg-white/20 text-white font-medium' : 'text-white/60 hover:bg-white/10'
                            }`}
                          >
                            {s.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {/* Thumbnail tabs for the canvases of a group. A canvas whose
                      body is a Choice puts its images in the dropdown row below
                      instead, so the chrome stays two rows at most. */}
                  {variants.length > 1 && !canCompare && (
                    <div className="flex items-center gap-1" role="tablist" aria-label="撮影方法">
                      {variants.map((v) => (
                        <button
                          key={v.key}
                          role="tab"
                          aria-selected={v.active}
                          onClick={v.onSelect}
                          title={v.label}
                          className={`flex-shrink-0 flex flex-col items-center rounded-md px-2 py-1 text-[10px] leading-tight transition ${
                            v.active ? 'bg-blue-500 text-white' : 'text-white/80 hover:bg-white/10'
                          }`}
                        >
                          {v.thumbnail && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={v.thumbnail}
                              alt={v.label}
                              className={`h-10 w-10 object-cover rounded mb-0.5 ${v.active ? 'ring-2 ring-white' : ''}`}
                            />
                          )}
                          <span className="max-w-[80px] truncate">{v.label}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* One inline row: mode, then the controls that mode needs.
                      Dropdowns rather than tabs keep this to a single line
                      however many choices the canvas offers. */}
                  {canCompare && (
                    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-1">
                      <label className={compareLabelClass}>
                        <span className="sr-only">表示方法</span>
                        <select
                          value={compareMode}
                          onChange={(e) => setCompareMode(e.target.value as CompareMode)}
                          className={compareSelectClass}
                        >
                          {COMPARE_MODES.map((m) => (
                            <option key={m.value} value={m.value}>{m.label}</option>
                          ))}
                        </select>
                      </label>

                      {/* The image shown on its own, or the A side when comparing. */}
                      <label className={compareLabelClass}>
                        {compareMode === 'single' ? '画像' : 'A'}
                        <select
                          value={currentChoiceIndex}
                          onChange={(e) => setCurrentChoiceIndex(Number(e.target.value))}
                          className={compareSelectClass}
                        >
                          {currentChoices.map((ch, i) => (
                            <option key={`a-${ch.serviceId}-${i}`} value={i}>{ch.label}</option>
                          ))}
                        </select>
                      </label>

                      {compareMode !== 'single' && (
                        <label className={compareLabelClass}>
                          B
                          <select
                            value={compareChoiceIndex}
                            onChange={(e) => setCompareChoiceIndex(Number(e.target.value))}
                            className={compareSelectClass}
                          >
                            {currentChoices.map((ch, i) => (
                              <option key={`b-${ch.serviceId}-${i}`} value={i} disabled={i === currentChoiceIndex}>
                                {ch.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {compareMode === 'swipe' && (
                        <label className={compareLabelClass}>
                          向き
                          <select
                            value={compareDirection}
                            onChange={(e) => setCompareDirection(e.target.value as SwipeDirection)}
                            className={compareSelectClass}
                          >
                            <option value="horizontal">左右</option>
                            <option value="vertical">上下</option>
                          </select>
                        </label>
                      )}

                      {compareMode === 'spyglass' && (
                        <label className={compareLabelClass}>
                          倍率
                          <select
                            value={compareZoom}
                            onChange={(e) => setCompareZoom(Number(e.target.value))}
                            className={compareSelectClass}
                          >
                            {[1, 2, 3, 4].map((z) => (
                              <option key={z} value={z}>{z}×</option>
                            ))}
                          </select>
                        </label>
                      )}

                      {compareMode === 'overlay' && (
                        <label className={compareLabelClass}>
                          不透明度
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={compareOpacity}
                            onChange={(e) => setCompareOpacity(Number(e.target.value))}
                            className="w-24 accent-blue-400"
                            aria-label="B の不透明度"
                          />
                          <span className="w-8 tabular-nums text-right">{compareOpacity}%</span>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            {canvases.length > 1 && canvasGroups.length === 0 && currentChoices.length <= 1 && (() => {
              const totalPages = Math.ceil(canvases.length / CANVAS_PAGE_SIZE);
              const page = Math.min(canvasPage, totalPages - 1);
              const start = page * CANVAS_PAGE_SIZE;
              const pageItems = canvases.slice(start, start + CANVAS_PAGE_SIZE);
              const hasPrev = page > 0;
              const hasNext = page < totalPages - 1;
              return (
                <div
                  className="absolute left-1/2 -translate-x-1/2 top-2 z-10 flex items-center gap-1 bg-black/60 backdrop-blur-sm rounded-lg p-1"
                  title={`${canvases.length} canvases`}
                >
                  <button
                    onClick={() => setCanvasPage((p) => Math.max(0, p - 1))}
                    disabled={!hasPrev}
                    aria-label="Previous canvases"
                    className={`h-14 px-2 rounded-md text-white text-sm ${
                      hasPrev ? 'hover:bg-white/10' : 'opacity-30 cursor-not-allowed'
                    }`}
                  >
                    ‹
                  </button>
                  {pageItems.map((c, i) => {
                    const idx = start + i;
                    const active = idx === currentCanvasIndex;
                    return (
                      <button
                        key={c.id || idx}
                        onClick={() => setCurrentCanvasIndex(idx)}
                        className={`flex-shrink-0 flex flex-col items-center rounded-md px-2 py-1 text-[10px] leading-tight transition ${
                          active
                            ? 'bg-blue-500 text-white'
                            : 'text-white/80 hover:bg-white/10'
                        }`}
                      >
                        {c.thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={c.thumbnail}
                            alt={c.label}
                            className={`h-10 w-10 object-cover rounded mb-0.5 ${active ? 'ring-2 ring-white' : ''}`}
                          />
                        ) : (
                          <span className="h-10 w-10 flex items-center justify-center rounded bg-white/10 mb-0.5 text-sm">
                            {idx + 1}
                          </span>
                        )}
                        <span className="max-w-[80px] truncate">{c.label}</span>
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setCanvasPage((p) => Math.min(totalPages - 1, p + 1))}
                    disabled={!hasNext}
                    aria-label="Next canvases"
                    className={`h-14 px-2 rounded-md text-white text-sm ${
                      hasNext ? 'hover:bg-white/10' : 'opacity-30 cursor-not-allowed'
                    }`}
                  >
                    ›
                  </button>
                  <span className="px-2 text-[10px] text-white/70 whitespace-nowrap">
                    {page + 1} / {totalPages}
                  </span>
                </div>
              );
            })()}
            {/* Below the switchers above, which are absolutely positioned over
                it: without an explicit layer the viewer comes later in the DOM
                and its own stacking context would cover them. */}
            <div className="absolute inset-0 z-0">
            <TwoDCanvas
              manifestUrl={manifestUrl}
              annotations={annotations2D}
              annotationMode={projectCanEdit ? annotationMode : 'none'}
              annotationsVisible={annotationsVisible}
              focusAnnotationId={activeRegionId}
              flyToRegion={flyToRegion}
              currentCanvasIndex={currentCanvasIndex}
              currentChoiceIndex={currentChoiceIndex}
              compareMode={compareMode}
              compareChoiceIndex={compareChoiceIndex}
              compareSplit={compareSplit}
              compareDirection={compareDirection}
              compareOpacity={compareOpacity}
              compareZoom={compareZoom}
              onCompareSplitChange={setCompareSplit}
              onCanvasesLoaded={setCanvases}
              onRectAnnotation={handleRectAnnotation}
              onPolygonAnnotation={handlePolygonAnnotation2D}
              editingRegionId={editingRegionId}
              onRegionEditSave={saveRegionEdit}
              onRegionEditCancel={() => setEditingRegionId(null)}
              onAnnotationClick={async (regionId, overlappingIds) => {
                // id は regions のドキュメントID。showAll 時は全プロジェクトのアノテ、それ以外は現プロジェクトのみ。
                // 重なっている領域があれば切り替えられるよう候補ごと渡す。
                setActiveRegionId(regionId);
                setRegionPanel(await buildRegionPanel(overlappingIds, projectId, showAllProjects));
                setInfoPanel(null);
              }}
              onObjectClick={() => {
                setRegionPanel(null);
                setInfoPanel(null);
                setActiveRegionId(null);
                setObjectAnnotationPanelOpen(true);
              }}
            />
            </div>
            {/* Annotation mode toolbar */}
            <div className="absolute top-4 left-4 z-[100] flex flex-col gap-1">
              <div className="flex flex-col bg-[var(--card-bg)]/95 rounded-lg shadow-lg backdrop-blur-sm border border-[var(--border)] overflow-hidden">
                <button
                  onClick={() => setAnnotationMode('none')}
                  className={`p-2.5 transition-colors ${annotationMode === 'none' ? 'bg-[var(--primary)] text-white' : 'hover:bg-[var(--secondary-bg)] text-[var(--text-primary)]'}`}
                  title="Pan / Zoom"
                >
                  <LuMousePointer className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setAnnotationMode(annotationMode === 'rect' ? 'none' : 'rect')}
                  className={`p-2.5 transition-colors border-t border-[var(--border)] ${annotationMode === 'rect' ? 'bg-[var(--primary)] text-white' : 'hover:bg-[var(--secondary-bg)] text-[var(--text-primary)]'}`}
                  title="Rectangle annotation"
                >
                  <LuSquareDashed className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setAnnotationMode(annotationMode === 'polygon' ? 'none' : 'polygon')}
                  className={`p-2.5 transition-colors border-t border-[var(--border)] ${annotationMode === 'polygon' ? 'bg-[var(--primary)] text-white' : 'hover:bg-[var(--secondary-bg)] text-[var(--text-primary)]'}`}
                  title="Polygon annotation"
                >
                  <LuLasso className="w-4 h-4" />
                </button>
              </div>
              {/* Annotation visibility + list */}
              <div className="flex flex-col bg-[var(--card-bg)]/95 rounded-lg shadow-lg backdrop-blur-sm border border-[var(--border)] overflow-hidden">
                <button
                  onClick={() => setAnnotationsVisible(v => !v)}
                  className={`p-2.5 transition-colors ${annotationsVisible ? 'text-[var(--primary)]' : 'text-[var(--text-secondary)]'} hover:bg-[var(--secondary-bg)]`}
                  title={annotationsVisible ? 'Hide annotations' : 'Show annotations'}
                >
                  {annotationsVisible ? <LuEye className="w-4 h-4" /> : <LuEyeOff className="w-4 h-4" />}
                </button>
                <button
                  onClick={handleAnnotationListOpen}
                  className="p-2.5 transition-colors border-t border-[var(--border)] hover:bg-[var(--secondary-bg)] text-[var(--text-primary)]"
                  title="Annotation list"
                >
                  <FaList className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
          <div className="flex-1 flex flex-col p-3 bg-[var(--secondary-bg)] overflow-hidden">
            <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3 mb-3 flex-shrink-0">
              <input
                type="text"
                value={manifestUrl}
                onChange={handleManifestUrlChange}
                placeholder="Enter IIIF Manifest URL"
                className="input-field mb-0 flex-1"
              />
              <div className="flex items-center gap-1 ml-2">
                <button
                  onClick={() => handleRDFOpenDialog()}
                  className="p-1.5 rounded-md bg-transparent border-0 cursor-pointer hover:bg-[var(--secondary-bg)] transition-colors"
                  title="Export RDF"
                >
                  <img src="/images/rdf.png" alt="RDF" className="w-7 h-7 object-contain" />
                </button>
                <button
                  onClick={handleIIIFButtonClick}
                  className="p-1.5 rounded-md bg-transparent border-0 cursor-pointer hover:bg-[var(--secondary-bg)] transition-colors"
                  title="View IIIF Manifest"
                >
                  <img src="/images/iiif.png" alt="IIIF" className="w-8 h-8 object-contain" />
                </button>
                <button
                  onClick={() => setIsBulkWikidataDialogOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-[var(--text-primary)] bg-[var(--background)] hover:bg-[var(--card-hover)] border border-[var(--border)] rounded-md transition-colors"
                  title="Bulk Wikidata Registration"
                >
                  <FaUpload className="w-3.5 h-3.5" />
                  Bulk Wikidata
                </button>
              </div>
            </div>
            {/* 領域ノード選択時：アノテーション一覧（この間は詳細パネルを非表示） */}
            {regionPanelContent ? (
              <div className="border border-[var(--border)] rounded-xl p-4 mb-3 bg-[var(--card-bg)] flex-shrink-0">
                <RegionAnnotationList
                  regionId={regionPanelContent.regionId}
                  annotations={regionPanelContent.annotations}
                  overlapping={regionPanelContent.overlapping}
                  onSwitchRegion={switchRegion}
                  currentProjectId={projectId}
                  onSelect={(ann) => {
                    setRegionPanelContent(null);
                    setObjectAnnotationPanelOpen(false);
                    setInfoPanel(ann);
                  }}
                  onAddNew={() => {
                    setRegionNewTitle('');
                    setIsRegionNewAnnotationOpen(true);
                  }}
                  onAddRelation={saveAnnotationRelation}
                  existingRelations={Object.fromEntries(
                    regionPanelContent.annotations.map((a) => [
                      a.id,
                      a.relatedAnnotations ?? [],
                    ])
                  )}
                  regionCreator={regionPanelContent.regionCreator}
                  regionCreatedAt={regionPanelContent.regionCreatedAt}
                  regionProjectId={regionPanelContent.regionProjectId}
                  currentUid={user?.uid ?? null}
                  canEditGeometry={canEditRegion({ creator: regionPanelContent.regionCreator }, user?.uid)}
                  isEditingGeometry={editingRegionId === regionPanelContent.regionId}
                  onEditGeometry={() => {
                    setAnnotationMode('none');
                    setActiveRegionId(regionPanelContent.regionId);
                    setEditingRegionId(regionPanelContent.regionId);
                  }}
                  canDelete={!!user}
                  onDeleteRegion={async () => {
                    if (!user || !regionPanelContent) return;
                    const rid = regionPanelContent.regionId;
                    if (!window.confirm('この領域ノードを削除します。よろしいですか？')) return;
                    const result = await deleteRegionIfUnused(rid, user.uid, isProjectOwner ? projectId : null);
                    if (result.ok) {
                      setRegionPanelContent(null);
                    } else {
                      const msg: Record<string, string> = {
                        not_found: '領域が見つかりませんでした（既に削除済みの可能性があります）。',
                        forbidden: 'この領域の作成者か、領域を作成したプロジェクトの owner のみが削除できます。',
                        annotations_remain: '関連するアノテーションが存在するため削除できません。',
                        tei_references_remain: 'TEI エディタでこの領域が参照されているため削除できません。',
                      };
                      window.alert(msg[result.reason] ?? '削除に失敗しました。');
                    }
                  }}
                />
                {isRegionNewAnnotationOpen && (
                  <div className="mt-4 pt-4 border-t border-[var(--border)] flex flex-col gap-3">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">新規アノテーションを追加</p>
                    <input
                      type="text"
                      value={regionNewTitle}
                      onChange={(e) => setRegionNewTitle(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                      placeholder="タイトルを入力"
                      className="input-field mb-0"
                      autoFocus
                    />
                    <div className="flex gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setIsRegionNewAnnotationOpen(false)}
                        className="btn-secondary text-sm"
                      >
                        キャンセル
                      </button>
                      <button
                        type="button"
                        onClick={saveRegionNewAnnotation}
                        disabled={!regionNewTitle.trim()}
                        className="btn-info text-sm disabled:opacity-50"
                      >
                        作成
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : objectAnnotationPanelOpen ? (
              /* オブジェクト全体クリック時：アノテーション一覧を全面表示 */
              <div className="border border-[var(--border)] rounded-xl p-4 mb-3 bg-[var(--card-bg)] flex-shrink-0">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wide">
                    Object Annotations（{objectAnnotationList.length}件）
                  </p>
                  <button
                    type="button"
                    onClick={() => setObjectAnnotationPanelOpen(false)}
                    className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    閉じる
                  </button>
                </div>
                {objectAnnotationList.length === 0 ? (
                  <p className="text-sm text-[var(--text-secondary)] py-2">アノテーションがありません。</p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {objectAnnotationList.map((ann) => {
                      const annForeign =
                        !!ann.researchProjectId && !!projectId && ann.researchProjectId !== projectId;
                      return (
                      <button
                        key={ann.id}
                        onClick={() => {
                          setObjectAnnotationPanelOpen(false);
                          setInfoPanel(ann);
                        }}
                        className={`w-full text-left flex flex-col gap-1 p-3 rounded-lg border transition-colors group ${
                          annForeign
                            ? 'border-[var(--border)] bg-[var(--secondary-bg)]/40 hover:border-[var(--primary)]'
                            : 'border-[var(--border)] hover:border-[var(--primary)] hover:bg-blue-50 dark:hover:bg-blue-900/10'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--primary)] truncate flex-1">
                            {ann.title || '（タイトルなし）'}
                          </p>
                          {annForeign && ann.researchProjectId && (
                            <ForeignProjectBadge projectId={ann.researchProjectId} />
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                          <CreatorName uid={ann.creator} projectId={ann.researchProjectId} />
                          {ann.createdAt && (
                            <>
                              <span className="opacity-40">·</span>
                              <span>{new Date(ann.createdAt).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                            </>
                          )}
                        </div>
                        <div className="flex gap-1.5 text-xs">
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
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    if (!user || !manifestUrl || !projectId) return;
                    const { getOrCreateObjectAnnotation } = await import('@/lib/services/objectMetadata');
                    await getOrCreateObjectAnnotation(manifestUrl, user.uid, projectId);
                    await refreshObjectAnnotations();
                  }}
                  className="mt-2 w-full text-xs text-[var(--primary)] hover:opacity-80 transition-opacity text-left py-1"
                >
                  + 新規アノテーションを追加
                </button>
              </div>
            ) : (
            <>
            {isForeignAnnotation && infoPanelContent?.researchProjectId && (
              <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 flex-shrink-0">
                <ForeignProjectBadge projectId={infoPanelContent.researchProjectId} />
                <span>このアノテーションは他プロジェクトのものです（読み取り専用）。</span>
              </div>
            )}
            {/* タイトルはアノテーション全体のものなので、Description の中ではなく
                その上に独立して置く。下は タグ（左 1）+ Description（右 2）の 2 列。
                タグは 4 タブの外側に置き、常に一覧できるようにする */}
            <div className="flex items-center gap-2 mb-2 flex-shrink-0">
              <h2 className="text-base font-semibold m-0 min-w-0 truncate text-[var(--text-primary)]">
                {infoPanelContent?.title || (
                  <span className="font-normal text-[var(--text-secondary)]">（タイトルなし）</span>
                )}
              </h2>
              {annotationCanEdit && (
                <button
                  onClick={handleTitleOpenDialog}
                  className="flex-shrink-0 text-[var(--text-secondary)] hover:text-[var(--primary)] transition-colors"
                  title="Edit title"
                >
                  <FaPencilAlt className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="border-b border-[var(--border)] pb-3 mb-3 flex-shrink-0 flex gap-3 overflow-hidden" style={{ minHeight: '220px', maxHeight: '300px' }}>
              <div className="card h-full flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
                <h3 className={panelHeadingClass}>Tags</h3>
                <div className="flex flex-wrap items-start content-start gap-1.5 overflow-y-auto flex-1 min-h-0">
                  {(infoPanelContent?.tags ?? []).map((tag, index) => (
                    <span
                      key={`${tag.key}-${tag.value}-${index}`}
                      className="group inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-[var(--secondary-bg)] border border-[var(--border)] max-w-full"
                      title={tag.addedComment || undefined}
                    >
                      <span className="text-[var(--text-secondary)] truncate">{tag.key}</span>
                      <span className="text-[var(--text-secondary)] opacity-50">:</span>
                      <span className="font-medium text-[var(--text-primary)] truncate">{tag.value}</span>
                      {annotationCanEdit && (
                        <button
                          type="button"
                          onClick={() => deleteTag(index)}
                          className="ml-0.5 text-[var(--text-secondary)] opacity-0 group-hover:opacity-100 hover:text-red-500 transition-opacity flex-shrink-0"
                          title="タグを削除"
                        >
                          ✕
                        </button>
                      )}
                    </span>
                  ))}
                  {annotationCanEdit && (
                    <button
                      type="button"
                      onClick={() => setIsTagDialogOpen(true)}
                      className="px-2 py-0.5 rounded-full text-xs border border-dashed border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--primary)] hover:border-[var(--primary)] transition-colors"
                    >
                      + タグ
                    </button>
                  )}
                </div>
              </div>
              <div className="card h-full flex-[2] min-w-0 min-h-0 flex flex-col overflow-hidden">
                <div className="flex items-center justify-between gap-2 mb-2 flex-shrink-0">
                  <h3 className={panelHeadingClass}>Description</h3>
                  {annotationCanEdit && (
                    <button
                      onClick={handleDescOpenDialog}
                      className="btn-icon btn-icon-sm btn-secondary"
                      title="Edit description"
                    >
                      <FaPencilAlt />
                    </button>
                  )}
                </div>
                <div
                  className="description-content overflow-y-auto flex-1 min-h-0 text-sm leading-relaxed text-[var(--text-secondary)]"
                  onClick={handleDescriptionClick}
                  dangerouslySetInnerHTML={{ __html: desc || '' }}
                ></div>
              </div>
            </div>
            <div className="flex-1 overflow-hidden flex flex-col">
              <div className="card flex-1 overflow-hidden flex flex-col">

                <div className="flex-1 overflow-hidden flex flex-col">
                    {/* Sub-level Tab Navigation: Resources/Linked Data/References */}
                    <div className="flex gap-1 mb-2 border-b border-[var(--border)] flex-shrink-0">
                      <button
                        className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                          infoTab === 'resources'
                            ? 'text-[var(--primary)] border-b-2 border-[var(--primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        onClick={() => setInfoTab('resources')}
                      >
                        Resources
                      </button>
                      <button
                        className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                          infoTab === 'linkedData'
                            ? 'text-[var(--primary)] border-b-2 border-[var(--primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        onClick={() => setInfoTab('linkedData')}
                      >
                        Linked Data
                      </button>
                      <button
                        className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                          infoTab === 'references'
                            ? 'text-[var(--primary)] border-b-2 border-[var(--primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        onClick={() => setInfoTab('references')}
                      >
                        References
                      </button>
                      <button
                        className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                          infoTab === 'location'
                            ? 'text-[var(--primary)] border-b-2 border-[var(--primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                        onClick={() => setInfoTab('location')}
                      >
                        Location
                      </button>
                    </div>

                {/* Resources Tab */}
                {infoTab === 'resources' && (
                  <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                    <div className="flex justify-end gap-1.5 mb-3 flex-shrink-0">
                      <button
                        onClick={handleMediaOpenDialog}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Add resource"
                      >
                        <img src="/images/queue.png" alt="Add" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={handleMediaUpload}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Upload CSV"
                      >
                        <img src="/images/upload.png" alt="Upload" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="overflow-y-auto" style={{ height: '220px' }}>
                      <div className="flex flex-wrap gap-3">
                        {infoPanelContent?.media && infoPanelContent.media.length > 0
                          ? infoPanelContent.media.map((mediaItem, index) => (
                              <div key={index} className="bg-[var(--card-bg)] border border-[var(--border)] rounded-lg overflow-hidden hover:shadow-md transition-shadow" style={{ width: 'calc(33.333% - 8px)' }}>
                                {/* Thumbnail */}
                                <div className="relative w-full h-32 bg-gray-100 cursor-pointer" onClick={() => {
                                  if (mediaItem.type === 'img') {
                                    setSelectedImage({
                                      source: mediaItem.source,
                                      caption: mediaItem.caption,
                                      index: index,
                                    });
                                  } else if (mediaItem.type === 'video') {
                                    setSelectedVideo({
                                      source: `https://www.youtube.com/embed/${mediaItem.source.split('/')[3]}`,
                                      caption: mediaItem.caption,
                                      index: index,
                                    });
                                  } else if (mediaItem.type === 'iiif' && mediaItem.manifestUrl) {
                                    setSelectedIIIF({
                                      manifestUrl: mediaItem.manifestUrl,
                                      caption: mediaItem.caption,
                                      index: index,
                                    });
                                  } else if (mediaItem.type === 'sketchfab' && mediaItem.canvasId) {
                                    setSelectedSketchFab({
                                      modelId: mediaItem.canvasId,
                                      caption: mediaItem.caption,
                                      index: index,
                                    });
                                  }
                                }}>
                                  {mediaItem.type === 'img' && (
                                    <img src={mediaItem.source} alt={mediaItem.caption} className="w-full h-full object-cover" />
                                  )}
                                  {mediaItem.type === 'video' && (
                                    <img
                                      src={`https://img.youtube.com/vi/${mediaItem.source.split('/')[3].split('?')[0]}/default.jpg`}
                                      alt={mediaItem.caption}
                                      className="w-full h-full object-cover"
                                    />
                                  )}
                                  {mediaItem.type === 'iiif' && (
                                    <img src={mediaItem.source} alt={mediaItem.caption} className="w-full h-full object-cover" />
                                  )}
                                  {mediaItem.type === 'sketchfab' && (
                                    <img src={mediaItem.source} alt={mediaItem.caption} className="w-full h-full object-cover" />
                                  )}
                                </div>

                                {/* Caption and Type Badge */}
                                <div className="p-3">
                                  <div className="flex items-start justify-between mb-2">
                                    <div className="flex-1">
                                      <p className="text-sm font-medium text-[var(--text-primary)] line-clamp-2">{mediaItem.caption}</p>
                                      <span className={`inline-block px-2 py-1 text-xs font-medium rounded mt-1 ${
                                        mediaItem.type === 'iiif' ? 'bg-purple-100 text-purple-700' :
                                        mediaItem.type === 'video' ? 'bg-red-100 text-red-700' :
                                        mediaItem.type === 'sketchfab' ? 'bg-green-100 text-green-700' :
                                        'bg-blue-100 text-blue-700'
                                      }`}>
                                        {mediaItem.type === 'iiif' ? 'IIIF' : mediaItem.type === 'video' ? 'YouTube' : mediaItem.type === 'sketchfab' ? 'SketchFab' : 'Image'}
                                      </span>
                                    </div>
                                    <div className="flex gap-1">
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (infoPanelContent?.id) {
                                            editMedia(infoPanelContent.id, index);
                                          }
                                        }}
                                        className="text-blue-500 hover:text-blue-700 transition-colors p-1"
                                        title="Edit"
                                      >
                                        <FaPencilAlt className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (infoPanelContent?.id) {
                                            deleteMedia(infoPanelContent.id, index);
                                          }
                                        }}
                                        className="text-red-500 hover:text-red-700 transition-colors p-1"
                                        title="Delete"
                                      >
                                        <FaTrashAlt className="w-4 h-4" />
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            ))
                          : <p className="col-span-2 text-center text-sm text-[var(--text-secondary)] mt-4">No resources available</p>}
                      </div>
                    </div>
                  </div>
                )}

                {/* Linked Data Tab */}
                {infoTab === 'linkedData' && (
                  <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                    <div className="flex justify-end gap-1.5 mb-3 flex-shrink-0">
                      <button
                        onClick={handleWikidataOpenDialog}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Add linked data"
                      >
                        <img src="/images/queue.png" alt="Add" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={handleAuthorityUpload}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Upload CSV"
                      >
                        <img src="/images/upload.png" alt="Upload" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="overflow-y-auto" style={{ height: '220px' }}>
                      <div className="flex flex-wrap gap-3">
                    {infoPanelContent?.wikidata && infoPanelContent.wikidata.length > 0
                      ? infoPanelContent.wikidata.map((wikiItem, index) => (
                          <div key={index} className="bg-[var(--card-bg)] border border-[var(--border)] rounded-lg p-3 hover:shadow-md transition-shadow" style={{ width: 'calc(33.333% - 8px)' }}>
                            {/* Thumbnail Image */}
                            {wikiItem.thumbnail && (
                              <div className="mb-2 -mx-3 -mt-3">
                                <img
                                  src={wikiItem.thumbnail}
                                  alt={wikiItem.label}
                                  className="w-full h-24 object-cover rounded-t-lg"
                                  onError={(e) => {
                                    (e.target as HTMLImageElement).style.display = 'none';
                                  }}
                                />
                              </div>
                            )}
                            {/* Header with Label and Type Badge */}
                            <div className="flex items-start justify-between mb-2">
                              <div className="flex-1">
                                <h4 className="text-base font-semibold text-[var(--text-primary)] mb-1">
                                  {wikiItem.label}
                                </h4>
                                <span className={`inline-block px-2 py-1 text-xs font-medium rounded ${
                                  wikiItem.type === 'wikidata'
                                    ? 'bg-blue-100 text-blue-700'
                                    : 'bg-green-100 text-green-700'
                                }`}>
                                  {wikiItem.type === 'wikidata' ? 'Wikidata' : 'GeoNames'}
                                </span>
                                {wikiItem.lat && wikiItem.lng && (
                                  <span className="ml-2 text-xs text-[var(--text-secondary)]">
                                    {Math.abs(parseFloat(wikiItem.lat)).toFixed(2)}°{parseFloat(wikiItem.lat) >= 0 ? 'N' : 'S'}, {Math.abs(parseFloat(wikiItem.lng)).toFixed(2)}°{parseFloat(wikiItem.lng) >= 0 ? 'E' : 'W'}
                                  </span>
                                )}
                              </div>
                              <div className="flex gap-1">
                                <button
                                  onClick={() => {
                                    if (infoPanelContent?.id) {
                                      editWiki(infoPanelContent.id, index);
                                    }
                                  }}
                                  className="text-blue-500 hover:text-blue-700 transition-colors p-1"
                                  title="Edit"
                                >
                                  <FaPencilAlt className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => {
                                    if (infoPanelContent?.id) {
                                      deleteWiki(infoPanelContent.id, index);
                                    }
                                  }}
                                  className="text-red-500 hover:text-red-700 transition-colors p-1"
                                  title="Delete"
                                >
                                  <FaTrashAlt className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {/* Actions */}
                            <div className="flex gap-2 pt-2 border-t border-gray-100">
                              <a
                                href={wikiItem.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors"
                                title="View on external site"
                              >
                                <PiShareNetwork className="w-4 h-4" />
                                View
                              </a>
                              {wikiItem.wikipedia && (
                                <a
                                  href={wikiItem.wikipedia}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors"
                                  title="View on Wikipedia"
                                >
                                  <IoDocumentTextOutline className="w-4 h-4" />
                                  Wikipedia
                                </a>
                              )}
                              {wikiItem.lat && wikiItem.lng && (
                                <button
                                  onClick={() => {
                                    if (wikiItem.lat !== undefined && wikiItem.lng !== undefined) {
                                      ShowMap(wikiItem.lat, wikiItem.lng);
                                    }
                                  }}
                                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-green-600 hover:text-green-800 hover:bg-green-50 rounded transition-colors"
                                  title="Show on map"
                                >
                                  <LiaMapMarkedSolid className="w-4 h-4" />
                                  Map
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                      : null}
                      </div>
                    </div>
                  </div>
                )}

                {/* References Tab */}
                {infoTab === 'references' && (
                  <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                    <div className="flex justify-end gap-1.5 mb-3 flex-shrink-0">
                      <button
                        onClick={handleBibOpenDialog}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Add reference"
                      >
                        <img src="/images/queue.png" alt="Add" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={handleBibUpload}
                        className="btn-icon btn-icon-sm btn-secondary"
                        title="Upload CSV"
                      >
                        <img src="/images/upload.png" alt="Upload" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="overflow-y-auto space-y-3" style={{ height: '220px' }}>
                    {infoPanelContent?.bibliography && infoPanelContent.bibliography.length > 0
                      ? infoPanelContent.bibliography.map((bibItem, index) => (
                          <div key={index} className="bg-[var(--card-bg)] border border-[var(--border)] rounded-lg p-3 hover:shadow-md transition-shadow">
                            {/* Header with Author and Year */}
                            <div className="flex items-start justify-between mb-2">
                              <div className="flex items-start gap-2 flex-1">
                                <FaBook className="text-gray-600 mt-0.5 flex-shrink-0" />
                                <div className="flex-1 min-w-0">
                                  <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-1">
                                    {bibItem.author} ({bibItem.year})
                                  </h4>
                                  <p className="text-sm text-[var(--text-secondary)] line-clamp-2">
                                    {bibItem.title}
                                  </p>
                                  <BibliographyDetails item={bibItem} />
                                </div>
                              </div>
                              <div className="flex gap-1 ml-2">
                                <button
                                  onClick={() => {
                                    if (infoPanelContent?.id) {
                                      editBib(infoPanelContent.id, index);
                                    }
                                  }}
                                  className="text-blue-500 hover:text-blue-700 transition-colors p-1"
                                  title="Edit"
                                >
                                  <FaPencilAlt className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => {
                                    if (infoPanelContent?.id) {
                                      deleteBib(infoPanelContent.id, index);
                                    }
                                  }}
                                  className="text-red-500 hover:text-red-700 transition-colors p-1"
                                  title="Delete"
                                >
                                  <FaTrashAlt className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {/* Actions */}
                            {(bibItem.page || bibItem.pdf) && (
                              <div className="flex gap-2 pt-2 border-t border-gray-100">
                                {bibItem.page && (
                                  <a
                                    href={bibItem.page}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors"
                                    title="View page"
                                  >
                                    <FaLink className="w-3 h-3" />
                                    Page
                                  </a>
                                )}
                                {bibItem.pdf && (
                                  <a
                                    href={bibItem.pdf}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-600 hover:text-red-800 hover:bg-red-50 rounded transition-colors"
                                    title="View PDF"
                                  >
                                    <FaRegFilePdf className="w-3 h-3" />
                                    PDF
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        ))
                      : null}
                    </div>
                  </div>
                )}

                {/* Location Tab */}
                {infoTab === 'location' && (
                  <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                    <div className="flex flex-col gap-4 p-4 bg-[var(--card-bg)] border border-[var(--border)] rounded-lg">
                      <div className="flex flex-col gap-2">
                        <label className="text-sm font-medium text-[var(--text-primary)]">
                          Latitude
                        </label>
                        <input
                          type="text"
                          value={locationLat}
                          onChange={(e) => setLocationLat(e.target.value)}
                          placeholder="e.g. 35.6762"
                          className="px-3 py-2 border border-[var(--border)] rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:border-transparent"
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <label className="text-sm font-medium text-[var(--text-primary)]">
                          Longitude
                        </label>
                        <input
                          type="text"
                          value={locationLng}
                          onChange={(e) => setLocationLng(e.target.value)}
                          placeholder="e.g. 139.6503"
                          className="px-3 py-2 border border-[var(--border)] rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:border-transparent"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={saveLocation}
                          className="flex-1 px-4 py-2 text-sm font-medium text-white bg-[var(--primary)] hover:bg-[var(--primary-hover)] rounded-md transition-colors"
                        >
                          Save
                        </button>
                        {locationLat && locationLng && (
                          <button
                            onClick={() => ShowMap(locationLat, locationLng)}
                            className="flex items-center gap-1 px-4 py-2 text-sm font-medium text-green-600 hover:text-green-800 hover:bg-green-50 border border-green-300 rounded-md transition-colors"
                          >
                            <LiaMapMarkedSolid className="w-4 h-4" />
                            Open Map
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                  </div>
              </div>
              <div className="flex gap-3 mt-3 flex-shrink-0">
                <button
                  onClick={() => infoPanelContent?.id && downloadAnnotation(infoPanelContent.id)}
                  className="btn-primary"
                >
                  Download JSON
                </button>
                <button
                  onClick={() => infoPanelContent?.id && deleteAnnotation(infoPanelContent.id)}
                  className="btn-danger"
                >
                  Delete Annotation
                </button>
              </div>
            </div>
            </>
            )}
          </div>
        </div>
        <footer className="bg-[var(--card-bg)] border-t border-[var(--border)] py-3 px-6 text-center">
          <p className="text-sm text-[var(--text-secondary)] m-0">
            &copy; 2025 IIIF 3D Editor. All rights reserved.
          </p>
        </footer>
      </div>

      {isRDFDialogOpen && (
        <div className="dialog-overlay" onClick={handleRDFCloseDialog}>
          <div className="dialog w-[420px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-col gap-4">
              <p className="text-sm font-semibold text-[var(--text-primary)]">RDF/Turtle の出力範囲</p>
              <p className="text-xs text-[var(--text-secondary)]">
                どの範囲のアノテーションを含めて出力しますか？
              </p>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => downloadRDF(manifestUrl, 'project')}
                  disabled={!projectId}
                  className="text-left p-3 rounded-lg border border-[var(--border)] hover:border-[var(--primary)] hover:bg-blue-50 dark:hover:bg-blue-900/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <p className="text-sm font-medium text-[var(--text-primary)]">現在のプロジェクトのみ</p>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    自プロジェクトのアノテーションのみを含める
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => downloadRDF(manifestUrl, 'shared')}
                  disabled={!projectId}
                  className="text-left p-3 rounded-lg border border-[var(--border)] hover:border-[var(--primary)] hover:bg-blue-50 dark:hover:bg-blue-900/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <p className="text-sm font-medium text-[var(--text-primary)]">同一領域を共有する他 public プロジェクトも含める</p>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    自プロジェクトのアノテに加え、同じ領域ノードに付与された他 public プロジェクトのアノテーションもマージ
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => downloadRDF(manifestUrl, 'all')}
                  className="text-left p-3 rounded-lg border border-[var(--border)] hover:border-[var(--primary)] hover:bg-blue-50 dark:hover:bg-blue-900/10 transition-colors"
                >
                  <p className="text-sm font-medium text-[var(--text-primary)]">すべての public アノテーション</p>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    この資料に紐づく全 public プロジェクトのアノテーションを含める
                  </p>
                </button>
              </div>
              <div className="flex justify-end">
                <button type="button" onClick={handleRDFCloseDialog} className="btn-secondary">
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isIIIFScopeDialogOpen && (
        <div className="dialog-overlay" onClick={() => setIsIIIFScopeDialogOpen(false)}>
          <div className="dialog w-[420px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-col gap-4">
              <p className="text-sm font-semibold text-[var(--text-primary)]">IIIF マニフェストの出力範囲</p>
              <p className="text-xs text-[var(--text-secondary)]">
                どの範囲のアノテーションを含めて出力しますか？
              </p>
              <div className="flex flex-col gap-2">
                {(projectId
                  ? [
                      { scope: 'project' as const, title: '現在のプロジェクトのみ', desc: '自プロジェクトのアノテーションと、プロジェクトのメタデータを含める' },
                      { scope: 'all' as const, title: 'すべてのアノテーション', desc: 'この資料に紐づく全プロジェクト（public）のアノテーションを含める' },
                    ]
                  : [
                      { scope: 'all' as const, title: 'すべてのアノテーション', desc: 'この資料に紐づく全プロジェクト（public）のアノテーションを含める' },
                    ]
                ).map(({ scope, title, desc }) => (
                  <div key={scope} className="p-3 rounded-lg border border-[var(--border)]">
                    <p className="text-sm font-medium text-[var(--text-primary)]">{title}</p>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">{desc}</p>
                    <div className="flex gap-2 mt-2">
                      <button type="button" onClick={() => openIIIFManifest(scope, 'json')} className="btn-secondary text-xs">
                        JSON を開く
                      </button>
                      <button type="button" onClick={() => openIIIFManifest(scope, 'mirador')} className="btn-secondary text-xs">
                        Mirador で表示
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end">
                <button type="button" onClick={() => setIsIIIFScopeDialogOpen(false)} className="btn-secondary">
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isMediaUploadDialogOpen && (
        <div className="dialog-overlay" onClick={handleMediaUploadCloseDialog}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <label className="font-bold text-lg">
                Upload CSV File:
                <input type="file" accept=".csv" onChange={uploadMediaCSV} className="input-field" />
              </label>
              <p className="text-red-600 font-medium">【注意】既存のデータは上書きされます。</p>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveMediaUpload} className="btn-info">
                  Upload
                </button>
                <button type="button" onClick={handleMediaUploadCloseDialog} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <MediaDialog
        isOpen={isMediaDialogOpen}
        onClose={handleMediaCloseDialog}
        onSave={(data) => saveMedias(data)}
        initialSource={editMediaIndex !== null ? (infoPanelContent?.media[editMediaIndex]?.manifestUrl || infoPanelContent?.media[editMediaIndex]?.source || '') : ''}
        initialType={editMediaIndex !== null ? (infoPanelContent?.media[editMediaIndex]?.type || 'img') : 'img'}
        initialCaption={editMediaIndex !== null ? (infoPanelContent?.media[editMediaIndex]?.caption || '') : ''}
        initialRelationTypes={editMediaIndex !== null ? (infoPanelContent?.media[editMediaIndex]?.relationTypes || []) : []}
      />

      {isAuthorityUploadDialogOpen && (
        <div className="dialog-overlay" onClick={handleAuthorityUploadCloseDialog}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <label className="font-bold text-lg">
                Upload CSV File:
                <input type="file" accept=".csv" onChange={uploadAuthorityCSV} className="input-field" />
              </label>
              <p className="text-red-600 font-medium">【注意】既存のデータは上書きされます。</p>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveAuthorityUpload} className="btn-info">
                  Upload
                </button>
                <button type="button" onClick={handleAuthorityUploadCloseDialog} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <WikidataDialog
        isOpen={isWikidataDialogOpen}
        onClose={handleWikidataCloseDialog}
        onSave={(data) => saveWikidata(data)}
        initialWikiType={editWikiIndex !== null ? (infoPanelContent?.wikidata[editWikiIndex]?.type || 'wikidata') : 'wikidata'}
        initialUri={editWikiIndex !== null ? (infoPanelContent?.wikidata[editWikiIndex]?.uri || '') : ''}
        initialEntityType={editWikiIndex !== null ? (infoPanelContent?.wikidata[editWikiIndex]?.entityType ?? null) : null}
        initialRelationTypes={editWikiIndex !== null ? (infoPanelContent?.wikidata[editWikiIndex]?.relationTypes || []) : []}
      />

      {isBibUploadDialogOpen && (
        <div className="dialog-overlay" onClick={handleBibUploadCloseDialog}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <label className="font-bold text-lg">
                Upload CSV File:
                <input type="file" accept=".csv" onChange={uploadBibCSV} className="input-field" />
              </label>
              <p className="text-red-600 font-medium">【注意】既存のデータは上書きされます。</p>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveBibUpload} className="btn-info">
                  Upload
                </button>
                <button type="button" onClick={handleBibUploadCloseDialog} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BibliographyDialog
        isOpen={isBibDialogOpen}
        onClose={handleBibCloseDialog}
        onSave={(data) => saveBib(data)}
        initialItem={editBibIndex !== null ? (infoPanelContent?.bibliography[editBibIndex] ?? null) : null}
        projectId={projectId}
      />

      <AnnotationListDialog
        isOpen={isAnnotationListOpen}
        onClose={() => setIsAnnotationListOpen(false)}
        annotations={annotationList}
        onSelect={jumpToAnnotation}
      />

      <TitleEditDialog
        isOpen={isTitleDialogOpen}
        onClose={handleTitleCloseDialog}
        onSave={(title) => saveTitle(title)}
        initialTitle={editTitle}
      />

      <DescriptionDialog
        isOpen={isDescDialogOpen}
        onClose={handleDescCloseDialog}
        initialValue={typeof infoPanelContent?.description === 'string' ? infoPanelContent.description : ''}
        onSave={saveDescription}
        bibliography={infoPanelContent?.bibliography}
        wikidata={infoPanelContent?.wikidata}
        media={infoPanelContent?.media}
        iiifThumbnails={iiifThumbnails}
      />

      <TagDialog
        isOpen={isTagDialogOpen}
        onClose={() => setIsTagDialogOpen(false)}
        onSave={saveTag}
        knownKeys={tagKeys}
        valuesFor={tagValuesFor}
        existingValuesFor={(k) =>
          (infoPanelContent?.tags ?? []).filter((t) => t.key === k).map((t) => t.value)
        }
      />

      {selectedImage && (
        <div className="dialog-overlay" onClick={() => setSelectedImage(null)}>
          <div className="flex flex-col items-center justify-center max-w-[90%] max-h-[90%]">
            <img
              src={selectedImage.source}
              alt={selectedImage.caption}
              className="max-w-full max-h-[80vh] rounded-lg shadow-2xl"
            />
            <p className="text-white mt-4 text-2xl font-medium">{selectedImage.caption}</p>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (infoPanelContent?.id) {
                  deleteMedia(infoPanelContent.id, selectedImage.index);
                }
              }}
              className="btn-danger fixed top-4 right-4"
            >
              <FaTrashAlt />
            </button>
          </div>
        </div>
      )}

      {selectedVideo && (
        <div className="dialog-overlay" onClick={() => setSelectedVideo(null)}>
          <div className="flex flex-col items-center justify-center w-full h-full px-8">
            <iframe
              className="w-full h-[70%] rounded-lg shadow-2xl"
              src={selectedVideo.source}
              title="YouTube video player"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            />
            <p className="text-white mt-4 text-2xl font-medium">{selectedVideo.caption}</p>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (infoPanelContent?.id) {
                  deleteMedia(infoPanelContent.id, selectedVideo.index);
                }
              }}
              className="btn-danger fixed top-4 right-4"
            >
              <FaTrashAlt />
            </button>
          </div>
        </div>
      )}

      {isBulkWikidataDialogOpen && (
        <div className="dialog-overlay" onClick={handleBulkWikidataClose}>
          <div className="dialog w-[700px] max-h-[80vh]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-[var(--text-primary)] m-0">Bulk Wikidata Registration</h2>
              <button
                onClick={handleBulkWikidataClose}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="mb-4">
              <p className="text-sm text-[var(--text-secondary)] mb-2">
                Upload a CSV file with columns: label, wikidata
              </p>
              <input
                type="file"
                accept=".csv"
                onChange={handleBulkWikidataFileChange}
                className="input-field"
              />
              <div className="mt-3 p-3 bg-[var(--secondary-bg)] border border-[var(--border)] rounded-md text-xs text-[var(--text-secondary)]">
                <p className="font-medium text-[var(--text-primary)] mb-1">Update behavior:</p>
                <ul className="list-disc list-inside space-y-1">
                  <li>Wikidata will be <strong>completely replaced</strong> for matched annotations</li>
                  <li>If wikidata column is empty, existing wikidata will be cleared</li>
                  <li>Lat/Lng are automatically fetched from Wikidata</li>
                </ul>
              </div>
            </div>

            <div className="mb-4">
              <label className="text-sm font-medium text-[var(--text-primary)]">
                Label Language:
                <select
                  value={bulkWikidataLang}
                  onChange={(e) => setBulkWikidataLang(e.target.value)}
                  className="ml-2 p-2 border border-[var(--border)] rounded-md bg-[var(--background)] text-[var(--text-primary)]"
                >
                  <option value="ja">Japanese (ja)</option>
                  <option value="en">English (en)</option>
                  <option value="de">German (de)</option>
                  <option value="fr">French (fr)</option>
                  <option value="es">Spanish (es)</option>
                  <option value="zh">Chinese (zh)</option>
                  <option value="ko">Korean (ko)</option>
                </select>
              </label>
            </div>

            <div className="flex gap-3 mb-4">
              <button
                type="button"
                onClick={processBulkWikidata}
                disabled={isBulkProcessing || !bulkWikidataFile}
                className="btn-primary disabled:opacity-50"
              >
                {isBulkProcessing ? 'Processing...' : 'Process CSV'}
              </button>
            </div>

            {isBulkProcessing && bulkProgress.total > 0 && (
              <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded">
                <div className="flex justify-between text-sm text-blue-800 mb-2">
                  <span>Processing: {bulkProgress.currentLabel}</span>
                  <span>{bulkProgress.current} / {bulkProgress.total}</span>
                </div>
                <div className="w-full bg-blue-200 rounded-full h-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-200"
                    style={{ width: `${(bulkProgress.current / bulkProgress.total) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {bulkWikidataResult && (
              <div className="overflow-y-auto max-h-[50vh] space-y-4">
                {/* Matched */}
                <div>
                  <h3 className="text-sm font-bold text-green-600 mb-2">
                    Matched ({bulkWikidataResult.matched.length})
                  </h3>
                  {bulkWikidataResult.matched.length > 0 ? (
                    <ul className="space-y-1 text-sm">
                      {bulkWikidataResult.matched.map((item, idx) => (
                        <li key={idx} className="p-2 bg-green-50 border border-green-200 rounded text-green-800">
                          {item.label} → {item.wikidata}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-[var(--text-tertiary)]">None</p>
                  )}
                </div>

                {/* Skipped */}
                <div>
                  <h3 className="text-sm font-bold text-yellow-600 mb-2">
                    Skipped ({bulkWikidataResult.skipped.length})
                  </h3>
                  {bulkWikidataResult.skipped.length > 0 ? (
                    <ul className="space-y-1 text-sm">
                      {bulkWikidataResult.skipped.map((item, idx) => (
                        <li key={idx} className="p-2 bg-yellow-50 border border-yellow-200 rounded text-yellow-800">
                          {item.label} - {item.reason}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-[var(--text-tertiary)]">None</p>
                  )}
                </div>

                {/* Not Found */}
                <div>
                  <h3 className="text-sm font-bold text-red-600 mb-2">
                    Not Found ({bulkWikidataResult.notFound.length})
                  </h3>
                  {bulkWikidataResult.notFound.length > 0 ? (
                    <ul className="space-y-1 text-sm">
                      {bulkWikidataResult.notFound.map((item, idx) => (
                        <li key={idx} className="p-2 bg-red-50 border border-red-200 rounded text-red-800">
                          {item.label}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-[var(--text-tertiary)]">None</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Object用のダイアログ群 */}
      {isObjectMediaDialogOpen && (
        <div className="dialog-overlay" onClick={() => setIsObjectMediaDialogOpen(false)}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <h2 className="text-xl font-bold text-[var(--text-primary)]">{editObjectMediaIndex !== null ? 'Edit Object Media' : 'Add Object Media'}</h2>
              <label className="font-bold text-lg">
                Source URI:
                <textarea
                  name="source"
                  value={objectSource}
                  required
                  onChange={(e) => setObjectSource(e.target.value)}
                  className="input-field resize-y min-h-24"
                  placeholder={objectType === 'sketchfab' ? 'Paste SketchFab HTML embed code here...' : 'Enter URL or embed code...'}
                />
              </label>
              <label className="font-bold text-lg">
                Type:
                <select name="type" value={objectType} onChange={(e) => setObjectType(e.target.value)} className="input-field">
                  <option value="img">Image</option>
                  <option value="video">Youtube</option>
                  <option value="iiif">IIIF Manifest</option>
                  <option value="sketchfab">SketchFab</option>
                </select>
              </label>
              <label className="font-bold text-lg">
                Caption:
                <textarea
                  name="caption"
                  value={objectCaption}
                  required
                  onChange={(e) => setObjectCaption(e.target.value)}
                  className="input-field resize-y min-h-24"
                />
              </label>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveObjectMedia} className="btn-info">
                  Save
                </button>
                <button type="button" onClick={() => { setIsObjectMediaDialogOpen(false); setEditObjectMediaIndex(null); }} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isObjectWikidataDialogOpen && (
        <div className="dialog-overlay" onClick={() => setIsObjectWikidataDialogOpen(false)}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <h2 className="text-xl font-bold text-[var(--text-primary)]">{editObjectWikiIndex !== null ? 'Edit Object Linked Data' : 'Add Object Linked Data'}</h2>
              <label className="font-bold text-lg">
                Type:
                <select
                  name="type"
                  value={objectWikiType}
                  onChange={(e) => setObjectWikiType(e.target.value)}
                  className="input-field"
                >
                  <option value="wikidata">Wikidata</option>
                  <option value="geonames">GeoNames</option>
                </select>
              </label>
              <label className="font-bold text-lg">
                IRI:
                <input
                  name="IRI"
                  value={objectIRI}
                  required
                  onChange={(e) => setObjectIRI(e.target.value)}
                  className="input-field"
                  placeholder="https://www.wikidata.org/wiki/Q..."
                />
              </label>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveObjectWikidata} className="btn-info">
                  Save
                </button>
                <button type="button" onClick={() => { setIsObjectWikidataDialogOpen(false); setEditObjectWikiIndex(null); }} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isObjectBibDialogOpen && (
        <div className="dialog-overlay" onClick={() => setIsObjectBibDialogOpen(false)}>
          <div className="dialog w-[500px]" onClick={(e) => e.stopPropagation()}>
            <form className="flex flex-col gap-4">
              <h2 className="text-xl font-bold text-[var(--text-primary)]">{editObjectBibIndex !== null ? 'Edit Object Reference' : 'Add Object Reference'}</h2>
              <label className="font-bold text-lg">
                Author:
                <input
                  name="author"
                  value={objectBibAuthor}
                  required
                  onChange={(e) => setObjectBibAuthor(e.target.value)}
                  className="input-field"
                />
              </label>
              <label className="font-bold text-lg">
                Title:
                <input
                  name="title"
                  value={objectBibTitle}
                  required
                  onChange={(e) => setObjectBibTitle(e.target.value)}
                  className="input-field"
                />
              </label>
              <label className="font-bold text-lg">
                Year:
                <input
                  name="year"
                  value={objectBibYear}
                  required
                  onChange={(e) => setObjectBibYear(e.target.value)}
                  className="input-field"
                />
              </label>
              <label className="font-bold text-lg">
                Page:
                <input
                  name="page"
                  value={objectBibPage}
                  onChange={(e) => setObjectBibPage(e.target.value)}
                  className="input-field"
                />
              </label>
              <label className="font-bold text-lg">
                PDF URL:
                <input
                  name="pdf"
                  value={objectBibPDF}
                  onChange={(e) => setObjectBibPDF(e.target.value)}
                  className="input-field"
                />
              </label>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={saveObjectBibliography} className="btn-info">
                  Save
                </button>
                <button type="button" onClick={() => { setIsObjectBibDialogOpen(false); setEditObjectBibIndex(null); }} className="btn-primary">
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* IIIF Mirador Viewer Dialog */}
      {selectedIIIF && (
        <div className="dialog-overlay" onClick={() => setSelectedIIIF(null)}>
          <div className="w-[90vw] h-[90vh] bg-white rounded-lg shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-gray-200 bg-gray-50">
              <h3 className="text-lg font-semibold text-gray-800">{selectedIIIF.caption}</h3>
              <button
                onClick={() => setSelectedIIIF(null)}
                className="text-gray-500 hover:text-gray-700 transition-colors text-2xl font-bold"
                title="Close"
              >
                ✕
              </button>
            </div>
            <div className="w-full h-[calc(100%-4rem)]">
              <iframe
                src={`/viewer/mirador?highlight=0&manifest=${encodeURIComponent(selectedIIIF.manifestUrl)}`}
                className="w-full h-full border-0"
                title="IIIF Mirador Viewer"
                allow="fullscreen"
              />
            </div>
          </div>
        </div>
      )}

      {/* SketchFab Viewer Dialog */}
      {selectedSketchFab && (
        <div className="dialog-overlay" onClick={() => setSelectedSketchFab(null)}>
          <div className="w-[90vw] h-[90vh] bg-white rounded-lg shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-gray-200 bg-gray-50">
              <h3 className="text-lg font-semibold text-gray-800">{selectedSketchFab.caption}</h3>
              <button
                onClick={() => setSelectedSketchFab(null)}
                className="text-gray-500 hover:text-gray-700 transition-colors text-2xl font-bold"
                title="Close"
              >
                ✕
              </button>
            </div>
            <div className="w-full h-[calc(100%-4rem)]">
              <iframe
                src={`https://sketchfab.com/models/${selectedSketchFab.modelId}/embed?autostart=1&ui_theme=dark`}
                className="w-full h-full border-0"
                title="SketchFab 3D Model Viewer"
                allow="autoplay; fullscreen; xr-spatial-tracking"
                allowFullScreen
              />
            </div>
          </div>
        </div>
      )}

      {/* 2D annotation title input dialog */}
      {pendingAnnotation && (
        <div className="dialog-overlay" onClick={() => setPendingAnnotation(null)}>
          <div className="dialog w-[400px]" onClick={(e) => e.stopPropagation()}>
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => { e.preventDefault(); savePendingAnnotation(); }}
            >
              <h2 className="text-xl font-bold text-[var(--text-primary)]">New Annotation</h2>
              <p className="text-sm text-[var(--text-secondary)]">
                Region annotation
              </p>
              <label className="font-semibold text-[var(--text-primary)]">
                Title
                <input
                  type="text"
                  value={pendingTitle}
                  onChange={(e) => setPendingTitle(e.target.value)}
                  className="input-field mt-1"
                  placeholder="Annotation title"
                  autoFocus
                />
              </label>
              <div className="flex justify-end gap-3 mt-2">
                <button type="submit" className="btn-info" disabled={!pendingTitle.trim()}>
                  Save
                </button>
                <button type="button" className="btn-primary" onClick={() => setPendingAnnotation(null)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};

const HomePage: NextPage = () => (
  <Suspense fallback={null}>
    <Home />
  </Suspense>
);

export default HomePage;
