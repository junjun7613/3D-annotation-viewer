# CLAUDE.md — プロジェクト記録

IIIF Semantic Editor — 文化遺産資料（2D画像・3Dモデル）に対する構造化アノテーションシステム。

- **フレームワーク**: Next.js (App Router) / **データストア**: Firestore
- **対象**: IIIF Presentation API 3.0 マニフェスト（2D・3D）
- **出力**: RDF/Turtle、IIIF マニフェスト

---

## アーキテクチャ

### Firestore コレクション

| コレクション | 内容 |
|---|---|
| `test` | アノテーション（部分領域・オブジェクト全体） |
| `regions` | 領域ノード（座標情報のみ・プロジェクト横断の公開資産） |
| `manifest_metadata` | オブジェクトメタデータ（location・thumbnail・label・TEI） |
| `projects` + `projects/{pid}/members` | プロジェクト・メンバー |
| `projects/{pid}/tagVocabulary` | タグ語彙（key ごとの値リスト・サジェスト用） |

### アノテーション構造

```
Object（Manifest）
  ├─ ObjectAnnotation（isObjectLevel: true, test コレクション）
  │    ├─ bibliography / wikidata / media
  └─ Region（regions コレクション）← 座標のみ
       ├─ Annotation A（test コレクション）
       │    ├─ bibliography / wikidata / media
       │    └─ relatedAnnotations: [{relation: 'supports'|'challenges'|'supplements'}]
       └─ Annotation B
```

各アノテーション: `researchProjectId` で `projects/{pid}` に所属。

### 主要ディレクトリ

```
src/
  types/main.ts                    # 型定義
  utils/rdf.ts / converter.ts / markdown.ts  # RDF / IIIF / Markdown 出力
  app/
    atoms/                         # Jotai atoms（infoPanel, currentProject など）
    hooks/                         # useCurrentProject, useObjectMetadata, useIIIFThumbnails 等
    components/                    # ProjectSwitcher, RegionAnnotationList, dialogs/ 等
    editor/{2d,3d,textual}/page.tsx
    projects/[pid]/page.tsx        # プロジェクト個別画面
    viewer/mirador/page.tsx        # Mirador 4.3.0 ビューア（?manifest=...、自サイト API には ID トークン付与）
    api/                           # IIIF / RDF 出力、プロジェクト招待
  lib/services/                    # objectMetadata, objectAnnotation, projects
scripts/                           # マイグレーション群（docs/migrations.md 参照）
public/ontology/relation-hierarchy.json  # 関係性プロパティ階層
```

---

## データモデル（CHAO v0.1）

定義: `public/ontology/relation-hierarchy.json`（`vocabulary.ttl` としてダウンロード可能）。

### Linked Resource の3分類

- **書誌（BibliographicResource）**: Primary / Secondary / Report
- **典拠（AuthorityResource）**: Person / Place / Event / Object / Period / Region / Culture / Language / Script / Concept
- **メディア（MediaResource）**: Image（File・IIIF）/ Video（YouTube）/ 3D Model

### Relation Hierarchy

- **Direct**: `mentions`, `depicts`, `illustrates` 系（書誌/典拠/メディアで個別語彙あり）
- **Conceptual**: `contextualizes`（+4サブ）, `compares_with`, `provides_typology`, `associated_with`, `classified_as` 等

詳細は `relation-hierarchy.json` を直接参照。

### E13 Attribute Assignment

各リソース紐づけは独立した付与行為として記録：`addedBy` / `addedAt` / `addedComment`。RDF では `crm:E13_Attribute_Assignment` として記述。

- **資料側の端はアノテーションの対象**（`oa:hasTarget` の先 = 領域 `oa:SpecificResource`、領域がなければキャンバス／マニフェスト。オブジェクト単位はマニフェスト）。アノテーション自体ではない。直接トリプルと E13 の主語・目的語は一致させる：
  - 書誌・メディア: `<リソース> prop <対象>`（P140 = リソース、P141 = 対象）
  - 典拠: `<対象> prop <典拠>`（P140 = 対象、P141 = 典拠）
  - タグのみ例外: `<アノテーション> :has_tag <タグ>`（アノテーションの分類のため）
- **どのアノテーションの中で紐づけたか**は `crm:P17_was_motivated_by <アノテーション>` で記す。アノテーション（D29、持続的なもの）と付与行為（E13、出来事）は CRM 上排他なので同一ノードにはしない
- `relationTypes` 未設定の旧データも P177 = `crm:P67_refers_to` で E13 を出力する（P17 を失わないため）
- オブジェクト単位のリソースは RDF API で複数のオブジェクトアノテーションからマージされる。各リソースに `sourceAnnotationId` を付け、`ObjectMetadata.objectAnnotations` から最小限の `oa:Annotation` ノードを出力して P17 の先とする

書誌の項目のうち、文献そのものの事項（`containerTitle` / `volume` / `issue` / `pages`＝掲載ページ範囲 / `publisher` / `doi`）は書誌ノードに、**この紐づけで参照する箇所** `locators`（`{type, value}` の順序つき配列。例: 頁 93-95・図 4・註 12）は E13 に付く（同じ文献でもアノテーションごとに違うため）。RDF では `<E13> :hasLocator <…/bib-{id}/locator-{k}>`、各ノードは `:Locator`（`:locatorType`・`rdf:value`・`:order`）。種類（頁・図・図版・表・註・番号・行・章節・巻・その他）は [public/ontology/locator-types.json](public/ontology/locator-types.json) が UI・RDF 共通の定義で、`:LocatorType`（`crm:E55_Type` 下位）の個体として出力。`bibo:locator` 系は domain が `bibo:Document` なので使わず、`rdfs:seeAlso` で対応を示すのみ。`page` はページ番号ではなく Web ページの URL。書誌ダイアログでは、プロジェクト内で登録済みの書誌（`test` の `bibliography` を DOI、なければ著者・タイトル・年で名寄せ。`src/lib/services/bibliographyLibrary.ts`）を検索して選ぶと、文献の情報だけを自動入力する（該当箇所・関係・コメントは入れない）。編集しても `addedBy` / `addedAt`（最初に紐づけた人・日時）は変えず、`updatedBy` / `updatedAt` に記録する（`src/utils/bibliography.ts`）。

**同じ文献は 1 つの書誌ノード**: 各書誌項目は紐づけの `id` とは別に文献の `documentId` を持ち、RDF の書誌ノード URI は `urn:project:{pid}:bibliography:{documentId}`（IIIF の seeAlso の `id` も同じ。`bibliographyDocumentUri`）。登録済みの書誌から選ぶとその `documentId` を引き継ぎ、選ばずに入力しても名寄せキーが一致すれば同じ値にする（「別の文献として登録」で外せる）。`documentId` のない旧データは名寄せキーのハッシュ（`k…`、`documentIdOf`）を使うので、マイグレーションなしで新旧がまとまる。書誌ノードの事項は同じ文献の紐づけ全体から項目ごとに最新の値を採って 1 回だけ出力し、直接トリプル・E13・該当箇所は紐づけごと。範囲はプロジェクト単位（プロジェクトをまたぐ同一性は表さない）。`researchProjectId` のない旧データは従来どおり紐づけごとの `{manifest}/bibliography/{id}`。

書誌の E13 は、資料–文献接続の上位モデル（SLC、`inscription_ref/ontology/slc_core.ttl`）の `slc:LinkAssertion` としても出力する。P140 / `slc:assignedTo` = 書誌、P141 / `slc:assigned` = 対象。`slc:mode slc:FromReferenced`、`slc:carriedOutBy`（`slc:HumanAgent`）、`slc:assertedAt` を併記。

### アノテーション間関係

同一領域ノードのアノテーション間：`supports` / `challenges` / `supplements`（`oa:motivatedBy` の下位）。`rdf:Statement` リフィケーションで付与者・日時・コメントを記述。

### タグ（key:value）

`身分:武士` 形式の軽量分類。典拠（Wikidata URI による統制語彙）と違い URI を持たず、プロジェクト内で語彙を自動蓄積（`projects/{pid}/tagVocabulary`）。付与先はアノテーション（`test`）のみ。RDF では `:has_tag` + `:TagScheme` / `:Tag`（`crm:E55_Type` 下位）。IIIF では `purpose: "tagging"` の TextualBody（`value` に値、`label` に分類軸）。

詳細: [docs/tags.md](docs/tags.md)

---

## UI フロー

### 2D / 3D エディタ

- 矩形・ポリゴン・ダブルクリック → 領域ノード作成 → アノテーション入力
- マーカークリック → 領域アノテーション一覧 → 選択 → 詳細
- マーカー以外クリック → オブジェクトレベルアノテーション一覧 → 選択 → 詳細
- 領域が重なっている位置のクリックは、その位置の全領域を `RegionPanelContent.overlapping` に入れ、領域一覧の上部で切り替えられる（2D は点の内外判定、3D はレイの当たりのうち見えている表面付近のもの）
- 2D ビューアは左下のスライダーで表示を任意の角度に回転できる（OpenSeadragon の viewport 回転、`TwoDCanvas` の `rotation`）。表示だけの変換で、領域の座標は常に画像の座標で記録する（画面↔画像の変換は回転込みの `pointFromPixel` / `pixelFromPoint`）。矩形は回転中も画像の軸に沿った矩形として作られ、4 隅の多角形として描く。比較表示の B 側も同じ角度に合わせる
- 3D マニフェストに 3D モデルを持つキャンバスが複数あれば、ビューア下部で切り替えられる（`ThreeCanvas` の `canvasIndex`）。シーンは使い回してモデルだけ読み直し、マーカーは表示中キャンバスの領域（`target_canvas` 一致）のみ。新規領域・アノテーションは表示中キャンバスに付く
- ビューア左のアノテーション一覧（`AnnotationListDialog`）で選ぶと、詳細を開き、該当領域へ移動する（2D・3D ともキャンバスを切り替えたうえで、2D はズーム、3D は領域の保存視点 `camPos` へカメラ移動）。共通処理は `src/lib/services/regionAnnotations.ts`

### 3D ポリゴンの表示（表面への密着）

頂点間を平面で張るとモデルの凹凸に隠れるため、表示用ジオメトリは `buildDrapedPolygonGeometry`（`src/utils/drapePolygon.ts`）で生成する：近似平面上で `ShapeUtils.triangulateShape`（凹多角形対応）→ 細分 → 各点を平面法線方向のモデル表面高さへ移動（三角形を平面に投影して求めるのでレイキャスト・BVH 不要）→ `SURFACE_LIFT` だけ浮かせる。マテリアルは `polygonOffset` + `depthWrite: false`。

- **表示専用**。保存する `PolygonZSelector` はクリックした頂点のまま（`polygonArea` に表示用ジオメトリを入れないこと）
- 元の頂点は `mesh.userData.vertices` に保持し、モデル読み込みが領域より遅れた場合は `onLoaded` で張り直す
- 調整: `TARGET_SEGMENTS`（分割の細かさ）/ `SURFACE_LIFT`（浮かせ幅）

### アノテーション詳細パネル

Object / Region どちらも**同一の 4 タブ構成**：

- **Resources**（メディア）/ **Linked Data**（典拠）/ **References**（書誌）/ **Location**（地理座標）

種別はクリック導線で確定済みのため、詳細パネル側にメタタブはない。編集ハンドラは `doc(db, 'test', infoPanelContent.id)` を直接更新するので Object / Region どちらの ID でも動作する。

### Textual エディタ

TEI XML と領域ノードのリンク管理。**現在は導線を非表示**（`src/lib/features.ts` の `FEATURES.textualEditor`。ページは URL で開ける）。詳細: [docs/textual-editor.md](docs/textual-editor.md)

---

## サービス層

- **objectAnnotationService**（`src/lib/services/objectMetadata.ts`）: `test` コレクションの `isObjectLevel: true` を管理。`getOrCreateObjectAnnotation(manifestUrl, userId, researchProjectId)` で自動作成
- **objectMetadataService**（同ファイル）: `manifest_metadata` コレクション（location / thumbnail / label / TEI のみ）
- **projectService / projectMemberService**（`src/lib/services/projects.ts`）: プロジェクト CRUD + 権限ヘルパ（`canEdit` / `canView` / `canManageProject`）

---

## IIIF 出力仕様

- 領域ノード → `oa:SpecificResource`（固有 URI、`target.id = .../region/{regionId}`）
- 同一 regionId を共有するアノテーションも、各々が独立に valid な `SpecificResource`（`id` + `source` + `selector` を完全展開）として出力。既存 IIIF ビューア互換のため selector を冗長に複製し、領域 URI による集約は RDF 側に委ねる
- セレクタ:
  - 3D 点 → `PointSelector` / 3D ポリゴン → `PolygonZSelector`（WKT）
  - 2D 矩形 → `FragmentSelector`（xywh=percent）/ 2D ポリゴン → `SvgSelector`
- Linked Resource 詳細は IIIF に含めず RDF に委ねる（共通 URI で相互参照）
- 例外：タグは `purpose: "tagging"` の TextualBody として出力（URI を持たない短い文字列で、外部ビューアでもそのまま意味を持つため）。タグを持つアノテーションのみ `motivation` が配列になる
- タイトルは Annotation の `label`（言語マップ）に加え、body 先頭に `text/plain` の TextualBody として出力（Mirador は body の `value` しか一覧に表示しないため）。本文 body の `value` には複製しない

---

## RDF 出力仕様

- `oa:Annotation` ≈ `crmdig:D29_Annotation_Object`
- `oa:SpecificResource` ≈ `crmdig:D35_Area`
- `prov:wasAttributedTo` + `prov:generatedAtTime` でアノテーション作成情報
- D30 Annotation Event は不採用（prov-O で代替）
- E13 Attribute Assignment でリソース紐づけの来歴（`P17_was_motivated_by` で紐づけたアノテーションを指す）
- 書誌・典拠・メディアの直接トリプルはアノテーションではなく対象（領域／キャンバス／マニフェスト）に付く
- 本文 Markdown から `cito:cites` / `cito:discusses` を自動抽出（CiTO）

---

## Description（本文）の Markdown 化

annotation 本文は CommonMark + GFM の Markdown 文字列。`[label](#bib/<id>)` / `[label](#auth/<id>)` / `![caption](#media/<id>)` で同一アノテーションの紐づきリソースを参照できる。

詳細（エディタ・レンダラ・サムネ解決・スタイル）: [docs/description-markdown.md](docs/description-markdown.md)

---

## 研究プロジェクト所有モデル

アノテーションの所有・編集権限は**プロジェクト単位**（`projects/{pid}` + `members/{uid}` サブコレクション、ロール `owner` / `editor` / `viewer`）。

- URL: `/editor/{2d,3d,textual}?manifest=...&pid=xxx`
- pid は `useCurrentProject` フック経由で URL クエリから取得 + Jotai atom にキャッシュ
- 領域マーカーはプロジェクト横断で表示、領域クリック時のアノテ一覧は現プロジェクトのみ
- pid なし / 編集権限なしは読み取り専用モード（バナー表示 + 新規作成抑制）
- 編集権限（共同編集）: 自プロジェクトのアノテーションは、そのプロジェクトの editor 以上なら作成者でなくても編集できる（viewer・他プロジェクトは不可）。`researchProjectId` / `creator` はルールで不変。`researchProjectId` のない旧データは作成者のみ
- 領域の位置・形の編集: 領域ノードの作成者のみ（プロジェクトの owner も不可）。変えられるのは `selector`（と `updatedAt`）だけで、種類（点／ポリゴン／矩形）は不変。領域一覧の「位置・形を編集」から、2D は枠・頂点のドラッグ（頂点の追加・削除も可）、3D は点の置き直しとポリゴン頂点のドラッグ（モデル表面に沿う）。`updateRegionSelector`（`src/lib/services/regions.ts`）。座標の正は `regions` で、アノテーションに複製された `data.target.selector` は作成時点のまま（IIIF・RDF 出力とも `regions` を参照）。領域一覧には作成者・作成日・作成時のプロジェクトを出す。作成者名は作成時のプロジェクトのメンバー情報の `displayName` から引き（`CreatorName` コンポーネント・`fetchMemberDisplayName`。アノテーションの作成者も同じく所属プロジェクトから引いて表示）、そのプロジェクトのメンバーでなければ uid の先頭だけ（`regions` は誰でも読めるので名前は書き込まない）
- 削除権限: アノテーションは作成者か、その `researchProjectId` のプロジェクトの owner。領域ノードは作成者か、領域の `researchProjectId`（作成時のプロジェクト）の owner。いずれも領域削除はアノテーション・TEI 参照が 0 件のときのみ

Phase 1 / Phase 2 実装の経緯: [docs/projects-migration.md](docs/projects-migration.md)

---

## Firestore セキュリティルール

`firestore.rules`（プロジェクト所有モデル）が本番デプロイ済み（2026-12-19 時点）。旧 creator ベースのルールは `firestore.rules.legacy` にロールバック用として保管。

詳細: [docs/firestore-rules.md](docs/firestore-rules.md)

---

## マイグレーション

スクリプト一覧・実行履歴: [docs/migrations.md](docs/migrations.md)

---

## 未対応・課題

- **Textual エディタのテキスト ↔ 領域リンクが動作しない**（保留中、詳細: [docs/textual-editor.md](docs/textual-editor.md)）
- SearchPanel の `associated_with` 単一化への追従
- `depicts_object/person/place/event` の後方互換処理（旧データのみ）
- `relevant_to_period/region` は型定義に残存（UI 削除済み）

### クリーンアップ候補（動作には影響なし）

メタタブ廃止に伴い lint を通っているが実質未使用：

- Object 専用ダイアログ（`isObjectMediaDialogOpen` 等）と関連 state — 開く導線なし
- Object 専用保存ハンドラ（`saveObjectMedia` 等） — 上記ダイアログ内のみ参照
- `useObjectMetadata` の media/wikidata/bibliography マージロジック — ローカル RDF プレビューが依存
