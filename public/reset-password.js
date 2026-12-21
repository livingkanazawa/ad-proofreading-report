'use strict';
(async () => {
  const form = document.getElementById('reset-form');
  const message = document.getElementById('reset-message');
  const say = text => { message.textContent = text; };
  try {
    const hash = new URLSearchParams(location.hash.slice(1));
    const query = new URLSearchParams(location.search);
    if (query.has('error_code') || hash.has('error_code')) { say('リンクが無効か期限切れです。新しい再設定メールを発行してください。'); return; }
    if (hash.get('type') !== 'recovery' && query.get('type') !== 'recovery' && !(hash.has('access_token') && hash.has('refresh_token')) && !query.has('code')) {
      say('再設定リンクが確認できません。メールのリンクから開き直してください。');
      return;
    }
    const response = await fetch('/auth-config', { cache: 'no-store' });
    if (!response.ok || !window.supabase) throw new Error('認証設定を読み込めませんでした。');
    const config = await response.json();
    const client = window.supabase.createClient(config.url, config.publishableKey);
    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session) {
      say('再設定リンクが無効か期限切れです。新しいリンクを発行してください。');
      return;
    }
    history.replaceState(null, '', '/reset-password');
    form.hidden = false;
    say('');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const password = document.getElementById('new-password').value;
      if (password !== document.getElementById('confirm-password').value) {
        say('パスワードが一致しません。');
        return;
      }
      if (password.length < 12) { say('12文字以上にしてください。'); return; }
      const button = document.getElementById('save-password');
      button.disabled = true;
      say('変更しています…');
      try {
        const { error: updateError } = await client.auth.updateUser({ password });
        if (updateError) throw updateError;
        await client.auth.signOut();
        form.hidden = true;
        say('変更が完了しました。ChatGPTの検証用プラグインから再接続してください。');
      } catch (err) {
        say('変更できませんでした。再設定リンクを確認して、もう一度お試しください。');
        button.disabled = false;
      }
    });
  } catch (error) { say('再設定画面を読み込めませんでした。時間をおいてお試しください。'); }
})();