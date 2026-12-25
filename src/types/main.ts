import type { Vector3 } from 'three';

// ======================================================
// Research Project — アノテーション所有・編集権限の単位
// ======================================================

export type ProjectRole = 'owner' | 'editor' | 'viewer';

export type ProjectVisibility = 'public' | 'private';

export interface Project {
  id: string;
  name: string;
  description?: string;
  visibility: ProjectVisibility;
  createdAt: number;
  createdBy: string;        // 作成者 UID（来歴）
}

export interface ProjectMember {
  uid: string;
  role: ProjectRole;
  joinedAt: number;
  invitedBy?: string;       // 招待者 UID（自分自身が作成した場合は createdBy と同じ）
  displayName?: string;     // 表示用に非正規化。Auth の displayName を招待時にコピー
                            // email は PII のため Firestore には保存しない
}

// relation-hierarchy.json のノード型
export interface RelationNode {
  id: string;
  label: string;
  desc?: string;
  examples?: string[];
  resourceType?: 'bibliography' | 'authority' | 'media';
  children?: RelationNode[];
}

export interface Annotation {
  id: string;
  creator: string;
  title: string;
  description: string;
  media: [];
  wikidata: [];
  bibliography: [];
  position: {
    x: number;
    y: number;
    z: number;
  };
  target_manifest?: string;
  data: {
    body: {
      value: string;
      label: string;
    };
    target: {
      selector: {
        type: string;
        value: [number, number, number];
        area: [number, number, number];
        camPos: [number, number, number];
      };
    };
  };
}

// アノテーション間のメタ関係性
export type AnnotationRelationType = 'supports' | 'challenges' | 'supplements';

export interface AnnotationRelation {
  annotationId: string;           // 関係先アノテーションID
  relation: AnnotationRelationType;
  comment?: string;               // 関係付けの補足説明
  createdBy?: string;             // 付与者 UID
  createdAt?: number;             // 付与日時（ms）
}

// タグ — key:value 形式の軽量分類（例: 身分:武士）
//
// 典拠（WikidataItem + :classified_as）との棲み分け:
//   典拠は Wikidata URI による統制語彙。タグは URI を持たず、
//   プロジェクト内でのみ通用する分類軸を軽量に付与する。
//   key が分類軸（crm:E55_Type の体系）、value がその値。
//   語彙は projects/{pid}/tagVocabulary に自動蓄積される。
export interface TagItem {
  key: string;            // 分類軸（例: '身分'）
  value: string;          // 値（例: '武士'）
  addedBy?: string;       // E13: 付与者 UID
  addedAt?: number;       // E13: 付与日時（ms）
  addedComment?: string;  // 付与者コメント（crm:P3_has_note）
}

export interface NewAnnotation {
  id: string;
  creator: string;                // 来歴：作成者 UID（権限判定には researchProjectId を使う）
  researchProjectId?: string;     // 所属する研究プロジェクトの ID（移行過渡期は欠落あり）
  createdAt?: number;
  regionId?: string;              // 領域ノードへの参照（部分領域アノテーション）
  isObjectLevel?: boolean;        // オブジェクト全体を対象とするアノテーション
  relatedAnnotations?: AnnotationRelation[]; // アノテーション間関係
  tags?: TagItem[];               // key:value 形式のタグ
  title: string;
  description: string;
  media: MediaItem[];
  wikidata: WikidataItem[];
  bibliography: BibliographyItem[];
  location?: LocationItem;
  position: {
    x: number;
    y: number;
    z: number;
  };
  target_manifest: string;
  target_canvas: string;
  data: {
    body: {
      value: string;     // Markdown 文字列（CommonMark）
      label: string;
      type: string;
    };
    target: {
      selector: {
        type: string;
        value: [number, number, number];
        area: [number, number, number];
        camPos: [number, number, number];
      };
    };
  };
}

// 領域ノード — 位置情報のみを持ち、複数アノテーションが参照する
export interface Region {
  id: string;
  creator: string;
  createdAt?: number;
  /** 位置・形を最後に編集した日時（編集は作成者のみ） */
  updatedAt?: number;
  target_manifest: string;
  target_canvas: string;
  selector: {
    type: string;                        // '3DSelector' | 'PolygonSelector' | '2DRectSelector' | '2DPolygonSelector'
    value?: [number, number, number];    // 3D座標
    area?: number[];                     // 3Dポリゴン頂点 / 2D座標列
    camPos?: [number, number, number];   // カメラ位置（3D）
    x?: number; y?: number;             // 2D矩形
    width?: number; height?: number;
    points?: { x: number; y: number }[]; // 2Dポリゴン
  };
}

// IIIF Presentation 3.0 / Web Annotation の TextualBody
// purpose は Presentation 3.0 が「Specific Resource または Textual Body 上で使う
// Web Annotation のプロパティ」として明示的に認めている（tagging は WA 側の定義）。
export interface IIIFTextualBody {
  type: string;
  value: string;
  format?: string;
  label?: string | Record<string, string[]>;  // v3 の言語マップも許容
  purpose?: string;
}

export interface IIIFAnnotation {
  id: string;
  type: string;
  // アノテーションのタイトル（IIIF v3 言語マップ）
  label?: Record<string, string[]>;
  // タグを含む場合は ['commenting', 'tagging'] のように配列になる
  motivation: string | string[];
  // 本文のみなら単一。タイトル（先頭の text/plain ボディ）やタグを伴う場合は配列
  body: IIIFTextualBody | IIIFTextualBody[];
  target: Record<string, unknown>;
  seeAlso?: Record<string, unknown>[];
}

// メディアフォーマット種別: 'img' | 'video' | 'iiif' | 'sketchfab'
// メディア役割種別
export type MediaRoleType =
  | ':ObjectMedia'
  | ':ExplanatoryMedia'
  | ':ContextualMedia';

// 参照レベル（直接=インスタンスレベル / 間接=カテゴリレベル）
export type ReferenceLevel =
  | ':DirectReference'
  | ':IndirectReference';

export interface MediaItem {
  id: string;
  type: string; // 'img' | 'video' | 'iiif' | 'sketchfab'
  source: string;
  caption: string;
  manifestUrl?: string;
  canvasId?: string;
  relationTypes?: MediaRelationType[]; // 接続の性質（CHAO §6）
  addedBy?: string;      // E13: 付与者 UID
  addedAt?: number;      // E13: 付与日時（ms）
  addedComment?: string; // 付与者コメント（crm:P3_has_note）
  // 後方互換用（旧データ読み取りのみ）
  roleType?: MediaRoleType;
  referenceLevel?: ReferenceLevel;
}

// Media 関係性プロパティ（JSON relation-hierarchy.json の media ノードに対応）
export type MediaDirectRelation =
  | ':depicts'
  | ':depicts_part'
  | ':documents'
  | ':measures'
  | ':reproduces'
  | ':illustrates';

export type MediaConceptualRelation =
  | ':contextualizes'
  | ':concept_contextualization'
  | ':period_contextualization'
  | ':region_contextualization'
  | ':person_contextualization'
  | ':compares_with'
  | ':illustrates_typology';

export type MediaRelationType = MediaDirectRelation | MediaConceptualRelation;

export type WikidataProperty = 'crm:P67_refers_to';

// Direct Authority Relations（JSON の direct.authority ノードに対応）
export type DirectAuthorityRelation =
  // identity_relation
  | ':identifies'
  // representation_relation
  | ':depicts'
  // reference_relation
  | ':mentions'
  // 後方互換用（旧データ読み取りのみ）
  | ':depicts_object'
  | ':depicts_person'
  | ':depicts_place'
  | ':depicts_event'
  | ':mentions_person'
  | ':mentions_place'
  | ':mentions_event';

// Conceptual Authority Relations（JSON の conceptual.authority ノードに対応）
export type ConceptualAuthorityRelation =
  | ':associated_with'
  | ':classified_as'
  | ':has_type'
  | ':written_in_language'
  | ':uses_script'
  | ':created_by'
  | ':discovered_by'
  | ':discovered_at'
  // 後方互換用（旧データ読み取りのみ）
  | ':associated_with_period'
  | ':associated_with_region'
  | ':associated_with_person'
  | ':associated_with_culture'
  | ':contextualizes'
  | ':compares_with'
  | ':related_to_concept';

export type AuthorityRelationType = DirectAuthorityRelation | ConceptualAuthorityRelation;

// CHAO §7 Authority Entity Model — こちら側で統制するカテゴリ
export type AuthorityEntityType =
  | ':Person'
  | ':Place'
  | ':Event'
  | ':Object'
  | ':Period'
  | ':Region'
  | ':Culture'
  | ':Language'
  | ':Script'
  | ':Concept';

export interface WikidataItem {
  type: string; // 'wikidata' | 'geonames'
  label: string;
  uri: string;
  wikipedia?: string;
  lat?: string;
  lng?: string;
  thumbnail?: string;
  property?: WikidataProperty;
  entityType?: AuthorityEntityType;        // CHAO §7 エンティティ種別
  relationTypes?: AuthorityRelationType[]; // 接続の性質（multi-label）
  addedBy?: string;      // E13: 付与者 UID
  addedAt?: number;      // E13: 付与日時（ms）
  addedComment?: string; // 付与者コメント（crm:P3_has_note）
  // 後方互換用（旧データ読み取りのみ）
  roleType?: string;
  referenceLevel?: string;
}

// 書誌役割種別（文書自体のタイプ）
export type BibliographyRoleType =
  | ':PrimarySource'
  | ':ResearchLiterature'
  | ':SurveyReport';

// 後方互換のため残す
export type BibliographyProperty =
  | 'crm:P70_documents'
  | 'crm:P67_refers_to';

// 書誌関係性プロパティ（JSON の bibliography ノードに対応）
// Direct
export type DirectBibliographicRelation =
  | ':mentions'
  | ':describes'
  | ':reports'
  | ':analyzes'
  | ':catalogues'
  | ':illustrates'
  | ':transcribes'
  | ':translates';

// Conceptual
export type ConceptualBibliographicRelation =
  | ':contextualizes'
  | ':concept_contextualization'
  | ':period_contextualization'
  | ':region_contextualization'
  | ':person_contextualization'
  | ':compares_with'
  | ':provides_typology'
  // 後方互換用（旧データ読み取りのみ）
  | ':discusses_related_concept'
  | ':relevant_to_period'
  | ':relevant_to_region'
  | ':relevant_to_person'
  | ':associated_with_period'
  | ':associated_with_region'
  | ':associated_with_person'
  | ':associated_with_culture'
  | ':related_to_concept';

export type BibliographicRelationType =
  | DirectBibliographicRelation
  | ConceptualBibliographicRelation;

/** 参照箇所の種類（public/ontology/locator-types.json の id） */
export type LocatorType =
  | 'page' | 'figure' | 'plate' | 'table' | 'note'
  | 'number' | 'line' | 'section' | 'volume' | 'other';

/** 書誌の紐づけで参照する箇所の 1 要素（例: {type:'page', value:'93-95'}） */
export interface LocatorItem {
  type: LocatorType;
  /** 範囲・枝番を含めて文字列のまま（93-95 / 4-2 / VI 1234） */
  value: string;
}

export interface BibliographyItem {
  id: string;             // この紐づけの id（アノテーションごと）
  /** 文献の id。プロジェクト内で同じ文献を指す紐づけは同じ値（RDF の書誌ノード URI に使う）。旧データにはない */
  documentId?: string;
  author: string;
  title: string;
  year: string;
  page?: string;          // Web ページの URL（ページ番号ではない）
  pdf?: string;
  property?: BibliographyProperty;      // 既存データの後方互換用
  roleType?: BibliographyRoleType;      // 文書タイプ（デフォルト: ':PrimarySource'）
  relationTypes?: BibliographicRelationType[]; // 接続の性質（multi-label）
  addedBy?: string;      // E13: 付与者 UID
  addedAt?: number;      // E13: 付与日時（ms）
  addedComment?: string; // 付与者コメント（crm:P3_has_note）
  referenceLevel?: ReferenceLevel;      // 後方互換用（新規データはrelationTypesで表現）
  containerTitle?: string;
  volume?: string;
  issue?: string;
  pages?: string;         // 文献自体の掲載ページ範囲（雑誌・論文集中の開始–終了。例: 90-97）
  publisher?: string;
  doi?: string;
  /** この紐づけで参照する箇所（ページ・図版・註など、順序つき）。文献ではなく紐づけごとの値 */
  locators?: LocatorItem[];
  updatedBy?: string;    // 最終編集者 UID（addedBy は最初に紐づけた人のまま残す）
  updatedAt?: number;    // 最終編集日時（ms）
}

export interface LocationItem {
  lat: string;
  lng: string;
}

export interface InfoPanelContent {
  id: string;
  creator: string;
  createdAt?: number;
  /** 当該アノテーションが属するプロジェクト ID。バッジ表示・read-only 判定に使う */
  researchProjectId?: string;
  title: string;
  description: string;
  media: MediaItem[];
  wikidata: WikidataItem[];
  bibliography: BibliographyItem[];
  location?: LocationItem;
  relatedAnnotations?: AnnotationRelation[];
  tags?: TagItem[];
}

// 領域ノード選択時のパネル状態（アノテーション一覧モード）
export interface RegionPanelContent {
  regionId: string;
  annotations: InfoPanelContent[];
  /** 領域ノードの作成者（位置・形を編集できるのはこの人だけ） */
  regionCreator?: string;
  /** 領域ノードの作成日時 */
  regionCreatedAt?: number;
  /** 領域を作成したプロジェクト（作成者の表示名はこのプロジェクトのメンバー情報から引く） */
  regionProjectId?: string;
  /** クリック位置に複数の領域が重なっていた場合の候補（regionId を含む。切り替え UI 用） */
  overlapping?: { regionId: string; label: string; count: number }[];
}

export interface Annotation3 {
  id: string;
  position: Vector3;
  content: string;
  cameraPosition: Vector3;
  targetPosition: Vector3;
}

/**
 * TEI 要素 ↔ 領域ノードの紐付け。
 * elementId は対象要素の `xml:id`、ただし lb は xml:id を持たないことが多いため `lb#<@n>` を採用する。
 * elementType は TEI のタグ名（例: 'lb' | 'persName' | 'placeName' | 'w' | ...）。
 */
export interface TeiElementMapping {
  elementId: string;
  elementType: string;
  label: string;       // 表示用の短いラベル（行テキスト、要素テキスト等）
  regionId: string | null;
}

export interface TeiElementMappingMap {
  [elementId: string]: TeiElementMapping;
}

export interface ObjectMetadata {
  manifest_url: string;
  thumbnail_url?: string;
  manifest_label?: string;
  media: MediaItem[];
  wikidata: WikidataItem[];
  bibliography: BibliographyItem[];
  location?: LocationItem;
  lastUpdatedBy?: string;
  updatedAt?: number;
  tei_original?: string;
  tei_sourcedoc?: string;
  tei_element_mappings?: TeiElementMappingMap;
  /**
   * RDF 出力専用: media / wikidata / bibliography のマージ元になったオブジェクトレベルアノテーション。
   * 各リソースは sourceAnnotationId でここを指し、E13 の P17（どのアノテーションで紐づけたか）に使う。
   */
  objectAnnotations?: ObjectAnnotationRef[];
}

export interface ObjectAnnotationRef {
  id: string;
  creator?: string;
  createdAt?: number;
  researchProjectId?: string;
}
