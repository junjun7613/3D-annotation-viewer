import type { BibliographyItem, MediaItem, WikidataItem, ObjectMetadata, NewAnnotation, Project, TagItem } from '@/types/main';
import { renderMarkdown, extractResourceRefs } from './markdown';
import { LOCATOR_TYPES } from './locators';
import { bibliographyDocumentUri } from './bibliography';

const PREFIXES =
  '@prefix : <https://www.example.com/vocabulary/> .\n' +
  '@prefix schema: <https://schema.org/> .\n' +
  '@prefix dc: <http://purl.org/dc/elements/1.1/> .\n' +
  '@prefix geo: <http://www.w3.org/2003/01/geo/wgs84_pos#> .\n' +
  '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n' +
  '@prefix owl: <http://www.w3.org/2002/07/owl#> .\n' +
  '@prefix foaf: <http://xmlns.com/foaf/0.1/> .\n' +
  '@prefix crm: <http://www.cidoc-crm.org/cidoc-crm/> .\n' +
  '@prefix crmdig: <http://www.ics.forth.gr/isl/CRMdig/> .\n' +
  '@prefix oa: <http://www.w3.org/ns/oa#> .\n' +
  '@prefix prov: <http://www.w3.org/ns/prov#> .\n' +
  '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n' +
  '@prefix bibo: <http://purl.org/ontology/bibo/> .\n' +
  '@prefix dcterms: <http://purl.org/dc/terms/> .\n' +
  '@prefix cito: <http://purl.org/spar/cito/> .\n' +
  '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n' +
  // 資料–文献接続の上位モデル（inscription_ref と共有）。書誌の接続を slc:LinkAssertion としても記述する。
  '@prefix slc: <https://example.org/source-literature-link/ns#> .\n';

// 3.7 参照箇所（Locator）の語彙。種類の個体は public/ontology/locator-types.json から生成する。
//   bibo:locator は domain が bibo:Document で、付与行為（E13）に付けると E13 が文書と推論されてしまうため使わない。
//   種類ごとに対応する BIBO のプロパティは rdfs:seeAlso で示すだけにする（subPropertyOf にすると domain を引き継ぐ）。
function buildLocatorVocabulary(): string {
  let ttl =
    '\n# -- 3.7 Locator（書誌の紐づけで参照する箇所） --\n' +
    ':Locator a rdfs:Class ;\n  rdfs:comment "書誌の紐づけ（E13）で参照する文献中の箇所の 1 要素（頁・図・図版・註・番号など）。種類を :locatorType、値を rdf:value、並び順を :order で示す。" .\n' +
    ':LocatorType a rdfs:Class ;\n  rdfs:subClassOf crm:E55_Type ;\n  rdfs:comment "参照箇所の種類（頁・図・図版・表・註・番号・行・章節・巻・その他）。" .\n' +
    ':hasLocator a rdf:Property ;\n  rdfs:domain crm:E13_Attribute_Assignment ;\n  rdfs:range :Locator ;\n  rdfs:seeAlso bibo:locator ;\n  rdfs:comment "書誌の紐づけで参照する箇所。同じ文献でも紐づけ（アノテーション）ごとに異なるため、文献ではなく付与行為に付ける。文献自体の掲載範囲は書誌ノードの bibo:pages。" .\n' +
    ':locatorType a rdf:Property ;\n  rdfs:domain :Locator ;\n  rdfs:range :LocatorType ;\n  rdfs:subPropertyOf crm:P2_has_type .\n' +
    ':order a rdf:Property ;\n  rdfs:domain :Locator ;\n  rdfs:range xsd:nonNegativeInteger ;\n  rdfs:comment "同じ紐づけの中での並び順（0 始まり）。" .\n';
  LOCATOR_TYPES.forEach((t) => {
    ttl += `${t.uri} a :LocatorType ;\n  rdfs:label "${escapeLiteral(t.label)}"@ja, "${escapeLiteral(t.labelEn)}"@en ;\n  rdfs:comment "${escapeLiteral(t.description)}"`;
    if (t.seeAlso.length > 0) ttl += ` ;\n  rdfs:seeAlso ${t.seeAlso.join(', ')}`;
    ttl += ' .\n';
  });
  return ttl;
}
const LOCATOR_VOCAB = buildLocatorVocabulary();

const VOCAB_DEFINITIONS =
  '\n# ============================================================\n' +
  '# Cultural Heritage Annotation Ontology (CHAO) v0.1\n' +
  '# ============================================================\n' +
  '#\n' +
  '# Source of truth for the relation hierarchy:\n' +
  '#   public/ontology/relation-hierarchy.json\n' +
  '#\n' +
  '# CRMdig Correspondence (informative):\n' +
  '#   oa:Annotation        ≈  crmdig:D29_Annotation_Object\n' +
  '#   oa:SpecificResource  ≈  crmdig:D35_Area\n' +
  '#   oa:Annotation (act)  ≈  crmdig:D30_Annotation_Event\n' +
  '#     (D30 is not output separately; creator/time are recorded\n' +
  '#      via prov:wasAttributedTo and prov:generatedAtTime)\n' +
  '#   :DigitalObject       ≈  crmdig:D1_Digital_Object\n' +
  '#   :BibliographicResource  ≈  crm:E73_Information_Object\n' +
  '#   :Person              ≈  crm:E21_Person\n' +
  '#   :Place               ≈  crm:E53_Place\n' +
  '#   :Event               ≈  crm:E5_Event\n' +
  '# ============================================================\n' +

  // ----------------------------------------------------------
  // 1. Annotation Target
  // ----------------------------------------------------------
  '\n# -- 1. Annotation Target --\n' +
  ':AnnotationTarget a rdfs:Class .\n' +
  ':DigitalObject a rdfs:Class ;\n  rdfs:subClassOf :AnnotationTarget .\n' +
  ':Image rdfs:subClassOf :DigitalObject .\n' +
  ':ImageFile rdfs:subClassOf :Image .\n' +
  ':IIIFImage rdfs:subClassOf :Image .\n' +
  ':Video rdfs:subClassOf :DigitalObject .\n' +
  ':YouTube rdfs:subClassOf :Video .\n' +
  ':ThreeDModel rdfs:subClassOf :DigitalObject .\n' +
  ':IIIFResource rdfs:subClassOf :DigitalObject .\n' +
  ':TargetRegion a rdfs:Class ;\n  rdfs:subClassOf :AnnotationTarget .\n' +
  ':ImageRegion rdfs:subClassOf :TargetRegion .\n' +
  ':TemporalSegment rdfs:subClassOf :TargetRegion .\n' +
  ':ModelRegion rdfs:subClassOf :TargetRegion .\n' +

  // ----------------------------------------------------------
  // 2. Linked Resource
  // ----------------------------------------------------------
  '\n# -- 2. Linked Resource --\n' +
  ':LinkedResource a rdfs:Class .\n' +

  // 2.1 Bibliographic Resource
  '\n# -- 2.1 Bibliographic Resource --\n' +
  ':BibliographicResource a rdfs:Class ;\n  rdfs:subClassOf :LinkedResource ;\n  owl:equivalentClass crm:E73_Information_Object .\n' +
  ':PrimarySource rdfs:subClassOf :BibliographicResource .\n' +
  ':ResearchLiterature rdfs:subClassOf :BibliographicResource .\n' +
  ':SurveyReport rdfs:subClassOf :BibliographicResource .\n' +

  // 2.2 Authority Resource
  '\n# -- 2.2 Authority Resource --\n' +
  ':AuthorityResource a rdfs:Class ;\n  rdfs:subClassOf :LinkedResource .\n' +
  ':Person rdfs:subClassOf :AuthorityResource ;\n  owl:equivalentClass crm:E21_Person .\n' +
  ':Place rdfs:subClassOf :AuthorityResource ;\n  owl:equivalentClass crm:E53_Place .\n' +
  ':Event rdfs:subClassOf :AuthorityResource ;\n  owl:equivalentClass crm:E5_Event .\n' +
  ':Object rdfs:subClassOf :AuthorityResource .\n' +
  ':Period rdfs:subClassOf :AuthorityResource .\n' +
  ':Region rdfs:subClassOf :AuthorityResource .\n' +
  ':Culture rdfs:subClassOf :AuthorityResource .\n' +
  ':Language rdfs:subClassOf :AuthorityResource .\n' +
  ':Script rdfs:subClassOf :AuthorityResource .\n' +
  ':Concept rdfs:subClassOf :AuthorityResource .\n' +
  // 典拠データソース種別
  ':AuthorityData a crm:E55_Type .\n' +
  ':WikidataAuthority a crm:E55_Type ;\n  rdfs:subClassOf :AuthorityData .\n' +
  ':GeonamesAuthority a crm:E55_Type ;\n  rdfs:subClassOf :AuthorityData .\n' +

  // 2.3 Media Resource
  '\n# -- 2.3 Media Resource --\n' +
  ':MediaResource a rdfs:Class ;\n  rdfs:subClassOf :LinkedResource .\n' +
  ':MediaImage rdfs:subClassOf :MediaResource .\n' +
  ':MediaImageFile rdfs:subClassOf :MediaImage .\n' +
  ':MediaIIIFImage rdfs:subClassOf :MediaImage .\n' +
  ':MediaVideo rdfs:subClassOf :MediaResource .\n' +
  ':MediaYouTube rdfs:subClassOf :MediaVideo .\n' +
  ':MediaThreeDModel rdfs:subClassOf :MediaResource .\n' +

  // ----------------------------------------------------------
  // 3. Relation Hierarchy — top level
  //    Aligned with public/ontology/relation-hierarchy.json
  // ----------------------------------------------------------
  '\n# -- 3. Relation Hierarchy (top level) --\n' +
  ':Relation a rdf:Property .\n' +
  ':DirectRelation rdfs:subPropertyOf :Relation ;\n  rdfs:comment "対象そのものに関する直接的証拠。" .\n' +
  ':ConceptualRelation rdfs:subPropertyOf :Relation ;\n  rdfs:comment "対象理解のための文脈的・解釈的関係。" .\n' +

  // ----------------------------------------------------------
  // 3.1 Direct Relation — Bibliographic
  // ----------------------------------------------------------
  '\n# -- 3.1 Bibliographic Direct Relation --\n' +
  ':BibliographicDirectRelation rdfs:subPropertyOf :DirectRelation .\n' +
  ':mentions a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf schema:mentions ;\n  rdfs:comment "文献中で対象に言及している / 対象中に典拠エンティティへの言及が存在する。" .\n' +
  ':describes a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象について一定の詳細さをもって説明している。" .\n' +
  ':reports a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf crm:P70_documents ;\n  rdfs:comment "対象の発見・調査・出土等を一次的に報告する。" .\n' +
  ':analyzes a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象を研究主題として分析する。" .\n' +
  ':catalogues a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf crm:P70_documents ;\n  rdfs:comment "対象を目録化・一覧化する。" .\n' +
  ':illustrates a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "文献: 対象の画像・図版・拓本等を掲載する / メディア: 対象を図示する資料。" .\n' +
  ':transcribes a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf bibo:transcriptOf ;\n  rdfs:comment "対象に含まれる文字情報の翻刻を提供する。" .\n' +
  ':translates a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicDirectRelation ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf crm:P73_has_translation ;\n  rdfs:comment "対象に含まれる文字情報の翻訳を提供する。" .\n' +

  // ----------------------------------------------------------
  // 3.2 Direct Relation — Authority
  // ----------------------------------------------------------
  '\n# -- 3.2 Authority Direct Relation --\n' +
  ':AuthorityDirectRelation rdfs:subPropertyOf :DirectRelation .\n' +
  ':identifies a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityDirectRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :AuthorityResource ;\n  rdfs:subPropertyOf owl:sameAs ;\n  rdfs:comment "対象と典拠エンティティが実質的に同一である。" .\n' +
  ':depicts a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityDirectRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf crm:P62_depicts ;\n  rdfs:comment "対象が典拠エンティティを視覚的に表象している / メディアが対象を表象している。" .\n' +

  // ----------------------------------------------------------
  // 3.3 Direct Relation — Media
  // ----------------------------------------------------------
  '\n# -- 3.3 Media Direct Relation --\n' +
  ':MediaDirectRelation rdfs:subPropertyOf :DirectRelation .\n' +
  ':depicts_part a rdf:Property ;\n  rdfs:subPropertyOf :depicts ;\n  rdfs:subPropertyOf :MediaDirectRelation ;\n  rdfs:domain :MediaResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "メディアが対象の一部分のみを表象している。" .\n' +
  ':documents a rdf:Property ;\n  rdfs:subPropertyOf :MediaDirectRelation ;\n  rdfs:domain :MediaResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象を記録するために作成されたメディア。" .\n' +
  ':measures a rdf:Property ;\n  rdfs:subPropertyOf :MediaDirectRelation ;\n  rdfs:domain :MediaResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象の計測結果を表すメディア。" .\n' +
  ':reproduces a rdf:Property ;\n  rdfs:subPropertyOf :MediaDirectRelation ;\n  rdfs:domain :MediaResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象の複製・転写・写しを提供する。" .\n' +

  // ----------------------------------------------------------
  // 3.4 Conceptual Relation — Bibliographic
  // ----------------------------------------------------------
  '\n# -- 3.4 Bibliographic Conceptual Relation --\n' +
  ':BibliographicConceptualRelation rdfs:subPropertyOf :ConceptualRelation .\n' +
  ':contextualizes a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicConceptualRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:subPropertyOf dcterms:relation ;\n  rdfs:comment "対象理解のための背景情報・文脈情報を提供する（書誌・メディア共通）。" .\n' +
  ':concept_contextualization a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解に関わる概念的背景を提供する。" .\n' +
  ':period_contextualization a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解に関わる時代的背景を提供する。" .\n' +
  ':region_contextualization a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解に関わる地理的・地域的背景を提供する。" .\n' +
  ':person_contextualization a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解に関わる人物・集団についての背景情報を提供する。" .\n' +
  ':compares_with a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicConceptualRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象との比較資料を提供する（書誌・メディア共通）。" .\n' +
  ':provides_typology a rdf:Property ;\n  rdfs:subPropertyOf :BibliographicConceptualRelation ;\n  rdfs:domain :LinkedResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解に必要な類型学的・分類学的基盤を提供する（書誌・メディア共通）。" .\n' +
  ':illustrates_typology a rdf:Property ;\n  rdfs:subPropertyOf :provides_typology ;\n  rdfs:domain :MediaResource ;\n  rdfs:range :AnnotationTarget ;\n  rdfs:comment "対象理解のための類型学的・分類学的基盤を提供するメディア。" .\n' +

  // ----------------------------------------------------------
  // 3.5 Conceptual Relation — Authority
  // ----------------------------------------------------------
  '\n# -- 3.5 Authority Conceptual Relation --\n' +
  ':AuthorityConceptualRelation rdfs:subPropertyOf :ConceptualRelation .\n' +
  ':associated_with a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :AuthorityResource ;\n  rdfs:comment "対象が人物・地域・時代・文化・概念などの典拠エンティティと概念的に関連する。" .\n' +
  ':classified_as a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Concept ;\n  rdfs:subPropertyOf crm:P2_has_type ;\n  rdfs:comment "対象を既存の分類体系上のカテゴリへ位置付ける。" .\n' +
  ':has_type a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Concept ;\n  rdfs:subPropertyOf crm:P2_has_type ;\n  rdfs:comment "対象の種別・形態・タイプを示す。" .\n' +
  ':written_in_language a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Language ;\n  rdfs:subPropertyOf crm:P72_has_language ;\n  rdfs:comment "対象に使用されている言語を示す。" .\n' +
  ':uses_script a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Script ;\n  rdfs:comment "対象に使用されている文字体系を示す。" .\n' +
  ':created_by a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Person ;\n  rdfs:subPropertyOf dc:creator ;\n  rdfs:comment "対象の制作者・作者・建立者・発願者などを示す。" .\n' +
  ':discovered_by a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Person ;\n  rdfs:comment "対象の発見者・発掘者・調査主体を示す。" .\n' +
  ':discovered_at a rdf:Property ;\n  rdfs:subPropertyOf :AuthorityConceptualRelation ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Place ;\n  rdfs:subPropertyOf crm:P7_took_place_at ;\n  rdfs:comment "対象の発見場所・出土地を示す。" .\n' +

  // ----------------------------------------------------------
  // 3.6 Project-local Tag（key:value 形式の軽量分類）
  //
  //   :classified_as との違い:
  //     :classified_as は Wikidata URI に裏付けられた統制語彙への位置付け。
  //     :has_tag は URI を持たず、プロジェクト内でのみ通用する分類。
  //     key（分類軸）を :TagScheme、value を :Tag として E55_Type 階層で表現する。
  // ----------------------------------------------------------
  '\n# -- 3.6 Project-local Tag --\n' +
  ':TagScheme a rdfs:Class ;\n  rdfs:subClassOf crm:E55_Type ;\n  rdfs:comment "タグの分類軸（key）。プロジェクト内で自動蓄積される非統制の語彙体系。" .\n' +
  ':Tag a rdfs:Class ;\n  rdfs:subClassOf crm:E55_Type ;\n  rdfs:comment "タグの値（value）。所属する分類軸を crm:P127_has_broader_term で示す。" .\n' +
  ':has_tag a rdf:Property ;\n  rdfs:domain oa:Annotation ;\n  rdfs:range :Tag ;\n  rdfs:subPropertyOf crm:P2_has_type ;\n  rdfs:comment "アノテーションにプロジェクト内のタグ（key:value）を付与する。統制語彙ではないため、典拠を伴う分類には :classified_as を用いる。" .\n' +
  LOCATOR_VOCAB +

  // ----------------------------------------------------------
  // 4. Deprecated relation properties (backward-compat only)
  //    現行 UI は :depicts / :mentions / :associated_with に集約済み。
  //    以下は旧データの読み取り互換のためのみ保持する。
  // ----------------------------------------------------------
  '\n# -- 4. Deprecated relation properties (read-only backward-compat) --\n' +
  ':depicts_object a rdf:Property ;\n  rdfs:subPropertyOf :depicts ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Object ;\n  rdfs:subPropertyOf crm:P62_depicts ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :depicts." .\n' +
  ':depicts_person a rdf:Property ;\n  rdfs:subPropertyOf :depicts ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Person ;\n  rdfs:subPropertyOf crm:P62_depicts ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :depicts." .\n' +
  ':depicts_place a rdf:Property ;\n  rdfs:subPropertyOf :depicts ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Place ;\n  rdfs:subPropertyOf crm:P62_depicts ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :depicts." .\n' +
  ':depicts_event a rdf:Property ;\n  rdfs:subPropertyOf :depicts ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Event ;\n  rdfs:subPropertyOf crm:P62_depicts ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :depicts." .\n' +
  ':mentions_person a rdf:Property ;\n  rdfs:subPropertyOf :mentions ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Person ;\n  rdfs:subPropertyOf schema:mentions ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :mentions." .\n' +
  ':mentions_place a rdf:Property ;\n  rdfs:subPropertyOf :mentions ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Place ;\n  rdfs:subPropertyOf schema:mentions ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :mentions." .\n' +
  ':mentions_event a rdf:Property ;\n  rdfs:subPropertyOf :mentions ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Event ;\n  rdfs:subPropertyOf schema:mentions ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :mentions." .\n' +
  ':associated_with_period a rdf:Property ;\n  rdfs:subPropertyOf :associated_with ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Period ;\n  rdfs:subPropertyOf crm:P4_has_time-span ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :associated_with." .\n' +
  ':associated_with_region a rdf:Property ;\n  rdfs:subPropertyOf :associated_with ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Region ;\n  rdfs:subPropertyOf crm:P7_took_place_at ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :associated_with." .\n' +
  ':associated_with_person a rdf:Property ;\n  rdfs:subPropertyOf :associated_with ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Person ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :associated_with." .\n' +
  ':associated_with_culture a rdf:Property ;\n  rdfs:subPropertyOf :associated_with ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Culture ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :associated_with." .\n' +
  ':related_to_concept a rdf:Property ;\n  rdfs:subPropertyOf :associated_with ;\n  rdfs:domain :AnnotationTarget ;\n  rdfs:range :Concept ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :associated_with." .\n' +
  ':discusses_related_concept a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :contextualizes or :concept_contextualization." .\n' +
  ':relevant_to_period a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :period_contextualization." .\n' +
  ':relevant_to_region a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :region_contextualization." .\n' +
  ':relevant_to_person a rdf:Property ;\n  rdfs:subPropertyOf :contextualizes ;\n  rdfs:domain :BibliographicResource ;\n  rdfs:range :AnnotationTarget ;\n  owl:deprecated true ;\n  rdfs:comment "Deprecated; use :person_contextualization." .\n' +

  // ----------------------------------------------------------
  // 5. Annotation inter-relations (Scholarly Discourse)
  // ----------------------------------------------------------
  '\n# -- 5. Annotation inter-relations --\n' +
  ':AnnotationRelation a rdf:Property ;\n  rdfs:domain oa:Annotation ;\n  rdfs:range oa:Annotation ;\n  rdfs:subPropertyOf oa:motivatedBy .\n' +
  ':supports rdfs:subPropertyOf :AnnotationRelation .\n' +
  ':challenges rdfs:subPropertyOf :AnnotationRelation .\n' +
  ':supplements rdfs:subPropertyOf :AnnotationRelation .\n' +

  // ----------------------------------------------------------
  // 6. Research Project
  // ----------------------------------------------------------
  '\n# -- 6. Research Project --\n' +
  ':ResearchProject a rdfs:Class ;\n  rdfs:subClassOf prov:Agent ;\n  rdfs:comment "A collaborative unit that owns and edits annotations." .\n' +
  ':fromProject a rdf:Property ;\n  rdfs:domain oa:Annotation ;\n  rdfs:range :ResearchProject ;\n  rdfs:subPropertyOf prov:wasAttributedTo ;\n  rdfs:comment "The research project under which the annotation was authored." .\n' +
  ':visibility a rdf:Property ;\n  rdfs:domain :ResearchProject ;\n  rdfs:range xsd:string .\n';

export function buildVocabularyTurtle(): string {
  return PREFIXES + VOCAB_DEFINITIONS;
}

export function buildTurtle(
  manifestId: string,
  annotations: NewAnnotation[],
  objectMetadata: ObjectMetadata | null,
  projects: Project[] = [],
  /** regionId → regions のドキュメント。あれば領域の selector はこちらを使う（アノテーション内の複製より新しい） */
  regionsMap?: Map<string, Record<string, unknown>>,
): string {
  const manifestBase = manifestId.split('/').slice(0, -1).join('/');
  const annoBase = `${manifestBase}/annotation`;
  const mediaBase = `${manifestBase}/media`;
  const tagBase = `${manifestBase}/tag`;

  let ttl = PREFIXES;

  // タグは複数アノテーションから共有されるため、同一 key/value の
  // :Tag / :TagScheme 定義が重複出力されないよう既出を記録する。
  const emittedTagSchemes = new Set<string>();
  const emittedTags = new Set<string>();

  // 書誌ノード（文献そのもの）は、プロジェクト内で同じ文献なら 1 つにまとめる。
  // URI は urn:project:{pid}:bibliography:{documentId}。紐づけ（E13・該当箇所・関係）は紐づけごとのまま。
  // 文献の事項は同じ文献の紐づけ全体から、項目ごとに最後に登録・編集された値を採って最後に 1 回だけ出力する。
  // プロジェクトのない旧データは、従来どおり紐づけごとのノード（{manifest}/bibliography/{id}）。
  const bibDocs = new Map<string, { roleType: { value: string; at: number } | null; fields: Partial<Record<BibDocField, { value: string; at: number }>> }>();
  const bibDocUri = (item: BibliographyItem, pid: string | undefined, legacyPath: string): string =>
    bibliographyDocumentUri(item, pid, manifestBase, legacyPath);
  const addBibDoc = (uri: string, item: BibliographyItem) => {
    const at = item.updatedAt ?? item.addedAt ?? 0;
    const d = bibDocs.get(uri) ?? { roleType: null, fields: {} };
    BIB_DOC_FIELDS.forEach((f) => {
      const v = item[f];
      if (v === undefined || v === null || String(v).trim() === '') return;
      const cur = d.fields[f];
      if (!cur || at >= cur.at) d.fields[f] = { value: String(v), at };
    });
    if (item.roleType && (!d.roleType || at >= d.roleType.at)) d.roleType = { value: item.roleType, at };
    bibDocs.set(uri, d);
  };

  // ----- Research Project リソース（メンバー一覧は除外、createdBy のみ参照） -----
  projects.forEach((p) => {
    ttl += `\n<urn:project:${p.id}> a :ResearchProject ;\n`;
    const ps: string[] = [];
    ps.push(`  rdfs:label "${escapeLiteral(p.name)}"`);
    ps.push(`  schema:name "${escapeLiteral(p.name)}"`);
    if (p.description) ps.push(`  schema:description "${escapeLiteral(p.description)}"`);
    ps.push(`  :visibility "${escapeLiteral(p.visibility)}"`);
    if (p.createdAt) {
      ps.push(`  prov:generatedAtTime "${new Date(p.createdAt).toISOString()}"^^xsd:dateTime`);
      ps.push(`  dcterms:created "${new Date(p.createdAt).toISOString()}"^^xsd:dateTime`);
    }
    if (p.createdBy) ps.push(`  prov:wasAttributedTo <urn:uid:${p.createdBy}>`);
    ps.forEach((line, i) => { ttl += line + (i < ps.length - 1 ? ' ;\n' : ' .\n'); });
  });

  if (objectMetadata) {
    ttl += `\n<${manifestId}> a :Manifest ;\n`;
    const manifestProps: string[] = [];

    (objectMetadata.wikidata ?? []).forEach((item) => {
      const props = buildAuthorityConnections(item, `<${item.uri}>`);
      props.forEach((p) => manifestProps.push(p));
    });
    // media・bibliography は各リソース側を主語にするため manifestProps には追加しない
    if (objectMetadata.location) {
      manifestProps.push(`  geo:lat "${escapeLiteral(String(objectMetadata.location.lat))}"`);
      manifestProps.push(`  geo:long "${escapeLiteral(String(objectMetadata.location.lng))}"`);
    }

    if (manifestProps.length > 0) {
      manifestProps.forEach((p, i) => {
        ttl += p + (i < manifestProps.length - 1 ? ' ;\n' : ' .\n');
      });
    } else {
      ttl += '.\n';
    }

    // Wikidata entities (object level)
    (objectMetadata.wikidata ?? []).forEach((item: WikidataItem) => {
      const authorityType = item.type === 'geonames' ? ':GeonamesAuthority' : ':WikidataAuthority';
      const ps: string[] = [];
      ps.push(`  crm:P2_has_type ${authorityType}`);
      if (item.entityType) ps.push(`  a ${item.entityType}`);
      ps.push(`  rdfs:label "${escapeLiteral(item.label)}"`);
      if (item.lat && item.lng) {
        ps.push(`  geo:lat "${escapeLiteral(String(item.lat))}"`);
        ps.push(`  geo:long "${escapeLiteral(String(item.lng))}"`);
      }
      if (item.thumbnail) ps.push(`  foaf:depiction <${item.thumbnail}>`);
      if (item.wikipedia) ps.push(`  rdfs:seeAlso <${item.wikipedia}>`);
      ttl += `\n<${item.uri}>\n`;
      ps.forEach((p, i) => { ttl += p + (i < ps.length - 1 ? ' ;\n' : ' .\n'); });
    });

    const eventBase = `${manifestBase}/event`;
    const objCreator = objectMetadata.lastUpdatedBy;
    const objCreatedAt = objectMetadata.updatedAt;
    const objectAnnotations = objectMetadata.objectAnnotations ?? [];

    // オブジェクトレベルアノテーション（リソース紐づけの文脈。E13 の P17 が指す先）
    objectAnnotations.forEach((oa) => {
      const ps: string[] = [`  oa:hasTarget <${manifestId}>`];
      if (oa.creator) ps.push(`  prov:wasAttributedTo <urn:uid:${oa.creator}>`);
      if (oa.createdAt) ps.push(`  prov:generatedAtTime "${new Date(oa.createdAt).toISOString()}"^^xsd:dateTime`);
      if (oa.researchProjectId) ps.push(`  :fromProject <urn:project:${oa.researchProjectId}>`);
      ttl += `\n<${annoBase}/${oa.id}> a oa:Annotation ;\n`;
      ps.forEach((line, i) => { ttl += line + (i < ps.length - 1 ? ' ;\n' : ' .\n'); });
    });

    // オブジェクト単位のリソースは複数のオブジェクトアノテーションからマージされている。
    // 元のアノテーションが分かれば、その作成者・日時をフォールバックにし、E13 を P17 でそこへつなぐ。
    const objCtx = (item: object): E13Context => {
      const sourceId = (item as { sourceAnnotationId?: string }).sourceAnnotationId;
      const src = objectAnnotations.find((a) => a.id === sourceId);
      if (!src) return { by: objCreator, at: objCreatedAt, eventBase };
      return {
        by: src.creator ?? objCreator,
        at: src.createdAt ?? objCreatedAt,
        eventBase: `${annoBase}/${src.id}/event`,
        contextUri: `${annoBase}/${src.id}`,
      };
    };

    // Object authority の付与来歴
    (objectMetadata.wikidata ?? []).forEach((item) => {
      ttl += buildE13ForAuthority(item, manifestId, objCtx(item));
    });

    // Object media（メディアが主語）
    (objectMetadata.media ?? []).forEach((item: MediaItem) => {
      const mediaUri = `${mediaBase}/object-${item.id}`;
      ttl += `\n<${mediaUri}> a ${mediaClass(item.type)} ;\n`;
      ttl += buildMediaConnections(item, `<${manifestId}>`);
      ttl += `  schema:description "${escapeLiteral(item.caption)}"`;
      if (item.type === 'iiif' && item.manifestUrl) {
        ttl += ` ;\n  :iiifManifest <${item.manifestUrl}>`;
        if (item.canvasId) ttl += ` ;\n  :iiifCanvas <${item.canvasId}>`;
      }
      if (item.type === 'sketchfab' && item.manifestUrl) {
        ttl += ` ;\n  :sketchfabUrl <${item.manifestUrl}>`;
        if (item.canvasId) ttl += ` ;\n  :sketchfabModelId "${escapeLiteral(item.canvasId)}"`;
      }
      ttl += ' .\n';
      ttl += buildE13ForMedia(item, manifestId, mediaUri, objCtx(item));
    });

    // Object bibliography（文書が主語）
    (objectMetadata.bibliography ?? []).forEach((item: BibliographyItem) => {
      const sourceId = (item as { sourceAnnotationId?: string }).sourceAnnotationId;
      const pid = objectAnnotations.find((a) => a.id === sourceId)?.researchProjectId;
      const bibUri = bibDocUri(item, pid, `object-${item.id}`);
      addBibDoc(bibUri, item);
      ttl += buildBibConnectionStatement(bibUri, item, manifestId);
      ttl += buildE13ForBib(item, manifestId, bibUri, objCtx(item));
    });
  }

  // Annotations
  annotations
    .filter((ann) => ann.target_manifest === manifestId)
    .forEach((ann) => {
      const markdown: string = typeof ann.data?.body?.value === 'string' ? ann.data.body.value : '';
      const html = renderMarkdown(markdown, {
        bibliography: ann.bibliography,
        wikidata: ann.wikidata,
        media: ann.media,
      });

      ttl += `\n<${annoBase}/${ann.id}> a oa:Annotation ;\n`;
      const ps: string[] = [];
      ps.push(`  rdfs:label "${escapeLiteral(ann.data?.body?.label ?? '')}"`);
      ps.push(`  schema:description "${escapeLiteral(html)}"`);

      // 本文中の Linked Resource 参照を CiTO で表現
      const refs = extractResourceRefs(markdown);
      const annBibIds = new Set((ann.bibliography ?? []).map((b) => b.id));
      const annAuthIds = new Set((ann.wikidata ?? []).map((w) => (w as unknown as { id?: string }).id).filter((v): v is string => !!v));
      const annAuthUris = new Set((ann.wikidata ?? []).map((w) => w.uri));
      refs.bibIds
        .filter((id) => annBibIds.has(id))
        .forEach((id) => {
          const b = (ann.bibliography ?? []).find((x) => x.id === id)!;
          ps.push(`  cito:cites <${bibDocUri(b, ann.researchProjectId, id)}>`);
        });
      refs.authIds
        .filter((id) => annAuthIds.has(id) || annAuthUris.has(id))
        .forEach((id) => {
          // id が URI そのままなら直接使用、そうでなければ wikidata 配列から uri を引く
          const w = (ann.wikidata ?? []).find((x) =>
            (x as unknown as { id?: string }).id === id || x.uri === id
          );
          const target = w?.uri || id;
          ps.push(`  cito:discusses <${target}>`);
        });

      // regionId があれば oa:SpecificResource を経由、なければ従来通り直接参照。
      // 書誌・典拠・メディアの直接トリプルと E13 もこの対象を指す（アノテーション自体ではない）。
      const regionId = (ann as unknown as Record<string, unknown>).regionId as string | undefined;
      const targetUri = regionId
        ? `${annoBase}/region/${regionId}`
        : (ann.target_canvas || ann.target_manifest);
      ps.push(`  oa:hasTarget <${targetUri}>`);
      if (ann.creator) ps.push(`  prov:wasAttributedTo <urn:uid:${ann.creator}>`);
      if (ann.createdAt) {
        const iso = new Date(ann.createdAt).toISOString();
        ps.push(`  prov:generatedAtTime "${iso}"^^xsd:dateTime`);
      }
      // どの研究プロジェクト発の言明か（移行過渡期データには欠落あり）
      if (ann.researchProjectId) {
        ps.push(`  :fromProject <urn:project:${ann.researchProjectId}>`);
      }
      // 書誌・典拠・メディアの直接トリプルはアノテーションではなく対象（targetUri）に付けるため、
      // annotation triple には追加しない。アノテーションとの結び付きは E13 の P17 で表す。

      if (ps.length > 0) {
        ps.forEach((p, i) => { ttl += p + (i < ps.length - 1 ? ' ;\n' : ' .\n'); });
      } else {
        ttl += '.\n';
      }

      // oa:SpecificResource（領域ノード）の出力
      if (regionId) {
        const regionUri = `${annoBase}/region/${regionId}`;
        const source = ann.target_canvas ? `<${ann.target_canvas}>` : `<${ann.target_manifest}>`;
        const sel = (ann as unknown as Record<string, unknown>).data as { target?: { selector?: Record<string, unknown> } } | undefined;
        const regionSelector = regionsMap?.get(regionId)?.selector as Record<string, unknown> | undefined;
        const selector = regionSelector ?? sel?.target?.selector;
        ttl += `\n<${regionUri}> a oa:SpecificResource, :TargetRegion ;\n`;
        ttl += `  oa:hasSource ${source} ;\n`;
        if (selector) {
          const selectorUri = `${regionUri}/selector`;
          ttl += `  oa:hasSelector <${selectorUri}> .\n`;
          ttl += `\n<${selectorUri}> a oa:FragmentSelector ;\n`;
          ttl += `  rdf:value "${escapeLiteral(JSON.stringify(selector))}" .\n`;
        } else {
          ttl += `  oa:hasSource ${source} .\n`;
        }
      }

      const annEventBase = `${annoBase}/${ann.id}/event`;
      const annCtx: E13Context = {
        by: ann.creator,
        at: ann.createdAt,
        eventBase: annEventBase,
        contextUri: `${annoBase}/${ann.id}`,
      };

      // Annotation authority（対象が主語）
      const authConns = (ann.wikidata as WikidataItem[] ?? []).flatMap((item) =>
        buildAuthorityConnections(item, `<${item.uri}>`)
      );
      if (authConns.length > 0) {
        ttl += `\n<${targetUri}>\n`;
        authConns.forEach((p, i) => { ttl += p + (i < authConns.length - 1 ? ' ;\n' : ' .\n'); });
      }

      // Annotation media（メディアが主語）
      (ann.media as MediaItem[] ?? []).forEach((item) => {
        const mediaUri = `${mediaBase}/${item.id}`;
        ttl += `\n<${mediaUri}> a ${mediaClass(item.type)} ;\n`;
        ttl += buildMediaConnections(item, `<${targetUri}>`);
        ttl += `  schema:description "${escapeLiteral(item.caption)}"`;
        if (item.type === 'iiif' && item.manifestUrl) {
          ttl += ` ;\n  :iiifManifest <${item.manifestUrl}>`;
          if (item.canvasId) ttl += ` ;\n  :iiifCanvas <${item.canvasId}>`;
        }
        if (item.type === 'sketchfab' && item.manifestUrl) {
          ttl += ` ;\n  :sketchfabUrl <${item.manifestUrl}>`;
          if (item.canvasId) ttl += ` ;\n  :sketchfabModelId "${escapeLiteral(item.canvasId)}"`;
        }
        ttl += ' .\n';
        ttl += buildE13ForMedia(item, targetUri, mediaUri, annCtx);
      });

      // Annotation Wikidata entity descriptions
      (ann.wikidata as WikidataItem[] ?? []).forEach((item) => {
        const authorityType = item.type === 'geonames' ? ':GeonamesAuthority' : ':WikidataAuthority';
        const ps: string[] = [];
        ps.push(`  crm:P2_has_type ${authorityType}`);
        if (item.entityType) ps.push(`  a ${item.entityType}`);
        ps.push(`  rdfs:label "${escapeLiteral(item.label)}"`);
        if (item.lat && item.lng) {
          ps.push(`  geo:lat "${escapeLiteral(String(item.lat))}"`);
          ps.push(`  geo:long "${escapeLiteral(String(item.lng))}"`);
        }
        if (item.thumbnail) ps.push(`  foaf:depiction <${item.thumbnail}>`);
        if (item.wikipedia) ps.push(`  rdfs:seeAlso <${item.wikipedia}>`);
        ttl += `\n<${item.uri}>\n`;
        ps.forEach((p, i) => { ttl += p + (i < ps.length - 1 ? ' ;\n' : ' .\n'); });
        ttl += buildE13ForAuthority(item, targetUri, annCtx);
      });

      // Annotation bibliography（文書が主語）
      (ann.bibliography as BibliographyItem[] ?? []).forEach((item) => {
        const bibUri = bibDocUri(item, ann.researchProjectId, item.id);
        addBibDoc(bibUri, item);
        ttl += buildBibConnectionStatement(bibUri, item, targetUri);
        ttl += buildE13ForBib(item, targetUri, bibUri, annCtx);
      });

      // タグ（key:value の軽量分類）
      (ann.tags ?? []).forEach((item, idx) => {
        const schemeUri = `${tagBase}/${encodeURIComponent(item.key)}`;
        const tagUri = `${schemeUri}/${encodeURIComponent(item.value)}`;

        // 分類軸（key）— 初出時のみ定義
        if (!emittedTagSchemes.has(schemeUri)) {
          emittedTagSchemes.add(schemeUri);
          ttl += `\n<${schemeUri}> a :TagScheme ;\n`;
          ttl += `  rdfs:label "${escapeLiteral(item.key)}" .\n`;
        }
        // タグ値（value）— 初出時のみ定義
        if (!emittedTags.has(tagUri)) {
          emittedTags.add(tagUri);
          ttl += `\n<${tagUri}> a :Tag ;\n`;
          ttl += `  crm:P127_has_broader_term <${schemeUri}> ;\n`;
          ttl += `  rdfs:label "${escapeLiteral(item.value)}" .\n`;
        }

        ttl += `\n<${annoBase}/${ann.id}> :has_tag <${tagUri}> .\n`;
        ttl += buildE13ForTag(item, `${annoBase}/${ann.id}`, tagUri, ann.creator, ann.createdAt, annEventBase, idx);
      });

      // アノテーション間関係（:supports / :challenges / :supplements）
      const relatedAnnotations = (ann as unknown as Record<string, unknown>).relatedAnnotations as
        Array<{ annotationId: string; relation: string; comment?: string; createdBy?: string; createdAt?: number }> | undefined;
      (relatedAnnotations ?? []).forEach((rel) => {
        ttl += `\n<${annoBase}/${ann.id}> :${rel.relation} <${annoBase}/${rel.annotationId}>`;
        if (rel.comment || rel.createdBy || rel.createdAt) {
          // コメント・付与者・日時がある場合はリフィケーション or P3_has_note で補足
          ttl += ' .\n';
          if (rel.comment || rel.createdBy || rel.createdAt) {
            const stmtUri = `${annoBase}/${ann.id}/relation/${rel.annotationId}`;
            ttl += `\n<${stmtUri}> a rdf:Statement ;\n`;
            ttl += `  rdf:subject <${annoBase}/${ann.id}> ;\n`;
            ttl += `  rdf:predicate :${rel.relation} ;\n`;
            ttl += `  rdf:object <${annoBase}/${rel.annotationId}>`;
            if (rel.createdBy) ttl += ` ;\n  crm:P14_carried_out_by <urn:uid:${rel.createdBy}>`;
            if (rel.createdAt) ttl += ` ;\n  crm:P4_has_time-span <${stmtUri}/time-span>`;
            if (rel.comment) ttl += ` ;\n  crm:P3_has_note "${escapeLiteral(rel.comment)}"`;
            ttl += ' .\n';
            if (rel.createdAt) ttl += buildTimeSpan(stmtUri, rel.createdAt);
          }
        } else {
          ttl += ' .\n';
        }
      });
    });

  // 書誌ノード（文献そのもの）を 1 つずつ出力
  bibDocs.forEach((d, uri) => {
    const merged: Partial<BibliographyItem> = {};
    BIB_DOC_FIELDS.forEach((f) => { const v = d.fields[f]?.value; if (v !== undefined) (merged as Record<string, string>)[f] = v; });
    const lines = buildBibProps(merged as BibliographyItem);
    ttl += `\n<${uri}> a crm:E31_Document, ${d.roleType?.value ?? ':PrimarySource'}` +
      (lines.length > 0 ? ' ;\n' + lines.join(' ;\n') : '') + ' .\n';
  });

  return ttl;
}

// 付与時点を crm:E52_Time-Span ノードとして出力する（P4 の値域は E52 で、リテラルは置けない）。
// 付与は一時点なので、開始の最早（P82a）と終了の最遅（P82b）に同じ時刻を入れる。
// URI は {付与行為の URI}/time-span。
function buildTimeSpan(ownerUri: string, at: number): string {
  const iso = new Date(at).toISOString();
  let ttl = `\n<${ownerUri}/time-span> a crm:E52_Time-Span ;\n`;
  ttl += `  crm:P82a_begin_of_the_begin "${iso}"^^xsd:dateTime ;\n`;
  ttl += `  crm:P82b_end_of_the_end "${iso}"^^xsd:dateTime .\n`;
  return ttl;
}

// Turtle リテラルの最低限のエスケープ（バックスラッシュ・ダブルクォート・改行）
function escapeLiteral(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r\n|\r|\n/g, ' ');
}

function mediaClass(type: string): string {
  if (type === 'img') return 'schema:ImageObject';
  if (type === 'video') return 'schema:VideoObject';
  if (type === 'sketchfab') return 'schema:3DModel';
  return ':IIIFManifest';
}

// 文献の事項（書誌ノードに付く。紐づけごとに違う該当箇所・関係・コメントは含めない）
const BIB_DOC_FIELDS = [
  'author', 'title', 'year', 'containerTitle', 'volume', 'issue', 'pages', 'publisher', 'doi', 'page', 'pdf',
] as const;
type BibDocField = (typeof BIB_DOC_FIELDS)[number];

// 文献 → 対象の直接トリプル（紐づけごと）。旧データでも P67 で必ず 1 行以上ある
function buildBibConnectionStatement(bibUri: string, item: BibliographyItem, targetUri: string): string {
  return `\n<${bibUri}>\n` + buildBibConnections(item, `<${targetUri}>`).join(' ;\n') + ' .\n';
}

function buildBibProps(item: BibliographyItem): string[] {
  const ps: string[] = [];
  if (item.author) ps.push(`  dc:creator "${escapeLiteral(item.author)}"`);
  if (item.title) ps.push(`  dc:title "${escapeLiteral(item.title)}"`);
  if (item.year) ps.push(`  dc:date "${escapeLiteral(String(item.year))}"`);
  if (item.containerTitle) ps.push(`  dcterms:isPartOf "${escapeLiteral(item.containerTitle)}"`);
  if (item.volume) ps.push(`  bibo:volume "${escapeLiteral(String(item.volume))}"`);
  if (item.issue) ps.push(`  bibo:issue "${escapeLiteral(String(item.issue))}"`);
  if (item.pages) ps.push(`  bibo:pages "${escapeLiteral(String(item.pages))}"`);
  if (item.publisher) ps.push(`  dc:publisher "${escapeLiteral(item.publisher)}"`);
  if (item.doi) ps.push(`  bibo:doi "${escapeLiteral(item.doi)}"`);
  if (item.page) ps.push(`  schema:url <${item.page}>`);
  if (item.pdf) ps.push(`  schema:contentUrl <${item.pdf}>`);
  return ps;
}

// relationTypes を接続プロパティの行として返す（後方互換: 未設定時は crm:P67_refers_to）
function buildBibConnections(item: BibliographyItem, target: string): string[] {
  const types = item.relationTypes;
  if (!types || types.length === 0) {
    return [`  crm:P67_refers_to ${target}`];
  }
  return types.map((t) => `  ${t} ${target}`);
}

// authority relationTypes を接続プロパティの文字列配列として返す（後方互換: 未設定時は crm:P67_refers_to）
function buildAuthorityConnections(item: WikidataItem, target: string): string[] {
  const types = item.relationTypes;
  if (!types || types.length === 0) {
    return [`  crm:P67_refers_to ${target}`];
  }
  return types.map((t) => `  ${t} ${target}`);
}

// media relationTypes を接続プロパティとして出力
// 後方互換: relationTypes 未設定時は crm:P67_refers_to で接続
function buildMediaConnections(item: MediaItem, target: string): string {
  const types = item.relationTypes;
  if (!types || types.length === 0) {
    // 後方互換: 旧データは crm:P67_refers_to で接続
    return `  crm:P67_refers_to ${target} ;\n`;
  }
  return types.map((t) => `  ${t} ${target} ;\n`).join('');
}

// ------------------------------------------------------------------
// E13 Attribute Assignment
// 書誌・典拠・メディアの各接続に対して crm:E13 ノードを生成する。
// 既存データでは addedBy/addedAt が書誌等に存在しないため、
// アノテーションの creator/createdAt を暫定的に適用する。
//
// 向き: E13 は「P140 を主語、P141 を目的語とするトリプルを、P177 の型で付与した」と読み、
// 直接トリプルと主語・目的語を一致させる。資料側の端は常にアノテーションの対象
// （oa:hasTarget の先 = 領域、なければキャンバス／マニフェスト。オブジェクト単位ならマニフェスト）で、
// アノテーション自体ではない。
//   書誌・メディア: <リソース> prop <対象>  → P140 = リソース、P141 = 対象
//   典拠          : <対象> prop <リソース>  → P140 = 対象、P141 = リソース
//   タグ          : <アノテーション> :has_tag <タグ>（タグはアノテーションの分類なので例外）
//
// どのアノテーションの中で紐づけたかは crm:P17_was_motivated_by <アノテーション> で記す。
// アノテーション（D29、持続的なもの）と付与行為（E13、出来事）は CRM 上で別物なので、同一ノードにはしない。
//
// 書誌の接続は、資料–文献接続の上位モデル（SLC）の接続言明としても記述する
// （inscription_ref/ontology/slc_core.ttl・slc_chao_profile.ttl）:
//   slc:assignedTo（⊑ P140）= 書誌（参照する側）、slc:assigned（⊑ P141）= 資料（参照される側）、
//   slc:relation（⊑ P177）、slc:carriedOutBy（⊑ P14、slc:HumanAgent）、slc:assertedAt、
//   slc:mode slc:FromReferenced（資料を起点に文献を結ぶ作業）。
// ------------------------------------------------------------------

// relationTypes 未設定の旧データは直接トリプルが crm:P67_refers_to になるので、E13 もその型で出す
// （E13 がないとどのアノテーションで紐づけたか（P17）が失われるため）
function relationTypesOrDefault(types: string[] | undefined): string[] {
  return types && types.length > 0 ? types : ['crm:P67_refers_to'];
}

interface E13Context {
  /** リソースに addedBy がないときの付与者（アノテーションの作成者） */
  by?: string;
  /** リソースに addedAt がないときの付与日時（アノテーションの作成日時） */
  at?: number;
  /** 付与行為 URI の基底 */
  eventBase: string;
  /** 紐づけが行われたアノテーションの URI（P17 の値）。不明なら省略 */
  contextUri?: string;
}

// E13 の共通部分（付与者・時間・文脈・コメント）を出力し、文を閉じて E52 ノードを付ける
function e13Tail(eventUri: string, by: string | undefined, at: number | undefined, contextUri: string | undefined, comment: string | undefined): string {
  let ttl = '';
  if (by) ttl += ` ;\n  crm:P14_carried_out_by <urn:uid:${by}>`;
  if (at) ttl += ` ;\n  crm:P4_has_time-span <${eventUri}/time-span>`;
  if (contextUri) ttl += ` ;\n  crm:P17_was_motivated_by <${contextUri}>`;
  if (comment) ttl += ` ;\n  crm:P3_has_note "${escapeLiteral(comment)}"`;
  ttl += ' .\n';
  if (at) ttl += buildTimeSpan(eventUri, at);
  return ttl;
}

function buildE13ForBib(
  item: BibliographyItem,
  targetUri: string,
  resourceUri: string,
  ctx: E13Context
): string {
  const types = relationTypesOrDefault(item.relationTypes);
  // リソース自身の addedBy/addedAt を優先、なければアノテーションの値にフォールバック
  const by = item.addedBy ?? ctx.by;
  const at = item.addedAt ?? ctx.at;
  // 参照箇所ノード（紐づけごと。関係の種類ごとに分かれた E13 から共通に指す）
  const locators = (item.locators ?? []).filter((l) => l.value);
  const locatorUris = locators.map((_, k) => `${ctx.eventBase}/bib-${item.id}/locator-${k}`);
  const locatorNodes = locators.map((l, k) => {
    const typeUri = LOCATOR_TYPES.find((t) => t.id === l.type)?.uri ?? ':OtherLocator';
    return `\n<${locatorUris[k]}> a :Locator ;\n  :locatorType ${typeUri} ;\n  rdf:value "${escapeLiteral(l.value)}" ;\n  :order ${k} .\n`;
  }).join('');
  return types.map((prop, i) => {
    const eventUri = `${ctx.eventBase}/bib-${item.id}-${i}`;
    let ttl = `\n<${eventUri}> a crm:E13_Attribute_Assignment, slc:LinkAssertion ;\n`;
    ttl += `  crm:P140_assigned_attribute_to <${resourceUri}> ;\n`;
    ttl += `  crm:P141_assigned <${targetUri}> ;\n`;
    ttl += `  crm:P177_assigned_property_of_type ${prop} ;\n`;
    ttl += `  slc:assignedTo <${resourceUri}> ;\n`;
    ttl += `  slc:assigned <${targetUri}> ;\n`;
    ttl += `  slc:relation ${prop} ;\n`;
    ttl += '  slc:mode slc:FromReferenced';
    if (by) ttl += ` ;\n  slc:carriedOutBy <urn:uid:${by}>`;
    if (at) ttl += ` ;\n  slc:assertedAt "${new Date(at).toISOString()}"^^xsd:dateTime`;
    // この紐づけで参照する箇所。文献の掲載範囲 bibo:pages（書誌ノード側）とは別で、
    // 同じ文献でもアノテーションごとに違うので付与行為の側に付ける
    if (locatorUris.length > 0) ttl += ` ;\n  :hasLocator ${locatorUris.map((u) => `<${u}>`).join(', ')}`;
    return ttl + e13Tail(eventUri, by, at, ctx.contextUri, item.addedComment);
  }).join('') + locatorNodes + (by ? `<urn:uid:${by}> a slc:HumanAgent .\n` : '');
}

function buildE13ForAuthority(
  item: WikidataItem,
  targetUri: string,
  ctx: E13Context
): string {
  const types = relationTypesOrDefault(item.relationTypes);
  const by = item.addedBy ?? ctx.by;
  const at = item.addedAt ?? ctx.at;
  return types.map((prop, i) => {
    const eventUri = `${ctx.eventBase}/auth-${encodeURIComponent(item.uri.split('/').pop() ?? item.uri)}-${i}`;
    let ttl = `\n<${eventUri}> a crm:E13_Attribute_Assignment ;\n`;
    ttl += `  crm:P140_assigned_attribute_to <${targetUri}> ;\n`;
    ttl += `  crm:P141_assigned <${item.uri}> ;\n`;
    ttl += `  crm:P177_assigned_property_of_type ${prop}`;
    return ttl + e13Tail(eventUri, by, at, ctx.contextUri, item.addedComment);
  }).join('');
}

function buildE13ForMedia(
  item: MediaItem,
  targetUri: string,
  resourceUri: string,
  ctx: E13Context
): string {
  const types = relationTypesOrDefault(item.relationTypes);
  const by = item.addedBy ?? ctx.by;
  const at = item.addedAt ?? ctx.at;
  return types.map((prop, i) => {
    const eventUri = `${ctx.eventBase}/media-${item.id}-${i}`;
    let ttl = `\n<${eventUri}> a crm:E13_Attribute_Assignment ;\n`;
    ttl += `  crm:P140_assigned_attribute_to <${resourceUri}> ;\n`;
    ttl += `  crm:P141_assigned <${targetUri}> ;\n`;
    ttl += `  crm:P177_assigned_property_of_type ${prop}`;
    return ttl + e13Tail(eventUri, by, at, ctx.contextUri, item.addedComment);
  }).join('');
}

/**
 * タグ付与の来歴。
 * 他リソースと異なり relationTypes を持たず、プロパティは常に :has_tag。
 * 同一アノテーション内にタグは複数付くため、配列上の位置でイベント URI を一意化する。
 */
function buildE13ForTag(
  item: TagItem,
  annotationUri: string,
  tagUri: string,
  fallbackCreator: string | undefined,
  fallbackCreatedAt: number | undefined,
  eventBase: string,
  index: number
): string {
  const by = item.addedBy ?? fallbackCreator;
  const at = item.addedAt ?? fallbackCreatedAt;
  const eventUri = `${eventBase}/tag-${index}`;
  let ttl = `\n<${eventUri}> a crm:E13_Attribute_Assignment ;\n`;
  ttl += `  crm:P140_assigned_attribute_to <${annotationUri}> ;\n`;
  ttl += `  crm:P141_assigned <${tagUri}> ;\n`;
  ttl += '  crm:P177_assigned_property_of_type :has_tag';
  if (by) ttl += ` ;\n  crm:P14_carried_out_by <urn:uid:${by}>`;
  if (at) ttl += ` ;\n  crm:P4_has_time-span <${eventUri}/time-span>`;
  if (item.addedComment) ttl += ` ;\n  crm:P3_has_note "${escapeLiteral(item.addedComment)}"`;
  ttl += ' .\n';
  if (at) ttl += buildTimeSpan(eventUri, at);
  return ttl;
}
