'use strict';
// 外部入力を画面用の共通形式に変換する境界。将来のAPI入力もここを利用できる。
const pick = (obj, keys, fallback = '') => { for (const key of keys) if (obj[key] !== undefined && obj[key] !== null) return obj[key]; return fallback; };
const textValue = value => Array.isArray(value) ? value.map(textValue).join('\n') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
function normalizeReport(raw) {
  if (raw?.report && Array.isArray(raw.discovery) && !raw.items) raw = raw.report;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('JSONのトップレベルはオブジェクトにしてください。');
  const items = pick(raw, ['items','findings','issues','指摘事項'], null);
  if (!Array.isArray(items)) throw new Error('指摘事項の配列（items）が見つかりません。READMEとサンプルJSONを確認してください。');
  if (items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('指摘事項はオブジェクトの配列にしてください。');
  return {
    projectName: textValue(pick(raw,['projectName','project_name','案件名'],'名称未設定')),
    originalFilename: textValue(pick(raw,['originalFilename','original_filename','元原稿ファイル名'],'未設定')),
    reviewedAt: textValue(pick(raw,['reviewedAt','reviewed_at','校閲日時'],'未設定')),
    publicationDate: textValue(raw.publication_date || ''),
    summary: textValue(pick(raw,['summary','サマリー'],'記載なし')),
    passed: pick(raw,['passedItems','passed_items','問題なかった主な項目'],[]),
    verdict: textValue(pick(raw,['finalVerdict','final_verdict','最終判定'],'記載なし')),
    checks: Array.isArray(raw.verificationChecks) ? raw.verificationChecks : [],
    audit: raw.audit_v4 || null,
    items: items.map(item => ({
      category:textValue(pick(item,['category','分類'],'未設定')),
      severity:textValue(pick(item,['severity','importance','重要度'],'未設定')),
      location:textValue(pick(item,['location','指摘箇所'],'記載なし')),
      original:textValue(pick(item,['original','原文'],'記載なし')),
      problem:textValue(pick(item,['problem','問題点'],'記載なし')),
      suggestion:textValue(pick(item,['suggestion','修正候補'],'記載なし')),
      reason:textValue(pick(item,['reason','理由・根拠'],'記載なし')),
      status:textValue(pick(item,['status','ステータス'],'未修正'))
    }))
  };
}
const $ = id => document.getElementById(id);
const set = (id, value) => { $(id).textContent = value; };
function severityClass(value) { if (['高','要修正','high'].includes(value.toLowerCase())) return 'high'; if (['要確認','中','medium','check'].includes(value.toLowerCase())) return 'check'; if (['問題なし','低','ok','low'].includes(value.toLowerCase())) return 'ok'; return 'neutral'; }
function element(tag, className, value) { const node=document.createElement(tag); if (className) node.className=className; if (value !== undefined) node.textContent=value; return node; }
function field(label, value, className='') { const node=element('div',className); node.append(element('div','field-label',label),element('div','field-text',value)); return node; }
function renderReport(report, filename) {
  const auditSection=$('audit-v4-section');
  if(auditSection){
    const a=report.audit;
    auditSection.hidden=false;
    if(!a || a.status==='not_provided'){
      set('audit-v4-status','照合台帳が未提出のため、全広告主の確認状況は不明です。');
      set('audit-v4-detail','指摘事項が0件でも「全件確認済み」とは判定できません。');
    } else {
      set('audit-v4-status',a.complete?'提出された台帳内の照合記録は完了しています。':'照合記録が未完了、または不備があります。');
      set('audit-v4-detail',`登録枠：${Number(a.slot_count)||0}、照合記録：${Number(a.check_count)||0}。原稿全枠の抽出網羅性は未検証です。`);
    }
    const list=$('audit-v4-pending'); list.replaceChildren();
    if (report.publicationDate) list.append(element('p','','掲載予定日：'+report.publicationDate+'（確認済みの公表情報に基づく。将来の変更は保証しません）'));
    if (a?.coverage) {
      const c=a.coverage;
      list.append(element('p','','調査記録あり：'+c.documented_search_slots+'/'+c.slots+'枠（検索記録・出典の申告を集計）'));
      list.append(element('p','','照合項目：'+c.compared_fields+'/'+c.expected_fields+'件、対象外：'+c.not_applicable_fields+'件、未確定：'+c.unconfirmed_fields+'件'));
      if(c.undeclared_target_candidates) list.append(element('p','','個別台帳に未登録の印字候補：'+c.undeclared_target_candidates+'件（上の照合項目数に未加算）'));
      list.append(element('p','','全項目照合：'+c.fully_compared_slots+'枠、部分照合：'+c.partially_compared_slots+'枠、調査記録あり・照合なし：'+c.documented_unresolved_slots+'枠、調査記録なし：'+c.no_documented_search_slots+'枠。PDF全枠の確認数ではありません。'));
    }
    if (a?.pages && Array.isArray(a.pages.missing) && Array.isArray(a.pages.review)) {
      const p = a.pages;
      list.append(element('p','',`台帳に枠のあるページ：${p.represented}/${p.expected}。枠なし：${p.missing.join('、') || 'なし'}。抽出要確認：${p.review.join('、') || 'なし'}。`));
    }
    const labels = {comparison_conflict:'原稿値と公式値が判定と矛盾', verified:'一致', discrepancy:'相違', not_applicable:'対象外', missing_check:'未調査（記録なし）', not_started:'未調査', searching:'調査中', blocked:'調査中断',
      insufficient_evidence:'根拠不足', missing_evidence:'根拠不足', unverifiable:'照合不能', not_found:'調査済み・情報未発見',
      insufficient_search_log:'検索記録不足', missing_advertiser:'広告主名未入力',printed_contact_not_applicable:'印字された連絡先を対象外にできません',fax_context_missing:'FAXと電話の区別が未確認',phone_context_mismatch:'電話とFAX・複数番号の対応が未確認',office_context_mismatch:'原稿と出典の拠点の対応が未確認',multiple_contact_targets_missing:'複数の住所・連絡先の個別台帳が不足',multiple_identity_targets_missing:'複数の法人・人物・役職の個別台帳が不足',multiple_target_unscoped_check:'共同広告・複数項目の照合先が特定されていません',printed_identity_not_applicable:'印字された法人・人物・役職を対象外にできません',printed_value_not_found:'印字値の根拠不足',official_claim_missing:'公式値の記録不足',source_date_outside_window:'出典の確認日時要再確認',publication_date_unconfirmed:'掲載予定日時点の情報未確認',invalid_publication_date:'掲載予定日不正',invalid_timeline:'時系列記録不備',timeline_conflict:'公表情報の時系列矛盾',timeline_evidence_missing:'発効日の根拠不足',timeline_no_active_value:'掲載予定日に有効な値が未確認',timeline_selection_mismatch:'選択された掲載時点の公式値が根拠と不一致'};
    const problems=[...(Array.isArray(a?.unresolved)?a.unresolved:[]),...(Array.isArray(a?.pending)?a.pending:[]),...(Array.isArray(a?.errors)?a.errors:[])];
    if (problems.length) {
      const problemRow=p=>element('li','',`${p.key||p.slot_id||''}：${labels[p.status]||labels[p.code]||p.code||'未完了'}${Array.isArray(p.candidates)?'（'+p.candidates.join('、')+'）':''}`);
      const ul=element('ul'); problems.slice(0,25).forEach(p=>ul.append(problemRow(p)));list.append(ul);
      if (problems.length>25) {
        const more=element('details');
        more.append(element('summary','',`残りの監査結果 ${problems.length-25}件を表示`));
        const rest=element('ul'); problems.slice(25).forEach(p=>rest.append(problemRow(p)));
        more.append(rest);list.append(more);
      }
    }
    if (report.checks.length) {
      const details = element('details');
      details.append(element('summary', '', '項目別の照合結果と根拠'));
      const fields = {company_name:'企業名',representative:'代表者',title:'役職',address:'住所',phone:'電話番号',fax:'FAX番号',url:'URL'};
      for (const check of report.checks) {
        if (!check) continue;
        const row = element('div');
        row.append(element('strong','',`${check.slot_id}・${fields[check.field] || check.field}${check.target_label ? "（"+check.target_label+"）" : ""}　${labels[check.status] || check.status}`));
        if (check.time_basis) {
          const basis={current_snapshot:'校閲日現在',official_timeline:'公表済み変更の時系列',no_announced_change:'追加調査で公表済み変更なし（申告）'};
          row.append(element('p','',`照合基準：${check.comparison_date || ''}　${basis[check.time_basis] || check.time_basis}${check.effective_from ? '　発効日 '+check.effective_from : ''}`));
        }
        if (check.reason) row.append(element('p','',check.reason));
        if (Array.isArray(check.search_log)) {
          for (const log of check.search_log) {
            if (log) row.append(element('p','',`調査記録　${log.checked_at}　${log.query}　${log.outcome}`));
          }
        }
        for (const log of Array.isArray(check.publication_search_log)?check.publication_search_log:[]) {
          if (log) row.append(element('p','',`掲載時点調査　${log.checked_at}　${log.query}　${log.outcome}　${log.url}`));
        }
        if (check.printed_value || check.official_value) {
          row.append(element('p','',`原稿「${check.printed_value || ''}」／公式「${check.official_value || ''}」`));
        }
        for (const source of Array.isArray(check.sources) ? check.sources : []) {
          if (source) row.append(element('p','',`${source.checked_at}　${source.claim}　${source.url}`));
        }
        if (Array.isArray(check.official_timeline)) {
          const timeline=element('details');
          timeline.append(element('summary','','公表情報の時系列'));
          for (const entry of check.official_timeline) {
            if (!entry) continue;
            timeline.append(element('p','',`${entry.effective_from || '現時点情報（発効日不明）'}　${entry.value || ''}${entry.announced_on ? '　公表日 '+entry.announced_on : ''}`));
            for (const source of Array.isArray(entry.sources)?entry.sources:[])
              if (source) timeline.append(element('p','',`${source.checked_at}　${source.claim}　${source.url}`));
          }
          row.append(timeline);
        }
        details.append(row);
      }
      list.append(details);
    }
  }
  set('project-name',report.projectName); set('original-filename',report.originalFilename); if ($('filename')) set('filename',filename); set('review-date',report.reviewedAt); set('summary',report.summary); set('verdict',report.verdict);
  set('high-count',report.items.filter(i=>severityClass(i.severity)==='high').length); set('check-count',report.items.filter(i=>severityClass(i.severity)==='check').length); set('total-count',report.items.length); set('items-count',`（${report.items.length}件）`);
  const cards=$('cards'); cards.replaceChildren();
  const orderedItems = $('saved-message') ? [...report.items].sort((a,b)=>({high:0,check:1,neutral:2,ok:3}[severityClass(a.severity)]- {high:0,check:1,neutral:2,ok:3}[severityClass(b.severity)])) : report.items;
  orderedItems.forEach((item,index)=>{
    const card=element('article','card'); const head=element('div','card-head');
    const status=element('select','status'); status.setAttribute('aria-label',`指摘 ${index+1} のステータス`);
    ['未修正','修正済','要確認'].forEach(value=>{const option=element('option','',value); option.value=value; status.append(option);});
    status.value=['未修正','修正済','要確認'].includes(item.status)?item.status:'未修正'; const printStatus=element('span','print-status',`対応状況：${status.value}`); status.addEventListener('change',()=>{item.status=status.value; printStatus.textContent=`対応状況：${status.value}`;});
    head.append(element('span','card-number',String(index+1).padStart(2,'0')),element('span','category',item.category),element('span',`badge ${severityClass(item.severity)}`,item.severity),status,printStatus);
    const body=element('div','card-body'); const location=field('指摘箇所',item.location,'location'); const compare=element('div','compare'); compare.append(field('原文',item.original,'original'),field('修正候補',item.suggestion,'suggestion')); const details=element('div','details'); details.append(field('問題点',item.problem),field('理由・根拠',item.reason)); body.append(location,compare,details); card.append(head,body); cards.append(card);
  });
  if (!report.items.length) cards.append(element('p','message','指摘事項はありません。'));
  const passed=$('passed'); passed.replaceChildren(); const entries=Array.isArray(report.passed)?report.passed:[report.passed]; const filtered=entries.map(textValue).filter(Boolean); if(filtered.length){const ul=element('ul'); filtered.forEach(entry=>ul.append(element('li','',entry))); passed.append(ul);}else passed.append(element('p','','記載なし'));
  $('report').hidden=false;
}
async function loadFile(file) {
  if (!file) return;
  try { if (!file.name.toLowerCase().endsWith('.json')) throw new Error('JSONファイル（.json）を選択してください。'); if(file.size>10*1024*1024) throw new Error('ファイルサイズは10MB以下にしてください。'); const raw=JSON.parse((await file.text()).replace(/^\uFEFF/,'')); const report=normalizeReport(raw); renderReport(report,file.name); $('message').className='message'; set('message',`${file.name} を読み込みました。ファイルはブラウザ内で処理されます。`); } catch(error) { $('message').className='message error'; set('message',error instanceof SyntaxError?'JSONの形式が正しくありません。ファイルの内容を確認してください。':error.message); }
}
if ($('file') && $('dropzone')) {
$('file').addEventListener('change',event=>{loadFile(event.target.files[0]); event.target.value='';});
const dropzone=$('dropzone'); ['dragenter','dragover'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.add('dragging');})); ['dragleave','drop'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.remove('dragging');})); dropzone.addEventListener('drop',event=>loadFile(event.dataTransfer.files[0]));
}
$('print').addEventListener('click',()=>window.print());
async function loadSavedReport() {
  const match = /^\/reports\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i.exec(location.pathname);
  if (!match) return;
  const messageId = 'saved-message';
  const loginPath = '/login?' + new URLSearchParams({ report: match[1] });
  const login = () => { $('report').hidden = true; location.replace(loginPath); };
  const showError = message => { $(messageId).hidden = false; $(messageId).classList.add('error'); set(messageId, message); };
  try {
    const response = await fetch('/auth-config', { cache: 'no-store', redirect: 'error' });
    if (!response.ok || !window.supabase) throw new Error('認証サービスに接続できません。再度お試しください。');
    const config = await response.json();
    const client = window.supabase.createClient(config.url, config.publishableKey);
    const { data, error } = await client.auth.getSession();
    if (error || !data?.session?.access_token) return login();
    const makeRequest = accessToken => fetch('/api/reports/' + match[1], {
      cache: 'no-store', redirect: 'error', headers: { Authorization: 'Bearer ' + accessToken }
    });
    let result = await makeRequest(data.session.access_token);
    // A session may expire between reading it and the request. Refresh once.
    if (result.status === 401) {
      const refreshed = await client.auth.refreshSession();
      if (refreshed.data?.session?.access_token && !refreshed.error) result = await makeRequest(refreshed.data.session.access_token);
      if (result.status === 401) { await client.auth.signOut({ scope: 'local' }); return login(); }
    }
    if (result.status === 403) {
      showError('このアカウントでは閲覧できません。ログアウトして検証用アカウントでログインしてください。');
    } else {
      if (!result.ok) throw new Error(result.status === 404 ? 'レポートが見つかりません。' : 'レポートを読み込めませんでした。時間をおいて再度お試しください。');
      renderReport(normalizeReport(await result.json()), 'APIから登録');
      $(messageId).hidden = true;
    }
    const logout = $('report-logout');
    logout.hidden = false;
    logout.addEventListener('click', async () => {
      $('report').hidden = true;
      try { const { error } = await client.auth.signOut({ scope: 'local' }); if (error) throw error; login(); }
      catch { showError('ログアウトに失敗しました。画面を閉じ、再度お試しください。'); }
    });
    client.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') login(); });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  } catch (error) { showError(error.message || 'レポートを読み込めませんでした。'); }
}
loadSavedReport();
