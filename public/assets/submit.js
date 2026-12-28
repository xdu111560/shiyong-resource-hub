(function () {
  'use strict';

  var SY = window.SY;
  var form = document.getElementById('submit-form');
  if (!form || !SY) return;

  var errorBox = document.getElementById('submit-error');
  var statusLine = document.getElementById('submit-status');
  var waitBox = document.getElementById('submit-wait');
  var progressWrap = document.getElementById('submit-progress-wrap');
  var progressBar = document.getElementById('submit-progress');
  var submitBtn = document.getElementById('submit-button');
  var receipt = document.getElementById('submit-receipt');
  var categorySelect = document.getElementById('sub-category');
  var typeInputs = Array.prototype.slice.call(document.querySelectorAll('input[name="type"]'));
  var token = '';

  function readCookie(name) {
    var match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
  }

  function setError(message) {
    if (!message) {
      errorBox.hidden = true;
      errorBox.textContent = '';
      return;
    }
    errorBox.hidden = false;
    errorBox.textContent = message;
  }

  function setBusy(busy) {
    submitBtn.disabled = busy;
    submitBtn.textContent = busy ? '正在提交…' : '提交资源';
  }

  function currentType() {
    var picked = typeInputs.filter(function (input) { return input.checked; })[0];
    return picked ? picked.value : 'website';
  }

  /* 按类型显示对应字段：网站填网站地址，软件填官方下载地址 + 平台 + 版本 */
  function syncType() {
    var type = currentType();
    Array.prototype.forEach.call(document.querySelectorAll('[data-when]'), function (node) {
      var when = node.getAttribute('data-when');
      var shouldShow = when === type;
      node.hidden = !shouldShow;
      Array.prototype.forEach.call(node.querySelectorAll('input, select, textarea'), function (field) {
        field.disabled = !shouldShow;
      });
    });
  }

  function loadConfig() {
    return fetch('/api/submit/config', { credentials: 'same-origin' })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        token = (data && data.token) || readCookie('submit_token');
        if (categorySelect && data && Array.isArray(data.categories)) {
          data.categories.forEach(function (category) {
            var option = document.createElement('option');
            option.value = category.slug;
            option.textContent = category.name;
            categorySelect.appendChild(option);
          });
        }
      })
      .catch(function () {
        token = readCookie('submit_token');
      });
  }

  function valueOf(id) {
    var node = document.getElementById(id);
    return node ? String(node.value || '').trim() : '';
  }

  form.addEventListener('invalid', function(event) {
    const group = event.target.closest('details');
    if (group) group.open=true;
  }, true);

  function validate() {
    var type = currentType();
    if (valueOf('sub-name').length < 2) return '名称至少 2 个字符。';
    if (!valueOf('sub-summary')) return '请填写一句话简介。';

    var url = type === 'website' ? valueOf('sub-url') : valueOf('sub-url-software');
    if (!/^https?:\/\/[^\s]+$/i.test(url)) {
      return type === 'website'
        ? '网站地址必须以 http:// 或 https:// 开头。'
        : '官方链接地址必须以 http:// 或 https:// 开头。';
    }
    if (!document.getElementById('sub-consent').checked) return '请先勾选授权与待审核说明。';
    return '';
  }

  function collect() {
    var type = currentType();
    var payload = {
      type: type,
      name: valueOf('sub-name'),
      summary: valueOf('sub-summary'),
      description: valueOf('sub-description'),
      url: type === 'website' ? valueOf('sub-url') : valueOf('sub-url-software'),
      categorySlug: valueOf('sub-category'),
      tags: valueOf('sub-tags'),
      contactName: valueOf('sub-contact-name'),
      contactEmail: valueOf('sub-contact-email'),
      consent: document.getElementById('sub-consent').checked,
    };
    if (valueOf('sub-company')) payload.company = valueOf('sub-company');
    if (type === 'software') {
      payload.platform = valueOf('sub-platform');
      payload.version = valueOf('sub-version');
    }
    return payload;
  }

  function send(retried) {
    return fetch('/api/submissions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-submit-token': token || readCookie('submit_token'),
      },
      body: JSON.stringify(collect()),
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        if (response.ok && data) return data;
        var message = (data && data.error && data.error.message) || '提交失败（HTTP ' + response.status + '）';
        if (response.status === 403 && !retried) {
          return loadConfig().then(function () { return send(true); });
        }
        var error = new Error(message);
        error.status = response.status;
        throw error;
      });
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    setError('');
    var problem = validate();
    if (problem) {
      setError(problem);
      statusLine.textContent = '';
      return;
    }
    progressWrap.hidden = false;
    progressBar.style.width = '40%';
    setBusy(true);
    statusLine.textContent = '正在提交…';
    var stopLoading = window.SYEffect
      ? window.SYEffect.showLoading(statusLine, '正在提交，请不要关闭页面…')
      : null;
    send(false).then(
      function (data) {
        if (stopLoading) stopLoading();
        setBusy(false);
        progressBar.style.width = '100%';
        waitBox.hidden = true;
        form.hidden = true;
        var grid = document.querySelector('.submit-grid');
        if (grid) grid.hidden = true;
        receipt.hidden = false;
        document.getElementById('receipt-code').textContent = data.submission.code;
        statusLine.textContent = '';
        progressWrap.hidden = true;
      },
      function (error) {
        if (stopLoading) stopLoading();
        setBusy(false);
        progressWrap.hidden = true;
        statusLine.textContent = '';
        setError(error.message || '提交失败，请稍后重试。');
      }
    );
  });

  typeInputs.forEach(function (input) {
    input.addEventListener('change', syncType);
  });

  var again = document.getElementById('submit-again');
  if (again) {
    again.addEventListener('click', function () {
      receipt.hidden = true;
      form.hidden = false;
      var grid = document.querySelector('.submit-grid');
      if (grid) grid.hidden = false;
      form.reset();
      syncType();
      setError('');
    });
  }

  syncType();
  loadConfig();

  // R4.1 & R4.3: Commercial pilot entries (hidden by default unless admin enables flags)
  (function initCommercialSubmit() {
    var box = document.getElementById('commercial-submit-extras');
    if (!box || !SY || !SY.el) return;
    var el = SY.el;
    fetch('/api/commercial/status', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.flags) return;
        var flags = data.flags;
        if (!flags.developerPromo && !flags.vendorCoop) {
          box.hidden = true;
          return;
        }
        box.textContent = '';
        box.hidden = false;

        if (flags.developerPromo) {
          var dMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
          var dForm = el('form', { class: 'submit-form commercial-card' }, [
            el('h2', { text: '独立开发者推广申请（试点）' }),
            el('p', { class: 'hint', text: '须登录后提交，经管理员审核通过后才可展示；退回后可修改重提。' }),
            el('input', { class: 'input', name: 'productName', required: true, maxlength: 80, placeholder: '产品名称 *' }),
            el('input', { class: 'input', name: 'productUrl', required: true, maxlength: 400, placeholder: '产品官方链接（https://...）*' }),
            el('input', { class: 'input', name: 'developerClaim', required: true, maxlength: 240, placeholder: '开发者身份声明（如：本项目独立作者 / 官方维护者）*' }),
            el('input', { class: 'input', name: 'freeScope', required: true, maxlength: 240, placeholder: '长期免费功能范围说明 *' }),
            el('input', { class: 'input', name: 'assetLicense', required: true, maxlength: 240, placeholder: '图标与截图素材授权声明 *' }),
            el('textarea', { class: 'textarea', name: 'summary', rows: 2, required: true, maxlength: 240, placeholder: '一句话产品介绍 *' }),
            el('button', { type: 'submit', class: 'btn-solid sm', text: '提交推广审核' }),
            dMsg,
          ]);
          dForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            if (!SY.visitor || !SY.visitor.requireIdentity('请先登录后提交独立开发者推广申请')) return;
            var fd = new FormData(dForm);
            var body = {};
            fd.forEach(function (v, k) { body[k] = String(v).trim(); });
            fetch('/api/commercial/dev-promos', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json', 'x-csrf-token': (SY.visitor.state.session && SY.visitor.state.session.csrf) || '' },
              body: JSON.stringify(body),
            })
              .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
              .then(function (res) {
                if (!res.ok) throw new Error((res.j.error && res.j.error.message) || '提交失败');
                dForm.reset();
                dMsg.textContent = '已提交审核（编号 #' + res.j.id + '），审核通过前不会公开展示。';
              })
              .catch(function (err) { dMsg.textContent = err.message; });
          });
          box.append(dForm);
        }

        if (flags.vendorCoop) {
          var vMsg = el('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
          var vForm = el('form', { class: 'submit-form commercial-card' }, [
            el('h2', { text: '软件厂商合作申请（试点）' }),
            el('p', { class: 'hint', text: '联系人信息仅授权管理员后台查看。也可直接发送邮件至 ' + (data.businessContact || 'mse320769@gmail.com') }),
            el('input', { class: 'input', name: 'companyName', required: true, maxlength: 80, placeholder: '厂商或团队名称 *' }),
            el('input', { class: 'input', name: 'productName', required: true, maxlength: 80, placeholder: '产品名称 *' }),
            el('input', { class: 'input', name: 'productUrl', maxlength: 400, placeholder: '产品官网（选填，https://...）' }),
            el('input', { class: 'input', name: 'contactName', required: true, maxlength: 40, placeholder: '联系人姓名 *' }),
            el('input', { class: 'input', name: 'contactEmail', type: 'email', required: true, maxlength: 120, placeholder: '联系邮箱 *' }),
            el('textarea', { class: 'textarea', name: 'message', rows: 3, required: true, maxlength: 600, placeholder: '合作意向与说明 *' }),
            el('button', { type: 'submit', class: 'btn-solid sm', text: '提交合作申请' }),
            vMsg,
          ]);
          vForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var fd = new FormData(vForm);
            var body = {};
            fd.forEach(function (v, k) { body[k] = String(v).trim(); });
            fetch('/api/commercial/vendor-inquiries', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            })
              .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
              .then(function (res) {
                if (!res.ok) throw new Error((res.j.error && res.j.error.message) || '提交失败');
                vForm.reset();
                vMsg.textContent = res.j.message || '合作申请已登记。';
              })
              .catch(function (err) { vMsg.textContent = err.message; });
          });
          box.append(vForm);
        }
      })
      .catch(function () { box.hidden = true; });
  })();
})();
