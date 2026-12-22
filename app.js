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
    const saved = localStorage.getItem('teamhub_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    $('#theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('teamhub_theme', next);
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
  }

  function renderActiveTab() {
    $$('.tab-panel').forEach(p => p.classList.add('hidden'));
    $(`#tab-${state.activeTab}`).classList.remove('hidden');
    $$('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === state.activeTab));

    if (state.activeTab === 'docs') renderDocs();
    if (state.activeTab === 'ideas') renderIdeas();
    if (state.activeTab === 'folders') renderFolders();
    if (state.activeTab === 'team') renderTeam();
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
                  <span style="color:var(--text-secondary);">${fmtDate(c.createdAt)}</span>
                </div>
                <div class="comment-body">${esc(c.content)}</div>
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

  function renderFolders() {
    const list = $('#folders-list');
    const filtered = state.folders.filter(f => {
      if (state.folderFilter === 'mine' && !f.isAssignedToMe) return false;
      if (state.folderFilter === 'submitted' && f.status !== 'submitted') return false;
      if (state.folderFilter === 'approved' && f.status !== 'approved') return false;
      return true;
    });

    if (!filtered.length) {
      list.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">暂无干活文件夹。${state.user.role === 'owner' ? '点击右上角「新建干活文件夹」给成员分配任务吧。' : '目前还没有分配给你的任务文件夹。'}</div>`;
      return;
    }

    list.innerHTML = filtered.map(f => {
      const st = FOLDER_STATUS[f.status] || FOLDER_STATUS.in_progress;
      return `
        <article class="folder-card" data-folder-id="${esc(f.id)}">
          <div class="folder-head">
            <div class="folder-name">📁 ${esc(f.name)}</div>
            <span class="pill ${st.cls}">${st.label}</span>
          </div>
          <div class="folder-desc">${esc(f.description || '暂无任务说明')}</div>
          <div class="meta-group">
            ${f.visibility === 'assigned_only'
              ? '<span class="pill pill-neutral">🔒 仅负责人与管理员可见</span>'
              : '<span class="pill pill-neutral">👀 团队只读透明</span>'}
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

  async function runAiAutoReview(folder, { triggeredByUpload = false } = {}) {
    const panel = $('#ai-review-panel');
    const btnAi = $('#btn-ai-review');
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
      const spec = detectFolderSpec(folder);
      const cfg = state.aiSettings || {};
      const hasGemini = Boolean(cfg.geminiApiKey && cfg.geminiApiKey.trim());

      if (!files.length) {
        setProgress(100, '文件夹为空，无法验收', '当前文件夹内没有任何已上传文件。', 'ai-verdict-fail');
        if (btnAi) btnAi.disabled = false;
        return;
      }

      setProgress(10, '第 1 关：正在核对文件数量与资产编号...', `共检测到 ${files.length} 个云端文件（其中图片 ${imgFiles.length} 张）。`);

      const issues = [];
      const warnings = [];
      const matchedMap = new Map();
      const duplicates = [];
      const unrecognized = [];

      if (spec) {
        for (const f of imgFiles) {
          const hit = matchAssetCode(f.originalName, spec);
          if (!hit) {
            unrecognized.push(f.originalName);
          } else {
            if (matchedMap.has(hit.code)) {
              duplicates.push(`${hit.code}（${f.originalName}）`);
            } else {
              matchedMap.set(hit.code, f);
            }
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

      // 逐张读取图片尺寸，并在配有 Gemini Key 时顺手压缩缩略图
      const inspected = [];
      const badRatio = [];
      const lowRes = [];
      const batchConcurrency = 6;
      for (let i = 0; i < imgFiles.length; i += batchConcurrency) {
        const slice = imgFiles.slice(i, i + batchConcurrency);
        const pct = 15 + Math.round(((i + slice.length) / Math.max(1, imgFiles.length)) * (hasGemini ? 35 : 75));
        setProgress(pct, `第 1 关：正在检测图片比例与清晰度 (${Math.min(i + slice.length, imgFiles.length)}/${imgFiles.length})...`,
          `已检测 ${i}/${imgFiles.length} 张图片...`);
        const results = await Promise.all(slice.map(async (f) => {
          try {
            const meta = await inspectImageFile(f, hasGemini);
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

      // 第 2 关：Gemini 多模态视觉审图
      let visionSummary = '未配置 Gemini API Key，本次仅执行了第 1 关硬指标质检（数量/编号/16:9比例/清晰度）。';
      const visionFails = [];
      if (hasGemini && inspected.length) {
        const globalDoc = state.docs.find(d => /01|全局提示词/.test(d.title || ''));
        const globalRuleText = globalDoc ? globalDoc.content : '';
        const visionBatchSize = 6;
        let checkedCount = 0;
        for (let i = 0; i < inspected.length; i += visionBatchSize) {
          const batch = inspected.slice(i, i + visionBatchSize);
          const pct = 52 + Math.round(((i + batch.length) / inspected.length) * 38);
          setProgress(pct, `第 2 关：Gemini AI 正在逐张看图审片 (${Math.min(i + batch.length, inspected.length)}/${inspected.length})...`,
            `模型：${cfg.geminiModel || 'gemini-2.5-flash'}\n当前已审完 ${checkedCount}/${inspected.length} 张，已发现 ${visionFails.length} 张画面问题...`);
          try {
            const verdicts = await callGeminiVisionBatch(cfg.geminiApiKey.trim(), cfg.geminiModel || 'gemini-2.5-flash', batch, spec, globalRuleText);
            checkedCount += batch.length;
            for (const v of verdicts) {
              if (v && v.pass === false) {
                visionFails.push(`${v.filename || '未命名图片'}：${v.issue || '不符合画面规范'}`);
              }
            }
          } catch (err) {
            warnings.push(`【Gemini 视觉审片中断】${err.message}`);
            break;
          }
        }
        if (visionFails.length) {
          issues.push(`【Gemini 视觉审片不通过（${visionFails.length} 张）】\n` + visionFails.map(s => `  - ${s}`).join('\n'));
          visionSummary = `Gemini 已逐张审完 ${checkedCount} 张图，发现 ${visionFails.length} 张画面不合规。`;
        } else if (checkedCount > 0) {
          visionSummary = `Gemini 已逐张审完 ${checkedCount} 张图，画面内容与画风全部合格！`;
        }
      }

      const passed = issues.length === 0;
      const reportLines = [
        `[🤖 AI 自动验收官 · ${passed ? '✓ 验收通过' : '↩ 打回修改'}]`,
        spec ? `核查标准：${spec.label}` : `核查对象：${folder.name}`,
        `文件统计：共 ${files.length} 个云端文件（图片 ${imgFiles.length} 张）`,
        `视觉审片：${visionSummary}`
      ];
      if (issues.length) {
        reportLines.push('', '❌ 必须修改项：', ...issues);
      }
      if (warnings.length) {
        reportLines.push('', '⚠️ 优化建议：', ...warnings);
      }
      if (passed) {
        reportLines.push('', '✅ 数量、编号、16:9 比例与规范检查全部达标，允许进入下一步！');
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
          // 兼容尚未运行 SQL v2 的情况：若是管理员则回退调用原有 th_review_folder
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
        await loadAllData();
        const refreshed = state.folders.find(f => f.id === folder.id);
        if (refreshed) renderFolderDrawer(refreshed);
      }

      const finalTitle = `${passed ? '✅ AI 验收通过（允许下一步）' : '↩️ AI 已自动打回修改'}${appliedText}`;
      setProgress(100, finalTitle, fullReport, passed ? 'ai-verdict-pass' : 'ai-verdict-fail');

      const wechatCopy = `【TeamHub AI 验收通报】\n任务：${folder.name}\n结论：${passed ? '✅ 验收通过，允许进入下一步' : '↩️ 已打回修改，请打开 TeamHub 按清单补齐/重做'}\n详情：${issues.length ? issues[0].split('\n').slice(0, 6).join('\n') : '全部达标！'}\n网址：${window.location.href.split('#')[0].split('?')[0]}`;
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
        toast(passed ? 'AI 验收通过！' : 'AI 已自动打回并写好修改清单');
      }
    } catch (e) {
      setProgress(100, 'AI 验收运行出错', e.message || '未知错误', 'ai-verdict-fail');
      toast('AI 验收失败：' + (e.message || '请稍后重试'));
    } finally {
      const b = $('#btn-ai-review');
      if (b) b.disabled = false;
    }
  }

  function renderFolderDrawer(folder) {
    const isOwner = state.user.role === 'owner';
    const st = FOLDER_STATUS[folder.status] || FOLDER_STATUS.in_progress;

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

      <div class="content-box">${esc(folder.description || '暂无任务要求说明')}</div>

      <div class="meta-group">
        <span style="font-size:13px;color:var(--text-secondary);">指派负责人：</span>
        ${folder.assignees.length
          ? folder.assignees.map(u => `<span class="roster-chip">${avatarHtml(u, true)} ${esc(u.name)}</span>`).join('')
          : '<span style="font-size:13px;color:var(--text-secondary);">尚未指派</span>'}
      </div>

      ${folder.canUpload ? `
        <div id="upload-dropzone" class="dropzone">
          <p style="font-weight:600;margin-bottom:6px;">把做好的成果文件或文件夹拖到这里，或点击下方按钮上传云端</p>
          <p style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">支持单文件、多文件或整个文件夹批量提交（单文件上限 50 MB），提交后自动进入「待验收」等待总负责人审核</p>
          <div style="display:flex;gap:8px;max-width:440px;margin:0 auto 10px;">
            <input id="upload-note" type="text" placeholder="可选：本次提交说明（如 v1初稿 / 已按打回意见修改）" />
          </div>
          <input id="upload-input" type="file" multiple class="hidden" />
          <input id="upload-dir-input" type="file" webkitdirectory directory multiple class="hidden" />
          <div class="upload-btn-row">
            <button type="button" class="btn btn-primary btn-sm" id="btn-pick-file">📄 选择文件上传（支持多选）</button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-pick-dir">📂 上传整个文件夹</button>
          </div>
        </div>
      ` : `
        <div class="info-banner" style="margin-bottom:0;">
          <span style="font-size:13px;color:var(--text-secondary);">你当前为只读浏览视角，仅被分配的负责人和创建者可向此文件夹提交文件。</span>
        </div>
      `}

      <div>
        <h3 style="font-size:15px;margin-bottom:10px;">已提交的云端文件 (${folder.files.length})</h3>
        <div class="file-list">
          ${folder.files.length ? folder.files.map(file => {
            const canDel = isOwner || file.uploaderId === state.user.id;
            const previewable = /^(image\/|video\/|audio\/|application\/pdf|text\/)/.test(file.mimeType || '');
            return `
              <div class="file-row">
                <div class="file-info">
                  <div class="file-name">
                    <span class="pill pill-blue" style="margin-right:6px;">v${file.version}</span>
                    ${esc(file.originalName)}
                  </div>
                  <div class="file-sub">
                    ${esc(file.uploader?.name || '未知')} 上传于 ${fmtDate(file.uploadedAt)} · ${fmtSize(file.size)}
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
          }).join('') : '<div style="font-size:13px;color:var(--text-secondary);">文件夹还是空的，等待负责人提交成果。</div>'}
        </div>
      </div>

      <div id="ai-review-panel" class="hidden"></div>

      ${isOwner ? `
        <div class="read-panel">
          <strong>👑 总负责人验收区（支持 AI 自动审片验收，也可手动通过或打回）</strong>
          <input id="review-comment" type="text" placeholder="写下验收意见、下一步要求，或打回修改原因..." />
          <div class="meta-group">
            <button class="btn btn-ai btn-sm" id="btn-ai-review">🤖 一键 AI 自动验收</button>
            <button class="btn btn-success btn-sm" id="btn-review-approve">✓ 验收通过（允许下一步）</button>
            <button class="btn btn-danger btn-sm" id="btn-review-reject">↩ 打回修改</button>
          </div>
        </div>
      ` : ''}

      ${folder.reviews?.length ? `
        <div>
          <h3 style="font-size:15px;margin-bottom:10px;">验收记录</h3>
          <div class="comment-list">
            ${folder.reviews.map(r => `
              <div class="comment-item">
                <div class="comment-head">
                  <div class="meta-group">
                    ${avatarHtml(r.reviewer, true)}
                    <strong>${esc(r.reviewer?.name || '管理员')}</strong>
                    <span class="pill ${r.action === 'approve' ? 'pill-green' : 'pill-red'}">
                      ${r.action === 'approve' ? '✓ 验收通过' : '↩ 打回修改'}
                    </span>
                  </div>
                  <span style="color:var(--text-secondary);">${fmtDate(r.createdAt)}</span>
                </div>
                <div class="comment-body" style="white-space:pre-wrap;">${esc(r.comment || '无附加意见')}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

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
      try {
        for (let i = 0; i < files.length; i++) {
          const fileObj = files[i];
          if (btnFile) btnFile.textContent = `正在上传 ${i + 1}/${files.length}...`;
          const dotIdx = fileObj.name.lastIndexOf('.');
          const ext = dotIdx >= 0 ? fileObj.name.slice(dotIdx).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) : '';
          const rand = Math.random().toString(36).slice(2, 10);
          const storagePath = `${folder.id}/${Date.now()}_${rand}${ext}`;
          const displayName = fileObj.webkitRelativePath || fileObj.name;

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
          toast(`已成功上传 ${files.length} 个文件至云端文件夹，等待总负责人验收！`);
        }
      } catch (e) {
        toast(e.message);
        if (btnFile) { btnFile.disabled = false; btnFile.textContent = '📄 选择文件上传（支持多选）'; }
        if (btnDir) btnDir.disabled = false;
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

    const submitReview = async (action) => {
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
      } catch (e) { toast(e.message); }
    };
    $('#btn-ai-review')?.addEventListener('click', () => runAiAutoReview(folder, { triggeredByUpload: false }));
    $('#btn-review-approve')?.addEventListener('click', () => submitReview('approve'));
    $('#btn-review-reject')?.addEventListener('click', () => submitReview('reject'));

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
        geminiModel: 'gemini-2.5-flash',
        pushplusToken: '',
        autoReviewOnUpload: true,
        autoApplyDecision: true
      };
      const aiCard = document.createElement('div');
      aiCard.id = 'ai-settings-card';
      aiCard.className = 'ai-settings-card';
      aiCard.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <strong style="font-size:15px;">🤖 AI 自动验收官与个人微信推送设置（仅管理员可见）</strong>
            <div style="font-size:12.5px;color:var(--text-secondary);margin-top:2px;">
              不填任何 Key 也能免费用第 1 关硬指标质检（自动查缺图编号 + 16:9 比例）；填入免费 Key 后开启 Gemini 视觉审图与个人微信秒推
            </div>
          </div>
          <span class="pill ${cfg.hasGeminiKey ? 'pill-green' : 'pill-amber'}">${cfg.hasGeminiKey ? '✓ AI 视觉审图已就绪' : '仅硬指标质检'}</span>
        </div>
        <div class="ai-settings-grid">
          <div class="field">
            <label>AI 审图 API Key（填阿里云百炼 sk-xxx / 智谱 / Gemini 密钥）</label>
            <input id="cfg-gemini-key" type="password" value="${esc(cfg.geminiApiKey || '')}" placeholder="粘贴阿里云百炼 sk-... 密钥" autocomplete="off" />
          </div>
          <div class="field">
            <label>AI 视觉审图模型</label>
            <select id="cfg-gemini-model">
              <option value="qwen3-vl-plus" ${(cfg.geminiModel || 'qwen3-vl-plus') === 'qwen3-vl-plus' ? 'selected' : ''}>通义千问 qwen3-vl-plus（推荐 · 阿里云百炼 · 看图精准）</option>
              <option value="qwen-vl-max-latest" ${cfg.geminiModel === 'qwen-vl-max-latest' ? 'selected' : ''}>通义千问 qwen-vl-max-latest（旗舰 · 严苛导演级审片）</option>
              <option value="qwen-vl-plus-latest" ${cfg.geminiModel === 'qwen-vl-plus-latest' ? 'selected' : ''}>通义千问 qwen-vl-plus-latest（高性价比 · 速度快）</option>
              <option value="glm-4.6v-flash" ${cfg.geminiModel === 'glm-4.6v-flash' ? 'selected' : ''}>智谱 glm-4.6v-flash（0元免费 · 国内直连）</option>
              <option value="glm-4v-flash" ${cfg.geminiModel === 'glm-4v-flash' ? 'selected' : ''}>智谱 glm-4v-flash（0元免费 · 基础版）</option>
              <option value="gemini-2.5-flash" ${cfg.geminiModel === 'gemini-2.5-flash' ? 'selected' : ''}>Google gemini-2.5-flash（需海外网络）</option>
              <option value="gemini-2.5-pro" ${cfg.geminiModel === 'gemini-2.5-pro' ? 'selected' : ''}>Google gemini-2.5-pro（需预付结算）</option>
            </select>
          </div>
          <div class="field">
            <label>个人微信 PushPlus Token（pushplus.plus 微信扫码免费领）</label>
            <input id="cfg-pushplus-token" type="password" value="${esc(cfg.pushplusToken || '')}" placeholder="粘贴 32 位 PushPlus Token" autocomplete="off" />
          </div>
        </div>
        <div class="ai-settings-checks">
          <label><input id="cfg-auto-upload" type="checkbox" ${cfg.autoReviewOnUpload !== false ? 'checked' : ''} /> 成员上传完成后自动触发 AI 验收</label>
          <label><input id="cfg-auto-apply" type="checkbox" ${cfg.autoApplyDecision !== false ? 'checked' : ''} /> AI 审完自动点「验收通过」或「打回修改」</label>
        </div>
        <div class="meta-group">
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-ai-cfg">💾 保存 AI 与微信通知配置</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-test-wechat">📱 发送测试微信通知</button>
        </div>
      `;
      $('#lan-info-card').insertAdjacentElement('afterend', aiCard);

      $('#btn-save-ai-cfg')?.addEventListener('click', async () => {
        try {
          await rpc('th_save_ai_settings', {
            p_token: state.token,
            p_gemini_api_key: $('#cfg-gemini-key').value.trim(),
            p_gemini_model: $('#cfg-gemini-model').value,
            p_pushplus_token: $('#cfg-pushplus-token').value.trim(),
            p_auto_review_on_upload: $('#cfg-auto-upload').checked,
            p_auto_apply_decision: $('#cfg-auto-apply').checked
          });
          await loadAllData();
          toast('AI 自动验收与微信推送配置已保存到云端！');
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
