'use strict';

// The dates belong to the printed Japanese advertisement, not the UTC day
// of the server. A date-only input already denotes a local calendar day.
function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
function japanDay(value) {
  if (validDay(value)) return value;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(Date.parse(value)+9*3600000).toISOString().slice(0,10);
}
const nonempty = v => typeof v === 'string' && !!v.trim();
function claimMentionsDay(claim, day) {
  if (!nonempty(claim) || !validDay(day)) return false;
  const normalized=claim.normalize('NFKC');
  const make=(y,m,d)=>[String(y).padStart(4,'0'),String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('-');
  for(const m of normalized.matchAll(/(?<!\d)(\d{4})\s*(?:年|[-/])\s*(\d{1,2})\s*(?:月|[-/])\s*(\d{1,2})(?!\d)/g))
    if (make(m[1],m[2],m[3])===day) return true;
  for(const m of normalized.matchAll(/令和\s*(元|\d{1,2})年\s*(\d{1,2})月\s*(\d{1,2})日/g)) {
    const date=make(2018+(m[1]==='元'?1:Number(m[1])),m[2],m[3]);
    if (date>='2019-05-01' && date===day) return true;
  }
  return false;
}

const reasons = {
  invalid_publication_date:'掲載予定日または校閲日の形式が不正です',
  publication_date_unconfirmed:'掲載予定日時点の情報を確認できません。発効日のある公式発表、または掲載前の人事・移転等の追加調査が必要です',
  invalid_timeline:'公式情報の時系列に不足・重複・不正な日付があります',
  timeline_evidence_missing:'公式発表の値・発効日・公表日を出典記載から確認できません。再調査してください',
  timeline_conflict:'同じ発効日または現時点の公式情報に矛盾があります。正式発表を再確認してください',
  timeline_no_active_value:'掲載予定日に有効な公式値が記録されていません'
};

// Select from reviewer-supplied official notices. This is a chronological
// evidence check, not a web search, entity resolver or semantic verifier.
function resolvePublication(record, reviewedAt, publicationDate, currentSource) {
  const reviewDay=japanDay(reviewedAt);
  const day=publicationDate ?? reviewDay;
  const fail=code=>({ok:false,code,reason:reasons[code]});
  const timeline=record.official_timeline;
  if (publicationDate!==undefined && !validDay(publicationDate)) return fail('invalid_publication_date');
  if (timeline===undefined && publicationDate===undefined && record.publication_basis===undefined)
    return {ok:true,official_value:record.official_value,sources:record.sources};
  if (!validDay(day) || !validDay(reviewDay)) return fail('invalid_publication_date');
  if (timeline===undefined) {
    if (day===reviewDay) return {ok:true,basis:'current_snapshot',day,official_value:record.official_value,sources:record.sources};
    if (day<reviewDay || record.publication_basis!=='no_announced_change') return fail('publication_date_unconfirmed');
    const logs=record.publication_search_log;
    const scopes=['official_announcements','official_profile_or_offices','other_official_sources'];
    if (!Array.isArray(logs) || logs.length<2 || logs.length>10 || !logs.every(l=>
      l && nonempty(l.query) && nonempty(l.outcome) && l.result==='no_announced_change' &&
      scopes.includes(l.scope) && currentSource({url:l.url,checked_at:l.checked_at,claim:l.outcome},reviewedAt)))
      return fail('publication_date_unconfirmed');
    const distinct=new Set(logs.map(l=>l.query.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()));
    const types=new Set(logs.map(l=>l.scope));
    // Both an announcements review and an independently documented official
    // profile/office/other source visit are required, not generic search logs.
    const urls=new Set(logs.map(l=>{const u=new URL(l.url);return u.origin+u.pathname.replace(/\/$/,'');}));
    if (distinct.size<2 || types.size<2 || !types.has('official_announcements') || urls.size<2)
      return fail('publication_date_unconfirmed');
    return {ok:true,basis:'no_announced_change',day,official_value:record.official_value,sources:record.sources};
  }
  if (!Array.isArray(timeline) || !timeline.length || timeline.length>12 ||
      record.publication_basis!==undefined) return fail('invalid_timeline');
  const dates=new Map();
  for (const entry of timeline) {
    if (!entry || !nonempty(entry.value) || entry.value.length>2048 ||
        (entry.effective_from!==null && !validDay(entry.effective_from)) ||
        (entry.announced_on!==undefined && !validDay(entry.announced_on)) ||
        !Array.isArray(entry.sources) || !entry.sources.length || entry.sources.length>8)
      return fail('invalid_timeline');
    if (dates.has(entry.effective_from)) return fail(dates.get(entry.effective_from).value===entry.value?'invalid_timeline':'timeline_conflict');
    dates.set(entry.effective_from,entry);
    const published=entry.announced_on;
    if (!entry.sources.every(s=>currentSource(s,reviewedAt) && (!published || published<=japanDay(s.checked_at))) ||
        !entry.sources.some(s=>s.claim.includes(entry.value.trim()) &&
          (entry.effective_from===null || claimMentionsDay(s.claim,entry.effective_from))) ||
        (published && !entry.sources.some(s=>claimMentionsDay(s.claim,published))))
      return fail('timeline_evidence_missing');
  }
  // A current directory and an already effective notice may disagree.
  // Without a documented reason to discard the directory, do not silently
  // let an old dated notice override a newer undated observation.
  const baseline=dates.get(null);
  const datedNow=timeline.filter(e=>e.effective_from!==null && e.effective_from<=reviewDay)
    .sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
  if (baseline && datedNow && baseline.value.trim()!==datedNow.value.trim()) return fail('timeline_conflict');
  // Date-less baseline is a CURRENT snapshot, never proof of a historical date.
  const eligible=timeline.filter(e=>e.effective_from===null ? day>=reviewDay : e.effective_from<=day)
    .sort((a,b)=>(b.effective_from||'').localeCompare(a.effective_from||''));
  if (!eligible.length) return fail('timeline_no_active_value');
  const selected=eligible[0];
  return {ok:true,basis:'official_timeline',day,effective_from:selected.effective_from,
    official_value:selected.value,sources:selected.sources};
}
function sameSources(a,b) {
  const keys=v=>Array.isArray(v)?v.map(s=>JSON.stringify([s?.url,s?.checked_at,s?.claim])).sort():null;
  return JSON.stringify(keys(a))===JSON.stringify(keys(b));
}
module.exports={validDay,japanDay,claimMentionsDay,resolvePublication,sameSources,reasons};
