'use strict';
(async () => {
  const byId = id => document.getElementById(id);
  const showError = text => { byId('auth-message').textContent = text; };
  const params = new URLSearchParams(location.search);
  const authId = params.get('authorization_id');
  const consentPath = id => `/oauth/consent?${new URLSearchParams({ authorization_id: id })}`;
  // Return only to a local report UUID or the OAuth consent path. No arbitrary URL.
  const reportId = params.get('report');
  const validReportId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (reportId && !validReportId.test(reportId)) return showError('レポートの指定が正しくありません。');
  if (authId && (authId.length > 512 || /[\u0000-\u001f]/.test(authId))) return showError('認証リクエストが正しくありません。');
  try {
    const response = await fetch('/auth-config', { cache: 'no-store' });
    if (!response.ok || !window.supabase) throw new Error('認証が設定されていません。管理者にお問い合わせください。');
    const config = await response.json();
    const client = window.supabase.createClient(config.url, config.publishableKey);
    if (location.pathname === '/login') {
      byId('login-view').hidden = false;
      byId('forgot-password').addEventListener('click', async () => {
        const email = byId('email').value.trim();
        if (!email || !byId('email').checkValidity()) { showError('先にメールアドレスを入力してください。'); return; }
        const button = byId('forgot-password');
        button.disabled = true;
        showError('再設定メールを送信しています…');
        try {
          const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/' });
          if (error) throw error;
          showError('再設定メールを送信しました。届いたメールのリンクを開いてください。');
        } catch (error) { showError(error?.status === 429 ? 'メール送信の回数制限に達しています。しばらく待ってからお試しください。' : 'メールを送信できませんでした。認証設定を確認してください。'); }
        finally { button.disabled = false; }
      });
      byId('login-form').addEventListener('submit', async event => {
        event.preventDefault(); showError('ログインしています…');
        const { error } = await client.auth.signInWithPassword({ email: byId('email').value, password: byId('password').value });
        byId('password').value = '';
        if (error) return showError('ログインできませんでした。メールアドレスとパスワードを確認してください。');
        location.assign(authId ? consentPath(authId) : reportId ? '/reports/' + reportId : '/');
      });
      return;
    }
    if (!authId) return showError('認証リクエストが見つかりません。ChatGPTから接続し直してください。');
    const { data: { session }, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw new Error('セッションを確認できませんでした。');
    if (!session) { location.replace(`/login?${new URLSearchParams({ authorization_id: authId })}`); return; }
    const { data, error } = await client.auth.oauth.getAuthorizationDetails(authId);
    if (error || !data) throw new Error('認証リクエストを確認できませんでした。接続し直してください。');
    if (data.redirect_url && !data.authorization_id) { location.assign(data.redirect_url); return; }
    byId('client-name').textContent = data.client?.name || data.client?.client_name || '不明なアプリ';
    byId('scope').textContent = data.scope || '指定なし';
    byId('consent-view').hidden = false;
    const decide = async approve => {
      byId('approve').disabled = byId('deny').disabled = true;
      try {
        const result = approve ? await client.auth.oauth.approveAuthorization(authId, { skipBrowserRedirect: true }) : await client.auth.oauth.denyAuthorization(authId, { skipBrowserRedirect: true });
        if (result.error || !result.data?.redirect_url) throw new Error('処理できませんでした。接続し直してください。');
        location.assign(result.data.redirect_url);
      } catch (error) { showError(error.message); byId('approve').disabled = byId('deny').disabled = false; }
    };
    byId('approve').addEventListener('click', () => decide(true));
    byId('deny').addEventListener('click', () => decide(false));
  } catch (error) { showError(error.message || '認証処理に失敗しました。'); }
})();
