/**
 * 書誌の紐づけで参照する箇所（Locator）。
 * 種類の定義は public/ontology/locator-types.json（UI・RDF 共通の語彙ファイル）。
 */
import locatorVocabulary from '../../public/ontology/locator-types.json';
import type { LocatorItem } from '@/types/main';

export interface LocatorTypeDef {
  id: string;
  /** CHAO 語彙での URI（:PageLocator など。crm:E55_Type の下位 :LocatorType の個体） */
  uri: string;
  label: string;
  labelEn: string;
  /** 表示時に値の前に付ける略記（p. / 図 / No. など） */
  prefix: string;
  description: string;
  /** 入力欄の例（placeholder） */
  example: string;
  /** 対応する BIBO のプロパティ（rdfs:seeAlso。domain が bibo:Document なので subPropertyOf にはしない） */
  seeAlso: string[];
}

export const LOCATOR_TYPES: LocatorTypeDef[] = locatorVocabulary.locatorTypes;

const byId = new Map(LOCATOR_TYPES.map((t) => [t.id, t]));
export const getLocatorType = (id: string): LocatorTypeDef | undefined => byId.get(id);

/** 1 件を表示用に整形（例: page 93-95 → "p. 93-95"、figure 4 → "図 4"） */
export function formatLocator(loc: LocatorItem): string {
  const prefix = getLocatorType(loc.type)?.prefix || '';
  return prefix ? `${prefix} ${loc.value}` : loc.value;
}

/** 並び順どおりに "; " でつなぐ（例: "p. 93-95; 図 4; 註 12"） */
export function formatLocators(locs: LocatorItem[] | undefined): string {
  return (locs ?? []).filter((l) => l.value.trim()).map(formatLocator).join('; ');
}

/** 保存前の整形: 前後の空白を落とし、値が空の行は捨てる */
export function normalizeLocators(locs: LocatorItem[] | undefined): LocatorItem[] {
  return (locs ?? [])
    .map((l) => ({ type: l.type, value: l.value.trim() }))
    .filter((l) => l.value);
}
