(function () {
  var API = (window.ASPIREX_API_BASE || '').replace(/\/$/, '');
  var currentTab = 'dashboard';

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeUrl(value) {
    var url = String(value == null ? '' : value).trim();
    return /^(https?:\/\/|\/)/i.test(url) ? url : '';
  }

  async function api(path, opts) {
    var res = await fetch(API + path, Object.assign({ credentials: 'include', headers: { 'Content-Type': 'application/json' } }, opts || {}));
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error(data.error || ('HTTP ' + res.status));
      err.status = res.status;
      if (res.status === 502) {
        err.message = (data.error || 'Backend proxy error.') +
          ' Start backend/server.js, set BACKEND_URL to its origin, and verify /admin serves admin.html.';
      }
      throw err;
    }
    return data;
  }

  function showApp() {
    $('admin-login-view').style.display = 'none';
    $('admin-app-view').style.display = 'block';
    loadTab(currentTab);
  }

  function showLogin(message) {
    $('admin-app-view').style.display = 'none';
    $('admin-login-view').style.display = 'flex';
    var err = $('login-err');
    if (err) {
      if (message) {
        err.textContent = message.message || String(message);
        err.style.display = 'block';
      } else {
        err.textContent = '';
        err.style.display = 'none';
      }
    }
  }

  $('pw-toggle').onclick = function () {
    var inp = $('admin-pass');
    var isPw = inp.type === 'password';
    inp.type = isPw ? 'text' : 'password';
    this.textContent = isPw ? 'Hide' : 'Show';
  };

  $('admin-login-form').onsubmit = async function (e) {
    e.preventDefault();
    var err = $('login-err');
    err.style.display = 'none';
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('admin-user').value.trim(), password: $('admin-pass').value })
      });
      showApp();
    } catch (ex) {
      err.textContent = ex.message || 'Invalid credentials';
      err.style.display = 'block';
    }
  };

  $('admin-logout-btn').onclick = async function () {
    await api('/api/admin/logout', { method: 'POST' }).catch(function () {});
    showLogin();
  };

  document.querySelectorAll('.nav-btn[data-tab]').forEach(function (btn) {
    btn.onclick = function () {
      document.querySelectorAll('.nav-btn').forEach(function (b) { b.classList.remove('on'); });
      btn.classList.add('on');
      currentTab = btn.getAttribute('data-tab');
      loadTab(currentTab);
    };
  });

  async function uploadFileToBackend(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = async function () {
        try {
          var res = await api('/api/admin/upload', {
            method: 'POST',
            body: JSON.stringify({ fileName: file.name, base64: reader.result })
          });
          resolve(res.fileUrl);
        } catch (e) { reject(e); }
      };
      reader.onerror = function () { reject(new Error('Failed to read file')); };
      reader.readAsDataURL(file);
    });
  }

  function closeModal() { $('admin-modal-bg').style.display = 'none'; }
  $('admin-modal-bg').onclick = function (e) { if (e.target === $('admin-modal-bg')) closeModal(); };

  function notifyContentUpdated() {
    // `storage` notifies already-open public tabs; `aspirex:content-updated`
    // refreshes an open public page in this window; `AspirexContent.refresh`
    // is used when the public app happens to share this window.
    try { localStorage.setItem('aspirex:content-updated', String(Date.now())); } catch (e) { }
    try { window.dispatchEvent(new Event('aspirex:content-updated')); } catch (e) { }
    if (window.AspirexContent && typeof window.AspirexContent.refresh === 'function') window.AspirexContent.refresh();
  }

  function openItemModal(type, existing) {
    var item = existing || { title: '', description: '', category: 'General', duration: '', level: 'Beginner', skills: '', url: '', thumbnail: '', published: true };
    if (typeof item === 'string') item = { title: item };
    var existingId = existing ? (typeof existing === 'string' ? existing : existing.id) : null;
    var isRoadmap = type === 'roadmaps';
    var isCourse = type === 'courses';
    $('admin-modal').innerHTML =
      '<h2 style="margin-bottom:16px">' + (existing ? 'Edit ' : 'Add ') + type.slice(0, -1).toUpperCase() + '</h2>' +
      '<form id="item-form">' +
        '<div class="field"><label>Title</label><input id="f-title" required value="' + esc(item.title || '') + '"></div>' +
        '<div class="field"><label>Category</label><input id="f-cat" value="' + esc(item.category || '') + '"></div>' +
        '<div class="field"><label>Description</label><textarea id="f-desc" rows="3">' + esc(item.description || '') + '</textarea></div>' +
        (isCourse || isRoadmap ? '<div class="field"><label>Duration (e.g. 3 Months)</label><input id="f-dur" value="' + esc(item.duration || '') + '"></div>' : '') +
        (isCourse || isRoadmap ? '<div class="field"><label>Difficulty (Beginner / Intermediate / Advanced)</label><input id="f-lvl" value="' + esc(item.level || 'Beginner') + '"></div>' : '') +
        (isCourse || isRoadmap ? '<div class="field"><label>Skills (comma-separated)</label><input id="f-skills" value="' + esc(Array.isArray(item.skills) ? item.skills.join(', ') : (item.skills || '')) + '"></div>' : '') +
        '<div class="field"><label>Resource / Video / Enroll URL</label><input id="f-url" value="' + esc(item.url || '') + '"></div>' +
        (isRoadmap ? '<div class="field"><label>Levels / Stages (one per line: Level Title | Resource URL)</label><textarea id="f-stages" rows="4">' + esc(Array.isArray(item.stages) ? item.stages.map(function (s) { return s.title + ' | ' + (s.url || ''); }).join('\n') : '') + '</textarea></div>' : '') +
        '<div class="field"><label>Upload File (PDF / Image / Video)</label><input id="f-file" type="file"></div>' +
        '<div class="field"><label><input id="f-pub" type="checkbox" ' + (item.published !== false ? 'checked' : '') + ' style="width:auto;margin-right:8px">Published (visible to students)</label></div>' +
        '<p id="m-err" class="err" role="alert"></p>' +
        '<div style="display:flex;gap:10px;justify-content:flex-end">' +
          '<button type="button" class="btn btn-secondary" id="m-cancel">Cancel</button>' +
          '<button type="submit" class="btn btn-primary">Save</button>' +
        '</div>' +
      '</form>';
    $('admin-modal-bg').style.display = 'flex';
    $('m-cancel').onclick = closeModal;
    $('item-form').onsubmit = async function (e) {
      e.preventDefault();
      var err = $('m-err');
      var submitBtn = e.target.querySelector('[type="submit"]');
      if (err) { err.textContent = ''; err.style.display = 'none'; }
      if (submitBtn) submitBtn.disabled = true;
      try {
        var fileInput = $('f-file');
        var uploadedUrl = item.url || '';
        if (fileInput.files && fileInput.files[0]) {
          uploadedUrl = await uploadFileToBackend(fileInput.files[0]);
        }
        var payload = {
          title: $('f-title').value.trim(),
          category: $('f-cat').value.trim() || 'General',
          description: $('f-desc').value.trim(),
          url: $('f-url').value.trim() || uploadedUrl,
          published: $('f-pub').checked
        };
        if (isCourse || isRoadmap) {
          payload.duration = $('f-dur').value.trim();
          payload.level = $('f-lvl').value.trim() || 'Beginner';
          payload.skills = $('f-skills').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        }
        if (isRoadmap) {
          payload.stages = $('f-stages').value.split('\n').filter(Boolean).map(function (line) {
            var parts = line.split('|');
            return { title: (parts[0] || '').trim(), url: (parts[1] || '').trim() };
          });
        }
        if (existing) {
          await api('/api/admin/' + type + '/' + encodeURIComponent(existingId || ''), { method: 'PUT', body: JSON.stringify(payload) });
        } else {
          await api('/api/admin/' + type, { method: 'POST', body: JSON.stringify(payload) });
        }
        notifyContentUpdated();
        closeModal();
        loadTab(type);
      } catch (ex) {
        if (err) { err.textContent = ex.message || 'Unable to save this item.'; err.style.display = 'block'; }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    };
  }

  async function loadTab(tab) {
    var main = $('admin-main');
    main.innerHTML = '<p>Loading...</p>';
    try {
      if (tab === 'dashboard') {
        var data = await api('/api/admin/stats');
        var s = data.stats;
        main.innerHTML =
          '<div class="topbar"><h1>Dashboard Overview</h1></div>' +
          '<div class="stats-grid">' +
            '<div class="stat-card"><div class="lbl">Total Students</div><div class="val">' + s.totalStudents + '</div></div>' +
            '<div class="stat-card"><div class="lbl">Courses (Published)</div><div class="val">' + s.totalCourses + ' (' + s.publishedCourses + ')</div></div>' +
            '<div class="stat-card"><div class="lbl">Roadmaps (Published)</div><div class="val">' + s.totalRoadmaps + ' (' + s.publishedRoadmaps + ')</div></div>' +
            '<div class="stat-card"><div class="lbl">Recordings</div><div class="val">' + s.totalRecordings + '</div></div>' +
            '<div class="stat-card"><div class="lbl">Notes</div><div class="val">' + s.totalNotes + '</div></div>' +
            '<div class="stat-card"><div class="lbl">Uploaded Files</div><div class="val">' + s.totalUploads + '</div></div>' +
          '</div>' +
          '<div class="card"><h3>Recent Uploads</h3>' +
            (data.recentUploads.length ? '<table><tr><th>File</th><th>By</th><th>Date</th></tr>' + data.recentUploads.map(function (u) {
              var createdAt = u.createdAt && !isNaN(new Date(u.createdAt).getTime()) ? new Date(u.createdAt).toLocaleString() : '';
              return '<tr><td>' + esc(u.originalName) + '</td><td>' + esc(u.uploadedBy) + '</td><td>' + esc(createdAt) + '</td></tr>';
            }).join('') + '</table>' : '<p style="margin-top:10px;color:#64748b">No uploads yet.</p>') +
          '</div>';
      } else if (['courses', 'roadmaps', 'recordings', 'notes', 'categories'].indexOf(tab) >= 0) {
        var res = await api('/api/admin/' + tab);
        var items = res.items || [];
        main.innerHTML =
          '<div class="topbar"><h1>' + tab.charAt(0).toUpperCase() + tab.slice(1) + ' Management</h1>' +
          '<button class="btn btn-primary" id="add-new-btn">+ Add New</button></div>' +
          '<div class="card">' +
          (items.length ? '<table><tr><th>Title</th><th>Category</th><th>Status</th><th>Actions</th></tr>' + items.map(function (it) {
            var itemTitle = typeof it === 'string' ? it : (it.title || it.name || it.label || 'Untitled');
            var itemCategory = typeof it === 'string' ? '-' : (it.category || '-');
            var itemId = typeof it === 'string' ? it : it.id;
            return '<tr><td><strong>' + esc(itemTitle) + '</strong></td><td>' + esc(itemCategory) + '</td>' +
              '<td><span class="pill ' + (it && it.published ? 'pill-pub' : 'pill-draft') + '">' + (it && it.published ? 'Published' : 'Draft') + '</span></td>' +
              '<td style="display:flex;gap:8px">' +
                '<button class="btn btn-secondary btn-sm edit-btn" data-id="' + esc(itemId || '') + '">Edit</button>' +
                '<button class="btn btn-danger btn-sm del-btn" data-id="' + esc(itemId || '') + '">Delete</button>' +
              '</td></tr>';
          }).join('') + '</table>' : '<p style="color:#64748b">No items yet. Click + Add New to create one.</p>') +
          '</div>';
        $('add-new-btn').onclick = function () { openItemModal(tab, null); };
        main.querySelectorAll('.edit-btn').forEach(function (b) {
          b.onclick = function () {
            var found = items.find(function (x) { return (typeof x === 'string' ? x : x.id) === b.getAttribute('data-id'); });
            openItemModal(tab, found);
          };
        });
        main.querySelectorAll('.del-btn').forEach(function (b) {
          b.onclick = async function () {
            if (!confirm('Delete this item?')) return;
            try {
              await api('/api/admin/' + tab + '/' + encodeURIComponent(b.getAttribute('data-id') || ''), { method: 'DELETE' });
              notifyContentUpdated();
              loadTab(tab);
            } catch (ex) {
              main.insertAdjacentHTML('afterbegin', '<div class="card" style="color:#b91c1c;margin-bottom:12px">' + esc(ex.message || 'Unable to delete this item.') + '</div>');
            }
          };
        });
      } else if (tab === 'students') {
        var st = await api('/api/admin/students');
        main.innerHTML = '<div class="topbar"><h1>Students</h1></div><div class="card">' +
          (st.students.length ? '<table><tr><th>Name</th><th>Email</th><th>College</th><th>Interviews</th></tr>' + st.students.map(function (u) {
            return '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.email) + '</td><td>' + esc(u.college || '-') + '</td><td>' + esc(u.interviewsCount || 0) + '</td></tr>';
          }).join('') + '</table>' : '<p style="color:#64748b">No registered students yet.</p>') + '</div>';
      } else if (tab === 'uploads') {
        var up = await api('/api/admin/uploads');
        main.innerHTML = '<div class="topbar"><h1>Upload History</h1></div><div class="card">' +
          (up.uploads.length ? '<table><tr><th>Original Name</th><th>URL</th><th>Date</th></tr>' + up.uploads.map(function (u) {
            var createdAt = u.createdAt && !isNaN(new Date(u.createdAt).getTime()) ? new Date(u.createdAt).toLocaleString() : '';
            return '<tr><td>' + esc(u.originalName) + '</td><td><a href="' + esc(safeUrl(u.fileUrl)) + '" target="_blank" rel="noopener noreferrer">Open</a></td><td>' + esc(createdAt) + '</td></tr>';
          }).join('') + '</table>' : '<p style="color:#64748b">No uploads yet.</p>') + '</div>';
      } else if (tab === 'settings') {
        main.innerHTML = '<div class="topbar"><h1>Admin Settings</h1></div><div class="card"><p>Admin credentials are configured via <code>ADMIN_USERNAME</code> and <code>ADMIN_PASSWORD</code> in the repository root <code>.env</code>. When they are unset, admin login is disabled. Never use shared or default passwords.</p></div>';
      }
    } catch (ex) {
      if (String(ex.message).toLowerCase().includes('auth')) showLogin();
      else main.innerHTML = '<div class="card"><p style="color:#b91c1c">' + esc(ex.message || 'Unable to load this section.') + '</p></div>';
    }
  }

  api('/api/admin/me').then(showApp).catch(function (ex) {
    // A normal unauthenticated session is not an application error. A failed
    // backend/proxy connection, however, needs actionable diagnostics.
    if (ex && ex.status === 401) showLogin();
    else showLogin(ex || 'Unable to reach the admin API.');
  });
})();
