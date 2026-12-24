'use strict';
/**
 * v4 advertiser verification coverage audit.
 * The manifest must be independently checked against the PDF. This module
 * cannot prove that every advertisement was extracted.
 */
const {validDay, japanDay, resolvePublication, sameSources} = require('./publication');
const FIELDS = ['company_name', 'representative', 'title', 'address', 'phone'];
const SUPPLEMENTAL_FIELDS = ['fax', 'url'];
const ALL_FIELDS = [...FIELDS, ...SUPPLEMENTAL_FIELDS];
// These patterns are a safety net for clearly printed contact labels, not
// a complete extraction of URLs/FAX numbers from artwork or QR codes.
const PHONE_LABEL = /(?:電話(?:番号)?|フリーダイ[ヤア]ル|ﾌﾘｰﾀﾞｲﾔﾙ|ﾌﾘｰﾀﾞｲｱﾙ|(?<![A-Za-zＡ-Ｚａ-ｚ])[TＴ][EＥ][LＬ]|[☎℡])/i;
const PHONE_QUALIFIER = String.raw`(?:[ \t　]*[（(](?:代表|直通|本社|本店|総合案内)[）)])?`;
const FAX_LABEL = /(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)/i;
const URL_LABEL = /(?:https?:\/\/|www\.|ＵＲＬ|\bURL\b)/i;
function observedFields(slot) {
  const text = typeof slot.original_text === 'string' ? slot.original_text : '';
  return [
    ...(phoneValuesIn(text).length || printedPhoneCue(text) ? ['phone'] : []),
    ...(FAX_LABEL.test(text) ? ['fax'] : []),
    ...(detectedAddresses(slot).length ? ['address'] : []),
    ...(URL_LABEL.test(text) ? ['url'] : []),
    ...(['company_name','representative','title'].filter(field=>detectedIdentityValues(slot,field).length>0 || (field==='title' && detectedTitles(slot).length>0)))
  ];
}
function fieldsForSlot(slot, base=FIELDS) {
  return [...new Set([...base, ...observedFields(slot),
    ...(Array.isArray(slot.field_targets) ? slot.field_targets.filter(t=>ALL_FIELDS.includes(t?.field)).map(t=>t.field) : [])])];
}
const TERMINAL = new Set(['verified', 'discrepancy', 'not_found', 'not_applicable']);
const STATES = new Set([...TERMINAL, 'not_started', 'searching', 'blocked', 'insufficient_evidence', 'unverifiable']);
const nonempty = value => typeof value === 'string' && !!value.trim();
function validDate(value) {
  if (!nonempty(value) || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day);
}
function currentDate(checkedAt, reviewedAt) {
  if (!validDate(checkedAt) || !validDate(reviewedAt)) return false;
  const dateOnly=checkedAt.length===10 || reviewedAt.length===10;
  const instant=v=>Date.parse(dateOnly ? japanDay(v) : v);
  const age=instant(reviewedAt)-instant(checkedAt);
  return age>=0 && age<=30*86400000;
}
function currentSource(source, reviewedAt) {
  return validSource(source) && currentDate(source.checked_at,reviewedAt);
}
function validSource(source) {
  if (!nonempty(source?.claim) || !validDate(source.checked_at) ||
      !nonempty(source.url) || !/^https?:\/\/[^/\s]/i.test(source.url) || /\s/.test(source.url)) return false;
  try {
    const url = new URL(source.url);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
// Japanese vertical typography uses kanji digits and a vertical bar for telephone
// separators. Do not guess ambiguous OCR glyphs or strip arbitrary letters.
const jpDigits = '〇○零一二三四五六七八九';
const normalizeLatin = value => value.replace(/[Ａ-Ｚａ-ｚ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0));
const normalizeDigits = value => value.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const digitKanji = value => value.replace(/[〇○零一二三四五六七八九]/g,
  c => String(Math.max(0, jpDigits.indexOf(c) - 2)));
function phoneDigits(value,field='phone') {
  if (!nonempty(value)) return null;
  const label = field === 'fax' ? /^(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)(?:番号)?\s*[：:=]?\s*/i :
    new RegExp('^'+PHONE_LABEL.source+PHONE_QUALIFIER+'\\s*[：:=]?\\s*','i');
  const digits = digitKanji(normalizeDigits(value.trim()))
    .replace(label, '').replace(/番$/, '').trim()
    .replace(/[\s()（）.．‐‑－−―ー─│｜|–—-]/g, '');
  return /^0\d{9,10}$/.test(digits) ? digits : null;
}
// Require an explicitly FAX-labelled number in both the approved transcription
// and the official claim. A voice telephone number in the same ad cannot stand in for FAX.
function labeledPhoneValues(text,field) {
  if (!nonempty(text)) return [];
  const label = field === 'fax' ? FAX_LABEL.source+'(?:番号)?' : PHONE_LABEL.source+PHONE_QUALIFIER;
  const number = '[0-9０-９〇○零一二三四五六七八九()（）.．‐‑－−―ー─│｜|–—-]';
  const matches = text.matchAll(new RegExp(label+'[ \t　：:=\r\n]*('+number+'(?:'+number+'|[ \t　])*)','gi'));
  return [...new Set([...matches].filter(m=>/[ \t　]$/.test(m[1]) ||
    !/^[A-Za-zＡ-Ｚａ-ｚ0-9０-９]/.test(text.slice(m.index+m[0].length))).map(m=>phoneDigits(m[1],field)).filter(Boolean))];
}
const faxValuesIn = text => labeledPhoneValues(text,'fax');
// A clearly formatted phone number on its own line is a candidate, not proof
// of its owner. Never infer numbers from a date, postal code, or FAX label.
const BARE_PHONE_DIGIT = '[0-9０-９〇○零一二三四五六七八九]';
const BARE_PHONE_SEP = '[.．‐‑－−―ー─│｜|–—-]';
const BARE_PHONE = new RegExp('^(?:'+BARE_PHONE_DIGIT+'{2,5}'+BARE_PHONE_SEP+BARE_PHONE_DIGIT+'{1,4}'+BARE_PHONE_SEP+'|[（(]'+BARE_PHONE_DIGIT+'{2,5}[）)]'+BARE_PHONE_DIGIT+'{1,4}'+BARE_PHONE_SEP+'?)'+BARE_PHONE_DIGIT+'{4}(?:番)?$');
function printedPhoneCue(text) {
  if (!nonempty(text)) return false;
  // A malformed printed contact must remain in the audit rather than be
  // declared absent. Do not mistake 電話相談 or HOTEL for a printed number.
  return new RegExp(PHONE_LABEL.source+PHONE_QUALIFIER+'[ \t　：:=.．\r\n]*[（(]?[0-9０-９〇○零一二三四五六七八九]', 'i').test(text);
}
function phoneValuesIn(text) {
  if (!nonempty(text)) return [];
  const labeled=labeledPhoneValues(text,'phone');
  const fax=faxValuesIn(text);
  const bare=text.split(/\r?\n/).map(line=>line.trim()).filter(line=>BARE_PHONE.test(line))
    .map(line=>phoneDigits(line)).filter(n=>n && !fax.includes(n));
  return [...new Set([...labeled,...bare])];
}
function faxValueIn(text,value) {
  const number=phoneDigits(value,'fax');
  return !!number && faxValuesIn(text).includes(number);
}
// Preserve compatibility with manually transcribed unlabeled numbers, but
// never accept a FAX-only number or contradict an explicit telephone label.
function phoneContextMismatch(text,value) {
  const number=phoneDigits(value);
  if (!number) return false;
  const phones=phoneValuesIn(text);
  return !phones.includes(number) && (phones.length>0 || faxValuesIn(text).includes(number));
}
// Only compare clearly delimited local address numbers. Preserve the town,
// building and floor, and never treat a missing town character as formatting.
function addressNumber(value) {
  if (/^\d+$/.test(value)) return value;
  if (/^[〇○零一二三四五六七八九]+$/.test(value)) return digitKanji(value);
  if (!/^(?:[一二三四五六七八九]?千)?(?:[一二三四五六七八九]?百)?(?:[一二三四五六七八九]?十)?[一二三四五六七八九]?$/.test(value)) return null;
  let total=0, pending=0;
  for (const c of value) {
    const unit={千:1000,百:100,十:10}[c];
    if (unit) { total+=(pending || 1)*unit; pending=0; }
    else pending=Number(digitKanji(c));
  }
  return String(total+pending);
}
const PREFECTURES = /^(?:北海道|東京都|大阪府|京都府|青森県|岩手県|宮城県|秋田県|山形県|福島県|茨城県|栃木県|群馬県|埼玉県|千葉県|神奈川県|新潟県|富山県|石川県|福井県|山梨県|長野県|岐阜県|静岡県|愛知県|三重県|滋賀県|兵庫県|奈良県|和歌山県|鳥取県|島根県|岡山県|広島県|山口県|徳島県|香川県|愛媛県|高知県|福岡県|佐賀県|長崎県|熊本県|大分県|宮崎県|鹿児島県|沖縄県)/;
function sameAddressPrefix(a,b) {
  if (a===b) return true;
  const pa=a.match(PREFECTURES), pb=b.match(PREFECTURES);
  if (!!pa===!!pb) return false;
  // Only omit a prefecture if the rest includes a municipality and is exact.
  const x=pa?a.slice(pa[0].length):a, y=pb?b.slice(pb[0].length):b;
  return x===y && /[市区町村]/.test(x);
}
function addressParts(value) {
  const num = '[0-9〇○零一二三四五六七八九十百千]+';
  const sep = '[‐‑－−―ー─│｜|–—-]';
  const suffix = '(.*)$';
  const rules = [
    [new RegExp('^(.*?)('+num+')丁目('+num+')番(?:地)?('+num+')(?:号)?'+suffix), ['丁目','番','号']],
    [new RegExp('^(.*?)('+num+')丁目('+num+')'+sep+'('+num+')'+suffix), ['丁目','','']],
    [new RegExp('^(.*?)('+num+')丁目('+num+')番(?:地|地号)?'+suffix), ['丁目','番']],
    [new RegExp('^(.*?)('+num+')丁目('+num+')'+suffix), ['丁目','']],
    [new RegExp('^(.*?)('+num+')番(?:地)?('+num+')(?:号)?'+suffix), ['番','号']],
    [new RegExp('^(.*?)('+num+')'+sep+'('+num+')'+sep+'('+num+')'+suffix), ['','','']],
    [new RegExp('^(.*?)('+num+')'+sep+'('+num+')'+suffix), ['','']],
    [new RegExp('^(.*?)('+num+')番地'+suffix), ['番']],
    [new RegExp('^(.*?)('+num+')$'), [''], true]
  ];
  for (const [pattern, units, terminal] of rules) {
    const m = value.match(pattern);
    if (!m || !m[1] || /[0-9〇○零一二三四五六七八九十百千]$/.test(m[1])) continue;
    if (terminal && !/[市区町村]/.test(m[1])) continue;
    const numbers = (terminal ? m.slice(2) : m.slice(2,-1)).map(addressNumber);
    if (numbers.some(n=>n===null)) continue;
    const tail = terminal ? '' : m.at(-1).trim();
    if (/^[0-9〇○零一二三四五六七八九十百千‐‑－−―ー─│｜|–—-]/.test(tail)) continue;
    return {prefix:m[1], numbers, units, tail};
  }
  return null;
}
// Do not erase a word separator in Latin names or normalize variant glyphs.
const japaneseSpacing = value=>value.replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〇])[ \t　]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〇])/gu,'');
// Parse a printable website address without altering path/query character case
// or guessing a different host. A bare www URL does not assert a protocol.
function websiteParts(value) {
  if (!nonempty(value)) return null;
  const raw = value.trim().replace(/^(?:URL|ＵＲＬ)[：:]?\s*/i,'');
  if (/\s|[\\<>]/.test(raw)) return null;
  const omittedScheme = /^www\./i.test(raw);
  if (!omittedScheme && !/^https?:\/\//i.test(raw)) return null;
  try {
    const parsed = new URL(omittedScheme ? 'https://' + raw : raw);
    if (!parsed.hostname.includes('.') || parsed.username || parsed.password) return null;
    // URL() normalizes dot-segments; do not silently accept them in a printable URL.
    const tail = raw.replace(/^(?:https?:\/\/)?[^/?#]+/i,'');
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|[?#]|$)/i.test(tail)) return null;
    return {protocol:omittedScheme ? null : parsed.protocol, host:parsed.host,
      path:parsed.pathname, search:parsed.search, hash:parsed.hash};
  } catch { return null; }
}
// Only clear, whitespace-delimited URL strings are recognized here; the
// visual transcription reviewer still has to enumerate every occurrence.
function detectedContactValues(slot,field) {
  if (field==='phone') return phoneValuesIn(slot.original_text);
  if (field==='fax') return faxValuesIn(slot.original_text);
  if (field!=='url' || !nonempty(slot.original_text)) return [];
  return [...new Set([...slot.original_text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'「」『』（）。、，；]+/gi)]
    .map(m=>m[0]).filter(v=>websiteParts(v)))];
}
// Conservative identity candidates from separate printed lines. Never split a
// logo or run prose by guessing; the reviewer must enumerate all entities.
const LEGAL_FORM='(?:株式会社|有限会社|合同会社|合資会社|合名会社|税理士法人|弁護士法人|司法書士法人|行政書士法人|医療法人|学校法人|社会福祉法人|公益社団法人|一般社団法人|公益財団法人|一般財団法人)';
const orgName=new RegExp('^(?:'+LEGAL_FORM+'[^。！？!?,:：、]{1,55}|[^。！？!?,:：、]{1,55}'+LEGAL_FORM+'|[^。！？!?,:：、]{1,55}(?:協同組合(?:連合会)?|共済組合(?:連合会)?|信用基金協会|協会|商工会議所|信用金庫|病院|大学|財団)(?:[ 　]*(?:[^。！？!?,:：、]{1,20}(?:支店|支所|事務所|事業本部)))?)$');
const rolePart='(?:代表取締役(?:[ 　]*(?:会長(?:[ 　]*兼[ 　]*取締役会議長)?|社長(?:[ 　]*執行役員)?|フェロー))?(?:[ 　]*CEO)?|取締役(?:会長|社長)?|代表理事|理事長|副理事長|総支配人|支店長|所長|院長|会長|社長|代表(?:税理士|弁護士|司法書士|行政書士)|公認会計士|税理士|弁護士|司法書士|行政書士)';
const rolePrefix=new RegExp('^'+rolePart);
const roleOnly=new RegExp('^(?:'+rolePart+'[ ・　]*)+$');
const personLine=new RegExp('^((?:'+rolePart+'[ ・　]*)+)([\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}々ヶー][\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}々ヶー 　]{1,25})$','u');
const linesOf=slot=>typeof slot.original_text==='string'?slot.original_text.split(/\r?\n/).map(v=>v.trim()).filter(Boolean):[];
function distinctValues(field,values) {
  const out=[];
  for (const value of values) if (!out.some(v=>compareField(field,v,value)==='verified')) out.push(value);
  return out;
}
function plausiblePerson(name) {
  return typeof name==='string' && name.replace(/[ 　]/g,'').length>=2 && name.length<=25 &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶー 　]+$/u.test(name) &&
    !rolePrefix.test(name) && !orgName.test(name) && !bareAddress(name) &&
    !/^(?:法人|の|が|を|として)/.test(name) &&
    !/(?:募集|紹介|一覧|事務所|法人|求人|就任|挨拶|あいさつ|支店|営業所|事業所|本社)$/.test(name);
}
// An exact two-glyph suffix is a visual transcription candidate, not a
// license to concatenate arbitrary surrounding text. Preserve the raw ink.
function splitTitleSuffix(lines,i) {
  return /^[会社]$/.test(lines[i] || '') && lines[i+1]==='長' ? lines[i]+lines[i+1] : '';
}
function roleAt(lines,i) {
  let role=lines[i], next=i+1;
  if (!roleOnly.test(role)) return null;
  if (/取締役$/.test(role)) {
    const suffix=splitTitleSuffix(lines,next);
    if (suffix) {role+=suffix;next+=2;}
    else if (plausiblePerson(lines[next]) && splitTitleSuffix(lines,next+1)) {
      role+=splitTitleSuffix(lines,next+1);
    }
  }
  return {role,next};
}
function detectedPeople(slot) {
  const out=[],lines=linesOf(slot);
  function add(role,name) {
    if (plausiblePerson(name) && !out.some(x=>compareField('representative',x.name,name)==='verified' && x.role===role)) out.push({name,role});
  }
  for (let i=0;i<lines.length;i++) {
    const line=lines[i];
    if (line.length>100 || orgName.test(line)) continue;
    const title=roleAt(lines,i);
    if (title) {
      add(title.role,lines[title.next]);
      continue;
    }
    const standalone=splitTitleSuffix(lines,i);
    if (standalone && !(i>0 && /取締役$/.test(lines[i-1]))) {
      add(standalone,lines[i+2]);
      continue;
    }
    // "会" and "長氏名" can be separately positioned vertical glyphs.
    if (/^[会社]$/.test(line) && /^長/.test(lines[i+1]||'') && plausiblePerson(lines[i+1].slice(1))) {
      // Do not introduce a second role for a preceding split director title.
      if (!(i>0 && /取締役$/.test(lines[i-1]))) add(line+'長',lines[i+1].slice(1));
      continue;
    }
    const m=line.match(personLine);
    if (m) add(m[1].trim(),m[2].trim());
  }
  return out;
}
// Different role holders can coexist. Only block an explicitly scoped name
// substitution when the source ties that other name to a conflicting role.
// Missing/abbreviated roles alone do not prove a conflict.
function representativeRoleMismatch(slot,field,printed,official,sources) {
  if (field!=='representative' || !nonempty(printed) || !nonempty(official) ||
      compareField('representative',printed,official)==='verified') return false;
  const roleClass=role=>{
    const clean=role.replace(/[ 　・]/g,'');
    return clean.match(/(?:副理事長|副会長|副社長|会長|社長|理事長|代表理事|支店長|総支配人|所長|院長)/g)||[];
  };
  const expected=[...new Set(detectedPeople(slot).filter(p=>
    compareField('representative',p.name,printed)==='verified').flatMap(p=>roleClass(p.role)))];
  if (expected.length!==1) return false;
  const actual=[...new Set((sources||[]).filter(src=>validSource(src)&&src.claim.includes(official.trim()))
    .flatMap(src=>detectedPeople({original_text:src.claim}).filter(p=>
      compareField('representative',p.name,official)==='verified').flatMap(p=>roleClass(p.role))))];
  return actual.length>0 && !actual.includes(expected[0]);
}
function detectedTitles(slot) {
  const lines=linesOf(slot), titles=detectedPeople(slot).map(p=>p.role);
  for (let i=0;i<lines.length;i++) {
    const title=roleAt(lines,i);
    if (title) titles.push(title.role);
    else if (/^[会社]$/.test(lines[i]) && lines[i+1]==='長' &&
      !/取締役$/.test(lines[i-1]||'') && !(plausiblePerson(lines[i-1])&&/取締役$/.test(lines[i-2]||''))) titles.push(lines[i]+'長');
  }
  return distinctValues('title',titles);
}
function detectedIdentityValues(slot,field) {
  if (field==='representative') return distinctValues(field,detectedPeople(slot).map(x=>x.name));
  if (field!=='company_name') return [];
  // Strip only unmistakable separated profile labels and a parenthetical
  // English alias. They are metadata, not part of the Japanese legal name.
  const identityLines=linesOf(slot).map(v=>v
    .replace(/^(?:会社名|商号|法人名|企業名|正式社名|正式商号)[ 　：:]+/u,'')
    .replace(/[ 　]*[（(](?:英語名|英文名|英訳名)?[ 　]*[A-Za-z][A-Za-z0-9 ,.&()\-]*[）)]$/u,''));
  const legal=distinctValues(field,identityLines.filter(v=>orgName.test(v) && !/(?:電話|FAX|〒|住所|所在地|代表取締役|[0-9０-９]{3}|を運営|の皆様|よりお知らせ|について)/i.test(v)));
  if (legal.length) return legal;
  // A provisional display-name heading is still a printed identity to
  // inspect, not a reason to omit the company-name comparison entirely.
  if (nonempty(slot.advertiser) && (slot.flags?.includes('native_display_identity') || displayNameShape(slot.advertiser)))
    return distinctValues(field,linesOf(slot).filter(v=>compareField(field,v,slot.advertiser)==='verified'));
  return [];
}
// Clearly labelled addresses only. Preserve the exact office label and printed
// value, including identical addresses at distinct explicitly named offices.
// An unlabelled location in prose or an event venue is not an office address.
const officeLabel = /^(?:(?:本社|本店|本部|(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９]{0,20})(?:本社|本店|本部|支店|支社|支所|営業所|事業所|事務所|工場|オフィス)))(?:所在地|住所)?$|^(?:住所|所在地)$/u;
// Standalone Japanese locality and house-number lines frequently omit 住所.
// Keep this an extraction candidate: it may be a venue or a different office.
function addressValuePart(value) {
  // Labels and an explicitly marked postal code precede the address itself.
  // Do not strip unmarked digits or alter the original transcription. A
  // printed postal code remains a separate item for the reviewer to check.
  return value.trim().replace(/^(?:住所|所在地)[ \t　：:]+/u,'')
    .replace(/^〒[0-9０-９]{3}[-－‐ー]?[0-9０-９]{4}(?=[ \t　]|[\p{Script=Han}])[ \t　]*/u,'');
}
function bareAddress(line) {
  if (!nonempty(line)) return null;
  const value=addressValuePart(line);
  const locality=/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶー]{1,26}[市区町村郡][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶー]/u;
  return value.length<=120 && locality.test(value) &&
    /[0-9０-９〇○零一二三四五六七八九十百千]+(?:丁目|番|号|区|[‐‑－−―ー─│｜|–—-]|$)/.test(value) &&
    !/[。！？!／/]/.test(value) &&
    !/(?:電話|FAX|ファックス|https?:|会場|開催|入場|受付|申込|募集|アクセス|徒歩|分以内|円|年[度月]|月[0-9０-９一二三四五六七八九十]+日)/i.test(value)
    ? value : null;
}
// An explicit building or room line directly following a street address
// is part of the same address, not a second office. Do not join free prose.
const buildingLine = /^(?=.{2,80}$)(?!.*(?:電話|FAX|https?:|募集|開催|会場|受付|円|[。！？!]|株式会社|有限会社|法人|代表|支店|営業所))(?:(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９〇○零一二三四五六七八九十百千・ー＆&（）() \t　-]*(?:ビル(?:ディング)?|タワー|マンション|ハイツ|棟|ガーデン|コーポ|レジデンス|センター|プラザ|メゾン|パレス|アパート)(?:[\p{Script=Han}\p{Script=Katakana}々ヶーA-Za-zＡ-Ｚａ-ｚ]{0,12})?)(?:[ \t　]*[0-9０-９〇○零一二三四五六七八九十百千]+(?:階|[FＦ]|号室|号))?|[0-9０-９〇○零一二三四五六七八九十百千]+(?:階|[FＦ]|号室))$/u;
const attachedOffice = /^(本社|本店|本部|住所|所在地|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９]{1,20}?(?:本社|本店|本部|支店|支社|支所|営業所|事業所|事務所|工場|オフィス))((?:所在地|住所)?)[ \t　：:]*(.+)$/u;
function detectedAddresses(slot) {
  const lines=linesOf(slot),out=[],consumed=new Set();
  const looksLikeAddress=v=>v.length<=200 && /[都道府県市区町村郡]/.test(v) &&
    /[0-9０-９〇○零一二三四五六七八九十百千]+(?:丁目|番|号|区|[‐‑－−―ー─│｜|–—-]|$)/.test(v) &&
    !/[。！？!]/.test(v) && !/(?:電話|FAX|ファックス|https?:\/\/)/i.test(v);
  function add(label,value) {
    label=label.trim();
    value=addressValuePart(value);
    if (!officeLabel.test(label) || !looksLikeAddress(value)) return;
    const generic=/^(?:住所|所在地)$/.test(label);
    const canonical=l=>l.replace(/(?:所在地|住所)$/,'');
    const matching=out.findIndex(p=>compareField('address',p.value,value)==='verified' &&
      (generic || p.generic || canonical(p.label)===canonical(label)));
    if (matching<0) out.push({label,value,generic});
    else if (out[matching].generic && !generic) out[matching]={label,value,generic};
  }
  function extend(value,index) {
    for(let j=index+1;j<=index+2 && j<lines.length;j++){
      const next=lines[j];
      if (!buildingLine.test(next)) break;
      // Avoid inventing a contiguous string across non-adjacent PDF fragments.
      // A reviewer must still confirm geometric association from the paper.
      value+='\n'+next;
      consumed.add(j);
    }
    return value;
  }
  for (let i=0;i<lines.length;i++) {
    if(consumed.has(i)) continue;
    const line=lines[i];
    const inline=line.match(/^([^ \t　：:]{1,30})[ \t　：:]+(.+)$/);
    if (inline && officeLabel.test(inline[1]) && looksLikeAddress(inline[2])) {
      add(inline[1],extend(inline[2],i));continue;
    }
    if (officeLabel.test(line) && lines[i+1] && looksLikeAddress(lines[i+1])) {
      add(line,extend(lines[i+1],i+1));consumed.add(i+1);continue;
    }
    const attached=line.match(attachedOffice);
    if(attached && bareAddress(attached[3])){
      add(attached[1]+attached[2],extend(attached[3],i));continue;
    }
    const bare=bareAddress(line);
    if (bare && !/^(?:会場|開催場所|集合場所|アクセス|地図)(?:[：:]|$)/.test(lines[i-1]||'')) add('住所',extend(bare,i));
  }
  return out;
}
function missingAddressTargets(slot) {
  const candidates=detectedAddresses(slot);
  if (candidates.length<2) return [];
  const targets=(Array.isArray(slot.field_targets)?slot.field_targets:[]).filter(t=>t?.field==='address');
  const used=new Set();
  return candidates.filter(p=>{
    const i=targets.findIndex((t,i)=>!used.has(i) && compareField('address',t.printed_value,p.value)==='verified' &&
      (p.generic || japaneseSpacing(t.label)===japaneseSpacing(p.label) ||
        japaneseSpacing(t.label)===japaneseSpacing(p.label.replace(/(?:所在地|住所)$/,''))));
    if (i<0) return true;
    used.add(i);return false;
  });
}
function missingTargetValues(slot,field) {
  const values=['company_name','representative'].includes(field)?detectedIdentityValues(slot,field):detectedContactValues(slot,field);
  if (values.length<2) return [];
  const targets=(Array.isArray(slot.field_targets)?slot.field_targets:[]).filter(t=>t?.field===field);
  return values.filter(value=>!targets.some(t=>compareField(field,t.printed_value,value)==='verified'));
}
function missingContactTargets(slot,field) {
  return ['phone','fax','url'].includes(field) && missingTargetValues(slot,field).length>0;
}
function missingIdentityTargets(slot,field) {
  return ['company_name','representative'].includes(field) && missingTargetValues(slot,field).length>0;
}
function missingTitleTargets(slot) {
  const people=detectedPeople(slot);
  if (people.length<2) return [];
  const targets=(Array.isArray(slot.field_targets)?slot.field_targets:[]).filter(t=>t?.field==='title');
  return people.filter(p=>!targets.some(t=>typeof t.label==='string' &&
    compareField('representative',t.label,p.name)==='verified' && compareField('title',t.printed_value,p.role)==='verified'));
}
// Explicit office labels identify the owner of contact details, not merely
// the corporate entity. Do not equate a factory's number with a head office's,
// even at the same street address. Only use locally attached label/value pairs.
const officeNamePattern=String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９]{0,20}?(?:本社|本店|本部|支店|支社|支所|営業所|事業所|事務所|工場|オフィス)`;
const officeNameOnly=new RegExp('^('+officeNamePattern+')(?:所在地|住所)?$','u');
const officePrefix=new RegExp('^('+officeNamePattern+')(?:所在地|住所)?[ \\t　：:]+','u');
function canonicalOffice(value) {
  if (!nonempty(value)) return null;
  const m=value.trim().match(officeNameOnly);
  return m ? japaneseSpacing(normalizeLatin(m[1])) : null;
}
function officeScopes(text,field,value) {
  if (!nonempty(text)||!nonempty(value)||!['address','phone','fax'].includes(field)) return [];
  const scopes=new Set();
  const contains=line=>line.includes(value.trim()) ||
    (field==='phone' && phoneValuesIn(line).includes(phoneDigits(value))) ||
    (field==='fax' && faxValueIn(line,value));
  const lines=linesOf({original_text:text});
  for (let i=0;i<lines.length;i++) {
    const line=lines[i], prefix=line.match(officePrefix);
    if (contains(line) && prefix && canonicalOffice(prefix[1])) scopes.add(canonicalOffice(prefix[1]));
    // A standalone heading immediately above a value or contact label.
    const heading=canonicalOffice(line);
    if (heading && lines[i+1] && (contains(lines[i+1]) ||
        (/^(?:住所|所在地|電話(?:番号)?|代表番号|TEL|ＦＡＸ|FAX)(?:[：:]|$)/i.test(lines[i+1]) &&
         lines[i+2] && contains(lines[i+2])))) scopes.add(heading);
  }
  if (field==='address') for (const p of detectedAddresses({original_text:text})) {
    if (compareField(field,p.value,value)==='verified' && canonicalOffice(p.label)) scopes.add(canonicalOffice(p.label));
  }
  return [...scopes];
}
function officeContextMismatch(slot,field,printed,official,sources,targetLabel) {
  const printedScopes=officeScopes(slot?.original_text,field,printed);
  if (!printedScopes.length) return false;
  const targetOffice=canonicalOffice(targetLabel);
  const expected=targetOffice && printedScopes.includes(targetOffice) ? [targetOffice] : printedScopes;
  if (expected.length!==1 || (targetOffice && !printedScopes.includes(targetOffice))) return true;
  const claims=(sources||[]).filter(s=>validSource(s) && nonempty(official) && s.claim.includes(official.trim()));
  // Unlabeled claims do not establish the correct office. A positively scoped
  // source is needed; a second contradictory label also requires clarification.
  const found=[...new Set(claims.flatMap(s=>officeScopes(s.claim,field,official)))];
  return !found.includes(expected[0]) || found.some(scope=>scope!==expected[0]);
}
// Substring containment alone is not proof of a full printed value. For
// identifiable candidates, require the complete text (allow only established
// formatting equivalence). A different, non-overlapping field is not inferred.
function partialFieldValue(slot,field,value) {
  if (!nonempty(value) || !nonempty(slot.original_text)) return false;
  let candidates;
  if (field==='address') candidates=detectedAddresses(slot).map(p=>p.value);
  else if (field==='title') candidates=detectedTitles(slot);
  else if (['company_name','representative'].includes(field)) candidates=detectedIdentityValues(slot,field);
  else if (field==='url') candidates=detectedContactValues(slot,field);
  else return false;
  // A full visually proposed gapped name is not proof by itself, but a
  // shorter fragment must not be promoted as the complete printed name.
  if (field==='company_name' && (slot.flags?.includes('native_gapped_identity') || slot.flags?.includes('native_display_identity')) &&
      nonempty(slot.advertiser) && compareField(field,slot.advertiser,value)!=='verified' &&
      slot.advertiser.replace(/\s/g,'').includes(value.trim().replace(/\s/g,''))) return true;
  if (candidates.some(v=>compareField(field,v,value)==='verified')) return false;
  const short=value.trim();
  return candidates.some(v=>v.trim()!==short && v.includes(short));
}
// A hotel, office or umbrella group name can be correct even when the
// operating corporation has a different registered name. Verify the same
// kind of identity instead of generating a corporate-name replacement.
function displayNameShape(value) {
  return nonempty(value) && /(?:^ホテル.{2,40}$|.{2,40}ホテル$|.+(?:会計|法律事務所|会計事務所|税理士事務所|司法書士事務所|行政書士事務所|弁護士事務所|会計士事務所|アドバイザリーグループ|経営グループ|会計グループ|税務グループ|法務グループ|コンサルティンググループ)$|^(?:公認会計士|税理士|弁護士|司法書士|行政書士).+事務所$)/u.test(value);
}
function displayIdentityMismatch(slot,field,printed,official) {
  if (field!=='company_name' || !nonempty(printed) || !nonempty(official)) return false;
  const legal=new RegExp(LEGAL_FORM);
  return !legal.test(printed) && legal.test(official) &&
    ((slot.flags?.includes('native_display_identity') && compareField('company_name',slot.advertiser,printed)==='verified') ||
      (displayNameShape(printed) && linesOf(slot).includes(printed.trim())));
}
function unscopedMultiTarget(slot,field,targetId) {
  if (targetId) return false;
  return missingContactTargets(slot,field) || missingIdentityTargets(slot,field) ||
    (field==='title' && missingTitleTargets(slot).length>0) ||
    (field==='address' && missingAddressTargets(slot).length>0) ||
    (field!=='company_name' && detectedIdentityValues(slot,'company_name').length>1);
}
// A building floor with an explicit suffix has an unambiguous numeric value.
function buildingTail(value) {
  return japaneseSpacing(normalizeLatin(value.trim())).replace(/[ \t　]+(?=[0-9〇○零一二三四五六七八九十百千]+(?:階|[FＦ]|号室|号)$)/u,'').replace(/([0-9〇○零一二三四五六七八九十百千]+)[ 　]*(?:階|[FＦ])$/u,
    (all,num)=>{const n=addressNumber(num);return n===null?all:n+'階';})
    .replace(/([0-9〇○零一二三四五六七八九十百千]+)[ 　]*(号室|号)$/u,
      (all,num,unit)=>{const n=addressNumber(num);return n===null?all:n+unit;});
}
function compareField(field, printed, official) {
  if (!nonempty(printed) || !nonempty(official)) return 'unverifiable';
  const a = normalizeDigits(printed.trim()), b = normalizeDigits(official.trim());
  if (field === 'phone' || field === 'fax') {
    const x = phoneDigits(a,field), y = phoneDigits(b,field);
    if (!x || !y) return 'unverifiable';
    return x === y ? 'verified' : 'discrepancy';
  }
  if (field === 'url') {
    const x = websiteParts(printed), y = websiteParts(official);
    if (!x || !y) return 'unverifiable';
    return x.host === y.host && x.path === y.path && x.search === y.search && x.hash === y.hash &&
      (!x.protocol || !y.protocol || x.protocol === y.protocol) ? 'verified' : 'discrepancy';
  }
  if (a === b) return 'verified';
  if (['company_name','representative','title'].includes(field) && japaneseSpacing(a)===japaneseSpacing(b)) return 'verified';
  if (field==='company_name' && japaneseSpacing(normalizeLatin(a))===japaneseSpacing(normalizeLatin(b))) return 'verified';
  if (field === 'address') {
    const foldBuildingLines = v => {
      const lines=v.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      return lines.length>1 && lines.slice(1).every(x=>buildingLine.test(x)) ? lines.join(' ') : v;
    };
    const x = addressParts(foldBuildingLines(a)), y = addressParts(foldBuildingLines(b));
    if (x && y && sameAddressPrefix(x.prefix,y.prefix) && buildingTail(x.tail) === buildingTail(y.tail) &&
        x.numbers.length === y.numbers.length &&
        x.numbers.every((n,i) => n === y.numbers[i] && (!x.units[i] || !y.units[i] || x.units[i] === y.units[i]))) return 'verified';
  }
  return 'discrepancy';
}

function explainComparison(field, printed, official) {
  const status = compareField(field, printed, official);
  let reason;
  if (status === 'unverifiable') reason = field === 'url' ? 'URLの形式や構成を確定できません' :
    '値が不足しているか、電話・FAX番号を国内10〜11桁の数字列に変換できません';
  else if (status === 'discrepancy') reason = '許容した書式差を除いても文字が異なります。異体字や略称は要確認です';
  else if (printed === official) reason = '原稿値と公式値が完全一致しました';
  else reason = field === 'url' ? 'URLのホスト・パス・クエリ・フラグメントが一致しました（省略された方式は判定外）' : (field === 'phone' || field === 'fax') ? '漢数字・全角数字と区切り記号を正規化すると一致しました' :
    field === 'address' ? '町名・建物名・階数を保持し、明確な住所数字・階表記・区切り記号・都道府県の省略を正規化すると一致しました' : '前後の空白・和文内の空白、全角数字（企業名では英字の全半角も）を正規化すると一致しました';
  return {status, reason};
}

// A declared field can have several independent occurrences in a single ad
// (e.g. head office & branch, or two officers). Each receives its own key.
// Declaration is supplied by the transcription reviewer, not inferred here.
function checkKey(entry) {
  return [entry.slot_id, entry.field, entry.target_id].filter(v => v !== undefined).join(':');
}
function fieldTargets(slot, fields) {
  if (slot.field_targets === undefined) return fields.map(field => ({field}));
  if (!Array.isArray(slot.field_targets) || !slot.field_targets.length || slot.field_targets.length > 40) return null;
  const seen = new Set();
  for (const target of slot.field_targets) {
    if (!target || !fields.includes(target.field) ||
        typeof target.target_id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(target.target_id) ||
        !nonempty(target.label) || !nonempty(target.printed_value) ||
        !nonempty(slot.original_text) || !slot.original_text.includes(target.printed_value.trim()) ||
        !slot.original_text.includes(target.label.trim())) return null;
    const key = checkKey({...target,slot_id:slot.slot_id});
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return fields.flatMap(field => {
    const targets = slot.field_targets.filter(t => t.field === field);
    return targets.length ? targets : [{field}];
  });
}

function auditCoverage(manifest, checks, reviewedAt, publicationDate) {
  if (!Array.isArray(manifest) || !Array.isArray(checks)) {
    return { status: 'incomplete', complete: false, errors: [{ code: 'invalid_input' }], pending: [] };
  }
  const comparisons = [];
  const errors = [], pending = [], unresolved = [], ids = new Set(), seen = new Set(), expected = new Map();
  const records = new Map(), slots = new Map(), keysBySlot = new Map();
  if (publicationDate!==undefined && (!validDay(publicationDate) || !validDate(reviewedAt))) errors.push({code:'invalid_publication_date'});
  for (const slot of manifest) {
    if (!slot || typeof slot.slot_id !== 'string' || !slot.slot_id.trim() || ids.has(slot.slot_id)) {
      errors.push({ code: 'invalid_or_duplicate_slot', slot_id: slot?.slot_id });
    } else {
      ids.add(slot.slot_id);
      slots.set(slot.slot_id,slot);
      if (typeof slot.advertiser !== 'string' || !slot.advertiser.trim()) errors.push({ code: 'missing_advertiser', slot_id: slot.slot_id });
    }
  }
  if (!manifest.length) errors.push({ code: 'empty_manifest' });
  for (const slot of manifest) {
    if (!slot || !ids.has(slot.slot_id)) continue;
    const base = slot.applicable_fields === undefined ? FIELDS : slot.applicable_fields;
    if (!Array.isArray(base) || !base.length || base.some(f => !ALL_FIELDS.includes(f)) || new Set(base).size !== base.length) {
      errors.push({ code: 'invalid_applicable_fields', slot_id: slot.slot_id }); continue;
    }
    const targets = fieldTargets(slot, fieldsForSlot(slot,base));
    if (!targets) {
      errors.push({ code: 'invalid_field_targets', slot_id: slot.slot_id }); continue;
    }
    const keys=[];
    for (const target of targets) {
      const key=checkKey({...target,slot_id:slot.slot_id});
      expected.set(key,target);
      keys.push(key);
    }
    keysBySlot.set(slot.slot_id,keys);
    for (const field of ['phone',...SUPPLEMENTAL_FIELDS,'company_name','representative']) {
      const missing=missingTargetValues(slot,field);
      if (missing.length) errors.push({code:['company_name','representative'].includes(field)?'multiple_identity_targets_missing':'multiple_contact_targets_missing',
        slot_id:slot.slot_id,field,missing_count:missing.length,candidates:missing});
    }
    const addresses=missingAddressTargets(slot);
    if (addresses.length) errors.push({code:'multiple_contact_targets_missing',slot_id:slot.slot_id,field:'address',missing_count:addresses.length,
      candidates:addresses.map(p=>p.label+' '+p.value)});
    const titles=missingTitleTargets(slot);
    if (titles.length) errors.push({code:'multiple_identity_targets_missing',slot_id:slot.slot_id,field:'title',missing_count:titles.length,
      candidates:titles.map(p=>p.role+' '+p.name)});
  }
  for (const check of checks) {
    const key = checkKey(check || {});
    if (!ids.has(check?.slot_id) || !ALL_FIELDS.includes(check?.field) || !STATES.has(check?.status)) {
      errors.push({ code: 'invalid_check', key }); continue;
    }
    const target = expected.get(key);
    if (!target) errors.push({code: 'check_outside_applicable_fields',key});
    if (seen.has(key)) errors.push({ code: 'duplicate_check', key });
    seen.add(key);
    records.set(key,check);
    if (!TERMINAL.has(check.status)) pending.push({ code: 'unfinished', key, status: check.status });
    if (check.status === 'verified' || check.status === 'discrepancy') {
      if (check.printed_value !== undefined || check.official_value !== undefined) {
        const comparison = explainComparison(check.field, check.printed_value, check.official_value);
        comparisons.push({key, ...comparison});
        const expected = comparison.status;
        if (expected !== check.status) errors.push({ code: 'comparison_conflict', key, expected });
      }
      if (unscopedMultiTarget(slots.get(check.slot_id) || {},check.field,check.target_id))
        errors.push({code:'multiple_target_unscoped_check',key});
      const sources = Array.isArray(check.sources) ? check.sources : [];
      const time = resolvePublication(check,reviewedAt,publicationDate,currentSource);
      if (!time.ok) errors.push({code:time.code,key});
      else if (time.basis && (check.official_value !== time.official_value || !sameSources(check.sources,time.sources) ||
          (check.time_basis!==undefined && check.time_basis!==time.basis) ||
          (check.comparison_date!==undefined && check.comparison_date!==time.day) ||
          (check.effective_from!==undefined && check.effective_from!==time.effective_from))) {
        errors.push({code:'timeline_selection_mismatch',key});
      }
      if (target?.target_id && (check.printed_value !== target.printed_value ||
          !sources.some(src => validSource(src) && src.claim.includes(target.label) && nonempty(check.official_value) && src.claim.includes(check.official_value)))) {
        errors.push({code:'target_evidence_mismatch',key});
      }
      const original=slots.get(check.slot_id)?.original_text;
      // Modern transcription-backed reports may not bypass the proofread
      // evidence rules by calling the storage API directly. Legacy records
      // without original_text remain saveable but not independently verified.
      if (typeof original === 'string') {
        if (!nonempty(check.printed_value) || !original.includes(check.printed_value.trim()))
          errors.push({code:'printed_value_not_found',key});
        if (!nonempty(check.official_value) || !sources.some(src=>validSource(src) && src.claim.includes(check.official_value.trim())))
          errors.push({code:'official_claim_missing',key});
        if (partialFieldValue(slots.get(check.slot_id),check.field,check.printed_value))
          errors.push({code:'partial_printed_value',key});
        if (officeContextMismatch(slots.get(check.slot_id),check.field,check.printed_value,check.official_value,sources,target?.label))
          errors.push({code:'office_context_mismatch',key});
        if (representativeRoleMismatch(slots.get(check.slot_id),check.field,check.printed_value,check.official_value,sources))
          errors.push({code:'representative_role_context_mismatch',key});
        if (displayIdentityMismatch(slots.get(check.slot_id),check.field,check.printed_value,check.official_value))
          errors.push({code:'display_legal_identity_mismatch',key});
        if (nonempty(check.official_value) && !sources.some(src=>validSource(src) &&
            src.claim.includes(check.official_value.trim()) && !partialFieldValue({original_text:src.claim},check.field,check.official_value)))
          errors.push({code:'partial_official_value',key});
        if (reviewedAt!==undefined && (!validDate(reviewedAt) || !sources.every(src=>currentSource(src,reviewedAt))))
          errors.push({code:'source_date_outside_window',key});
      }
      if (check.field === 'fax' && (!faxValueIn(slots.get(check.slot_id)?.original_text,check.printed_value) ||
          !sources.some(src=>validSource(src) && faxValueIn(src.claim,check.official_value)))) errors.push({code:'fax_context_missing',key});
      if (check.field === 'phone' && nonempty(check.official_value) && (phoneContextMismatch(original,check.printed_value) ||
          !sources.some(src=>validSource(src) && src.claim.includes(check.official_value?.trim() || '\0') &&
            !phoneContextMismatch(src.claim,check.official_value)))) errors.push({code:'phone_context_mismatch',key});
      if (!sources.some(validSource)) {
        errors.push({ code: 'missing_evidence', key });
      }
    }
    if (check.status === 'not_found') {
      unresolved.push({ key, status: check.status });
      const logs = Array.isArray(check.search_log) ? check.search_log : [];
      const distinct = new Set(logs.filter(x => nonempty(x?.query) && validDate(x.checked_at) && nonempty(x.outcome)).map(x => x.query.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()));
      if (distinct.size < 2) errors.push({ code: 'insufficient_search_log', key });
    }
    if (observedFields(slots.get(check.slot_id) || {}).includes(check.field) && check.status === 'not_applicable') errors.push({code:['phone','fax','url','address'].includes(check.field)?'printed_contact_not_applicable':'printed_identity_not_applicable', key});
    if (target?.target_id && check.status === 'not_applicable') errors.push({code:'declared_target_not_applicable',key});
    if (check.status === 'not_applicable' && !(typeof check.reason === 'string' && check.reason.trim())) {
      errors.push({ code: 'missing_not_applicable_reason', key });
    }
  }
  for (const key of expected.keys()) {
    if (!seen.has(key)) pending.push({ code: 'missing_check', key });
  }
  // A documented failure to find official information is not a completed verification.
  // Keep it distinct from missing records, but never allow it to certify all fields.
  const complete = !errors.length && !pending.length && !unresolved.length;
  // Metrics describe documented evidence, never prove the web search actually
  // happened. A search attempt is not a valid paired-value comparison.
  const invalidKeys = new Set(errors.map(e=>e.key).filter(Boolean));
  const incompleteSlots = new Set(errors.map(e=>e.slot_id).filter(Boolean));
  const invalidSlots = new Set(errors.filter(e=>e.slot_id && !['multiple_identity_targets_missing','multiple_contact_targets_missing'].includes(e.code)).map(e=>e.slot_id));
  const coverage = {slots:ids.size, documented_search_slots:0, fully_compared_slots:0,
    partially_compared_slots:0, documented_unresolved_slots:0, no_documented_search_slots:0,
    expected_fields:expected.size, compared_fields:0, not_applicable_fields:0, unconfirmed_fields:0};
  for (const id of ids) {
    const entries = keysBySlot.get(id) || [];
    let documented = false, compared = 0, skipped = 0;
    for (const key of entries) {
      const check = records.get(key);
      if (!check) continue;
      const sources = Array.isArray(check.sources) ? check.sources : [];
      const logs = Array.isArray(check.search_log) ? check.search_log : [];
      const hasSource = sources.some(validSource) || (Array.isArray(check.publication_search_log) && check.publication_search_log.some(l=>validSource({url:l?.url,checked_at:l?.checked_at,claim:l?.outcome}))) || (Array.isArray(check.official_timeline) && check.official_timeline.some(e=>Array.isArray(e?.sources)&&e.sources.some(validSource)));
      if (hasSource || logs.some(x=>nonempty(x?.query) && validDate(x.checked_at) && nonempty(x.outcome))) documented = true;
      if (invalidKeys.has(key) || invalidSlots.has(id)) continue;
      if (check.status === 'not_applicable' && nonempty(check.reason)) skipped++;
      if ((check.status === 'verified' || check.status === 'discrepancy') &&
          nonempty(check.printed_value) && nonempty(check.official_value) &&
          compareField(check.field,check.printed_value,check.official_value) === check.status &&
          sources.some(x=>validSource(x) && x.claim.includes(check.official_value.trim())) &&
          (!nonempty(slots.get(id)?.original_text) || slots.get(id).original_text.includes(check.printed_value.trim()))) compared++;
    }
    coverage.compared_fields += compared;
    coverage.not_applicable_fields += skipped;
    if (documented) coverage.documented_search_slots++;
    if (compared && compared+skipped===entries.length && !incompleteSlots.has(id)) coverage.fully_compared_slots++;
    else if (compared) coverage.partially_compared_slots++;
    else if (documented) coverage.documented_unresolved_slots++;
    else coverage.no_documented_search_slots++;
  }
  coverage.unconfirmed_fields=coverage.expected_fields-coverage.compared_fields-coverage.not_applicable_fields;
  const missingTargets=errors.filter(e=>['multiple_identity_targets_missing','multiple_contact_targets_missing'].includes(e.code));
  if (missingTargets.length) {
    coverage.undeclared_target_candidates=missingTargets.reduce((n,e)=>n+e.missing_count,0);
  }
  return { status: complete ? 'complete' : 'incomplete', complete, slot_count: manifest.length, check_count: seen.size, errors, pending, unresolved, comparisons, coverage, manifest_independently_verified: false };
}
function attachCoverageAudit(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new TypeError('report must be an object');
  const manifest = report.advertiserManifest, checks = report.verificationChecks;
  const audit = manifest === undefined && checks === undefined
    ? { status: 'not_provided', complete: false, manifest_independently_verified: false }
    : auditCoverage(manifest, checks, report.reviewedAt, report.publication_date);
  if (Number.isInteger(report.page_count) && report.page_count > 0 && report.page_count <= 10000) {
    const present = new Set(), flagged = new Set();
    for (const slot of Array.isArray(manifest) ? manifest : []) {
      if (!Number.isInteger(slot?.page) || slot.page < 1 || slot.page > report.page_count || slot.review === 'rejected') continue;
      present.add(slot.page);
      if (slot.review !== 'approved' || !Number.isFinite(slot.extraction_confidence) ||
          slot.extraction_confidence < .6 || slot.flags?.length) flagged.add(slot.page);
    }
    const missing = [];
    for (let i = 1; i <= report.page_count; i++) if (!present.has(i)) missing.push(i);
    audit.pages = {expected:report.page_count, represented:present.size, missing, review:[...flagged]};
    if (missing.length || flagged.size) {
      audit.complete = false;
      audit.status = 'incomplete';
    }
  }
  // The supplied manifest is never independently compared with every PDF page.
  // Even a complete field checklist cannot certify the whole advertisement.
  if (!audit.complete || !audit.manifest_independently_verified) {
    const note = '【システム監査】PDF全枠の網羅性を独立確認できていないため、校閲未完了です。外部照合の実施状況は監査データを参照してください。';
    const summary = typeof report.summary === 'string' ? report.summary : '';
    const originalFinalVerdict = typeof report.originalFinalVerdict === 'string'
      ? report.originalFinalVerdict : (typeof report.finalVerdict === 'string' ? report.finalVerdict : '');
    return {
      ...report,
      finalVerdict: '掲載保留・校閲未完了',
      originalFinalVerdict,
      summary: summary.includes(note) ? summary : [summary, note].filter(Boolean).join('\n'),
      audit_v4: audit
    };
  }
  return { ...report, audit_v4: audit };
}
module.exports = { auditCoverage, attachCoverageAudit, compareField, explainComparison, FIELDS, ALL_FIELDS, observedFields, fieldsForSlot, missingContactTargets, missingIdentityTargets, detectedIdentityValues, detectedPeople, detectedTitles, detectedAddresses, missingAddressTargets, missingTitleTargets, unscopedMultiTarget, validSource, validDate, currentSource, currentDate, phoneDigits, faxValueIn, phoneContextMismatch, phoneValuesIn, checkKey, fieldTargets, partialFieldValue, displayIdentityMismatch, officeContextMismatch, officeScopes, representativeRoleMismatch };
