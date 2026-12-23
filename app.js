(() => {
  if (!window.TEAMHUB_CONFIG || !window.TEAMHUB_CONFIG.SUPABASE_URL || window.TEAMHUB_CONFIG.SUPABASE_URL.includes('在这里粘贴')) {
    document.body.innerHTML = `
      <div style="max-width:520px;margin:80px auto;padding:28px;font-family:sans-serif;background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.08);">
        <h2 style="margin-bottom:12px;">还差最后 1 步配置</h2>
        <p style="color:#4b5563;line-height:1.7;">请打开 <code>config.js</code> 文件，填入你的 Supabase <strong>Project URL</strong> 和 <strong>anon public</strong> 钥匙，保存并上传到 GitHub 后刷新本页面即可使用。</p>
      </div>`;
    return;
  }

  const SUPABASE_URL = window.TEAMHUB_CONFIG.SUPABASE_URL.replace(/\/+$/, '');
  const SUPABASE_KEY = window.TEAMHUB_CONFIG.SUPABASE_ANON_KEY.trim();
  const IS_JWT_KEY = SUPABASE_KEY.split('.').length === 3;
  const BUCKET = 'deliverables';
  const TOKEN_KEY = 'teamhub_static_token';

  function authHeaders(extra = {}) {
    const h = { apikey: SUPABASE_KEY, ...extra };
    if (IS_JWT_KEY) h.Authorization = `Bearer ${SUPABASE_KEY}`;
    return h;
  }

  function encodeStoragePath(p) {
    return String(p).split('/').map(seg => encodeURIComponent(seg)).join('/');
  }

  async function storageUpload(storagePath, fileObj) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeStoragePath(storagePath)}`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': fileObj.type || 'application/octet-stream',
        'x-upsert': 'false'
      }),
      body: fileObj
    });
    if (!res.ok) {
      let msg = `云端上传失败 (${res.status})`;
      try { const j = await res.json(); msg = j.message || j.error || msg; } catch {}
      throw new Error(msg);
    }
  }

  async function storageCreateSignedUrl(storagePath, expiresIn = 3600, downloadName = null) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${encodeStoragePath(storagePath)}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ expiresIn })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.signedURL) {
      throw new Error(j.message || j.error || `获取文件链接失败 (${res.status})`);
    }
    let fullUrl = j.signedURL.startsWith('http')
      ? j.signedURL
      : `${SUPABASE_URL}/storage/v1${j.signedURL.startsWith('/') ? '' : '/'}${j.signedURL}`;
    if (downloadName) {
      fullUrl += (fullUrl.includes('?') ? '&' : '?') + 'download=' + encodeURIComponent(downloadName);
    }
    return fullUrl;
  }

  async function storageRemove(paths) {
    if (!paths || !paths.length) return;
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
      method: 'DELETE',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: paths })
    });
  }

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    user: null,
    users: [],
    docs: [],
    ideas: [],
    folders: [],
    activeTab: 'docs',
    ideaFilter: 'all',
    ideaSearch: '',
    folderFilter: 'all',
    inboxFilter: 'all',
    inboxMember: 'auto',
    folderViewMode: 'dir',
    folderMemberFilter: 'all',
    openDocId: null,
    openIdeaId: null,
    openFolderId: null,
    aiSettings: null
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtSize(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('#toast-container').appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  async function rpc(fnName, params = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data && (data.message || data.error_description || data.error || data.hint)) || `操作失败 (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function avatarHtml(user, small = false) {
    if (!user) return `<span class="avatar ${small ? 'avatar-sm' : ''}" style="background:#6b7280">?</span>`;
    const ch = (user.name || user.username || '?').slice(0, 1);
    return `<span class="avatar ${small ? 'avatar-sm' : ''}" style="background:${esc(user.avatarColor || '#2563EB')}">${esc(ch)}</span>`;
  }

  const IDEA_STATUS = {
    discussing: { label: '讨论中', cls: 'pill-blue' },
    approved: { label: '已立项', cls: 'pill-green' },
    archived: { label: '已归档', cls: 'pill-neutral' }
  };

  const STANCE_MAP = {
    support: { label: '👍 赞同', cls: 'pill-green' },
    suggestion: { label: '💡 补充建议', cls: 'pill-blue' },
    concern: { label: '⚠️ 有风险', cls: 'pill-amber' },
    neutral: { label: '💬 观点', cls: 'pill-neutral' }
  };

  const FOLDER_STATUS = {
    in_progress: { label: '进行中', cls: 'pill-blue' },
    submitted: { label: '待验收', cls: 'pill-amber' },
    revision_needed: { label: '需修改', cls: 'pill-red' },
    approved: { label: '已通过', cls: 'pill-green' }
  };

  function initTheme() {
    const saved = localStorage.getItem('teamhub_theme_v2') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    $('#theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('teamhub_theme_v2', next);
    });
  }

  async function loadAllData() {
    const data = await rpc('th_get_dashboard', { p_token: state.token });
    state.users = data.users || [];
    state.docs = data.docs || [];
    state.ideas = data.ideas || [];
    state.folders = data.folders || [];
    try {
      state.aiSettings = await rpc('th_get_ai_settings', { p_token: state.token });
    } catch {
      state.aiSettings = null;
    }
    renderBadges();
    renderActiveTab();
  }

  function renderBadges() {
    const b0 = $('#nav-docs-badge');
    if (b0) {
      b0.textContent = state.docs.length;
      b0.classList.toggle('hidden', state.docs.length === 0);
    }

    const unreadCount = state.ideas.filter(i => !i.isReadByMe && i.status !== 'archived').length;
    const b1 = $('#nav-unread-badge');
    b1.textContent = unreadCount;
    b1.classList.toggle('hidden', unreadCount === 0);

    const pendingFolders = state.user.role === 'owner'
      ? state.folders.filter(f => f.status === 'submitted').length
      : state.folders.filter(f => f.isAssignedToMe && f.status !== 'approved').length;
    const b2 = $('#nav-folder-badge');
    b2.textContent = pendingFolders;
    b2.classList.toggle('hidden', pendingFolders === 0);

    const isOwner = state.user.role === 'owner';
    const rejectMailCount = state.folders.filter(f => {
      if (f.status !== 'revision_needed') return false;
      if (isOwner) return true;
      return f.isAssignedToMe || (f.files || []).some(file => file.uploaderId === state.user.id);
    }).length;
    const b3 = $('#nav-inbox-badge');
    if (b3) {
      b3.textContent = rejectMailCount;
      b3.classList.toggle('hidden', rejectMailCount === 0);
    }
  }

  function renderActiveTab() {
    $$('.tab-panel').forEach(p => p.classList.add('hidden'));
    $(`#tab-${state.activeTab}`).classList.remove('hidden');
    $$('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === state.activeTab));

    if (state.activeTab === 'docs') renderDocs();
    if (state.activeTab === 'ideas') renderIdeas();
    if (state.activeTab === 'folders') renderFolders();
    if (state.activeTab === 'inbox') renderInbox();
    if (state.activeTab === 'team') renderTeam();
  }

  function renderInbox() {
    const listEl = $('#inbox-list');
    const memberBar = $('#inbox-member-bar');
    if (!listEl) return;
    const isOwner = state.user.role === 'owner';
    if (state.inboxMember === 'auto') {
      state.inboxMember = isOwner ? 'all' : state.user.id;
    }

    // 成员视角切换栏（负责人可按成员查谁手上有打回件；普通成员默认只看自己）
    if (memberBar) {
      const activeUsers = state.users.filter(u => u.active !== false);
      memberBar.innerHTML = `
        <button type="button" class="member-pill ${state.inboxMember === state.user.id ? 'active' : ''}" data-inbox-member="${esc(state.user.id)}">📬 我的邮箱</button>
        ${isOwner ? `<button type="button" class="member-pill ${state.inboxMember === 'all' ? 'active' : ''}" data-inbox-member="all">🌐 全队总览</button>` : ''}
        ${isOwner ? activeUsers.filter(u => u.id !== state.user.id).map(u => `
          <button type="button" class="member-pill ${state.inboxMember === u.id ? 'active' : ''}" data-inbox-member="${esc(u.id)}">
            ${avatarHtml(u, true)}<span>${esc(u.name)}</span>
          </button>
        `).join('') : ''}
      `;
      memberBar.querySelectorAll('[data-inbox-member]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.inboxMember = btn.dataset.inboxMember;
          renderInbox();
        });
      });
    }

    const mails = [];
    for (const f of state.folders) {
      const revs = f.reviews || [];
      if (!revs.length) continue;
      // 收集本任务涉及的所有成员（指派负责人 + 实际上传过文件的署名成员）
      const involvedMap = new Map();
      (f.assignees || []).forEach(u => involvedMap.set(u.id, u));
      (f.files || []).forEach(file => {
        const uid = file.uploaderId || file.uploader?.id;
        if (uid && !involvedMap.has(uid)) {
          involvedMap.set(uid, file.uploader || { id: uid, name: '成员', avatarColor: '#64748b' });
        }
      });
      const involvedIds = Array.from(involvedMap.keys());
      const involvedUsers = Array.from(involvedMap.values());

      if (state.inboxMember !== 'all' && !involvedIds.includes(state.inboxMember)) continue;

      const latest = revs[0];
      const isReject = latest.action !== 'approve';
      if (state.inboxFilter === 'reject' && !isReject) continue;
      if (state.inboxFilter === 'approve' && isReject) continue;

      mails.push({ folder: f, review: latest, isReject, involvedUsers, totalReviews: revs.length });
    }

    // 优先把「打回待修改」排最前面，其次按时间倒序
    mails.sort((a, b) => {
      if (a.isReject !== b.isReject) return a.isReject ? -1 : 1;
      return new Date(b.review.createdAt || 0) - new Date(a.review.createdAt || 0);
    });

    if (!mails.length) {
      listEl.innerHTML = `<div class="empty-state">📭 当前收件箱空空如也，没有待处理的打回通知！</div>`;
      return;
    }

    listEl.innerHTML = mails.map(m => {
      const isAi = /^\[(?:🤖|🎨|🎬|📋|🧠)/.test(m.review.comment || '');
      const senderName = isAi ? 'AI 自动验收官' : (m.review.reviewer?.name || '管理员');
      return `
        <article class="inbox-mail-card ${m.isReject ? 'is-reject' : 'is-approve'}">
          <div class="inbox-mail-top">
            <div class="inbox-mail-title">
              <span class="pill ${m.isReject ? 'pill-red' : 'pill-green'}">${m.isReject ? '🔴 需修改打回' : '✅ 已通过放行'}</span>
              <span>📁 ${esc(m.folder.name)}</span>
            </div>
            <div class="meta-group">
              <span style="font-size:12px;color:var(--text-secondary);">${fmtDate(m.review.createdAt)}</span>
              <button type="button" class="btn ${m.isReject ? 'btn-primary' : 'btn-secondary'} btn-sm" data-open-mail-folder="${esc(m.folder.id)}">
                ${m.isReject ? '✏️ 立即前往修改' : '📂 打开查看'}
              </button>
            </div>
          </div>
          <div class="inbox-mail-body">${esc(m.review.comment || '无附加意见')}</div>
          <div class="inbox-mail-footer">
            <div class="meta-group">
              <span>发件人：<strong>${esc(senderName)}</strong></span>
              <span>· 涉及署名成员：</span>
              ${m.involvedUsers.length
                ? m.involvedUsers.map(u => `<span class="uploader-sig-badge" style="margin-left:0;">${avatarHtml(u, true)}<span>${esc(u.name)}</span></span>`).join('')
                : '<span>暂无</span>'}
            </div>
            <span>共 ${m.totalReviews} 条往来记录</span>
          </div>
        </article>
      `;
    }).join('');

    listEl.querySelectorAll('[data-open-mail-folder]').forEach(btn => {
      btn.addEventListener('click', () => {
        openFolderDetail(btn.dataset.openMailFolder);
      });
    });
  }

  function renderMarkdown(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    let out = [];
    let inCode = false;
    let codeBuf = [];
    let inUl = false;
    let inOl = false;
    let tableRows = [];

    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    const flushLists = () => {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    };
    const flushTable = () => {
      if (!tableRows.length) return;
      const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const headers = parseRow(tableRows[0]);
      let start = 1;
      if (tableRows.length > 1 && /^[\s|:-]+$/.test(tableRows[1])) start = 2;
      let html = '<table><thead><tr>' + headers.map(h => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
      for (let i = start; i < tableRows.length; i++) {
        const cells = parseRow(tableRows[i]);
        html += '<tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
      }
      html += '</tbody></table>';
      out.push(html);
      tableRows = [];
    };

    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed.startsWith('```')) {
        flushLists(); flushTable();
        if (!inCode) { inCode = true; codeBuf = []; }
        else { out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`); inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(raw); continue; }

      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        flushLists();
        tableRows.push(trimmed);
        continue;
      } else { flushTable(); }

      if (!trimmed) { flushLists(); continue; }
      if (/^---+$/.test(trimmed)) { flushLists(); continue; }

      const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (hMatch) {
        flushLists();
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${inline(hMatch[2])}</h${lvl}>`);
        continue;
      }
      if (trimmed.startsWith('> ')) {
        flushLists();
        out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*]\s+(.*)$/);
      if (ulMatch) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${inline(ulMatch[1])}</li>`);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
      if (olMatch) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push(`<li>${inline(olMatch[1])}</li>`);
        continue;
      }
      flushLists();
      out.push(`<p>${inline(raw)}</p>`);
    }
    if (inCode) out.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
    flushLists(); flushTable();
    return out.join('');
  }

  function renderDocs() {
    const list = $('#docs-list');
    if (!list) return;
    if (!state.docs.length) {
      list.innerHTML = `<div class="empty-state">暂无全局规范文档。管理员可点击右上角「新建规范文档」或执行初始化脚本导入。</div>`;
      return;
    }
    list.innerHTML = state.docs.map(doc => {
      const editors = (doc.editableUsernames || []).map(u => `@${u}`).join(' / ');
      const permText = doc.canEdit
        ? '✏️ 你可在线编辑'
        : (editors ? `👀 全员只读 · 授权编辑：${editors}` : '👀 全员只读');
      const excerpt = String(doc.content || '').replace(/[#>*`|]/g, '').slice(0, 140);
      return `
        <article class="doc-card" data-doc-id="${esc(doc.id)}">
          <div class="doc-head">
            <div class="doc-title">📘 ${esc(doc.title)}</div>
            <span class="pill ${doc.canEdit ? 'pill-green' : 'pill-blue'}">${esc(doc.category || '全局规范')}</span>
          </div>
          <div class="doc-excerpt">${esc(excerpt)}...</div>
          <div class="doc-meta">
            <span>${esc(permText)}</span>
            <span>${doc.updatedBy ? `${esc(doc.updatedBy.name)} 更新于 ` : ''}${fmtDate(doc.updatedAt)}</span>
          </div>
        </article>`;
    }).join('');

    $$('.doc-card').forEach(card => {
      card.addEventListener('click', () => openDocDetail(card.dataset.docId));
    });
  }

  function openDocDetail(docId, isEditing = false) {
    const doc = state.docs.find(d => d.id === docId);
    if (!doc) return;
    state.openDocId = docId;
    state.openIdeaId = null;
    state.openFolderId = null;
    renderDocDrawer(doc, isEditing);
    openDrawer();
  }

  function renderDocDrawer(doc, isEditing = false) {
    const editors = (doc.editableUsernames || []).map(u => `@${u}`).join('、');
    $('#drawer-title').textContent = `📘 ${doc.title}`;
    $('#drawer-body').innerHTML = `
      <div class="meta-group" style="justify-content:space-between;">
        <div class="meta-group">
          <span class="pill pill-blue">${esc(doc.category || '全局规范')}</span>
          <span class="pill ${doc.canEdit ? 'pill-green' : 'pill-neutral'}">${doc.canEdit ? '✏️ 你有编辑权限' : '👀 全员只读'}</span>
          ${editors ? `<span class="pill pill-purple">授权编辑：管理员 / ${esc(editors)}</span>` : ''}
        </div>
        <div class="meta-group">
          ${!isEditing ? `<button class="btn btn-secondary btn-sm" id="btn-doc-copy">复制全文</button>` : ''}
          ${!isEditing ? `<button class="btn btn-secondary btn-sm" id="btn-doc-dl">下载 .md</button>` : ''}
          ${doc.canEdit && !isEditing ? `<button class="btn btn-primary btn-sm" id="btn-doc-edit">✏️ 在线编辑</button>` : ''}
        </div>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);">
        最后更新：${doc.updatedBy ? esc(doc.updatedBy.name) : '管理员'} · ${fmtDate(doc.updatedAt)}
      </div>
      ${isEditing ? `
        <form id="doc-edit-form" class="form-stack">
          <div class="field">
            <label>文档标题</label>
            <input id="doc-edit-title" type="text" value="${esc(doc.title)}" ${state.user.role === 'owner' ? '' : 'readonly'} />
          </div>
          <div class="field">
            <label>Markdown 正文（保存后全员实时同步）</label>
            <textarea id="doc-edit-content" class="doc-editor-textarea" required>${esc(doc.content)}</textarea>
          </div>
          <div class="meta-group">
            <button type="submit" class="btn btn-primary">💾 保存修改</button>
            <button type="button" class="btn btn-secondary" id="btn-doc-cancel">取消</button>
          </div>
        </form>
      ` : `<div class="md-body">${renderMarkdown(doc.content)}</div>`}
    `;

    $('#btn-doc-copy')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(doc.content || '');
        toast('已复制完整规范内容');
      } catch { toast('复制失败，请手动选中复制'); }
    });
    $('#btn-doc-dl')?.addEventListener('click', () => {
      const blob = new Blob([doc.content || ''], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    });
    $('#btn-doc-edit')?.addEventListener('click', () => renderDocDrawer(doc, true));
    $('#btn-doc-cancel')?.addEventListener('click', () => renderDocDrawer(doc, false));
    $('#doc-edit-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
      try {
        await rpc('th_save_doc', {
          p_token: state.token,
          p_doc_id: doc.id,
          p_title: $('#doc-edit-title').value,
          p_content: $('#doc-edit-content').value
        });
        await loadAllData();
        openDocDetail(doc.id, false);
        toast('全局规范已保存并同步给全队！');
      } catch (e) {
        toast(e.message);
        if (btn) { btn.disabled = false; btn.textContent = '💾 保存修改'; }
      }
    });
  }

  function openNewDocModal() {
    openModal('新建全局规范文档', `
      <form id="new-doc-form" class="form-stack">
        <div class="field">
          <label>文档标题</label>
          <input id="nd-title" type="text" placeholder="例如：01 全局提示词与负面词 v3" required />
        </div>
        <div class="form-row">
          <div class="field">
            <label>分类标签</label>
            <input id="nd-cat" type="text" value="全局规范" />
          </div>
          <div class="field">
            <label>授权可编辑账号（逗号分隔）</label>
            <input id="nd-editors" type="text" placeholder="例如：wcy, lj" />
          </div>
        </div>
        <div class="field">
          <label>Markdown 正文</label>
          <textarea id="nd-content" style="min-height:180px;" required></textarea>
        </div>
        <button type="submit" class="btn btn-primary btn-full">发布到全局规范</button>
      </form>
    `);
    $('#new-doc-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const editors = $('#nd-editors').value.split(/[,，\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
      try {
        await rpc('th_create_doc', {
          p_token: state.token,
          p_title: $('#nd-title').value,
          p_category: $('#nd-cat').value,
          p_content: $('#nd-content').value,
          p_editable_usernames: editors
        });
        closeModal();
        await loadAllData();
        toast('全局规范已发布');
      } catch (e) { toast(e.message); }
    });
  }

  function renderIdeas() {
    const list = $('#ideas-list');
    const q = state.ideaSearch.trim().toLowerCase();
    const filtered = state.ideas.filter(idea => {
      if (state.ideaFilter === 'unread' && idea.isReadByMe) return false;
      if (state.ideaFilter === 'discussing' && idea.status !== 'discussing') return false;
      if (state.ideaFilter === 'approved' && idea.status !== 'approved') return false;
      if (q) {
        const hay = `${idea.title} ${idea.content} ${(idea.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      list.innerHTML = `<div class="empty-state">暂无符合条件的想法，点击右上角「发布新想法」开始讨论吧。</div>`;
      return;
    }

    list.innerHTML = filtered.map(idea => {
      const st = IDEA_STATUS[idea.status] || IDEA_STATUS.discussing;
      const tagsHtml = (idea.tags || []).map(t => `<span class="pill pill-neutral">#${esc(t)}</span>`).join('');
      const folderBadge = idea.linkedFolders?.length
        ? `<span class="pill pill-purple">📁 已建 ${idea.linkedFolders.length} 个干活文件夹</span>` : '';
      return `
        <article class="idea-card ${idea.isReadByMe ? '' : 'unread'}" data-idea-id="${esc(idea.id)}">
          <div class="idea-top">
            <div class="idea-title-row">
              ${idea.isReadByMe ? '' : '<span class="unread-dot" title="你尚未标记已读"></span>'}
              ${idea.pinned ? '<span class="pill pill-amber">📌 置顶</span>' : ''}
              <span class="idea-title">${esc(idea.title)}</span>
            </div>
            <span class="pill ${st.cls}">${st.label}</span>
          </div>
          <div class="idea-excerpt">${esc(idea.content)}</div>
          <div class="idea-footer">
            <div class="meta-group">
              ${avatarHtml(idea.author, true)}
              <span>${esc(idea.author?.name || '未知')}</span>
              <span>· ${fmtDate(idea.createdAt)}</span>
              ${tagsHtml}
              ${folderBadge}
            </div>
            <div class="meta-group">
              <span class="pill ${idea.readCount === idea.totalMembers ? 'pill-green' : 'pill-blue'}">
                👁 已读 ${idea.readCount}/${idea.totalMembers}
              </span>
              <span class="pill pill-neutral">💬 ${idea.commentCount} 条观点</span>
            </div>
          </div>
        </article>
      `;
    }).join('');

    list.querySelectorAll('.idea-card').forEach(card => {
      card.addEventListener('click', () => openIdeaDetail(card.dataset.ideaId));
    });
  }

  function openIdeaDetail(ideaId) {
    state.openIdeaId = ideaId;
    state.openFolderId = null;
    const idea = state.ideas.find(i => i.id === ideaId);
    if (!idea) return;
    renderIdeaDrawer(idea);
    openDrawer();
  }

  function renderIdeaDrawer(idea) {
    const isOwner = state.user.role === 'owner';
    const isAuthor = idea.authorId === state.user.id;
    const st = IDEA_STATUS[idea.status] || IDEA_STATUS.discussing;

    $('#drawer-title').textContent = idea.title;
    $('#drawer-body').innerHTML = `
      <div class="meta-group" style="justify-content:space-between;">
        <div class="meta-group">
          ${avatarHtml(idea.author, true)}
          <strong>${esc(idea.author?.name || '未知')}</strong>
          <span style="color:var(--text-secondary);font-size:13px;">发布于 ${fmtDate(idea.createdAt)}</span>
          <span class="pill ${st.cls}">${st.label}</span>
        </div>
        <div class="meta-group">
          ${isOwner ? `<button class="btn btn-primary btn-sm" id="btn-idea-to-folder">📁 立项并分配干活文件夹</button>` : ''}
          ${isOwner ? `<button class="btn btn-secondary btn-sm" id="btn-idea-pin">${idea.pinned ? '取消置顶' : '置顶'}</button>` : ''}
          ${(isOwner || isAuthor) ? `<button class="btn btn-danger btn-sm" id="btn-idea-delete">删除</button>` : ''}
        </div>
      </div>

      <div class="content-box">${esc(idea.content)}</div>

      ${idea.linkedFolders?.length ? `
        <div class="meta-group">
          <span style="font-size:13px;color:var(--text-secondary);">关联干活文件夹：</span>
          ${idea.linkedFolders.map(f => `<button class="chip-btn" data-jump-folder="${esc(f.id)}">📁 ${esc(f.name)}</button>`).join('')}
        </div>
      ` : ''}

      <div class="read-panel">
        <div class="read-header">
          <div>
            <strong>已读回执</strong>
            <span style="font-size:13px;color:var(--text-secondary);margin-left:8px;">
              ${idea.readCount} 人已读 · ${idea.unreadUsers.length} 人未读
            </span>
          </div>
          ${idea.isReadByMe
            ? `<span class="pill pill-green">✓ 你已标记已读</span>`
            : `<button class="btn btn-primary btn-sm" id="btn-mark-read">✓ 我已阅读，标记已读</button>`}
        </div>
        <div class="read-lists">
          <div class="roster-col">
            <h4>已读成员 (${idea.readUsers.length})</h4>
            <div class="roster-chips">
              ${idea.readUsers.length
                ? idea.readUsers.map(u => `<span class="roster-chip">${avatarHtml(u, true)} ${esc(u.name)}</span>`).join('')
                : '<span style="font-size:12px;color:var(--text-secondary);">暂无</span>'}
            </div>
          </div>
          <div class="roster-col">
            <h4>未读成员 (${idea.unreadUsers.length})</h4>
            <div class="roster-chips">
              ${idea.unreadUsers.length
                ? idea.unreadUsers.map(u => `<span class="roster-chip unread-chip">${avatarHtml(u, true)} ${esc(u.name)}</span>`).join('')
                : '<span class="pill pill-green">全员已读 🎉</span>'}
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 style="font-size:15px;margin-bottom:12px;">各方观点 (${idea.comments.length})</h3>
        <form id="comment-form" class="form-stack" style="margin-bottom:16px;">
          <div class="form-row" style="grid-template-columns:160px 1fr;">
            <select id="comment-stance">
              <option value="neutral">💬 普通观点</option>
              <option value="support">👍 赞同推进</option>
              <option value="suggestion">💡 补充建议</option>
              <option value="concern">⚠️ 提醒风险</option>
            </select>
            <input id="comment-input" type="text" placeholder="写下你的观点、补充或建议..." required />
          </div>
          <div style="display:flex;justify-content:flex-end;">
            <button type="submit" class="btn btn-primary btn-sm">发表观点（自动标为已读）</button>
          </div>
        </form>
        <div class="comment-list">
          ${idea.comments.length ? idea.comments.map(c => {
            const sm = STANCE_MAP[c.stance] || STANCE_MAP.neutral;
            return `
              <div class="comment-item">
                <div class="comment-head">
                  <div class="meta-group">
                    ${avatarHtml(c.author, true)}
                    <strong>${esc(c.author?.name || '未知')}</strong>
                    <span class="pill ${sm.cls}">${sm.label}</span>
                  </div>
                  <div class="review-card-right">
                    <span>${fmtDate(c.createdAt)}</span>
                    ${(isOwner || c.author?.id === state.user.id || c.authorId === state.user.id)
                      ? `<button type="button" class="btn-del-tiny" data-del-comment="${esc(c.id)}">删除</button>` : ''}
                  </div>
                </div>
                <div class="comment-body" style="white-space:pre-wrap;">${esc(c.content)}</div>
              </div>
            `;
          }).join('') : '<div style="font-size:13px;color:var(--text-secondary);">还没有人发表观点，来写第一条吧。</div>'}
        </div>
      </div>
    `;

    $('#btn-mark-read')?.addEventListener('click', async () => {
      try {
        await rpc('th_mark_read', { p_token: state.token, p_idea_id: idea.id });
        await loadAllData();
        openIdeaDetail(idea.id);
        toast('已标记为已读');
      } catch (e) { toast(e.message); }
    });

    $('#comment-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const content = $('#comment-input').value.trim();
      const stance = $('#comment-stance').value;
      if (!content) return;
      try {
        await rpc('th_add_comment', {
          p_token: state.token,
          p_idea_id: idea.id,
          p_stance: stance,
          p_content: content
        });
        await loadAllData();
        openIdeaDetail(idea.id);
        toast('观点已发布');
      } catch (e) { toast(e.message); }
    });

    $$('[data-del-comment]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确定删除这条回复吗？')) return;
        try {
          await rpc('th_delete_idea_comment', {
            p_token: state.token,
            p_comment_id: btn.dataset.delComment
          });
          await loadAllData();
          openIdeaDetail(idea.id);
          toast('回复已删除');
        } catch (e) {
          toast('删除失败（请先运行 supabase-upgrade-delete-replies.sql）：' + e.message);
        }
      });
    });

    $('#btn-idea-pin')?.addEventListener('click', async () => {
      try {
        await rpc('th_update_idea', {
          p_token: state.token,
          p_idea_id: idea.id,
          p_pinned: !idea.pinned,
          p_status: idea.status
        });
        await loadAllData();
        openIdeaDetail(idea.id);
      } catch (e) { toast(e.message); }
    });

    $('#btn-idea-delete')?.addEventListener('click', async () => {
      if (!confirm('确定要删除这条想法吗？删除后不可恢复。')) return;
      try {
        await rpc('th_delete_idea', { p_token: state.token, p_idea_id: idea.id });
        closeDrawer();
        await loadAllData();
        toast('已删除');
      } catch (e) { toast(e.message); }
    });

    $('#btn-idea-to-folder')?.addEventListener('click', () => {
      openCreateFolderModal({
        sourceIdeaId: idea.id,
        defaultName: `${idea.title.slice(0, 24)}-交付文件夹`,
        defaultDesc: `来源想法：${idea.title}\n请将执行成果上传到此云端文件夹。`
      });
    });

    $$('[data-jump-folder]').forEach(btn => {
      btn.addEventListener('click', () => openFolderDetail(btn.dataset.jumpFolder));
    });
  }

  function parseAiRouting(cfg) {
    const def = {
      visionModel: 'qwen3-vl-plus',
      visionKey: (cfg && cfg.geminiApiKey) ? cfg.geminiApiKey.trim() : '',
      textModel: 'qwen-max',
      textKey: '',
      secondPassEnabled: false,
      secondPassModel: 'qwen-vl-max-latest'
    };
    const raw = (cfg && cfg.geminiModel) ? String(cfg.geminiModel).trim() : '';
    if (raw.startsWith('{')) {
      try {
        const j = JSON.parse(raw);
        return {
          visionModel: j.visionModel || def.visionModel,
          visionKey: def.visionKey,
          textModel: j.textModel || def.textModel,
          textKey: (j.textKey || '').trim(),
          secondPassEnabled: Boolean(j.secondPassEnabled),
          secondPassModel: j.secondPassModel || def.secondPassModel
        };
      } catch {}
    } else if (raw) {
      def.visionModel = raw;
      if (/^glm-/i.test(raw)) def.textModel = 'glm-4-flash';
      else if (/^gemini/i.test(raw)) def.textModel = 'gemini-2.5-flash';
    }
    return def;
  }

  function encodeAiRouting(r) {
    return JSON.stringify({
      v: 2,
      visionModel: r.visionModel || 'qwen3-vl-plus',
      textModel: r.textModel || 'qwen-max',
      textKey: (r.textKey || '').trim(),
      secondPassEnabled: Boolean(r.secondPassEnabled),
      secondPassModel: r.secondPassModel || 'qwen-vl-max-latest'
    });
  }

  function detectFolderTrack(folder) {
    const id = String(folder.id || '').toLowerCase();
    const name = String(folder.name || '');
    if (id.includes('char_prop') || /02\s*人物|人物设定/.test(name)) {
      return { type: 'visual', badge: '🎨 视觉美术 AI（人物/道具）', roleName: '视觉美术 AI 验收官' };
    }
    if (id.includes('_bg') || /03\s*全景|全景背景/.test(name)) {
      return { type: 'visual', badge: '🎨 视觉美术 AI（全景空景）', roleName: '视觉美术 AI 验收官' };
    }
    if (id.includes('storyboard') || /06|分镜/.test(name)) {
      return { type: 'storyboard', badge: '🎬 分镜剧本 AI（2000镜审校）', roleName: '分镜导演 AI 验收官' };
    }
    if (id.includes('schedule') || /排期|统筹|进度/.test(name)) {
      return { type: 'schedule', badge: '📋 制片统筹 AI（排期审校）', roleName: '制片统筹 AI 验收官' };
    }
    const imgCount = (folder.files || []).filter(isImageFile).length;
    if (imgCount > 0) return { type: 'visual', badge: '🎨 视觉美术 AI', roleName: '视觉美术 AI 验收官' };
    return { type: 'text', badge: '🧠 综合文档 AI', roleName: '综合文档 AI 验收官' };
  }

  function renderFolders() {
    const list = $('#folders-list');
    const isOwner = state.user.role === 'owner';

    // 渲染顶部「导演总控驾驶舱」
    const oldCockpit = $('#studio-cockpit');
    if (oldCockpit) oldCockpit.remove();
    const oldBanner = $('#batch-scan-banner');
    if (oldBanner) oldBanner.remove();

    const total = state.folders.length;
    const approvedCnt = state.folders.filter(f => f.status === 'approved').length;
    const submittedList = state.folders.filter(f => f.status === 'submitted');
    const rejectCnt = state.folders.filter(f => f.status === 'revision_needed').length;
    const totalFiles = state.folders.reduce((s, f) => s + (f.files?.length || 0), 0);
    const pct = total ? Math.round((approvedCnt / total) * 100) : 0;

    const cockpit = document.createElement('div');
    cockpit.id = 'studio-cockpit';
    cockpit.className = 'studio-cockpit';
    cockpit.innerHTML = `
      <div class="cockpit-top">
        <div class="cockpit-title">🎬 《沙漏：借命》导演总控驾驶舱</div>
        <div class="meta-group">
          ${isOwner && submittedList.length ? `<button type="button" class="btn btn-ai btn-sm" id="btn-batch-ai-scan">🚀 一键 AI 巡检全部待验收 (${submittedList.length})</button>` : ''}
          ${isOwner && !submittedList.length ? `<span class="pill pill-green">✓ 当前无积压待验收</span>` : ''}
        </div>
      </div>
      <div class="cockpit-kpis">
        <div class="kpi-tile"><div class="kpi-num">${total}</div><div class="kpi-label">总任务模块</div></div>
        <div class="kpi-tile"><div class="kpi-num" style="color:var(--green);">${approvedCnt}</div><div class="kpi-label">已通过放行</div></div>
        <div class="kpi-tile"><div class="kpi-num" style="color:var(--amber);">${submittedList.length}</div><div class="kpi-label">待 AI 验收</div></div>
        <div class="kpi-tile"><div class="kpi-num" style="color:var(--red);">${rejectCnt}</div><div class="kpi-label">打回修改中</div></div>
        <div class="kpi-tile"><div class="kpi-num" style="color:var(--accent);">${totalFiles}</div><div class="kpi-label">云端资产总数</div></div>
      </div>
      <div class="cockpit-bar-wrap">
        <span>全片阶段通关进度</span>
        <div class="cockpit-bar"><div class="cockpit-bar-fill" style="width:${pct}%"></div></div>
        <strong style="color:var(--text);">${pct}%</strong>
      </div>
    `;
    const filterBar = $('#tab-folders .filter-bar');
    if (filterBar) filterBar.insertAdjacentElement('beforebegin', cockpit);

    $('#btn-batch-ai-scan')?.addEventListener('click', async () => {
      const targets = state.folders.filter(f => f.status === 'submitted');
      if (!targets.length) { toast('目前没有待验收任务'); return; }
      const btn = $('#btn-batch-ai-scan');
      if (btn) { btn.disabled = true; btn.textContent = '🚀 正在按工种调度 AI 巡检中...'; }

      let banner = $('#batch-scan-banner');
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'batch-scan-banner';
        banner.className = 'batch-scan-banner';
        cockpit.insertAdjacentElement('afterend', banner);
      }

      const logs = [];
      for (let i = 0; i < targets.length; i++) {
        const f = targets[i];
        const tr = detectFolderTrack(f);
        banner.innerHTML = `<strong>🤖 正在批量巡检 (${i + 1}/${targets.length})：${esc(f.name)}</strong><div style="color:var(--text-secondary);">已分派专职模型：${esc(tr.badge)}</div>${logs.length ? `<div style="white-space:pre-wrap;margin-top:4px;">${esc(logs.join('\n'))}</div>` : ''}`;
        const outcome = await runAiAutoReview(f, { triggeredByUpload: false, silentDrawer: true });
        logs.push(`${outcome?.passed ? '✅ 通过' : '↩️ 打回'} · ${f.name}（${tr.roleName}）`);
      }
      await loadAllData();
      const b2 = document.createElement('div');
      b2.id = 'batch-scan-banner';
      b2.className = 'batch-scan-banner';
      b2.innerHTML = `<strong>✅ 全部 ${targets.length} 个待验收任务已巡检完毕！</strong><div style="white-space:pre-wrap;">${esc(logs.join('\n'))}</div>`;
      $('#studio-cockpit')?.insertAdjacentElement('afterend', b2);
      toast(`批量巡检完成：共处理 ${targets.length} 个任务！`);
    });

    const filtered = state.folders.filter(f => {
      if (state.folderFilter === 'mine' && !f.isAssignedToMe) return false;
      if (state.folderFilter === 'submitted' && f.status !== 'submitted') return false;
      if (state.folderFilter === 'approved' && f.status !== 'approved') return false;
      return true;
    });

    if (!filtered.length) {
      list.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">暂无干活文件夹。${isOwner ? '点击右上角「新建干活文件夹」给成员分配任务吧。' : '目前还没有分配给你的任务文件夹。'}</div>`;
      return;
    }

    list.innerHTML = filtered.map(f => {
      const st = FOLDER_STATUS[f.status] || FOLDER_STATUS.in_progress;
      const track = detectFolderTrack(f);
      return `
        <article class="folder-card" data-folder-id="${esc(f.id)}">
          <div class="folder-head">
            <div class="folder-name">📁 ${esc(f.name)}</div>
            <span class="pill ${st.cls}">${st.label}</span>
          </div>
          <div class="folder-desc">${esc(f.description || '暂无任务说明')}</div>
          <div class="meta-group">
            <span class="ai-role-badge">${esc(track.badge)}</span>
            ${f.dueDate ? `<span class="pill pill-amber">⏰ 截止 ${esc(f.dueDate)}</span>` : ''}
          </div>
          <div class="folder-meta">
            <div class="avatar-stack">
              <span>负责：</span>
              ${f.assignees.length
                ? f.assignees.map(u => `${avatarHtml(u, true)}<span>${esc(u.name)}</span>`).join('')
                : '<span>未指派</span>'}
            </div>
            <span>☁️ ${f.files.length} 个云端文件</span>
          </div>
        </article>
      `;
    }).join('');

    list.querySelectorAll('.folder-card').forEach(card => {
      card.addEventListener('click', () => openFolderDetail(card.dataset.folderId));
    });
  }

  function openFolderDetail(folderId) {
    state.openFolderId = folderId;
    state.openIdeaId = null;
    const folder = state.folders.find(f => f.id === folderId);
    if (!folder) return;
    renderFolderDrawer(folder);
    openDrawer();
  }

  async function openCloudFile(storagePath, originalName, inline = false) {
    try {
      const signedUrl = await storageCreateSignedUrl(storagePath, 3600, inline ? null : originalName);
      window.open(signedUrl, '_blank');
    } catch (e) {
      toast('获取文件链接失败：' + (e.message || '请稍后重试'));
    }
  }

  const SHALOU_SPECS = {
    char_prop: {
      label: '【任务1】02 人物设定图 + 04 道具与特效（应交 28 项）',
      expectRatio: 16 / 9,
      ratioTolerance: 0.16,
      minWidth: 1280,
      items: [
        { code: 'C01', name: '陆衍·人形' },
        { code: 'C02', name: '陆衍·沙漏·标准态' },
        { code: 'C03', name: '陆衍·沙漏·半褪初态' },
        { code: 'C04', name: '陆衍·沙漏·半褪盐封态' },
        { code: 'C05', name: '陆衍·沙漏·洗白新生态' },
        { code: 'C06', name: '缺牙' },
        { code: 'C07', name: '沈望·逆纹（完整态）' },
        { code: 'C07B', name: '沈望·破壳态' },
        { code: 'C08', name: '小满' },
        { code: 'C09', name: '银背小虫群与卵囊' },
        { code: 'C10', name: '周牧' },
        { code: 'C11', name: '小穗（1982）' },
        { code: 'C12', name: '幼年沙漏' },
        { code: 'P01', name: '旧空壳与空壳残片' },
        { code: 'P02', name: '沈望的红头绳' },
        { code: 'P03', name: '缺牙的断牙' },
        { code: 'P04', name: '鸣沙井心·返形水' },
        { code: 'P05', name: '锈铁皮罐与空银壳' },
        { code: 'P06', name: '放映机、胶片与旧幕布' },
        { code: 'P07', name: '绿枝与红头绳' },
        { code: 'P08', name: '盐蝗' },
        { code: 'P09', name: '盐蝎' },
        { code: 'P10', name: '沙蚤与蜉蝣' },
        { code: 'V01', name: '白潮·盐潮' },
        { code: 'V02', name: '盐雾·盐粉' },
        { code: 'V03', name: '盐晶生长/盐壳' },
        { code: 'V04', name: '清泉春水' },
        { code: 'V05', name: '井心蓝金水光' }
      ],
      visionRule: '这是3D动画电影《沙漏：借命》的人物设定图(C01-C12/C07B)、道具小生物(P01-P10)及特效材质参考(V01-V05)。严格审查：1) 人物/道具设定图应为干净的中性浅灰底或设定展示底、主体清晰无严重肢体畸形或穿模；2) 画面中不能有无关水印、大段乱码文字或AI生成Logo；3) 画风需符合写实电影级3D微距质感，不能出现廉价二次元/Q版/现代霓虹风格。'
    },
    bg: {
      label: '【任务2】03 全景背景图母图（应交 42 张）',
      expectRatio: 16 / 9,
      ratioTolerance: 0.16,
      minWidth: 1280,
      items: [
        { code: 'BG01', name: '根结·旧壳屋檐｜晨' },
        { code: 'BG02', name: '根结外坡·盐地｜正午' },
        { code: 'BG03', name: '根结后坡·旧坑｜午后' },
        { code: 'BG04', name: '根结·旧壳屋檐｜黄昏' },
        { code: 'BG05', name: '根脊·白潮｜黄昏' },
        { code: 'BG06', name: '背风沙脊｜夜' },
        { code: 'BG07', name: '盐滩｜日' },
        { code: 'BG08', name: '盐溪与盐笋｜日' },
        { code: 'BG09', name: '兽骨腔｜傍晚' },
        { code: 'BG10', name: '盐脊·井影｜日落前' },
        { code: 'BG11', name: '盐雾坡｜风起' },
        { code: 'BG12', name: '倒漏斗·入口螺旋｜暮' },
        { code: 'BG13', name: '倒漏斗·内室｜夜' },
        { code: 'BG14', name: '倒漏斗·杂物角｜晨' },
        { code: 'BG15', name: '倒漏斗外·盐原裂缝｜日' },
        { code: 'BG16', name: '盐柱林｜日' },
        { code: 'BG17', name: '骨川入口·巨肋长廊｜日' },
        { code: 'BG18', name: '骨川·脊椎桥｜日' },
        { code: 'BG19', name: '骨川下·沙隙泉｜午' },
        { code: 'BG20', name: '骨川出口·高坡｜傍晚' },
        { code: 'BG21', name: '鸣沙井·第一层台阶｜暮' },
        { code: 'BG22', name: '鸣沙井·井台圆石｜暮' },
        { code: 'BG23', name: '鸣沙井·井口战斗区｜暮→夜' },
        { code: 'BG24', name: '鸣沙井·井沿｜夜' },
        { code: 'BG25', name: '地下白盐洞｜夜' },
        { code: 'BG26', name: '盐洞裂隙·空壳壁｜夜' },
        { code: 'BG27', name: '地下根室·旧蜕场｜夜' },
        { code: 'BG28', name: '地下根室·根壁画｜夜' },
        { code: 'BG29', name: '地下育虫室·银色摇篮｜夜' },
        { code: 'BG30', name: '育虫室·光壁虫梯｜夜' },
        { code: 'BG31', name: '鸣沙井·井心晶石｜夜' },
        { code: 'BG32', name: '井心·还沙根脉｜夜' },
        { code: 'BG33', name: '井心·春水暴雨｜夜' },
        { code: 'BG34', name: '根结·复苏新土｜晨' },
        { code: 'BG35', name: '根结顶·天光｜晨' },
        { code: 'BG36', name: '根结·旧壳新芽｜日' },
        { code: 'BG37', name: '旧壳后·两个土堆｜黄昏' },
        { code: 'BG38', name: '根结外坡·月下新坑｜夜' },
        { code: 'BG39', name: '沙海上空·春汛全景｜日' },
        { code: 'BGM01', name: '人间回忆·沙漠科考营地｜白日' },
        { code: 'BGM02', name: '一九八二·公社露天电影｜夜' },
        { code: 'BGM03', name: '人间回忆·白热沙丘与无线电｜日' }
      ],
      visionRule: '这是3D动画电影《沙漏：借命》的全景背景母图(BG01-BG39正片纯空景 + BGM01-BGM03人间回忆背景板)。严格审查：1) 必须是无人物、无主角/沙漏虫出现的纯空景（如画面中出现明显人物或角色，必须判不通过）；2) 不能有文字、水印、UI边框、拼贴分格；3) 画风需符合电影级写实3D沙漠盐碱地/地下盐洞/1982胶片回忆质感，构图大气居中适合后续裁切。'
    }
  };

  function detectFolderSpec(folder) {
    const id = String(folder.id || '').toLowerCase();
    const name = String(folder.name || '');
    if (id.includes('char_prop') || /02\s*人物|人物设定/.test(name)) return SHALOU_SPECS.char_prop;
    if (id.includes('_bg') || /03\s*全景|全景背景/.test(name)) return SHALOU_SPECS.bg;
    return null;
  }

  function matchAssetCode(filename, spec) {
    if (!spec) return null;
    const base = String(filename || '').split('/').pop().toUpperCase();
    // 优先匹配更长编号（如 C07B 优先于 C07，BGM01 优先于 BG01）
    const sorted = [...spec.items].sort((a, b) => b.code.length - a.code.length);
    for (const item of sorted) {
      const m = item.code.match(/^([A-Z]+)(0?)(\d+)([A-Z]?)$/);
      if (!m) continue;
      const [, prefix, zero, num, suffix] = m;
      const numPat = zero ? `0?${num}` : num;
      const re = new RegExp(`(?:^|[^A-Z0-9])${prefix}[-_\\s]?${numPat}${suffix}(?![A-Z0-9])`, 'i');
      if (re.test(base)) return item;
    }
    return null;
  }

  function isImageFile(file) {
    return /^image\//i.test(file.mimeType || '') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.originalName || '');
  }

  async function inspectImageFile(file, needBase64) {
    const signedUrl = await storageCreateSignedUrl(file.storagePath, 1800, null);
    const res = await fetch(signedUrl);
    if (!res.ok) throw new Error(`读取图片失败 (${res.status})`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片解码失败'));
        el.src = objUrl;
      });
      const width = img.naturalWidth || 0;
      const height = img.naturalHeight || 0;
      let base64 = null;
      if (needBase64 && width > 0 && height > 0) {
        const maxSide = 768;
        const scale = Math.min(1, maxSide / Math.max(width, height));
        const cw = Math.max(1, Math.round(width * scale));
        const ch = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, cw, ch);
        base64 = canvas.toDataURL('image/jpeg', 0.72).split(',')[1];
      }
      return { width, height, ratio: height ? width / height : 0, base64 };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  async function callOpenAICompatSingleImage(endpoint, providerName, apiKey, model, item, spec, globalRuleText) {
    const prompt = [
      '你是3D动画电影《沙漏：借命》的总导演AI验收官，请严格审查这张图片。',
      `文件名：${item.file.originalName}${item.asset ? `（对应编号 ${item.asset.code} ${item.asset.name}）` : ''}`,
      spec ? `【专项标准】${spec.visionRule}` : '【专项标准】检查画面清晰度、无乱码水印、符合任务要求。',
      globalRuleText ? `【全局规范摘要】${globalRuleText.slice(0, 800)}` : '',
      '请严格只输出一个 JSON 对象，不要输出任何 Markdown 或多余文字：',
      '{"pass":true或false,"issue":"如果pass为true填空字符串，如果pass为false用一句简明中文指出具体违规问题及修改要求"}'
    ].filter(Boolean).join('\n');

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${item.meta.base64}` } },
            { type: 'text', text: prompt }
          ]
        }]
      })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(j?.error?.message || j?.message || `${providerName} API 调用失败 (${res.status})`);
    }
    const rawText = j?.choices?.[0]?.message?.content || '{}';
    const match = rawText.match(/\{[\s\S]*\}/);
    let parsed = { pass: true, issue: '' };
    try { parsed = JSON.parse(match ? match[0] : rawText); } catch {
      if (/不通过|不合格|违规|打回|出现人物|水印/.test(rawText)) {
        parsed = { pass: false, issue: rawText.slice(0, 120) };
      }
    }
    return {
      filename: item.file.originalName,
      pass: parsed.pass !== false,
      issue: parsed.issue || ''
    };
  }

  async function callGeminiVisionBatch(apiKey, model, batchItems, spec, globalRuleText) {
    const m = String(model || 'qwen3-vl-plus');
    if (/^(glm-|qwen)/i.test(m)) {
      const isQwen = /^qwen/i.test(m);
      const endpoint = isQwen
        ? 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
        : 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
      const providerName = isQwen ? '通义千问' : '智谱';
      const out = [];
      const concurrency = 3;
      for (let i = 0; i < batchItems.length; i += concurrency) {
        const sub = batchItems.slice(i, i + concurrency);
        const res = await Promise.all(sub.map(it => callOpenAICompatSingleImage(endpoint, providerName, apiKey, m, it, spec, globalRuleText)));
        out.push(...res);
      }
      return out;
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || 'gemini-2.5-flash')}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const manifest = batchItems.map((it, idx) => `${idx + 1}. 文件名: ${it.file.originalName}${it.asset ? `（对应编号 ${it.asset.code} ${it.asset.name}）` : ''}`).join('\n');
    const prompt = [
      '你是3D动画电影《沙漏：借命》的总导演AI验收官，请严格逐张审查以下图片。',
      spec ? `【专项标准】${spec.visionRule}` : '【专项标准】检查画面清晰度、无乱码水印、符合任务要求。',
      globalRuleText ? `【全局规范摘要】${globalRuleText.slice(0, 1200)}` : '',
      '【本批待审图片顺序】',
      manifest,
      '请严格只输出 JSON 数组，不要输出任何 Markdown 代码块或多余文字。格式如下：',
      '[{"filename":"原文件名","pass":true或false,"issue":"如果pass为true填空字符串，如果pass为false用一句简明中文指出具体违规问题及修改要求"}]'
    ].filter(Boolean).join('\n');

    const parts = [{ text: prompt }];
    for (const it of batchItems) {
      parts.push({ text: `图片：${it.file.originalName}` });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: it.meta.base64 } });
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
      })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(j?.error?.message || `Gemini API 调用失败 (${res.status})`);
    }
    const rawText = j?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  }

  function isTextDocFile(file) {
    return /^text\//i.test(file.mimeType || '') || /json|csv|markdown/i.test(file.mimeType || '') || /\.(md|txt|csv|tsv|json|yaml|yml|srt|ass)$/i.test(file.originalName || '');
  }

  async function readTextFileSnippet(file, maxChars = 4200) {
    const signedUrl = await storageCreateSignedUrl(file.storagePath, 1800, null);
    const res = await fetch(signedUrl);
    if (!res.ok) throw new Error(`读取文档失败 (${res.status})`);
    const txt = await res.text();
    return txt.length > maxChars ? `${txt.slice(0, maxChars)}\n...（后略，共 ${txt.length} 字）` : txt;
  }

  async function callTextAiModel(apiKey, model, systemPrompt, userPrompt) {
    const m = String(model || 'qwen-max');
    if (/^(glm-|qwen)/i.test(m)) {
      const isQwen = /^qwen/i.test(m);
      const endpoint = isQwen
        ? 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
        : 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
      const providerName = isQwen ? '通义千问' : '智谱';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: m,
          temperature: 0.15,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(j?.error?.message || j?.message || `${providerName} 文本审校 API 调用失败 (${res.status})`);
      }
      const rawText = j?.choices?.[0]?.message?.content || '{}';
      const match = rawText.match(/\{[\s\S]*\}/);
      let parsed = { pass: true, summary: rawText.slice(0, 160), issues: [], suggestions: [] };
      try { parsed = JSON.parse(match ? match[0] : rawText); } catch {
        if (/不通过|不合格|打回|缺失|严重问题/.test(rawText)) {
          parsed = { pass: false, summary: rawText.slice(0, 160), issues: [rawText.slice(0, 220)], suggestions: [] };
        }
      }
      return parsed;
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
        generationConfig: { temperature: 0.15, responseMimeType: 'application/json' }
      })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error?.message || `Gemini 文本审校 API 调用失败 (${res.status})`);
    const rawText = j?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    return JSON.parse(cleaned);
  }

  async function runAiAutoReview(folder, { triggeredByUpload = false, silentDrawer = false } = {}) {
    const panel = silentDrawer ? null : $('#ai-review-panel');
    const btnAi = silentDrawer ? null : $('#btn-ai-review');
    if (btnAi) btnAi.disabled = true;

    const setProgress = (pct, title, logText, verdictCls = '') => {
      if (!panel) return;
      panel.classList.remove('hidden');
      panel.innerHTML = `
        <div class="ai-review-box ${verdictCls}">
          <div class="ai-review-head">
            <strong>🤖 ${esc(title)}</strong>
            <span style="font-size:12px;color:var(--text-secondary);">${Math.round(pct)}%</span>
          </div>
          <div class="ai-progress-track"><div class="ai-progress-bar" style="width:${Math.min(100, Math.max(0, pct))}%"></div></div>
          <div class="ai-log">${esc(logText)}</div>
          <div id="ai-review-actions" class="meta-group hidden"></div>
        </div>
      `;
    };

    try {
      const files = folder.files || [];
      const imgFiles = files.filter(isImageFile);
      const docFiles = files.filter(isTextDocFile);
      const spec = detectFolderSpec(folder);
      const track = detectFolderTrack(folder);
      const cfg = state.aiSettings || {};
      const routing = parseAiRouting(cfg);
      const hasVisionKey = Boolean(routing.visionKey);
      const activeTextKey = routing.textKey || routing.visionKey;
      const hasTextKey = Boolean(activeTextKey);

      if (!files.length) {
        const emptyMsg = '当前文件夹内没有任何已上传文件。';
        setProgress(100, '文件夹为空，无法验收', emptyMsg, 'ai-verdict-fail');
        if (btnAi) btnAi.disabled = false;
        return { passed: false, fullReport: emptyMsg };
      }

      const globalDoc = state.docs.find(d => /01|全局提示词/.test(d.title || ''));
      const globalRuleText = globalDoc ? globalDoc.content : '';
      const issues = [];
      const warnings = [];
      let specialistModelUsed = '';
      let aiAuditSummary = '';
      let secondPassSummary = '';

      if (track.type === 'visual' || imgFiles.length > 0) {
        specialistModelUsed = hasVisionKey ? routing.visionModel : '本地硬指标质检引擎';
        setProgress(10, `第 1 关 [${track.roleName}]：正在核对文件数量与资产编号...`, `共检测到 ${files.length} 个云端文件（其中图片 ${imgFiles.length} 张）。`);

        const matchedMap = new Map();
        const duplicates = [];
        const unrecognized = [];

        if (spec) {
          for (const f of imgFiles) {
            const hit = matchAssetCode(f.originalName, spec);
            if (!hit) {
              unrecognized.push(f.originalName);
            } else if (matchedMap.has(hit.code)) {
              duplicates.push(`${hit.code}（${f.originalName}）`);
            } else {
              matchedMap.set(hit.code, f);
            }
          }
          const missing = spec.items.filter(it => !matchedMap.has(it.code));
          if (missing.length) {
            issues.push(`【缺图 ${missing.length} 项】应交 ${spec.items.length} 项，当前仅匹配到 ${matchedMap.size} 项：\n` +
              missing.map(m => `  - 缺 ${m.code}：${m.name}`).join('\n'));
          }
          if (duplicates.length) {
            warnings.push(`【重复编号 ${duplicates.length} 个】${duplicates.slice(0, 8).join('、')}`);
          }
          if (unrecognized.length) {
            warnings.push(`【未识别编号的文件 ${unrecognized.length} 个】请按标准编号命名（如 BG01_xxx.png / C01_xxx.png）：${unrecognized.slice(0, 8).join('、')}${unrecognized.length > 8 ? ' 等' : ''}`);
          }
        }

        const inspected = [];
        const badRatio = [];
        const lowRes = [];
        const batchConcurrency = 6;
        for (let i = 0; i < imgFiles.length; i += batchConcurrency) {
          const slice = imgFiles.slice(i, i + batchConcurrency);
          const pct = 15 + Math.round(((i + slice.length) / Math.max(1, imgFiles.length)) * (hasVisionKey ? 30 : 75));
          setProgress(pct, `第 1 关：正在检测图片比例与清晰度 (${Math.min(i + slice.length, imgFiles.length)}/${imgFiles.length})...`,
            `已检测 ${i}/${imgFiles.length} 张图片...`);
          const results = await Promise.all(slice.map(async (f) => {
            try {
              const meta = await inspectImageFile(f, hasVisionKey);
              const asset = spec ? matchAssetCode(f.originalName, spec) : null;
              if (spec && meta.width > 0 && meta.height > 0) {
                if (Math.abs(meta.ratio - spec.expectRatio) > spec.ratioTolerance) {
                  badRatio.push(`${f.originalName}（实测 ${meta.width}×${meta.height}，非 16:9）`);
                } else if (meta.width < spec.minWidth) {
                  lowRes.push(`${f.originalName}（${meta.width}×${meta.height}，低于 ${spec.minWidth}px 清晰度建议）`);
                }
              }
              return { file: f, asset, meta };
            } catch (err) {
              issues.push(`【图片无法读取】${f.originalName}：${err.message}`);
              return null;
            }
          }));
          results.filter(Boolean).forEach(r => inspected.push(r));
        }

        if (badRatio.length) {
          issues.push(`【画面比例不符 16:9（${badRatio.length} 张）】\n` + badRatio.map(s => `  - ${s}`).join('\n'));
        }
        if (lowRes.length) {
          warnings.push(`【分辨率偏低提醒（${lowRes.length} 张）】` + lowRes.slice(0, 6).join('、'));
        }

        aiAuditSummary = '未配置视觉 AI API Key，本次仅执行了第 1 关硬指标质检（数量/编号/16:9比例/清晰度）。';
        const visionFails = [];
        if (hasVisionKey && inspected.length) {
          const visionBatchSize = 6;
          let checkedCount = 0;
          for (let i = 0; i < inspected.length; i += visionBatchSize) {
            const batch = inspected.slice(i, i + visionBatchSize);
            const pct = 48 + Math.round(((i + batch.length) / inspected.length) * 32);
            setProgress(pct, `第 2 关 [${track.roleName}]：正在逐张看图审片 (${Math.min(i + batch.length, inspected.length)}/${inspected.length})...`,
              `专职视觉模型：${routing.visionModel}\n当前已审完 ${checkedCount}/${inspected.length} 张，已发现 ${visionFails.length} 张画面问题...`);
            try {
              const verdicts = await callGeminiVisionBatch(routing.visionKey, routing.visionModel, batch, spec, globalRuleText);
              checkedCount += batch.length;
              for (const v of verdicts) {
                if (v && v.pass === false) {
                  visionFails.push(`${v.filename || '未命名图片'}：${v.issue || '不符合画面规范'}`);
                }
              }
            } catch (err) {
              warnings.push(`【视觉 AI 审片中断】${err.message}`);
              break;
            }
          }
          if (visionFails.length) {
            issues.push(`【视觉美术 AI 审片不通过（${visionFails.length} 张）】\n` + visionFails.map(s => `  - ${s}`).join('\n'));
            aiAuditSummary = `${routing.visionModel} 已逐张审完 ${checkedCount} 张图，发现 ${visionFails.length} 张画面不合规。`;
          } else if (checkedCount > 0) {
            aiAuditSummary = `${routing.visionModel} 已逐张审完 ${checkedCount} 张图，画面内容与画风全部合格！`;
          }
        }

        // 第 3 关：双 AI 严苛二审复核（仅当初审全部通过且开启二审开关时触发）
        if (routing.secondPassEnabled && hasVisionKey && issues.length === 0 && inspected.length > 0) {
          setProgress(84, `第 3 关 [双 AI 二审复核官]：正在抽检终审...`, `二审复核模型：${routing.secondPassModel}\n初审已通过，正在执行第二轮严苛终审复核...`);
          try {
            const sample = inspected.slice(0, 6);
            const strictSpec = spec
              ? { ...spec, visionRule: `【双 AI 二审严苛终审模式】请以电影级院线导演的最高标准复核以下图片，重点抓穿模、人物误入空景、水印乱码、画风割裂：${spec.visionRule}` }
              : { visionRule: '【双 AI 二审严苛终审模式】请以最高电影制作标准复核画面清晰度、风格统一性与构图合理性。' };
            const spModel = routing.secondPassModel || 'qwen-vl-max-latest';
            if (/vl|4v|4\.6v|gemini/i.test(spModel)) {
              const v2 = await callGeminiVisionBatch(routing.visionKey, spModel, sample, strictSpec, globalRuleText);
              const spFails = v2.filter(v => v && v.pass === false).map(v => `${v.filename || '图片'}：${v.issue || '二审复核未通过'}`);
              if (spFails.length) {
                issues.push(`【⚖️ 双 AI 二审复核驳回（${spModel}）】\n` + spFails.map(s => `  - ${s}`).join('\n'));
                secondPassSummary = `二审模型 ${spModel} 抽检 ${sample.length} 张图，发现 ${spFails.length} 处瑕疵并驳回。`;
              } else {
                secondPassSummary = `二审模型 ${spModel} 抽检复核 ${sample.length} 张图全部通过，双 AI 联签放行！`;
              }
            } else {
              const spRes = await callTextAiModel(activeTextKey, spModel,
                '你是3D动画电影《沙漏：借命》的双 AI 二审复核总导演。根据初审报告与文件清单决定是否最终放行。只输出 JSON：{"pass":true/false,"summary":"一句话结论","issues":["若有驳回理由列在此"]}',
                `任务：${folder.name}\n初审结论：${aiAuditSummary}\n文件清单：${files.map(f => f.originalName).join('、')}\n提醒项：${warnings.join('；') || '无'}`);
              if (spRes?.pass === false) {
                issues.push(`【⚖️ 双 AI 二审复核驳回（${spModel}）】${spRes.summary || (spRes.issues || []).join('；') || '二审未通过'}`);
                secondPassSummary = `二审模型 ${spModel} 复核驳回：${spRes.summary || '请按清单修正'}`;
              } else {
                secondPassSummary = `二审模型 ${spModel} 复核通过：${spRes?.summary || '双 AI 联签放行！'}`;
              }
            }
          } catch (err) {
            warnings.push(`【二审复核跳过】${err.message}`);
          }
        }
      } else {
        // 非视觉赛道：分镜剧本 AI / 制片排期 AI / 综合文档 AI
        specialistModelUsed = hasTextKey ? routing.textModel : '基础文件完整性检测';
        setProgress(22, `第 1 关 [${track.roleName}]：正在读取并解析云端文档...`, `共检测到 ${files.length} 个云端文件（可直读文本文档 ${docFiles.length} 份）。`);

        const snippets = [];
        const targetDocs = docFiles.slice(0, 4);
        for (let i = 0; i < targetDocs.length; i++) {
          const df = targetDocs[i];
          setProgress(28 + Math.round(((i + 1) / Math.max(1, targetDocs.length)) * 22),
            `第 1 关：正在读取文档内容 (${i + 1}/${targetDocs.length})...`, `正在读取：${df.originalName}`);
          try {
            const text = await readTextFileSnippet(df, 3800);
            snippets.push(`=== 文件：${df.originalName}（${fmtSize(df.sizeBytes)}）===\n${text}`);
          } catch (err) {
            warnings.push(`【文档读取提示】${df.originalName}：${err.message}`);
          }
        }

        if (!hasTextKey) {
          aiAuditSummary = '未配置文本 AI API Key，本次仅核对文件已上传；配置阿里云百炼/智谱 Key 后可自动深审分镜与排期内容。';
        } else {
          setProgress(58, `第 2 关 [${track.roleName}]：正在深度审校内容...`,
            `专职推理模型：${routing.textModel}\n正在对照《沙漏：借命》制作规范逐项审查...`);
          const rolePrompts = {
            storyboard: '你是3D动画电影《沙漏：借命》的分镜总导演 AI 验收官。严格审查上传的分镜脚本/提示词文档：1) 结构是否符合 3 秒分镜与 8 段 60 场 / 2000 镜规划方向；2) 镜头编号、景别/运镜、画面动作描述、人物与场景资产编号(C01-C12/BG01-BG39)是否清晰连贯；3) 是否存在明显乱码、大片空缺、敷衍占位或严重排版错乱。',
            schedule: '你是3D动画电影《沙漏：借命》的制片统筹 AI 验收官。严格审查上传的排期与进度统筹文档：1) 是否明确列出各任务模块（人物道具/全景背景/3秒分镜/成片剪辑）的起止时间与里程碑节点；2) 责任人分工是否清晰无遗漏；3) 任务前后依赖与缓冲周期是否合理可执行。',
            text: '你是3D动画电影《沙漏：借命》的综合文档 AI 验收官。请对照任务要求严格审校提交的文档内容是否完整、条理清晰、无严重错误或敷衍占位。'
          };
          const sysPrompt = (rolePrompts[track.type] || rolePrompts.text) +
            '\n请严格只输出一个 JSON 对象，不要输出任何 Markdown 代码块：{"pass":true或false,"summary":"一句话总评","issues":["必须修改的硬伤，若pass为true则为空数组"],"suggestions":["可优化建议，最多3条"]}';
          const userPayload = [
            `【任务名称】${folder.name}`,
            `【任务要求】${folder.description || '按项目规范交付'}`,
            `【已上传全部文件列表（共 ${files.length} 个）】${files.map(f => `${f.originalName} (${fmtSize(f.sizeBytes)})`).join('、')}`,
            globalRuleText ? `【全局制作规范摘要】${globalRuleText.slice(0, 900)}` : '',
            snippets.length ? `【抽取文档正文预览】\n${snippets.join('\n\n')}` : '（注：本次上传文件为非纯文本格式，请结合文件名、数量与任务要求进行规范审查。）'
          ].filter(Boolean).join('\n\n');

          try {
            const verdict = await callTextAiModel(activeTextKey, routing.textModel, sysPrompt, userPayload);
            aiAuditSummary = `${routing.textModel} 审校结论：${verdict.summary || (verdict.pass !== false ? '内容达标' : '发现需修改问题')}`;
            if (Array.isArray(verdict.issues) && verdict.issues.length) {
              issues.push(`【${track.roleName} 审查不通过（${routing.textModel}）】\n` + verdict.issues.map(s => `  - ${s}`).join('\n'));
            } else if (verdict.pass === false) {
              issues.push(`【${track.roleName} 审查不通过（${routing.textModel}）】${verdict.summary || '请按规范修订后重交'}`);
            }
            if (Array.isArray(verdict.suggestions) && verdict.suggestions.length) {
              warnings.push(`【AI 优化建议】\n` + verdict.suggestions.map(s => `  - ${s}`).join('\n'));
            }
          } catch (err) {
            warnings.push(`【文本 AI 审校中断】${err.message}`);
            aiAuditSummary = `文本模型 ${routing.textModel} 调用中断：${err.message}`;
          }

          // 双 AI 二审复核（文本赛道）
          if (routing.secondPassEnabled && issues.length === 0) {
            const spModel = routing.secondPassModel || 'qwen-max';
            setProgress(84, `第 3 关 [双 AI 二审复核官]：正在执行终审复核...`, `二审复核模型：${spModel}`);
            try {
              const spVerdict = await callTextAiModel(activeTextKey, spModel,
                '你是3D动画电影《沙漏：借命》的双 AI 二审复核总导演。请对初审已通过的文档进行更严苛的逻辑与规范终审，专门排查漏项、前后矛盾与敷衍内容。严格只输出 JSON：{"pass":true或false,"summary":"一句话终审结论","issues":["驳回理由，若通过则为空数组"]}',
                `【初审结论】${aiAuditSummary}\n\n${userPayload}`);
              if (spVerdict?.pass === false || (Array.isArray(spVerdict?.issues) && spVerdict.issues.length)) {
                const spList = Array.isArray(spVerdict.issues) && spVerdict.issues.length ? spVerdict.issues : [spVerdict.summary || '二审复核未通过'];
                issues.push(`【⚖️ 双 AI 二审复核驳回（${spModel}）】\n` + spList.map(s => `  - ${s}`).join('\n'));
                secondPassSummary = `二审模型 ${spModel} 复核驳回：${spVerdict.summary || '请按清单修正'}`;
              } else {
                secondPassSummary = `二审模型 ${spModel} 复核通过：${spVerdict?.summary || '双 AI 联签放行！'}`;
              }
            } catch (err) {
              warnings.push(`【二审复核跳过】${err.message}`);
            }
          }
        }
      }

      const passed = issues.length === 0;
      const reportLines = [
        `[${track.badge} · ${passed ? '✓ 验收通过' : '↩ 打回修改'}]`,
        spec ? `核查标准：${spec.label}` : `核查对象：${folder.name}`,
        `执行模型：${specialistModelUsed}${routing.secondPassEnabled ? ` + 二审 ${routing.secondPassModel}` : ''}`,
        `文件统计：共 ${files.length} 个云端文件（图片 ${imgFiles.length} 张 / 文档 ${docFiles.length} 份）`,
        `初审结论：${aiAuditSummary}`
      ];
      if (secondPassSummary) {
        reportLines.push(`二审复核：${secondPassSummary}`);
      }
      if (issues.length) {
        reportLines.push('', '❌ 必须修改项：', ...issues);
      }
      if (warnings.length) {
        reportLines.push('', '⚠️ 优化建议：', ...warnings);
      }
      if (passed) {
        reportLines.push('', '✅ 专职 AI 审校全部达标，自动放行进入下一步！');
      }
      const fullReport = reportLines.join('\n');

      const shouldApply = state.user.role === 'owner' || cfg.autoApplyDecision !== false;
      let appliedText = '';
      if (shouldApply) {
        setProgress(95, '正在写入验收结论并推送个人微信通知...', fullReport, passed ? 'ai-verdict-pass' : 'ai-verdict-fail');
        try {
          const res = await rpc('th_ai_review_folder', {
            p_token: state.token,
            p_folder_id: folder.id,
            p_action: passed ? 'approve' : 'reject',
            p_comment: fullReport
          });
          appliedText = res?.notified ? '（已自动更新状态并推送个人微信）' : '（已自动更新网页状态）';
        } catch (err) {
          if (state.user.role === 'owner') {
            await rpc('th_review_folder', {
              p_token: state.token,
              p_folder_id: folder.id,
              p_action: passed ? 'approve' : 'reject',
              p_comment: fullReport
            });
            appliedText = '（已自动更新网页状态；运行 SQL v2 后可开启微信推送）';
          } else {
            appliedText = `（自动落库提示：${err.message}）`;
          }
        }
        if (!silentDrawer) {
          await loadAllData();
          const refreshed = state.folders.find(f => f.id === folder.id);
          if (refreshed) renderFolderDrawer(refreshed);
        }
      }

      if (!silentDrawer) {
        const finalTitle = `${passed ? '✅ AI 验收通过（允许下一步）' : '↩️ AI 已自动打回修改'}${appliedText}`;
        setProgress(100, finalTitle, fullReport, passed ? 'ai-verdict-pass' : 'ai-verdict-fail');

        const wechatCopy = `【TeamHub 多AI验收通报】\n任务：${folder.name}\n专职AI：${track.roleName}（${specialistModelUsed}）\n结论：${passed ? '✅ 验收通过，允许进入下一步' : '↩️ 已打回修改，请打开 TeamHub 按清单补齐/重做'}\n详情：${issues.length ? issues[0].split('\n').slice(0, 6).join('\n') : '全部达标！'}\n网址：${window.location.href.split('#')[0].split('?')[0]}`;
        const actBox = $('#ai-review-actions');
        if (actBox) {
          actBox.classList.remove('hidden');
          actBox.innerHTML = `<button type="button" class="btn btn-secondary btn-sm" id="btn-copy-ai-report">📋 复制微信群通报文案</button>`;
          $('#btn-copy-ai-report')?.addEventListener('click', () => {
            navigator.clipboard?.writeText(wechatCopy);
            toast('已复制微信群通报文案，直接粘贴发群里即可');
          });
        }
        if (!triggeredByUpload) {
          toast(passed ? `${track.roleName}：验收通过！` : `${track.roleName}：已自动打回并写好修改清单`);
        }
      }
      return { passed, fullReport };
    } catch (e) {
      setProgress(100, 'AI 验收运行出错', e.message || '未知错误', 'ai-verdict-fail');
      if (!silentDrawer) toast('AI 验收失败：' + (e.message || '请稍后重试'));
      return { passed: false, fullReport: e.message || 'AI 验收运行出错' };
    } finally {
      const b = silentDrawer ? null : $('#btn-ai-review');
      if (b) b.disabled = false;
    }
  }

  function splitFilePath(origName, folderName) {
    const raw = String(origName || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const idx = raw.lastIndexOf('/');
    if (idx > 0) {
      return { dir: raw.slice(0, idx), base: raw.slice(idx + 1) };
    }
    return { dir: `项目专属根目录（${String(folderName || '主目录').slice(0, 14)}）`, base: raw };
  }

  function renderFolderDrawer(folder) {
    const isOwner = state.user.role === 'owner';
    const st = FOLDER_STATUS[folder.status] || FOLDER_STATUS.in_progress;
    const allFiles = folder.files || [];
    const reviews = folder.reviews || [];

    // 统计本项目的上传成员（用于专属署名筛选与分组）
    const uploaderMap = new Map();
    for (const f of allFiles) {
      const uid = f.uploaderId || f.uploader?.id || 'unknown';
      if (!uploaderMap.has(uid)) {
        uploaderMap.set(uid, {
          id: uid,
          user: f.uploader || { id: uid, name: '未知成员', avatarColor: '#64748b' },
          count: 0
        });
      }
      uploaderMap.get(uid).count++;
    }
    const uploaders = Array.from(uploaderMap.values());
    if (state.folderMemberFilter !== 'all' && !uploaderMap.has(state.folderMemberFilter)) {
      state.folderMemberFilter = 'all';
    }

    // 收集已存在的子文件夹路径（用于上传时快速点选）
    const existingDirs = Array.from(new Set(
      allFiles.map(f => {
        const raw = String(f.originalName || '').replace(/\\/g, '/').replace(/^\/+/, '');
        const idx = raw.lastIndexOf('/');
        return idx > 0 ? raw.slice(0, idx) : '';
      }).filter(Boolean)
    ));

    const visibleFiles = state.folderMemberFilter === 'all'
      ? allFiles
      : allFiles.filter(f => (f.uploaderId || f.uploader?.id || 'unknown') === state.folderMemberFilter);

    const renderFileRow = (file, showShortName = true) => {
      const canDel = isOwner || file.uploaderId === state.user.id;
      const previewable = /^(image\/|video\/|audio\/|application\/pdf|text\/)/.test(file.mimeType || '');
      const sp = splitFilePath(file.originalName, folder.name);
      const displayTitle = showShortName ? sp.base : file.originalName;
      const uploaderObj = file.uploader || { name: '未知', avatarColor: '#64748b' };
      return `
        <div class="file-row">
          <div class="file-info">
            <div class="file-name">
              <span class="pill pill-blue" style="margin-right:6px;">v${file.version}</span>
              ${esc(displayTitle)}
              <span class="uploader-sig-badge" title="上传人专属署名">
                ${avatarHtml(uploaderObj, true)}
                <span>${esc(uploaderObj.name || '未知')}</span>
              </span>
            </div>
            <div class="file-sub">
              ${!showShortName ? '' : `目录：${esc(sp.dir)} · `}上传于 ${fmtDate(file.uploadedAt)} · ${fmtSize(file.size)}
              ${file.note ? ` · 备注：${esc(file.note)}` : ''}
            </div>
          </div>
          <div class="file-actions">
            ${previewable ? `<button class="btn btn-secondary btn-sm" data-preview-path="${esc(file.storagePath)}" data-orig="${esc(file.originalName)}">预览</button>` : ''}
            <button class="btn btn-secondary btn-sm" data-dl-path="${esc(file.storagePath)}" data-orig="${esc(file.originalName)}">下载</button>
            ${canDel ? `<button class="btn btn-danger btn-sm" data-del-file="${esc(file.id)}" data-del-path="${esc(file.storagePath)}">删</button>` : ''}
          </div>
        </div>
      `;
    };

    const renderGroupedFiles = () => {
      if (!visibleFiles.length) {
        return `<div style="font-size:13px;color:var(--text-secondary);padding:12px 0;">${allFiles.length ? '该成员暂未上传文件，点「全部」可查看其他人的提交。' : '文件夹还是空的，等待负责人提交成果。'}</div>`;
      }
      if (state.folderViewMode === 'member') {
        const byMember = new Map();
        for (const f of visibleFiles) {
          const uid = f.uploaderId || f.uploader?.id || 'unknown';
          if (!byMember.has(uid)) {
            byMember.set(uid, { user: f.uploader || { name: '未知成员', avatarColor: '#64748b' }, list: [] });
          }
          byMember.get(uid).list.push(f);
        }
        return Array.from(byMember.values()).map(g => `
          <details class="dir-group" open>
            <summary>
              <span class="meta-group">${avatarHtml(g.user, true)} <span>${esc(g.user.name || '未知')} 的专属提交</span></span>
              <span class="pill pill-neutral">${g.list.length} 个文件 ▾</span>
            </summary>
            <div class="dir-group-body">
              ${g.list.map(f => renderFileRow(f, false)).join('')}
            </div>
          </details>
        `).join('');
      }

      // 默认按项目专属子文件夹归类展示
      const byDir = new Map();
      for (const f of visibleFiles) {
        const sp = splitFilePath(f.originalName, folder.name);
        if (!byDir.has(sp.dir)) byDir.set(sp.dir, []);
        byDir.get(sp.dir).push(f);
      }
      return Array.from(byDir.entries()).map(([dirName, list]) => {
        const contributors = Array.from(new Set(list.map(x => x.uploader?.name).filter(Boolean)));
        return `
          <details class="dir-group" open>
            <summary>
              <span>📂 ${esc(dirName)}</span>
              <span class="meta-group">
                ${contributors.length ? `<span style="font-size:12px;font-weight:400;color:var(--text-secondary);">署名：${esc(contributors.join('、'))}</span>` : ''}
                <span class="pill pill-neutral">${list.length} 个文件 ▾</span>
              </span>
            </summary>
            <div class="dir-group-body">
              ${list.map(f => renderFileRow(f, true)).join('')}
            </div>
          </details>
        `;
      }).join('');
    };

    const renderOneReview = (r, isLatest) => {
      const isAi = /^\[(?:🤖|🎨|🎬|📋|🧠)/.test(r.comment || '');
      const cls = isAi ? 'review-ai' : (r.action === 'approve' ? 'review-approve' : 'review-reject');
      const canDelRev = isOwner || r.reviewer?.id === state.user.id || r.reviewerId === state.user.id;
      return `
        <div class="review-card ${cls}">
          <div class="review-card-top">
            <div class="meta-group">
              ${isAi ? '<span class="avatar avatar-sm" style="background:#4f46e5;">AI</span>' : avatarHtml(r.reviewer, true)}
              <strong>${isAi ? 'AI 自动验收官' : esc(r.reviewer?.name || '管理员')}</strong>
              <span class="pill ${r.action === 'approve' ? 'pill-green' : 'pill-red'}">
                ${r.action === 'approve' ? '✓ 验收通过' : '↩ 打回修改'}
              </span>
              ${isLatest ? '<span class="pill pill-blue">置顶最新</span>' : ''}
            </div>
            <div class="review-card-right">
              <span>${fmtDate(r.createdAt)}</span>
              ${canDelRev ? `<button type="button" class="btn-del-tiny" data-del-review="${esc(r.id)}">删除</button>` : ''}
            </div>
          </div>
          <div class="review-card-body">${esc(r.comment || '无附加意见')}</div>
        </div>
      `;
    };

    const pinnedReviewHtml = (() => {
      if (!reviews.length) return '';
      const latest = reviews[0];
      const older = reviews.slice(1);
      const isRej = latest.action !== 'approve';
      return `
        <div class="pinned-verdict-wrap">
          <div class="pinned-verdict-banner ${isRej ? 'is-reject' : 'is-approve'}">
            <div class="pinned-verdict-head">
              <strong style="font-size:14px;">${isRej ? '📌 置顶打回通知（请优先按以下意见修改）' : '📌 置顶验收结论（已通过放行）'}</strong>
              <span style="font-size:12px;color:var(--text-secondary);">共 ${reviews.length} 条验收记录</span>
            </div>
            ${renderOneReview(latest, true)}
            ${older.length ? `
              <details class="review-history-details" style="margin-top:4px;">
                <summary>
                  <span>展开更早的 ${older.length} 条历史记录</span>
                  <span>▾</span>
                </summary>
                <div class="review-history-list">
                  ${older.map(r => renderOneReview(r, false)).join('')}
                </div>
              </details>
            ` : ''}
          </div>
        </div>
      `;
    })();

    $('#drawer-title').textContent = `📁 ${folder.name}`;
    $('#drawer-body').innerHTML = `
      <div class="meta-group" style="justify-content:space-between;">
        <div class="meta-group">
          <span class="pill ${st.cls}">${st.label}</span>
          ${folder.dueDate ? `<span class="pill pill-amber">⏰ 截止 ${esc(folder.dueDate)}</span>` : ''}
          <span class="pill pill-neutral">${folder.visibility === 'assigned_only' ? '🔒 仅负责人可见' : '👀 团队只读透明'}</span>
        </div>
        ${isOwner ? `
          <div class="meta-group">
            <button class="btn btn-secondary btn-sm" id="btn-edit-folder">分配人员/设置</button>
            <button class="btn btn-danger btn-sm" id="btn-delete-folder">删除文件夹</button>
          </div>
        ` : ''}
      </div>

      ${pinnedReviewHtml}

      <div id="ai-review-panel" class="hidden"></div>

      ${isOwner ? `
        <div class="review-panel-modern">
          <div class="review-panel-head">
            <strong>👑 总负责人快速验收区</strong>
            <span style="font-size:12px;color:var(--text-secondary);">置顶操作，无需翻到底部 · 支持 AI 自动审片或手动打回</span>
          </div>
          <textarea id="review-comment" rows="2" placeholder="写下验收意见、下一步要求，或打回修改原因..."></textarea>
          <div class="review-action-bar">
            <button class="btn btn-ai btn-sm" id="btn-ai-review">🤖 一键 AI 自动验收</button>
            <div class="meta-group">
              <button class="btn btn-success btn-sm" id="btn-review-approve">✓ 验收通过（允许下一步）</button>
              <button class="btn btn-danger btn-sm" id="btn-review-reject">↩ 打回修改</button>
            </div>
          </div>
        </div>
      ` : ''}

      <div class="content-box">${esc(folder.description || '暂无任务要求说明')}</div>

      <div class="meta-group">
        <span style="font-size:13px;color:var(--text-secondary);">指派负责人：</span>
        ${folder.assignees.length
          ? folder.assignees.map(u => `<span class="roster-chip">${avatarHtml(u, true)} ${esc(u.name)}</span>`).join('')
          : '<span style="font-size:13px;color:var(--text-secondary);">尚未指派</span>'}
      </div>

      ${folder.canUpload ? `
        <div id="upload-dropzone" class="dropzone">
          <p style="font-weight:600;margin-bottom:6px;">上传到本项目专属文件夹（自动带你的专属署名：${esc(state.user.name)}）</p>
          <p style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">直接点「📂 上传整个文件夹」可完整保留本地文件夹层级；传零散文件也可在下方填一个子文件夹名归类存放（单文件上限 50 MB）</p>
          <div class="subfolder-picker-row">
            <input id="upload-subfolder" type="text" placeholder="📁 可选：归入子文件夹名（如 E01_初稿 / 角色三视图）" />
            <input id="upload-note" type="text" placeholder="📝 可选：提交说明（如 已按打回修改）" />
          </div>
          ${existingDirs.length ? `
            <div class="subfolder-quick-chips">
              <span style="font-size:11.5px;color:var(--text-secondary);align-self:center;">已有子文件夹：</span>
              ${existingDirs.slice(0, 8).map(d => `<button type="button" class="subfolder-chip" data-pick-subdir="${esc(d)}">📂 ${esc(d)}</button>`).join('')}
            </div>
          ` : ''}
          <input id="upload-input" type="file" multiple class="hidden" />
          <input id="upload-dir-input" type="file" webkitdirectory directory multiple class="hidden" />
          <div class="upload-btn-row">
            <button type="button" class="btn btn-primary btn-sm" id="btn-pick-dir">📂 上传整个文件夹（保留目录结构）</button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-pick-file">📄 选择文件上传（支持多选）</button>
          </div>
        </div>
      ` : `
        <div class="info-banner" style="margin-bottom:0;">
          <span style="font-size:13px;color:var(--text-secondary);">你当前为只读浏览视角，仅被分配的负责人和创建者可向此文件夹提交文件。</span>
        </div>
      `}

      <div>
        <div class="file-toolbar">
          <h3 style="font-size:15px;margin:0;">📂 项目专属文件库 (${allFiles.length})</h3>
          <div class="segmented" id="folder-view-mode">
            <button type="button" class="seg-btn ${state.folderViewMode === 'dir' ? 'active' : ''}" data-vmode="dir">📂 按文件夹归类</button>
            <button type="button" class="seg-btn ${state.folderViewMode === 'member' ? 'active' : ''}" data-vmode="member">👤 按成员署名分组</button>
          </div>
        </div>

        ${uploaders.length ? `
          <div class="member-filter-bar" id="folder-member-filter-bar">
            <button type="button" class="member-pill ${state.folderMemberFilter === 'all' ? 'active' : ''}" data-mfilter="all">全部成员 (${allFiles.length})</button>
            ${uploaders.map(u => `
              <button type="button" class="member-pill ${state.folderMemberFilter === u.id ? 'active' : ''}" data-mfilter="${esc(u.id)}">
                ${avatarHtml(u.user, true)}
                <span>${esc(u.user.name || '未知')} (${u.count})</span>
              </button>
            `).join('')}
          </div>
        ` : ''}

        <div class="file-list">
          ${renderGroupedFiles()}
        </div>
      </div>
    `;

    $$('[data-pick-subdir]').forEach(btn => {
      btn.addEventListener('click', () => {
        const inp = $('#upload-subfolder');
        if (inp) inp.value = btn.dataset.pickSubdir;
      });
    });

    $$('#folder-view-mode [data-vmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.folderViewMode = btn.dataset.vmode;
        renderFolderDrawer(folder);
      });
    });

    $$('#folder-member-filter-bar [data-mfilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.folderMemberFilter = btn.dataset.mfilter;
        renderFolderDrawer(folder);
      });
    });

    const doUploadBatch = async (fileList) => {
      const files = Array.from(fileList || []).filter(f => f && f.name && !f.name.startsWith('.DS_Store'));
      if (!files.length) return;
      const tooBig = files.find(f => f.size > 50 * 1024 * 1024);
      if (tooBig) {
        toast(`文件 ${tooBig.name} 超过 50 MB 上限，请压缩后再试`);
        return;
      }
      const btnFile = $('#btn-pick-file');
      const btnDir = $('#btn-pick-dir');
      if (btnFile) btnFile.disabled = true;
      if (btnDir) btnDir.disabled = true;
      const noteVal = $('#upload-note')?.value.trim() || '';
      const subDirRaw = ($('#upload-subfolder')?.value || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      try {
        for (let i = 0; i < files.length; i++) {
          const fileObj = files[i];
          if (btnDir) btnDir.textContent = `正在上传 ${i + 1}/${files.length}...`;
          const dotIdx = fileObj.name.lastIndexOf('.');
          const ext = dotIdx >= 0 ? fileObj.name.slice(dotIdx).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) : '';
          const rand = Math.random().toString(36).slice(2, 10);
          const storagePath = `${folder.id}/${Date.now()}_${rand}${ext}`;
          const relName = (fileObj.webkitRelativePath || fileObj.name).replace(/\\/g, '/').replace(/^\/+/, '');
          const displayName = subDirRaw
            ? (relName.startsWith(subDirRaw + '/') ? relName : `${subDirRaw}/${relName}`)
            : relName;

          await storageUpload(storagePath, fileObj);
          await rpc('th_add_folder_file', {
            p_token: state.token,
            p_folder_id: folder.id,
            p_orig_name: displayName,
            p_storage_path: storagePath,
            p_mime: fileObj.type || (ext === '.md' ? 'text/markdown' : 'application/octet-stream'),
            p_size: fileObj.size,
            p_note: noteVal
          });
        }
        await loadAllData();
        openFolderDetail(folder.id);
        const freshFolder = state.folders.find(f => f.id === folder.id);
        if (freshFolder && state.aiSettings?.autoReviewOnUpload) {
          toast(`已上传 ${files.length} 个文件，正在自动启动 AI 验收官核查...`);
          runAiAutoReview(freshFolder, { triggeredByUpload: true });
        } else {
          rpc('th_notify_submission', {
            p_token: state.token,
            p_folder_id: folder.id,
            p_file_count: files.length
          }).catch(() => {});
          toast(`已成功上传 ${files.length} 个文件至项目专属文件夹！`);
        }
      } catch (e) {
        toast(e.message);
        if (btnFile) { btnFile.disabled = false; btnFile.textContent = '📄 选择文件上传（支持多选）'; }
        if (btnDir) { btnDir.disabled = false; btnDir.textContent = '📂 上传整个文件夹（保留目录结构）'; }
      }
    };

    $('#btn-pick-file')?.addEventListener('click', () => $('#upload-input').click());
    $('#btn-pick-dir')?.addEventListener('click', () => $('#upload-dir-input').click());
    $('#upload-input')?.addEventListener('change', (ev) => doUploadBatch(ev.target.files));
    $('#upload-dir-input')?.addEventListener('change', (ev) => doUploadBatch(ev.target.files));

    const dz = $('#upload-dropzone');
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        if (e.dataTransfer.files?.length) doUploadBatch(e.dataTransfer.files);
      });
    }

    $$('[data-preview-path]').forEach(btn => {
      btn.addEventListener('click', () => openCloudFile(btn.dataset.previewPath, btn.dataset.orig, true));
    });
    $$('[data-dl-path]').forEach(btn => {
      btn.addEventListener('click', () => openCloudFile(btn.dataset.dlPath, btn.dataset.orig, false));
    });
    $$('[data-del-file]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确定从云端删除这个文件吗？删除后不可恢复。')) return;
        try {
          await rpc('th_delete_folder_file', {
            p_token: state.token,
            p_folder_id: folder.id,
            p_file_id: btn.dataset.delFile
          });
          await storageRemove([btn.dataset.delPath]);
          await loadAllData();
          openFolderDetail(folder.id);
          toast('文件已删除');
        } catch (e) { toast(e.message); }
      });
    });

    let reviewSubmitting = false;
    const submitReview = async (action) => {
      if (reviewSubmitting) return;
      reviewSubmitting = true;
      const btnOk = $('#btn-review-approve');
      const btnRej = $('#btn-review-reject');
      if (btnOk) btnOk.disabled = true;
      if (btnRej) btnRej.disabled = true;
      try {
        const comment = $('#review-comment')?.value.trim() || '';
        await rpc('th_review_folder', {
          p_token: state.token,
          p_folder_id: folder.id,
          p_action: action,
          p_comment: comment
        });
        await loadAllData();
        openFolderDetail(folder.id);
        toast(action === 'approve' ? '已验收通过' : '已打回修改');
      } catch (e) {
        toast(e.message);
        reviewSubmitting = false;
        if (btnOk) btnOk.disabled = false;
        if (btnRej) btnRej.disabled = false;
      }
    };
    $('#btn-ai-review')?.addEventListener('click', () => runAiAutoReview(folder, { triggeredByUpload: false }));
    $('#btn-review-approve')?.addEventListener('click', () => submitReview('approve'));
    $('#btn-review-reject')?.addEventListener('click', () => submitReview('reject'));

    $$('[data-del-review]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确定删除这条验收记录吗？')) return;
        try {
          await rpc('th_delete_folder_review', {
            p_token: state.token,
            p_review_id: btn.dataset.delReview
          });
          await loadAllData();
          openFolderDetail(folder.id);
          toast('验收记录已删除');
        } catch (e) {
          toast('删除失败（请先在 Supabase 运行 supabase-upgrade-delete-replies.sql）：' + e.message);
        }
      });
    });

    $('#btn-edit-folder')?.addEventListener('click', () => openEditFolderModal(folder));
    $('#btn-delete-folder')?.addEventListener('click', async () => {
      if (!confirm('确定删除整个干活文件夹及其内部所有云端文件吗？此操作不可撤销。')) return;
      try {
        const paths = (folder.files || []).map(f => f.storagePath).filter(Boolean);
        await rpc('th_delete_folder', { p_token: state.token, p_folder_id: folder.id });
        if (paths.length) await storageRemove(paths);
        closeDrawer();
        await loadAllData();
        toast('文件夹已删除');
      } catch (e) { toast(e.message); }
    });
  }

  function renderTeam() {
    const isOwner = state.user.role === 'owner';
    const currentUrl = window.location.href.split('#')[0].split('?')[0];

    $('#lan-info-card').innerHTML = `
      <div>
        <strong>☁️ 24 小时云端专属访问地址（免休眠 · 异地手机电脑通用）</strong>
        <div style="font-size:13px;color:var(--text-secondary);margin-top:2px;">
          把这个网址和各自账号密码发给 9 位同事，无论谁关机、身在何地，浏览器直接打开即可登录
        </div>
      </div>
      <div class="meta-group">
        <span class="lan-url">${esc(currentUrl)}</span>
        <button class="btn btn-secondary btn-sm" id="btn-copy-lan">复制网址</button>
      </div>
    `;
    $('#btn-copy-lan')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(currentUrl);
      toast('已复制云端网址');
    });

    const oldAiCard = $('#ai-settings-card');
    if (oldAiCard) oldAiCard.remove();

    if (isOwner) {
      const cfg = state.aiSettings || {
        geminiApiKey: '',
        geminiModel: 'qwen3-vl-plus',
        pushplusToken: '',
        autoReviewOnUpload: true,
        autoApplyDecision: true
      };
      const routing = parseAiRouting(cfg);
      const aiCard = document.createElement('div');
      aiCard.id = 'ai-settings-card';
      aiCard.className = 'ai-settings-card';
      aiCard.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <strong style="font-size:15px;">🤖 多 AI 专职验收官矩阵与无人值守设置（仅管理员可见）</strong>
            <div style="font-size:12.5px;color:var(--text-secondary);margin-top:2px;">
              按工种自动分派不同 AI：人物/背景图走视觉多模态 AI，分镜/排期走深度文本推理 AI；开启「双 AI 二审」后初审通过再由终审 AI 复核，全程自动放行或打回
            </div>
          </div>
          <span class="pill ${cfg.hasGeminiKey ? 'pill-green' : 'pill-amber'}">${cfg.hasGeminiKey ? '✓ 多 AI 专职矩阵已就绪' : '仅硬指标质检'}</span>
        </div>

        <div class="ai-routing-group">
          <div class="ai-routing-head">
            <strong>🎨 工种 1：视觉美术 AI（负责【任务1】人物道具 + 【任务2】全景背景图）</strong>
            <span class="pill pill-purple">第1关硬指标 + 第2关看图审片</span>
          </div>
          <div class="ai-settings-grid">
            <div class="field">
              <label>主 API Key（阿里云百炼 sk-xxx / 智谱 / Gemini，所有同平台模型自动共用）</label>
              <input id="cfg-gemini-key" type="password" value="${esc(cfg.geminiApiKey || '')}" placeholder="粘贴阿里云百炼 sk-... 密钥" autocomplete="off" />
            </div>
            <div class="field">
              <label>视觉美术审图模型</label>
              <select id="cfg-vision-model">
                <option value="qwen3-vl-plus" ${routing.visionModel === 'qwen3-vl-plus' ? 'selected' : ''}>通义千问 qwen3-vl-plus（推荐 · 阿里云百炼 · 看图精准）</option>
                <option value="qwen-vl-max-latest" ${routing.visionModel === 'qwen-vl-max-latest' ? 'selected' : ''}>通义千问 qwen-vl-max-latest（旗舰 · 严苛导演级审片）</option>
                <option value="qwen-vl-plus-latest" ${routing.visionModel === 'qwen-vl-plus-latest' ? 'selected' : ''}>通义千问 qwen-vl-plus-latest（高性价比 · 速度快）</option>
                <option value="glm-4.6v-flash" ${routing.visionModel === 'glm-4.6v-flash' ? 'selected' : ''}>智谱 glm-4.6v-flash（0元免费 · 国内直连）</option>
                <option value="glm-4v-flash" ${routing.visionModel === 'glm-4v-flash' ? 'selected' : ''}>智谱 glm-4v-flash（0元免费 · 基础版）</option>
                <option value="gemini-2.5-flash" ${routing.visionModel === 'gemini-2.5-flash' ? 'selected' : ''}>Google gemini-2.5-flash（需海外网络）</option>
                <option value="gemini-2.5-pro" ${routing.visionModel === 'gemini-2.5-pro' ? 'selected' : ''}>Google gemini-2.5-pro（需预付结算）</option>
              </select>
            </div>
          </div>
        </div>

        <div class="ai-routing-group">
          <div class="ai-routing-head">
            <strong>🎬 工种 2：分镜剧本 & 制片统筹 AI（负责【任务3】3秒分镜 + 【任务4】全片排期）</strong>
            <span class="pill pill-amber">直读 MD/TXT/CSV 文档深审</span>
          </div>
          <div class="ai-settings-grid">
            <div class="field">
              <label>文本推理审校模型</label>
              <select id="cfg-text-model">
                <option value="qwen-max" ${routing.textModel === 'qwen-max' ? 'selected' : ''}>通义千问 qwen-max（推荐 · 旗舰逻辑审校分镜/排期）</option>
                <option value="qwen-plus" ${routing.textModel === 'qwen-plus' ? 'selected' : ''}>通义千问 qwen-plus（均衡高速 · 省额度）</option>
                <option value="glm-4-flash" ${routing.textModel === 'glm-4-flash' ? 'selected' : ''}>智谱 glm-4-flash（0元免费 · 国内直连）</option>
                <option value="gemini-2.5-flash" ${routing.textModel === 'gemini-2.5-flash' ? 'selected' : ''}>Google gemini-2.5-flash（需海外网络）</option>
                <option value="gemini-2.5-pro" ${routing.textModel === 'gemini-2.5-pro' ? 'selected' : ''}>Google gemini-2.5-pro（旗舰深度推理）</option>
              </select>
            </div>
            <div class="field">
              <label>独立文本 API Key（可选 · 留空默认直接复用上方主 Key）</label>
              <input id="cfg-text-key" type="password" value="${esc(routing.textKey || '')}" placeholder="如与视觉用同一家平台，留空即可" autocomplete="off" />
            </div>
          </div>
        </div>

        <div class="ai-routing-group">
          <div class="ai-routing-head">
            <strong>⚖️ 双 AI 二审复核官（终审防漏网 · 解放你的时间）</strong>
            <span class="pill ${routing.secondPassEnabled ? 'pill-green' : 'pill-neutral'}">${routing.secondPassEnabled ? '已开启双 AI 联签' : '单 AI 初审'}</span>
          </div>
          <div class="ai-settings-checks" style="margin-bottom:4px;">
            <label><input id="cfg-second-pass-enabled" type="checkbox" ${routing.secondPassEnabled ? 'checked' : ''} /> 开启双 AI 复核：初审通过后自动交由二审模型严苛抽检，双 AI 均通过才放行，否则自动打回</label>
          </div>
          <div class="ai-settings-grid">
            <div class="field">
              <label>二审终审复核模型</label>
              <select id="cfg-second-pass-model">
                <option value="qwen-vl-max-latest" ${routing.secondPassModel === 'qwen-vl-max-latest' ? 'selected' : ''}>通义千问 qwen-vl-max-latest（推荐 · 旗舰视觉+文本终审）</option>
                <option value="qwen-max" ${routing.secondPassModel === 'qwen-max' ? 'selected' : ''}>通义千问 qwen-max（旗舰逻辑终审）</option>
                <option value="glm-4.6v-flash" ${routing.secondPassModel === 'glm-4.6v-flash' ? 'selected' : ''}>智谱 glm-4.6v-flash（0元免费终审）</option>
                <option value="gemini-2.5-pro" ${routing.secondPassModel === 'gemini-2.5-pro' ? 'selected' : ''}>Google gemini-2.5-pro（需海外网络）</option>
                <option value="gemini-2.5-flash" ${routing.secondPassModel === 'gemini-2.5-flash' ? 'selected' : ''}>Google gemini-2.5-flash（需海外网络）</option>
              </select>
            </div>
            <div class="field">
              <label>个人微信 PushPlus Token（pushplus.plus 微信扫码免费领）</label>
              <input id="cfg-pushplus-token" type="password" value="${esc(cfg.pushplusToken || '')}" placeholder="粘贴 32 位 PushPlus Token" autocomplete="off" />
            </div>
          </div>
        </div>

        <div class="ai-settings-checks">
          <label><input id="cfg-auto-upload" type="checkbox" ${cfg.autoReviewOnUpload !== false ? 'checked' : ''} /> 成员上传完成后自动触发对应工种 AI 验收</label>
          <label><input id="cfg-auto-apply" type="checkbox" ${cfg.autoApplyDecision !== false ? 'checked' : ''} /> AI 审完自动点「验收通过」或「打回修改」（无需我亲历亲为）</label>
        </div>
        <div class="meta-group">
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-ai-cfg">💾 保存多 AI 路由与微信推送配置</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-test-wechat">📱 发送测试微信通知</button>
        </div>
      `;
      $('#lan-info-card').insertAdjacentElement('afterend', aiCard);

      $('#btn-save-ai-cfg')?.addEventListener('click', async () => {
        try {
          const encodedRouting = encodeAiRouting({
            visionModel: $('#cfg-vision-model').value,
            textModel: $('#cfg-text-model').value,
            textKey: $('#cfg-text-key').value.trim(),
            secondPassEnabled: $('#cfg-second-pass-enabled').checked,
            secondPassModel: $('#cfg-second-pass-model').value
          });
          await rpc('th_save_ai_settings', {
            p_token: state.token,
            p_gemini_api_key: $('#cfg-gemini-key').value.trim(),
            p_gemini_model: encodedRouting,
            p_pushplus_token: $('#cfg-pushplus-token').value.trim(),
            p_auto_review_on_upload: $('#cfg-auto-upload').checked,
            p_auto_apply_decision: $('#cfg-auto-apply').checked
          });
          await loadAllData();
          toast('多 AI 专职验收矩阵与微信推送配置已保存到云端！');
        } catch (e) {
          toast('保存失败（请先在 Supabase 运行 supabase-upgrade-ai-review.sql）：' + e.message);
        }
      });

      $('#btn-test-wechat')?.addEventListener('click', async () => {
        try {
          await rpc('th_test_wechat_notify', { p_token: state.token });
          toast('测试消息已发往你的个人微信，请留意微信服务号弹窗！');
        } catch (e) {
          toast('测试失败：' + e.message);
        }
      });
    }

    $('#team-list').innerHTML = state.users.map(u => `
      <div class="member-card" style="${u.active ? '' : 'opacity:0.55;'}">
        <div class="member-top">
          ${avatarHtml(u)}
          <div>
            <div style="font-weight:600;font-size:15px;">
              ${esc(u.name)}
              ${u.role === 'owner' ? '<span class="pill pill-purple" style="margin-left:6px;">👑 最高权限</span>' : '<span class="pill pill-neutral" style="margin-left:6px;">成员</span>'}
            </div>
            <div style="font-size:12px;color:var(--text-secondary);">账号：${esc(u.username)} · ${esc(u.title || '团队成员')}</div>
          </div>
        </div>
        ${isOwner && u.id !== state.user.id ? `
          <div class="member-actions">
            <button class="btn btn-secondary btn-sm" data-reset-pwd="${esc(u.id)}" data-name="${esc(u.name)}">重置密码</button>
            <button class="btn btn-secondary btn-sm" data-toggle-role="${esc(u.id)}" data-role="${u.role}">
              ${u.role === 'owner' ? '降为普通成员' : '设为管理员'}
            </button>
            <button class="btn ${u.active ? 'btn-danger' : 'btn-success'} btn-sm" data-toggle-active="${esc(u.id)}" data-active="${u.active}">
              ${u.active ? '停用' : '重新启用'}
            </button>
          </div>
        ` : ''}
      </div>
    `).join('');

    $$('[data-reset-pwd]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const pwd = prompt(`为 ${btn.dataset.name} 设置新密码（至少4位）：`, '123456');
        if (!pwd) return;
        try {
          await rpc('th_update_user', {
            p_token: state.token,
            p_target_id: btn.dataset.resetPwd,
            p_role: null,
            p_active: null,
            p_new_password: pwd
          });
          toast('密码已重置');
        } catch (e) { toast(e.message); }
      });
    });

    $$('[data-toggle-role]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextRole = btn.dataset.role === 'owner' ? 'member' : 'owner';
        try {
          await rpc('th_update_user', {
            p_token: state.token,
            p_target_id: btn.dataset.toggleRole,
            p_role: nextRole,
            p_active: null,
            p_new_password: null
          });
          await loadAllData();
          toast('权限已更新');
        } catch (e) { toast(e.message); }
      });
    });

    $$('[data-toggle-active]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextActive = btn.dataset.active !== 'true';
        try {
          await rpc('th_update_user', {
            p_token: state.token,
            p_target_id: btn.dataset.toggleActive,
            p_role: null,
            p_active: nextActive,
            p_new_password: null
          });
          await loadAllData();
          toast(nextActive ? '账号已启用' : '账号已停用');
        } catch (e) { toast(e.message); }
      });
    });
  }

  function openModal(title, html) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    $('#modal-backdrop').classList.remove('hidden');
  }
  function closeModal() { $('#modal-backdrop').classList.add('hidden'); }
  function openDrawer() { $('#drawer-backdrop').classList.remove('hidden'); }
  function closeDrawer() { $('#drawer-backdrop').classList.add('hidden'); }

  function openNewIdeaModal() {
    openModal('发布新想法', `
      <form id="new-idea-form" class="form-stack">
        <div class="field">
          <label>想法标题</label>
          <input id="idea-title-in" type="text" placeholder="用一句话概括你的想法或议题" required />
        </div>
        <div class="field">
          <label>详细说明</label>
          <textarea id="idea-content-in" rows="6" placeholder="写清楚背景、你的想法、希望团队讨论什么..." required></textarea>
        </div>
        <div class="field">
          <label>标签（用空格或逗号分隔，可选）</label>
          <input id="idea-tags-in" type="text" placeholder="例如：创意 视觉 流程优化" />
        </div>
        <button type="submit" class="btn btn-primary btn-full">发布到想法广场</button>
      </form>
    `);
    $('#new-idea-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const tags = $('#idea-tags-in').value.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean).slice(0, 6);
        await rpc('th_create_idea', {
          p_token: state.token,
          p_title: $('#idea-title-in').value,
          p_content: $('#idea-content-in').value,
          p_tags: tags
        });
        closeModal();
        await loadAllData();
        toast('想法已发布到云端，所有人均可查看并标记已读');
      } catch (e) { toast(e.message); }
    });
  }

  function openCreateFolderModal({ sourceIdeaId = null, defaultName = '', defaultDesc = '' } = {}) {
    const activeUsers = state.users.filter(u => u.active);
    openModal('新建干活文件夹并分配任务', `
      <form id="new-folder-form" class="form-stack">
        <div class="field">
          <label>文件夹 / 任务名称</label>
          <input id="folder-name-in" type="text" value="${esc(defaultName)}" placeholder="例如：宣传片初剪交付区" required />
        </div>
        <div class="field">
          <label>任务说明与交付要求</label>
          <textarea id="folder-desc-in" rows="4" placeholder="写明需要提交的文件格式、尺寸或标准...">${esc(defaultDesc)}</textarea>
        </div>
        <div class="field">
          <label>分配给谁干活（可多选，仅被指派人可上传文件）</label>
          <div class="checkbox-grid">
            ${activeUsers.map(u => `
              <label class="check-item">
                <input type="checkbox" name="assignees" value="${esc(u.id)}" />
                <span>${esc(u.name)}</span>
              </label>
            `).join('')}
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label>截止日期（可选）</label>
            <input id="folder-due-in" type="date" />
          </div>
          <div class="field">
            <label>可见范围</label>
            <select id="folder-vis-in">
              <option value="team_readonly">团队只读透明（仅负责人可上传）</option>
              <option value="assigned_only">私密（仅负责人与管理员可见）</option>
            </select>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-full">创建云端文件夹并指派</button>
      </form>
    `);

    $('#new-folder-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const assigneeIds = Array.from(document.querySelectorAll('input[name="assignees"]:checked')).map(el => el.value);
      try {
        const folderId = await rpc('th_create_folder', {
          p_token: state.token,
          p_name: $('#folder-name-in').value,
          p_desc: $('#folder-desc-in').value,
          p_assignees: assigneeIds,
          p_due: $('#folder-due-in').value,
          p_vis: $('#folder-vis-in').value,
          p_source_idea: sourceIdeaId
        });
        closeModal();
        await loadAllData();
        state.activeTab = 'folders';
        renderActiveTab();
        openFolderDetail(folderId);
        toast('云端干活文件夹已建立！');
      } catch (e) { toast(e.message); }
    });
  }

  function openEditFolderModal(folder) {
    const activeUsers = state.users.filter(u => u.active);
    const assignedSet = new Set(folder.assigneeIds || []);
    openModal('修改文件夹分配与设置', `
      <form id="edit-folder-form" class="form-stack">
        <div class="field">
          <label>文件夹名称</label>
          <input id="ef-name" type="text" value="${esc(folder.name)}" required />
        </div>
        <div class="field">
          <label>任务说明</label>
          <textarea id="ef-desc" rows="4">${esc(folder.description || '')}</textarea>
        </div>
        <div class="field">
          <label>指派负责人</label>
          <div class="checkbox-grid">
            ${activeUsers.map(u => `
              <label class="check-item">
                <input type="checkbox" name="ef-assignees" value="${esc(u.id)}" ${assignedSet.has(u.id) ? 'checked' : ''} />
                <span>${esc(u.name)}</span>
              </label>
            `).join('')}
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label>截止日期</label>
            <input id="ef-due" type="date" value="${esc(folder.dueDate || '')}" />
          </div>
          <div class="field">
            <label>可见范围</label>
            <select id="ef-vis">
              <option value="team_readonly" ${folder.visibility === 'team_readonly' ? 'selected' : ''}>团队只读透明</option>
              <option value="assigned_only" ${folder.visibility === 'assigned_only' ? 'selected' : ''}>仅负责人与管理员可见</option>
            </select>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-full">保存修改</button>
      </form>
    `);

    $('#edit-folder-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const assigneeIds = Array.from(document.querySelectorAll('input[name="ef-assignees"]:checked')).map(el => el.value);
      try {
        await rpc('th_update_folder', {
          p_token: state.token,
          p_folder_id: folder.id,
          p_name: $('#ef-name').value,
          p_desc: $('#ef-desc').value,
          p_assignees: assigneeIds,
          p_due: $('#ef-due').value,
          p_vis: $('#ef-vis').value
        });
        closeModal();
        await loadAllData();
        openFolderDetail(folder.id);
        toast('设置已保存');
      } catch (e) { toast(e.message); }
    });
  }

  function openNewUserModal() {
    openModal('添加团队成员', `
      <form id="new-user-form" class="form-stack">
        <div class="form-row">
          <div class="field">
            <label>姓名 / 昵称</label>
            <input id="nu-name" type="text" placeholder="例如：王小美" required />
          </div>
          <div class="field">
            <label>岗位 / 分工</label>
            <input id="nu-title" type="text" placeholder="例如：剪辑 / 运营" />
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label>登录账号（英文/拼音）</label>
            <input id="nu-username" type="text" placeholder="例如：wang" required />
          </div>
          <div class="field">
            <label>初始密码</label>
            <input id="nu-password" type="text" value="123456" required />
          </div>
        </div>
        <div class="field">
          <label>权限角色</label>
          <select id="nu-role">
            <option value="member">普通成员（发想法、评观点、在自己的干活文件夹交稿）</option>
            <option value="owner">管理员（最高权限）</option>
          </select>
        </div>
        <button type="submit" class="btn btn-primary btn-full">创建成员账号</button>
      </form>
    `);
    $('#new-user-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await rpc('th_create_user', {
          p_token: state.token,
          p_username: $('#nu-username').value,
          p_name: $('#nu-name').value,
          p_title: $('#nu-title').value,
          p_password: $('#nu-password').value,
          p_role: $('#nu-role').value
        });
        closeModal();
        await loadAllData();
        toast('新成员已添加');
      } catch (e) { toast(e.message); }
    });
  }

  function openChangePwdModal() {
    openModal('修改登录密码', `
      <form id="pwd-form" class="form-stack">
        <div class="field">
          <label>当前密码</label>
          <input id="pwd-cur" type="password" required />
        </div>
        <div class="field">
          <label>新密码（至少 4 位）</label>
          <input id="pwd-new" type="password" required minlength="4" />
        </div>
        <button type="submit" class="btn btn-primary btn-full">确认修改</button>
      </form>
    `);
    $('#pwd-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await rpc('th_change_password', {
          p_token: state.token,
          p_old: $('#pwd-cur').value,
          p_new: $('#pwd-new').value
        });
        closeModal();
        toast('密码已更新');
      } catch (e) { toast(e.message); }
    });
  }

  function enterApp(user) {
    state.user = user;
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');

    $('#me-avatar').textContent = (user.name || user.username).slice(0, 1);
    $('#me-avatar').style.background = user.avatarColor || '#2563EB';
    $('#me-name').textContent = user.name;
    $('#me-role').textContent = user.role === 'owner' ? '👑 创建者 · 最高权限' : (user.title || '团队成员');

    const isOwner = user.role === 'owner';
    $('#btn-new-doc')?.classList.toggle('hidden', !isOwner);
    $('#btn-new-folder').classList.toggle('hidden', !isOwner);
    $('#btn-new-user').classList.toggle('hidden', !isOwner);

    loadAllData().catch(e => toast(e.message));
  }

  function showLogin() {
    state.user = null;
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
  }

  async function init() {
    initTheme();

    $$('.chip-btn[data-user]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('#login-username').value = btn.dataset.user;
        $('#login-password').value = btn.dataset.pass;
      });
    });

    $('#login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      $('#login-error').classList.add('hidden');
      try {
        const res = await rpc('th_login', {
          p_username: $('#login-username').value,
          p_password: $('#login-password').value
        });
        state.token = res.token;
        localStorage.setItem(TOKEN_KEY, res.token);
        enterApp(res.user);
      } catch (e) {
        $('#login-error').textContent = e.message;
        $('#login-error').classList.remove('hidden');
      }
    });

    $('#btn-logout').addEventListener('click', async () => {
      if (state.token) {
        await rpc('th_logout', { p_token: state.token }).catch(() => {});
      }
      state.token = '';
      localStorage.removeItem(TOKEN_KEY);
      closeDrawer();
      showLogin();
    });

    $('#btn-change-pwd').addEventListener('click', openChangePwdModal);
    $('#btn-new-doc')?.addEventListener('click', openNewDocModal);
    $('#btn-new-idea').addEventListener('click', openNewIdeaModal);
    $('#btn-new-folder').addEventListener('click', () => openCreateFolderModal());
    $('#btn-new-user').addEventListener('click', openNewUserModal);

    $$('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        renderActiveTab();
      });
    });

    $('#idea-filters').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.seg-btn');
      if (!btn) return;
      state.ideaFilter = btn.dataset.filter;
      $$('#idea-filters .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderIdeas();
    });

    $('#idea-search').addEventListener('input', (ev) => {
      state.ideaSearch = ev.target.value;
      renderIdeas();
    });

    $('#folder-filters').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.seg-btn');
      if (!btn) return;
      state.folderFilter = btn.dataset.filter;
      $$('#folder-filters .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderFolders();
    });

    $('#inbox-filters')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.seg-btn');
      if (!btn) return;
      state.inboxFilter = btn.dataset.filter;
      $$('#inbox-filters .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
      renderInbox();
    });

    $('#drawer-close').addEventListener('click', closeDrawer);
    $('#drawer-backdrop').addEventListener('click', (e) => { if (e.target === $('#drawer-backdrop')) closeDrawer(); });
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal-backdrop').addEventListener('click', (e) => { if (e.target === $('#modal-backdrop')) closeModal(); });

    if (state.token) {
      try {
        const res = await rpc('th_me', { p_token: state.token });
        enterApp(res.user);
        return;
      } catch {
        state.token = '';
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    showLogin();
  }

  init();
})();
