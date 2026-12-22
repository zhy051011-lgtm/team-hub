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
    openFolderId: null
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

      ${isOwner ? `
        <div class="read-panel">
          <strong>👑 总负责人验收区（通过后允许进入下一步，不通过直接打回修改）</strong>
          <input id="review-comment" type="text" placeholder="写下验收意见、下一步要求，或打回修改原因..." />
          <div class="meta-group">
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
                <div class="comment-body">${esc(r.comment || '无附加意见')}</div>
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
        toast(`已成功上传 ${files.length} 个文件至云端文件夹，等待总负责人验收！`);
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
