const BASE_URL = 'https://open.feishu.cn';
const TARGET = 'S-1 隔离库存验证 2026-12-11';

if (
  'BITABLE_APP_TOKEN' in process.env ||
  Object.keys(process.env).some((key) => key.startsWith('TABLE_'))
) {
  console.log('audit=blocked_not_isolated');
  process.exit(21);
}
if (!process.env.FEISHU_APP_S_ID || !process.env.FEISHU_APP_S_SECRET) {
  console.log('audit=blocked_missing_s_credentials');
  process.exit(22);
}

async function run() {
  const auth = await fetch(`${BASE_URL}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      app_id: process.env.FEISHU_APP_S_ID,
      app_secret: process.env.FEISHU_APP_S_SECRET,
    }),
  });
  const tokenData = await auth.json();
  if (!auth.ok || tokenData.code !== 0 || !tokenData.tenant_access_token) {
    console.log(`audit=auth_failed status=${auth.status} code=${tokenData.code ?? 'na'}`);
    process.exitCode = 23;
    return;
  }
  const token = tokenData.tenant_access_token;
  let pageToken = '';
  let pages = 0;
  let matches = 0;
  for (let i = 0; i < 100; i += 1) {
    const query = new URLSearchParams({ folder_token: 'root', page_size: '100' });
    if (pageToken) query.set('page_token', pageToken);
    const response = await fetch(`${BASE_URL}/open-apis/drive/v1/files?${query}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const data = await response.json();
    if (!response.ok || data.code !== 0) {
      console.log(`audit=list_failed status=${response.status} code=${data.code ?? 'na'}`);
      process.exitCode = 24;
      return;
    }
    pages += 1;
    matches += (data.data?.files ?? []).filter(
      (file) => file.name === TARGET && file.type === 'bitable',
    ).length;
    if (!data.data?.has_more) {
      console.log(`audit=complete pages=${pages} exact_name_matches=${matches}`);
      return;
    }
    pageToken = data.data.page_token ?? data.data.next_page_token ?? '';
    if (!pageToken) {
      console.log('audit=incomplete_missing_page_token');
      process.exitCode = 25;
      return;
    }
  }
  console.log('audit=incomplete_page_limit');
  process.exitCode = 26;
}

run().catch(() => {
  console.log('audit=network_or_runtime_error');
  process.exitCode = 27;
});
