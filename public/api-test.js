'use strict';
document.getElementById('form').addEventListener('submit', async event => {
  event.preventDefault();
  const result = document.getElementById('result');
  const link = document.getElementById('report-link');
  const key = document.getElementById('key');
  const file = document.getElementById('json').files[0];
  link.hidden = true;
  result.textContent = '登録しています…';
  try {
    const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    const response = await fetch('/api/reports', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key.value}` }, body: JSON.stringify(data) });
    const body = await response.json();
    if (!response.ok) throw new Error(`登録に失敗しました（${response.status}）。${body.error || ''}`);
    result.textContent = `登録しました。案件ID: ${body.id}`;
    link.href = body.reportUrl;
    link.textContent = `登録したレポートを開く: ${new URL(body.reportUrl, location.origin).href}`;
    link.hidden = false;
  } catch (error) { result.textContent = error instanceof SyntaxError ? 'JSONの形式が正しくありません。' : error.message; }
  finally { key.value = ''; }
});
