// Keep the proxy editor and credentials separate from ordinary Web Storage.
export function networkActions({ api, esc, svg, button, showSheet, settings, notify, busy, dialog }) {
  const get = s => dialog.querySelector(s);
  const values = () => ({
    mode: get('#net-mode').value === 'split' ? 'system' : get('#net-mode').value,
    proxy: get('#net-proxy').value.trim(),
    direct: [...dialog.querySelectorAll('[data-direct]:checked')].map(el => el.dataset.direct)
  });
  let last;

  function error(message) {
    const target = get('#net-error');
    if (target) target.textContent = message;
  }
  async function work(btn, callback) {
    const text = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = busy();
    error('');
    try { await callback(); }
    catch (e) { if (btn.isConnected) error(e.message); }
    finally { btn.disabled = false; btn.innerHTML = text; }
  }
  function editor(data) {
    last = data;
    showSheet('settings network', `<button type="button" class="link net-back" data-do="settings">${svg('ChevronLeft', 16)}设置</button>
      <h2 id="sheet-title">网络与账号</h2>
      <label class="setting">连接方式<select id="net-mode">
        <option value="system">跟随系统代理</option>
        <option value="split">分站连接</option>
        <option value="direct">直接连接</option>
        <option value="custom">自定义代理</option>
      </select></label>
      <label class="net-field" id="proxy-field" hidden>代理地址
        <input id="net-proxy" type="url" spellcheck="false" autocomplete="off" maxlength="512"
          value="${esc(data.proxy)}" placeholder="http://127.0.0.1:7890">
        <small>支持 HTTP、HTTPS 和 SOCKS5。请填写端口，不含账号和密码。</small>
      </label>
      <p id="net-hint"></p>
      <details id="site-routes" ${data.direct.length ? 'open' : ''}>
        <summary>单独设置直连站点</summary>
        <small>勾选的服务将跳过代理，其他请求保持原线路。</small>
        ${[['community', '中文社区'], ['api', 'GitHub API'], ['translation', '翻译服务']].map(([id, label]) =>
          `<label class="setting">${label}<input type="checkbox" data-direct="${id}" ${data.direct.includes(id) ? 'checked' : ''}></label>`).join('')}
      </details>
      <div class="buttons net-buttons">
        ${button('diagnose', svg('RefreshCw', 15) + '检测连接', 'pill soft')}
        ${button('save-network', '保存设置', 'pill blue')}
      </div>
      <div id="net-results" aria-live="polite"></div>
      <p id="net-error" role="alert"></p>
      <h3>GitHub 账号</h3>
      ${data.login ? `<div class="setting"><b>@${esc(data.login)}</b>${button('logout-github', '退出登录', 'link')}</div>
          <p>凭据保存在 Windows 凭据管理器中，退出后从本机移除。</p>` :
        `<p>匿名也能使用。若经常遇到 API 限流，可使用 GitHub 个人访问令牌登录。只需公开仓库的只读权限。</p>
          <details id="net-login"><summary>使用访问令牌登录</summary>
          <label class="net-field">个人访问令牌
            <input type="password" id="net-token" autocomplete="off" spellcheck="false" maxlength="255" placeholder="github_pat_…">
          </label>
          <small>仅发往 GitHub API。验证成功后保存到 Windows 凭据管理器。</small>
          <div class="buttons net-buttons">${button('open', '创建令牌' + svg('ArrowUpRight', 14), 'link', '', 'data-url="https://github.com/settings/personal-access-tokens/new"')}
            ${button('connect-github', '登录', 'pill blue')}</div></details>`}
      <small class="hint">连接方式仅影响 StarArc 的数据请求和新下载。浏览器和头像仍使用系统网络。</small>`);
    const selector = get('#net-mode');
    const switches = [...dialog.querySelectorAll('[data-direct]')];
    selector.value = data.mode === 'system' && switches.every(el => el.checked) ? 'split' : data.mode;
    function changed() {
      get('#proxy-field').hidden = selector.value !== 'custom';
      get('#site-routes').hidden = ['direct', 'split'].includes(selector.value);
      get('#net-hint').textContent = {
        system: '使用 Windows 手动代理或环境变量，不解析 PAC 脚本。更换节点后请重新保存。',
        split: 'GitHub 网页和发布文件使用系统代理，中文社区、GitHub API 和翻译服务直接连接。适合代理线路经常限流的情况。',
        direct: '直接连接各个站点，不使用 StarArc 的代理设置。',
        custom: '仅对本应用生效。连接失败时不会自动切换到直连。'
      }[selector.value];
      get('#net-results').replaceChildren();
      error('');
    }
    selector.onchange = () => {
      for (const el of switches) el.checked = selector.value === 'split';
      changed();
    };
    get('#net-proxy').oninput = changed;
    get('#site-routes').onchange = changed;
    changed();
    if (data.invalid) error('网络配置读取失败，已暂停数据请求。请重新选择并保存连接方式。');
  }
  return {
    network: async () => {
      const data = await api.networkConfig();
      if (dialog.open) editor(data);
    },
    diagnose: btn => work(btn, async () => {
      const settings = values();
      const slot = get('#net-results');
      slot.innerHTML = '<p>正在检测站点连接…</p>';
      const results = await api.diagnose(settings).catch(e => { slot.replaceChildren(); throw e; });
      if (!slot.isConnected || JSON.stringify(settings) !== JSON.stringify(values())) return;
      slot.innerHTML = results.map(r => `<div class="probe">
        <span class="signal${r.ok ? ' good' : ''}"></span><b>${esc(r.name)}</b>
        <span>${esc(r.message)}</span><small>${esc(r.ms)} ms</small></div>`).join('') +
        '<small class="hint">检测使用当前选择的线路。节点可达不保证每个文件都能下载，翻译服务另有每日额度。</small>';
    }),
    'save-network': btn => work(btn, async () => {
      await api.saveNetwork(values());
      if (btn.isConnected && dialog.open) settings();
      notify('已保存网络设置');
    }),
    'connect-github': btn => work(btn, async () => {
      const input = get('#net-token');
      const token = input.value.trim();
      input.value = '';
      const draft = values();
      if (draft.mode !== last.mode || (draft.mode === 'custom' && draft.proxy !== last.proxy)
        || draft.direct.includes('api') !== last.direct.includes('api')) throw new Error('请先保存连接方式，再登录账号。');
      const config = await api.connectGithub(token);
      if (btn.isConnected && dialog.open) editor(config);
      notify('已连接 GitHub 账号');
    }),
    'logout-github': btn => work(btn, async () => {
      const data = await api.logoutGithub();
      if (btn.isConnected && dialog.open) editor(data);
      notify('已移除本机 GitHub 凭据');
    })
  };
}
